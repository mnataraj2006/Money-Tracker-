/**
 * Server-side audio upload validation for Cashly Bulk Voice Entry.
 * Performs MIME allowlisting, magic-byte container sniffing, size bounds,
 * and duration checks without trusting client filenames or extensions.
 */

const DEFAULT_MAX_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB (covers ~300s compressed speech)
const DEFAULT_MIN_AUDIO_BYTES = 100;
const DEFAULT_MAX_DURATION_SECONDS = 300; // 5 minutes

// Normalized allowlist mapped to canonical Gemini AudioContentMimeType
const ALLOWED_MIME_TO_CANONICAL = {
  'audio/webm': 'audio/webm',
  'audio/mp4': 'audio/mp4',
  'audio/m4a': 'audio/m4a',
  'audio/x-m4a': 'audio/m4a',
  'audio/aac': 'audio/aac',
  'audio/x-aac': 'audio/aac',
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/ogg': 'audio/ogg',
  'audio/opus': 'audio/opus',
  'audio/wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/flac': 'audio/flac',
  'audio/x-flac': 'audio/flac',
  'audio/aiff': 'audio/aiff',
  'audio/x-aiff': 'audio/aiff'
};

// Compatible magic-byte container families for each canonical MIME type
const MIME_COMPATIBLE_FAMILIES = {
  'audio/webm': ['webm'],
  'audio/mp4': ['mp4'],
  'audio/m4a': ['mp4'],
  'audio/aac': ['aac', 'mp4'],
  'audio/mpeg': ['mp3'],
  'audio/ogg': ['ogg'],
  'audio/opus': ['ogg', 'webm'],
  'audio/wav': ['wav'],
  'audio/flac': ['flac'],
  'audio/aiff': ['aiff']
};

class AudioValidationError extends Error {
  constructor(message, code = 'INVALID_AUDIO', statusCode = 400) {
    super(message);
    this.name = 'AudioValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Strips codec parameters (e.g. "audio/webm;codecs=opus" -> "audio/webm").
 */
function normalizeMimeType(rawMime) {
  if (!rawMime || typeof rawMime !== 'string') return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

/**
 * Sniffs actual audio container format from file magic bytes.
 * Returns one of: 'webm', 'wav', 'ogg', 'flac', 'aiff', 'mp4', 'mp3', 'aac', or null.
 */
function detectAudioFormatFromBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // EBML / WebM / Matroska: 1A 45 DF A3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return 'webm';
  }

  // WAV: RIFF....WAVE
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return 'wav';
  }

  // OGG / Opus: OggS
  if (buffer.toString('ascii', 0, 4) === 'OggS') {
    return 'ogg';
  }

  // FLAC: fLaC
  if (buffer.toString('ascii', 0, 4) === 'fLaC') {
    return 'flac';
  }

  // AIFF: FORM....AIFF or FORM....AIFC
  if (
    buffer.toString('ascii', 0, 4) === 'FORM' &&
    (buffer.toString('ascii', 8, 12) === 'AIFF' || buffer.toString('ascii', 8, 12) === 'AIFC')
  ) {
    return 'aiff';
  }

  // ISO BMFF / MP4 / M4A: ....ftyp<brand>
  if (buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12).toLowerCase();
    const audioBrands = ['m4a ', 'm4b ', 'm4p ', 'mp4a', 'isom', 'iso2', 'mp41', 'mp42', 'dash', '3gp4', '3gp5', '3gp6', '3g2a', 'qt  '];
    if (audioBrands.includes(brand)) {
      return 'mp4';
    }
    return null;
  }

  // MP3 with ID3v2 header
  if (buffer.toString('ascii', 0, 3) === 'ID3') {
    return 'mp3';
  }

  // ADTS AAC sync word: 0xFFFx (check BEFORE generic MPEG sync because masks overlap)
  if (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0) {
    return 'aac';
  }

  // Raw MPEG Audio frame sync (MP3 / MP2 / MP1)
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) {
    const layerBits = (buffer[1] >> 1) & 0x03;
    if (layerBits !== 0) {
      return 'mp3';
    }
  }

  return null;
}

/**
 * Parses duration in seconds from a RIFF/WAVE header if valid.
 * Returns null if the buffer is not a parseable WAV file.
 */
