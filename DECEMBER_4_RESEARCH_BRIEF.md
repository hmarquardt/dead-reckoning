# Dead Reckoning — Morning Intelligence Brief, 4 December 2026

Read-only analysis. Nothing was deployed, reconfigured, funded or fixed. All windows are UTC.
**Two evidence lanes are kept separate throughout**: CoinGecko (licensed, ingest lane) and
independent Solana (RPC, forecast lane). No ranking is published, no skill claim is made, and no
causation is asserted. Numbers are read from production D1, the protected `/diagnostics` and
`/licensing` endpoints, and the public bundle; no paid provider call was made for this brief.

**Snapshot time:** `2026-12-04T15:18Z` (diagnostics) → `15:22Z` (licensing/archive).

> **Correction issued 2026-12-04T16:05Z, before publication.** The first draft of §5.3 and §6
> reported "43 events, 20 zero-reserve artefacts, 9 withdrawals". That count came from a filter that
> silently dropped rows whose liquidity was exactly `0.0`, which both inflated the event count and
> mislabelled persistent collapses as transient reporting errors. The corrected, corroborated
> decomposition is **47 events: 14 repricing, 32 collapse-to-≤1 %-of-prior, 1 moderate** — see §5.3.
> The corrected figures are the ones carried into the published edition. §5.1 was corrected the same
> way (18 paired pools, 4/3/2 down >10/>25/>50 %).

---

## 1. Overnight operational verification

### 1.1 Service health

| Surface | Measurement | Verdict |
|---|---|---|
| CoinGecko collection | last snapshot `15:15:52.876Z`; `stale:false`; `snapshot_stale:false`; lease held by `cloudflare-worker` (fencing token 2) | healthy |
| Collection continuity | 96/96 windows observed in 24 h; `gaps: 0`; 7,042 snapshot rows over 97 slots | healthy |
| Population | 70 selected pools of 2,060 discovered (2,060 pools / 1,999 mints); mean discovery lag 73.1 s | as configured |
| Private archive | 176 chunks · 20,739 rows · 3.26 MB; span `2026-12-01T20:00Z → 2026-12-04T14:00Z` (65.75 h); **verify 50/50 digests OK**, `unarchived_rows 0`, `unarchived_slots 0` | complete |
| Entitlement / gates | ticket #26850; expires `2027-01-01T00:00:00Z`; 656 h remaining; archive ✓ research ✓ publication ✓; all seven preserved restrictions still `false` | as designed |
| Publication | bundle `independent-public-2026-12-04T15`, generated `15:15:48Z`, age 387 s, `sha256 784262e2…`; licensed edition `licensed-edition-2026-12-04`, generated `15:00:49Z`, age 1,285 s, `sha256 d8850d19…`; 0 publication failures in 24 h | fresh |
| CoinGecko credits | 327 today of 1,200; 1,367 reserved / 1,291 consumed over 31 d of 30,000; vendor reports 1,257 this month, 498,743 remaining, local-vs-vendor delta **+66** (local ahead = conservative) | inside caps |
| Solana RPC | 740 credits today of 5,000; 2,548 of 100,000 this month; 1,151 calls/24 h; 0 throttled; 0 blocked endpoints (`mainnet.helius-rpc.com`) | inside caps |
| AI budget | `$0.060654` today of `$1.00`; `$0.157373` of `$10.00`; 21 requests today, 46 total; ledger internally consistent (`day_reserved = 0`) | inside caps |
| Alerts | one `attestation_failure` warning at `2026-12-04T00:00:48Z` (`finality_observed_after_deadline`, the pre-fix 00:00 round); `DR_ALERT_WEBHOOK_URL` still unset so nothing pages | known gap |

### 1.2 The three requested AI rounds

All three ran on the natural 6/day schedule, committed 320 leaves each, and were **attested on the
first attempt** — the first fully natural exercise of the repaired scheduler.

| Round (origin) | Models OK | Predictions / abstentions | AI commitment | Finality vs deadline | Matured outcomes | Cost |
|---|---|---|---|---|---:|---:|
| `ai-1796356800-1h` (04:15:57) | **5 / 5** | 200 / 0 | slot 529257119, block `04:01:28`, observed `04:01:31`, attempts 1 | **569 s early** (dl `04:10:57`) | 20 reserve → 20 negative; 20 swap → 18 censored + 2 negative | `$0.014973` |
| `ai-1796371200-1h` (08:16:07) | 4 / 5 | 159 / 41 | slot 529317211, block `08:01:54`, observed `08:01:58`, attempts 1 | **553 s early** (dl `08:11:07`) | same pattern | `$0.014311` |
| `ai-1796385600-1h` (12:15:58) | **5 / 5** | 200 / 0 | slot 529377061, block `12:01:31`, observed `12:01:33`, attempts 1 | **567 s early** (dl `12:10:58`) | same pattern | `$0.014980` |

