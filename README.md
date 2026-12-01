# Dead Reckoning

**Every token has a life expectancy. Every prediction has a receipt.**

Elastic Banana's Solana Market Ecology Observatory records newly visible exchange pools before their outcomes are known. Proof of Signal will compare AI and statistical forecasts against the same prospective observations. The Phase 0 deliverable is a working private collector, a field-tested API capability matrix and a versioned research protocol.

## Run locally

Use Python 3.11+ and uv on macOS or Linux. For paid collection, set `COINGECKO_API_KEY` in your process environment or a private local `.env`. The example contains settings and empty credential fields. Existing environment values take precedence. The test suite runs offline with synthetic fixtures.

```sh
uv sync --locked
uv run --locked pytest -q
uv run --locked python -m observatory tick
uv run --locked python -m observatory status
```

A tick collects the current 15-minute window. Run it again to resume incomplete tasks. Replaying a completed window preserves its existing observations. On macOS, `uv run --locked python ops/local_agent.py install` installs the user-scoped timer. The private local station was commissioned on December 1, 2026. Durable hosting options, recovery and deletion procedures are in [RUNBOOK.md](RUNBOOK.md).

## How CoinGecko API is used

New Solana pool pages supply the prospective frame. Stratified sampling includes small and missing-liquidity pools. Batch REST calls reobserve the selected panel. Short authenticated WebSocket samples capture trades and rolling pool statistics. Historical, holder, wallet, inactive-project and pagination probes run separately from scientific enrollment. The account-specific results are in [API_CAPABILITIES.md](API_CAPABILITIES.md).

## How Solana is used

Pool accounts and token mints identify Solana mainnet markets across their DEX venues. The local forecast contract freezes inputs by receipt time and verifies a salted digest of a model-authored forecast. Phase 1 will anchor commitments on Solana and verify them against finalized transactions. The Phase 0 station uses read-only market data. It has no signer or trading path.

## Phase 0 review

| Document | Review question |
|---|---|
| [Completion report](PHASE_0_REPORT.md) | What ran, how much was collected and which conditions still apply? |
| [Phase 0 handoff](HANDOFF.md) | What is running, tested, consumed and queued for Phase 1? |
| [Methodology](METHODOLOGY.md) | Which population, event definitions, censored outcomes and forecast scores are valid? |
| [Architecture](ARCHITECTURE.md) | Where do observations, predictions and receipts belong? |
| [Capability matrix](API_CAPABILITIES.md) | Which requests delivered data with this specific key? |
| [Data governance](DATA_GOVERNANCE.md) | What may be stored or displayed, and what requires clarification? |
| [Cost model](COST_MODEL.md) | Which cadence fits the account and the local allocation? |
| [Runbook](RUNBOOK.md) | How does an operator start, inspect, recover or stop collection? |
| [Roadmap and competition research](ROADMAP.md) | What should the team build and demonstrate before submission? |

Phase 0 review artifacts contain code, operational measurements and synthetic tests. Private market data stays under `.private/`. Public submission materials and screenshots are scheduled for the review-approved release.

Data by Coingecko API. [Powered by Coingecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com)
