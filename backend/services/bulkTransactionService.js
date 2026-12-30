/**
 * Atomic, Idempotent Bulk Transaction Save Service (Phase 7).
 *
 * Guarantees:
 * - Strict server-side financial validation (never trusts frontend draft validation).
 * - Mandatory user-scoped durable idempotency key with canonical payload SHA-256 fingerprint.
 * - True multi-document ACID MongoDB transactions (fails safely with 503 on standalone topology;
 *   NEVER silently falls back to non-atomic writes).
 * - Preserves Mongoose `pre('save')` middleware via `doc.save({ session })` (never insertMany).
 * - Serializes concurrent bulk withdrawals touching the same BankAccount via transactional
 *   document lock (`$inc: { __bulkLockVersion: 1 }`) to eliminate write-skew.
 * - Durable PendingRecalculation marker written inside the same transaction so closing
 *   recalculation failures never cause duplicate saves or falsely report updated balances.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  Transaction,
  BankAccount,
  CashCount,
  DailyClosing,
  BulkSaveIdempotency,
  PendingRecalculation
} = require('../db_mongo');
const { toPaise, fromPaise } = require('../utils/financialExtractionUtils');

const MAX_BULK_BATCH_SIZE = 50;
const MAX_AGGREGATE_PAISE = 100_000_000_000; // ₹100 crore safety cap per batch
const ALLOWED_TYPES = ['INCOME', 'EXPENSE', 'CASH_WITHDRAWAL'];
const ALLOWED_PAYMENT_METHODS = ['CASH', 'UPI', 'BANK', 'CARD', 'OTHER'];
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;

class BulkSaveError extends Error {
  constructor(message, code = 'BULK_SAVE_ERROR', statusCode = 400, details = null) {
    super(message);
    this.name = 'BulkSaveError';
    this.code = code;
    this.statusCode = statusCode;
    if (details) this.details = details;
  }
}

function isValidIsoDate(val) {
  if (!val || typeof val !== 'string') return false;
  const match = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function validateIdempotencyKey(rawKey) {
  if (typeof rawKey !== 'string') {
    throw new BulkSaveError(
      'A valid idempotencyKey (8-128 alphanumeric characters) is required.',
      'MISSING_IDEMPOTENCY_KEY',
      400
    );
  }
  const clean = rawKey.trim();
  if (!IDEMPOTENCY_KEY_REGEX.test(clean)) {
    throw new BulkSaveError(
      'idempotencyKey must be 8-128 characters using letters, numbers, dot, underscore, colon, or hyphen.',
      'INVALID_IDEMPOTENCY_KEY',
      400
    );
  }
  return clean;
}

/**
 * Validates and normalizes EVERY row in the bulk save request.
 * Never silently corrects invalid values.
 */
