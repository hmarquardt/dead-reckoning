# Phase 5.1 — Targeted operational repairs (3 December 2026)

Scope was limited to the four priorities. Nothing was added beyond them: no population expansion,
no budget increase, no schedule change, no audit. Transaction-coverage improvement is left for a
separate assignment.

| Item | Value |
|---|---|
| Starting commit | `0bc259e` (sanitized research brief) |
| `dead-reckoning-forecast` | `778744d1-c3c3-416d-bb40-26919f23aaca` |
| `dead-reckoning-ingest` | `bd9fd7c8-f8cf-4c25-bf5d-e4c0f69d6753` (research digest) |
| `dead-reckoning-web` | redeployed with the digest renderer |
| Migrations | `0007_ai_integrity.sql` applied to production D1 (forecast) |
| Suites | 79 Python · 35 ingest · **35** forecast (was 31) · 9 web = **158** |

---

## Priority 1 — scheduled AI forecasting restored

**Defect.** The lane derived its evidence cutoff from the tick-start clock, while that same tick
persists its snapshots ~9 s later. At 00:00Z the tick began at `1796256048` and the snapshots
arrived at `1796256057`, so `received <= cutoff` matched nothing and the lane returned
`no_eligible_evidence` before any dispatch — for all four scheduled rounds (00, 04, 08, 12 UTC).
Baseline rounds were unaffected because they already use a fresh clock.

**Fix.**
1. The cutoff is now read from a fresh clock after collection has persisted observations:
   `cutoff = ceil(nowFn())` inside the lane, not the tick's `now`.
2. Packet selection no longer keys on the scheduling slot. It pins to
   `max(slot) WHERE received <= cutoff`, so a late tick cannot select an empty slot; the 1-hour
   reference lookback is derived from that evidence slot.
3. The packet is frozen (content hash, provenance assertion) before any dispatch, unchanged.
4. Prospective safeguards untouched: `origin = cutoff + 900`, `deadline = origin − 300`, commitment
   built before the origin and verified on Devnet.
5. `ai_rounds` records `evidence_frozen_at` (distinct from the scheduling tick) and `pilot`.

**Regression fixture (the exact 9-second case).** `the 9-second receipt delay that silenced scheduled
rounds no longer blocks evidence` seeds receipts at `tickStart + 9`, then:
- with a stale clock (`nowFn → tickStart`) it asserts the old failure: `ran: false`,
  `reason: no_eligible_evidence`, **0 dispatches**;
- with the fixed fresh clock (`tickStart + 9.7`) it asserts `ran: true`, 4 cases, 5 dispatches,
  `cutoff == evidence_frozen_at == tickStart + 10`, `origin − cutoff = 900`, `origin − deadline = 300`,
  `pilot = 1`.

**Workerd verification.** Local `wrangler dev` with an invalid key: 6 cases built, all five models
dispatched over real HTTPS, five `http_error` results recorded, no round committed, no crash —
proving the new SQL (ALTERed columns, transactional batch, claim row, provider-id column) runs under
the actual runtime.

**Production verification.** The post-fix operator pilot ran with
`cutoff = evidence_frozen_at = 2026-12-03 14:38:59Z`, `origin 14:53:59Z`, `deadline 14:48:59Z`, memo
block time `14:39:38Z` — 861 s before the origin and 561 s before the deadline.

**Missed rounds preserved.** The four overnight rounds remain missing. No prediction was
reconstructed, backdated or attributed to them; the edition reports them as missed with the measured
cause and zero charge.

## Priority 2 — inference accounting repaired

**Causes, each evidenced.**

| Discrepancy | Cause |
|---|---|
| Ledger spent 44,063 vs receipts 30,010 (delta **14,053 uUSD**) | A round could execute more than once concurrently (a retried/timed-out operator call). Both executions dispatched and both charged, while `ai_inference` rows are keyed `(round_id, model_id)`, so the later write replaced the earlier receipt. Charges survived; receipts did not. |
| Stranded reservation **3,311 uUSD** | The two budget buckets were updated by two separate statements. An interrupt between them (a redeploy during a request) left an unreleased reservation, and a later reconciliation had already released the total side. |
| Request counters **16 / 11 / 10** | Same non-atomic pair: five day-only increments and one total-only increment from interrupted reservations. |
| `forecast_records.cost_usd` summing to **$1.2004** vs **$0.0300** actual | The whole-request charge was written onto all 40 records of that request, a 40x overstatement if summed. |

