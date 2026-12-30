# Cashly Bulk Voice Entry — Security Audit

**Date:** 2026-12-30  
**Scope:** Backend API, authentication, credentials, CORS, audio validation, provider context, and npm dependency audits.

## 1. Credential & Authentication Findings

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| SEC-01 | CRITICAL | Hardcoded MongoDB Atlas URI with embedded credentials in `backend/db_mongo.js` (also present in 1 prior Git commit). | **Removed from source.** Production now fails fast when `MONGODB_URI` is missing. **Manual action required:** rotate Atlas database password (history still contains prior commit). |
| SEC-02 | CRITICAL | Hardcoded fallback `JWT_SECRET` in `backend/middleware/auth.js` (`JWT_SECRET` appears across 3 commits). | **Removed from source.** Production fails fast if missing or `< 32` chars; dev/test generates ephemeral random secret. **Manual action required:** rotate production `JWT_SECRET` (invalidates existing tokens). |
| SEC-03 | HIGH | Wildcard CORS (`cors()` + `Access-Control-Allow-Origin: *`) and missing `Idempotency-Key` in manual allowed headers (`backend/server.js`). | **Fixed.** Replaced with strict origin allowlist (`ALLOWED_ORIGINS` + Capacitor origins + dev localhost when non-production) and explicit `Idempotency-Key` header. |
| SEC-04 | MEDIUM | Unescaped `search` regex and unvalidated `month` regex in `GET /api/transactions`. | **Fixed.** Added `escapeRegex()` (100-char cap) and strict `/^\d{4}-\d{2}$/` month check. |
| SEC-05 | MEDIUM | Internal `bankAccount.id` UUIDs sent to Gemini in system instruction (`voiceExtractionService.js`). | **Fixed.** Replaced with opaque temporary labels (`acct_1`, `acct_2`, ...) mapped back server-side. |
| SEC-06 | LOW/INFO | `backend/.env` tracking check. | **Verified clean:** `git log --all --name-only -- "*.env*"` returned `NONE`. |
| SEC-07 | LOW/INFO | Frontend `dist/` and Android asset secret scan (`GEMINI_API_KEY`, `AIzaSy`, `mongodb+srv://`, static JWT secret). | **Verified clean:** 0 matches in `frontend/dist/assets/*.js`. |

> **Important:** Removing credentials from working-tree files does **not** revoke credentials exposed in Git history. No destructive Git history rewrite or live production credential rotation was performed.

## 2. Audio Upload Security

- Strict MIME allowlist, magic-byte sniffing, MIME/container cross-check, `12 MB` max size, `100 B` min size, `300s` max duration, `multer` memory limit (`1` file, `5` fields), per-user rate limit (`10/min`), global (`4`) and per-user (`1`) concurrency caps.
- **Phase 8 upgrade:** Added pure-JS, strictly bounded container duration parsers in `backend/utils/audioValidation.js` for **WebM/EBML**, **MP4/M4A (`mvhd` v0/v1)**, **OGG/Opus (`OpusHead` + last `OggS` granule)**, and **FLAC (`STREAMINFO`)**, alongside existing **WAV**. Forged client `durationSeconds` is rejected when container duration exceeds `300s`.
- Remaining gap: `MP3`, `AAC`, and `AIFF` rely on magic-byte + size + declared duration (no full frame-walk parser).
- Frontend now hard-checks assembled `Blob.size <= 12 MB` before upload.

## 3. API Endpoint Security Checks

- `POST /api/voice/extract-bulk`, `GET/POST/PUT/DELETE /api/voice/aliases*`, `POST /api/transactions/bulk`, `GET /api/transactions/bulk-status/:idempotencyKey`, and `POST /api/transactions/bulk/retry-recalculation` all require JWT `authenticateToken` and derive `userId` exclusively from `req.user.userId`.
- Express JSON body limit added: `express.json({ limit: '2mb' })`.
- Prompt injection mitigation: historical vocabulary labels are stripped of control/bidi characters, quotes, angle/curly/square brackets, clamped to `80` chars, capped at `120` entries, and explicitly marked untrusted data.

## 4. Dependency Security Audits (No `--force` upgrades run)

### Backend (`npm --prefix backend audit`: 7 total — 3 critical, 1 high, 3 moderate)

| Package | Severity | Direct? | Reachable in Cashly? | Compatible Fix |
|---------|----------|---------|----------------------|----------------|
| `mongoose` (`8.2.0`) | critical | Yes | Partially (app uses explicit user-scoped fields and schema validation; does not pass user-controlled `sanitizeFilter`/`__t`/virtuals/raw options). | Compatible upgrade to patched `8.x` recommended in separate PR with regression tests. |
| `mongodb` (driver) | critical | No (via `mongoose`) | Low–Moderate (SRV validation, timeout reply leak, OIDC bypass; Cashly does not use OIDC). | Resolved alongside `mongoose` upgrade. |
| `proxy-addr` | critical | No (via `express`) | Low (only relevant if `trust proxy` configured with IPv4-mapped IPv6 subnets). | Compatible patch via Express `4.x` update. |
| `body-parser` | high | No (via `express`) | Low–Moderate (compressed body trailing-bytes DoS). | Compatible patch via Express `4.x` update. |
| `qs` | moderate | No (via `express`) | Low (bracket comma / `isBuffer` / stringify edge cases). | Compatible patch via Express `4.x` update. |
| `ip-address` | moderate | No | Very low / indirect. | Compatible patch update. |
| `semver` | moderate | No | Low (range-parsing ReDoS, typically build/dev). | Compatible patch update. |

### Frontend (`npm --prefix frontend audit`: 14 total — 3 critical, 4 high, 7 moderate)

Direct flagged packages: `@capacitor/android` (critical, `fix: true`), `@capacitor/cli` (moderate, `fix: true`), `vite` (critical, requires major `vite@8.4.6` — deferred to avoid breaking build). Remaining 11 are transitive (`brace-expansion`, `cross-spawn`, `dompurify`, `esbuild`, `glob`, `minimatch`, `semver`, `source-map-js`, `tar`, `uuid`, `xcode`), predominantly build-tool or PDF-export transitive deps. Apply targeted compatible upgrades in a dedicated maintenance PR.
