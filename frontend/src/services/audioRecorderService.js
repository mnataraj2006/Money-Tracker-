/**
 * Continuous Audio Recording Service for Cashly Bulk Voice Entry (Phase 4).
 *
 * Uses standard MediaRecorder + getUserMedia (compatible with Desktop browsers
 * and Capacitor Android WebView without adding native recording plugins).
 *
 * Guarantees:
 * - NO automatic silence cutoff (supports natural pauses while reading notebooks).
 * - Pause / Resume with accurate active-only elapsed duration.
 * - Hard maximum duration of 300 seconds (5 minutes) and 12 MB compressed size cap.
 * - Runtime MIME/codec detection restricted to formats accepted by backend audioValidation.js.
 * - Session generation token to prevent stale async callbacks from corrupting state.
 * - Idempotent finish() and complete microphone track cleanup on finish/cancel/error.
 * - Preserves already-recorded audio chunks on interruption (e.g. phone call / track end).
 */

export const MAX_RECORDING_DURATION_SECONDS = 300; // 5 minutes
export const MAX_RECORDING_BYTES = 12 * 1024 * 1024; // 12 MB (matches backend limit)
export const DEFAULT_AUDIO_BITRATE = 32_000; // 32 kbps speech (~1.2 MB for 5 min)
export const RECORDER_TIMESLICE_MS = 1000;

// Ordered by reliability/compression and strict compatibility with backend/utils/audioValidation.js
export const AUDIO_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg'
];

export function stripMimeCodecs(rawMime) {
  if (!rawMime || typeof rawMime !== 'string') return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

export function getExtensionForMime(rawMime) {
  const base = stripMimeCodecs(rawMime);
  if (base === 'audio/mp4' || base === 'audio/m4a') return 'm4a';
  if (base === 'audio/ogg' || base === 'audio/opus') return 'ogg';
  if (base === 'audio/wav') return 'wav';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'mp3';
  return 'webm';
}

export function selectSupportedMimeType(MediaRecorderCtor) {
  if (!MediaRecorderCtor) return null;
  if (typeof MediaRecorderCtor.isTypeSupported !== 'function') {
    return null;
  }
  for (const candidate of AUDIO_MIME_CANDIDATES) {
    try {
      if (MediaRecorderCtor.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore individual codec probe failures
    }
  }
  return null;
}

export function formatDurationTimer(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function mapRecorderError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      code: 'PERMISSION_DENIED',
      message: 'Microphone permission denied. Please allow microphone access in app settings.'
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'NO_MICROPHONE',
      message: 'No microphone was found on this device.'
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      code: 'MIC_BUSY',
      message: 'Microphone is currently busy (for example during a phone call). Please try again.'
    };
  }
  if (name === 'NotSupportedError' || err?.code === 'UNSUPPORTED_FORMAT') {
    return {
      code: 'UNSUPPORTED_FORMAT',
      message: 'Continuous audio recording format is not supported on this device.'
    };
  }
  return {
    code: err?.code || 'RECORDER_ERROR',
    message: err?.message || 'Could not start audio recording. Please try again.'
  };
}

export class AudioRecorderService {
  constructor(env = {}) {
    this._getMediaDevices = env.getMediaDevices || (() => globalThis.navigator?.mediaDevices);
    this._getMediaRecorderCtor = env.getMediaRecorderCtor || (() => globalThis.MediaRecorder);
    this._now = env.now || (() => Date.now());
    this._setInterval = env.setInterval || ((fn, ms) => globalThis.setInterval(fn, ms));
    this._clearInterval = env.clearInterval || ((id) => globalThis.clearInterval(id));
    this._BlobCtor = env.BlobCtor || globalThis.Blob;

    this.maxDurationSeconds = env.maxDurationSeconds || MAX_RECORDING_DURATION_SECONDS;
    this.maxBytes = env.maxBytes || MAX_RECORDING_BYTES;
    // Leave 5% safety headroom so a final flush chunk cannot push past the server's hard byte limit
    this._effectiveAutoStopBytes = env.effectiveAutoStopBytes || Math.floor(this.maxBytes * 0.95);
    this.timesliceMs = env.timesliceMs || RECORDER_TIMESLICE_MS;

    this.sessionId = 0;
    this.state = 'idle'; // 'idle' | 'recording' | 'paused' | 'stopping'
    this.stream = null;
    this.recorder = null;
    this.mimeType = null;
    this.chunks = [];
    this.totalBytes = 0;
    this.accumulatedMs = 0;
    this.segmentStartedAt = null;
    this.timerId = null;
    this.callbacks = {};
    this._finishPromise = null;
    this._stopResolver = null;
    this._lastStopReason = 'MANUAL';
    this._sizeLimitTriggered = false;
    this._durationLimitTriggered = false;
  }