**Repairs.**
- Reservations and releases are serialized inside the isolate (`withBudgetLock`), and success is
detected by **re-reading the bucket inside the lock** rather than trusting a driver `changes` count.
A refused reservation rolls back exactly its own increment; a snapshot restore was rejected because
it erases concurrent reservations (caught by the new concurrency test).
- An **atomic claim** (`INSERT OR IGNORE INTO ai_rounds ... status='dispatching'`) precedes any
dispatch, so a duplicate execution returns `round_claimed_elsewhere` and charges nothing. The claim
is finalised to `committed` or `failed_all_models`.
- Provider request ids are captured from the OpenRouter response (`provider_request_id`) so future
charges are matchable to a request.
- Per-record cost is apportioned (`charge / cases`), with `request_cost_micro` and `cost_share_micro`
kept in `inference_settings_json` for auditability.
- `reconcileAiAccounting()` is idempotent: every movement is written to `ai_budget_adjustments` under
a unique key **before** it is applied, and every repair writes an immutable
`ai_accounting_corrections` row. `GET /ai/reconcile` is a dry run; `POST` applies.

**Applied result (production).**

| Ledger | Before | After |
|---|---|---|
| `day:2026-12-02` | reserved 3,311 - spent 44,063 - requests 16 | reserved **0** - spent **47,374** - requests **10** |
| `total` | reserved 3,311 - spent 44,063 - requests 11 | reserved **0** - spent **47,374** - requests **10** |
| Receipts | 10 requests - 30,010 uUSD | unchanged (immutable) |

Nothing was reset to force agreement. The 3,311 stranded reservation was **charged** (a reservation
without a receipt cannot be proven unused), and the 14,053 gap is **retained** and recorded as
unattributed. Corrections on file: 10 `cost_apportion`, 1 `pilot_classification`, 1 `noop_adjustment`
(two adjustments first applied against a bucket that did not exist; they changed no rows and the
correct repairs were then applied to `day:2026-12-02`), 2 `unattributed_charges` (14,053 is the
canonical gap; 17,364 was recorded in an intermediate run before the stranded charge was separated
from it - both kept as evidence).

Per-record cost after repair sums exactly to each request: 14,699 / 15,311 / 16,378 uUSD per round
(was 40x each).

**Budget enforcement under stress (new tests).** 12 concurrent 100,000-uUSD reservations against a
1,000,000 daily cap grant exactly 10; a refused reservation leaves both buckets identical; a timeout
is charged at its reservation; a duplicate round claim is refused before dispatch; three
`cost_apportion` passes over the same data change nothing after the first.

## Priority 3 — competition health verified

One legitimate prospective pilot round, classified as an operational pilot (`pilot = 1`), executed
`2026-12-03T14:38:59Z` (cutoff) with origin `14:53:59Z`:

| Model | Status | Latency | Cost | Notes |
|---|---|---:|---:|---|
| `google/gemini-3.5-flash-lite` | ok | 2,613 ms | $0.004413 | provider `Google` |
| `openai/gpt-5.4-mini` | ok | 3,148 ms | $0.006957 | provider `OpenAI` |
| `anthropic/claude-haiku-5.5` | ok | 3,025 ms | $0.001707 | 2,104 completion tokens, **first success** |
| `z-ai/glm-5.3-flash` | ok | 3,029 ms | $0.001143 | 915 tokens, **first success** |
| `deepseek/deepseek-v4.1-flash` | `invalid_output` | 3,050 ms | $0.002158 | 4,000 completion tokens, still `empty_content` |

- **4 of 5 models succeeded** (previously 3 of 5). The reasoning mitigation worked for Claude Haiku
  and GLM. DeepSeek still burns its full completion budget on hidden reasoning and returns no content;
  it is recorded as an abstention, never silently dropped, and coverage is reported separately.
