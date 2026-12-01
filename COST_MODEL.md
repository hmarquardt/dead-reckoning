# Cost and capacity · 2026-12-01 (updated Phase 1)

## 1. CoinGecko credit accounting & reconciliation

Vendor account entitlement: **500,000 credits/month**, **500 requests/minute** (`plan: Other`). Both local Python and Cloudflare Worker enforce hard local ceilings of **`1,200` reserved credits/UTC day**, **`30,000` per rolling 31 days**, and **`10` requests/minute** — unchanged in Phase 1.

Aligned credit reconciliation (`observatory/sampling.py:reconcile_credits` and D1 `credit_reconciliation`) separates:
- **Reserved (`reserved_31d`):** Atomic pre-attempt upper bound used for hard cap enforcement.
- **Consumed (`consumed_200_31d`):** Confirmed HTTP 200 REST responses.
- **Stream reserved (`stream_reserved_31d`):** Out-of-band WebSocket audit reservations (32 conservative units each; vendor bills 0.1/response).
- **Uncertain (`uncertain_31d`):** Interrupted/transport/expired-before-send attempts (currently `0`).
- **Vendor-reported (`vendor_total_monthly`, `vendor_remaining_monthly`):** Hourly `/key` snapshots (last verified at `2026-12-01T21:00:50Z`: `50` vendor monthly calls / `499,950` remaining vs `116` Pro local reserved [`52` HTTP 200 + `64` WS, `0` uncertain], `+66` conservative safety margin).

## 2. Bounded collection capacity scenarios (100, 250, and 500 monitored pools)

Computed programmatically in `observatory/sampling.py:capacity_scenarios()` using measured Phase 0.5/1 footprints (Cloudflare REST-only: `96` discovery + `6` 4h-lottery supplemental + `24` hourly `/key` = `126` base credits/day + `snaps_per_day * ceil(P/20)` snapshot batch calls):

| Target pools (`P`) | Batches (`ceil(P/20)`) | Snapshot cadence | CoinGecko credits / day | CoinGecko credits / 31d | Fits 1,200/d & 30,000/31d? | Est. D1 writes / 31d (incl. indexes) | Est. D1 24h size | Max subreq / tick | Est. Worker wall / CPU |
|---|---|---|---|---|---|---|---|---|---|
| **Current pilot (`P=8`)** | 1 | 15 min | **222** (18.5%) | **6,882** (22.9%) | **Yes** | ~375k (0.75%) | 0.3–1.2 MB | 4 | 1.3–2.6s / ~4 ms |
| **`P = 100` (Phase 1 target)** | **5** | **15 min** | **606** (50.5%) | **18,786** (62.6%) | **Yes** | **~1.32M** (2.6%) | **~2.7 MB** | **8** | **~4.0s / ~12 ms** |
| `P = 250` | 13 | 15 min | 1,374 (114.5%) | 42,594 (142.0%) | **No (exceeds both)** | ~3.11M (6.2%) | ~6.4 MB | 16 | ~8.4s / ~26 ms |
| **`P = 250` (bounded)** | **13** | **30 min** | **750** (62.5%) | **23,250** (77.5%) | **Yes** | **~1.62M** (3.2%) | **~4.4 MB** | **16** | **~8.4s / ~26 ms** |
| `P = 500` | 25 | 15 min | 2,526 (210.5%) | 78,306 (261.0%) | **No (exceeds both)** | ~6.08M (12.2%) | ~12.4 MB | 28 | ~15.0s / ~48 ms |
| `P = 500` | 25 | 30 min | 1,326 (110.5%) | 41,106 (137.0%) | **No (exceeds both)** | ~3.11M (6.2%) | ~8.2 MB | 28 | ~15.0s / ~48 ms |
| **`P = 500` (bounded)** | **25** | **60 min** | **726** (60.5%) | **22,506** (75.0%) | **Yes** | **~1.62M** (3.2%) | **~6.2 MB** | **28** | **~15.0s / ~48 ms** |

### Conservative Phase 1 expansion decision (`P -> ~100`)

- **Enabled in `worker/wrangler.jsonc`:** `DR_STRATUM_QUOTA="2"` and `DR_MAX_MONITORED_POOLS="100"` while keeping **15-minute cadence**, **4-hour block lottery**, and **1,200/day & 30,000/31d ceilings completely unchanged**.
- With 2 deterministic SHA-256 winners per non-empty stratum per lottery page (capped hard at `100` active monitored pools), the active panel will expand conservatively from `8` pools toward `~66–100` pools over 24 hours (`<=5` batches/slot, **`<=606` credits/day**, **`<=18,786` credits/31d** — leaving >37% monthly headroom for retries, audits, and Phase 2 work).
- Expanding to `250` or `500` monitored pools requires either lowering snapshot frequency (30m / 60m) or obtaining approval to raise local credit ceilings, and is **not** activated in Phase 1.

## 3. Verified Cloudflare entitlements & incremental infrastructure cost

Account `<cloudflare-account-id>` runs an existing **Workers Paid** subscription (`$5/mo` base already active; zero upgrades, zero domain purchases, zero new subscriptions).

Live measured footprint after 9 slots (`200` pools, `248` observations, `328 kB` D1 DB, Worker `45.75 KiB` / `12.29 KiB` gzip, `1 ms` startup):

| Cloudflare resource | Paid plan monthly inclusion | Pilot (`P=8`) | Phase 1 target (`P=100`, 15m) | Bounded `P=500` (60m) | Incremental cost |
|---|---|---|---|---|---|
| Worker invocations | 10,000,000 | ~3,900 (0.04%) | ~3,900 (0.04%) | ~3,900 (0.04%) | **$0.00 / mo** |
| Worker CPU time | 30,000,000 ms | ~15,000 ms (0.05%) | ~40,000 ms (0.13%) | ~100,000 ms (0.33%) | **$0.00 / mo** |
| D1 rows written | 50,000,000 | ~375,000 (0.75%) | ~1,320,000 (2.64%) | ~1,620,000 (3.24%) | **$0.00 / mo** |
| D1 rows read | 25,000,000,000 | ~5,000,000 (0.02%) | ~15,000,000 (0.06%) | ~30,000,000 (0.12%) | **$0.00 / mo** |
| D1 storage (24h rolling) | 5 GB total | <1.5 MB (0.03%) | ~2.7 MB (0.05%) | ~6.2 MB (0.12%) | **$0.00 / mo** |
| R2 storage (gated) | 10 GB-mo free | 0 bytes | 0 bytes | 0 bytes | **$0.00 / mo** |

**Projected incremental Cloudflare infrastructure cost across all evaluated scenarios: $0.00/month.**
