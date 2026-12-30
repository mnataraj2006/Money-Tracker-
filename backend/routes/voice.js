/**
 * Voice extraction and personalized pronunciation alias routes (Phase 2 + Phase 3).
 *
 * Routes:
 *   POST   /api/voice/extract-bulk        — Gemini extraction + full-dictionary matching
 *   GET    /api/voice/aliases             — List user's pronunciation aliases (flags stale ones)
 *   POST   /api/voice/aliases/confirm     — Explicitly confirm/create an alias (409 on conflict)
 *   PUT    /api/voice/aliases/:id         — Update/correct an owned alias
 *   DELETE /api/voice/aliases/:id         — Remove an owned alias
 *
 * Does NOT persist audio files, transcripts, or transactions.
 * Does NOT modify existing historical Transaction documents.
 */

const express = require('express');
const multer = require('multer');
const { BankAccount } = require('../db_mongo');
const { authenticateToken } = require('../middleware/auth');
const {
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_MAX_DURATION_SECONDS,
  AudioValidationError,
  validateAudioUpload
} = require('../utils/audioValidation');
const {
  createRateLimiter,
  createConcurrencyLimiter
} = require('../utils/voiceRateLimit');
const {
  VoiceExtractionError,
  getGeminiConfig,
  isValidIsoDate,
  extractTransactionsFromAudio
} = require('../services/voiceExtractionService');
const {
  loadUserNameDictionary,
  selectContextualVocabulary
} = require('../services/nameDictionaryService');
const {
  VoiceAliasError,
  defaultAliasService
} = require('../services/voiceAliasService');
const {
  matchExtractedTransactions
} = require('../services/nameMatchingService');
const {
  computeFinancialSummary,
  buildExtractionDiagnostics
} = require('../utils/financialExtractionUtils');

function parsePositiveInt(val, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const num = parseInt(val, 10);
  if (!Number.isFinite(num) || num < min || num > max) return fallback;
  return num;
}

function getVoiceLimits(env = process.env) {
  return {
    maxAudioBytes: parsePositiveInt(env.VOICE_MAX_AUDIO_BYTES, DEFAULT_MAX_AUDIO_BYTES, 1024, 20 * 1024 * 1024),
    maxDurationSeconds: parsePositiveInt(env.VOICE_MAX_DURATION_SECONDS, DEFAULT_MAX_DURATION_SECONDS, 1, 300),
    rateLimitMax: parsePositiveInt(env.VOICE_RATE_LIMIT_MAX, 10, 1, 120),
    rateLimitWindowMs: parsePositiveInt(env.VOICE_RATE_LIMIT_WINDOW_MS, 60_000, 1000, 3_600_000),
    maxConcurrent: parsePositiveInt(env.VOICE_MAX_CONCURRENT_REQUESTS, 4, 1, 50),
    maxConcurrentPerUser: parsePositiveInt(env.VOICE_MAX_CONCURRENT_PER_USER, 1, 1, 10)
  };
}

function normalizeVoiceLang(raw) {
  const val = String(raw || 'auto').trim().toLowerCase();
  if (val.startsWith('ta')) return 'ta-IN';
  if (val.startsWith('en')) return 'en-IN';
  return 'auto';
}

function getDefaultTodayIso() {
  return new Date().toISOString().split('T')[0];
}

