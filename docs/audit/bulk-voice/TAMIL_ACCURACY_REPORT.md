# Cashly Bulk Voice Entry — Native Tamil & Tanglish Speech Accuracy Report

**Date:** 2026-12-30  
**Status:** **Manual native Tamil human-speech test PENDING.** Do **not** treat synthetic English TTS or mocked fixtures as proof of native Tamil speech accuracy.

## 1. Automated & Synthetic Results Verified So Far

- **Phase 5 deterministic number/arithmetic/correction suite:** Passed inside `npm --prefix backend test` (`59/59` total backend tests). Covers `ஐநூறு`, `ஆயிரத்து ஐநூறு`, `பத்தாயிரம்`, `இருபத்தி ஐந்தாயிரம்`, `ஒன்றரை லட்சம்`, `one lakh twenty-five thousand`, `twenty-five K`, `rendu aayiram`, `anju nooru`, `pathu aayiram`, deterministic integer-paise arithmetic, corrections, repeated names, bare salary ambiguity, and `>50` batch handling.
- **Phase 5 live Gemini smoke test (`gemini-3.5-flash-lite`, fictional synthesized English/Tanglish audio):** `7/7` accuracy on repeated names, 3-term addition (`6500`), correction (`500 → 700`), `varavu`, paid salary, and bare salary (`type: null`). Windows `System.Speech` lacks a native Tamil voice, so native Tamil script live audio was **not** tested.
- **Phase 8 large-dictionary benchmark (550 fictional names):** `282.3 ms` for 4 mixed Tamil/English/Tanglish queries; `ரவி சம்பளம்` surfaced `Ravi Salary` without forcing conflicting historical type; `Senthilkumar` → `Senthil Kumar`; `Sri Murugan Traders 1` matched `EXACT` without merging with `Sri Murugan Traders 2`.

## 2. Prepared Fictional Human-Spoken Test Script (35 Transactions)

Read aloud naturally in Tamil / Tanglish / English with natural 2–5 second pauses, turning pages, and mild household background noise. Use **only** fictional data (never real account/customer records):

| # | Spoken Prompt (Fictional) | Expected Type | Expected Amount (INR) | Expected Name / Behavior |
|---|---------------------------|---------------|-----------------------|--------------------------|
| 1 | Nitro salary paid fifteen thousand cash today | EXPENSE | 15000 | Nitro (match canonical) |
| 2 | Aero salary paid twelve thousand UPI | EXPENSE | 12000 | Aero (UPI needs bank) |
| 3 | ரவி சம்பளம் பத்தாயிரம் | *unresolved* | 10000 | Ravi Salary (ambiguous type!) |
| 4 | கணேஷ் ஐநூறு ரூபாய் செலவு கேஷ் | EXPENSE | 500 | Ganesh (suggestion) |
| 5 | Kumar இருபத்தி ஐந்தாயிரம் வரவு | INCOME | 25000 | Kumar |
| 6 | Petrol எண்ணூறு ரூபாய் selavu UPI | EXPENSE | 800 | Petrol |
| 7 | Ravi 500 selavu cash | EXPENSE | 500 | Ravi (keep separate #1) |
| 8 | Ravi 750 selavu cash | EXPENSE | 750 | Ravi (keep separate #2) |
| 9 | Ravi 1200 selavu cash | EXPENSE | 1200 | Ravi (keep separate #3) |
| 10 | Senthilkumar ஆயிரத்து ஐநூறு selavu | EXPENSE | 1500 | Senthil Kumar (suggestion) |
| 11 | Murugan Traders 1 four hundred selavu | EXPENSE | 400 | Must NOT merge with #2 |
| 12 | Murugan Traders 2 six hundred selavu | EXPENSE | 600 | Must NOT merge with #1 |
| 13 | Ganesh 500 plus 750 selavu cash | EXPENSE | 1250 | Arithmetic verified |
| 14 | Nitro 2000 plus 3000 plus 1500 selavu | EXPENSE | 6500 | Arithmetic verified |
| 15 | Kumar 1000 minus 200 varavu cash | INCOME | 800 | Arithmetic verified |
| 16 | Ravi 500, sorry 700 selavu cash | EXPENSE | 700 | Correction (1 row) |
| 17 | Nitro ten thousand, no twelve thousand paid | EXPENSE | 12000 | Correction (1 row) |
| 18 | Ganesh ஐநூறு, இல்லை எழுநூறு செலவு | EXPENSE | 700 | Tamil correction (1 row) |
| 19 | Rent ஒன்றரை லட்சம் paid bank | EXPENSE | 150000 | Lakh fraction |
| 20 | One lakh twenty-five thousand varavu | INCOME | 125000 | Compound English lakh |
| 21 | Twenty-five K paid supplier cash | EXPENSE | 25000 | K suffix |
| 22 | Rendu aayiram tea selavu | EXPENSE | 2000 | Tanglish |
| 23 | Anju nooru groceries cash | EXPENSE | 500 | Tanglish |
| 24 | Pathu aayiram advance varavu | INCOME | 10000 | Tanglish |
| 25 | ATM withdrawal five thousand SBI | CASH_WITHDRAWAL | 5000 | Bank-to-cash transfer |
| 26 | Electricity bill 1450 UPI | EXPENSE | 1450 | Category: Bills |
| 27 | Milk 65 cash yesterday selavu | EXPENSE | 65 | Relative date |
| 28 | Medical tablet 320.50 cash | EXPENSE | 320.5 | Decimal precision |
| 29 | Paid Ravi salary 10000 cash | EXPENSE | 10000 | Explicit paid |
| 30 | Received salary 10000 bank | INCOME | 10000 | Explicit received |
| 31 | Auto fare 180 cash selavu | EXPENSE | 180 | Category: Transport |
| 32 | Peanut candy 450 varavu cash | INCOME | 450 | Category: Peanut Candy |
| 33 | Unknown new shop 300 cash selavu | EXPENSE | 300 | NEW_NAME confirm |
| 34 | Vegetables (no amount spoken) selavu | EXPENSE | *null* | Flag missing amount |
| 35 | Diesel 900 UPI (no bank mentioned) | EXPENSE | 900 | Flag missing bank |

## 3. Metrics to Record During Manual Run

Record separately (never combine into one blended percentage):
- Extraction completeness (`extracted / 35`)
- Amount accuracy (`exact amount matches / 34 with amounts`)
- Name recognition accuracy
- Canonical name matching accuracy
- Transaction type accuracy (including leaving #3 unresolved)
- Incorrect automatic matches (must be `0`)
- Missing or duplicated records
