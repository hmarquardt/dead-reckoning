# Phase 0 completion report · 2026-12-01 UTC

Phase 0 delivered a working private Solana market observatory, an empirically verified CoinGecko capability matrix, a versioned prospective research and forecast protocol, and automated local durability, budget, and secret-hygiene controls. Prospective collection is live and running unattended on the commissioned local host.

## Commissioning and observed collection

The private local station was commissioned on `2026-12-01 UTC` under macOS `launchd` (`com.elasticbanana.dead-reckoning`, `StartInterval=60`). The first two quarter-hour windows ran keyless before the Analyst credential was verified; subsequent windows run authenticated against `pro-api.coingecko.com`.

| UTC slot | Provider | Tasks completed | Rows stored | Invalid / missing | Enrollment note |
|---|---|---|---|---|---|
| `2026-12-01 19:30:00` | `public` | `discovery`, `batch-309238980ff298da` | 20 + 2 | 0 / 0 | Commissioning pilot (`pilot=1`): 20 unseen pools (3 `mid`, 17 `unknown`), 2 selected (1 `mid`, 1 `unknown`). |
| `2026-12-01 19:45:00` | `public` | `discovery`, `batch-309238980ff298da` | 20 + 2 | 0 / 0 | 20 unseen pools (3 `low`, 16 `mid`, 1 `unknown`); both pilot pools re-observed. |
| `2026-12-01 20:00:00` | `pro` | `discovery`, `batch-309238980ff298da` | 20 + 2 | 0 / 0 | 20 unseen pools (2 `high`, 10 `low`, 8 `mid`); both pilot pools re-observed on Pro. |
| `2026-12-01 20:15:00` | `pro` | `discovery`, `batch-309238980ff298da` | 20 + 2 | 0 / 0 | Unattended `launchd` Pro tick (`20:15:32 UTC`); 20 unseen pools (2 `high`, 5 `low`, 13 `mid`); `response_meta` recorded. |

Observed operational totals as of `2026-12-01T20:16:14Z`:

- **Pools discovered:** 80 distinct Solana pools across 4 slots (100% page-1 turnover between 15-minute frames), distributed across `pump-fun` (64), `meteora-dbc` (5), `meteora-damm-v2` (5), `pumpswap` (4), `stonkfun` (1), and `raydium-launchlab` (1).
- **Selected panel:** 2 pilot pools continuously re-observed across all 4 slots (0 omissions, 0 rejected rows, 0 recorded gaps). The first non-pilot 4-hour block lottery (`block=124733`, seeded offset 2, supplemental page 10) is scheduled for `2026-12-01T20:30:00Z`.
- **Normalized observations:** 88 rows in `.private/station.sqlite` (143,360 bytes, WAL truncated to 0 bytes) and replicated to `.private/parquet/1796083200.parquet` (88 rows, 13,334 bytes, Zstd compressed).
- **Raw cache:** 8 compressed REST response blobs totaling 29,591 bytes (range 1,128–6,569 bytes), bounded by `DR_RAW_HOURS=6`.
- **WebSocket samples:** 3 persisted stream events (1 `OnchainTrade` / G2 from 5 frames; 2 `OnchainPoolStats` / G5 from 7 frames) captured during the authenticated audit window.
- **LaunchAgent health:** `com.elasticbanana.dead-reckoning` active with 32 completed invocations, `last exit code = 0`, and empty `.private/errors.log`.

## API verification and credit accounting

Authenticated (`pro-api.coingecko.com`), keyless (`api.geckoterminal.com`), fixed-control, depth-walk, and meter-calibration probes all completed and wrote schema/coverage summaries to `.private/audit-*.json` (summarized in [API_CAPABILITIES.md](API_CAPABILITIES.md)).

