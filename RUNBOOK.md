# Operating Dead Reckoning (Cloudflare Production + Local Workbench)

## Production architecture overview

Dead Reckoning runs **two physically isolated private Cloudflare Workers**, both on `*/15 * * * *` UTC cron triggers and neither attached to the future public domain `deadreckoning.elasticbanana.com`:

1. **Licensed CoinGecko Ingestion (`worker/`):**
   - **Worker:** `dead-reckoning-ingest` (`worker/`, TypeScript/V8, Cron Trigger `*/15 * * * *` UTC)
   - **Database:** Cloudflare D1 `dead-reckoning-ingest` (`<d1-ingest-database-id>`, region `ENAM`)
   - **Secrets (Wrangler encrypted):** `COINGECKO_API_KEY`, `DR_STATUS_TOKEN` (local copy mode `0600` in `.private/worker-status.token`)
   - **Protected status endpoints:** `GET https://<private-ingest-worker>.workers.dev/health` and `/diagnostics` (`Authorization: Bearer <DR_STATUS_TOKEN>`)
   - **Local macOS `launchd` (`com.elasticbanana.dead-reckoning`):** Retained disabled on disk as a fenced rollback standby.

2. **Independent Solana Evidence & Proof of Signal Forecasting (`forecast-worker/`):**
   - **Worker:** `dead-reckoning-forecast` (`forecast-worker/`, TypeScript/V8, Cron Trigger `*/15 * * * *` UTC)
   - **Database:** Dedicated Cloudflare D1 `dead-reckoning-forecast` (`<d1-forecast-database-id>`, region `ENAM`) — **zero CoinGecko bindings or secrets**
   - **Secrets (Wrangler encrypted):** `DR_FORECAST_TOKEN` (local copy mode `0600` in `.private/forecast-status.token`)
   - **Protected status endpoints:** `GET https://<private-forecast-worker>.workers.dev/health` and `/diagnostics` (`Authorization: Bearer <DR_FORECAST_TOKEN>`)
   - **Safety switches (`forecast-worker/wrangler.jsonc`):** `DR_KILL_SWITCH="0"` (set `"1"` and deploy to halt immediately), `DR_ALLOW_LICENSED_FORECASTING="0"`, `DR_AI_BUDGET_USD_DAY="0"`, `DR_MAX_RPC_CALLS_PER_TICK="12"`, `DR_MAX_POOLS_TRACKED="20"`, `DR_MAX_CHALLENGES_PER_ROUND="10"`.

3. **Public Observatory Worker (`web/` — NOT deployed publicly yet):**
   - **Worker:** `dead-reckoning-web` (`web/`, static assets + fail-closed publication validator)
   - **Isolation:** Zero CoinGecko secrets, zero AI secrets, zero D1/R2 bindings.
   - **Local preview & bundle refresh:**
     ```sh
     uv run --locked python -m observatory.publish --out web/public/bundles --fetch-live
     (cd web && npm run typecheck && npm test && npm run dev)
     ```
   - **Public deployment (ONLY after explicit release authorization):** Bind `deadreckoning.elasticbanana.com` route in `web/wrangler.jsonc` and run `(cd web && npx --no-install wrangler deploy)`.

## Configuration variables

Both local Python (`.env`) and Cloudflare (`worker/wrangler.jsonc` `vars` + Wrangler secrets) share identical semantics:

| Variable | Default and effect |
|---|---|
| `DR_PROVIDER` | `auto` selects Pro before `2027-01-01T00:00:00Z`, then Demo if configured, else `public`. Explicit `pro`/`demo` requires that credential. Post-expiry scheduled ticks stop without a successor key. |
| `COINGECKO_API_KEY` / `COINGECKO_DEMO_API_KEY` | Host-specific header credentials (`x-cg-pro-api-key` -> `pro-api.coingecko.com`, `x-cg-demo-api-key` -> `api.coingecko.com`). Stored in `.env` (local) and Wrangler secrets (Cloudflare). |
| `DR_STATUS_TOKEN` | 256-bit Bearer token protecting Cloudflare's read-only `/health` endpoint (Wrangler secret; local copy in `.private/worker-status.token`). |
| `DR_DAILY_CREDITS` / `DR_MONTHLY_CREDITS` | `1200` per UTC day and `30000` per rolling 31 days. Zero pauses new reservations. Demo additionally clamps to `300`/`8000`. |
| `DR_PER_MINUTE` | `10` in the trailing 60 seconds (`1–30`). |
| `DR_RAW_HOURS` | `6` (`0–24`). Zero disables saving new raw REST/stream payloads. |
| `DR_DATA_HOURS` | `24` for normalized observations, pools, checkpoints, and gaps. Do not increase past 24h without written CoinGecko archive permission. |
| `DR_COLLECTOR_ID` | `cloudflare-worker` in Worker config; matched against `collector_lease.owner`. |
| `DR_R2_ARCHIVE_ENABLED` | `0` (disabled/gated pending CoinGecko archive license confirmation). |
| `DR_WS_SECONDS` | Local-only (`6`s, `0–10`); Cloudflare production runs REST-only (`ws_coverage_mode: "out_of_band_sampled_only"`). |

