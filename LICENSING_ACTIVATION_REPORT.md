# Licensing Activation Report

Phase 3.6 · `feat/licensing-activation` · prepared 2026-12-02 ·
project owner–authorised licensing activation under CoinGecko support ticket
**#26850**, prepared independently of the interrupted Phase 4 adversarial audit.

## 1. Exact Git provenance

| Item | Value |
|---|---|
| Starting commit (primary repo, `main`, matches `origin/main`) | `b523ed406f5a2d79f96151a9a18a4c82beb6c827` |
| Worktree used | `~/dead-reckoning-licensing` (`git worktree add -b feat/licensing-activation … HEAD`) |
| Feature-branch tip | the commit containing this report; `git -C ~/dead-reckoning-licensing rev-parse HEAD` |
| Primary workspace state | **Untouched** — Codex's uncommitted Phase 4 work preserved exactly as found |
| Merges / deploys / deletions | **None** |

Commits on the branch (base `b523ed4`):

| Commit | Subject |
|---|---|
| `23cc254` | Licensing determination, entitlement gates and licensed-deletion workflow |
| `d192724` | Activate private longitudinal archive (local SQLite + gated R2) with entitlement suspension |
| `78fe2b5` | Licensed statistical research activation and retention-driven forecast horizons |
| `1a85f8a` | Authorized licensed research panels, public observatory rendering and Daily Reckoning editions |
| (tip) | Document the licensing determination, activation plan, runbook and cost projections |

## 2. Implementation summary

Licensing activation is implemented as **gates plus storage and analysis plumbing
around existing components**, not as new subsystems:

1. **Determination of record** — `observatory/licensing.py` and
   `worker/src/licensing.ts` encode ticket #26850, the owner-approved interpretation
   (marked `explicit_written_approval_claimed: false`), the authorisation reference
   `coingecko-support-ticket-26850-owner-approved-interpretation`, the entitlement
   boundary (default `2027-01-01T00:00:00Z`, overridable and renewable), and the
   complete preserved-restriction inventory.
2. **Historical storage** — `observatory/archive.py` (local SQLite) and
   `worker/src/archive.ts` + `worker/migrations/0002_licensed_archive.sql` (R2)
   archive **normalized** observations with a durable watermark (idempotent,
   restart-safe), SHA-256 partition manifests (verifiable) and bounded per-run
   chunks. Raw provider payloads remain a 6h display cache and are never archived.
   D1/`station.sqlite` stays the operational working store at 6h/24h.
3. **Entitlement expiry and deletion** — automatic suspension in both runtimes,
   explicit renewal configuration, a full storage inventory, a dry-run-first
   deletion workflow with counts and locations, and documented Cloudflare
   backup/recovery limits (30-day D1 Time Travel clears only on database deletion).
4. **Statistical research** — `observatory/research.py` fits the existing logistic
   regression, EWMA trend, survival-hazard and stratified/unconditional base-rate
   models on authorised observations with point-in-time features, an embargoed
   time-ordered split, cluster identities, minimum-sample guards and proper scoring
   rules; licensed and independent populations stay separate.
5. **Expanded horizons** — 1h/6h/24h/72h activation driven by
   `retention_resolvability()` against the *authorized* retention window, with
   scientific eligibility unchanged and explicit-24h call sites behaving as before.
6. **Public observatory** — a new `licensed_research` panel (population, lifecycle
   distribution, distress incidence, dormancy/revival, DEX concentration,
   longitudinal turnover, held-out forecast evaluation, data quality, attribution,
   limitations) rendered only when the publication gate is open; the fail-closed
   boundary and Worker isolation are unchanged.
7. **The Daily Reckoning** — licensed editions assemble through the existing
   distillation/report pipeline with ≤12 attributed figures, and a CLI that produces
   bundles and editions without a laptop-local manual deploy.
8. **Preserved gates** — raw redistribution, LLM training, external AI transfer,
   permanent onchain commitment, live AI spend and mainnet expenditure remain
   individually blocked; no blanket allow flag was introduced.

## 3. Changed files

**New**
- `observatory/licensing.py`, `observatory/archive.py`, `observatory/deletion.py`, `observatory/research.py`
- `worker/src/licensing.ts`, `worker/src/archive.ts`, `worker/migrations/0002_licensed_archive.sql`
- `tests/test_licensing.py`, `worker/tests/licensing.test.ts`
- `LICENSING_ACTIVATION.md`, `LICENSING_ACTIVATION_REPORT.md`

**Modified**
- `observatory/api.py` (entitlement boundary from licensing), `observatory/forecast.py`
  (retention-aware resolvability + metadata), `observatory/competition.py`
  (retention default), `observatory/daily_reckoning.py` (gate + authorisation block),
  `observatory/publish.py` (licensed panels, edition builder, `--licensed-research`),
  `observatory/identity.py` (table-name parameters for archive reads),
  `observatory/__main__.py` (licensing/archive/research/delete commands)
