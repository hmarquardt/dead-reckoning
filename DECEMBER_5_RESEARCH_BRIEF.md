# December 5 Research and Decision Brief

Read-only investigation. No code changes, deployments, configuration changes or paid diagnostic
inference were made. All figures are production measurements taken at **2026-12-05T15:56Z** unless
stated. Licensed and independent evidence are kept separate throughout; no licensed raw observation,
entity identifier or credential appears in this document.

---

## 1. Production and publication health

| Surface | Measurement |
|---|---|
| Independent collection | last snapshot 15:45:54Z, `stale=false`; **96/96** windows observed in 24 h, 0 missing, 0 failed in 6 h, 0 overdue challenges |
| Independent archive | 6,573 snapshots across 20 pools; 98 rounds; 2,242 challenges; 2,222 resolutions |
| Devnet — conventional lane | 81 verified, 1 expired, 1 finalized_unverified |
| Devnet — AI lane | **11 verified, 4 expired** (all four expiries are pre-2026-12-04T01:00 rounds) |
| RPC consumption | 960 credits today of 5,000 (19%); 3,994 of 100,000 this month (4%) |
| Publication | artifact `independent-public-2026-12-05T15`, age 1,566 s (limit 10,800), `live_bundle_valid=true` |
| Licensed edition | `licensed-edition-2026-12-05`, `live_authorized`, age 3,365 s |

Collection continuity is intact and no resource ceiling is under pressure: the busiest day of this
phase used 19% of the daily credit allowance.

### Was the December 5 edition genuinely published autonomously?

| Check | Result |
|---|---|
| Permanent dated URL | `https://deadreckoning.elasticbanana.com/daily-reckoning/2026-12-05` → 200 |
| Autonomous publish time | `published_at_utc 2026-12-05T00:00:49.671Z`, first observed by the registry at `00:07:07.746Z` — no operator action |
| Social card | `/og/edition-2026-12-05-v1.png` → 200, `image/png`, real **1200×630**, 159,647 bytes |
| Open Graph / Twitter | `og:type`, `og:title`, `og:description`, `og:url`, `og:image` (+type/width/height/alt), `twitter:card=summary_large_image`, `twitter:image` all present and route-specific |
| RSS | 3 items: 2026-12-05 (`Sat, 05 Dec 2026 00:00:49 GMT`), 2026-12-04, 2026-12-03 |
| Sitemap | 10 URLs including all three dated edition routes |
| Dec 3 / Dec 4 preserved | both routes → 200; both remain in RSS and sitemap with their original headlines |
| Synthetic content in live surfaces | `synthetic_draft=false` on all three editions; no fixture, local-pool or placeholder string in the public bundle |

**One substantive gap.** The edition was published autonomously and is correctly syndicated, but it has
**no original research content**. The registry derives the title from `findings[0]`; December 5 falls
back to the generic `The Daily Reckoning · 2026-12-05` with the boilerplate summary, carries
`revisions = 1`, and the licensed panel reports `research_digest = None`. December 3 and December 4
each carry a research headline and `revisions = 2`. In short: **the pipeline published, the research
did not**. The shell is dated, permanent and correctly linked, but a reader arriving today finds no
finding of the day.

## 2. Transaction coverage: 24 h before vs 24 h after the capacity change

Cutover: commit `15b2927` (20 calls / 40 credits per tick, 8-call coverage slice) deployed
2026-12-04T15:37Z, slice bound fixed at `d0c47f8` 15:54Z → epoch **2026-12-04T15:55Z**. Compared
windows are 24 h each.

| Metric | Pre (Dec 3 15:55 → Dec 4 15:55) | Post (Dec 4 15:55 → Dec 5 15:55) |
|---|---|---|
| Coverage windows complete | 107 | **188** |
| Coverage windows failed | 0 | 18 |
| Pages per complete window | 1.02 | 1.05 |
| Transactions classified (complete / failed) | 2 / 0 | 34 / 141 |
| Swap witnesses found by the sweep | 2 | 8 |
| Swap challenges resolved **negative** | 105 | **184** |
| Swap challenges resolved **positive** | 2 | 4 |
| Swap challenges **censored** | 273 | **172** |
| **Binary resolution rate** | **28.2%** (107/380) | **52.2%** (188/360) |
| Unstarted (no window ever opened) | 273 (71.8%) | **154 (42.8%)** |
| Started but incomplete | 0 | 18 (5.0%) |
| Resolution lag past maturity | 471–492 s | 411–439 s |

