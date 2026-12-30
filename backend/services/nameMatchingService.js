/**
 * Personalized Transaction Name Matching Engine (Phase 3).
 *
 * Strict Matching Priority:
 *   1. Exact canonical name (EXACT / EXACT_CANONICAL)
 *   2. Previously confirmed non-stale user alias (CONFIRMED_ALIAS / CONFIRMED_ALIAS)
 *   3. Unambiguous normalized name — Unicode NFC, case, whitespace, compact (EXACT / NORMALIZED)
 *   4. Transliteration, phonetic & generic domain-gloss candidates (SUGGESTED / AMBIGUOUS)
 *   5. Fuzzy spelling candidates (SUGGESTED / AMBIGUOUS)
 *   6. Unknown name requiring confirmation (NEW_NAME / NONE)
 *
 * Financial Safety Guarantees:
 * - Searches the COMPLETE historical dictionary passed in (no cap on older names).
 * - Never auto-merges fuzzy/phonetic guesses or different people/businesses.
 * - Verifies every returned matchedName exists in the user's real dictionary.
 * - Conflicting historical INCOME & EXPENSE types leave suggestedType unresolved (null).
 * - Explicitly spoken transaction details ALWAYS take precedence over historical suggestions.
 * - Never trusts Gemini self-reported confidence.
 */

const {
  containsTamil,
  normalizeText,
  normalizeCompact,
  transliterateTamilToLatin,
  buildPhoneticKey,
  buildConsonantSkeleton,
  buildSemanticTokens,
  extractNumericTokens,
  levenshteinSimilarity,
  jaroWinklerSimilarity
} = require('../utils/tamilTransliterator');

const MIN_SUGGESTION_SCORE = 0.68;
const AMBIGUITY_MARGIN = 0.08;
const MAX_SUGGESTIONS = 3;

function roundScore(val) {
  return Math.round(Math.max(0, Math.min(1, val)) * 1000) / 1000;
}

/**
 * Pre-indexes a user's complete dictionary for fast deterministic matching.
 */
function indexDictionary(dictionary = []) {
  const byExact = new Map();
  const byNormalized = new Map();
  const byCompact = new Map();
  const prepared = [];

  for (const entry of Array.isArray(dictionary) ? dictionary : []) {
    if (!entry || typeof entry.canonicalName !== 'string') continue;
    const canonicalName = entry.canonicalName.trim();
    if (!canonicalName) continue;

    const norm = normalizeText(canonicalName);
    const compact = normalizeCompact(canonicalName);
    const translit = containsTamil(canonicalName) ? transliterateTamilToLatin(canonicalName) : norm;
    const phonetic = buildPhoneticKey(canonicalName);
    const phoneticCompact = phonetic.replace(/\s+/g, '');
    const skeleton = buildConsonantSkeleton(canonicalName);
    const semanticTokens = buildSemanticTokens(canonicalName);
    const numericTokens = extractNumericTokens(canonicalName);

    const indexed = {
      ...entry,
      canonicalName,
      norm,
      compact,
      translit,
      translitCompact: translit.replace(/\s+/g, ''),
      phonetic,
      phoneticCompact,
      skeleton,
      semanticTokens,
      numericTokens
    };

    byExact.set(canonicalName, indexed);

    if (norm) {
      if (!byNormalized.has(norm)) byNormalized.set(norm, []);
      byNormalized.get(norm).push(indexed);
    }
    if (compact) {
      if (!byCompact.has(compact)) byCompact.set(compact, []);
      byCompact.get(compact).push(indexed);
    }

    prepared.push(indexed);
  }

  return { byExact, byNormalized, byCompact, prepared };
}

function formatCandidate(entry, score, matchMethod) {
  return {
    canonicalName: entry.canonicalName,
    score: roundScore(score),
    matchMethod,
    frequency: entry.frequency || 0,
    lastUsedDate: entry.lastUsedDate || null,
    dominantCategory: entry.dominantCategory || null,
    dominantType: entry.hasConflictingTypes ? null : (entry.dominantType || null),
    hasConflictingTypes: Boolean(entry.hasConflictingTypes)
  };
}

