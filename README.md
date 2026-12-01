# Dead Reckoning

**Every token has a life expectancy. Every prediction has a receipt.**

Elastic Banana's Solana Market Ecology Observatory studies token emergence, growth, decline, liquidity migration, dormancy, collapse, and revival prospectively. Proof of Signal compares AI agents against statistical baselines on identical frozen point-in-time evidence with cryptographic Solana attestations.

Dead Reckoning runs two physically isolated private Cloudflare Workers + D1 databases — `worker/` (`dead-reckoning-ingest`, licensed CoinGecko REST collection under strict 6h raw / 24h normalized TTL) and `forecast-worker/` (`dead-reckoning-forecast`, independent Solana Mainnet PumpSwap AMM collection and autonomous Proof of Signal forecasting with zero CoinGecko dependency) — alongside the local Python + DuckDB research workbench (`observatory/`).

## Run locally

Use Python 3.11+ (`uv`) and Node 22+ on macOS or Linux. All three test suites (71 tests total) run completely offline with synthetic fixtures and shared cross-language parity vectors.

```sh
uv sync --locked
uv run --locked pytest -q
(cd worker && npm install && npm run typecheck && npm test)
(cd forecast-worker && npm install && npm run typecheck && npm test)
(cd web && npm install && npm run typecheck && npm test)
uv run --locked python -m observatory.publish --out web/public/bundles
```

Operational deployment, protected `/health` and `/diagnostics` monitoring, rollback to the retained macOS `launchd` service, and deletion procedures are in [RUNBOOK.md](RUNBOOK.md).

## How CoinGecko API is used

New Solana pool pages supply the prospective market ecology frame every 15 minutes UTC. Seeded stratified sampling across 4-hour blocks (with supplemental Pro pages 2–10, `DR_STRATUM_QUOTA=2`, capped at `DR_MAX_MONITORED_POOLS=100`) includes small and missing-liquidity pools without minimum-volume or trending filters. Batched multi-pool REST calls re-observe the selected panel. Hourly `/key` checks guard account headroom and reconcile local reservations against vendor-reported usage. Account-specific evidence is in [API_CAPABILITIES.md](API_CAPABILITIES.md).

## How Solana is used

1. **Independent onchain evidence (`observatory/solana_pilot.py`, `forecast-worker/src/pumpswap.ts`):** Direct finalized Solana Mainnet JSON-RPC collection of **PumpSwap AMM** (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`) pools, Anchor binary account decoding, outer + inner CPI transaction classification, and native SPL vault reserve tracking (`independently_sourced_evidence`, strictly separated from CoinGecko data).
2. **Cryptographic forecast receipts (`observatory/attestation.py`, `ops/solana_memo.mjs`):** Salted canonical SHA-256 forecast commitments, `0x00`/`0x01` domain-separated Merkle roots & inclusion proofs, compact SPL Memo v2 payloads (`DR1|...`), zero-dependency Ed25519 Solana wire-transaction signing (Devnet-only, hard-blocking mainnet), and independent finalized RPC precedence verification (`blockTime < origin_utc`).

## Documentation index

| Document | Scope |
|---|---|
| [Phase 3 report](PHASE_3_REPORT.md) | Public Observatory (`dead-reckoning-web`), live operational audit, screenshots & dual-browser verification |
| [Publication protocol](PUBLICATION_PROTOCOL.md) | Fail-closed `public-bundle/v1.0` contract, 5 presentation modes & isolation invariants |
| [Design system](DESIGN_SYSTEM.md) | Elastic Banana / Dead Reckoning visual system, dark/light tokens, SVG charts & accessibility |
| [Phase 2 report](PHASE_2_REPORT.md) | Proof of Signal engine, scientific readiness review, independent PumpSwap pilot, forecast Worker & test results |
| [Phase 1 report](PHASE_1_REPORT.md) | Market Ecology Engine, live diagnostics, capacity expansion, research distillation and tests |
| [Phase 0.5 migration report](PHASE_0_5_REPORT.md) | Cloudflare D1 migration, canonical verification and 3-window validation |
| [Phase 0 completion report](PHASE_0_REPORT.md) | Initial commissioning and API verification |
| [Handoff](HANDOFF.md) | Current production status, observed metrics across both Workers, test results and Phase 3 sequence |
| [Forecast protocol](FORECAST_PROTOCOL.md) | Point-in-time `features/v1.0`, strict retention resolvability, competition protocol, resolution & correlated scoring |
| [Model registry](MODEL_REGISTRY.md) | Versioned Tier 1/2/3 forecasters, prompts, discovered credential status & licensing boundaries |
| [Independent evidence](INDEPENDENT_EVIDENCE.md) | Direct Solana Mainnet PumpSwap AMM decoder, native reserves vs USD, and chain-native longitudinal targets |
| [Attestation protocol](ATTESTATION_PROTOCOL.md) | Salted commitments, domain-separated Merkle proofs, SPL Memo v2 payloads, Devnet test results & scope |
| [Methodology](METHODOLOGY.md) | Population hierarchy, v1.1 lifecycle states, survival analysis, censoring & correlated evaluation |
| [Architecture](ARCHITECTURE.md) | Isolated ingest & forecast Workers, D1 databases, Python engine and future public Worker |
| [Capability matrix](API_CAPABILITIES.md) | Empirically verified CoinGecko Pro vs keyless endpoint capabilities |
| [Data governance](DATA_GOVERNANCE.md) | Five artifact classifications, training/AI-transfer gates, retention audit & CoinGecko Q#1–Q#7 |
| [Cost model](COST_MODEL.md) | 100/250/500 capacity math, Solana RPC / AI inference economics & verified $0 incremental Cloudflare cost |
| [Runbook](RUNBOOK.md) | Monitoring, deployment, cutover, kill switch, rollback and termination purge commands |
| [Roadmap](ROADMAP.md) | Competition requirements, prior art and submission timeline |

Private market data, independent SQLite DBs, and tokens stay under `.private/` and Cloudflare Wrangler secrets. Public deployment to `https://deadreckoning.elasticbanana.com` is deferred until review approval.

Data by Coingecko API. [Powered by Coingecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com)
