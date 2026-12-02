# Licensing activation — implementation, projections and integration plan

Phase 3.6 · branch `feat/licensing-activation` · prepared independently of the
interrupted Phase 4 adversarial audit.

**Status: implemented, tested, *not deployed*.** Every gate ships closed. No
production Worker was modified, no migration was applied to a live database, no
bucket was created, nothing was merged, and no licensed edition was published.

---

## 1. Scope

| Assignment § | Delivered in |
|---|---|
| 2 Licensing determination | `DATA_GOVERNANCE.md` §0, `observatory/licensing.py`, `worker/src/licensing.ts` |
| 3 Historical storage activation | `observatory/archive.py`, `worker/src/archive.ts`, `worker/migrations/0002_licensed_archive.sql` |
| 4 Entitlement expiration & deletion | `observatory/licensing.py`, `observatory/deletion.py`, `POST /licensing` |
| 5 Statistical research activation | `observatory/research.py` |
| 6 Expanded forecast horizons | `observatory/forecast.py`, `observatory/competition.py`, `licensing.check_horizons_supported` |
| 7 Population expansion | §6 below (evaluated, not activated) |
| 8 Public observatory | `observatory/publish.py` (`licensed_research` panel), `web/public/js/app.js` |
| 9 The Daily Reckoning | `observatory/daily_reckoning.py`, `publish.build_licensed_edition` |
| 10 Preserved gates | `PRESERVED_RESTRICTIONS` in both licensing modules |
| 11 Tests | `tests/test_licensing.py`, `worker/tests/licensing.test.ts` |
| 12 Integration plan | §9 below |

Out of scope by instruction: no new licensing investigation, no CoinGecko contact,
no change to live sampling, no credit-ceiling increase, no production deployment,
no destructive deletion.

## 2. Determination of record

CoinGecko **support ticket #26850** (2026-12-02) plus the **owner-approved
interpretation** that the complimentary hackathon Analyst entitlement carries
equivalent research rights through 2026-12-31T23:59:59Z. `DATA_GOVERNANCE.md` §0
records the findings, the interpretation and its limits; the code records
`explicit_written_approval_claimed: false` and stamps every dependent artifact with
`coingecko-support-ticket-26850-owner-approved-interpretation`.

## 3. Activation flags (all default closed)

| Flag | Default | Enables |
|---|---|---|
| `DR_ENTITLEMENT_EXPIRES_AT` | `2027-01-01T00:00:00Z` | Exclusive entitlement boundary (earlier *or* later than default) |
| `DR_LICENSING_EPOCH_START` | `2026-12-02T00:00:00Z` | Start of the authorized retention window |
| `DR_ENTITLEMENT_RENEWAL_REFERENCE` | empty | Records a renewal reference (surfaced in `licensing` status) |
| `DR_HISTORICAL_ARCHIVE_ENABLED` | `0` | Local longitudinal archive (`observatory/archive.py`) |
| `DR_R2_ARCHIVE_ENABLED` | `0` | Worker R2 archival (also needs the `ARCHIVE_R2` binding) |
| `DR_LICENSED_RESEARCH_ENABLED` | `0` | Model fitting on licensed observations |
| `DR_LICENSED_PUBLICATION_ENABLED` | `0` | Licensed public research panels + Daily Reckoning editions |
| `DR_ARCHIVE_MIN_AGE_HOURS` / `CHUNK_ROWS` / `MAX_CHUNKS_PER_TICK` | `1` / `2000` / `4` | Bounded archival work per tick |

Every gate is `flag AND entitlement_active`. Expiry therefore closes all of them
regardless of configuration — there is no blanket allow switch.

## 4. Historical storage architecture

Four concerns are now explicitly separated:

| Concern | Store | Retention | Notes |
|---|---|---|---|
| Raw provider response cache | `raw` (D1 / SQLite) | **6h** | Display cache only; **never archived**, minimising licensed surface |
| Normalized historical observations | `.private/archive.sqlite`, R2 `archive/licensed/solana/**` | full authorized window (default **720h**) | Idempotent, watermark-resumable, digest-verified |
| Public display freshness | Publication bundle | refreshed per build/Worker cron | Derived from aggregates only |
| Research artifact retention | `.private/editions/`, publication bucket | preserved after termination | Dated, attributed publications |

