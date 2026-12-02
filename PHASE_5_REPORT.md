# Phase 5 · Proof of Signal AI competition activation

**Status: live.** The AI competition lane is running in production, spending real (authorized) money
within a hard integer budget, committing every prediction to Devnet before its forecast window opens,
and publishing the actual experiment rather than a leaderboard.

| Item | Value |
|---|---|
| Starting commit | `2946d5f` (Phase 4.2 launch) |
| Public site | <https://deadreckoning.elasticbanana.com> |
| `dead-reckoning-forecast` | `c14c20e7-345d-4694-b0e1-654c5ac51e9d` (rollout: `aad89032` → `c526df4d` → `c14c20e7`) |
| `dead-reckoning-ingest` | `537af95d-4bb1-4f3d-b5e3-782e88d7ba7f` (unchanged; lifecycle fix deployed separately) |
| `dead-reckoning-web` | `2763bec1…` (re-deployed with the AI panel) |
| Inference gateway | OpenRouter (`https://openrouter.ai/api/v1/chat/completions`), secret `OPENROUTER_API_KEY` confirmed present before and after deployment |
| Authorised budget | **$1.00/day**, **$10.00 cumulative**, expires 2026-12-15T23:59Z, integer micro-USD accounting |
| Regression suites | 79 Python · 35 ingest Worker · **31** forecast Worker · 9 web Worker = **154** |

---

## 1. Post-launch corrections

### 1.1 Lifecycle denominator (69 monitored vs 138 classified)

**It was a real counting defect, not a population definition.** The per-pool query selected the
first and last observation *by slot*:

```sql
firsts AS (SELECT … FROM observations o
           WHERE o.slot = (SELECT min(i.slot) FROM observations i WHERE i.pool = o.pool))
```

`observations` is keyed `(slot, pool, source)`, so a pool that was **discovered and snapshotted in
the same tick** has two rows at its first slot. The `LEFT JOIN firsts` therefore emitted **two rows
per pool**, and every lifecycle share was computed over 138 rows for 69 pools — exactly the reported
2× discrepancy. Verified directly against production D1
(`rows = 138, pools = 69` for the identical join).

**Fix.** Both endpoints now use `ROW_NUMBER() OVER (PARTITION BY pool ORDER BY slot, source
preference) = 1`, so the classification set is exactly one row per pool. In addition:

- **Current vs longitudinal populations are labelled explicitly.**
  `population.denominators` now publishes `current_monitored_pools`,
  `pools_in_lifecycle_window`, `discovery_frame_pools` and `distinct_base_mints`, plus a
  `population_scope` sentence stating that rotated-out historical pools appear only in the discovery
  frame and never in lifecycle shares.
- **Distress incidence uses the correct denominator**: `events` over `pools_in_lifecycle_window`
  (the classified distinct pools), with `denominator` and `current_monitored_pools` both recorded.
- **Observation period** is published per edition (`observation_period.start_utc/end_utc`).
- **Correction documented in the artifact itself** (`corrections[]`), and every previously published
  edition is preserved unchanged — the corrected series starts with the next edition.

### 1.2 Operational alerting

Unchanged and honest: `DR_ALERT_WEBHOOK_URL` is still not supplied, so `/diagnostics` reports
`alert_webhook_configured: false` and each tick reports `alerts.delivery.reason = "not_configured"`.
Alerts continue to be persisted with hourly dedupe keys and remain visible and actionable in
`/diagnostics` (the current list still shows the 19 failed collection windows from the pre-recovery
outage and the historical attestation failures — preserved, not hidden). AI activation was not
blocked on it.

### 1.3 Launch health at Phase 5 start

Six public routes 200; ingest fresh with 0 gaps; archive 7/7 digests valid and complete; v2 rounds
issuing hourly; 18 commitments / 17 verified; publication refreshing every tick. No historical gap,
invalidated forecast or resolved outcome was altered in this phase.

## 2. OpenRouter integration

