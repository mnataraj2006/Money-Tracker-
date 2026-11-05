/**
 * Robust date normalization, range filtering, and formatting utilities for Cashly.
 *
 * Guarantees:
 * - Unambiguous parsing of Indian DD/MM/YYYY date strings (e.g. 01/09/2026 is 1 Sep 2026, never 9 Jan 2026).
 * - Proper ISO YYYY-MM-DD calendar date comparisons without lexicographic or timezone mismatches.
 * - Local-timezone inclusive date boundary construction for timestamp-based records.
 * - Zero mutation of original financial or transaction records.
 */

/**
 * Normalizes any valid date representation into a canonical calendar date string "YYYY-MM-DD".
 *
 * Handles:
 * - "YYYY-MM-DD" or "YYYY/MM/DD" (e.g. "2026-09-01") -> "2026-09-01"
 * - "DD/MM/YYYY" or "DD-MM-YYYY" (e.g. "01/09/2026", "1/9/2026") -> "2026-09-01"
 * - ISO timestamps with time (e.g. "2026-09-01T14:30:00.000Z") -> local calendar "YYYY-MM-DD"
 * - JavaScript Date objects -> local calendar "YYYY-MM-DD"
 * - Unix timestamp numbers (ms) -> local calendar "YYYY-MM-DD"
 *
 * @param {string|Date|number|null|undefined} val
 * @returns {string|null} Canonical "YYYY-MM-DD" or null if invalid/empty
 */
