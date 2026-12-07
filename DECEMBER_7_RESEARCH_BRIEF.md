# Dead Reckoning — December 7 Research and Operational Brief

Read-only operational and scientific assessment conducted as of **2026-12-07T18:22 UTC** (local workstation clock `2026-12-07T12:20-06:00`). No application code, configuration, schedules, infrastructure, or production deployments were modified, and no paid inference was initiated.

All figures below are direct production measurements unless explicitly labeled as hypotheses. Licensed CoinGecko-derived aggregates and independently sourced Solana Mainnet PumpSwap observations are kept strictly separate throughout. No credentials, private endpoints, database identifiers, private licensed observations, or Solana pool/mint entity identifiers appear in this document.

---

## Executive Summary & Operational Scorecard

Since the December 5 research brief (`e7da463`, measured at `2026-12-05T15:56Z`) and the December 5 multi-horizon activation deployment (`aa6e280`, deployed `2026-12-05T16:30Z`), Dead Reckoning has crossed three major scientific milestones:

1. **Multi-horizon prospective forecasting (6h, 24h, 72h) is live and cryptographically attested**, with the first 6h and 24h cohorts matured and settled (zero censoring at 24h; 42/42 multi-horizon rounds Devnet-verified) and the first 72h settlements due tomorrow (`2026-12-08T16:41Z–16:53Z` maturity, ~`17:01Z–17:13Z` settlement).
2. **Sustained transaction coverage jumped from 52.2% to 93.7% post-activation (94.5% trailing 24h)**, proving that the durable coverage queue and witness short-circuiting eliminated burst-demand starvation across 18 of 20 pools.
3. **Autonomous Daily Reckoning editions on December 6 and December 7 now publish substantive original research** (7 findings each, fixing December 5's generic shell gap), complete with permanent 1200×630 PNG social cards, RSS, sitemap, and Open Graph metadata.

At the same time, this assessment surfaced **three concrete, measured engineering defects** (none requiring changes to experimental design or cohorts):
- A single-pool failed-transaction burst on Dec 5–6 interacted with sequential per-signature D1 writes in `forecast-worker/src/coverage.ts`, causing 4–12 minute ticks, **3 missed PumpSwap collection windows** (`2026-12-05T23:00Z`, `2026-12-06T00:15Z`, `2026-12-06T04:15Z`), 2 missed top-of-hour round emissions, and 49 censored 6h drawdown challenges.
- The live public bundle (`publication/live-bundle.json`) hardcodes `"predictions": 0, "abstentions": 0` for every model in `panels.ai_competition.models` (`forecast-worker/src/index.ts` lines 427–428), masking 8,920 issued AI forecasts on the public Proof of Signal surface.
- Hourly rolling regeneration of the current day's licensed edition caused **24 revisions on Dec 6** (`v1.23`, `card_version=24`) and **19 revisions on Dec 7** (`v1.18`, `card_version=19`), stamping `(corrected)` onto routine intraday editions.

### Compact Operational Scorecard (Dec 5 vs Dec 7)

| Surface / Metric | Dec 5 Checkpoint (`15:56Z`) | Dec 7 Assessment (`18:22Z`) | Delta / Status |
|---|---|---|---|
| **CoinGecko ingestion** | Healthy, 0 gaps | **96/96** Dec 5, **96/96** Dec 6, **74/74** Dec 7; 0 gaps; 100% HTTP 200 | **Nominal** |
| **CoinGecko R2 archive** | Active | **476 chunks / 46,890 rows** (7.38 MB); 50/50 verified, **0 unarchived** | **Nominal** |
| **CoinGecko credits (31d / vendor rem.)** | Low utilization | 2,903 reserved / 2,783 vendor used; **497,217 of 500,000** remaining (99.4%) | **Nominal** |
| **PumpSwap collection** | 96/96 (24h), 0 missing | **96/96 trailing 24h**, **74/74 Dec 7**; *but 95/96 Dec 5 & 94/96 Dec 6 (3 missed)* | **Watch (Dec 5–6 incident)** |
| **Solana RPC credits (day / month)** | 960 / 3,994 | **1,243 / 5,000** today (24.9%); **7,270 / 100,000** month (7.3%); 100% HTTP 200 | **Nominal** |
| **Transaction coverage (`txcov/v1`)** | 52.2% binary (24h) | **94.51% binary (24h)**; **93.68%** post-activation (608/649) | **Major improvement (+42.3 pp)** |
| **Multi-horizon rounds (6h / 24h / 72h)** | 0 / 0 / 0 (blocked at 1h) | **18 / 18 / 6** rounds (9+9 AI/conv 6h, 9+9 24h, 3+3 72h); **42/42 verified** | **Activated & maturing** |
| **Devnet attestations (post-fix)** | 9/9 AI verified | **149/149 verified (100.0%)** — 108 conv + 41 AI; 0 timing violations | **Nominal** |
| **AI inference spend** | $0.2467 / $10.00 (2.5%) | **$0.9148 / $10.00** (9.1%); today $0.2664 / $1.00 (26.6%) | **Nominal** |
| **DeepSeek reliability** | 6 consecutive ok | **36/36 ok on Dec 5–7** (0 reasoning tokens; 100% multi-horizon ok) | **Recovered** |
| **Public live bundle freshness** | Age 1,566 s, valid | `independent-public-2026-12-07T18`, age ~360 s (limit 10,800 s), HTTP 200 | **Nominal (UI model-count bug)** |
| **Daily Reckoning publishing** | Dec 5 shell (no findings) | Dec 6 & Dec 7 autonomous, **7 findings each**, 1200×630 PNGs, RSS/sitemap | **Substantive (hourly churn)** |
| **Worker alerts (`ops_alerts`, 72h)** | 0 recent | **0 alerts** since 2026-12-04T00:00Z (`DR_ALERT_WEBHOOK_URL` unset) | **No webhook paging** |

### Git State Reconciliation

- Local `main` and `origin/main` are synchronized at `aa6e280` (*December 5 research activation: 6h/24h/72h forecasts, coverage queue, daily digest, activity counter integrity*) with a clean working tree and no stashes.
- `git fetch --all --prune` updated six remote `dependabot/*` branches (`@types/node` 26.6.11 and `typescript` 7.0.2 across `worker`, `forecast-worker`, and `web`).
- A separate worktree remains checked out on `feat/licensing-activation` at `3c7d154`. No repository files outside this brief were modified.
- Note: `AGENTS.md` is not present in the repository; governance and operational rules were reviewed from `RUNBOOK.md`, `HANDOFF.md`, `DATA_GOVERNANCE.md`, `PHASE_5_3_REPORT.md`, `DECEMBER_5_RESEARCH_BRIEF.md`, and the `aa6e280` activation diff.

---

## 1. Operational Health

### 1.1 CoinGecko Licensed Ingestion (`dead-reckoning-ingest`)

Collection continuity across December 5, 6, and 7 is **100% complete** with zero missing slots, zero failed requests, zero invalid rows, and zero gaps:

| UTC Date | Archived Slots | Working-Store Slots (`checkpoints`) | HTTP 200 Requests | Non-200 Requests | Credits Consumed | Archived Rows |
|---|---:|---:|---:|---:|---:|---:|
| 2026-12-05 | **96 / 96** | pruned (>24h TTL) | 483 | 0 | 483 | 8,007 |
| 2026-12-06 | **96 / 96** | 23 (18:15–23:45Z) | 497 | 0 | 497 | 8,571 |
| 2026-12-07 (through 18:15Z) | **69** (+5 in 1h min-age buffer = 74) | **74 / 74** (00:00–18:15Z) | 379 | 0 | 379 | 6,075 |

- **Health & lease:** `stale = false`, `snapshot_stale = false`, last observation `2026-12-07T18:16:00.406Z`, collector lease held by `cloudflare-worker` (`fencing_token = 2`), average checkpoint lag `57.7 s` (max `82.3 s`).
- **Credit utilization & reconciliation:** `379 / 1,200` daily cap (31.6%), `2,903 / 30,000` local 31-day cap (9.7%), `0` uncertain credits. CoinGecko vendor `/key` reconciliation at `17:15:56Z` reports `2,783` monthly credits used and **`497,217` remaining of 500,000** (99.4% headroom).
- **Retention & R2 archive integrity:** Working-store TTLs are strictly enforced — oldest `observations`, `checkpoints`, and `response_meta` rows are **`24.11 h`** (`8,500` observation rows), and oldest `raw` payload is **`6.11 h`** (`124` blobs). `GET /licensing?verify_archive=1` confirms **50/50** sampled R2 chunks pass SHA-256 digest verification with **`0` mismatches**, **`0` unarchived slots**, and **`0` unarchived rows** across `476` chunks (`46,890` rows, `7.38 MB`).
- **D1 storage:** `dead-reckoning-ingest` is `4.55 MB` (`3,335` read queries / `14,246` write queries / `8.51M` rows read / `63.8k` rows written in 24h).

### 1.2 Independent PumpSwap Collection (`dead-reckoning-forecast`)

| UTC Date | Expected Slots | Observed Slots (`indep_coverage_log`) | Missing Slots | Snapshots Persisted | Min/Avg Coverage Ratio | Collection Lag (avg / max) | Total RPC Calls (All HTTP 200) |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2026-12-05 | 96 | **95** | **1** (`23:00Z`) | 1,900 | 1.00 / 1.00 | 48.5 s / 49.0 s | 1,494 |
| 2026-12-06 | 96 | **94** | **2** (`00:15Z`, `04:15Z`) | 1,880 | 1.00 / 1.00 | 48.5 s / 48.7 s | 1,499 |
| 2026-12-07 (through 18:15Z) | 74 | **74** | **0** | 1,480 | 1.00 / 1.00 | 48.5 s / 48.7 s | 1,243 |

- **Current state (Dec 7):** Healthy and uninterrupted — `stale = false` (`last_independent_snapshot = 2026-12-07T18:15:54.728Z`), **96/96** windows observed in trailing 24h, `0` failed windows in 6h, `0` overdue challenges, `0` duplicate slots, and `100%` HTTP 200 across all `4,236` RPC calls on Dec 5–7 (`0` throttled, `0` blocked endpoints).
- **Dec 5–6 missed-window incident (measured facts + root-cause diagnosis):**
  - **Measured facts:** Three 15-minute windows had zero `indep_coverage_log` rows, zero `indep_snapshots`, and zero `indep_rpc_ledger` calls: `2026-12-05T23:00Z`, `2026-12-06T00:15Z`, and `2026-12-06T04:15Z`. In addition, the `2026-12-06T00:00Z` and `2026-12-06T04:00Z` ticks completed PumpSwap collection (`00:00:48`, `04:00:48`) and initiated transaction-coverage RPC calls, then terminated before emitting `forecast_rounds` or updating `forecast_publication_log`. Adjacent ticks during `2026-12-05T21:00Z` through `2026-12-06T05:00Z` exhibited severe wall-clock delays between slot start and round creation: `254 s` (`21:00Z`), **`726 s` (`00:30Z`, 12.1 minutes!)**, `488 s` (`03:00Z`), and `542 s` (`05:00Z`), despite zero RPC calls exceeding `5,000 ms`.
  - **Measured correlation & mechanism (code-verified):** Exactly during `2026-12-05T20:15Z` to `2026-12-06T05:15Z`, one monitored pool experienced 7 consecutive 1-hour windows with `796–2,566` in-window signatures (`2,000–3,000` signatures scanned per window, predominantly failed Solana transactions; `swaps_found = 0`). In `forecast-worker/src/coverage.ts` (lines 474–527), `classifyOneSignature()` executes a sequential `SELECT` and (when deferred) `INSERT OR IGNORE` against D1 **for every signature one by one** inside a `for` loop. Writing thousands of sequential D1 statements in one Worker invocation explains both the 4–12 minute ticks and the 3 missed subsequent ticks when executions hit Cloudflare Cron limits or overlapped the next schedule. Once that burst subsided after `2026-12-06T05:15Z`, tick elapsed times normalized to `60–112 s` on Dec 7.
- **RPC & AI budget headroom:**
  - Solana RPC: `1,243 / 5,000` daily credits (24.9%), `7,270 / 100,000` monthly credits (7.3%); daily burn has stabilized at ~1,494–1,499 credits/day (~30% of daily cap), projecting ~19,200 monthly credits by Dec 15 (<20% of monthly cap).
  - OpenRouter AI inference: `$0.9148 / $10.00` cumulative (9.1%), `$0.2664 / $1.00` today (26.6%, 65 requests across 13 rounds so far today). At the active multi-horizon cadence (~15 rounds/day ≈ `$0.30/day`), cumulative spend through Dec 15 will stay near ~$3.30 (~33% of the $10 cap).
- **D1 storage & publication freshness:** `dead-reckoning-forecast` is `45.1 MB` (`17,249` reads / `19,272` writes / `35.8M` rows read / `41.2k` rows written in 24h — growth driven primarily by `indep_coverage_signatures` holding `34,624` rows, of which `25,055` are `error` and `9,116` are `deferred`). `forecast_publication_log` logged **159/159 `ok`** refreshes on Dec 5–7 (`0` failures); latest artifact `independent-public-2026-12-07T18` (`28,197` bytes) was generated at `18:15:48Z`.
- **Alerts & stale indicators:** `ops_alerts` has recorded **zero new alerts** since `2026-12-04T00:00Z`. However, two observability caveats exist: (1) `DR_ALERT_WEBHOOK_URL` remains unset (`alert_webhook_configured = false`), and (2) `missing_windows_24h` is a 24h rolling counter that dropped back to `0` on Dec 7, while `/diagnostics.transaction_coverage.demand.queue_24h.oldest_pending_age_s` reports `83,855 s` (~23.3 h) because 17 past-settlement-deadline `partial`/`failed` windows from Dec 5–7 remain in non-terminal statuses even though all 9 genuinely active `planned` windows are only `12.3 min` old (`max_settlement_utc = 2026-12-07T20:04:11Z`).

---

## 2. Multi-Horizon Forecast Evaluation

### 2.1 Horizon Coverage, Maturation, and Upcoming Settlements

All four configured horizons (`1h`, `6h`, `24h`, `72h`) are now actively issuing prospective, cryptographically committed rounds on independent PumpSwap evidence, strictly separated by `feature_version`:

| Horizon | Cohort (`feature_version`) | Lane | Rounds Initiated / Committed / Verified | Target | Total Challenges | Matured | Pending | Pos | Neg | Censored | Scorable (Verified) | Earliest Pending Maturity (UTC) |
|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| **1h** | `features/v1.0` (legacy) | Conv | 15 / 15 / 14 | `quote_reserve_drop_50` | 141 | 141 | 0 | 6 | 125 | 10 | 0 *(excluded)* | — |
| **1h** | `features/v1.0` (legacy) | Conv | 15 / 15 / 14 | `swap_activity_persists` | 141 | 141 | 0 | 2 | 129 | 10 | 0 *(excluded)* | — |
| **1h** | `independent/v2.0` | Conv | 116 / 116 / 115 | `quote_reserve_drop_50` | 1,160 | 1,150 | 20 | 1 | 1,119 | 20 | **1,110** (1 pos) | `2026-12-07 18:04:11` |
| **1h** | `independent/v2.0` | Conv | 116 / 116 / 115 | `swap_activity_persists` | 1,160 | 1,150 | 21 | 23 | 674 | 442 | **693** (23 pos) | `2026-12-07 17:04:10` |
| **1h** | `independent/v2.0` | AI | 26 / 26 / 22 | `quote_reserve_drop_50` | 520 | 520 | 0 | 1 | 479 | 40 | **400** (1 pos) | *(next round 20:00Z)* |
| **1h** | `independent/v2.0` | AI | 26 / 26 / 22 | `swap_activity_persists` | 520 | 520 | 0 | 7 | 240 | 273 | **241** (7 pos) | *(next round 20:00Z)* |
| **6h** | `independent/v3.0` | Conv | 9 / 9 / 9 | `quote_reserve_drop_50` | 90 | 80 | 20 | 0 | 60 | 10 | **60** (0 pos) | `2026-12-07 18:19:16` |
| **6h** | `independent/v3.0` | Conv | 9 / 9 / 9 | `quote_reserve_terminal_drop_50` | 90 | 80 | 20 | 0 | 70 | 0 | **70** (0 pos) | `2026-12-07 18:19:16` |
| **6h** | `independent/v3.0` | AI | 9 / 9 / 9 | `quote_reserve_drop_50` | 180 | 140 | 40 | 1 | 100 | 39 | **101** (1 pos) | `2026-12-07 18:31:20` |
| **6h** | `independent/v3.0` | AI | 9 / 9 / 9 | `quote_reserve_terminal_drop_50` | 180 | 140 | 40 | 1 | 139 | 0 | **140** (1 pos) | `2026-12-07 18:31:20` |
| **24h** | `independent/v3.0` | Conv | 9 / 9 / 9 | `quote_reserve_drop_50` | 90 | 50 | 40 | 0 | 50 | 0 | **50** (0 pos) | `2026-12-07 18:34:02` |
| **24h** | `independent/v3.0` | Conv | 9 / 9 / 9 | `quote_reserve_persistent_distress` | 90 | 50 | 40 | 0 | 50 | 0 | **50** (0 pos) | `2026-12-07 18:34:02` |
| **24h** | `independent/v3.0` | AI | 9 / 9 / 9 | `quote_reserve_drop_50` | 180 | 100 | 80 | **4** | 96 | **0** | **100** (4 pos) | `2026-12-07 18:46:03` |
| **24h** | `independent/v3.0` | AI | 9 / 9 / 9 | `quote_reserve_persistent_distress` | 180 | 100 | 80 | **4** | 96 | **0** | **100** (4 pos) | `2026-12-07 18:46:03` |
| **72h** | `independent/v3.0` | Conv | 3 / 3 / 3 | `quote_reserve_drop_50` | 30 | 0 | 30 | 0 | 0 | 0 | **0** | **`2026-12-08 16:41:11`** |
| **72h** | `independent/v3.0` | Conv | 3 / 3 / 3 | `quote_reserve_persistent_distress` | 30 | 0 | 30 | 0 | 0 | 0 | **0** | **`2026-12-08 16:41:11`** |
| **72h** | `independent/v3.0` | AI | 3 / 3 / 3 | `quote_reserve_drop_50` | 60 | 0 | 60 | 0 | 0 | 0 | **0** | **`2026-12-08 16:53:12`** |
| **72h** | `independent/v3.0` | AI | 3 / 3 / 3 | `quote_reserve_persistent_distress` | 60 | 0 | 60 | 0 | 0 | 0 | **0** | **`2026-12-08 16:53:12`** |

*Note on settlement timestamps:* Longer horizons enforce a `1,200 s` (20-minute) post-maturity finality settlement margin. Thus, the first **72h** conventional cohort matures at `2026-12-08T16:41:11Z` (settles on the `17:15Z` tick) and the first **72h** AI cohort matures at `2026-12-08T16:53:12Z` (settles on the `17:15Z` tick). Note also why 6h `quote_reserve_drop_50` censored 49 challenges (`39` AI + `10` conv) while `quote_reserve_terminal_drop_50` censored `0`: the 3 missing PumpSwap slots on Dec 5–6 pushed 6h slot coverage below the `0.95` threshold (22/24 = 91.7%), whereas terminal drawdown only requires a closing 30-minute snapshot and 24h coverage stayed above `0.95` (94/96 = 97.9% → **0 censored**).

### 2.2 Forecast Counts by Model and Horizon

Total persisted `forecast_records`: **`24,106`** (`22,384` numeric predictions + `1,722` abstentions) across `199` rounds and `4,902` challenges:

- **AI competitors (5 models, `ai_competitor` tier):** `1,880` records each (`9,400` total across 47 AI rounds):
  - `1h` (`independent/v2.0`, 520 challenges × 2 targets = 1,040 per model): `gemini-flash` (`1,040` pred / `0` abst), `openai-mini` (`1,040` / `0`), `claude-haiku` (`961` / `79`), `glm-flash` (`919` / `121`), `deepseek-flash` (`760` / `280`).
  - `6h` (`independent/v3.0`, 180 × 2 = 360 per model): **all 5 models `360` pred / `0` abst** (`100%` completeness).
  - `24h` (`independent/v3.0`, 180 × 2 = 360 per model): **all 5 models `360` pred / `0` abst** (`100%` completeness).
  - `72h` (`independent/v3.0`, 60 × 2 = 120 per model): **all 5 models `120` pred / `0` abst** (`100%` completeness).
- **Conventional baselines (3 models, present on every conventional and AI challenge):**
  - `tier1_persistence` (`v1.0` + `v2.0-mh`): `4,902` pred / `0` abst (`3,642` at 1h; `540` at 6h; `540` at 24h; `180` at 72h).
  - `tier2_ewma_trend` (`v1.0` + `v2.0-mh`): `4,902` pred / `0` abst (`3,642` at 1h; `540` at 6h; `540` at 24h; `180` at 72h).
  - `tier1_liquidity_activity_rules` (`v1.0` + `v2.0-mh`): `3,660` pred / **`1,242` abst** (`696` abst at 1h; `234` at 6h; `234` at 24h; `78` at 72h — abstaining on ~43% of multi-horizon cases where rule prerequisites are unmet).

### 2.3 Matched-Case Scoring (First 24h Settlements and Multi-Horizon Comparison)

Scores below are computed strictly over `independent_evaluation.evaluation_status = 'scorable'` (verified Devnet commitment observed before deadline, non-censored binary outcome, `independent/v2.0` or `independent/v3.0`). Log loss uses probability clipping $\epsilon = 10^{-6}$. Because `tier1_liquidity_activity_rules` abstains on ~50% of scorable multi-horizon cases, its Brier/log-loss are shown alongside `tier1_persistence` recomputed on its exact predicted subset.

#### A. First Completed 24-Hour AI Cohort (`independent/v3.0`, 5 matured rounds, `n = 100` matched across all 5 AI models + persistence + EWMA; **4 positive, 96 negative**, base rate `0.0400`)

**Climatology reference** ($p \equiv 0.04$): **Brier = `0.0384`**, **Log Loss = `0.1679`**.

| Model | Target: `quote_reserve_drop_50` (n, mean $p$ pos/neg, Brier, LL, BSS vs clim, AUROC) | Target: `quote_reserve_persistent_distress` (n, mean $p$ pos/neg, Brier, LL, BSS vs clim, AUROC) |
|---|---|---|
| `ai:deepseek-flash` | n=100 · p=0.020/0.026 · **B=0.0392** · LL=0.1816 · BSS=-0.021 · AUC=0.380 | n=100 · p=0.010/0.011 · **B=0.0393** · LL=0.1952 · BSS=-0.025 · AUC=0.443 |
| `ai:claude-haiku` | n=100 · p=0.018/0.028 · **B=0.0405** · LL=0.1914 · BSS=-0.056 · AUC=0.378 | n=100 · p=0.010/0.013 · **B=0.0395** · LL=0.1964 · BSS=-0.027 · AUC=0.443 |
| `ai:glm-flash` | n=100 · p=0.038/0.051 · **B=0.0467** · LL=0.1990 · BSS=-0.217 · AUC=0.413 | n=100 · p=0.019/0.029 · **B=0.0442** · LL=0.1958 · BSS=-0.152 · AUC=0.417 |
| `ai:gemini-flash` | n=100 · p=0.050/0.089 · **B=0.0579** · LL=0.2346 · BSS=-0.509 · AUC=0.401 | n=100 · p=0.035/0.057 · **B=0.0499** · LL=0.2094 · BSS=-0.300 · AUC=0.453 |
| `ai:openai-mini` | n=100 · p=0.018/0.099 · **B=0.1031** · LL=0.4314 · BSS=-1.685 · AUC=0.456 | n=100 · p=0.015/0.043 · **B=0.0462** · LL=0.2192 · BSS=-0.204 · AUC=0.454 |
| `tier1_persistence` | n=100 · p=0.067/0.134 · **B=0.0760** · LL=0.2757 · BSS=-0.978 · AUC=0.375 | n=100 · p=0.035/0.080 · **B=0.0564** · LL=0.2258 · BSS=-0.469 · AUC=0.375 |
| `tier2_ewma_trend` | n=100 · p=0.205/0.241 · **B=0.0899** · LL=0.3495 · BSS=-1.341 · AUC=0.375 | n=100 · p=0.112/0.137 · **B=0.0568** · LL=0.2418 · BSS=-0.478 · AUC=0.375 |
| `tier1_liquidity_activity_rules`* | n=50 · p=0.318/0.392 · B=0.2006 *(pers=0.1474)* · LL=0.6000 · AUC=0.391 | n=50 · p=0.176/0.243 · B=0.1273 *(pers=0.1116)* · LL=0.4217 · AUC=0.391 |

*All 50 scorable conventional-lane 24h challenges resolved negative (`0` positives; persistence Brier `0.0485` on drawdown, `0.0233` on persistent distress) because the conventional lane samples 10 pools/round and excluded the single collapsing pool.*

#### B. 1-Hour and 6-Hour Matched Scorable Cohorts (Selected Summary)

- **1h AI `swap_activity_persists`** (`n = 241`, **7 pos / 234 neg**, base rate `0.0290`, climatology Brier `0.0282`, LL `0.1314`; strict 7-model intersection `n = 198`, 6 pos):
  - AI competitors: Brier `0.0287` (`glm-flash`) to `0.0360` (`openai-mini`), LL `0.1345–0.1822` — all beat `tier1_persistence` (`B = 0.0428`, `LL = 0.2129`) and `tier2_ewma_trend` (`B = 0.1851`), **yet all have negative BSS vs climatology (`-0.018` to `-0.278`) and weak/flat discrimination (`AUROC 0.464–0.661`; DeepSeek emitted constant `p = 0.0500`, `AUROC = 0.500`)**.
  - `tier1_liquidity_activity_rules`: **`AUROC = 0.970`** (`mean_p(pos) = 0.6049` vs `mean_p(neg) = 0.2357`), yet **worse Brier (`0.0687`)** because of upward base-rate miscalibration. The same pattern replicates in the larger **1h conventional `swap_activity_persists` cohort** (`n = 693`, **23 pos / 670 neg** across 3 pools; `rules` subset `n = 487`, 23 pos): `tier1_liquidity_activity_rules` achieves **`AUROC = 0.921`** (`mean_p(pos) = 0.5524` vs `0.2133`) but Brier `0.0579` vs matched persistence `0.0556` (full persistence `0.0457`, climatology `0.0321`).
- **1h AI `quote_reserve_drop_50`** (`n = 400`, **1 pos / 399 neg**, climatology Brier `0.0025`): AI Brier `0.0044–0.0202` vs persistence `0.1232` (`p ≡ 0.35`); all `BSS_vs_clim < -0.76`.
- **6h AI `quote_reserve_drop_50`** (`n = 101`, **1 pos / 100 neg**, climatology Brier `0.0098`) and **`quote_reserve_terminal_drop_50`** (`n = 140`, **1 pos / 139 neg**, climatology Brier `0.0071`): `deepseek-flash`, `claude-haiku`, and `glm-flash` score Brier `0.0073–0.0103` (beating persistence `0.0180–0.0271`), while `gemini-flash` (`0.0261–0.0346`) and `openai-mini` (`0.0199–0.0296`) underperform persistence. Every model has `BSS_vs_clim < 0`.

### 2.4 Critical Sample-Size Limitations & Why No Skill Claim Is Warranted

**No predictive skill is claimed for any model at any horizon.** Three measured limitations prohibit skill claims:

1. **Extreme single-event pseudoreplication ($N_{\text{eff}} = 1$ for drawdowns):** Every single post-activation positive drawdown event — 1 at 1h AI (`2026-12-06T08:15Z`), 1 at 6h AI (`06:30Z`), and **all 4 at 24h AI** (`2026-12-05T16:51Z` through `2026-12-06T06:47Z`) — comes from **`distinct_pools = 1`** (overlapping forecast windows observing the same single pool's collapse). Likewise, all 7 AI-lane `swap_activity_persists` positives come from **`distinct_pools = 1`** (and all 23 conventional positives from **`distinct_pools = 3`**).
2. **Universal negative Brier Skill Score vs. climatology:** Across every scorable cohort with positives, **every AI and conventional model has `BSS < 0` relative to the empirical base rate**. Lower Brier scores relative to `tier1_persistence` reflect base-rate conservatism (predicting 1–5% vs persistence's 7–35%), not event discrimination.
3. **Negative discrimination on the 24h collapse:** Every model assigned a *lower* probability to the collapsing pool than to the 96 non-collapsing cases (`AUROC 0.375–0.456`).

### 2.5 AI Competitor Operational Assessment (All 5 Models)

Across `47` AI rounds (`235` scheduled model requests + `1` historical diagnostic = `236` total requests; `36` rounds on Dec 5–7):

| Model | Dec 5–7 (`ok / reqs`) | All-Time (`ok / reqs`) | Invalid / Error Detail (All-Time) | Abstentions (1h / MH) | Mean Latency | Total Cost | Dec 5–7 Reasoning Tokens |
|---|---:|---:|---|---:|---:|---:|---:|
| `google/gemini-3.5-flash-lite` | **36 / 36** | **47 / 47** | None | 0 / 0 | 2,861 ms | $0.2523 | 0 |
| `openai/gpt-5.4-mini` | **36 / 36** | **47 / 47** | None | 0 / 0 | 3,034 ms | $0.4242 | 0 |
| `anthropic/claude-haiku-5.5` | **36 / 36** | 46 / 47 | 1 pre-Dec 3 `empty_content` | 79 / 0 | 3,029 ms | $0.1000 | 38,365 |
| `deepseek/deepseek-v4.1-flash` | **36 / 36** | 40 / 47 | 6 pre-Dec 4 reasoning starvation + 1 Dec 4 `08:01Z` empty envelope | 280 / 0 | 2,969 ms | $0.0432 | **0** |
| `z-ai/glm-5.3-flash` | **34 / 36** | 44 / 47 | 1 Dec 2 `empty_content`; **2 new Dec 6 `16:06Z` & `20:01Z` `duplicate_case` on 1h** | 121 / 0 | 2,973 ms | $0.0778 | 10,895 |

- **Multi-horizon response completeness:** **105 / 105** (`100.0%`) across all 21 multi-horizon AI rounds (9 × 6h, 9 × 24h, 3 × 72h), with **zero abstentions** from any AI competitor.
- **Attestation eligibility:** 43 of 47 AI rounds carry verified Devnet attestations (`100%` of the 41 post-fix rounds, including **21/21** multi-horizon AI rounds). The 4 unverified rounds are strictly pre-Dec 4 `01:00Z` historical expiries.

---

## 3. Transaction Coverage

### 3.1 Did December 5's Coverage Gain Become Sustained?

**Yes — decisively.** Binary resolution on `swap_activity_persists` (`independent/v2.0`) rose from **18.23%** pre-Dec 4, to **57.18%** under the Dec 4 8-call slice alone (52.2% in the Dec 5 brief's 24h window), to **93.68% sustained** across the entire post-activation epoch (`2026-12-05T16:30Z` → `2026-12-07T18:15Z`), and **94.51%** over the trailing 24 hours:

| Coverage Epoch | Swap Challenges | Resolved Positive | Resolved Negative | Censored | Pending | Binary Resolution Rate |
|---|---:|---:|---:|---:|---:|---:|
| Pre-Dec 4 (`< 2026-12-04T15:55Z`) | 620 | 3 | 110 | 507 | 0 | **18.23%** |
| Dec 4 slice only (`Dec 4 15:55Z → Dec 5 16:30Z`) | 390 | 5 | 218 | 167 | 0 | **57.18%** |
| **Post-Dec 5 durable queue (`≥ Dec 5 16:30Z`)** | **670** | **22** | **586** | **41** | **21** | **93.68%** (608/649) |
| *Trailing 24h (`txcov/v1` snapshot)* | *364 settled* | *16* | *328* | *20* | *—* | **94.51%** (344/364) |

### 3.2 Completeness Distribution, Backlog Age, and Queue Health

Across post-activation `txcov/v1` windows (`window_start ≥ 2026-12-05T16:30Z`, `660` windows):

| Window Status | Count | Avg Attempts (Max) | Avg Pages | Avg Sigs in Window | Avg Txs Fetched | Swaps Found | Age Range | Past `max_settlement_utc` |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| `complete` | 587 | 1.06 (3) | 1.00 | 0.1 | 0.06 | 0 | 12m – 48.2h | — |
| `witnessed_positive` | 46 | 1.15 (4) | 0.83 | 6.6 | 2.39 | 46 | 57m – 48.2h | — |
| `planned` *(active queue)* | 9 | 0.00 (0) | 0.00 | 0.0 | 0.00 | 0 | **12.3m – 12.3m** | **0** |
| `partial` *(historical expired)* | 13 | 3.08 (4) | 1.69 | **814.9** | 8.31 | 0 | 3.2h – 46.2h | **13** |
| `failed` *(1 recent, 4 expired)* | 5 | 1.80 (4) | 1.00 | **637.6** | 2.00 | 0 | 1.2h – 45.2h | **4** |

- **Queue backlog health:** Active backlog is minimal — only `9` newly matured `planned` windows (`12.3 min` old, settlement deadline `20:04:11Z`) and `1` recent `failed` window (`72.4 min` old, still within its 2h settlement window). The `/diagnostics` figure `oldest_pending_age_s = 83,855 s` is a **reporting artifact**: the `17` past-deadline `partial`/`failed` rows are never transitioned to a terminal `expired` status, so they continue inflating the pending-age metric even after their challenges have already been censored.
- **Short-circuit efficiency:** Witness short-circuiting resolved `46` positive windows with an average of `0.83` RPC pages (often `0` RPC calls when an overlapping window already recorded a witness).

### 3.3 Pool-Level Disparities and Systematic Sampling Bias (Informative Censoring)

Post-activation swap challenge outcomes (`649` settled across `20` anonymized pools) are **sharply polarized**:

| Pool Tier (Anonymized) | Pools | Settled Swap Challenges | Positive | Negative | Censored | Binary Resolution Rate | Share of All Censoring |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Quiet pools (100% resolved)** | **14** | 410 | 0 | 410 | **0** | **100.0%** | 0.0% |
| **Low-censoring pools** | **4** | 174 | 0 | 170 | **4** | **90.0–98.2%** | 9.8% |
| **Busiest active pool (Pool #1)** | **1** | 55 | **22** | 6 | **27** | **50.9%** | **65.9%** |
| **Error-flood pool (Pool #11, AI-only)** | **1** | 10 | 0 | 0 | **10** | **0.0%** | **24.4%** |

**Measured proof of informative censoring (systematic sampling bias):** Two of 20 pools produce **90.2% (37/41)** of all post-activation censoring. Quiet pools resolve negative at 98–100% (1 page, ~0.06 tx fetches), whereas Pool #1 — which accounts for **100% (22/22)** of all post-activation positive swap outcomes — censors **49.1%** of its windows, and Pool #11 censors **100%** due to `~800–2,500` failed Solana transactions per window. Therefore, censoring is strongly non-random (MNAR/MAR conditioned on activity): the resolved positive rate (`22/608 = 3.6%`) **systematically underestimates** true panel swap incidence, and any downstream swap-rate statistic must disclose pool-stratified censoring bounds.

---

## 4. Cryptographic Integrity

### 4.1 Reconciliation of All Commitments (Pre-Fix vs. Post-Fix)

All `199` forecast rounds (`152` conventional, `47` AI) have corresponding `forecast_commitments` rows (`0` missing commitments):

| Epoch | Lane | Verified | Expired | `finalized_unverified` | Pending / Late / Failed | Block After Deadline | Observed After Deadline | Min / Avg Headroom Before Deadline |
|---|---|---:|---:|---:|---:|---:|---:|---|
| **Pre-fix** (`< 2026-12-04T01:00Z`) | Conventional | 42 | 1 | 1 | 0 | 0 | 2 *(1 exp, 1 late obs)* | 15 s / 52.3 s |
| **Pre-fix** (`< 2026-12-04T01:00Z`) | AI | 2 *(pilots)* | 4 | 0 | 0 | 0 | 4 *(expired)* | 561 s / 565.0 s |
| **Post-fix** (`≥ 2026-12-04T01:00Z`) | **Conventional** | **108 / 108 (100%)** | **0** | **0** | **0** | **0** | **0** | **100 s / 135.5 s** |
| **Post-fix** (`≥ 2026-12-04T01:00Z`) | **AI** | **41 / 41 (100%)** | **0** | **0** | **0** | **0** | **0** | **550 s / 565.2 s** |
| **Total All-Time** | **Both lanes** | **193** | **5** | **1** | **0** | **0** | **6 (all pre-fix)** | — |

- **Zero new failures since December 4 `01:00Z`:** Every single post-fix commitment (`149/149`), including all `42` multi-horizon rounds (`6h`, `24h`, `72h`), finalized and was observed on Solana Devnet strictly before its committed deadline (`100–569 s` of headroom).
- **Historical evidence preserved:** The 5 pre-fix expiries and 1 pre-fix `finalized_unverified` record remain untouched and excluded from `scorable` evaluation (`evaluation_status = 'unverified_round'`).

### 4.2 Inclusion-Proof Completeness and Independent Devnet Verification

- **Database completeness:** Across all `199` commitments and `24,106` `forecast_records`:
  - `199 / 199` match `forecast_commitments.leaf_count == COUNT(forecast_records)` exactly (`0` mismatches).
  - `199 / 199` have contiguous `1..N` leaf sequences and `0` duplicate `commitment_digest` values.
  - `24,106 / 24,106` records carry valid 64-hex `commitment_digest`, valid 64-hex `evidence_hash`, and non-empty `nonce_hex` (`0` nulls/malformed).
  - `199 / 199` carry valid 64-hex `merkle_root` and `DR1|...` memo payloads.
- **Independent end-to-end spot verification (read-only against `api.devnet.solana.com`):** Rebuilding the Merkle tree in Python (`observatory.attestation.build_merkle_batch`) from persisted `forecast_records.commitment_digest` and fetching the finalized Devnet transaction confirmed exact **Merkle root equality, memo payload byte-equality, valid inclusion proofs, and temporal precedence** across all four horizons:
  - `ai-1796659200-1h` (1h, 320 leaves): Devnet slot `530515517`, headroom `569 s`, root & memo exact match.
  - `ai-1796667300-6h` (6h, 320 leaves): Devnet slot `530549620`, headroom `560 s`, root, memo & inclusion proofs (`first`/`mid`/`last`) exact match.
  - `ai-1796646600-24h` (24h, 320 leaves): Devnet slot `530463260`, headroom `555 s`, root & memo exact match.
  - `ai-1796604300-72h` (72h, 320 leaves): Devnet slot `530287054`, headroom `566 s`, root & memo exact match.
- **Public vs. private proof scope:** The public Receipt Book (`publication/live-bundle.json`) transparently discloses that on-chain Devnet memos, Merkle roots, leaf counts, and deadlines are publicly verifiable, while individual per-forecast inclusion proofs remain private in D1 until post-horizon reveal/export.

---

## 5. Autonomous Publishing

### 5.1 Verification of December 6 and December 7 Editions

Both December 6 and December 7 editions were **autonomously generated and published without operator intervention** and are **substantive original research reports** (closing the generic-shell gap identified on December 5):

| Check | `2026-12-06` Edition | `2026-12-07` Edition |
|---|---|---|
| **Dated public URL** | `/daily-reckoning/2026-12-06` → **HTTP 200** | `/daily-reckoning/2026-12-07` → **HTTP 200** |
| **R2 artifact** | `publication/editions/2026-12-06.json` (11,696 B, HTTP 200) | `publication/editions/2026-12-07.json` (11,004 B, HTTP 200) |
| **Initial autonomous publish** | `2026-12-06T00:00:49.799Z` (registry `00:07:07Z`) | `2026-12-07T00:00:49.660Z` (registry `00:07:07Z`) |
| **Substantive research content** | **7 original findings** (`findings` + `findings_detail`, 4 limitations, observation windows, CoinGecko + GeckoTerminal attribution) | **7 original findings** (`findings` + `findings_detail`, 4 limitations, observation windows, CoinGecko + GeckoTerminal attribution) |
| **Headline (`findings[0]`)** | *"Matched licensed pools show 4 liquidity halving(s) across 10 paired pools (median ratio 1.0063)"* | *"Matched licensed pools show 6 liquidity halving(s) across 12 paired pools (median ratio 0.6173)"* |
| **Latest social card** | `/og/edition-2026-12-06-v24.png` → 200, `image/png`, **1200×630**, 172,549 B | `/og/edition-2026-12-07-v19.png` → 200, `image/png`, **1200×630**, 172,325 B |
| **Historical v1 card preserved** | `/og/edition-2026-12-06-v1.png` → **HTTP 200** (159,455 B) | `/og/edition-2026-12-07-v1.png` → **HTTP 200** (171,173 B) |
| **OG / Twitter metadata** | Route-specific title, description, canonical URL, 1200×630 `og:image`, `summary_large_image` | Route-specific title, description, canonical URL, 1200×630 `og:image`, `summary_large_image` |
| **Synthetic flag / boundary** | `synthetic_draft = false`, zero base58 entity IDs, ticket #26850 provenance stamped | `synthetic_draft = false`, zero base58 entity IDs, ticket #26850 provenance stamped |

### 5.2 Syndication Consistency & Measured Publishing Defect

- **Index, RSS, sitemap, and historical preservation:** `/api/editions`, R2 `publication/editions/index.json`, `/rss.xml`, and `/sitemap.xml` are **100% consistent** across all five editions (`2026-12-03` through `2026-12-07`, all HTTP 200, all cards 1200×630 PNG). All 7 primary routes (`/`, `/atlas`, `/proof-of-signal`, `/receipts`, `/daily-reckoning`, `/methodology`, `/about`) return HTTP 200. (Note also that Dec 5 was updated to `v1.1` / `card_version=2` with substantive findings at `2026-12-05T16:37Z`.)
- **Measured defect — hourly revision churn & misleading `(corrected)` label:** Because `worker/src/research.ts` refreshes the current UTC day's digest every hour on the same slug, the dynamic figures change every hour, incrementing `revisions` and `card_version` 24 times per day (`v1.0` → `v1.23` on Dec 6; `v1.0` → `v1.18` on Dec 7). Because the web card renderer interprets `revisions > 1` as a correction, **every edition's `og:image:alt` and social card badge displays `(corrected)`** after `01:07 UTC`, conflating routine intraday refreshes with factual errata. (Minor polish: RSS `<enclosure length="0"/>` and singular/plural phrasing `"halving(s)"`.)

---

## 6. Emerging Scientific Findings (Independent Evidence)

1. **Calibration-versus-Discrimination Paradox Across All Horizons (Negative Skill Result — *New Finding*)**
   - **Observation:** Every AI and conventional model exhibits a **negative Brier Skill Score relative to empirical climatology (`BSS < 0`)** across all scorable horizons (`1h`, `6h`, `24h`). Apparent Brier/log-loss wins by AI models over `tier1_persistence` come strictly from lower base-rate conservatism, not event discrimination; conversely, the only model showing strong rank discrimination on 1h swap activity (`tier1_liquidity_activity_rules`) loses on Brier score due to upward miscalibration.
   - **Supporting measurement:** On 24h `quote_reserve_drop_50` (base rate `0.04`, climatology Brier `0.0384`), AI models score `0.0392–0.1031` (`BSS -0.021` to `-1.685`) with **`AUROC 0.378–0.456`** (assigning *lower* risk to the collapsing pool than to non-collapsing pools). On 1h `swap_activity_persists`, `tier1_liquidity_activity_rules` reaches **`AUROC = 0.970`** (AI lane, `n = 241`, 7 pos) and **`0.921`** (conventional lane, `n = 487`, 23 pos) while scoring worse Brier (`0.0687`, `0.0579`) than flat AI predictions (`0.0287–0.0360`, `AUROC 0.464–0.661`).
   - **Sample size:** `100` scorable 24h AI challenges (4 pos from 1 pool); `241` AI + `693` conv scorable 1h swap challenges (7 pos / 1 pool; 23 pos / 3 pools).
   - **Limitations:** Effective independent event count for drawdowns is $N_{\text{eff}} = 1$; uncalibrated rules and small positive counts prevent generalization.

2. **First 24-Hour Multi-Horizon Settlements Confirm Non-Reverting Collapse (*Confirms & Extends Dec 5 Observation*)**
   - **Observation:** Extending from the Dec 5 68h observational window to the first prospectively attested 24h forecast settlements, **100% of 24h `≥50%` native quote-reserve drawdowns persisted through the 6-hour closing persistence window** (`4/4` `quote_reserve_drop_50` positives also resolved positive on `quote_reserve_persistent_distress`, `0` recoveries to `≥80%`).
   - **Supporting measurement:** Across `71.75 h` (`5,700` post-epoch snapshots), `1` of `20` pools suffered a `≥50%` drawdown (`persistent_collapses = 1`, `observed_recoveries_80pct = 0`, `zero_quote_raw_observations = 0`), producing `4/4` concordant 24h persistent-distress positives and `1/1` concordant 6h terminal-drop positive.
   - **Sample size:** `100` matured 24h AI challenges (`5` rounds × `20` pools), `140` matured 6h AI challenges, `5,700` post-epoch snapshots, **`1` distinct collapsing pool**.
   - **Limitations:** A single collapse event cannot distinguish "recoveries are rare" from "recoveries never occur"; 72h settlements (starting Dec 8) and broader panels are required.

3. **Systematic Informative Censoring in Transaction Verification (*Extends Dec 5 Finding with Proof of Concentration*)**
   - **Observation:** Raising transaction coverage from `52.2%` to `93.7%` eliminated scheduling-driven censoring across quiet pools (`14/20` pools at `100.0%` binary resolution) and exposed that residual censoring is **structurally concentrated in active and bot-spammed pools**, proving non-random (informative) censoring.
   - **Supporting measurement:** `2` of `20` pools generate **`90.2%` (`37/41`)** of all post-activation censoring: Pool #1 (`50.9%` binary resolved, `27` censored) accounts for `100%` (`22/22`) of resolved swap positives, while Pool #11 (`0.0%` resolved, `10/10` censored) absorbs `800–2,566` failed transactions/hour with `0` swaps found.
   - **Sample size:** `649` settled post-activation `swap_activity_persists` challenges across `20` pools (`34,624` classified signatures).
   - **Limitations:** True swap rate in censored windows of Pool #1 and Pool #11 is unobserved; point estimates of panel activity are strictly lower bounds.

4. **Reserve Immobility Intensified Across the 71.75-Hour Panel While Activity-Counter Integrity Was Repaired (*Confirms Dec 5 + Methodological Verification*)**
   - **Observation:** Over the trailing `71.75 h` window (`2026-12-04T18:30Z` → `2026-12-07T18:15Z`), **`12 of 20` monitored pools (`60%`) showed zero native quote-reserve changes** (median unchanged run `71.75 h`, up from `10/20` over 68h on Dec 5). Migration `0013` successfully separated `6,633` legacy zero-defaulted rows (`legacy_unmeasured_zero`) from `3,920` new rows explicitly marked `unavailable_not_sampled` (`NULL` observed counters).
   - **Supporting measurement:** `5,700` post-epoch snapshots across `20` pools; `mean_end_to_start_ratio = 0.9405`, `median = 1.0000`.
   - **Sample size:** `20` pools, `285` snapshots/pool (`0` gaps in trailing 24h; `3` missed slots on Dec 5–6).
   - **Limitations:** Single discovery epoch (`2026-12-02`); vault immobility does not rule out zero-net-change round-trip trades without `txcov/v1` verification.

5. **On-Chain Failed-Transaction Bursts Couple Signature Indexing to Observatory Continuity (*New Operational-Empirical Finding*)**
   - **Observation:** High-frequency failed Solana transactions (`25,055` of `34,624` archived signatures = `72.4%` error rate) targeting a single long-tail pool can exhaust sequential database write budgets even when RPC call/credit budgets remain well within cap (`100%` HTTP 200, `<30%` daily credit cap).
   - **Supporting measurement:** `7` consecutive windows on Pool #11 (`2026-12-05T20:15Z` → `2026-12-06T05:15Z`, `796–2,566` in-window signatures each) coincided with tick durations spiking to `254–726 s`, `3` missed PumpSwap collection slots, and `49` censored 6h drawdown challenges.
   - **Sample size:** `266` scheduled 15-minute ticks (`Dec 5–7`), `7` burst windows on `1` pool.
   - **Limitations:** Exact Cloudflare Worker termination logs are not persisted in D1; the causal chain from sequential D1 writes in `coverage.ts` to the 3 missed ticks is inferred from exact timestamp coincidence plus code-path verification.

---

## 7. Hackathon Readiness Assessment (Deadline: December 15, 2026, 23:59 UTC)

With **8 days and ~5.5 hours remaining** until submission:

| Dimension | Readiness | Assessment |
|---|---|---|
| **Scientific contribution** | **Strong** | Genuine multi-horizon prospective benchmark, informative censoring proof, calibration-vs-discrimination negative result, and clean licensed-vs-independent ecology separation. |
| **Production reliability** | **Good (1 latent risk)** | CoinGecko 100% complete; PumpSwap 100% on Dec 7; 100% HTTP 200 RPC; budgets <10–30%. Latent risk: unbatched signature D1 loop in `coverage.ts` caused 3 missed slots on Dec 5–6. |
| **Public demonstration** | **Good (2 visible bugs)** | All 7 routes + 5 dated editions + live 1200×630 cards + RSS/sitemap live at `deadreckoning.elasticbanana.com`. **Defects:** `live-bundle.json` shows `predictions: 0, abstentions: 0` for all 5 AI models; daily editions carry `(corrected)` after 01:00 UTC. |
| **Reproducibility** | **Strong** | Full offline test suites, deterministic schemas/migrations (`0001–0013`), `observatory` Python workbench, explicit cohort/feature versioning (`v2.0`, `v3.0`). |
| **Cryptographic verification** | **Excellent** | **149/149 (100%)** post-fix Devnet verification across all 4 horizons, exact Merkle root & inclusion-proof reconstruction verified independently, zero timing violations. |
| **Licensing compliance** | **Excellent** | Ticket #26850 owner-approved interpretation explicitly stamped (`explicit_written_approval_claimed: false`), 6h/24h working TTL enforced, 0 unarchived rows, zero raw redistribution, zero CoinGecko data in AI or Devnet lanes. |
| **Documentation** | **Strong (minor drift)** | `RUNBOOK.md`, `DATA_GOVERNANCE.md`, `METHODOLOGY.md`, `EDITION_AUTOMATION.md`, and dated research briefs are thorough; `HANDOFF.md` is still from Phase 4 (Dec 2) and `RUNBOOK.md` still notes `dead-reckoning-web` as "NOT deployed publicly yet" in section 1 despite Phase 4.2 launch notes later in the file. |
| **Submission narrative** | **Ready to draft** | Strong, honest scientific story ("proving a negative, informative censoring, multi-horizon persistence, and why beating persistence on Brier score is not predictive skill"), pending Dec 8–14 72h settlements. |

### Evidence Expected to Mature Before December 15, 2026 (`23:59 UTC`)

At current schedules (without changing the experiment):
- **72h horizon (`independent/v3.0`):** First settlements begin **`2026-12-08T17:15Z`** (from Dec 5 activation). By Dec 15 `23:59Z`, **~7–8 daily 72h cohorts** (~`420–480` AI + `210–240` conventional = `630–720` total 72h challenges) will have matured and settled.
- **24h horizon (`independent/v3.0`):** ~`32` additional 6-hourly cohorts (~`1,280` AI + `640` conventional challenges) will settle, bringing total matured 24h challenges to **~2,200+**.
- **6h horizon (`independent/v3.0`):** ~`32` additional cohorts (~`1,920` challenges), bringing total matured 6h challenges to **~2,300+**.
- **1h horizon (`independent/v2.0`):** ~`192` conventional + `48` AI rounds (~`3,840` additional challenges) with `~94%` binary swap coverage.
- **Daily Reckoning editions:** `8` additional autonomous editions (`2026-12-08` through `2026-12-15`), creating a 13-day continuous autonomous archive (`Dec 3–15`).
- **Budget check through Dec 15:** CoinGecko ~`7k / 500k` credits (~1.4%); Solana RPC ~`19k / 100k` (~19%); AI inference ~`$3.30 / $10.00` (~33%). No budget ceiling will be approached.

### Prioritized Outstanding Work

| Priority | Item | Classification |
|---|---|---|
| **1** | Fix hardcoded `predictions: 0, abstentions: 0` per AI model in `publication/live-bundle.json` (`forecast-worker/src/index.ts:427–428`) | **Submission Blocker** *(visible factual error on live judge-facing Proof of Signal page)* |
| **2** | Batch/cap `indep_coverage_signatures` D1 lookups/inserts in `forecast-worker/src/coverage.ts` so a single pool's error-tx burst cannot stall a 15m tick or drop PumpSwap collection slots during the final 8 days | **Important Improvement** *(protects 72h/24h/6h settlement completeness before Dec 15)* |
| **3** | Decouple routine hourly digest updates from `(corrected)` card/alt labeling (freeze daily editions once/day or reserve `(corrected)` strictly for `corrections.length > 0`) | **Important Improvement** *(eliminates 24 cards/day churn and misleading `(corrected)` badge)* |
| **4** | Update `README.md` / `HANDOFF.md` / `RUNBOOK.md` top summary to reflect live public deployment, multi-horizon activation, and final hackathon submission narrative | **Important Improvement** *(judge comprehension & doc accuracy)* |
| **5** | Configure `DR_ALERT_WEBHOOK_URL` so missed windows or attestation failures page an operator | **Important Improvement** |
| **6** | Exclude past-`max_settlement_utc` `partial`/`failed` windows from `oldest_pending_age_s` (or mark them `expired_unsettled`) | **Optional Enhancement** *(diagnostic hygiene)* |
| **7** | Polish RSS `<enclosure length>` byte size, `"halving(s)"` pluralization, and review `dependabot/*` PRs post-hackathon | **Optional Enhancement** |

---

## Final Recommendation: **INTERVENE** (Targeted, Non-Experimental Engineering Fixes Only)

**Recommendation:** **INTERVENE** with three tightly scoped, non-experimental engineering fixes, while **strictly preserving the ongoing scientific experiment untouched** (do not alter the 20-pool panel, target definitions, horizon schedules, AI model roster, prompts, or non-skill-claim posture).

### Exact Problems and Proposed Remedies (Not Implemented Here)

1. **Public AI model counts hardcoded to zero (`Submission Blocker`)**
   - **Exact problem:** `forecast-worker/src/index.ts` lines `422–430` construct `panels.ai_competition.models` with hardcoded `predictions: 0` and `abstentions: 0`, so the live public `publication/live-bundle.json` displays `0` predictions for every AI competitor despite `8,920` issued AI forecasts.
   - **Proposed remedy:** Query `forecast_records` grouped by `model_id` (mapping `ai:<slot>` to `AI_ROSTER` `model_id`) inside `publishIndependentSnapshot()` and populate true `predictions` and `abstentions` counts per model. Add a unit test asserting non-zero per-model counts in `forecast-worker/tests/`. Zero impact on D1 schemas or ongoing forecasts.

2. **Sequential per-signature D1 writes causing multi-minute ticks and dropped slots (`Important Improvement`)**
   - **Exact problem:** In `forecast-worker/src/coverage.ts` lines `474–527`, `classifyOneSignature()` executes one `SELECT` and one `INSERT OR IGNORE` per signature sequentially. When one pool received `796–2,566` failed Solana transactions in a 1h window on Dec 5–6, ticks ran up to `726 s`, causing `3` missed PumpSwap collection windows, `2` missed round emissions, and `49` censored 6h drawdown challenges.
   - **Proposed remedy:** Batch signature cache lookups (`IN (...)` in chunks of ≤100) and batch writes (`db.batch()`), and stop persisting individual `deferred`/`error` signatures to `indep_coverage_signatures` beyond a small per-window diagnostic cap (retaining exact aggregate counts on `indep_coverage_windows`). This preserves `txcov/v1` resolution and censoring semantics identically while bounding tick D1 round-trips and D1 storage growth (`45.1 MB`).

3. **Hourly edition revision churn and misleading `(corrected)` social-card label (`Important Improvement`)**
   - **Exact problem:** `worker/src/research.ts` updates `publication/editions/<today>.json` every hour with rolling metrics, generating up to 24 card versions per UTC day (`v1.23` on Dec 6, `v1.18` on Dec 7), and `web/src/cards.ts` / metadata labels any edition with `revisions > 1` as `(corrected)` even when no correction occurred.
   - **Proposed remedy:** Either freeze each UTC day's dated edition after a single designated daily publication hour (keeping intraday rolling summaries on a separate live panel), or key the `(corrected)` badge strictly on explicit post-freeze errata (`corrections` entries targeting that edition slug) rather than hourly `revisions > 1`.

Once these three surgical fixes are verified offline and deployed, return to **CONTINUE OBSERVING** through the December 8 first 72h settlements and the December 15 submission freeze.