Conventional commitments in the same three ticks: **3/3 verified**, 120 s / 106 s / 119 s before
their deadlines, attempts 1. Both lanes now fit one tick without starving each other.

**Overnight per-request detail (natural rounds).** Prompt tokens 4,229–6,547; completion 14–2,337;
latency 2,760–3,046 ms; every HTTP status 200; two routing facts worth recording — DeepSeek was
pinned to `DeepInfra` in all three rounds, while `glm-5.3-flash` was served by **three different
providers** (Parasail 04:00, Makora 08:00, Cohere 12:00) with an identical `returned_model`. Cost and
behaviour are stable across that drift, but it is an uncontrolled variable in the GLM cohort.

**Evaluation eligibility.** All three rounds carried verified commitments, so all three are eligible
for attested evaluation; the 04:00 round's 40 reserve and 40 swap cases matured inside the
`independent/v2.0` scorable cohort. Every AI round is 1 h horizon, so maturity at 15:18Z was
guaranteed for all three.

### 1.3 DeepSeek non-reasoning configuration — verdict

**Yes, it now produces valid forecasts in natural rounds — 2 of 3.**

| Round | completion tokens | status | cost | latency | provider |
|---|---:|---|---:|---:|---|
| 04:00 | 801 | `ok` — 40 predictions, mean p = 3.5 % | 620 µUSD | 3,044 ms | DeepInfra |
| 08:00 | 14 | `invalid_output` — `no_predictions_or_abstentions`, 40 abstentions | 242 µUSD | 1,111 ms | DeepInfra |
| 12:00 | 801 | `ok` — 40 predictions, mean p = 5.0 % | 619 µUSD | 3,005 ms | DeepInfra |

The starvation defect is gone: no round spent thousands of hidden reasoning tokens and returned
empty content. What remains is a **format-compliance** failure in one round of three (a 14-token
reply that is not the required JSON envelope), which degrades safely to abstention. Per-round cost
fell from ~2,156 µUSD to 242–620 µUSD. Cumulative: 280 abstentions of 360 cases, 2 of 9 requests
failed — DeepSeek is now a cheap, mostly-abstaining competitor rather than a broken one.

---

## 2. Scientific competition results

### 2.1 Cohort separation (the only valid way to read these numbers)

| Cohort | Rounds | Challenges | Status | Publication treatment |
|---|---:|---:|---|---|
| AI rounds, **verified** commitments | 5 (2 pilot + 04/08/12) | 200 | attested, matured | eligible |
| AI rounds, **expired** commitments | 4 (16/20/00 UTC pre-fix + one pilot) | 160 | matured but unattested | **excluded** from attested evaluation |
| Conventional, `features/v1.0` reserve cohort | — | 141 | legacy timing + unit-epoch break | published as `excluded_legacy_timing` |
| Conventional, `features/v1.0` swap cohort | — | 141 | no durable coverage | `indeterminate_transaction_coverage` |
| Conventional, `independent/v2.0` reserve | — | 510 scorable · 90 unverified-round · 20 pending | attested except unverified rounds | `scorable` |
| Conventional, `independent/v2.0` swap | — | 95 scorable · 495 censored · 10 unverified · 20 pending | coverage-limited | `scorable` / `censored_incomplete_coverage` |

The public artifact already refuses to rank: `ai_competition.evaluation = {status: "collecting",
ranking_published: false, eligible_resolved: 196, censored: 164}`. **This brief does not overturn
that** and publishes no ordering.

### 2.2 Attested AI cohort (5 verified rounds, matched challenges, identical evidence)

`n` = records submitted, `scored` = resolved with a prediction. All 5 rounds share roster revision
`ai-roster/v1.0`; DeepSeek's routing changed inside this cohort (pilot rounds = reasoning mode,
04:00+ = non-reasoning), so its sub-cohorts are shown as separate rows below rather than pooled.

