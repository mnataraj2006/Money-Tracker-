const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  toPaise,
  fromPaise,
  isValidPositiveAmount,
  extractAmountsFromSegment,
  evaluateSafeArithmetic,
  computeFinancialSummary,
  buildExtractionDiagnostics,
  looksLikeTruncatedJson
} = require('../utils/financialExtractionUtils');
const {
  DEFAULT_MAX_OUTPUT_TOKENS,
  VoiceExtractionError,
  normalizeAndValidateExtraction,
  extractTransactionsFromAudio
} = require('../services/voiceExtractionService');
const { matchExtractedTransactions } = require('../services/nameMatchingService');

function makeTxItem(overrides = {}) {
  return {
    sourceSegment: overrides.sourceSegment ?? 'Demo item 100 cash expense today',
    type: overrides.type !== undefined ? overrides.type : 'EXPENSE',
    amount: overrides.amount !== undefined ? overrides.amount : 100,
    calculation: overrides.calculation ?? null,
    isCorrection: overrides.isCorrection ?? false,
    rawName: overrides.rawName !== undefined ? overrides.rawName : 'Demo Item',
    category: overrides.category !== undefined ? overrides.category : 'Other',
    categorySource: overrides.categorySource ?? 'EXPLICIT',
    paymentMethod: overrides.paymentMethod !== undefined ? overrides.paymentMethod : 'CASH',
    accountHint: overrides.accountHint ?? null,
    matchedAccountId: overrides.matchedAccountId ?? null,
    description: overrides.description ?? '',
    date: overrides.date !== undefined ? overrides.date : '2026-12-30',
    dateSource: overrides.dateSource ?? 'RELATIVE',
    ambiguityNotes: overrides.ambiguityNotes ?? []
  };
}

function makeBatchPayload(count, prefix = 'Entry') {
  const transactions = Array.from({ length: count }, (_, i) =>
    makeTxItem({
      sourceSegment: `${prefix} ${i + 1} ${100 + i} cash expense today`,
      rawName: `${prefix} ${i + 1}`,
      amount: 100 + i
    })
  );
  return {
    transcript: transactions.map((t) => t.sourceSegment).join(', '),
    detectedLanguage: 'en',
    unresolvedSegments: [],
    transactions
  };
}

function makeWebmBuffer(size = 256) {
  const buf = Buffer.alloc(size, 0x42);
  buf[0] = 0x1a;
  buf[1] = 0x45;
  buf[2] = 0xdf;
  buf[3] = 0xa3;
  return buf;
}

// =========================================================================
// 1. TAMIL, ENGLISH & TANGLISH NUMBER EXTRACTION TESTS
// =========================================================================
describe('Phase 5 number extraction (reusing tamilNumberParser.js)', () => {
  it('parses all required Tamil, English, and Tanglish amount examples accurately', () => {
    const cases = [
      ['ஐநூறு', 500],
      ['ஆயிரத்து ஐநூறு', 1500],
      ['பத்தாயிரம்', 10000],
      ['இருபத்தி ஐந்தாயிரம்', 25000],
      ['ஒன்றரை லட்சம்', 150000],
      ['One lakh twenty-five thousand', 125000],
      ['Twenty-five K', 25000],
      ['Rendu aayiram', 2000],
      ['Anju nooru', 500],
      ['Pathu aayiram', 10000]
    ];

    for (const [phrase, expected] of cases) {
      const parsed = extractAmountsFromSegment(phrase);
      assert.equal(
        parsed[0],
        expected,
        `Expected "${phrase}" -> ${expected}, got ${JSON.stringify(parsed)}`
      );
    }
  });
});

