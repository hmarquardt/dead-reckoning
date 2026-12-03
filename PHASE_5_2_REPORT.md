# Phase 5.2 — Transaction coverage for swap outcomes (3 December 2026)

Scope was held to the assignment: no population expansion, no AI frequency change, no new model, no
redesign, no paid service, no increase to any RPC ceiling. Starting checkpoint `8c2fa4a`.

---

## 1. Collection alternatives — measured, not assumed

All measurements come from the Worker itself, against the account's own authenticated endpoint
(`mainnet.helius-rpc.com`), through the production credit governor. Public hosts remain blocked
(`DR_ALLOW_PUBLIC_RPC_FALLBACK=0`), so nothing here is a public-endpoint artefact.

| | Standard `getSignaturesForAddress` + `getTransaction` | `getTransactionsForAddress` (provider extension) |
|---|---|---|
| Entitlement | available | **available** — the call returns `{data, paginationToken}` |
| Cost | 1 credit per 1,000-signature page; 1 credit per transaction | **10 credits per request**, metered upward by returned results (published: "starts at 10 credits and is metered by returned results") |
| Filtering | none server-side: sweep newest→oldest, page with `before` | `filters.blockTime/slot/status/signature`, keyset paging via `paginationToken` |
| Response limit | `limit` ≤ 1,000 per page | `limit` per page, `transactionDetails: signatures` avoids bodies |
| Latency (5-pool probe) | 524–613 ms per pool | 517–581 ms per pool |
| Result on the probe window | 1 page, 1 credit → **window complete**, 0 in-window transactions | 1 request, 10 credits → 0 rows, same answer at 10× the cost |
| Coverage semantics | completeness must be *inferred* from page position (which is why the protocol below exists) | native time filter, but a page cap still bounds completeness |

Other free-entitlement methods were checked and none is materially cheaper for this question:
`getTransfersByAddress` (10), `getProgramAccountsV2` (1, but a program-wide scan, not a window),
Parsed Events (10 per request **plus** 1 per history page), Enhanced Transactions (100, legacy),
DAS (10, no swap semantics). Full provider allowance on the free plan is 1M credits/month; the binding
limit here is our own published ceiling of **5,000/day and 100,000/month**, which the governor charges
conservatively (provider extensions are now billed at their 10-credit floor instead of the previous
5-credit default — the old weight understated `getTransactionsForAddress` by half).

**Decision: keep the standard method.** `getTransactionsForAddress` is correct and convenient but
costs 10× per unit of coverage and its per-result metering makes a wide window *more* expensive, not
less. It stays available for probes and is recorded as the documented alternative.

**Is comprehensive coverage affordable? No, and the arithmetic is not close.** A busy pool returned a
full 1,000-signature page whose oldest entry was still inside the probe hour, so its hour sweep needs
several pages *plus* one `getTransaction` for every in-window signature — an unbounded quantity that
was observed in the thousands. At 20 pools × 6 rounds/day (120 windows/day) a comprehensive sweep is
on the order of 10⁵ credits/day against a 5,000/day ceiling. Bounded coverage over the windows where
the transaction count is small — exactly the windows where "no swap happened" is a meaningful and
cheap-to-prove claim — is affordable. That is what was implemented.

---

## 2. Bounded transaction coverage (implemented)

**Explicit interval per window.** A swap challenge's outcome window is `[origin, origin + 1h]`, and
coverage is recorded against exactly that finalized interval in `indep_coverage_windows`
(`pool, window_start, window_end, protocol='txcov/v1'`). The window row is the coverage boundary;
`cursor_before` is a durable pagination cursor, so a sweep advances across ticks and isolates instead
of re-reading pages that were already paid for.

**Account choice.** The sweep is over the **pool account**, which is the account every PumpSwap swap
instruction references: the decoder classifies a transaction only when a PumpSwap instruction has
`accounts[0] == pool`, reading the *full* instruction list — outer instructions plus every group in
`meta.innerInstructions` (CPI), with `jsonParsed` encoding so address-lookup-table accounts are
already resolved into `accountKeys` before classification. A transaction that touches the pool only
through an inner CPI is therefore still caught.