| Model | Target | n | scored | + | − | cens | Brier | Log loss | coverage |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `ai:claude-haiku` | reserve | 100 | 80 | 0 | 80 | 0 | 0.0043 | 0.0645 | 0.80 |
| `ai:claude-haiku` | swap | 100 | 10 | 0 | 10 | 90 | 0.0049 | 0.0706 | 0.10 |
| `ai:deepseek-flash` | reserve | 100 | 40 | 0 | 40 | 0 | 0.0015 | 0.0357 | 0.40 |
| `ai:deepseek-flash` | swap | 100 | 4 | 0 | 4 | 90 | 0.0025 | 0.0513 | 0.04 |
| `ai:gemini-flash` | reserve | 100 | 100 | 0 | 100 | 0 | 0.0202 | 0.1463 | 1.00 |
| `ai:gemini-flash` | swap | 100 | 10 | 0 | 10 | 90 | 0.0088 | 0.0927 | 0.10 |
| `ai:glm-flash` | reserve | 100 | 99 | 0 | 99 | 0 | 0.0036 | 0.0587 | 0.99 |
| `ai:glm-flash` | swap | 100 | 10 | 0 | 10 | 90 | 0.0021 | 0.0461 | 0.10 |
| `ai:openai-mini` | reserve | 100 | 100 | 0 | 100 | 0 | 0.0059 | 0.0760 | 1.00 |
| `ai:openai-mini` | swap | 100 | 10 | 0 | 10 | 90 | 0.0214 | 0.1364 | 0.10 |
| `tier1_persistence` | reserve | 100 | 100 | 0 | 100 | 0 | 0.1225 | 0.4308 | 1.00 |
| `tier1_liquidity_activity_rules` | reserve | 100 | 100 | 0 | 100 | 0 | 0.3454 | 0.8870 | 1.00 |
| `tier2_ewma_trend` | reserve | 100 | 100 | 0 | 100 | 0 | 0.1812 | 0.5545 | 1.00 |
| baselines | swap | 100 ea | 10 ea | 0 | 10 | 90 | 0.0225 / 0.0408 / 0.1810 | 0.1625 / 0.2256 / 0.5542 | 0.10 |

**There are zero positive outcomes in this cohort.** Every Brier score is therefore `mean(p²)` on
negatives — a statement about how low a model's probabilities sat, not about discrimination. The AI
models look "better" than `tier1_persistence` only because they assigned lower probabilities to an
event that never occurred. Any ordering of this table would be an artefact of a one-sided outcome
distribution, so the minimum-sample criteria for ranking (both outcomes present, matched cases,
coverage parity) are **not met** and no ranking is issued.

### 2.3 Natural-round only (04:00 / 08:00 / 12:00, n = 60 per cell)

Reserve Brier — claude 0.0052, deepseek 0.0015, gemini 0.0225, glm 0.0026, openai 0.0042,
persistence 0.1225, EWMA 0.1812, rules 0.3479; **0 positives in 60 cases**. DeepSeek's 40 scored of
60 (20 abstentions) is the only coverage difference worth recording.

### 2.4 Costs actually incurred

| Item | Measured |
|---|---|
| Per natural round (5 requests) | `$0.014311 – $0.014980` (mean **`$0.014755`**) |
| Overnight 00/04/08/12 | `$0.060634` |
| Today (4 rounds + 1 diagnostic) | `$0.060654` of `$1.00` |
| Cumulative | `$0.157373` of `$10.00` |
| Reliability 24 h | 19 of 20 round requests `ok`; 1 `invalid_output`; mean latency 2.9 s, max 3.05 s |

### 2.5 Attested conventional results (baselines only, separated)

510 scorable reserve and 95 scorable swap cases exist for `independent/v2.0`; the 141 + 141
`features/v1.0` cases are excluded for legacy timing and a **unit-scaling break** (§5.3). Their
scores are not restated here: 2 positives exist across the whole v2 reserve population, one of them
in an unverified round, so the same one-sided-distribution objection applies.


---

## 3. Transaction coverage (txcov/v1) and capacity

### 3.1 Measured since activation (`2026-12-03T15:30:51Z`)

| Metric | Value |
|---|---|
| Windows created | **108** (107 `complete`, 1 `failed`) |
| Pages swept | 109 (mean 1.01 per window) |
| Signatures examined | 112; 2 transactions fetched; 2 swaps found; 0 gaps |
| Sweep start delay after window end | mean **1,280 s** (21.3 min), max 1,805 s |
| Sweep duration | mean 25 s, max 904 s (one window spanned a tick) |
| Coverage-attributable RPC | ≈114 calls of 1,114 in 24 h (**10.2 %**) |
| Credits, whole lane | 740 today / 2,548 this month (14.8 % / 2.5 % of ceilings) |

### 3.2 Demand reconciliation

| Lane | Swap challenges since activation | Resolved | Censored | Pending |
|---|---:|---:|---:|---:|
| AI (20/round × 6) | 120 | 12 | **108** | 0 |
| Conventional (10/round × 24) | 240 | 85 (83 −, 2 +) | 135 | 20 |
| **Total** | **360** | **97** | **243 (67.5 %)** | **20** |

