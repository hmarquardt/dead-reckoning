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