OpenRouter is the only inference gateway. `forecast-worker/src/openrouter.ts` uses a native HTTPS
`fetch` (no SDK) to `https://openrouter.ai/api/v1/chat/completions` with `Authorization: Bearer
<secret>`, `HTTP-Referer: https://deadreckoning.elasticbanana.com` and `X-Title: Dead Reckoning
Proof of Signal`. The key is read only from the encrypted Worker secret `OPENROUTER_API_KEY`; it is
never logged, echoed, persisted or committed (verified in the source, in the tests and by the
history scanner).

Every request is bounded: explicit `max_tokens`, `temperature: 0`, `response_format: json_object`,
`tools`/`plugins` omitted (no browsing, no retrieval, no tools) and a hard `AbortController` timeout
(default 45 s). A failed request is a recorded result, never an exception that can escape the lane.

The secret was confirmed present before deployment and still present after (`wrangler secret list`
→ `OPENROUTER_API_KEY`, `secret_text`). Direct-provider adapters remain in the codebase but no
unapproved direct-provider spending path is wired: only OpenRouter is called.

## 3. Competition roster (pinned)

Selected from the live OpenRouter catalog (466 models) by price, family diversity and structured
output support. Prices are the catalog's per-token prices expressed as **micro-USD per 1,000
tokens**, stored as integers so no float arithmetic can drift.

| Family | Pinned model id | in /M | out /M | ctx | max out | struct | reasoning |
|---|---|---:|---:|---:|---:|---|---|
| DeepSeek | `deepseek/deepseek-v4.1-flash` | $0.051 | $0.48 | 1,048,576 | 4,000 | yes | low effort |
| Google Gemini | `google/gemini-3.5-flash-lite` | $0.30 | $2.50 | 1,048,576 | 1,200 | yes | n/a |
| OpenAI | `openai/gpt-5.4-mini` | $0.75 | $4.50 | 400,000 | 1,200 | yes | n/a |
| Anthropic | `anthropic/claude-haiku-5.5` | $0.10 | $0.50 | 1,000,000 | 4,000 | yes | low effort |
| Z.ai GLM | `z-ai/glm-5.3-flash` | $0.15 | $0.50 | 1,048,576 | 4,000 | yes | low effort |

Also evaluated and rejected: Kimi K3/K2.6 ($0.65–$3.41 out — an order of magnitude dearer for the
same task), Gemini 3.8 Flash ($0.83/$4.13) and GPT-5.4-nano (too small for 40-case structured
output). All ids are pinned (`AI_ROSTER_VERSION = ai-roster/v1.0`); a changed id, price or token
bound is a new cohort by construction, and silent fallback is impossible because the request names
one model and the returned `model`/`provider` identity is recorded per request.

**Worst case per round** (40 cases, all five models, at their token ceilings): ≈ **$0.019**, i.e.
≈1.9 % of the daily cap. Observed rounds cost $0.0147 and $0.0153.

## 4. Spending authorization and enforcement

| Control | Implementation |
|---|---|
| Daily cap | $1.00 (`ai_budget` bucket `day:YYYY-MM-DD`, 1,000,000 micro) |
| Cumulative cap | $10.00 (bucket `total`, 10,000,000 micro) |
| Expiry | fixed at 2026-12-15T23:59Z; no renewal path in code |
| Atomic reservation | single guarded `UPDATE … WHERE reserved + spent + cost <= cap` per bucket; the total bucket rolls back the daily charge if it fails |
| Worst case | `ceil(tokens_in × price_in / 1000) + ceil(max_out × price_out / 1000)`, ×1.2 buffer for reasoning models |
| Concurrency | reservation is a DB-level guard, so concurrent ticks subtract from the same buckets |
| Reconciliation | actual cost from the provider's `usage`; **if usage is missing the reservation is kept as spent** (conservative) |
| Failures | HTTP error/timeout/empty content are charged at the reserved worst case, never refunded into a false budget |
| Retries | none beyond the single attempt per model per round |
| Kill switch | `DR_AI_KILL_SWITCH=1` disables the whole lane; baseline forecasting is untouched |
| Publish-ability | if pricing/usage cannot be determined the request is still charged conservatively and the round records `invalid_output`/`http_error` |

Live accounting after two rounds (`/diagnostics`): `day_spent_micro: 29852`, `total_spent_micro:
29852`, `day_requests: 10`, `remaining_today_micro: 970148`, `remaining_total_micro: 9970148`,
`authorized: true`, `expires_utc: 2026-12-15T23:59:00.000Z`. Aggregate spend is published on the
site; no key, invoice or billing identifier is exposed anywhere.

