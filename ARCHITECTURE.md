# Instrument architecture · decision record v1.1 (Phase 0.5)

Dead Reckoning separates **autonomous private ingestion** (Cloudflare Workers + D1) from **local scientific analysis** (Python + DuckDB/Parquet) and the **future public presentation layer** (a separate read-only Worker at `https://deadreckoning.elasticbanana.com`).

```mermaid
flowchart LR
  A[CoinGecko REST] --> W[Cloudflare Worker: dead-reckoning-ingest]
  W --> D1[(Private D1: dead-reckoning-ingest)]
  W --> H[Protected /health endpoint]
  D1 -. licensed archive gate: disabled .-> R2[(Private R2)]
  D1 -. authorized export/pull .-> L[Local Python + DuckDB/Parquet workbench]
  L -. Phase 1 .-> F[As-of feature builder]
  F --> M[Statistical and AI adapters]
  M --> J[Forecast journal]
  J -. digest of forecast only .-> S[Solana receipt]
  J --> E[Outcome evaluator]
  E -. publication review .-> U[Separate Public Worker: deadreckoning.elasticbanana.com]
```

| Layer | Ownership and interface |
|---|---|
| Raw | Zlib-compressed JSON REST payloads in D1 `raw` (6h rolling TTL; no raw export endpoint). Short-lived WS samples (`stream`) stay out-of-band and explicitly labeled `out_of_band_sampled_only`. |
| Normalized | D1 operational tables (`pools`, `observations`, `checkpoints`, `gaps`, `requests`, `response_meta`, `health`, `cooldown`, `collector_lease`, `credit_reconciliation`) using schema parity with local SQLite (`observatory/store.py`). Every row records source, receipt time, request ID, and schema version. |
| Derived | Phase 1 local Python + DuckDB queries over as-of snapshots. Persist methodology ID, input acquisition watermark, transformation revision, and coverage alongside every result. |
| Forecast | Separate append-only store for model-owned outputs, independent challenge IDs, receipts, and later settlements. No provider responses enter the commitment envelope. |
| Presentation | Future separate Cloudflare Worker bound to `https://deadreckoning.elasticbanana.com` with independently scoped bindings, zero CoinGecko credentials, and read-only access solely to an allowlisted aggregate projection. |

## Runtime evaluation: Python Workers vs TypeScript Worker

Phase 0.5 evaluated running native Cloudflare Python Workers (Pyodide/WebAssembly) against a lightweight V8 TypeScript Worker (`worker/`):

| Criterion | Cloudflare Python Workers (Pyodide) | Lightweight TypeScript Worker (`worker/`) |
|---|---|---|
| Code reuse of `observatory/` | Low in practice: `sqlite3`, `fcntl.flock`, synchronous `httpx`, and native C++ `duckdb` do not run in Workers; all I/O, D1 async bindings, and concurrency require rewriting anyway. | Pure ingestion core (`core.ts`) is ~250 lines with zero runtime dependencies; D1/fetch bindings are native and strongly typed. |
| Startup and CPU footprint | Higher WASM/Pyodide initialization overhead and bundle size. | Verified **1 ms startup**, **39.04 KiB upload (10.47 KiB gzip)**, **~1.8s wall-clock** per full 15-minute slot. |
| Behavioral parity risk | Same interpreter, but rewritten async I/O still requires parity testing. | Eliminated via shared deterministic synthetic fixtures (`tests/parity_fixtures.json`) verified by both `pytest` (Python) and `node --test` on real `node:sqlite` (TypeScript). |

**Decision:** Keep Python `observatory/` as the canonical behavioral reference and local DuckDB/Parquet research/replay workbench; run autonomous 15-minute REST ingestion on a zero-dependency TypeScript Worker (`dead-reckoning-ingest`) verified by cross-language parity tests.

## Storage, concurrency, fencing and failure choices

- **Durable ownership lease (`collector_lease`):** A single-row fencing table (`id = 1`) stores `owner` (`local-mac` vs `cloudflare-worker`), monotonic `fencing_token`, `active_from_slot`, and short-lived run lock `expires_at`. Both the Cloudflare Worker and local Python `observatory tick` check the lease before any API call, preventing simultaneous authoritative collectors, duplicate credit consumption, or overlapping checkpoints.
- **Atomic D1 budgets and transactions:** Credit reservation executes as a single atomic conditional `INSERT INTO requests ... SELECT ... WHERE ... RETURNING id` statement enforcing daily (1,200), rolling 31-day (30,000), per-minute (10), and Demo (300/day, 8,000/31d) ceilings. Each task's observations, pool enrollment, gaps, raw blob, health update, and checkpoint commit together in one atomic `db.batch()` transaction.
- **Bounded retries and gaps:** Transient 429/5xx/transport errors retry up to 3 times with jittered backoff (capped at 15s per wait inside a Worker invocation) and persist 429 `cooldown`. Missed real-time windows remain explicitly recorded as `missed_slots` gaps without invented observations.
- **Protected monitoring:** `dead-reckoning-ingest` exposes a single read-only `GET /health` endpoint protected by constant-time SHA-256 verification of Bearer secret `DR_STATUS_TOKEN`, returning `401` with `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store` to unauthenticated requests. No raw market values, pool addresses, or secrets appear in health output.
- **Private R2 archive gate:** Historical >24h R2 archival of licensed CoinGecko observations is explicitly gated (`DR_R2_ARCHIVE_ENABLED=0`) until CoinGecko clarifies archive rights in [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md).

