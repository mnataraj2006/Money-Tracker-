# Cashly Bulk Voice Entry — Financial Integrity Audit

**Date:** 2026-12-30  
**Topology Verified:** Local default `127.0.0.1:27017` is MongoDB `8.3.4` standalone (correctly fails `POST /api/transactions/bulk` with `503 TRANSACTIONS_UNSUPPORTED`). Real ACID tests ran against isolated disposable MongoDB `8.3.4` replica sets in `os.tmpdir()`.

## 1. Concurrency Safeguard (Bulk-vs-Bulk, Bulk-vs-Single, Single-vs-Single)

- **Shared lock:** `backend/services/bankAccountLockService.js` serializes ALL writers touching bank balances on `BankAccount.__bulkLockVersion` (`select: false`) in **sorted account ID order** to avoid deadlocks.
- **Covered writers (updated in Phase 8):**
  - `POST /api/transactions/bulk` (requires ACID transactions; never falls back)
  - `POST /api/transactions` (manual income/expense/cash withdrawal)
  - `PUT /api/transactions/:id` (locks both old and new bank accounts on reassignment; checks integer-paise balance delta)
  - `DELETE /api/transactions/:id` (locks affected bank account before deleting)
  - `POST /api/bank-accounts/withdraw`
  - `PUT /api/bank-accounts/:id` (opening balance updates)
- **Backwards compatibility:** On standalone dev MongoDB (where transactions do not exist), single-entry routes keep working normally; on Atlas / replica sets, every bank-affecting write executes atomically inside `session.withTransaction(...)`.
- **Verified race test:** Concurrent `4000` bulk withdrawal + `4000` single withdrawal against `5000` balance on real replica set → strictly **1 committed, 1 rejected (`Insufficient bank balance`)**.

## 2. Daily Closing Recalculation Concurrency & Recovery

- **Defect found in Phase 8 audit:** Phase 7's conditional delete `{ userId, earliestDate: { $gte: targetDate } }` could accidentally delete a concurrent batch's pending marker for the **same or later date** while pass 1 was running.
- **Fix applied:** Added monotonic `generation` counter (`$inc: { generation: 1 }`) and expiring exclusive lease (`processingToken`, `processingUntil` = 30s) on `PendingRecalculation`:
  - Workers claim an exclusive lease before recalculating.
  - Conditional delete matches `{ userId, generation: targetGeneration, processingToken: token }`.
  - If a concurrent batch bumps `generation` during pass 1, deletion returns `0`, the worker releases its lease and retries (bounded 3 passes), ensuring zero lost recalculations.
  - Crashed workers release automatically once the 30s lease expires.
- **Accounting parity:** `recalculateClosingsStrict` matches `CashCalculationService` (`openingCash + cashIncome - cashExpense + cashWithdrawal`, `physicalCash` precedence `CashCount` → closed `physicalCash` → `expectedClosingCash`, `TALLIED`/`SHORT`/`EXTRA`) using safe integer paise.
- **Verified race test:** Real replica-set test injected a concurrent `generation` bump on a later date (`2026-12-25`) while pass 1 ran on `2026-12-20` → pass 2 executed automatically and zero markers were lost.

## 3. Idempotency & App-Termination Recovery

- Durable `BulkSaveIdempotency` collection with unique `{ userId: 1, idempotencyKey: 1 }` index and canonical SHA-256 payload fingerprint ignoring untrusted client metadata.
- **Phase 8 enhancement:** While a bulk save is in-flight or uncertain, `BulkVoiceRecorderView` stores **minimal user-scoped operation metadata only** (`cashly_pending_bulk_save_<userId>`: `{ userId, idempotencyKey, count, earliestDate, createdAt }`) — **never** raw audio, transcripts, or financial drafts.
- Reopening the modal checks `GET /api/transactions/bulk-status/:idempotencyKey` and displays a recovery banner. Metadata is cleared on commit confirmation, confirmed non-commit, logout, or account switch.
- Verified durability across a brand-new Mongoose connection (simulated process restart).

## 4. Precision & Overflow Guards

- All validation and totals use safe integer paise (`toPaise` / `fromPaise`).
- Maximum 2 decimal places enforced.
- Maximum batch size: `50` transactions (never silently truncated).
- Aggregate safety cap: `MAX_AGGREGATE_PAISE = 100_000_000_000` paise (**₹100 crore** / `1,000,000,000` INR per batch — matches code comments and implementation).
- `CASH_WITHDRAWAL` remains a bank-to-cash transfer, excluded from income/expense totals.
- Mongoose `pre('save')` preserved via sequential `doc.save({ session })` (never `insertMany`).