Sustainable pacing: at six rounds/day the observed cost is ≈ **$0.09/day**, so the $10 cumulative
cap lasts far beyond 15 December; the $1 daily cap is never approached.

## 5. Fair prospective forecasting protocol

- **Independent evidence only, asserted at the dispatch boundary.** `buildAiPacket` reads only
  `indep_snapshots` / `indep_swap_witnesses`; `assertIndependentProvenance` re-checks the packet
  tier and rejects any packet whose serialized form contains `coingecko`, `licensed`,
  `geckoterminal` or a raw-payload key. The same string guard runs on the artifact before it is
  written. No CoinGecko observation, licensed derivative or licensed feature can reach a model.
- **Identical inputs for every competitor.** One canonical packet per round, content-hashed
  (`packet_digest`, recorded on every record and on the round). Same cases, same cutoff, same
  origin, same targets, same resolution rules, same output schema.
- **No tools or retrieval.** `tools`/`plugins` are never sent; the system prompt states there is no
  browsing or memory, and the provider list is pinned.
- **Strict structured output.** `parseAiOutput` rejects unparseable JSON, unknown case ids,
  duplicates, out-of-range probabilities and empty responses; a rejected response becomes an
  explicit abstention per case (`not_answered` / failure status), never a fabricated probability and
  never a negative outcome.
- **No look-ahead.** Evidence is frozen at `cutoff_utc`; the origin is 15 minutes later; the packet
  contains no outcome data and no other competitor's prediction.

## 6. Batching and scheduling

The lane sends **one request per model per round**, covering every eligible case (40 cases per round
in production). It never issues one request per pool. The predeclared schedule is six rounds per day
at 00/04/08/12/16/20 UTC (`AI_ROUND_HOURS`), selected before any outcome is observable. All five
models participate in every selected round; the matched baselines (persistence, rule heuristics,
EWMA) are computed on the same cases and origin. A model that fails keeps its failure in
`ai_inference` and its abstentions in `forecast_records`, so coverage is reported separately rather
than silently shrinking the roster.

## 7. Temporal integrity and Solana commitments

| Stage | Recorded in |
|---|---|
| Evidence cutoff | `ai_rounds.cutoff_utc`, `forecast_challenges.cutoff_utc`, packet digest on every record |
| Inference dispatch / receipt | `ai_inference.dispatched_at`, `responded_at`, `latency_ms` |
| Forecast creation | `forecast_records.created_at`, `decision_utc` |
| Commitment construction | `forecast_commitments` row + `ai_rounds.merkle_root` / `leaf_count` |
| Submission and finality | `forecast_attestations.tx_signature`, `finalized_slot`, `block_time`, `verified` |

Timing is prospective by construction: evidence frozen now → predictions → Merkle root → Devnet
memo → **then** the origin 900 s later. Round 2's verified receipt is the proof:

- round `ai-1796252400-1h`, cutoff `1796252400`, origin `1796253300`, deadline `1796253000`
- Devnet memo block time **`1796252533`** — 767 s before the origin and 467 s before the deadline
- 320 leaves committed (`sha256` Merkle root `a146c2e6…`), attested and verified

A late or unverifiable commitment is excluded by the existing verifier (deadline check plus
finality), and the lane never extends a deadline. Baseline issuance and commitments are untouched;
the AI lane is a separate round id (`ai-…`) with its own commitment, and matched baselines inside it.
No licensed data is ever committed on-chain.

## 8. Scientific evaluation status

Evaluation machinery is inherited unchanged (`independent_evaluation`, target/horizon-matched
scoring, censoring, cluster bootstrap). **No ranking is published.** The AI cohort currently has
rounds whose windows have not matured, so `eligible_resolved = 0` and the panel reports
`insufficient_evidence` explicitly. When settlement occurs, AI records are scored alongside the
matched baselines inside the same round, with censored cases excluded from skill and counted
separately. A model that fails to beat persistence will be reported as such.

## 9. Public Proof of Signal experience

