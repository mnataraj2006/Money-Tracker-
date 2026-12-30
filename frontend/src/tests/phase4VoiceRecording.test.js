import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AudioRecorderService,
  MAX_RECORDING_DURATION_SECONDS,
  MAX_RECORDING_BYTES,
  selectSupportedMimeType,
  formatDurationTimer
} from '../services/audioRecorderService.js';
import { getTodayDateStr } from '../utils/dateUtils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrc = path.resolve(__dirname, '..');

// ---- Fake Browser Audio Harness ----
function createFakeEnvironment({ supportedMimes = ['audio/webm;codecs=opus'], getUserMediaImpl = null } = {}) {
  let fakeNow = 0;
  let nextIntervalId = 1;
  const intervals = new Map();
  const createdRecorders = [];
  const createdTracks = [];

  class FakeTrack {
    constructor() {
      this.stopped = false;
      this.onended = null;
    }
    stop() {
      this.stopped = true;
    }
    triggerEnded() {
      if (this.onended) this.onended();
    }
  }

  class FakeStream {
    constructor() {
      this.tracks = [new FakeTrack()];
      createdTracks.push(...this.tracks);
    }
    getTracks() {
      return this.tracks;
    }
    getAudioTracks() {
      return this.tracks;
    }
  }

  class FakeMediaRecorder {
    static isTypeSupported(mime) {
      return supportedMimes.includes(mime);
    }
    constructor(stream, options = {}) {
      this.stream = stream;
      this.options = options;
      this.state = 'inactive';
      this.ondataavailable = null;
      this.onstop = null;
      this.onerror = null;
      createdRecorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    pause() {
      this.state = 'paused';
    }
    resume() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      // Simulate async final data chunk + onstop
      queueMicrotask(() => {
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob([new Uint8Array(64)], { type: 'audio/webm' }) });
        }
        if (this.onstop) this.onstop();
      });
    }
    emitChunk(sizeBytes) {
      if (this.ondataavailable) {
        this.ondataavailable({ data: new Blob([new Uint8Array(sizeBytes)], { type: 'audio/webm' }) });
      }
    }
  }

  const service = new AudioRecorderService({
    getMediaDevices: () => ({
      getUserMedia: getUserMediaImpl || (async () => new FakeStream())
    }),
    getMediaRecorderCtor: () => FakeMediaRecorder,
    now: () => fakeNow,
    setInterval: (fn, ms) => {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id);
    },
    BlobCtor: Blob
  });

  return {
    service,
    createdRecorders,
    createdTracks,
    intervals,
    advanceMs(ms) {
      fakeNow += ms;
      for (const entry of [...intervals.values()]) {
        entry.fn();
      }
    },
    setNow(ms) {
      fakeNow = ms;
    }
  };
}

