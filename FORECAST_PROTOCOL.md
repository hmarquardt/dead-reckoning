# Proof of Signal — Forecast Protocol v2.0 (Phase 2)

## Independent Worker protocol v2 (Phase 4)

For new Worker rounds, `independent/v2.0` supersedes the historical independent resolver table below. Freeze the pre-cutoff vault balance, mint decimals, receipt and context slot in the evidence packet. A sampled reserve drop requires twice the raw observed quote balance to be strictly less than the frozen raw origin; a negative requires a valid sample in every 15-minute elapsed interval. Use finalized block time in (origin, origin + horizon]. A correctly decoded finalized swap for that pool inside the interval can establish a positive. Lack of a witness always censors activity. Use the `independent_evaluation` view for version and scoring status. Historical labels and forecast digests remain available for reconstruction. [Scientific validation](SCIENTIFIC_VALIDATION.md)


This specification governs the point-in-time feature contract, forecast targets, horizons, retention-resolvability guards, fair competition protocol, immutable commitment & Merkle attestation envelope, idempotent resolution semantics, and correlated-observation evaluation rules for Dead Reckoning's Proof of Signal engine (`observatory/features.py`, `observatory/forecast.py`, `observatory/models.py`, `observatory/competition.py`, `observatory/evaluation.py`, `observatory/attestation.py`, and `forecast-worker/`).

## 1. Point-in-time feature contract (`features/v1.0` & `evidence/v1.0`)

Every forecast challenge specifies an exact UTC epoch second `origin_utc` (`t`).
- **Strict receipt-time cutoff:** `cutoff = origin_utc - 120` (2 minutes prior to `t`) in batch mode, or `received <= cutoff_utc <= decision_utc <= deadline_utc < origin_utc` in autonomous Worker rounds. Feature construction (`build_point_in_time_features`) filters strictly on `observation.received <= cutoff` and `pool.first_discovered_at <= cutoff`. Slot timestamps are never trusted as availability clocks.
- **Origin freshness bound:** The latest valid observation must satisfy `cutoff - 1200 <= latest.received <= cutoff` (20-minute tolerance). Stale or missing subjects are marked `ineligible_at_origin`.
- **Identical frozen `EvidencePacket` (`evidence/v1.0`):** Before any model executes in a round, `register_round()` freezes a canonical JSON `EvidencePacket` per challenge and computes its SHA-256 `evidence_hash`. Every competing model (Tier 1, Tier 2, Tier 3) receives the exact same packet and records `evidence_hash` alongside its immutable prediction.

## 2. Horizons and strict retention-resolvability matrix (Section 2.0 audit)

Phase 2 Section 2.0 tightened `retention_resolvability(horizon_hours, retention_hours=24, feature_lookback_hours=1, settlement_margin_hours=1)` to require:

`horizon_hours + feature_lookback_hours + settlement_margin_hours <= retention_hours` (`H + 2h <= retention_hours`).

Under CoinGecko's 24-hour normalized working-cache limit, accounting for 1h feature lookback, 20-minute receipt tolerance, and 15-minute cron execution delay, **both 24-hour and 72-hour licensed market targets are strictly disqualified (`unavailable_retention_exceeded`)**. Only `independently_sourced_evidence` (direct Solana PumpSwap observations) supports 24h and 72h horizons without waiting for CoinGecko archive rights.

| Horizon (`H`) | Expected slots (`15m`) | Licensed CoinGecko (24h TTL) | Independent Solana (`independently_sourced_evidence`) | Phase 2 priority |
|---|---|---|---|---|
| **1 hour** | 4 | **Resolvable** (`3h <= 24h`) | **Resolvable** (active autonomously) | **Primary** |
| **6 hours** | 24 | **Resolvable** (`8h <= 24h`) | **Resolvable** | **Primary** |
| **24 hours** | 96 | **Blocked (`unavailable_retention_exceeded`)** (`26h > 24h`) | **Resolvable** | Independent only until CoinGecko archive grant |
| **72 hours** | 288 | **Blocked (`unavailable_retention_exceeded`)** (`74h > 24h`) | **Resolvable** | Independent only until CoinGecko archive grant |

## 3. Forecast targets: independent chain-native vs. licensed market

All targets enforce `RECEIPT_TOLERANCE_SECONDS = 1200` (20-minute receipt tolerance). Negative ever-event labels (`outcome = 0`) strictly require **100% continuous non-null coverage** (`4 * H` slots); incomplete coverage resolves as `censored_incomplete_coverage` (`outcome = None`).

### 3.1 Independent Solana chain-native targets (`INDEPENDENT_TARGETS` — active in `dead-reckoning-forecast`)

| Target ID | Provenance | Eligibility at `origin_utc` | Positive (`1`) | Negative (`0`) |
|---|---|---|---|---|
| `quote_reserve_drop_50` | `independently_sourced_evidence` | Pre-cutoff finalized snapshot with native `quote_vault_amount > 0` | Any finalized snapshot in `(origin_slot, end_slot]` has `quote_vault_amount < 0.5 * q0` | All `4H` slots covered with `quote_vault_amount >= 0.5 * q0` |
| `swap_activity_persists` | `independently_sourced_evidence` | Valid pre-cutoff finalized snapshot | `sum(swap_count) > 0` across `(origin_slot, end_slot]` | All `4H` slots covered with `sum(swap_count) == 0` |
| `lp_supply_change` | `independently_sourced_evidence` | Pre-cutoff finalized snapshot with non-null `lp_supply` | Any snapshot in `(origin_slot, end_slot]` has `lp_supply != lp0` | All `4H` slots covered with constant `lp_supply` |

