# Phase 0.5 completion report · Production Ingestion Migration (2026-12-01 UTC)

Dead Reckoning's authoritative 15-minute Solana market ingestion has migrated cleanly from the temporary macOS `launchd` service to autonomous Cloudflare Workers + D1 infrastructure, preserving all accumulated observations, cohort identities, deterministic sampling parity, provenance, and credit accounting with zero duplicate API calls and zero observation gaps.

## 1. Pre-migration verification: first non-pilot cohort lottery

Before cutover, the local macOS station executed the first non-pilot 4-hour block lottery (`block=124733`, seeded offset `2`, supplemental page `10`) at `2026-12-01T20:30:00Z`:
- `discovery` (`20:30:36Z`): 20 newly unseen pools (`0` invalid, `0` missing).
- `discovery-page-10` (`20:30:37Z`): 20 newly unseen pools on supplemental page 10 (`0` invalid, `0` missing).
- Stratified non-pilot enrollment (`pilot=0`): 6 new pools selected across `high` (2), `low` (2), and `mid` (2) strata (1 winner per stratum per page), expanding the active tracked panel from **2 -> 8 pools**.
- `batch-de2d93ded31a61ed` (`20:30:37Z`): immediately re-observed all 8 selected pools (`rows_ok=8`, `invalid=0`, `missing=0`).

## 2. Runtime, licensing, and WebSocket architectural decisions

