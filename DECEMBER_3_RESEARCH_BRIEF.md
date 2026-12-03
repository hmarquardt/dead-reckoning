# Dead Reckoning — Morning Research Brief, 3 December 2026

Read-only analysis. Nothing was deployed, reconfigured or fixed. Evidence windows are UTC.
Two evidence lanes are kept separate throughout: **CoinGecko (licensed)** from the ingest lane and
**independent Solana (RPC)** from the forecast lane. No causation and no predictive superiority is
claimed anywhere below.

**Windows.** Reference baseline `2026-12-02 23:00:00Z`; analysed window `2026-12-02 23:00:00Z →
2026-12-03 14:15:00Z` (62 15-minute CoinGecko slots, 16 hourly independent rounds). The AI pilot
rounds were cut at `22:52:34Z` and `23:01:42Z` — **before** any measurable step in our panels.

---

## 1. Production health, coverage and maturity

| Item | Value (2026-12-03 14:23Z) |
|---|---|
| Independent collection | fresh at `14:15:50Z`, `stale: false`, 20/20 pools, `coverage_ratio 1.0`, 10/12 RPC calls, 0 new gaps |
| CoinGecko collection | 71 pools in the latest slot, `gaps: 0`, 8,371 operational observations |
| Private archive | 76 chunks / 11,359 rows / 1.79 MB; `verify_archive` 50/50 digests OK, `unarchived_rows 0` |
| Forecast maturity | 36 rounds, 742 challenges, 2,626 records, 702 resolutions: 463 negative · 9 positive · **230 censored** |
| Commitments | 36 total, **34 verified** (unverified: AI pilot round 1 and one baseline round) |
| Public artifact | fresh (`age 108 s` at 14:2x Z), licensed edition `live_authorized` |

Historical gaps, invalidated outcomes and the v1/v2 cohort split are unchanged.

## 2. The overnight disturbance, measured

**Method.** Per-pool ratios against each pool's own `23:00Z` value, so panel composition cannot
masquerade as a market move. Denominators are stated per table.

### 2.1 CoinGecko lane — 22 pools paired on both ends (of 59–73 observed per slot)

| Measure | Result |
|---|---|
| USD liquidity ratio | mean **0.901**, median **0.9226**, sd 0.0946, min **0.4675** |
| Pools inside `[0.90, 0.94]` | **21 of 22** |
| Price ratio | median **1.0000**; **21 of 22 pools unchanged within ±1 %**; min 0.4498 |
| Pools below 80 % of baseline liquidity | **1 of 22** |
| Pools below 50 % | **1 of 22** (the same pool, price also −55 %) |

The 21-pool cluster sitting within a 4-point band while every price is unchanged is the signature of a
**common quote-side repricing**, not 21 independent withdrawals: liquidity in USD fell ≈7.7 % because
the quote asset fell ≈7.7 % in USD. One pool is genuinely idiosyncratic (−53 % liquidity, −55 % price).
After 11:30Z the series is flat (0.871–0.882) for four hours — no second leg, no recovery.

Step structure (balanced panel, n shrinks 68→23 as pools rotate out):
`23:00 1.000 → 05:30 0.986 → 06:00 0.961 → 07:00 0.950 → 08:00 0.940 → 10:00 0.920 → 11:30 0.898 → 14:00 0.882`.
Price ratio over the same slots: 1.000 → 0.998 → **0.976**. So ≈2.4 % of the ≈12 % headline decline is
price and the rest is composition plus the common repricing above.

### 2.2 Independent lane — 20 fixed pools, native/exotic quote mix

| Measure | Result |
|---|---|
| Mean raw quote-unit ratio (hourly) | 1.000 → **1.222** |
| Pools > +20 % raw units | 3 (from 06:00Z) |
| Pools < −20 % | 1 (from 10:00Z) |
| Pools < −50 % | 0 |
| Witnessed swaps | 7–16 per hour, dip to 3 at 05:00Z |

Reserves did **not** drain in this panel; the quote side *accumulated* units. Because quote assets are
mixed (native SOL and exotics), this lane carries **no USD series** — raw units only. Interpreting the
accumulation as sell-side flow into the quote side is a hypothesis, not a measured result.

**Honest summary:** in the populations we actually observe, the overnight move is a modest common
repricing (~7.7 % on the quote side) plus one pool-specific collapse, with **no broad reserve drain**
and no evidence of a liquidity exodus in the independent panel. Our panels are small, long-tail and
not representative of majors; they cannot confirm or refute a market-wide sell-off.

### 2.3 Distress incidence, lifecycle and coverage

