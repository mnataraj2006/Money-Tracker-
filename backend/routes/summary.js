const express = require('express');
const router = express.Router();
const { User, Transaction, DailyClosing, CashCount } = require('../db_mongo');
const { authenticateToken } = require('../middleware/auth');
const CashCalculationService = require('../services/cashCalculationService');
const BankAccountService = require('../services/bankAccountService');

// Helper to normalize any date input to canonical YYYY-MM-DD
function normalizeToIsoDate(val) {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  // YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (ymdMatch) {
    const y = ymdMatch[1];
    const m = String(ymdMatch[2]).padStart(2, '0');
    const d = String(ymdMatch[3]).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const d = String(dmyMatch[1]).padStart(2, '0');
    const m = String(dmyMatch[2]).padStart(2, '0');
    const y = dmyMatch[3];
    return `${y}-${m}-${d}`;
  }
  return trimmed;
}

// 1. DASHBOARD SUMMARY — OPTIMIZED WITH MONGODB AGGREGATION & CASH SERVICE
router.get('/dashboard', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const today = normalizeToIsoDate(req.query.date) || req.query.date || new Date().toISOString().split('T')[0];

  try {
    const [user, cashData, todayAgg, recentTransactions, bankAccounts] = await Promise.all([
      User.findOne({ id: userId }).select('id fullName email profileImage').lean(),
      CashCalculationService.getExpectedCash(userId, today),
      Transaction.aggregate([
        { $match: { userId, date: today } },
        {
          $group: {
            _id: '$type',
            total: { $sum: '$amount' }
          }
        }
      ]),
      Transaction.find({ userId, date: today })
        .sort({ createdAt: -1 })
        .select('id type amount name transactionName category paymentMethod accountId description date createdAt')
        .lean(),
      BankAccountService.getAllAccountsSummary(userId)
    ]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let todayIncome = 0;
    let todayExpense = 0;

    todayAgg.forEach(item => {
      if (item._id === 'INCOME') todayIncome = item.total;
      if (item._id === 'EXPENSE') todayExpense = item.total;
    });

    const todayBalance = todayIncome - todayExpense;

    return res.json({
      user,
      today,
      todayIncome,
      todayExpense,
      todayBalance,
      todayCashIncome: cashData.todayCashIncome,
      todayCashExpense: cashData.todayCashExpense,
      todayCashWithdrawal: cashData.todayCashWithdrawal || 0,
      previousDayCash: cashData.previousDayCash,
      expectedCash: cashData.expectedCash,
      physicalCash: cashData.physicalCash,
      difference: cashData.difference,
      status: cashData.status,
      hasCounted: cashData.hasCounted,
      counts: cashData.counts,
      isClosed: cashData.isClosed,
      bankAccounts: bankAccounts || [],
      recentTransactions
    });
  } catch (err) {
    console.error('Error loading dashboard summary:', err);
    return res.status(500).json({ error: 'Failed to load dashboard summary' });
  }
});

