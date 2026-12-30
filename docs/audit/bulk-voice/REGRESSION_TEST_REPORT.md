# Cashly Bulk Voice Entry — Regression Test Report

**Date:** 2026-12-30  
**Runtime:** Node.js `v22.18.0`, Windows PowerShell 5.1, MongoDB `8.3.4` disposable replica set (for ACID suites).

## 1. Automated Verification Summary

| Suite | Type | Result |
|-------|------|--------|
| `npm --prefix backend test` | 16 suites (Phases 2, 3, 5, 7, 8 incl. 2 real disposable replica-set suites) | **59 / 59 passed**, 0 failed (`23.28s`) |
| `node --test frontend/src/tests/phase4VoiceRecording.test.js frontend/src/tests/phase6BulkReview.test.js` | 4 suites (recording lifecycle, codec selection, validation, paise summary, UI safety) | **17 / 17 passed**, 0 failed |
| `scratch/test_voice_entry_pipeline.js` | Legacy single-entry Tamil/English parser regression | **Passed** (exit `0`) |
| `scratch/test_voice_apk_investigation.js` | Legacy APK voice phrase regression | **Passed** (exit `0`) |
| `npm --prefix frontend run build` | Production Vite 5.4.21 bundle | **Passed** (`36.29s`, exit `0`; chunk-size warning pre-existing) |
| Dist secret scan (`GEMINI_API_KEY`, `AIzaSy`, `mongodb+srv://`, static JWT secret) | Static security check | **CLEAN (0 matches)** |

## 2. Measured Performance Numbers

| Measurement | Actual Observed Value |
|-------------|-----------------------|
| Full backend test suite (incl. 2 replica-set spawns + subprocess env checks) | `23.28 s` |
| 550-name dictionary matching (4 mixed Tamil/English/Tanglish queries) | `282.3 ms` |
| Real replica-set 1/10/25/50 mixed atomic batch commits + `pre('save')` verification | `~617 ms` (total for all 4 batches = 86 docs) |
| Real replica-set bulk-vs-single concurrent lock race test | `289.5 ms` |
| Real replica-set generation+lease recalculation race test | `260.7 ms` |
| Real replica-set restart status lookup on fresh connection | `401.8 ms` |
| Frontend production Vite build | `36.29 s` |
| Gemini live latency & physical Android 5-min recording memory | *Not re-measured in Phase 8 (manual / paid-tier testing pending).* |

## 3. Existing Feature Verification Classification

| Feature | Verification Status |
|---------|---------------------|
| Manual income / expense creation | **Code audited + lock-hardened** (unchanged API contract; replica-set lock verified). Manual UI QA pending. |
| Single-transaction voice entry | **Automated regression scripts passed** (`AddExpenseScreen`, `AddIncomeScreen`, `SimplePassbookView` keep `mode="single"`). |
| Built-in calculator, dashboard, reports, PDF, backup/restore, auth, subscriptions, theme | **Untouched by diff** (`git diff` confirms zero modifications to those screens/routes). Full manual QA checklist pending. |
| Bank accounts, cash withdrawals, edits, deletes | **Code audited + shared lock integrated** (Phase 8). |
| Daily closing & reconciliation | **Automated replica-set tests passed** (parity + generation/lease race). |
| Tamil/English language switching | **Automated key coverage verified** for all 25 warning codes + Phase 7/8 save/privacy strings. |
| Android hardware back button & keyboard | **Unit/static verified**; physical device QA pending. |
