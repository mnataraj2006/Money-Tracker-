const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const {
  AudioValidationError,
  normalizeMimeType,
  detectAudioFormatFromBytes,
  parseWavDurationSeconds,
  validateAudioUpload
} = require('../utils/audioValidation');
const {
  createRateLimiter,
  createConcurrencyLimiter
} = require('../utils/voiceRateLimit');
const {
  DEFAULT_GEMINI_MODEL,
  BULK_EXTRACTION_SCHEMA,
  VoiceExtractionError,
  getGeminiConfig,
  isValidIsoDate,
  extractResponseText,
  normalizeAndValidateExtraction,
  mapProviderError,
  extractTransactionsFromAudio
} = require('../services/voiceExtractionService');
const { createVoiceRouter } = require('../routes/voice');

// ---- Synthetic Audio Buffer Builders (Fictional Test Fixtures) ----

function makeWebmBuffer(size = 256) {
  const buf = Buffer.alloc(size, 0x42);
  buf[0] = 0x1a;
  buf[1] = 0x45;
  buf[2] = 0xdf;
  buf[3] = 0xa3;
  return buf;
}

function makeOggBuffer(size = 256) {
  const buf = Buffer.alloc(size, 0x11);
  buf.write('OggS', 0, 'ascii');
  return buf;
}

function makeMp4Buffer(brand = 'M4A ', size = 256) {
  const buf = Buffer.alloc(size, 0x00);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write(brand, 8, 'ascii');
  return buf;
}

function makeMp3Buffer(size = 256) {
  const buf = Buffer.alloc(size, 0xaa);
  buf.write('ID3', 0, 'ascii');
  return buf;
}