Windows are keyed on `(pool, window, protocol)`, so an AI and a conventional challenge on the same
pool and hour share one sweep; that reuse absorbs the ~10 % lane collision, giving roughly **one
window per resolvable case**. Censoring reasons in full: **494** "sampled transaction history cannot
establish a swap-free interval" (no window at all; includes pre-txcov rounds), **10** "historical
cohort lacks timestamped raw outcome evidence", **1** `tick_call_budget_exhausted`.

### 3.3 Why supply is ~1.1 windows/tick against ~3.75/tick of demand

Per tick the lane may spend **12** RPC calls, of which **2** are reserved for coverage; the sweeper is
also capped at `maxWindows = 3` and `maxTxs = 6`. Collection used 7 of its 10 calls in the latest
tick, so the binding limit is the **2-call reserve**: one window with one new in-window signature
costs 2 calls (`getSignaturesForAddress` + `getTransaction`), which produces the observed ~1.1
windows/tick. The remaining queue is FIFO by due time, which is why the mean start delay (1,280 s)
exceeds the 20-minute resolution tolerance (1,200 s): **the backlog, not the chain, delays the sweep.**

### 3.4 Would raising the per-tick allowance help? Yes — materially, inside existing caps

| Lever | Now | Proposed | Effect |
|---|---|---|---|
| `DR_MAX_RPC_CALLS_PER_TICK` | 12 | **20** | room for collection (still 10) plus a real coverage lane |
| `DR_COVERAGE_RESERVED_CALLS` | 2 | **8** | ~4× windows/tick at 2 calls per window |
| `DR_RPC_CREDITS_PER_TICK` | 24 | **40** | keeps credits ≥ calls |
| `DR_COVERAGE_MAX_WINDOWS` | 3 | **6** | avoids the cap becoming the next limit |
| `DR_COVERAGE_MAX_TXS` | 6 | **12** | lets busy windows finish |

At 20 calls/tick: **1,920 calls/day ≈ 1,920 credits = 38 % of the 5,000 daily ceiling**; ≈57.6 k/month
= **58 % of 100,000** and **5.8 % of the 1 M Helius free credits**. Runtime: +8 calls × ~300 ms ≈
**+2.4 s per 15-minute tick** (≈0.3 % of the window) at or under the configured 5 RPS cap. Cloudflare
is far from binding: ~20 subrequests per invocation against a 1,000 allowance. Projected coverage:
3–4 windows/tick ⇒ **288–384 windows/day versus 360/day of demand at 6 AI rounds/day ⇒ 80–100 %
non-censored swap outcomes**, versus 30 % today.

**Recommendation (not activated):** adopt the table above one variable per tick, watching
`transaction_coverage.windows.status`, the `tick_call_budget_exhausted` count and the 24 h call
ledger. Do **not** raise the daily or monthly ceilings — they are not the constraint.

---

## 4. Hourly AI competition feasibility

Measured inputs: mean `$0.014755`/round (5 serial requests ≈15 s inference + ~6 s attestation),
19/20 requests OK, mean latency 2.9 s, p95 ≈3.05 s, 0 budget refusals, 0 timeouts. Window: now →
`2026-12-15T23:59Z` = **11.35 days**; `$9.8426` remaining of `$10.00`.

| Schedule | Rounds/day | Cost/day | Projected to 15 Dec | +25 % | +50 % | Cumulative | % of $10 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **6/day (current)** | 6 | `$0.0885` | **`$1.005`** | `$1.256` | `$1.508` | `$1.162` | **11.6 %** |
| 12/day | 12 | `$0.1771` | `$2.010` | `$2.513` | `$3.015` | `$2.168` | 21.7 % |
| 24/day (hourly) | 24 | `$0.3541` | `$4.020` | `$5.026` | `$6.031` | `$4.178` | 41.8 % |

Money is **not** binding at any level (worst case 42 % of the authorisation; the `$1` daily cap is
never approached). Commitment capacity is ample: 2/tick × 96 = 192/day versus 24 + 24 = 48/day at
hourly. **The constraint is coverage** — each AI round creates 20 swap challenges:

| Schedule | Swap challenges/day | Coverage today (108/day) | Coverage at §3.4 capacity (384/day) |
|---|---:|---:|---:|
| 6/day | 360 | **30 %** | 100 % |
| 12/day | 480 | 22.5 % | 80 % |
| 24/day | 720 | 15 % | 53 % |

More rounds today would **dilute** the scorable fraction of every round and add cost for outcomes
that cannot be resolved — the opposite of scientific progress.