Preserved in every archived row: source (`snapshot`/`discovery*`/batch), provider,
`received` timestamp, slot, `schema_version`, and the natural observation identity
`(slot, pool, source)`. Pool identity metadata, checkpoints and gaps are archived
alongside so coverage/censoring stays reconstructible.

**Cloudflare path:** `archiveTick()` runs *before* `pruneD1()` on every 15-minute
tick, selects rows by a durable `received_through` watermark, writes one NDJSON
chunk per call under `archive/licensed/solana/YYYY/MM/DD/`, records
`archive_manifest(partition, rows, bytes, sha256, object_key)`, then advances the
watermark. Objects are write-once: a restart resumes forward and never overwrites an
earlier chunk with a smaller projection. `GET /licensing?verify_archive=1` re-reads
objects and recomputes digests.

**Local path:** `.private/archive.sqlite` with the same semantics (`flush`,
`verify`, `stats`, `prune`, `purge`).

### 4.1 R2 provisioning (not executed)

```bash
cd ~/dead-reckoning/worker
npx wrangler r2 bucket create dead-reckoning-licensed-archive
# then uncomment the ARCHIVE_R2 binding in worker/wrangler.jsonc and set
# DR_R2_ARCHIVE_ENABLED=1 (plus DR_HISTORICAL_ARCHIVE_ENABLED=1 for local parity)
npx wrangler r2 bucket lifecycle add dead-reckoning-licensed-archive \
  --prefix archive/licensed/ --expire-days 32
```

Do **not** enable object versioning or cross-region replication on this bucket: it
would create deletion-resistant copies of licensed data.

## 5. Entitlement expiration, renewal and deletion

- **Automatic suspension.** At the boundary, `licensing.is_entitlement_active()` is
  false, so the Worker returns `reason: "entitlement_expired"` before any provider
  call (tested: zero fetches), and local `tick` stops collecting. The existing
  one-time working-cache purge still runs; the 32-day ledger and lease survive.
- **Renewal.** Set `DR_ENTITLEMENT_EXPIRES_AT` to the newly granted boundary and
  record `DR_ENTITLEMENT_RENEWAL_REFERENCE`. Nothing else changes.
- **Inventory.** `python3 -m observatory licensing` and `GET /licensing` list every
  licensed location with row counts, the archive watermark and the retention
  horizon.
- **Dry run.** `python3 -m observatory delete-licensed` (no `--confirm-…`) and
  `GET /licensing` return counts per store plus the exact Cloudflare steps.
- **Deletion.** `python3 -m observatory delete-licensed --confirm-delete-observations`
  (phrase `DELETE-LICENSED-DATA`) or
  `POST /licensing` with `X-Confirm-Delete: DELETE-LICENSED-DATA`; a wrong or missing
  phrase deletes nothing (tested).
- **Preserved vs. unresolved.** Qualifying dated publications, independent Solana
  evidence, methodology/code and the operational ledger are preserved.
  Artifacts whose post-termination rights remain unresolved are reported under
  `retention_unresolved` and never auto-deleted.
- **Backup and recovery limits.** D1 Time Travel keeps 30 days of recoverable
  snapshots; deleting rows does **not** clear them — the database must be deleted.
  R2 versioning is intentionally off. Local `.private/` is excluded from Time
  Machine; third-party backup tools must be audited separately.

## 6. CoinGecko population expansion (evaluated, not activated)

The panel remains capped at the existing **100 pools** and the ceilings are
unchanged (`DR_DAILY_CREDITS=1200`, `DR_MONTHLY_CREDITS=30000`,
`DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100`). Expected consumption for the
full target, using the existing `observatory/sampling.py:capacity_scenarios`
derivation:

| Panel | Batches/slot | Discovery + lottery + headroom | Snapshot credits/day | **Daily total** | **31-day total** | Daily cap use |
|---|---|---|---|---|---|---|
| 40 pools (today) | 2 | 126 | 192 | **318** | 9,858 | 26.5% |
| 100 pools (target) | 5 | 126 | 480 | **606** | 18,786 | 50.5% |

Worst case is bounded by the hard ceilings themselves: **1,200/day** and
**30,000/rolling 31 days**; a fully saturated panel at 5 batches cannot exceed
606/day, so the 100-pool target leaves ≈49% daily headroom for retries, discovery
lotteries and `/key` reconciliation. Pool expansion therefore requires **no**
ceiling change; it is a configuration decision deferred to integration (§9 step 6).
Deterministic 4-hour cohort lotteries, 15-minute windows, discovery-bias reporting,
incomplete-frame credit accounting and fair observation coverage are untouched.

