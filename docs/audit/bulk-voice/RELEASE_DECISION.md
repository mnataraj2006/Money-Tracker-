# Cashly Adaptive Bulk Voice Entry — Final Release Decision

**Date:** 2026-12-30  
**Release Status:** **AMBER**

> **Rationale:** All automated unit, security-hardening, financial-integrity, and real disposable MongoDB 8.3.4 replica-set ACID tests pass (`59/59` backend, `17/17` frontend, both legacy voice regression scripts, Vite production build, clean secret scans, and fresh Android debug APK build). No known critical code defects remain in the working tree. However, **GREEN** cannot be declared until the mandatory operational, privacy, credential-rotation, deployment, and manual device/language verification gates below are completed.

## Passed Automated & Local Gates

- Removed hardcoded MongoDB Atlas URI and static `JWT_SECRET` fallbacks from source; production fails fast when absent.
- Replaced wildcard CORS with allowlist + explicit `Idempotency-Key` header + `2 MB` JSON body limit.
- Added shared `BankAccount.__bulkLockVersion` transactional lock across bulk AND single-entry bank balance writers (`POST/PUT/DELETE /api/transactions`, `POST /api/bank-accounts/withdraw`, `PUT /api/bank-accounts/:id`).
- Hardened `PendingRecalculation` with monotonic `generation` + expiring 30s lease token (`processingToken`, `processingUntil`).
- Added pure-JS bounded container duration parsers (`WebM`, `MP4/M4A`, `OGG/Opus`, `FLAC`, `WAV`) rejecting spoofed `>300s` recordings.
- Replaced internal bank account UUIDs sent to Gemini with opaque temporary aliases (`acct_1`, `acct_2`, ...).
- Added minimal user-scoped pending-save recovery metadata for app termination/refresh (no audio, transcripts, or drafts stored).
- Added EN/TA Gemini privacy disclosure prior to recording.
- `59/59` backend tests (incl. real replica-set concurrency, rollback, generation race, and restart simulation) + `17/17` frontend tests + legacy scripts + Vite build + secret scans + debug APK build all passed.

## Mandatory Gates Blocking GREEN (Must Complete Before Production Release)

1. **Credential Rotation (SEC-01, SEC-02):** Rotate MongoDB Atlas password (prior commit contains old URI) and production `JWT_SECRET` (invalidates existing tokens cleanly).
2. **Gemini Privacy & Billing Approval:** Enable paid-tier billing + spending alerts on the Google AI project before sending real financial audio or real transaction names (`store: false` does not prevent free-tier training/review).
3. **Physical Android Device Testing:** No device was attached; run [ANDROID_TEST_CHECKLIST.md](./ANDROID_TEST_CHECKLIST.md) on the newly built debug APK.
4. **Native Tamil Human-Spoken Audio QA:** Run the 35-item fictional Tamil/Tanglish script in [TAMIL_ACCURACY_REPORT.md](./TAMIL_ACCURACY_REPORT.md) with real human speech.
5. **Render + MongoDB Atlas Verification:** Confirm Render uses full monorepo checkout (Node `>= 22`), set required env vars (`NODE_ENV`, `MONGODB_URI`, `JWT_SECRET`, `ALLOWED_ORIGINS`, `GEMINI_API_KEY`), confirm Atlas replica-set topology and indexes.
6. **Dependency Advisories:** Schedule compatible patch upgrades for the 7 backend (`mongoose` `8.x`, `express` `4.x` transitives, `ip-address`, `semver`) and 14 frontend npm audit advisories (do not run `--force`).
7. **Compressed MP3/AAC/AIFF Duration:** Note container duration parsing currently verifies `WAV`, `WebM`, `MP4/M4A`, `OGG/Opus`, and `FLAC`; `MP3`/`AAC`/`AIFF` still rely on magic-byte + size + client duration.