// =========================================================================
// 2. SAFE DETERMINISTIC ARITHMETIC & PAISE PRECISION TESTS
// =========================================================================
describe('Phase 5 deterministic arithmetic and paise precision', () => {
  it('computes paise totals accurately without floating-point drift and rejects >2 decimals', () => {
    assert.equal(toPaise(19.99), 1999);
    assert.equal(toPaise(0.1) + toPaise(0.2), 30);
    assert.equal(fromPaise(30), 0.3);
    assert.equal(toPaise(12.345), null);
    assert.equal(toPaise(-50), -5000);
    assert.equal(isValidPositiveAmount(-50), false);
    assert.equal(toPaise(Infinity), null);
  });

  it('evaluates explicit addition and subtraction deterministically without eval()', () => {
    const add2 = evaluateSafeArithmetic({ expression: '500 + 750', operands: [500, 750], operators: ['+'] });
    assert.equal(add2.ok, true);
    assert.equal(add2.amount, 1250);
    assert.equal(add2.amountPaise, 125000);

    const add3 = evaluateSafeArithmetic({ expression: '2000 + 3000 + 1500', operands: [2000, 3000, 1500], operators: ['+', '+'] });
    assert.equal(add3.ok, true);
    assert.equal(add3.amount, 6500);

    const sub = evaluateSafeArithmetic({ expression: '1000 - 200', operands: [1000, 200], operators: ['-'] });
    assert.equal(sub.ok, true);
    assert.equal(sub.amount, 800);

    // Unsupported operators or non-positive results rejected
    assert.equal(
      evaluateSafeArithmetic({ expression: 'process.exit(1)', operands: [100, 2], operators: ['*'] }).ok,
      false
    );
    assert.equal(
      evaluateSafeArithmetic({ expression: '200 - 500', operands: [200, 500], operators: ['-'] }).ok,
      false
    );
  });

  it('flags ARITHMETIC_MISMATCH when Gemini reports the wrong arithmetic total', () => {
    const res = normalizeAndValidateExtraction(
      {
        transcript: 'Nitro 2000 plus 3000 plus 1500 cash expense today',
        detectedLanguage: 'en',
        unresolvedSegments: [],
        transactions: [
          makeTxItem({
            sourceSegment: 'Nitro 2000 plus 3000 plus 1500 cash expense today',
            rawName: 'Nitro',
            amount: 6000, // Wrong! Should be 6500
            calculation: {
              expression: '2000 + 3000 + 1500',
              operands: [2000, 3000, 1500],
              operators: ['+', '+']
            }
          })
        ]
      },
      { referenceDate: '2026-12-30' }
    );

    const tx = res.transactions[0];
    assert.equal(tx.calculatedAmount, 6500);
    assert.equal(tx.calculation.verified, false);
    assert.equal(tx.needsReview, true);
    assert.ok(tx.reviewReasons.includes('ARITHMETIC_MISMATCH'));
    assert.ok(res.diagnostics.potentialInconsistencies.some((i) => i.code === 'ARITHMETIC_MISMATCH'));
  });
});