**Recommendation:** keep **6 rounds/day** and spend the cheap headroom on coverage (§3.4). Move to
12/day only after (a) ≥80 % of swap challenges resolve without censoring and (b) at least one positive
outcome per target per week, so Brier scores stop being one-sided. 24/day requires a different
capacity class (~720 windows/day) and is not recommended.


---

## 5. Longitudinal research

Two populations, never pooled. CoinGecko lane = USD, licensed aggregates only. Independent lane =
native units; **no USD series exists** for it.

### 5.1 CoinGecko lane — 24-hour liquidity and lifecycle

Window `2026-12-03T15:15Z → 2026-12-04T15:15Z`, 97 slots, 96/96 windows, 0 gaps. Published lifecycle
shares for the current 70-pool window: **stable 35 · dormant 13 · distressed 11 · contracting 8 ·
expanding 3**.

Independent recomputation on the durable subset (pools present in ≥90 of 97 slots, n = 18; 17 paired
end-to-end):

| Measure | Result |
|---|---|
| USD liquidity change, first → last | median **−0.92 %**, mean −5.60 %, range −100 % … +169.7 % |
| Pools down >10 % / >25 % / >50 % | **4 / 3 / 2** of 18 (one at exactly −100 %) |
| Price change | median **0.0000** (unchanged) |
| Zero-transaction pool-hours | **1,586 / 1,638 = 96.83 %** |
| Dormant ≥6 h at some point | **18 / 18** |
| Revivals after dormancy | **0** |
| Collapsed to ≤1 % of first liquidity and unrecovered | **1** |

The 24-hour picture is flat-with-one-casualty, and the panel is **dormant almost everywhere**.

### 5.2 Cohort differences (selected pools, 24 h, stratum × venue)

| Stratum / venue | Pools | Mean liquidity | Zero-tx hours |
|---|---:|---:|---:|
| low / pump-fun | 24 | `$651` | 1,082 / 1,208 (89.6 %) |
| mid / pump-fun | 22 | `$1,526` | 964 / 1,096 (87.9 %) |
| high / pumpswap | 8 | `$7,362` | 260 / 324 (80.2 %) |
| high / pump-fun | 1 | `$11,012` | 70 / 75 (93.3 %) |
| high / meteora (2 venues) | 7 | `$1,006–2,464` | 201 / 237 (84.8 %) |

Dormancy is **not** a low-liquidity artefact — it survives in the high stratum. Age is nearly
constant by construction (all pools are new-pool discoveries, mean discovery lag 73 s), so the
observed variation is venue and liquidity, not age.

### 5.3 Separating USD repricing from native-unit change — a required correction

**CoinGecko lane.** **47** one-hour ≥50 % USD-liquidity declines in 24 h (47 of 6,292 one-hour windows
with both endpoints valid and a non-zero baseline = **0.75 %**; 6 h rate 56 / 3,824 = 1.46 %;
26 distinct pools). Each event is classified by an explicit, reproducible rule — `price_ratio < 0.5`
first, then the reserve ratio:

| Mechanism | Rule | Events | Pools | Recovered within 2 h |
|---|---|---:|---:|---:|
| **Token repricing** | quoted token price also fell ≥50 % | **14** | 11 | 0 |
| **Collapse to exactly zero** | reserve `= 0.0`, price not halved | **4** | 4 | **0** (runs 1.75–21.75 h) |
| **Collapse to ≤1 % of prior** | `0 < ratio < 0.01`, price not halved | **28** | 11 | **0** |
| **Moderate withdrawal** | `0.25 ≤ ratio < 0.5`, price not halved | **1** | 1 | 0 |

**Corroboration changes the interpretation.** Every one of the 32 collapse events was checked against
the following slots: **none recovers within 2 hours**, the four exact-zero runs persist for 1.75, 10.25,
13.75 and 21.75 hours, and none of them returns to >50 % of its prior reserve anywhere in the 24-hour
window. Persistent, unrecovered zero/near-zero reserves are the expected signature of a dead or
delisted long-tail pool, **not** of a transient provider glitch. So these observations are recorded as
*suspicious but not erroneous*: the correct description is "reserve collapsed to dust and stayed
there", and no claim is made that the provider value is a measurement fault. The distinction that does
survive scrutiny is the other one: **14 of 47 events are token repricing, not reserve movement at all**
— publishing them as withdrawals would be wrong — while the remaining 33 are reserve-side collapses of
which only **one** is a moderate partial withdrawal.

