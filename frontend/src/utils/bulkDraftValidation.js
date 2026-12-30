/**
 * Pure Bulk Voice Draft Validation, Paise Summary & Batch Defaults Utilities (Phase 6).
 *
 * Guarantees:
 * - Safe integer-paise math (zero floating-point drift).
 * - Never silently overwrites explicitly spoken or manually confirmed values on batch default apply.
 * - Never drops records past the 50-transaction batch limit.
 * - Never persists transactions during Phase 6; exposes `buildBulkSavePayload` solely for Phase 7.
 * - Keeps CASH_WITHDRAWAL strictly separate from Income and Expense totals.
 */

import { getTodayDateStr, normalizeToIsoDate } from './dateUtils.js';

export const MAX_BULK_BATCH_SIZE = 50;
export const ALLOWED_TYPES = ['INCOME', 'EXPENSE', 'CASH_WITHDRAWAL'];
export const ALLOWED_PAYMENT_METHODS = ['CASH', 'UPI'];

export const DEFAULT_CATEGORIES = [
  'Vegetables',
  'Groceries',
  'Petrol',
  'Rent',
  'Peanut Candy',
  'Food',
  'Bills',
  'Salary',
  'Medical',
  'Transport',
  'Other'
];

// Human-readable translation keys for Phase 2/3/5 technical warning codes
export const WARNING_CODE_TO_TRANSLATION_KEY = {
  MISSING_OR_AMBIGUOUS_AMOUNT: 'warnMissingAmount',
  INVALID_AMOUNT: 'warnInvalidAmount',
  MISSING_OR_AMBIGUOUS_TYPE: 'warnMissingType',
  AMBIGUOUS_TYPE: 'warnAmbiguousType',
  CONFLICTING_HISTORICAL_TYPES: 'warnConflictingHistoricalTypes',
  MISSING_NAME: 'warnMissingName',
  NAME_CONFIRMATION_REQUIRED: 'warnNameConfirmation',
  AMBIGUOUS_NAME_MATCH: 'warnAmbiguousName',
  NEW_TRANSACTION_NAME: 'warnNewName',
  UNSPECIFIED_DATE: 'warnMissingDate',
  AMBIGUOUS_DATE: 'warnAmbiguousDate',
  INVALID_DATE: 'warnInvalidDate',
  MISSING_OR_AMBIGUOUS_PAYMENT_METHOD: 'warnMissingPaymentMethod',
  MISSING_BANK_ACCOUNT_FOR_UPI: 'warnMissingBankAccount',
  MISSING_BANK_ACCOUNT_FOR_WITHDRAWAL: 'warnMissingBankAccount',
  UNMATCHED_BANK_ACCOUNT: 'warnUnmatchedBankAccount',
  AMOUNT_MISMATCH: 'warnAmountMismatch',
  ARITHMETIC_MISMATCH: 'warnArithmeticMismatch',
  INVALID_ARITHMETIC_RESULT: 'warnInvalidArithmetic',
  AMBIGUOUS_CORRECTION: 'warnAmbiguousCorrection',
  STALE_ALIAS_DETECTED: 'warnStaleAlias',
  MISSING_SOURCE_SEGMENT: 'warnMissingSourceSegment',
  PROVIDER_AMBIGUITY_NOTE: 'warnProviderNote',
  POSSIBLE_OMITTED_SEGMENT: 'warnPossibleOmitted',
  BATCH_LIMIT_EXCEEDED: 'warnBatchLimit'
};

/**
 * Exact integer paise parser (max 2 decimal places).
 * Returns null if invalid, non-finite, or > 2 decimals.
 */
export function toPaise(val) {
  if (val === null || val === undefined || val === '') return null;
  const str = String(val).trim();
  if (!str) return null;
  const match = str.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (match) {
    const sign = match[1] === '-' ? -1 : 1;
    const whole = Number(match[2]);
    const fracRaw = match[3] || '';
    if (fracRaw.length > 2) return null;
    const paise = sign * (whole * 100 + Number(fracRaw.padEnd(2, '0')));
    return Number.isSafeInteger(paise) ? paise : null;
  }
  const num = Number(str);
  if (!Number.isFinite(num)) return null;
  const scaled = num * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6) return null;
  return Number.isSafeInteger(rounded) ? rounded : null;
}

