# Cashly Bulk Voice Entry — Android Build & Physical Device Test Checklist

**Date:** 2026-12-30  
**Build Status:** Debug test APK built successfully (`BUILD SUCCESSFUL in 3m 13s`, exit `0`, OpenJDK `25.0.2` via Android Studio JBR, Gradle `8.14.3`).  
**Debug Test APK Path:** `c:\Users\DELL\Desktop\Money Tracker\frontend\android\app\build\outputs\apk\debug\Cashly.apk` (`6,324,426` bytes, built `2026-12-30`)  
**Production Release APK:** Untouched (`frontend/android/app/build/outputs/apk/release/Cashly.apk`, `5,060,716` bytes, `2026-12-01`)  
**Android Asset Secret Scan:** CLEAN (`0` matches in `android/app/src/main/assets/public/assets/*.js`)  
**Physical Device Status:** **NOT CONNECTED** (`adb devices` returned empty list). All items below are **PENDING manual verification on physical Android hardware**.

> Note: `AndroidManifest.xml` already declares `INTERNET`, `RECORD_AUDIO`, and `MODIFY_AUDIO_SETTINGS`. `android:usesCleartextTraffic="true"` is currently present (review for production hardening if local HTTP is not needed).

## Manual Physical Device Verification Checklist

- [ ] Install debug test APK via `adb install -r "frontend\android\app\build\outputs\apk\debug\Cashly.apk"` (use a test account & fictional data only).
- [ ] Verify runtime microphone permission prompt (allow, deny, re-allow from Settings).
- [ ] Confirm `MediaRecorder` selects a supported codec accepted by `backend/utils/audioValidation.js` (`audio/webm;codecs=opus` or `audio/mp4`).
- [ ] Verify continuous recording up to `5:00` (`300s`) without crashing or exceeding `12 MB`.
- [ ] Stay silent for `10–20` seconds while reading notes; confirm recording does **not** auto-stop.
- [ ] Test Pause and Resume; verify paused time is excluded from the timer.
- [ ] Trigger an incoming phone call during recording; verify audio captured so far is preserved.
- [ ] Background the app and reopen; confirm recording paused cleanly.
- [ ] Lock and unlock screen during recording.
- [ ] Test Android hardware Back button: closes nested dialog → collapses editor → shows discard confirmation.
- [ ] Toggle Airplane mode during upload; verify retry succeeds using retained audio (no re-recording).
- [ ] Review 25–50 drafts: check scrolling smoothness, keyboard behavior, `TransactionNameAutocomplete` dropdown layering, and Tamil text readability.
- [ ] Confirm name suggestion, explicit alias opt-in checkbox, batch defaults (unresolved-only + overwrite confirmation), and `Confirm & Save All`.
- [ ] Verify dashboard/history/bank/cash balances refresh immediately after save.
- [ ] Force-kill app during an uncertain save (`saving` state); reopen Bulk Voice Entry and verify recovery banner queries `GET /api/transactions/bulk-status/:idempotencyKey` without duplicating records.
- [ ] Confirm existing single-entry Voice Entry in `AddExpenseScreen`, `AddIncomeScreen`, and `SimplePassbookView` still works unchanged.