function sortAndTrimCandidates(candidates) {
  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.frequency !== a.frequency) return b.frequency - a.frequency;
    const dateA = a.lastUsedDate || '';
    const dateB = b.lastUsedDate || '';
    return dateB.localeCompare(dateA);
  });

  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    if (seen.has(c.canonicalName)) continue;
    seen.add(c.canonicalName);
    out.push(c);
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

/**
 * Computes token-level semantic + transliteration similarity.
 */
function scoreSemanticTokens(qTokens, eTokens) {
  if (qTokens.length === 0 || eTokens.length === 0) return 0;

  let matched = 0;
  const used = new Array(eTokens.length).fill(false);

  for (const qt of qTokens) {
    let bestIdx = -1;
    let bestSim = 0;
    for (let j = 0; j < eTokens.length; j += 1) {
      if (used[j]) continue;
      const et = eTokens[j];
      let sim = 0;
      if (qt === et) {
        sim = 1;
      } else if (!qt.startsWith('__') && !et.startsWith('__')) {
        sim = Math.max(levenshteinSimilarity(qt, et), jaroWinklerSimilarity(qt, et) * 0.96);
      }
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestSim >= 0.72) {
      matched += bestSim;
      used[bestIdx] = true;
    }
  }

  const maxLen = Math.max(qTokens.length, eTokens.length);
  return matched / maxLen;
}

/**
 * Matches a single raw spoken name against the indexed user history & alias map.
 */
