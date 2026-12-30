const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_BULK_BATCH_SIZE,
  BulkSaveError,
  validateIdempotencyKey,
  validateBulkTransactionsPayload,
  computePayloadFingerprint,
  executeBulkSave
} = require('../services/bulkTransactionService');

function makeValidTx(overrides = {}) {
  return {
    type: overrides.type ?? 'EXPENSE',
    amount: overrides.amount ?? 150,
    transactionName: overrides.transactionName ?? 'Demo Tea',
    name: overrides.name ?? 'Demo Tea',
    category: overrides.category ?? 'Food',
    paymentMethod: overrides.paymentMethod ?? 'CASH',
    accountId: overrides.accountId ?? 'CASH',
    description: overrides.description ?? '',
    date: overrides.date ?? '2026-12-30'
  };
}

describe('Phase 7 bulk validation and safety guards', () => {
  it('enforces mandatory idempotencyKey format', () => {
    assert.throws(() => validateIdempotencyKey(''), (e) => e instanceof BulkSaveError && e.code === 'INVALID_IDEMPOTENCY_KEY');
    assert.throws(() => validateIdempotencyKey(undefined), (e) => e instanceof BulkSaveError && e.code === 'MISSING_IDEMPOTENCY_KEY');
    assert.throws(() => validateIdempotencyKey('short'), (e) => e instanceof BulkSaveError && e.code === 'INVALID_IDEMPOTENCY_KEY');
    assert.throws(() => validateIdempotencyKey('bad key with spaces!'), (e) => e instanceof BulkSaveError && e.code === 'INVALID_IDEMPOTENCY_KEY');
    assert.equal(validateIdempotencyKey('bulk_12345678-abcd-ef01'), 'bulk_12345678-abcd-ef01');
  });

  it('rejects empty batch and 51+ transactions without silent truncation', () => {
    assert.throws(() => validateBulkTransactionsPayload([]), (e) => e.code === 'EMPTY_BATCH');
    const fiftyOne = Array.from({ length: MAX_BULK_BATCH_SIZE + 1 }, (_, i) => makeValidTx({ transactionName: `Tx ${i}` }));
    assert.throws(() => validateBulkTransactionsPayload(fiftyOne), (e) => e.code === 'BATCH_LIMIT_EXCEEDED');
  });

  it('rejects invalid amounts, decimal precision >2, overflow, invalid dates, missing names, invalid types, and missing bank accounts', () => {
    assert.throws(
      () =>
        validateBulkTransactionsPayload([
          makeValidTx({ amount: -5 }),
          makeValidTx({ amount: 12.345 }),
          makeValidTx({ amount: 999_999_999_999 }),
          makeValidTx({ date: '2026-02-31' }),
          makeValidTx({ transactionName: '   ', name: '   ' }),
          makeValidTx({ type: 'INVALID' }),
          makeValidTx({ paymentMethod: 'UPI', accountId: '' }),
          makeValidTx({ type: 'CASH_WITHDRAWAL', accountId: 'CASH' })
        ]),
      (err) => {
        if (!(err instanceof BulkSaveError) || err.code !== 'VALIDATION_FAILED') return false;
        const codes = new Set(err.details.errors.map((e) => e.code));
        return (
          codes.has('INVALID_AMOUNT') &&
          codes.has('AGGREGATE_AMOUNT_OVERFLOW') &&
          codes.has('INVALID_DATE') &&
          codes.has('MISSING_NAME') &&
          codes.has('INVALID_TYPE') &&
          codes.has('MISSING_BANK_ACCOUNT')
        );
      }
    );
  });

  it('produces identical SHA-256 fingerprint ignoring untrusted client metadata and detects payload changes', () => {
    const a = validateBulkTransactionsPayload([makeValidTx({ amount: 250, transactionName: 'Nitro' })]).normalized;
    const b = validateBulkTransactionsPayload([
      { ...makeValidTx({ amount: 250, transactionName: 'Nitro' }), userId: 'attacker', id: 'fake-id', matchScore: 0.99 }
    ]).normalized;
    const c = validateBulkTransactionsPayload([makeValidTx({ amount: 251, transactionName: 'Nitro' })]).normalized;

    assert.equal(computePayloadFingerprint(a), computePayloadFingerprint(b));
    assert.notEqual(computePayloadFingerprint(a), computePayloadFingerprint(c));
  });

  it('refuses standalone MongoDB topology safely with 503 and zero writes', async () => {
    let wrote = false;
    await assert.rejects(
      () =>
        executeBulkSave({
          userId: 'user-1',
          idempotencyKey: 'bulk_standalone_test_01',
          rawTransactions: [makeValidTx()],
          deps: {
            BulkSaveIdempotency: { findOne: () => ({ lean: async () => null }) },
            Transaction: { save: async () => { wrote = true; } },
            checkTransactionSupport: async () => ({ supported: false, reason: 'STANDALONE_TOPOLOGY' })
          }
        }),
      (e) => e instanceof BulkSaveError && e.code === 'TRANSACTIONS_UNSUPPORTED' && e.statusCode === 503
    );
    assert.equal(wrote, false);
  });
});
