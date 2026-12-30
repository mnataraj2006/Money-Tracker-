/**
 * Complete Historical Transaction Name Dictionary Loader (Phase 3).
 *
 * Retrieves ALL distinct transaction names belonging to the authenticated user
 * across their ENTIRE transaction history — NO 100-tx or 150-name truncation.
 *
 * Never retrieves another user's records.
 * Never exposes amounts, balances, descriptions, or PII to Gemini.
 */

const { Transaction } = require('../db_mongo');

const DEFAULT_GEMINI_VOCAB_LIMIT = 120;
const MAX_VOCAB_LABEL_LEN = 80;
const IGNORED_CANONICAL_NAMES = new Set(['—', '-', 'unnamed transaction']);

/**
 * Sanitizes a historical name string before including it as untrusted data
 * in Gemini's contextual vocabulary prompt.
 */
function sanitizeVocabularyLabel(rawName) {
  if (typeof rawName !== 'string') return '';
  return rawName
    // Remove ASCII control characters, newlines, and Unicode bidi overrides
    .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ')
    // Strip characters commonly used to break out of quoted prompt lists
    .replace(/["`<>[\]{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_VOCAB_LABEL_LEN);
}

/**
 * Builds normalized dictionary entries from raw MongoDB aggregation rows.
 * Exported separately so tests can exercise edge cases without MongoDB.
 */
function buildDictionaryEntriesFromRows(rows = []) {
  const entries = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const canonicalName = typeof row?._id === 'string' ? row._id.trim() : '';
    if (!canonicalName) continue;
    if (IGNORED_CANONICAL_NAMES.has(canonicalName.toLowerCase())) continue;

    const types = { INCOME: 0, EXPENSE: 0, CASH_WITHDRAWAL: 0 };
    if (Array.isArray(row.types)) {
      for (const t of row.types) {
        if (t === 'INCOME' || t === 'EXPENSE' || t === 'CASH_WITHDRAWAL') {
          types[t] += 1;
        }
      }
    } else if (row.types && typeof row.types === 'object') {
      types.INCOME = Number(row.types.INCOME || 0);
      types.EXPENSE = Number(row.types.EXPENSE || 0);
      types.CASH_WITHDRAWAL = Number(row.types.CASH_WITHDRAWAL || 0);
    }

    const categories = {};
    if (Array.isArray(row.categories)) {
      for (const c of row.categories) {
        const cleanCat = typeof c === 'string' ? c.trim() : '';
        if (cleanCat) {
          categories[cleanCat] = (categories[cleanCat] || 0) + 1;
        }
      }
    } else if (row.categories && typeof row.categories === 'object') {
      Object.assign(categories, row.categories);
    }

    const hasIncome = types.INCOME > 0;
    const hasExpense = types.EXPENSE > 0;
    const hasConflictingTypes = hasIncome && hasExpense;

    let dominantType = null;
    if (!hasConflictingTypes) {
      if (hasIncome) dominantType = 'INCOME';
      else if (hasExpense) dominantType = 'EXPENSE';
      else if (types.CASH_WITHDRAWAL > 0) dominantType = 'CASH_WITHDRAWAL';
    }

    let dominantCategory = null;
    let maxCatCount = 0;
    for (const [cat, count] of Object.entries(categories)) {
      if (count > maxCatCount) {
        maxCatCount = count;
        dominantCategory = cat;
      }
    }

    entries.push({
      canonicalName,
      frequency: Number(row.frequency || (types.INCOME + types.EXPENSE + types.CASH_WITHDRAWAL) || 1),
      lastUsedDate: typeof row.lastUsedDate === 'string' ? row.lastUsedDate : null,
      lastCreatedAt: row.lastCreatedAt ? new Date(row.lastCreatedAt) : null,
      types,
      categories,
      hasConflictingTypes,
      dominantType,
      dominantCategory
    });
  }

  // Stable sort: higher frequency, then more recent
  entries.sort((a, b) => {
    if (b.frequency !== a.frequency) return b.frequency - a.frequency;
    const dateA = a.lastUsedDate || '';
    const dateB = b.lastUsedDate || '';
    if (dateB !== dateA) return dateB.localeCompare(dateA);
    return a.canonicalName.localeCompare(b.canonicalName);
  });

  return entries;
}

/**
 * Loads the authenticated user's COMPLETE historical transaction name dictionary.
 * Uses a single indexed MongoDB aggregation with NO limit on transactions or names.
 * Projects zero financial amounts, balances, or descriptions.
 */
async function loadUserNameDictionary(userId, TransactionModel = Transaction) {
  if (!userId || typeof userId !== 'string') {
    return [];
  }

  const rows = await TransactionModel.aggregate([
    {
      $match: {
        userId,
        type: { $in: ['INCOME', 'EXPENSE'] }
      }
    },
    {
      $project: {
        resolvedName: {
          $trim: {
            input: {
              $cond: [
                { $gt: [{ $strLenCP: { $trim: { input: { $ifNull: ['$transactionName', ''] } } } }, 0] },
                '$transactionName',
                { $ifNull: ['$name', ''] }
              ]
            }
          }
        },
        type: 1,
        category: 1,
        date: 1,
        createdAt: 1
      }
    },
    {
      $match: {
        resolvedName: { $ne: '' }
      }
    },
    {
      // Group by EXACT trimmed canonical spelling so distinct spellings are never silently merged
      $group: {
        _id: '$resolvedName',
        frequency: { $sum: 1 },
        lastUsedDate: { $max: '$date' },
        lastCreatedAt: { $max: '$createdAt' },
        types: { $push: '$type' },
        categories: { $push: '$category' }
      }
    }
  ]);

  return buildDictionaryEntriesFromRows(rows);
}

/**
 * Selects a bounded, sanitized subset of existing transaction name labels
 * for Gemini's contextual vocabulary prompt.
 *
 * IMPORTANT: The complete dictionary MUST still be passed to the deterministic
 * matching engine — older/infrequent names are NEVER excluded from matching.
 */
function selectContextualVocabulary(dictionary = [], { maxNames = DEFAULT_GEMINI_VOCAB_LIMIT } = {}) {
  if (!Array.isArray(dictionary) || dictionary.length === 0 || maxNames <= 0) {
    return [];
  }

  // Blend frequency & recency so both staples and recently added names are represented
  const scored = dictionary.map((entry) => {
    const freqScore = Math.min(Math.log2(1 + (entry.frequency || 0)) * 20, 60);
    let recencyScore = 0;
    if (entry.lastUsedDate) {
      const ts = Date.parse(entry.lastUsedDate);
      if (!Number.isNaN(ts)) {
        const ageDays = Math.max(0, (Date.now() - ts) / (1000 * 60 * 60 * 24));
        recencyScore = Math.max(0, 40 - ageDays * 0.2);
      }
    }
    return {
      label: sanitizeVocabularyLabel(entry.canonicalName),
      score: freqScore + recencyScore
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const seen = new Set();
  const result = [];
  for (const item of scored) {
    if (!item.label) continue;
    if (seen.has(item.label)) continue;
    seen.add(item.label);
    result.push(item.label);
    if (result.length >= maxNames) break;
  }

  return result;
}

module.exports = {
  DEFAULT_GEMINI_VOCAB_LIMIT,
  sanitizeVocabularyLabel,
  buildDictionaryEntriesFromRows,
  loadUserNameDictionary,
  selectContextualVocabulary
};