function matchTransactionName(rawName, indexedDict, aliasMap = new Map(), context = {}) {
  const cleanRaw = typeof rawName === 'string' ? rawName.trim() : '';

  if (context.type === 'CASH_WITHDRAWAL') {
    return {
      rawName: cleanRaw || 'Cash Withdrawal',
      matchedName: null,
      matchStatus: 'EXACT',
      matchMethod: 'CASH_WITHDRAWAL',
      matchScore: 1,
      suggestedNames: [],
      matchCandidates: [],
      needsNameConfirmation: false,
      suggestedCategory: null,
      suggestedType: null,
      hasConflictingHistoricalTypes: false,
      staleAliasDetected: false
    };
  }

  if (!cleanRaw) {
    return buildNewNameResult('');
  }

  const { byExact, byNormalized, byCompact, prepared } = indexedDict;
  const qNorm = normalizeText(cleanRaw);
  const qCompact = normalizeCompact(cleanRaw);

  // ---- PRIORITY 1: Exact canonical name ----
  if (byExact.has(cleanRaw)) {
    const exactEntry = byExact.get(cleanRaw);
    return {
      rawName: cleanRaw,
      matchedName: exactEntry.canonicalName,
      matchStatus: 'EXACT',
      matchMethod: 'EXACT_CANONICAL',
      matchScore: 1,
      suggestedNames: [],
      matchCandidates: [formatCandidate(exactEntry, 1, 'EXACT_CANONICAL')],
      needsNameConfirmation: false,
      suggestedCategory: exactEntry.dominantCategory || null,
      suggestedType: exactEntry.hasConflictingTypes ? null : (exactEntry.dominantType || null),
      hasConflictingHistoricalTypes: Boolean(exactEntry.hasConflictingTypes),
      staleAliasDetected: false
    };
  }

  // ---- PRIORITY 2: Previously confirmed non-stale user-specific alias ----
  let staleAliasDetected = false;
  if (qNorm && aliasMap && aliasMap.has(qNorm)) {
    const alias = aliasMap.get(qNorm);
    const targetEntry = alias && byExact.get(alias.canonicalName);
    if (alias && !alias.isStale && targetEntry) {
      return {
        rawName: cleanRaw,
        matchedName: targetEntry.canonicalName,
        matchStatus: 'CONFIRMED_ALIAS',
        matchMethod: 'CONFIRMED_ALIAS',
        matchScore: 0.98,
        suggestedNames: [],
        matchCandidates: [formatCandidate(targetEntry, 0.98, 'CONFIRMED_ALIAS')],
        needsNameConfirmation: false,
        suggestedCategory: targetEntry.dominantCategory || null,
        suggestedType: targetEntry.hasConflictingTypes ? null : (targetEntry.dominantType || null),
        hasConflictingHistoricalTypes: Boolean(targetEntry.hasConflictingTypes),
        staleAliasDetected: false,
        aliasId: alias.id || null
      };
    }
    // Referenced canonical name no longer exists in user history -> do NOT auto-apply
    staleAliasDetected = true;
  }

  // ---- PRIORITY 3: Unambiguous normalized name (case / NFC / whitespace / compact) ----
  const normMatches = (qNorm && byNormalized.get(qNorm)) || [];
  const compactMatches = (normMatches.length === 0 && qCompact && byCompact.get(qCompact)) || [];
  const combinedNormMatches = normMatches.length > 0 ? normMatches : compactMatches;

  if (combinedNormMatches.length === 1) {
    const entry = combinedNormMatches[0];
    return {
      rawName: cleanRaw,
      matchedName: entry.canonicalName,
      matchStatus: 'EXACT',
      matchMethod: 'NORMALIZED',
      matchScore: 0.95,
      suggestedNames: [],
      matchCandidates: [formatCandidate(entry, 0.95, 'NORMALIZED')],
      needsNameConfirmation: false,
      suggestedCategory: entry.dominantCategory || null,
      suggestedType: entry.hasConflictingTypes ? null : (entry.dominantType || null),
      hasConflictingHistoricalTypes: Boolean(entry.hasConflictingTypes),
      staleAliasDetected
    };
  }

  if (combinedNormMatches.length > 1) {
    // Multiple distinct canonical spellings exist (e.g. "Ravi" vs "ravi") — NEVER silently merge
    const candidates = sortAndTrimCandidates(
      combinedNormMatches.map((entry) => formatCandidate(entry, 0.94, 'NORMALIZED'))
    );
    return {
      rawName: cleanRaw,
      matchedName: null,
      matchStatus: 'AMBIGUOUS',
      matchMethod: 'NORMALIZED',
      matchScore: candidates[0].score,
      suggestedNames: candidates.map((c) => c.canonicalName),
      matchCandidates: candidates,
      needsNameConfirmation: true,
      suggestedCategory: null,
      suggestedType: null,
      hasConflictingHistoricalTypes: candidates.some((c) => c.hasConflictingTypes),
      staleAliasDetected
    };
  }

  // ---- PRIORITIES 4 & 5: Transliteration, Phonetic, Domain-Gloss & Fuzzy Spelling ----
  const qTranslit = containsTamil(cleanRaw) ? transliterateTamilToLatin(cleanRaw) : qNorm;
  const qTranslitCompact = qTranslit.replace(/\s+/g, '');
  const qPhonetic = buildPhoneticKey(cleanRaw);
  const qPhoneticCompact = qPhonetic.replace(/\s+/g, '');
  const qSkeleton = buildConsonantSkeleton(cleanRaw);
  const qSemanticTokens = buildSemanticTokens(cleanRaw);
  const qNumeric = extractNumericTokens(cleanRaw);
  const qHasTamil = containsTamil(cleanRaw);

  const scoredCandidates = [];

  for (const entry of prepared) {
    const eHasTamil = containsTamil(entry.canonicalName);
    const isCrossScript = qHasTamil !== eHasTamil;

    // Transliteration string similarity
    const translitLev = levenshteinSimilarity(qTranslitCompact, entry.translitCompact);
    const translitJw = jaroWinklerSimilarity(qTranslitCompact, entry.translitCompact);
    const translitSim = Math.max(translitLev, translitJw * 0.95);

    // Phonetic key similarity
    const phoneticExact = qPhoneticCompact && qPhoneticCompact === entry.phoneticCompact;
    const phoneticLev = levenshteinSimilarity(qPhoneticCompact, entry.phoneticCompact);
    const phoneticJw = jaroWinklerSimilarity(qPhoneticCompact, entry.phoneticCompact);
    const skeletonSim =
      qSkeleton && entry.skeleton
        ? levenshteinSimilarity(qSkeleton, entry.skeleton)
        : 0;
    const phoneticSim = phoneticExact
      ? 0.93
      : Math.max(phoneticLev, phoneticJw * 0.94, skeletonSim >= 0.85 ? skeletonSim * 0.82 : 0);

    // Cross-script / financial-domain token similarity (e.g. ரவி சம்பளம் <-> Ravi Salary)
    const tokenSim = scoreSemanticTokens(qSemanticTokens, entry.semanticTokens);

    // Raw fuzzy spelling similarity (same-script typo recovery)
    const fuzzyLev = levenshteinSimilarity(qCompact, entry.compact);
    const fuzzyJw = jaroWinklerSimilarity(qCompact, entry.compact);
    const fuzzySim = Math.max(fuzzyLev, fuzzyJw * 0.92);

    // Determine best channel and priority method
    let baseScore = 0;
    let method = 'FUZZY';

    const hasDomainConceptMatch =
      qSemanticTokens.some((t) => t.startsWith('__') && entry.semanticTokens.includes(t));

    const translitCandidateScore = Math.max(
      isCrossScript ? translitSim * 0.95 : 0,
      (isCrossScript || hasDomainConceptMatch) && tokenSim >= 0.8 ? tokenSim * 0.93 : 0
    );

    if (translitCandidateScore >= phoneticSim && translitCandidateScore >= fuzzySim && translitCandidateScore >= MIN_SUGGESTION_SCORE) {
      baseScore = translitCandidateScore;
      method = 'TRANSLITERATION';
    } else if (phoneticSim >= fuzzySim && phoneticSim >= MIN_SUGGESTION_SCORE) {
      // Slightly favor exact phonetic matches & vowel-only differences (e.g. Arrow/Aero, Naitro/Nitro)
      baseScore = phoneticExact ? 0.91 : phoneticSim * 0.91;
      method = 'PHONETIC';
    } else if (fuzzySim >= MIN_SUGGESTION_SCORE) {
      baseScore = fuzzySim * 0.89;
      method = 'FUZZY';
    } else {
      // Also allow consonant skeleton match for short vowel-swapped brand names (e.g. Arrow <-> Aero)
      if (
        qSkeleton &&
        entry.skeleton &&
        qSkeleton === entry.skeleton &&
        qPhoneticCompact.length >= 3 &&
        entry.phoneticCompact.length >= 3 &&
        Math.abs(qPhoneticCompact.length - entry.phoneticCompact.length) <= 2 &&
        Math.max(phoneticLev, fuzzyLev) >= 0.45
      ) {
        baseScore = 0.76;
        method = 'PHONETIC';
      } else {
        continue;
      }
    }

    // Numeric entity guard: "Shop 1" vs "Shop 2" must stay distinct / penalized
    if (qNumeric !== entry.numericTokens) {
      baseScore = Math.min(baseScore, 0.70);
    }

    // Subtle context tie-breaker (max +0.03; never overrides distinct names)
    let contextBonus = 0;
    if (context.type && !entry.hasConflictingTypes && entry.dominantType === context.type) {
      contextBonus += 0.015;
    }
    if (
      context.category &&
      entry.dominantCategory &&
      normalizeText(context.category) === normalizeText(entry.dominantCategory)
    ) {
      contextBonus += 0.015;
    }

    // Cap non-exact / non-alias scores below 0.94 so Priorities 1–3 always outrank them
    const finalScore = Math.min(0.935, baseScore + contextBonus);

    if (finalScore >= MIN_SUGGESTION_SCORE) {
      scoredCandidates.push(formatCandidate(entry, finalScore, method));
    }
  }

  if (scoredCandidates.length === 0) {
    return buildNewNameResult(cleanRaw, staleAliasDetected);
  }

  const topCandidates = sortAndTrimCandidates(scoredCandidates);
  const top = topCandidates[0];
  const second = topCandidates[1];

  const isAmbiguous = Boolean(second && top.score - second.score < AMBIGUITY_MARGIN);

  return {
    rawName: cleanRaw,
    // Uncertain / transliteration / phonetic / fuzzy matches NEVER silently overwrite the name
    matchedName: null,
    matchStatus: isAmbiguous ? 'AMBIGUOUS' : 'SUGGESTED',
    matchMethod: top.matchMethod,
    matchScore: top.score,
    suggestedNames: topCandidates.map((c) => c.canonicalName),
    matchCandidates: topCandidates,
    needsNameConfirmation: true,
    suggestedCategory: isAmbiguous ? null : (top.dominantCategory || null),
    suggestedType: isAmbiguous || top.hasConflictingTypes ? null : (top.dominantType || null),
    hasConflictingHistoricalTypes: top.hasConflictingTypes,
    staleAliasDetected
  };
}