### 6.1 Storage and cost projection

| Growth driver | Per day | Per 31 days |
|---|---|---|
| Archived observations (100 pools × 96 slots) | 9,600 | 297,600 |
| Checkpoints (discovery + 5 batches × 96) | 576 | 17,856 |
| Pools / gaps (frame turnover) | ≈120 | ≈3,720 |
| **Total archived rows** | **≈10,300** | **≈319,000** |
| Local SQLite (≈150 B/row) | ≈1.5 MB | **≈48 MB** |
| R2 NDJSON, uncompressed (≈130 B/row) | ≈1.3 MB | **≈41 MB** |

R2 free tier is 10 GB-month and Class A writes are 1M/month: 96 ticks × 31 days
≈ 2,976 chunk writes/month — two orders of magnitude under the free tier. Expected
incremental cost: **$0.00**; if the free tier were ever exceeded, storage would cost
≈`$0.015/GB-month` (≈$0.001/month at this scale). Egress stays $0 because the public
Worker reads only the publication bucket.


## 7. Statistical research activation

`observatory/research.py:run_licensed_research()` wires the **existing** components
onto authorized observations — nothing was reimplemented:

| Component | Reused as |
|---|---|
| Logistic regression / EWMA trend / survival hazard | `models.LogisticRegressionModel`, `models.EwmaTrendModel`, `models.SurvivalHazardForecaster` |
| Stratified & unconditional base rates | `models.StratifiedBaseRateBaseline`, `models.UnconditionalBaseRateBaseline` |
| Lifecycle classification | `features.build_point_in_time_features` → `lifecycle.classify_pool_trajectory` |
| Survival estimators / cohort transitions | `analytics.ecology_report`, `_build_first_event_subjects`, `kaplan_meier`, `transition_matrix` |
| Research distillation | `distill.PopulationEcologyDistiller`, `ResearchArtifact` |
| Scoring / uncertainty | `evaluation.evaluate_model_rows` (Brier, clipped log loss, Murphy decomposition, cluster bootstrap CI) |

Safeguards enforced by construction and asserted in `tests/test_licensing.py`:

- **No look-ahead / no future leakage** — features are built from rows with
  `received <= origin − 120s`; labels resolve strictly forward from the origin slot.
- **Temporal separation with embargo** — `temporal_split()` sorts by origin, cuts by
  time, and requires `train_origin + horizon + settlement margin <= eval_origin`
  (asserted; a violation raises).
- **Censored ≠ negative** — `resolve_challenge` outcomes are used only when `0/1`;
  censored and ineligible challenges are counted, never imputed.
- **Correlated observations** — every row carries its base-mint `cluster_id`, and
  CIs resample whole clusters.
- **Minimum samples / abstention** — `min_train`/`min_eval`/`min_sample_size`
  guards; models abstain instead of guessing; `unstable` is surfaced.
- **No retrospective manipulation** — historical rows, resolutions and
  leaderboards are never rewritten; the pipeline only *adds* new evaluations.
- **Separate populations** — licensed results carry
  `provenance.mixed_source: false` and `independent_rows: 0`; licensed and
  independent evaluations are never pooled.

## 8. Expanded horizons

`retention_resolvability()` is unchanged, but its *default* now resolves from
`licensing.authorized_retention_hours()` (24h when the archive gate is closed):

| Horizon | Required hours (horizon + lookback + settlement) | 24h working cache | Authorized window (720h) |
|---|---|---|---|
| 1h | 3h | ✅ | ✅ |
| 6h | 8h | ✅ | ✅ |
| 24h | 26h | ❌ | ✅ |
| 72h | 74h | ❌ | ✅ |

Scientific eligibility was **not** relaxed: `register_round()` still refuses a
licensed round whose horizon the active retention cannot resolve, and a horizon with
too few resolved outcomes is reported as `insufficient_samples` rather than
fabricated. Explicit `retention_hours=24` call sites behave exactly as before, so
existing evaluation histories remain comparable.

## 9. Public observatory and The Daily Reckoning

