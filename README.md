# Dead Reckoning

**ELASTIC BANANA / RESEARCH · The Solana Market Ecology Observatory**

> *Every token has a life expectancy. Every prediction has a receipt.*

[![CI](https://github.com/hmarquardt/dead-reckoning/actions/workflows/ci.yml/badge.svg)](https://github.com/hmarquardt/dead-reckoning/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)

Dead Reckoning is an open-source **Solana Market Ecology Observatory** and **Proof of Signal** forecasting benchmark built by **Elastic Banana** for the **CoinGecko × Superteam Long Tail Solana Hackathon** (submission deadline: December 15, 2026, 23:59 UTC).

- **Production URL:** `https://deadreckoning.elasticbanana.com` — seven public sections plus permanently dated research editions
- **Non-commercial research scope:** No trading execution, no wallet connections, no financial advice, and no fabricated charts.

---

## Why this exists

Thousands of tokens launch on Solana every day and almost none are followed afterwards. Aggregators show
price; they rarely show whether a pool still holds liquidity a day later, whether trading stopped, or
whether it ever came back. The most common question in this market — *does this thing still exist?* — has
no instrumented answer.

Dead Reckoning is that instrument. Every fifteen minutes it observes a bounded cohort of newly discovered
Solana pools, records what it saw, and publishes survival and lifecycle statistics that state their own
uncertainty. In parallel it runs a forecasting competition on the same populations: statistical baselines
and large language models predict the same events from the same frozen evidence, and every prediction is
cryptographically committed to Solana Devnet before its outcome window opens, so the record cannot be
edited afterwards.

The point is not confident-sounding predictions. It is to make the measurement auditable — including the
possibility that it shows nothing useful at all. The full charter, research questions, scientific
commitments, published corrections and the independence statement live at
[`/about`](https://deadreckoning.elasticbanana.com/about) and in [`ABOUT.md`](ABOUT.md).

### The hackathon this is entered in

**Long Tail: a CoinGecko API Hackathon on Solana** — described by its organisers as "a two-week Solana
hackathon by CoinGecko API and Superteam", with a prize pool worth $100,000+ across four tracks and 20
winners (five per track). Build window **1–15 December 2026**; results **22 December 2026**. Registered
builders receive complimentary **Analyst** API access until **31 December 2026**, under terms that forbid
sharing, selling or publishing the key and forbid reselling CoinGecko data.

This project is entered in the **"Long Tail: Analytics, Data & Media with CoinGecko Data"** track, which
asks for market data turned into "something people read, watch and share" and states that "the bar is
insight". Its suggested **launchpad survival study** — how many tokens still have real liquidity after 7
and 30 days — is extended here into a prospective, censoring-aware, forecast-scored observatory.

Sources: [hackathon page](https://superteam.fun/earn/hackathon/long-tail) ·
[track listing](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data).

### Roles, and what is *not* claimed

| Role | Party |
|---|---|
| Organiser & platform (Superteam Earn, submissions, USDC prizes) | **Superteam** |
| Sponsor & data provider (Analyst API entitlement, data licence) | **CoinGecko API** |
| Blockchain (independent observations, Devnet memo commitments) | **Solana** |
| On-chain DEX data surface (attributed) | **GeckoTerminal** |
| RPC infrastructure (collection, attestation) | **Helius** |
| Hosting (Workers, D1, R2, Cron) | **Cloudflare** |
| Model routing for the AI competitors | **OpenRouter** |
| Publisher and operator of this independent project | **Elastic Banana** |

**Independence:** Superteam, CoinGecko, Solana, GeckoTerminal, Helius, Cloudflare, OpenRouter and the AI
model providers have **not endorsed this project and do not sponsor it**. Names are used descriptively to
identify the services the project depends on; no third-party logo is reproduced, and no partnership or
official status is claimed.

---

**Production deployment & scientific status (December 7, 2026):** the Public Observatory is **live** at [`https://deadreckoning.elasticbanana.com`](https://deadreckoning.elasticbanana.com), serving validated independent PumpSwap evidence, multi-horizon (`1h`, `6h`, `24h`, `72h`) Devnet-attested Proof of Signal rounds, and dated *Daily Reckoning* aggregate dispatches under the recorded CoinGecko support ticket `#26850` owner-approved interpretation. **Predictive-skill claims remain strictly withheld** — no model has demonstrated positive skill over climatology. The historical [Phase 4 independent audit](PHASE_4_AUDIT.md) and [readiness decisions](DEPLOYMENT_READINESS.md) remain preserved for record.

## Project Objectives

Most crypto dashboards suffer from severe survivorship bias, look-ahead leakage, retroactive narrative editing, and unverified accuracy claims. Dead Reckoning addresses those failure modes directly:

1. **Prospective Market Ecology:** Observe newly emerging Solana liquidity pools prospectively on a fixed 15-minute UTC cadence using seeded stratified sampling (explicitly retaining zero-liquidity and null-reserve pools) to study emergence, expansion, contraction, liquidity distress, dormancy, collapse, and revival.
2. **Survival & Transition Analytics:** Estimate time-to-distress via Kaplan–Meier curves (Greenwood SE, Kalbfleisch–Prentice 95% CIs, delayed entry / left truncation, censoring sensitivity bounds) and model recurrent dormancy/revival separately via Wilson-interval transition matrices.
3. **Proof of Signal Forecasting Benchmark:** Evaluate Tier 1 baselines, Tier 2 statistical/survival models, and Tier 3 zero-shot AI agents on **identical frozen point-in-time `EvidencePacket`s**, scored strictly with proper scoring rules (Brier score, clipped log loss, Murphy reliability/resolution/uncertainty decomposition), `base_mint` cluster-level bootstrap 95% CIs, and matched-case pairwise overlap guards.
4. **Cryptographic Forecast Receipts:** Bind every prediction before `origin_utc` with a salted canonical `forecast/1` SHA-256 digest, `0x00`/`0x01` domain-separated Merkle batching & inclusion proofs, compact Solana SPL Memo v2 payloads (`DR1|...`), and independent client-side browser Web Crypto verification.
5. **Strict Licensing & Provenance Isolation:** Physically isolate licensed CoinGecko observations (`6h` raw / `24h` normalized working cache) from independently sourced direct Solana Mainnet PumpSwap AMM observations and from the public read-only Observatory Worker (`dead-reckoning-web`).

---

## Architecture

Dead Reckoning enforces physical, database, and credential isolation across **three independent Cloudflare Workers** plus the **local Python + DuckDB research workbench**:

```mermaid
flowchart LR
  subgraph Licensed["1. Licensed Ingestion Boundary (24h TTL)"]
    CG[CoinGecko REST] --> WI["Worker: dead-reckoning-ingest"]
    WI --> D1I[("Private D1: ingest")]
  end

  subgraph Independent["2. Independent Onchain & Forecast Boundary"]
    SOL["Solana Mainnet RPC (PumpSwap AMM)"] --> WF["Worker: dead-reckoning-forecast"]
    WF --> D1F[("Private D1: forecast")]
    D1F --> MK["Merkle Root & Memo v2 Staging"]
  end

  subgraph Publish["Fail-Closed Publication Boundary (public-bundle/v1.0)"]
    PUB["observatory/publish.py + web/src/publication.ts"]
  end

  subgraph Web["3. Public Observatory (Zero Private Bindings)"]
    WW["Worker: dead-reckoning-web"] --> UI["Vanilla ES Observatory UI + Web Crypto Verifier"]
  end

  WI -. sanitized operational telemetry .-> PUB
  WF -. independent PumpSwap evidence .-> PUB
  PUB --> WW
  MK -. Devnet Memo v2 .-> DEV["Solana Devnet Finalized Receipt"]
```

| Service / Package | Purpose | Isolation Invariants |
| --- | --- | --- |
| `observatory/` (Python 3.11+) | Market Ecology Engine (`identity`, `sampling`, `lifecycle`, `analytics`, `features`, `forecast`, `models`, `competition`, `evaluation`, `attestation`, `solana_pilot`, `distill`, `daily_reckoning`, `publish`, `governance`) | Fail-closed training & AI-transfer licensing guards; local state confined to gitignored `.private/` |
| `worker/` (`dead-reckoning-ingest`) | Autonomous 15-minute CoinGecko REST collector on Cloudflare Workers + D1 | Strict 6h raw / 24h normalized TTL, atomic credit ceilings, monotonic `collector_lease`, Bearer-protected `/health` & `/diagnostics` |
| `forecast-worker/` (`dead-reckoning-forecast`) | Autonomous 15-minute independent Solana PumpSwap collector, `txcov/v1` transaction coverage, multi-horizon (`1h`/`6h`/`24h`/`72h`) Proof of Signal runner, Devnet attestations & public bundle writer | **Zero CoinGecko bindings or secrets**; dedicated D1; snapshot-first RPC backpressure & round-robin fairness; bounded independent-only AI budget (`$1.00/day`, `$10.00` cumulative hackathon cap); `DR_KILL_SWITCH` |
| `web/` (`dead-reckoning-web`) | Public Observatory static assets + fail-closed edge APIs (`/api/snapshot`, `/api/receipts`, `/api/editions`, `/rss.xml`, `/sitemap.xml`, `/og/edition-<slug>-v<N>.png`) | **Zero CoinGecko secrets, zero AI credentials, zero D1 or R2 bindings** (reads published artifacts over HTTPS from `PUBLICATION_ORIGIN`; KV `EDITIONS` stores presentation metadata & rendered social cards only); blocks direct `/bundles/*.json` reads (`403`); validates every artifact fail-closed (`503`) |

---

## Methodology & Scientific Safeguards

- **8-Level Identity Hierarchy:** `Network → TokenMint → TradingPool → Observation → CohortMembership → LifecycleEvent` with mint-level slot deduplication, canonical quote classification (`wSOL`, major stablecoins, exotic), and symbol impersonation checks.
- **Gap-Safe Lifecycle Rules (`lifecycle/v1.1`):** Multi-slot persistence and hysteresis (`+25%` exit buffer for liquidity distress); **missing observations never trigger dormancy or collapse**.
- **Strict Retention Resolvability:** Under CoinGecko's 24h normalized cache limit, both `24h` and `72h` licensed horizons are programmatically disqualified (`unavailable_retention_exceeded`); longitudinal horizons run exclusively on `independently_sourced_evidence` (direct Solana PumpSwap finalized RPC).
- **Honest Presentation Modes:** The public Observatory strictly separates **Live Authorized** telemetry, **Synthetic Demonstration Mode** (persistent amber banner computed by the real Python engine on seeded fixtures), **Collecting Evidence** (`n < 20`), **Licensing Restricted**, and **Temporarily Unavailable**.

---

## Local Setup & Verification

All **220 automated tests** run 100% offline using synthetic fixtures and cross-language parity vectors (no API keys required).

### Prerequisites

- Python `3.11+` and [`uv`](https://docs.astral.sh/uv/)
- Node.js `22+` (uses native `node:sqlite`, `node:test`, and `node:crypto` Ed25519)

### Run All Tests, Linters & Security Scans

```sh
# 1. Python environment, lint, format & 79 pytest tests
uv sync --locked
uvx ruff check .
uvx ruff format --check .
uv run --locked pytest -v

# 2. Cloudflare Worker suites (38 ingest + 71 forecast + 32 public web = 141 tests)
(cd worker && npm ci && npm run typecheck && npm test)
(cd forecast-worker && npm ci && npm run typecheck && npm test)
(cd web && npm ci && npm run typecheck && npm test)

# 3. Full Git history secret & private-artifact scan
python3 ops/scan.py --history
```

### Run the Public Observatory Locally

```sh
# Optional: regenerate validated live (offline-safe) & synthetic demo bundles
uv run --locked python -m observatory.publish --out web/public/bundles

# Start local Cloudflare Worker preview at http://127.0.0.1:8787
(cd web && npm run dev)
```

Visit `http://127.0.0.1:8787` to inspect **Live Authorized** telemetry, switch to **Synthetic Demo** in the header to explore interactive Kaplan–Meier survival curves and Murphy calibration diagrams, and open **Receipt Book** to run client-side Web Crypto SHA-256 & Merkle tamper tests.

### Private Deployment Configuration

Tracked `worker/wrangler.jsonc` and `forecast-worker/wrangler.jsonc` intentionally contain placeholder D1 database IDs (`<d1-*-database-id>`). Operators configure real IDs in gitignored `wrangler.local.jsonc` files and upload secrets via `wrangler secret put` (see [RUNBOOK.md](RUNBOOK.md)).

---

## Documentation Index

| Document | Scope |
| --- | --- |
| [Phase 3 Report](PHASE_3_REPORT.md) | Public Observatory (`dead-reckoning-web`), live operational audit, screenshots & Chromium/WebKit verification |
| [Publication Protocol](PUBLICATION_PROTOCOL.md) | Fail-closed `public-bundle/v1.0` contract, 5 presentation modes & isolation invariants |
| [Design System](DESIGN_SYSTEM.md) | Elastic Banana / Dead Reckoning visual system, dark/light tokens, SVG charts & accessibility |
| [Forecast Protocol](FORECAST_PROTOCOL.md) | Point-in-time `features/v1.0`, retention resolvability, competition store, resolution & correlated scoring |
| [Model Registry](MODEL_REGISTRY.md) | Versioned Tier 1/2/3 forecasters, prompts, credential presence & licensing boundaries |
| [Independent Evidence](INDEPENDENT_EVIDENCE.md) | Direct Solana Mainnet PumpSwap AMM decoder, native reserves vs. USD & chain-native targets |
| [Attestation Protocol](ATTESTATION_PROTOCOL.md) | Salted commitments, `0x00`/`0x01` Merkle proofs, SPL Memo v2 payloads & Devnet verification |
| [Methodology](METHODOLOGY.md) | Population hierarchy, `lifecycle/v1.1` states, Kaplan–Meier survival, censoring & discovery bias |
| [Architecture](ARCHITECTURE.md) | Three-Worker isolation matrix, D1 boundaries & verification footprint |
| [Data Governance](DATA_GOVERNANCE.md) | Five artifact classifications, retention audit, *The Daily Reckoning* exception & CoinGecko Q#1–Q#7 |
| [Cost Model](COST_MODEL.md) | 100/250/500 capacity math, Solana RPC / AI inference caps & `$0.00/mo` incremental Cloudflare cost |
| [API Capabilities](API_CAPABILITIES.md) | Empirically verified CoinGecko Pro vs. keyless endpoint capabilities |
| [Runbook](RUNBOOK.md) | Monitoring, deployment, cutover, kill switch, rollback & termination purge commands |
| [Handoff](HANDOFF.md) | Live status across all services, verified counts & remaining external dependencies |
| [Phase 2 Report](PHASE_2_REPORT.md) · [Phase 1 Report](PHASE_1_REPORT.md) · [Phase 0.5 Report](PHASE_0_5_REPORT.md) · [Phase 0 Report](PHASE_0_REPORT.md) | Complete milestone history |

---

## License & Attribution

- **Source Code License:** Original source code, documentation, and synthetic test fixtures are licensed under the [MIT License](LICENSE), which **explicitly excludes** third-party market data and separately licensed materials.
- **Market Data Attribution:** Data by Coingecko API · [Powered by Coingecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com).
- **Onchain Evidence & Receipts:** Direct finalized Solana Mainnet JSON-RPC (PumpSwap AMM) and SPL Memo v2 cryptographic verification.
