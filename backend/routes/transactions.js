const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { Transaction, BankAccount } = require('../db_mongo');
const { authenticateToken } = require('../middleware/auth');
const { recalculateDailyClosingsFrom } = require('./cash');
const BankAccountService = require('../services/bankAccountService');
const { toPaise } = require('../utils/financialExtractionUtils');
const {
  lockBankAccounts,
  getAccountBalancePaise,
  runWithOptionalBankTransaction
} = require('../services/bankAccountLockService');
const {
  BulkSaveError,
  executeBulkSave,
  getBulkSaveStatus,
  processPendingRecalculation
} = require('../services/bulkTransactionService');

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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

// GET ALL TRANSACTIONS WITH OPTIONAL PAGINATION AND FILTERS
router.get('/', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { date, type, category, search, month, accountId, page, limit, from, to } = req.query;

  try {
    const query = { userId };

    const normDate = normalizeToIsoDate(date);
    const normFrom = normalizeToIsoDate(from);
    const normTo = normalizeToIsoDate(to);

    if (normDate) {
      query.date = normDate;
    } else if (normFrom || normTo) {
      query.date = {};
      if (normFrom) query.date.$gte = normFrom;
      if (normTo) query.date.$lte = normTo;
    } else if (month && /^\d{4}-\d{2}$/.test(String(month).trim())) {
      query.date = { $regex: `^${escapeRegex(String(month).trim())}` };
    }

    if (type && ['INCOME', 'EXPENSE', 'CASH_WITHDRAWAL'].includes(type)) {
      query.type = type;
    }

    if (category) {
      query.category = category;
    }

    if (accountId) {
      query.accountId = accountId;
    }

    if (search) {
      const searchRegex = new RegExp(escapeRegex(String(search).slice(0, 100)), 'i');
      query.$or = [
        { transactionName: searchRegex },
        { name: searchRegex },
        { description: searchRegex },
        { paymentMethod: searchRegex }
      ];
    }

    // Pagination logic
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 50;
    const skip = (pageNum - 1) * limitNum;

    const [transactions, total] = await Promise.all([
      Transaction.find(query)
        .sort({ date: -1, createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .select('id type amount name transactionName category paymentMethod accountId description date createdAt')
        .lean(),
      Transaction.countDocuments(query)
    ]);

    return res.json({
      transactions,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (err) {
    console.error('Error fetching transactions:', err);
    return res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

// BULK SAVE TRANSACTIONS (Phase 7 — Atomic, Idempotent, Strictly Validated)
// Registered BEFORE /:id routes so paths never collide.
router.post('/bulk', authenticateToken, async (req, res) => {
  const userId = req.user && req.user.userId;
  const headerKey = req.headers['idempotency-key'];
  const idempotencyKey = (req.body && req.body.idempotencyKey) || (typeof headerKey === 'string' ? headerKey : '');
  const rawTransactions = req.body ? req.body.transactions : undefined;

  try {
    const result = await executeBulkSave({
      userId,
      idempotencyKey,
      rawTransactions
    });
    return res.status(result.replayed ? 200 : 201).json(result);
  } catch (err) {
    if (err instanceof BulkSaveError) {
      return res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {})
      });
    }
    console.error('[Bulk Save Error]', err?.name || 'Error', err?.code || '');
    return res.status(500).json({
      error: 'Failed to save transactions atomically.',
      code: 'INTERNAL_BULK_SAVE_ERROR'
    });
  }
});

// CHECK BULK SAVE STATUS BY IDEMPOTENCY KEY (resolves uncertain commit outcomes safely)
router.get('/bulk-status/:idempotencyKey', authenticateToken, async (req, res) => {
  const userId = req.user && req.user.userId;
  try {
    const status = await getBulkSaveStatus({
      userId,
      idempotencyKey: req.params.idempotencyKey
    });
    return res.json(status);
  } catch (err) {
    if (err instanceof BulkSaveError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    return res.status(500).json({ error: 'Failed to check save status.', code: 'STATUS_CHECK_ERROR' });
  }
});

// RETRY PENDING DAILY CLOSING RECALCULATION (durable marker recovery)
router.post('/bulk/retry-recalculation', authenticateToken, async (req, res) => {
  const userId = req.user && req.user.userId;
  try {
    const result = await processPendingRecalculation(userId);
    return res.json({
      success: result.status === 'COMPLETE',
      recalculationStatus: result.status,
      earliestDate: result.earliestDate || null
    });
  } catch {
    return res.status(500).json({
      error: 'Failed to recalculate daily closings.',
      code: 'RECALCULATION_RETRY_FAILED'
    });
  }
});

// GET TRANSACTION BY ID
router.get('/:id', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { id } = req.params;

  try {
    const tx = await Transaction.findOne({ id, userId });
    if (!tx) {
      return res.status(404).json({ error: 'Transaction not found' });
    }
    return res.json({ transaction: tx });
  } catch (err) {
    return res.status(500).json({ error: 'Error fetching transaction' });
  }
});

// CREATE TRANSACTION
router.post('/', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { type, amount, name, transactionName, category, paymentMethod, accountId, description, date } = req.body;

  if (!type || !['INCOME', 'EXPENSE', 'CASH_WITHDRAWAL'].includes(type)) {
    return res.status(400).json({ error: 'Valid transaction type (INCOME, EXPENSE, or CASH_WITHDRAWAL) is required' });
  }

  const numericAmount = parseFloat(amount);
  if (isNaN(numericAmount) || numericAmount <= 0) {
    return res.status(400).json({ error: 'Amount must be a positive number greater than 0' });
  }

  if (type === 'CASH_WITHDRAWAL') {
    if (!accountId) {
      return res.status(400).json({ error: 'Please select a bank account for cash withdrawal' });
    }
    const bankAcc = await BankAccount.findOne({ id: accountId, userId });
    if (!bankAcc) {
      return res.status(400).json({ error: 'Selected bank account was not found' });
    }
    const summary = await BankAccountService.getAccountSummary(userId, accountId);
    if (summary && numericAmount > summary.expectedBalance) {
      return res.status(400).json({ error: 'Insufficient bank balance' });
    }
  } else {
    if (!paymentMethod || !['CASH', 'UPI', 'BANK', 'CARD', 'OTHER'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Valid payment method is required' });
    }
  }

  let targetAccountId = null;
  if (type === 'CASH_WITHDRAWAL') {
    targetAccountId = accountId;
  } else if (paymentMethod === 'CASH') {
    targetAccountId = 'CASH';
  } else if (paymentMethod === 'UPI') {
    if (!accountId) {
      return res.status(400).json({ error: 'Please select a bank account for UPI transaction' });
    }
    const bankAcc = await BankAccount.findOne({ id: accountId, userId });
    if (!bankAcc) {
      return res.status(400).json({ error: 'Selected bank account was not found' });
    }
    targetAccountId = accountId;
  } else {
    targetAccountId = accountId || null;
  }

  const txDate = date || new Date().toISOString().split('T')[0];
  const txId = crypto.randomUUID();

  // Sanitize description string and extract name
  const cleanDescription = (description && description.trim() !== 'string') ? description.trim() : '';
  const cleanName = type === 'CASH_WITHDRAWAL'
    ? 'Cash Withdrawal'
    : (transactionName !== undefined ? transactionName : (name || '')).trim();

  try {
    const newTx = await runWithOptionalBankTransaction(async (session) => {
      // Acquire shared BankAccount lock so concurrent bulk-vs-single & single-vs-single
      // writes cannot overspend the same account (Phase 8 concurrency safeguard).
      if (targetAccountId && targetAccountId !== 'CASH') {
        const lockedMap = await lockBankAccounts({ userId, accountIds: [targetAccountId], session });
        if (type === 'CASH_WITHDRAWAL') {
          const acc = lockedMap.get(targetAccountId);
          const balancePaise = await getAccountBalancePaise({ userId, account: acc, session });
          const reqPaise = toPaise(numericAmount);
          if (reqPaise !== null && reqPaise > balancePaise) {
            const err = new Error('Insufficient bank balance');
            err.statusCode = 400;
            throw err;
          }
        }
      }

      const txDoc = new Transaction({
        id: txId,
        userId,
        type,
        amount: numericAmount,
        transactionName: cleanName,
        name: cleanName,
        category: type === 'CASH_WITHDRAWAL' ? '' : (category || '').trim(),
        paymentMethod: type === 'CASH_WITHDRAWAL' ? 'BANK' : paymentMethod,
        accountId: targetAccountId,
        description: cleanDescription,
        date: txDate
      });

      await txDoc.save(session ? { session } : undefined);
      return txDoc;
    });

    recalculateDailyClosingsFrom(userId, txDate).catch(err => console.error('Background closing recalculation error:', err));

    return res.json({
      message: 'Transaction saved successfully',
      transaction: newTx
    });
  } catch (err) {
    if (err && err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    console.error('Error saving transaction:', err);
    return res.status(500).json({ error: 'Failed to create transaction' });
  }
});

// UPDATE TRANSACTION
router.put('/:id', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { id } = req.params;
  const { type, amount, name, transactionName, category, paymentMethod, accountId, description, date } = req.body;

  try {
    const existing = await Transaction.findOne({ id, userId });
    if (!existing) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const effectiveType = type || existing.type;
    const oldDate = existing.date;
    const oldAmount = existing.amount;
    const oldAccountId = existing.accountId;

    if (effectiveType === 'CASH_WITHDRAWAL') {
      const targetAccId = accountId !== undefined ? accountId : existing.accountId;
      if (!targetAccId) {
        return res.status(400).json({ error: 'Please select a bank account' });
      }
      const bankAcc = await BankAccount.findOne({ id: targetAccId, userId });
      if (!bankAcc) {
        return res.status(400).json({ error: 'Selected bank account was not found' });
      }

      const newAmount = amount !== undefined ? parseFloat(amount) : existing.amount;
      if (isNaN(newAmount) || newAmount <= 0) {
        return res.status(400).json({ error: 'Amount must be a positive number' });
      }

      // Check sufficient balance restoring previous transaction amount
      const summary = await BankAccountService.getAccountSummary(userId, targetAccId);
      const available = (summary ? summary.expectedBalance : 0) + (oldAccountId === targetAccId ? oldAmount : 0);
      if (newAmount > available) {
        return res.status(400).json({ error: 'Insufficient bank balance' });
      }

      existing.amount = newAmount;
      existing.accountId = targetAccId;
      existing.paymentMethod = 'BANK';
      existing.transactionName = 'Cash Withdrawal';
      existing.name = 'Cash Withdrawal';
      existing.category = '';
      if (description !== undefined) {
        existing.description = (description && description.trim() !== 'string') ? description.trim() : '';
      }
      if (date) existing.date = date;
    } else {
      const effectivePaymentMethod = paymentMethod || existing.paymentMethod;
      if (effectivePaymentMethod === 'CASH') {
        existing.accountId = 'CASH';
      } else if (effectivePaymentMethod === 'UPI') {
        const targetAccId = accountId !== undefined ? accountId : existing.accountId;
        if (!targetAccId || targetAccId === 'CASH') {
          return res.status(400).json({ error: 'Please select a bank account for UPI transaction' });
        }
        const bankAcc = await BankAccount.findOne({ id: targetAccId, userId });
        if (!bankAcc) {
          return res.status(400).json({ error: 'Selected bank account was not found' });
        }
        existing.accountId = targetAccId;
      } else if (accountId !== undefined) {
        existing.accountId = accountId;
      }

      if (type) existing.type = type;
      if (amount) {
        const num = parseFloat(amount);
        if (isNaN(num) || num <= 0) return res.status(400).json({ error: 'Amount must be a positive number' });
        existing.amount = num;
      }
      if (transactionName !== undefined || name !== undefined) {
        const updatedName = (transactionName !== undefined ? transactionName : name).trim();
        existing.transactionName = updatedName;
        existing.name = updatedName;
      }
      if (category !== undefined) existing.category = (category || '').trim();
      if (paymentMethod) existing.paymentMethod = paymentMethod;
      if (description !== undefined) {
        existing.description = (description && description.trim() !== 'string') ? description.trim() : '';
      }
      if (date) existing.date = date;
    }

    existing.updatedAt = new Date();
    const accountsToLock = [oldAccountId, existing.accountId].filter((a) => a && a !== 'CASH');
    const savedTx = await runWithOptionalBankTransaction(async (session) => {
      if (accountsToLock.length > 0) {
        const lockedMap = await lockBankAccounts({ userId, accountIds: accountsToLock, session });
        if (effectiveType === 'CASH_WITHDRAWAL' && existing.accountId && existing.accountId !== 'CASH') {
          const acc = lockedMap.get(existing.accountId);
          const balancePaise = await getAccountBalancePaise({ userId, account: acc, session });
          const oldImpactPaise =
            oldAccountId === existing.accountId
              ? (toPaise(oldAmount) || 0) * (existing.type === 'INCOME' ? -1 : 1)
              : 0;
          const availablePaise = balancePaise + oldImpactPaise;
          const reqPaise = toPaise(existing.amount);
          if (reqPaise !== null && reqPaise > availablePaise) {
            const err = new Error('Insufficient bank balance');
            err.statusCode = 400;
            throw err;
          }
        }
      }
      await existing.save(session ? { session } : undefined);
      return existing;
    });

    const minDate = oldDate < savedTx.date ? oldDate : savedTx.date;
    recalculateDailyClosingsFrom(userId, minDate).catch(err => console.error('Background closing recalculation error:', err));

    return res.json({
      message: 'Transaction updated successfully',
      transaction: savedTx
    });
  } catch (err) {
    if (err && err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    return res.status(500).json({ error: 'Failed to update transaction' });
  }
});

// DELETE TRANSACTION
router.delete('/:id', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { id } = req.params;

  try {
    const deleted = await runWithOptionalBankTransaction(async (session) => {
      const existing = await Transaction.findOne({ id, userId }).session(session || null);
      if (!existing) return null;
      if (existing.accountId && existing.accountId !== 'CASH') {
        await lockBankAccounts({ userId, accountIds: [existing.accountId], session });
      }
      return Transaction.findOneAndDelete({ id, userId }, session ? { session } : undefined);
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Transaction not found' });
    }
    recalculateDailyClosingsFrom(userId, deleted.date).catch(err => console.error('Background closing recalculation error:', err));
    return res.json({ message: 'Transaction deleted successfully', id });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to delete transaction' });
  }
});

module.exports = router;