**Independent lane.** Every pool's native quote-vault series has a **step discontinuity** between
`2026-12-02T00:30Z` and `03:15Z` (18 of 20 pools, multipliers ×21 … ×4.9 × 10¹¹; stragglers at 09:15Z
and 21:15Z), after which each series is constant. This is a **unit/scaling change at a deploy
boundary**, not a market event. Consequence: no longitudinal ratio may cross `2026-12-02T03:15Z`, and
— critically — **7 reserve-lane positives resolved at 01:30–04:30Z carry frozen baselines in the
pre-scaling units** (e.g. "below 50 % of 84,097,934"), plus one at 21:01Z ("frozen raw balance").
That is **9 of 11** positive outcomes in the entire independent reserve population. The two genuine
positives are `swap_activity_persists` (Dec 3 16:01Z, Dec 4 02:03Z), each citing a finalized
in-window signature.

Those rounds are `features/v1.0`, and the public artifact already publishes them as
`excluded_legacy_timing` — so the **published** evaluation is not contaminated. Any off-platform
analysis that pools across `2026-12-02T03:15Z` will manufacture "distress".

### 5.4 Independent lane — dormancy, revival, distress persistence

20 fixed pools (10 native-SOL quote, 10 exotic), 4,633 snapshots over 235 slots (~58.75 h):

| Measure | Result |
|---|---|
| Witnessed swaps in ~59 h | **25** (max 3 per pool; 5 pools with ≥3) |
| Liquidity deposits / withdrawals | 0 / 0 |
| Dormant ≥6 h at some point | **20 / 20** |
| Revivals after dormancy | **1** |
| Still dormant at observation end | **20 / 20** |
| Post-scaling reserve volatility | nil (constant between swaps) |

Post-sell-off recovery is **untestable in this lane**: there is no native-unit sell-off to recover
from. The CoinGecko lane's only genuine recovery question is the single −53 % pool, which did not
recover inside 24 h.

### 5.5 Survival-analysis readiness and longer horizons

| Requirement | Status |
|---|---|
| CoinGecko first-event distress subjects | 1 of 18 durable pools (lifecycle rule: 11 of 70 currently distressed) — **below** the 20-event floor for a stable KM curve |
| Independent reserve subjects | 0 usable events after `2026-12-02T03:15Z` (all pre-epoch events are artefacts) |
| Censoring | 67.5 % of swap outcomes; 6 of 40 reserve cases per AI round |
| Archive depth for 1 h / 6 h / 24 h | 65.75 h available; 3 h / 8 h / 26 h required → **sufficient** |
| Archive depth for 72 h | 65.75 h available, 74 h required → first resolvable 72 h origin ≈ **`2026-12-04T22:00Z`**, first resolutions ≈ Dec 7 |
| Base rate scaling | 1 h **0.75 %**/pool-hour vs 24 h **≈11 %**/pool-day (2 of 18 durable pools) |

**Verdict:** survival estimation is **not ready** — too few events, and the event definition must
first exclude unit-epoch artefacts. Longer horizons *are* technically enabled (720 h authorised;
24 h and 72 h resolvable) and are **scientifically better motivated than 1 h**: the 24 h base rate is
roughly an order of magnitude above the 1 h rate per origin, so a 24 h round on 20–70 pools should
yield 1–4 positives per day instead of zero. Swap-activity targets leave the degenerate regime only
if coverage (§3.4) and panel composition change.


---

## 6. Today's publication — three supported findings

### Finding 1 — Most "liquidity crashes" are not withdrawals, but they are not measurement errors either

In 24 hours the monitored frame produced 47 one-hour halvings of USD liquidity (0.75 % of 6,292
windows). Decomposed by an explicit rule: **14** were token repricing (price halved with liquidity),
**32** were reserves collapsing to ≤1 % of their prior value (4 of them to exactly zero), and **1** was
a moderate partial withdrawal. Corroboration matters: **none of the 32 collapses recovers within two
hours**, the exact-zero runs persist 1.75–21.75 hours, and none returns to >50 % of its prior reserve
anywhere in the window — the signature of dead or delisted pools, not a provider fault. The publishing
risk is therefore the *opposite* of a measurement scandal: treating 14 repricing events as
"withdrawals" would misattribute a token price move to liquidity behaviour. *Window:*
`2026-12-03T15:15Z → 2026-12-04T15:15Z`, 70 monitored pools, 97 slots, 0 gaps. *Uncertainty:*
per-category counts are small (n = 1–32); "reserve collapsed to zero" and "pool delisted" are
indistinguishable from the provider field alone, so the claim is limited to the observed values.

### Finding 2 — The panel is dormant, and that decides the forecast outcomes

