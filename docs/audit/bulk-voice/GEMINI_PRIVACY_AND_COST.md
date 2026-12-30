# Cashly Bulk Voice Entry — Gemini Privacy & Cost Assessment

**Date:** 2026-12-30  
**Configured Model:** `gemini-3.5-flash-lite` (env-configurable via `GEMINI_MODEL`; zero silent fallback to alternate/paid models).  
**SDK:** `@google/genai@3.12.0` (Interactions API, `store: false`, `thinking_level: "minimal"`, `max_output_tokens: 16384`).

## 1. Data Sent to Gemini & Minimization

| Field | Sent? | Why Necessary | Minimization |
|-------|-------|---------------|--------------|
| Recorded audio (base64) | Yes | Core speech-to-transaction extraction. | Max 300s / 12 MB compressed speech (~1.2 MB at 32 kbps). Not persisted server-side. |
| Reference local date (`YYYY-MM-DD`) | Yes | Resolve relative phrases ("today", "yesterday"). | Date only. |
| Language hint (`auto`, `ta-IN`, `en-IN`) | Yes | Improve Tamil/Tanglish recognition accuracy. | Enum only. |
| Category list | Yes | Suggest valid Cashly categories. | Static strings (max 40). |
| Bank account labels | Yes | Disambiguate spoken bank names ("SBI", "IOB"). | **Phase 8:** internal DB UUIDs replaced with opaque temporary IDs (`acct_1`, `acct_2`, ...). No balances or account numbers sent. |
| Historical name vocabulary | Yes | Recognize recurring Tamil/English party names. | Bounded max `120` sanitized labels (max 80 chars each). **No historical amounts, balances, dates, or full records sent.** |
| User ID / email / JWT / DB IDs | **No** | Never required by model. | Excluded completely. |

## 2. Retention, Training Terms & Privacy Gate

- `store: false` disables Interactions API conversation history storage (1 day free / 55 days paid).
- **CRITICAL:** On the **free tier**, Google's terms permit using submitted content to improve/train models and allow human review (outside EEA/UK/CH). `store: false` does **NOT** opt out of free-tier training or human review.
- **Privacy Disclosure Added (Phase 8):** `BulkVoiceRecorderView` now displays an EN/TA privacy notice on the recording screen before the user presses Start, explaining what leaves the device and advising against real personal/financial recordings on free-tier API access.
- **Approval Gate:** Do **NOT** process real personal financial recordings or real third-party transaction names until paid-tier billing is explicitly enabled on the Google AI project and confirmed by the owner.

## 3. Estimated API Usage (Single Regular User)

Assumptions for planning (not live billing invoices — verify against current Google AI Studio pricing before enabling paid billing):
- 1 regular user records 1–2 notebook sessions per day (~2–3 minutes/session, ~30–60 sessions/month).
- At 32 kbps speech, 1 session ≈ 0.5–1.2 MB audio + bounded prompt (~400–800 input tokens for instructions/vocabulary) + ~1,000–3,000 JSON output tokens (`gemini-3.5-flash-lite` with `thinking_level: "minimal"`).
- `POST /api/voice/extract-bulk` makes **one** Gemini API call per uploaded recording (no retry loops, no model fallback).
- Controls already in place: per-user rate limit (`10/min`), concurrency caps (`4` global / `1` per user), `45s` timeout, `300s` / `12 MB` caps.

## 4. Spending Controls & Approval Steps Before Real Data

1. Confirm current `gemini-3.5-flash-lite` paid-tier pricing & zero-training data terms in official Google documentation.
2. Manually link billing and set a hard monthly budget alert/cap in Google Cloud / AI Studio (never done automatically by this codebase).
3. Keep `GEMINI_API_KEY` exclusively in `backend/.env` (local) and Render environment variables (production).
4. Document user consent/privacy notice update in app release notes before enabling real financial audio.
