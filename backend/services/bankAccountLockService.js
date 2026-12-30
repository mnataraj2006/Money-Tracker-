/**
 * Shared Bank Account Transactional Lock Service (Phase 8).
 *
 * Ensures ALL writers touching bank balances — bulk saves, manual income/expense
 * creation, cash withdrawals, transaction edits/deletes, and bank opening-balance
 * updates — serialize on the same `BankAccount.__bulkLockVersion` document field
 * whenever the MongoDB topology supports multi-document ACID transactions.
 *
 * Deadlock prevention: always locks unique account IDs in sorted lexicographical order.
 * Safe math: computes snapshot expected balance using integer paise.
 */

const mongoose = require('mongoose');
const { BankAccount, Transaction } = require('../db_mongo');
const { toPaise } = require('../utils/financialExtractionUtils');

async function supportsTransactions(conn = mongoose.connection) {
  try {
    const db = conn && conn.db;
    if (!db) return false;
    const hello = await db.admin().command({ hello: 1 });
    return Boolean(hello && (hello.setName || hello.msg === 'isdbgrid'));
  } catch {
    return false;
  }
}

/**
 * Locks all unique user-owned bank accounts (excluding null/'CASH') in sorted order.
 * Returns a Map<accountId, lockedAccountDoc>. Throws if any account is missing/foreign.
 */
async function lockBankAccounts({ userId, accountIds, session, BankModel = BankAccount }) {
  const uniqueSorted = Array.from(
    new Set((accountIds || []).filter((id) => typeof id === 'string' && id.trim() && id.trim() !== 'CASH').map((id) => id.trim()))
  ).sort();

  const locked = new Map();
  for (const accId of uniqueSorted) {
    const acc = await BankModel.findOneAndUpdate(
      { id: accId, userId },
      { $inc: { __bulkLockVersion: 1 }, $set: { updatedAt: new Date() } },
      { ...(session ? { session } : {}), new: true }
    ).lean();

    if (!acc) {
      const err = new Error('Selected bank account was not found');
      err.code = 'INVALID_BANK_ACCOUNT';
      err.statusCode = 400;
      err.accountId = accId;
      throw err;
    }
    locked.set(accId, acc);
  }
  return locked;
}

/**
 * Computes an account's expected balance in integer paise within an optional transaction session.
 */
async function getAccountBalancePaise({ userId, account, session, TxModel = Transaction }) {
  const pipeline = [
    { $match: { userId, accountId: account.id } },
    { $group: { _id: '$type', total: { $sum: '$amount' } } }
  ];
  const agg = session
    ? await TxModel.aggregate(pipeline).session(session)
    : await TxModel.aggregate(pipeline);

  let balancePaise = toPaise(account.openingBalance || 0) || 0;
  for (const row of agg) {
    const p = toPaise(row.total) || 0;
    if (row._id === 'INCOME') balancePaise += p;
    if (row._id === 'EXPENSE') balancePaise -= p;
    if (row._id === 'CASH_WITHDRAWAL') balancePaise -= p;
  }
  return balancePaise;
}

/**
 * Runs a single-entry bank write inside a MongoDB ACID transaction when supported
 * (Atlas / replica set / mongos). Falls back cleanly to direct execution ONLY on
 * standalone dev MongoDB for backwards compatibility with existing manual routes.
 * (NOTE: Bulk saves NEVER call this fallback; bulk saves require transactions.)
 */
async function runWithOptionalBankTransaction(fn, deps = {}) {
  const conn = deps.connection || mongoose.connection;
  const checkTx = deps.supportsTransactions || (() => supportsTransactions(conn));
  const hasTx = await checkTx();

  if (!hasTx) {
    return fn(null);
  }

  const session = await conn.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  supportsTransactions,
  lockBankAccounts,
  getAccountBalancePaise,
  runWithOptionalBankTransaction
};