- **Runtime choice:** Lightweight zero-dependency TypeScript Worker (`worker/`, V8 native, **1 ms startup**, **39.04 KiB upload / 10.47 KiB gzip**) rather than Pyodide Python Workers (where `sqlite3`, `fcntl`, `httpx`, and `duckdb` still require rewriting async D1/fetch bindings). Python `observatory/` remains the canonical behavioral reference and local DuckDB/Parquet research workbench, backed by shared cross-language parity tests (`tests/parity_fixtures.json`).
- **Worker separation:** Operational ingestion runs in dedicated private Worker `dead-reckoning-ingest` bound to dedicated D1 database `dead-reckoning-ingest` (`<d1-ingest-database-id>`, region `ENAM`). The future public presentation Worker (`https://deadreckoning.elasticbanana.com`) remains separate and undeployed in Phase 0.5.
- **Cloud storage licensing posture:** D1 enforces the exact same rolling working cache (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`, AES-256 at rest, TLS 1.3 in transit, zero public endpoints) as local SQLite, consistent with CoinGecko API Terms §6. **Long-term R2 historical archival of licensed observations (>24h) is explicitly gated (`DR_R2_ARCHIVE_ENABLED=0`)** pending CoinGecko clarification of Questions #1 and #6 in [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md), including D1 Time Travel snapshot treatment.
- **Outbound WebSocket evaluation:** Cloudflare Durable Objects WebSocket Hibernation applies only to incoming server-accepted sockets (`ctx.acceptWebSocket()`), not outgoing client sockets. Cloudflare ingestion is therefore REST-only on 15-minute Cron Triggers, with operational telemetry explicitly reporting `ws_coverage_mode: "out_of_band_sampled_only"`.

## 3. State transfer and canonical verification

At `2026-12-01T20:38:36Z`, local SQLite was fenced to `owner="cloudflare-worker"`, `active_from_slot=1796157900` (`2026-12-01T20:45:00Z`), `fencing_token=2`, exported deterministically via `observatory.migrate export-sql` (375 SQL statements, 983 rows written, 0.23 MB), and imported into remote D1 `dead-reckoning-ingest`.

`uv run --locked python -m observatory.migrate verify-d1 --db dead-reckoning-ingest` confirmed **`match: true` (0 mismatches)** across all 11 operational tables (record counts, identity-set SHA-256 hashes, canonical content SHA-256 hashes, selected pools hash, and all 11 checkpoints):

| Table | Migrated count | Identity hash (prefix) | Content hash (prefix) | Parity |
|---|---|---|---|---|
| `pools` | 120 (`8` selected) | `855dc77fa694` | `02d3fe5c5516` | Exact match |
| `observations` | 136 | `96990905f7eb` | `446b4631bc12` | Exact match |
| `checkpoints` | 11 | `42ba8065b0c6` | `ec54b07e9051` | Exact match |
| `requests` | 80 (`142` reserved) | `5913f89c9a0d` | `8e5d671b47e2` | Exact match |
| `response_meta` | 10 | `bb05fce9b280` | `8f9db28fbd94` | Exact match |
| `raw` (zlib BLOBs) | 11 | `8d9ecd0b64e9` | `3b9a569115b9` | Exact match |
| `stream` | 3 | `af4ccbbf7e60` | `a18f24056678` | Exact match |
| `health` | 2 | `d947dda2ea10` | `a7cf167363ac` | Exact match |
| `cooldown` | 1 | `c69dc7f056f1` | `c69dc7f056f1` | Exact match |
| `gaps` | 0 | `e3b0c44298fc` | `e3b0c44298fc` | Exact match |
| `credit_reconciliation` | 0 | `e3b0c44298fc` | `e3b0c44298fc` | Exact match |

Selected panel hash (`8` pools): `d7dc3f1c3aacf8d0b5a85cabc80f42dfcbcfb42571821348faf467e67da68a75` (exact match).

## 4. Three consecutive verified Cloudflare windows

| Window (UTC) | Cron execution (UTC) | Wall time | Tasks completed | Rows stored | Invalid / missing / gaps | Cumulative D1 volumes (`pools / obs / ckpts / reserved_31d`) |
|---|---|---|---|---|---|---|
| **Window 1:** `2026-12-01 20:45:00` | `20:45:50.993Z -> 20:45:52.822Z` | 1.83s | `discovery`, `batch-de2d93ded31a61ed` | 20 + 8 | 0 / 0 / 0 | `140 / 164 / 13 / 144` |
| **Window 2:** `2026-12-01 21:00:00` | `21:00:49.872Z -> 21:00:52.492Z` | 2.62s | `/key` headroom + recon, `discovery`, `batch-de2d93ded31a61ed` | 20 + 8 | 0 / 0 / 0 | `160 / 192 / 15 / 147` |
| **Window 3:** `2026-12-01 21:15:00` | `21:15:49.847Z -> 21:15:51.155Z` | 1.31s | `discovery`, `batch-de2d93ded31a61ed` | 20 + 8 | 0 / 0 / 0 | `180 / 220 / 17 / 149` |

Key observations across all three windows:
- **Exact batch-key parity live:** The TypeScript Worker computed identical `batch-de2d93ded31a61ed` for the 8 selected pools as Python did at `20:30:00Z`.
- **Zero duplicate calls from local Mac:** Throughout all three windows (38 minutes post-cutover), local `launchd` logged `lease_fenced` every minute with local `requests` frozen at `80`.
- **Live credit reconciliation (`21:00:50.555Z`):** Local Pro ledger recorded `local_reserved_31d = 116` (`52` confirmed HTTP 200 REST + `64` conservative WS reservations, `0` uncertain) against CoinGecko `/key` vendor usage of `50` monthly calls (`499,950` remaining; `+66` conservative safety margin). Post-Window 3 totals: `149` total `reserved_31d`, `73` `consumed_200_31d`, `64` `stream_reserved_31d`, `0` `uncertain_31d`.
- **Protected monitoring verified:** Unauthenticated `GET /health` returned `401` (`X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store`); authenticated `Bearer` returned `200` with full operational health JSON.
- **Measured Cloudflare footprint:** D1 `dead-reckoning-ingest` is `299 kB` (`1,358` total rows written including the 983-row import -> **~125 rows written/slot** -> **~375k rows/mo** vs 50M included in the existing Workers Paid plan). Projected incremental Cloudflare cost: **$0.00/month** across pilot (`P=8`), rolling (`P=48`), and extended (`P=192`) scales ([COST_MODEL.md](COST_MODEL.md)).

## 5. Post-verification local `launchd` disablement

Following verification of Window 3 (`21:16Z`), local `launchd` was disabled without deleting its configuration via `uv run --locked python ops/local_agent.py disable`:
- Confirmed unloaded (`launchctl print` reports service not loaded) and explicitly disabled (`"com.elasticbanana.dead-reckoning" => disabled`).
- Plist retained intact at `~/Library/LaunchAgents/com.elasticbanana.dead-reckoning.plist` (`812 bytes`, mode `0600`) for one-command rollback (`ops/local_agent.py enable`) per [RUNBOOK.md](RUNBOOK.md).

## 6. Verification and remaining gates

- **TypeScript Worker:** `npm run typecheck` (0 errors), `npm test` (**10/10 passed** on real `node:sqlite`, including 4 cross-language parity suites).
- **Python reference & migration tooling:** `uv run --locked pytest -v` (**28/28 passed**), `ruff check` and `ruff format --check` pass.
- **Secret and history hygiene:** `python3 ops/scan.py --history` passes with 0 findings; Wrangler secrets (`COINGECKO_API_KEY`, `DR_STATUS_TOKEN`) uploaded via stdin only; no Git push and no public application deployed.
- **Remaining gates before Phase 1:** CoinGecko licensing answers ([DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)) before enabling R2 historical archival (`DR_R2_ARCHIVE_ENABLED`) or extending retention past 24h; Phase 0.5 review acceptance before starting Phase 1 implementation.
