# Instrument architecture · decision record v1

The station is a private, single-host Python process invoked on a timer. The code runs from a locked uv environment. The operational database is SQLite in WAL mode. DuckDB produces self-contained, compressed Parquet partitions for private analysis. No infrastructure provisioning is required.

```mermaid
flowchart LR
  A[CoinGecko REST] --> B[Budgeted collector]
  W[Short WebSocket samples] --> B
  B --> R[Private raw cache]
  B --> N[Private observations and cohort]
  B --> Q[Request ledger and checkpoints]
  N --> P[Private Parquet]
  P -. Phase 1 .-> F[As-of feature builder]
  F --> M[Statistical and AI adapters]
  M --> J[Forecast journal]
  J -. digest of forecast only .-> S[Solana receipt]
  J --> E[Outcome evaluator]
  E -. publication review .-> U[Aggregate public read model]
```

| Layer | Ownership and interface |
|---|---|
| Raw | Compressed JSON response bodies, keyed to REST request, and short-lived WS event payloads. No raw export endpoint. |
| Normalized | SQLite pool identities, both token mints, first-seen frame and typed pool observations. Each row identifies source, receipt, request and schema version. Request ledger supplies provider and route. Parquet joins the registry where available. UTC epoch columns are explicitly named in the schema. |
| Derived | Phase 1 private DuckDB queries over as-of snapshots. Persist methodology ID, input acquisition watermark, transformation revision and coverage alongside every result. |
| Forecast | Separate append-only store for model-owned outputs, independent challenge IDs, receipts and later settlements. No provider responses in the envelope. |
| Presentation | Future static vanilla-JS application reading an allowlisted aggregate projection. Only approved quantities leave private storage. Dashboard availability can outlive premium acquisition with clear timestamps and coverage. |

## Storage, process and failure choices

SQLite supplies uniqueness, concurrent atomic reservations, cheap row checkpoints and transactional membership updates. Each acquisition commits its observations and checkpoint together. A crash after reserving a credit leaves a conservative charge. A crash after a response and before its transaction may need another request. A completed task is skipped on restart. Missed real-time windows stay missing. A lock serializes station writers, while a separate audit lock and SQLite ledger permit bounded probes. The timer reopens the database and reads configuration each invocation.

Parquet is convenient for immutable analytical slices, but in-place upserts and small concurrent writes would complicate recovery. DuckDB reads local Parquet without a service or an extension download. Atomic rename protects readers from interrupted export. Partitions can be regenerated from the private store. A network filesystem is inappropriate for this SQLite writer. On another machine run **one** collector after a controlled state transfer.

## Hosting and alternatives

| Option | Decision |
|---|---|
| Current Mac user LaunchAgent | Operates while logged in and awake, re-runs every minute and fetches each scheduled task once. Sleep and logout create measured gaps. No new hosting charge. |
| Existing always-on Linux host | Preferred private handoff when an authorized host with encrypted local storage exists. Use the same uv lock and systemd timer. Move the ledger and checkpoints at the same cutover as the credential. No platform rewrite. |
| Cloudflare Worker Cron + D1 | Viable durable REST alternative. Implement the same reservation and per-slot uniqueness rules in D1 transactions. Cron uses UTC. Explicitly budget writes including indexes. A timer is suitable for bounded samples, while a continuous socket needs a separately operated service. |
| R2 + Workers static UI | R2 can hold private lifecycle-managed Parquet if licensing and hosting are approved. D1 can serve a small aggregate read model. Keep buckets private and give the public Worker access only to the presentation layer. |
| Hosted primary Postgres, Kafka, distributed stream processors | At the current single-writer volume these introduce services without solving the access or sampling limits. Reconsider when durable concurrent consumers or independent writers are required. |

Cloud services are design options. No Cloudflare resources were created. Pricing assumptions are in [COST_MODEL.md](COST_MODEL.md). [Workers Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Proof of Signal protocol for Phase 1

1. Assign an independently generated random challenge ID before feature extraction. The private challenge registry maps it to the eligible subject, as-of instant, target, deadline and settlement policy. Publish a versioned challenge roster of permitted identifiers before a round for independent verification.
2. All adapters implement the same logical call, `predict(challenge, as_of_features, model_revision) -> probability_ppm | abstain`. Use integers 0–1,000,000, a frozen feature schema, provider/model revision, prompt or algorithm revision, seed when supported, timeout and maximum inference cost. Statistical baselines use the same input and deadline. Restrict network tools and retrieval to the frozen feature set. External AI services receive exclusively inputs cleared for such transfer. An offline model can run privately.
3. Freeze the envelope as UTF-8 JSON using RFC 8785 canonicalization with schema ID, challenge ID, model revision, decision time, horizon, target, probability or abstention, unique 256-bit cryptographic nonce and sequence. Commit SHA-256 over a domain-separation prefix and the canonical bytes. Model-owned predictions alone enter this envelope. Exclude raw prices, observations and hashes of licensed observations.
4. Persist immutable envelopes locally before submission. In a future authorized devnet trial, send just the protocol version, round ID and digest (or Merkle root with a deterministic challenge order) via Solana Memo using a dedicated project signer. Reserve enforceable deadlines and fees before any mainnet decision. This phase performs zero transactions.
5. Record cluster, program, transaction signature, finalized slot, block time, challenge deadline and commitment bytes. Independently fetch the finalized transaction via RPC and recompute the revealed digest or Merkle path. Require the anchor to precede the start of the forecast horizon and meet the registered deadline. Handle missing block time or finality as ineligible. Local file times cannot establish independent precedence. Batch roots must be anchored before **every** included challenge's horizon begins.
6. Settle once from the versioned observation policy after the horizon. Keep reveal, settlement, correction and supersession as new events. The first valid pre-deadline commitment per challenge/model is binding. A missing reveal is visible against the advance roster. This prevents selecting winners after outcomes arrive.

The local contract in `observatory/forecast.py` implements as-of feature access, a provider-independent adapter interface and offline commitment/reveal verification. The digest prefix is the ASCII string `dead-reckoning/forecast/v1` followed by a NUL byte. Synthetic tests verify late-receipt exclusion, deadline enforcement and changed-forecast detection. Live model integrations, scoring, a forecast journal, commitment submission and a public verifier are Phase 1 work. [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) · [Solana transactions](https://solana.com/docs/core/transactions)