**State machine** (`status`): `partial` (sweeping) → `complete` only when the sweep provably crossed
`window_start`, **every** in-window signature was fetched and classified, and no gap was recorded.
`failed` (RPC error), `unsupported_version` (tx version > 1 rejected by the provider), and `deferred`
(transaction budget exhausted) all leave the window open.

**Deduplication and reuse.** `indep_coverage_signatures` has one row per `(pool, signature)` with its
classification (`swap`, `non_swap`, `deferred`, `error`, `unsupported_version`); settled rows are never
re-fetched, so an overlapping window reuses the evidence for free. Signatures in a page are also
deduplicated in-memory. `indep_swap_witnesses` remains the single witness store, keyed `(pool, signature)`.

**Incomplete pages, errors, history.** A page shorter than the 1,000 limit is *not* treated as proof:
a window completes only if the oldest entry provably precedes `window_start`, or the account has
demonstrable history and the page came back empty. A bare empty response from an account with no
observed history leaves `last_error='no_signature_history_observed'` and the window open — a
successful empty response is never on its own evidence that no swaps occurred. A missing `blockTime`
counts as a gap. An error is recorded in `last_error` and the window cannot complete in that attempt.

**Prioritisation.** `planCoverageWindows` selects only unresolved `swap_activity_persists` challenges
of the current feature version that have matured, ordered by earliest maturity, so the lane spends
first on windows that are actually blocking a settlement.

**Capacity.** Coverage shares the tick's single `RpcClient` with collection and runs after it, so the
per-tick call/credit caps and the daily/monthly ceilings are unchanged. Collection self-limits to
`maxRpc - DR_COVERAGE_RESERVED_CALLS` (default 2) and the same on credits, so a slice of the **same**
budget is always available to coverage. With 2 credits/tick, a quiet pool-window costs 1 credit to
prove, which is why bounded coverage is affordable where comprehensive coverage is not.

---

## 3. Outcome resolution, versioned

`forecast_resolutions.coverage_protocol` records the protocol that produced each new decision;
historical rows keep `NULL` and are untouched.

* **Positive** (`resolved_positive`): unchanged — one finalized in-window qualifying swap witness.
* **Negative** (`resolved_negative`): **only** with a `complete` `txcov/v1` window, and the explanation
  carries the examined signature count, the classified transaction count and the window digest.
* **Otherwise**: `censored_incomplete_coverage` with a specific reason (`partial`, `failed`,
  `unsupported_version`, or no window at all). Censoring is final for that challenge; nothing is
  re-resolved, back-dated or moved between cohorts.

No historical forecast or outcome record was modified. Retrospective recovery was not used: nothing
was re-run against already-censored challenges, so no earlier window entered the prospective cohort.

**Capacity is the binding constraint, and it is now stated honestly.** Collection needs roughly 10–11
of the 12 calls available in a tick, so within the published ceiling coverage can only be given a
small reserved slice (2 calls/credits). That slice proves roughly one quiet window per tick — about
150 windows/day against a demand of 120 — enough on average, not enough for a burst where an entire
20-pool cohort matures at once. Two consequences were measured and then addressed:

1. Sweeping now starts at `window_end + 300 s` (a finality margin) instead of at maturity, which buys
   ~15 minutes of lead time before a challenge can be censored.
2. While a sweep is `partial`, the challenge is **held open** rather than censored (`now ≤
   window_end + 7200`). When the deadline passes, censoring is recorded explicitly. A challenge that
   coverage has not even started is censored at maturity exactly as before.

That deferral is a deliberate trade: a pending challenge is honest, a prematurely censored one wastes
paid evidence, and the deadline bounds how long any challenge can stay open.

---

## 4. AI reliability, verified in parallel

**Scheduled rounds.** The fresh-clock repair (Phase 5.1) is untouched and still in force: the evidence
cutoff is read from a fresh clock after collection has persisted its receipts, and the packet pins to
`max(slot) WHERE received <= cutoff`. Schedule unchanged: six rounds/day at 00/04/08/12/16/20 UTC.

