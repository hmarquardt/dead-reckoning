# Dead Reckoning — Phase 0.5 Handoff

**Last updated:** 2026-12-01 21:17 UTC  
**Repository:** `~/dead-reckoning` (local `main` branch; unpushed pending Phase 0.5 review)  
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (not yet deployed)  
**Competition:** CoinGecko × Superteam Long Tail Solana Hackathon (deadline: **December 15, 2026, 23:59 UTC**)

---

## 1. Current implementation status

Phase 0 and Phase 0.5 are **complete and verified**. Authoritative 15-minute prospective Solana pool ingestion is running autonomously on **Cloudflare Workers + D1** (`dead-reckoning-ingest`, region `ENAM`), verified across **three consecutive scheduled windows** (`20:45`, `21:00`, `21:15` UTC) following a canonical-hash-verified state migration from local SQLite. The local macOS `launchd` collector is disabled while retaining its plist for rollback.

### Active production infrastructure (private, zero incremental cost)

| Component | Identifier / Location | Role & Status |
|---|---|---|
| Ingestion Worker | `dead-reckoning-ingest` (`worker/`) | TypeScript/V8 Worker, Cron Trigger `*/15 * * * *` UTC, 1 ms startup, 10.47 KiB gzip — **Active & authoritative** |
| Operational D1 DB | `dead-reckoning-ingest` (`<d1-ingest-database-id>`, `ENAM`) | Private SQLite-compatible operational state, AES-256 at rest, 6h raw / 24h normalized rolling working cache — **Active** |
| Protected Health API | `GET https://<private-ingest-worker>.workers.dev/health` | Read-only operational telemetry protected by constant-time `Bearer DR_STATUS_TOKEN` (`401` + `noindex, nofollow` otherwise) — **Active** |
| Wrangler Secrets | `COINGECKO_API_KEY`, `DR_STATUS_TOKEN` | Encrypted Cloudflare secrets (local status token copy in `.private/worker-status.token`, mode `0600`) — **Configured** |
| Local Workbench | `observatory/` (Python 3.13 + DuckDB/Parquet) | Behavioral reference, parity tests, migration/reconciliation CLI, manual audits, and Phase 1 research workbench — **Active** |
| Local `launchd` Agent | `com.elasticbanana.dead-reckoning` (`~/Library/LaunchAgents/...plist`) | Fenced by `collector_lease` and **disabled without deleting plist** — **Rollback standby** |
| Private R2 Archive | Gated (`DR_R2_ARCHIVE_ENABLED=0`) | Stopped pending written CoinGecko archive permission (>24h) — **Disabled** |
| Public App Worker | `https://deadreckoning.elasticbanana.com` | Separate future Phase 1 Worker with zero CoinGecko secrets — **Not yet deployed** |

### Code modules

- **Cloudflare Worker (`worker/`):**
  - `worker/src/core.ts` — Pure deterministic SHA-256 `rank()`, 4-hour block lottery, strict `parsePool()`, stratum winner selection, batch task key, zlib compression, retry delay, constant-time token comparison.
  - `worker/src/db.ts` — Atomic D1 `collector_lease` acquisition/release, single-statement atomic `reserveCredit`, transactional `db.batch()` ingestion (`ingestBatch`), `pruneD1`, `expirePromotionD1`, `recordCreditReconciliation`, and `getHealthReport`.
  - `worker/src/api.ts` — Host-isolated CoinGecko fetch client, hourly `/key` headroom + reconciliation check, bounded in-invocation retries (`<=15s`), persistent 429 cooldown, and `2027-01-01T00:00:00Z` promotional expiry guard.
  - `worker/src/index.ts` — `scheduled()` Cron handler + Bearer-protected `fetch()` `/health` endpoint.
  - `worker/migrations/0001_init.sql` — Exact schema parity with `observatory/store.py` plus `collector_lease` and `credit_reconciliation`.
  - `worker/tests/sqlite_d1.ts` & `worker/tests/worker.test.ts` — Real `node:sqlite`-backed Worker test suite + cross-language parity verification.