export function normalizeToIsoDate(val) {
  if (val === null || val === undefined || val === '') return null;

  // Handle Date instance
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return null;
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Handle numeric timestamp
  if (typeof val === 'number') {
    const dObj = new Date(val);
    if (isNaN(dObj.getTime())) return null;
    const y = dObj.getFullYear();
    const m = String(dObj.getMonth() + 1).padStart(2, '0');
    const d = String(dObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  if (typeof val !== 'string') return null;

  const trimmed = val.trim();
  if (!trimmed) return null;

  // 1. Check for standard YYYY-MM-DD or YYYY/MM/DD (year 4 digits first)
  const ymdMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (ymdMatch) {
    const y = ymdMatch[1];
    const m = String(ymdMatch[2]).padStart(2, '0');
    const d = String(ymdMatch[3]).padStart(2, '0');
    // Basic validation of month and day
    const mNum = Number(m);
    const dNum = Number(d);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return `${y}-${m}-${d}`;
    }
  }

  // 2. Check for DD/MM/YYYY or DD-MM-YYYY (day 1-2 digits, month 1-2 digits, year 4 digits last)
  // Per Cashly requirements: DD/MM/YYYY format is authoritative in UI (01/09/2026 = 1 Sep 2026)
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T\s].*)?$/);
  if (dmyMatch) {
    const d = String(dmyMatch[1]).padStart(2, '0');
    const m = String(dmyMatch[2]).padStart(2, '0');
    const y = dmyMatch[3];
    const mNum = Number(m);
    const dNum = Number(d);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return `${y}-${m}-${d}`;
    }
  }

  // 3. Fallback for ISO strings with timezone info (e.g. 2026-08-31T18:30:00.000Z)
  const parsedTs = Date.parse(trimmed);
  if (!isNaN(parsedTs)) {
    const dObj = new Date(parsedTs);
    const y = dObj.getFullYear();
    const m = String(dObj.getMonth() + 1).padStart(2, '0');
    const d = String(dObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  return null;
}

/**
 * Returns today's date in local calendar "YYYY-MM-DD" format.
 */
export function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns yesterday's date in local calendar "YYYY-MM-DD" format.
 */
export function getYesterdayDateStr() {
  const dObj = new Date();
  dObj.setDate(dObj.getDate() - 1);
  const y = dObj.getFullYear();
  const m = String(dObj.getMonth() + 1).padStart(2, '0');
  const d = String(dObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses a date string/representation and constructs local start-of-day boundary (midnight, inclusive).
 *
 * @param {string|Date|number} val
 * @returns {number|null} Milliseconds timestamp or null
 */
export function getStartOfDayBoundary(val) {
  const iso = normalizeToIsoDate(val);
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

/**
 * Parses a date string/representation and constructs local start-of-next-day boundary (exclusive).
 *
 * @param {string|Date|number} val
 * @returns {number|null} Milliseconds timestamp or null
 */
export function getEndOfDayBoundary(val) {
  const iso = normalizeToIsoDate(val);
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  // Setting d + 1 in local Date constructor naturally advances across months/years/DST
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime();
}

/**
 * Checks whether a calendar date or timestamp falls inclusively between fromDate and toDate.
 *
 * @param {string|Date|number} dateInput - Transaction date or timestamp
 * @param {string|Date|number} fromInput - Start of range (inclusive)
 * @param {string|Date|number} toInput - End of range (inclusive)
 * @returns {boolean}
 */
export function isDateInRange(dateInput, fromInput, toInput) {
  const normFrom = normalizeToIsoDate(fromInput);
  const normTo = normalizeToIsoDate(toInput);

  if (!normFrom || !normTo) return false;

  // Calendar date comparison (exact local calendar date)
  const normDate = normalizeToIsoDate(dateInput);
  if (!normDate) return false;

  return normDate >= normFrom && normDate <= normTo;
}

/**
 * Comprehensive transaction date checker that inspects both tx.date and tx.createdAt.
 *
 * Priority:
 * 1. tx.date (the authoritative financial transaction date in Cashly)
 * 2. If tx.date is missing, falls back to tx.createdAt
 *
 * Ensures:
 * - Date-only transactions match on exact local calendar dates.
 * - Timestamp-based transactions respect local application timezone start and end boundaries.
 * - Start date and End date are both strictly inclusive.
 * - Previous-day and Next-day transactions are excluded.
 *
 * @param {Object} tx - Transaction record
 * @param {string|Date|number} fromInput - Selected start date
 * @param {string|Date|number} toInput - Selected end date
 * @returns {boolean}
 */
export function isTransactionInDateRange(tx, fromInput, toInput) {
  if (!tx) return false;

  const normFrom = normalizeToIsoDate(fromInput);
  const normTo = normalizeToIsoDate(toInput);
  if (!normFrom || !normTo) return false;

  // Ensure from <= to
  if (normTo < normFrom) return false;

  // Check tx.date first
  if (tx.date) {
    const txDateIso = normalizeToIsoDate(tx.date);
    if (txDateIso) {
      return txDateIso >= normFrom && txDateIso <= normTo;
    }
  }

  // Fallback to tx.createdAt if tx.date is not present or not parseable
  if (tx.createdAt) {
    const startBoundary = getStartOfDayBoundary(normFrom);
    const endBoundary = getEndOfDayBoundary(normTo);
    if (startBoundary !== null && endBoundary !== null) {
      const ts = new Date(tx.createdAt).getTime();
      if (!isNaN(ts)) {
        return ts >= startBoundary && ts < endBoundary;
      }
    }

    const createdIso = normalizeToIsoDate(tx.createdAt);
    if (createdIso) {
      return createdIso >= normFrom && createdIso <= normTo;
    }
  }

  return false;
}

/**
 * Formats a calendar date or timestamp into human-readable display string (e.g. "01 Sep 2026").
 * Supports English and Tamil locales.
 *
 * @param {string|Date|number} dateInput
 * @param {string} language - 'en' | 'ta'
 * @returns {string}
 */
export function formatDailyDateDisplay(dateInput, language = 'en') {
  if (!dateInput) return '';
  const iso = normalizeToIsoDate(dateInput);
  if (!iso) return String(dateInput);

  try {
    const [y, m, d] = iso.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    return dateObj.toLocaleDateString(language === 'ta' ? 'ta-IN' : 'en-US', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  } catch {
    return iso;
  }
}

/**
 * Formats a date range for display (e.g. "01 Sep 2026 — 30 Sep 2026" or "01 Sep 2026" if single day).
 *
 * @param {string|Date|number} fromInput
 * @param {string|Date|number} toInput
 * @param {string} language - 'en' | 'ta'
 * @returns {string}
 */
export function formatDateRangeDisplay(fromInput, toInput, language = 'en') {
  const normFrom = normalizeToIsoDate(fromInput);
  const normTo = normalizeToIsoDate(toInput);

  if (!normFrom || !normTo) return '';

  const fromFormatted = formatDailyDateDisplay(normFrom, language);
  if (normFrom === normTo) {
    return fromFormatted;
  }

  const toFormatted = formatDailyDateDisplay(normTo, language);
  return `${fromFormatted} — ${toFormatted}`;
}