**DeepSeek diagnosis, from its own metadata instead of guesswork.** `ai_inference` now stores the
provider's `finish_reason`, the hidden `reasoning_tokens` and a `provider_meta` blob (finish reason,
reasoning spend, provider, returned model, both token bounds, effort). The previous round's failure
was invisible because none of that was recorded. The repair is a **reduction**: DeepSeek keeps its
4,000-token completion bound and gains an explicit `reasoning: {effort: low, max_tokens: 768}` cap.
Raising the completion allowance was rejected — the earlier 1,200 → 4,000 increase produced exactly
the same empty answer, which is the signature of reasoning consuming the whole budget, not of an
allowance that is too small. No model was substituted.

**Cross-isolate budget protection.** The in-isolate promise chain was never sufficient on its own, and
the previous verification method was not safe: a read-after-write comparison cannot distinguish *our*
increment from a concurrent one, so under true concurrency a granted reservation reported failure.
Measured on the previous code: 12 concurrent reservations of $0.10 left the day bucket at $1.00 / 10
requests but the total bucket at $1.30 / 13, and only 9 callers believed they had succeeded. Both
buckets are now reserved in **one atomic transaction** using `RETURNING`, and a partially applied pair
is undone on exactly the side that applied. The regression test drives 12 reservations with the
in-isolate lock bypassed and asserts 10 grants with both buckets byte-identical afterwards.

---

## 5. Acceptance measurements

### 5.1 Coverage before and after

| | Before (`8c2fa4a`) | After (`e959b60`, live) |
|---|---|---|
| Coverage windows recorded | 0 (no such evidence existed) | **7** after four ticks: **6 `complete`**, 1 `failed` (`tick_call_budget_exhausted` before the deterministic split landed) |
| Swap challenges resolvable to a binary outcome | 2 of 232 resolved (0.9%): both positive; **zero** negatives, because a negative was unprovable | **6 of 30 post-deploy resolutions (20%) negative** with `txcov/v1`; 24 censored (coverage capacity, see §5.6) |
| Negative swap outcomes ever published | 0 | **6**, each carrying the examined-signature count, classified-transaction count and window digest |
| Credited cost of those six proofs | — | **6 credits total** (one 1,000-signature page per window, zero in-window transactions) |
| Censoring reason visibility | one flat label | per-window status + `last_error` (`partial`, `failed`, `unsupported_version`, `no_signature_history_observed`, `tick_call_budget_exhausted`) |

### 5.2 Incremental RPC cost per pool/window (measured)

| Case | Credits | Requests | Latency |
|---|---|---|---|
| Quiet pool, one full hour, provable negative | **1** (one 1,000-signature page) | 1 | 520–615 ms |
| Quiet pool, first sweep failed and retried next tick | 2 | 2 | — |
| Pool with in-window transactions | 1 + 1 per in-window transaction, bounded by the per-tick share | ≤ 2 in the reserved slice | — |
| Same window via `getTransactionsForAddress` | **10** (published floor, metered upward by results) | 1 | 517–581 ms |
| Feasibility probe (5 pools, both methods) | 22 total (4 + 18) | 7 | — |

### 5.3 Cost projection (no ceiling change)

| Component | Per tick | Per day (96 ticks) | Per month |
|---|---|---|---|
| Collection (measured: 716 credits by 15:30, incl. probes) | ≈ 7 | ≈ 700 | ≈ 21,000 |
| Coverage (reserved) | ≤ 2 | ≤ 192 | ≤ 5,760 |
| **Total** | ≤ 12 calls / ≤ 24 credits (unchanged caps) | **≈ 900 of 5,000 (18%)** | **≈ 27,000 of 100,000 (27%)** |

AI inference is unchanged: $1.00/day and $10.00 cumulative, six rounds/day, same roster.

### 5.4 AI scheduled-round reliability and actual model success

**Scheduled round at 16:00 UTC** (`ai-1796313600-1h`, `pilot = 0` — a real cohort member): claimed
16:00:48, evidence frozen **16:01:01**, origin **16:16:01**, 320 leaves committed, merkle root present.
The fresh-clock repair therefore holds on a natural round, not just on operator pilots.