### 3.2 Market ecology targets (`MARKET_TARGETS` — governed by CoinGecko licensing)

| Target ID | Phase 2.0 audit priority | Notes |
|---|---|---|
| `liquidity_drop_50` | **Primary** | Core liquidity shock target (`L < 0.5 * L_0`) |
| `inactivity_persists` | **Primary** | Continuous `tx_h1 = 0` & `volume_h1 = 0` streak |
| `distress` | **Primary** | Entry into `liquidity_distressed` (`lifecycle/v1.1`) |
| `participation_up` / `participation_down` | **Secondary** | Asymmetric trade-count expansion / contraction |
| `revival` | **Conditional** | Informative only once cohorts mature past `>=6h` continuous dormancy |
| `active` | **`redundant_overlap`** | Retained for Phase 0 compatibility; overlaps heavily with `NOT distress AND NOT inactivity_persists` |

## 4. Fair competition & immutable first-write protocol (`observatory/competition.py`)

- **Pre-registration:** `register_round()` persists round metadata and frozen `forecast_challenges` before any model runs; licensed rounds with unresolvable horizons raise `PermissionError`.
- **Deadline enforcement:** `run_competition_round()` rejects any submission with `decision_utc >= origin_utc`.
- **First-write immutability:** `forecast_records` uses `PRIMARY KEY (challenge_id, model_id)` with `INSERT OR IGNORE` — prior forecasts can never be silently overwritten or deleted.
- **Strict probability & abstention handling:** Probabilities must be integers in `[0, 1_000_000]` or `None` with an explicit `abstain_reason` (e.g., `daily_inference_budget_exhausted`, `missing_DEEPSEEK_API_KEY`, `provider_http_429`, `empty_risk_set_at_age`).
- **Economics & budgets (`observatory/competition.py`):** Every record stores `latency_ms`, `input_tokens`, `output_tokens`, and `cost_usd`. Phase 3 adds **pre-request atomic worst-case cost reservation** (`reserve_worst_case_usd`) and **cumulative project-wide spend caps** (`cumulative_budget_usd`) alongside `daily_budget_usd`, converting over-budget AI calls into explicit `daily_inference_budget_exhausted` or `cumulative_inference_budget_exhausted` abstentions prior to any HTTP dispatch.
- **Cross-language production parity:** `forecast-worker/src/forecast_engine.ts` (`tier1_persistence`, `tier1_liquidity_activity_rules`, `tier2_ewma_trend`) matches `observatory/models.py` bit-for-bit on shared test vectors (`tests/test_phase3.py` and `forecast-worker/tests/forecast_worker.test.ts`). Fitted statistical models (`tier1_unconditional_base_rate`, `tier1_stratified_base_rate`, `tier2_logistic_regression`, `tier2_survival_hazard`) remain gated offline until sufficient eligible independent history (`n >= 20`) accumulates.

## 5. Transactional, idempotent resolution (`resolve_pending_challenges`)

`resolve_pending_challenges()` and `resolveMaturedIndependentChallenges()` settle matured challenges once (`INSERT OR IGNORE` on `forecast_resolutions.challenge_id`), distinguishing:
- `resolved_positive` (`outcome = 1`)
- `resolved_negative` (`outcome = 0`)
- `censored_incomplete_coverage` (`outcome = None`)
- `ineligible_at_origin` (`outcome = None`)
- `retention_blocked` (`outcome = None`)
- Pending immature challenges remain unsettled until `origin_utc + horizon_hours * 3600 + 1200 <= now`.

## 6. Correlated-observation evaluation & matched-case leaderboards (`observatory/evaluation.py`)

Raw classification accuracy is **never** used as the primary ranking metric.
- **Proper scoring rules:** Brier score and clipped log loss (`[1e-6, 1 - 1e-6]`), plus exact **Murphy (1973) Brier decomposition** (`Brier = Reliability - Resolution + Uncertainty + within_bin_residual`) with calibration curves and Wilson CIs.
- **Cluster-level uncertainty:** 95% confidence intervals via **cluster-level bootstrap** (`cluster_bootstrap_ci`, resampling whole `base_mint` / `cluster_id` groups) to prevent inflating effective sample size across correlated pools or overlapping forecast horizons.
- **Matched-case pairwise comparisons (`compare_models_matched`):** Compares models strictly over the exact intersection of resolved non-abstaining challenges, requiring `matched_n >= min_sample_size` (default `20`) and `population_overlap_ratio >= 0.80` before marking `qualified_ranking = True`.
- **Economic efficiency:** Reports mean/p95 latency, total cost, cost per forecast, cost per resolved forecast, and incremental Brier skill per USD.

## 7. Cryptographic commitment & Solana attestation

Every forecast record generates a salted SHA-256 `forecast/1` commitment digest; rounds are batched into domain-separated Merkle trees (`0x00`/`0x01`) with compact Solana Memo v2 payloads (`DR1|<round>|<count>|<root>|<deadline>`). See [ATTESTATION_PROTOCOL.md](ATTESTATION_PROTOCOL.md) and [MODEL_REGISTRY.md](MODEL_REGISTRY.md).