**96.8 %** of durable pool-hours recorded zero trades; all 18 durable pools were dormant ≥6 h and
**none revived** inside 24 h; the high-liquidity stratum is still 80 % zero-tx. Consequently
`swap_activity_persists` is trivially false and `inactivity_persists` trivially true on this frame —
outcomes are set by panel composition, not model skill. *Uncertainty:* 18 durable of 70 monitored;
"no trades in the last hour" is a CoinGecko `transactions.h1` field and cannot distinguish "no swap"
from "not indexed". That is a measurement caveat, not a market claim.

### Finding 3 — The repaired scheduler now produces verifiable, prospective AI forecasts

Three consecutive natural AI rounds (04:00 / 08:00 / 12:00) were attested **first attempt**, 553–569 s
before deadline, with the conventional lane in the same ticks also verified 106–120 s early. All three
matured into scorable outcomes: 60 reserve cases resolved (all negative), 54 swap cases censored. Of
the 24 conventional rounds in the same 24 h window, 23 are verified and one (00:00, pre-fix) is
preserved as `finalized_unverified` — it landed 1 s inside its deadline and was observed 1 s after —
and is therefore excluded from attested evaluation. DeepSeek's non-reasoning configuration produced
schema-valid predictions in 2 of 3 rounds at `$0.00024–$0.00062` per round, down from ~`$0.00216`
while it burned hidden reasoning tokens. The scientific value remains unproven because there were no
positive outcomes to test against.

### 6.1 Draft edition — The Daily Reckoning, 2026-12-04 UTC

> **The Daily Reckoning — 2026-12-04 UTC**
> Observation period: `2026-12-03T15:15Z → 2026-12-04T15:15Z` (97 slots, 96/96 windows, 0 gaps).
> Methodology `observational-protocol/v1.1`, lifecycle `lifecycle/v1.1`, features `independent/v2.0`.
>
> **Original findings**
> 1. Of 47 one-hour halvings of USD liquidity across 6,292 monitored windows (0.75 %), 14 were token
>    repricing, 32 were reserves collapsing to ≤1 % of their prior value (4 exactly zero) and 1 was a
>    moderate partial withdrawal. None of the 32 collapses recovered within two hours, so they are
>    recorded as suspicious-but-corroborated collapse, not as measurement errors; the misattribution
>    risk runs the other way — 14 of 47 "halvings" were price moves, not withdrawals.
> 2. Dormancy dominates: 96.83 % of durable pool-hours had zero trades; 18 of 18 durable pools were
>    dormant ≥6 h and none revived within the window; the high-liquidity stratum stayed 80 % zero-tx.
> 3. Four AI rounds ran in the window; 23 of 24 conventional rounds and three of the four AI rounds
>    carry verified Devnet commitments observed 106–569 s before deadline, and all three natural AI
>    rounds matured to 60 resolved reserve cases (0 positive) and 54 censored swap cases. The 00:00
>    rounds (pre-fix) are preserved as expired / finalized_unverified and are not counted.
> 4. Measurement epochs are recorded, not merged: independent-lane native reserve units change at
>    `2026-12-02T03:15Z`, so no ratio in this edition spans that boundary, and the historical rows on
>    either side are preserved unchanged.
>
> **Limited attributed market figures**
>
> | Indicator | Figure | Denominator | Uncertainty | Attribution |
> |---|---|---|---|---|
> | Monitored cohort | 70 pools, 70 distinct base mints | 2,060-pool discovery frame | cross-sectional | Data by Coingecko API |
> | Zero-trade pool-hours | 96.83 % | 1,638 durable pool-hours | point estimate | Data by Coingecko API |
> | 1 h ≥50 % USD liquidity declines | 47 (0.75 %) | 6,292 one-hour windows | small counts | Data by Coingecko API |
> | — of which token repricing | 14 | 47 declines | rule-based | Data by Coingecko API |
> | — of which ≤1 %-of-prior collapse | 32 | 47 declines | rule-based | Data by Coingecko API |
> | Verified Devnet commitments | 62 of 68 rounds | all rounds to date | exact | Solana Devnet · GeckoTerminal |
>
> **Limitations and censoring.** Durable panel n = 18 of 70 monitored; the 24 h window contains no
> broad sell-off; "reserve collapsed to zero" and "pool delisted" cannot be distinguished from the
> provider field alone; the independent lane has no USD series and its native-unit history is not
> comparable across a `2026-12-02T03:15Z` unit boundary; 67.5 % of swap outcomes are censored; no
> positive reserve outcome occurred in the AI cohort, so no calibration, skill or ranking statement is
> supportable. Figures are aggregates — no pool or mint identifiers.
>
> *Data by Coingecko API. Powered by Coingecko · On-chain data provided by GeckoTerminal.*

