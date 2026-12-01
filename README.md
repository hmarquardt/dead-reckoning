# Dead Reckoning

**Every token has a life expectancy. Every prediction has a receipt.**

Elastic Banana's Solana Market Ecology Observatory records newly visible exchange pools before their outcomes are known. Proof of Signal will compare AI and statistical forecasts against the same prospective observations.

Authoritative 15-minute REST collection runs autonomously on private Cloudflare Workers + D1 (`worker/`), while the Python + DuckDB/Parquet station (`observatory/`) serves as the behavioral reference, parity test harness, migration verifier, and local research workbench.

## Run locally

Use Python 3.11+ (`uv`) and Node 22+ on macOS or Linux. For local paid collection or audits, set `COINGECKO_API_KEY` in your process environment or a private local `.env`. The test suites run completely offline with synthetic fixtures and shared cross-language parity vectors.

```sh
uv sync --locked
uv run --locked pytest -q
(cd worker && npm install && npm run typecheck && npm test)
uv run --locked python -m observatory status
```

Operational deployment, Cloudflare D1 monitoring, controlled cutover, rollback to the retained macOS `launchd` service, and deletion procedures are documented in [RUNBOOK.md](RUNBOOK.md).

## How CoinGecko API is used

New Solana pool pages supply the prospective frame every 15 minutes UTC. Seeded stratified sampling across 4-hour blocks (with supplemental Pro pages 2–10) includes small and missing-liquidity pools without minimum-volume or trending filters. Batched multi-pool REST calls re-observe the selected panel. Hourly `/key` checks guard account headroom and reconcile local reservations against vendor-reported usage. Out-of-band short authenticated WebSocket samples (G2/G5) and bounded historical/control probes remain explicitly separated from scheduled REST ingestion. Account-specific evidence is in [API_CAPABILITIES.md](API_CAPABILITIES.md).

## How Solana is used

Pool accounts and token mints identify Solana mainnet markets across their DEX venues. The local forecast contract (`observatory/forecast.py`) freezes inputs by receipt time and verifies a salted SHA-256 digest of a model-authored forecast. Phase 1 will anchor commitments on Solana and verify them against finalized transactions. Current collection uses read-only market data with no signer or trading path.

## Phase 0 / 0.5 review

| Document | Review question |
|---|---|
| [Phase 0.5 migration report](PHASE_0_5_REPORT.md) | How did Cloudflare migration, canonical verification and 3-window validation perform? |
| [Phase 0 completion report](PHASE_0_REPORT.md) | What ran during initial commissioning and API verification? |
| [Handoff](HANDOFF.md) | What is running in production, tested, consumed and queued for Phase 1? |
| [Methodology](METHODOLOGY.md) | Which population, event definitions, censored outcomes and forecast scores are valid? |
| [Architecture](ARCHITECTURE.md) | How do the Cloudflare ingestion Worker, D1, local workbench and future public Worker fit together? |
| [Capability matrix](API_CAPABILITIES.md) | Which requests delivered data with this specific key? |
| [Data governance](DATA_GOVERNANCE.md) | What may be stored or displayed, and what requires CoinGecko clarification? |
| [Cost model](COST_MODEL.md) | Which cadence and Cloudflare footprint fit the account at $0 incremental spend? |
| [Runbook](RUNBOOK.md) | How does an operator monitor Cloudflare ingestion, roll back locally, or purge data? |
| [Roadmap and competition research](ROADMAP.md) | What should the team build and demonstrate before submission? |

Review artifacts contain code, operational counts and synthetic tests. Private market data and tokens stay under `.private/` and Cloudflare Wrangler secrets. Public submission materials and deployment to `https://deadreckoning.elasticbanana.com` are scheduled for Phase 1 after review approval.

Data by Coingecko API. [Powered by Coingecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com)
