# Permanent Video & Screenshot Publication Rights Assessment (`RIGHTS_AND_GOVERNANCE.md`)

Review conducted on **2026-12-08** against `DATA_GOVERNANCE.md`, CoinGecko API Terms (§§3–4, 6–11), CoinGecko Support Ticket `#26850` (2026-12-02), and the Superteam Earn hackathon listing.

> **Disclaimer:** This is an engineering and data-governance review of the project's documented licensing boundaries, not formal legal advice.

---

## 1. Classification of Every Visual Element in the Demo Video & README

| Visual Surface / Element | Artifact Classification (`DATA_GOVERNANCE.md` §1) | Permanent Publication & Retention Status | Basis & Boundary Notes |
| --- | --- | --- | --- |
| **Observatory UI chrome, `/about`, `/methodology`, title cards, closing card** | `original_research` | **Unambiguously cleared** | Project-owned open-source UI and methodology (MIT License). |
| **`/proof-of-signal` (PumpSwap forecasts, AI competition, withheld rankings)** | `independently_sourced_evidence` | **Unambiguously cleared** | Direct Solana Mainnet PumpSwap RPC + project-authored forecasts. Zero CoinGecko credentials, fields, or derivatives. |
| **`/receipts` & Solana Explorer Devnet SPL Memo v2 transaction** | `independently_sourced_evidence` + public Solana Devnet | **Unambiguously cleared** | Public Solana Devnet finality data (`DR1|...` Merkle roots over independent forecasts only). |
| **`/daily-reckoning/2026-12-08` (*The Daily Reckoning* dated edition)** | `original_research` containing ≤12 bounded attributed aggregates | **Authorized under recorded owner-approved interpretation** | Relies on CoinGecko's published **research-report retention exception** for clearly dated, attributed research reports with original commentary and limited aggregate figures (`explicit_written_approval_claimed: false` for the promotional hackathon grant; ticket `#26850` Q#7). Zero raw observations or base58 entity IDs. |
| **Scenes 1, 2, 3 & 7 (December 13 Final Render): `/about`, `/methodology`, and `/daily-reckoning/2026-12-13`** | `original_research` + dated attributed research report | **Verified & Executed (`2026-12-13`)** | `video/scripts/capture_site.py` captures `/about` (Scene 1 & Scene 2), `/methodology` + dated `/daily-reckoning/2026-12-13` (Scene 3), `/proof-of-signal` (Scene 4), `/receipts` + Solana Explorer (Scene 5), `/daily-reckoning/2026-12-13` (Scene 6), and `/methodology` (Scene 7), ensuring **zero live `/` `CoinGecko Population Research` dashboard panels** appear in any frame (`live_coingecko_dashboard_panels_excluded: true`, confirmed by QA frame inspection). |
| **Narration audio (Owner-approved final: OpenAI `gpt-realtime-2.1` voice `marin`; Dec 8 fallback: `gpt-4o-mini-tts` `cedar`)** | Project-generated media | **Cleared for commercial & public distribution** | OpenAI API Terms assign output rights to the customer; YouTube description explicitly discloses AI-generated narration. |
| **Atmospheric documentary underscore (`generate_underscore.py`)** | `original_research` / original composition | **Unambiguously cleared (MIT / CC0)** | 100% original procedural synthesis authored for Dead Reckoning; zero third-party samples or sync-licensing encumbrances. |

---

## 2. README Permanent Screenshot Policy (`feat/hackathon-submission-readiness`)

Because GitHub repository commits persist permanently:

1. **Screenshots 1–3** (`submission-01-proof-of-signal-2026-12-08.png`, `submission-02-receipt-book-devnet-2026-12-08.png`, `submission-03-solana-explorer-memo-2026-12-08.png`) contain **zero CoinGecko data** (`independently_sourced_evidence` and public Solana Devnet exclusively) — **unambiguously safe for permanent GitHub retention**.
2. **Screenshot 4** (`submission-04-daily-reckoning-2026-12-08.png`) captures the **dated, attributed `2026-12-08` *Daily Reckoning* research dispatch** (bounded aggregate findings + CoinGecko/GeckoTerminal attribution) under the recorded ticket `#26850` research-report exception.
3. Live screenshots of the `/` `CoinGecko Population Research` display dashboard panel were **intentionally excluded** from permanent GitHub `README.md` commits so no ambiguous live-cache display surface enters permanent Git history.

---

## 3. Owner Decision Recorded (`2026-12-08`)

Per owner directive on `2026-12-08`:
- **Scene 3 Live-Dashboard Replacement Locked for December 13 Refresh:** `video/scripts/capture_site.py` now captures `/methodology` and the dated `/daily-reckoning/<date>` research publication for Scene 3 (and keeps Scenes 1 & 7 above live CoinGecko aggregate panels), ensuring **zero live `/` CoinGecko dashboard aggregate panels** enter the final published video.
- The archived December 8 Cedar fallback (`video/out/archive/cedar-v2-2026-12-08/`) remains local-only and is not to be published publicly unless explicitly authorized.
