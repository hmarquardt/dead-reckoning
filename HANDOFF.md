# Dead Reckoning — Phase 2 Handoff

**Last updated:** 2026-12-01 22:22 UTC  
**Repository:** `~/dead-reckoning` (local `main` branch; unpushed pending Phase 2 review)  
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (not yet deployed)  
**Competition:** CoinGecko × Superteam Long Tail Solana Hackathon (deadline: **December 15, 2026, 23:59 UTC**)

---

## 1. Current implementation status

Phases 0, 0.5, 1 (+ Research Distillation), and **Phase 2 (Proof of Signal & Independent Evidence)** are complete, tested, and verified alongside uninterrupted Cloudflare production ingestion.

### Live production infrastructure (private, $0.00/mo incremental cost)

| Component | Identifier / Location | Status |
|---|---|---|
| Licensed Ingestion Worker | `dead-reckoning-ingest` (`worker/`, version `b5cb785d`, `*/15 * * * *`, `1 ms` startup, `12.29 KiB` gzip) | **Active** — 7 consecutive verified Cloudflare windows (`20:45`–`22:15 UTC`), `DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100` |
| Licensed Operational D1 DB | `dead-reckoning-ingest` (`<d1-ingest-database-id>`, `ENAM`) | **Active** — 260 pools (`253` distinct mints), 8 monitored pools, 12 consecutive slots, **0 gaps**, 6h raw / 24h normalized TTL |
| Independent Forecasting Worker | `dead-reckoning-forecast` (`forecast-worker/`, version `3f60c82a`, `*/15 * * * *`, `1 ms` startup, `9.32 KiB` gzip) | **Deployed & healthy** (`HTTP 200` auth / `401` unauth) — strictly isolated, zero CoinGecko bindings/secrets, `DR_KILL_SWITCH=0`, `DR_ALLOW_LICENSED_FORECASTING=0`, `DR_AI_BUDGET_USD_DAY=0` |
| Independent Forecasting D1 DB | `dead-reckoning-forecast` (`<d1-forecast-database-id>`, `ENAM`) | **Active** — `0001_forecast_init.sql` applied; awaiting first post-propagation scheduled cron tick (`22:30:00Z`) |
| Local Workbench & Independent Pilot | `observatory/` (Python 3.13 + DuckDB/Parquet) + `.private/independent.sqlite` | **Active** — 3-tier forecasting engine, fair competition DB, Murphy/cluster evaluation, Merkle/Solana Memo attestations, PumpSwap mainnet pilot (`2` pools, `2` snapshots), *The Daily Reckoning* package builder |
| Local `launchd` Agent | `com.elasticbanana.dead-reckoning` (`~/Library/LaunchAgents/...plist`) | **Disabled without deleting plist** — rollback standby |
| Private R2 Archive | Gated (`DR_R2_ARCHIVE_ENABLED=0`) | **Disabled** pending CoinGecko written clarification (Q#1 & Q#6) |
| Public App Worker | `https://deadreckoning.elasticbanana.com` | **Not yet deployed** (Phase 3 after review & licensing clearance) |

### Phase 2 module inventory

- `observatory/forecast.py` — Tightened `retention_resolvability()` (`H + 2h <= retention_hours`, strictly disqualifying both 24h & 72h under 24h retention), `MARKET_TARGETS`, `INDEPENDENT_TARGETS`, `TARGET_METADATA`.
- `observatory/models.py` — `EvidencePacket`, `ForecastOutput`, `check_training_governance`, `check_ai_transfer_governance`, Tier 1 baselines (`PersistenceBaseline`, `UnconditionalBaseRateBaseline`, `StratifiedBaseRateBaseline`, `RuleBasedLiquidityActivityBaseline`), Tier 2 statistical/survival models (`LogisticRegressionModel`, `EwmaTrendModel`, `SurvivalHazardForecaster`), Tier 3 AI adapters (`OpenAIAgentAdapter`, `GeminiAgentAdapter`, `AnthropicAgentAdapter`, `DeepSeekAgentAdapter`), `discover_available_ai_providers()`.
- `observatory/competition.py` — Pre-registered rounds, immutable first-write `forecast_records`, deadline & daily USD budget guards, and idempotent resolution (`resolve_independent_challenge`, `resolve_pending_challenges`).
- `observatory/evaluation.py` — Exact Murphy (1973) Brier decomposition, cluster-level bootstrap 95% CIs (`base_mint`), matched-case pairwise comparisons (`compare_models_matched`), and economic efficiency leaderboards (`build_leaderboard`).
- `observatory/attestation.py` & `ops/solana_memo.mjs` — `0x00`/`0x01` domain-separated Merkle batching & inclusion proofs, SPL Memo v2 payload (`DR1|...`), zero-dependency Node 26 Ed25519 Solana wire-tx builder/verifier, Devnet-only submitter (mainnet hard-blocked), and finalized RPC verifier.
- `observatory/solana_pilot.py` — Direct Solana Mainnet PumpSwap AMM (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`) collector with verified 301-byte Anchor `Pool` decoding, outer + inner CPI classification, batched native vault snapshots, and isolated `.private/independent.sqlite`.
- `observatory/daily_reckoning.py` — Dated *The Daily Reckoning* Markdown + JSON package generator with licensing and anti-circumvention gates.
- `forecast-worker/src/{pumpswap,forecast_engine,index}.ts` — Autonomous isolated Cloudflare forecasting Worker + `migrations/0001_forecast_init.sql` + `tests/forecast_worker.test.ts`.

---

## 2. Observed production metrics (as of `2026-12-01T22:21:20Z`)

- **`dead-reckoning-ingest`:**
  - `12` consecutive 15-minute discovery slots (`19:30`–`22:15 UTC`), `7` consecutive Cloudflare cron ticks (`20:45`–`22:15 UTC`), **0 gaps**, **0 rejected rows**, **0 omitted pools**.
  - `260` discovered pools across 7 DEXs (`pump-fun` `200` [`76.9%`], `stonkfun` `16`, `pumpswap` `16`, `meteora-dbc` `13`, `meteora-damm-v2` `13`, `raydium-launchlab` `1`, `raydium` `1`), `253` distinct base mints, `25` quote mints (`218` wSOL, `3` stablecoin, `39` exotic), avg discovery lag `74.5s`.
  - `8` monitored pools (`72` snapshot rows, `avg_snapshot_slots = 9`), expanding conservatively toward `<=100` pools at upcoming 4-hour lotteries (`00:00`, `05:15 UTC`).
  - Credits: `158` `reserved_31d` (`82` confirmed HTTP 200 REST, `64` WS audit reserved, `12` keyless non-200 audit, `0` uncertain); vendor `/key` reconciliation (`22:15:50Z`): `61` vendor monthly calls / `499,939` remaining of `500,000`.
- **`dead-reckoning-forecast`:**
  - Live `/health` & `/diagnostics` verified (`HTTP 200` auth / `401` unauth); awaiting first post-propagation scheduled cron tick (`22:30:00Z`).
- **Local independent Solana Mainnet PumpSwap pilot:** `2` independently discovered PumpSwap pools and `2` finalized native vault snapshots in `.private/independent.sqlite` (`10` + `7` RPC calls).
- **Cloudflare, RPC & AI incremental spend:** **$0.00/month**.

---

## 3. Verification & test results

- **Python (`uv run --locked pytest -v`):** **53/53 passed** (`0.69s`) — `test_station.py` (28), `test_phase1.py` (8), `test_distill.py` (6), `test_phase2.py` (11).
- **Ingest Worker (`cd worker && npm run typecheck && npm test`):** **0 type errors, 11/11 passed** (`0.19s`).
- **Forecast Worker (`cd forecast-worker && npm run typecheck && npm test`):** **0 type errors, 7/7 passed** (`0.18s`).
- **Lint & secret scan:** `uvx --offline ruff check .` & `ruff format --check .` pass (0 issues); `python3 ops/scan.py --history` passes with **0 findings**.

---

## 4. Open blockers & licensing dependencies

1. **CoinGecko Q#1–Q#7 (requested from Brian Lee, awaiting written response):** Model training on `licensed_observations`, external Tier 3 AI transmission of `licensed_observations`, `24h`/`72h` licensed forecast resolution, R2 archival, and non-synthetic CoinGecko *The Daily Reckoning* release all remain fail-closed until written clarification arrives.
2. **Solana Devnet faucet:** Public Devnet RPC `requestAirdrop` is closed (`Request test SOL at https://faucet.solana.com`). Funding Devnet-only signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` via the web faucet enables live Devnet Memo v2 broadcast immediately.
3. **Tier 3 AI inference budget:** `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `ANTHROPIC_API_KEY` are present in the local shell environment (`DEEPSEEK_API_KEY` absent), but `DR_AI_BUDGET_USD_DAY` remains `"0"` until funded API balances and a daily spend cap are explicitly approved.

---

## 5. Recommended Phase 3 sequence (Public Observatory & Hackathon Submission)

1. **Confirm live autonomous `dead-reckoning-forecast` accumulation** across multiple 15-minute PumpSwap ticks (`>= 1h` matured resolved challenges & staged Merkle commitments) and verify `dead-reckoning-ingest` panel expansion at the `2026-12-02T00:00:00Z` lottery.
2. **Optional operator enablement (zero surprise spend):**
   - Fund Devnet signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` at `https://faucet.solana.com` and run a live Devnet Memo v2 round attestation + RPC verification.
   - Approve a bounded daily USD cap (e.g., `$0.25/day`) to run live Tier 3 zero-shot AI agents strictly on `independently_sourced_evidence` PumpSwap challenges alongside Tier 1/2 baselines.
   - Apply any written CoinGecko licensing determinations from Brian Lee to retention, R2 archive, or *The Daily Reckoning* publication gates.
3. **Build & deploy separate public read-only Observatory (`https://deadreckoning.elasticbanana.com`):**
   - Separate Cloudflare Worker with zero CoinGecko secrets serving allowlisted aggregate ecology metrics (`>=10` mint suppression floor), live Proof of Signal leaderboard (Brier/log-loss, Murphy calibration, cluster CIs, matched-case tables), interactive Merkle + Solana Memo receipt verifier, and clearly dated *The Daily Reckoning* editions with full CoinGecko + GeckoTerminal attribution.
4. **Hackathon submission packaging (deadline December 15, 2026, 23:59 UTC):**
   - Capture 2–4 screenshots/GIFs, record `<=3` minute demo video, re-run full secret/history scan and clean-checkout tests, push approved repository to GitHub, and deploy public observatory upon final approval.
