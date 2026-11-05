/**
 * Helper to escape CSV values according to RFC 4180
 */
function escapeCsvValue(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Format numeric currency amount cleanly for spreadsheet export
 */
function formatNumber(num) {
  if (num === null || num === undefined || isNaN(num)) return '';
  return Number(num).toFixed(2);
}

/**
 * Generate CSV string from prepared bank statement data
 */
export function generateBankStatementCsvString(statementData) {
  const {
    account,
    dateRange,
    generatedAt,
    openingBalance,
    totalIncome,
    totalExpense,
    totalWithdrawals,
    closingBalance,
    transactions
  } = statementData;

  const lines = [];

  // 1. Statement Metadata & Summary Header
  lines.push('Cashly - Bank Account Statement');
  lines.push(`Bank Account,${escapeCsvValue(account.name)}`);
  lines.push(`Statement Period,${escapeCsvValue(dateRange.label)}`);
  lines.push(`Generated At,${escapeCsvValue(new Date(generatedAt).toLocaleString('en-IN'))}`);
  lines.push('');
  lines.push('Account Financial Summary');
  lines.push(`Opening Balance,${formatNumber(openingBalance)}`);
  lines.push(`Total Income (+),${formatNumber(totalIncome)}`);
  lines.push(`Total Expenses (-),${formatNumber(totalExpense)}`);
  lines.push(`Total Cash Withdrawals (-),${formatNumber(totalWithdrawals)}`);
  lines.push(`Closing Balance,${formatNumber(closingBalance)}`);
  lines.push('');

  // 2. Transaction Table Columns
  // Spreadsheet users can directly filter & sort from this row downwards
  lines.push('Date,Description,Type,Payment Method,Income,Expense,Withdrawal,Balance');

  // 3. Transaction Rows
  if (!transactions || transactions.length === 0) {
    lines.push('No transactions recorded for this period,,,,,,,');
  } else {
    transactions.forEach(tx => {
      let desc = tx.title;
      if (tx.description && tx.description.trim()) {
        desc += ` - ${tx.description.trim()}`;
      }

      const row = [
        escapeCsvValue(tx.date),
        escapeCsvValue(desc),
        escapeCsvValue(tx.type),
        escapeCsvValue(tx.paymentMethod),
        tx.income !== null ? formatNumber(tx.income) : '',
        tx.expense !== null ? formatNumber(tx.expense) : '',
        tx.withdrawal !== null ? formatNumber(tx.withdrawal) : '',
        formatNumber(tx.runningBalance)
      ];
      lines.push(row.join(','));
    });
  }

  // Prepend UTF-8 BOM (\uFEFF) so Excel and spreadsheet apps automatically recognize UTF-8
  return '\uFEFF' + lines.join('\r\n');
}
