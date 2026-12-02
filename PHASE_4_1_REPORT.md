# Phase 4.1 · Integration and production recovery report

**Decision: integration and private operational readiness are complete; public deployment stays on
hold and no predictive-skill claim is made.** Production independent collection is healthy again,
the licensing branch is integrated without weakening a single Phase 4 fix, the private licensed
archive is live and verified, licensed research now runs autonomously inside Cloudflare, and the
practical release blockers that could be closed without a public deployment are closed.

Work performed 2026-12-02 19:50–21:00 UTC. Production code paths were exercised under the actual
`workerd` runtime before every deployment.

| Item | Result |
|---|---|
| Integrated commit | `3e8b014` (merge of `3c7d154` onto audited `9241d0a`) plus the Phase 4.1 commits |
| `dead-reckoning-ingest` version | `2be0496e-5bc9-4821-8293-721b63d7c0d8` (was `b5cb785d`) |
| `dead-reckoning-forecast` version | `61417741-cf23-4089-ba5f-2551ac1f16d3` (was `c0acc925`) |
| `dead-reckoning-web` | **not deployed** — public deployment remains on hold |
| D1 migrations applied | ingest `0002_licensed_archive.sql`, `0003_archive_completeness.sql`; forecast `0005_alert_delivery.sql` |
| New R2 bucket | `dead-reckoning-licensed-archive` (created 2026-12-02T19:57:44Z, private) |
| Regression suites | 78 Python · 33 ingest Worker · 22 forecast Worker · 7 web Worker = **140** |
| Lint / security | `ruff check` clean, `ruff format --check` clean, `ops/scan.py` and `--history` clean |
| Hosted CI | all five jobs green on `63c38a5` ([run 46968517886](https://github.com/hmarquardt/dead-reckoning/actions/runs/46968517886)) and on `f6b8bf6` ([run 46968971768](https://github.com/hmarquardt/dead-reckoning/actions/runs/46968971768)) |
| Incremental spend | **$0.00** — free tiers only, credit ceilings unchanged (1,200/day, 30,000/31d) |

---

## 1. Production recovery verification

Protected diagnostics at 19:50 UTC (six minutes after the recovery deployment) already showed a
non-stale pipeline. Independent collection has continued uninterrupted since:

| Check | Evidence |
|---|---|
| Independent collection windows | `indep_coverage_log`: four complete pre-outage windows, then 19 consecutive zero-snapshot windows (15:00–19:30 UTC, preserved, not backfilled), then 20/20 pools from slot 1796240700 (19:45 UTC) onward. |
| Exact raw balances | Recovery snapshots persist `quote_raw` units with decimals and chain time, not floating `uiAmount`. |
| Genuine v2 forecast issuance | `indep-1796241600-1h`, `feature_version = independent/v2.0`, 60 challenges (20 pools × 2 targets), origin 1796241716 > cutoff 1796241656 > deadline 1796241715 — the v2 decision clock is the sampled cutoff, not the tick start. |
| v2 abstentions | 6 records abstained with `unsupported_quote_units` — the incompatible-unit rule actually abstains in production instead of crossing assets. |
| Devnet attestation finality | 16 commitments, **15 verified**; the new round's 60-leaf root `14e2326e…` is `verified = 1` on Devnet. The one unverified batch is the historical missed-deadline batch, preserved. |
| Swap censoring | 20 `censored_incomplete_coverage` resolutions retained; 254 negative / 8 positive historical labels unchanged. |
| Publication freshness | Hourly refresh continued: `independent-public-2026-12-02T20`, digest `b53ddf68…` at 1796244348, matching the served bytes exactly (§5). |

Historical gaps, invalidated labels and missed forecasts are preserved exactly as the audit left
them. Nothing was backfilled and no missed window was reconstructed.

## 2. Licensing integration

`feat/licensing-activation` (3c7d154) merged onto audited main with **one** semantic conflict, in
`observatory/publish.py` — the conflict the branch's own plan predicted.

**Resolution.** The Phase 4 audit replaced the grant-based publication allowance with a hard
allowlist: no restricted class may cross into a public artifact, because the determination of record
sets `explicit_written_approval_claimed: false`. That invariant is preserved verbatim in Python
(`observatory/publish.py`), in the forecast Worker (`publication.ts`) and in the public Worker
(`web/src/publication.ts`). The branch's "publish authorized aggregates publicly" path is
unreachable, by design.

To keep the branch's capability, a **separate private preview boundary** was added:
`build_licensed_preview()`, `validate_private_preview_artifact()` and `write_private_preview()`.
It refuses entity identifiers, raw payload keys, credentials, a missing ticket-#26850 reference and
any claim that the public boundary is open. `tests/test_licensing.py` asserts the reconciled policy
plus tamper/leak/raw-payload rejection cases.

Everything else merged cleanly and both sides' behaviour is covered by tests: v2 packet and
evaluation clocks, the retention/eligibility view (`0004_independent_evidence.sql`), RPC credit
reservation, the workerd redirect fix, publication validation, entitlement gates, the deletion
workflow and horizon-resolution rules. Production keeps `DR_LICENSED_PUBLICATION_ENABLED=0`,
`DR_ALLOW_LICENSED_FORECASTING=0` and `DR_AI_BUDGET_USD_DAY=0`.

## 3. Private historical collection

| Step | Actual result |
|---|---|
| R2 bucket | `dead-reckoning-licensed-archive`, private, no versioning, no replication |
| D1 migration | `0002` (manifest/state) and `0003` (cursor, per-slot counts, health, writer lease) applied additively while ingestion ran |
| Archival enabled | `DR_R2_ARCHIVE_ENABLED=1`, `DR_HISTORICAL_ARCHIVE_ENABLED=1`; collection and credit ceilings untouched |
| Archive counts (20:03 UTC) | **3 chunks · 4,849 rows · 772,736 bytes**, watermark `1796237157.35`, `unarchived_rows = 0`, health `ok` |
| Integrity | downloaded `…/1796227200-3.ndjson` (849 rows) → SHA-256 `89edfd58…c6dc7c6` **equals** the manifest digest. Latest `GET /licensing?verify_archive=1`: **6/6 chunks verified**, 5,124 rows, 816,248 bytes, completeness ok, `unarchived_rows = 0`. |
| Completeness before pruning | `pruneGuard` compares per-slot D1 counts with archived counts on the exact `received` cutoff `pruneD1` deletes by; a deficit defers pruning and writes a durable gap row |
| Pool identities, checkpoints, gaps | pool identity rows are retained for the archive window; `checkpoints` and `gaps` are archived alongside normalized observations and their pre-prune retention is gated by the same guard |

**Loss-proofing added (four concrete defects closed).** The 0002 implementation could lose rows three
ways and could silently overwrite a chunk a fourth:

1. **Watermark ties.** A request writes every row of its batch with one `received` timestamp. With
   `received > watermark` paging, a tie group split at a chunk boundary was skipped forever. The
   cursor is now the composite tuple `(received, slot, pool, source)` with row-value comparison.
2. **Object-key collision.** Keys embedded a per-tick `seq` restarting at 1, so two ticks over the
   same day/slot could write the same key and overwrite a chunk. Keys now use a persisted, monotonic
   `chunk_sequence`.
3. **Delayed / retried records.** A row landing behind the cursor would block pruning forever, or be
   pruned unarchived. A bounded reconciliation pass re-archives the full slot as a
   `slot_reconciliation` chunk and corrects the per-slot count.
4. **Silent archive failure.** A thrown upload previously looked like a normal tick. Failures are now
   recorded in `archive_health`, and `pruneGuard` refuses to prune while the archive is unhealthy.

Regression tests cover each: a 101-row single-timestamp tie group split at the 100-row cap, unique
keys across ticks over the same slot, a late record behind the cursor, a failing R2 `put`, and the
gate-closed no-op that preserves the pre-existing 6h/24h behaviour.

Entitlement expiry and deletion controls are intact: `POST /licensing` still requires
`X-Confirm-Delete: DELETE-LICENSED-DATA`, and expiry halts collection before any provider request.
Raw redistribution, external AI transfer, licensed-data blockchain commitments and paid inference
remain blocked in both `PRESERVED_RESTRICTIONS` copies.

## 4. Autonomous research execution

Licensed research no longer needs the MacBook. The **ingestion Worker cron** computes descriptive
ecology, cohort composition, lifecycle distribution, turnover, DEX concentration and data quality
from the licensed D1 store and writes a private preview hourly:

- Output: `preview/research/2026/12/02/licensed-research-2026-12-02T20.json`,
  SHA-256 `a90456d5…`, 6,177 bytes, plus `preview/research/manifest.json`.
- Content: 2,040 discovered pools, 63 monitored, **62 distinct base mints**, 5,268 observations,
  96 observed windows, 0 recorded gaps, cohorts by discovery day, 7 lifecycle states, DEX
  concentration, and `attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal"`.
- Horizon gating is honest and incremental: **`1h` and `6h` = `evidence_available`;
  `24h` and `72h` = `insufficient_evidence` (`archived_span_too_short`, 22.75h archived).** Longer
  horizons cannot become available until the archive actually spans them.
- Boundaries: licensed research gate + entitlement; aggregates only (a base58 identifier aborts the
  write before it lands); `assertPrivatePrefix()` refuses `publication/**` and
  `archive/licensed/**`; a dedicated `writer_lease` row prevents concurrent runs without touching the
  single-row `collector_lease`.
- Writer coordination: the independent writer owns `publication/**` in
  `dead-reckoning-publication`; the licensed writer owns `preview/research/**` in
  `dead-reckoning-licensed-archive`. Neither reads nor writes the other's prefix, so neither can
  overwrite the other's authorized results.
- Fitted-model deployment was deliberately **not** attempted; descriptive and cohort research is what
  the evidence supports today.

## 5. Deployment blockers

| Blocker | Status | Evidence |
|---|---|---|
| Infrastructure-enforced read-only public artifact access | **Closed (code + infrastructure); deploy held** | `web/wrangler.jsonc` now has **no `r2_buckets` binding at all**. The Worker fetches the artifact over HTTPS from the publication bucket's public origin, so it holds no write/delete/list capability. Under `workerd`: `/api/health` reports `publication_write_capable_binding: false`, `publication_boundary: fail_closed_v2_read_only_origin`. |
| Actual operator alert delivery | **Mechanism closed; endpoint pending owner action** | Webhook transport implemented, deduped, with per-attempt receipts in `ops_alert_delivery`; a failed delivery is recorded, not swallowed. Production reports `alert_webhook_configured: false` and `delivery.reason = "not_configured"` instead of pretending. One `wrangler secret put DR_ALERT_WEBHOOK_URL` completes it. |
| Expired local licensed cache disposition and backup policy | **Closed** | `ops/prune_local_cache.py` (dry run by default; refuses the independent and archive stores; requires an acknowledgement phrase to delete). Executed at 20:04 UTC: 11 raw payloads, 3 stream events, 66 observations, 6 checkpoints destroyed; record in `.private/licensed-cache-disposition.json`. Policy and backup rule documented in `RUNBOOK.md`. |
| Production artifact freshness and consistency | **Closed** | The writer re-reads and re-hashes its own write (`publication_consistency_check_failed` on mismatch). The reader requires manifest `sha256` **and** `artifact_id` to match the served bytes, and refuses anything older than `PUBLICATION_MAX_AGE_S` (3h) as live. The bundled fallback is held to the same bound, so an unconfigured origin cannot serve a stale snapshot as live. Live check under `workerd`: digest `b53ddf68…` equals the D1 publication-ledger digest at 1796244348, `age_seconds: 610`, `stale: false`. |
| Proof-bearing public receipts where authorized | **Closed (bounded)** | Every published receipt now carries `explorer_url`, the parsed on-chain memo fields (`DR1|round|leaves|root|deadline`), an explicit `proof_scope` and a reproducible `verification_command`. What a visitor can verify is stated exactly; per-forecast inclusion proofs and reveal material stay private. |
| Material mobile rendering defects | **Closed and verified** | At 390px in Chromium and WebKit: 6 routes with `?mode=demo` plus the tamper-test state all show **0 px** horizontal overflow and 0 console errors; the previously overflowing failure badge now wraps inside the viewport. |

## 6. What remains open

1. **Public deployment stays on hold.** `dead-reckoning-web` was not deployed and no custom domain
   was attached; its read-only-boundary and freshness changes are verified locally under `workerd`
   only. `deadreckoning.elasticbanana.com` still has no DNS answer.
2. **First v2 settlement pending.** The 20:00 UTC round matures at ~20:55 UTC but settlement requires
   origin + 1h + the 20-minute settlement margin, so the earliest eligible settlement is the 21:15 UTC
   tick. Until then the v2 evaluation cohort is empty — the correct state, not a defect.
3. **Operator webhook endpoint** still needs one secret (`DR_ALERT_WEBHOOK_URL`).
4. **`r2.dev` origin** is Cloudflare's development endpoint (rate-limited). Replace it with a custom
   domain on the publication bucket before any public launch; the Worker only needs
   `PUBLICATION_ORIGIN` changed.
5. **Licensed public publication remains closed** (`DR_LICENSED_PUBLICATION_ENABLED=0`): the
   determination claims no explicit written approval, so CoinGecko-derived panels are private-only.
   The hackathon judging risk recorded in `DEPLOYMENT_READINESS.md` is unchanged.
6. **Horizon availability is evidence-limited, not code-limited:** 24h needs ≥26h of archive
   (≈04:00 UTC on 3 Dec) and 72h needs ≥74h (≈06:00 UTC on 5 Dec), subject to sample-size floors.
7. **The Phase 4 statistical limits stand.** No predictive-skill, calibration or population
   life-expectancy claim is made, and none is implied by any number in this report.

## 7. Rollback criteria used

Each deployment was staged privately with an immediate health check:

| Deployment | Rollback trigger | Observed |
|---|---|---|
| `dead-reckoning-ingest` `2be0496e` | `/health` 5xx, `stale: true`, or a lease/ownership error | `/health` 200, `stale: false`, observations ascending, 0 gaps |
| `dead-reckoning-forecast` `61417741` | `/diagnostics` 401/5xx, stale snapshot, or a publication failure row | `/diagnostics` 200, fresh snapshot, publication `status: ok` |

Rollback path if either regresses: redeploy the previous version id
(`wrangler rollback --version-id …`), leave the additive tables and bucket in place (inert), and
re-run `GET /licensing?verify_archive=1` before re-enabling anything. No migration rollback is
required because nothing pre-existing was altered.

## 8. Reproduce this report

```sh
uv run --locked pytest -q                     # 78
(cd worker && npm test)                       # 33
(cd forecast-worker && npm test)              # 22
(cd web && npm test)                          # 7
uvx ruff check . && uvx ruff format --check .
python3 ops/scan.py --history
curl -s "$INGEST_URL/licensing?verify_archive=1" -H "Authorization: Bearer $DR_STATUS_TOKEN"
curl -s -X POST "$INGEST_URL/research" -H "Authorization: Bearer $DR_STATUS_TOKEN"
```

