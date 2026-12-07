# Dead Reckoning — December 7, 2026 Engineering Stabilization Report

**Report date:** 2026-12-07T19:10 UTC  
**Baseline checkpoint:** `6c4ce6f` ([DECEMBER_7_RESEARCH_BRIEF.md](DECEMBER_7_RESEARCH_BRIEF.md))  
**Scope:** Three targeted publication-integrity and operational-reliability corrections (Phases 1–3), pre-deployment validation and production deployment (Phase 4), and documentation/R2 retention audit (Phase 5). Zero modifications to the live scientific experiment.  
**Deployment / validation blockers:** **None**  
**Conclusion:** **`CONTINUE OBSERVING`** — Freeze experimental development through the December 15, 2026 (`23:59 UTC`) hackathon submission; restrict any further changes strictly to demonstrated operational, security, compliance, or publication-integrity defects.

---

## 1. Executive Summary & Before/After Measurements

Following the `INTERVENE` recommendation in [DECEMBER_7_RESEARCH_BRIEF.md](DECEMBER_7_RESEARCH_BRIEF.md) (`6c4ce6f`), three bounded engineering fixes were implemented, offline-tested, committed as independent checkpoints, deployed to all three production Cloudflare Workers (`dead-reckoning-forecast`, `dead-reckoning-ingest`, `dead-reckoning-web`) cleanly between cron windows (`18:52:48Z–18:53:14Z`), and verified live on the subsequent natural `18:57Z` and `19:00Z` scheduled ticks with zero interruption to active collection, attestation, or pending `24h`/`72h` settlements.

| Stabilization Area | Before (`6c4ce6f`, `2026-12-07T18:10Z`) | After (Deployed & Live-Verified `2026-12-07T19:03Z`) | Measured Delta |
| --- | --- | --- | --- |
| **Phase 1 — Public AI model counters** (`panels.ai_competition.models`) | All 5 models hardcoded to `predictions: 0, abstentions: 0`; contradicted aggregate `forecasts_issued: 8,740`, `abstentions: 460` | Exact authoritative reconciliation from `forecast_records` + `ai_inference`: `sum(predictions) = 9,120 == forecasts_issued`, `sum(abstentions) = 480 == abstentions`, explicit `slot`, `invalid_outputs`, `pending`, nullable unavailable store | **100% aggregate-to-model reconciliation** (`9,120 / 480` across `48` rounds, `1,920` cases) |
| **Phase 2 — Coverage D1 round-trips (796-sig burst fixture)** | `1,587` sequential D1 queries (`10.9 ms` local SQLite) | `12` D1 round-trips (`10` single + `2` `db.batch()`, `6.7 ms` local SQLite) | **-99.24% D1 round-trips** (132× fewer) |
| **Phase 2 — Coverage D1 round-trips (2,566-sig burst fixture)** | `5,127` sequential D1 queries (`39.6 ms` local SQLite) | `12` D1 round-trips (`10` single + `2` `db.batch()`, `1.8 ms` local SQLite) | **-99.77% D1 round-trips** (427× fewer) |
| **Phase 2 — 4-pool mixed tick (1,000-sig burst + 3 quiet pools)** | `>2,030` sequential D1 queries; burst pool monopolized tick | `37` D1 round-trips total; all 3 quiet pools completed in the same tick | **-98.2% round-trips**; pool fairness restored |
| **Phase 2 — Live `forecast-worker` cron duration** | `18:00Z`: `74.7 s`; `18:15Z`: `81.0 s`; `18:30Z`: `214.6 s` | `19:00Z` post-deploy tick: **`57.0 s`** from slot start (`8.4 s` after collection completed) | **-73.4% vs `18:30Z` spike**; well under Worker budget |
| **Phase 2 — Live 24h `txcov/v1` binary resolution** | `94.5%` (`329/348`) | `95.01%` (`343/361`: `327` neg, `16` pos, `18` censored; `0` planned, `0` failed, `4` partial) | Completeness criteria unchanged; steady resolution |
| **Phase 3 — Editorial revision & social card semantics** | Every hourly refresh set `(corrected)` in HTML alt text and `CORRECTED` badge on cards (`card_version > 1`); `2026-12-06` reached `v24`, `2026-12-07` reached `v19` | Distinct `initial` / `intraday_refresh` / `correction` kinds; substantive signature gating; all 5 live editions (`2026-12-03`–`2026-12-07`) show `corrected: false`, `has_(corrected): false`; historical cards (`v1`, `v19`, `v24`) remain HTTP 200 | **Zero false `(corrected)` labels**; immutable history intact |

