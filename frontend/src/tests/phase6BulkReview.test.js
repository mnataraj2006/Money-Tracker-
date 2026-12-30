import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_BULK_BATCH_SIZE,
  toPaise,
  fromPaise,
  createDraftFromExtracted,
  createManualDraft,
  getDraftWarnings,
  isDraftReady,
  computeDraftsSummary,
  countBatchDefaultTargets,
  applyBatchDefaults,
  buildBulkSavePayload,
  WARNING_CODE_TO_TRANSLATION_KEY
} from '../utils/bulkDraftValidation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrc = path.resolve(__dirname, '..');

const DEMO_BANKS = [
  { id: 'bank-demo-1', name: 'Demo SBI' },
  { id: 'bank-demo-2', name: 'Demo IOB' }
];

function makeExtracted(overrides = {}) {
  return {
    index: overrides.index ?? 0,
    sourceSegment: overrides.sourceSegment ?? 'Demo Milk 60 cash expense today',
    type: overrides.type !== undefined ? overrides.type : 'EXPENSE',
    amount: overrides.amount !== undefined ? overrides.amount : 60,
    rawName: overrides.rawName !== undefined ? overrides.rawName : 'Milk',
    matchedName: overrides.matchedName !== undefined ? overrides.matchedName : 'Milk',
    matchStatus: overrides.matchStatus ?? 'EXACT',
    matchMethod: overrides.matchMethod ?? 'EXACT_CANONICAL',
    matchScore: overrides.matchScore ?? 1,
    suggestedNames: overrides.suggestedNames ?? [],
    matchCandidates: overrides.matchCandidates ?? [],
    category: overrides.category ?? 'Groceries',
    paymentMethod: overrides.paymentMethod !== undefined ? overrides.paymentMethod : 'CASH',
    accountHint: overrides.accountHint ?? null,
    matchedAccountId: overrides.matchedAccountId ?? null,
    description: overrides.description ?? '',
    date: overrides.date !== undefined ? overrides.date : '2026-12-30',
    dateSource: overrides.dateSource ?? 'RELATIVE',
    referenceDate: '2026-12-30',
    ambiguityNotes: overrides.ambiguityNotes ?? [],
    reviewReasons: overrides.reviewReasons ?? [],
    staleAliasDetected: overrides.staleAliasDetected ?? false,
    transcriptAmount: overrides.transcriptAmount ?? null,
    calculatedAmount: overrides.calculatedAmount ?? null,
    calculation: overrides.calculation ?? null,
    isCorrection: overrides.isCorrection ?? false
  };
}