// 2. DAILY HISTORY LIST — LIGHTWEIGHT DAILY SUMMARIES ONLY
router.get('/history', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const month = req.query.month || new Date().toISOString().substring(0, 7);

  try {
    const monthPrefix = `${month}-`;
    const monthRegex = new RegExp(`^${month}`);

    // Parallel MongoDB queries with lean() and projection
    const [monthTxsAgg, closingRows, countRows, prevClosingDoc] = await Promise.all([
      Transaction.aggregate([
        { $match: { userId, date: monthRegex } },
        {
          $group: {
            _id: { date: '$date', type: '$type', paymentMethod: '$paymentMethod' },
            totalAmount: { $sum: '$amount' },
            count: { $sum: 1 }
          }
        }
      ]),
      DailyClosing.find({ userId, date: monthRegex }).lean(),
      CashCount.find({ userId, date: monthRegex }).sort({ createdAt: -1 }).lean(),
      DailyClosing.findOne({ userId, date: { $lt: monthPrefix }, isClosed: true }).sort({ date: -1 }).lean()
    ]);

    let defaultOpeningCash = 0;
    if (prevClosingDoc) {
      defaultOpeningCash = prevClosingDoc.physicalCash !== undefined && prevClosingDoc.physicalCash !== null
        ? prevClosingDoc.physicalCash
        : prevClosingDoc.expectedClosingCash;
    } else {
      const prevCountDoc = await CashCount.findOne({ userId, date: { $lt: monthPrefix } }).sort({ date: -1, createdAt: -1 }).lean();
      if (prevCountDoc) defaultOpeningCash = prevCountDoc.physicalCash;
    }

    const datesMap = {};

    monthTxsAgg.forEach(item => {
      const date = item._id.date;
      const type = item._id.type;
      const paymentMethod = item._id.paymentMethod;
      const amount = item.totalAmount;

      if (!datesMap[date]) {
        datesMap[date] = {
          date,
          income: 0,
          expense: 0,
          cashIncome: 0,
          cashExpense: 0,
          cashWithdrawal: 0,
          status: 'TALLIED',
          openingCash: 0,
          expectedCash: 0,
          physicalCash: null,
          difference: 0,
          txCount: 0
        };
      }

      datesMap[date].txCount += item.count;
      if (type === 'INCOME') {
        datesMap[date].income += amount;
        if (paymentMethod === 'CASH') datesMap[date].cashIncome += amount;
      }
      if (type === 'EXPENSE') {
        datesMap[date].expense += amount;
        if (paymentMethod === 'CASH') datesMap[date].cashExpense += amount;
      }
      if (type === 'CASH_WITHDRAWAL') {
        datesMap[date].cashWithdrawal = (datesMap[date].cashWithdrawal || 0) + amount;
      }
    });

    closingRows.forEach(c => {
      if (!datesMap[c.date]) {
        datesMap[c.date] = {
          date: c.date,
          income: 0,
          expense: 0,
          cashIncome: c.cashIncome || 0,
          cashExpense: c.cashExpense || 0,
          cashWithdrawal: c.cashWithdrawal || 0,
          status: c.status,
          openingCash: c.openingCash || 0,
          expectedCash: c.expectedClosingCash || 0,
          physicalCash: c.physicalCash,
          difference: c.difference || 0,
          txCount: 0
        };
      } else {
        datesMap[c.date].status = c.status;
        datesMap[c.date].openingCash = c.openingCash || datesMap[c.date].openingCash;
        datesMap[c.date].expectedCash = c.expectedClosingCash || datesMap[c.date].expectedCash;
        datesMap[c.date].cashWithdrawal = c.cashWithdrawal || datesMap[c.date].cashWithdrawal || 0;
        datesMap[c.date].physicalCash = c.physicalCash;
        datesMap[c.date].difference = c.difference || 0;
      }
    });

    countRows.forEach(cnt => {
      if (!datesMap[cnt.date]) {
        datesMap[cnt.date] = {
          date: cnt.date,
          income: 0,
          expense: 0,
          cashIncome: 0,
          cashExpense: 0,
          cashWithdrawal: 0,
          status: 'TALLIED',
          openingCash: 0,
          expectedCash: cnt.physicalCash,
          physicalCash: cnt.physicalCash,
          difference: 0,
          txCount: 0
        };
      } else if (datesMap[cnt.date].physicalCash === null || datesMap[cnt.date].physicalCash === undefined) {
        datesMap[cnt.date].physicalCash = cnt.physicalCash;
      }
    });

    const sortedDates = Object.keys(datesMap).sort();
    let currentOpening = defaultOpeningCash;

    for (let d of sortedDates) {
      const item = datesMap[d];
      item.net = item.income - item.expense;
      if (!item.openingCash) {
        item.openingCash = currentOpening;
      }
      if (!item.expectedCash) {
        item.expectedCash = item.openingCash + item.cashIncome - item.cashExpense + (item.cashWithdrawal || 0);
      }
      if (item.physicalCash === null || item.physicalCash === undefined) {
        item.physicalCash = item.expectedCash;
      }
      item.difference = item.physicalCash - item.expectedCash;
      if (item.difference === 0) item.status = 'TALLIED';
      else if (item.difference < 0) item.status = 'SHORT';
      else if (item.difference > 0) item.status = 'EXTRA';

      currentOpening = item.physicalCash;
    }

    const dailyHistory = Object.values(datesMap).sort((a, b) => b.date.localeCompare(a.date));
    return res.json({ month, history: dailyHistory });
  } catch (err) {
    console.error('Error fetching history list:', err);
    return res.status(500).json({ error: 'Database error fetching history' });
  }
});