---

## 2. Exact Files Changed & Commit SHAs

All stabilization code landed in three independent phase checkpoints ahead of `6c4ce6f`, followed by the Phase 5 documentation checkpoint:

| Phase | Commit SHA | Summary | Files Changed (`+ins / -del`) |
| --- | --- | --- | --- |
| **Phase 1** | `6a3aa59` | Reconcile per-model AI predictions, abstentions, invalid outputs, and pending counts in public artifact | `forecast-worker/src/index.ts` (`+201/-22`), `forecast-worker/src/publication.ts` (`+5/-2`), `forecast-worker/tests/ai_publication_counters.test.ts` (`+390`, new) |
| **Phase 2** | `8cbc7c3` | Batch and bound D1 signature lookups/writes in transaction coverage (`IN` chunk `80`, `db.batch()` chunk `50`, deferred persist cap `100`) | `forecast-worker/src/coverage.ts` (`+324/-143`), `forecast-worker/tests/coverage_reliability.test.ts` (`+466`, new) |
| **Phase 3** | `6ebf127` | Separate `initial`, `intraday_refresh`, and explicit `correction` semantics for editions and social cards | `worker/src/research.ts` (`+80/-11`), `worker/tests/licensing.test.ts` (`+98`), `web/src/edition-source.ts` (`+4/-1`), `web/src/editions.ts` (`+65/-19`), `web/src/edition-publication.ts` (`+2`), `web/src/index.ts` (`+4/-2`), `web/tests/edition_publication.test.ts` (`+114/-8`) |
| **Phase 5** | *(this commit)* | Update stale `README.md` deployment/test status and publish December 7 stabilization report | `README.md`, `DECEMBER_7_STABILIZATION_REPORT.md` |

**Total code + test delta (`6c4ce6f..6ebf127`):** `12 files changed, 1,753 insertions(+), 208 deletions(-)`.

### Key Behavioral Guarantees by Phase

- **Phase 1 (`6a3aa59`):**
  - Exported `buildAiModelSummaries()` and `readAiCompetitionPublicationStats()` in `forecast-worker/src/index.ts`.
  - Explicitly maps `ai:<slot>` identifiers to canonical `AI_ROSTER` `model_id` values using `COUNT(DISTINCT ...)` over `forecast_records` (`round_id LIKE 'ai-%'`, `tier = 'ai_competitor'`), preventing retries or duplicate submissions from inflating counts.
  - Derives aggregate `forecasts_issued` and `abstentions` from the exact same model-level summary rows so totals are structurally invariant.
  - Distinguishes unavailable record stores (`predictions: null, abstentions: null, pending: null`) and unavailable latency (`mean_latency_ms: null`) from measured zero, and emits additive optional fields (`slot`, `invalid_outputs`, `pending`) preserving backward compatibility with `PublicationSnapshot`.
