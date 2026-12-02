# Phase 4.2 · Public launch report

**Dead Reckoning is live at <https://deadreckoning.elasticbanana.com>.**

Deployed 2026-12-02 22:2x UTC. This report records the actual production results: what was
deployed, what was measured, what remains open, and the basis of publication authorization.

| Item | Value |
|---|---|
| Public URL | <https://deadreckoning.elasticbanana.com> (all six routes 200) |
| `dead-reckoning-web` version | `2763bec1-4732-4a3a-bf38-520b018a1829` (rollout: `48b2721b` → `d0c1fb95` → `2763bec1`) |
| `dead-reckoning-ingest` version | `537af95d-4bb1-4f3d-b5e3-782e88d7ba7f` |
| `dead-reckoning-forecast` version | `61417741-cf23-4089-ba5f-2551ac1f16d3` (unchanged this phase) |
| Artifact host | <https://deadreckoning-artifacts.elasticbanana.com> (R2 custom domain, min TLS 1.2) |
| `r2.dev` publication endpoint | **disabled** (returns 401) |
| Regression suites | 79 Python · 35 ingest Worker · 23 forecast Worker · 9 web Worker = **146** |
| Live artifacts | `independent-public-2026-12-02T22` · `licensed-edition-2026-12-02` |
| Incremental spend | **$0.00** — free tiers only; no paid service, no AI inference, no mainnet transaction |

---

## 1. Live recovery and continuing operation

The first genuine v2 settlement after the recovery is now observed (the Phase 4.1 report left it
pending by minutes):

| Round | Outcome |
|---|---|
| `indep-1796241600-1h` (`independent/v2.0`) | **10 `resolved_negative` + 10 `censored_incomplete_coverage`** |

Ten of the twenty challenges settled as negatives on exact-unit comparison; the other ten were
**censored**, not guessed, because the sampled transaction history could not witness the window.
That is the v2 protocol behaving as designed.

Cumulative production state at 22:20 UTC, read from the protected diagnostics endpoint:

| Metric | Value |
|---|---|
| Rounds / challenges / forecasts | 18 / 342 / 1,026 |
| Abstentions | 18 (all `unsupported_quote_units` — the incompatible-unit rule abstaining) |
| Resolutions | 302 = 30 censored · 264 negative · 8 positive |
| Commitments / verified | 18 / 17 (the historical missed-deadline batch stays unverified) |
| Independent snapshots | 1,353 · last 22:15:53 UTC · `stale: false` |
| Licensed collection | 69 monitored pools, 5,785 observations, **0 gaps**, last 22:15:53 UTC |

Both collectors continued through every deployment in this phase; nothing was interrupted and no
historical gap or invalidated outcome was altered. The independent and licensed evaluation cohorts
remain separate.

Archive integrity re-verified after the launch deployments (`GET /licensing?verify_archive=1`):
7/7 chunks digest-valid, 5,207 rows, 829,322 bytes, completeness `ok`, `unarchived_rows = 0`.

## 2. Limited CoinGecko public research

**Authorization basis of record.** The owner's good-faith interpretation of CoinGecko support ticket
#26850 plus the hackathon Analyst entitlement. Every artifact records
`authority_source: "owner_approved_interpretation"` and
`explicit_written_approval_claimed: false`. It is **not** recorded as explicit written approval of
every use, and the public page states that in the same words.

**What the narrow permission allows** (implemented identically in Python, the forecast Worker and
the public Worker, so no path can drift):

- class `restricted_derivatives` may appear publicly **only** when the artifact names the exact
  ticket-#26850 grant reference, the fixed scope `dated_attributed_aggregate_research`, the
  `owner_approved_interpretation` authority, and does **not** claim written approval;
- restricted panels are limited to an allow-list (`licensed_research`, `lifecycle_atlas`,
  `daily_reckoning`, `observatory`) and each must declare `aggregate_only: true` with attribution;
- any base58 entity identifier, any `raw_payload`/`raw_json` key, or any credential key inside a
  restricted panel aborts the write/validation;
- `licensed_observations` (raw data) is refused unconditionally;
- releasing any preserved restriction through this permission is refused.