function parseWavDurationSeconds(buffer) {
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 44 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return null;
  }

  let offset = 12;
  let byteRate = null;
  let dataSize = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && payloadStart + 12 <= buffer.length) {
      byteRate = buffer.readUInt32LE(payloadStart + 8);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      // Handle streaming/placeholder sizes by capping at available bytes
      const available = Math.max(0, buffer.length - payloadStart);
      if (dataSize === 0xffffffff || dataSize > available) {
        dataSize = available;
      }
      break;
    }

    // Chunks are padded to even byte boundaries
    const paddedSize = chunkSize + (chunkSize % 2);
    if (paddedSize <= 0 && chunkSize !== 0) break;
    offset = payloadStart + paddedSize;
  }

  if (!byteRate || byteRate <= 0 || dataSize === null || dataSize < 0) {
    return null;
  }

  return Number((dataSize / byteRate).toFixed(2));
}

/**
 * Parses EBML variable-length integer (VINT) safely with strict bounds checks.
 */
function readEbmlVint(buffer, offset, maskMarker = true) {
  if (offset >= buffer.length) return null;
  const first = buffer[offset];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > buffer.length) return null;

  let value = maskMarker ? (first & (mask - 1)) : first;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + buffer[offset + i];
  }
  return { value, length };
}

function readUIntBE(buffer, offset, length) {
  if (length <= 0 || length > 8 || offset + length > buffer.length) return null;
  let value = 0;
  for (let i = 0; i < length; i += 1) {
    value = value * 256 + buffer[offset + i];
  }
  return value;
}

/**
 * Parses duration in seconds from WebM / Matroska EBML Info header.
 * Strictly bounded to scanning the first 256 KB to prevent DoS on malformed files.
 */
function parseWebmDurationSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  if (buffer[0] !== 0x1a || buffer[1] !== 0x45 || buffer[2] !== 0xdf || buffer[3] !== 0xa3) {
    return null;
  }

  const scanLimit = Math.min(buffer.length, 256 * 1024);
  let timestampScaleNs = 1_000_000; // EBML default: 1 ms per tick
  let durationTicks = null;

  // Locate Info element ID (0x1549A966) within header scan window
  const infoMarker = Buffer.from([0x15, 0x49, 0xa9, 0x66]);
  const infoPos = buffer.subarray(0, scanLimit).indexOf(infoMarker);
  if (infoPos === -1) return null;

  const sizeVint = readEbmlVint(buffer, infoPos + 4, true);
  if (!sizeVint) return null;
  const infoStart = infoPos + 4 + sizeVint.length;
  const infoEnd = sizeVint.value > 0 && infoStart + sizeVint.value <= buffer.length
    ? infoStart + sizeVint.value
    : Math.min(buffer.length, infoStart + 16 * 1024);

  let pos = infoStart;
  let iterations = 0;
  while (pos < infoEnd && iterations < 128) {
    iterations += 1;
    const idVint = readEbmlVint(buffer, pos, false);
    if (!idVint) break;
    const elemSize = readEbmlVint(buffer, pos + idVint.length, true);
    if (!elemSize) break;
    const dataStart = pos + idVint.length + elemSize.length;
    const dataEnd = dataStart + elemSize.value;
    if (dataEnd > buffer.length || elemSize.value < 0) break;

    if (idVint.value === 0x2ad7b1) {
      // TimecodeScale / TimestampScale (uint BE, nanoseconds)
      const val = readUIntBE(buffer, dataStart, elemSize.value);
      if (val && val > 0) timestampScaleNs = val;
    } else if (idVint.value === 0x4489) {
      // Duration (IEEE 754 float32 or float64 BE)
      if (elemSize.value === 4) {
        durationTicks = buffer.readFloatBE(dataStart);
      } else if (elemSize.value === 8) {
        durationTicks = buffer.readDoubleBE(dataStart);
      }
    }
    pos = dataEnd;
  }

  if (durationTicks === null || !Number.isFinite(durationTicks) || durationTicks <= 0) {
    return null;
  }
  const seconds = (durationTicks * timestampScaleNs) / 1e9;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Number(seconds.toFixed(2));
}

/**
 * Parses duration in seconds from ISO BMFF (MP4 / M4A) `moov` -> `mvhd` box.
 */