**The projected 80–100% coverage was not achieved. The measured result is 52.2%**, a 1.85× improvement
over the pre-change period, with censoring falling from 71.8% to 47.8% of swap challenges.

**Why it stops at ~52%.** Two distinct mechanisms, both informative rather than accidental:

1. **Burst demand.** Windows are created 20 at a time (one per monitored pool) every four hours. The
   8-call slice advances roughly two to three windows per 15-minute tick, so a cohort of 20 needs
   several ticks; windows whose coverage never starts are censored at maturity. This is the 154
   unstarted windows — a scheduling artefact, not missing evidence.
2. **Busy windows are genuinely expensive.** The 18 failed windows averaged 1.89 pages and 7.83
   transaction fetches before the slice was exhausted — an order of magnitude more work than a quiet
   window (1.05 pages, 0.18 transactions). A pool with heavy in-window activity cannot be proven
   swap-free at 1 credit per transaction inside a 40-credit tick; those windows are correctly left
   incomplete and their outcomes censored.

Informative censoring is therefore doing its job: nothing was resolved on an incomplete sweep, and no
empty page was accepted as proof. The remaining limitations are (a) per-tick burst capacity, (b)
transaction-fetch cost on active pools, and (c) no prioritisation of *unstarted* windows over
*incomplete* ones.

---

## 3. AI competition since the previous morning brief

Ten scheduled rounds (Dec 4 00:00 → Dec 5 12:00 UTC), all natural (`pilot = 0`), all committed with
320 leaves. Two protocol epochs are visible and are **not** pooled:

* **Epoch A (pre-change)** — Dec 3 16:00 / 20:00, Dec 4 00:00. DeepSeek still requested reasoning;
  its answers were empty with `finish_reason=length` after 3,049–4,000 hidden reasoning tokens.
* **Epoch B (post-change, from Dec 4 04:00)** — DeepSeek requests non-reasoning operation with pinned
  providers (`require_parameters`, `allow_fallbacks=false`, order DeepInfra → InferenceNet).

### Per-model, Dec 4 00:00 → Dec 5 12:00 (10 requests each)

| Model | ok | invalid | reasoning tokens | mean latency | cost µUSD | cost/req |
|---|---:|---:|---:|---:|---:|---:|
| `anthropic/claude-haiku-5.5` | 10 | 0 | 11,251 | 3,021 ms | 17,430 | 1,743 |
| `google/gemini-3.5-flash-lite` | 10 | 0 | 0 | 2,810 ms | 43,948 | 4,395 |
| `openai/gpt-5.4-mini` | 10 | 0 | 0 | 3,044 ms | 69,535 | 6,954 |
| `z-ai/glm-5.3-flash` | 10 | 0 | 1,244 | 2,971 ms | 11,689 | 1,169 |
| `deepseek/deepseek-v4.1-flash` | 8 | 2 | 4,000 (epoch A only) | 2,849 ms | 7,353 | 735 |

**DeepSeek reliability.** In epoch B: **8 of 9 ok, and six consecutive successes since 12:00 Dec 4**,
with `reasoning_tokens = 0` on every request and `finish_reason = stop`. The single failure (08:00
Dec 4) was `invalid_output` after 1,111 ms with an empty envelope — a formatting miss, not starvation.
Mean cost per request fell from 2,156 → **619 µUSD**, and the model now contributes predictions instead
of abstaining on every case.

**Abstentions.** Panel totals: 2,600 forecasts issued, **400 abstentions** across 600 cases and 15
rounds. DeepSeek's 40/40 abstentions per round in epoch A are gone in epoch B.

### Attested eligibility and events

| Group | Negative (outcome 0) | Positive (outcome 1) | Censored |
|---|---:|---:|---:|
| Rounds with a verified Devnet attestation | 236 | **0** | 204 |
| Rounds without (pilot / pre-fix expiries) | 86 | **0** | 74 |

322 cases are resolved and 278 censored within attested rounds. **No AI-tracked case has yet resolved
positive**, in either group: the panel is all quiet hours. That is a property of the population, not of
the models, and it is the single most important limitation for any skill claim.

