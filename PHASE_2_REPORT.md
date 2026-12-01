# Dead Reckoning — Phase 2 Completion Report

**Completed:** 2026-12-01 22:22 UTC  
**Scope:** Phase 2 — Proof of Signal & Independent Evidence (`2.0` through `2.11`)  
**Repository:** `~/dead-reckoning` (local `main` branch; unpushed pending Phase 2 review)  
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (not yet deployed publicly)

---

## 1. Executive summary

Phase 2 transforms Dead Reckoning from a market ecology observatory into a **fair, auditable Proof of Signal forecasting platform** paired with an **independently sourced Solana Mainnet PumpSwap AMM observation pipeline** and a **physically isolated autonomous Cloudflare forecasting Worker** (`dead-reckoning-forecast`), while keeping `dead-reckoning-ingest` running uninterrupted with **0 gaps across 12 consecutive 15-minute slots** and **$0.00/month incremental infrastructure cost**.

All three offline test suites pass cleanly (**71/71 total tests**: 53 Python + 11 ingest Worker TypeScript + 7 forecast Worker TypeScript), `ruff check` and `ruff format --check` report zero issues, and `ops/scan.py --history` reports zero secret or licensed-data leaks.

---

## 2. Section 2.0 — Scientific readiness review findings

Empirical inspection of live production telemetry (`dead-reckoning-ingest`, `2026-12-01T22:21:19Z`, 12 slots / 260 pools / 8 monitored pools) established four scientific gates before production forecasting:

1. **Strict retention resolvability (`observatory/forecast.py:retention_resolvability`):** Tightened to require `horizon_hours + feature_lookback_hours + settlement_margin_hours <= retention_hours` (`H + 2h <= retention_hours`). Under CoinGecko's 24-hour normalized cache limit, **both 24-hour (`26h > 24h`) and 72-hour (`74h > 24h`) licensed market targets are strictly disqualified (`unavailable_retention_exceeded`)**. Only `1h` and `6h` licensed targets are resolvable under 24h retention; `24h` and `72h` longitudinal targets run exclusively on `independently_sourced_evidence` unless CoinGecko grants extended archive rights.
2. **Discovery bias & launchpad concentration:** Across 260 discovered pools (`253` distinct base mints), `pump-fun` accounts for **`200/260` (`76.9%`)** with `74.5s` mean discovery lag (max `398.2s`), confirming `representativeness = "unidentifiable_without_chain_native_frame"`.
3. **Rapid early decay in monitored panel:** All `8/8` monitored pools hit `zero_h1_tx` (`active_ge_1000_with_tx = 0`) within 2.5 hours (`4/8` below `$1,000`, `3/8` below `$100`), reinforcing the priority of `1h` and `6h` targets and demonstrating why `revival` is marked `conditional` (informative only once cohorts mature past `>=6h` dormancy).
4. **Target hygiene (`TARGET_METADATA`):** Marked `active` as `redundant_overlap` (heavy overlap with `NOT distress AND NOT inactivity_persists`) and introduced three orthogonal chain-native targets (`quote_reserve_drop_50`, `swap_activity_persists`, `lp_supply_change`) under `INDEPENDENT_TARGETS`.

---

## 3. Implemented capabilities (Workstreams A & B)

### Workstream A — Proof of Signal Engine (`2.1`–`2.5`)

