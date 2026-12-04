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

| Cloudflare resource | Paid plan monthly inclusion | Ingest Pilot (`P=8`) | Ingest Phase 1 target (`P=100`, 15m) | Independent Forecast Worker (`dead-reckoning-forecast`) | Combined Incremental Cost |
|---|---|---|---|---|---|
| Worker invocations | 10,000,000 | ~3,900 (0.04%) | ~3,900 (0.04%) | ~3,200 (0.03%) | **$0.00 / mo** |
| Worker CPU time | 30,000,000 ms | ~15,000 ms (0.05%) | ~40,000 ms (0.13%) | ~18,000 ms (0.06%) | **$0.00 / mo** |
| D1 rows written | 50,000,000 | ~375,000 (0.75%) | ~1,320,000 (2.64%) | ~220,000 (0.44%) | **$0.00 / mo** |
| D1 rows read | 25,000,000,000 | ~5,000,000 (0.02%) | ~15,000,000 (0.06%) | ~2,500,000 (0.01%) | **$0.00 / mo** |
| D1 storage | 5 GB total | <1.5 MB (0.03%) | ~2.7 MB (0.05%) | <5 MB (0.10%) | **$0.00 / mo** |
| R2 storage (gated) | 10 GB-mo free | 0 bytes | 0 bytes | 0 bytes | **$0.00 / mo** |

### 3.1 Licensing activation (ticket #26850) storage projection

Authorized longitudinal retention adds one private R2 bucket and/or the local
`.private/archive.sqlite`. Projections at the **100-pool target** (the existing
ceiling — no panel or credit change):

| Driver | Per day | Per 31 days | Plan inclusion | Incremental cost |
|---|---|---|---|---|
| Archived normalized observations (`96` slots × `100` pools) | 9,600 rows | 297,600 rows | — | — |
| Checkpoints + pools + gaps | ~700 rows | ~21,600 rows | — | — |
| **Total archived rows** | **≈10,300** | **≈319,000** | — | — |
| R2 Class A operations (one chunk per tick) | 96 | 2,976 | 1,000,000 / mo | **$0.00** |
| R2 storage, uncompressed NDJSON (≈130 B/row) | ≈1.3 MB | **≈41 MB** | 10 GB-mo free | **$0.00** |
| Local SQLite (≈150 B/row, mirrors R2) | ≈1.5 MB | **≈48 MB** | local disk | **$0.00** |
| D1 storage impact | **0 bytes** | **0 bytes** | archive lives outside D1 | **$0.00** |
| CoinGecko credits | 606 | 18,786 | caps 1,200/day · 30,000/31d | **$0.00** |

Worst case is bounded by the unchanged ceilings (`1,200` credits/day,
`30,000`/31 days). Even at full saturation the panel cannot exceed 606 credits/day
because batching caps at 5 batches per 15-minute slot, so licensing activation needs
**no** plan change and adds **$0.00** incremental cost.

## 4. Phase 2 Proof of Signal, Solana RPC & AI inference economics

| External cost surface | Phase 2 configuration | Hard cap / safeguard | Projected spend |
|---|---|---|---|
| **Solana Mainnet RPC** (authenticated free-tier provider endpoint, encrypted secret `SOLANA_RPC_URL`) | Direct PumpSwap AMM collector (`dead-reckoning-forecast`) with snapshot-first reservation, backpressure and a persisted circuit breaker that refuses public/keyless hosts | `DR_MAX_RPC_CALLS_PER_TICK="20"`, weighted credits `DR_RPC_CREDITS_PER_TICK="40"` (8 calls / 16 credits reserved for txcov/v1 coverage) / `DR_RPC_DAILY_CREDITS="5000"` / `DR_RPC_MONTHLY_CREDITS="100000"` (`<= 1,152` calls/day ≈ 1,152 credits/day — under 3 % of a 1M-credit free monthly entitlement), `DR_MAX_POOLS_TRACKED="20"` | **$0.00 / mo** |
| **Public Observatory Worker (`dead-reckoning-web`)** | Static assets + edge publication validator (`web/`, zero D1/R2 queries) | Included in Workers Paid `10M` req/mo; static assets billed at `$0` | **$0.00 / mo** |
| **Solana Devnet Attestation** (`api.devnet.solana.com`) | Cloudflare-side Ed25519 Memo v2 lane (`forecast-worker/src/attestation.ts`) plus local reference implementation (`ops/solana_memo.mjs`) | Mainnet hard-blocked in code (`mainnet_submission_prohibited` / `PermissionError`); one transaction per commitment, free Devnet SOL only | **$0.00 / mo** |
| **Tier 1 & Tier 2 Forecasters** | Deterministic baselines, EWMA, logistic regression, KM survival | In-process CPU only | **$0.00 / mo** |
| **Tier 3 AI Agent Inference** (OpenAI, Gemini, Anthropic, DeepSeek) | Provider-agnostic adapters implemented & offline-tested | `DR_AI_BUDGET_USD_DAY="0"` in production; `daily_budget_usd` cap in Python converts over-budget calls to `daily_inference_budget_exhausted` abstentions | **$0.00 / mo** (until budget approved) |

Illustrative reference unit cost if Tier 3 zero-shot AI inference is later enabled on `independently_sourced_evidence` (~450 input tokens + ~40 output tokens per challenge):
- Low-cost tier (e.g., `gpt-4o-mini`, `gemini-2.5-flash`, `deepseek-chat`): `~$0.0001–$0.0002` per forecast (`~$0.05–$0.10/day` for 20 challenges × 24 hourly rounds).
- Mid tier (e.g., `claude-haiku-4-5`): `~$0.0006` per forecast (`~$0.29/day` for 480 forecasts/day).

**Total projected incremental Phase 2 infrastructure, RPC, chain, and AI cost: $0.00/month.**