// =========================================================================
// 3. EXTRACTION SCALE, REPEATED NAMES, CORRECTIONS & DIRECTION TESTS
// =========================================================================
describe('Phase 5 extraction completeness and accuracy', () => {
  it('handles 1, 10, 25, 50, and >50 (54) transactions without silently truncating', () => {
    for (const count of [1, 10, 25, 50]) {
      const res = normalizeAndValidateExtraction(makeBatchPayload(count), {
        referenceDate: '2026-12-30',
        maxBatchSize: 50
      });
      assert.equal(res.transactions.length, count);
      assert.equal(res.diagnostics.extractedTransactionCount, count);
      assert.equal(res.diagnostics.batchLimitExceeded, false);
      assert.equal(res.batchInfo.exceededBatchLimit, false);
    }

    const over = normalizeAndValidateExtraction(makeBatchPayload(54), {
      referenceDate: '2026-12-30',
      maxBatchSize: 50
    });
    assert.equal(over.transactions.length, 54);
    assert.equal(over.diagnostics.batchLimitExceeded, true);
    assert.equal(over.batchInfo.exceededBatchLimit, true);
  });

  it('preserves repeated same-name transactions as independent drafts matching the same canonical name', () => {
    const payload = {
      transcript: 'Ravi 500 cash expense today, Ravi 750 cash expense today, Ravi 1200 cash expense today',
      detectedLanguage: 'en',
      unresolvedSegments: [],
      transactions: [
        makeTxItem({ sourceSegment: 'Ravi 500 cash expense today', rawName: 'Ravi', amount: 500 }),
        makeTxItem({ sourceSegment: 'Ravi 750 cash expense today', rawName: 'Ravi', amount: 750 }),
        makeTxItem({ sourceSegment: 'Ravi 1200 cash expense today', rawName: 'Ravi', amount: 1200 })
      ]
    };

    const extracted = normalizeAndValidateExtraction(payload, { referenceDate: '2026-12-30' });
    const matched = matchExtractedTransactions(extracted.transactions, {
      dictionary: [
        {
          canonicalName: 'Ravi',
          frequency: 10,
          lastUsedDate: '2026-12-20',
          types: { INCOME: 0, EXPENSE: 10, CASH_WITHDRAWAL: 0 },
          categories: { Other: 10 },
          hasConflictingTypes: false,
          dominantType: 'EXPENSE',
          dominantCategory: 'Other'
        }
      ],
      aliasMap: new Map()
    });

    assert.equal(matched.length, 3);
    assert.deepEqual(matched.map((t) => t.amount), [500, 750, 1200]);
    assert.deepEqual(matched.map((t) => t.matchedName), ['Ravi', 'Ravi', 'Ravi']);
    assert.equal(computeFinancialSummary(matched).confirmedExpenseTotal, 2450);
  });

  it('verifies spoken corrections and flags AMOUNT_MISMATCH when extraction keeps the old amount', () => {
    const ok = normalizeAndValidateExtraction(
      {
        transcript: 'Ravi 500, sorry 700 cash expense today. Ganesh ஐநூறு, இல்லை எழுநூறு cash expense today.',
        detectedLanguage: 'tanglish',
        unresolvedSegments: [],
        transactions: [
          makeTxItem({
            sourceSegment: 'Ravi 500, sorry 700 cash expense today',
            rawName: 'Ravi',
            amount: 700,
            isCorrection: true
          }),
          makeTxItem({
            sourceSegment: 'Ganesh ஐநூறு, இல்லை எழுநூறு cash expense today',
            rawName: 'Ganesh',
            amount: 700,
            isCorrection: true
          })
        ]
      },
      { referenceDate: '2026-12-30' }
    );
    assert.equal(ok.transactions[0].reviewReasons.includes('AMOUNT_MISMATCH'), false);
    assert.equal(ok.transactions[1].reviewReasons.includes('AMOUNT_MISMATCH'), false);

    // Extraction mistakenly kept 500 instead of corrected 700
    const bad = normalizeAndValidateExtraction(
      {
        transcript: 'Ravi 500, sorry 700 cash expense today',
        detectedLanguage: 'en',
        unresolvedSegments: [],
        transactions: [
          makeTxItem({
            sourceSegment: 'Ravi 500, sorry 700 cash expense today',
            rawName: 'Ravi',
            amount: 500,
            isCorrection: true
          })
        ]
      },
      { referenceDate: '2026-12-30' }
    );
    assert.ok(bad.transactions[0].reviewReasons.includes('AMOUNT_MISMATCH'));
    assert.equal(bad.transactions[0].transcriptAmount, 700);
    assert.equal(bad.financialSummary.confirmedExpenseTotal, 0); // Unreliable amount excluded!
  });

  it('flags bare salary without direction as AMBIGUOUS_TYPE, distinguishes paid vs received, and excludes CASH_WITHDRAWAL from income/expense totals', () => {
    const res = normalizeAndValidateExtraction(
      {
        transcript: 'Paid Ravi salary 10000 cash today. Received salary 25000 cash today. Ravi salary 15000. ATM withdrawal 5000 from Demo Bank today. Demo Snack 120.50 cash expense today.',
        detectedLanguage: 'en',
        unresolvedSegments: ['unclear muffled entry near end'],
        transactions: [
          makeTxItem({ sourceSegment: 'Paid Ravi salary 10000 cash today', rawName: 'Ravi', type: 'EXPENSE', amount: 10000, category: 'Salary' }),
          makeTxItem({ sourceSegment: 'Received salary 25000 cash today', rawName: 'Salary', type: 'INCOME', amount: 25000, category: 'Salary' }),
          makeTxItem({ sourceSegment: 'Ravi salary 15000', rawName: 'Ravi', type: 'EXPENSE', amount: 15000, paymentMethod: null, date: null, dateSource: 'UNSPECIFIED' }),
          makeTxItem({ sourceSegment: 'ATM withdrawal 5000 from Demo Bank today', rawName: 'Cash Withdrawal', type: 'CASH_WITHDRAWAL', amount: 5000, paymentMethod: null, matchedAccountId: 'bank-1', category: null }),
          makeTxItem({ sourceSegment: 'Demo Snack 120.50 cash expense today', rawName: 'Demo Snack', type: 'EXPENSE', amount: 120.5, category: 'Food' })
        ]
      },
      {
        referenceDate: '2026-12-30',
        bankAccounts: [{ id: 'bank-1', name: 'Demo Bank' }]
      }
    );

    // Bare "Ravi salary 15000" flagged AMBIGUOUS_TYPE
    assert.ok(res.transactions[2].reviewReasons.includes('AMBIGUOUS_TYPE'));

    // Exact paise summary:
    // Confirmed income: 25000
    // Confirmed expense: 10000 + 120.50 = 10120.50
    // Unclassified (ambiguous salary): 15000
    // Cash withdrawal (separate transfer!): 5000
    assert.equal(res.financialSummary.confirmedIncomeTotal, 25000);
    assert.equal(res.financialSummary.confirmedExpenseTotal, 10120.5);
    assert.equal(res.financialSummary.unclassifiedAmountTotal, 15000);
    assert.equal(res.financialSummary.cashWithdrawalTotal, 5000);
    assert.equal(res.diagnostics.unresolvedSourceSegments.length, 1);
  });

  it('flags invalid amount (>2 decimals), amount mismatch vs transcript, and detects omitted transcript clauses', () => {
    const res = normalizeAndValidateExtraction(
      {
        transcript: 'Tea 50 cash expense today. Petrol 800 cash expense today. Lunch 250 cash expense today.',
        detectedLanguage: 'en',
        unresolvedSegments: [],
        transactions: [
          makeTxItem({ sourceSegment: 'Tea 50 cash expense today', rawName: 'Tea', amount: 50.123 }),
          makeTxItem({ sourceSegment: 'Petrol 800 cash expense today', rawName: 'Petrol', amount: 900 })
          // Lunch 250 omitted!
        ]
      },
      { referenceDate: '2026-12-30' }
    );

    assert.ok(res.transactions[0].reviewReasons.includes('INVALID_AMOUNT'));
    assert.ok(res.transactions[1].reviewReasons.includes('AMOUNT_MISMATCH'));
    assert.equal(res.transactions[1].transcriptAmount, 800);
    assert.ok(res.diagnostics.potentialInconsistencies.some((i) => i.code === 'POSSIBLE_OMITTED_SEGMENT'));
  });

  it('rejects truncated JSON and provider output-token exhaustion explicitly', async () => {
    assert.equal(looksLikeTruncatedJson('{"transcript":"hi","transactions":[{"amount":50'), true);
    assert.throws(
      () => normalizeAndValidateExtraction('{"transcript":"hi","transactions":[{"amount":50', { referenceDate: '2026-12-30' }),
      (err) => err instanceof VoiceExtractionError && err.code === 'TRUNCATED_PROVIDER_RESPONSE'
    );

    const truncatedClient = {
      interactions: {
        async create() {
          return {
            status: 'incomplete',
            finish_reason: 'MAX_TOKENS',
            usage: { output_tokens: DEFAULT_MAX_OUTPUT_TOKENS },
            output_text: '{"transcript":"cut","detectedLanguage":"en","unresolvedSegments":[],"transactions":[]}'
          };
        }
      }
    };

    await assert.rejects(
      () => extractTransactionsFromAudio({
        audioBuffer: makeWebmBuffer(),
        mimeType: 'audio/webm',
        referenceDate: '2026-12-30',
        client: truncatedClient,
        config: { apiKey: 'mock', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }
      }),
      (err) => err instanceof VoiceExtractionError && err.code === 'TRUNCATED_PROVIDER_RESPONSE'
    );
  });

  it('exposes accurate completeness diagnostics fields', () => {
    const diag = buildExtractionDiagnostics({
      transcript: 'Ravi 500 cash. Ravi 500 cash.',
      transactions: [
        { sourceSegment: 'Ravi 500 cash', amount: 500, type: 'EXPENSE', needsReview: false, needsNameConfirmation: false, reviewReasons: [] },
        { sourceSegment: 'Ravi 500 cash', amount: null, type: null, needsReview: true, needsNameConfirmation: true, reviewReasons: ['MISSING_OR_AMBIGUOUS_AMOUNT', 'MISSING_OR_AMBIGUOUS_TYPE'] }
      ],
      unresolvedSegments: ['mumbled audio'],
      maxBatchSize: 50,
      truncationDetected: false
    });

    assert.equal(diag.totalCandidateCount, 3);
    assert.equal(diag.extractedTransactionCount, 2);
    assert.equal(diag.missingAmountCount, 1);
    assert.equal(diag.missingTypeCount, 1);
    assert.equal(diag.nameConfirmationCount, 1);
    assert.equal(diag.ambiguousTransactionCount, 1);
    assert.ok(diag.potentialInconsistencies.some((i) => i.code === 'DUPLICATE_SOURCE_SEGMENT'));
  });
});
