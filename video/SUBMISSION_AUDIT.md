# Dead Reckoning — Hackathon Submission Requirements Audit (`SUBMISSION_AUDIT.md`)

Read-only audit conducted on **2026-12-08** against the official Superteam Earn track listing:
<https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data>

> **Isolation note:** Per task constraints, no production files (`README.md`, `.env.example`, `web/`, `worker/`, `forecast-worker/`, `observatory/`) were modified. Missing or partial items below are reported for owner action prior to the **December 15, 2026 (23:59 UTC)** submission deadline.

---

## Official "What to Submit" Checklist Audit

| Requirement (Superteam Earn Listing) | Current Repo Status | Evidence / Exact Gap | Recommended Owner Action (Before Dec 15) |
| --- | --- | --- | --- |
| **1. Live app or demo link** | **PASS** | `https://deadreckoning.elasticbanana.com` is live (HTTP 200 across all 7 routes + dated editions, fresh `2026-12-08` snapshot) and linked in `README.md` line 12 & 72. | Ready to submit. |
| **2. Public GitHub repository** | **PASS** | `https://github.com/hmarquardt/dead-reckoning` (MIT License, CI badge, clean history, 0 secrets). | Ready to submit. |
| **3. Demo video up to 3 minutes (YouTube, Loom or X)** | **READY FOR UPLOAD** | Rendered `video/out/dead-reckoning-demo.mp4` (`168.80 s` = `2:48.80`, 1920×1080, 30 fps, H.264/AAC, `-14.0 LUFS`) + `youtube-thumbnail.png` + `YOUTUBE_DESCRIPTION.md` + `captions.srt`. | Owner reviews MP4, uploads publicly/unlisted to YouTube/Loom/X, and adds link to submission form + README. |
| **4. README: Setup steps** | **PASS** | `README.md` lines 135–176 ("Local Setup & Verification") covers Python 3.11+/`uv`, Node 22+, all 220 offline tests, security scan, and `cd web && npm run dev`. | Ready. |
| **5. `.env.example` (no real keys)** | **PASS (Minor polish optional)** | `.env.example` exists at repo root (28 lines) with empty `COINGECKO_API_KEY=` / `COINGECKO_DEMO_API_KEY=` and zero real keys. | Optionally note `SOLANA_RPC_URL` / `OPENROUTER_API_KEY` / `DR_DEVNET_SIGNER` as optional Cloudflare Worker secrets (already documented in `RUNBOOK.md`) so judges scanning `.env.example` see the full local vs Worker boundary. |
| **6. README: Explicit `"How Coingecko API is used"` section** | **MISSING EXPLICIT HEADING** | CoinGecko usage is explained across `README.md` (Architecture table, Methodology, Roles, Attribution), `API_CAPABILITIES.md`, and `DATA_GOVERNANCE.md`, **but `README.md` lacks a dedicated, plainly titled `"How CoinGecko API is used"` section** summarizing the exact endpoints (onchain new pools / pool metrics / GeckoTerminal discovery, 15-min collector, Analyst plan credit budgeting, and licensing boundary). | Add a concise `## How CoinGecko API Is Used` section to `README.md` before final submission so judges can verify it in 10 seconds. |
| **7. README: Explicit `"How Solana is used"` section** | **MISSING EXPLICIT HEADING** | Solana usage is described across Architecture and Objectives (direct Mainnet PumpSwap AMM RPC decoding + Solana Devnet SPL Memo v2 Merkle commitments), **but `README.md` lacks a dedicated `"How Solana is used"` section** with a concrete example Devnet transaction link. | Add a concise `## How Solana Is Used` section to `README.md` covering both (a) direct Solana Mainnet PumpSwap AMM vault observation and (b) Solana Devnet SPL Memo v2 forecast receipts (including a clickable Solana Explorer Devnet receipt link). |
| **8. README: Two to four screenshots or GIFs** | **MISSING** | `README.md` currently embeds **zero** screenshots or GIFs (though `PHASE_3_REPORT.md` references historical screenshots). | Embed 3–4 crisp 1920×1080 live production screenshots (e.g., Observatory CoinGecko ecology panel, Proof of Signal AI competition, Live Devnet Receipt on Solana Explorer, and *The Daily Reckoning* Dec 8 edition) directly in `README.md`. |
| **9. README: "What was built from 1 Dec onwards"** *(if existing project)* | **N/A (Built Dec 1–15)** | Project was created during the Dec 1–15, 2026 hackathon build window (`README.md` line 40). | Optionally add a one-line confirmation ("Built from scratch during the December 1–15, 2026 hackathon window"). |
| **10. CoinGecko API data attributed wherever shown** | **PASS** | `README.md` line 205, live Observatory panels (`Data by Coingecko API - On-chain data provided by GeckoTerminal`), live footer (`Powered by Coingecko`), *Daily Reckoning* editions, and every CoinGecko scene + closing card in the demo video preserve attribution. | Ready. |
| **11. No leaked API keys or fabricated results** | **PASS** | `ops/scan.py --history` clean; `qa_verify.py` verified zero secrets in video artifacts; predictive skill remains strictly withheld (`evaluation_status: "withheld"`). | Ready. |

---

## Minor Production UI Observation (Non-Blocking, Already Logged in Dec 7 Report)

- As already documented in `DECEMBER_7_STABILIZATION_REPORT.md` §9.1, `web/public/js/app.js:871` matches `models.find((x) => x.model_id && x.model_id.includes(r.slot))`, which populates `anthropic/claude-haiku-5.5` in the per-model table on `/proof-of-signal` while displaying `—` on the other 4 model rows (even though `/api/snapshot` publishes exact per-model counts for all 5 models and the KPI cards above reconcile 100%). If the owner authorizes that one-line UI fix on `main` before Dec 15, re-running `cd video && npm run capture && npm run render && npm run qa` will automatically refresh Scene 4's footage at **$0.00 TTS cost**.