**What is published** — `licensed-edition-2026-12-02`, SHA-256 `faa4728f…`, 6,493 bytes:

| Panel | Content |
|---|---|
| Population | 69 monitored pools, 2,060 discovery-frame pools, 68 distinct base mints, 5,724 observations, 97 windows, 0 gaps |
| Lifecycle distribution | stable 70 · dormant 24 · distressed 18 · expanding 12 · contracting 8 · unclassified 6 |
| Distress incidence | 42 of 138 monitored pools dormant-or-distressed, with the definition published |
| Cohorts | discovery-day cohorts with share of frame and monitored counts |
| DEX concentration | pools discovered / monitored per venue |
| Horizons | `1h` and `6h` = evidence available; `24h` and `72h` = **insufficient evidence** with the exact reason |
| Attribution | "Data by Coingecko API - On-chain data provided by GeckoTerminal" |

**What is never published:** raw observations, reusable datasets, per-pool or per-mint records,
private previews, credentials or reconstructible source data. Automated assertions run on every
write and on every edge read. External AI transfer, LLM training, licensed-data on-chain commitments
and paid inference remain disabled (`PRESERVED_RESTRICTIONS` in both codebases, asserted by tests).

**Visible and meaningful integration.** CoinGecko is named nine times on the home page; the
population panel *is* CoinGecko-licensed research rendered as a first-class section on `/` and
`/atlas`, with its own authorization-basis notice, edition digest and limitations.


## 3. Publication infrastructure

| Requirement | Result |
|---|---|
| Replace the r2.dev endpoint | Bucket `dead-reckoning-publication` now serves through the R2 custom domain `deadreckoning-artifacts.elasticbanana.com` (ownership `active`, SSL `active`, min TLS 1.2). Public r2.dev access is **disabled**; the old `pub-…r2.dev` host returns **401**. |
| Only sanitized artifacts on that host | `/publication/live-bundle.json` → 200, `/publication/manifest.json` → 200, `/publication/licensed-edition.json` → 200. `/preview/research/manifest.json` → **404**, `/archive/licensed/…` → **404** (different, private bucket). |
| Private archives and previews unreachable by direct object URL | The licensed archive bucket has **no** custom domain and **r2.dev disabled** → direct object URLs return **401**. Verified by request. |
| Infrastructure-enforced read-only public Worker | `dead-reckoning-web` has **zero R2 bindings**; `/api/health` reports `publication_write_capable_binding: false` and `publication_boundary: fail_closed_v2_read_only_origin`. |
| Manifest consistency and digest validation | The Worker requires the served bytes to hash to the manifest `sha256` **and** the manifest `artifact_id` to match. Live: served digest `ac63b54c…` = publication-ledger digest for `independent-public-2026-12-02T22`; edition `faa4728f…` = the ingest Worker's write receipt. |
| Freshness | Independent artifact bound 3 h, edition 6 h. Live values at check time: 221 s and 282 s, `stale: false`. A stale artifact fails closed (503), never served as live. |
| Fail-closed behaviour | `POST`/unknown methods 405; `/bundles/*` 403; invalid, tainted, demo-in-live, entity-leaking or scope-escalating artifacts 503. Covered by unit tests and live probes. |

## 4. Alert delivery

The webhook transport is implemented and tested end to end: only newly persisted alerts are sent,
each attempt writes a receipt row in `ops_alert_delivery` (HTTP status), a rejected webhook is
recorded as failed rather than swallowed, and re-evaluation does not re-notify.

**Operator action — exact command:**

```sh
cd ~/dead-reckoning/forecast-worker
npx wrangler secret put DR_ALERT_WEBHOOK_URL
# paste an https:// endpoint, e.g.:
#   https://hooks.slack.com/services/T000/B000/XXXX     (Slack incoming webhook)
#   https://discord.com/api/webhooks/<id>/<token>       (Discord)
#   https://<your-collector>/ingest                     (any HTTPS JSON receiver)
```

The receiver gets `POST` with `content-type: application/json` and body
`{"service":"dead-reckoning-forecast","at_utc":…,"kind":…,"severity":…,"detail":…}`.
Only `https://` URLs are accepted.