export function fromPaise(paise) {
  if (!Number.isSafeInteger(paise)) return 0;
  return Number((paise / 100).toFixed(2));
}

export function isValidIsoCalendarDate(val) {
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

let draftCounter = 0;
function makeDraftId() {
  draftCounter += 1;
  return `draft_${Date.now()}_${draftCounter}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Converts a Phase 5 extraction response item into an editable Phase 6 draft.
 * Preserves ALL original metadata & sourceSegment verbatim.
 */
export function createDraftFromExtracted(tx, fallbackRefDate = null) {
  const rawName = (tx.rawName || '').trim();
  const matchedName = tx.matchedName || null;
  const isAutoMatched =
    (tx.matchStatus === 'EXACT' || tx.matchStatus === 'CONFIRMED_ALIAS') &&
    Boolean(matchedName);

  const effectiveName =
    tx.type === 'CASH_WITHDRAWAL'
      ? 'Cash Withdrawal'
      : isAutoMatched
        ? matchedName
        : rawName;

  const initialWarnings = Array.isArray(tx.reviewReasons) ? [...tx.reviewReasons] : [];

  return {
    id: makeDraftId(),
    sourceIndex: tx.index ?? null,
    sourceSegment: tx.sourceSegment || '',
    excluded: false,
    isManual: false,

    // Editable financial fields
    type: tx.type || null,
    amount: tx.amount !== null && tx.amount !== undefined ? String(tx.amount) : '',
    name: effectiveName,
    category: tx.category || '',
    paymentMethod: tx.paymentMethod || null,
    accountId: tx.matchedAccountId || '',
    accountHint: tx.accountHint || null,
    date: tx.date && isValidIsoCalendarDate(tx.date) ? tx.date : '',
    description: tx.description || '',

    // Original extracted provenance (never lost when user edits)
    rawName,
    originalMatchedName: matchedName,
    matchStatus: tx.matchStatus || 'NEW_NAME',
    matchMethod: tx.matchMethod || 'NONE',
    matchScore: tx.matchScore ?? 0,
    suggestedNames: Array.isArray(tx.suggestedNames) ? [...tx.suggestedNames] : [],
    matchCandidates: Array.isArray(tx.matchCandidates) ? [...tx.matchCandidates] : [],
    suggestedCategory: tx.suggestedCategory || null,
    suggestedType: tx.suggestedType || null,
    staleAliasDetected: Boolean(tx.staleAliasDetected),

    // Explicit confirmation flags (warnings persist until fixed or explicitly confirmed!)
    nameConfirmed: tx.type === 'CASH_WITHDRAWAL' || isAutoMatched,
    amountConfirmed: false,
    typeConfirmed: false,
    correctionConfirmed: false,
    staleAliasAcknowledged: false,
    aliasSavedFor: null, // Canonical name if user saved pronunciation alias this session

    // Provenance for batch defaults ("unresolved only" protection!)
    dateSource: tx.dateSource || (tx.date ? 'EXPLICIT' : 'UNSPECIFIED'),
    explicitlyEdited: {
      type: false,
      paymentMethod: false,
      date: false,
      accountId: false
    },

    // Diagnostics from Phase 5
    transcriptAmount: tx.transcriptAmount ?? null,
    calculatedAmount: tx.calculatedAmount ?? null,
    calculation: tx.calculation || null,
    isCorrection: Boolean(tx.isCorrection),
    ambiguityNotes: Array.isArray(tx.ambiguityNotes) ? [...tx.ambiguityNotes] : [],
    originalReviewReasons: initialWarnings,
    referenceDate: tx.referenceDate || fallbackRefDate || getTodayDateStr()
  };
}

/**
 * Creates a blank manual draft (or pre-filled from an unresolved source segment).
 */
export function createManualDraft({ sourceSegment = '', referenceDate = null } = {}) {
  const today = referenceDate || getTodayDateStr();
  return {
    id: makeDraftId(),
    sourceIndex: null,
    sourceSegment: sourceSegment || '',
    excluded: false,
    isManual: true,

    type: null,
    amount: '',
    name: '',
    category: '',
    paymentMethod: null,
    accountId: '',
    accountHint: null,
    date: today,
    description: '',

    rawName: '',
    originalMatchedName: null,
    matchStatus: 'NEW_NAME',
    matchMethod: 'NONE',
    matchScore: 0,
    suggestedNames: [],
    matchCandidates: [],
    suggestedCategory: null,
    suggestedType: null,
    staleAliasDetected: false,

    nameConfirmed: true,
    amountConfirmed: false,
    typeConfirmed: false,
    correctionConfirmed: false,
    staleAliasAcknowledged: false,
    aliasSavedFor: null,

    dateSource: 'MANUAL',
    explicitlyEdited: {
      type: false,
      paymentMethod: false,
      date: false,
      accountId: false
    },

    transcriptAmount: null,
    calculatedAmount: null,
    calculation: null,
    isCorrection: false,
    ambiguityNotes: [],
    originalReviewReasons: [],
    referenceDate: today
  };
}

/**
 * Computes active validation warnings for a single draft.
 * Warnings NEVER disappear just by opening/closing a row — only when the
 * underlying field is valid or explicitly confirmed.
 */
export function getDraftWarnings(draft, bankAccounts = []) {
  if (!draft || draft.excluded) return [];
  const warnings = [];
  const add = (code) => {
    if (!warnings.includes(code)) warnings.push(code);
  };

  const bankIds = new Set((Array.isArray(bankAccounts) ? bankAccounts : []).map((b) => String(b.id)));
  const orig = new Set(draft.originalReviewReasons || []);

  // 1. Type validation
  if (!draft.type || !ALLOWED_TYPES.includes(draft.type)) {
    add('MISSING_OR_AMBIGUOUS_TYPE');
  } else if (!draft.typeConfirmed) {
    if (orig.has('AMBIGUOUS_TYPE')) add('AMBIGUOUS_TYPE');
    if (orig.has('CONFLICTING_HISTORICAL_TYPES') && !draft.explicitlyEdited?.type) {
      add('CONFLICTING_HISTORICAL_TYPES');
    }
  }

  // 2. Amount validation (finite positive, max 2 decimals)
  const paise = toPaise(draft.amount);
  if (draft.amount === '' || draft.amount === null || draft.amount === undefined) {
    add('MISSING_OR_AMBIGUOUS_AMOUNT');
  } else if (paise === null || paise <= 0) {
    add('INVALID_AMOUNT');
  } else if (!draft.amountConfirmed) {
    if (orig.has('AMOUNT_MISMATCH')) add('AMOUNT_MISMATCH');
    if (orig.has('ARITHMETIC_MISMATCH')) add('ARITHMETIC_MISMATCH');
    if (orig.has('INVALID_ARITHMETIC_RESULT')) add('INVALID_ARITHMETIC_RESULT');
  }

  if (orig.has('AMBIGUOUS_CORRECTION') && !draft.correctionConfirmed) {
    add('AMBIGUOUS_CORRECTION');
  }

  // 3. Name confirmation
  if (draft.type !== 'CASH_WITHDRAWAL') {
    if (!draft.name || !draft.name.trim()) {
      add('MISSING_NAME');
    } else if (!draft.nameConfirmed) {
      if (draft.staleAliasDetected && !draft.staleAliasAcknowledged) {
        add('STALE_ALIAS_DETECTED');
      }
      if (draft.matchStatus === 'AMBIGUOUS') add('AMBIGUOUS_NAME_MATCH');
      else if (draft.matchStatus === 'SUGGESTED') add('NAME_CONFIRMATION_REQUIRED');
      else if (draft.matchStatus === 'NEW_NAME') add('NEW_TRANSACTION_NAME');
    }
  }

  // 4. Payment method & Bank Account ownership
  if (draft.type === 'CASH_WITHDRAWAL') {
    if (!draft.accountId || draft.accountId === 'CASH' || !bankIds.has(String(draft.accountId))) {
      add('MISSING_BANK_ACCOUNT_FOR_WITHDRAWAL');
    }
  } else {
    if (!draft.paymentMethod || !ALLOWED_PAYMENT_METHODS.includes(draft.paymentMethod)) {
      add('MISSING_OR_AMBIGUOUS_PAYMENT_METHOD');
    } else if (draft.paymentMethod === 'UPI') {
      if (!draft.accountId || draft.accountId === 'CASH' || !bankIds.has(String(draft.accountId))) {
        add(orig.has('UNMATCHED_BANK_ACCOUNT') && !draft.accountId ? 'UNMATCHED_BANK_ACCOUNT' : 'MISSING_BANK_ACCOUNT_FOR_UPI');
      }
    }
  }

  // 5. Date validation
  if (!draft.date || !String(draft.date).trim()) {
    add('UNSPECIFIED_DATE');
  } else if (!isValidIsoCalendarDate(draft.date)) {
    add('INVALID_DATE');
  }

  return warnings;
}

export function isDraftReady(draft, bankAccounts = []) {
  if (!draft || draft.excluded) return false;
  return getDraftWarnings(draft, bankAccounts).length === 0;
}

/**
 * Safe integer-paise summary recomputed immediately on every draft change.
 * Never trusts Gemini's original summary once the user edits drafts.
 */
export function computeDraftsSummary(drafts = [], bankAccounts = []) {
  let incomePaise = 0;
  let expensePaise = 0;
  let unclassifiedPaise = 0;
  let withdrawalPaise = 0;
  let excludedPaise = 0;

  let activeCount = 0;
  let excludedCount = 0;
  let readyCount = 0;
  let needsReviewCount = 0;

  for (const draft of Array.isArray(drafts) ? drafts : []) {
    const paise = toPaise(draft.amount);
    const validPaise = paise !== null && paise > 0 ? paise : 0;

    if (draft.excluded) {
      excludedCount += 1;
      excludedPaise += validPaise;
      continue;
    }

    activeCount += 1;
    const warnings = getDraftWarnings(draft, bankAccounts);
    if (warnings.length === 0) {
      readyCount += 1;
    } else {
      needsReviewCount += 1;
    }

    if (validPaise <= 0) continue;

    if (draft.type === 'INCOME') {
      incomePaise += validPaise;
    } else if (draft.type === 'EXPENSE') {
      expensePaise += validPaise;
    } else if (draft.type === 'CASH_WITHDRAWAL') {
      withdrawalPaise += validPaise;
    } else {
      unclassifiedPaise += validPaise;
    }
  }

  return {
    totalIncome: fromPaise(incomePaise),
    totalExpense: fromPaise(expensePaise),
    unclassifiedAmount: fromPaise(unclassifiedPaise),
    cashWithdrawalTotal: fromPaise(withdrawalPaise),
    excludedAmount: fromPaise(excludedPaise),
    activeCount,
    excludedCount,
    readyCount,
    needsReviewCount
  };
}

/**
 * Counts how many active drafts would change under a batch default application.
 */
export function countBatchDefaultTargets(drafts = [], defaults = {}, overwriteAll = false) {
  let count = 0;
  for (const draft of Array.isArray(drafts) ? drafts : []) {
    if (draft.excluded) continue;
    if (wouldBatchDefaultModify(draft, defaults, overwriteAll)) {
      count += 1;
    }
  }
  return count;
}

function wouldBatchDefaultModify(draft, defaults, overwriteAll) {
  if (defaults.date && isValidIsoCalendarDate(defaults.date)) {
    const unresolved = !draft.date || !isValidIsoCalendarDate(draft.date);
    if ((overwriteAll || unresolved) && draft.date !== defaults.date) return true;
  }
  if (defaults.type && ALLOWED_TYPES.includes(defaults.type)) {
    const unresolved = !draft.type;
    if ((overwriteAll || unresolved) && draft.type !== defaults.type) return true;
  }
  if (defaults.paymentMethod && ALLOWED_PAYMENT_METHODS.includes(defaults.paymentMethod)) {
    if (draft.type !== 'CASH_WITHDRAWAL') {
      const unresolved = !draft.paymentMethod;
      if ((overwriteAll || unresolved) && draft.paymentMethod !== defaults.paymentMethod) return true;
    }
  }
  if (defaults.accountId) {
    const appliesToRow =
      draft.type === 'CASH_WITHDRAWAL' ||
      draft.paymentMethod === 'UPI' ||
      (!draft.paymentMethod && defaults.paymentMethod === 'UPI');
    if (appliesToRow) {
      const unresolved = !draft.accountId || draft.accountId === 'CASH';
      if ((overwriteAll || unresolved) && draft.accountId !== defaults.accountId) return true;
    }
  }
  return false;
}

/**
 * Applies batch defaults to unresolved fields only (default) or to all active rows
 * when the user explicitly confirms overwriteAll=true.
 */
export function applyBatchDefaults(drafts = [], defaults = {}, { overwriteAll = false } = {}) {
  let modifiedCount = 0;

  const updated = (Array.isArray(drafts) ? drafts : []).map((draft) => {
    if (draft.excluded) return draft;
    let changed = false;
    const next = { ...draft, explicitlyEdited: { ...(draft.explicitlyEdited || {}) } };

    if (defaults.date && isValidIsoCalendarDate(defaults.date)) {
      const unresolved = !next.date || !isValidIsoCalendarDate(next.date);
      if ((overwriteAll || unresolved) && next.date !== defaults.date) {
        next.date = defaults.date;
        next.dateSource = 'BATCH_DEFAULT';
        changed = true;
      }
    }

    if (defaults.type && ALLOWED_TYPES.includes(defaults.type)) {
      const unresolved = !next.type;
      if ((overwriteAll || unresolved) && next.type !== defaults.type) {
        next.type = defaults.type;
        if (overwriteAll) next.typeConfirmed = true;
        if (defaults.type === 'CASH_WITHDRAWAL') {
          next.name = 'Cash Withdrawal';
          next.nameConfirmed = true;
          next.paymentMethod = null;
        }
        changed = true;
      }
    }

    if (defaults.paymentMethod && ALLOWED_PAYMENT_METHODS.includes(defaults.paymentMethod)) {
      if (next.type !== 'CASH_WITHDRAWAL') {
        const unresolved = !next.paymentMethod;
        if ((overwriteAll || unresolved) && next.paymentMethod !== defaults.paymentMethod) {
          next.paymentMethod = defaults.paymentMethod;
          if (defaults.paymentMethod === 'CASH') {
            next.accountId = 'CASH';
          } else if (next.accountId === 'CASH') {
            next.accountId = '';
          }
          changed = true;
        }
      }
    }

    if (defaults.accountId) {
      const appliesToRow = next.type === 'CASH_WITHDRAWAL' || next.paymentMethod === 'UPI';
      if (appliesToRow) {
        const unresolved = !next.accountId || next.accountId === 'CASH';
        if ((overwriteAll || unresolved) && next.accountId !== defaults.accountId) {
          next.accountId = defaults.accountId;
          changed = true;
        }
      }
    }

    if (changed) modifiedCount += 1;
    return changed ? next : draft;
  });

  return { drafts: updated, modifiedCount };
}

/**
 * Prepares a strictly validated payload interface for Phase 7 (`POST /api/transactions/bulk`).
 * NEVER sends any request during Phase 6!
 */
export function buildBulkSavePayload(drafts = [], bankAccounts = []) {
  const readyTransactions = [];
  const blockingIssues = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const d = drafts[i];
    if (d.excluded) continue;

    const warnings = getDraftWarnings(d, bankAccounts);
    if (warnings.length > 0) {
      blockingIssues.push({ draftId: d.id, index: i, warnings });
      continue;
    }

    const amountPaise = toPaise(d.amount);
    readyTransactions.push({
      clientDraftId: d.id,
      type: d.type,
      amount: fromPaise(amountPaise),
      transactionName: d.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : d.name.trim(),
      name: d.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : d.name.trim(),
      category: d.type === 'CASH_WITHDRAWAL' ? '' : (d.category || '').trim(),
      paymentMethod: d.type === 'CASH_WITHDRAWAL' ? 'BANK' : d.paymentMethod,
      accountId:
        d.type === 'CASH_WITHDRAWAL'
          ? d.accountId
          : d.paymentMethod === 'CASH'
            ? 'CASH'
            : d.accountId,
      description: (d.description || '').trim(),
      date: normalizeToIsoDate(d.date) || d.date,
      sourceSegment: d.sourceSegment || ''
    });
  }

  return {
    canSave: readyTransactions.length > 0 && blockingIssues.length === 0,
    exceedsBatchLimit: readyTransactions.length > MAX_BULK_BATCH_SIZE,
    transactions: readyTransactions,
    blockingIssues
  };
}