// 3. DEDICATED DAILY DETAILS ENDPOINT — FETCH TRANSACTIONS FOR SPECIFIC DATE ONLY
router.get('/daily-details', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const targetDate = req.query.date || new Date().toISOString().split('T')[0];

  try {
    const [cashData, dateTxs, countRow, closingRow, bankAccounts] = await Promise.all([
      CashCalculationService.getExpectedCash(userId, targetDate),
      Transaction.find({ userId, date: targetDate })
        .sort({ createdAt: -1 })
        .select('id type amount name transactionName category paymentMethod accountId description date createdAt')
        .lean(),
      CashCount.findOne({ userId, date: targetDate }).sort({ createdAt: -1 }).lean(),
      DailyClosing.findOne({ userId, date: targetDate }).lean(),
      BankAccountService.getAllAccountsSummary(userId)
    ]);

    const bankMap = {};
    (bankAccounts || []).forEach(b => { bankMap[b.id] = b.name; });

    const enrichedTransactions = dateTxs.map(tx => ({
      ...tx,
      transactionName: (tx.transactionName && tx.transactionName.trim())
        ? tx.transactionName.trim()
        : ((tx.name && tx.name.trim()) ? tx.name.trim() : (tx.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : 'Unnamed Transaction')),
      accountName: tx.accountId && tx.accountId !== 'CASH' ? (bankMap[tx.accountId] || 'Bank') : (tx.paymentMethod === 'CASH' ? 'Cash' : '')
    }));

    let dayIncome = 0;
    let dayExpense = 0;

    enrichedTransactions.forEach(t => {
      if (t.type === 'INCOME') dayIncome += t.amount;
      if (t.type === 'EXPENSE') dayExpense += t.amount;
    });

    return res.json({
      date: targetDate,
      income: dayIncome,
      expense: dayExpense,
      net: dayIncome - dayExpense,
      openingCash: cashData.previousDayCash,
      cashIncome: cashData.todayCashIncome,
      cashExpense: cashData.todayCashExpense,
      cashWithdrawal: cashData.todayCashWithdrawal || 0,
      expectedCash: cashData.expectedCash,
      physicalCash: cashData.physicalCash,
      difference: cashData.difference,
      status: cashData.status,
      isClosed: cashData.isClosed,
      counts: countRow || null,
      closingRow: closingRow || null,
      bankAccounts: bankAccounts || [],
      transactions: enrichedTransactions
    });
  } catch (err) {
    console.error('Error fetching daily details:', err);
    return res.status(500).json({ error: 'Failed to fetch daily details' });
  }
});

