# Instrument architecture · decision record v1.2 (Phase 1)

Dead Reckoning separates **autonomous private ingestion** (Cloudflare Workers + D1), the **local Market Ecology & Proof of Signal analytical engine** (Python + DuckDB/Parquet), and the **future public presentation layer** (a separate read-only Worker at `https://deadreckoning.elasticbanana.com`).

```mermaid
flowchart LR
  A[CoinGecko REST] --> W[Cloudflare Worker: dead-reckoning-ingest]
  W --> D1[(Private D1: dead-reckoning-ingest)]
  W --> H[Protected /health & /diagnostics]
  D1 -. licensed archive gate: disabled .-> R2[(Private R2)]
  D1 -. authorized read/pull .-> L[Local Python Market Ecology Engine]
  L --> ID[identity.py + sampling.py]
  ID --> LC[lifecycle.py v1.1]
  LC --> AN[analytics.py KM / transitions / proxies]
  LC --> FE[features.py v1.0 PIT]
  FE --> FC[forecast.py contract + resolver]
  FC -. Phase 2 digest only .-> S[Solana Memo receipt]
  AN -. publication review .-> U[Separate Public Worker: deadreckoning.elasticbanana.com]
```

## Layer ownership and interfaces

| Layer | Modules / Resources | Ownership and boundaries |
|---|---|---|
| Raw working cache | D1 `raw` (zlib BLOBs, 6h TTL); local `.private/` | Compressed REST payloads only; no raw export endpoint; `*.sql` migration artifacts auto-pruned at 6h. |
| Operational normalized | D1 `pools`, `observations`, `checkpoints`, `gaps`, `requests`, `response_meta`, `health`, `cooldown`, `collector_lease`, `credit_reconciliation` | Authoritative 15-minute REST ingestion (`dead-reckoning-ingest`, region `ENAM`), 24h rolling retention, atomic `db.batch()` commits, monotonic `collector_lease` fencing. |
| Private diagnostics | Worker `GET /health` & `GET /diagnostics`; CLI `observatory/diagnostics.py` | Protected by constant-time `Bearer DR_STATUS_TOKEN` (`401`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store`). Aggregate telemetry only — zero raw licensed addresses or prices exposed. |
| Population & sampling | `observatory/identity.py`, `observatory/sampling.py` | Explicit 8-level hierarchy (`Network -> TokenMint -> TradingPool -> Observation -> CohortMembership -> LifecycleEvent`), canonical quote/DEX classification, impersonation/collision checks, mint-level deduplication, sampling coverage audit, and 100/250/500 capacity modeling. |
| Lifecycle engine | `observatory/lifecycle.py` (`lifecycle/v1.1`) | Deterministic 10-state chronological state machine with multi-slot persistence, hysteresis buffers, strict gap safety (missing data never triggers dormancy/collapse), independent flags, and human-readable explanations. |
| Market ecology analytics | `observatory/analytics.py` | Kaplan–Meier survival (delayed entry, Greenwood SE, Kalbfleisch–Prentice log-log 95% CIs, censoring bounds, 0.5×/2× cutoff sweeps), age-conditioned survival, recurrent transition matrices with Wilson CIs, HHI/Gini concentration, DEX comparisons, turnover, and explicitly labeled USD co-movement migration proxies. |
| Features & forecast contract | `observatory/features.py` (`features/v1.0`), `observatory/forecast.py` | Strict receipt-time cutoff (`origin_utc - 120s`, 20m freshness), 7 targets × 4 horizons with retention-resolvability guard, canonical salted SHA-256 commitment/reveal, and Brier/clipped log loss scoring ([FORECAST_PROTOCOL.md](FORECAST_PROTOCOL.md)). |
| Research distillation & provider independence | `observatory/distill.py` (`research-artifact/v1.0`, `daily-reckoning/v1.0`), `observatory/provider.py` | Streaming online moments/histograms, cohort survival risk tables, transition accumulators, incremental forecast calibration, explicit 5-class `RetentionAuthorization` gating, *The Daily Reckoning* dated publication builder with anti-circumvention guards, and provider-independent `ObservationProvider` (`CoinGeckoProviderAdapter` vs `SolanaRpcProviderAdapter`). |
| Presentation (Phase 2+) | Separate Worker bound to `https://deadreckoning.elasticbanana.com` | Independently scoped bindings, zero CoinGecko secrets, read-only allowlisted aggregate projection (`>=10` mint suppression floor). Not deployed in Phase 1. |

## Runtime and parity architecture

- **Ingestion runtime:** Zero-dependency TypeScript Worker (`worker/`, V8 native, **1 ms startup**, **45.75 KiB upload / 12.29 KiB gzip**) rather than Pyodide Python Workers (where `sqlite3`, `fcntl`, `httpx`, and `duckdb` still require rewriting async D1/fetch bindings).
- **Cross-language parity:** `observatory/` (Python) remains the canonical behavioral reference and local DuckDB/Parquet research workbench. Shared synthetic fixtures (`tests/parity_fixtures.json`) verify bit-for-bit identical SHA-256 `rank()`, 4-hour block lotteries, supplemental pages, pool schema parsing, deterministic `DR_STRATUM_QUOTA` + `DR_MAX_MONITORED_POOLS` selection, and `batch-<16 hex>` task keys across both `pytest` (36 tests) and Node `node:sqlite` Worker tests (11 tests).

## Concurrency, expansion, WebSockets, and independent sources

- **Fencing & expansion:** `collector_lease` prevents dual collectors. `DR_STRATUM_QUOTA="2"` and `DR_MAX_MONITORED_POOLS="100"` conservatively expand the active monitored panel toward ~100 pools while keeping 15-minute cadence and `1,200/day` + `30,000/31d` credit ceilings unchanged.
- **Outbound WebSockets:** Cloudflare Durable Objects WebSocket Hibernation supports only incoming server-accepted sockets (`ctx.acceptWebSocket()`), not outgoing client sockets. Production Cloudflare ingestion stays REST-only (`ws_coverage_mode: "out_of_band_sampled_only"`).
- **Independent Solana onchain provenance (evaluated Phase 1.1):** Public Solana RPC (`api.mainnet-beta.solana.com`) and dedicated RPCs (Helius/Shyft) were evaluated as complementary chain-native sources (mint birth via `getSignaturesForAddress`, SPL authorities via `getAccountInfo`). CoinGecko remains the central normalized multi-DEX source for the hackathon; any future chain-native enrichment will use a strictly separate `independent_onchain` provenance tier ([DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)).
