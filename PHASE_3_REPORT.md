# Dead Reckoning — Phase 3 Completion Report

**Completed:** 2026-12-01 23:32 UTC  
**Scope:** Phase 3 — The Public Observatory (`3.0` through `3.14`)  
**Repository:** `~/dead-reckoning` (local `main` branch; unpushed pending Phase 3 review)  
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (ready for review; NOT deployed publicly)

---

## 1. Executive summary

Phase 3 delivers the complete **Dead Reckoning Public Observatory** (`web/` — `dead-reckoning-web`) built with vanilla ES modules, semantic HTML5, modern CSS, interactive zero-dependency SVG scientific visualizations, an independent client-side Web Crypto SHA-256 Receipt Book verifier, and a **fail-closed publication boundary** (`observatory/publish.py` + `web/src/publication.ts`) physically isolated from all private databases and credentials.

Alongside the frontend and publication architecture, Phase 3 Section `3.0` executed an honest live unattended audit of both Cloudflare Workers, hardened `forecast-worker/` with snapshot-first RPC backpressure, round-robin fairness, `maxSupportedTransactionVersion: 1`, multi-endpoint RPC failover, and bit-for-bit Python forecast parity, and added pre-request worst-case AI cost reservation + cumulative spend caps (`observatory/competition.py`).

All **80 automated offline tests** pass (57 Python + 11 ingest Worker TS + 9 forecast Worker TS + 3 web Worker TS), and full end-to-end **Chromium + WebKit (Safari engine)** browser verification passes with `0` console errors, `0` page errors, and `0 px` mobile horizontal overflow.

---

## 2. Section 3.0–3.2 — Live operational audit & Phase 2 dependency status

### 2.1 `dead-reckoning-ingest` (Licensed CoinGecko Ingestion — Healthy & Uninterrupted)

Observed via `GET /diagnostics` at `2026-12-01T23:31:24Z`:
- **Continuity:** `stale: false`, `last_observation: 2026-12-01T23:30:54.339Z`, **17 consecutive 15-minute discovery slots** (12 consecutive unattended Cloudflare cron windows `20:45`–`23:30 UTC`), **0 gaps**, **0 rejected rows**, **0 omitted pools**.
- **Population:** `360` discovered pools across 7 DEXs (`pump-fun` `281/360` = `78.1%`, `pumpswap` `23`, `stonkfun` `19`, `meteora-dbc` `19`, `meteora-damm-v2` `16`, `raydium-launchlab` `1`, `raydium` `1`), `352` distinct base mints, `28` quote mints, `67.2s` mean discovery lag.
- **Monitored panel:** `8` monitored pools (`112` snapshot rows, `avg_snapshot_slots = 14`, `zero_h1_tx = 8/8`), scheduled to expand conservatively toward `<= 100` pools at the `2026-12-02T00:00:00Z` 4-hour block lottery (`DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100`).
- **Credits:** `169` `reserved_31d` (`93` confirmed HTTP 200 REST, `64` WS audit reserved, `12` keyless non-200 audit, `0` uncertain). Vendor `/key` reconciliation (`23:30:50Z`): `72` vendor monthly calls / **`499,928` remaining of `500,000`**.

### 2.2 `dead-reckoning-forecast` (Independent Solana Forecasting Worker — Empirical Egress Finding)

Observed via `GET /diagnostics` at `2026-12-01T23:31:24Z` (version `fbb32b72`, D1 `<d1-forecast-database-id>`, migration `0002_coverage_and_fairness.sql` applied):
- **Unattended Cloudflare cron execution verified:** Cron triggers fired autonomously across `22:30`, `22:45`, `23:00`, `23:15`, and `23:30 UTC`.
- **Two real-world protocol findings discovered & resolved:**
  1. Solana Mainnet (`solana-core 4.4.2`) now carries **Transaction Version 1** swaps (`-32015`); upgraded `maxSupportedTransactionVersion: 1` in both `observatory/solana_pilot.py` and `forecast-worker/src/pumpswap.ts`.
  2. Added snapshot-first RPC budget reservation (`2` calls reserved upfront for snapshotting tracked pools before discovery), round-robin pool selection (`indep_coverage_log`), multi-endpoint failover (`https://solana-rpc.publicnode.com` -> `https://api.mainnet-beta.solana.com`), and bit-for-bit Python model parity (`tier1_persistence`, `tier1_liquidity_activity_rules`, `tier2_ewma_trend`).