`/proof-of-signal` now carries an **AI competition** panel rendered from the live artifact:

- the five families with their **pinned model ids**, protocol version and the six-round UTC schedule;
- rounds, cases, AI probabilities and abstentions, commitments and verified commitments;
- per-model requests / OK / failed / mean latency (a failing model is visible, not hidden);
- **actual cumulative inference spend** against the authorized daily and cumulative caps;
- an explicit `insufficient_evidence` evaluation state with the sentence that no ranking is
  published while the evidence is insufficient, plus the statement that no AI model has
  demonstrated predictive advantage.

The Daily Reckoning gains a deterministic competition dispatch note built from committed records —
**no AI model writes that narrative**, and nothing licensed is ever sent to a model. Historical v1
results remain excluded from skill evaluation, and the page continues to distinguish issued
forecasts, resolved challenges, individual forecast scores and verified commitment batches.

## 10. Operational safeguards

- The lane runs inside `runForecastTick` **after** baseline forecasting, wrapped in its own try/catch;
  an AI failure cannot interrupt collection, resolution, attestation or publication. Observed through
  two live rounds and the full launch: both collectors stayed fresh with zero new gaps.
- Each request is one bounded subrequest with an abort timeout; no retries; total work per round is
  5 requests + ≤9 Devnet RPC calls for attestation, well inside Worker limits (observed round wall
  time ≈ 15–20 s including attestation polling).
- Tested under the actual `workerd` runtime before production: a local run dispatched all five models
  (invalid key → HTTP 401), charged the worst case conservatively, committed nothing, and left the
  lane healthy — proving the runtime path without spending.
- Diagnostics expose: `openrouter_configured`, roster and prices, budget (reserved/spent/remaining,
  request counts, authorization expiry), last round with cutoff/origin/deadline/merkle root/evidence
  digest, per-model health, and budget-derived abstentions. `DR_AI_KILL_SWITCH=1` disables paid
  inference while baseline forecasting continues.

## 11. Deployment and genuine production verification

| Check | Result |
|---|---|
| Secret survives deployment | `OPENROUTER_API_KEY` present before and after each of four deploys |
| Real round 1 | `ai-1796251500-1h`: 40 cases, **3/5 models ok**, 201 probabilities, 119 abstentions, **$0.0147**, merkle `9d536862…`, 320 leaves |
| Real round 2 | `ai-1796252400-1h`: 40 cases, **3/5 models ok**, 240 probabilities, 80 abstentions, **$0.0153**, merkle `a146c2e6…` |
| Model identities | returned ids equal the pinned ids; providers recorded (`Claude Platform on AWS`, `Google`, `OpenAI`, `Crusoe`, `Wafer`) |
| Evidence digest | recorded per round (`befd4ecf…`, and the round-2 digest) and per record |
| Devnet commitment | round 2 **verified**: tx `5dxrMisSUMCvznENAUqCc8BgL5m8Ri9bwQXwv7MJGptC8vYMCa8Nf54bfuiLM2YNbp8PB3f453vQZfojxjRWbq1o`, slot 528822734, **block time 1796252533** |
| Temporal precedence | origin 1796253300 → memo 767 s **before** origin; deadline 1796253000 → 467 s **before** deadline |
| Publication | live artifact `independent-public-2026-12-02T23` (23:15:48Z) carries the `ai_competition` panel: `status: running`, 2 rounds, 201 AI probabilities, 1 verified commitment. `/api/snapshot` serves it and `/proof-of-signal` renders it |
| Rendered check | Chromium at 1366 px and 390 px: `#ai-competition` present, all five families named, insufficient-evidence state and the “no AI model has demonstrated” statement visible, **0 px overflow**, 0 console errors |
| Collectors unaffected | ingest fresh with 0 gaps; forecast diagnostics show continuing rounds and settlements (v2: 20 censored, 19 negative, 1 positive) |
| Budget reality | `day_spent_micro 29852` / `total_spent_micro 29852` / `10` requests → **$0.0299** total for two rounds |