function makeWavBuffer({ sampleRate = 16000, channels = 1, bitsPerSample = 16, durationSeconds = 5 } = {}) {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const dataSize = Math.floor(byteRate * durationSeconds);
  const headerOnlySize = Math.min(dataSize, 512); // Keep test buffer tiny while header declares true dataSize
  const buf = Buffer.alloc(44 + headerOnlySize, 0x00);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeFullWavBuffer({ sampleRate = 100, channels = 1, bitsPerSample = 8, durationSeconds = 2 } = {}) {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const dataSize = Math.floor(byteRate * durationSeconds);
  const buf = Buffer.alloc(44 + dataSize, 0x00);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeFlacBuffer(size = 256) {
  const buf = Buffer.alloc(size, 0x22);
  buf.write('fLaC', 0, 'ascii');
  return buf;
}

function makeMultipartRequest({ path, headers = {}, file = null, fields = {} }, port) {
  const boundary = '----CashlyTestBoundary' + Date.now() + Math.random().toString(16).slice(2);
  const parts = [];

  for (const [key, val] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`
      )
    );
  }

  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName || 'audio'}"; filename="${file.filename || 'recording.webm'}"\r\nContent-Type: ${file.mimeType}\r\n\r\n`
      )
    );
    parts.push(file.buffer);
    parts.push(Buffer.from('\r\n'));
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`));
  const body = Buffer.concat(parts);

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // Leave null
          }
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// =========================================================================
// 1. AUDIO VALIDATION TESTS
// =========================================================================
describe('audioValidation', () => {
  it('normalizes codec parameters and MIME aliases', () => {
    assert.equal(normalizeMimeType('audio/webm;codecs=opus'), 'audio/webm');
    assert.equal(normalizeMimeType(' AUDIO/X-M4A '), 'audio/x-m4a');

    const webm = validateAudioUpload({ buffer: makeWebmBuffer(), mimeType: 'audio/webm;codecs=opus' });
    assert.equal(webm.mimeType, 'audio/webm');
    assert.equal(webm.detectedFormat, 'webm');

    const m4a = validateAudioUpload({ buffer: makeMp4Buffer('M4A '), mimeType: 'audio/x-m4a' });
    assert.equal(m4a.mimeType, 'audio/m4a');

    const mp3 = validateAudioUpload({ buffer: makeMp3Buffer(), mimeType: 'audio/mp3' });
    assert.equal(mp3.mimeType, 'audio/mpeg');

    const ogg = validateAudioUpload({ buffer: makeOggBuffer(), mimeType: 'audio/ogg; codecs=opus' });
    assert.equal(ogg.mimeType, 'audio/ogg');

    const flac = validateAudioUpload({ buffer: makeFlacBuffer(), mimeType: 'audio/flac' });
    assert.equal(flac.mimeType, 'audio/flac');
  });

  it('rejects empty, tiny, oversized, and unsupported audio files', () => {
    assert.throws(
      () => validateAudioUpload({ buffer: Buffer.alloc(0), mimeType: 'audio/webm' }),
      (err) => err instanceof AudioValidationError && err.code === 'EMPTY_AUDIO'
    );

    assert.throws(
      () => validateAudioUpload({ buffer: makeWebmBuffer(32), mimeType: 'audio/webm' }),
      (err) => err instanceof AudioValidationError && err.code === 'AUDIO_TOO_SHORT'
    );

    assert.throws(
      () => validateAudioUpload({ buffer: makeWebmBuffer(2048), mimeType: 'audio/webm', maxBytes: 1024 }),
      (err) => err instanceof AudioValidationError && err.code === 'AUDIO_TOO_LARGE' && err.statusCode === 413
    );

    assert.throws(
      () => validateAudioUpload({ buffer: makeWebmBuffer(), mimeType: 'application/pdf' }),
      (err) => err instanceof AudioValidationError && err.code === 'UNSUPPORTED_AUDIO_MIME'
    );
  });

  it('rejects spoofed non-audio content and MIME/container mismatches', () => {
    const fakeHtml = Buffer.from('<html><body>' + 'x'.repeat(200) + '</body></html>');
    assert.throws(
      () => validateAudioUpload({ buffer: fakeHtml, mimeType: 'audio/webm' }),
      (err) => err instanceof AudioValidationError && err.code === 'INVALID_AUDIO_SIGNATURE'
    );

    assert.throws(
      () => validateAudioUpload({ buffer: makeMp3Buffer(), mimeType: 'audio/wav' }),
      (err) => err instanceof AudioValidationError && err.code === 'AUDIO_MIME_MISMATCH'
    );
  });

  it('enforces the 300-second maximum duration for both declared and WAV container duration', () => {
    // Declared duration over 300s rejected
    assert.throws(
      () => validateAudioUpload({
        buffer: makeWebmBuffer(),
        mimeType: 'audio/webm',
        declaredDurationSeconds: 301
      }),
      (err) => err instanceof AudioValidationError && err.code === 'AUDIO_DURATION_EXCEEDED'
    );

    // Invalid declared durations rejected
    assert.throws(
      () => validateAudioUpload({
        buffer: makeWebmBuffer(),
        mimeType: 'audio/webm',
        declaredDurationSeconds: -5
      }),
      (err) => err instanceof AudioValidationError && err.code === 'INVALID_DURATION'
    );

    // Exact 300s allowed
    const ok = validateAudioUpload({
      buffer: makeWebmBuffer(),
      mimeType: 'audio/webm',
      declaredDurationSeconds: 300
    });
    assert.equal(ok.durationSeconds, 300);

    // Full WAV within limit succeeds with container-verified duration
    const shortWav = makeFullWavBuffer({ sampleRate: 100, channels: 1, bitsPerSample: 8, durationSeconds: 2 });
    assert.equal(parseWavDurationSeconds(shortWav), 2);
    const wavResult = validateAudioUpload({ buffer: shortWav, mimeType: 'audio/wav' });
    assert.equal(wavResult.durationVerifiedByContainer, true);
    assert.equal(wavResult.durationSeconds, 2);

    // Full WAV over 300s rejected even if client lied about durationSeconds
    const longWav = makeFullWavBuffer({ sampleRate: 10, channels: 1, bitsPerSample: 8, durationSeconds: 305 });
    assert.throws(
      () => validateAudioUpload({
        buffer: longWav,
        mimeType: 'audio/wav',
        declaredDurationSeconds: 10
      }),
      (err) => err instanceof AudioValidationError && err.code === 'AUDIO_DURATION_EXCEEDED'
    );

    // Check WAV detection sanity helper
    assert.equal(detectAudioFormatFromBytes(makeWavBuffer()), 'wav');
  });
});

// =========================================================================
// 2. RATE LIMITER & CONCURRENCY LIMITER TESTS
// =========================================================================
describe('voiceRateLimit', () => {
  it('enforces per-user sliding window limits and resets after window', () => {
    let fakeNow = 1000;
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 10_000, now: () => fakeNow });

    assert.equal(limiter.check('user-a').allowed, true);
    assert.equal(limiter.check('user-a').allowed, true);
    const blocked = limiter.check('user-a');
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 1);

    // Different user is isolated
    assert.equal(limiter.check('user-b').allowed, true);

    // Window expiry resets user-a
    fakeNow = 12_000;
    assert.equal(limiter.check('user-a').allowed, true);
  });

  it('enforces per-user and global bounded concurrency and releases cleanly', () => {
    const conc = createConcurrencyLimiter({ maxConcurrent: 2, maxConcurrentPerUser: 1 });

    const s1 = conc.acquire('u1');
    assert.equal(s1.acquired, true);

    // Same user blocked
    const s1Dup = conc.acquire('u1');
    assert.equal(s1Dup.acquired, false);
    assert.equal(s1Dup.reason, 'USER_CONCURRENCY_LIMIT');

    // Second user allowed
    const s2 = conc.acquire('u2');
    assert.equal(s2.acquired, true);

    // Third user blocked by global cap
    const s3 = conc.acquire('u3');
    assert.equal(s3.acquired, false);
    assert.equal(s3.reason, 'GLOBAL_CONCURRENCY_LIMIT');

    // Release is idempotent
    s1.release();
    s1.release();
    assert.equal(conc.getStats().activeTotal, 1);

    const s3Retry = conc.acquire('u3');
    assert.equal(s3Retry.acquired, true);
    s2.release();
    s3Retry.release();
    assert.equal(conc.getStats().activeTotal, 0);
  });
});

// =========================================================================
// 3. EXTRACTION SERVICE & SCHEMA VALIDATION TESTS
// =========================================================================
describe('voiceExtractionService', () => {
  const fictionalBanks = [
    { id: 'bank-demo-iob', name: 'Demo IOB' },
    { id: 'bank-demo-sbi', name: 'Demo SBI' }
  ];

  it('defaults GEMINI_MODEL to gemini-3.5-flash-lite and respects env override', () => {
    const def = getGeminiConfig({ GEMINI_API_KEY: 'test-key' });
    assert.equal(def.model, DEFAULT_GEMINI_MODEL);
    assert.equal(def.model, 'gemini-3.5-flash-lite');
    assert.equal(def.thinkingLevel, 'minimal');
    assert.equal(def.maxBatchSize, 50);

    const custom = getGeminiConfig({
      GEMINI_API_KEY: 'test-key',
      GEMINI_MODEL: 'gemini-3.8-flash',
      GEMINI_THINKING_LEVEL: 'low',
      VOICE_MAX_BATCH_SIZE: '50'
    });
    assert.equal(custom.model, 'gemini-3.8-flash');
    assert.equal(custom.thinkingLevel, 'low');
  });

  it('validates real ISO calendar dates strictly', () => {
    assert.equal(isValidIsoDate('2026-12-30'), true);
    assert.equal(isValidIsoDate('2026-02-28'), true);
    assert.equal(isValidIsoDate('2026-02-31'), false);
    assert.equal(isValidIsoDate('30-12-2026'), false);
    assert.equal(isValidIsoDate(''), false);
  });

  it('flags ambiguous/missing type, amount, paymentMethod, date instead of blindly defaulting', () => {
    const providerPayload = {
      transcript: 'காய்கறி 250 ரூபாய் cash, Demo Milk unclear, Demo Rent 5000 gpay, Demo Tea 40',
      detectedLanguage: 'tanglish',
      transactions: [
        {
          // Fully clear Tamil/Tanglish expense
          sourceSegment: 'காய்கறி 250 ரூபாய் cash',
          type: 'EXPENSE',
          amount: 250,
          rawName: 'காய்கறி',
          category: 'Vegetables',
          paymentMethod: 'CASH',
          accountHint: null,
          matchedAccountId: null,
          description: '',
          date: '2026-12-30',
          dateSource: 'RELATIVE',
          ambiguityNotes: []
        },
        {
          // Missing type, amount, paymentMethod, date — MUST be flagged, NOT defaulted
          sourceSegment: 'Demo Milk unclear',
          type: null,
          amount: null,
          rawName: 'Demo Milk',
          category: null,
          paymentMethod: null,
          accountHint: null,
          matchedAccountId: null,
          description: '',
          date: null,
          dateSource: 'UNSPECIFIED',
          ambiguityNotes: ['Amount was not audible']
        },
        {
          // UPI with foreign/unowned bank ID — MUST strip account ID and flag
          sourceSegment: 'Demo Rent 5000 gpay',
          type: 'EXPENSE',
          amount: 5000,
          rawName: 'Demo Rent',
          category: 'Rent',
          paymentMethod: 'UPI',
          accountHint: 'Unknown Bank',
          matchedAccountId: 'other-users-bank-id',
          description: '',
          date: '2026-02-31', // invalid calendar date
          dateSource: 'EXPLICIT',
          ambiguityNotes: []
        },
        {
          // CASH_WITHDRAWAL requires bank account, NOT CASH/UPI paymentMethod
          sourceSegment: 'ATM withdrawal 2000 from Demo IOB today',
          type: 'CASH_WITHDRAWAL',
          amount: 2000,
          rawName: 'Cash Withdrawal',
          category: null,
          paymentMethod: null,
          accountHint: 'Demo IOB',
          matchedAccountId: 'bank-demo-iob',
          description: 'ATM',
          date: '2026-12-30',
          dateSource: 'RELATIVE',
          ambiguityNotes: []
        }
      ]
    };

    const result = normalizeAndValidateExtraction(providerPayload, {
      referenceDate: '2026-12-30',
      bankAccounts: fictionalBanks,
      maxBatchSize: 50
    });

    assert.equal(result.transactions.length, 4);
    assert.equal(result.batchInfo.exceededBatchLimit, false);
    assert.equal(result.batchInfo.needsReviewCount, 2);

    // Item 0: complete & clean
    assert.equal(result.transactions[0].needsReview, false);
    assert.equal(result.transactions[0].sourceSegment, 'காய்கறி 250 ரூபாய் cash');
    assert.equal(result.transactions[0].matchStatus, 'PENDING_PHASE_3');

    // Item 1: ambiguous fields remain null (NO blind defaults to EXPENSE/CASH!)
    assert.equal(result.transactions[1].type, null);
    assert.equal(result.transactions[1].amount, null);
    assert.equal(result.transactions[1].paymentMethod, null);
    assert.equal(result.transactions[1].date, null);
    assert.equal(result.transactions[1].needsReview, true);
    assert.ok(result.transactions[1].reviewReasons.includes('MISSING_OR_AMBIGUOUS_TYPE'));
    assert.ok(result.transactions[1].reviewReasons.includes('MISSING_OR_AMBIGUOUS_AMOUNT'));
    assert.ok(result.transactions[1].reviewReasons.includes('MISSING_OR_AMBIGUOUS_PAYMENT_METHOD'));
    assert.ok(result.transactions[1].reviewReasons.includes('UNSPECIFIED_DATE'));
    assert.ok(result.transactions[1].reviewReasons.includes('PROVIDER_AMBIGUITY_NOTE'));

    // Item 2: foreign bank ID stripped, invalid date nulled
    assert.equal(result.transactions[2].matchedAccountId, null);
    assert.equal(result.transactions[2].date, null);
    assert.ok(result.transactions[2].reviewReasons.includes('UNMATCHED_BANK_ACCOUNT'));
    assert.ok(result.transactions[2].reviewReasons.includes('MISSING_BANK_ACCOUNT_FOR_UPI'));
    assert.ok(result.transactions[2].reviewReasons.includes('INVALID_DATE'));

    // Item 3: valid CASH_WITHDRAWAL with owned bank account does not flag missing paymentMethod
    assert.equal(result.transactions[3].needsReview, false);
    assert.equal(result.transactions[3].matchedAccountId, 'bank-demo-iob');
    assert.equal(result.transactions[3].matchedAccountName, 'Demo IOB');
  });

  it('never silently truncates extracted transactions when exceeding batch limit of 50', () => {
    const txs = Array.from({ length: 53 }, (_, i) => ({
      sourceSegment: `Sample Item ${i + 1} 100 cash expense today`,
      type: 'EXPENSE',
      amount: 100,
      rawName: `Sample Item ${i + 1}`,
      category: 'Other',
      paymentMethod: 'CASH',
      accountHint: null,
      matchedAccountId: null,
      description: '',
      date: '2026-12-30',
      dateSource: 'RELATIVE',
      ambiguityNotes: []
    }));

    const result = normalizeAndValidateExtraction(
      { transcript: '53 fictional entries', detectedLanguage: 'en', transactions: txs },
      { referenceDate: '2026-12-30', bankAccounts: [], maxBatchSize: 50 }
    );

    assert.equal(result.transactions.length, 53);
    assert.equal(result.batchInfo.totalExtractedCount, 53);
    assert.equal(result.batchInfo.maxBatchSize, 50);
    assert.equal(result.batchInfo.exceededBatchLimit, true);
  });

  it('calls Interactions API with store:false, strict schema, no legacy sampling params, and no model fallback', async () => {
    const calls = [];
    const mockClient = {
      interactions: {
        async create(params) {
          calls.push(params);
          return {
            output_text: JSON.stringify({
              transcript: 'பெட்ரோல் 500 cash செலவு இன்று',
              detectedLanguage: 'tanglish',
              transactions: [
                {
                  sourceSegment: 'பெட்ரோல் 500 cash செலவு இன்று',
                  type: 'EXPENSE',
                  amount: 500,
                  rawName: 'பெட்ரோல்',
                  category: 'Petrol',
                  paymentMethod: 'CASH',
                  accountHint: null,
                  matchedAccountId: null,
                  description: '',
                  date: '2026-12-30',
                  dateSource: 'RELATIVE',
                  ambiguityNotes: []
                }
              ]
            })
          };
        }
      }
    };

    const result = await extractTransactionsFromAudio({
      audioBuffer: makeWebmBuffer(),
      mimeType: 'audio/webm',
      voiceLang: 'ta-IN',
      referenceDate: '2026-12-30',
      bankAccounts: fictionalBanks,
      client: mockClient,
      config: {
        apiKey: 'mock-key',
        model: 'gemini-3.5-flash-lite',
        thinkingLevel: 'minimal',
        timeoutMs: 45000,
        maxBatchSize: 50
      }
    });

    assert.equal(calls.length, 1);
    const req = calls[0];
    assert.equal(req.model, 'gemini-3.5-flash-lite');
    assert.equal(req.store, false);
    assert.equal(req.generation_config.thinking_level, 'minimal');
    assert.equal('temperature' in req.generation_config, false);
    assert.equal('top_p' in req.generation_config, false);
    assert.equal('top_k' in req.generation_config, false);
    assert.deepEqual(req.response_format, {
      type: 'text',
      mime_type: 'application/json',
      schema: BULK_EXTRACTION_SCHEMA
    });
    assert.equal(req.input[1].type, 'audio');
    assert.equal(req.input[1].mime_type, 'audio/webm');
    assert.equal(result.provider.model, 'gemini-3.5-flash-lite');
    assert.equal(result.provider.stored, false);
    assert.equal(result.transactions.length, 1);
    assert.equal(result.transactions[0].amount, 500);
  });

  it('extracts JSON from steps fallback and throws on malformed JSON or provider error without switching models', async () => {
    const stepText = extractResponseText({
      steps: [{ type: 'model_output', content: [{ type: 'text', text: '{"ok":true}' }] }]
    });
    assert.equal(stepText, '{"ok":true}');

    assert.throws(
      () => normalizeAndValidateExtraction('{not-json}', { referenceDate: '2026-12-30' }),
      (err) => err instanceof VoiceExtractionError && err.code === 'INVALID_PROVIDER_RESPONSE'
    );

    let callCount = 0;
    const failingClient = {
      interactions: {
        async create() {
          callCount += 1;
          const e = new Error('Quota exceeded');
          e.status = 429;
          throw e;
        }
      }
    };

    await assert.rejects(
      () => extractTransactionsFromAudio({
        audioBuffer: makeWebmBuffer(),
        mimeType: 'audio/webm',
        referenceDate: '2026-12-30',
        client: failingClient,
        config: { apiKey: 'mock-key', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }
      }),
      (err) => err instanceof VoiceExtractionError && err.code === 'PROVIDER_RATE_LIMITED' && err.statusCode === 429
    );
    // Must NEVER silently retry with a paid model!
    assert.equal(callCount, 1);

    assert.equal(mapProviderError({ status: 401, message: 'bad api key' }).code, 'PROVIDER_AUTH_ERROR');
    assert.equal(mapProviderError({ name: 'AbortError', message: 'timeout' }).code, 'PROVIDER_TIMEOUT');
  });
});

// =========================================================================
// 4. EXPRESS ROUTE INTEGRATION TESTS (MOCKED AUTH, BANKS, AND GEMINI)
// =========================================================================
describe('POST /api/voice/extract-bulk route', () => {
  async function startTestApp(routerOptions = {}) {
    const app = express();
    app.use('/api/voice', createVoiceRouter(routerOptions));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();
    return { server, port };
  }

  const fakeAuth = (req, res, next) => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer valid-user-1') {
      req.user = { userId: 'user-1' };
      return next();
    }
    return res.status(401).json({ error: 'Unauthorized' });
  };

  it('rejects unauthenticated requests before processing upload', async () => {
    const { server, port } = await startTestApp({
      authenticateToken: fakeAuth,
      getGeminiConfig: () => ({ apiKey: 'mock-key', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }),
      loadUserBankAccounts: async () => []
    });

    try {
      const res = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          file: { buffer: makeWebmBuffer(), mimeType: 'audio/webm' }
        },
        port
      );
      assert.equal(res.status, 401);
    } finally {
      server.close();
    }
  });

  it('returns 503 when GEMINI_API_KEY is missing', async () => {
    const { server, port } = await startTestApp({
      authenticateToken: fakeAuth,
      getGeminiConfig: () => ({ apiKey: '', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }),
      loadUserBankAccounts: async () => []
    });

    try {
      const res = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: makeWebmBuffer(), mimeType: 'audio/webm' }
        },
        port
      );
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'GEMINI_NOT_CONFIGURED');
    } finally {
      server.close();
    }
  });

  it('rejects missing audio, spoofed audio, oversized audio, and duration > 300s', async () => {
    const { server, port } = await startTestApp({
      authenticateToken: fakeAuth,
      limits: {
        maxAudioBytes: 1024,
        maxDurationSeconds: 300,
        rateLimitMax: 20,
        rateLimitWindowMs: 60_000,
        maxConcurrent: 4,
        maxConcurrentPerUser: 2
      },
      getGeminiConfig: () => ({ apiKey: 'mock-key', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }),
      loadUserBankAccounts: async () => []
    });

    try {
      const missing = await makeMultipartRequest(
        { path: '/api/voice/extract-bulk', headers: { Authorization: 'Bearer valid-user-1' } },
        port
      );
      assert.equal(missing.status, 400);
      assert.equal(missing.json.code, 'MISSING_AUDIO_FILE');

      const spoofed = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: Buffer.from('not audio data '.repeat(20)), mimeType: 'audio/webm' }
        },
        port
      );
      assert.equal(spoofed.status, 400);
      assert.equal(spoofed.json.code, 'INVALID_AUDIO_SIGNATURE');

      const tooBig = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: makeWebmBuffer(2048), mimeType: 'audio/webm' }
        },
        port
      );
      assert.equal(tooBig.status, 413);
      assert.equal(tooBig.json.code, 'AUDIO_TOO_LARGE');

      const tooLong = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: makeWebmBuffer(256), mimeType: 'audio/webm' },
          fields: { durationSeconds: '305' }
        },
        port
      );
      assert.equal(tooLong.status, 400);
      assert.equal(tooLong.json.code, 'AUDIO_DURATION_EXCEEDED');
    } finally {
      server.close();
    }
  });

  it('enforces per-user JWT isolation, ignores client userId, and returns structured payload', async () => {
    let observedBankUserId = null;
    let observedParams = null;

    const { server, port } = await startTestApp({
      authenticateToken: fakeAuth,
      getGeminiConfig: () => ({ apiKey: 'mock-key', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }),
      loadUserBankAccounts: async (userId) => {
        observedBankUserId = userId;
        return [{ id: 'bank-u1', name: 'Demo Union Bank' }];
      },
      loadUserNameDictionary: async () => [
        {
          canonicalName: 'Demo Grocery',
          frequency: 5,
          lastUsedDate: '2026-12-20',
          types: { INCOME: 0, EXPENSE: 5, CASH_WITHDRAWAL: 0 },
          categories: { Groceries: 5 },
          hasConflictingTypes: false,
          dominantType: 'EXPENSE',
          dominantCategory: 'Groceries'
        }
      ],
      loadUserAliasMap: async () => new Map(),
      extractTransactionsFromAudio: async (params) => {
        observedParams = params;
        return {
          provider: { model: 'gemini-3.5-flash-lite', stored: false },
          transcript: 'Demo Grocery 300 cash expense',
          detectedLanguage: 'en',
          batchInfo: {
            totalExtractedCount: 1,
            maxBatchSize: 50,
            exceededBatchLimit: false,
            needsReviewCount: 1
          },
          transactions: [
            {
              index: 0,
              sourceSegment: 'Demo Grocery 300 cash expense',
              type: 'EXPENSE',
              amount: 300,
              rawName: 'Demo Grocery',
              matchedName: null,
              matchStatus: 'PENDING_PHASE_3',
              category: 'Groceries',
              paymentMethod: 'CASH',
              accountHint: null,
              matchedAccountId: null,
              matchedAccountName: null,
              description: '',
              date: null,
              dateSource: 'UNSPECIFIED',
              referenceDate: '2026-12-30',
              ambiguityNotes: [],
              reviewReasons: ['UNSPECIFIED_DATE'],
              needsReview: true
            }
          ]
        };
      }
    });

    try {
      const res = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: makeWebmBuffer(256), mimeType: 'audio/webm;codecs=opus', filename: 'voice.webm' },
          fields: {
            userId: 'attacker-spoofed-user',
            referenceDate: '2026-12-30',
            durationSeconds: '12.5',
            voiceLang: 'ta-IN'
          }
        },
        port
      );

      assert.equal(res.status, 200);
      assert.equal(res.json.success, true);
      assert.equal(observedBankUserId, 'user-1'); // Must use JWT userId, NEVER form field!
      assert.equal(observedParams.mimeType, 'audio/webm');
      assert.equal(observedParams.voiceLang, 'ta-IN');
      assert.equal(observedParams.referenceDate, '2026-12-30');
      assert.equal(res.json.provider.stored, false);
      assert.equal(res.json.audio.durationSeconds, 12.5);
      assert.equal(res.json.transactions[0].needsReview, true);
    } finally {
      server.close();
    }
  });

  it('enforces rate limit and returns Retry-After header', async () => {
    const { server, port } = await startTestApp({
      authenticateToken: fakeAuth,
      limits: {
        maxAudioBytes: 4096,
        maxDurationSeconds: 300,
        rateLimitMax: 1,
        rateLimitWindowMs: 60_000,
        maxConcurrent: 4,
        maxConcurrentPerUser: 1
      },
      getGeminiConfig: () => ({ apiKey: 'mock-key', model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal', timeoutMs: 45000, maxBatchSize: 50 }),
      loadUserBankAccounts: async () => [],
      loadUserNameDictionary: async () => [],
      loadUserAliasMap: async () => new Map(),
      extractTransactionsFromAudio: async () => ({
        provider: { model: 'gemini-3.5-flash-lite', stored: false },
        transcript: '',
        detectedLanguage: 'unknown',
        batchInfo: { totalExtractedCount: 0, maxBatchSize: 50, exceededBatchLimit: false, needsReviewCount: 0 },
        transactions: []
      })
    });

    try {
      const first = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: makeWebmBuffer(256), mimeType: 'audio/webm' }
        },
        port
      );
      assert.equal(first.status, 200);

      const second = await makeMultipartRequest(
        {
          path: '/api/voice/extract-bulk',
          headers: { Authorization: 'Bearer valid-user-1' },
          file: { buffer: makeWebmBuffer(256), mimeType: 'audio/webm' }
        },
        port
      );
      assert.equal(second.status, 429);
      assert.equal(second.json.code, 'RATE_LIMITED');
      assert.ok(Number(second.headers['retry-after']) >= 1);
    } finally {
      server.close();
    }
  });
});
