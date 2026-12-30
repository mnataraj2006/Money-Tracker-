/**
 * Phase 8 Comprehensive Security, Financial Integrity, Audio Validation,
 * Concurrency & Performance Audit Tests.
 *
 * Uses a real disposable MongoDB 8.3.4 replica set (in os.tmpdir()) for genuine
 * bulk-vs-single concurrency, generation-based recalculation races, and
 * cross-connection restart durability verification.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const mongoose = require('mongoose');

const {
  AudioValidationError,
  parseWebmDurationSeconds,
  parseMp4DurationSeconds,
  parseOggOpusDurationSeconds,
  parseFlacDurationSeconds,
  validateAudioUpload
} = require('../utils/audioValidation');
const { extractTransactionsFromAudio } = require('../services/voiceExtractionService');
const { matchExtractedTransactions } = require('../services/nameMatchingService');
const {
  Transaction,
  BankAccount,
  CashCount,
  DailyClosing,
  BulkSaveIdempotency,
  PendingRecalculation
} = require('../db_mongo');
const {
  lockBankAccounts,
  getAccountBalancePaise
} = require('../services/bankAccountLockService');
const {
  executeBulkSave,
  getBulkSaveStatus,
  processPendingRecalculation
} = require('../services/bulkTransactionService');
const { toPaise } = require('../utils/financialExtractionUtils');

const MONGOD_BIN = 'C:\\Program Files\\MongoDB\\Server\\8.3\\bin\\mongod.exe';
const HAS_MONGOD = fs.existsSync(MONGOD_BIN);

// Helpers to build minimal valid binary audio containers for duration testing
function makeWebmBuffer(durationSeconds, timescaleNs = 1_000_000) {
  const ebmlHeader = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01]);
  const scaleVal = Buffer.alloc(4);
  scaleVal.writeUInt32BE(timescaleNs, 0);
  const scaleElem = Buffer.concat([Buffer.from([0x2a, 0xd7, 0xb1, 0x84]), scaleVal]);
  const durVal = Buffer.alloc(8);
  durVal.writeDoubleBE((durationSeconds * 1e9) / timescaleNs, 0);
  const durElem = Buffer.concat([Buffer.from([0x44, 0x89, 0x88]), durVal]);
  const infoPayload = Buffer.concat([scaleElem, durElem]);
  const infoElem = Buffer.concat([Buffer.from([0x15, 0x49, 0xa9, 0x66, 0x80 | infoPayload.length]), infoPayload]);
  return Buffer.concat([ebmlHeader, infoElem, Buffer.alloc(120, 0)]);
}

function makeMp4Buffer(durationSeconds, timescale = 1000) {
  const ftyp = Buffer.alloc(20);
  ftyp.writeUInt32BE(20, 0);
  ftyp.write('ftypisom', 4, 'ascii');
  ftyp.write('isom', 16, 'ascii');

  const mvhdPayload = Buffer.alloc(24);
  mvhdPayload[0] = 0; // version 0
  mvhdPayload.writeUInt32BE(timescale, 12);
  mvhdPayload.writeUInt32BE(Math.round(durationSeconds * timescale), 16);
  const mvhd = Buffer.concat([Buffer.alloc(8), mvhdPayload]);
  mvhd.writeUInt32BE(mvhd.length, 0);
  mvhd.write('mvhd', 4, 'ascii');

  const moov = Buffer.concat([Buffer.alloc(8), mvhd]);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');

  return Buffer.concat([ftyp, moov, Buffer.alloc(100, 0)]);
}

function makeOggOpusBuffer(durationSeconds, preSkip = 312) {
  const page1 = Buffer.alloc(48);
  page1.write('OggS', 0, 'ascii');
  page1.write('OpusHead', 28, 'ascii');
  page1.writeUInt16LE(preSkip, 38);

  const page2 = Buffer.alloc(80);
  page2.write('OggS', 0, 'ascii');
  const granule = BigInt(Math.round(durationSeconds * 48_000) + preSkip);
  page2.writeUInt32LE(Number(granule & 0xffffffffn), 6);
  page2.writeUInt32LE(Number(granule >> 32n), 10);

  return Buffer.concat([page1, page2]);
}

function makeFlacBuffer(durationSeconds, sampleRate = 16000) {
  const totalSamples = BigInt(Math.round(durationSeconds * sampleRate));
  const buf = Buffer.alloc(120, 0);
  buf.write('fLaC', 0, 'ascii');
  buf[4] = 0x80; // last metadata block, type 0 = STREAMINFO
  buf[5] = 0; buf[6] = 0; buf[7] = 34; // STREAMINFO length = 34
  buf[18] = (sampleRate >> 12) & 0xff;
  buf[19] = (sampleRate >> 4) & 0xff;
  buf[20] = (sampleRate << 4) & 0xf0;
  buf[21] = Number((totalSamples >> 32n) & 0x0fn);
  buf.writeUInt32BE(Number(totalSamples & 0xffffffffn), 22);
  return buf;
}

describe('Phase 8 compressed audio container duration validation', () => {
  it('parses WebM, MP4/M4A, OGG/Opus, and FLAC container durations accurately', () => {
    assert.equal(parseWebmDurationSeconds(makeWebmBuffer(42.5)), 42.5);
    assert.equal(parseMp4DurationSeconds(makeMp4Buffer(120.25)), 120.25);
    assert.equal(parseOggOpusDurationSeconds(makeOggOpusBuffer(15.5)), 15.5);
    assert.equal(parseFlacDurationSeconds(makeFlacBuffer(60)), 60);
  });

  it('rejects >300s WebM, MP4, OGG/Opus, and FLAC even when client lies with durationSeconds=10', () => {
    const cases = [
      { buf: makeWebmBuffer(360), mime: 'audio/webm' },
      { buf: makeMp4Buffer(360), mime: 'audio/mp4' },
      { buf: makeOggOpusBuffer(360), mime: 'audio/ogg' },
      { buf: makeFlacBuffer(360), mime: 'audio/flac' }
    ];
    for (const c of cases) {
      assert.throws(
        () => validateAudioUpload({ buffer: c.buf, mimeType: c.mime, declaredDurationSeconds: 10 }),
        (err) => err instanceof AudioValidationError && err.code === 'AUDIO_DURATION_EXCEEDED'
      );
    }
  });
});

describe('Phase 8 credential & provider privacy hardening', () => {
  it('removes hardcoded Atlas URI and static JWT secret fallbacks from source', () => {
    const dbSrc = fs.readFileSync(path.join(__dirname, '..', 'db_mongo.js'), 'utf8');
    const authSrc = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'auth.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

    assert.equal(dbSrc.includes('mongodb+srv://'), false);
    assert.equal(authSrc.includes('money_tracker_secret_key_2026'), false);
    assert.equal(serverSrc.includes("Access-Control-Allow-Origin', '*'"), false);
    assert.ok(serverSrc.includes('Idempotency-Key'));
  });

  it('fails fast in NODE_ENV=production when JWT_SECRET or MONGODB_URI is absent', () => {
    const authCheck = spawnSync(
      process.execPath,
      ['-e', "require('./middleware/auth')"],
      {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: '' },
        encoding: 'utf8'
      }
    );
    assert.notEqual(authCheck.status, 0);
    assert.match(authCheck.stderr, /JWT_SECRET/);

    const dbCheck = spawnSync(
      process.execPath,
      ['-e', "const { connectDB } = require('./db_mongo'); connectDB('').then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(2); });"],
      {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, NODE_ENV: 'production', MONGODB_URI: '' },
        encoding: 'utf8'
      }
    );
    assert.equal(dbCheck.status, 2);
    assert.match(dbCheck.stderr, /MONGODB_URI/);
  });

  it('sends opaque temporary bank IDs (acct_1) to Gemini and remaps back to real ID', async () => {
    let capturedSystem = '';
    const realId = 'secret-db-uuid-9876-5432';
    const mockClient = {
      interactions: {
        create: async (payload) => {
          capturedSystem = payload.system_instruction;
          return {
            status: 'completed',
            output_text: JSON.stringify({
              transcript: 'SBI 500 petrol UPI',
              detectedLanguage: 'en',
              unresolvedSegments: [],
              transactions: [
                {
                  sourceSegment: 'SBI 500 petrol UPI',
                  type: 'EXPENSE',
                  amount: 500,
                  calculation: null,
                  isCorrection: false,
                  rawName: 'Petrol',
                  category: 'Petrol',
                  categorySource: 'EXPLICIT',
                  paymentMethod: 'UPI',
                  accountHint: 'SBI',
                  matchedAccountId: 'acct_1',
                  description: '',
                  date: '2026-12-30',
                  dateSource: 'EXPLICIT',
                  ambiguityNotes: []
                }
              ]
            })
          };
        }
      }
    };

    const res = await extractTransactionsFromAudio({
      audioBuffer: makeWebmBuffer(3),
      mimeType: 'audio/webm',
      referenceDate: '2026-12-30',
      bankAccounts: [{ id: realId, name: 'Demo SBI' }],
      client: mockClient,
      config: { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 10000, maxBatchSize: 50 }
    });

    assert.equal(capturedSystem.includes(realId), false);
    assert.ok(capturedSystem.includes('acct_1'));
    assert.equal(res.transactions[0].matchedAccountId, realId);
  });
});

describe('Phase 8 large dictionary matching benchmark (550+ names)', () => {
  it('matches accurately across 550 distinct historical names with bounded latency', () => {
    const dictionary = Array.from({ length: 550 }, (_, i) => ({
      canonicalName: i === 0 ? 'Ravi Salary' : i === 1 ? 'Senthil Kumar' : i === 2 ? 'Sri Murugan Traders 2' : i === 3 ? 'Sri Murugan Traders 1' : `Historical Party ${i}`,
      totalCount: i < 4 ? 12 : 1,
      incomeCount: i === 0 ? 6 : 0,
      expenseCount: i === 0 ? 6 : 1,
      lastUsedDate: i === 0 ? '2022-03-14' : '2025-11-10',
      categories: i === 0 ? [{ category: 'Salary', count: 12 }] : [{ category: 'Other', count: 1 }],
      types: i === 0 ? ['INCOME', 'EXPENSE'] : ['EXPENSE']
    }));

    const start = performance.now();
    const matched = matchExtractedTransactions(
      [
        { rawName: 'ரவி சம்பளம்', type: null, amount: 10000, sourceSegment: 'ரவி சம்பளம் 10000', reviewReasons: ['MISSING_OR_AMBIGUOUS_TYPE'] },
        { rawName: 'Senthilkumar', type: 'EXPENSE', amount: 500, sourceSegment: 'Senthilkumar 500', reviewReasons: [] },
        { rawName: 'Sri Murugan Traders 1', type: 'EXPENSE', amount: 250, sourceSegment: 'Sri Murugan Traders 1 250', reviewReasons: [] },
        { rawName: 'Ravi Salary', type: 'INCOME', amount: 10000, sourceSegment: 'Ravi Salary received', reviewReasons: [] }
      ],
      { dictionary, aliasMap: new Map() }
    );
    const elapsedMs = Number((performance.now() - start).toFixed(2));
    console.log(`[Phase 8 Benchmark] 550-name dictionary match (4 txs): ${elapsedMs} ms`);

    assert.equal(matched[0].suggestedNames.includes('Ravi Salary'), true);
    assert.equal(matched[1].matchedName, 'Senthil Kumar');
    assert.equal(matched[2].matchedName, 'Sri Murugan Traders 1');
    assert.equal(matched[2].matchStatus, 'EXACT');
    // Conflicting historical INCOME+EXPENSE stays unresolved when spoken type is null
    assert.equal(matched[0].suggestedType, null);
    assert.ok(elapsedMs < 2000);
  });
});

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

describe('Phase 8 real replica-set concurrency, recalc generation & restart audit', { skip: !HAS_MONGOD ? 'mongod not found' : false }, () => {
  let mongodProc = null;
  let tmpDir = null;
  let port = null;
  let conn = null;
  let models = null;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cashly-p8-rs-'));
    port = await getFreePort();
    mongodProc = spawn(
      MONGOD_BIN,
      ['--replSet', 'rsCashlyP8', '--port', String(port), '--dbpath', tmpDir, '--bind_ip', '127.0.0.1', '--logpath', path.join(tmpDir, 'mongod.log'), '--quiet'],
      { stdio: 'ignore' }
    );
    await waitForPort(port);

    const admin = await mongoose.createConnection(`mongodb://127.0.0.1:${port}/admin`, { directConnection: true }).asPromise();
    await admin.db.admin().command({ replSetInitiate: { _id: 'rsCashlyP8', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
    const t0 = Date.now();
    while (Date.now() - t0 < 15_000) {
      const h = await admin.db.admin().command({ hello: 1 });
      if (h.isWritablePrimary) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await admin.close();

    conn = await mongoose.createConnection(`mongodb://127.0.0.1:${port}/cashly_p8?replicaSet=rsCashlyP8`).asPromise();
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
        setTimeout(() => { try { mongodProc.kill('SIGKILL'); } catch {} resolve(); }, 3000);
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

  it('prevents concurrent bulk-vs-single withdrawal overspending using shared BankAccount lock', async () => {
    await models.BankAccount.create({
      id: 'bank-shared',
      userId: 'user-1',
      name: 'Demo Shared Bank',
      openingBalance: 5000
    });

    const runSingleWithdrawal = async () => {
      const session = await conn.startSession();
      try {
        await session.withTransaction(async () => {
          const locked = await lockBankAccounts({ userId: 'user-1', accountIds: ['bank-shared'], session, BankModel: models.BankAccount });
          const bal = await getAccountBalancePaise({ userId: 'user-1', account: locked.get('bank-shared'), session, TxModel: models.Transaction });
          if (toPaise(4000) > bal) {
            throw new Error('Insufficient bank balance');
          }
          const tx = new models.Transaction({
            id: `single-${Date.now()}-${Math.random()}`,
            userId: 'user-1',
            type: 'CASH_WITHDRAWAL',
            amount: 4000,
            transactionName: 'Cash Withdrawal',
            name: 'Cash Withdrawal',
            paymentMethod: 'BANK',
            accountId: 'bank-shared',
            date: '2026-12-30'
          });
          await tx.save({ session });
        });
      } finally {
        await session.endSession();
      }
    };

    const results = await Promise.allSettled([
      executeBulkSave({
        userId: 'user-1',
        idempotencyKey: 'bulk_vs_single_key_01',
        rawTransactions: [{ type: 'CASH_WITHDRAWAL', amount: 4000, accountId: 'bank-shared', date: '2026-12-30' }],
        deps: models
      }),
      runSingleWithdrawal()
    ]);

    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    const failCount = results.filter((r) => r.status === 'rejected').length;
    assert.equal(okCount, 1);
    assert.equal(failCount, 1);
    assert.equal(await models.Transaction.countDocuments({ userId: 'user-1', type: 'CASH_WITHDRAWAL' }), 1);
  });

  it('never drops concurrent recalculation work on the SAME or LATER date thanks to generation+lease', async () => {
    await models.PendingRecalculation.create({
      userId: 'user-1',
      earliestDate: '2026-12-20',
      generation: 1,
      status: 'PENDING'
    });

    const seenDates = [];
    let injectedConcurrentWrite = false;
    await processPendingRecalculation('user-1', {
      ...models,
      recalculateClosingsStrict: async (uid, date) => {
        seenDates.push(date);
        if (!injectedConcurrentWrite) {
          injectedConcurrentWrite = true;
          // Simulate a concurrent batch committing on a LATER date (2026-12-25) while pass 1 runs!
          await models.PendingRecalculation.findOneAndUpdate(
            { userId: uid },
            { $min: { earliestDate: '2026-12-25' }, $inc: { generation: 1 }, $set: { status: 'PENDING' } }
          );
        }
      }
    });

    assert.equal(seenDates.length, 2, 'Pass 2 MUST execute because generation bumped during pass 1');
    assert.equal(await models.PendingRecalculation.countDocuments({ userId: 'user-1' }), 0);
  });

  it('preserves durable idempotency and status lookup across a fresh DB connection (restart simulation)', async () => {
    await executeBulkSave({
      userId: 'user-1',
      idempotencyKey: 'restart_audit_key_001',
      rawTransactions: [{ type: 'EXPENSE', amount: 250, transactionName: 'Audit Tea', paymentMethod: 'CASH', accountId: 'CASH', date: '2026-12-30' }],
      deps: models
    });

    const freshConn = await mongoose.createConnection(`mongodb://127.0.0.1:${port}/cashly_p8?replicaSet=rsCashlyP8`).asPromise();
    try {
      const FreshIdem = freshConn.model('BulkSaveIdempotency', BulkSaveIdempotency.schema);
      const status = await getBulkSaveStatus({
        userId: 'user-1',
        idempotencyKey: 'restart_audit_key_001',
        deps: { BulkSaveIdempotency: FreshIdem }
      });
      assert.equal(status.found, true);
      assert.equal(status.committed, true);
      assert.equal(status.count, 1);
    } finally {
      await freshConn.close();
    }
  });
});
