# Dead Reckoning

**ELASTIC BANANA / RESEARCH · The Solana Market Ecology Observatory**

> *Every token has a life expectancy. Every prediction has a receipt.*

[![CI](https://github.com/hmarquardt/dead-reckoning/actions/workflows/ci.yml/badge.svg)](https://github.com/hmarquardt/dead-reckoning/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE)

Dead Reckoning is an open-source **Solana Market Ecology Observatory** and **Proof of Signal** forecasting benchmark built from scratch by **Elastic Banana** during the **December 1–15, 2026** build window for the **CoinGecko × Superteam Long Tail Solana Hackathon**.

---

## Hackathon Submission Overview

| Submission Item | Link / Status |
| --- | --- |
| **Track** | [Long Tail: Analytics, Data & Media with CoinGecko Data](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) |
| **Live Production App** | [`https://deadreckoning.elasticbanana.com`](https://deadreckoning.elasticbanana.com) (7 public routes + dated *Daily Reckoning* editions) |
| **Public Repository** | [`https://github.com/hmarquardt/dead-reckoning`](https://github.com/hmarquardt/dead-reckoning) |
| **Demo Video (≤ 3 min)** | *Public YouTube/Loom link to be inserted upon owner upload prior to December 15, 2026* |
| **Built From 1 Dec 2026** | Entire codebase, three Cloudflare Workers, Python observatory, live pipeline, and research editions built from scratch starting December 1, 2026 |
| **Non-Commercial Scope** | No trading execution, no wallet connections, no financial advice, and no fabricated charts |
| **Quick Judge Navigation** | [How CoinGecko API Is Used](#how-coingecko-api-is-used) · [How Solana Is Used](#how-solana-is-used) · [Production Screenshots](#production-screenshots-captured-2026-12-08) · [Local Setup & Verification](#local-setup--verification) |

**Production & scientific status (December 8, 2026):** the Public Observatory is **live** at [`https://deadreckoning.elasticbanana.com`](https://deadreckoning.elasticbanana.com), serving CoinGecko-attributed aggregate population dispatches, validated independent PumpSwap on-chain evidence, multi-horizon (`1h`, `6h`, `24h`, `72h`) Devnet-attested Proof of Signal rounds, and dated *Daily Reckoning* editions under the recorded CoinGecko support ticket `#26850` owner-approved interpretation. **Predictive-skill claims remain strictly withheld** — no evaluated model has demonstrated positive predictive skill over climatology. The historical [Phase 4 independent audit](PHASE_4_AUDIT.md), [readiness decisions](DEPLOYMENT_READINESS.md), and [December 7 stabilization report](DECEMBER_7_STABILIZATION_REPORT.md) remain preserved for record.

---

## Why This Exists

Thousands of tokens launch on Solana every day and almost none are followed afterwards. Aggregators show price; they rarely show whether a pool still holds liquidity a day later, whether trading stopped, or whether it ever came back. The most common question in this market — *does this thing still exist?* — has no instrumented answer.

Dead Reckoning is that instrument. Every fifteen minutes it observes a bounded cohort of newly discovered Solana pools, records what it saw, and publishes survival and lifecycle statistics that state their own uncertainty. In parallel it runs a forecasting competition on an independent Solana on-chain panel: statistical baselines and five pinned large language models predict the same events from the same frozen evidence, and every prediction is cryptographically committed to Solana Devnet before its outcome window opens so the record cannot be edited afterwards.

The point is not confident-sounding predictions. It is to make the measurement auditable — including the possibility that it shows nothing useful at all. The full charter, research questions, scientific commitments, published corrections, and independence statement live at [`/about`](https://deadreckoning.elasticbanana.com/about) and in [`ABOUT.md`](ABOUT.md).

---

## How CoinGecko API Is Used

CoinGecko API (Analyst plan hackathon entitlement + GeckoTerminal on-chain DEX surface) powers the **licensed Solana market-ecology lane**, physically isolated inside `worker/` (`dead-reckoning-ingest`) and the local Python workbench (`observatory/`):

- **Endpoints Called in Production (`PRO_BASE = https://pro-api.coingecko.com/api/v3`):**
  - `GET /onchain/networks/solana/new_pools` — prospective discovery of newly created Solana DEX liquidity pools across Pump.fun, PumpSwap, Meteora, Raydium, Orca, and long-tail venues.
  - `GET /onchain/networks/solana/pools/multi/{addresses}` — batched 15-minute snapshots of USD reserve liquidity, token prices, rolling volume, and trade counts for the actively monitored pool cohort.
  - `GET /key` — hourly vendor credit-balance reconciliation against local atomic credit reservations (`1,200/day` and `30,000/31-day` guardrails against the `500,000/month` Analyst allocation).
  - Additional Analyst endpoints audited empirically for research scope (including `/onchain/pools/megafilter`, `/onchain/networks/solana/pools/{address}/trades`, and `/onchain/wallets/{address}/pnl`) are documented in [API_CAPABILITIES.md](API_CAPABILITIES.md).
- **Collection Cadence & Sampling Methodology:**
  - Runs autonomously every **15 minutes** (`96` UTC windows/day) with monotonic `collector_lease` fencing and `0` recorded gaps over trailing 24-hour production checkpoints.
  - Uses seeded stratified sampling to select a bounded monitored cohort (~60–63 pools at a time) from the much larger 24-hour discovery frame (~2,000+ pools), **explicitly retaining zero-liquidity and null-reserve observations** rather than filtering out failed pools.
  - Classifies each monitored pool into gap-safe lifecycle states (`stable`, `expanding`, `contracting`, `distressed`, `dormant`, `unclassified`) and measures DEX concentration and paired end-to-end liquidity ratios without survivorship bias.
- **Attribution & Strict Licensing Boundaries:**
  - Every public surface displaying CoinGecko-derived aggregates carries explicit attribution: *Data by Coingecko API · Powered by Coingecko · On-chain data provided by GeckoTerminal*.
  - Enforces a **6-hour raw / 24-hour normalized** operational working-store TTL in private D1 (`dead-reckoning-ingest`) plus a write-once SHA-256-verified private longitudinal archive in R2 under the recorded support ticket `#26850` owner-approved interpretation (`explicit_written_approval_claimed: false`; see [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)).
  - **Zero raw data redistribution:** no raw CoinGecko payloads, bulk exports, or base58 pool/mint identifiers cross the publication boundary.
  - **Physical AI & on-chain isolation:** `forecast-worker/` and `web/` hold **zero CoinGecko credentials or bindings**; licensed CoinGecko observations are never sent to external AI models and never committed to Solana.

---

## How Solana Is Used

Solana is integral to both **independent on-chain market observation (Mainnet)** and **tamper-evident forecast attestation (Devnet)** inside the physically isolated `forecast-worker/` (`dead-reckoning-forecast`) service:

1. **Direct Solana Mainnet On-Chain Evidence (`PumpSwap AMM`):**
   - Queries finalized Solana Mainnet JSON-RPC directly (`getMultipleAccounts`, `getSignaturesForAddress`, `getTransaction`, `getBlockTime`) with zero CoinGecko credentials.
   - Discovers and decodes 301-byte Anchor `Pool` accounts for PumpSwap AMM (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`), reads native quote/base vault balances in exact raw `u64` units (never summed or mislabeled as USD), and inspects SPL mint authorities.
   - Runs a durable `txcov/v1` finalized transaction-coverage queue (`getSignaturesForAddress` + `getTransaction`) with witness short-circuiting to resolve swap-activity targets and explicitly censor incomplete windows rather than guessing.
2. **Solana Devnet Cryptographic Forecast Receipts (`SPL Memo v2`):**
   - Before each prospective forecast window opens (`1h`, `6h`, `24h`, and `72h` horizons), every prediction from the 3 statistical baselines and 5 pinned AI competitors is bound with a salted canonical `forecast/1` SHA-256 digest and batched into a `0x00`/`0x01` domain-separated Merkle tree ([ATTESTATION_PROTOCOL.md](ATTESTATION_PROTOCOL.md)).
   - The batch Merkle root, round ID, leaf count, and pre-window deadline are committed on-chain via **Solana SPL Memo v2** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) as `DR1|<round_id>|<leaf_count>|<merkle_root>|<deadline_utc>`.
   - A receipt proves **temporal pre-registration** (when forecasts were locked relative to the outcome window), **not** forecast accuracy.
3. **Verified Live Devnet Transaction Example (Independently Verified via Finalized Devnet RPC):**
   - **Round:** `ai-1796733000-24h` (`320` committed 24-hour AI forecast leaves)
   - **Solana Explorer (Devnet):** [`54L85vVAh3kQYo7JPTwnYw2NkUAkDkSDDLstsvny9NAVN1jYj79ei3CXhEsmEcvR2gu39j1qcatUpmBKrferVm2K`](https://explorer.solana.com/tx/54L85vVAh3kQYo7JPTwnYw2NkUAkDkSDDLstsvny9NAVN1jYj79ei3CXhEsmEcvR2gu39j1qcatUpmBKrferVm2K?cluster=devnet)
   - **Finalized Slot / Time:** Slot `530,823,416` · `2026-12-08T12:31:56Z` — **`560 s` (9m 20s) strictly before** deadline `2026-12-08T12:41:16Z` (`1796733676`)
   - **Memo Payload:** `DR1|ai-1796733000-24h|320|63c463c597b4aeaca867db384b3092f090984683b055929284c41217545bbe96|1796733676`

---

## Production Screenshots (Captured 2026-12-08)

All screenshots below are authentic, unedited captures from the live production Observatory (`https://deadreckoning.elasticbanana.com`) and Solana Explorer Devnet taken on **December 8, 2026**. Screenshots 1–3 depict `independently_sourced_evidence` and public Solana Devnet data exclusively; Screenshot 4 depicts the dated, attributed `2026-12-08` *Daily Reckoning* research dispatch (bounded aggregates only, zero raw observations or entity IDs, published under the recorded ticket `#26850` research-report exception).

### 1. Proof of Signal Forecasting Benchmark (`/proof-of-signal`, `2026-12-08`)
*Independent Solana Mainnet PumpSwap evidence (`30,006` prospective forecasts across `241` rounds, explicit censoring & abstention accounting, and withheld rankings pending demonstrated skill).*

![Proof of Signal Live Observatory — 2026-12-08](docs/screenshots/submission-01-proof-of-signal-2026-12-08.png)

### 2. Cryptographic Receipt Book (`/receipts`, `2026-12-08`)
*Recent verified Solana Devnet Merkle batch commitments across `1h`, `6h`, and `24h` conventional (`60` leaves) and AI (`320` leaves) rounds with direct Explorer links.*

![Receipt Book — Live Solana Devnet Commitments — 2026-12-08](docs/screenshots/submission-02-receipt-book-devnet-2026-12-08.png)

### 3. Live Solana Devnet SPL Memo v2 Verification (`Solana Explorer`, `2026-12-08`)
*Finalized Devnet transaction for round `ai-1796733000-24h` (`320` forecasts, Slot `530,823,416`, finalized `560 s` before deadline) showing the `DR1|...` Memo Program payload and logs.*

![Solana Explorer Devnet Verified SPL Memo v2 Transaction — 2026-12-08](docs/screenshots/submission-03-solana-explorer-memo-2026-12-08.png)

### 4. *The Daily Reckoning* — Dated Research Dispatch (`/daily-reckoning/2026-12-08`, `2026-12-08`)
*Autonomous dated edition pairing bounded CoinGecko-lane aggregates (Data by Coingecko API · On-chain data provided by GeckoTerminal) with separately reported independent Solana PumpSwap findings.*

![The Daily Reckoning — Edition 2026-12-08](docs/screenshots/submission-04-daily-reckoning-2026-12-08.png)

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

  WI -. sanitized aggregate editions .-> PUB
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

> **For Hackathon Judges — Zero API Keys Required:** All **223 automated tests**, linters, security scans, and the local Public Observatory preview (`http://127.0.0.1:8787`) run **100% offline** with synthetic fixtures and cross-language parity vectors. You do not need a CoinGecko key, Solana RPC key, OpenRouter key, or Cloudflare account to verify or run the project locally.

### Prerequisites

- **Python `3.11+`** and [`uv`](https://docs.astral.sh/uv/)
- **Node.js `22+`** (uses native `node:sqlite`, `node:test`, and `node:crypto` Ed25519)

### Step 1 — Clone & Configure Optional Local Environment

```sh
git clone https://github.com/hmarquardt/dead-reckoning.git
cd dead-reckoning

# Optional: inspect or copy .env.example (no real keys needed for offline tests or local preview)
cp .env.example .env
```

### Step 2 — Run All 223 Automated Tests, Typechecks & Security Scans

```sh
# 1. Python environment, lint, format & 79 pytest tests
uv sync --locked
uvx ruff check .
uvx ruff format --check .
uv run --locked pytest -v

# 2. Cloudflare Worker suites (38 ingest + 71 forecast + 35 public web = 144 tests)
(cd worker && npm ci && npm run typecheck && npm test)
(cd forecast-worker && npm ci && npm run typecheck && npm test)
(cd web && npm ci && npm run typecheck && npm test)

# 3. Full Git history secret & private-artifact scan
python3 ops/scan.py --history
```

### Step 3 — Run the Public Observatory Locally

```sh
# Optional: regenerate validated offline-safe live & synthetic demo bundles
uv run --locked python -m observatory.publish --out web/public/bundles

# Start local Cloudflare Worker preview at http://127.0.0.1:8787
(cd web && npm run dev)
```

Open `http://127.0.0.1:8787` in your browser to:
1. Inspect the **Live Authorized** structure and all 7 Observatory views (`/`, `/atlas`, `/proof-of-signal`, `/receipts`, `/daily-reckoning`, `/methodology`, `/about`).
2. Click **Synthetic Demo** in the top-right header to explore interactive Kaplan–Meier survival curves, Murphy calibration reliability diagrams, and Brier cluster-CI charts computed by the Python engine on seeded fixtures.
3. Open **Receipt Book** in Synthetic Demo mode to run the client-side Web Crypto SHA-256 & Merkle tamper-detection verifier directly in the browser.

### Private Deployment Configuration

Tracked `worker/wrangler.jsonc` and `forecast-worker/wrangler.jsonc` intentionally contain placeholder D1 database IDs (`<d1-*-database-id>`). Operators configure real IDs in gitignored `wrangler.local.jsonc` files and upload secrets via `wrangler secret put` (see [RUNBOOK.md](RUNBOOK.md)).

---

## Roles, Independence & Hackathon Context

| Role | Party |
| --- | --- |
| Organiser & platform (Superteam Earn, submissions, USDC prizes) | **Superteam** |
| Sponsor & data provider (Analyst API entitlement, data licence) | **CoinGecko API** |
| Blockchain (independent Mainnet observations, Devnet memo commitments) | **Solana** |
| On-chain DEX data surface (attributed) | **GeckoTerminal** |
| RPC infrastructure (collection, attestation) | **Helius** |
| Hosting (Workers, D1, R2, Cron) | **Cloudflare** |
| Model routing for the AI competitors | **OpenRouter** |
| Publisher and operator of this independent project | **Elastic Banana** |

**Independence:** Superteam, CoinGecko, Solana, GeckoTerminal, Helius, Cloudflare, OpenRouter, and the AI model providers have **not endorsed this project and do not sponsor it**. Names are used descriptively to identify the services the project depends on; no third-party logo is reproduced, and no partnership or official status is claimed.

---

## Documentation Index

| Document | Scope |
| --- | --- |
| [About & Charter](ABOUT.md) | Research questions Q1–Q6, scientific commitments, published corrections & independence |
| [December 7 Stabilization Report](DECEMBER_7_STABILIZATION_REPORT.md) | Live production stabilization measurements, regression coverage & freeze directive |
| [December 7 Research Brief](DECEMBER_7_RESEARCH_BRIEF.md) | Multi-horizon scoring analysis, informative censoring proof & operational scorecard |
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
| [Phase 3 Report](PHASE_3_REPORT.md) · [Phase 2 Report](PHASE_2_REPORT.md) · [Phase 1 Report](PHASE_1_REPORT.md) · [Phase 0.5 Report](PHASE_0_5_REPORT.md) · [Phase 0 Report](PHASE_0_REPORT.md) | Complete milestone history |

---

## License & Attribution

- **Source Code License:** Original source code, documentation, and synthetic test fixtures are licensed under the [MIT License](LICENSE), which **explicitly excludes** third-party market data and separately licensed materials.
- **Market Data Attribution:** Data by Coingecko API · [Powered by Coingecko](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com).
- **Onchain Evidence & Receipts:** Direct finalized Solana Mainnet JSON-RPC (PumpSwap AMM) and SPL Memo v2 cryptographic verification.