- **Three-tier provider-independent forecasting (`observatory/models.py`, [MODEL_REGISTRY.md](MODEL_REGISTRY.md)):**
  - **Tier 1 Baselines:** `PersistenceBaseline`, `UnconditionalBaseRateBaseline` (Laplace-smoothed), `StratifiedBaseRateBaseline` (empirical Bayes shrinkage), `RuleBasedLiquidityActivityBaseline`.
  - **Tier 2 Statistical & Survival Models:** `LogisticRegressionModel` (pure-Python standardized L2 gradient descent), `EwmaTrendModel`, `SurvivalHazardForecaster` (Kaplan–Meier conditional hazard `1 - P(T > a + H | T > a)` with empty-risk-set abstention).
  - **Tier 3 AI Agent Adapters:** `OpenAIAgentAdapter`, `GeminiAgentAdapter`, `AnthropicAgentAdapter`, `DeepSeekAgentAdapter` sharing versioned prompt `pos-prompt/v1.0`, strict JSON parsing, latency/token/USD cost tracking, and clean abstention on HTTP/schema/credential errors.
  - **Credential presence audit (`discover_available_ai_providers`):** Local shell env has `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `ANTHROPIC_API_KEY` present (`DEEPSEEK_API_KEY` absent). Values are never logged or printed; production keeps `DR_AI_BUDGET_USD_DAY="0"` until explicit budget/funding approval.
  - **Fail-closed governance:** `check_training_governance()` and `check_ai_transfer_governance()` raise `PermissionError` on `licensed_observations` unless both explicit authorization and a written `grant_reference` are supplied.
- **Fair competition & idempotent resolution (`observatory/competition.py`, [FORECAST_PROTOCOL.md](FORECAST_PROTOCOL.md)):**
  - Pre-registered rounds freeze canonical `EvidencePacket`s (`evidence/v1.0`) and SHA-256 `evidence_hash` before any model runs; `decision_utc >= origin_utc` raises `ValueError`.
  - First-write immutability via `PRIMARY KEY (challenge_id, model_id)` + `INSERT OR IGNORE`; daily USD inference budget exhaustion records `daily_inference_budget_exhausted` abstentions cleanly.
  - Idempotent settlement (`resolve_pending_challenges` & `resolve_independent_challenge`) distinguishes `resolved_positive`, `resolved_negative`, `censored_incomplete_coverage`, `ineligible_at_origin`, and `retention_blocked` with zero duplicate settlements.
- **Correlated-observation evaluation (`observatory/evaluation.py`):**
  - Exact Murphy (1973) Brier decomposition (`Brier = Reliability - Resolution + Uncertainty + within_bin_residual`), clipped log loss, Wilson calibration intervals, **cluster-level bootstrap 95% CIs** grouped by `base_mint`, matched-case pairwise comparisons (`compare_models_matched`, requiring `matched_n >= min_sample_size` and `>= 80%` overlap), and cost/latency economics (`build_leaderboard`).
- **Solana cryptographic attestations (`observatory/attestation.py`, `ops/solana_memo.mjs`, [ATTESTATION_PROTOCOL.md](ATTESTATION_PROTOCOL.md)):**
  - Salted `forecast/1` canonical commitments, `0x00`/`0x01` domain-separated Merkle trees & inclusion proofs, compact SPL Memo v2 payload (`DR1|<round>|<count>|<root>|<deadline>`), zero-dependency Node 26 Ed25519 Solana wire-transaction builder/verifier, mainnet hard-block (`PermissionError`), and finalized RPC precedence verifier (`blockTime < origin_utc`).
  - **Empirical Devnet result:** Built and locally Ed25519-verified a 266-byte Memo v2 wire transaction with a live finalized Devnet blockhash (`api.devnet.solana.com`, `solana-core 4.5.0-beta.0`, signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48`). Public RPC `requestAirdrop` returned `"The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com"` — documented honestly without attempting CAPTCHA bypass.

### Workstream B — Independent Solana Evidence, *The Daily Reckoning* & Forecast Worker (`2.6`–`2.9`)

- **Direct Solana Mainnet PumpSwap AMM pilot (`observatory/solana_pilot.py`, [INDEPENDENT_EVIDENCE.md](INDEPENDENT_EVIDENCE.md)):**
  - Verified 301-byte Anchor `Pool` binary layout (`discriminator = f19a6d0411b16dbc`) live against `api.mainnet-beta.solana.com` (`solana-core 4.4.2`).
  - Scans both outer and `meta.innerInstructions` CPI calls to catch aggregator-routed swaps cleanly; stores native vault balances (`base_vault_amount`, `quote_vault_amount`, `lp_supply`) without mislabeling as USD.
  - Verified live across two mainnet pilot runs (`10` and `7` RPC calls -> `2` independently discovered PumpSwap pools and `2` finalized snapshots stored in isolated `.private/independent.sqlite`).
- ***The Daily Reckoning* pipeline (`observatory/daily_reckoning.py`):**
  - Generates dated Markdown + machine-readable JSON packages combining `ResearchArtifact` and leaderboard summaries, while failing closed (`PermissionError`) on non-synthetic licensed/restricted editions without a written `grant_reference` or any narrative containing base58 Solana addresses.
