# Phase 4 independent adversarial audit

**Decision: hold public deployment and model-skill claims.** A finalized Mainnet buy directly contradicts a historical zero-swap result. Four covered vault snapshots had been treated as proof of a complete transaction history. The paired reserve drop is real. The original round had no verified on-chain receipt.

Audited main at `b523ed406f5a2d79f96151a9a18a4c82beb6c827`. The directory was clean and GitHub main matched at entry. This report uses frozen, dated cuts because production writes continued. The canonical website did not resolve. The private services, independent D1 ledger, authorized R2 object and public Solana endpoints were accessible. A separately pushed licensing branch at `3c7d154` was neither merged nor changed.

## Reconciliation and chronology

| Snapshot, 2 Dec UTC | Rounds | Challenges | Forecast records | Settlement rows | Merkle batches | Verified batches |
|---|---:|---:|---:|---:|---:|---:|
| 14:15 R2 / corresponding D1 cut | 15 | 282 | 846 | 242 | 15 in D1, latest 12 shown | 14 |
| 14:32 protected diagnostics | 15 | 282 | 846 | 262 | 15 | 14 |
| 19:34 protected diagnostics | 15 | 282 | 846 | 282 | 15 | 14 |

There were 840 forecast leaves in 14 verified batches; the remaining six were locally committed. A public batch summary is neither a model score nor an individual inclusion proof. The initial 242 binary challenge resolutions generated 726 historical forecast scores. The R2 subset of 12 is a display cap. The 19:34 settlements include censoring, so 282 settlements do not imply 282 binary outcomes.

| Round label (UTC epoch) | Tick start persisted as receipt/creation | Cutoff / legacy decision | Deadline | Memo block time | Origin | Resolution of sampled challenge |
|---:|---:|---:|---:|---:|---:|---:|
| 1796169600 | 1796169648.475 | 1796169649 | 1796169708 | missing | 1796169709 | 1796175048.852 |
| 1796173200 | 1796173248.557 | 1796173249 | 1796173308 | 1796173252 | 1796173309 | 1796178648.433 |
| 1796198400 | 1796198448.524 | 1796198449 | 1796198508 | 1796198458 | 1796198509 | 1796203848.470 |
| 1796220000 | 1796220048.618 | 1796220049 | 1796220108 | 1796220057 | 1796220109 | pending at 14:32 |

Original control flow collected chain state, built packets, predicted, constructed the Merkle tree, persisted a batch and tried to submit it. Several stages shared a timestamp sampled *before* collection. Neither feature-construction time nor submission time was independently persisted. A successful on-chain memo places an upper bound on the existence of its root. Historical finality-observation time cannot be inferred from block time. The v1 resolver used the scheduled slot of an origin snapshot plus 3,600 seconds. A delayed tick or an old transaction sampled during a later tick could move evidence across the nominal origin. v2 uses observed receipt timestamps, actual decision sampling, a pre-batch time check, estimated finalized block time for outcome windows, and finality-observation deadline checks.

## Finding register

Security finding IDs S1–S8, including code, disposition and regression evidence, are in [SECURITY_REVIEW.md](SECURITY_REVIEW.md). Numerical fixtures and chain references are in [SCIENTIFIC_VALIDATION.md](SCIENTIFIC_VALIDATION.md).

