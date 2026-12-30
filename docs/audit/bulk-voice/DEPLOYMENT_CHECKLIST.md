# Cashly Bulk Voice Entry — Deployment Checklist (Render + MongoDB Atlas)

**Status:** Do **NOT** deploy until all mandatory gates below are checked off.

## 1. Credential Rotation (Mandatory — Pre-Existing Git History Exposure)

- [ ] Rotate MongoDB Atlas database user password (old URI exists in 1 prior Git commit even though removed from working tree).
- [ ] Update `MONGODB_URI` in Render environment variables and local `backend/.env`.
- [ ] Generate a new `JWT_SECRET` (`>= 32` random bytes, e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`) and set in Render. Note: rotating invalidates existing user sessions cleanly (users sign in again).
- [ ] Decide separately whether to rewrite Git history (`git filter-repo`) with team coordination (NOT performed in Phase 8).

## 2. Render Configuration Verification

- [ ] Confirm Render clones the **full monorepo** (not `rootDir: backend` isolated without sibling `frontend/`), because `backend/utils/financialExtractionUtils.js` uses:
  - `require('../../frontend/src/utils/tamilNumberParser.js')`
  - `require('../../frontend/src/utils/transcriptNormalizer.js')`
  *(If Render isolates `backend/`, extract those two files into a shared folder before deploying.)*
- [ ] Confirm Render runtime uses **Node.js `>= 22.x`** (tested on `v22.18.0`; native `require(esm)` required).
- [ ] Configure Render environment variables:
  - `NODE_ENV=production`
  - `MONGODB_URI=<rotated Atlas replica-set SRV URI>`
  - `JWT_SECRET=<new >=32-char secret>`
  - `ALLOWED_ORIGINS=<exact web frontend origin(s), comma-separated>`
  - `GEMINI_API_KEY=<project key>`
  - `GEMINI_MODEL=gemini-3.5-flash-lite`
  - `GEMINI_THINKING_LEVEL=minimal`
  - `GEMINI_TIMEOUT_MS=45000`
  - `VOICE_MAX_AUDIO_BYTES=12582912`
  - `VOICE_MAX_DURATION_SECONDS=300`
  - `VOICE_MAX_BATCH_SIZE=50`
  - `VOICE_RATE_LIMIT_MAX=10`
  - `VOICE_RATE_LIMIT_WINDOW_MS=60000`
  - `VOICE_MAX_CONCURRENT_REQUESTS=4`
  - `VOICE_MAX_CONCURRENT_PER_USER=1`

## 3. MongoDB Atlas Verification

- [ ] Confirm deployed cluster is a replica set supporting multi-document transactions (`hello.setName` non-null).
- [ ] Confirm Mongoose startup creates and verifies required indexes (no destructive migration):
  - `VoiceNameAlias`: unique `{ userId: 1, normalizedAlias: 1 }`, `{ userId: 1, canonicalName: 1 }`
  - `BulkSaveIdempotency`: unique `{ userId: 1, idempotencyKey: 1 }`
  - `PendingRecalculation`: unique `{ userId: 1 }`
- [ ] Smoke-test `GET /api/health`, `POST /api/transactions/bulk` (verify `201`, replay `200`, conflict `409`), and CORS preflight including `Idempotency-Key`.

## 4. Gemini Billing & Privacy Gate

- [ ] Review official Google AI pricing and paid-tier zero-training terms for `gemini-3.5-flash-lite`.
- [ ] Enable paid billing and monthly spend alerts/caps before allowing real financial audio.

## 5. Dependency Patching (Follow-Up Maintenance PR)

- [ ] Plan compatible minor/patch updates for backend `mongoose` (`8.x`), `express` (`4.x` transitive `body-parser`, `proxy-addr`, `qs`), `ip-address`, `semver`.
- [ ] Plan compatible frontend updates for `@capacitor/android`, `@capacitor/cli`, and evaluate `vite` major upgrade separately.