- Distress (< 50 % of window-first liquidity, CoinGecko lane): **1 of 22 paired pools (4.5 %)**;
  the published current-window figure is **21 of 69** by the lifecycle rule (dormant + distressed),
  unchanged in definition from the corrected denominator.
- Lifecycle: with one exception the 22 survivors remain in the same coarse state (price-flat,
  liquidity −8 %); no pool crossed from stable to distressed on reserve grounds.
- Swap-witness coverage: `swap_activity_persists` was **censored 180/180** since 23:00Z — the sampler
  never produced a witnessed in-window swap for the resolver, so half the forecast population has no
  scorable outcome. This is conservative (never scored as negative) but leaves that target unmeasured.

## 3. AI competition results (2 pilot rounds only)

Two rounds exist: `ai-1796251500-1h` (cutoff 22:52:34Z, origin 23:07:34Z) and `ai-1796252400-1h`
(cutoff 23:01:42Z, origin 23:16:42Z). Each: 40 cases (20 pools x 2 targets), 320 committed leaves.

Scored set: **40 cases, all `quote_reserve_drop_50`, all negative; 40 swap cases censored**. There
were **zero positive outcomes**, so every Brier score below is mean(p^2) - calibration on negatives,
which cannot demonstrate discrimination.

| Model | Requests | OK | Predictions | Abstentions | Scored | Brier | Log loss | Cost | Mean latency |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `ai:gemini-flash` | 2 | 2 | 40 | 0 | 40 | **0.0238** | 0.0710 | $0.00882 | 3.08 s |
| `ai:openai-mini` | 2 | 2 | 40 | 0 | 40 | **0.0088** | 0.0418 | $0.01390 | 3.06 s |
| `ai:glm-flash` | 2 | 1 | 40 | 40 | 40 | **0.0025** | 0.0216 | $0.00253 | 3.03 s |
| `ai:claude-haiku` | 2 | 1 | 1 | 79 | 1 | n/a (n=1) | n/a | $0.00251 | 3.03 s |
| `ai:deepseek-flash` | 2 | 0 | 0 | 80 | 0 | n/a | n/a | $0.00225 | 3.06 s |
| `tier1_persistence` | matched | - | 80 | 0 | 40 | 0.1225 | 0.1871 | - | - |
| `tier2_ewma_trend` | matched | - | 80 | 0 | 40 | 0.1809 | 0.2406 | - | - |
| `tier1_liquidity_activity_rules` | matched | - | 80 | 0 | 40 | 0.3479 | 0.3875 | - | - |

Per round (reserve target): round 1 mean p - gemini 0.125 (Brier 0.0163), openai 0.103 (0.0112),
claude 0.000 (n=1); round 2 - gemini 0.175 (0.0313), openai 0.080 (0.0063), glm 0.049 (0.0025).
The three probabilistic models ranked *below* persistence in Brier **only because they assigned lower
probability to an outcome that never occurred**; with no positives, this is not skill evidence.

Verified commitments: **1 of 2**. `ai-1796252400-1h` is verified on Devnet
(`5dxrMis...RWbq1o`, block time `23:02:13Z`, 869 s before its origin and 569 s before its deadline).
`ai-1796251500-1h` was never attested (its window closed while the lane was being redeployed) and is
therefore **excluded from attested evaluation** by our own rules.

## 4. Reasoning-token mitigation and budget reconciliation

**Mitigation verdict: not tested in production.** Low reasoning effort plus 4,000-token bounds were
deployed at `23:03Z`, but **no round has run since**. Overnight evidence is pre-mitigation only:
`empty_content` after exhausting the completion budget in 4 of 10 requests (deepseek 2/2, claude 1/2,
glm 1/2). Gemini and GPT never failed. So the failures were truncation, but the mitigation itself is
unverified.

**Why no scheduled rounds ran (root cause, evidenced).** The lane is called with the tick-start clock,
while the same tick persists snapshots ~9 s later. At 00:00Z the tick began at `1796256048` and the
snapshots arrived at `1796256057`, so `received <= cutoff` matched nothing and the lane returned
`no_eligible_evidence` before any dispatch. Baseline rounds use a fresh clock (00:02:00 origin round
exists normally), which is why only the AI lane is affected. **Four scheduled opportunities were
missed** (00, 04, 08, 12 UTC). No inference was attempted, so nothing was charged for them.

**Budget reconciliation (integer micro-USD):**

| Ledger | Reserved | Spent | Requests |
|---|---:|---:|---:|
| `day:2026-12-02` | 3,311 | 44,063 | 16 |
| `total` | 3,311 | 44,063 | 11 |
| **Sum of per-request receipts** | 33,602 | **30,010** | **10** |