- **Honest remaining operational blocker (Cloudflare shared-egress IP blocking on keyless Solana RPCs):**
  - At `23:30:50Z`, `dead-reckoning-forecast` called `solana-rpc.publicnode.com` -> received **`HTTP 429`**, automatically failed over to `api.mainnet-beta.solana.com` -> received **`HTTP 403`**, and cleanly recorded both in `indep_rpc_ledger` (`5`×`403`, `1`×`429`, `0` crashes).
  - By contrast, local non-Cloudflare execution (`uv run --locked python -m observatory.solana_pilot run`) succeeds cleanly (`200 OK`) on both `api.mainnet-beta.solana.com` and `solana-rpc.publicnode.com` (`2` PumpSwap pools & `2` snapshots persisted in `.private/independent.sqlite`).
  - **Actual live Cloudflare forecasting counts (as of `23:31 UTC`):** `0` live Cloudflare PumpSwap pools/forecasts/resolutions because both keyless public Solana RPCs reject/throttle Cloudflare Workers shared egress IPs.
  - **Resolution path ($0.00/mo):** Provisioning a free-tier keyed Solana RPC endpoint (e.g., Helius or Shyft free tier) via `wrangler secret put SOLANA_RPC_URL` unblocks autonomous Cloudflare PumpSwap ingestion and hourly baseline forecast issuance immediately without code changes.
- **Production vs. Offline Model Distinction:**
  - **Production Worker (`forecast-worker/src/forecast_engine.ts`):** Zero-shot `tier1_persistence`, `tier1_liquidity_activity_rules`, and `tier2_ewma_trend` (bit-for-bit parity verified against Python in `tests/test_phase3.py` and `forecast-worker/tests/forecast_worker.test.ts`).
  - **Offline / Gated until sufficient history (`observatory/models.py`):** Fitted statistical models (`tier1_unconditional_base_rate`, `tier1_stratified_base_rate`, `tier2_logistic_regression`, `tier2_survival_hazard`) are **never** fitted until sufficient eligible independent outcomes accumulate.
  - **Tier 3 AI Inference (`3.2`):** Remains strictly disabled (`DR_AI_BUDGET_USD_DAY="0"`). Added pre-request atomic worst-case cost reservation (`reserve_worst_case_usd`) and cumulative project-wide spend cap (`cumulative_budget_usd`) in `observatory/competition.py`.

### 2.3 Solana Devnet Attestation (`3.1`)

- Checked live Devnet balance of Devnet-only signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` at `23:12:26Z` (`api.devnet.solana.com`, slot `528466039`): **`0` lamports**.
- Public Devnet RPC `requestAirdrop` remains closed (`Request test SOL at https://faucet.solana.com`); no CAPTCHA bypass or paid funding was attempted. Offline Ed25519 wire-tx signing (`ops/solana_memo.mjs`), finalized RPC verification (`observatory/attestation.py`), and client-side browser Web Crypto SHA-256 + Merkle verification (`web/public/js/crypto.js`) are 100% tested and ready for live Devnet broadcast the moment test SOL is funded.

---

## 3. Public Observatory implementation (`3.3`–`3.12`)

- **Worker & Publication Boundary (`web/`, `observatory/publish.py`, [PUBLICATION_PROTOCOL.md](PUBLICATION_PROTOCOL.md)):**
  - Dedicated `dead-reckoning-web` Worker with **zero CoinGecko secrets, zero AI credentials, and zero D1/R2 bindings**.
  - Direct `/data/*.json` fetches blocked (`HTTP 403`); all reads pass through fail-closed `validatePublicArtifact()` (`HTTP 503` on missing/corrupted/unapproved/mixed-source/secret-bearing payloads).
  - Implements `/api/snapshot`, `/api/receipts`, `/api/editions`, `/api/health`, `/rss.xml`, `/sitemap.xml`, `/robots.txt`, dynamic Open Graph `/og/card.svg`, and strict CSP/security headers.
- **Six Observatory Views (`web/public/`, [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)):**
  1. **Observatory (`/`):** Separates discovery frames (`360` pools / `352` mints) from monitored cohorts (`8` pools / `100` cap) and independent PumpSwap metrics, with DEX concentration bars and honest `LICENSING RESTRICTED` gate on CoinGecko lifecycle derivatives.
  2. **Lifecycle Atlas (`/atlas`):** Interactive SVG Kaplan–Meier survival curve with Kalbfleisch–Prentice 95% CI ribbon + multi-stratum curves, age-conditioned survival table (`n < 10` suppressed), recurrent lifecycle transition heatmap with Wilson 95% CIs, and discovery bias audit.
  3. **Proof of Signal (`/proof-of-signal`):** Model registry distinguishing Naive / Fitted Statistical / AI tiers, explicit `Collecting Evidence` state in Live Mode (`0/20` resolved outcomes), and full matched-case leaderboard + cluster-CI Brier chart + Murphy calibration diagram in Synthetic Demo Mode.
  4. **Receipt Book (`/receipts`):** Explicit "Proves / Does Not Prove" scope boxes, network/finality disclosures, and interactive **Client-Side Web Crypto SHA-256 Verifier** with one-click `Tamper Test (+1 ppm)` detecting any mutation locally in the browser.
  5. **The Daily Reckoning (`/daily-reckoning`):** Chronological dated archive, canonical URLs, RSS 2.0 feed, revision history, CoinGecko + GeckoTerminal attribution, and live licensing gate pending Question #7.
  6. **Under the Hood (`/methodology`):** Complete plain-language scientific protocol, sampling bias, censoring, scoring, attestation, governance, and honest maturity table.

