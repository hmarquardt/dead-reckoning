# Throughput and publication update — 4 December 2026

Starting checkpoint `146685f` → final `c235040` (5 commits, CI green, deployed).
Scope held to the approved list: research preservation, coverage capacity, measurement
integrity, favicon, CF Lab analytics. No new models, no hourly inference, no paid
service, no population change, no unrelated redesign.

---

## 1. Research preservation and the December 4 edition

| Item | Result |
|---|---|
| Brief committed | `DECEMBER_4_RESEARCH_BRIEF.md` — sanitized (0 base58 identifiers, 0 credential patterns), committed as `7ea6023` |
| Correction applied before publication | The first draft reported "43 events / 20 zero-reserve artefacts / 9 withdrawals". Corroboration refuted it (see §3); corrected to **47 / 14 repricing / 32 collapse / 1 moderate**, with a visible correction note at the top of the file |
| Edition published | `licensed-edition-2026-12-04`, generated `2026-12-04T15:48:49Z`, sha256 `67dcb96b…`, written to `publication/licensed-edition.json` |
| Findings in the edition | 7 dated findings, each with denominator, classification and lane: `apparent-crashes` · `token-repricing` · `collapse-not-error` · `plausible-withdrawal` · `dormancy` · `measurement-epochs` · `attestation` |
| Lane separation | `coingecko` and `independent` findings carry separate `lane` fields; `cross_lane_note` states they are never pooled; 4 limitations attached |
| Skill claims | none. `evaluation_status.ranking_published = false`; the edition states 0 positives in the attested cohort |

The five required distinctions are explicit in the published text: apparent USD crashes
(47), token repricing (14), suspicious zero-reserve observations (4 exact-zero inside the
32), plausible withdrawals (1 moderate), and the historical measurement-unit
discontinuity (`2026-12-02T03:15:00Z`, recorded in `observation_windows` and in
`units_and_attribution.measurement_epoch`). Suspicious observations are described as
suspicious and **not** as definitively erroneous.

Horizon readiness published by the same run:

```
"horizons": { "1h": "evidence_available", "6h": "evidence_available",
              "24h": "evidence_available", "72h": "insufficient_evidence" }
```

## 2. Transaction-coverage capacity

Deployed configuration (`forecast-worker/wrangler.jsonc`, version
`8b07e1bd-bbd9-4945-8d88-aa5051bb0c86`):

| Variable | Before | After |
|---|---|---|
| `DR_MAX_RPC_CALLS_PER_TICK` | 12 | **20** |
| `DR_COVERAGE_RESERVED_CALLS` | (default 2) | **8** |
| `DR_RPC_CREDITS_PER_TICK` | 24 | **40** |
| `DR_COVERAGE_MAX_WINDOWS` | (default 3) | **6** |
| `DR_COVERAGE_MAX_TXS` | (default 6) | **12** |
| `DR_COVERAGE_RESERVE_CREDITS` | (default 2) | **4** (floor inside the 16-credit coverage slice) |
| `DR_RPC_DAILY_CREDITS` / `DR_RPC_MONTHLY_CREDITS` | 5,000 / 100,000 | **unchanged** |
| `DR_MAX_POOLS_TRACKED`, six AI rounds/day, `DR_AI_BUDGET_USD_DAY` | 20, 6, $1.00 | **unchanged** |

Collection keeps 12 calls / 24 credits and coverage 8 calls / 16 credits per tick; the
two caps still sum to the published per-tick ceiling, so the daily and monthly weighted
credit ceilings remain the binding guard.

**Workerd validation before deploy.** `wrangler dev --local` against the migrated local
D1: `/health` 200, `/diagnostics` 200 with the bearer token, **401 without**, and the
control surface reported `max_rpc_calls_per_tick = 20`, `rpc_credits_per_tick = 40`,
`daily = 5000`, `monthly = 100000`. A new regression test pins the six values and asserts
the slice is a strict subset (`calls − reserve ≥ 10`, `credits ≥ calls`).