Matched baselines are present and complete: `tier1_persistence`, `tier1_liquidity_activity_rules` and
`tier2_ewma_trend` each carry 40 leaves per round (600 leaves over 15 rounds), so every AI case has a
matched comparison at the same origin, target and horizon. No ranking is published and none should be:
with zero positive events, discrimination is unmeasurable.

**Commitment verification.** 15 AI commitments, 11 verified (73%). All four failures are the pre-fix
expiries of Dec 3 16:00/20:00 and Dec 4 00:00, plus one Dec 2 pilot. Since the scheduler repair,
**9 of 9 scheduled AI rounds are verified on Devnet** (most recently slot 529736741), and both lanes
now attest in the same tick.

### Cost and the frequency question

| Quantity | Value |
|---|---|
| Total inference spent | **$0.2467 of $10.00** (2.5%); today $0.0596 of $1.00 |
| Requests | 76 (5 models × 15 rounds + 1 diagnostic) |
| Cost per round (last 10) | 14,996 µUSD ≈ **$0.0150** |
| Projection at 6/day | $0.090/day → ≈$1.30 by the Dec 15 authorization expiry |
| Projection at 12/day | $0.180/day → ≈$1.80 by expiry (18% of the daily cap) |
| Projection at 24/day | $0.359/day → ≈$3.59 by expiry (36% of the daily cap) |

Budget is **not** the constraint: even 24 rounds/day stays under 36% of the daily cap and 36% of the
remaining cumulative allowance.