| Model | Status | finish_reason | reasoning tokens | completion tokens | latency | cost µUSD |
|---|---|---:|---:|---:|---:|---:|
| `google/gemini-3.5-flash-lite` | ok | stop | 0 | 1,062 | 3,059 ms | 4,409 |
| `openai/gpt-5.4-mini` | ok | stop | 0 | 840 | 3,030 ms | 6,952 |
| `anthropic/claude-haiku-5.5` | ok | stop | **1,228** | 2,279 | 3,039 ms | 1,794 |
| `z-ai/glm-5.3-flash` | ok | stop | — | — | — | — |
| `deepseek/deepseek-v4.1-flash` | http_error (400) | — | — | — | 182 ms | 2,139 (charged) |

**The DeepSeek investigation resolved itself in one round, with a precise cause.** Recording the
provider's own metadata turned an opaque `invalid_output` into a diagnosable failure: the 400 body
reads `Only one of "reasoning.effort" and "reasoning.max_tokens" can be specified`. That was my own
parameter change, not a model defect — the provider rejects the pair. The request now sends only the
768-token reasoning cap (a reduction), the payload builder prefers `max_tokens` when both are present,
and the completion allowance stays at 4,000. The remaining open question is answered by the next
scheduled round (20:00 UTC), not by more paid diagnostics.

### 5.5 Budget reconciliation at one timestamp (16:03:11Z)

| Ledger | reserved | spent µUSD | requests |
|---|---:|---:|---:|
| `day:2026-12-02` | 0 | 47,374 | 10 |
| `day:2026-12-03` | 0 | 32,957 | 10 |
| `total` | 0 | **80,331** | **20** |
| Receipts (`ai_inference`) | — | 62,967 | 20 |

`47,374 + 32,957 = 80,331` exactly, and `62,967 + 14,053 (documented unattributed) + 3,311 (stranded,
charged) = 80,331` exactly. `/ai/reconcile` dry-run returns `applied: []` — nothing left to correct —
and provider request ids are recorded for 9 of the 20 requests (all of those issued since Phase 5.1).
The four Phase-5.2 deployments moved no money.

### 5.6 Coverage failures and residual censoring reasons

Recorded failure modes, each of which leaves the window open and the outcome censored:

| Reason | Where it is recorded | Meaning |
|---|---|---|
| `tick_call_budget_exhausted` | `indep_coverage_windows.last_error`, `gaps = 1` | The reserved slice was consumed; retried next tick from the cursor |
| `no_signature_history_observed` | same | Empty response from an account with no observed history — explicitly **not** proof |
| `signature_without_block_time` | same | A signature cannot be placed in a finalized interval |
| `unsupported_version` (status) | window status | The provider rejected the transaction version; the sweep cannot be trusted |
| `transaction_budget_deferred` | `indep_coverage_signatures.classification = 'deferred'` | In-window transaction not yet classified; retried |
| `partial` (status) | window status | Sweep incomplete; challenge held open until `window_end + 7200 s`, then censored |

**What remains censored, and why it is correct.** A pool with hundreds of in-window transactions cannot
be proven swap-free at 1 credit per transaction inside a 5,000-credit day; those windows stay `partial`
and their challenges are censored at the deferral deadline with the reason attached. Windows whose
coverage never started are censored at maturity exactly as before. That is the limitation stated in
§1, preserved rather than papered over.

### 5.7 What was deliberately not done

* No increase to `DR_RPC_DAILY_CREDITS` (5,000), `DR_RPC_MONTHLY_CREDITS` (100,000),
  `DR_MAX_RPC_CALLS_PER_TICK` (12) or `DR_RPC_CREDITS_PER_TICK` (24).
* No paid service: `getTransactionsForAddress` is documented and probed but not adopted.
* No population expansion (20 pools), no schedule change (six AI rounds/day), no new model, no budget
  increase, no application redesign.
* No retrospective recovery: censored challenges were never re-opened, re-swept or re-scored, so the
  prospective cohort is intact.
* No `DR_ALERT_WEBHOOK_URL`: still unset, and `/health` still reports `not_configured`.

---

## 6. Operations

**Migration.** `0008_transaction_coverage.sql` and `0009_coverage_probe_detail.sql` were applied to the
production D1 database (`dead-reckoning-forecast`) before the first deployment that depends on them.
Both are additive: new tables, plus `forecast_resolutions.coverage_protocol` and three
`ai_inference` diagnostics columns. No existing row was rewritten.

