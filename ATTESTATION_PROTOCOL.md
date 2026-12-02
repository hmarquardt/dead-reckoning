# Attestation Protocol — Solana Cryptographic Forecast Commitments

**Phase 4 amendment.** The private Worker pins Devnet origins and genesis before signing. A successful prospective attestation requires the locally signed transaction, exact memo, expected signer, finalized RPC result and observation before the deadline. Legacy timestamps establish block inclusion bounds only. For real independently rechecked signatures and the missed first commitment, see [security review](SECURITY_REVIEW.md).


Every prospective forecast in Dead Reckoning receives a cryptographic receipt before the forecast origin timestamp. Receipts are batched into a domain-separated Merkle tree per round and formatted into a compact Solana Memo v2 payload so any third party can independently verify that predictions existed unchanged prior to event outcomes.

## What a Solana Commitment Proves — and Does Not Prove

**What it PROVES:**
- The exact canonical forecast envelope (model revision, probability or abstention, target, horizon, sequence, decision timestamp, and 256-bit random salt) existed prior to the finalized Solana transaction `blockTime`.
- No forecast inside a committed round was retroactively edited, replaced, or cherry-picked after `origin_utc`.

**What it DOES NOT PROVE:**
- The accuracy, completeness, or truthfulness of upstream market or RPC observations.
- The fairness or correctness of downstream outcome resolution (which must be audited separately from versioned open resolution code and independent evidence).
- That a competing model did not abstain selectively or rely on external data outside the commitment boundary (addressed separately via matched-case leaderboard rules and frozen `EvidencePacket` hashes).

**Governance invariant:** Commitments, Merkle roots, and Solana Memo payloads contain **only** protocol version, round ID, leaf count, root digest, and deadline — **never** licensed observations, raw market prices, or hashes of licensed provider payloads.

## Canonical Forecast Commitment (`forecast/1`)

Implemented identically in Python (`observatory/forecast.py`) and TypeScript (`forecast-worker/src/forecast_engine.ts`):

1. Construct canonical JSON with alphabetically sorted keys and no whitespace (`separators=(",", ":")`):
   ```json
   {"challenge_id":"<32-hex>","decision_utc":1800000000,"horizon_hours":1,"model":"<revision>","nonce":"<64-hex>","origin_utc":1800000060,"probability_ppm":500000,"schema":"forecast/1","sequence":1,"target":"quote_reserve_drop_50"}
   ```
2. Prepend the domain separator `dead-reckoning/forecast/v1\0` and compute SHA-256 (lowercase 64-char hex).
3. Each forecast uses an independent 32-byte CSPRNG salt (`nonce`) to prevent brute-forcing discrete probabilities from committed digests before reveal.

## Domain-Separated Merkle Batching & Inclusion Proofs

Implemented in `observatory/attestation.py` and mirrored in `forecast-worker/src/forecast_engine.ts`:

- **Canonical leaf ordering:** Deduplicate lowercase 64-hex digests and sort lexicographically.
- **Leaf hash (`0x00` domain):** `SHA256(b"\x00dead-reckoning/merkle-leaf/v1\x00" + bytes.fromhex(digest))`
- **Internal node hash (`0x01` domain):** `SHA256(b"\x01dead-reckoning/merkle-node/v1\x00" + left + right)`
- **Odd node rule:** If a level has an odd number of nodes, duplicate the last node (`right = left`).
- **Inclusion proof (`generate_merkle_proof` / `verify_merkle_proof`):** Ordered list of `(sibling_hex, position)` steps recomputing the exact root and comparing in constant time (`hmac.compare_digest`).

## Compact Solana Memo v2 Payload

- **Program ID:** `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` (SPL Memo v2)
- **Payload format (`<= 160` UTF-8 bytes):**
  ```text
  DR1|<round_id>|<leaf_count>|<merkle_root_hex>|<deadline_utc>
  ```
- Example (108 bytes):
  ```text
  DR1|indep-1796162400-1h|6|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855|1796162759
  ```

## Replay Protection & Precedence Verification

`verify_finalized_memo_transaction(rpc_tx_result, expected_memo, earliest_origin_utc)` enforces all four checks against a finalized Solana `getTransaction` JSON-RPC response:

1. **Finalized & successful:** `rpc_tx_result` exists and `meta.err is None`.
2. **Strict precedence:** `int(blockTime) < int(earliest_origin_utc)` (commitments finalized at or after `origin_utc` are rejected as `commitment_not_prior_to_origin`).
3. **Exact payload match:** SPL Memo v2 instruction (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) or program log contains `expected_memo`.
4. **Replay protection:** `round_id` + `deadline_utc` inside the Memo payload and `(round_id, merkle_root)` primary key in `forecast_commitments` bind each onchain receipt to one specific pre-registered round; individual leaves additionally bind `(challenge_id, sequence, origin_utc, decision_utc)`.

## Zero-Dependency Solana Transaction Builder & Devnet Verification

`ops/solana_memo.mjs` uses Node 26 native `node:crypto` Ed25519 to construct, sign, and locally verify Solana legacy Memo v2 wire transactions without requiring the Solana CLI or third-party npm packages:

- **Offline build & local signature self-check:** `build_signed_memo_tx_offline(memo_payload, keypair_path)` produces a 254–266 byte signed Solana wire transaction and verifies the Ed25519 signature over the exact serialized message bytes (`verifiedLocal: true`).
- **Mainnet hard-block:** `submit_devnet_memo` and `ops/solana_memo.mjs submit-devnet` explicitly reject any `mainnet` RPC URL (`PermissionError`), guaranteeing zero mainnet SOL spend.
- **Empirical Devnet verification (2026-12-01):**
  - Connected live to `https://api.devnet.solana.com` (`solana-core 4.5.0-beta.0`, ~220 ms latency), fetched a live finalized Devnet blockhash, and built + locally Ed25519-verified a 266-byte Memo v2 wire transaction signed by Devnet-only pubkey `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` (keypair stored gitignored mode `0600` in `.private/devnet-signer.json`).
  - Live `requestAirdrop` on `api.devnet.solana.com` returned RPC error: `"The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com"`. Per anti-bot/CAPTCHA constraints, Dead Reckoning did **not** automate or bypass the web faucet.
  - Current status: Offline wire-tx signing, Ed25519 verification, Merkle proofs, and mocked finalized RPC verification are 100% tested and operational; autonomous Cloudflare rounds stage verified Merkle roots and Memo payloads in `forecast_commitments` (`cluster = 'local_merkle_staged'`). Live Devnet broadcast can be executed immediately once an operator funds `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` with free Devnet SOL via `https://faucet.solana.com`.

## Related Documents

- [FORECAST_PROTOCOL.md](FORECAST_PROTOCOL.md)
- [MODEL_REGISTRY.md](MODEL_REGISTRY.md)
- [RUNBOOK.md](RUNBOOK.md)
- [PHASE_2_REPORT.md](PHASE_2_REPORT.md)
