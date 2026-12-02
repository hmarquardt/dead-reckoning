# Observational protocol v1.1 (Phase 1)

**Phase 4 correction.** Historical independent v1 labels are excluded from prospective skill evaluation. A finalized swap contradicted a reported negative. The revised cohort uses exact raw-unit reserve comparisons and event-time evidence. See the [independent scientific validation](SCIENTIFIC_VALIDATION.md) for target-specific prevalence, as-of baselines, uncertainty and cohort eligibility. All historical descriptions below refer to their named protocol versions.


Effective 2026-12-01 UTC. The estimand is the probability of a market event within a fixed horizon for exchange pools observed by Dead Reckoning on Solana mainnet. Report denominators, entry dates, follow-up coverage, protocol version, censoring counts, and uncertainty alongside every rate.

## 1. Population and identity hierarchy (`observatory/identity.py`)

Dead Reckoning enforces an explicit eight-level hierarchy:

`Network (solana-mainnet)` → `TokenMint` → `TradingPool` (`DexProtocol` + `QuoteAsset`) → `Observation` → `CohortMembership` → `LifecycleEvent`

| Concept | Definition and anti-bias control |
|---|---|
| Token mint (`TokenMint`) | Case-sensitive base58 mint account on Solana mainnet. Symbols and names can collide or impersonate canonical assets (`detect_symbol_impersonation`, `find_symbol_collisions`). **Token creation time (`token_created_at`) stays `unknown` (`None`)** until independently verified from a finalized Solana mint initialization transaction. |
| Trading pool (`TradingPool`) | Case-sensitive pool address linked to `base_mint`, `quote_asset`, and `dex`. Multiple venues for one mint are tracked as distinct pools; `aggregate_mint_panel()` deduplicates at slot level (preferring `snapshot` over `discovery`) so neither token count nor USD reserve is ever double-counted. |
| Quote asset (`QuoteAsset`) | Explicitly classified into `native_wrapped_sol` (`wSOL`), `major_stablecoin` (`USDC`, `USDT`, `USD1`, `PYUSD`), `liquid_staking_sol` (`JitoSOL`, `mSOL`), or `exotic_non_canonical`. In the initial 200-pool production sample, 19 distinct quote mints appeared (84.5% `wSOL`, 1.5% `USDC`, 14.0% exotic). |
| DEX protocol (`DexProtocol`) | Classified by venue family: `launchpad_bonding_curve` (`pump-fun`, `meteora-dbc`, `raydium-launchlab`, `stonkfun`), `amm_spot` (`pumpswap`, `raydium`, `meteora-damm-v2`), `clmm_dlmm` (`raydium-clmm`, `meteora-dlmm`, `orca`). |
| Clocks & provenance | Strictly separates `pool_created_at` (provider-reported), `token_created_at` (unknown unless chain-verified), `first_discovered_at` (earliest validated station receipt), `first_admitted_at` (cohort selection timestamp), and scheduled 15-minute `slot`. Disappeared pools remain in `known_pool_count` (`missing_pool_count` incremented) to preserve identity across disappearance and reappearance. |

## 2. Enrollment, stratification, and representativeness (`observatory/sampling.py`)

1. Observe `/new_pools` page 1 every 15 minutes UTC without minimum liquidity, volume, security-score, or trending filters (retaining zero-liquidity and null-reserve pools).
2. Divide UTC into 4-hour blocks (16 slots). Seeded SHA-256 (`DR-frame-v1/`) selects one lottery slot per block and, on Pro, one supplemental page from `2–10` to sample older launches.
3. Stratify previously unseen pools on each sampled page into `unknown` (null reserve), `low` (`<$1,000`), `mid` (`$1,000–<$10,000`), and `high` (`>=$10,000`). Select the lowest `k = min(DR_STRATUM_QUOTA, eligible_n, remaining_capacity)` SHA-256 ranked addresses per stratum (sorted deterministically by stratum name), capped globally by `DR_MAX_MONITORED_POOLS` (default `100`). Record `eligible_n` for every pool; conditional within-frame inclusion probability is `selected_k / eligible_n`.
4. Poll all selected pools every 15 minutes in batches of up to 20 (`batch-<16 hex>`), keeping follow-up within permitted retention (`DR_DATA_HOURS=24` working cache; up to 96h if archive rights are granted).

**Representativeness limitation (empirically measured):** Across the first 9 production slots (200 pools), page-1 turnover was 100% per 15-minute slot, with average pool age at discovery of **87.0s** (max **398.2s** even on supplemental page 10) and `pump-fun` accounting for **76.5%** of discovered pools. Because upstream indexing completeness and inter-slot churn are unobserved, **this sample must never be described as representative of all Solana tokens** without an independently sourced chain-native mint census.

## 3. Versioned deterministic lifecycle classification (`lifecycle/v1.1`, `observatory/lifecycle.py`)

Every pool is classified chronologically using deduplicated slot observations (`L` = `reserve_in_usd`, `T` = `buys_h1 + sells_h1`, `V` = `volume_h1`). Continuous-coverage rules require consecutive 15-minute slots with no inter-receipt gap exceeding `20 minutes` (`max_gap_seconds = 1200`). **Missing observations reset continuous counters and NEVER independently constitute evidence of dormancy or collapse.**

