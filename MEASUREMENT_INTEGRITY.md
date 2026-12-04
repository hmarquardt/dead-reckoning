# Measurement integrity — epochs, incompatible units, and unstarted coverage

Narrowly scoped investigation, 2026-12-04. Read-only against production; the only
code change is a **guard** (below). Historical records, resolutions and exclusions are
preserved exactly: nothing was rewritten and nothing was re-scored retrospectively.

## 1. Measurement epochs

An *epoch* is a period in which a stored value means the same thing and can be safely
compared with another value in the same epoch. Two epochs exist for the independent
(Solana RPC) lane; the licensed (CoinGecko) lane has none.

| Epoch | Window | Independent native reserve scale | Status |
|---|---|---|---|
| **E0 (legacy)** | ≤ `2026-12-02T03:15:00Z` | Vault amounts stored in the pre-fix denomination; the reader did not apply mint decimals consistently | **Immutable historical record.** Never compared with E1 |
| **E1 (current)** | `2026-12-02T03:15:00Z` → present | Decimal-correct amount plus the on-chain integer `quote_raw` and the mint `quote_decimals` | Authoritative for all analysis and resolution |
| **Licensed lane** | continuous | Provider-reported USD values per pool; no unit change observed | Unaffected |

E0 was detected from the data, not from a changelog: 18 of 20 pools show a single step
in their native quote-vault series between `00:30Z` and `03:15Z` on 2026-12-02, with
multipliers from ×21 to ×4.9 × 10¹¹, after which each series is constant between swaps.
Two stragglers step at `09:15Z` and `21:15Z`. A market event cannot produce a per-pool,
one-off multiplicative step that then holds for hours; a unit or reader change does
exactly that.

**Consequence, already reflected in published evaluation.** Nine of the eleven positive
outcomes ever recorded in the reserve lane sit on the E0/E1 boundary (seven resolved
01:30–04:30Z, one at 21:01Z): the frozen origin balance was denominated in E0 units and
the outcome snapshot in E1 units, so the comparison manufactured a "drop". Those rows
remain in `forecast_resolutions` unchanged and are published as
`excluded_legacy_timing`. They are **not** prospective evidence and are not counted
anywhere in the 2026-12-04 edition.

## 2. Incompatible units and where comparison is blocked

| Guard | Location | What it prevents |
|---|---|---|
| **Epoch guard (new)** | `forecast-worker/src/forecast_engine.ts` → `QUOTE_UNIT_EPOCH_START_UTC`, enforced in `resolveMaturedIndependentChallenges` | Any reserve challenge whose origin predates `2026-12-02T03:15:00Z` is censored with an explicit reason instead of scored |
| Declared-decimals equality | resolver SQL `quote_decimals = ?origin.quote_decimals` | Comparing balances denominated with different decimals |
| Integer raw comparison | `2n * BigInt(candidate.quote_raw) < BigInt(origin.quote_raw)` | Float rounding near a 50 % threshold |
| Finalized-slot monotonicity | `finalized_slot > origin.finalized_slot` | Reading a pre-origin state as an outcome |
| Coverage-protocol requirement | swap branch of the resolver | A negative swap outcome without a complete `txcov/v1` sweep |
| Cohort exclusion at publication | `evaluation_status` values in the public artifact (`excluded_legacy_timing`, `indeterminate_transaction_coverage`, `unverified_round`, `censored_incomplete_coverage`) | Scoring or ranking rows that are not scientifically eligible |

The epoch guard is inert for every post-E0 round — it changes no current outcome — and
is covered by a test that inserts a pre-epoch challenge and asserts it is censored with
the epoch explanation (`forecast-worker/tests/forecast_worker.test.ts`).

## 3. The zero-reserve observations

Earlier analysis of the same 24 hours reported 20 "zero-reserve artefacts". That figure
was wrong: the filter dropped rows whose liquidity was exactly `0.0`, which both
inflated the event count and mislabelled persistent collapses. Corrected decomposition
(window `2026-12-03T15:15Z → 2026-12-04T15:15Z`, 6,292 one-hour windows, 47 events):

| Class | Rule | Events | Recovered ≤2 h | Reading |
|---|---|---:|---:|---|
| Token repricing | token price also fell ≥50 % | 14 | 0 | A price move measured through a USD reserve |
| Collapse to exactly zero | reserve `= 0.0`, price not halved | 4 | **0** | Persists 1.75 / 10.25 / 13.75 / 21.75 h |
| Collapse to ≤1 % of prior | `0 < ratio < 0.01` | 28 | **0** | Dust balances that stay dust |
| Moderate withdrawal | `0.25 ≤ ratio < 0.5` | 1 | 0 | The only ordinary partial withdrawal |