function createVoiceRouter(deps = {}) {
  const router = express.Router();
  const env = deps.env || process.env;
  const limits = deps.limits || getVoiceLimits(env);

  const authMiddleware = deps.authenticateToken || authenticateToken;
  const getConfig = deps.getGeminiConfig || (() => getGeminiConfig(env));
  const extractFn = deps.extractTransactionsFromAudio || extractTransactionsFromAudio;
  const loadUserBankAccounts =
    deps.loadUserBankAccounts ||
    (async (userId) => BankAccount.find({ userId }).select('id name').lean());
  const loadDictionary =
    deps.loadUserNameDictionary ||
    (async (userId) => loadUserNameDictionary(userId));
  const aliasService = deps.aliasService || defaultAliasService;
  const loadAliasMap =
    deps.loadUserAliasMap ||
    (async (userId, dictionary) => aliasService.loadAliasMap(userId, dictionary));

  const rateLimiter =
    deps.rateLimiter ||
    createRateLimiter({
      maxRequests: limits.rateLimitMax,
      windowMs: limits.rateLimitWindowMs
    });

  const concurrencyLimiter =
    deps.concurrencyLimiter ||
    createConcurrencyLimiter({
      maxConcurrent: limits.maxConcurrent,
      maxConcurrentPerUser: limits.maxConcurrentPerUser
    });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: limits.maxAudioBytes,
      files: 1,
      fields: 5
    }
  });

  function handleSingleAudioUpload(req, res, next) {
    upload.single('audio')(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            error: `Audio file exceeds the maximum allowed size of ${Math.round(limits.maxAudioBytes / (1024 * 1024))} MB.`,
            code: 'AUDIO_TOO_LARGE'
          });
        }
        return res.status(400).json({
          error: 'Invalid audio upload payload.',
          code: err.code || 'UPLOAD_ERROR'
        });
      }
      return res.status(400).json({
        error: 'Failed to read uploaded audio file.',
        code: 'UPLOAD_ERROR'
      });
    });
  }

  /**
   * POST /api/voice/extract-bulk
   */
  router.post(
    '/extract-bulk',
    authMiddleware,
    (req, res, next) => {
      const config = getConfig();
      if (!config.apiKey && !deps.allowMissingApiKey) {
        return res.status(503).json({
          error: 'Voice AI service is not configured on the server (missing GEMINI_API_KEY).',
          code: 'GEMINI_NOT_CONFIGURED'
        });
      }

      const userId = req.user && req.user.userId;
      if (!userId) {
        return res.status(401).json({
          error: 'Unauthorized: Missing user context',
          code: 'UNAUTHORIZED'
        });
      }

      const rate = rateLimiter.check(userId);
      if (!rate.allowed) {
        res.set('Retry-After', String(rate.retryAfterSeconds));
        return res.status(429).json({
          error: 'Too many voice extraction requests. Please wait before trying again.',
          code: 'RATE_LIMITED',
          retryAfterSeconds: rate.retryAfterSeconds
        });
      }

      const slot = concurrencyLimiter.acquire(userId);
      if (!slot.acquired) {
        res.set('Retry-After', '5');
        return res.status(429).json({
          error: slot.message,
          code: slot.reason
        });
      }

      const releaseOnce = () => slot.release();
      res.once('finish', releaseOnce);
      res.once('close', releaseOnce);

      req._voiceConfig = config;
      req._voiceUserId = userId;
      next();
    },
    handleSingleAudioUpload,
    async (req, res) => {
      try {
        if (!req.file || !req.file.buffer) {
          return res.status(400).json({
            error: 'Audio file field "audio" is required.',
            code: 'MISSING_AUDIO_FILE'
          });
        }

        const audioMeta = validateAudioUpload({
          buffer: req.file.buffer,
          mimeType: req.file.mimetype,
          declaredDurationSeconds: req.body?.durationSeconds,
          maxBytes: limits.maxAudioBytes,
          maxDurationSeconds: limits.maxDurationSeconds
        });

        const rawDate = req.body?.referenceDate;
        let referenceDate = getDefaultTodayIso();
        if (rawDate !== undefined && String(rawDate).trim() !== '') {
          const candidate = String(rawDate).trim();
          if (!isValidIsoDate(candidate)) {
            return res.status(400).json({
              error: 'referenceDate must be a valid calendar date in YYYY-MM-DD format.',
              code: 'INVALID_REFERENCE_DATE'
            });
          }
          referenceDate = candidate;
        }

        const voiceLang = normalizeVoiceLang(req.body?.voiceLang);

        // Strictly user-scoped bank accounts & COMPLETE historical dictionary
        const [bankAccounts, dictionary] = await Promise.all([
          loadUserBankAccounts(req._voiceUserId),
          loadDictionary(req._voiceUserId)
        ]);

        const aliasMap = await loadAliasMap(req._voiceUserId, dictionary);

        // Bounded, sanitized name labels ONLY for Gemini context (no amounts, balances, or PII)
        const vocabularyNames = selectContextualVocabulary(dictionary);

        const extraction = await extractFn({
          audioBuffer: req.file.buffer,
          mimeType: audioMeta.mimeType,
          voiceLang,
          referenceDate,
          bankAccounts,
          vocabularyNames,
          config: req._voiceConfig
        });

        // Deterministic personalized matching against COMPLETE history + confirmed aliases
        const matchedTransactions = matchExtractedTransactions(extraction.transactions, {
          dictionary,
          aliasMap
        });

        const needsReviewCount = matchedTransactions.filter((t) => t.needsReview).length;
        const unresolvedSegments = Array.isArray(extraction.unresolvedSegments) ? extraction.unresolvedSegments : [];
        const maxBatchSize = extraction.batchInfo?.maxBatchSize || req._voiceConfig.maxBatchSize || 50;

        // Recompute deterministic financial summary & completeness diagnostics post-matching
        const financialSummary = computeFinancialSummary(matchedTransactions);
        const diagnostics = buildExtractionDiagnostics({
          transcript: extraction.transcript,
          transactions: matchedTransactions,
          unresolvedSegments,
          maxBatchSize,
          truncationDetected: Boolean(extraction.diagnostics?.truncationDetected)
        });

        return res.json({
          success: true,
          provider: extraction.provider,
          transcript: extraction.transcript,
          detectedLanguage: extraction.detectedLanguage,
          referenceDate,
          audio: {
            mimeType: audioMeta.mimeType,
            sizeBytes: audioMeta.sizeBytes,
            durationSeconds: audioMeta.durationSeconds,
            durationVerifiedByContainer: audioMeta.durationVerifiedByContainer
          },
          matching: {
            dictionarySize: dictionary.length,
            vocabularySentToProvider: vocabularyNames.length,
            aliasCount: aliasMap ? aliasMap.size : 0
          },
          batchInfo: {
            ...extraction.batchInfo,
            needsReviewCount
          },
          unresolvedSegments,
          financialSummary,
          diagnostics,
          transactions: matchedTransactions
        });
      } catch (err) {
        if (err instanceof AudioValidationError || err instanceof VoiceExtractionError || err instanceof VoiceAliasError) {
          return res.status(err.statusCode).json({
            error: err.message,
            code: err.code
          });
        }

        console.error('[Voice Extract Error]', err?.name || 'Error', err?.code || '');
        return res.status(500).json({
          error: 'An unexpected error occurred while processing voice input.',
          code: 'INTERNAL_VOICE_ERROR'
        });
      }
    }
  );

  // ---- AUTHENTICATED PRONUNCIATION ALIAS MANAGEMENT (PHASE 3) ----

  router.get('/aliases', authMiddleware, async (req, res) => {
    try {
      const userId = req.user && req.user.userId;
      const dictionary = await loadDictionary(userId);
      const aliases = await aliasService.listAliases(userId, dictionary);
      return res.json({ aliases });
    } catch (err) {
      return handleAliasError(res, err);
    }
  });

  router.post('/aliases/confirm', authMiddleware, async (req, res) => {
    try {
      const userId = req.user && req.user.userId;
      const { rawAlias, canonicalName, replaceExisting } = req.body || {};
      const dictionary = await loadDictionary(userId);
      const result = await aliasService.confirmAlias(
        userId,
        { rawAlias, canonicalName, replaceExisting: Boolean(replaceExisting) },
        dictionary
      );
      return res.json(result);
    } catch (err) {
      return handleAliasError(res, err);
    }
  });

  router.put('/aliases/:id', authMiddleware, async (req, res) => {
    try {
      const userId = req.user && req.user.userId;
      const { canonicalName, rawAlias } = req.body || {};
      const dictionary = await loadDictionary(userId);
      const alias = await aliasService.updateAlias(
        userId,
        req.params.id,
        { canonicalName, rawAlias },
        dictionary
      );
      return res.json({ alias });
    } catch (err) {
      return handleAliasError(res, err);
    }
  });

  router.delete('/aliases/:id', authMiddleware, async (req, res) => {
    try {
      const userId = req.user && req.user.userId;
      const result = await aliasService.deleteAlias(userId, req.params.id);
      return res.json(result);
    } catch (err) {
      return handleAliasError(res, err);
    }
  });

  return router;
}

function handleAliasError(res, err) {
  if (err instanceof VoiceAliasError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      ...(err.details ? { details: err.details } : {})
    });
  }
  console.error('[Voice Alias Error]', err?.name || 'Error', err?.code || '');
  return res.status(500).json({
    error: 'Failed to manage pronunciation alias.',
    code: 'INTERNAL_ALIAS_ERROR'
  });
}

const defaultRouter = createVoiceRouter();
defaultRouter.createVoiceRouter = createVoiceRouter;

module.exports = defaultRouter;