// 4. MONTHLY SUMMARY — MONGODB AGGREGATION PIPELINE
router.get('/monthly-summary', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const month = req.query.month || new Date().toISOString().substring(0, 7);

  try {
    const monthRegex = new RegExp(`^${month}`);

    // Single aggregation pipeline for totals and category breakdown
    const [totalsAgg, categoriesAgg] = await Promise.all([
      Transaction.aggregate([
        { $match: { userId, date: monthRegex } },
        {
          $group: {
            _id: null,
            totalIncome: {
              $sum: { $cond: [{ $eq: ['$type', 'INCOME'] }, '$amount', 0] }
            },
            totalExpenses: {
              $sum: { $cond: [{ $eq: ['$type', 'EXPENSE'] }, '$amount', 0] }
            },
            cashIncome: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ['$type', 'INCOME'] }, { $eq: ['$paymentMethod', 'CASH'] }] },
                  '$amount',
                  0
                ]
              }
            },
            cashExpenses: {
              $sum: {
                $cond: [
                  { $and: [{ $eq: ['$type', 'EXPENSE'] }, { $eq: ['$paymentMethod', 'CASH'] }] },
                  '$amount',
                  0
                ]
              }
            }
          }
        }
      ]),
      Transaction.aggregate([
        { $match: { userId, date: monthRegex, type: 'EXPENSE' } },
        {
          $group: {
            _id: {
              $cond: [
                { $gt: [{ $strLenCP: { $ifNull: ['$transactionName', ''] } }, 0] },
                '$transactionName',
                { $ifNull: ['$name', 'Expense'] }
              ]
            },
            amount: { $sum: '$amount' }
          }
        },
        { $sort: { amount: -1 } },
        { $limit: 10 }
      ])
    ]);

    const totals = totalsAgg.length > 0 ? totalsAgg[0] : { totalIncome: 0, totalExpenses: 0, cashIncome: 0, cashExpenses: 0 };
    const totalIncome = totals.totalIncome;
    const totalExpenses = totals.totalExpenses;
    const cashIncome = totals.cashIncome;
    const cashExpenses = totals.cashExpenses;

    const netBalance = totalIncome - totalExpenses;
    const totalFlow = totalIncome + totalExpenses;
    const incomePercent = totalFlow > 0 ? Math.round((totalIncome / totalFlow) * 100) : 50;
    const expensePercent = totalFlow > 0 ? 100 - incomePercent : 50;

    const expenseBreakdown = categoriesAgg.map(cat => ({
      name: cat._id || 'Expense',
      category: cat._id || 'Expense',
      amount: cat.amount,
      percentage: totalExpenses > 0 ? Math.round((cat.amount / totalExpenses) * 100) : 0
    }));

    return res.json({
      month,
      totalIncome,
      totalExpenses,
      netBalance,
      cashIncome,
      cashExpenses,
      incomePercent,
      expensePercent,
      expenseBreakdown,
      categoryBreakdown: expenseBreakdown,
      topExpenseItem: expenseBreakdown.length > 0 ? expenseBreakdown[0].name : 'None',
      topExpenseCategory: expenseBreakdown.length > 0 ? expenseBreakdown[0].name : 'None'
    });
  } catch (err) {
    console.error('Error generating monthly summary:', err);
    return res.status(500).json({ error: 'Failed to generate monthly summary' });
  }
});