function parseMp4DurationSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;

  let pos = 0;
  let boxCount = 0;
  while (pos + 8 <= buffer.length && boxCount < 256) {
    boxCount += 1;
    let size = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    let headerSize = 8;

    if (size === 1) {
      if (pos + 16 > buffer.length) break;
      const hi = buffer.readUInt32BE(pos + 8);
      const lo = buffer.readUInt32BE(pos + 12);
      size = hi * 4294967296 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = buffer.length - pos;
    }

    if (size < headerSize || pos + size > buffer.length) break;

    if (type === 'moov') {
      let inner = pos + headerSize;
      const moovEnd = pos + size;
      let innerCount = 0;
      while (inner + 8 <= moovEnd && innerCount < 128) {
        innerCount += 1;
        let childSize = buffer.readUInt32BE(inner);
        const childType = buffer.toString('ascii', inner + 4, inner + 8);
        let childHeader = 8;
        if (childSize === 1 && inner + 16 <= moovEnd) {
          const hi = buffer.readUInt32BE(inner + 8);
          const lo = buffer.readUInt32BE(inner + 12);
          childSize = hi * 4294967296 + lo;
          childHeader = 16;
        } else if (childSize === 0) {
          childSize = moovEnd - inner;
        }
        if (childSize < childHeader || inner + childSize > moovEnd) break;

        if (childType === 'mvhd') {
          const payload = inner + childHeader;
          if (payload + 20 > moovEnd) return null;
          const version = buffer[payload];
          if (version === 0 && payload + 20 <= moovEnd) {
            const timescale = buffer.readUInt32BE(payload + 12);
            const duration = buffer.readUInt32BE(payload + 16);
            if (!timescale || timescale <= 0) return null;
            return Number((duration / timescale).toFixed(2));
          }
          if (version === 1 && payload + 32 <= moovEnd) {
            const timescale = buffer.readUInt32BE(payload + 20);
            const hi = buffer.readUInt32BE(payload + 24);
            const lo = buffer.readUInt32BE(payload + 28);
            const duration = hi * 4294967296 + lo;
            if (!timescale || timescale <= 0) return null;
            return Number((duration / timescale).toFixed(2));
          }
          return null;
        }
        inner += childSize;
      }
      return null;
    }

    pos += size;
  }

  return null;
}

/**
 * Parses duration in seconds from OGG / Opus streams via OpusHead pre-skip
 * and last OggS page granule position (always 48 kHz per RFC 7845).
 */
function parseOggOpusDurationSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 36) return null;
  if (buffer.toString('ascii', 0, 4) !== 'OggS') return null;

  const opusIdx = buffer.subarray(0, Math.min(buffer.length, 4096)).indexOf(Buffer.from('OpusHead', 'ascii'));
  if (opusIdx === -1 || opusIdx + 12 > buffer.length) return null;
  const preSkip = buffer.readUInt16LE(opusIdx + 10);

  // Scan backwards (max 128 KB) for the final OggS page header
  const searchStart = Math.max(0, buffer.length - 128 * 1024);
  const tail = buffer.subarray(searchStart);
  let lastIdx = -1;
  for (let i = tail.length - 27; i >= 0; i -= 1) {
    if (tail[i] === 0x4f && tail[i + 1] === 0x67 && tail[i + 2] === 0x67 && tail[i + 3] === 0x53) {
      lastIdx = searchStart + i;
      break;
    }
  }
  if (lastIdx === -1 || lastIdx + 14 > buffer.length) return null;
  const low = buffer.readUInt32LE(lastIdx + 6);
  const high = buffer.readUInt32LE(lastIdx + 10);
  if (low === 0xffffffff && high === 0xffffffff) return null;
  const granule = high * 4294967296 + low;
  const effectiveSamples = granule - preSkip;
  if (!Number.isFinite(effectiveSamples) || effectiveSamples <= 0) return null;
  return Number((effectiveSamples / 48_000).toFixed(2));
}

/**
 * Parses duration in seconds from FLAC STREAMINFO metadata block.
 */
function parseFlacDurationSeconds(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 42) return null;
  if (buffer.toString('ascii', 0, 4) !== 'fLaC') return null;
  const blockType = buffer[4] & 0x7f;
  if (blockType !== 0) return null; // STREAMINFO must be first block
  const sampleRate = (buffer[18] << 12) | (buffer[19] << 4) | (buffer[20] >> 4);
  const totalSamplesHigh = buffer[21] & 0x0f;
  const totalSamplesLow = buffer.readUInt32BE(22);
  const totalSamples = totalSamplesHigh * 4294967296 + totalSamplesLow;
  if (!sampleRate || sampleRate <= 0 || totalSamples <= 0) return null;
  return Number((totalSamples / sampleRate).toFixed(2));
}

function parseContainerDurationSeconds(buffer, detectedFamily) {
  if (detectedFamily === 'wav') return parseWavDurationSeconds(buffer);
  if (detectedFamily === 'webm') return parseWebmDurationSeconds(buffer);
  if (detectedFamily === 'mp4') return parseMp4DurationSeconds(buffer);
  if (detectedFamily === 'ogg') return parseOggOpusDurationSeconds(buffer);
  if (detectedFamily === 'flac') return parseFlacDurationSeconds(buffer);
  return null;
}