// =========================================================================
// 1. AUDIO RECORDER SERVICE TESTS
// =========================================================================
describe('AudioRecorderService', () => {
  it('selects best supported codec accepted by backend and rejects unsupported environments', () => {
    assert.equal(
      selectSupportedMimeType({ isTypeSupported: (m) => m === 'audio/mp4' }),
      'audio/mp4'
    );
    assert.equal(
      selectSupportedMimeType({ isTypeSupported: (m) => m === 'audio/webm;codecs=opus' || m === 'audio/webm' }),
      'audio/webm;codecs=opus'
    );
    assert.equal(selectSupportedMimeType({ isTypeSupported: () => false }), null);
    assert.equal(formatDurationTimer(0), '00:00');
    assert.equal(formatDurationTimer(300), '05:00');
    assert.equal(formatDurationTimer(125.8), '02:05');
  });

  it('starts, records across long silence without auto-stopping, finishes, and cleans up mic tracks', async () => {
    const env = createFakeEnvironment();
    let autoStopped = false;

    const startRes = await env.service.start({
      onAutoStop: () => { autoStopped = true; }
    });
    assert.equal(startRes.ok, true);
    assert.equal(startRes.mimeType, 'audio/webm');
    assert.equal(env.service.getState(), 'recording');

    // Emit initial speech chunk then simulate 45 seconds of silence (NO 4-second cutoff!)
    env.createdRecorders[0].emitChunk(1024);
    env.advanceMs(45_000);
    assert.equal(env.service.getState(), 'recording');
    assert.equal(autoStopped, false);
    assert.equal(env.service.getElapsedSeconds(), 45);

    // Duplicate start prevented
    const dupStart = await env.service.start();
    assert.equal(dupStart.ok, false);
    assert.equal(dupStart.code, 'ALREADY_RECORDING');

    // Duplicate finish returns the same promise
    const p1 = env.service.finish('MANUAL');
    const p2 = env.service.finish('MANUAL');
    assert.strictEqual(p1, p2);
    const result = await p1;

    assert.equal(result.stopReason, 'MANUAL');
    assert.equal(result.durationSeconds, 45);
    assert.ok(result.sizeBytes > 1024);
    assert.equal(env.service.getState(), 'idle');
    assert.equal(env.createdTracks[0].stopped, true);
    assert.equal(env.intervals.size, 0);
  });

  it('supports pause and resume without counting paused time toward duration', async () => {
    const env = createFakeEnvironment();
    await env.service.start();

    env.advanceMs(10_000);
    assert.equal(env.service.pause(), true);
    assert.equal(env.service.getState(), 'paused');

    // Wait 60s while paused — elapsed time MUST stay 10s
    env.advanceMs(60_000);
    assert.equal(env.service.getElapsedSeconds(), 10);

    assert.equal(env.service.resume(), true);
    env.advanceMs(15_000);
    const res = await env.service.finish();
    assert.equal(res.durationSeconds, 25);
  });

  it('auto-stops at exactly 300 seconds and preserves recorded audio', async () => {
    const env = createFakeEnvironment();
    let autoResult = null;

    await env.service.start({
      onAutoStop: (res) => { autoResult = res; }
    });
    env.createdRecorders[0].emitChunk(4096);
    env.advanceMs(MAX_RECORDING_DURATION_SECONDS * 1000);

    await new Promise((r) => setTimeout(r, 20));
    assert.ok(autoResult);
    assert.equal(autoResult.stopReason, 'MAX_DURATION');
    assert.equal(autoResult.durationSeconds, 300);
    assert.ok(autoResult.sizeBytes >= 4096);
    assert.equal(env.createdTracks[0].stopped, true);
  });

  it('auto-stops when reaching 12 MB size cap and preserves audio', async () => {
    const env = createFakeEnvironment();
    let autoResult = null;

    await env.service.start({
      onAutoStop: (res) => { autoResult = res; }
    });
    env.createdRecorders[0].emitChunk(MAX_RECORDING_BYTES);

    await new Promise((r) => setTimeout(r, 20));
    assert.ok(autoResult);
    assert.equal(autoResult.stopReason, 'MAX_SIZE');
    assert.ok(autoResult.sizeBytes >= MAX_RECORDING_BYTES);
    assert.equal(env.createdTracks[0].stopped, true);
  });

  it('handles microphone permission denied, missing mic, mic busy, and unsupported codec', async () => {
    const denied = createFakeEnvironment({
      getUserMediaImpl: async () => {
        const e = new Error('denied');
        e.name = 'NotAllowedError';
        throw e;
      }
    });
    assert.equal((await denied.service.start()).code, 'PERMISSION_DENIED');

    const missing = createFakeEnvironment({
      getUserMediaImpl: async () => {
        const e = new Error('no mic');
        e.name = 'NotFoundError';
        throw e;
      }
    });
    assert.equal((await missing.service.start()).code, 'NO_MICROPHONE');

    const busy = createFakeEnvironment({
      getUserMediaImpl: async () => {
        const e = new Error('busy');
        e.name = 'NotReadableError';
        throw e;
      }
    });
    assert.equal((await busy.service.start()).code, 'MIC_BUSY');

    const unsupported = createFakeEnvironment({ supportedMimes: [] });
    assert.equal((await unsupported.service.start()).code, 'UNSUPPORTED_FORMAT');
  });

  it('preserves recorded audio on external track interruption (e.g. phone call) and ignores stale callbacks after cancel', async () => {
    const env = createFakeEnvironment();
    let interrupted = null;

    await env.service.start({
      onAutoStop: (res) => { interrupted = res; }
    });
    env.createdRecorders[0].emitChunk(2048);
    env.advanceMs(8_000);
    env.createdTracks[0].triggerEnded();

    await new Promise((r) => setTimeout(r, 20));
    assert.ok(interrupted);
    assert.equal(interrupted.stopReason, 'INTERRUPTED');
    assert.equal(interrupted.durationSeconds, 8);
    assert.ok(interrupted.sizeBytes >= 2048);

    // Cancel discards pending callbacks cleanly
    let staleCalled = false;
    await env.service.start({
      onAutoStop: () => { staleCalled = true; },
      onError: () => { staleCalled = true; }
    });
    const oldRecorder = env.createdRecorders[1];
    env.service.cancel();
    assert.equal(env.service.getState(), 'idle');
    assert.equal(env.createdTracks[1].stopped, true);
    if (oldRecorder.onstop) oldRecorder.onstop();
    if (oldRecorder.onerror) oldRecorder.onerror({ error: new Error('stale') });
    assert.equal(staleCalled, false);
  });
});