function validateBulkTransactionsPayload(rawTransactions) {
  if (!Array.isArray(rawTransactions)) {
    throw new BulkSaveError(
      'Request field "transactions" must be an array.',
      'INVALID_PAYLOAD',
      400
    );
  }

  if (rawTransactions.length < 1) {
    throw new BulkSaveError(
      'At least 1 transaction is required.',
      'EMPTY_BATCH',
      400
    );
  }

  if (rawTransactions.length > MAX_BULK_BATCH_SIZE) {
    throw new BulkSaveError(
      `A maximum of ${MAX_BULK_BATCH_SIZE} transactions can be saved per request.`,
      'BATCH_LIMIT_EXCEEDED',
      400,
      { maxBatchSize: MAX_BULK_BATCH_SIZE, receivedCount: rawTransactions.length }
    );
  }

  const errors = [];
  const normalized = [];
  let aggregateIncomePaise = 0;
  let aggregateExpensePaise = 0;
  let aggregateWithdrawalPaise = 0;

  for (let i = 0; i < rawTransactions.length; i += 1) {
    const item = rawTransactions[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push({ index: i, field: 'transaction', code: 'INVALID_ROW', message: 'Each item must be an object.' });
      continue;
    }

    const rowErrorsStart = errors.length;

    // 1. Type
    const rawType = typeof item.type === 'string' ? item.type.trim().toUpperCase() : '';
    if (!ALLOWED_TYPES.includes(rawType)) {
      errors.push({ index: i, field: 'type', code: 'INVALID_TYPE', message: 'Type must be INCOME, EXPENSE, or CASH_WITHDRAWAL.' });
    }

    // 2. Amount (strict finite positive, max 2 decimal places)
    const amountPaise = toPaise(item.amount);
    if (item.amount === null || item.amount === undefined || item.amount === '') {
      errors.push({ index: i, field: 'amount', code: 'MISSING_AMOUNT', message: 'Amount is required.' });
    } else if (amountPaise === null || amountPaise <= 0) {
      errors.push({ index: i, field: 'amount', code: 'INVALID_AMOUNT', message: 'Amount must be a positive number with up to 2 decimal places.' });
    }

    // 3. Name
    const candidateName =
      rawType === 'CASH_WITHDRAWAL'
        ? 'Cash Withdrawal'
        : String(item.transactionName !== undefined ? item.transactionName : (item.name || '')).trim();

    if (rawType !== 'CASH_WITHDRAWAL') {
      if (!candidateName) {
        errors.push({ index: i, field: 'transactionName', code: 'MISSING_NAME', message: 'Transaction name is required.' });
      } else if (candidateName.length > 200) {
        errors.push({ index: i, field: 'transactionName', code: 'NAME_TOO_LONG', message: 'Transaction name cannot exceed 200 characters.' });
      }
    }

    // 4. Category & description length limits
    const category = rawType === 'CASH_WITHDRAWAL' ? '' : String(item.category || '').trim();
    if (category.length > 100) {
      errors.push({ index: i, field: 'category', code: 'CATEGORY_TOO_LONG', message: 'Category cannot exceed 100 characters.' });
    }

    const rawDesc = typeof item.description === 'string' ? item.description.trim() : '';
    const description = rawDesc === 'string' ? '' : rawDesc;
    if (description.length > 500) {
      errors.push({ index: i, field: 'description', code: 'DESCRIPTION_TOO_LONG', message: 'Description cannot exceed 500 characters.' });
    }

    // 5. Payment method & accountId
    const paymentMethod = rawType === 'CASH_WITHDRAWAL'
      ? 'BANK'
      : (typeof item.paymentMethod === 'string' ? item.paymentMethod.trim().toUpperCase() : '');

    if (!ALLOWED_PAYMENT_METHODS.includes(paymentMethod)) {
      errors.push({ index: i, field: 'paymentMethod', code: 'INVALID_PAYMENT_METHOD', message: 'Valid payment method is required.' });
    }

    let accountId = null;
    if (rawType === 'CASH_WITHDRAWAL') {
      accountId = typeof item.accountId === 'string' ? item.accountId.trim() : '';
      if (!accountId || accountId === 'CASH') {
        errors.push({ index: i, field: 'accountId', code: 'MISSING_BANK_ACCOUNT', message: 'Bank account is required for cash withdrawal.' });
      }
    } else if (paymentMethod === 'CASH') {
      accountId = 'CASH';
    } else if (['UPI', 'BANK', 'CARD'].includes(paymentMethod)) {
      accountId = typeof item.accountId === 'string' ? item.accountId.trim() : '';
      if (!accountId || accountId === 'CASH') {
        errors.push({ index: i, field: 'accountId', code: 'MISSING_BANK_ACCOUNT', message: `Bank account is required for ${paymentMethod} transaction.` });
      }
    } else {
      accountId = item.accountId ? String(item.accountId).trim() : null;
    }

    // 6. Date
    const date = typeof item.date === 'string' ? item.date.trim() : '';
    if (!isValidIsoDate(date)) {
      errors.push({ index: i, field: 'date', code: 'INVALID_DATE', message: 'Date must be a valid calendar date (YYYY-MM-DD).' });
    }

    if (errors.length === rowErrorsStart) {
      if (rawType === 'INCOME') aggregateIncomePaise += amountPaise;
      else if (rawType === 'EXPENSE') aggregateExpensePaise += amountPaise;
      else if (rawType === 'CASH_WITHDRAWAL') aggregateWithdrawalPaise += amountPaise;

      normalized.push({
        type: rawType,
        amountPaise,
        amount: fromPaise(amountPaise),
        transactionName: candidateName,
        name: candidateName,
        category,
        paymentMethod,
        accountId,
        description,
        date
      });
    }
  }

  const totalBatchPaise = aggregateIncomePaise + aggregateExpensePaise + aggregateWithdrawalPaise;
  if (
    !Number.isSafeInteger(totalBatchPaise) ||
    aggregateIncomePaise > MAX_AGGREGATE_PAISE ||
    aggregateExpensePaise > MAX_AGGREGATE_PAISE ||
    aggregateWithdrawalPaise > MAX_AGGREGATE_PAISE ||
    totalBatchPaise > MAX_AGGREGATE_PAISE
  ) {
    errors.push({
      index: null,
      field: 'amount',
      code: 'AGGREGATE_AMOUNT_OVERFLOW',
      message: 'Combined batch total exceeds maximum supported safe amount.'
    });
  }

  if (errors.length > 0) {
    throw new BulkSaveError(
      'One or more transactions failed financial validation.',
      'VALIDATION_FAILED',
      400,
      { errors }
    );
  }

  return {
    normalized,
    financialSummary: {
      confirmedIncomeTotal: fromPaise(aggregateIncomePaise),
      confirmedExpenseTotal: fromPaise(aggregateExpensePaise),
      cashWithdrawalTotal: fromPaise(aggregateWithdrawalPaise)
    }
  };
}

