# Dead Reckoning

**Every token has a life expectancy. Every prediction has a receipt.**

Elastic Banana's Solana Market Ecology Observatory studies token emergence, growth, decline, liquidity migration, dormancy, collapse, and revival prospectively. Proof of Signal compares AI agents against statistical baselines on identical point-in-time evidence with cryptographic Solana attestations.

Authoritative 15-minute REST collection runs autonomously on private Cloudflare Workers + D1 (`worker/`), while the Python + DuckDB workbench (`observatory/`) provides the Market Ecology Engine (population hierarchy, 10-state lifecycle classification, Kaplan–Meier survival analytics, point-in-time features, forecast contracts, streaming statistical distillation, and provider-independent interfaces).

## Run locally

Use Python 3.11+ (`uv`) and Node 22+ on macOS or Linux. Both test suites run completely offline with synthetic fixtures and shared cross-language parity vectors.

```sh
uv sync --locked
uv run --locked pytest -q
(cd worker && npm install && npm run typecheck && npm test)
uv run --locked python -m observatory.diagnostics capacity
```

Operational deployment, protected `/health` and `/diagnostics` monitoring, rollback to the retained macOS `launchd` service, and deletion procedures are in [RUNBOOK.md](RUNBOOK.md).

## How CoinGecko API is used

New Solana pool pages supply the prospective frame every 15 minutes UTC. Seeded stratified sampling across 4-hour blocks (with supplemental Pro pages 2–10, `DR_STRATUM_QUOTA=2`, capped at `DR_MAX_MONITORED_POOLS=100`) includes small and missing-liquidity pools without minimum-volume or trending filters. Batched multi-pool REST calls re-observe the selected panel. Hourly `/key` checks guard account headroom and reconcile local reservations against vendor-reported usage. Account-specific evidence is in [API_CAPABILITIES.md](API_CAPABILITIES.md).

## How Solana is used

Pool accounts and token mints identify Solana mainnet markets across their DEX venues, deduplicated at mint level with canonical wSOL/stablecoin classification and impersonation checks (`observatory/identity.py`). `observatory/provider.py` provides a read-only `SolanaRpcProviderAdapter` for independently sourced onchain provenance. `observatory/forecast.py` freezes point-in-time inputs by receipt time and verifies salted SHA-256 digests; Phase 2 will anchor commitments on Solana via Memo and verify them against finalized transactions.

## Documentation index

| Document | Scope |
|---|---|
| [Phase 1 report](PHASE_1_REPORT.md) | Market Ecology Engine, live diagnostics, capacity expansion, research distillation and tests |
| [Phase 0.5 migration report](PHASE_0_5_REPORT.md) | Cloudflare D1 migration, canonical verification and 3-window validation |
| [Phase 0 completion report](PHASE_0_REPORT.md) | Initial commissioning and API verification |
| [Handoff](HANDOFF.md) | Current production status, observed metrics, test results and Phase 2 sequence |
| [Methodology](METHODOLOGY.md) | Population hierarchy, v1.1 lifecycle states, survival analysis and censoring rules |
| [Forecast protocol](FORECAST_PROTOCOL.md) | Point-in-time `features/v1.0`, 7 targets × 4 horizons, resolution and scoring contract |
| [Architecture](ARCHITECTURE.md) | Cloudflare ingestion Worker, D1, Python ecology engine, distillation and future public Worker |
| [Capability matrix](API_CAPABILITIES.md) | Empirically verified CoinGecko Pro vs keyless endpoint capabilities |
| [Data governance](DATA_GOVERNANCE.md) | Five artifact classifications, retention audit, *The Daily Reckoning* exception and CoinGecko Q#1–Q#7 |
| [Cost model](COST_MODEL.md) | 100/250/500 monitored pool capacity math and verified $0 incremental Cloudflare cost |
| [Runbook](RUNBOOK.md) | Monitoring, deployment, cutover, rollback and termination purge commands |
| [Roadmap](ROADMAP.md) | Competition requirements, prior art and submission timeline |

Private market data and tokens stay under `.private/` and Cloudflare Wrangler secrets. Public deployment to `https://deadreckoning.elasticbanana.com` is deferred until review approval.

Data by Coingecko API. [Powered by Coingecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com)