- **Isolated Cloudflare Forecasting Worker (`forecast-worker/`, [ARCHITECTURE.md](ARCHITECTURE.md)):**
  - Deployed `dead-reckoning-forecast` (`31.39 KiB` / `9.32 KiB` gzip, `1 ms` startup, version `3f60c82a-9d3c-4f56-a049-09f499a27e1a`, schedule `*/15 * * * *`) bound to dedicated D1 `dead-reckoning-forecast` (`<d1-forecast-database-id>`, region `ENAM`) with **zero CoinGecko bindings or secrets**.
  - Verified live HTTP guards (`401` unauthenticated, `200` with `Bearer DR_FORECAST_TOKEN` on `/health` and `/diagnostics`), with `DR_KILL_SWITCH="0"`, `DR_ALLOW_LICENSED_FORECASTING="0"`, `DR_AI_BUDGET_USD_DAY="0"`, `DR_MAX_RPC_CALLS_PER_TICK="12"`, and `DR_MAX_POOLS_TRACKED="20"`.

---

## 4. Live production status (as of `2026-12-01T22:21:20Z`)

| Service | Resource ID / Version | Observed Health & Volumes |
|---|---|---|
| `dead-reckoning-ingest` | Worker `b5cb785d`, D1 `<d1-ingest-database-id>` (`ENAM`) | `stale: false`, `last_observation: 2026-12-01T22:15:52Z`, **12 consecutive discovery slots** (7 consecutive Cloudflare cron windows), **0 gaps**, `260` pools (`253` mints), `8` monitored pools (`72` snapshots), `158` `reserved_31d`, `499,939` vendor monthly credits remaining. |
| `dead-reckoning-forecast` | Worker `3f60c82a`, D1 `<d1-forecast-database-id>` (`ENAM`) | Deployed at `22:08:18Z`; `/health` & `/diagnostics` verified `HTTP 200` auth / `HTTP 401` unauth; awaiting first post-propagation `*/15 * * * *` cron tick (`22:30:00Z`). |

---

## 5. Verification & test summary (`2.10`)

| Suite | Command | Result |
|---|---|---|
| Python unit & integration tests | `uv run --locked pytest -v` | **53/53 passed** (`0.69s`) — `test_station.py` (28), `test_phase1.py` (8), `test_distill.py` (6), `test_phase2.py` (11) |
| Ingest Worker TypeScript | `(cd worker && npm run typecheck && npm test)` | **0 type errors, 11/11 passed** (`0.19s`, `node:sqlite`) |
| Forecast Worker TypeScript | `(cd forecast-worker && npm run typecheck && npm test)` | **0 type errors, 7/7 passed** (`0.18s`, `node:sqlite`) |
| Python lint & formatting | `uvx --offline ruff check . && uvx --offline ruff format --check .` | **0 issues** across 44 files |
| Secret & raw-data history scan | `python3 ops/scan.py --history` | **0 findings** across all indexed & historical commits |

---

## 6. Operational costs, limitations & licensing dependencies

- **Incremental Phase 2 spend:** **$0.00/month** across Cloudflare Workers Paid inclusions, public Solana Mainnet RPC, offline Devnet signing, and Tier 1/2 forecasters (`DR_AI_BUDGET_USD_DAY="0"`). See [COST_MODEL.md](COST_MODEL.md).
- **Licensing dependencies (pending Brian Lee's written response to CoinGecko Q#1–Q#7):**
  - Training/fitting models on `licensed_observations` remains blocked (`PermissionError`).
  - Sending `licensed_observations` to external Tier 3 AI providers remains blocked (`PermissionError`).
  - `24h` and `72h` licensed CoinGecko forecast targets remain disqualified (`unavailable_retention_exceeded`).
  - Non-synthetic *The Daily Reckoning* publication referencing CoinGecko data remains gated behind Q#7 confirmation.
- **Known operational blockers / pending items:**
  - **Solana Devnet broadcast:** Requires a human operator to fund Devnet signer `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` via `https://faucet.solana.com` because public RPC `requestAirdrop` is closed.
  - **Tier 3 live AI inference:** Requires explicit operator approval of a non-zero `DR_AI_BUDGET_USD_DAY` and verification of funded API balances (separate from interactive subscriptions) before enabling live AI forecasting on `independently_sourced_evidence`.
  - **Public web app (`https://deadreckoning.elasticbanana.com`) & GitHub push:** Deferred to Phase 3 after review approval.