/**
 * Computes canonical SHA-256 fingerprint of normalized ordered transactions.
 * Ignores untrusted client fields (userId, ids, totals, scores).
 */
function computePayloadFingerprint(normalizedItems) {
  const canonical = normalizedItems.map((item) => ({
    type: item.type,
    amountPaise: item.amountPaise,
    transactionName: item.transactionName,
    category: item.category,
    paymentMethod: item.paymentMethod,
    accountId: item.accountId,
    description: item.description,
    date: item.date
  }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Verifies MongoDB connection supports multi-document ACID transactions.
 * Fails safely with 503 on standalone topology without writing anything.
 */
async function checkTransactionSupport(conn = mongoose.connection) {
  try {
    const db = conn && conn.db;
    if (!db) return { supported: false, reason: 'NO_DB_CONNECTION' };
    const hello = await db.admin().command({ hello: 1 });
    const supported = Boolean(hello.setName || hello.msg === 'isdbgrid');
    return {
      supported,
      setName: hello.setName || null,
      reason: supported ? null : 'STANDALONE_TOPOLOGY'
    };
  } catch (err) {
    return { supported: false, reason: err?.message || 'TOPOLOGY_CHECK_FAILED' };
  }
}

/**
 * Strict throwing daily closing recalculation matching Cashly's exact formula
 * (unlike CashCalculationService.recalculateDailyClosingsFrom, does NOT swallow errors).
 */
async function recalculateClosingsStrict(userId, startDate, models = {}) {
  const TxModel = models.Transaction || Transaction;
  const CountModel = models.CashCount || CashCount;
  const ClosingModel = models.DailyClosing || DailyClosing;

  const affectedClosings = await ClosingModel.find({
    userId,
    date: { $gte: startDate }
  }).sort({ date: 1 });

  for (const closing of affectedClosings) {
    const [prevClosing, latestCount] = await Promise.all([
      ClosingModel.findOne({ userId, date: { $lt: closing.date }, isClosed: true })
        .sort({ date: -1 })
        .select('date physicalCash expectedClosingCash')
        .lean(),
      CountModel.findOne({ userId, date: { $lt: closing.date } })
        .sort({ date: -1, createdAt: -1 })
        .select('date physicalCash')
        .lean()
    ]);

    let openingCash = 0;
    if (prevClosing && latestCount) {
      openingCash = latestCount.date > prevClosing.date
        ? latestCount.physicalCash
        : (prevClosing.physicalCash ?? prevClosing.expectedClosingCash ?? 0);
    } else if (prevClosing) {
      openingCash = prevClosing.physicalCash ?? prevClosing.expectedClosingCash ?? 0;
    } else if (latestCount) {
      openingCash = latestCount.physicalCash;
    }

    const agg = await TxModel.aggregate([
      {
        $match: {
          userId,
          date: closing.date,
          $or: [
            { paymentMethod: 'CASH', type: { $in: ['INCOME', 'EXPENSE'] } },
            { type: 'CASH_WITHDRAWAL' }
          ]
        }
      },
      { $group: { _id: '$type', total: { $sum: '$amount' } } }
    ]);

    let cashIncome = 0;
    let cashExpense = 0;
    let cashWithdrawal = 0;
    for (const item of agg) {
      if (item._id === 'INCOME') cashIncome = item.total;
      if (item._id === 'EXPENSE') cashExpense = item.total;
      if (item._id === 'CASH_WITHDRAWAL') cashWithdrawal = item.total;
    }

    const expectedClosingCash = fromPaise(
      (toPaise(openingCash) || 0) +
      (toPaise(cashIncome) || 0) -
      (toPaise(cashExpense) || 0) +
      (toPaise(cashWithdrawal) || 0)
    );

    const countRow = await CountModel.findOne({ userId, date: closing.date }).sort({ createdAt: -1 }).lean();
    const physicalCash = countRow
      ? countRow.physicalCash
      : (closing.isClosed && closing.physicalCash !== undefined && closing.physicalCash !== null
          ? closing.physicalCash
          : expectedClosingCash);

    const difference = fromPaise((toPaise(physicalCash) || 0) - (toPaise(expectedClosingCash) || 0));
    const status = difference < 0 ? 'SHORT' : difference > 0 ? 'EXTRA' : 'TALLIED';

    closing.openingCash = openingCash;
    closing.cashIncome = cashIncome;
    closing.cashExpense = cashExpense;
    closing.cashWithdrawal = cashWithdrawal;
    closing.expectedClosingCash = expectedClosingCash;
    closing.physicalCash = physicalCash;
    closing.difference = difference;
    closing.status = status;
    await closing.save();
  }
}

/**
 * Safely processes a user's durable PendingRecalculation marker using a
 * monotonic generation counter + expiring lease token.
 *
 * Guarantees:
 * - Concurrent recalculation workers cannot overlap or overwrite newer results.
 * - A batch committing the SAME or LATER date while recalculation is running
 *   bumps `generation`, so conditional delete `{ userId, generation, processingToken }`
 *   NEVER discards the newer work.
 * - Crashed workers release automatically when `processingUntil` expires (30s).
 */
async function processPendingRecalculation(userId, deps = {}) {
  const PendingModel = deps.PendingRecalculation || PendingRecalculation;
  const recalcFn = deps.recalculateClosingsStrict || ((uid, d) => recalculateClosingsStrict(uid, d, deps));
  const leaseMs = Number.isFinite(deps.leaseMs) ? deps.leaseMs : 30_000;
  const maxPasses = 3;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const existing = await PendingModel.findOne({ userId }).lean();
    if (!existing) {
      return { status: 'COMPLETE', earliestDate: null };
    }

    const now = new Date();
    const token = crypto.randomUUID();
    const leaseUntil = new Date(now.getTime() + leaseMs);

    // Atomically acquire exclusive lease ONLY if unlocked or expired
    const claimed = await PendingModel.findOneAndUpdate(
      {
        userId,
        $or: [
          { processingUntil: null },
          { processingUntil: { $lt: now } }
        ]
      },
      {
        $set: {
          processingToken: token,
          processingUntil: leaseUntil,
          updatedAt: now
        }
      },
      { new: true }
    ).lean();

    if (!claimed) {
      // Another active worker owns the lease; stay PENDING cleanly
      return { status: 'PENDING', earliestDate: existing.earliestDate, reason: 'IN_PROGRESS' };
    }

    const targetDate = claimed.earliestDate;
    const targetGeneration = claimed.generation || 1;

    try {
      await recalcFn(userId, targetDate);

      // Conditional delete MUST match BOTH exact generation AND our lease token!
      // If another batch committed while we calculated (even on the SAME or LATER date),
      // generation was incremented and this delete will NOT drop the new work.
      const deleted = await PendingModel.deleteOne({
        userId,
        generation: targetGeneration,
        processingToken: token
      });

      if (deleted.deletedCount === 1) {
        return { status: 'COMPLETE', earliestDate: targetDate };
      }

      // New work arrived while we ran — release our lease (if still ours) and loop
      await PendingModel.updateOne(
        { userId, processingToken: token },
        { $set: { processingToken: null, processingUntil: null, updatedAt: new Date() } }
      ).catch(() => {});
    } catch (err) {
      const safeMsg = String(err?.message || 'Recalculation failed').slice(0, 200);
      await PendingModel.updateOne(
        { userId, processingToken: token },
        {
          $inc: { attempts: 1 },
          $set: {
            status: 'FAILED',
            lastError: safeMsg,
            processingToken: null,
            processingUntil: null,
            updatedAt: new Date()
          }
        }
      ).catch(() => {});
      return { status: 'PENDING', earliestDate: targetDate, error: safeMsg };
    }
  }

  const remaining = await PendingModel.findOne({ userId }).lean();
  return remaining
    ? { status: 'PENDING', earliestDate: remaining.earliestDate }
    : { status: 'COMPLETE', earliestDate: null };
}

function formatCommittedResponse(record, { replayed = false, recalculationStatus = null } = {}) {
  return {
    success: true,
    replayed,
    committed: true,
    idempotencyKey: record.idempotencyKey,
    count: record.transactionCount,
    savedTransactionIds: record.savedTransactionIds || [],
    earliestDate: record.earliestDate,
    financialSummary: record.financialSummary || {},
    recalculationStatus: recalculationStatus || record.recalculationStatus || 'PENDING',
    message:
      (recalculationStatus || record.recalculationStatus) === 'COMPLETE'
        ? `${record.transactionCount} transaction(s) saved successfully.`
        : `${record.transactionCount} transaction(s) saved, but balance recalculation is pending.`
  };
}

/**
 * Executes an atomic, idempotent bulk transaction save.
 */
async function executeBulkSave({ userId, idempotencyKey, rawTransactions, deps = {} }) {
  if (!userId || typeof userId !== 'string') {
    throw new BulkSaveError('Unauthorized: missing user identity.', 'UNAUTHORIZED', 401);
  }

  const TxModel = deps.Transaction || Transaction;
  const BankModel = deps.BankAccount || BankAccount;
  const IdemModel = deps.BulkSaveIdempotency || BulkSaveIdempotency;
  const PendingModel = deps.PendingRecalculation || PendingRecalculation;
  const conn = deps.connection || mongoose.connection;

  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const { normalized, financialSummary } = validateBulkTransactionsPayload(rawTransactions);
  const payloadHash = computePayloadFingerprint(normalized);

  // Fast pre-check for existing idempotent commit (handles retries even on standalone fallback checks)
  const existing = await IdemModel.findOne({ userId, idempotencyKey: cleanKey }).lean();
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new BulkSaveError(
        'This idempotency key was already used with a different set of transactions.',
        'IDEMPOTENCY_KEY_CONFLICT',
        409
      );
    }
    let recalcStatus = existing.recalculationStatus;
    if (recalcStatus === 'PENDING') {
      const recalcRes = await processPendingRecalculation(userId, deps);
      recalcStatus = recalcRes.status;
      if (recalcStatus === 'COMPLETE') {
        await IdemModel.updateOne(
          { userId, idempotencyKey: cleanKey },
          { $set: { recalculationStatus: 'COMPLETE', updatedAt: new Date() } }
        ).catch(() => {});
      }
    }
    return formatCommittedResponse(existing, { replayed: true, recalculationStatus: recalcStatus });
  }

  // Verify MongoDB topology supports multi-document ACID transactions — NEVER fall back silently
  const topology = await (deps.checkTransactionSupport || (() => checkTransactionSupport(conn)))();
  if (!topology.supported) {
    throw new BulkSaveError(
      'Database topology does not support atomic multi-document transactions. Bulk save aborted safely with zero records written.',
      'TRANSACTIONS_UNSUPPORTED',
      503
    );
  }

  const earliestDate = normalized.reduce(
    (min, item) => (item.date < min ? item.date : min),
    normalized[0].date
  );

  // Unique bank account IDs referenced by the batch (sorted for deterministic lock order — avoids deadlocks!)
  const referencedBankIds = Array.from(
    new Set(
      normalized
        .filter((item) => item.accountId && item.accountId !== 'CASH')
        .map((item) => item.accountId)
    )
  ).sort();

  const session = await conn.startSession();
  let committedRecord = null;
  let replayedAfterRace = false;

  try {
    await session.withTransaction(async () => {
      // 1. Re-check idempotency inside transaction
      const insideExisting = await IdemModel.findOne({ userId, idempotencyKey: cleanKey }).session(session).lean();
      if (insideExisting) {
        if (insideExisting.payloadHash !== payloadHash) {
          throw new BulkSaveError(
            'This idempotency key was already used with a different set of transactions.',
            'IDEMPOTENCY_KEY_CONFLICT',
            409
          );
        }
        committedRecord = insideExisting;
        replayedAfterRace = true;
        return;
      }

      // 2. Acquire transactional write lock on each referenced user-owned BankAccount
      //    (prevents WiredTiger write-skew between concurrent bulk withdrawals!)
      const lockedAccounts = new Map();
      for (const accId of referencedBankIds) {
        const lockedAcc = await BankModel.findOneAndUpdate(
          { id: accId, userId },
          { $inc: { __bulkLockVersion: 1 }, $set: { updatedAt: new Date() } },
          { session, new: true }
        ).lean();

        if (!lockedAcc) {
          const badIdx = normalized.findIndex((item) => item.accountId === accId);
          throw new BulkSaveError(
            'Selected bank account was not found or does not belong to you.',
            'INVALID_BANK_ACCOUNT',
            400,
            { errors: [{ index: badIdx, field: 'accountId', code: 'INVALID_BANK_ACCOUNT', message: 'Bank account not found.' }] }
          );
        }
        lockedAccounts.set(accId, lockedAcc);
      }

      // 3. Validate cumulative CASH_WITHDRAWAL balances inside the snapshot-isolated locked session
      const withdrawalAccounts = new Set(
        normalized.filter((item) => item.type === 'CASH_WITHDRAWAL').map((item) => item.accountId)
      );
      for (const accId of withdrawalAccounts) {
        const acc = lockedAccounts.get(accId);
        const agg = await TxModel.aggregate([
          { $match: { userId, accountId: accId } },
          { $group: { _id: '$type', total: { $sum: '$amount' } } }
        ]).session(session);

        let balancePaise = toPaise(acc.openingBalance || 0) || 0;
        for (const row of agg) {
          const p = toPaise(row.total) || 0;
          if (row._id === 'INCOME') balancePaise += p;
          if (row._id === 'EXPENSE') balancePaise -= p;
          if (row._id === 'CASH_WITHDRAWAL') balancePaise -= p;
        }

        // Apply relevant batch entries in exact spoken order (safe integer paise)
        let batchNetPaise = balancePaise;
        for (let i = 0; i < normalized.length; i += 1) {
          const item = normalized[i];
          if (item.accountId !== accId) continue;
          if (item.type === 'INCOME') batchNetPaise += item.amountPaise;
          else if (item.type === 'EXPENSE') batchNetPaise -= item.amountPaise;
          else if (item.type === 'CASH_WITHDRAWAL') batchNetPaise -= item.amountPaise;
        }

        if (batchNetPaise < 0) {
          const firstWithdrawalIdx = normalized.findIndex(
            (item) => item.type === 'CASH_WITHDRAWAL' && item.accountId === accId
          );
          throw new BulkSaveError(
            `Insufficient bank balance in "${acc.name}" for the requested cash withdrawal(s).`,
            'INSUFFICIENT_BANK_BALANCE',
            400,
            {
              errors: [
                {
                  index: firstWithdrawalIdx,
                  field: 'amount',
                  code: 'INSUFFICIENT_BANK_BALANCE',
                  message: `Insufficient balance in ${acc.name}.`
                }
              ]
            }
          );
        }
      }

      // 4. Persist each Transaction via doc.save({ session }) so Mongoose pre('save') middleware RUNS!
      const savedIds = [];
      for (const item of normalized) {
        const txId = crypto.randomUUID();
        const doc = new TxModel({
          id: txId,
          userId,
          type: item.type,
          amount: item.amount,
          transactionName: item.transactionName,
          name: item.name,
          category: item.category,
          paymentMethod: item.paymentMethod,
          accountId: item.accountId,
          description: item.description,
          date: item.date
        });
        await doc.save({ session });
        savedIds.push(txId);
      }

      // 5. Upsert durable PendingRecalculation marker INSIDE the same ACID transaction
      //    Always increments `generation` so concurrent recalculations never drop newer work
      //    even on the SAME or LATER date!
      await PendingModel.findOneAndUpdate(
        { userId },
        {
          $min: { earliestDate },
          $inc: { generation: 1 },
          $set: { status: 'PENDING', updatedAt: new Date() },
          $setOnInsert: { attempts: 0, lastError: '', processingToken: null, processingUntil: null }
        },
        { upsert: true, session }
      );

      // 6. Persist idempotency record INSIDE the same ACID transaction
      const idemDoc = new IdemModel({
        id: crypto.randomUUID(),
        userId,
        idempotencyKey: cleanKey,
        payloadHash,
        status: 'COMMITTED',
        transactionCount: savedIds.length,
        savedTransactionIds: savedIds,
        earliestDate,
        financialSummary,
        recalculationStatus: 'PENDING',
        createdAt: new Date(),
        updatedAt: new Date()
      });
      await idemDoc.save({ session });
      committedRecord = idemDoc.toObject();
    });
  } catch (err) {
    if (err instanceof BulkSaveError) throw err;

    // Handle concurrent duplicate-key race on (userId, idempotencyKey)
    if (err && (err.code === 11000 || String(err.message || '').includes('E11000'))) {
      const winner = await IdemModel.findOne({ userId, idempotencyKey: cleanKey }).lean();
      if (winner) {
        if (winner.payloadHash !== payloadHash) {
          throw new BulkSaveError(
            'This idempotency key was already used with a different set of transactions.',
            'IDEMPOTENCY_KEY_CONFLICT',
            409
          );
        }
        return formatCommittedResponse(winner, { replayed: true });
      }
    }

    throw new BulkSaveError(
      'Failed to save transactions atomically. No records were saved.',
      'ATOMIC_SAVE_FAILED',
      500
    );
  } finally {
    await session.endSession();
  }

  // 7. Run reliable daily closing recalculation POST-COMMIT (never re-inserts transactions on failure!)
  const recalcResult = await processPendingRecalculation(userId, deps);
  if (recalcResult.status === 'COMPLETE') {
    await IdemModel.updateOne(
      { userId, idempotencyKey: cleanKey },
      { $set: { recalculationStatus: 'COMPLETE', updatedAt: new Date() } }
    ).catch(() => {});
  }

  return formatCommittedResponse(committedRecord, {
    replayed: replayedAfterRace,
    recalculationStatus: recalcResult.status
  });
}

async function getBulkSaveStatus({ userId, idempotencyKey, deps = {} }) {
  if (!userId || typeof userId !== 'string') {
    throw new BulkSaveError('Unauthorized: missing user identity.', 'UNAUTHORIZED', 401);
  }
  const cleanKey = validateIdempotencyKey(idempotencyKey);
  const IdemModel = deps.BulkSaveIdempotency || BulkSaveIdempotency;

  const existing = await IdemModel.findOne({ userId, idempotencyKey: cleanKey }).lean();
  if (!existing) {
    return { found: false, committed: false, idempotencyKey: cleanKey };
  }
  return {
    found: true,
    ...formatCommittedResponse(existing, { replayed: true })
  };
}

module.exports = {
  MAX_BULK_BATCH_SIZE,
  MAX_AGGREGATE_PAISE,
  BulkSaveError,
  validateIdempotencyKey,
  validateBulkTransactionsPayload,
  computePayloadFingerprint,
  checkTransactionSupport,
  recalculateClosingsStrict,
  processPendingRecalculation,
  executeBulkSave,
  getBulkSaveStatus
};