**Current production state is honest, not silent:** `/diagnostics` reports
`alert_webhook_configured: false`, and each tick returns
`alerts.delivery.reason = "not_configured"`. No credential was invented and no delivery is claimed
that did not occur. Automated coverage in `phase35.test.ts` asserts a real 204 POST body, the receipt

## 5. Public experience

Every one of the six routes renders the shared "How to read this observatory" block, which states:
what Dead Reckoning measures; why long-tail ecology matters; how CoinGecko-licensed observations and
Solana on-chain evidence differ and are never pooled; how forecasts are generated, censored and
scored; how Devnet receipts commit a Merkle root before the outcome; and what has **not** been
established — with an explicit "Experimental · no predictive advantage demonstrated" badge.
Insufficient evidence is presented as a research state ("Collecting", "Insufficient evidence") with
the reason, never as a broken feature.

Genuine live research is the default: the CoinGecko population panel renders from the live edition on
`/` and `/atlas`, and synthetic content appears only under the explicitly labelled **Synthetic Demo
Mode** badge.

Production browser verification (Chromium and WebKit, 1366 px and 390 px, all six routes, live
artifact, plus the tamper test): **28 checks, 0 px horizontal overflow, 0 console errors**; the tamper
test detects the +1 ppm mutation in both engines at both widths. Route metadata, RSS, sitemap, robots,
per-section Open Graph SVG cards and the receipt verifier were exercised in the same run.

One real defect was found and fixed during this verification: the shared context block and wide
tables widened the document by 36–45 px at 390 px on every route. A mobile guard
(`min-width: 0` on grid children, `overflow-x` containment with in-place scrolling) removed it, and
the fix was re-verified on production.

## 6. Deployment verification

| Check | Result |
|---|---|
| DNS + TLS | `deadreckoning.elasticbanana.com` resolves and serves 200 with a valid certificate; the artifacts host resolves and serves 200 |
| Six routes | `/`, `/atlas`, `/proof-of-signal`, `/receipts`, `/daily-reckoning`, `/methodology` → **200** |
| Live artifact delivery | `/api/snapshot` returns the merged live view; `/api/research` returns the licensed edition; `/api/health` reports both |
| Security / isolation | no private bindings; private bucket and previews unreachable; `/bundles/*` 403; CSP allows only self and Cloudflare's own analytics beacon |
| Collection not interrupted | ingest `/health` fresh (22:15:53 UTC), 0 gaps; forecast `/diagnostics` fresh, 18 commitments and 17 verified |
| Data exposure review | automated entity-identifier and raw-payload assertions on write and read; production payload re-inspected (no base58 identifiers, aggregates only) |
| Scientific misrepresentation review | no skill, calibration or life-expectancy claim anywhere; 24h/72h shown as insufficient evidence |

## 7. What remains open

1. **Operator webhook** — one secret (`DR_ALERT_WEBHOOK_URL`, §4). Until then delivery is recorded as
   `not_configured`.
2. **Deeper horizons** — 24h needs ≥26 h of archive (from ≈04:00 UTC on 3 Dec) and 72h needs ≥74 h
   (≈06:00 UTC on 5 Dec), subject to sample floors. The UI shows them as evidence becomes available;
   nothing is extrapolated.
3. **Statistical state unchanged** — no predictive advantage has been demonstrated. The v2 cohort is
   one settled round (10 negatives, 10 censored); ranking needs far more eligible events across
   independent time periods.
4. **Licensed publication remains bounded** — limited to dated, attributed aggregate research under
   the owner interpretation. Written approval for broader use would be recorded as a new basis; until
   then nothing broader is published.
5. **`r2.dev` is disabled, not deleted** — the custom host is the only public path; re-enabling it
   would be a deliberate, auditable action.

## 8. Reproduce

```sh
uv run --locked pytest -q                     # 79
(cd worker && npm test)                       # 35
(cd forecast-worker && npm test)              # 23
(cd web && npm test)                          # 9
uvx ruff check . && uvx ruff format --check .
python3 ops/scan.py --history
curl -s https://deadreckoning.elasticbanana.com/api/health
curl -s https://deadreckoning.elasticbanana.com/api/research | head -40
```

row, dedupe suppression and a recorded 500 failure.
