/**
 * Deterministic Financial Extraction, Validation & Diagnostics Utilities (Phase 5).
 *
 * Reuses existing Cashly Tamil/English parsers & dictionaries directly from:
 *   - frontend/src/utils/tamilNumberParser.js
 *   - frontend/src/utils/transcriptNormalizer.js
 *
 * Extends them thinly (without duplicating or conflicting with existing maps) for:
 *   - Tamil spelling/fraction variants (e.g. இருபத்தி, ஒன்றரை லட்சம்)
 *   - Tanglish spoken numbers (e.g. rendu aayiram, anju nooru, pathu aayiram)
 *   - Compound English & K suffixes (e.g. one lakh twenty-five thousand, twenty-five K)
 *   - Safe deterministic arithmetic in integer paise (NO eval() ever)
 *   - Spoken correction verification & AMOUNT_MISMATCH flagging
 *   - Extraction completeness & omission diagnostics
 *   - Exact paise-based financial summary totals
 *
 * NOTE: Cross-checking amounts against `sourceSegment` detects extraction /
 * hallucination discrepancies relative to the transcript, NOT every upstream
 * speech-recognition error in the audio itself.
 */

const path = require('path');

// Reuse existing Cashly parsers & dictionaries directly (Node 22 native require(esm))
const sharedNumberParser = require(path.resolve(__dirname, '../../frontend/src/utils/tamilNumberParser.js'));
const sharedNormalizer = require(path.resolve(__dirname, '../../frontend/src/utils/transcriptNormalizer.js'));

const { parseTamilAndEnglishNumbers, ENGLISH_NUMBER_WORDS_MAP } = sharedNumberParser;
const { CATEGORY_ALIASES, EXPENSE_KEYWORDS, INCOME_KEYWORDS } = sharedNormalizer;

// Thin Tanglish number dictionary extending existing ENGLISH/TAMIL maps
const TANGLISH_WORD_VALUES = {
  onnu: 1, ondru: 1, oru: 1,
  rendu: 2, irandu: 2,
  moonu: 3, moondru: 3,
  naalu: 4, naangu: 4, nalu: 4,
  anju: 5, ainthu: 5, aynthu: 5,
  aaru: 6, aru: 6,
  ezhu: 7, elu: 7,
  ettu: 8,
  onbadhu: 9, onpathu: 9, ombadhu: 9,
  pathu: 10, paththu: 10,
  pathinonnu: 11, pathinondru: 11,
  pannirendu: 12,
  pathimoonu: 13,
  pathinaalu: 14,
  pathinanju: 15, pathinainthu: 15,
  pathinaaru: 16,
  pathinezhu: 17,
  pathinettu: 18,
  pathonbadhu: 19,
  irubathu: 20, irupathu: 20, iruvathu: 20,
  muppathu: 30, muppadhu: 30,
  naapathu: 40, naappathu: 40, naarpathu: 40,
  aimbathu: 50, aimpathu: 50, ambathu: 50,
  arubathu: 60, arupathu: 60,
  ezhubathu: 70, elupathu: 70,
  enbathu: 80, enpathu: 80,
  thonnooru: 90,
  nooru: 100, noor: 100,
  irunooru: 200,
  munnooru: 300,
  naanooru: 400,
  ainnooru: 500, ainooru: 500, anjunooru: 500,
  arunooru: 600,
  ezhunooru: 700, elunooru: 700,
  ennooru: 800,
  thollayiram: 900,
  aayiram: 1000, ayiram: 1000,
  latcham: 100000, laksham: 100000, lac: 100000, lacs: 100000,
  kodi: 10000000,
  // Half/fractional spoken prefixes
  arai: 0.5,
  ondrarai: 1.5,
  rendarai: 2.5,
  moonrarai: 3.5,
  naalarai: 4.5,
  anjarai: 5.5,
  k: 1000
};

// Tamil fractional word prefixes (e.g. ஒன்றரை லட்சம் = 1.5 * 100000 = 150000)
const TAMIL_HALF_MULTIPLIERS = [
  ['ஒன்றரை', 1.5],
  ['ஒன்னரை', 1.5],
  ['இரண்டரை', 2.5],
  ['ரெண்டரை', 2.5],
  ['மூன்றரை', 3.5],
  ['மூணரை', 3.5],
  ['நான்கரை', 4.5],
  ['நாலரை', 4.5],
  ['ஐந்தரை', 5.5],
  ['அஞ்சரை', 5.5],
  ['ஆறரை', 6.5],
  ['ஏழரை', 7.5],
  ['எட்டரை', 8.5],
  ['ஒன்பதரை', 9.5],
  ['பத்தரை', 10.5],
  ['அரை', 0.5]
];

