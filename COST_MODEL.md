# Cost and capacity · 2026-12-01 (updated Phase 0.5)

## CoinGecko API credit budget and reconciliation

The account reports 500,000 monthly credits and 500 requests/minute. Both local Python and the production Cloudflare Worker enforce **1,200 reserved credits per UTC day**, **30,000 in any rolling 31 days**, and **10 attempts per rolling minute** (`DR_DAILY_CREDITS=1200`, `DR_MONTHLY_CREDITS=30000`, `DR_PER_MINUTE=10`). That leaves at least 470,000 of the advertised monthly allocation outside this collector's ceiling.

Credit accounting distinguishes three quantities in both `observatory status` and the Worker's `/health` endpoint:
- **Reserved (`reserved_31d`):** Conservative upper bound counted atomically before every attempt (includes retries, 4xx/5xx, and conservative 32-unit WS reservations). Used for hard local budget enforcement.
- **Consumed (`consumed_200_31d`):** Confirmed HTTP 200 REST responses (plus `stream_reserved_31d` for confirmed WebSocket samples, billed by CoinGecko at 0.1/response rather than 32).
- **Uncertain (`uncertain_31d`):** Requests in `reserved`, `transport`, or `expired_before_send` state where vendor billing is ambiguous (e.g. crash or network timeout before response). Kept conservatively in `reserved_31d`.
- **Vendor reconciliation (`credit_reconciliation`):** Every hourly `/key` headroom check logs local reserved/consumed/uncertain counts alongside CoinGecko's delayed `current_total_monthly_calls`, `api_key_current_total_monthly_calls`, and `current_remaining_monthly_calls`.

### Sustainable CoinGecko REST cadence (Cloudflare production)

Let `P` be concurrent selected pools and `B = ceil(P / 20)`. Because WebSocket sampling is decoupled from the Cloudflare Cron Trigger (`ws_coverage_mode: "out_of_band_sampled_only"`), one normal Pro REST day executes:
- `96` first-page discovery calls (`*/15 * * * *`)
- `6` supplemental lottery-page calls (1 per 4-hour block on Pro)
- `96 * B` batched multi-pool snapshot calls
- `~24` hourly `/key` headroom + credit reconciliation calls

The daily Cloudflare REST estimate is **`126 + 96B`** credits/day (before retries or manual audits). Adding out-of-band 6-hour WS sampling (8 × 32 reserved) would add 256 conservative reserved units/day (`382 + 96B`).

| Scenario | Daily REST credits | Rolling 31-day credits | Implication |
|---|---|---|---|
| Current pilot (`P=8`, `B=1`) | 222 / day | 6,882 / 31d | 18.5% of daily cap, 22.9% of 31d cap, 1.38% of 500k plan. |
| 24h rolling study (`P=48`, `B=3`) | 414 / day | 12,834 / 31d | Comfortably fits caps with room for retries and Phase 1 forecasting. |
| Extended archive (`P=192`, `B=10`) | 1,086 / day | 33,666 / 31d | Slightly exceeds 30,000/31d local cap at 15m snapshots; shifting snapshots to 30m (`48B`) drops to 606/day (18,786/31d). |
| Demo successor (`P<=20`, `B=1`) | 192 / day | 5,952 / 31d | Fits Demo hard ceilings (300/day, 8,000/31d); no paid supplemental pages. |

For cost per tracked mint at `P=48` (~40 distinct mints), `414 / 40 = 10.35` credits/mint-day (or `16.75` including out-of-band WS reservations). At the listed $129/mo Analyst renewal (500,000 calls), amortized accounting allocation is ~$0.0027/mint-day at full plan utilization. The promotional grant has $0 subscription cost through `2026-12-31T23:59:59Z`.

## Verified Cloudflare entitlements and incremental infrastructure costs

Account inspection (`<cloudflare-account-id>`) confirmed an existing **Cloudflare Workers Paid** subscription (`$5/mo` existing base plan already active with 7 prior D1 databases, 8 R2 buckets, Queues, and Workflows enabled). **Zero paid upgrades, domain purchases, or additional subscriptions were added.**

Measured live footprint of `dead-reckoning-ingest` on Window 1 (`2026-12-01T20:45:00Z`, `P=8`):
- **Worker bundle:** 39.04 KiB uncompressed (10.47 KiB gzip), **1 ms startup time**, ~1.83s wall-clock (predominantly CoinGecko HTTP wait, <5 ms CPU).
- **D1 database size (`dead-reckoning-ingest`, ENAM):** 299 kB after 8 slots (180 pools, 220 observations, 17 compressed raw blobs).
- **Measured D1 rows written per 15-minute slot (`P=8`, 3-window average):** **125 rows written/slot** including SQLite/D1 index updates (`1,358` total rows written minus `983` initial migration import = `375` rows across 3 live Cloudflare windows).
- **Measured D1 rows read per slot + health telemetry:** ~1,650 rows read/slot (including health queries).

### Projected monthly Cloudflare usage vs existing Paid plan inclusions

| Metric | Paid plan included monthly | Pilot (`P=8`, `B=1`) | Rolling study (`P=48`, `B=3`) | Extended (`P=192`, `B=10`) | Projected incremental cost |
|---|---|---|---|---|---|
| Worker invocations (96 cron/day + ~30 health/day) | 10,000,000 | ~3,900 (0.04%) | ~3,900 (0.04%) | ~3,900 (0.04%) | **$0.00 / mo** |
| Worker CPU time (~5 ms/tick) | 30,000,000 ms | ~15,000 ms (0.05%) | ~25,000 ms (0.08%) | ~60,000 ms (0.20%) | **$0.00 / mo** |
| D1 rows written (incl. index overhead) | 50,000,000 | ~375,000 (0.75%) | ~780,000 (1.56%) | ~2,400,000 (4.80%) | **$0.00 / mo** |
| D1 rows read | 25,000,000,000 | ~5,000,000 (0.02%) | ~10,000,000 (0.04%) | ~25,000,000 (0.10%) | **$0.00 / mo** |
| D1 storage (24h rolling working cache) | 5 GB total (10 GB/DB max) | <2 MB (0.04%) | ~8–15 MB (0.3%) | ~30–60 MB (1.2%) | **$0.00 / mo** |
| R2 storage (currently gated/disabled) | 10 GB-mo free; 1M Class A, 10M Class B | 0 bytes | 0 bytes (or <50 MB/mo if archive licensed) | 0 bytes (or <250 MB/mo if licensed) | **$0.00 / mo** |

**Bottom line:** Across pilot (`P=8`), rolling (`P=48`), and extended (`P=192`) scales, projected **incremental Cloudflare cost is $0.00/month** on the existing account (every metric stays below 5% of included Workers Paid allowances).

## Storage sizing notes

- At `P=8` (6 slots), D1 is `0.25 MB` and local SQLite pre-cutover (5 slots) was `0.15 MB` (`136` observations exported to `16 KiB` Zstd Parquet).
- With `DR_RAW_HOURS=6` and `DR_DATA_HOURS=24`, D1 working-set size plateaus well below `15 MB` at `P=48`.
- If CoinGecko later approves a licensed 31-day private archive, allow ~93–236 MB/month raw + normalized (or ~10–40 MB/month compressed Parquet in R2), still well inside the 5 GB D1 / 10 GB R2 free allowances.
- Phase 1 AI inference and Solana transaction fees will be budgeted separately upon approval.
