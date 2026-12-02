# Dead Reckoning — Phase 3.5 Recovery & Operational Activation

**Window:** 2026-12-01 23:35 UTC → 2026-12-02 (live)
**Scope:** recover the interrupted `SOLANA_RPC_URL` fix, make autonomous evidence collection and
Devnet attestation real, add the publication-only storage layer, and add actionable monitoring.
**Spend:** `$0.00` — existing Cloudflare resources plus the free RPC entitlement only. No mainnet
expenditure, no AI inference budget, no new subscription.

---

## 1. Recovery: what the interrupted run left behind

| Item | State found | Action taken |
| --- | --- | --- |
| Git | `main` clean and already pushed (`adbd3af`); no stash, no uncommitted fix | Resumed from that checkpoint; no completed phase rewritten |
| `SOLANA_RPC_URL` | Configured by the operator as an **encrypted secret** (Helius), but still present as a **plaintext `vars` entry** plus a blocked public fallback in `wrangler.jsonc` | Removed from every template; secret-only thereafter |
| Collection | `1` pool / `1` snapshot at `00:00 UTC`; hourly forecast round `indep-1796169600-1h` staged a Merkle root but no Devnet transaction | Continued collecting; added Devnet broadcast lane |
| Devnet signer | Funded with `1.0` Devnet SOL (`6opBRnf…STB48`) | Provisioned as `DR_DEVNET_SIGNER` (encrypted) and used by the Worker |
| Publication | Static bundles only; no automated refresh | Private R2 bucket + validated 15-minute refresh |

## 2. RPC configuration fix (acceptance criterion 1)

**Configuration conflict removed.** `forecast-worker/wrangler.jsonc` no longer contains
`SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URL`, or any provider host. The tracked template is redacted and
the real database id lives only in the gitignored `wrangler.local.jsonc`.

**Secret preservation verified.** After deploying new code twice:

```
$ wrangler secret list -c wrangler.local.jsonc
DR_DEVNET_SIGNER   secret_text
DR_FORECAST_TOKEN  secret_text
SOLANA_RPC_URL     secret_text
```

**Connectivity verified from the deployed Worker.** `indep_coverage_log.endpoint_host =
mainnet.helius-rpc.com` with `status = "200"` for every Phase 3.5 ledger row (`getSignaturesForAddress`,
`getTransaction`, `getMultipleAccounts`) — i.e. the authenticated endpoint is genuinely reachable from
Cloudflare, unlike the keyless public hosts.

**Provider rate limits and weighted credit budgets enforced** (`forecast-worker/src/rpc.ts`):

- Weighted credits per method (`getTransaction`/`getMultipleAccounts`/`getSignaturesForAddress`/
  `getLatestBlockhash`/`sendTransaction` = 1, unknown = 5, `getProgramAccounts` = 25) charged against
  `DR_RPC_CREDITS_PER_TICK=24`, `DR_RPC_DAILY_CREDITS=5000`, `DR_RPC_MONTHLY_CREDITS=100000`, persisted
  per UTC day/month in `indep_rpc_usage`.
- Requests paced under `DR_RPC_MAX_CALLS_PER_SECOND=5`.
- Budget exhaustion stops the window cleanly (no calls, no spend) and raises
  `rpc_credit_budget_pressure`; it never retries.

**Persistent retries against blocked public endpoints prevented.** `PUBLIC_RPC_HOSTS` is refused by
policy (`DR_ALLOW_PUBLIC_RPC_FALLBACK="0"`), and any `403`/`429` (or three consecutive failures) sets
`indep_rpc_endpoint_state.blocked_until = now + DR_RPC_ENDPOINT_COOLDOWN_S`; the client skips blocked
hosts and a later tick cannot retry one inside its cooldown. Tests cover both behaviours.

## 3. Independent evidence collection (criteria 2, 3)

Independent PumpSwap collection runs unattended on `*/15 * * * *`, snapshot-first (two
`getMultipleAccounts` credits reserved before discovery), fair round-robin across tracked pools, and
records `coverage_ratio`, `rpc_calls_used` and `rpc_credits_used` per window.

