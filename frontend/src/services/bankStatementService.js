import { transactionsAPI } from './api';

/**
 * Returns today's date in local calendar YYYY-MM-DD format
 */
export function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the first day of the current calendar month in local YYYY-MM-DD format
 */
export function getFirstDayOfMonthStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
}

/**
 * Format date string into human readable display format (e.g. 12 Oct 2026)
 */
export function formatDisplayDate(dateStr, isTamil = false) {
  if (!dateStr) return '';
  try {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const d = parseInt(parts[2], 10);
      const dateObj = new Date(y, m - 1, d);
      return dateObj.toLocaleDateString(isTamil ? 'ta-IN' : 'en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    }
  } catch (e) {
    // fallback
  }
  return dateStr;
}

/**
 * Sanitize a string for safe inclusion in filenames
 */
export function sanitizeFileName(name) {
  if (!name) return 'Account';
  return name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_{2,}/g, '_');
}

/**
 * Fetch all transactions for a given bank account with pagination support
 * to ensure 100% complete transaction history is retrieved.
 */
export async function fetchAllAccountTransactions(accountId, options = {}) {
  if (!accountId) return [];

  const { from, to } = options;
  let allTxs = [];
  let page = 1;
  const limit = 200;
  let totalPages = 1;

  do {
    const params = { accountId, page, limit };
    if (from) params.from = from;
    if (to) params.to = to;

    const res = await transactionsAPI.getAll(params);
    const txs = res.transactions || [];
    allTxs = allTxs.concat(txs);
    totalPages = res.pagination?.totalPages || 1;
    page++;
  } while (page <= totalPages);

  return allTxs;
}

/**
 * Prepares complete, mathematically verified bank statement data
 * for a selected bank account and date range.
 *
 * Accounting formula:
 * Closing Balance = Opening Balance + Income - Expense - Withdrawals
 *
 * For historical periods (This Month or Custom Range):
 * Opening Balance before 'from' date is calculated by taking the account's initial
 * opening balance and adjusting for all transactions prior to 'from' date.
 */
export async function prepareBankStatementData({ account, rangeType = 'THIS_MONTH', fromDate, toDate }) {
  if (!account || !account.id) {
    throw new Error('Valid bank account is required');
  }

  const todayStr = getTodayDateStr();
  let resolvedFromDate = null;
  let resolvedToDate = null;
  let dateRangeLabel = '';

  if (rangeType === 'ALL') {
    dateRangeLabel = 'All Transactions';
  } else if (rangeType === 'THIS_MONTH') {
    resolvedFromDate = getFirstDayOfMonthStr();
    resolvedToDate = todayStr;
    dateRangeLabel = `${formatDisplayDate(resolvedFromDate)} – ${formatDisplayDate(resolvedToDate)}`;
  } else if (rangeType === 'CUSTOM') {
    if (!fromDate || !toDate) {
      throw new Error('Please select both From and To dates');
    }
    if (fromDate > toDate) {
      throw new Error('From date cannot be after To date');
    }
    if (toDate > todayStr) {
      throw new Error('Future dates are not supported');
    }
    resolvedFromDate = fromDate;
    resolvedToDate = toDate;
    dateRangeLabel = `${formatDisplayDate(resolvedFromDate)} – ${formatDisplayDate(resolvedToDate)}`;
  } else {
    throw new Error(`Unsupported date range type: ${rangeType}`);
  }

  // 1. Fetch complete transaction records for this bank account
  // If a bounded end date exists, we fetch all transactions up to resolvedToDate.
  // If 'ALL', we fetch complete history.
  const allAccountTxs = await fetchAllAccountTransactions(
    account.id,
    resolvedToDate ? { to: resolvedToDate } : {}
  );

  // 2. Separate transactions into prior (before resolvedFromDate) and current period
  let priorTxs = [];
  let periodTxs = [];

  if (rangeType === 'ALL' || !resolvedFromDate) {
    periodTxs = allAccountTxs;
  } else {
    allAccountTxs.forEach(tx => {
      if (tx.date < resolvedFromDate) {
        priorTxs.push(tx);
      } else if (!resolvedToDate || tx.date <= resolvedToDate) {
        periodTxs.push(tx);
      }
    });
  }

  // 3. Compute starting balance immediately before period begins
  const baseAccountOpening = Number(account.openingBalance) || 0;

  let priorIncome = 0;
  let priorExpense = 0;
  let priorWithdrawals = 0;

  priorTxs.forEach(tx => {
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'INCOME') priorIncome += amt;
    else if (tx.type === 'EXPENSE') priorExpense += amt;
    else if (tx.type === 'CASH_WITHDRAWAL') priorWithdrawals += amt;
  });

  const periodOpeningBalance = baseAccountOpening + priorIncome - priorExpense - priorWithdrawals;

  // 4. Sort period transactions strictly chronologically (oldest to newest)
  // for running balance tracking
  const sortedPeriodTxs = [...periodTxs].sort((a, b) => {
    // Primary sort: date ASC
    if (a.date !== b.date) {
      return a.date.localeCompare(b.date);
    }
    // Secondary sort: createdAt ASC
    const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (timeA !== timeB) {
      return timeA - timeB;
    }
    // Deterministic tertiary sort: id
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  // 5. Calculate period totals and running balance chronologically
  let runningBalance = periodOpeningBalance;
  let periodIncome = 0;
  let periodExpense = 0;
  let periodWithdrawals = 0;

  const statementTransactions = sortedPeriodTxs.map(tx => {
    const amt = Number(tx.amount) || 0;
    let inc = null;
    let exp = null;
    let wth = null;

    if (tx.type === 'INCOME') {
      runningBalance += amt;
      periodIncome += amt;
      inc = amt;
    } else if (tx.type === 'EXPENSE') {
      runningBalance -= amt;
      periodExpense += amt;
      exp = amt;
    } else if (tx.type === 'CASH_WITHDRAWAL') {
      runningBalance -= amt;
      periodWithdrawals += amt;
      wth = amt;
    }

    const txTitle = tx.transactionName || tx.name || (tx.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : 'Unnamed Transaction');
    const paymentMethod = tx.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : (tx.paymentMethod || 'BANK');

    return {
      id: tx.id,
      date: tx.date,
      createdAt: tx.createdAt,
      title: txTitle,
      description: tx.description || '',
      type: tx.type,
      paymentMethod,
      income: inc,
      expense: exp,
      withdrawal: wth,
      amount: amt,
      runningBalance
    };
  });

  const closingBalance = periodOpeningBalance + periodIncome - periodExpense - periodWithdrawals;

  // 6. Filename generation
  const safeAccountName = sanitizeFileName(account.name);
  let filenameSuffix = '';
  if (rangeType === 'ALL') {
    filenameSuffix = 'All_Transactions';
  } else {
    filenameSuffix = `${resolvedFromDate}_to_${resolvedToDate}`;
  }

  return {
    account: {
      id: account.id,
      name: account.name,
      openingBalance: baseAccountOpening
    },
    dateRange: {
      type: rangeType,
      fromDate: resolvedFromDate,
      toDate: resolvedToDate,
      label: dateRangeLabel
    },
    generatedAt: new Date(),
    openingBalance: periodOpeningBalance,
    totalIncome: periodIncome,
    totalExpense: periodExpense,
    totalWithdrawals: periodWithdrawals,
    closingBalance,
    transactions: statementTransactions,
    filenameBase: `Cashly_${safeAccountName}_Statement_${filenameSuffix}`
  };
}