- **Phase 2 (`8cbc7c3`):**
  - Added `COVERAGE_D1_IN_CHUNK = 80` (safely below Cloudflare D1's 100-parameter limit), `COVERAGE_D1_BATCH_CHUNK = 50`, and `COVERAGE_MAX_DEFERRED_PERSIST_PER_WINDOW_PER_TICK = 100`.
  - Replaced per-signature sequential `SELECT`/`INSERT` loops with deduplicated chunked `IN` lookups (`lookupSignatureClassifications()`) and chunked `db.batch()` writes (`flushD1Batches()`).
  - Bounded Phase A (`deferred`/`error` backlog drain) with `LIMIT retryLimit` (`min(windowTxBudget, txsBudget)`) while retaining the end-of-window aggregate unresolved-signature check so completeness invariants remain exact.
  - Preserved strict `txcov/v1` semantics: `cursor_before` never advances past unpersisted or batch-failed signatures, and truncated or batch-failed intervals are never marked `complete`.
  - Batched `enqueueEligibleCoverageWindows()` via `db.batch()` and bounded `shortCircuitWitnessedWindows()` to active windows (`max_settlement_utc IS NULL OR max_settlement_utc >= ?2`).
- **Phase 3 (`6ebf127`):**
  - Added `EditionRevisionKind = "initial" | "intraday_refresh" | "correction"` in `worker/src/research.ts`, `editionScopedCorrections()` to prevent global historical errata from contaminating unrelated dated editions, and `substantiveEditionSignature()` (over `title`, `summary`, `findings[0]`, and `edition_corrections`) so non-substantive hourly bookkeeping ticks do not churn revisions.
  - Updated `web/src/editions.ts` (`hasExplicitCorrection()`, substantive `contentHash()`, monotonic `published_at_utc` and `corrected` preservation) and `web/src/index.ts` (`routeMeta()`) so the `CORRECTED` social card badge and `(corrected)` HTML alt text appear **only** when an explicit correction is recorded for that edition.
  - Preserved all historical rendered card versions immutably in KV (`EDITIONS`).

---

## 3. Cloudflare Deployment Identifiers

All three Workers were deployed on **2026-12-07** during the quiet window between the `18:45Z` and `19:00Z` scheduled ticks (`18:52:48Z–18:53:14Z`). Zero D1 schema migrations were required, and all production secrets were verified intact immediately after each deploy.

| Worker | Deploy Timestamp (UTC) | Pre-Deploy Rollback Version ID | Deployed Version ID | Secrets / Bindings Verified |
| --- | --- | --- | --- | --- |
| `dead-reckoning-forecast` | `2026-12-07T18:52:48Z` | `ce891526-e31d-422f-aae4-4edfb837c8ac` | `c3abdcfa-fe3c-4b93-b81d-1b631714a8c1` | All 4 secrets preserved (`DR_DEVNET_SIGNER`, `DR_FORECAST_TOKEN`, `OPENROUTER_API_KEY`, `SOLANA_RPC_URL`); zero CoinGecko bindings |
| `dead-reckoning-ingest` | `2026-12-07T18:53:02Z` | `863d9063-13c5-4b09-8b52-b695bcdc370f` | `903049b4-5186-419f-b3f9-7cf5c45be325` | All 2 secrets preserved (`COINGECKO_API_KEY`, `DR_STATUS_TOKEN`) |
| `dead-reckoning-web` | `2026-12-07T18:53:14Z` | `af5a8b01-6365-4730-962b-3ce6248677a8` | `46b39e9b-487f-43ff-9a1b-5f84fc85c3a5` | Zero secrets, zero D1/R2 bindings; KV `EDITIONS` preserved |

---

## 4. Pre-Deployment Regression Test & Security Scan Results

All automated checks ran 100% offline with zero paid inference before deployment:

| Suite / Gate | Command | Result |
| --- | --- | --- |
| Python Observatory unit & parity tests | `uv run --locked pytest -q` | **79 passed**, 0 failed |
| Python linter | `uvx --offline ruff check .` | **All checks passed** |
| Ingest Worker (`worker/`) | `npm run typecheck && npm test` | `tsc --noEmit` clean; **38 passed**, 0 failed (+1 Phase 3 editorial test) |
| Forecast Worker (`forecast-worker/`) | `npm run typecheck && npm test` | `tsc --noEmit` clean; **71 passed**, 0 failed (+3 Phase 1 counter tests, +5 Phase 2 coverage reliability tests) |
| Public Web Worker (`web/`) | `npm run typecheck && npm test` | `tsc --noEmit` clean; **32 passed**, 0 failed (updated + expanded Phase 3 card/reconcile tests) |
| Worker production dry-run builds | `npx wrangler deploy --dry-run` (all 3 Workers) | **3/3 clean** |
| Repository history & secret/compliance scan | `python3 ops/scan.py --history` | **636 indexed/historical file versions checked, 0 findings** |
| **Combined offline test total** | — | **220 passed, 0 failed** |

### New Deterministic Regression Coverage Added

- **`forecast-worker/tests/ai_publication_counters.test.ts` (3 tests):** Empty database (`0` counts, `null` latency, all 5 roster models), unavailable `forecast_records` store (`null` distinguished from measured `0`), and populated/partial/invalid-output/HTTP-error/abstention reconciliation + `validatePublicArtifact()` fail-closed privacy validation (confirming zero private evidence or licensed data enters the public bundle).
- **`forecast-worker/tests/coverage_reliability.test.ts` (5 tests):** Chunked `IN` parameter ceiling (`<= 81 <= 100`), deterministic `796`-signature and `2,566`-signature persisted error bursts with legacy sequential query-count comparison, fresh `2,566`-signature burst truncation + cursor preservation + deadline censoring, 4-pool fairness under burst pressure, and partial `db.batch()` failure + clean retry recovery.
- **`worker/tests/licensing.test.ts` (+1 test) & `web/tests/edition_publication.test.ts` (expanded):** Initial publication, repeated identical refreshes (zero new revisions/cards), substantive intraday refreshes (new card without `CORRECTED` badge or `(corrected)` alt text), explicit edition-scoped corrections (stamps `CORRECTED` without contaminating unrelated dates), and immutable retrieval of historical `v1`/`v2`/`v3` cards.

---

## 5. Post-Deployment Production Verification

Live production was verified following the natural `2026-12-07T18:57Z` web reconcile and `2026-12-07T19:00Z` ingest/forecast scheduled ticks (measured `19:02:45Z–19:08:00Z`):

### 5.1 Public AI Competition Counters (`/api/snapshot` & `live-bundle.json`)

- **Published artifact:** `independent-public-2026-12-07T19` (`generated_at_utc: 2026-12-07T19:00:48.617Z`, `28,480 B`, `sha256: 7fc4bc211c28ee829274b7397df9183b79719610c7626fb629966b2763d91b8f`).
- **Aggregate totals:** `rounds = 48`, `cases = 1,920`, `forecasts_issued = 9,120`, `abstentions = 480`, `commitments = 48`, `verified = 44`.
- **Per-model reconciliation (`sum(predictions) = 9,120`, `sum(abstentions) = 480`):**

| Slot | Model ID | Requests | OK | Failed | Invalid Outputs | Predictions | Abstentions | Pending | Mean Latency (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `claude-haiku` | `anthropic/claude-haiku-5.5` | 48 | 47 | 1 | 1 | 1,841 | 79 | 0 | 3,029 |
| `deepseek-flash` | `deepseek/deepseek-v4.1-flash` | 48 | 41 | 7 | 6 | 1,640 | 280 | 0 | 2,971 |
| `gemini-flash` | `google/gemini-3.5-flash-lite` | 48 | 48 | 0 | 0 | 1,920 | 0 | 0 | 2,864 |
| `openai-mini` | `openai/gpt-5.4-mini` | 48 | 48 | 0 | 0 | 1,920 | 0 | 0 | 3,028 |
| `glm-flash` | `z-ai/glm-5.3-flash` | 48 | 45 | 3 | 3 | 1,799 | 121 | 0 | 2,974 |
| **Total** | **5 competitors** | **240** | **229** | **11** | **10** | **9,120** | **480** | **0** | — |

*(Note: `deepseek-flash` has 7 failed requests = 6 invalid JSON/schema outputs + 1 HTTP/transport error; `claude-haiku` has 1 invalid output plus 39 partial-case abstentions on a 40-case round; `glm-flash` has 3 invalid outputs plus 1 single-case abstention; all figures reconcile exactly to `forecast_records`.)*

### 5.2 Collection, Coverage Queue, Attestations & Multi-Horizon Continuity (`19:00Z`)

- **Independent PumpSwap collection (`dead-reckoning-forecast`):** `last_independent_snapshot = 2026-12-07T19:00:50.720Z`, `stale = false`, `96/96` windows in 24h, `0` missing windows, `0` failed in 6h, `0` overdue challenges, `alerts = []`, `coverage_ratio = 1.0`, `lag_s = 48.6 s`.
- **Cron processing duration:** Round `indep-1796670000-1h` was created at `19:00:57Z` — **`57.0 s` after slot start (`8.4 s` after collection finished)**, compared against `74.7 s` (`18:00Z`), `81.0 s` (`18:15Z`), and `214.6 s` (`18:30Z`) prior to deployment.
- **Transaction coverage (`txcov/v1`, 24h):** `binary_resolution_rate = 0.9501` (`95.01%`; `343` binary resolved: `327` negative, `16` positive, `18` censored; `windows_planned = 0`, `windows_failed = 0`, `windows_partial = 4`).
- **Solana Devnet attestations:** `indep-1796670000-1h` committed and verified on Devnet at slot `530560601` (`block_time = 1796670058`, `verified = 1`, `reason = "verified"`). Cumulative verified commitments: `44` AI + `152` conventional (`152/152` post-fix = `100%`, **zero new failures**; all `6` non-verified rows remain historical pre-Dec 4 `01:00Z`).
- **All four forecast horizons active and maturing:**
  - `1h` (`v2.0`): `143` rounds, `3,380` challenges, `3,340` resolved (`138` verified).
  - `6h` (`v3.0`): `18` rounds, `540` challenges, `480` resolved (`18` verified).
  - `24h` (`v3.0`): `20` rounds, `600` challenges, `320` resolved (`20` verified — `18:30Z` cohort issued and verified cleanly).
  - `72h` (`v3.0`): `6` rounds, `180` challenges, `0` resolved (`6` verified; first 72h cohort matures `2026-12-08T16:41Z–16:53Z`).
- **RPC budget headroom:** `1,298 / 5,000` daily (`26.0%`), `7,325 / 100,000` monthly (`7.3%`).
- **CoinGecko ingestion (`dead-reckoning-ingest`):** `last_observation = 2026-12-07T19:01:11.728Z`, `stale = false`, `gaps = 0`, `api_errors_24h = []`, `archive_verification`: `ok = true`, `50/50` verified, `0` mismatches, `0` unarchived slots or rows.

### 5.3 Autonomous Publishing, Editions & Social Cards (`18:57Z` & `19:00Z`)

- **Intraday substantive refresh verified:** At `19:00Z`, `2026-12-07.json` updated cleanly (`v1.19`) because the lead aggregate finding genuinely changed (`6` → `5` halvings across 12 paired pools, median `0.6173` → `0.6207`). Fields recorded: `revision_kind = "intraday_refresh"`, **`is_corrected = false`**, `published_at_utc = "2026-12-07T00:00:49.660Z"` preserved, `edition_corrections = []`.
- **Live `/api/editions` (`generated_at_utc: 2026-12-07T19:00:48.617Z`):** All 5 dated editions (`2026-12-03` through `2026-12-07`) show **`corrected: false`**, `revision_kind: "intraday_refresh"`, and preserved original `published_at_utc`. (`2026-12-07` at `revisions = 19, card_version = 20`; `2026-12-06` at `revisions = 24, card_version = 25` following the one-time migration to substantive `contentHash`.)
- **HTML metadata & cards:** `/daily-reckoning/2026-12-06` and `/daily-reckoning/2026-12-07` both report `has_(corrected) = false`. Current social cards (`2026-12-06-v25.png` `171,775 B`, `2026-12-07-v20.png` `171,529 B`) and historical cards (`2026-12-07-v1.png` `171,173 B`, `2026-12-07-v19.png` `172,325 B`, `2026-12-06-v1.png` `159,455 B`, `2026-12-06-v24.png` `172,549 B`) all return HTTP `200` with valid `1200×630` PNG payloads.
- **Syndication consistency:** `/rss.xml` (HTTP `200`, `4,864 B`) and `/sitemap.xml` (HTTP `200`, `1,771 B`) remain valid and consistent with the editions index.

---

## 6. R2 Archive Classifications & Retention Audit

Both production R2 buckets were inspected directly (`wrangler r2 bucket info`) alongside Worker bindings and live `/health` archive verification:

| Bucket | Region / Created | Objects / Size | Bound Worker(s) | Contents & Classification | Public Exposure |
| --- | --- | --- | --- | --- | --- |
| `dead-reckoning-licensed-archive` | ENAM (`2026-12-02T19:57:44Z`) | `597` objects / `8.16 MB` | `dead-reckoning-ingest` **only** | Private licensed longitudinal chunks (`archive/licensed/**`: `476` chunks / `46,890` rows, `0` unarchived, `50/50` verified) + private hourly research previews (`preview/research/**`) | **Strictly private** (no custom domain, `r2.dev` disabled, zero access from `forecast-worker` or `web`) |
| `dead-reckoning-publication` | ENAM (`2026-12-02T00:06:28Z`) | `10` objects / `94 kB` | `dead-reckoning-forecast` (independent bundle) + `dead-reckoning-ingest` (sanitized dated aggregate editions) | Sanitized independent `publication/live-bundle.json` + `publication/manifest.json`; sanitized aggregate `publication/licensed-edition.json`, `publication/licensed-manifest.json`, `publication/editions/{index,2026-12-03..07}.json` | Read-only over HTTPS by `dead-reckoning-web` (which holds zero R2/D1/secret bindings) |

### Boundary Verification & Documented Ambiguities (Without Broadening Retention Rights)

1. **Strict three-way separation confirmed:** Raw/normalized licensed CoinGecko observations remain confined to `dead-reckoning-ingest` D1 (6h raw / 24h normalized TTL) and private `dead-reckoning-licensed-archive` R2; independently sourced PumpSwap evidence, forecasts, and AI prompts remain confined to `dead-reckoning-forecast` (zero CoinGecko bindings/secrets); and `dead-reckoning-publication` contains exclusively sanitized aggregate digests and independent public artifacts validated fail-closed before serving.
2. **D1 Time Travel retention caveat:** Cloudflare D1 retains 30-day automatic Time Travel recovery snapshots on the `dead-reckoning-ingest` database; full post-termination purge therefore requires `wrangler d1 delete` (in addition to R2 bucket purge) rather than row-level `DELETE` alone.
3. **Unresolved derivative-export clause:** The public `/licensing` status payload continues to record `"unpublished licensed derivative exports (owner decision required)"` under `retentionUnresolved`; no new retention right is claimed or broadened here.
4. **Ticket `#26850` interpretation boundary:** CoinGecko longitudinal archival and dated aggregate reporting continue to operate under the recorded owner-approved interpretation of support ticket `#26850` (`explicit_written_approval_claimed: false`, review/expiration horizon `2027-01-01T00:00:00Z`).

---

## 7. Documentation Audit (`README.md`)

`README.md` was inspected for stale release-status statements contradicting the verified live deployment. Three documentation-only corrections were applied without expanding scientific claims:

1. Replaced the stale *"Phase 4 release status: public deployment and predictive-skill claims are on hold"* banner with current December 7 production deployment status (`https://deadreckoning.elasticbanana.com` live with multi-horizon Devnet-attested Proof of Signal and *Daily Reckoning* editions), explicitly retaining that **predictive-skill claims remain strictly withheld**.
2. Updated the `forecast-worker` and `web` rows in the Architecture table to match actual production bindings and limits (`web` has zero R2 bindings and reads published artifacts over HTTPS; `forecast-worker` runs bounded independent-only AI inference under `$1.00/day` / `$10.00` cumulative cap).
3. Updated offline test counts from `80` (`57` pytest + `23` Worker) to the current verified `220` (`79` pytest + `38` ingest + `71` forecast + `32` web).

---

## 8. Experimental Integrity Assessment

Every non-negotiable experimental freeze invariant was audited via `git diff 6c4ce6f..6ebf127 --stat` and live production inspection:

| Freeze Invariant | Status | Verification Evidence |
| --- | --- | --- |
| 20-pool panel & selection | **Preserved** | Zero edits to `pumpswap.ts`, `rpc.ts`, or panel definitions; `coverage_ratio = 1.0` |
| Four forecast horizons (`1h`, `6h`, `24h`, `72h`) | **Preserved** | Zero edits to `forecast_engine.ts` or `wrangler.jsonc` crons; all 4 horizons active at `19:00Z` |
| AI model roster, prompts & inference parameters | **Preserved** | Zero edits to `ai_competition.ts` or prompts; zero test-induced paid inference |
| Evidence packet schemas & `txcov/v1` completeness/censoring rules | **Preserved** | Phase 2 retains identical completeness criteria, cursor invariants, and deadline censoring |
| Attestation protocol & historical records | **Preserved** | Zero edits to `attestation.ts`, zero D1 migrations, zero historical record rewrites; `19:00Z` verified on Devnet |
| Pending `24h` & `72h` settlements (incl. Dec 8 initial `72h` cohort) | **Uninterrupted** | Deployed cleanly between `18:45Z` and `19:00Z`; `18:30Z` `24h` cohort issued/verified; `6` `72h` rounds intact |
| Licensing, retention & provenance isolation | **Preserved** | Zero cross-boundary bindings added; `validatePublicArtifact()` fail-closed verified |
| AI & RPC spending limits | **Preserved** | Daily RPC at `26.0%` (`1,298/5,000`), monthly at `7.3%`; AI caps unchanged |

---

## 9. Remaining Limitations

1. **Client-side AI model table join (`web/public/js/app.js:871`):** While `/api/snapshot` now publishes authoritative per-model `predictions`, `abstentions`, `invalid_outputs`, `pending`, and explicit `slot` for all 5 AI competitors, the browser table lookup in `web/public/js/app.js` currently matches `models.find((x) => x.model_id && x.model_id.includes(r.slot))`. That substring match hits `claude-haiku` (`anthropic/claude-haiku-5.5`) but misses the other four slots whose provider `model_id` strings differ from their short slot names (e.g., `deepseek/deepseek-v4.1-flash` vs `deepseek-flash`). Left untouched here to keep Phase 1 strictly scoped to publication counter integrity; this is a single-line UI fix (`x.slot === r.slot || ...`) if authorized before December 15.
2. **External alert webhook unconfigured:** `DR_ALERT_WEBHOOK_URL` remains unset (`alert_webhook_configured: false`); health alerting currently depends on operator/cron inspection rather than push notifications.
3. **`oldest_pending_age_s` diagnostic metric artifact:** `diagnostics.transaction_coverage.demand.queue_24h.oldest_pending_age_s` includes historical past-deadline `partial`/`failed` rows alongside active pending windows, which can make backlog age appear inflated even when `windows_planned = 0`.
4. **Historical GLM `duplicate_case` outputs:** Two historical Dec 6 `1h` rounds from `z-ai/glm-5.3-flash` remain accurately recorded as invalid outputs / abstentions (`invalid_outputs = 3`, `abstentions = 121`).
5. **Scientific sample size:** Positive drawdown outcomes remain concentrated in a small number of events; predictive skill remains unestablished pending maturation of the `24h` and `72h` cohorts through December 15.

---

## 10. Rollback Procedures

Because zero D1 schema migrations and zero KV schema breaking changes were introduced, any Worker can be rolled back independently in seconds without data loss:

### Instant Cloudflare Worker Rollback

```sh
# Roll back dead-reckoning-forecast to pre-stabilization version
(cd forecast-worker && npx wrangler versions deploy ce891526-e31d-422f-aae4-4edfb837c8ac@100 --message "Rollback Dec 7 stabilization")

# Roll back dead-reckoning-ingest to pre-stabilization version
(cd worker && npx wrangler versions deploy 863d9063-13c5-4b09-8b52-b695bcdc370f@100 --message "Rollback Dec 7 stabilization")

# Roll back dead-reckoning-web to pre-stabilization version
(cd web && npx wrangler versions deploy af5a8b01-6365-4730-962b-3ce6248677a8@100 --message "Rollback Dec 7 stabilization")
```

### Git Revert Sequence (Reverse Phase Order)

```sh
git revert --no-edit 6ebf127 8cbc7c3 6a3aa59
```

*Operational rule:* Perform any rollback outside active `:00`, `:15`, `:30`, `:45` cron ticks (ideally `:05–:12` or `:50–:55` UTC) and verify `/health` + `/api/snapshot` on the next tick.

---

## 11. Deployment & Validation Blockers

**None.** All pre-deployment gates, production deploys, secret verifications, and post-deployment scheduled ticks succeeded cleanly.

---

## 12. Conclusion & Experimental Freeze Directive

**Recommendation: `CONTINUE OBSERVING`**

All three engineering stabilization objectives from [DECEMBER_7_RESEARCH_BRIEF.md](DECEMBER_7_RESEARCH_BRIEF.md) are verified complete in production with zero disruption to the live experiment. Experimental development is now **frozen** through the **December 15, 2026 (`23:59 UTC`)** hackathon submission so the initial `72h` cohort (maturing `2026-12-08T16:41Z–16:53Z`) and subsequent `24h`/`72h` rounds accumulate cleanly under invariant rules. Any further code changes prior to submission should be restricted strictly to demonstrated operational, security, compliance, or publication-integrity defects (such as the minor one-line `app.js:871` slot-matching UI fix if prioritized).