- **Python Reference & Tooling (`observatory/`, `ops/`):**
  - `observatory/{store,api,ingest,stream,export,governance,audit,forecast,__main__}.py` — Complete Phase 0 station enhanced with `collector_lease` fencing and `credit_reconciliation`.
  - `observatory/migrate.py` — Deterministic SQLite-to-D1 SQL export, local lease fencing, and canonical SHA-256 state/identity verifier (`verify-d1`).
  - `ops/local_agent.py` — Supports `install`, `disable` (retains plist), `enable` (rollback), and `stop`.
  - `ops/scan.py` + `.githooks/pre-commit` — Secret, private-artifact (`.env`, `.dev.vars`, `.private/`, `node_modules/`), and binary scanner.
  - `tests/parity_fixtures.json` & `tests/test_station.py` — Shared cross-language synthetic fixtures and 28 Python unit/integration tests.

---

## 2. Architecture and decisions

Detailed in [ARCHITECTURE.md](ARCHITECTURE.md), [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md), and [PHASE_0_5_REPORT.md](PHASE_0_5_REPORT.md):

1. **TypeScript Worker + Python reference split:** Python Workers (Pyodide/WASM) cannot reuse local `sqlite3`/`fcntl`/`httpx`/`duckdb` without rewriting all I/O anyway. A zero-dependency TypeScript Worker delivers 1 ms startup and 10.47 KiB gzipped bundle, while `tests/parity_fixtures.json` enforces bit-for-bit parity with `observatory/ingest.py`.
2. **Durable ownership lease (`collector_lease`):** Single-row fencing table (`id=1`) with `owner`, monotonic `fencing_token` (currently `2`), `active_from_slot` (`2026-12-01T20:45:00Z`), and run lock `expires_at` prevents concurrent authoritative collectors across local Mac and Cloudflare.
3. **Separate operational vs future public Workers:** `dead-reckoning-ingest` owns CoinGecko secrets and D1 writes with no public domain route; the future Phase 1 UI Worker at `deadreckoning.elasticbanana.com` will have separate read-only aggregate bindings and zero CoinGecko credentials.
4. **Outbound WebSocket evaluation:** Cloudflare Durable Objects WebSocket Hibernation supports only incoming server-accepted sockets, not outgoing client sockets. Production Cloudflare ingestion is strictly 15-minute REST (`ws_coverage_mode: "out_of_band_sampled_only"`), keeping sampled stream coverage explicitly distinguished from continuous streaming.
5. **Licensing & cloud storage controls:** Private D1 operates strictly within CoinGecko §6's 24-hour refresh/encryption working-cache posture (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`, AES-256 at rest, TLS 1.3 in transit). Historical >24h R2 archival is explicitly stopped (`DR_R2_ARCHIVE_ENABLED=0`) until CoinGecko clarifies archive rights and D1 Time Travel recovery windows ([DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)).

---

## 3. Verified API capabilities

Full account-specific matrix in [API_CAPABILITIES.md](API_CAPABILITIES.md) (verified on `pro-api.coingecko.com` vs keyless `api.geckoterminal.com`):
- **Entitlement:** Plan `Other`, 500 rpm, 500,000 credits/month; `/key` usage meter lags slightly behind real-time requests.
- **Confirmed Pro REST endpoints:** `/new_pools` (pages 1, 2, 11), `/trending_pools`, `/pools/megafilter` (age/tx filters + pagination), `/pools/{addr}/info`, `/tokens/{addr}/info`, `/pools/multi/{addrs}`, `/ohlcv/day` (Raydium SOL/USDC backward walk reached `2026-04-30` with 216 daily candles, empty for 2022/2024), `/holders_chart` (`days=7` & `days=max`), `/top_holders`, `/top_traders`, `/wallets/{addr}/pnl` (paginated), `/trades`, `/trades/range` (max 30d window, opaque `meta.next_cursor` pagination; 365d returned empty 200), Cashio Dollar impaired-mint lookup.
- **Confirmed Pro WebSockets (out-of-band Phase 0 audit):** `OnchainTrade` (G2, ms timestamps) and `OnchainPoolStats` (G5, sec timestamps).

---

## 4. Ingestion health and observed data volumes

Verified live at `2026-12-01T21:16:46Z` after 8 consecutive 15-minute UTC slots (5 local pre-cutover including the `20:30 UTC` first non-pilot cohort lottery + 3 consecutive scheduled Cloudflare windows `20:45`, `21:00`, `21:15` UTC):