| ID / severity | Defect and affected code | Disposition and verification |
|---|---|---|
| F1 · Critical | `pumpswap.ts` sampled at most eight recent program signatures and fetched at most six transactions. No per-pool window pagination, no proof of absence, first matching pool combined with unrelated logs, no persistently deduplicated signature. `forecast_engine.ts` used snapshot counts for both targets. | v2 classifies instruction bytes in outer/inner instructions, deduplicates finalized swap witnesses by pool/signature, filters by transaction time, and censors unwitnessed activity. All v1 swaps excluded. Offline snapshot-only resolution censors activity. Tested with real contradictory transaction, inner CPI, replay outside window and four stable snapshots. |
| F2 · Critical | Forecast, cutoff, chain event and finality clocks were conflated. Changed evidence or clock delays could contaminate prospective evaluation. | Versioned packet and evaluation view, immutable origin amounts, elapsed-time coverage and deadline rechecks. Entire legacy prospective cohort excluded from ranking. Synthetic clock tests and three independent transaction replays. D1 write completion is still not a separate timestamp. |
| F3 · High | Legacy resolver used floating `uiAmount`, re-read origin and counted nullable balance rows toward full coverage. Native thresholds were applied across unrelated quote assets. | Validate pool prefix/vault mapping and token mint, store raw quote units, decimals, context and chain time, use integer strict inequality, require a valid sample per bin. Incompatible absolute-unit rule abstains. Integration test crosses a threshold above 2^53. Sampled balances cannot rule out a between-snapshot excursion. |
| F4 · High | Row-based sample guards could qualify repeated forecasts on one mint; overall baseline comparisons could use different cases. Historical labels give misleading pooled accuracy. | Require matched reference cases for headline skill and independent mint floor/both classes for pair qualification. Standalone stratified replay with temporally prior base rate. Both issued candidate heuristics lose to persistence on both historical targets. Dependence across common time blocks and selection among censored cases remain open. |
| F5 · High | Production R2 layout differed from the packaged UI fixture. Atlas and Daily rendered unavailable, KPI paths used missing fields, and batch summaries were sent to a per-leaf verifier. | Verified original failures locally against actual R2. Audited UI now shows explicit restricted panels, real counts and round-level explorer links. Chromium and WebKit checked six sections, both modes and two widths. No public deployment. |
| F6 · High | `rpc.ts` recorded successes only in credit buckets, Devnet calls bypassed the provider budget, exception text could escape, and expired lease owners could release a successor. | Conservatively reserve attempted call weight in an atomic day/month batch before dispatch, meter Devnet against shared period budgets with a separate nine-call ceiling, sanitize errors and release only by unique owner. Budget, cooldown, failover, no-request-when-exhausted and contention fixtures pass. Reservation totals are conservative estimates, not invoice totals. |
| F7 · Critical operational | Private Worker rollout at 14:46 introduced unsupported Fetch redirect mode in the Solana RPC client. Node mocks passed. Production lost 19 consecutive 15-minute balance windows by 19:34. D1 recorded transport errors, zero new v2 rounds and zero valid snapshots. Licensed ingestion and independent publication continued. | Local workerd reproduced the exception before network dispatch. Switched to supported manual redirects with explicit non-success rejection; provider tests assert the mode. See recovery checkpoint below. Historical gaps preserved. |
| F8 · Medium | `analytics.py` extrapolated conditional survival past follow-up; calibration SVG read nonexistent Wilson interval keys. Transition Wilson limits and one-way mint bootstrap omit dependence. | Corrected follow-up guard, age-origin validation and chart whiskers. Hand risk-set/Greenwood fixtures and chart test pass. Cline owns multiway uncertainty and recurrent-event inference. |
| F9 · Medium | Persisted alerts have no demonstrated operator delivery. Missing 24h windows include pre-start intervals. Publication can skip a tick when actual spacing is slightly below 900s. Manifest and live object writes are separate. | Documented for Cline. Operational alert fixtures exercise thresholding/deduplication. No external test notification or destructive restore performed. |
| F10 · Low | Shared canonical/social metadata, untested crawler rendering of SVG cards, residual mobile overflow on a tampered demo receipt and no 30-second visitor study. | Cline follow-up. Local browser tests and source inspection only. |

## Operational evidence

At 14:32, D1 held 1,113 independent pool snapshots in 59 consecutive scheduled windows from 00:00 through 14:30. Twenty pools were then tracked. Diagnostics showed zero failed windows over six hours, zero overdue challenges, and 37 missing windows against an unconditional 96-window denominator. Startup time explains that initial deficit. Ingest health was fresh with 3,635 observations and zero reported gaps.

**Identical-window cost check.** From 00:00 through 14:32, 517 ledger entries and 497 stored credits broke down into `getMultipleAccounts` 136/128, `getSignaturesForAddress` 59/57 and `getTransaction` 322/312 (calls/credits). The 24h query ending at the same instant included 533 calls and 497 credits. Some successful calls predated weighted logging, and denied calls carried zero weight in v1. Mainnet day and month buckets both held 497. The keyed Devnet lane was absent from those historical totals, so actual provider consumption cannot be reconstructed from them. Current standard methods used for this collection cost one credit on the published schedule. [Helius credits](https://www.helius.dev/docs/billing/credits)

Cloudflare account analytics for 00:00–14:30 UTC showed 143 successful forecast Worker requests, one client disconnect, 623 subrequests for the successful group, p50/p99 CPU 17.619/101.513 ms. Ingestion showed 58 successes, 180 subrequests and p50/p99 CPU 23.895/58.413 ms. Request counts include diagnostic traffic. Forecast D1 measured 1,183,744 bytes at the initial read; ingest D1 later measured 1,961,984. These observations cannot establish a free-plan guarantee. The documented Free CPU allowance is 10 ms. No paid service was activated or entitlement changed. [Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/)

A 48-case localhost matrix exercised six routes × two modes × two engines × two widths (390 and 1,366 px). Actual live counts and 12 explorer links reconciled, and the demo verifier detected tampering. Local render timings were tens to low hundreds of milliseconds on a warm machine. They do not establish public CDN latency, assistive-technology conformance or visitor comprehension.

## Recovery checkpoint

Wrangler deployed corrected private forecast Worker version `c0acc925-8dad-4b3b-b973-341032b158de` with the original schedule and all three original secret bindings. Only the transport-error circuit cooldown caused by the failed runtime was released. No old data were reconstructed. Live recovery verification follows the next scheduled tick. Historical regression results comprise 65 Python, 11 licensed Worker, 19 forecast Worker and six web Worker tests.