**Corroboration test used:** for each event the following slots (15, 30, 60 and 120
minutes later) were checked for a return above 50 % of the pre-event reserve. None of
the 32 collapse events recovers; none of the four exact-zero series returns to a
non-zero reserve anywhere in the window.

**Classification.** Suspicious observations are recorded as *suspicious*, not as
definitively erroneous: a reserve of exactly zero that never recovers is consistent
with a dead or delisted pool, and the licensed field alone cannot separate "reserve is
zero" from "pool is no longer tracked". What *is* established is that these are not
transient provider glitches, so they must not be described as measurement errors
without independent corroboration (for example an on-chain vault read for the same
pool).

**Reproducible query** (against `dead-reckoning-ingest`, aggregates only):

```sql
WITH s AS (
  SELECT pool, slot, liquidity, price,
         LAG(liquidity, 4) OVER (PARTITION BY pool ORDER BY slot) AS prev_liq,
         LAG(price, 4)     OVER (PARTITION BY pool ORDER BY slot) AS prev_price
  FROM observations WHERE source = 'snapshot'
)
SELECT CASE
         WHEN price IS NOT NULL AND prev_price > 0 AND price / prev_price < 0.5 THEN 'repricing'
         WHEN liquidity = 0 THEN 'exact_zero'
         WHEN liquidity / prev_liq < 0.01 THEN 'collapse_le_1pct'
         WHEN liquidity / prev_liq < 0.25 THEN 'severe'
         ELSE 'moderate'
       END AS mechanism,
       count(*) AS events, count(DISTINCT pool) AS pools
FROM s
WHERE prev_liq > 0 AND liquidity IS NOT NULL AND liquidity < 0.5 * prev_liq
GROUP BY mechanism ORDER BY events DESC;
```


## 4. Archive-span eligibility for longer horizons

Three different things are routinely conflated; they are separated here.

| Question | Answer (2026-12-04T15:47Z) |
|---|---|
| **Configured** support | `horizons_resolvable = {1h: true, 6h: true, 24h: true, 72h: true}`; authorized retention 720 h; entitlement expires `2027-01-01T00:00:00Z` |
| **Available** evidence | Archive spans `2026-12-01T20:00Z → 2026-12-04T14:30Z` = **66.5 h**, 20,919 rows, 178 chunks, 3.29 MB, `unarchived_rows 0`, digest verification 50/50 OK |
| **Genuinely matured** outcomes | **0 at 24 h and 0 at 72 h** — no round has ever been registered at either horizon (every round to date is 1 h) |

The requirement is horizon + 1 h feature lookback + 1 h settlement margin ⇒ 26 h for a
24 h horizon and 74 h for 72 h. Therefore:

* **24 h horizons are eligible now** (66.5 h ≥ 26 h) and could be registered on the next
  tick without any retention change.
* **72 h horizons become eligible at ≈ `2026-12-04T22:00Z`** (74 h after the archive's
  first slot), with the first genuine 72 h resolutions around 2026-12-07T22:00Z. Until
  then the *configuration* says "supported" while the *evidence* does not exist; the
  edition states the configured window and claims no matured 72 h outcome.
* Nothing in the archive is backfilled or synthetic: the span begins at the first
  observation the archive actually captured.

## 5. Residual risks

1. **A future reader change could start E2 without a marker.** The stored `quote_raw`
   (on-chain integer) plus `quote_decimals` make the *stored* scale self-describing, so
   a new discontinuity can only come from the collection code. Recommended, not
   implemented here: persist a `reader_version` on `indep_snapshots` and extend the
   epoch guard to compare it.
2. **Zero-reserve ambiguity.** Resolving it needs an independent on-chain vault read for
   the affected pools — a capability this assignment deliberately did not add.
3. **The licensed lane has no epoch, but does have a cache/history distinction**: the
   24 h working store and the 720 h archive are different windows over the same units,
   so they may be compared, but only within their spans.

## 6. What this changes for downstream analysis

* Any per-pool native-reserve ratio must be computed from rows on the same side of
  `2026-12-02T03:15:00Z`, or from `quote_raw` with an equal `quote_decimals`. The
  resolver now enforces this; an analyst must apply the same rule by hand.
* A "liquidity crash" headline must first be decomposed by mechanism (§3). Without that
  step, 14 of 47 one-hour halvings in the studied window are token repricing and would be
  misattributed to withdrawals.
* Coverage gaps are a *censoring* problem, not an outcome: 67.5 % of swap outcomes are
  censored, so any accuracy or skill statement on the swap target is premature.