const TAMIL_SCALE_WORDS = [
  ['கோடி', 10000000],
  ['லட்சம்', 100000],
  ['லக்ஷம்', 100000],
  ['லட்ச', 100000],
  ['ஆயிரம்', 1000],
  ['ஆயிர', 1000],
  ['நூறு', 100]
];

const CORRECTION_MARKERS = [
  'sorry',
  'actually',
  'i mean',
  'make it',
  'correction',
  'wait no',
  'no,',
  'no ',
  'இல்லை',
  'இல்லப்பா',
  'இல்ல',
  'சாரி',
  'தப்பு',
  'மாற்றி',
  'alla'
];

const EXTRA_INCOME_TERMS = [
  'varavu', 'varavu', 'vanthuchu', 'vandhuchu', 'kidaichathu', 'kedaichathu',
  'received', 'got', 'credited', 'refund', 'deposit', 'earned'
];
const EXTRA_EXPENSE_TERMS = [
  'selavu', 'kattinen', 'kattunen', 'koduthen', 'vaanginen', 'vaangunen',
  'paid', 'spent', 'bought', 'purchase', 'debited', 'charged', 'sent to'
];

// ---- EXACT INTEGER PAISE ARITHMETIC ----

/**
 * Converts a finite INR numeric value to exact integer paise without floating-point drift.
 * Returns null if invalid, non-finite, or has more than 2 decimal places.
 */
function toPaise(amount) {
  if (amount === null || amount === undefined || amount === '') return null;
  const num = Number(amount);
  if (!Number.isFinite(num)) return null;

  const str = String(amount).trim();
  const match = str.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (match) {
    const sign = match[1] === '-' ? -1 : 1;
    const whole = Number(match[2]);
    const fracRaw = match[3] || '';
    if (fracRaw.length > 2) return null; // Enforce max 2 decimal places (paise)
    const frac = fracRaw.padEnd(2, '0');
    const paise = sign * (whole * 100 + Number(frac));
    return Number.isSafeInteger(paise) ? paise : null;
  }

  // Scientific notation fallback (check precision)
  const scaled = num * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6) return null;
  return Number.isSafeInteger(rounded) ? rounded : null;
}

function fromPaise(paise) {
  if (!Number.isSafeInteger(paise)) return 0;
  return Number((paise / 100).toFixed(2));
}

function isValidPositiveAmount(amount) {
  const paise = toPaise(amount);
  return paise !== null && paise > 0;
}

// ---- TAMIL / TANGLISH / ENGLISH NUMBER EXTRACTION ----

/**
 * Normalizes colloquial Tamil spelling variants & English hyphenated numbers
 * prior to reusing tamilNumberParser.js.
 */