function buildNewNameResult(rawName, staleAliasDetected = false) {
  return {
    rawName,
    matchedName: null,
    matchStatus: 'NEW_NAME',
    matchMethod: 'NONE',
    matchScore: 0,
    suggestedNames: [],
    matchCandidates: [],
    needsNameConfirmation: true,
    suggestedCategory: null,
    suggestedType: null,
    hasConflictingHistoricalTypes: false,
    staleAliasDetected
  };
}

/**
 * Matches all extracted transactions against the authenticated user's complete
 * historical name dictionary and confirmed pronunciation aliases.
 *
 * Preserves ALL Phase 2 fields and validation rules:
 * - Explicitly spoken type/category/paymentMethod/date are NEVER overridden.
 * - Conflicting historical INCOME & EXPENSE types leave type unresolved.
 */
function matchExtractedTransactions(transactions = [], { dictionary = [], aliasMap = new Map() } = {}) {
  const indexedDict = indexDictionary(dictionary);

  return (Array.isArray(transactions) ? transactions : []).map((tx) => {
    const match = matchTransactionName(tx.rawName, indexedDict, aliasMap, {
      type: tx.type,
      category: tx.category
    });

    // Verify matchedName strictly exists in user's actual dictionary
    const verifiedMatchedName =
      match.matchedName && indexedDict.byExact.has(match.matchedName)
        ? match.matchedName
        : null;

    const reviewReasons = Array.isArray(tx.reviewReasons) ? [...tx.reviewReasons] : [];
    const addReason = (reason) => {
      if (!reviewReasons.includes(reason)) reviewReasons.push(reason);
    };

    if (match.staleAliasDetected) {
      addReason('STALE_ALIAS_DETECTED');
    }
    if (match.matchStatus === 'AMBIGUOUS') {
      addReason('AMBIGUOUS_NAME_MATCH');
    } else if (match.matchStatus === 'SUGGESTED') {
      addReason('NAME_CONFIRMATION_REQUIRED');
    } else if (match.matchStatus === 'NEW_NAME' && tx.type !== 'CASH_WITHDRAWAL' && tx.rawName) {
      addReason('NEW_TRANSACTION_NAME');
    }
    if (match.hasConflictingHistoricalTypes && !tx.type) {
      addReason('CONFLICTING_HISTORICAL_TYPES');
    }

    // NEVER override explicitly spoken type or category!
    return {
      ...tx,
      matchedName: verifiedMatchedName,
      matchStatus: match.matchStatus,
      matchMethod: match.matchMethod,
      matchScore: match.matchScore,
      suggestedNames: match.suggestedNames,
      matchCandidates: match.matchCandidates,
      needsNameConfirmation: match.needsNameConfirmation,
      suggestedCategory: match.suggestedCategory,
      suggestedType: tx.type ? tx.type : match.suggestedType,
      staleAliasDetected: match.staleAliasDetected,
      reviewReasons,
      needsReview: reviewReasons.length > 0
    };
  });
}

module.exports = {
  MIN_SUGGESTION_SCORE,
  AMBIGUITY_MARGIN,
  MAX_SUGGESTIONS,
  indexDictionary,
  matchTransactionName,
  matchExtractedTransactions
};