## Production monitoring (Cloudflare)

Query the protected read-only `/health` endpoint (reads token from `.private/worker-status.token` without printing it):

```sh
uv run --locked python -c '
import httpx
from pathlib import Path
tok = Path(".private/worker-status.token").read_text().strip()
r = httpx.get("https://<private-ingest-worker>.workers.dev/health",
              headers={"Authorization": f"Bearer {tok}"}, timeout=15)
print(r.status_code); print(r.text)
'
```

Inspect live logs, D1 storage/query metrics, and safe aggregate SQL in Cloudflare D1:

```sh
# Live Worker execution logs (Ctrl+C to exit)
(cd worker && npx --no-install wrangler tail dead-reckoning-ingest)

# D1 database size, rows read/written (24h), region
(cd worker && npx --no-install wrangler d1 info dead-reckoning-ingest)

# Safe aggregate SQL checks (no market values or addresses)
(cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --command \
  "SELECT datetime(slot,'unixepoch') AS utc_slot,task,provider,rows_ok,invalid,missing FROM checkpoints ORDER BY slot DESC,task LIMIT 15;")
(cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --command \
  "SELECT reason,count(*) AS gaps FROM gaps GROUP BY reason;")
(cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --command \
  "SELECT datetime(at,'unixepoch') AS utc_at,provider,local_reserved_31d,local_consumed_200,local_uncertain,vendor_total_monthly,vendor_remaining_monthly,delta_reserved_vs_vendor FROM credit_reconciliation ORDER BY id DESC LIMIT 5;")
```

Monitor these health indicators:
- `stale` / `snapshot_stale` must be `false` (alerts if >30 minutes since last observation/snapshot).
- `lease.owner` must be `"cloudflare-worker"` and `expires_at` should match the last completed run (not stuck >120s in the future).
- `gaps_by_reason` and `volumes.rejected_rows` / `volumes.omitted_pools` should stay at 0; investigate any `missed_slots`, `omitted_from_batch`, or `provider_cooldown`.
- `credits.reserved_31d`, `credits.consumed_200_31d`, `credits.uncertain_31d`, and `credits.latest_reconciliation` track local budget ceilings vs CoinGecko's delayed `/key` meter.

## Deploying Worker updates and rotating secrets

```sh
# 1. Run full offline test suites (Python + both TypeScript Workers + lint + secret scan)
uv run --locked pytest -v
(cd worker && npm run typecheck && npm test)
(cd forecast-worker && npm run typecheck && npm test)
uvx --offline ruff check .
python3 ops/scan.py --history

# 2. Licensed ingestion Worker (dead-reckoning-ingest)
(cd worker && npx --no-install wrangler d1 migrations apply dead-reckoning-ingest --remote)
(cd worker && npx --no-install wrangler deploy)
(cd worker && npx --no-install wrangler secret put COINGECKO_API_KEY)
(cd worker && npx --no-install wrangler secret put DR_STATUS_TOKEN)

# 3. Independent forecasting Worker (dead-reckoning-forecast)
(cd forecast-worker && npx --no-install wrangler d1 migrations apply dead-reckoning-forecast --remote)
(cd forecast-worker && npx --no-install wrangler deploy)
(cd forecast-worker && npx --no-install wrangler secret put DR_FORECAST_TOKEN)
```

### Monitoring `dead-reckoning-forecast` and running local Phase 2 tools

```sh
# Protected /diagnostics on dead-reckoning-forecast
uv run --locked python -c '
import httpx
from pathlib import Path
tok = Path(".private/forecast-status.token").read_text().strip()
r = httpx.get("https://<private-forecast-worker>.workers.dev/diagnostics",
              headers={"Authorization": f"Bearer {tok}"}, timeout=15)
print(r.status_code); print(r.text)
'

# Live Worker logs & D1 metrics for forecast worker
(cd forecast-worker && npx --no-install wrangler tail dead-reckoning-forecast)
(cd forecast-worker && npx --no-install wrangler d1 info dead-reckoning-forecast)

# Local independent Solana Mainnet PumpSwap pilot (writes to .private/independent.sqlite)
uv run --locked python -m observatory.solana_pilot run

# Local offline Ed25519 Solana Memo v2 build & signature self-check (Devnet-only keypair)
node ops/solana_memo.mjs build-offline .private/devnet-signer.json "DR1|demo|1|0000000000000000000000000000000000000000000000000000000000000000|1800000000"
```

## Controlled cutover and state verification

The durable `collector_lease` table guarantees a single authoritative collector at any UTC slot:

```sh
# 1. Fence local SQLite immediately so local launchd cannot touch future slots
uv run --locked python -m observatory.migrate set-local-lease \
  --owner cloudflare-worker --active-from-slot <NEXT_SLOT_EPOCH> --fencing-token <N>

# 2. Export deterministic SQLite state to private SQL dump
uv run --locked python -m observatory.migrate export-sql \
  --out .private/d1-migration.sql \
  --owner cloudflare-worker --active-from-slot <NEXT_SLOT_EPOCH> --fencing-token <N>

# 3. Import into remote D1 and verify exact counts, identity hashes, content hashes, and checkpoints
(cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --yes --file ../.private/d1-migration.sql)
uv run --locked python -m observatory.migrate verify-d1 --db dead-reckoning-ingest

# 4. After 3 consecutive verified Cloudflare windows, disable local launchd WITHOUT deleting its plist
uv run --locked python ops/local_agent.py disable
```

## Rollback and recovery (Cloudflare -> Local MacBook)

If Cloudflare ingestion experiences an unrecoverable issue and authority must return to the local MacBook without duplicating observations or concealing gaps:

1. **Fence off Cloudflare D1 immediately** (increment `fencing_token`, transfer `owner` to `local-mac`):
   ```sh
   (cd worker && npx --no-install wrangler d1 execute dead-reckoning-ingest --remote --command \
     "UPDATE collector_lease SET owner='local-mac', fencing_token=fencing_token+1, active_from_slot=0, updated_at=unixepoch() WHERE id=1;")
   ```
2. **Export authoritative D1 state** to a private local SQL file before re-enabling local ingestion:
   ```sh
   (cd worker && npx --no-install wrangler d1 export dead-reckoning-ingest --remote --output ../.private/d1-rollback.sql)
   ```
3. **Backup local SQLite and restore reconciled state** into `.private/station.sqlite` (preserving all Cloudflare-collected slots, checkpoints, gaps, and credit reservations without duplication):
   ```sh
   cp .private/station.sqlite .private/station.sqlite.pre-rollback
   rm -f .private/station.sqlite .private/station.sqlite-wal .private/station.sqlite-shm
   sqlite3 .private/station.sqlite < .private/d1-rollback.sql
   uv run --locked python -m observatory.migrate set-local-lease --owner local-mac --active-from-slot 0
   uv run --locked python -m observatory status
   ```
4. **Re-enable the retained local `launchd` service** and confirm the next slot completes cleanly:
   ```sh
   uv run --locked python ops/local_agent.py enable
   launchctl print "gui/$(id -u)/com.elasticbanana.dead-reckoning"
   tail -n 20 .private/service.log
   ```

Any slots missed during an outage stay explicitly recorded as `missed_slots` in `gaps` — never backfill or fabricate missing real-time windows.

## Local research workbench

Local Python + DuckDB tooling remains intact for analysis, synthetic testing, and bounded manual audits:

```sh
uv sync --locked
uv run --locked pytest -v
uv run --locked python -m observatory status
uv run --locked python -m observatory export
```

Local `launchd` service commands (plist lives at `~/Library/LaunchAgents/com.elasticbanana.dead-reckoning.plist`):
- `uv run --locked python ops/local_agent.py disable` — unloads and disables without deleting plist (production default).
- `uv run --locked python ops/local_agent.py enable` — re-enables retained plist for rollback.
- `uv run --locked python ops/local_agent.py install` — installs/bootstraps on a fresh macOS host.
- `uv run --locked python ops/local_agent.py stop` — unloads and deletes plist permanently.

## Retention, expiry and deletion

Both Cloudflare D1 and local SQLite prune expired data on every tick (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`) while retaining the `requests` and `credit_reconciliation` budget ledgers for 32 days and `collector_lease` indefinitely.

At `2027-01-01T00:00:00Z`, the first tick executes `expire_promotion` / `expirePromotionD1`, erasing mixed-source observations, pools, raw blobs, response metadata, stream events, checkpoints, gaps, and health once, then halting unless a successor Demo key is configured.

If CoinGecko revokes access or requests full deletion:
1. Fence off both collectors (`local_agent.py disable`, delete or update Cloudflare Cron Trigger).
2. Local purge (preserves 32-day budget ledger):
   ```sh
   uv run --locked python -m observatory purge --confirm-delete-observations
   rm -f .private/d1-migration.sql .private/d1-rollback.sql
   ```
3. Cloudflare purge (required to clear D1 Time Travel recovery snapshots):
   ```sh
   (cd worker && npx --no-install wrangler secret delete COINGECKO_API_KEY)
   (cd worker && npx --no-install wrangler d1 delete dead-reckoning-ingest)
   ```
4. Remove `.env` credentials, verify zero retained rows, and audit independent backups separately.

Before any public release, run `python3 ops/scan.py --history` and inspect `git status --short --ignored`.