---

## 4. Visual verification & screenshots (`3.13`)

Captured via headless Chromium against local `wrangler dev` (`http://127.0.0.1:8787`):

| View & Mode | Screenshot |
| --- | --- |
| Observatory — Live Authorized (Dark, 1440×900) | ![Observatory Live Dark](docs/screenshots/01_observatory_live_dark.png) |
| Proof of Signal — Synthetic Demo (Dark, 1440×900) | ![Proof of Signal Demo Dark](docs/screenshots/02_proof_of_signal_demo_dark.png) |
| Lifecycle Atlas — Synthetic Demo KM Curve (Dark, 1440×900) | ![Lifecycle Atlas Demo Dark](docs/screenshots/03_lifecycle_atlas_demo_dark.png) |
| Receipt Book — Local Web Crypto Verification (Dark, 1440×900) | ![Receipt Book Verified Dark](docs/screenshots/04_receipt_book_verified_dark.png) |
| The Daily Reckoning — Synthetic Demo (Light, 1440×900) | ![Daily Reckoning Light](docs/screenshots/05_daily_reckoning_demo_light.png) |
| Observatory — Mobile Responsive (390×844, 0 px overflow) | ![Observatory Mobile](docs/screenshots/06_observatory_demo_mobile.png) |

---

## 5. Verification & test summary (`3.13`)

| Check | Scope & Command | Result |
| --- | --- | --- |
| Python test suite | `uv run --locked pytest -q` | **57/57 passed** (`1.04s`) — `test_station` (28), `test_phase1` (8), `test_distill` (6), `test_phase2` (11), `test_phase3` (4) |
| Ingest Worker (`worker/`) | `npm run typecheck && npm test` | **0 type errors, 11/11 passed** |
| Forecast Worker (`forecast-worker/`) | `npm run typecheck && npm test` | **0 type errors, 9/9 passed** (incl. 403 failover, snapshot-first backpressure, Python parity) |
| Public Web Worker (`web/`) | `npm run typecheck && npm test` | **0 type errors, 3/3 passed** (fail-closed boundary, API/RSS/sitemap/OG/headers, Web Crypto tamper test) |
| Browser E2E — **Chromium** | Playwright vs. `wrangler dev` (`1440×900` + `390×844`) | **9/9 checks passed**, `589.1 ms` cold load, `0` console/page errors, `0 px` mobile overflow |
| Browser E2E — **WebKit (Safari)** | Playwright vs. `wrangler dev` (`1440×900` + `390×844`) | **9/9 checks passed**, `719.5 ms` cold load, `0` console/page errors, `0 px` mobile overflow |
| Lint, Links & Secret History Scan | `ruff check`, `ruff format --check`, link check, `ops/scan.py --history` | **0 issues**, **0 broken links**, **0 secret/raw-data leaks** |

---

## 6. Known deficiencies & unresolved external dependencies

1. **Keyless Solana Mainnet RPC blocking on Cloudflare Workers:** Public `solana-rpc.publicnode.com` (`429`) and `api.mainnet-beta.solana.com` (`403`) throttle/block Cloudflare shared egress IPs. Adding a free-tier keyed RPC secret (`wrangler secret put SOLANA_RPC_URL` on `dead-reckoning-forecast`) resolves this at `$0.00/mo`.
2. **Solana Devnet test SOL funding:** Signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` has `0` SOL because the Devnet RPC airdrop is closed; requires manual web-faucet funding (`https://faucet.solana.com`) to execute a live Devnet Memo v2 broadcast.
3. **CoinGecko written licensing clarification (Q#1–Q#7, pending Brian Lee's response):** Licensed survival/lifecycle derivatives, licensed model training, licensed AI transfer, `24h`/`72h` licensed horizons, R2 archival, and non-synthetic CoinGecko *The Daily Reckoning* editions remain fail-closed until written authorization arrives.
4. **Tier 3 AI inference budget:** Kept strictly at `$0` (`DR_AI_BUDGET_USD_DAY="0"`) until an explicit daily and cumulative USD budget is approved.
5. **Public deployment & GitHub push:** `dead-reckoning-web` is verified locally via `wrangler dev` and ready for deployment to `https://deadreckoning.elasticbanana.com`, but intentionally **not** deployed publicly or pushed to GitHub pending Phase 3 review.
