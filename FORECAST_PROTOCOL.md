# Proof of Signal — Forecast Protocol v1.0 (Phase 1)

This specification freezes the point-in-time feature contract, forecast targets, horizons, eligibility rules, resolution semantics, censoring rules, commitment envelope, and scoring rules for Dead Reckoning's Proof of Signal engine (`observatory/features.py` and `observatory/forecast.py`). Production AI inference and Solana devnet/mainnet attestations are deferred to Phase 2.

## 1. Point-in-time feature contract (`features/v1.0`)

Every forecast challenge specifies an exact UTC epoch second `origin_utc` (`t`).
- **Strict receipt-time cutoff:** `cutoff = origin_utc - 120` (2 minutes prior to `t`). Feature construction (`build_point_in_time_features`) filters strictly on `observation.received <= cutoff` and `pool.first_discovered_at <= cutoff`. Slot timestamps are never trusted as availability clocks; backfilled rows and late-arriving observations are invisible until receipt.
- **Origin freshness bound:** The latest valid observation for the pool must satisfy `cutoff - 1200 <= latest.received <= cutoff` (20-minute tolerance). Stale or missing pools are excluded (`ineligible_at_origin`).
- **Frozen feature schema (`PointInTimeFeatureVector`, `features/v1.0`):**
  - Identity & structure: `dex_family`, `quote_asset_class`, `mint_known_pool_count` (as of cutoff), `age_since_discovery_s`, `age_since_pool_creation_s` (nullable).
  - Current snapshot: `liquidity_usd`, `log1p_liquidity`, `price_usd`, `volume_h1_usd`, `buys_h1`, `sells_h1`, `tx_h1`, `buy_ratio_h1`.
  - Covered trajectories: `liquidity_ratio_1h`, `liquidity_ratio_6h`, `liquidity_drawdown_6h`, `tx_ratio_1h`, `consecutive_zero_tx_slots`, `coverage_ratio_1h`, `coverage_ratio_6h`.
  - Lifecycle state as of cutoff: `lifecycle_state` (`lifecycle/v1.1`).

## 2. Horizons and retention-resolvability matrix

| Horizon (`H`) | Expected slots (`15m`) | Resolvable under 24h working cache? | Phase 2 priority |
|---|---|---|---|
| **1 hour** | 4 | **Yes** (`H + 2h <= 24h`, full margin) | Primary (immediate live rounds) |
| **6 hours** | 24 | **Yes** (`H + 2h <= 24h`, full margin) | Primary (immediate live rounds) |
| **24 hours** | 96 | **Borderline** (must settle immediately upon maturity before 24h prune) | Conditional (prefer extended retention) |
| **72 hours** | 288 | **Blocked (`unavailable_retention_exceeded`)** | Deferred until written CoinGecko archive permission or independent onchain frame |

`retention_resolvability(horizon_hours, retention_hours=24)` programmatically prevents issuing unresolvable challenges under active governance bounds.

## 3. Forecast targets, eligibility, and resolution rules

All targets use `RECEIPT_TOLERANCE_SECONDS = 1200` (20-minute receipt tolerance). Negative ever-event labels (`outcome = 0`) strictly require **100% continuous non-null coverage** across `(origin_slot, horizon_slot]` with no inter-receipt gap `> 20 min`; any missing slot yields `status = "censored_incomplete_coverage"` (`outcome = None`) rather than assuming non-occurrence.

| Target ID | Eligibility at `origin_utc` (`t`) | Positive outcome (`1`) | Negative outcome (`0`) |
|---|---|---|---|
| `liquidity_drop_50` | Fresh pre-cutoff obs with `liquidity > 0` | Any valid obs in `(t, t+H]` has `liquidity < 0.5 * L_0` | All `4H` covered slots have non-null `liquidity >= 0.5 * L_0` |
| `inactivity_persists` | Fresh pre-cutoff obs with non-null `tx_h1`, `volume_h1` | Continuous `tx_h1 = 0` and `volume_h1 = 0` across `min(4H, 24)` consecutive covered slots in `(t, t+H]` | Full non-null coverage across `(t, t+H]` without reaching streak threshold |
| `participation_up` | Fresh pre-cutoff obs with non-null `tx_h1` (`T_0`) | First valid obs on/after `t+H` (within 20m) has `tx_h1 >= max(2 * T_0, T_0 + 10)` | Horizon obs valid and below threshold |
| `participation_down` | Fresh pre-cutoff obs with `tx_h1 >= 4` (`T_0`) | First valid obs on/after `t+H` (within 20m) has `tx_h1 <= 0.5 * T_0` | Horizon obs valid and above threshold |
| `distress` | Fresh pre-cutoff obs NOT in `liquidity_distressed` (`lifecycle/v1.1`) | Pool enters `liquidity_distressed` at any slot in `(t, t+H]` | Full coverage across `(t, t+H]` without entering `liquidity_distressed` |
| `revival` | Pool confirmed `dormant` or `operationally_collapsed` at `t` | Pool reaches `reviving` (1h covered `L >= $1,000`, `tx_h1 > 0`) in `(t, t+H]` | Full coverage across `(t, t+H]` without revival |
| `active` | Fresh pre-cutoff obs | First valid obs on/after `t+H` (within 20m) has `L >= $1,000` and `tx_h1 > 0` | Horizon obs valid and not active |

## 4. Immutable commitment & reveal contract

Implemented in `observatory/forecast.py` (`Challenge`, `ModelAdapter`, `commitment`, `verify_reveal`):
- Every model adapter implements `predict(challenge, features) -> int | None`, returning calibrated probability in integer millionths (`0..1_000_000`) or `None` (explicit abstention).
- The canonical envelope contains **only model-owned metadata and the prediction** (`schema: "forecast/1"`, `challenge_id`, `origin_utc`, `horizon_hours`, `target`, `model`, `probability_ppm`, `nonce` [256-bit lowercase hex], `sequence`, `decision_utc` in `[cutoff, origin_utc)`). **Zero raw market values or hashes of licensed provider data enter the envelope.**
- Digest: `SHA-256(b"dead-reckoning/forecast/v1\x00" || canonical_ascii_json)`.
- Verification uses constant-time comparison (`hmac.compare_digest`). Any modification to probability, model revision, horizon, target, or timestamp invalidates the digest.

## 5. Evaluation, scoring, and model training governance

- **No training on licensed data without permission:** Until CoinGecko confirms Question #3 in [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md), all statistical model fitting, walk-forward calibration, and unit tests run strictly on synthetic fixtures or independently sourced onchain data.
- **Proper scoring rules (`observatory/forecast.py`):**
  - **Brier score:** mean squared error over `probability_ppm / 1_000_000` vs binary outcome.
  - **Clipped log loss:** negative log-likelihood clipped strictly to `[1e-6, 1 - 1e-6]`.
  - Report per target and horizon alongside coverage fraction, abstention rate, censored count, and paired mint/block bootstrap confidence intervals against training-only stratum prevalence, persistence, and discrete-time logistic hazard baselines.
- **Phase 2 Solana anchoring:** Batch commitment roots (or single digests) + protocol version + round ID will be anchored via Solana Memo (`devnet` first) using a dedicated signer and verified independently via finalized RPC `blockTime < origin_utc`.