- **Account entitlement:** Plan `Other`, 500 requests/minute, 500,000 credits/month. The `account_remaining` headroom guard recorded `500,000` at `19:47:41Z`; subsequent meter reads reported `499,974` (`19:51:41Z`, 26 calls) and `499,965` (`20:00:46Z`, 35 calls, unchanged across three rapid reads confirming meter lag).
- **Local conservative ledger (`reserved_31d`):** 139 total reserved units across 77 requests in the rolling 31-day window:
  - `pro` REST (`200`): 46 attempts / 46 reserved units (26 main audit REST probes, 11 fixed/depth controls, 4 meter calibration calls, 1 headroom check, 2 scheduled `discovery`, and 2 scheduled `snapshot`).
  - `pro` WebSocket (`data`): 2 attempts / 64 reserved units (conservative 32-unit reservation per channel for `OnchainTrade` and `OnchainPoolStats`).
  - `public` keyless: 29 attempts / 29 reserved units (25 audit probes — 13 HTTP 200, 11 HTTP 401 on paid-only routes, 1 HTTP 429 during initial unpaced probing — plus 2 `discovery` and 2 `snapshot` commissioning calls).
- **Budget headroom:** 139 of 1,200 daily reserved limit (11.6%) and 139 of 30,000 rolling 31-day local allocation (0.46%).

## Verification and security hygiene

- **Offline test suite:** 26/26 tests pass in `tests/test_station.py` (stratified sampling, replay idempotency, schema rejection, partial-write rollback, killed-writer SQLite WAL recovery, credit/rate/demo budget caps, concurrent reservation atomicity, retry/429 cooldown, auth header isolation, stream deduplication, Parquet export and retention pruning, purge preserving the budget meter, promotion-expiry cutover, offline forecast as-of cutoff and canonical digest/reveal verification, and backward OHLCV/PnL pagination controls).
- **Static checks:** `ruff check` and `ruff format --check` pass across all tracked Python files.
- **Secret and artifact hygiene:** Local pre-commit hook (`core.hooksPath=.githooks`) is active; `python3 ops/scan.py --history` passes across all indexed and historical blobs with zero findings. FileVault is enabled, `.env` is mode `0600` containing only `COINGECKO_API_KEY`, `.private/` is mode `0700`, and both `.env` and `.private` are excluded from Time Machine (`tmutil isexcluded`).
- **Scope guardrails:** No public deployment, no remote Git push, no new infrastructure spend, no Cloudflare resources provisioned, and no Solana signing or trading paths implemented.

## Open conditions before Phase 1 publication

1. **CoinGecko licensing clarifications ([DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)):** Working retention remains capped at 6 hours raw and 24 hours normalized (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`) until CoinGecko clarifies longitudinal archive rights (needed for 72-hour and 30-day cohorts), publishable aggregate scope, zero-retention AI inference eligibility, and post-expiry retention of forecast commitments.
2. **Host continuity:** The macOS `launchd` station runs only while logged in and awake. Sleep or logout creates recorded `missed_slots` gaps. Migrate to an approved always-on encrypted Linux host (using the cutover procedure in [RUNBOOK.md](RUNBOOK.md)) or port REST collection to Cloudflare Workers Cron + D1 before extended longitudinal study.
3. **Retrospective coverage bounds:** On the fixed Raydium SOL/USDC control, daily OHLCV backward paging reached April 30, 2026 (216 daily candles total); older 2022/2024 windows and 365-day historical trades returned empty arrays with HTTP 200. Longitudinal survival claims must therefore rest on prospective observations rather than assumed multi-year backfills.
4. **First non-pilot enrollment verification:** Confirm after `2026-12-01T20:30:00Z` that block `124733` executes the first non-pilot stratified enrollment and `discovery-page-10` fetch without error, expanding the tracked panel beyond the two commissioning pilot pools.
5. **Phase 0 review gate:** Keep the repository local and private until Phase 0 review authorizes public publication and Phase 1 execution. See [HANDOFF.md](HANDOFF.md) for full operational context and the recommended Phase 1 build sequence.