**Recommendation: do not increase frequency yet.** The scientific constraint is stricter than the
budget. With zero positive AI events and 46% of swap challenges still censored, additional rounds add
negatives to a panel that already has 322 of them; the marginal information per dollar is close to
zero, and every new round is another unlabelled case competing for the same coverage capacity. A
cohort change (DeepSeek's routing) also landed inside the current window, so the panel is not yet
internally comparable across epochs.

**Specific schedule to adopt when the gate is met — 8 rounds/day at 00/03/06/09/12/15/18/21 UTC.**
Eight rounds produce 160 swap windows/day against a demonstrated capacity of ~188 complete windows/day
(17% headroom), versus 12 rounds/day which would demand 240 windows/day and *increase* censoring — the
opposite of the intent. Adopt it only when (a) at least 20 positive AI-resolution events have accrued,
or (b) 24 h horizons are being issued, whichever comes first. Do not activate now.

---

## 4. Longer-horizon research: configured, archived, issued, matured

These four quantities are routinely conflated. Measured separately:

| Horizon | Configured | Historical evidence available | Prospective rounds issued | Challenges | Matured & resolved |
|---|---|---|---|---|---|
| 1 h | yes | 89.75 h archived span | **83** conventional + 15 AI | 1,642 conventional | 1,622 (1,177 binary) |
| 6 h | yes | 89.75 h (needs 8 h) | **0** | 0 | 0 |
| 24 h | yes | 89.75 h (needs 26 h) | **0** | 0 | 0 |
| 72 h | yes | 89.75 h (needs 74 h) | **0** | 0 | 0 |

The licensed panel reports all four horizons as `evidence_available` with `archived_span_hours 89.75`,
and the independent archive now spans 89.75 h as well — so **the archive is mature enough for 24 h and
nearly enough for 72 h** (74 h required, 89.75 h available). That is archive maturity only.

**Forecast maturity is the binding problem, and the cause is implementation, not scheduling.**
`forecast_worker/src/forecast_engine.ts` hardcodes the horizon at both the round and the challenge
insert (`horizon_hours: 1`, lines 302 and 347) and names every round `indep-<slot>-1h`. There is no loop
over a horizon set and no configuration variable for it; the resolver reads `horizon_hours` from the row,
so it would handle 6/24/72 correctly if such rows existed. `SELECT DISTINCT horizon_hours` over
`forecast_rounds` returns exactly one value: 1.

So: **24 h and 72 h forecasts have never been issued, because the forecast writer can only emit 1 h
rounds.** Archive depth is not the reason, capacity is not the reason, and the resolver is not the
reason. This is a one-line-per-call-site change plus a scheduling decision (a 24 h round must be issued
once per hour to keep a continuous series), and it is the single highest-value research unlock
available: it would let the same attested machinery answer questions that 1 h windows cannot, such as
whether liquidity collapses persist.

## 5. Multi-day ecological research

Independent lane, 20 monitored pools, 272 usable observations each over **68 h**, zero gaps.

### The panel is bimodal: frozen versus moving

| Group | Pools | Observations changed | Cached swap/deposit/withdraw counters |
|---|---:|---:|---|
| Never moved | **10 of 20** | 0 changes in 68 h | 0 |
| Moving | 10 of 20 | 1 to 267 changes | 0 |

The median longest unchanged run is **68 hours** — for half the panel, the quote reserve literally did
not change once across the whole window. The moving half spans a wide range: two pools repriced on
essentially every observation (263 and 267 changes), four changed 5–20 times, and four changed once.

**Caveat, stated plainly:** the cached `swap_count` / `deposit_count` / `withdraw_count` columns are
zero for *every* pool and every observation, including the actively repricing ones. Those columns are
unpopulated, so they cannot corroborate dormancy. The txcov/v1 sweep is the only trustworthy activity
measure, and it found 8 qualifying swaps in 24 h across the panel — consistent with genuinely quiet
pools, but the frozen half cannot be *proven* dormant from the cached counters.

### Collapse versus temporary distress

Applying "≥50% drop from its own first observation" across the 68 h window:

| Class | Pools | Detail |
|---|---:|---|
| Persistent collapse | **1** | fell to **0.1%** of baseline and stayed there (final 0.3%); no recovery within the window |
| Temporary distress, recovered to ≥80% | **0** | none observed |
| Full-range movers without a 50% drop | 3 | +59%, +96%, and −21% / −35% final ratios |
| Flat | 16 | final ratio 0.99–1.00 |

The earlier hypothesis — that apparent halvings are mostly measurement or population artefacts — holds
for the one-hour view, but at 68 hours the picture is much starker: **the only deep drawdown in the
panel is persistent, and there were no observed recoveries at all.** A recovery study needs either a
longer window or more pools; 68 h with one collapse cannot separate "rare" from "never".

### Zero-liquidity observations

Zero `quote_raw` observations in the independent lane: **0 of 5,440**. The suspicious-zero question
applies to the licensed lane, which publishes lifecycle and distress aggregates rather than raw
vault values, so this brief does not adjudicate it. Independent evidence simply never saw a zero.

### Population changes and cohort comparison

All 20 independent pools carry `first_discovered_at = 2026-12-02`: a **single discovery epoch**. There is
no older-versus-newer cohort inside the independent panel, so that comparison cannot be made with
independent evidence. The licensed lane does report two cohorts, but mixing them with the independent
panel would breach the lane separation this project depends on.

### Survival-analysis readiness

| Prerequisite | Status |
|---|---|
| Regular observation grid | 96 windows/day, 0 gaps, 68–90 h span |
| Event definition | present (≥50% drop; 20 distress events / 49 subjects in the licensed lane) |
| Right-censoring discipline | present (txcov/v1; 47.8% censored) |
| Sample size | **20 pools, 1 event** — too small for any survival model |

Survival analysis is **methodologically ready and statistically underpowered**. It needs population
breadth (more pools) or time, not code.

### Three original findings worth putting in front of a hackathon jury

1. **Half of a monitored long-tail panel is frozen, and the frozen half is invisible to activity
   counters.** 10 of 20 pools show zero change in native quote reserve across 68 hours and 272
   observations, while the cached swap/deposit/withdraw counters read zero for *all* pools including the
   busiest. A dashboard built on those counters would report "no activity" uniformly and would be
   wrong about half the panel. The finding is that dormancy has to be measured from vault state, not
   from counters — and that the two disagree.

2. **At 68 hours, deep drawdowns do not revert.** The one pool that lost ≥50% of its own baseline fell
   to 0.1% and stayed there; the other 19 never approached that threshold, and there were **zero**
   recoveries to ≥80%. One-hour studies cannot distinguish a temporary halving from a collapse; this
   window suggests that in this population the distinction may not exist at all — which is exactly the
   question a 24 h/72 h forecast horizon would make scientifically answerable.

3. **Proving a negative is now a measured quantity, not an assertion.** With versioned transaction
   coverage, 52.2% of swap challenges resolve to a binary outcome, each with a digest over the exact
   sweep, and the remaining 47.8% are censored with a named reason (42.8% never started because of
   burst demand, 5.0% exhausted the per-tick transaction budget on genuinely busy pools). The
   interesting part is the shape: censoring is concentrated in busy pools and burst cohorts, i.e. it is
   *informative* censoring, not random missingness — and that is a publishable methodological property.

## 6. Public engagement

**Not measurable in this environment, and I will not guess.** Cloudflare analytics were requested but
no scoped API token is available: the GraphQL endpoint rejects the call with
`9106 Missing X-Auth-Key, X-Auth-Email or Authorization headers`, and no credential exists in the
repository, the environment or the private directory. The CF Lab beacon
(`analytics.aismallbizguru.com/script.js`) is installed on the served page, so collection is running,
but the data cannot be read from here.

What can be stated without analytics:

| Signal | Observation |
|---|---|
| Beacon present on the served page | yes, single script tag |
| Server-side visitor counters | none exist, by design (the origin is read-only and stateless) |
| Edition routes reachable for crawlers | yes — dated URLs, RSS and sitemap all resolve |

Genuine visitors, acquisition sources, section engagement, edition engagement and outbound clicks
**cannot be reported** until a read-scoped analytics token is supplied. Excluding synthetic traffic is
also impossible without that token, which is precisely why no numbers are offered here.

## 7. Today's X post (draft, research-only)

> Most "liquidity collapses" in long-tail Solana pools aren't events. We watched 20 pools for 68 hours:
> half of them didn't move their native quote reserve **once**, and the cached activity counters read
> zero even for the pools that repriced on every observation.
>
> The one real collapse went to 0.1% of its own baseline and stayed there. No recoveries.
>
> Meanwhile we can now *prove* absence of trading: 52% of one-hour swap windows resolve to a binary
> outcome with a digest over the exact signature sweep, up from 28%. The rest are censored with a
> stated reason, not a guess.
>
> No skill claims, no rankings. One-hour predictions stay withheld until there are positives to score.
> deadreckoning.elasticbanana.com/daily-reckoning/2026-12-05

Character count is inside the standard limit. It makes no predictive-skill claim, cites no licensed
data and names no pool.

## 8. Decisions requested

| # | Decision | Evidence | Recommendation |
|---|---|---|---|
| 1 | Raise AI frequency to 12 or 24 rounds/day? | 0 positive AI events; 322 resolved negatives; 46% swap censoring; budget allows 24/day at 36% of cap | **No.** Gate on ≥20 positive AI events or 24 h horizons. Then adopt **8/day at 00/03/06/09/12/15/18/21 UTC** (160 windows/day vs 188 demonstrated capacity) |
| 2 | Issue 6 h / 24 h / 72 h rounds? | Archive 89.75 h ≥ 74 h required; writer hardcodes `horizon_hours: 1` | **Yes — highest-value unlock.** 24 h first, hourly cadence, new feature version so 1 h cohorts stay comparable |
| 3 | Fix the December 5 edition content gap? | Published autonomously but `research_digest=None`, generic title, `revisions=1` | **Yes.** Either attach findings at publish time or mark the edition "no finding today" instead of shipping a shell |
| 4 | Widen the coverage slice or cap the burst? | 154 unstarted windows (42.8%) are burst artefacts; 18 failed windows are busy pools | Prefer **scheduling over capacity**: stagger the 20-pool cohort across ticks, or prioritise unstarted over incomplete. Raising the slice again has a poor return until (2) lands |
| 5 | Provide a read-scoped analytics token? | GraphQL rejects with error 9106 | **Yes**, otherwise engagement cannot be reported or de-botted |
| 6 | Populate the activity counters? | `swap/deposit/withdraw_count` are 0 for every pool and observation | Investigate; until then dormancy claims must come from vault state only |

## 9. Limitations of this brief

* 68 h of independent history and a single discovery epoch: no old-vs-new cohort comparison is
  possible on independent evidence.
* One deep drawdown event: no survival or recovery statistic is estimable.
* Cached activity counters are unpopulated, so dormancy rests on vault-state immobility alone.
* Engagement is unmeasured (no analytics credential).
* The AI panel contains a mid-window configuration change (DeepSeek routing) and zero positive events;
  epochs are reported separately and no skill claim is made.
* Licensed aggregates are quoted only as published; no licensed raw observation was read into this
  brief, and no entity identifier appears in it.