**Measured consumption (weighted credits, not call counts).** The lane's ledger weighs
each method (Helius-compatible: `getTransaction`, `getMultipleAccounts`,
`getSignaturesForAddress`, `getLatestBlockhash`, `sendTransaction` = 1;
`getTransactionsForAddress` = 5; `getProgramAccounts` = 25), so one call ≠ one credit.
Measured before the change: **751 credits of the 5,000 daily ceiling (15.0 %)** and
**2,559 of 100,000 monthly (2.6 %)**; 1,125 calls in 24 h of which coverage was ≈10 %
(≈114 calls / 114 credits) and the swap-witness path the majority. Mainnet and Devnet run
as separate clients with separate caps inside the same tick, and Devnet attestation spends
no weighted credits against the Mainnet ceiling.

**Coverage throughput.** Measured pre-change baseline: 108 windows in 24 h (107 complete,
1 failed), mean sweep start 1,280 s after window end, 97 of 360 swap challenges resolved
(**67.5 % censored**), one explicit `tick_call_budget_exhausted`. The post-change
throughput is being observed on the ticks that follow the deploy; **the 80–100 % figure
in the brief is a projection and is not claimed as achieved here.**

**Queue behaviour and premature censoring.** The resolver already keeps a `partial`
window open for up to 7,200 s (`continue` in the swap branch), so a merely slow sweep is
never censored as "no evidence"; only a window that never completes falls through to
censoring. The dominant cause of the 67.5 % was **throughput**, not the deadline: the
mean start delay of 1,280 s exceeds the 20-minute resolution tolerance because the
2-call slice could open only ~1.1 windows/tick against ~3.75/tick of demand. Evidence
reuse is already implemented and measured — windows are keyed
`(pool, window_start, window_end, protocol)`, so an AI and a conventional challenge on
the same pool and hour share one sweep.

## 3. Measurement-integrity findings

`MEASUREMENT_INTEGRITY.md` records the epochs, incompatible units, every guard, and the
zero-reserve corroboration. Highlights:

* **E0 → E1 epoch** at `2026-12-02T03:15:00Z` (18 of 20 independent pools step by ×21 to
  ×4.9 × 10¹¹, then hold). Nine of the eleven reserve positives ever recorded sit on that
  boundary and remain published as `excluded_legacy_timing`; nothing was rewritten.
* **New guard**: `QUOTE_UNIT_EPOCH_START_UTC` — a reserve challenge with a pre-epoch
  origin is censored with an explicit reason instead of scored. Inert for every current
  round; covered by a test.
* **Existing guards confirmed**: declared-decimals equality, BigInt raw comparison,
  finalized-slot monotonicity, complete-`txcov/v1`-required-for-negatives, and the
  publication cohort exclusions.
* **Zero-reserve correction**: 47 events → 14 repricing, 4 exact-zero, 28 ≤1 %-of-prior,
  1 moderate; **none of the 32 collapses recovers within 2 h** (exact-zero runs 1.75 /
  10.25 / 13.75 / 21.75 h). Recorded as suspicious-but-corroborated, not erroneous.
* **Horizon eligibility, three ways**: configured (720 h; all four horizons `true`) vs
  available (**66.5 h** of archive, 20,919 rows, 0 unarchived, 50/50 digests OK) vs
  matured (**0** at 24 h and **0** at 72 h — no such round has ever run). 24 h is eligible
  now; 72 h becomes eligible ≈ `2026-12-04T22:00Z`.

## 4. Favicon

Inline `data:image/svg+xml` icon (525-byte SVG / 785-byte URI): dark `#0b1220` rounded
tile, `#134e4a` outer ring, `#5eead4` crosshair and centre dot, `#2dd4bf` radar wedge, no
`<text>`, no external reference, no additional request. Verified in **Chromium and
WebKit across all six routes** (`/`, `/atlas`, `/proof-of-signal`, `/receipts`,
`/daily-reckoning`, `/methodology`): the `<link rel="icon" type="image/svg+xml">` is
present, the data URI **decodes to a real image** (`naturalWidth > 0`), and there were
**zero CSP violations and zero page errors in all 12 route × engine combinations**. CSP
already allowed `img-src 'self' data:`, so the icon needed no header change.