  getState() {
    return this.state;
  }

  getElapsedSeconds() {
    let ms = this.accumulatedMs;
    if (this.state === 'recording' && this.segmentStartedAt !== null) {
      ms += Math.max(0, this._now() - this.segmentStartedAt);
    }
    return Math.min(this.maxDurationSeconds, Number((ms / 1000).toFixed(2)));
  }

  getRecordedBytes() {
    return this.totalBytes;
  }

  isSupported() {
    const mediaDevices = this._getMediaDevices();
    const MediaRecorderCtor = this._getMediaRecorderCtor();
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      return { supported: false, reason: 'NO_MEDIA_DEVICES', mimeType: null };
    }
    if (!MediaRecorderCtor) {
      return { supported: false, reason: 'NO_MEDIA_RECORDER', mimeType: null };
    }
    const mimeType = selectSupportedMimeType(MediaRecorderCtor);
    if (!mimeType) {
      return { supported: false, reason: 'UNSUPPORTED_FORMAT', mimeType: null };
    }
    return { supported: true, reason: null, mimeType };
  }

  async start(callbacks = {}) {
    if (this.state !== 'idle') {
      return { ok: false, code: 'ALREADY_RECORDING', message: 'Recording is already in progress.' };
    }

    const support = this.isSupported();
    if (!support.supported) {
      const mapped = mapRecorderError({ code: 'UNSUPPORTED_FORMAT' });
      return { ok: false, ...mapped };
    }

    // New session generation invalidates any late events from prior sessions
    this.sessionId += 1;
    const currentSession = this.sessionId;
    this.callbacks = callbacks;
    this.chunks = [];
    this.totalBytes = 0;
    this.accumulatedMs = 0;
    this.segmentStartedAt = null;
    this._finishPromise = null;
    this._stopResolver = null;
    this._lastStopReason = 'MANUAL';
    this._sizeLimitTriggered = false;
    this._durationLimitTriggered = false;
    this.mimeType = support.mimeType;

    let stream = null;
    try {
      const mediaDevices = this._getMediaDevices();
      stream = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (err) {
      if (currentSession !== this.sessionId) {
        return { ok: false, code: 'CANCELLED', message: 'Recording was cancelled.' };
      }
      const mapped = mapRecorderError(err);
      return { ok: false, ...mapped };
    }

    // If cancelled while waiting for permission prompt, release immediately
    if (currentSession !== this.sessionId) {
      this._stopStreamTracks(stream);
      return { ok: false, code: 'CANCELLED', message: 'Recording was cancelled.' };
    }

    this.stream = stream;
    const MediaRecorderCtor = this._getMediaRecorderCtor();

    let recorder;
    try {
      recorder = new MediaRecorderCtor(stream, {
        mimeType: this.mimeType,
        audioBitsPerSecond: DEFAULT_AUDIO_BITRATE
      });
    } catch {
      try {
        recorder = new MediaRecorderCtor(stream, { mimeType: this.mimeType });
      } catch (err) {
        this._cleanupResources();
        return { ok: false, ...mapRecorderError(err) };
      }
    }

    this.recorder = recorder;

    // Handle external audio track interruption (incoming phone call, mic disconnected, OS revoke)
    const audioTracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
    for (const track of audioTracks) {
      track.onended = () => {
        if (currentSession !== this.sessionId) return;
        if (this.state === 'recording' || this.state === 'paused') {
          this._triggerAutoStop('INTERRUPTED');
        }
      };
    }

    recorder.ondataavailable = (event) => {
      if (currentSession !== this.sessionId) return;
      const chunk = event?.data;
      if (!chunk || !chunk.size) return;

      this.chunks.push(chunk);
      this.totalBytes += chunk.size;

      if (this.totalBytes >= this._effectiveAutoStopBytes && !this._sizeLimitTriggered) {
        this._sizeLimitTriggered = true;
        if (this.state === 'recording' || this.state === 'paused') {
          this._triggerAutoStop('MAX_SIZE');
        }
      }
    };

    recorder.onerror = (event) => {
      if (currentSession !== this.sessionId) return;
      const mapped = mapRecorderError(event?.error || { message: 'Audio recording error occurred.' });
      this._clearTimer();
      this._stopStreamTracks(this.stream);
      this.stream = null;
      this.recorder = null;
      this.state = 'idle';
      const resolver = this._stopResolver;
      this._stopResolver = null;
      if (resolver) {
        resolver(this._buildResult('ERROR'));
      }
      if (this.callbacks.onError) this.callbacks.onError(mapped);
    };

    recorder.onstop = () => {
      if (currentSession !== this.sessionId) return;
      const result = this._buildResult(this._lastStopReason);
      this._cleanupResources();
      this.state = 'idle';
      const resolver = this._stopResolver;
      this._stopResolver = null;
      this._finishPromise = null;
      if (resolver) {
        resolver(result);
      } else if (this.callbacks.onAutoStop) {
        this.callbacks.onAutoStop(result);
      }
    };

    try {
      recorder.start(this.timesliceMs);
    } catch (err) {
      this._cleanupResources();
      return { ok: false, ...mapRecorderError(err) };
    }

    this.state = 'recording';
    this.segmentStartedAt = this._now();
    this._startTimer(currentSession);
    if (this.callbacks.onStateChange) this.callbacks.onStateChange('recording');

    return { ok: true, mimeType: stripMimeCodecs(this.mimeType) };
  }

  pause() {
    if (this.state !== 'recording' || !this.recorder) return false;
    try {
      if (this.recorder.state === 'recording' && typeof this.recorder.pause === 'function') {
        this.recorder.pause();
      }
      if (this.segmentStartedAt !== null) {
        this.accumulatedMs += Math.max(0, this._now() - this.segmentStartedAt);
        this.segmentStartedAt = null;
      }
      this.state = 'paused';
      if (this.callbacks.onStateChange) this.callbacks.onStateChange('paused');
      if (this.callbacks.onTick) {
        this.callbacks.onTick({
          elapsedSeconds: this.getElapsedSeconds(),
          sizeBytes: this.totalBytes
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  resume() {
    if (this.state !== 'paused' || !this.recorder) return false;
    if (this.getElapsedSeconds() >= this.maxDurationSeconds) {
      this._triggerAutoStop('MAX_DURATION');
      return false;
    }
    try {
      if (this.recorder.state === 'paused' && typeof this.recorder.resume === 'function') {
        this.recorder.resume();
      }
      this.segmentStartedAt = this._now();
      this.state = 'recording';
      if (this.callbacks.onStateChange) this.callbacks.onStateChange('recording');
      return true;
    } catch {
      return false;
    }
  }

  finish(reason = 'MANUAL') {
    if (this._finishPromise) {
      return this._finishPromise;
    }
    if (this.state === 'idle' || !this.recorder) {
      return Promise.resolve(null);
    }

    if (this.segmentStartedAt !== null) {
      this.accumulatedMs += Math.max(0, this._now() - this.segmentStartedAt);
      this.segmentStartedAt = null;
    }

    this._lastStopReason = reason;
    this.state = 'stopping';
    this._clearTimer();
    if (this.callbacks.onStateChange) this.callbacks.onStateChange('stopping');

    const currentSession = this.sessionId;
    this._finishPromise = new Promise((resolve) => {
      this._stopResolver = resolve;
      try {
        if (this.recorder && this.recorder.state !== 'inactive') {
          this.recorder.stop();
        } else if (currentSession === this.sessionId) {
          const result = this._buildResult(reason);
          this._cleanupResources();
          this.state = 'idle';
          this._stopResolver = null;
          this._finishPromise = null;
          resolve(result);
        }
      } catch {
        if (currentSession === this.sessionId) {
          const result = this._buildResult(reason);
          this._cleanupResources();
          this.state = 'idle';
          this._stopResolver = null;
          this._finishPromise = null;
          resolve(result);
        }
      }
    });

    return this._finishPromise;
  }

  cancel() {
    // Advance sessionId first so any async ondataavailable/onstop/onerror is ignored
    this.sessionId += 1;
    const oldRecorder = this.recorder;
    const oldStream = this.stream;
    const oldResolver = this._stopResolver;

    this._clearTimer();
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
    this.totalBytes = 0;
    this.accumulatedMs = 0;
    this.segmentStartedAt = null;
    this.callbacks = {};
    this._stopResolver = null;
    this._finishPromise = null;
    this.state = 'idle';

    if (oldRecorder) {
      try {
        oldRecorder.ondataavailable = null;
        oldRecorder.onstop = null;
        oldRecorder.onerror = null;
        if (oldRecorder.state !== 'inactive') {
          oldRecorder.stop();
        }
      } catch {
        // Ignore teardown errors
      }
    }

    this._stopStreamTracks(oldStream);
    if (oldResolver) oldResolver(null);
  }

  cleanup() {
    this.cancel();
  }

  _startTimer(sessionId) {
    this._clearTimer();
    this.timerId = this._setInterval(() => {
      if (sessionId !== this.sessionId) return;
      if (this.state !== 'recording') return;

      const elapsedSeconds = this.getElapsedSeconds();
      if (this.callbacks.onTick) {
        this.callbacks.onTick({
          elapsedSeconds,
          sizeBytes: this.totalBytes
        });
      }

      if (elapsedSeconds >= this.maxDurationSeconds - 0.25 && !this._durationLimitTriggered) {
        this._durationLimitTriggered = true;
        this._triggerAutoStop('MAX_DURATION');
      }
    }, 250);
  }

  _triggerAutoStop(reason) {
    const autoStopCb = this.callbacks.onAutoStop;
    this.finish(reason).then((result) => {
      if (result && autoStopCb) {
        autoStopCb(result);
      }
    });
  }

  _buildResult(stopReason) {
    const baseMime = stripMimeCodecs(this.mimeType) || 'audio/webm';
    const blob = new this._BlobCtor(this.chunks, { type: baseMime });
    const sizeBytes = blob.size || this.totalBytes;
    const durationSeconds = Math.max(0, Math.min(this.maxDurationSeconds, Number((this.accumulatedMs / 1000).toFixed(2))));

    // Clear chunk array after assembling Blob so memory can be freed when caller releases blob
    this.chunks = [];
    this.totalBytes = 0;

    return {
      blob,
      mimeType: baseMime,
      sizeBytes,
      durationSeconds,
      stopReason
    };
  }

  _clearTimer() {
    if (this.timerId !== null) {
      this._clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  _stopStreamTracks(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    for (const track of stream.getTracks()) {
      try {
        track.onended = null;
        track.stop();
      } catch {
        // Ignore individual track teardown errors
      }
    }
  }

  _cleanupResources() {
    this._clearTimer();
    this._stopStreamTracks(this.stream);
    if (this.recorder) {
      try {
        this.recorder.ondataavailable = null;
        this.recorder.onstop = null;
        this.recorder.onerror = null;
      } catch {
        // Ignore
      }
    }
    this.recorder = null;
    this.stream = null;
    this.segmentStartedAt = null;
  }
}

export const audioRecorderService = new AudioRecorderService();