**Deployments** (`dead-reckoning-forecast`): `5ea189b2` → `c28c417d` → `68ef0d02` → `c328b70a` →
`737ec71c` (live). The encrypted secrets `SOLANA_RPC_URL`, `OPENROUTER_API_KEY`, `DR_FORECAST_TOKEN`
and `DR_DEVNET_SIGNER` were not touched by any deployment.

**New operator surface** (Bearer `DR_FORECAST_TOKEN`, POST only):

* `POST /coverage/probe?pools=1..5&tx=0..10&pages=1..4` — the feasibility comparison, bounded by
  `DR_COVERAGE_PROBE_CALLS` (20) and `DR_COVERAGE_PROBE_CREDITS` (40), recorded in
  `indep_coverage_probes` and summarised in `/diagnostics.transaction_coverage.recent_probes`.
* `/diagnostics` gained `transaction_coverage`: window status counts, resolutions by protocol,
  signature classifications and recent probe aggregates.

**New tuning knobs** (all defaults preserve current behaviour; none raises an RPC ceiling):
`DR_COVERAGE_RESERVED_CALLS` (2), `DR_COVERAGE_MAX_WINDOWS` (3), `DR_COVERAGE_MAX_TXS` (6),
`DR_COVERAGE_RESERVE_CREDITS` (2), `DR_COVERAGE_PROBE_CALLS` (20), `DR_COVERAGE_PROBE_CREDITS` (40).

**Tested under workerd before deployment.** Local `wrangler dev` against a local D1 with migrations
`0008`/`0009` applied exercised `/health`, `/diagnostics` and `POST /coverage/probe`, including the new
tables, the probe upsert with the added columns, and the diagnostics joins. The probe correctly
reported `no_permitted_endpoint` when no authenticated endpoint was configured, which is the
governance path working as designed.

## 7. Closeout

| Check | Result |
|---|---|
| Forecast-Worker tests | **44 passed** (9 new this phase: coverage planning/finality, complete sweep → negative, empty-response refusal, budget deferral and resume, unsupported version, witness positive, overlapping-window reuse, cross-isolate reservation, starved-answer diagnostics) |
| Python suite | 79 passed |
| Typecheck | `tsc --noEmit` clean (forecast-worker, worker, web) |
| Security scan | `ops/scan.py` and `--history` clean (152 file versions) |
| CI | green on `3112bf1` (an earlier web job failed transiently on `e959b60`; the identical tree passed on re-run and the job passes locally) |
| Collection integrity | unaffected: snapshots continue, 20 pools, 6 rounds/day, AI lane isolated as before |
| Prospective integrity | no historical forecast, challenge, resolution or witness modified; censored challenges final; new resolutions carry `coverage_protocol` |
| Budget | ledger and receipts reconcile exactly at 16:03:11Z; `/ai/reconcile` reports nothing to fix |

**What is now true that was not true before.** A negative swap outcome can be published — and is
published — with a verifiable sweep behind it, instead of never. Coverage cost is measured per window
(1 credit for a quiet hour) rather than assumed, and the windows that cannot be proven are censored
with a named reason instead of a generic label. The AI lane records why a model failed, which turned
an opaque DeepSeek failure into a one-line request-parameter bug within a single scheduled round.

**Post-fix tick verification (16:15 and 16:30 UTC).** With the two-client split live, coverage stopped
losing its slice: window failures fell from 2 to 1 (`failed` rows are now the *pre-fix* attempts only),
6 windows closed `complete` at exactly 1 page / 1 credit each, and the second 20-pool cohort produced
4 additional `txcov/v1` negatives (4 of 20 = 20%) alongside 16 censored. Throughput settled at ~1.5
proven windows per tick, which is what the 2-credit reserve predicts.

**Open items, deliberately not actioned here.** (1) DeepSeek's reasoning cap needs the 20:00 UTC round
to confirm the 400 is gone; no extra paid inference was purchased to find out sooner. (2) Coverage
throughput (2 credits/tick) covers the average daily demand but not a 20-pool cohort maturing at once;
raising it would require a ceiling increase, which was out of scope. (3) `DR_ALERT_WEBHOOK_URL` remains
unset. (4) Swap-activity coverage of *busy* pools remains economically infeasible at 1 credit per
transaction and stays censored by design.