## 5. CF Lab analytics integration

Reused the existing platform instead of building anything:

| Item | Value |
|---|---|
| Collector | `https://analytics.aismallbizguru.com/script.js` — the same cookie-free collector used by the operator's other sites |
| Site registration | `analytics_sites` id **12**, public id `as_ZS2dFsruFE4QNOnrzbJJg1`, slug `dead-reckoning`, owner membership for the operator admin, domain `deadreckoning.elasticbanana.com` (primary) |
| Ingestion check | `POST /collect` → **204**, row landed with derived browser and props (event `integration_verify`) |
| CSP | `script-src` and `connect-src` add exactly `https://analytics.aismallbizguru.com`; Cloudflare's own beacon remains; nothing else added |

Events wired (payloads carry only a section name, a mode, a date slug or a boolean):

| Event | Trigger | Measured in production |
|---|---|---|
| `pageview` | collector on full page load | **15 events / 11 sessions** |
| `section_view` | SPA navigation across the six sections | **10 / 4** |
| `mode_change` | live ⇄ synthetic toggle | **4 / 2** |
| `receipt_verify` | verifier run (pass/fail) | **3 / 1** |
| `receipt_tamper_test` | tamper-test button | **1 / 1** |
| `outbound_click` | Solana Explorer / GitHub links | **2 / 2** |
| `rss_click` | RSS links | **2 / 2** |
| `benchmark_click` | links into Proof of Signal | **1 / 1** |
| `edition_open` | dated edition selection | **1 / 1** |
| UTM attribution | `?utm_source=cline&utm_medium=agent&utm_campaign=dec4_rollout` | stored on the landing pageviews |

Two honest limits: (a) the receipt verifier renders only when a commitment carries a
reveal and Merkle proof, which in production is the **synthetic** bundle, so real-user
`receipt_verify` events will stay rare in live mode; (b) the authenticated dashboard at
`analytics.aismallbizguru.com` cannot be rendered without operator credentials, so
dashboard *rendering* is unverified while the rows, sessions, UTM columns and site
registration are confirmed in the shared D1. RSS **subscription** counts remain
unmeasurable — only clicks to `/rss.xml` are observable.

## 6. Continuity

| Check | Result |
|---|---|
| CoinGecko collection | 96–97 windows per 24 h; one missed window observed immediately after the deploy (deploy-boundary artifact, not a gap record); archive 20,919 rows, 0 unarchived, 50/50 digests OK |
| Conventional attestation | 57 verified · 1 `finalized_unverified` (pre-fix 00:00 round) · 1 expired — unchanged by this assignment |
| AI attestation | 5 verified (2 pilots + 04/08/12 UTC) · 4 expired (pre-fix) — unchanged |
| Publication | live bundle refreshed each tick; licensed edition regenerated `15:48:49Z` with the digest |
| CI | five jobs green on `c235040` (`Python`, `Security`, `worker`, `web`, `forecast-worker`) |
| Secret/private-data scan | clean (488 indexed and historical versions checked) |

## 7. Residual risk and open items

1. Coverage uplift is **not yet measured**; the first full hour of ticks after the deploy
   gives the first honest number. The 80–100 % projection must not be quoted as a result
   until then.
2. The missed collection window at the deploy boundary is a deploy-time artifact; if it
   recurs on subsequent ticks it needs investigation.
3. Zero-reserve ambiguity needs an independent on-chain vault read to resolve; not added.
4. A future collection-reader change could start a new unit epoch without a marker;
   persisting a `reader_version` is the recommended follow-up.
5. Receipt-verification analytics depend on the synthetic bundle today.