/**
 * Validates an uploaded audio file buffer and metadata.
 */
function validateAudioUpload({
  buffer,
  mimeType,
  declaredDurationSeconds,
  maxBytes = DEFAULT_MAX_AUDIO_BYTES,
  minBytes = DEFAULT_MIN_AUDIO_BYTES,
  maxDurationSeconds = DEFAULT_MAX_DURATION_SECONDS
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AudioValidationError('Audio file is required and cannot be empty.', 'EMPTY_AUDIO', 400);
  }

  if (buffer.length > maxBytes) {
    throw new AudioValidationError(
      `Audio file exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      'AUDIO_TOO_LARGE',
      413
    );
  }

  if (buffer.length < minBytes) {
    throw new AudioValidationError('Audio recording is too short or corrupted.', 'AUDIO_TOO_SHORT', 400);
  }

  const normalizedMime = normalizeMimeType(mimeType);
  const canonicalMime = ALLOWED_MIME_TO_CANONICAL[normalizedMime];
  if (!canonicalMime) {
    throw new AudioValidationError(
      'Unsupported audio format. Please upload WebM, MP4/M4A, MP3, WAV, OGG, Opus, AAC, FLAC, or AIFF audio.',
      'UNSUPPORTED_AUDIO_MIME',
      400
    );
  }

  const detectedFamily = detectAudioFormatFromBytes(buffer);
  if (!detectedFamily) {
    throw new AudioValidationError(
      'Uploaded file content is not a recognized audio format.',
      'INVALID_AUDIO_SIGNATURE',
      400
    );
  }

  const compatibleFamilies = MIME_COMPATIBLE_FAMILIES[canonicalMime] || [];
  if (!compatibleFamilies.includes(detectedFamily)) {
    throw new AudioValidationError(
      'Audio file content does not match the declared audio type.',
      'AUDIO_MIME_MISMATCH',
      400
    );
  }

  // Validate declared duration if provided
  let parsedDeclaredDuration = null;
  if (declaredDurationSeconds !== undefined && declaredDurationSeconds !== null && String(declaredDurationSeconds).trim() !== '') {
    const numericDuration = Number(declaredDurationSeconds);
    if (!Number.isFinite(numericDuration) || numericDuration <= 0) {
      throw new AudioValidationError(
        'Audio duration must be a positive number of seconds.',
        'INVALID_DURATION',
        400
      );
    }
    if (numericDuration > maxDurationSeconds) {
      throw new AudioValidationError(
        `Audio recording exceeds the maximum duration of ${maxDurationSeconds} seconds (5 minutes).`,
        'AUDIO_DURATION_EXCEEDED',
        400
      );
    }
    parsedDeclaredDuration = Number(numericDuration.toFixed(2));
  }

  // Cross-check container duration across supported formats (WAV, WebM, MP4/M4A, OGG/Opus, FLAC)
  const containerDurationSeconds = parseContainerDurationSeconds(buffer, detectedFamily);
  if (containerDurationSeconds !== null) {
    if (containerDurationSeconds <= 0) {
      throw new AudioValidationError(`${detectedFamily.toUpperCase()} audio recording has zero duration.`, 'EMPTY_AUDIO', 400);
    }
    if (containerDurationSeconds > maxDurationSeconds) {
      throw new AudioValidationError(
        `Audio recording exceeds the maximum duration of ${maxDurationSeconds} seconds (5 minutes).`,
        'AUDIO_DURATION_EXCEEDED',
        400
      );
    }
  }

  return {
    mimeType: canonicalMime,
    detectedFormat: detectedFamily,
    sizeBytes: buffer.length,
    durationSeconds: containerDurationSeconds !== null ? containerDurationSeconds : parsedDeclaredDuration,
    durationVerifiedByContainer: containerDurationSeconds !== null
  };
}

module.exports = {
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_MIN_AUDIO_BYTES,
  DEFAULT_MAX_DURATION_SECONDS,
  ALLOWED_MIME_TO_CANONICAL,
  AudioValidationError,
  normalizeMimeType,
  detectAudioFormatFromBytes,
  parseWavDurationSeconds,
  parseWebmDurationSeconds,
  parseMp4DurationSeconds,
  parseOggOpusDurationSeconds,
  parseFlacDurationSeconds,
  parseContainerDurationSeconds,
  validateAudioUpload
};