- **Health status:** `stale: false`, `snapshot_stale: false`, `gaps: 0`, `rejected_rows: 0`, `omitted_pools: 0`.
- **Authoritative lease:** `owner: "cloudflare-worker"`, `fencing_token: 2`, `active_from_slot: "2026-12-01T20:45:00.000Z"`.
- **D1 volumes (`dead-reckoning-ingest`, `299 kB`):**
  - `pools`: **180** distinct Solana pools (`20` new pools/frame, `40` on the `20:30 UTC` lottery frame with supplemental page 10).
  - `selected`: **8** tracked pools (`2` commissioning pilot + `6` non-pilot enrolled across `high`/`low`/`mid` strata at `20:30 UTC`), re-observed via identical batch task `batch-de2d93ded31a61ed`.
  - `observations`: **220** rows.
  - `checkpoints`: **17** completed tasks across all 8 slots.
  - `raw_blobs`: **17** zlib-compressed REST payloads (6h TTL).
  - `stream`: **3** out-of-band audit events (6h TTL).
- **Local rollback standby:** `com.elasticbanana.dead-reckoning` is disabled (`launchctl print-disabled` confirms disabled), plist preserved at `~/Library/LaunchAgents/com.elasticbanana.dead-reckoning.plist`, local SQLite frozen cleanly at `80` requests (`136` pre-cutover observations, exported to `.private/parquet/1796083200.parquet`).

---

## 5. API credit consumption & Cloudflare costs

### CoinGecko credits (as of `2026-12-01T21:16:46Z`)

- **Local conservative ledger (`reserved_31d = 149` / `1,200` daily cap, `30,000` 31d cap):**
  - `consumed_200_31d`: **73** confirmed HTTP 200 REST calls (`56` Pro + `17` Public keyless).
  - `stream_reserved_31d`: **64** conservative WS reservations (`2` Pro audit samples; vendor bills ~0.1/response).
  - Non-200 keyless audit calls: **12** (`11` HTTP 401 + `1` HTTP 429).
  - `uncertain_31d`: **0**.
- **Live vendor reconciliation (`2026-12-01T21:00:50.555Z` via Cloudflare Worker `/key`):**
  - Local Pro at check time: `local_reserved_31d = 116`, `local_consumed_200 = 52`, `local_uncertain = 0`.
  - CoinGecko vendor meter: `50` monthly calls used, **`499,950` remaining** of `500,000` (`delta_reserved_vs_vendor = +66` conservative margin).
- **Projected Cloudflare REST steady-state:** `126 + 96 * ceil(P/20)` credits/day (`222/day` at `P=8`; `414/day` at `P=48`).

### Cloudflare incremental cost

Account `<cloudflare-account-id>` already has an active Workers Paid plan (`$5/mo` base). Measured live footprint is **~125 D1 rows written/slot** (`~375k/mo` vs `50M/mo` included), `299 kB` D1 storage (vs `5 GB` included), `1 ms` Worker startup, and `~3,900` invocations/mo (vs `10M/mo` included). **Projected incremental Cloudflare cost is $0.00/month** across pilot (`P=8`), rolling (`P=48`), and extended (`P=192`) populations ([COST_MODEL.md](COST_MODEL.md)).

---

## 6. Test results

- **Worker TypeScript typecheck & suite:** `cd worker && npm run typecheck && npm test` — **0 type errors, 10/10 passed** (including 4 cross-language parity tests against `tests/parity_fixtures.json` and 6 D1 integration tests on real `node:sqlite`).
- **Python reference & migration suite:** `uv run --locked pytest -v` — **28/28 passed** (including cross-language parity and full SQLite -> D1 SQL -> SQLite canonical hash round-trip).
- **Linting & formatting:** `uvx --offline ruff check .` & `uvx --offline ruff format --check .` — **all checks passed**.
- **Secret & artifact hygiene:** `python3 ops/scan.py --history` — **0 findings** across all indexed and historical blobs.
- **State migration reconciliation:** `observatory.migrate verify-d1 --db dead-reckoning-ingest` — **`match: true` (0 mismatches across all 11 tables)**.

---

## 7. Outstanding issues

