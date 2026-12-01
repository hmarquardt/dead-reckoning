# Dead Reckoning — Phase 3 Handoff

**Last updated:** 2026-12-01 23:32 UTC  
**Repository:** `~/dead-reckoning` (local `main` branch; unpushed pending Phase 3 review)  
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (ready for review; not yet deployed publicly)  
**Competition:** CoinGecko × Superteam Long Tail Solana Hackathon (deadline: **December 15, 2026, 23:59 UTC**)

---

## 1. Current implementation status

Phases 0, 0.5, 1 (+ Research Distillation), 2 (Proof of Signal & Independent Evidence), and **Phase 3 (The Public Observatory)** are complete, verified across **80 automated tests** and **Chromium + WebKit (Safari)** browser suites, with uninterrupted Cloudflare ingestion and **$0.00/month incremental spend**.

### Infrastructure & isolation summary

| Component | Identifier / Location | Status |
| --- | --- | --- |
| Licensed Ingestion Worker | `dead-reckoning-ingest` (`worker/`, version `b5cb785d`, `*/15 * * * *`) + D1 `b3c4965e...` (`ENAM`) | **Active & healthy** — `17` consecutive slots (`12` Cloudflare cron windows), `360` pools (`352` mints), `8` monitored (`112` snapshots), **0 gaps**, `499,928` vendor credits remaining |
| Independent Forecasting Worker | `dead-reckoning-forecast` (`forecast-worker/`, version `fbb32b72`, `*/15 * * * *`) + D1 `63805ae4...` (`ENAM`) | **Deployed & cron verified** — zero CoinGecko bindings/secrets, snapshot-first backpressure, `0002_coverage_and_fairness.sql` applied; **blocked on keyless public Solana RPC egress (`429`/`403`)** until a free-tier keyed `SOLANA_RPC_URL` secret is configured |
| Public Observatory Worker | `dead-reckoning-web` (`web/`, static assets + fail-closed edge validator) | **Complete & dual-browser verified locally (`wrangler dev`)** — zero D1/R2 bindings, zero CoinGecko/AI secrets; awaiting release authorization to deploy to `deadreckoning.elasticbanana.com` |
| Local Workbench & Pilot | `observatory/` + `.private/independent.sqlite` | **Active** — `publish.py`, 3-tier models, pre-request AI budget reservation, PumpSwap mainnet pilot (`2` pools, `2` snapshots, v1 tx support) |
| Local `launchd` Agent | `com.elasticbanana.dead-reckoning` | **Disabled without deleting plist** — rollback standby |

---

## 2. Verification & test results

- **Python (`uv run --locked pytest -q`):** **57/57 passed** (`test_station` 28, `test_phase1` 8, `test_distill` 6, `test_phase2` 11, `test_phase3` 4).
- **Ingest Worker (`worker/`):** `tsc --noEmit` + **11/11 passed**.
- **Forecast Worker (`forecast-worker/`):** `tsc --noEmit` + **9/9 passed** (RPC 403 failover, snapshot-first backpressure, exact Python parity).
- **Public Web Worker (`web/`):** `tsc --noEmit` + **3/3 passed** (fail-closed boundary, API/RSS/sitemap/OG/CSP headers, Web Crypto receipt verifier & tamper detection).
- **Dual-Browser E2E (`wrangler dev` + Playwright):** Both **Chromium** (`589 ms`) and **WebKit / Safari** (`720 ms`) pass all 9 checks across desktop (`1440×900`) and mobile (`390×844`) with **0 console errors**, **0 page errors**, and **0 px mobile horizontal overflow**. Screenshots saved in `docs/screenshots/`.
- **Hygiene:** `ruff check .`, `ruff format --check .`, internal Markdown link audit, and `python3 ops/scan.py --history` all pass with **0 findings**.

---

## 3. Remaining external dependencies (clear operator actions)

1. **Unblock autonomous Cloudflare PumpSwap RPC (zero cost):** Create a free-tier Solana Mainnet RPC URL (e.g., Helius or Shyft free plan) and set it via `(cd forecast-worker && npx --no-install wrangler secret put SOLANA_RPC_URL)`. Within 15–60 minutes, `dead-reckoning-forecast` will populate live independent PumpSwap pools, issue hourly baseline forecasts, stage Merkle roots, and settle 1h horizons autonomously.
2. **Enable live Solana Devnet Memo v2 broadcast (zero cost):** Fund Devnet-only signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` with free Devnet SOL via `https://faucet.solana.com`, then run `submit_devnet_memo` + `verify_finalized_memo_transaction`.
3. **Optional Tier 3 AI benchmark activation:** Approve an explicit daily and cumulative USD budget (`DR_AI_BUDGET_USD_DAY` / `cumulative_budget_usd`) to run zero-shot OpenAI / Gemini / Anthropic / DeepSeek agents strictly on `independently_sourced_evidence`.
4. **Apply CoinGecko Q#1–Q#7 written determinations (pending Brian Lee):** If archive, derivative, or Q#7 research-report rights are granted in writing, supply `grant_reference` to unlock live CoinGecko ecology panels and *The Daily Reckoning* editions.
5. **Final release & hackathon submission (deadline Dec 15, 2026, 23:59 UTC):** After review approval, refresh `web/public/bundles/live-bundle.json`, attach `deadreckoning.elasticbanana.com` route in `web/wrangler.jsonc`, deploy `dead-reckoning-web`, push approved repo to GitHub, record `<= 3` min demo video, and submit.