- 40 cases (20 pools x 2 targets), 280 AI predictions, 40 abstentions, matched baselines present for
  every case in the same round at the same origin.
- Evidence digest `09a00009b5bcd776...`, 320 committed leaves, merkle root `080b3270...`.
- **Devnet commitment verified**: `CPgThBDHZ1W2qvKJ8v7mSFDncitA4dBUfwEvBk7FsTGdSpAYjXtDEBXfcqg2yhkYJaUjUg7GKQQ5udHePnGGUpg`,
  slot 529056816, block time `2026-12-03T14:39:38Z`.
- Provider request ids recorded for all five requests (previously unavailable).
- Spend for the round: **$0.016378**; ledger now `total_spent 63,752 uUSD`, `total_requests 15`,
  `day:2026-12-03` reserved 0 / spent 16,378 / requests 5.
- Schedule unchanged: **six rounds per day** at 00/04/08/12/16/20 UTC. Hourly competition was **not**
  enabled.

## Priority 4 — today's research edition published

The dated edition (`2026-12-03`) is live in the public artifact and rendered on
`/daily-reckoning`. It carries six findings, each with its denominator, classification and lane:

1. **The headline dollar decline is mostly panel turnover** — 2.02M to 1.08M in raw totals, but the
   observed population moved between 59 and 73 pools; on 22 pools present at both ends the median
   ratio is 0.923, not 0.5. *Descriptive, CoinGecko lane.*
2. **Matched pools show one common move, not many withdrawals** — 21 of 22 paired pools within
   0.90-0.94 at prices unchanged within 1 %; about 2.4 % of the decline is price. *Descriptive,
   CoinGecko lane.*
3. **Independent native-unit reserves rose rather than drained** — mean raw quote-unit ratio 1.000 to
   1.222, three pools above +20 %, one below -20 %, none halved; mixed quote assets, so no USD series.
   *Descriptive, independent lane.*
4. **One pool is genuinely distressed** — 0.4675 of baseline liquidity with price at 0.4498, the only
   pool below 80 %. *Descriptive, CoinGecko lane.*
5. **AI probabilities were low and untested** — means 0.04-0.18 versus persistence 0.35, 40 scored
   cases, **zero positives**. *Exploratory pilot.*
6. **Four scheduled AI rounds produced no predictions, and we can show why** — cutoff 1796256048 vs
   receipts 1796256057, zero dispatches, zero charge. *Operational.*

The edition states the unit basis and the quote-repricing caveat explicitly (no SOL/USD rate is
 ingested, so the common move is an inference from cross-pool uniformity), keeps the two lanes
 separate, and publishes an evaluation-status block: **attested scientifically eligible AI cases: 0**,
 exploratory pilot scored cases 40, ranking published **false**, with the sentence that no AI model has
 demonstrated predictive skill. Verified in production: 6 findings rendered, both lanes labelled, 0 px
 overflow and 0 console errors at 1366 px and 390 px.

## Closeout

| Check | Result |
|---|---|
| Targeted regression tests | 35 forecast-Worker tests, of which 12 are new this phase (9-second fixture, concurrency/timeout, reconciler idempotency, cost apportioning, claim) |
| Full suites | 79 Python, 35 ingest, 35 forecast, 9 web = **158 passed** |
| Lint / format | `ruff check` clean, `ruff format --check` clean |
| Security scans | `ops/scan.py` index and `--history` clean (420 versions) |
| Deployments | forecast `778744d1`, ingest `bd9fd7c8`, web redeployed |
| Collection uninterrupted | ingest fresh, archive verification 50/50 sampled digests OK, 0 unarchived; forecast rounds continuing |
| History preserved | 4 missed scheduled rounds, 2 pre-fix pilots and 1 post-fix pilot all retained and classified; no backdating |

**Remaining operator actions.** (1) DeepSeek still returns no content; either drop it from the roster
as a new cohort or raise its bound again - not changed here. (2) The alert webhook remains
unconfigured. (3) The first *scheduled* round after the fix is 16:00 UTC; its outcome is not part of
this report. (4) Swap-activity coverage (180/180 censored) is explicitly out of scope for this phase.