// 5. DATE RANGE MULTI-DAY SUMMARY & DETAILED REPORT ENDPOINT
router.get('/range-report', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const rawFrom = req.query.from || req.query.fromDate;
  const rawTo = req.query.to || req.query.toDate || rawFrom;
  const fromDate = normalizeToIsoDate(rawFrom) || rawFrom;
  const toDate = normalizeToIsoDate(rawTo) || rawTo;

  if (!fromDate) {
    return res.status(400).json({ error: 'from date query parameter is required (YYYY-MM-DD)' });
  }

  try {
    const [rangeTxs, closingRows, countRows, bankAccounts, initialCashData] = await Promise.all([
      Transaction.find({
        userId,
        date: { $gte: fromDate, $lte: toDate }
      })
        .sort({ date: 1, createdAt: 1 })
        .select('id type amount name transactionName category paymentMethod accountId description date createdAt')
        .lean(),
      DailyClosing.find({
        userId,
        date: { $gte: fromDate, $lte: toDate }
      }).lean(),
      CashCount.find({
        userId,
        date: { $gte: fromDate, $lte: toDate }
      }).sort({ createdAt: -1 }).lean(),
      BankAccountService.getAllAccountsSummary(userId),
      CashCalculationService.getExpectedCash(userId, fromDate)
    ]);

    const bankMap = {};
    (bankAccounts || []).forEach(b => { bankMap[b.id] = b.name; });

    // Enrich transactions with resolved transactionName and accountName
    const enrichedTxs = rangeTxs.map(tx => ({
      ...tx,
      transactionName: (tx.transactionName && tx.transactionName.trim())
        ? tx.transactionName.trim()
        : ((tx.name && tx.name.trim()) ? tx.name.trim() : (tx.type === 'CASH_WITHDRAWAL' ? 'Cash Withdrawal' : 'Unnamed Transaction')),
      accountName: tx.accountId && tx.accountId !== 'CASH' ? (bankMap[tx.accountId] || 'Bank') : (tx.paymentMethod === 'CASH' ? 'Cash' : '')
    }));

    // Period Totals
    let totalIncome = 0;
    let totalExpense = 0;
    let cashIncome = 0;
    let cashExpense = 0;
    let cashWithdrawal = 0;
    let upiIncome = 0;
    let upiExpense = 0;

    const incomeByMethod = {};
    const expenseByMethod = {};

    let largestIncomeTx = null;
    let largestExpenseTx = null;

    // Per Bank Activity Map
    const bankActivity = {};
    (bankAccounts || []).forEach(b => {
      bankActivity[b.id] = {
        id: b.id,
        name: b.name,
        expectedBalance: b.expectedBalance || 0,
        upiIncome: 0,
        upiExpense: 0,
        cashWithdrawals: 0
      };
    });

    let incomeCount = 0;
    let expenseCount = 0;
    let cashTxCount = 0;
    let upiTxCount = 0;

    enrichedTxs.forEach(t => {
      const amt = parseFloat(t.amount) || 0;
      const method = t.paymentMethod || 'CASH';

      if (method === 'CASH') cashTxCount++;
      else upiTxCount++;

      if (t.type === 'INCOME') {
        totalIncome += amt;
        incomeCount++;
        incomeByMethod[method] = (incomeByMethod[method] || 0) + amt;

        if (method === 'CASH') {
          cashIncome += amt;
        } else {
          upiIncome += amt;
          if (t.accountId && bankActivity[t.accountId]) {
            bankActivity[t.accountId].upiIncome += amt;
          }
        }

        if (!largestIncomeTx || amt > largestIncomeTx.amount) {
          largestIncomeTx = { name: t.transactionName, amount: amt, date: t.date };
        }
      } else if (t.type === 'EXPENSE') {
        totalExpense += amt;
        expenseCount++;
        expenseByMethod[method] = (expenseByMethod[method] || 0) + amt;

        if (method === 'CASH') {
          cashExpense += amt;
        } else {
          upiExpense += amt;
          if (t.accountId && bankActivity[t.accountId]) {
            bankActivity[t.accountId].upiExpense += amt;
          }
        }

        if (!largestExpenseTx || amt > largestExpenseTx.amount) {
          largestExpenseTx = { name: t.transactionName, amount: amt, date: t.date };
        }
      } else if (t.type === 'CASH_WITHDRAWAL') {
        cashWithdrawal += amt;
        if (t.accountId && bankActivity[t.accountId]) {
          bankActivity[t.accountId].cashWithdrawals += amt;
        }
      }
    });

    const netSavings = totalIncome - totalExpense;
    const netCashChange = cashIncome - cashExpense + cashWithdrawal;
    const netUpiChange = upiIncome - upiExpense - cashWithdrawal;

    const openingCash = initialCashData.previousDayCash || 0;
    const closingCash = openingCash + netCashChange;

    // Generate all calendar dates in range inclusive (YYYY-MM-DD)
    const allDates = [];
    const [startY, startM, startD] = fromDate.split('-').map(Number);
    const [endY, endM, endD] = toDate.split('-').map(Number);
    const cur = new Date(startY, startM - 1, startD);
    const end = new Date(endY, endM - 1, endD);

    while (cur <= end) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      allDates.push(`${y}-${m}-${d}`);
      cur.setDate(cur.getDate() + 1);
    }

    // Map Closings / Counts
    const closingMap = {};
    closingRows.forEach(c => { closingMap[c.date] = c; });
    const countMap = {};
    countRows.forEach(c => { if (!countMap[c.date]) countMap[c.date] = c; });

    // Group transactions by date
    const txByDate = {};
    enrichedTxs.forEach(t => {
      if (!txByDate[t.date]) txByDate[t.date] = [];
      txByDate[t.date].push(t);
    });

    let highestIncomeDay = null;
    let highestExpenseDay = null;

    const dailyBreakdown = allDates.map(dateStr => {
      const dayTxs = txByDate[dateStr] || [];
      let dayIncome = 0;
      let dayExpense = 0;
      let dayCashIncome = 0;
      let dayCashExpense = 0;
      let dayWithdrawal = 0;

      dayTxs.forEach(t => {
        const amt = parseFloat(t.amount) || 0;
        if (t.type === 'INCOME') {
          dayIncome += amt;
          if (t.paymentMethod === 'CASH') dayCashIncome += amt;
        } else if (t.type === 'EXPENSE') {
          dayExpense += amt;
          if (t.paymentMethod === 'CASH') dayCashExpense += amt;
        } else if (t.type === 'CASH_WITHDRAWAL') {
          dayWithdrawal += amt;
        }
      });

      const dayNet = dayIncome - dayExpense;

      if (dayIncome > 0 && (!highestIncomeDay || dayIncome > highestIncomeDay.amount)) {
        highestIncomeDay = { date: dateStr, amount: dayIncome };
      }
      if (dayExpense > 0 && (!highestExpenseDay || dayExpense > highestExpenseDay.amount)) {
        highestExpenseDay = { date: dateStr, amount: dayExpense };
      }

      const closing = closingMap[dateStr];
      const count = countMap[dateStr];

      return {
        date: dateStr,
        income: dayIncome,
        expense: dayExpense,
        cashIncome: dayCashIncome,
        cashExpense: dayCashExpense,
        cashWithdrawal: dayWithdrawal,
        net: dayNet,
        isClosed: !!closing?.isClosed,
        physicalCash: count ? count.physicalCash : (closing ? closing.physicalCash : null),
        status: closing ? closing.status : (count ? 'COUNTED' : (dayTxs.length === 0 ? 'NO_ACTIVITY' : 'OPEN')),
        transactions: dayTxs
      };
    });

    return res.json({
      fromDate,
      toDate,
      daysCount: allDates.length,
      activeDaysCount: dailyBreakdown.filter(d => d.transactions.length > 0).length,
      totalIncome,
      totalExpense,
      netSavings,
      openingCash,
      closingCash,
      cashIncome,
      cashExpense,
      cashWithdrawal,
      netCashChange,
      upiIncome,
      upiExpense,
      netUpiChange,
      bankAccounts: Object.values(bankActivity),
      incomeByMethod,
      expenseByMethod,
      counts: {
        totalTransactions: enrichedTxs.length,
        incomeCount,
        expenseCount,
        cashTxCount,
        upiTxCount
      },
      highlights: {
        highestIncomeDay,
        highestExpenseDay,
        largestIncomeTx,
        largestExpenseTx
      },
      dailyBreakdown,
      transactions: enrichedTxs
    });
  } catch (err) {
    console.error('Error generating range report:', err);
    return res.status(500).json({ error: 'Failed to generate date range report' });
  }
});

module.exports = router;