- `generate_live_public_bundle(..., licensed_research=...)` attaches the new
  `licensed_research` panel (population, lifecycle distribution, distress incidence,
  dormancy/revival, DEX concentration, turnover, held-out forecast evaluation, data
  quality, attribution, limitations) and upgrades `observatory.lifecycle_distribution`,
  `lifecycle_atlas` and `daily_reckoning`, **only** while
  `DR_LICENSED_PUBLICATION_ENABLED=1` and the entitlement is live. With the gate
  closed, output is byte-for-byte the previous behaviour and the panels stay
  `licensing_restricted`.
- `validate_public_artifact()` and `web/src/publication.ts` are unchanged, so the
  fail-closed boundary still rejects restricted classes without a grant reference,
  forbidden keys, and any base58 entity identifier inside a restricted panel.
- The public Worker still has **no** D1 bindings, no CoinGecko credentials, no AI
  credentials and no archive access; it reads only the publication bucket.
- `publish.build_licensed_edition()` produces the dated edition (≤12 attributed
  figures, methodology, limitations, attribution) and persists Markdown + JSON under
  `.private/editions/`. Automated refresh: `python3 -m observatory.publish
  --fetch-live --licensed-research --out <publication dir>` writes the bundles and
  uploads them to the publication bucket, so no laptop or manual Worker deploy is
  required. **Nothing was published during this assignment.**
- Where the refresh runs: on a host with access to the licensed store (the same
  private boundary as ingestion) or, after integration, inside the ingestion Worker
  cron. A GitHub-hosted schedule was deliberately **not** added: it would require
  exporting licensed rows to third-party CI infrastructure, which is both a
  licensing and a security regression.

## 10. Preserved gates (unchanged)

`PRESERVED_RESTRICTIONS` is identical in Python and TypeScript and is covered by
tests: raw redistribution prohibited · LLM training prohibited · external AI
transfer separately gated (no code path supplies it) · permanent onchain
commitment of licensed data separately gated · live AI inference spend disabled ·
mainnet expenditure prohibited. Independent Solana evidence, forecasting and Devnet
attestations continue under their existing permissions untouched
(`forecast-worker` config asserts `DR_ALLOW_LICENSED_FORECASTING="0"` and
`DR_AI_BUDGET_USD_DAY="0"`).

---

## 11. Production integration and deployment plan

Do **not** execute before reconciliation with the completed Codex audit.

### 11.1 Reconciliation with the Phase 4 audit

The audit modified (uncommitted working tree of `~/dead-reckoning`):
`forecast-worker/src/{attestation,forecast_engine,index,monitor,publication,pumpswap,rpc}.ts`,
`forecast-worker/tests/*`,
`observatory/{analytics,attestation,competition,evaluation,features,models,publish}.py`,
`ops/{solana_memo.mjs,verify_devnet_attestation.py}`, `web/src/*`, `web/public/js/*`,
`web/wrangler.jsonc`, `worker/*`, plus new files `SCIENTIFIC_VALIDATION.md`,
`SECURITY_REVIEW.md`, `forecast-worker/migrations/0004_independent_evidence.sql`,
`ops/audit_forecast_archive.py`, `tests/test_phase4.py`.

**Expected file-level conflicts (highest risk first):**

| File | This branch | Audit | Resolution |
|---|---|---|---|
| `observatory/publish.py` | licensed panel builder + `licensed_research` kwarg | likely boundary/scoring hardening | Keep audit validation logic; re-apply `_activate_licensed_research`, `_licensed_research_panels`, `build_licensed_edition`, `licensed_research=` |
| `observatory/competition.py` | `retention_hours: int \| None` default | possible resolution hardening | Take audit's resolution body; keep the `None → authorized_retention_hours()` default |
| `observatory/forecast.py` | retention default + metadata notes | likely tolerance/settlement changes | Keep audit's rules; keep `retention_hours=None` resolution |
| `observatory/models.py` | none | possible governance edits | Audit wins if `check_*_governance` changed; `licensing.training_authorization()` must stay the only grant source |
| `worker/src/index.ts` | archive hook + `/licensing` | edits to same file | Merge cron order: entitlement → archive → prune → collect |
| `worker/src/db.ts` | `expirePromotionD1(db, now, expiry=EXPIRY)` | edits | Signature is backwards compatible; prefer audit's body |
| `web/public/js/app.js` | `renderLicensedResearch()` | UI edits | Append-only; keep both |
| `tests/test_licensing.py`, `worker/tests/licensing.test.ts` | new | new `tests/test_phase4.py` | No conflict; both suites must pass |