A model-family note: in both live rounds two of five models returned `empty_content` after consuming
their whole completion budget (DeepSeek, GLM, then Claude Haiku). The cause is hidden reasoning
tokens, not parsing. Mitigation deployed: low reasoning effort where supported and a 4,000-token
completion bound for reasoning-capable models. The next scheduled round (00:00 UTC) runs with it.
The failures of the first two rounds remain recorded as abstentions — they are part of the evidence.

## 12. Settlement status at closeout

Nothing is fabricated and nothing is waited on:

| Round | Origin (UTC) | Horizon | Earliest eligible settlement |
|---|---|---|---|
| `ai-1796251500-1h` | 1796252854 = `2026-12-02T23:07:34Z` | 1 h | origin + 1 h + 20 min margin = **`2026-12-03T00:27:34Z`** |
| `ai-1796252400-1h` | 1796253300 = `2026-12-02T23:15:00Z` | 1 h | **`2026-12-03T00:35:00Z`** |

Until then `eligible_resolved = 0`, the panel reports `insufficient_evidence`, and no score or ranking
is published. When those windows mature the existing resolver settles them (positive on a witnessed
in-window swap or a sub-half reserve drop; **censored**, never negative, when the transaction sample
cannot witness the interval).

## 13. Test results

| Suite | Count | Coverage added this phase |
|---|---:|---|
| Python (`pytest`) | 79 | forecast-worker config assertions updated for the authorized AI budget and kill switch |
| Ingest Worker | 35 | unchanged |
| Forecast Worker | **31** (was 23) | roster/pricing integrity, atomic budget (daily, cumulative, rollback, expiry), independent-only provenance and smuggling rejection, structured-output validation matrix, one-request-per-model round with deadline<origin and matched baselines, provider failure isolation with conservative charging, invalid-output handling, and the four closed-lane paths |
| Web Worker | 9 | unchanged |
| Lint / format | `ruff check` clean, `ruff format --check` clean |
| Security scan | `ops/scan.py` (index) and `--history` clean, 417 versions |
| Hosted CI | green on `589b4a0` |

## 14. Remaining operator actions and limitations

1. **Alert webhook** — still unconfigured (`DR_ALERT_WEBHOOK_URL`); AI activation was deliberately not
   blocked on it.
2. **Reasoning-token truncation** — the low-effort + 4,000-token mitigation is deployed and takes
   effect on the 00:00 UTC round; if a model still returns empty content it stays recorded as an
   abstention and its coverage is reported separately. No model is silently dropped from the roster.
3. **Settlement pending** — see §12; the first AI settlement is due at 00:27:34Z and 00:35:00Z.
4. **No ranking** — comparative skill remains unpublished until matched-case minimums are met; the
   v2 cohort (39 settled, 20 censored) is still far too small.
5. **Cost** — $0.0299 spent of $10.00 authorized; six rounds/day projects ≈ $0.09/day, so the budget
   is sustainable well past 15 December. No other paid service was added and no mainnet transaction
   was made.
6. **Operator-triggered rounds** bypass only the clock gate; they still enforce roster, budget,
   authorization window, kill switch, provenance and commitments. They exist for verification and
   recovery, and every one of them is prospective (origin 15 minutes ahead).

### Counting convention (diagnostics vs public panel)

The tick result's `predictions`/`abstentions` count **every committed record in the round** (matched
baselines plus AI), whereas the public `ai_competition` panel counts **AI competitors only**
(`tier = ai_competitor`). Round 1 therefore reads 201/119 in the operator result and contributes 81
AI probabilities; the totals reconcile to 320 records per round (40 cases x [3 baselines + 5 models]).
This is a naming difference, not a discrepancy, and is recorded here so the numbers are not misread.

## 15. Reproduce

```sh
uv run --locked pytest -q                     # 79
(cd worker && npm test)                       # 35
(cd forecast-worker && npm test)              # 31
(cd web && npm test)                          # 9
uvx ruff check . && uvx ruff format --check .
python3 ops/scan.py --history
curl -s https://deadreckoning.elasticbanana.com/api/health
curl -s https://deadreckoning.elasticbanana.com/api/snapshot | jq '.panels.ai_competition'
# protected diagnostics (never exposes the key):
#   curl -s -H "Authorization: Bearer $DR_FORECAST_TOKEN" "$FORECAST_URL/diagnostics" | jq .ai_competition
```
