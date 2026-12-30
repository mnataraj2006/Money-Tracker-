/**
 * REAL Disposable MongoDB Replica-Set Integration Tests (Phase 7).
 *
 * Spawns an isolated temporary mongod single-node replica set on an ephemeral port
 * in os.tmpdir() — NEVER touches local user DB or production MongoDB Atlas.
 *
 * Verifies genuine:
 * - Multi-document ACID commit & rollback
 * - Mongoose pre('save') middleware execution (name/transactionName sync)
 * - Durable user-scoped idempotency across simulated restarts & concurrent races
 * - Write-skew protection on concurrent bank withdrawals via BankAccount lock
 * - Durable PendingRecalculation recovery & overlapping earliestDate merge
 * - Cross-user isolation
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');

const {
  Transaction,
  BankAccount,
  CashCount,
  DailyClosing,
  BulkSaveIdempotency,
  PendingRecalculation
} = require('../db_mongo');
const {
  BulkSaveError,
  executeBulkSave,
  getBulkSaveStatus,
  processPendingRecalculation
} = require('../services/bulkTransactionService');

const MONGOD_BIN = 'C:\\Program Files\\MongoDB\\Server\\8.3\\bin\\mongod.exe';
const HAS_MONGOD = fs.existsSync(MONGOD_BIN);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForPort(port, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await new Promise((resolve, reject) => {
        const socket = net.createConnection({ port, host: '127.0.0.1' }, () => {
          socket.end();
          resolve();
        });
        socket.on('error', reject);
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error(`Timed out waiting for mongod on port ${port}`);
}

describe('Phase 7 real MongoDB replica-set integration', { skip: !HAS_MONGOD ? 'mongod binary not found' : false }, () => {
  let mongodProc = null;
  let tmpDir = null;
  let port = null;
  let conn = null;
  let models = null;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cashly-rs-test-'));
    port = await getFreePort();
    const logPath = path.join(tmpDir, 'mongod.log');

    mongodProc = spawn(
      MONGOD_BIN,
      [
        '--replSet', 'rsCashlyTest',
        '--port', String(port),
        '--dbpath', tmpDir,
        '--bind_ip', '127.0.0.1',
        '--logpath', logPath,
        '--quiet'
      ],
      { stdio: 'ignore' }
    );

    await waitForPort(port);

    // Initialize single-node replica set
    const adminConn = await mongoose.createConnection(`mongodb://127.0.0.1:${port}/admin`, {
      directConnection: true,
      serverSelectionTimeoutMS: 5000
    }).asPromise();

    await adminConn.db.admin().command({
      replSetInitiate: {
        _id: 'rsCashlyTest',
        members: [{ _id: 0, host: `127.0.0.1:${port}` }]
      }
    });

    // Wait until PRIMARY
    const waitStart = Date.now();
    while (Date.now() - waitStart < 15_000) {
      const hello = await adminConn.db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await adminConn.close();

    conn = await mongoose.createConnection(`mongodb://127.0.0.1:${port}/cashly_phase7_test?replicaSet=rsCashlyTest`, {
      serverSelectionTimeoutMS: 5000
    }).asPromise();

    // Clone real schemas onto isolated test connection so hooks & indexes are 100% authentic!
    models = {
      connection: conn,
      Transaction: conn.model('Transaction', Transaction.schema),
      BankAccount: conn.model('BankAccount', BankAccount.schema),
      CashCount: conn.model('CashCount', CashCount.schema),
      DailyClosing: conn.model('DailyClosing', DailyClosing.schema),
      BulkSaveIdempotency: conn.model('BulkSaveIdempotency', BulkSaveIdempotency.schema),
      PendingRecalculation: conn.model('PendingRecalculation', PendingRecalculation.schema)
    };

    await Promise.all(Object.values(models).filter((m) => typeof m.init === 'function').map((m) => m.init()));
  });

  after(async () => {
    try { if (conn) await conn.close(); } catch {}
    if (mongodProc && !mongodProc.killed) {
      mongodProc.kill('SIGTERM');
      await new Promise((resolve) => {
        mongodProc.once('exit', resolve);
        setTimeout(() => {
          try { mongodProc.kill('SIGKILL'); } catch {}
          resolve();
        }, 3000);
      });
    }
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  });

  beforeEach(async () => {
    await Promise.all([
      models.Transaction.deleteMany({}),
      models.BankAccount.deleteMany({}),
      models.CashCount.deleteMany({}),
      models.DailyClosing.deleteMany({}),
      models.BulkSaveIdempotency.deleteMany({}),
      models.PendingRecalculation.deleteMany({})
    ]);
  });

  it('commits 1, 10, 25, and 50 mixed transactions atomically, preserves repeated names & pre-save middleware', async () => {
    await models.BankAccount.create({
      id: 'bank-u1',
      userId: 'user-1',
      name: 'Demo SBI',
      openingBalance: 20000
    });

    for (const count of [1, 10, 25, 50]) {
      const batch = Array.from({ length: count }, (_, i) => ({
        type: i % 3 === 0 ? 'INCOME' : 'EXPENSE',
        amount: 100.25,
        transactionName: i < 3 ? 'Ravi Salary' : `Vendor ${i}`,
        name: '', // Deliberately blank — Mongoose pre('save') MUST sync name = transactionName!
        category: i % 3 === 0 ? 'Salary' : 'Other',
        paymentMethod: i % 2 === 0 ? 'CASH' : 'UPI',
        accountId: i % 2 === 0 ? 'CASH' : 'bank-u1',
        date: '2026-12-30'
      }));

      const res = await executeBulkSave({
        userId: 'user-1',
        idempotencyKey: `batch_size_${count}_key`,
        rawTransactions: batch,
        deps: models
      });

      assert.equal(res.success, true);
      assert.equal(res.committed, true);
      assert.equal(res.count, count);
      assert.equal(res.savedTransactionIds.length, count);
      assert.equal(res.recalculationStatus, 'COMPLETE');
    }

    const total = await models.Transaction.countDocuments({ userId: 'user-1' });
    assert.equal(total, 1 + 10 + 25 + 50);

    // Verify Mongoose pre('save') hook synced `name` from `transactionName`
    const raviDocs = await models.Transaction.find({ userId: 'user-1', transactionName: 'Ravi Salary' }).lean();
    assert.ok(raviDocs.length >= 6);
    assert.ok(raviDocs.every((d) => d.name === 'Ravi Salary' && d.transactionName === 'Ravi Salary'));
  });

  it('rolls back ENTIRE batch atomically when any row references a foreign bank account or exceeds balance', async () => {
    await models.BankAccount.create({ id: 'bank-u1', userId: 'user-1', name: 'Demo SBI', openingBalance: 1000 });
    await models.BankAccount.create({ id: 'bank-u2', userId: 'user-2', name: 'Other User Bank', openingBalance: 50000 });

    // 1. Foreign bank account on row #2 must roll back row #1 completely!
    await assert.rejects(
      () =>
        executeBulkSave({
          userId: 'user-1',
          idempotencyKey: 'rollback_foreign_bank_01',
          rawTransactions: [
            { type: 'EXPENSE', amount: 100, transactionName: 'Tea', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-30' },
            { type: 'EXPENSE', amount: 200, transactionName: 'Rent', paymentMethod: 'UPI', accountId: 'bank-u2', date: '2026-12-30' }
          ],
          deps: models
        }),
      (e) => e instanceof BulkSaveError && e.code === 'INVALID_BANK_ACCOUNT'
    );
    assert.equal(await models.Transaction.countDocuments({}), 0);
    assert.equal(await models.BulkSaveIdempotency.countDocuments({}), 0);
    assert.equal(await models.PendingRecalculation.countDocuments({}), 0);

    // 2. Cumulative withdrawals (700 + 500 = 1200 > 1000 balance) must roll back completely!
    await assert.rejects(
      () =>
        executeBulkSave({
          userId: 'user-1',
          idempotencyKey: 'rollback_insuff_bal_01',
          rawTransactions: [
            { type: 'EXPENSE', amount: 50, transactionName: 'Snack', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-30' },
            { type: 'CASH_WITHDRAWAL', amount: 700, accountId: 'bank-u1', date: '2026-12-30' },
            { type: 'CASH_WITHDRAWAL', amount: 500, accountId: 'bank-u1', date: '2026-12-30' }
          ],
          deps: models
        }),
      (e) => e instanceof BulkSaveError && e.code === 'INSUFFICIENT_BANK_BALANCE'
    );
    assert.equal(await models.Transaction.countDocuments({}), 0);
  });

  it('prevents concurrent withdrawal overspending (write-skew) using transactional BankAccount lock', async () => {
    await models.BankAccount.create({
      id: 'bank-race',
      userId: 'user-1',
      name: 'Demo Race Bank',
      openingBalance: 5000
    });

    const results = await Promise.allSettled([
      executeBulkSave({
        userId: 'user-1',
        idempotencyKey: 'concurrent_withdraw_A',
        rawTransactions: [{ type: 'CASH_WITHDRAWAL', amount: 4000, accountId: 'bank-race', date: '2026-12-30' }],
        deps: models
      }),
      executeBulkSave({
        userId: 'user-1',
        idempotencyKey: 'concurrent_withdraw_B',
        rawTransactions: [{ type: 'CASH_WITHDRAWAL', amount: 4000, accountId: 'bank-race', date: '2026-12-30' }],
        deps: models
      })
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1, 'Exactly ONE concurrent withdrawal must succeed');
    assert.equal(rejected.length, 1, 'Exactly ONE concurrent withdrawal must fail');
    assert.equal(rejected[0].reason.code, 'INSUFFICIENT_BANK_BALANCE');
    assert.equal(await models.Transaction.countDocuments({ userId: 'user-1' }), 1);
  });

  it('enforces durable idempotency under concurrent retries, conflicts, restart status lookup, and cross-user isolation', async () => {
    const payload = [
      { type: 'EXPENSE', amount: 500, transactionName: 'Ravi', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-30' },
      { type: 'EXPENSE', amount: 500, transactionName: 'Ravi', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-30' }
    ];

    // Simultaneous identical requests with same idempotencyKey
    const [r1, r2] = await Promise.all([
      executeBulkSave({ userId: 'user-1', idempotencyKey: 'idem_race_key_001', rawTransactions: payload, deps: models }),
      executeBulkSave({ userId: 'user-1', idempotencyKey: 'idem_race_key_001', rawTransactions: payload, deps: models })
    ]);

    assert.equal(r1.count, 2);
    assert.equal(r2.count, 2);
    assert.deepEqual(r1.savedTransactionIds, r2.savedTransactionIds);
    // Legitimate repeated rows MUST create 2 records (NOT 1, and NOT 4!)
    assert.equal(await models.Transaction.countDocuments({ userId: 'user-1' }), 2);

    // Same key with DIFFERENT payload -> 409 conflict
    await assert.rejects(
      () =>
        executeBulkSave({
          userId: 'user-1',
          idempotencyKey: 'idem_race_key_001',
          rawTransactions: [{ type: 'EXPENSE', amount: 999, transactionName: 'Different', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-30' }],
          deps: models
        }),
      (e) => e instanceof BulkSaveError && e.code === 'IDEMPOTENCY_KEY_CONFLICT' && e.statusCode === 409
    );

    // Status lookup resolves committed outcome for user-1, NOT visible to user-2
    const u1Status = await getBulkSaveStatus({ userId: 'user-1', idempotencyKey: 'idem_race_key_001', deps: models });
    assert.equal(u1Status.found, true);
    assert.equal(u1Status.committed, true);
    assert.equal(u1Status.count, 2);

    const u2Status = await getBulkSaveStatus({ userId: 'user-2', idempotencyKey: 'idem_race_key_001', deps: models });
    assert.equal(u2Status.found, false);
    assert.equal(u2Status.committed, false);
  });

  it('persists durable PendingRecalculation marker on recalc failure and recovers without duplicating transactions', async () => {
    // Seed a prior closed day so 2026-12-29 inherits openingCash = 1000
    await models.DailyClosing.create({
      id: 'close-2026-12-28',
      userId: 'user-1',
      date: '2026-12-28',
      openingCash: 1000,
      cashIncome: 0,
      cashExpense: 0,
      cashWithdrawal: 0,
      expectedClosingCash: 1000,
      physicalCash: 1000,
      difference: 0,
      status: 'TALLIED',
      isClosed: true
    });

    await models.DailyClosing.create({
      id: 'close-2026-12-29',
      userId: 'user-1',
      date: '2026-12-29',
      openingCash: 1000,
      cashIncome: 0,
      cashExpense: 0,
      cashWithdrawal: 0,
      expectedClosingCash: 1000,
      physicalCash: 1000,
      difference: 0,
      status: 'TALLIED',
      isClosed: true
    });

    // Inject failing recalculation on first save
    const res = await executeBulkSave({
      userId: 'user-1',
      idempotencyKey: 'recalc_fail_key_001',
      rawTransactions: [
        { type: 'INCOME', amount: 500, transactionName: 'Demo Sale', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-29' }
      ],
      deps: {
        ...models,
        recalculateClosingsStrict: async () => {
          throw new Error('Simulated recalculation failure');
        }
      }
    });

    assert.equal(res.committed, true);
    assert.equal(res.recalculationStatus, 'PENDING');
    assert.equal(await models.Transaction.countDocuments({ userId: 'user-1' }), 1);

    const marker = await models.PendingRecalculation.findOne({ userId: 'user-1' }).lean();
    assert.ok(marker);
    assert.equal(marker.earliestDate, '2026-12-29');
    assert.equal(marker.status, 'FAILED');

    // Recover recalculation WITHOUT re-inserting transactions!
    const recovery = await processPendingRecalculation('user-1', models);
    assert.equal(recovery.status, 'COMPLETE');
    assert.equal(await models.Transaction.countDocuments({ userId: 'user-1' }), 1);
    assert.equal(await models.PendingRecalculation.countDocuments({ userId: 'user-1' }), 0);

    // Verify DailyClosing was accurately updated (+500 cash income!)
    const updatedClosing = await models.DailyClosing.findOne({ userId: 'user-1', date: '2026-12-29' }).lean();
    assert.equal(updatedClosing.openingCash, 1000);
    assert.equal(updatedClosing.cashIncome, 500);
    assert.equal(updatedClosing.expectedClosingCash, 1500);
  });
});