- `worker/src/index.ts` (archive-before-prune, entitlement suspension, `/licensing`),
  `worker/src/db.ts` (`expirePromotionD1` expiry parameter), `worker/wrangler.jsonc`
  (gates default closed, commented archive binding)
- `web/public/js/app.js` (licensed research section)
- `.env.example`, `DATA_GOVERNANCE.md`, `RUNBOOK.md`, `COST_MODEL.md`

## 4. Licensing interpretation and preserved restrictions

Recorded in `DATA_GOVERNANCE.md` §0: the written findings of ticket #26850
(private historical storage, display-freshness vs. retention, conventional
statistical fitting, dated attributed research publication, no raw redistribution,
deletion on termination) plus the **owner-approved interpretation** that the
complimentary hackathon entitlement carries equivalent research rights through
2026-12-31 — explicitly *not* a claim that every open question has written approval.
Preserved restrictions: raw redistribution · LLM training · external AI transfer ·
permanent onchain commitment of licensed data · live AI inference spend · mainnet

## 5. Test results

| Suite | Command | Result |
|---|---|---|
| Python (lint + format) | `uvx ruff check . && uvx ruff format --check .` | **pass** |
| Python (tests) | `uv run --locked pytest -v` | **73 passed** (61 pre-existing + 12 new) |
| Ingest Worker | `npm run typecheck && npm test` | **pass**, **25 tests** (14 new) |
| Forecast Worker | `npm run typecheck && npm test` | **pass**, **17 tests** |
| Public Web Worker | `npm run typecheck && npm test` | **pass**, **4 tests** |
| Secret/private-data scan | `python3 ops/scan.py --history` | **pass** |

New regression coverage (`tests/test_licensing.py`, `worker/tests/licensing.test.ts`):
determination and preserved restrictions · default and overridden entitlement
boundary · naive/too-early boundary rejection · automatic suspension (zero provider
requests after expiry) · retention-driven horizon activation · archive idempotency,
watermark restart recovery, write-once chunks and digest verification · tamper
detection · archive refusal when the gate is closed or expired · deletion dry-run
counts, phrase gate, and preservation of dated publications/unresolved artifacts ·
temporal-split embargo · licensed model fitting with provenance separation ·
fail-closed publication with the gate closed and bounded aggregates with it open ·
licensed edition generation under the gate.

All fixtures are synthetic and deterministic (`_seed_store`), no private database was
copied into the worktree, and no credential was printed or tracked.

## 6. Storage and cost projections

At the existing 100-pool ceiling (no sampling or ceiling change): ≈10,300 archived
rows/day, ≈319,000 rows/31 days ⇒ ≈48 MB local SQLite and ≈41 MB uncompressed R2
NDJSON, 2,976 Class A R2 ops/month, 606 CoinGecko credits/day (50.5% of the 1,200
cap) and 18,786/31 days (62.6% of the 30,000 cap). **Incremental cost: $0.00.**

## 7. Pending deployment steps

Not executed (see `LICENSING_ACTIVATION.md` §11.2): apply
`worker/migrations/0002_licensed_archive.sql` to `dead-reckoning-ingest`; create
`dead-reckoning-licensed-archive` and bind `ARCHIVE_R2`; deploy with
`DR_R2_ARCHIVE_ENABLED=1` + `DR_HISTORICAL_ARCHIVE_ENABLED=1` only; validate
`GET /licensing` and `?verify_archive=1`; then review research output and enable
`DR_LICENSED_PUBLICATION_ENABLED=1` before any publication refresh.

## 8. Integration risks with the independent audit

- **`observatory/publish.py`** is the highest-risk overlap: keep the audit's
  validation/boundary logic and re-apply the licensed panel builder.
- **`observatory/competition.py` / `forecast.py`**: keep the audit's resolution rules
  and the `retention_hours=None → authorized_retention_hours()` defaults.
- **`worker/src/index.ts`, `worker/src/db.ts`**: merge the cron order as
  entitlement → archive → prune → collect; `expirePromotionD1` gained a
  backwards-compatible optional expiry argument.
- **Migration numbering**: the audit adds `forecast-worker/migrations/0004_*`;
  this branch adds `worker/migrations/0002_*`. Different databases, no collision.
- **`web/public/js/app.js`**: append-only `renderLicensedResearch()`; keep both edits.
- No change was made to `forecast-worker/**`, so independent Solana forecasting and
  Devnet attestations are bit-identical to the audit baseline.

## 9. Known limitations

Watermarking by `received` (theoretical late-arrival gap; ingest stamps `received =
now`); Cloudflare archiving covers normalized observations only (pools/checkpoints/
gaps are local-only); the 72h horizon needs several days of archive before reaching
`min_eval` at 100 pools; per-challenge licensed receipts are deliberately not
published; deletion is tested on fixtures only and was not executed against
production; and licensed aggregate publication remains an owner decision behind an
explicit flag.

expenditure. Each has its own gate; none was broadened.