### 6.2 Accompanying X post

> 47 one-hour liquidity "crashes" in 24h across 6,292 monitored Solana pool-hours.
>
> 14 were the token repricing, not withdrawals at all.
> 32 were reserves collapsing to ≤1% of their prior value — 4 to exactly zero — and **none**
> recovered within 2 hours.
>
> So the mistake to avoid isn't "bad data". It's calling a price move a liquidity exit.
>
> Same panel: 96.8% of pool-hours had zero trades, and none of the 18 always-on pools came back
> from dormancy.
>
> Meanwhile: 3 AI rounds forecast overnight, all 3 attested on Devnet 9+ minutes before deadline,
> 60 outcomes settled, **0 positive**. Cheap, verifiable automation; no skill claim yet.
>
> Aggregates only, no identifiers. Data by Coingecko API · GeckoTerminal.
> #Solana #DataScience #Forecasting


---

## Limitations of this brief

1. **One 24-hour window** for the licensed lane, one ~59-hour post-scaling window for the independent
   lane. Nothing here is a trend.
2. **Small panels**: 70 monitored CoinGecko pools from a 2,060-pool discovery frame (all new-pool
   launches, mean discovery lag 73 s), 18 durable; 20 fixed independent pools. Not representative of
   Solana markets, majors, or the long tail beyond this frame.
3. **One-sided outcomes**: zero positives in the AI cohort; 2 positives in the entire v2 conventional
   reserve population. Every Brier figure in §2 is calibration-on-negatives.
4. **Censoring**: 67.5 % of swap outcomes unresolved; §3 identifies the cause and specifies the fix,
   which was **not** applied.
5. **No USD series** in the independent lane, and mixed quote assets (native SOL plus exotics), so
   cross-lane USD comparison is impossible by construction.
6. **A unit-epoch break** at `2026-12-02T03:15Z` invalidates any cross-epoch native-unit ratio and
   explains 9 of the 11 reserve positives ever recorded.
7. **Unattested rounds** (4 AI, 1 conventional late-finality) are excluded from attested evaluation by
   rule; their descriptive numbers appear only in §2.1 and §2.3.
8. **Service caveats**: `DR_ALERT_WEBHOOK_URL` is unset (failures are visible but do not page); GLM
   drifts between three upstream providers inside one roster revision.

## Decisions requested (nothing executed)

| Decision | Recommendation | Cost of adopting | Cost of not adopting |
|---|---|---|---|
| Coverage capacity (§3.4) | Raise per-tick calls 12→20 and the coverage reserve 2→8 | `+2.4 s`/tick; 1,920 calls/day (38 % of ceiling) | 30 % of swap outcomes stay unresolvable; every round's swap half stays inert |
| AI schedule (§4) | Keep 6 rounds/day; revisit 12/day after ≥80 % coverage | `$0.0885`/day (`$1.01` to Dec 15) | Moving to 24/day now would cut coverage to 15 % and add `$4.02` of largely unusable evidence |
| Horizon mix (§5.5) | Add 24 h rounds (resolvable now; ~10× the 1 h base rate) before adding more 1 h rounds | inference cost unchanged per round | stays trapped at 0 positives per day |
| Survival estimation (§5.5) | Do not fit KM models yet; exclude zero-reserve/unit-epoch rows first | — | KM curves would be built on 9 artefact "events" |
| Alerting (§1.1) | Configure `DR_ALERT_WEBHOOK_URL` | 1 secret | attestation failures remain unpaged |

## Provenance and review status

Read-only. Sources: protected `/diagnostics` on `dead-reckoning-ingest` and `dead-reckoning-forecast`;
protected `/licensing` (archive inventory + SHA-256 digest verification); production D1
(`observations`, `pools`, `ai_rounds`, `ai_inference`, `ai_budget`, `forecast_challenges`,
`forecast_records`, `forecast_resolutions`, `forecast_attestations`, `forecast_commitments`,
`indep_snapshots`, `indep_coverage_windows`, `indep_rpc_ledger`, `archive_manifest`); and the public
bundle at `/api/snapshot`. No CoinGecko credit, AI inference call, deployment, configuration change
or destructive action was performed for this brief.

All figures are aggregates. **No pool addresses, mint addresses, transaction signatures beyond those
already published in the public receipt book, raw licensed rows or credentials appear in this
document.** Sanitization check: no base58 identifiers were introduced by this file.

*Uncommitted working file, deliberately left untracked — this was a read-only assignment.*

