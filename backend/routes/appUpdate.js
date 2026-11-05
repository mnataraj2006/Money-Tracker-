const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');

// Lightweight AppUpdate Schema - Negligible DB storage (only 1 metadata record needed)
const appUpdateSchema = new mongoose.Schema({
  latestVersion: { type: String, required: true },
  versionCode: { type: Number, required: true, index: true },
  apkUrl: { type: String, required: true },
  sha256: { type: String, required: true },
  releaseNotes: [{ type: String }],
  forceUpdate: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

const AppUpdate = mongoose.models.AppUpdate || mongoose.model('AppUpdate', appUpdateSchema, 'appUpdates');

// Default fallback metadata if DB is empty or offline
const getDefaultMetadata = () => ({
  latestVersion: process.env.LATEST_APP_VERSION || '1.0.4',
  versionCode: parseInt(process.env.LATEST_APP_VERSION_CODE, 10) || 104,
  apkUrl: process.env.LATEST_APK_URL || '',
  sha256: process.env.LATEST_APK_SHA256 || '',
  releaseNotes: [
    'Cashly system update',
    'Performance and stability improvements'
  ],
  forceUpdate: false
});

/**
 * GET /api/app-update
 * Public version-check endpoint called by Cashly on startup.
 * Returns only metadata. NEVER returns APK binaries.
 */
router.get('/', async (req, res) => {
  try {
    // Look up the highest versionCode recorded in DB
    const update = await AppUpdate.findOne().sort({ versionCode: -1 }).lean();

    if (update) {
      return res.json({
        latestVersion: update.latestVersion,
        versionCode: update.versionCode,
        apkUrl: update.apkUrl,
        sha256: update.sha256,
        releaseNotes: Array.isArray(update.releaseNotes) ? update.releaseNotes : [],
        forceUpdate: !!update.forceUpdate
      });
    }
  } catch (err) {
    console.warn('[CashlyUpdate Backend] Failed to query MongoDB for update metadata:', err.message);
  }

  // Graceful fallback: return default metadata
  return res.json(getDefaultMetadata());
});

/**
 * POST /api/app-update
 * Allows publishing/updating the latest release metadata in MongoDB.
 * Replaces or upserts the metadata without bloating the database.
 */
router.post('/', async (req, res) => {
  try {
    const { latestVersion, versionCode, apkUrl, sha256, releaseNotes, forceUpdate, adminSecret } = req.body;

    // Optional admin security check if ADMIN_SECRET env is set
    if (process.env.ADMIN_SECRET && adminSecret !== process.env.ADMIN_SECRET) {
      return res.status(401).json({ error: 'Unauthorized: Invalid admin secret' });
    }

    if (!latestVersion || !versionCode || !apkUrl || !sha256) {
      return res.status(400).json({
        error: 'Missing required fields: latestVersion, versionCode, apkUrl, and sha256 are required'
      });
    }

    const numVersionCode = parseInt(versionCode, 10);
    if (isNaN(numVersionCode)) {
      return res.status(400).json({ error: 'versionCode must be a valid integer' });
    }

    // Keep collection clean: upsert based on versionCode or update existing latest
    const updateDoc = await AppUpdate.findOneAndUpdate(
      { versionCode: numVersionCode },
      {
        latestVersion: String(latestVersion).trim(),
        versionCode: numVersionCode,
        apkUrl: String(apkUrl).trim(),
        sha256: String(sha256).trim().toLowerCase(),
        releaseNotes: Array.isArray(releaseNotes) ? releaseNotes : [String(releaseNotes)],
        forceUpdate: !!forceUpdate,
        updatedAt: new Date()
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    // Ensure we keep only the latest release metadata documents (max 3) so storage stays near zero
    const count = await AppUpdate.countDocuments();
    if (count > 3) {
      const oldest = await AppUpdate.find().sort({ versionCode: 1 }).limit(count - 3);
      const idsToDelete = oldest.map(d => d._id);
      await AppUpdate.deleteMany({ _id: { $in: idsToDelete } });
    }

    console.log(`[CashlyUpdate Backend] Updated release metadata: v${updateDoc.latestVersion} (${updateDoc.versionCode})`);
    return res.json({ success: true, update: updateDoc });
  } catch (err) {
    console.error('[CashlyUpdate Backend] Error saving update metadata:', err);
    return res.status(500).json({ error: 'Failed to save update metadata: ' + err.message });
  }
});

module.exports = router;