| Window (UTC) | Tracked | Snapshotted | Coverage | Credits | Endpoint status |
| --- | --- | --- | --- | --- | --- |
| 00:00 | 1 | 1 | 1.00 | (pre-governance) | 200 |
| 00:15 | 5 | 5 | 1.00 | (pre-governance) | 200 |
| 00:30 | 9 | 9 | 1.00 | 9 | 200 |

Three consecutive scheduled windows are verified at `100 %` coverage with zero failed windows
(`missingness.failed_windows_6h = 0`). Coverage, missingness and weighted RPC consumption are reported
explicitly in `/diagnostics` (`missingness`, `rpc_budget`, `latest_coverage`) and in the published
artifact (`panels.data_quality`).

Prospective forecasts are issued by the hourly round at the top of each hour; outcome resolution is
deterministic (`resolved_positive` / `resolved_negative` / `censored_incomplete_coverage`) and cannot be
back-filled.

## 4. Devnet attestation (criterion 5)

**Signer balance verified:** `getBalance(6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48)` on
`api.devnet.solana.com` returned `1 000 000 000` lamports (`1.0` Devnet SOL).

**Autonomous mechanism (no laptop).** `forecast-worker/src/attestation.ts`:

- Builds the legacy Memo v2 wire transaction (header/account-keys/blockhash/instruction) and signs it
  with Ed25519 through WebCrypto by importing the 32-byte seed as PKCS#8. The produced bytes are
  **identical** to the zero-dependency reference `ops/solana_memo.mjs`; a unit test asserts exact
  `txBase64` and signature equality for the same key, memo and blockhash.
- Rejects any endpoint containing `mainnet` before a transaction exists, so mainnet spending is
  structurally impossible (`mainnet_submission_prohibited`, covered by test).
- Runs **inline in the tick that creates the round**, so the transaction lands inside the
  `deadline_utc = origin_utc - 1` broadcast window the compact memo itself promises. The mainnet
  secret is never sent to Devnet: the Devnet endpoint is derived (provider mainnet host → provider
  devnet host) or falls back to the public Devnet RPC; the derived URL is never logged or published.
- Re-verifies the finalized transaction from a `finalized` JSON-RPC response: memo payload equality,
  execution success, slot/`blockTime`, and temporal precedence (`blockTime <= deadline_utc < origin_utc`).
  Anything else is recorded as a failure with its reason — including `commitment_window_elapsed`, which
  skips a missed window **without** spending a transaction.
- Persists every attempt in `forecast_attestations` (`cluster='devnet'`) and flips
  `forecast_commitments.verified` only on success.

**Devnet is clearly distinguished from mainnet** everywhere: `cluster='devnet'` in D1,
`attestation_cluster` in the published artifact, Devnet wording in `/diagnostics`, and explicit "no
mainnet transaction" statements in the runbook and this report.

**Independent verification tooling:** `ops/verify_devnet_attestation.py` re-fetches the finalized
transaction from Devnet, rebuilds the Merkle root from persisted `forecast_records`, verifies every
inclusion proof, checks precedence, and writes a Receipt Book-compatible receipt
(`.private/devnet-receipt.json`) that the browser verifier (`web/public/js/crypto.js`) can validate
offline.

## 5. Publication-only storage and refresh (criterion 6)

- Dedicated private R2 bucket `dead-reckoning-publication` (created, private, no public route).
- `forecast-worker/src/publication.ts` rebuilds the artifact **from the independent forecasting D1
  database only** — aggregates, model registry, resolution statuses, coverage/missingness, RPC credit
  usage and public Devnet receipts. No licensed observation, credential, database id, account id, or
  pool/mint address can be emitted (forbidden-key scan plus base58 check on restricted classes).
- Validation is fail-closed immediately before the write (mirrors `observatory/publish.py` and
  `web/src/publication.ts`); a rejected artifact writes nothing and logs `status='failed'` plus a
  `publication_failure` alert.

## 6. Operational monitoring (criterion 7)

