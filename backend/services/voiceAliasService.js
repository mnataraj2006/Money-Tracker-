/**
 * Persistent User-Specific Pronunciation Alias Service (Phase 3).
 *
 * Security & Integrity Guarantees:
 * - Strictly scoped by authenticated userId.
 * - Aliases are created ONLY via explicit user confirmation (never automatically from Gemini).
 * - Conflicting aliases never silently override existing canonical mappings (returns 409 unless replaceExisting=true).
 * - Target canonicalName must exist in the user's real historical dictionary.
 * - Stale aliases (referencing deleted/missing canonical names) are flagged and never auto-applied.
 * - Never modifies, renames, or merges existing historical Transaction documents.
 */

const crypto = require('crypto');
const { VoiceNameAlias } = require('../db_mongo');
const { normalizeText } = require('../utils/tamilTransliterator');
const { loadUserNameDictionary } = require('./nameDictionaryService');

const MAX_ALIAS_LEN = 200;

class VoiceAliasError extends Error {
  constructor(message, code = 'ALIAS_ERROR', statusCode = 400, details = null) {
    super(message);
    this.name = 'VoiceAliasError';
    this.code = code;
    this.statusCode = statusCode;
    if (details) this.details = details;
  }
}

function clampName(val) {
  if (typeof val !== 'string') return '';
  return val.trim();
}

function buildCanonicalSet(dictionary = []) {
  const set = new Set();
  for (const entry of Array.isArray(dictionary) ? dictionary : []) {
    if (entry && typeof entry.canonicalName === 'string' && entry.canonicalName.trim()) {
      set.add(entry.canonicalName.trim());
    }
  }
  return set;
}