## Outbound WebSocket evaluation

Cloudflare Durable Objects **WebSocket Hibernation supports only incoming (server-accepted) WebSockets (`ctx.acceptWebSocket()`)**. Outgoing client WebSockets (`new WebSocket()` to `wss://stream.coingecko.com/v1`) do **not** hibernate: holding an outbound socket open prevents Durable Object eviction for up to 15 minutes (incurring active duration billing) and still does not guarantee continuous 24/7 uptime across evictions or reconnects.

**Decision:** Do not build a Durable Object outbound streaming daemon. Keep authoritative Cloudflare ingestion strictly on 15-minute REST Cron Triggers, preserve `stream` table schema parity for out-of-band short samples, and report `ws_coverage_mode: "out_of_band_sampled_only"` explicitly in operational health telemetry so sampled snapshots are never conflated with continuous streaming coverage.

## Hosting summary

| Component | Role | Status |
|---|---|---|
| Cloudflare Worker `dead-reckoning-ingest` + D1 `dead-reckoning-ingest` (ENAM) | Authoritative autonomous 15-minute REST collector + private `/health` telemetry | Active (Phase 0.5) |
| Local macOS `launchd` (`com.elasticbanana.dead-reckoning`) | Retained disabled rollback collector (plist preserved, fenced by `collector_lease`) | Standby / Disabled |
| Local Python + DuckDB (`observatory/`) | Behavioral reference, parity verification, migration/reconciliation tooling, and Phase 1 research workbench | Active |
| Future Public Worker (`https://deadreckoning.elasticbanana.com`) | Separate read-only presentation Worker with independent bindings and zero CoinGecko secrets | Deferred to Phase 1 |

## Proof of Signal protocol for Phase 1

1. Assign an independently generated random challenge ID before feature extraction. The private challenge registry maps it to the eligible subject, as-of instant, target, deadline, and settlement policy. Publish a versioned challenge roster of permitted identifiers before a round for independent verification.
2. All adapters implement the same logical call, `predict(challenge, as_of_features, model_revision) -> probability_ppm | abstain`. Use integers 0–1,000,000, a frozen feature schema, provider/model revision, prompt or algorithm revision, seed when supported, timeout, and maximum inference cost. Statistical baselines use the same input and deadline. Restrict network tools and retrieval to the frozen feature set. External AI services receive exclusively inputs cleared for such transfer. An offline model can run privately.
3. Freeze the envelope as UTF-8 JSON using RFC 8785 canonicalization with schema ID, challenge ID, model revision, decision time, horizon, target, probability or abstention, unique 256-bit cryptographic nonce, and sequence. Commit SHA-256 over a domain-separation prefix and the canonical bytes. Model-owned predictions alone enter this envelope. Exclude raw prices, observations, and hashes of licensed observations.
4. Persist immutable envelopes locally before submission. In a future authorized devnet trial, send just the protocol version, round ID, and digest (or Merkle root with a deterministic challenge order) via Solana Memo using a dedicated project signer. Reserve enforceable deadlines and fees before any mainnet decision. This phase performs zero transactions.
5. Record cluster, program, transaction signature, finalized slot, block time, challenge deadline, and commitment bytes. Independently fetch the finalized transaction via RPC and recompute the revealed digest or Merkle path. Require the anchor to precede the start of the forecast horizon and meet the registered deadline. Handle missing block time or finality as ineligible. Local file times cannot establish independent precedence. Batch roots must be anchored before **every** included challenge's horizon begins.
6. Settle once from the versioned observation policy after the horizon. Keep reveal, settlement, correction, and supersession as new events. The first valid pre-deadline commitment per challenge/model is binding. A missing reveal is visible against the advance roster. This prevents selecting winners after outcomes arrive.

The local contract in `observatory/forecast.py` implements as-of feature access, a provider-independent adapter interface, and offline commitment/reveal verification. The digest prefix is the ASCII string `dead-reckoning/forecast/v1` followed by a NUL byte. Synthetic tests verify late-receipt exclusion, deadline enforcement, and changed-forecast detection. Live model integrations, scoring, a forecast journal, commitment submission, and a public verifier are Phase 1 work. [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) · [Solana transactions](https://solana.com/docs/core/transactions)