// =========================================================================
// 1. DRAFT SCALE, PAISE SUMMARY & EXCLUSION TESTS
// =========================================================================
describe('Phase 6 bulkDraftValidation', () => {
  it('creates, validates, and summarizes 1, 10, 25, 50, and >50 drafts without silent truncation', () => {
    for (const count of [1, 10, 25, 50, 53]) {
      const drafts = Array.from({ length: count }, (_, i) =>
        createDraftFromExtracted(
          makeExtracted({
            index: i,
            rawName: `Item ${i + 1}`,
            matchedName: `Item ${i + 1}`,
            amount: 100.1
          })
        )
      );
      const summary = computeDraftsSummary(drafts, DEMO_BANKS);
      assert.equal(summary.activeCount, count);
      assert.equal(summary.readyCount, count);
      assert.equal(summary.totalExpense, fromPaise(count * 10010));

      const payload = buildBulkSavePayload(drafts, DEMO_BANKS);
      assert.equal(payload.transactions.length, count);
      assert.equal(payload.exceedsBatchLimit, count > MAX_BULK_BATCH_SIZE);
    }
  });

  it('recalculates exact integer-paise totals on edits, type switches, add, remove, exclude, and cash withdrawal separation', () => {
    assert.equal(toPaise(0.1) + toPaise(0.2), 30);
    assert.equal(fromPaise(30), 0.3);

    const d1 = createDraftFromExtracted(makeExtracted({ type: 'INCOME', amount: 1000.1, rawName: 'Salary', matchedName: 'Salary' }));
    const d2 = createDraftFromExtracted(makeExtracted({ type: 'EXPENSE', amount: 250.2, rawName: 'Milk', matchedName: 'Milk' }));
    const d3 = createDraftFromExtracted(makeExtracted({ type: 'CASH_WITHDRAWAL', amount: 5000, rawName: 'Cash Withdrawal', matchedName: null, paymentMethod: null, matchedAccountId: 'bank-demo-1' }));
    const d4 = createDraftFromExtracted(makeExtracted({ type: null, amount: 750, rawName: 'Unclear', matchedName: null, matchStatus: 'NEW_NAME', paymentMethod: null, date: null }));

    const s1 = computeDraftsSummary([d1, d2, d3, d4], DEMO_BANKS);
    assert.equal(s1.totalIncome, 1000.1);
    assert.equal(s1.totalExpense, 250.2);
    assert.equal(s1.cashWithdrawalTotal, 5000);
    assert.equal(s1.unclassifiedAmount, 750);
    assert.equal(s1.needsReviewCount, 1);

    // Edit d2 amount & switch d2 to INCOME
    const editedD2 = { ...d2, amount: '300.90', type: 'INCOME', typeConfirmed: true };
    // Exclude d4
    const excludedD4 = { ...d4, excluded: true };
    // Add manual draft
    const manual = { ...createManualDraft(), type: 'EXPENSE', amount: '120', name: 'Tea', paymentMethod: 'CASH' };

    const s2 = computeDraftsSummary([d1, editedD2, d3, excludedD4, manual], DEMO_BANKS);
    assert.equal(s2.totalIncome, 1301);
    assert.equal(s2.totalExpense, 120);
    assert.equal(s2.cashWithdrawalTotal, 5000);
    assert.equal(s2.unclassifiedAmount, 0);
    assert.equal(s2.excludedCount, 1);
    assert.equal(s2.excludedAmount, 750);
    assert.equal(s2.activeCount, 4);
  });

  it('preserves canonical names, requires confirmation for SUGGESTED/AMBIGUOUS/NEW_NAME, and flags stale aliases', () => {
    const exact = createDraftFromExtracted(makeExtracted({ rawName: 'Ravi Salary', matchedName: 'Ravi Salary', matchStatus: 'EXACT' }));
    assert.equal(exact.name, 'Ravi Salary');
    assert.equal(exact.nameConfirmed, true);
    assert.equal(isDraftReady(exact, DEMO_BANKS), true);

    const alias = createDraftFromExtracted(makeExtracted({ rawName: 'Naitro', matchedName: 'Nitro', matchStatus: 'CONFIRMED_ALIAS' }));
    assert.equal(alias.name, 'Nitro');
    assert.equal(alias.nameConfirmed, true);

    const suggested = createDraftFromExtracted(
      makeExtracted({
        rawName: 'Ravi Sambalam',
        matchedName: null,
        matchStatus: 'SUGGESTED',
        suggestedNames: ['Ravi Salary'],
        reviewReasons: ['NAME_CONFIRMATION_REQUIRED']
      })
    );
    assert.equal(suggested.nameConfirmed, false);
    assert.ok(getDraftWarnings(suggested, DEMO_BANKS).includes('NAME_CONFIRMATION_REQUIRED'));

    // After explicit selection of canonical name, warning clears
    const confirmed = { ...suggested, name: 'Ravi Salary', nameConfirmed: true, matchStatus: 'EXACT' };
    assert.equal(getDraftWarnings(confirmed, DEMO_BANKS).includes('NAME_CONFIRMATION_REQUIRED'), false);

    // New name requires explicit confirmation
    const newItem = createDraftFromExtracted(
      makeExtracted({ rawName: 'Brand New Cafe', matchedName: null, matchStatus: 'NEW_NAME', reviewReasons: ['NEW_TRANSACTION_NAME'] })
    );
    assert.ok(getDraftWarnings(newItem, DEMO_BANKS).includes('NEW_TRANSACTION_NAME'));

    // Stale alias flagged until acknowledged & resolved
    const stale = createDraftFromExtracted(
      makeExtracted({
        rawName: 'Old Nick',
        matchedName: null,
        matchStatus: 'NEW_NAME',
        staleAliasDetected: true,
        reviewReasons: ['STALE_ALIAS_DETECTED', 'NEW_TRANSACTION_NAME']
      })
    );
    assert.ok(getDraftWarnings(stale, DEMO_BANKS).includes('STALE_ALIAS_DETECTED'));
  });

  it('keeps warnings persistent until underlying fields are corrected or explicitly confirmed', () => {
    const mismatch = createDraftFromExtracted(
      makeExtracted({
        amount: 500,
        transcriptAmount: 700,
        reviewReasons: ['AMOUNT_MISMATCH', 'AMBIGUOUS_CORRECTION']
      })
    );
    const w1 = getDraftWarnings(mismatch, DEMO_BANKS);
    assert.ok(w1.includes('AMOUNT_MISMATCH'));
    assert.ok(w1.includes('AMBIGUOUS_CORRECTION'));

    // Opening/closing row doesn't change draft -> warnings persist
    const w2 = getDraftWarnings({ ...mismatch }, DEMO_BANKS);
    assert.deepEqual(w2, w1);

    // Explicit confirmation clears warning
    const resolved = { ...mismatch, amount: '700', amountConfirmed: true, correctionConfirmed: true };
    assert.equal(getDraftWarnings(resolved, DEMO_BANKS).length, 0);

    // Missing bank account for UPI blocked
    const upiNoBank = createDraftFromExtracted(
      makeExtracted({ paymentMethod: 'UPI', matchedAccountId: null })
    );
    assert.ok(getDraftWarnings(upiNoBank, DEMO_BANKS).includes('MISSING_BANK_ACCOUNT_FOR_UPI'));

    // Foreign/non-owned bank ID blocked
    const upiForeignBank = createDraftFromExtracted(
      makeExtracted({ paymentMethod: 'UPI', matchedAccountId: 'other-users-bank' })
    );
    assert.ok(getDraftWarnings(upiForeignBank, DEMO_BANKS).includes('MISSING_BANK_ACCOUNT_FOR_UPI'));

    // Invalid decimal precision blocked
    const badAmount = { ...createDraftFromExtracted(makeExtracted()), amount: '10.999', amountConfirmed: true };
    assert.ok(getDraftWarnings(badAmount, DEMO_BANKS).includes('INVALID_AMOUNT'));
  });

  it('applies batch defaults only to unresolved fields by default and counts overwriteAll targets accurately', () => {
    const explicitRow = createDraftFromExtracted(
      makeExtracted({ date: '2026-12-28', type: 'INCOME', paymentMethod: 'UPI', matchedAccountId: 'bank-demo-1' })
    );
    const missingRow = createDraftFromExtracted(
      makeExtracted({ date: null, type: null, paymentMethod: null, matchedAccountId: null })
    );

    const defaults = { date: '2026-12-30', type: 'EXPENSE', paymentMethod: 'CASH' };

    assert.equal(countBatchDefaultTargets([explicitRow, missingRow], defaults, false), 1);
    assert.equal(countBatchDefaultTargets([explicitRow, missingRow], defaults, true), 2);

    const unresolvedResult = applyBatchDefaults([explicitRow, missingRow], defaults, { overwriteAll: false });
    assert.equal(unresolvedResult.modifiedCount, 1);
    // Explicit spoken row MUST remain untouched!
    assert.equal(unresolvedResult.drafts[0].date, '2026-12-28');
    assert.equal(unresolvedResult.drafts[0].type, 'INCOME');
    assert.equal(unresolvedResult.drafts[0].paymentMethod, 'UPI');
    // Unresolved row filled cleanly
    assert.equal(unresolvedResult.drafts[1].date, '2026-12-30');
    assert.equal(unresolvedResult.drafts[1].type, 'EXPENSE');
    assert.equal(unresolvedResult.drafts[1].paymentMethod, 'CASH');

    // Explicit overwriteAll updates both rows
    const allResult = applyBatchDefaults([explicitRow, missingRow], defaults, { overwriteAll: true });
    assert.equal(allResult.modifiedCount, 2);
    assert.equal(allResult.drafts[0].date, '2026-12-30');
    assert.equal(allResult.drafts[0].type, 'EXPENSE');
  });

  it('never merges repeated same-name drafts in prepared Phase 7 payload', () => {
    const drafts = [500, 750, 1200].map((amt, i) =>
      createDraftFromExtracted(makeExtracted({ index: i, rawName: 'Ravi', matchedName: 'Ravi', amount: amt }))
    );
    const payload = buildBulkSavePayload(drafts, DEMO_BANKS);
    assert.equal(payload.canSave, true);
    assert.equal(payload.transactions.length, 3);
    assert.deepEqual(payload.transactions.map((t) => t.amount), [500, 750, 1200]);
  });
});