### 11.2 Ordered deployment steps

1. **Merge freeze** — reconcile branches on a clean worktree; run every suite
   (§12) until green.
2. **Database migration** — `cd worker && npx wrangler d1 execute
   dead-reckoning-ingest --remote --file migrations/0002_licensed_archive.sql`.
   Additive only (three tables + one index); no data rewrite, safe while ingestion
   runs.
3. **R2 bucket** — `npx wrangler r2 bucket create dead-reckoning-licensed-archive`,
   then uncomment the `ARCHIVE_R2` binding in `worker/wrangler.jsonc`.
4. **Worker config** — deploy with `DR_R2_ARCHIVE_ENABLED=1` and
   `DR_HISTORICAL_ARCHIVE_ENABLED=1` **only**; keep
   `DR_LICENSED_RESEARCH_ENABLED=0` and `DR_LICENSED_PUBLICATION_ENABLED=0` on the
   first deploy. No secret changes (`COINGECKO_API_KEY`, `DR_STATUS_TOKEN`,
   `SOLANA_RPC_URL` untouched).
5. **Validate retention** — after ≥2 ticks `GET /licensing` must show non-zero
   `inventory.archive.rows`, an advancing `watermark`, and
   `GET /licensing?verify_archive=1` → `ok: true`; cross-check D1 counts.
6. **Cost/coverage validation** — confirm `credits_and_capacity` still projects
   ≤606 credits/day; only then consider raising `DR_STRATUM_QUOTA` toward the
   100-pool target (separate, reversible change).
7. **Research activation** — `python3 -m observatory archive` then
   `python3 -m observatory research`; review `dataset`/`split`/`evaluation` for
   minimum-sample and embargo compliance.
8. **Publication activation** — set `DR_LICENSED_PUBLICATION_ENABLED=1` on the
   pipeline host **after** owner review of `publish --licensed-research` output, then
   upload the bundle to `dead-reckoning-publication`. The web Worker needs no
   redeploy.
9. **Post-activation monitoring** — one week of daily `verify_archive`, `/licensing`
   snapshots and edition review; confirm no raw payload or entity identifier ever
   appears in `live-bundle.json`.

### 11.3 Rollback (no data loss, no collection interruption)

1. Set `DR_LICENSED_PUBLICATION_ENABLED=0` / `DR_LICENSED_RESEARCH_ENABLED=0` — the
   public bundle reverts to `licensing_restricted` panels on the next refresh with no
   redeploy.
2. Set `DR_R2_ARCHIVE_ENABLED=0` / `DR_HISTORICAL_ARCHIVE_ENABLED=0` — archival
   stops; D1 ingestion and pruning are unaffected.
3. Leave the new tables and bucket in place: they are inert and additive. Removing
   them is a *licensing* action (§5), not a rollback action.
4. Full revert: `git revert` the merge commit and redeploy; no migration rollback is
   required because nothing pre-existing was altered.

**Production resources that must change at integration:** one new R2 bucket, one
additive D1 migration on `dead-reckoning-ingest`, four new Worker variables, and
(only if the 100-pool target is approved) one sampling variable. No new secrets, no
paid plan, no credit-ceiling change, no mainnet spend.

---

## 12. Validation commands

```bash
uv run --locked pytest -v                                        # 73 tests
uvx ruff check . && uvx ruff format --check .
(cd worker && npm ci && npm run typecheck && npm test)           # 25 tests
(cd forecast-worker && npm ci && npm run typecheck && npm test)  # 17 tests
(cd web && npm ci && npm run typecheck && npm test)              #  4 tests
python3 ops/scan.py --history                                    # secret/private-data scan
```

## 13. Known limitations

- The Worker archive watermarks on `received`; a row written with an older
  `received` after the watermark advanced would be skipped. Ingest always stamps
  `received = now`, so this is theoretical rather than observed.
- Worker archival covers normalized observations only (raw payloads stay a 6h
  display cache by design). Pool/checkpoint/gap archiving is local-only today.
- With a 100-pool panel the 72h horizon needs several days of archive before it
  reaches `min_eval`; until then it is reported as `insufficient_samples`.
- The public panel exposes aggregate forecast evaluation only; per-challenge
  licensed receipts are deliberately not published (they would describe individual
  pools).
- Deletion is implemented and tested against fixtures only. Production deletion
  remains an explicit operator action and was **not** executed.


