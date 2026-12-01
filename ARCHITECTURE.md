# Instrument architecture · decision record v2.0 (Phase 2)

Dead Reckoning enforces strict physical and credential isolation between **licensed CoinGecko ingestion** (`dead-reckoning-ingest`), **independent Solana evidence & autonomous Proof of Signal forecasting** (`dead-reckoning-forecast`), the **local Python research workbench** (`observatory/`), and the **future public presentation layer** (`https://deadreckoning.elasticbanana.com`, not yet deployed).

```mermaid
flowchart LR
  subgraph Licensed["Licensed Ingestion Boundary (24h TTL)"]
    CG[CoinGecko REST Pro] --> WI[Worker: dead-reckoning-ingest]
    WI --> D1I[(D1: dead-reckoning-ingest)]
    WI --> HI[Protected /health & /diagnostics]
    D1I -. gated off .-> R2[(Private R2)]
  end

  subgraph Independent["Independent Onchain & Forecast Boundary (Zero CoinGecko)"]
    SOL[Solana Mainnet RPC: PumpSwap AMM] --> WF[Worker: dead-reckoning-forecast]
    WF --> D1F[(D1: dead-reckoning-forecast)]
    WF --> HF[Protected /health & /diagnostics]
    D1F --> MK[Merkle Root & Memo v2 Staging]
  end

  subgraph Local["Local Python Workbench (observatory/)"]
    ENG[models.py + competition.py + evaluation.py]
    ATT[attestation.py + ops/solana_memo.mjs]
    DR[daily_reckoning.py + distill.py]
    PILOT[solana_pilot.py -> .private/independent.sqlite]
  end

  MK -. Devnet Memo v2 .-> DEV[Solana Devnet Finalized Receipt]
  ATT -. offline sign & RPC verify .-> DEV
  ENG -. review & licensing clearance .-> PUB[Future Public Worker: deadreckoning.elasticbanana.com]
```

## Layer ownership and isolation boundaries

| Layer | Modules / Resources | Ownership and boundaries |
|---|---|---|
| Licensed ingestion (private) | `worker/` (`dead-reckoning-ingest`), D1 `<d1-ingest-database-id>` (`ENAM`) | Authoritative 15-minute CoinGecko REST ingestion (`*/15 * * * *`), 6h raw / 24h normalized TTL, atomic `db.batch()`, monotonic `collector_lease` fencing, `DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100`, protected `/health` & `/diagnostics` (`DR_STATUS_TOKEN`). Never touched by forecasting or AI code. |
| Independent forecasting Worker (private) | `forecast-worker/` (`dead-reckoning-forecast`), D1 `<d1-forecast-database-id>` (`ENAM`) | Strictly isolated Worker (`*/15 * * * *`, `31.39 KiB` / `9.32 KiB` gzip, `1 ms` startup) with **zero CoinGecko bindings or secrets**. Collects finalized PumpSwap AMM observations (`<=12` RPC calls/tick, `<=20` pools), runs hourly prospective forecast rounds (Tier 1 & Tier 2 zero-shot models), stages domain-separated Merkle roots & Memo v2 payloads, and resolves matured challenges idempotently. Controlled by `DR_KILL_SWITCH`, `DR_ALLOW_LICENSED_FORECASTING=0`, `DR_AI_BUDGET_USD_DAY=0`, atomic `forecast_lease`, and `Bearer DR_FORECAST_TOKEN`. |
| Proof of Signal engine (Python) | `observatory/models.py`, `observatory/competition.py`, `observatory/evaluation.py` | 3-tier forecasters (Tier 1 Baselines, Tier 2 Logistic Regression / EWMA / KM Survival, Tier 3 OpenAI / Gemini / Anthropic / DeepSeek adapters), frozen `EvidencePacket` competition store, fail-closed licensing governance (`check_training_governance`, `check_ai_transfer_governance`), Murphy Brier decomposition, cluster-level bootstrap CIs, and matched-case leaderboards. |
| Cryptographic attestation | `observatory/attestation.py`, `ops/solana_memo.mjs` | Canonical `forecast/1` salted digests, `0x00`/`0x01` domain-separated Merkle trees & inclusion proofs, compact SPL Memo v2 payload (`DR1\|...`), zero-dependency Node 26 Ed25519 Solana wire-tx builder + local verifier, Devnet-only submitter (hard-blocking mainnet), and finalized RPC precedence verifier ([ATTESTATION_PROTOCOL.md](ATTESTATION_PROTOCOL.md)). |
| Independent Solana pilot (local) | `observatory/solana_pilot.py`, `.private/independent.sqlite` | Direct Solana Mainnet PumpSwap AMM discovery (outer + inner CPI instructions), verified 301-byte Anchor `Pool` decoding, batched native vault reserve snapshots, and isolated SQLite ledger ([INDEPENDENT_EVIDENCE.md](INDEPENDENT_EVIDENCE.md)). |
| Market ecology & distillation | `observatory/identity.py`, `sampling.py`, `lifecycle.py`, `analytics.py`, `features.py`, `distill.py`, `daily_reckoning.py`, `governance.py` | 8-level population hierarchy, `lifecycle/v1.1`, Kaplan–Meier survival, `features/v1.0`, streaming online distillation (`research-artifact/v1.0`), and gated *The Daily Reckoning* Markdown + JSON package generator. |
| Public presentation (deferred) | Separate Worker bound to `https://deadreckoning.elasticbanana.com` | Read-only allowlisted aggregates (`>=10` mint suppression floor), Proof of Signal leaderboard, receipt verifier, and authorized *The Daily Reckoning* editions. Not deployed in Phase 2. |

## Cross-language parity & test architecture

- **Three automated offline test suites (71 tests total, zero live network calls):**
  - `pytest`: **53 tests** (`tests/test_station.py`, `tests/test_phase1.py`, `tests/test_distill.py`, `tests/test_phase2.py`).
  - `worker/` (`dead-reckoning-ingest`): **11 TypeScript tests** on `node:sqlite` + `tsc --noEmit`, including shared `tests/parity_fixtures.json`.
  - `forecast-worker/` (`dead-reckoning-forecast`): **7 TypeScript tests** on `node:sqlite` + `tsc --noEmit`, covering Anchor Pool decoding, inner CPI classification, Merkle commitments, kill switch, lease concurrency, positive/negative/censored/idempotent resolution, and Bearer HTTP auth.