// =========================================================================
// 2. COMPONENT, TRANSLATION, NAVIGATION & NO-PERSISTENCE SAFETY GUARDS
// =========================================================================
describe('Phase 6 UI integration and safety guarantees', () => {
  it('provides English and Tamil translations for every warning code', async () => {
    const { translations } = await import('../utils/translations.js');
    for (const [code, key] of Object.entries(WARNING_CODE_TO_TRANSLATION_KEY)) {
      assert.ok(translations.en[key], `Missing EN translation for ${code} (${key})`);
      assert.ok(translations.ta[key], `Missing TA translation for ${code} (${key})`);
    }
  });

  it('wires review UI cleanly, enforces NO transaction persistence in Phase 6, keeps alias learning explicit, and preserves single-entry mode', () => {
    const reviewSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'BulkTransactionReview.jsx'), 'utf8');
    const rowSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'VoiceTransactionRow.jsx'), 'utf8');
    const nameSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'VoiceNameConfirmation.jsx'), 'utf8');
    const recorderViewSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'BulkVoiceRecorderView.jsx'), 'utf8');
    const modalSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'VoiceEntryModal.jsx'), 'utf8');
    const homeSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'HomeScreen.jsx'), 'utf8');
    const expenseSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'AddExpenseScreen.jsx'), 'utf8');
    const incomeSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'AddIncomeScreen.jsx'), 'utf8');
    const passbookSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'SimplePassbookView.jsx'), 'utf8');

    // NEVER calls repeated single-transaction create() — uses Phase 7 atomic bulk save endpoint
    for (const src of [reviewSrc, rowSrc, nameSrc, recorderViewSrc]) {
      assert.equal(src.includes('transactionsAPI.create('), false);
      assert.equal(src.includes("localStorage.setItem('cashly_bulk_drafts"), false);
    }

    // Confirm & Save All gated by canOpenSaveConfirm + idempotencyKey + final confirmation
    assert.ok(reviewSrc.includes('disabled={!canOpenSaveConfirm}'));
    assert.ok(reviewSrc.includes('makeIdempotencyKey'));
    assert.ok(reviewSrc.includes('frozenSubmitRef'));
    assert.ok(recorderViewSrc.includes('transactionsAPI.createBulk'));

    // Explicit alias checkbox + conflict handling
    assert.ok(nameSrc.includes('rememberAlias'));
    assert.ok(nameSrc.includes('ALIAS_CONFLICT'));
    assert.ok(nameSrc.includes('replaceExisting'));

    // Record Again append / replace confirmation
    assert.ok(reviewSrc.includes('showRecordAgainDialog'));
    assert.ok(reviewSrc.includes('showReplaceConfirm'));

    // Nested Android back button priority & account-switch cleanup
    assert.ok(recorderViewSrc.includes('nestedReviewDismissRef'));
    assert.ok(recorderViewSrc.includes('ownerUserIdRef'));
    assert.ok(recorderViewSrc.includes('storage'));
    assert.ok(reviewSrc.includes('handleNestedDismiss'));

    // Single-entry screens untouched
    assert.ok(modalSrc.includes("mode = 'single'"));
    assert.ok(homeSrc.includes('mode="bulk"'));
    assert.equal(expenseSrc.includes('mode="bulk"'), false);
    assert.equal(incomeSrc.includes('mode="bulk"'), false);
    assert.equal(passbookSrc.includes('mode="bulk"'), false);
  });
});