function createVoiceAliasService(deps = {}) {
  const AliasModel = deps.AliasModel || VoiceNameAlias;
  const loadDictionary = deps.loadUserNameDictionary || ((userId) => loadUserNameDictionary(userId));

  async function listAliases(userId, preloadedDictionary = null) {
    if (!userId) throw new VoiceAliasError('Authenticated user required.', 'UNAUTHORIZED', 401);

    const [docs, dictionary] = await Promise.all([
      AliasModel.find({ userId }).sort({ lastConfirmedAt: -1 }).lean(),
      preloadedDictionary !== null ? Promise.resolve(preloadedDictionary) : loadDictionary(userId)
    ]);

    const canonicalSet = buildCanonicalSet(dictionary);

    return docs.map((doc) => ({
      id: doc.id,
      rawAlias: doc.rawAlias,
      normalizedAlias: doc.normalizedAlias,
      canonicalName: doc.canonicalName,
      confirmationCount: doc.confirmationCount || 1,
      createdAt: doc.createdAt,
      lastConfirmedAt: doc.lastConfirmedAt,
      isStale: !canonicalSet.has(doc.canonicalName)
    }));
  }

  /**
   * Builds a fast lookup Map<normalizedAlias, { ...alias, isStale }> for matching.
   */
  async function loadAliasMap(userId, dictionary = []) {
    const aliases = await listAliases(userId, dictionary);
    const map = new Map();
    for (const alias of aliases) {
      map.set(alias.normalizedAlias, alias);
    }
    return map;
  }

  /**
   * Confirms (creates or increments) a user-specific pronunciation alias.
   */
  async function confirmAlias(
    userId,
    { rawAlias, canonicalName, replaceExisting = false } = {},
    preloadedDictionary = null
  ) {
    if (!userId) throw new VoiceAliasError('Authenticated user required.', 'UNAUTHORIZED', 401);

    const cleanRaw = clampName(rawAlias);
    const cleanCanonical = clampName(canonicalName);

    if (!cleanRaw || cleanRaw.length > MAX_ALIAS_LEN) {
      throw new VoiceAliasError('A valid spoken alias (1-200 characters) is required.', 'INVALID_ALIAS', 400);
    }
    if (!cleanCanonical || cleanCanonical.length > MAX_ALIAS_LEN) {
      throw new VoiceAliasError('A valid canonical transaction name is required.', 'INVALID_CANONICAL_NAME', 400);
    }

    const normalizedAlias = normalizeText(cleanRaw);
    if (!normalizedAlias) {
      throw new VoiceAliasError('Alias cannot be empty after normalization.', 'INVALID_ALIAS', 400);
    }

    const dictionary = preloadedDictionary !== null ? preloadedDictionary : await loadDictionary(userId);
    const canonicalSet = buildCanonicalSet(dictionary);

    if (!canonicalSet.has(cleanCanonical)) {
      throw new VoiceAliasError(
        'Selected canonical transaction name does not exist in your transaction history.',
        'CANONICAL_NAME_NOT_FOUND',
        404
      );
    }

    // No-op if spoken alias already equals the normalized canonical name
    if (normalizedAlias === normalizeText(cleanCanonical)) {
      return {
        created: false,
        updated: false,
        noop: true,
        message: 'Alias already matches the canonical transaction name.',
        alias: null
      };
    }

    const existing = await AliasModel.findOne({ userId, normalizedAlias });

    if (existing) {
      if (existing.canonicalName === cleanCanonical) {
        existing.rawAlias = cleanRaw;
        existing.confirmationCount = (existing.confirmationCount || 1) + 1;
        existing.lastConfirmedAt = new Date();
        await existing.save();
        return {
          created: false,
          updated: true,
          noop: false,
          alias: formatAliasDoc(existing, false)
        };
      }

      // Conflict! Existing alias points to a different canonical name.
      if (!replaceExisting) {
        const existingIsStale = !canonicalSet.has(existing.canonicalName);
        throw new VoiceAliasError(
          `This spoken name is already mapped to "${existing.canonicalName}". Confirm explicitly to replace it.`,
          'ALIAS_CONFLICT',
          409,
          {
            aliasId: existing.id,
            rawAlias: existing.rawAlias,
            existingCanonicalName: existing.canonicalName,
            requestedCanonicalName: cleanCanonical,
            existingIsStale
          }
        );
      }

      existing.rawAlias = cleanRaw;
      existing.canonicalName = cleanCanonical;
      existing.confirmationCount = 1;
      existing.lastConfirmedAt = new Date();
      await existing.save();
      return {
        created: false,
        updated: true,
        noop: false,
        replaced: true,
        alias: formatAliasDoc(existing, false)
      };
    }

    const created = await AliasModel.create({
      id: crypto.randomUUID(),
      userId,
      rawAlias: cleanRaw,
      normalizedAlias,
      canonicalName: cleanCanonical,
      confirmationCount: 1,
      createdAt: new Date(),
      lastConfirmedAt: new Date()
    });

    return {
      created: true,
      updated: false,
      noop: false,
      alias: formatAliasDoc(created, false)
    };
  }

  /**
   * Explicitly updates an existing alias owned by the authenticated user.
   */
  async function updateAlias(userId, aliasId, { canonicalName, rawAlias } = {}, preloadedDictionary = null) {
    if (!userId) throw new VoiceAliasError('Authenticated user required.', 'UNAUTHORIZED', 401);

    const existing = await AliasModel.findOne({ id: aliasId, userId });
    if (!existing) {
      throw new VoiceAliasError('Pronunciation alias not found.', 'ALIAS_NOT_FOUND', 404);
    }

    const dictionary = preloadedDictionary !== null ? preloadedDictionary : await loadDictionary(userId);
    const canonicalSet = buildCanonicalSet(dictionary);

    if (canonicalName !== undefined) {
      const cleanCanonical = clampName(canonicalName);
      if (!cleanCanonical || !canonicalSet.has(cleanCanonical)) {
        throw new VoiceAliasError(
          'Selected canonical transaction name does not exist in your transaction history.',
          'CANONICAL_NAME_NOT_FOUND',
          404
        );
      }
      if (existing.canonicalName !== cleanCanonical) {
        existing.canonicalName = cleanCanonical;
        existing.confirmationCount = 1;
      }
    }

    if (rawAlias !== undefined) {
      const cleanRaw = clampName(rawAlias);
      const norm = normalizeText(cleanRaw);
      if (!cleanRaw || !norm || cleanRaw.length > MAX_ALIAS_LEN) {
        throw new VoiceAliasError('A valid spoken alias (1-200 characters) is required.', 'INVALID_ALIAS', 400);
      }
      if (norm !== existing.normalizedAlias) {
        const collision = await AliasModel.findOne({ userId, normalizedAlias: norm, id: { $ne: aliasId } });
        if (collision) {
          throw new VoiceAliasError(
            `Another alias already exists for "${collision.rawAlias}".`,
            'ALIAS_CONFLICT',
            409,
            { aliasId: collision.id, existingCanonicalName: collision.canonicalName }
          );
        }
        existing.rawAlias = cleanRaw;
        existing.normalizedAlias = norm;
      }
    }

    existing.lastConfirmedAt = new Date();
    await existing.save();

    return formatAliasDoc(existing, !canonicalSet.has(existing.canonicalName));
  }

  /**
   * Deletes a pronunciation alias owned by the authenticated user.
   */
  async function deleteAlias(userId, aliasId) {
    if (!userId) throw new VoiceAliasError('Authenticated user required.', 'UNAUTHORIZED', 401);

    const deleted = await AliasModel.findOneAndDelete({ id: aliasId, userId });
    if (!deleted) {
      throw new VoiceAliasError('Pronunciation alias not found.', 'ALIAS_NOT_FOUND', 404);
    }
    return { deleted: true, id: aliasId };
  }

  return {
    listAliases,
    loadAliasMap,
    confirmAlias,
    updateAlias,
    deleteAlias
  };
}

function formatAliasDoc(doc, isStale) {
  return {
    id: doc.id,
    rawAlias: doc.rawAlias,
    normalizedAlias: doc.normalizedAlias,
    canonicalName: doc.canonicalName,
    confirmationCount: doc.confirmationCount || 1,
    createdAt: doc.createdAt,
    lastConfirmedAt: doc.lastConfirmedAt,
    isStale: Boolean(isStale)
  };
}

const defaultAliasService = createVoiceAliasService();

module.exports = {
  VoiceAliasError,
  createVoiceAliasService,
  defaultAliasService
};