// =========================================================================
// 2. API FormData, ABORT, RETRY & LOCAL DATE TESTS
// =========================================================================
describe('voiceAPI FormData and error recovery', () => {
  it('constructs multipart FormData without manual Content-Type header and supports retryable errors & abort', async () => {
    const apiSource = fs.readFileSync(path.join(frontendSrc, 'services', 'api.js'), 'utf8');
    // Slice full voice FormData + extractBulk block
    const formBlock = apiSource.slice(apiSource.indexOf('export function buildVoiceExtractFormData'));
    const extractBlock = apiSource.slice(apiSource.indexOf('export const voiceAPI'));
    assert.equal(extractBlock.includes("'Content-Type'"), false);
    assert.ok(formBlock.includes("formData.append('audio'"));
    assert.ok(formBlock.includes("formData.append('durationSeconds'"));
    assert.ok(formBlock.includes("formData.append('referenceDate'"));
    assert.ok(formBlock.includes("formData.append('voiceLang'"));
    assert.ok(extractBlock.includes('AbortController'));
    assert.ok(extractBlock.includes('retryable'));
    assert.ok(extractBlock.includes('TIMEOUT'));
    assert.ok(extractBlock.includes('NETWORK_ERROR'));
    assert.ok(extractBlock.includes('ABORTED'));

    // Also verify local-date helper format (YYYY-MM-DD)
    assert.match(getTodayDateStr(), /^\d{4}-\d{2}-\d{2}$/);
  });

  it('preserves single-entry mode everywhere except HomeScreen', () => {
    const modalSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'VoiceEntryModal.jsx'), 'utf8');
    const homeSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'HomeScreen.jsx'), 'utf8');
    const expenseSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'AddExpenseScreen.jsx'), 'utf8');
    const incomeSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'AddIncomeScreen.jsx'), 'utf8');
    const passbookSrc = fs.readFileSync(path.join(frontendSrc, 'screens', 'SimplePassbookView.jsx'), 'utf8');

    assert.ok(modalSrc.includes("mode = 'single'"));
    assert.ok(homeSrc.includes('mode="bulk"'));
    assert.equal(expenseSrc.includes('mode="bulk"'), false);
    assert.equal(incomeSrc.includes('mode="bulk"'), false);
    assert.equal(passbookSrc.includes('mode="bulk"'), false);

    // Ensure no GEMINI_API_KEY leaked into frontend source
    assert.equal(modalSrc.includes('GEMINI_API_KEY'), false);
    const bulkViewSrc = fs.readFileSync(path.join(frontendSrc, 'components', 'BulkVoiceRecorderView.jsx'), 'utf8');
    assert.equal(bulkViewSrc.includes('GEMINI_API_KEY'), false);
    // Ensure bulk view uses atomic bulk endpoint and NEVER loops single-entry create()
    assert.equal(bulkViewSrc.includes('transactionsAPI.create('), false);
    assert.ok(bulkViewSrc.includes('transactionsAPI.createBulk('));
  });
});
