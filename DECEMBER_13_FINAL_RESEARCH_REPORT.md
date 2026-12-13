# Dead Reckoning — December 13, 2026 Final Scientific and Operational Assessment

**Assessment Cutoff:** `2026-12-13T15:30:00Z` (slot `1797175800`)  
**Repository Checkpoint (`main`):** `36f46eaf6fdc3a64758bbd69b74582b2630cce29` (`36f46ea`, clean tree)  
**Creative Video Checkpoint (`feat/hackathon-video-production`):** `9bff92588b5b8c9aea9c2ff6d2f096199ba02f9d` (`9bff925`)  
**Production Observatory:** `https://deadreckoning.elasticbanana.com`  
**Methodology & Governance Scope:** Read-only scientific audit conducted without interrupting autonomous collection, modifying experimental parameters/models/budgets/schedules, or exposing licensed raw data. Licensed CoinGecko calculations executed locally inside a private environment (`.private/dec13-assessment/`) and expose permitted aggregates only under the recorded owner-approved interpretation of CoinGecko support ticket `#26850` (`explicit_written_approval_claimed: false`).

---

## 1. Executive Summary

Between December 1 and the December 13 UTC cutoff (`2026-12-13T15:30:00Z`), **Dead Reckoning** operated continuously across two physically isolated data lanes—a licensed CoinGecko Analyst API market-ecology collector (`283.5 hours`, `1,135/1,135` scheduled 15-minute windows, `0` gaps) and an independent Solana Mainnet PumpSwap + Devnet SPL Memo v2 forecasting engine (`279.5 hours` since launch, `1,115/1,119` windows, `481` rounds, `63,906` forecast records, `474/481` Devnet-verified commitments). Since the December 8 feature freeze (`2026-12-08T19:15:48Z`), both collectors recorded **`0` missed observation slots** (`465/465` CoinGecko, `465/465` PumpSwap) and **`0` missed scheduled forecast rounds**.

The accumulated prospective evidence establishes four substantive empirical conclusions and one critical negative result:

1. **Structural right-censoring prevents 7-day CoinGecko pool survival estimation (`UNSUPPORTED` at `36h–168h`; `SUPPORTED` conditional 24h estimate):** Although the private CoinGecko R2 archive spans `283.5 hours` (`95,323` deduplicated observations across `24,057` distinct pools), the collector selects monitored pools from a rolling 24-hour `pools` table (`DR_DATA_HOURS=24`). Consequently, **zero pools (`0/768`) reach `36h`, `48h`, `72h`, or `168h` (`7-day`) follow-up** (`n_risk = 0` beyond `24h`). Through `24h` (`n = 750` positive-start pools, `n_risk = 415` at `24h`), conditional Kaplan–Meier survival against a `≥50%` USD liquidity drop after cohort enrollment is **`0.6073`** (`95% log-log CI: 0.5713–0.6412`; Manski bounds `0.0000–0.6080` if all `456` censored pools fail at exit, or `0.5533–0.6080` if only the `41` pre-24h early-censored pools fail before `24h`). Neither 7-day nor 30-day pool survival can be estimated without architectural pinning of long-lived cohorts.
2. **Half of CoinGecko 1-hour liquidity halvings are empirical token repricing; non-repricing-classified halvings show `0/242` window (`0/140` pool-level) two-hour recovery (`SUPPORTED`):** Across `63,854` exact 1-hour matched-slot windows (`481` total `≥50%` USD liquidity drops), **`239/481` (`49.7%`, `159` distinct pools)** are **repricing-classified** (`price < 0.5×` prior), while **`242/481` (`50.3%`, `140` distinct pools)** are **non-repricing-classified** (`41` exact zero, `155` `≤1%`, `33` `1–25%`, `13` `25–50%`). These are empirical snapshot classifications—not direct proof of on-chain LP withdrawal (alternative mechanisms include pool delisting, stale/zeroed feeds, or quote/base accounting effects). Across the `242` overlapping non-repricing windows (`241/242` observed at exact `+120m`), **`0/242` (`0.0%`)** recovered `≥50%` within `120 minutes`; deduplicated to **independent pool-level first non-repricing events**, **`0/140` distinct pools (`0.0%`, Wilson 95% CI `0.0%–2.67%`)** recovered `≥50%` within `120m` (or anywhere in remaining 24h follow-up). Over full remaining follow-up (`≥2h`), `50%` drawdown revival occurred in **`5/294` (`1.70%`, CI `0.73%–3.92%`)**, and exact-zero revival in **`0/35` (`0.0%`, CI `0.0%–9.89%`)**.
3. **Independent Solana PumpSwap reserves show multi-day immobility, rare drawdowns, and concentrated censoring (`SUPPORTED` for immobility and censoring concentration; `PRELIMINARY` for non-recovery):** Across `259.75 hours` (`10.82 days`, `20,720` finalized integer `quote_raw` E1 snapshots), `3/20` pools never changed native quote reserves (`6/20` since Dec 8), while **`3/20`** suffered `≥50%` drawdowns (`Pool #13` Dec 2 primary + Dec 10 secondary collapse; `Pool #05` Dec 6 collapse; `Pool #09` brief Dec 13 `03:30Z` `49.04%` dip). **`1/3` (`Pool #09`) recovered to `≥50%`** within `15m`, and **`0/3` recovered to `≥80%`**. Separately, inside eligible `independent/v3.0` forecasting cohorts (`6h`, `24h`, `72h`), **`2` distinct collapsing pools** (`Pool #05` & `Pool #13`) generated all positive drawdown/persistent-distress outcomes. Simultaneously, `txcov/v1` (`90.86%` post-Dec 5, `89.84%` since Dec 8) proves strong **censoring concentration**: **`205/253` (`81.0%`)** of post-Dec 5 censored swap windows concentrate in `2/20` active/bot-spammed pools (`Pool #06`: `160` censored, `55` positive, `16` negative; `Pool #09`: `45/45` censored); outcomes of censored windows are unobserved and never inferred.
4. **AI forecasting models demonstrate NO statistically justified predictive skill (`SUPPORTED` null result):** Across all `40` AI model-cohort comparisons (`1h`, `6h`, `24h`, and `12/18` matured `72h` rounds = `360` challenges, `300` newly matured since Dec 8), **zero models (`0/40`) achieve positive Brier Skill Score (`BSS > 0`) against the retrospective in-sample empirical climatology reference**, and zero achieve statistically significant positive skill against the strictly prospective `Beta(0.5, 9.5)` expanding empirical base rate. Apparent AI Brier wins over `tier1_persistence` (`0.039–0.041` vs `0.061–0.123`) reflect **conservative base-rate calibration** (`mean p ≈ 1%–5%` vs persistence's `7%–35%`), NOT event discrimination (`AUROC 0.185–0.670` overall, `0.388–0.470` on `24h`/`72h` persistent distress). Within this experiment, AI inference (`$2.6883` actual spend across `675` competition calls; `$2.7056` budget-ledger total including `$0.0174` pre-Dec 4 accounting reconciliations; `27.1%` of `$10.00` cap) has not demonstrated incremental predictive benefit sufficient to justify additional inference expense.

**Operational Health Verdict:** **HEALTHY (Nominal Freeze Integrity)** — zero active collection gaps since Dec 8, `100%` R2 archive SHA-256 verification (`1,041/1,041` chunks), `100%` AI Devnet attestation verification since Dec 4 (`129/129`), and exact DB-to-dashboard reconciliation (`63,906` forecasts, `26,325` AI predictions, `474` verified receipts, `21,853` snapshots).  
**Submission Gate Recommendation:** **`HOLD FOR TARGETED DOCUMENTATION & VIDEO SCRIPT SYNC (NO CODE/EXPERIMENT CHANGES)`** — specifically, production is healthy and must remain frozen, **but** `README.md`, `HACKATHON_SUBMISSION.md`, and `feat/hackathon-video-production:video/scripts/evidence_lock.py` require targeted text/parser updates before final video rendering (detailed in Section 15).

---

## 2. Evidence Cutoff and Reproducible Provenance

All measurements in this report were captured read-only between scheduled 15-minute UTC cron ticks (`2026-12-13T15:31Z–15:35Z`) and strictly filtered to `slot <= 1797175800` (`2026-12-13T15:30:00Z`).

| Provenance Item | Exact Value / Identifier |
| --- | --- |
| **Authoritative UTC Cutoff** | `2026-12-13T15:30:00Z` (`slot = 1797175800`) |
| **Private Snapshot Captured** | `2026-12-13T15:45:01Z` (`.private/dec13-assessment/snapshot_provenance.json`) |
| **Repository `main` SHA** | `36f46eaf6fdc3a64758bbd69b74582b2630cce29` (`36f46ea`, clean working tree) |
| **Creative Video Freeze SHA** | `9bff92588b5b8c9aea9c2ff6d2f096199ba02f9d` (`9bff925`) |
| **`dead-reckoning-ingest` Version** | `903049b4-5186-419f-b3f9-7cf5c45be325` (deployed `2026-12-07T18:52:58Z`) |
| **`dead-reckoning-forecast` Version** | `4bd1d667-f689-4826-99ad-5bb0ec287a38` (`2026-12-09T21:22:52Z`, Secret Change only; code unchanged since `2026-12-07T18:52:51Z`) |
| **`dead-reckoning-web` Version** | `f3adc896-c5e1-4ff3-b41c-ca264f47ee18` (deployed `2026-12-08T20:59:54Z`; live JS SHA-256 matches `main` 100%) |
| **Public Snapshot Artifact ID** | `independent-public-2026-12-13T15` (`generated_at_utc: 2026-12-13T15:30:48.567Z`) |
| **Public Live Bundle SHA-256** | `1feecde2ef8ced5f58cbb85ce480e56d3fae45ddfeb51988466e26c492b84606` |
| **Public Licensed Edition SHA-256** | `9dcad3719f9a0705e004c3138f5ce86ce89bb004959d8b36f252d2a0d52fd454` |
| **Private `ingest.sqlite` SHA-256** | `2ca9d7b12a7ac10bcbb98bfb289fdd1d42fd7a8c595b8f2fe893b6ad13dfde20` |
| **Private `forecast.sqlite` SHA-256** | `5ee5b2c855f2e640c4ad9af430115ed1532834485ea083d00792e8e79f777876` |
| **Private `coingecko_longitudinal.sqlite` SHA-256** | `c7be2f4e527606bdd037670294191366b75100a895d8fd4a56becd66a57fa784` |
| **R2 Archive Integrity** | `1,041 / 1,041` chunks (`94,908` archived rows, `14,920,142` bytes) verified 100% locally via SHA-256 (`0` failures) |
| **Public Editions Range** | `11` daily editions (`2026-12-03` through `2026-12-13`) |
| **Independent Solana Epoch Boundary** | E0 legacy `<= 2026-12-02T03:15:00Z` (`1796181300`, `213` snapshots); E1 integer `quote_raw` `2026-12-02T19:45:00Z` → `2026-12-13T15:30:00Z` (`20,720` snapshots, `259.75 h`) |

---

## 3. Operational Integrity Assessment

### 3.1 Full Experiment vs. Post-December 8 Period

| Subsystem / Metric | Complete Run (`Dec 1/2 → Dec 13 15:30Z`) | Since `2026-12-08T00:00Z` | Status |
| --- | --- | --- | --- |
| **CoinGecko 15m Collection Slots** | **`1,135 / 1,135`** (`0` missing, `0` gaps) | **`543 / 543`** (`465 / 465` post-freeze; `0` missing) | **Nominal** |
| **CoinGecko Archive Span & Chunks** | `282.25 h` archived (`283.5 h` total span), `1,041` chunks, `94,908` rows, `0` unarchived | `50/50` sampled verify OK, `0` mismatches | **Nominal** |
| **CoinGecko API Requests (Retained Ledger)** | `5,664` reqs (`5,636` HTTP 200, `14` transport, `11` pre-Dec 4 401, `2` data, `1` 429) | `2,707` reqs (`2,693` HTTP 200, `14` transport; `0` 4xx/5xx) | **Nominal** |
| **CoinGecko Credit Usage & `/key` Headroom** | `5,692 / 30,000` local 31d reserved; vendor `/key`: `5,652` used, **`494,348 / 500,000`** remaining (`98.9%`) | ~`490` credits/day steady | **Nominal** |
| **PumpSwap 15m Collection Slots** | **`1,115 / 1,119`** (`4` missed pre-Dec 8: Dec 4 `15:45Z`, Dec 5 `23:00Z`, Dec 6 `00:15Z`, `04:15Z`) | **`543 / 543`** (`465 / 465` post-freeze; **`0` missing**), `0` duplicates | **Nominal** |
| **PumpSwap Partial-Coverage Slots** | `11` slots on `2026-12-02 15:00Z–17:30Z` (`0.0` ratio during initial deploy/migration) | **`0`** (`1.00` ratio across all `543` slots) | **Nominal** |
| **Solana Mainnet RPC Calls & Budget** | `17,119` ledger calls (`17,095` HTTP 200, `13` transport, `7` `403`, `3` `429`, `1` `rpc_error`); `17,126 / 100,000` monthly credits (`17.1%`) | `9,509` calls (`9,508` HTTP 200 = `99.99%`, `1` `rpc_error`); `day:2026-12-13` `1,018 / 5,000` (`20.4%`) | **Nominal** |
| **`txcov/v1` Transaction Coverage (1h Swap)** | `18.2%` pre-Dec 4 → `57.2%` Dec 4 → `93.7%` Dec 5–7 | **`89.84%`** (`1,822 / 2,028` settled; `92.24%` trailing 24h) | **Sustained** |
| **Forecast Rounds Scheduled vs Executed** | `481` rounds (`346` Conv, `135` AI; `63,906` records, `12,302` challenges, `11,800` resolved) | `274` rounds (`188` Conv, `86` AI); **`0` missed scheduled rounds** | **Nominal** |
| **Solana Devnet Attestations** | `474 / 481` verified (`5` pre-Dec 4 `commitment_window_elapsed`, `1` pre-Dec 4 late finality, `1` Dec 12 expiry) | **`273 / 274`** (`99.6%`; `86/86` AI = `100%`; `187/188` Conv; `min/med/max` headroom `94 / 148 / 577 s`) | **Nominal** |
| **AI Inference Spend & Reliability** | `675` competition reqs (`661` ok, `13` `invalid_output`, `1` transport); `$2.6883` (`$2.7056` ledger / `$10.00` cap = `27.1%`) | `430` reqs (`427` ok = `99.3%`, `3` `invalid_output`, `0` HTTP errors); `$1.7519` spent (`~$0.30/day`) | **Nominal** |
| **Public Bundle Publication (`live-bundle.json`)** | `692 / 694` `ok` (`99.7%`); `2` failed | `340 / 342` `ok`; `2` transient R2 `10001` errors on Dec 10 `07:30Z–07:45Z` (recovered `08:00Z`) | **Nominal** |
| ***Daily Reckoning* Editions & Social Cards** | `11 / 11` editions (`2026-12-03`–`13`), all HTTP 200, RSS/sitemap valid | `6 / 6` Dec 8–13 editions autonomous, `is_corrected: false`, `0` `(corrected)` labels | **Nominal** |
| **Operational Alerts (`ops_alerts`)** | `23` total (`21` on Dec 2–4 historical incidents) | `2` alerts on `2026-12-10 07:45Z–08:00Z` (R2 `10001` transient; `DR_ALERT_WEBHOOK_URL` unset) | **No Active Alerts** |

### 3.2 CoinGecko Licensing, Retention, and Working-Store Controls

- **Working-store TTLs verified:** In `dead-reckoning-ingest` D1, oldest retained `observations` row at cutoff was `2026-12-12T15:30:52Z` (`24.0 h` TTL enforced), and oldest `raw` payload was `2026-12-13T09:30:51Z` (`6.0 h` TTL enforced).
- **Private R2 Archive Isolation:** `dead-reckoning-licensed-archive` (`1,299` objects, `16.6 MB`) is bound exclusively to `dead-reckoning-ingest`. `dead-reckoning-forecast` and `dead-reckoning-web` hold zero CoinGecko bindings or credentials.
- **Entitlement & Deletion Readiness:** `DR_ENTITLEMENT_EXPIRES_AT` remains `2027-01-01T00:00:00.000Z` (`440 hours` remaining at cutoff). `GET /licensing` dry-run deletion plan covers `11,391` operational D1 rows + `94,908` R2 archive rows (`1,041` chunks), while explicitly preserving the 30-day Cloudflare D1 Time Travel caveat (full purge requires `wrangler d1 delete`).

### 3.3 Authoritative Database vs. Public Dashboard Reconciliation

| Surface Field (`/api/snapshot` & `/api/receipts`) | Authoritative DB (`forecast.sqlite` / `ingest.sqlite`) | Live Public API (`2026-12-13T15:30:48Z`) | Reconciliation |
| --- | ---: | ---: | --- |
| `panels.proof_of_signal.rounds` | `481` | `481` | **Exact match** |
| `panels.proof_of_signal.forecasts_issued` | `63,906` | `63,906` | **Exact match** |
| `panels.ai_competition.rounds` | `135` | `135` | **Exact match** |
| `panels.ai_competition.forecasts_issued` (predictions) | `26,325` | `26,325` | **Exact match** |
| `panels.ai_competition.abstentions` | `675` | `675` | **Exact match** |
| Per-model `predictions` / `abstentions` (all 5 AI models) | `5321/79`, `5120/280`, `5400/0`, `5124/276`, `5360/40` | Identical across all 5 slots | **Exact match** |
| `panels.receipt_book.verified_total` | `474` | `474` | **Exact match** |
| `panels.observatory.independent_pools` / `independent_snapshots` | `20` / `21,853` | `20` / `21,853` | **Exact match** |

*(Semantic distinction note: `panels.ai_competition.models[].pending` reports `0` pending AI inference dispatches, whereas `320` challenges per AI model remain pending outcome maturation—both are accurate under their respective definitions.)*

### 3.4 Historical Defects vs. Active Defects / Caveats

- **Resolved Historical Defects (Pre-Dec 8):** (1) Dec 2 `E0/E1` unit shift (`213` pre-`03:15Z` snapshots); (2) Dec 2 `15:00–17:30Z` RPC outage/throttling (`11` partial slots); (3) Pre-Dec 4 attestation scheduler starvation (`5` expiries, `1` late finality); (4) Dec 5–6 sequential D1 coverage bottleneck (`3` missed PumpSwap slots, fixed Dec 7 via chunked `db.batch()`); (5) Public AI model zero-counter & `(corrected)` social-card bugs (fixed Dec 7–8).
- **Post-Dec 8 Events & Active Caveats:**
  1. **Single Dec 12 attestation expiry (`indep-1797044400-1h`):** At `2026-12-12T03:01:06Z` (`deadline 03:03:37Z`), this conventional 1h round recorded `attempts = 0` and expired (`commitment_window_elapsed`) before the `03:16:09Z` tick, likely due to a late-tick execution or transient Devnet submission miss within the `151 s` window. All `86` AI rounds and `187/188` conventional rounds since Dec 8 verified cleanly.
  2. **Transient Dec 10 R2 `10001` error:** Cloudflare R2 returned internal error `10001` at `07:30:48Z` and `07:45:48Z`, recovering automatically at `08:00:48Z`.
  3. **`oldest_pending_age_s` diagnostic artifact persists:** `diagnostics.transaction_coverage.demand.queue_24h.oldest_pending_age_s = 84,476 s` reflects expired past-deadline `partial`/`failed` windows (`19` rows) while `windows_planned = 0`.
  4. **`QUOTE_UNIT_EPOCH_START_UTC` constant discrepancy (`forecast_engine.ts`):** The code constant `1796171700` corresponds to `2026-12-02T00:35:00Z`, whereas the actual observed E0→E1 scale transition in `indep_snapshots` occurred at `2026-12-02T03:15:00Z` (`1796181300`) and `quote_raw` began at `2026-12-02T19:45:00Z`. Because all `independent/v2.0` and `v3.0` rounds began at or after `2026-12-02T20:01:56Z` (and `features/v1.0` rows are already excluded as `excluded_legacy_timing`), **zero scorable challenges are affected**.
  5. **`DR_ALERT_WEBHOOK_URL` unset:** External push paging remains unconfigured (`ops_alert_delivery = 0`).

---

## 4. CoinGecko Market Ecology Research (Licensed Aggregates Only)

All results below are computed locally across the full SHA-256-verified R2 longitudinal archive plus unarchived D1 rows through `2026-12-13T15:30:00Z` (`95,323` deduplicated observations over `1,135` consecutive 15-minute slots = `283.5 hours`).

### 4.1 Population Architecture, Discovery Volume, and DEX Composition

- **Distinct pools across roles:** `24,057` distinct pools were observed across all sources (`22,642` in primary 15-minute `discovery`, `1,360` across supplemental `discovery-page-2..10` lottery pages, and **`768` distinct pools actively monitored** in `source='snapshot'`, yielding `71,243` snapshot rows).
- **Steady discovery throughput:** Across all 11 complete UTC days (`Dec 2–Dec 12`), daily newly discovered pools in primary `discovery` stayed virtually constant at **`1,900–1,920` pools/day** (capped by `20` pools/page × `96` slots/day = `1,920`, meaning discovery saturates the top-page `new_pools` feed every slot!).
- **Trailing 24-hour frame vs. monitored cohort (`ingest.sqlite:pools`):** `2,060` discovered pools represent **`1,996` distinct base mints** (`96.9%` unique tokens; `36` quote mints), from which stratified sampling selected **`63` monitored pools (`62` distinct base mints)**. Across `22` 12-hourly `preview/research` snapshots (`Dec 3–13`), the 24h discovery frame ranged from `2,020` to `2,040` pools (mean `2,034.1`).
- **DEX / Launchpad composition stability (pre- vs. post-Dec 8):** `pump-fun` and `pumpswap` dominate, rising slightly from `85.82%` combined pre-Dec 8 (`78.35%` + `7.47%`) to `88.84%` post-Dec 8 (`81.58%` + `7.26%`). At cutoff (`ingest.sqlite:pools`), the 24h frame breaks down as: `pump-fun` `1,753` (`85.1%`, `45` monitored), `pumpswap` `134` (`6.5%`, `11` monitored), `meteora-damm-v2` `76` (`3.7%`, `3` monitored), `meteora-dbc` `56` (`2.7%`, `1` monitored), `raydium-launchlab` `28` (`1.4%`, `2` monitored), `raydium` `4`, `stonkfun` `3`, `orca` `3`, `bags-fm` `2`, `meteora-dlmm-pro` `1`.

### 4.2 Cohort Turnover and 7-Day Survival Feasibility (`168h` = Unsupported)

Tracking every actively monitored pool (`n = 768`, `58–70` new pools entering monitoring per full UTC day) reveals a sharp structural boundary imposed by the collector's 24-hour working-store retention (`DR_DATA_HOURS=24`):

| Follow-up Duration Threshold | Monitored Pools Reaching Threshold | Share of `768` |
| --- | ---: | ---: |
| `>= 1 hour` | `768` | `100.0%` |
| `>= 6 hours` | `758` | `98.7%` |
| `>= 12 hours` | `736` | `95.8%` |
| `>= 24 hours` | `697` | `90.8%` |
| **`>= 36h / 48h / 72h / 168h (7 days)`** | **`0`** | **`0.0%`** |

Median observed follow-up per monitored pool is **`24.0 hours`** (IQR `24.0–24.0 h`, max `24.0 h`, mean `22.97 h`; median `97` 15-minute slots). Because pools rotate out of `ingest.sqlite:pools` after 24 hours, **seven-day (`168h`)—and even `48h`/`72h`—survival estimation is NOT supported by the CoinGecko monitored panel** (`n_risk = 0`). Only horizons `<= 24 hours` meet eligibility (`n_risk >= 415`). Thirty-day survival is strictly outside the observation span and is never extrapolated.

### 4.3 Conditional Kaplan–Meier Survival Through 24 Hours After Cohort Enrollment (`n = 750`)

Excluding `11` pools whose initial snapshot already had `liquidity = 0` and `7` whose initial snapshot was `NULL`, **`750` monitored pools** entered risk at `t = 0` (**cohort enrollment**, defined as the pool's first snapshot observation slot; `402/768` entered snapshots on the same slot as first `discovery` and `366/768` entered directly into snapshots, while in the trailing 24h D1 `pools` table `n = 63` median age since pool `created` at `first_seen` was `0.01 h` / `~36 s`, max `0.09 h`).

**Risk-set and censoring qualification:** The risk set at time `t` comprises enrolled positive-start pools neither experiencing the failure event nor right-censored prior to `t`. Of `456/750` (`60.8%`) right-censored pools in the `50%` drawdown curve, `415` were administratively censored at exact `24.0 h` due to `DR_DATA_HOURS=24` rotation and `41` were administratively censored prior to `24.0 h` because they remained active at the `2026-12-13T15:30:00Z` cutoff. Accordingly, `S(24h) = 0.6073` is a **conditional 24-hour survival estimate for CoinGecko `new_pools`-enrolled monitored pools starting with positive USD liquidity under non-informative administrative censoring**—not an unconditional population-wide Solana token survival probability. Manski bounds treating all `456` censored pools as failing at exit (`0.0000–0.6080`) vs. treating only the `41` pre-24h early-censored pools as failing before `24.0 h` (`0.5533–0.6080`) are both reported.

| Endpoint | Events | Right-Censored (`at 24h / <24h`) | `1h` Survival (`n_risk`) | `6h` Survival (`n_risk`) | `12h` Survival (`n_risk`) | `24h` Survival (`n_risk`) [95% Log-Log CI] | Manski Bounds (`all / <24h only`) |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **USD Liquidity `< 50%` of baseline** | `294` | `456` (`415 / 41`) | `0.6520` (`496`) | `0.6198` (`457`) | `0.6143` (`442`) | **`0.6073`** (`415`) [`0.5713–0.6412`] | `0.0000–0.6080` / `0.5533–0.6080` |
| **Severe Distress (`<= 25%`)** | `251` | `499` (`66.5%`) | `0.7013` (`532`) | `0.6745` (`497`) | `0.6704` (`481`) | **`0.6647`** (`453`) [`0.6296–0.6973`] | `0.0000–0.6653` |
| **Near-Zero Collapse (`<= 1%`)** | `171` | `579` (`77.2%`) | `0.7947` (`601`) | `0.7758` (`572`) | `0.7731` (`555`) | **`0.7717`** (`522`) [`0.7399–0.8001`] | `0.0000–0.7720` |

**Key survival shape:** **`261 / 294` (`88.8%`)** of all 24-hour `≥50%` liquidity drops occur within the **first 1 hour after cohort enrollment** (`S(1h) = 489/750 = 0.6520` vs `S(24h) = 0.6073`, a drop of only `4.5 percentage points` across hours `1–24`). Age-stratified 1-hour lag pairs confirm this early-enrollment hazard: in `0–2h` after first observation, **`12.04%` (`351/2,915`)** of hourly pairs halved (`5.52%` non-repricing-classified), falling to **`0.65%` (`74/11,391`)** in `2–6h`, **`0.16%` (`52/32,974`)** in `6–18h`, and **`0.024%` (`4/16,574`)** in `18h+`.

### 4.4 Zero-Liquidity Observations, Dormancy, Collapse, and Revival

- **Zero-liquidity & NULL observations:** Out of `71,243` snapshot rows, **`4,420` (`6.20%`)** across `47` pools recorded `liquidity = 0.0`, and **`7` (`0.01%`)** across `7` pools recorded `NULL`. Among the `35` positive-start pools that dropped to `liquidity = 0.0` (all having `>= 1h` subsequent follow-up), **`0 / 35` (`0.0%`, Wilson 95% CI `0.0%–9.89%`)** ever returned to `> 0.0`.
- **Distress & dormancy revival (`>= 2h` post-event follow-up):**
  - Of `294` pools entering `<= 50%` liquidity with `>= 2h` follow-up, **`5 / 294` (`1.70%`, 95% CI `0.73%–3.92%`)** recovered to `>= 50%` and only **`1 / 294` (`0.34%`)** reached `>= 80%`.
  - Of `288` pools entering a dormant-like state (`buys_h1 + sells_h1 = 0` and `liquidity <= 50%` baseline) with `>= 2h` follow-up, `55 / 288` (`19.1%`) registered at least one subsequent trade with positive liquidity, yet only **`3 / 288` (`1.04%`, 95% CI `0.35%–3.02%`)** restored `>= 50%` liquidity.

### 4.5 Paired-Pool Liquidity Ratios vs. Cross-Sectional Aggregates

Comparing paired same-pool end/start ratios against cross-sectional population statistics exposes why naive cross-sectional aggregates mislead:
- **Cross-sectional USD liquidity across `71,236` non-null snapshots:** Median `$379.93` (`IQR $1.27–$1,484.90`, mean `$7,669.51` driven by rare large pools up to `$901,161.88`). Pre-Dec 8 median was `$344.97` vs. post-Dec 8 median `$488.34`—an apparent `+41.6%` rise reflecting daily cohort turnover rather than individual pool appreciation.
- **Paired same-pool liquidity ratios (within-pool evolution):**
  - `6h` (`n = 740`): median **`0.8753`**, IQR `0.0386–1.0006`, `38.24%` halved (`< 0.50`).
  - `12h` (`n = 718`): median **`0.8549`**, IQR `0.0385–0.9960`, `37.74%` halved.
  - `24h` (`n = 687`): median **`0.8295`**, IQR `0.0335–0.9985`, `38.57%` halved; `p10 = 0.0000` (complete wipeout), while rare winners push `mean = 8.597` (`max = 4,254.5×`).

### 4.6 Empirical Classification: Repricing-Classified vs. Non-Repricing-Classified Halvings

Applying the `MEASUREMENT_INTEGRITY.md` §3 empirical classification strictly on gap-safe matched-slot pairs (where `repricing-classified` denotes `price < 0.5×` prior and `non-repricing-classified` denotes USD liquidity `< 0.5×` without `price < 0.5×`; non-repricing is an empirical snapshot category, not direct proof of an on-chain LP withdrawal):

| Horizon Lag | Matched Windows | Total `≥50%` Halvings | Repricing-Classified (`price < 0.5×`) [Pools] | Exact Zero (`liq = 0`) [Pools] | Collapse `≤ 1%` [Pools] | Severe `1–25%` [Pools] | Moderate `25–50%` [Pools] | `120m` Recovery `≥50%` (Repricing vs. Non-Repricing Windows / Distinct Pools) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **`1h` (lag 4)** | `63,854` | `481` | `239` (`49.7%`) [`159`] | `41` (`8.5%`) [`33`] | `155` (`32.2%`) [`76`] | `33` (`6.9%`) [`20`] | `13` (`2.7%`) [`13`] | `5/239` (`237` @ `+120m`) vs. **`0/242` (`241` @ `+120m`)** / **`0/140` distinct pools** |
| **`6h` (lag 24)** | `49,581` | `898` | `385` (`42.9%`) [`160`] | `41` (`4.6%`) [`33`] | `354` (`39.4%`) [`78`] | `99` (`11.0%`) [`20`] | `19` (`2.1%`) [`14`] | `10/384` (`2.6%`) vs. **`7/512` (`1.4%`, all moderate)** |
| **`24h` (lag 96)** | `679` | `262` | `135` (`51.5%`) [`135`] | `29` (`11.1%`) [`29`] | `71` (`27.1%`) [`71`] | `12` (`4.6%`) [`12`] | `15` (`5.7%`) [`15`] | — *(end of 24h follow-up)* |

**Cross-pool independence & temporal clustering:** Because 15-minute rolling `1h` lag pairs overlap, the `242` non-repricing-classified `1h` windows span **`140` distinct pools** (`140/140` observed at exact `+120m`; **`0/140` [`0.0%`, Wilson 95% CI `0.0%–2.67%`] recovered `≥50%` within `120m` or anywhere in remaining 24h follow-up**). `1h` halving events peaked at `6–7` pools in a single 15-minute slot (`2026-12-12T20:30Z`, `2026-12-05T10:00Z`, `2026-12-09T05:45Z` at `7` events each), spread across `159` repricing-classified and `140` non-repricing-classified pools over `12` days.

---

## 5. Independent Solana Market Ecology (PumpSwap Mainnet Panel)

The `20`-pool PumpSwap AMM panel (`10` `native_wrapped_sol` quote with `9` decimals; `10` `exotic_non_canonical` quote with `6` decimals; `0/20` active mint or freeze authorities) is analyzed strictly inside **Epoch E1** using exact integer `quote_raw` and verified equal `quote_decimals`, excluding `213` E0 legacy-scale rows (`<= 2026-12-02T03:15:00Z`) and `920` pre-`quote_raw` E1 rows (`03:30Z–14:45Z`).

### 5.1 Reserve Immobility, Drawdowns, and Recoveries (`259.75 h` / `10.82 days` Integer-Raw Span)

Across `20,720` finalized integer `quote_raw` snapshots (`2026-12-02T19:45:00Z → 2026-12-13T15:30:00Z`, `1,036` slots per pool):
- **Reserve immobility decreases with longer observation, but remains substantial:** Earlier `71.75h` windows showed `12/20` immobile pools (as of Dec 8) and `15/20` in the trailing `71.75h` window (`Dec 10–13`). Over the **full `259.75 h` E1 span**, **`17 / 20` (`85%`)** experienced at least one `quote_raw` change (though `6` exotic-quote pools moved only `1–2` tiny `~0.05%` ticks and `1` exotic pool jumped `1.7×10^7×` from near-zero dust), leaving only **`3 / 20` (`15%`)** completely immobile across all `10.82 days` (`6 / 20` immobile since `Dec 8 00:00Z`).
- **Drawdowns & recoveries (`Dec 2–8` vs. `Dec 8–13`):**
  - **`8 / 20`** pools had `>= 10%` peak-to-trough reserve drawdowns (`0` zero-balance `quote_raw = 0` snapshots ever recorded).
  - **`3 / 20` (`15%`)** experienced **`>= 50%` drawdowns** from running peak:
    1. **`Pool #13`** (`wSOL`): primary collapse on `2026-12-02T21:15:00Z` (trough `0.000443×` peak; `0` recovery), plus a **secondary `>=50%` collapse** on `Dec 10` from its remaining residual balance (driving the Dec 9–10 `24h` and Dec 8–10 `72h` forecast positives!).
    2. **`Pool #05`** (`wSOL`): collapsed on `2026-12-06T08:45:00Z` to `0.1878×` peak (`0` recovery).
    3. **`Pool #09`** (`wSOL`, **new post-Dec 8 event**): grew `7.08×` above initial reserve, then dipped briefly to **`0.4904×` peak** at `2026-12-13T03:30:00Z` and **recovered `>= 50%` within `15 minutes`** (`03:45:00Z`, ending at `3.90×` initial reserve), though it did not regain `>= 80%` of its local peak before cutoff.
  - **Overall recovery summary:** **`0 / 3`** drawdown pools recovered to `>= 80%` of pre-drawdown peak; **`1 / 3`** (`Pool #09`, the sole high-volume trading pool) recovered `>= 50%` in `15 minutes`.
- **Did longer observation change our earlier interpretation?** **Yes, modestly in two ways:** (a) over `10.82 days`, most "immobile" pools eventually registered minor `0.05%`–`3%` adjustments (`3/20` strictly zero-change vs `12/20` at `72h`), showing immobility is often multi-day dormancy rather than permanent permanence; and (b) active trading pools (`Pool #09`) can experience transient `~50%` liquidity swings that revert in 15 minutes, whereas quiet/abandoned pools (`Pool #13`, `Pool #05`) that drop `>80%` never recover.

### 5.2 Transaction Activity (`txcov/v1`) and Informative Censoring

- **Tracked-panel vs. program-wide witnesses:** Across the `20` tracked pools, `indep_swap_witnesses` holds **`110` witnessed swaps across `6` distinct pools** (`Pool #06`: `80`, `Pool #09`: `25`, `Pool #15`: `2`, `Pool #05`: `1`, `Pool #11`: `1`, `Pool #13`: `1`), alongside `3,092` discovery-scan witnesses across `2,231` non-tracked PumpSwap pools.
- **Coverage resolution across epochs (`1h swap_activity_persists`):**
  - Pre-Dec 4: **`18.23%`** (`113 / 620`, `507` censored)
  - Dec 4 8-call slice: **`57.18%`** (`223 / 390`, `167` censored)
  - Post-Dec 5 through Dec 7: **`93.65%`** (`693 / 740`, `47` censored)
  - Since Dec 8 (`Dec 8 00:00Z → Dec 13 15:30Z`): **`89.84%`** (`1,822 / 2,028` settled, `206` censored, `12` pending)
  - Post-Dec 5 combined: **`90.86%`** (`2,515 / 2,768`, `92.24%` trailing 24h).
- **Genuine inactivity vs. unavailable measurements (`2,770` settled `txcov/v1` windows post-Dec 5):** `2,460` (`88.8%`) are **verified zero-swap** (`complete`, `swaps_found = 0`), `118` (`4.3%`) are `witnessed_positive`, and `192` (`6.9%`) are unavailable/censored (`partial`/`failed`).
- **Sustained informative censoring (MNAR/MAR proof):** Since Dec 5, **`2 / 20` pools generate `81.0%` (`205 / 253`) of all swap censoring**: **`Pool #06`** (`160` censored, `55` positive, `16` negative = `30.7%` resolved, accounting for **`100%` (`55/55`) of all resolved positive swap outcomes**) and **`Pool #09`** (`45/45` censored = `0.0%` resolved due to up to `2,566` failed/non-swap signatures per hour). Meanwhile, `13/20` quiet pools resolve at `100.0%` negative (`0` positives, `0` censored). The outcomes of the `205` censored windows in `Pool #06` and `Pool #09` (and `253` total censored windows) are **unobserved and cannot be inferred**; therefore, naive resolved positive rates (`55/2,515 = 2.19%`) cannot be treated as unbiased panel-wide swap rates without censoring bounds.

---

## 6. Proof of Signal — Final Multi-Horizon Forecasting Evaluation

### 6.1 Leakage, Timing, and Baseline Design Audit

- **Zero leakage verified across `forecast.sqlite`:** `0` records have `decision_utc > deadline_utc`; `0` challenges have `cutoff_utc > origin_utc`; `0` verified Devnet attestations have `block_time > deadline_utc` or `created_at > deadline_utc`; `0` resolutions have `resolved_at < origin_utc + horizon_s`.
- **Baseline fairness audit:** Conventional baselines (`tier1_persistence`, `tier2_ewma_trend`, `tier1_liquidity_activity_rules`) are fixed-parameter heuristics (`is_trained = 0`) written prior to outcome maturation, so they are uncontaminated by future data. However, their fixed hazard constants (`0.35` 1h base drawdown prior in `persistence`, `~0.24–0.35` effective rates in `ewma`/`rules`) are **severely miscalibrated upward** relative to the observed `0.1%–5.0%` base rates. Therefore, evaluating AI solely against `tier1_persistence` would create a strawman; we additionally benchmark against: (a) **retrospective in-sample empirical climatology** ($p \equiv \bar{y}$), explicitly labeled as a hindsight analytical reference benchmark (standard Murphy 1973 no-skill bound) rather than a deployable forecasting competitor, (b) **strictly prospective `Beta(0.5, 9.5)` expanding empirical base rate** (prior mean `0.05`, updated strictly from prior `resolved_at <= origin_utc`) as the deployable zero-marginal-cost statistical benchmark, and (c) **post-burn-in (`n_prior >= 20`) strictly prospective empirical base rate**.

### 6.2 Cohort Accounting (`origin_utc <= 2026-12-13T15:30:00Z`)

*(Legacy `1h features/v1.0` holds `15` Conv rounds, `141` challenges/target, all excluded as `excluded_legacy_timing` / `indeterminate_transaction_coverage`.)*

| Horizon | Lane | Target | Origin Span (UTC) | Rounds (Verif.) | Total Chal. | Matured / Pending | Pos / Neg / Cens. | Scorable | Distinct Pos Pools (Episodes) |
| --- | --- | --- | --- | --- | ---: | ---: | --- | ---: | --- |
| **`1h`** (`v2.0`) | **AI** | `quote_reserve_drop_50` | `Dec 2 23:07 → Dec 13 12:15` | `61` (`57`) | `1,220` | `1,220 / 0` | `1 / 1,099 / 120` | `1,020` | `1` (`1`) |
| **`1h`** (`v2.0`) | **AI** | `swap_activity_persists` | `Dec 2 23:07 → Dec 13 12:15` | `61` (`57`) | `1,220` | `1,220 / 0` | `13 / 849 / 358` | `856` | `1` (`13`) |
| **`1h`** (`v2.0`) | **Conv** | `quote_reserve_drop_50` | `Dec 2 20:01 → Dec 13 15:03` | `257` (`255`) | `2,570` | `2,560 / 10` | `2 / 2,538 / 20` | `2,520` | `1` (`2`) |
| **`1h`** (`v2.0`) | **Conv** | `swap_activity_persists` | `Dec 2 20:01 → Dec 13 15:03` | `257` (`255`) | `2,570` | `2,558 / 12` | `50 / 1,939 / 569` | `1,976` | `3` (`34`) |
| **`6h`** (`v3.0`) | **AI** | `quote_reserve_drop_50` | `Dec 5 16:50 → Dec 13 12:30` | `32` (`32`) | `640` | `620 / 20` | `2 / 499 / 119` | `501` | `2` (`2`) |
| **`6h`** (`v3.0`) | **AI** | `quote_reserve_terminal_drop_50` | `Dec 5 16:50 → Dec 13 12:30` | `32` (`32`) | `640` | `620 / 20` | `2 / 618 / 0` | `620` | `2` (`2`) |
| **`6h`** (`v3.0`) | **Conv** | `quote_reserve_drop_50` | `Dec 5 16:38 → Dec 13 12:18` | `32` (`32`) | `320` | `310 / 10` | `1 / 299 / 10` | `300` | `1` (`1`) |
| **`6h`** (`v3.0`) | **Conv** | `quote_reserve_terminal_drop_50` | `Dec 5 16:38 → Dec 13 12:18` | `32` (`32`) | `320` | `310 / 10` | `1 / 309 / 0` | `310` | `1` (`1`) |
| **`24h`** (`v3.0`) | **AI** | `quote_reserve_drop_50` | `Dec 5 16:51 → Dec 13 12:45` | `33` (`33`) | `660` | `580 / 80` | `8 / 572 / 0` | `580` | `2` (`2`) |
| **`24h`** (`v3.0`) | **AI** | `quote_reserve_persistent_distress` | `Dec 5 16:51 → Dec 13 12:45` | `33` (`33`) | `660` | `580 / 80` | `7 / 573 / 0` | `580` | `2` (`2`) |
| **`24h`** (`v3.0`) | **Conv** | `quote_reserve_drop_50` | `Dec 5 16:39 → Dec 13 12:33` | `33` (`33`) | `330` | `290 / 40` | `4 / 286 / 0` | `290` | `1` (`1`) |
| **`24h`** (`v3.0`) | **Conv** | `quote_reserve_persistent_distress` | `Dec 5 16:39 → Dec 13 12:33` | `33` (`33`) | `330` | `290 / 40` | `3 / 287 / 0` | `290` | `1` (`1`) |
| **`72h`** (`v3.0`) | **AI** | `quote_reserve_drop_50` | `Dec 5 16:53 → Dec 13 01:01` | `9` (`9`) | `180` | `120 / 60` | `5 / 115 / 0` | `120` | `2` (`2`) |
| **`72h`** (`v3.0`) | **AI** | `quote_reserve_persistent_distress` | `Dec 5 16:53 → Dec 13 01:01` | `9` (`9`) | `180` | `120 / 60` | `5 / 115 / 0` | `120` | `2` (`2`) |
| **`72h`** (`v3.0`) | **Conv** | `quote_reserve_drop_50` | `Dec 5 16:41 → Dec 13 00:49` | `9` (`9`) | `90` | `60 / 30` | `3 / 57 / 0` | `60` | `1` (`1`) |
| **`72h`** (`v3.0`) | **Conv** | `quote_reserve_persistent_distress` | `Dec 5 16:41 → Dec 13 00:49` | `9` (`9`) | `90` | `60 / 30` | `3 / 57 / 0` | `60` | `1` (`1`) |

### 6.3 Strictly Matched-Case Scoring Results (All Eligible AI Cohorts)

Scores below use the exact matched intersection of all 5 AI models + `tier1_persistence` + `tier2_ewma_trend` (`tier1_liquidity_activity_rules` is scored separately on its non-abstaining subset; `LL` = clipped log loss, `BSS_c` = vs. in-sample climatology, `BSS_r` = vs. prospective `Beta(0.5, 9.5)` climatology, `CI` = 2,000-rep mint-clustered 95% bootstrap CI on `Brier_model - Brier_Beta(0.5,9.5)` where `< 0` favors the model).

#### A. 1-Hour Horizons (`independent/v2.0`)
- **`1h AI quote_reserve_drop_50`** (`n = 843`, `1` pos, `20` clusters, `44` rounds; in-sample clim `B = 0.001185`; `Beta(0.5,9.5)` `B = 0.001186`):
  - `ai:deepseek-flash`: `B = 0.002863`, `LL = 0.0444`, `BSS_c = -1.416`, `BSS_r = -1.414` (`CI +0.0014 to +0.0018`), `AUC = 0.670`
  - `ai:claude-haiku`: `B = 0.003833`, `LL = 0.0558`, `BSS_c = -2.235`, `BSS_r = -2.233`, `AUC = 0.510`
  - `ai:glm-flash`: `B = 0.007857`, `LL = 0.0781`, `BSS_c = -5.630`, `AUC = 0.186`
  - `ai:openai-mini`: `B = 0.008598`, `LL = 0.0783`, `BSS_c = -6.256`, `AUC = 0.185`
  - `ai:gemini-flash`: `B = 0.019528`, `LL = 0.1403`, `BSS_c = -15.479`, `AUC = 0.607`
  - `tier1_persistence`: `B = 0.122856` (`BSS_c = -102.7`); `tier2_ewma_trend`: `B = 0.181177`; `rules` (`n=843`): `B = 0.3365`, `AUC = 0.610`.
- **`1h AI swap_activity_persists`** (`n = 746`, `12` pos from `1` pool, `19` clusters, `50` rounds; in-sample clim `B = 0.015827`; `Beta(0.5,9.5)` `B = 0.015905`):
  - `ai:deepseek-flash`: `B = 0.016977`, `LL = 0.0987`, `BSS_c = -0.073`, `BSS_r = -0.067` (`CI -0.0007 to +0.0018`), `AUC = 0.500`
  - `ai:glm-flash`: `B = 0.017084`, `LL = 0.0963`, `BSS_c = -0.079`, `BSS_r = -0.074` (`CI -0.0005 to +0.0022`), `AUC = 0.559`
  - `ai:claude-haiku`: `B = 0.018104`, `LL = 0.1070`, `BSS_c = -0.144`, `AUC = 0.431`
  - `ai:openai-mini`: `B = 0.024082`, `LL = 0.1398`, `BSS_c = -0.522`, `AUC = 0.431`
  - `ai:gemini-flash`: `B = 0.026044`, `LL = 0.1485`, `BSS_c = -0.646`, `AUC = 0.444`
  - `tier1_persistence`: `B = 0.033760`; `tier2_ewma_trend`: `B = 0.183414`.
  - **Calibration-vs.-discrimination paradox:** On this exact cohort, `tier1_liquidity_activity_rules` achieves **`AUROC = 0.9564`** (and **`0.9163`** on `1h Conv`, `n = 1,347`, `50` pos across `3` pools), yet scores worse Brier (`0.0771` AI; `0.0652` Conv) than flat AI models because its uncalibrated probabilities sit too high.

#### B. 6-Hour Horizons (`independent/v3.0`)
- **`6h AI quote_reserve_drop_50`** (`n = 481`, `2` pos from `2` pools, `25` rounds; clim `B = 0.004141`, `Beta(0.5,9.5)` `B = 0.004288`):
  - `ai:deepseek-flash`: `B = 0.004393`, `LL = 0.0354`, `BSS_c = -0.061`, `BSS_r = -0.024`, `AUC = 0.411`
  - `ai:claude-haiku`: `B = 0.004641`, `LL = 0.0376`, `BSS_c = -0.121`, `BSS_r = -0.082`, `AUC = 0.408`
  - `ai:glm-flash`: `B = 0.004670`, `LL = 0.0391`, `BSS_c = -0.128`, `BSS_r = -0.089`, `AUC = 0.640`
  - `ai:gemini-flash`: `B = 0.012241`, `BSS_c = -1.956`, `AUC = 0.506`; `ai:openai-mini`: `B = 0.019199`, `BSS_c = -3.636`, `AUC = 0.589`
  - `tier1_persistence`: `B = 0.012449`, `AUC = 0.378`; `tier2_ewma_trend`: `B = 0.027471`.
- **`6h AI quote_reserve_terminal_drop_50`** (`n = 600`, `2` pos from `2` pools, `30` rounds; clim `B = 0.003322`, `Beta(0.5,9.5)` `B = 0.003503`):
  - `ai:claude-haiku` (`B = 0.003556`, `BSS_c = -0.070`, `BSS_r = -0.015`, `AUC = 0.399`), `ai:deepseek-flash` (`B = 0.003604`, `BSS_c = -0.085`, `AUC = 0.401`), `ai:glm-flash` (`B = 0.003706`, `BSS_c = -0.116`, `AUC = 0.641`), `ai:gemini-flash` (`B = 0.010351`), `ai:openai-mini` (`B = 0.021691`, `AUC = 0.648`), `tier1_persistence` (`B = 0.008665`).

#### C. 24-Hour Horizons (`independent/v3.0`)
- **`24h AI quote_reserve_drop_50`** (`n = 580`, `8` pos across `2` pools/episodes, `29` rounds; clim `B = 0.013603`, `Beta(0.5,9.5)` `B = 0.013764`):
  - `ai:deepseek-flash`: `B = 0.013859`, `LL = 0.0766`, `BSS_c = -0.019`, `BSS_r = -0.007` (`CI -0.0005 to +0.0010`), `AUC = 0.450`
  - `ai:claude-haiku`: `B = 0.014396`, `LL = 0.0827`, `BSS_c = -0.058`, `BSS_r = -0.046` (`CI -0.0003 to +0.0018`), `AUC = 0.293`
  - `ai:glm-flash`: `B = 0.015802`, `LL = 0.0891`, `BSS_c = -0.162`, `BSS_r = -0.148`, `AUC = 0.322`
  - `ai:gemini-flash`: `B = 0.025344`, `LL = 0.1223`, `BSS_c = -0.863`, `AUC = 0.451`
  - `ai:openai-mini`: `B = 0.047372`, `LL = 0.2100`, `BSS_c = -2.482`, `AUC = 0.479`
  - `tier1_persistence`: `B = 0.040590`, `AUC = 0.363`; `tier2_ewma_trend`: `B = 0.068661`.
- **`24h AI quote_reserve_persistent_distress`** (`n = 580`, `7` pos across `2` pools/episodes, `29` rounds; clim `B = 0.011923`, `Beta(0.5,9.5)` `B = 0.012051`):
  - `ai:deepseek-flash`: `B = 0.011958`, `LL = 0.0663`, **`BSS_c = -0.0029`**, `BSS_r = +0.0077` (`CI -0.0007 to +0.0010`, straddles zero), `AUC = 0.470`
  - `ai:claude-haiku`: `B = 0.012033`, `LL = 0.0674`, **`BSS_c = -0.0092`**, `BSS_r = +0.0015` (`CI -0.0006 to +0.0011`, straddles zero), `AUC = 0.461`
  - `ai:glm-flash`: `B = 0.013028`, `BSS_c = -0.093`, `AUC = 0.450`; `ai:gemini-flash`: `B = 0.019892`, `AUC = 0.482`; `ai:openai-mini`: `B = 0.020976`, `AUC = 0.499`.
  - **Skeptical check on `post_burnin` (`n=480, pos=3`):** Although `haiku` and `deepseek` beat the `n_prior >= 20` expanding empirical average (`BSS_pb = +0.028` and `+0.038`), that is a **base-rate non-stationarity artifact**: `4/7` positives occurred during the Dec 5–6 burn-in (`4.0%`), so the expanding empirical base rate remained inflated above the subsequent `3/480 = 0.625%` rate, while both models' `AUROC` stayed `< 0.50` (`0.461`, `0.470`).

#### D. 72-Hour Horizons (`independent/v3.0`, Matured Cohorts)
- **`72h AI quote_reserve_drop_50`** (`n = 120`, `5` pos from `2` pools, `6` rounds; clim `B = 0.039931`, `Beta(0.5,9.5)` `B = 0.040060`):
  - `ai:deepseek-flash`: `B = 0.040615`, `LL = 0.1856`, `BSS_c = -0.017`, `BSS_r = -0.014` (`CI -0.0016 to +0.0037`), `AUC = 0.417`
  - `ai:claude-haiku`: `B = 0.040972`, `LL = 0.1894`, `BSS_c = -0.026`, `BSS_r = -0.023`, `AUC = 0.437`
  - `ai:glm-flash`: `B = 0.041032`, `LL = 0.1815`, `BSS_c = -0.028`, `BSS_r = -0.024`, `AUC = 0.470`
  - `ai:gemini-flash`: `B = 0.049760`, `BSS_c = -0.246`, `AUC = 0.410`
  - `ai:openai-mini`: `B = 0.063283`, `BSS_c = -0.585`, `AUC = 0.640`
  - `tier1_persistence`: `B = 0.098863`, `AUC = 0.502`; `tier2_ewma_trend`: `B = 0.128483`.
- **`72h AI quote_reserve_persistent_distress`** (`n = 120`, `5` pos from `2` pools, `6` rounds; clim `B = 0.039931`, `Beta(0.5,9.5)` `B = 0.040060`):
  - `ai:glm-flash` (`B = 0.040861`, `BSS_c = -0.023`, `AUC = 0.441`), `ai:deepseek-flash` (`B = 0.040951`, `BSS_c = -0.026`, `AUC = 0.470`), `ai:claude-haiku` (`B = 0.041011`, `BSS_c = -0.027`, `AUC = 0.388`), `ai:gemini-flash` (`B = 0.044177`, `AUC = 0.467`), `ai:openai-mini` (`B = 0.048468`, `AUC = 0.555`), `tier1_persistence` (`B = 0.060721`).

### 6.4 Answer to Central Question

**Does AI demonstrate incremental forecasting value over inexpensive statistical approaches when given identical point-in-time evidence?**  
**No.** Across `8` evaluated `(horizon, target)` AI cohorts (`1h`, `6h`, `24h`, `72h`) and `5` AI models (`40` model-cohort tests), **zero models (`0/40`) achieve positive BSS against the retrospective in-sample empirical climatology reference** (`BSS_c < 0` in `40/40` cells, zero survived Holm-Bonferroni), and zero achieve statistically significant positive skill over the **strictly prospective `Beta(0.5, 9.5)` empirical base rate** (all mint-clustered 95% CIs include or exceed zero). AI outperforms `tier1_persistence` and `tier2_ewma_trend` on Brier score solely by predicting near-zero probabilities (`1%–4%`) rather than `7%–35%`—an advantage replicated at `$0.00` marginal cost and `<1 ms` latency by the deployable prospective `Beta(0.5, 9.5)` base-rate benchmark. On the one target with rich signal (`1h swap_activity_persists`), the simple rule baseline (`AUROC 0.956`) dramatically out-discriminates every LLM (`AUROC 0.431–0.559`). Limited information (only `2` collapsing pools at `6h–72h`, high reserve immobility, and absence of off-chain orderflow/creator metadata) and rare outcomes (`0.1%–4.2%` base rates) sharply bound predictability.

---

## 7. Matured 72-Hour Cohort Analysis

All `18` `72h` rounds (`9` Conv + `9` AI, `540` total challenges, `100%` Devnet-verified with `105–571 s` headroom) were audited individually:

- **Matured before December 8 freeze (`2` rounds, `60` challenges):** `indep-1796488200-72h` (`0/20` pos) and `ai-1796488200-72h` (`2/40` pos from `Pool #05`, `Dec 5 16:53Z → Dec 8 16:53Z`).
- **Matured since December 8 freeze (`10` additional rounds, `300` newly matured challenges, `+500%` matured sample growth):**
  - `Dec 6 01:03Z` (`ai-1796517900-72h`): `2/40` pos (`Pool #05`).
  - `Dec 7 00:49Z/01:01Z` (`indep`/`ai-1796604300-72h`): `0/20` and `0/40` pos.
  - `Dec 8 00:49Z/01:01Z` (`indep`/`ai-1796690700-72h`): `2/20` and `2/40` pos (**`Pool #13` secondary collapse** on Dec 10).
  - `Dec 9 00:49Z/01:01Z` (`indep`/`ai-1796777100-72h`): `2/20` and `2/40` pos (`Pool #13`).
  - `Dec 10 00:49Z/01:01Z` (`indep`/`ai-1796863500-72h`): `2/20` and `2/40` pos (`Pool #13`, maturing `2026-12-13T00:49Z–01:01Z`).
- **Pending and strictly excluded (`6` rounds, `180` challenges):** `Dec 11`, `Dec 12`, and `Dec 13` rounds (`maturing Dec 14–16`), never prematurely settled.
- **Did matured 72-hour cohorts change earlier conclusions?** They **doubled the distinct collapsing pools** (`N_eff = 1 → 2` pools/episodes) and confirmed **100% concordance** between `quote_reserve_drop_50` and `quote_reserve_persistent_distress` (`5/5` AI, `3/3` Conv—zero recoveries), **without altering the negative predictive-skill conclusion** (`BSS_c -0.017 to -0.585`, `AUROC 0.388–0.640`).

---

## 8. Inference Economics

Across all `135` AI rounds (`675` model requests; `86` rounds / `430` requests since Dec 8):

| Slot (`Model ID`) | Reqs (`Ok / Inv / Err`) | Post-Dec 8 (`Ok / Reqs`) | Mean / p95 Latency (ms) | Valid / Abst / Scorable | Total Spend (USD) | Cost / Valid Forecast | Cost / Scorable Forecast | Incremental Skill / `$` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `ai:deepseek-flash` (`deepseek/deepseek-v4.1-flash`) | `135` (`128 / 6 / 1`) | **`86 / 86`** | `3,038 / 3,217` | `5,120 / 280 / 4,331` | `$0.1163` | `$0.0000227` | `$0.0000269` | *N/A (non-positive skill)* |
| `ai:glm-flash` (`z-ai/glm-5.3-flash`) | `135` (`130 / 5 / 0`) | `84 / 86` | `2,953 / 3,086` | `5,124 / 276 / 4,175` | `$0.2330` | `$0.0000455` | `$0.0000558` | *N/A (non-positive skill)* |
| `ai:claude-haiku` (`anthropic/claude-haiku-5.5`) | `135` (`134 / 1 / 0`) | **`86 / 86`** | `3,027 / 3,066` | `5,321 / 79 / 4,377` | `$0.3019` | `$0.0000567` | `$0.0000690` | *N/A (non-positive skill)* |
| `ai:gemini-flash` (`google/gemini-3.5-flash-lite`) | `135` (`135 / 0 / 0`) | **`86 / 86`** | `2,862 / 3,059` | `5,400 / 0 / 4,397` | `$0.7543` | `$0.0001397` | `$0.0001715` | *N/A (non-positive skill)* |
| `ai:openai-mini` (`openai/gpt-5.4-mini`) | `135` (`134 / 1 / 0`) | `85 / 86` | `2,984 / 3,124` | `5,360 / 40 / 4,357` | `$1.2827` | `$0.0002393` | `$0.0002944` | *N/A (non-positive skill)* |
| **AI Total** / **Conventional Baselines** | **`675`** (`661 ok`) | **`427 / 430` (`99.3%`)** | `~2.97 s` / `< 1 ms` | `26,325 / 675 / 21,637` | **`$2.6883`** / `$0.00` | `$0.0001021` | `$0.0001242` | *Unjustified in this experiment* |

*(Note: `$2.6883` actual `ai_inference` spend vs. `$2.7056` `ai_budget` ledger total including `$0.0174` pre-Dec 4 stranded/unattributed accounting reconciliations. Across an `11×` cost spread from `$0.1163` DeepSeek to `$1.2827` GPT-5.4-mini, this experiment has not demonstrated incremental predictive benefit sufficient to justify additional inference expense.)*

---

## 9. Scientific Limitations

1. **24-hour cohort rotation (`DR_DATA_HOURS=24`):** CoinGecko monitored pools are right-censored at `24h` (`n_risk = 0` at `36h–168h`), prohibiting 7-day or 30-day survival inference.
2. **Small effective positive sample size (`N_eff`) in the independent panel:** Despite `63,906` forecast records, all `6h`, `24h`, and `72h` drawdown positives originate from just **`2` pools** (`Pool #05` and `Pool #13`), and all `1h AI` swap positives originate from **`1` pool** (`Pool #06`).
3. **Informative censoring (`txcov/v1`):** `Pool #06` (`100%` of swap positives) and `Pool #09` (`0%` resolved) account for `81%` of post-Dec 5 swap censoring, biasing raw resolved positive rates downward.
4. **Incomplete information set:** Frozen evidence packets provide pool-level reserves, changes, volatility, and witnessed swaps—excluding token-holder concentration, deployer wallet history, social flows, and Mempool/Jito bundle telemetry.
5. **Single-venue & small-panel scope:** Independent Solana measurements track `20` PumpSwap AMM pools (not Raydium/Meteora), and CoinGecko `new_pools` top-page discovery saturates at `20` pools per 15-minute slot (`1,920/day`).

---

## 10. Independent Scientific Challenge

| Skeptical Question | Empirical Audit Answer |
| --- | --- |
| **1. What could make results misleading?** | Confusing `24h` cohort turnover for multi-day survival, mistaking `N=63,906` correlated forecast rows for `63,906` independent tests, or citing AI Brier wins over miscalibrated `tier1_persistence` as "AI skill." |
| **2. Are denominators correct?** | Yes, after fixing Dec 3 row-duplication and Dec 7 model-counter bugs: `63` monitored pools vs `2,060` 24h discovery pools (`CoinGecko`), `20` independent pools, and `2` distinct collapsing pools in `v3.0`. |
| **3. Are observations mistaken for independent events?** | Checked explicitly: `8` `24h AI` positives and `5` `72h AI` positives come from just `2` collapse episodes (`Pool #05` & `Pool #13`); mint-clustered and round-clustered CIs account for dependence. |
| **4. Dominated by one pool or market move?** | Yes in Proof of Signal (`1` pool for `1h` swaps, `2` pools for `6h–72h` drawdowns); no in CoinGecko `1h` halvings (`159` repricing-classified and `140` non-repricing-classified pools across `12` days, max `7` events/slot). |
| **5. Could measurement artifacts explain distress?** | `E0/E1` unit shift explained `9` legacy Dec 2 positives (excluded). On CoinGecko, `49.7%` (`239/481`) of `1h` halvings are empirical token repricing; remaining `41` exact-zero and `155` `≤1%` drops never revert (`0/196`), consistent with persistent distress or delisting rather than transient API glitches, though non-repricing classification alone does not prove on-chain LP withdrawal. |
| **6. Is censoring informative?** | **Yes—strongly.** Both in CoinGecko (`24h` rotation censoring + `0/35` post-zero recovery) and in `txcov/v1` (`2/20` busiest pools = `205/253` or `81.0%` of censoring; unobserved outcomes are never inferred). |
| **7. Fair baseline advantage/disadvantage?** | Fixed heuristics (`persistence`/`ewma`) are over-pessimistic (`35%` vs `1%`), disadvantaging them on Brier; hence benchmarking against `Beta(0.5,9.5)` and in-sample climatology is essential. |
| **8. Are blockchain commitment claims defensible?** | **Yes, strictly scoped:** Devnet SPL Memo v2 proves *when* a batch Merkle root existed (`4/4` spot-verified on `api.devnet.solana.com` with `562–576 s` headroom)—never accuracy. Individual leaf reveal still requires private nonces/envelopes. |
| **9. Are public claims stronger than evidence?** | Current Dec 8 `README.md`/`HACKATHON_SUBMISSION.md` are dated and `evidence_lock.py` would fall back to stale Dec 8 `1/20` text unless updated; current live `/proof-of-signal` properly withholds rankings. |
| **10. What did we expect to discover that we did not?** | We expected `12` days of operation to yield `7-day` CoinGecko survival curves and at least `1` AI model beating climatology on `24h`/`72h` liquidity collapse. Neither materialized. |
| **11. What genuinely surprised us?** | (1) `0/768` CoinGecko monitored pools exceeded `24h` follow-up due to the `24h` working-store rotation; (2) `0/242` non-repricing `1h` halvings recovered in `120m`; (3) `Pool #09` dipped `51%` and snapped back in `15m` (`txcov` busy pool), contrasting total non-recovery in quiet pools. |
| **12. What can this experiment not answer?** | True `7-day` and `30-day` pool survival, whether AI with off-chain social/holder/wallet features beats baselines, and whether rare-event skill emerges across `>= 50` independent collapse episodes. |

### Classification of Headline Findings

| Proposed Headline Finding | Verdict | Key Evidence & Strongest Alternative Explanation |
| --- | --- | --- |
| **F1. Zero-recovery dichotomy in CoinGecko `1h` halvings (`49.7%` repricing-classified vs `0/242` window / `0/140` pool-level non-repricing `2h` recovery)** | **`SUPPORTED`** | `63,854` windows (`481` halvings); `0/242` (`241` @ `+120m`) non-repricing windows and **`0/140` distinct pools** (`CI 0%–2.67%`) recovered `≥50%` in `120m`; `5/294` (`1.7%`) full-followup recovery. *Alt. explanation:* Non-repricing snapshot drops could reflect pool delisting or stale `0.0` caches rather than on-chain LP withdrawals; countered by `155` `≤1%` non-zero dust windows also showing `0/155` recovery. |
| **F2. Early-enrollment hazard concentration (`88.8%` [`261/294`] of `24h` halvings occur in hour `0–1` post-enrollment, conditional `S(24h)=0.6073`)** | **`SUPPORTED`** *(Conditional)* | `n=750` (`496–415` at risk); `12.04%` hourly halving rate in `0–2h` vs `0.024%` in `18h+`. *Alt. explanation:* Top-page `new_pools` selection enrolls newly launched pools (`median ~36s` post-creation) during peak launch volatility; applies conditionally to enrolled `liquidity>0` cohorts, not unconditionally to all Solana tokens. |
| **F3. Concentration of censoring in Solana `txcov/v1` (`2/20` pools = `205/253` or `81.0%` of censoring, `55/55` resolved positives in `Pool #06`)** | **`SUPPORTED`** | `2,768` settled post-Dec 5 challenges; `Pool #06` (`30.7%` resolved, `55/55` pos) & `Pool #09` (`0%` resolved). Unobserved censored outcomes are never inferred. *Alt. explanation:* Fixed `20`-call/tick RPC cap under-resources high-tx pools—which *is* the mechanism of informative MNAR censoring. |
| **F4. AI forecasts do not beat empirical climatology (`0/40` positive `BSS_c`, `AUROC ~0.4–0.5`)** | **`SUPPORTED`** | `40/40` model-cohort cells `BSS_c < 0` vs retrospective in-sample climatology; zero significant skill vs prospective `Beta(0.5,9.5)`; `$2.69` actual (`$2.7056` ledger) spend has not demonstrated incremental benefit sufficient to justify inference cost. *Alt. explanation:* Low statistical power (`N_eff = 2` `v3.0` collapsing pools) cannot rule out tiny positive skill (`<1%`), though large practical skill is ruled out. |
| **F5. Non-reverting collapse in PumpSwap (`3/20` full-E1 drawdowns, `1/3` `>=50%` rebound, `0/3` recoveries to `>=80%`)** | **`PRELIMINARY`** | `259.75 h` E1 span, `3/20` `>=50%` drawdowns (`Pool #13`, `#05`, `#09`) vs `2` distinct collapsing pools in `v3.0`. Small sample (`N=20`, `3` events) cannot generalize to all Solana AMMs. |
| **F6. `7-day` (`168h`) CoinGecko pool survival rate** | **`UNSUPPORTED`** | `n_risk = 0` beyond `24h` (`DR_DATA_HOURS=24` rotation); strictly unidentifiable in current collector design. |
| **F7. Post-burn-in AI Brier edge (`+2.8%–3.8%` vs expanding base rate on `24h` persistent distress)** | **`UNSUPPORTED`** *(Artifact)* | Explained by base-rate drift (`4.0%` burn-in → `0.625%` post-burn-in) while `AUROC < 0.50` (`0.461`, `0.470`) and `BSS_c < 0`. |

---

## 11. Hackathon Research Conclusions

### Synthesis Answers

1. **Ecology of Solana's long-tail markets:** Most newly enrolled CoinGecko pools experience their decisive liquidity stress in the first `60 minutes` after cohort enrollment (`S(1h) = 0.6520 → S(24h) = 0.6073`), half (`49.7%`) of apparent `1h` crashes are empirically classified as token repricing rather than non-repricing drops, and non-repricing halvings show near-zero recovery (`0/242` windows and `0/140` distinct pools in `2h`; `1.7%` across full `24h` follow-up). On PumpSwap Mainnet over `10.82 days`, most quiet pools sit dormant (`13/20` zero swaps) while rare active pools dominate both swap volume and RPC verification censoring (`205/253` censored windows in `2/20` pools).
2. **AI forecasting on frozen on-chain evidence:** When stripped of hindsight and future leakage, frontier lightweight LLMs (`Claude Haiku`, `DeepSeek`, `Gemini Flash-Lite`, `GLM`, `GPT-5.4-mini`) achieve respectable **base-rate calibration** (`~1%–5%` vs naive `35%` heuristics) yet **zero incremental discrimination** (`AUROC ~0.40–0.55`) over empirical climatology. A `15`-line deterministic rule still out-discriminates all `5` LLMs on `1h` swap activity (`AUROC 0.956` vs `0.43–0.56`).
3. **Economics of model inference:** Within this experiment, `$2.6883` actual AI inference spend (`$2.7056` budget-ledger total) across `675` API calls (`~3 s` latency) has not demonstrated incremental predictive benefit sufficient to justify additional inference expense over a deployable `$0.00` (`<1 ms`) prospective `Beta(0.5, 9.5)` empirical base-rate benchmark (`11×` model price spread yielded zero accuracy gain).
4. **Contribution of blockchain accountability:** Solana Devnet SPL Memo v2 batch Merkle roots (`474/481` verified, `94–577 s` before deadlines) solve the **timestamping and anti-cherry-picking problem**—proving *when* predictions were locked—even though verification of accuracy still requires off-chain reveal envelopes and honest outcome resolution.
5. **What CoinGecko made possible:** Uniform multi-DEX discovery (`24,057` pools across `10+` Solana venues) and normalized USD liquidity/price/volume/trade feeds at `0.0%` missingness (`1,135/1,135` slots) enabled separating token repricing from liquidity withdrawals—something raw single-DEX Solana vault reads (`quote_raw`) cannot do without external pricing.
6. **Next steps for a longer-running observatory:** Pin a fixed stratified discovery cohort across `7–30 days` in the archive worker (removing the `24h` rotation ceiling), add deployer/holder/social features to the AI packet, and expand the independent Solana panel to `100+` active pools via filtered RPC/Geyser streams.

### Top 5 Lessons for Hackathon Judges

1. **Cohort rotation silently caps longitudinal survival (`24h` ceiling vs. `7-day` goal):**
   - *Technical:* Despite `283.5 h` of R2 archive, `ingest` selects monitored pools from a rolling `24h` D1 table, leaving `n_risk = 0` past `24h` (`415` at `24h` → `0` at `48h/168h`).
   - *Plain English:* Our archive ran for 12 days, like a trail camera running all month, but it swapped out tagged pools every 24 hours—so we proved 24-hour survival rigorously and honestly refused to fake a 7-day curve.
2. **Half of "rug pulls" in USD terms are empirically classified as token repricing, not proven withdrawals:**
   - *Technical:* Across `63,854` `1h` windows, `239/481` halvings (`49.7%`) were repricing-classified (`price < 0.5×`); the `242` non-repricing-classified windows (`140` distinct pools) had `0/242` window (`0/140` pool-level) `≥50%` recovery within `2h`.
   - *Plain English:* When a pool's dollar liquidity drops by half, half the time the token's price simply fell; in the other half, dollar liquidity collapsed without a price halving—and across 140 distinct pools, none recovered within two hours.
3. **Censoring in on-chain activity is systematic, not random (`81%` in `2` pools):**
   - *Technical:* `txcov/v1` achieved `90.9%` binary resolution overall, yet `2/20` busy/bot-spammed pools generated `81%` of censored windows and `100%` of positive swap outcomes.
   - *Plain English:* Quiet pools are easy to verify, while busy pools overflow transaction limits—meaning any system that ignores missing data silently deletes the market's most active tokens.
4. **Honest null results protect against AI calibration illusions:**
   - *Technical:* All `5` LLMs beat `tier1_persistence` on Brier score solely via conservative `1–5%` base-rate priors, while trailing in-sample climatology (`BSS_c < 0` in `40/40` cells) and trailing rules on `1h` swap `AUROC` (`0.956` vs `0.43–0.56`).
   - *Plain English:* Comparing AI against a poorly tuned baseline makes AI look smart for free; once we compare against simple historical averages, none of the five AI models beat a basic statistical baseline—so we kept rankings withheld.
5. **Cryptographic receipts lock timing, not truth:**
   - *Technical:* `474/481` Merkle batch roots finalized on Solana Devnet before deadlines (`94–577 s` headroom), guaranteeing non-retroactive pre-registration while keeping raw licensed data off-chain.
   - *Plain English:* Sealing predictions on Solana before the clock starts works like a postmarked envelope—it proves nobody cheated after seeing the answer, even when the answer is "nobody beat the baseline yet."

---

## 12. Recommended Future Research

1. **Pinned 30-day CoinGecko cohorts:** Separate long-lived cohort retention (`pin = 1` for `30 days` on `100` stratified newborn pools) from the `24h` rolling working cache to enable true 7-day and 30-day Kaplan–Meier survival.
2. **Rich cross-domain feature packets:** Evaluate whether adding token holder concentration, LP lock/burn status, and creator history (`independently_sourced_evidence`) unlocks positive AI forecasting skill (`BSS > 0`).
3. **Larger active Solana panel (`N >= 100` pools):** Increase active PumpSwap/Raydium pool count using Helius/Geyser streaming so `N_eff` reaches `>= 25` distinct collapse episodes per month.

---

## 13. Public Claims Approved by the Evidence

- *"Between Dec 1 and Dec 13 (`15:30 UTC`), Dead Reckoning's CoinGecko collector captured `1,135/1,135` scheduled 15-minute windows (`0` gaps, `95,323` deduplicated observations across `24,057` distinct pools)."*
- *"In the trailing 24-hour CoinGecko frame at cutoff, `2,060` discovered pools spanned `1,996` distinct base mints (`85.1%` Pump.fun, `6.5%` PumpSwap, `6.4%` Meteora); `63` pools (`62` mints) were actively monitored (`36.5%` distressed or dormant on Dec 13)."*
- *"Conditional on cohort enrollment with positive USD liquidity (`n = 750`, `415` at risk at `24h`, `456` right-censored), 24-hour Kaplan–Meier survival against a `≥50%` USD liquidity drop is `60.73%` (`95% CI: 57.13%–64.12%`; Manski bounds `0.0000–0.6080` all-censored / `0.5533–0.6080` early-censored), with `88.8%` (`261/294`) of observed drops occurring in the first hour after cohort enrollment."*
- *"Across `63,854` exact 1-hour CoinGecko windows (`481` `≥50%` drops), `239/481` (`49.7%`) were repricing-classified (`price < 0.5×`) and `242/481` (`50.3%`, `140` distinct pools) were non-repricing-classified; `0/242` windows (`241` observed at `+120m`) and `0/140` distinct pools (`CI 0%–2.67%`) recovered `≥50%` within 2 hours."*
- *"On the independent Solana Mainnet PumpSwap panel (`20` pools, `21,853` total snapshots; `20,720` integer `quote_raw` E1 snapshots across `259.75 h`), `3/20` pools remained completely reserve-immobile across `10.82 days`, `3/20` experienced `≥50%` drawdowns (`1/3` recovered `≥50%` in `15m`, `0/3` recovered `≥80%`), and `2/20` active pools accounted for `205/253` (`81.0%`) of post-Dec 5 censored swap windows (unobserved outcomes never inferred)."*
- *"Proof of Signal issued `63,906` prospective forecasts across `481` rounds (`135` AI rounds, `26,325` AI predictions, `675` abstentions, `$2.6883` actual AI spend / `$2.7056` ledger total, `474/481` Devnet-verified commitments, `12/18` matured `72h` rounds / `360` challenges with `2` distinct collapsing pools in `v3.0`), achieving `0/40` positive BSS results against retrospective empirical climatology (`evaluation_status = withheld`); additional AI inference expense is not justified by demonstrated skill in this experiment."*

## 14. Claims That Must NOT Be Made

- **DO NOT** claim any 7-day (`168h`) or 30-day pool survival rate from CoinGecko data (`n_risk = 0` past `24h`), and **DO NOT** present `60.73%` as an unconditional population-wide 24-hour survival probability.
- **DO NOT** claim non-repricing halvings prove on-chain LP withdrawal, and **DO NOT** infer unobserved outcomes of censored `txcov/v1` windows.
- **DO NOT** claim any AI model beat conventional baselines or has positive predictive skill (`0/40` positive BSS vs retrospective empirical climatology), and **DO NOT** characterize the retrospective in-sample climatology reference as a deployable zero-cost competitor.
- **DO NOT** imply `$2.69` vs `$0.00` AI inference efficiency proves AI value or cite `Tier 1` rule `AUROC` (`0.956`) as AI skill.
- **DO NOT** claim Devnet SPL Memo receipts prove forecast accuracy, or that individual leaf inclusion proofs are publicly verified without private reveal envelopes.
- **DO NOT** pool licensed CoinGecko USD figures with independent Solana `quote_raw` balances, or imply CoinGecko gave written endorsement/blanket license exemption beyond ticket `#26850` owner interpretation.
- **DO NOT** claim `0` missed windows or `100%` Devnet verification across all time (`4` historical pre-Dec 8 missed PumpSwap slots and `7` unverified commitments remain in the record, including `1` Dec 12 conventional expiry).

---

## 15. Submission Readiness Audit (`README.md`, `HACKATHON_SUBMISSION.md`, Video Runbook)

| Target File | Exact Discrepancies Found vs. Dec 13 Evidence (`2026-12-13T15:30Z`) | Required Action Before Submission / Render |
| --- | --- | --- |
| **`README.md`** | Dated Dec 8 metrics (`165.75 h` archive, `31,326` forecasts, `250` rounds, `244` verified Devnet, `12,593` snapshots, `[DEMO VIDEO LINK — PENDING]`, Dec 8 screenshots). | Refresh dated metrics to Dec 13 cutoff (`283.5 h` span, `63,906` forecasts, `481` rounds, `474` verified Devnet, `21,853` snapshots), feature verified Dec 13 receipt (`ai-1797165000-24h` / `3TdLRQDLE...`), add `DECEMBER_13_FINAL_RESEARCH_REPORT.md` to Documentation Index, and update video link post-upload. |
| **`HACKATHON_SUBMISSION.md`** | Previously held Dec 8 placeholder counts (`as of 2026-12-08T19:15:48Z`), listing `2,057` discovery / `70` monitored pools, `1/20` drawdowns (`N_eff=1`), `8` `72h` rounds (`60` resolved), `$1.2440` spend, and *"pending web deploy of readiness branch"* in §12 & §13. | **Updated Dec 13:** Refreshed §10/§12 to `2026-12-13T15:30:00Z` evidence (`2,060` discovery / `63` monitored, `3/20` E1 drawdowns / `N_eff = 2` MH episodes, `18` `72h` rounds with `12` matured / `360` resolved, `$2.6883` actual AI spend), marked `dead-reckoning-web` readiness deploy **LIVE** (`2026-12-08T20:59:54Z`), featured Dec 13 verified receipt (`ai-1797165000-24h`), and preserved Video + X links pending owner upload. |
| **`video/scripts/evidence_lock.py` (`9bff925`)** | **Critical parser & hardcoding defects:** (1) `lr.get("research_digest", {}).get("findings_detail")` looks for `"title"` when `/api/snapshot` publishes `research_digest.findings[].headline` and `2026-12-13.json` uses `"headline"`, causing `evidence_lock.py` to fall back silently to hardcoded `indep_collapses = 1, indep_recoveries = 0`! (2) Live `research_digest` reports a **rolling 71.75h window** (`0` collapses), whereas full `10.82-day` E1 records `3/20` `>=50%` drawdowns (`2` persistent collapses, `0` `80%` recoveries). (3) Line 345 hardcodes `"N_eff = 1 collapsing pool as of Dec 8"` in `scientific_qualifications`. | Patch `evidence_lock.py` (on `feat/hackathon-video-production` when authorized for video refresh) so Scene 6 narration and `scientific_qualifications` cite exact Dec 13 full-E1 vs rolling-72h facts (`3/20` E1 drawdowns, `0` `>=80%` recoveries, `12/18` matured `72h` rounds, `N_eff = 2` MH collapse pools) rather than falling back to Dec 8 `1/20`. |
| **`video/DEC13_REFRESH_RUNBOOK.md`** | Pre-flight §2 step 1 asks to verify readiness branch merge/deploy (already live on `main` `36f46ea` & `dead-reckoning-web` since Dec 8). | Confirm §2 step 1 is already satisfied, apply `evidence_lock.py` narration fix above, then run `npm run test:verifier && npm run refresh:final`. |
