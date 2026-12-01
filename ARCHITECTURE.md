# Instrument architecture · decision record v3.0 (Phase 3)

Dead Reckoning enforces strict physical, database, and credential isolation across **three independent Cloudflare Workers** plus the **local Python research workbench** (`observatory/`):

```mermaid
flowchart LR
  subgraph Licensed["1. Licensed Ingestion Boundary (24h TTL)"]
    CG[CoinGecko REST Pro] --> WI[Worker: dead-reckoning-ingest]
    WI --> D1I[(D1: dead-reckoning-ingest)]
    WI --> HI[Protected /health & /diagnostics]
    D1I -. gated off .-> R2[(Private R2)]
  end

  subgraph Independent["2. Independent Onchain & Forecast Boundary"]
    SOL[Solana Mainnet RPC: PublicNode + fallback] --> WF[Worker: dead-reckoning-forecast]
    WF --> D1F[(D1: dead-reckoning-forecast)]
    WF --> HF[Protected /health & /diagnostics]
    D1F --> MK[Merkle Root & Memo v2 Staging]
  end

  subgraph Publish["Fail-Closed Publication Boundary (public-bundle/v1.0)"]
    PUB[observatory/publish.py + web/src/publication.ts]
  end

  subgraph Web["3. Public Observatory Worker (Zero Private Bindings)"]
    WW[Worker: dead-reckoning-web] --> AST[Static Assets + Vanilla ES Modules]
    WW --> API["/api/snapshot, /api/receipts, /api/editions, /rss.xml, /og/card.svg"]
  end

  HI -. sanitized operational aggregates .-> PUB
  HF -. independent PumpSwap evidence .-> PUB
  PUB --> AST
  MK -. Devnet Memo v2 .-> DEV[Solana Devnet Finalized Receipt]
```

## Three-Worker Isolation Matrix

| Worker | D1 / R2 Bindings | Secrets / Credentials | Exposure |
| --- | --- | --- | --- |
| `dead-reckoning-ingest` (`worker/`) | D1 `dead-reckoning-ingest` (`b3c4965e...`, `ENAM`), R2 gated off | `COINGECKO_API_KEY`, `DR_STATUS_TOKEN` | Private (`*/15 * * * *`, Bearer-protected `/health` & `/diagnostics`) |
| `dead-reckoning-forecast` (`forecast-worker/`) | D1 `dead-reckoning-forecast` (`63805ae4...`, `ENAM`) — **zero CoinGecko bindings** | `DR_FORECAST_TOKEN` — **zero CoinGecko or AI secrets** | Private (`*/15 * * * *`, Bearer-protected `/health` & `/diagnostics`) |
| `dead-reckoning-web` (`web/`) | **NONE** (`ASSETS` static binding only) | **NONE** (zero CoinGecko, AI, or operator tokens) | Prepared for `https://deadreckoning.elasticbanana.com` (not yet deployed publicly pending Phase 3 review) |

## Key Phase 3 Architectural Additions

- **Fail-closed publication boundary ([PUBLICATION_PROTOCOL.md](PUBLICATION_PROTOCOL.md)):** `observatory/publish.py` and `web/src/publication.ts` enforce identical schema, provenance, secret-key, mixed-source, and licensing validation. Direct reads of `/data/*.json` are blocked with `HTTP 403`; invalid/corrupted artifacts return `HTTP 503` (`temporarily_unavailable`).
- **RPC failover, backpressure & fairness (`forecast-worker/src/pumpswap.ts`):** Uses `https://solana-rpc.publicnode.com` primary + `https://api.mainnet-beta.solana.com` fallback with `maxSupportedTransactionVersion: 1`, reserves 2 RPC calls upfront for snapshotting tracked pools before discovery (`discovery_skipped_backpressure`), orders snapshots fairly via round-robin (`indep_coverage_log`), and guarantees bit-for-bit forecast parity with Python (`observatory/models.py`).
- **Public Observatory Frontend (`web/public/`, [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)):** Vanilla ES modules + semantic HTML5 + modern CSS (dark/light themes) implementing Observatory, Lifecycle Atlas, Proof of Signal, Receipt Book (with independent client-side Web Crypto SHA-256 verification), The Daily Reckoning (with RSS 2.0 & canonical URLs), and Under the Hood.

## Automated Verification Footprint (80 Offline Tests + Dual-Engine Browser E2E)

- **Python (`pytest`):** 57 tests (`test_station.py`, `test_phase1.py`, `test_distill.py`, `test_phase2.py`, `test_phase3.py`).
- **Ingest Worker (`worker/`):** 11 TypeScript tests on `node:sqlite` + `tsc --noEmit`.
- **Forecast Worker (`forecast-worker/`):** 9 TypeScript tests on `node:sqlite` + `tsc --noEmit`.
- **Public Web Worker (`web/`):** 3 TypeScript tests (fail-closed boundary, API/RSS/sitemap/OG/security headers, Web Crypto receipt verifier) + `tsc --noEmit`.
- **Browser E2E (`wrangler dev` + Playwright):** Verified in both **Chromium** and **WebKit (Safari engine)** across desktop (`1440×900`) and mobile (`390×844`) with 0 console/page errors and 0 px horizontal overflow.