function normalizeSpokenNumberVariants(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .normalize('NFC')
    // Colloquial Tamil tens prefixes not present in base map
    .replace(/இருபத்தி\s*/g, 'இருபத்து ')
    .replace(/முப்பத்தி\s*/g, 'முப்பது ')
    .replace(/நாற்பத்தி\s*/g, 'நாற்பது ')
    .replace(/ஐம்பத்தி\s*/g, 'ஐம்பது ')
    .replace(/அறுபத்தி\s*/g, 'அறுபது ')
    .replace(/எழுபத்தி\s*/g, 'எழுபது ')
    .replace(/எண்பத்தி\s*/g, 'எண்பது ')
    .replace(/தொண்ணூற்றி\s*/g, 'தொண்ணூற்று ')
    // Hyphenated English numbers ("twenty-five" -> "twenty five")
    .replace(/([a-zA-Z])-([a-zA-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses compound English / Tanglish number phrases across a string into an ordered
 * array of numeric values (e.g. "one lakh twenty-five thousand" -> [125000],
 * "rendu aayiram" -> [2000], "twenty-five k" -> [25000], "500 plus 750" -> [500, 750]).
 */
function parseCompoundWordNumbers(text) {
  const normalized = normalizeSpokenNumberVariants(text).toLowerCase();
  const tokens = normalized
    .replace(/[₹,;:!?()[\]{}"]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const combinedDict = { ...ENGLISH_NUMBER_WORDS_MAP, ...TANGLISH_WORD_VALUES };
  const results = [];

  let i = 0;
  while (i < tokens.length) {
    // Handle English "one and a half lakh/thousand"
    if (
      combinedDict[tokens[i]] !== undefined &&
      tokens[i + 1] === 'and' &&
      tokens[i + 2] === 'a' &&
      tokens[i + 3] === 'half' &&
      combinedDict[tokens[i + 4]] >= 100
    ) {
      results.push((combinedDict[tokens[i]] + 0.5) * combinedDict[tokens[i + 4]]);
      i += 5;
      continue;
    }

    // Check Tamil fractional pattern (e.g. "ஒன்றரை லட்சம்")
    const halfMatch = TAMIL_HALF_MULTIPLIERS.find(([w]) => tokens[i] === w);
    if (halfMatch && tokens[i + 1]) {
      const scaleMatch = TAMIL_SCALE_WORDS.find(([w]) => tokens[i + 1] === w || tokens[i + 1].startsWith(w));
      if (scaleMatch) {
        results.push(halfMatch[1] * scaleMatch[1]);
        i += 2;
        continue;
      }
    }

    // Check if current token starts a digit or English/Tanglish number run
    const isDigit = /^\d+(?:\.\d+)?$/.test(tokens[i]);
    const isWordNum = combinedDict[tokens[i]] !== undefined;

    if (!isDigit && !isWordNum) {
      i += 1;
      continue;
    }

    let total = 0;
    let current = 0;
    let consumed = false;

    while (i < tokens.length) {
      const tok = tokens[i];
      if (/^\d+(?:\.\d+)?$/.test(tok)) {
        // Standalone digit after a completed number breaks into a separate number
        if (consumed && current === 0 && total === 0) break;
        if (consumed && (current > 0 || total > 0)) break;
        current = Number(tok);
        consumed = true;
        i += 1;
        continue;
      }

      if (combinedDict[tok] !== undefined) {
        const val = combinedDict[tok];
        consumed = true;
        if (val === 100) {
          current = (current === 0 ? 1 : current) * 100;
        } else if (val >= 1000) {
          total += (current === 0 ? 1 : current) * val;
          current = 0;
        } else if (val < 1 && val > 0) {
          // Fractional "arai" before scale word
          current = current === 0 ? val : current + val;
        } else {
          // Two independent small numbers back-to-back without scale break
          if (current >= 100) {
            current += val;
          } else if (current >= 20 && current % 10 === 0 && val < 10) {
            current += val;
          } else if (current === 0) {
            current = val;
          } else {
            break;
          }
        }
        i += 1;
        continue;
      }

      // Skip "and" only when followed immediately by another number word
      if (tok === 'and' && tokens[i + 1] && combinedDict[tokens[i + 1]] !== undefined && (total > 0 || current >= 100)) {
        i += 1;
        continue;
      }

      break;
    }

    const value = total + current;
    if (consumed && Number.isFinite(value) && value > 0) {
      results.push(value);
    }
  }

  return results;
}

/**
 * Extracts all spoken monetary amounts from a Tamil, English, or Tanglish segment.
 * Reuses Cashly's existing tamilNumberParser.js and extends it for missing variants.
 */
function extractAmountsFromSegment(text) {
  if (!text || typeof text !== 'string') return [];

  const normalized = normalizeSpokenNumberVariants(text);

  // 1. Check Tamil fractional phrases first (e.g. "ஒன்றரை லட்சம்" -> 150000)
  const fractionalValues = [];
  let strippedForBase = normalized;
  for (const [halfWord, halfVal] of TAMIL_HALF_MULTIPLIERS) {
    for (const [scaleWord, scaleVal] of TAMIL_SCALE_WORDS) {
      const re = new RegExp(`${halfWord}\\s+${scaleWord}`, 'g');
      if (re.test(strippedForBase)) {
        fractionalValues.push(halfVal * scaleVal);
        strippedForBase = strippedForBase.replace(re, ' ');
      }
    }
  }
  if (fractionalValues.length > 0 && parseTamilAndEnglishNumbers(strippedForBase).length === 0 && parseCompoundWordNumbers(strippedForBase).length === 0) {
    return fractionalValues;
  }

  // 2. Check compound Tamil tens + thousands (e.g. "இருபத்து ஐந்தாயிரம்" -> 25000)
  const tamilCompoundMatches = [];
  const tensPairs = [
    ['இருபத்து', 20],
    ['முப்பத்து', 30],
    ['நாற்பத்து', 40],
    ['ஐம்பத்து', 50],
    ['அறுபத்து', 60],
    ['எழுபத்து', 70],
    ['எண்பத்து', 80],
    ['தொண்ணூற்று', 90]
  ];
  const singleThousands = [
    ['ஒன்பதாயிரம்', 9000], ['எட்டாயிரம்', 8000], ['ஏழாயிரம்', 7000],
    ['ஆறாயிரம்', 6000], ['ஐந்தாயிரம்', 5000], ['ஐயாயிரம்', 5000],
    ['அஞ்சாயிரம்', 5000], ['நான்காயிரம்', 4000], ['மூன்றாயிரம்', 3000],
    ['இரண்டாயிரம்', 2000], ['ரெண்டாயிரம்', 2000], ['ஆயிரம்', 1000]
  ];
  for (const [tp, tv] of tensPairs) {
    for (const [sw, sv] of singleThousands) {
      const re = new RegExp(`${tp}\\s*${sw}`, 'g');
      if (re.test(strippedForBase)) {
        tamilCompoundMatches.push(tv * 1000 + sv);
        strippedForBase = strippedForBase.replace(re, ' ');
      }
    }
  }

  // 3. Compound English/Tanglish phrase parser
  const compoundResults = parseCompoundWordNumbers(strippedForBase);

  // 4. Existing Cashly tamilNumberParser.js (handles standard Tamil script & digits)
  const baseResults = parseTamilAndEnglishNumbers(strippedForBase);

  if (fractionalValues.length > 0 || tamilCompoundMatches.length > 0) {
    return [...fractionalValues, ...tamilCompoundMatches, ...compoundResults];
  }

  // Prefer compound phrase parser when it yields richer combined numbers
  // (e.g. "one lakh twenty-five thousand" -> [125000] instead of [100000, 5000])
  if (compoundResults.length > 0) {
    if (baseResults.length === 0) return compoundResults;
    // If single Tamil compound word (e.g. "பத்தாயிரம்") wasn't parsed by English/Tanglish parser, use baseResults
    if (compoundResults.length === 1 && baseResults.length === 1 && compoundResults[0] === baseResults[0]) {
      return baseResults;
    }
    if (compoundResults[0] >= baseResults[0]) {
      return compoundResults;
    }
  }

  return baseResults;
}

// ---- SAFE DETERMINISTIC ARITHMETIC (NO eval()) ----

/**
 * Evaluates explicit addition/subtraction arithmetic strictly in integer paise.
 * Never uses eval() or arbitrary expression execution.
 */
function evaluateSafeArithmetic(calc) {
  if (!calc || typeof calc !== 'object') {
    return { ok: false, reason: 'INVALID_CALCULATION_OBJECT' };
  }

  const operands = Array.isArray(calc.operands) ? calc.operands : [];
  const operators = Array.isArray(calc.operators) ? calc.operators : [];

  if (operands.length < 2 || operands.length > 20) {
    return { ok: false, reason: 'INVALID_ARITHMETIC_OPERANDS' };
  }
  if (operators.length !== operands.length - 1) {
    return { ok: false, reason: 'INVALID_ARITHMETIC_OPERATORS' };
  }

  const operandPaise = [];
  for (const op of operands) {
    const p = toPaise(op);
    if (p === null || p <= 0) {
      return { ok: false, reason: 'INVALID_ARITHMETIC_OPERAND' };
    }
    operandPaise.push(p);
  }

  let runningPaise = operandPaise[0];
  const normalizedOps = [];
  for (let i = 0; i < operators.length; i += 1) {
    const op = String(operators[i] || '').trim();
    if (op !== '+' && op !== '-') {
      return { ok: false, reason: 'UNSUPPORTED_ARITHMETIC_OPERATOR' };
    }
    normalizedOps.push(op);
    runningPaise = op === '+' ? runningPaise + operandPaise[i + 1] : runningPaise - operandPaise[i + 1];
    if (!Number.isSafeInteger(runningPaise)) {
      return { ok: false, reason: 'ARITHMETIC_OVERFLOW' };
    }
  }

  if (runningPaise <= 0) {
    return { ok: false, reason: 'NON_POSITIVE_ARITHMETIC_RESULT', calculatedAmount: fromPaise(runningPaise) };
  }

  return {
    ok: true,
    amountPaise: runningPaise,
    amount: fromPaise(runningPaise),
    operands: operandPaise.map(fromPaise),
    operators: normalizedOps,
    expression: typeof calc.expression === 'string' ? calc.expression.trim().slice(0, 200) : ''
  };
}

// ---- SPOKEN CORRECTION & DIRECTION EVIDENCE ----

function detectCorrectionEvidence(sourceSegment) {
  if (!sourceSegment || typeof sourceSegment !== 'string') {
    return { hasCorrection: false, markerCount: 0 };
  }
  const lower = sourceSegment.toLowerCase().normalize('NFC');
  let markerCount = 0;
  for (const marker of CORRECTION_MARKERS) {
    if (lower.includes(marker.toLowerCase())) {
      markerCount += 1;
    }
  }
  return {
    hasCorrection: markerCount > 0,
    markerCount
  };
}

function hasExplicitDirectionEvidence(sourceSegment) {
  if (!sourceSegment || typeof sourceSegment !== 'string') {
    return { hasIncome: false, hasExpense: false, hasWithdrawal: false };
  }
  const lower = sourceSegment.toLowerCase().normalize('NFC');

  const hasWithdrawal =
    lower.includes('withdraw') ||
    lower.includes('atm') ||
    lower.includes('ரொக்கம் எடுத்த') ||
    lower.includes('எடுத்தேன்');

  const hasIncome =
    INCOME_KEYWORDS.some((kw) => kw.toLowerCase() !== 'salary' && kw.toLowerCase() !== 'சம்பளம்' && lower.includes(kw.toLowerCase())) ||
    EXTRA_INCOME_TERMS.some((kw) => lower.includes(kw));

  const hasExpense =
    EXPENSE_KEYWORDS.some((kw) => lower.includes(kw.toLowerCase())) ||
    EXTRA_EXPENSE_TERMS.some((kw) => lower.includes(kw));

  return { hasIncome, hasExpense, hasWithdrawal };
}

/**
 * Checks whether a category is mentioned via Cashly's existing CATEGORY_ALIASES.
 */
function detectCategoryFromText(text) {
  if (!text || typeof text !== 'string') return null;
  const lower = text.toLowerCase().normalize('NFC');
  for (const entry of CATEGORY_ALIASES) {
    if (entry.aliases.some((alias) => lower.includes(alias.toLowerCase()))) {
      return entry.category;
    }
  }
  return null;
}

// ---- DETERMINISTIC FINANCIAL SUMMARY (INTEGER PAISE) ----

function computeFinancialSummary(transactions = []) {
  let confirmedIncomePaise = 0;
  let confirmedExpensePaise = 0;
  let unclassifiedPaise = 0;
  let cashWithdrawalPaise = 0;
  let unresolvedTransactionCount = 0;

  for (const tx of Array.isArray(transactions) ? transactions : []) {
    if (tx.needsReview) unresolvedTransactionCount += 1;

    const paise = tx.resolvedAmountPaise !== undefined && tx.resolvedAmountPaise !== null
      ? tx.resolvedAmountPaise
      : toPaise(tx.amount);

    if (paise === null || paise <= 0) continue;

    const reasons = Array.isArray(tx.reviewReasons) ? tx.reviewReasons : [];
    const amountUnreliable =
      reasons.includes('AMOUNT_MISMATCH') ||
      reasons.includes('ARITHMETIC_MISMATCH') ||
      reasons.includes('INVALID_AMOUNT') ||
      reasons.includes('INVALID_ARITHMETIC_RESULT');
    const typeUnreliable =
      !tx.type ||
      reasons.includes('MISSING_OR_AMBIGUOUS_TYPE') ||
      reasons.includes('AMBIGUOUS_TYPE');

    if (amountUnreliable) continue;

    if (tx.type === 'CASH_WITHDRAWAL') {
      cashWithdrawalPaise += paise;
    } else if (typeUnreliable) {
      unclassifiedPaise += paise;
    } else if (tx.type === 'INCOME') {
      confirmedIncomePaise += paise;
    } else if (tx.type === 'EXPENSE') {
      confirmedExpensePaise += paise;
    } else {
      unclassifiedPaise += paise;
    }
  }

  return {
    confirmedIncomeTotal: fromPaise(confirmedIncomePaise),
    confirmedExpenseTotal: fromPaise(confirmedExpensePaise),
    unclassifiedAmountTotal: fromPaise(unclassifiedPaise),
    cashWithdrawalTotal: fromPaise(cashWithdrawalPaise),
    unresolvedTransactionCount
  };
}

// ---- COMPLETENESS & OMISSION DIAGNOSTICS ----

function buildExtractionDiagnostics({
  transcript = '',
  transactions = [],
  unresolvedSegments = [],
  maxBatchSize = 50,
  truncationDetected = false
}) {
  const safeTxs = Array.isArray(transactions) ? transactions : [];
  const safeUnresolved = Array.isArray(unresolvedSegments) ? unresolvedSegments : [];
  const potentialInconsistencies = [];

  let ambiguousTransactionCount = 0;
  let missingAmountCount = 0;
  let missingTypeCount = 0;
  let nameConfirmationCount = 0;

  const seenSegments = new Map();

  for (let i = 0; i < safeTxs.length; i += 1) {
    const tx = safeTxs[i];
    const reasons = Array.isArray(tx.reviewReasons) ? tx.reviewReasons : [];

    if (tx.amount === null || tx.amount === undefined) missingAmountCount += 1;
    if (!tx.type) missingTypeCount += 1;
    if (tx.needsNameConfirmation) nameConfirmationCount += 1;
    if (tx.needsReview) ambiguousTransactionCount += 1;

    if (reasons.includes('AMOUNT_MISMATCH')) {
      potentialInconsistencies.push({
        index: i,
        code: 'AMOUNT_MISMATCH',
        message: 'Extracted amount differs from amount detected in source segment.'
      });
    }
    if (reasons.includes('ARITHMETIC_MISMATCH')) {
      potentialInconsistencies.push({
        index: i,
        code: 'ARITHMETIC_MISMATCH',
        message: 'Reported calculation total differs from deterministic arithmetic result.'
      });
    }

    const segKey = typeof tx.sourceSegment === 'string'
      ? tx.sourceSegment.trim().toLowerCase().replace(/\s+/g, ' ')
      : '';
    if (segKey) {
      if (seenSegments.has(segKey)) {
        potentialInconsistencies.push({
          index: i,
          code: 'DUPLICATE_SOURCE_SEGMENT',
          message: 'Identical source segment appears more than once; confirm whether intentional.'
        });
      } else {
        seenSegments.set(segKey, i);
      }
    }
  }

  // Lightweight omission heuristic: count distinct comma/period-separated clauses in transcript
  const clauseCount = typeof transcript === 'string' && transcript.trim()
    ? transcript
        .split(/[.,;\n]+/)
        .map((c) => c.trim())
        .filter((c) => c.length >= 4 && extractAmountsFromSegment(c).length > 0).length
    : 0;

  const totalAccounted = safeTxs.length + safeUnresolved.length;
  if (clauseCount > totalAccounted) {
    potentialInconsistencies.push({
      index: null,
      code: 'POSSIBLE_OMITTED_SEGMENT',
      message: `Transcript appears to contain ${clauseCount} monetary clauses, but only ${totalAccounted} entries/unresolved segments were returned.`
    });
  }

  if (truncationDetected) {
    potentialInconsistencies.push({
      index: null,
      code: 'TRUNCATED_PROVIDER_RESPONSE',
      message: 'AI response appears truncated or incomplete.'
    });
  }

  const batchLimitExceeded = safeTxs.length > maxBatchSize;

  return {
    totalCandidateCount: totalAccounted,
    extractedTransactionCount: safeTxs.length,
    unresolvedSourceSegments: safeUnresolved,
    ambiguousTransactionCount,
    missingAmountCount,
    missingTypeCount,
    nameConfirmationCount,
    potentialInconsistencies,
    batchLimitExceeded,
    truncationDetected: Boolean(truncationDetected)
  };
}

/**
 * Heuristic check for truncated JSON strings (unclosed braces/brackets or cut off mid-token).
 */
function looksLikeTruncatedJson(rawText) {
  if (typeof rawText !== 'string') return false;
  const trimmed = rawText.trim();
  if (!trimmed) return true;
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  if (!trimmed.endsWith('}') && !trimmed.endsWith(']')) return true;
  return false;
}

module.exports = {
  toPaise,
  fromPaise,
  isValidPositiveAmount,
  normalizeSpokenNumberVariants,
  parseCompoundWordNumbers,
  extractAmountsFromSegment,
  evaluateSafeArithmetic,
  detectCorrectionEvidence,
  hasExplicitDirectionEvidence,
  detectCategoryFromText,
  computeFinancialSummary,
  buildExtractionDiagnostics,
  looksLikeTruncatedJson
};