Three defects, reported not fixed: (a) spent exceeds receipts by **14,053 uUSD ($0.0141)**; (b) a
**3,311 uUSD reservation is stranded** (never released or charged); (c) request counters disagree
(16 daily / 11 cumulative / 10 receipts), consistent with interrupts between the daily and cumulative
updates during redeploys. Additionally `forecast_records.cost_usd` stores the *whole-request* charge on
every one of that request's 40 records, so summing those columns overstates cost 40x ($1.2004 vs the
true $0.0300); the public panel sums `ai_inference.cost_micro` and is correct.

Pilot vs scheduled: **2 pilot rounds, 0 scheduled rounds**. Both pilots were operator-triggered.

## 5. Pre-event vs during-event predictions

- **AI: no during-event predictions exist.** Both pilot rounds were committed at 22:52-23:02Z; the
  measurable move in our panels begins ~05:30Z. Any claim that an AI model "called the sell-off" would
  be false.
- **Baselines did forecast throughout** (16 hourly rounds, 10 reserve cases each). Between 23:00Z and
  14:00Z there were **0 positives in 180 scored reserve cases**, and model behaviour barely moved:
  persistence held mean p = 0.350 in every single round (its per-case probabilities are unchanged),
  EWMA drifted 0.396-0.426, and the rule-based model stepped **0.581 -> 0.546** after 02:00Z and stayed
  there.
- The behavioural differences worth noting: the rule model is the most responsive and the most
  overconfident (Brier 0.322-0.358 vs persistence 0.1225 every hour); the LLM competitors
  systematically assigned *lower* probabilities to a drop than either baseline, and two of five
  produced nothing at all.
- **All of this is descriptive.** 180 cases, one target, one night, zero positives: no calibration,
  skill or ranking statement is supportable, and none is made.

## 6. Hourly competition: affordability and reliability

Measured per round: 5 requests, 3.02-3.10 s each, dispatched serially -> ~15 s inference plus ~5-10 s
attestation; 14 subrequests total; cost $0.0147 and $0.0153.

| Scenario | Cost/day | % of $1 daily cap | Projected to 15 Dec | % of $10 cap |
|---|---:|---:|---:|---:|
| 6 rounds/day (current) | $0.09 | 9 % | $1.08 | 11 % |
| **24 rounds/hourly** | **$0.36** | **36 %** | **$4.32** | **43 %** |

Hourly is financially affordable with headroom, and 15 s of inference fits inside a 15-minute tick by
two orders of magnitude. Reliability is **not yet demonstrated**: 40 % of model requests returned no
output, 4 of 4 scheduled rounds were missed, and one of two commitments went unattested.

**Recommendation (not activated):** fix the cutoff and reconciliation defects, then verify one full day
at 6 rounds/day with >=80 % model success before considering hourly. At hourly, keep the daily cap as
the binding guard and re-check after 24 rounds.

## 7. Three evidence-supported findings for today's Daily Reckoning

1. **A "sell-off" that is mostly a denominator.** In 21 of 22 long-tail pools the USD liquidity decline
   is a near-identical 6-10 % with **unchanged token prices** - the quote side moved, not the pools.
   Exactly one pool re-priced -55 % and halved. Publishing the raw dollar total would have reported a
   ~50 % collapse that is almost entirely panel turnover.
2. **Hundreds of forecast cases, zero positive outcomes, half the population censored.** Every baseline
   and AI competitor spent the night predicting "no 50 % reserve drop" and was never tested: 180/180
   reserve cases resolved negative and 180/180 swap cases were censored because the sampler could not
   witness an in-window swap. Brier differences between models are calibration-on-negatives, not skill.
3. **Our own automation failed quietly, and we can prove it.** The AI lane's evidence cutoff preceded
   the same-tick snapshot by ~9 s, so four scheduled rounds did nothing; the two surviving rounds are
   operator-triggered pilots, one of them unattested, and the budget ledger overstates spend by $0.0141
   with a stranded $0.0033 reservation. Every number needed to show this was already recorded.

## Limitations (must accompany any publication)

Panel sizes 20 (independent) and 59-73 per slot (CoinGecko) with turnover; only 22 pools paired
end-to-end. No USD price series exists for the independent lane, and `quote_vault_amount` mixes quote
assets. The common 7.7 % repricing is inferred from cross-pool uniformity, not from an ingested SOL/USD
rate. One night, one target, no positives, 50 % censoring of the swap target, one attested round.
Nothing here establishes predictive skill, calibration or causation.

*Prepared read-only from production D1, R2 archives and protected diagnostics. Contains aggregate
figures and model identities only: no raw licensed rows, no pool or mint identifiers, no credentials.
Review status: sanitized and committed under Phase 5.1; the underlying analysis was not altered.*
