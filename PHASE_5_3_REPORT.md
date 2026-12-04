# Phase 5.3 — Critical attestation repair (4 December 2026)

Scope held to the assignment: the attestation scheduler is the primary fix, DeepSeek routing is
secondary. No population change, no schedule change, no RPC ceiling increase on Mainnet, no increase
to the inference budget, no model substitution, no methodological change to any target.

| Item | Value |
|---|---|
| Starting checkpoint | `ef28905` |
| Live Worker version | `c4f91177` → `49eb34de` (pre-tick evidence preservation) |
| Migration | `0010_attestation_scheduler.sql` (claim columns, attempts counter, `ai_diagnostics`) |
| Tests | 51 forecast-Worker (6 new), 79 Python |

---

## 1. The defect, measured

| Lane | Verified | Expired | Late finality |
|---|---:|---:|---:|
| Conventional | 42 | 1 | 1 |
| AI | **2** | **4** | 0 |

The two verified AI commitments were both **operator pilots**, which attest inline. Every one of the
four *scheduled* rounds expired.

**Mechanism.** `attestDevnetCommitment` broadcast exactly one commitment per tick, ordered
`created_at DESC`, and returned after the first attempt. Within a tick the conventional round is
written before the AI round, so the conventional commitment was the newest and always took the single
slot. The AI commitment was then retried at the next tick — 15 minutes later — by which time its
`origin − 300 s` deadline had closed, so it was recorded `commitment_window_elapsed` without a
transaction. Measured timings confirm it: the AI attestation rows land at 16:16:11, 20:15:57 and
00:15:52, i.e. one tick after each round, past their 16:11:01 / 20:10:57 / 00:11:02 deadlines.

There was a second, quieter defect: the conventional lane committed at `cutoff + 60 s` with a
`origin − 1 s` deadline, leaving 59 seconds to broadcast, finalize **and** observe. One round lost
that race (`finality_observed_after_deadline`) even though its transaction landed 2 s before the
origin.

## 2. The scheduler

`attestDueCommitments()` replaces the single shot:

| Concern | Behaviour |
|---|---|
| Two lanes, one tick | Up to `DR_DEVNET_ATTEST_MAX_PER_TICK` (2) commitments per tick |
| Ordering | `deadline_utc ASC` — the commitment closest to expiry is never starved |
| Idempotency | Atomic claim on the commitment row (`claim_owner`, `claim_expires_at`), not a time-based cooldown |
| Duplicate protection | The claim is a conditional `UPDATE … RETURNING`; a second execution gets no row and defers |
| Retries | `attempts` counter bounded at 3, with a 120 s backoff between attempts |
| Slow finality | A broadcast whose finality was not observed is **re-read from its stored signature**, never re-broadcast |
| Expiry | Past `deadline_utc` → one `commitment_window_elapsed` record, no transaction, never backdated |
| Evidence preservation | A pre-existing record (late finality, send failure) is never rewritten into a plainer expiry |
| Capacity | Devnet-only client raised 9 → 16 calls/tick so both lanes fit; Mainnet caps (12 calls / 24 credits) and the 5,000/day, 100,000/month ceilings are unchanged |

Temporal rules are untouched: the commitment must be finalized strictly before its memo deadline and
finality must be *observed* before it, otherwise the attempt is `finalized_unverified` and contributes
nothing to attested evaluation. The operator pilot keeps inline attestation through a thin wrapper on
the same implementation, because a pilot's own `origin − 300 s` window closes before the next tick.

**Conventional preparation** is now `cutoff + 180 s` with a `origin − 30 s` deadline: 150 s for
broadcast plus finality observation, still committing 30 s before the outcome window opens.

## 3. Public lifecycle

The public artifact no longer collapses five different states into `verified: false`. Each published
receipt now carries a `status` with a definition, and the receipt book publishes a distribution:

| Status | Meaning |
|---|---|
| `locally_committed` | Merkle root committed locally; no Devnet broadcast |
| `submitted` | Broadcast; finality not yet observed |
| `finalized_unverified` | Finalized, but not before its own deadline — **not** prospective evidence |
| `verified` | Finalized and observed before the deadline: a prospective on-chain anchor |
| `expired` | Window closed without a broadcast; never backdated |

`/diagnostics` gains `attestation_lifecycle` with the same vocabulary split by lane — the surface that
would have shown the AI lane sitting at 0/4 verified.

Attested evaluation is unchanged in its rule and now visibly enforceable: `independent_evaluation`
already marks any round whose attestation is missing, unverified or observed after the deadline as
`unverified_round`. The four expired AI rounds keep their `commitment_window_elapsed` rows; nothing was
re-attested, backdated or reclassified as prospective.

## 4. DeepSeek routing (secondary)

Inspection of `GET /api/v1/models/deepseek/deepseek-v4.1-flash/endpoints`: **34 endpoints**, every one
advertising `reasoning` and `reasoning_effort`, plus `structured_outputs` and `response_format`. None adverts
`reasoning.max_tokens` as a distinct capability — consistent with the observed behaviour, where the
768-token cap was accepted (HTTP 200) and ignored: 3,049 and 4,000 reasoning tokens were spent while the
visible answer stayed empty (`finish_reason=length`).

The slot now asks for **non-reasoning operation** (`reasoning: {enabled: false}`) with
`provider.require_parameters: true`, `allow_fallbacks: false` and a pinned order `[DeepInfra, InferenceNet]`,
so the router cannot silently drop a parameter or change provider between rounds. The routing
configuration and the reasoning mode are recorded in `ai_rounds.model_roster` and in each receipt's
`provider_meta`, which makes a routing change a cohort change rather than an invisible drift.

**One bounded diagnostic** (`POST /ai/diagnose`, database-guarded by primary key so a second attempt is
refused, cost 20 µUSD):

| Field | Before | Diagnostic |
|---|---:|---:|
| reasoning_tokens | 3,049 / 4,000 | **0** |
| completion_tokens | 4,000 (all reasoning) | 14 |
| finish_reason | length | **stop** |
| provider | Fireworks / InferenceNet | DeepInfra (pinned) |
| cost | 2,156 µUSD | 20 µUSD |
| schema-valid | false (empty) | false (`no_predictions_or_abstentions`) |

Starvation is gone; the remaining failure is format compliance — a 14-token answer that is not the
required JSON envelope. Per the assignment, DeepSeek is **retained as an explicitly abstaining
competitor**: no substitution, no further paid diagnosis, and its per-round cost falls from ~2,156 µUSD
to ~20 µUSD because it no longer burns the completion budget on hidden reasoning.