| State (`lifecycle/v1.1`) | Deterministic rule, persistence & hysteresis |
|---|---|
| `newly_observed` | First `<= 2` valid non-distressed observations with non-null liquidity. |
| `emerging` | Early active pool (`L >= $1,000` and `T > 0`, or `$100 <= L < $1,000` with `T > 0` before distress confirmation) without established duration or 2× expansion. |
| `expanding` | Over `>= 4` covered slots (up to 6h), `L >= 2.0 × start_6h`, `L >= $1,000`, and `T > 0` sustained for **2 consecutive slots**. |
| `established` | Healthy active pool (`L >= $10,000`, or `L >= $1,000` with `>= 24` consecutive active slots / 6h) and `T > 0` with no distress or contraction. |
| `contracting` | `L <= 50%` of trailing 6h positive peak for **2 consecutive valid slots**; hysteresis exit requires recovering `>= 65%` of 6h peak. |
| `liquidity_distressed` | **2 consecutive valid slots** with `L < $1,000` OR `L <= 20%` of trailing 24h positive median (requiring 24h covered pre-event history); **hysteresis exit** requires **2 consecutive valid slots** with `L >= $1,250` (+25% buffer) and `> 30%` of 24h median. |
| `dormant` | `T = 0` and `V = 0` across **24 continuous covered slots (6 hours)** with no gap `> 20 min`. Shorter inactivity streaks remain flagged `temporarily_inactive` without triggering dormancy. |
| `operationally_collapsed` | `L < $100`, `T = 0`, and `V = 0` across **96 continuous covered slots (24 hours)** with no gap `> 20 min`. Reversible economic label; gives no evidence of fraud or developer intent. |
| `reviving` | Following confirmed `dormant` or `operationally_collapsed`, `L >= $1,000` and `T > 0` across **4 continuous covered slots (1 hour)**, recording the prior episode. |
| `insufficient_evidence` | Missing scheduled observation, null `reserve_in_usd`, or incomplete activity fields when no stronger confirmed continuous state holds. |

Every snapshot stores independent boolean flags and a human-readable `explanation` citing the exact observed figures and persistence window.

## 4. Censoring, survival analysis, and ecology analytics (`observatory/analytics.py`)

- **First-event Kaplan–Meier survival (`kaplan_meier`):** Supports both time-since-discovery (`entry_time = 0`) and delayed entry / left truncation (`entry_time > 0`) for age-since-pool-creation studies. Computes Greenwood standard errors, Kalbfleisch–Prentice log-log 95% CIs strictly bounded in `[0, 1]`, sensitivity bounds treating censored cases as all-event (`lower`) vs all-surviving (`upper`), and sensitivity sweeps at `0.5×` and `2.0×` distress cutoffs.
- **Age-conditioned survival (`age_conditioned_survival`):** Estimates `P(T > a + h | T > a) = S(a + h) / S(a)` with explicit `n_at_risk_at_age`.
- **Minimum sample-size guards:** Curves and transition rows below `min_sample_size = 10` are explicitly flagged `unstable: true` with a visible warning rather than presented as stable findings.
- **Recurrent vs first-event distinction:** Recurrent lifecycle transitions (including `dormant -> reviving`) are estimated separately via `transition_matrix()` with exact Wilson 95% CIs rather than conflated with first-event survival.
- **Concentration & migration proxies:** Liquidity and transaction concentration use HHI, effective `N`, top-k shares, and Gini across both pools and deduplicated mints. Multi-pool same-mint USD co-movements (`>=50%` loss in pool A, `>=50%` of loss gained in pool B, `>=80%` combined retention over 6h) are explicitly labeled **`co_movement_proxy`** — never directly observed onchain capital transfers.

## 5. Proof of Signal forecasting, independent evidence & correlated evaluation (Phase 2)

- **Scientific readiness audit (2026-12-01, 240 discovered pools / 8 monitored pools):** Confirmed heavy launchpad concentration (`pump-fun` = `185/240` = `77.1%` of page-1 discoveries) and rapid early activity decay (`8/8` monitored pools reached zero `h1` transactions within 2.5 hours). Under 24h CoinGecko retention, **both 24h and 72h licensed horizons are strictly disqualified (`unavailable_retention_exceeded`)** after accounting for 1h feature lookback, 20m settlement tolerance, and 15m cron scheduling.
- **Independent chain-native evidence (`INDEPENDENT_EVIDENCE.md`):** Direct Solana Mainnet PumpSwap AMM observations (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`, `finalized` commitment) provide an independent longitudinal frame storing native token vault balances (`quote_vault_amount`, `base_vault_amount`, `lp_supply`) without mislabeling native reserves as USD.
- **Correlated-observation scoring (`observatory/evaluation.py`):** Overlapping horizons, repeated observations of the same pool, and multiple pools sharing a `base_mint` are **never** treated as independent samples. Forecast leaderboards use proper scoring rules (Brier score, clipped log loss, Murphy reliability/resolution/uncertainty decomposition), cluster-level bootstrap 95% CIs grouped by `base_mint`, and matched-case pairwise comparisons with minimum sample-size (`n >= 20`) and population-overlap (`>= 80%`) guards.
- Full protocol details are in [FORECAST_PROTOCOL.md](FORECAST_PROTOCOL.md), [MODEL_REGISTRY.md](MODEL_REGISTRY.md), [INDEPENDENT_EVIDENCE.md](INDEPENDENT_EVIDENCE.md), and [ATTESTATION_PROTOCOL.md](ATTESTATION_PROTOCOL.md).

## Research basis

- Gandal, Hamrick, Moore, and Vasek, *Abandonment and Resurrection of Cryptocurrencies* ([UCL Discovery](https://discovery.ucl.ac.uk/id/eprint/10133233/)) — motivates modeling dormancy and recurrent revival separately from permanent failure.
- Fantazzini et al., *Crypto-Coins and Credit Risk* ([MDPI](https://www.mdpi.com/1911-8074/15/7/304)) — motivates freezing definitions, reporting threshold sensitivity, and benchmarking against explicit statistical baselines.