1. **CoinGecko licensing clarifications (gating R2 archive & >24h retention):** Send the 6 questions in [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md) to CoinGecko before enabling `DR_R2_ARCHIVE_ENABLED=1`, extending `DR_DATA_HOURS` past 24h, sending features to external AI providers, or publishing cohort aggregates.
2. **Cloudflare D1 Time Travel retention:** D1 retains 30-day recovery snapshots on Workers Paid unless the database is dropped; full termination deletion requires `wrangler d1 delete dead-reckoning-ingest` (documented in [RUNBOOK.md](RUNBOOK.md)).
3. **Next non-pilot lottery observation:** Next 4-hour block lottery on Cloudflare D1 is **`2026-12-02T00:00:00Z`** (`block=124734`, offset 0, supplemental `page=4`); verify via `/health` that Cloudflare executes its first live supplemental page lottery cleanly.
4. **Mint-level vs pool-level tracking:** Current collection tracks Solana pools; mint-level collapse and migration corroboration remain Phase 1 work.
5. **Pre-release review gate:** Keep the repository local/unpushed and do not deploy `deadreckoning.elasticbanana.com` or begin Phase 1 until Phase 0.5 review is approved.

---

## 8. Operational commands

Run from `~/dead-reckoning`:

```sh
# Production health check (reads Bearer token from .private/worker-status.token)
uv run --locked python -c '
import httpx
from pathlib import Path
tok = Path(".private/worker-status.token").read_text().strip()
r = httpx.get("https://<private-ingest-worker>.workers.dev/health",
              headers={"Authorization": f"Bearer {tok}"}, timeout=15)
print(r.status_code); print(r.text)
'

# Live Cloudflare logs & D1 metrics
(cd worker && npx --no-install wrangler tail dead-reckoning-ingest)
(cd worker && npx --no-install wrangler d1 info dead-reckoning-ingest)

# Safe D1 SQL summaries (no market values or addresses)
(cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --command \
  "SELECT datetime(slot,'unixepoch') AS utc_slot,task,provider,rows_ok,invalid,missing FROM checkpoints ORDER BY slot DESC,task LIMIT 15;")
(cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --command \
  "SELECT datetime(at,'unixepoch') AS utc_at,provider,local_reserved_31d,local_consumed_200,local_uncertain,vendor_total_monthly,vendor_remaining_monthly FROM credit_reconciliation ORDER BY id DESC LIMIT 5;")

# Full offline verification (Worker + Python + secret scan)
(cd worker && npm run typecheck && npm test)
uv run --locked pytest -v
uvx --offline ruff check .
python3 ops/scan.py --history

# Local rollback (see RUNBOOK.md for full D1-export reconciliation before enabling)
uv run --locked python ops/local_agent.py enable   # re-enables retained plist
uv run --locked python ops/local_agent.py disable  # disables without deleting plist
```

---

## 9. Recommended Phase 1 implementation sequence

1. **Review & licensing clearance (Dec 1–3):** Approve Phase 0.5, obtain CoinGecko answers to [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md), verify Cloudflare's `2026-12-02T00:00:00Z` lottery window, and configure R2 archival / extended `DR_DATA_HOURS` only within approved rights.
2. **Pull pipeline & versioned lifecycle labeling (Dec 3–5):** Add an authenticated local D1-to-DuckDB/Parquet sync script for private research; implement `METHODOLOGY.md` v1.0 operational state flags, right-censoring, denominators, and sensitivity bounds as versioned as-of queries.
3. **Proof of Signal forecast engine & baselines (Dec 5–8):** Build the append-only forecast journal, pre-registered challenge roster, statistical baselines (stratum prevalence, persistence, discrete-time logistic hazard), authorized AI adapter behind `ModelAdapter`, and chronological mint-grouped scoring (Brier, clipped log loss, calibration, bootstrap intervals).
4. **Solana cryptographic receipt anchoring & verifier (Dec 8–11):** Implement devnet Memo commitment submission (digest/Merkle root only — zero raw market data) with a dedicated project signer plus an independent finalized-RPC verifier; execute live prospective forecast rounds with settlement before December 15.
5. **Separate public read-only app & hackathon submission (Dec 11–15):** Build a separate read-only Cloudflare Worker (`https://deadreckoning.elasticbanana.com`) serving an allowlisted aggregate projection (`>=10` mint suppression floor, CoinGecko + GeckoTerminal attribution, receipt verifier), capture 2–4 screenshots/GIFs and `<=3` minute demo video, run final secret/history scan, and publish/submit after release approval.