`forecast-worker/src/monitor.ts` derives every signal from persisted D1 state and dedupes alerts hourly
in `ops_alerts`. Exposed in `/diagnostics.alerts` and mirrored into the published artifact's
`system_health.alerts`:

| Signal | Alert kind | Verified live |
| --- | --- | --- |
| Stale observations | `stale_observations` | evaluated every tick |
| Failed collection windows | `failed_collection_windows` | yes (`failed_windows_6h = 0`) |
| RPC throttling / credit exhaustion | `rpc_throttling`, `rpc_credit_budget_pressure` | yes — the historical keyless `403`/`429` rows produced a real `rpc_throttling` alert |
| Forecast issuance / resolution failure | `forecast_issuance_failure`, `forecast_resolution_failure` | yes (`overdue_challenges` tracked) |
| Attestation failure | `attestation_failure` | yes — a real failed attempt produced one |
| Publication failure | `publication_failure` | covered by tests and the ledger path |

CoinGecko ingestion alerting is untouched: `dead-reckoning-ingest` continued reporting `stale: false`,
`gaps: 0`, `rejected_rows: 0` throughout.

## 7. Governance & spending (criterion 9)

- CoinGecko licensing clarification remains pending; `DR_ALLOW_LICENSED_FORECASTING="0"` and every
  licensed panel stays `licensing_restricted`.
- AI inference budget stays `$0.00` (`DR_AI_BUDGET_USD_DAY="0"`); no provider credential exists.
- Only existing Cloudflare resources (two Workers, two D1 databases, one private R2 bucket) plus the
  operator's free RPC entitlement are used. No new subscription; no mainnet transaction.
- Retention and external-transfer restrictions are unchanged; `.private/` stays gitignored and the
  history scan finds no credentials or restricted data.

## 8. Verification (criterion 8)

| Check | Result |
| --- | --- |
| `uv run --locked pytest -q` | **61 passed** |
| `worker/`: `tsc --noEmit` + `npm test` | **0 type errors, 11 passed** |
| `forecast-worker/`: `tsc --noEmit` + `npm test` | **0 type errors, 17 passed** |
| `web/`: `tsc --noEmit` + `npm test` | **0 type errors, 4 passed** |
| `uvx ruff check .` / `ruff format --check .` | clean |
| `python3 ops/scan.py --history` | clean (0 findings) |
| GitHub Actions CI on `main` | **green** |
| Local ↔ remote | synchronized with `origin/main` |

The scanner gained two rules (`solana provider rpc url`, `coingecko pro host with key`) so an
authenticated provider URL or header credential can never be committed silently.

## 9. Status of the two time-boxed verifications

| Requirement | Status |
| --- | --- |
| Three consecutive successful collection windows | **Verified** (`00:00`, `00:15`, `00:30` UTC; four by `00:45`) |
| Genuine prospective forecast batch issued | **Verified** — hourly round `indep-1796169600-1h`: 2 challenges × 3 models = 6 committed forecasts, Merkle root `fd5ba586…b076` |
| Genuine prospective batch **resolved** | **Pending by construction.** Maturity is `origin_utc + 3600 + 1200` = `2026-12-02T01:21:49Z`; the `01:30` UTC tick is the first that can settle it. Resolution is never back-filled or simulated. |
| Live Devnet attestation verified | **Pending by construction.** Windows `00:00`/`00:15`/`00:30` predate the secret being provisioned or the signing lane existing; the `00:45` tick therefore records `commitment_window_elapsed` without spending a transaction, and the first genuinely prospective attestation is the `01:00` round (inline, seconds after creation). |

The remaining checks are two scheduled ticks away each; both are observed through
`/diagnostics` (`resolution_statuses`, `attestations`) and, for the attestation,
`ops/verify_devnet_attestation.py --signature <sig> --round-id <round>`.

- Every write records `artifact_id`, target key, SHA-256 and byte size in `forecast_publication_log`;
  `publication/manifest.json` carries the digest for external verification.
- The public Worker holds **no** ingestion/forecasting D1 bindings. It has a single
  read-only-by-convention binding to this bucket, re-validates at the edge, and returns `503` rather
  than serving an invalid published artifact (tested, including a tainted-artifact case).
