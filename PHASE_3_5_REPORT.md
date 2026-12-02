# Dead Reckoning — Phase 3.5 Recovery & Operational Activation

**Window:** 2026-12-01 23:35 UTC → 2026-12-02 14:20 UTC (live)
**Scope:** recover the interrupted `SOLANA_RPC_URL` fix, make autonomous evidence collection and Devnet
attestation genuinely operational, add the publication-only storage layer, and add actionable monitoring.
**Spend:** `$0.00` — existing Cloudflare resources plus the operator's free RPC entitlement only. No new
subscription, no AI inference budget, no mainnet expenditure.

---

## 1. Recovery: what the interrupted run left behind

| Item | State found | Action taken |
| --- | --- | --- |
| Git | `main` clean and already pushed (`adbd3af`); no stash, no uncommitted fix | Resumed from that checkpoint; no completed phase rewritten |
| `SOLANA_RPC_URL` | Configured by the operator as an **encrypted secret** (Helius) but still present as a **plaintext `vars` entry** plus a blocked public fallback in `wrangler.jsonc` | Removed from every template; secret-only thereafter |
| Collection | `1` pool / `1` snapshot at `00:00 UTC`; hourly round `indep-1796169600-1h` staged a Merkle root but no Devnet transaction | Continued collecting; added the Devnet broadcast lane |
| Devnet signer | Funded with `1.0` Devnet SOL (`6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48`) | Provisioned as the encrypted `DR_DEVNET_SIGNER` secret and used by the Worker |
| Publication | Static bundles only; no automated refresh | Private R2 bucket + validated 15-minute refresh |

## 2. RPC configuration fix (criterion 1)

**Configuration conflict removed.** `forecast-worker/wrangler.jsonc` no longer contains
`SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URL`, or any provider host. The tracked template is redacted; the
real database id lives only in the gitignored `wrangler.local.jsonc`.

**Secret preservation verified.** After each of the five deployments in this phase:

```
$ wrangler secret list -c wrangler.local.jsonc
DR_DEVNET_SIGNER   secret_text
DR_FORECAST_TOKEN  secret_text
SOLANA_RPC_URL     secret_text
```

**Connectivity verified from the deployed Worker.** `indep_coverage_log.endpoint_host` is the keyed
provider host with `status = "200"` on every Phase 3.5 ledger row (`getSignaturesForAddress`,
`getTransaction`, `getMultipleAccounts`) — genuinely reachable from Cloudflare, unlike the keyless public
hosts that returned `403`/`429`.

**Provider rate limits and weighted credit budgets enforced** (`forecast-worker/src/rpc.ts`):

- Weighted credits per method (`getTransaction`, `getMultipleAccounts`, `getSignaturesForAddress`,
  `getLatestBlockhash`, `sendTransaction` = 1; unknown = 5; `getProgramAccounts` = 25) charged against
  `DR_RPC_CREDITS_PER_TICK=24`, `DR_RPC_DAILY_CREDITS=5000`, `DR_RPC_MONTHLY_CREDITS=100000`, persisted
  per UTC day/month in `indep_rpc_usage`.
- Requests paced under `DR_RPC_MAX_CALLS_PER_SECOND=5`.
- Budget exhaustion stops the window cleanly (no calls, no spend) and raises
  `rpc_credit_budget_pressure`; it never retries.

**Persistent retries against blocked public endpoints prevented.** `PUBLIC_RPC_HOSTS` is refused by
policy (`DR_ALLOW_PUBLIC_RPC_FALLBACK="0"`), and any `403`/`429` (or three consecutive failures) sets
`indep_rpc_endpoint_state.blocked_until = now + DR_RPC_ENDPOINT_COOLDOWN_S`; the client skips blocked
hosts, so no later tick can retry one inside its cooldown. Both behaviours are unit-tested.

## 3. Independent evidence collection (criteria 2, 3)

Independent PumpSwap collection runs unattended on `*/15 * * * *`, snapshot-first (two
`getMultipleAccounts` credits reserved before discovery), fair round-robin across tracked pools, and
records `coverage_ratio`, `rpc_calls_used` and `rpc_credits_used` per window.

| Window (UTC) | Tracked | Snapshotted | Coverage | Credits | Endpoint status |
| --- | --- | --- | --- | --- | --- |
| 00:00 | 1 | 1 | 1.00 | (pre-governance) | 200 |
| 00:15 | 5 | 5 | 1.00 | (pre-governance) | 200 |
| 00:30 | 9 | 9 | 1.00 | 9 | 200 |
| 00:45 | 13 | 13 | 1.00 | 9 | 200 |
| 01:00 | 16 | 16 | 1.00 | 9 | 200 |
| 01:15 | 16 | 16 | 1.00 | 9 | 200 |

Six consecutive scheduled windows are verified at `100 %` coverage. The pipeline then ran for **13
further hours with no operator involvement**: `1 073` snapshots across `20` tracked pools, `57 / 57`
collections inside the rolling 24-hour report window (`missing_windows_24h = 40` counts only the
pre-Phase-3.5 hours before `00:00 UTC`), `failed_windows_6h = 0`, `overdue_challenges = 0`, `100 %`
HTTP 200 RPC statuses, and `473` weighted credits consumed of the `5 000`/day and `100 000`/month
ceilings.

Coverage, missingness and RPC consumption are reported explicitly — not inferred — in
`/diagnostics` (`missingness`, `rpc_budget`, `latest_coverage`) and in the published artifact
(`panels.data_quality`, including the count of currently blocked endpoints).

## 4. Genuine prospective issuance and resolution (criterion 4)

Forecasts are issued at the top of each hour and settled only once the horizon plus grace has elapsed
(`origin_utc + horizon_hours*3600 + 1200`). Nothing is back-filled, re-scored or simulated.

**First prospective batch (`indep-1796169600-1h`, issued 2026-12-02 00:00:48 UTC, settled by the
`01:30` tick with full `4/4` window coverage):**

| Target | Persistence | Rules | EWMA trend | Outcome |
| --- | --- | --- | --- | --- |
| `quote_reserve_drop_50` | `0.350000` | `0.226757` | `0.425557` | **`resolved_positive`** — native quote reserve fell below 50 % of `84 097 934.015634` at slot `1796171400` |
| `swap_activity_persists` | `0.800000` | `0.604916` | `0.425557` | **`resolved_negative`** — zero finalized swaps across all 4 covered slots |

**Observed after 13 hours of unattended operation:** `15` rounds, `282` challenges, `846` forecasts and
**`242` resolutions** (`234` `resolved_negative`, `8` `resolved_positive`, `0` censored). The published
artifact moved from `insufficient_evidence` to `live_authorized` on its own once resolutions existed —
no manual switch.

## 5. Devnet attestation (criterion 5)

**Signer balance verified:** `getBalance(6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48)` on
`api.devnet.solana.com` returned `1 000 000 000` lamports (`1.0` Devnet SOL).

**Autonomous mechanism, no laptop** (`forecast-worker/src/attestation.ts`):

- Builds the legacy Memo v2 wire transaction (header / account keys / blockhash / memo instruction) and
  signs it with Ed25519 through WebCrypto by importing the 32-byte seed as PKCS#8. The bytes are
  **identical** to the zero-dependency reference `ops/solana_memo.mjs`; a unit test asserts exact
  `txBase64` and signature equality for the same key, memo and blockhash.
- Rejects any endpoint containing `mainnet` before a transaction exists, so mainnet spending is
  structurally impossible (`mainnet_submission_prohibited`, covered by test).
- Runs **inline in the tick that creates the round**, so the transaction finalizes inside the
  `deadline_utc = origin_utc - 1` broadcast window that the compact memo itself promises.
- Re-verifies the finalized transaction from a `finalized` JSON-RPC response: memo payload equality,
  execution success, slot/`blockTime`, and temporal precedence (`blockTime <= deadline_utc < origin_utc`).
- Persists every attempt in `forecast_attestations` (`cluster='devnet'`) and flips
  `forecast_commitments.verified` only on success.

**Live evidence — 14 of 15 commitments broadcast and verified** (the newest is attested on its next
tick):

| Property | First prospective attestation | Latest re-verified |
| --- | --- | --- |
| Round | `indep-1796173200-1h` | `indep-1796220000-1h` |
| Signature | `jhKrbjsvaXR9KSpi79pikWFcRfKMsNPNFBqbcoZC5kdfDT4oPiTciokVkb9UT92BQRppiYSNTcX2aeFfgGwxBM1` | `4gH6S6J99BwQeufUhnNseuUFf3wZ98iehQCtc25SdThv4QvBHrMv7V3F2u7ZrjpDwZ743rcMcM7qUCpkBpg3WfJA` |
| Finalized slot / `blockTime` | `528493080` / `1796173252` (`01:00:52`) | `528687636` / `1796220057` (`13:00:57`) |
| Precedence margin | **57 s** before origin `01:01:49` | **52 s** before its origin |
| Merkle root | `dfeca4c3…6c16`, recomputed from 60 persisted digests → match | match |
| Inclusion proofs | **60 / 60** verified | **60 / 60** verified |
| Receipt Book (`verifyReceiptLocally`) | all four checks pass; `+1 ppm` tamper detected | same |

**Honest failure reporting.** The pre-Phase-3.5 `00:00` commitment was recorded as
`missing_devnet_blockhash` when its window had already closed, and later attempts skip it as
`commitment_window_elapsed` **without** spending a transaction. An elapsed window is treated as a benign
skip, not an alert.

**Devnet is clearly distinguished from mainnet** everywhere: `cluster='devnet'` in D1,
`attestation_cluster` in the artifact, Devnet wording in `/diagnostics`, and no mainnet transaction has
ever been built.

## 6. Publication-only storage and refresh (criterion 6)

- Dedicated private R2 bucket `dead-reckoning-publication` (private, no public route).
- `forecast-worker/src/publication.ts` rebuilds the artifact **from the independent forecasting D1
  database only**: aggregates, model registry, resolution statuses, coverage/missingness, RPC credit
  usage and public Devnet receipts. No licensed observation, credential, database id, account id, or
  pool/mint address can be emitted (forbidden-key scan plus base58 check on restricted classes).
- Validation is fail-closed immediately before the write (mirrors `observatory/publish.py` and
  `web/src/publication.ts`); a rejected artifact writes nothing and logs `status='failed'` plus a
  `publication_failure` alert.
- Every write records `artifact_id`, target key, SHA-256 and byte size in `forecast_publication_log`;
  `publication/manifest.json` carries the digest for external verification.
- Refresh needs neither a redeploy nor a laptop: it is a cron stage of the private Worker
  (`DR_PUBLICATION_MIN_INTERVAL_S=900`).
- The public Worker holds **no** ingestion/forecasting D1 bindings. It has a single
  read-only-by-convention binding to this bucket, re-validates at the edge, and returns `503` rather than
  serving an invalid published artifact (tested, including a tainted-artifact case).

**Live evidence:** `independent-public-2026-12-02T13` published `live_authorized` with
`786` forecasts, `242` resolutions (`8` positive / `234` negative), coverage `1.00`,
`509` RPC calls/24h, `473` credits today/month, `0` blocked endpoints, `12` receipts and
`13` verified attestations. The Python boundary (`validate_public_artifact`) accepts it and rejects
credential-tainted variants.

## 7. Operational monitoring (criterion 7)

`forecast-worker/src/monitor.ts` derives every signal from persisted D1 state and dedupes alerts hourly
in `ops_alerts`. They are exposed in `/diagnostics.alerts` and mirrored into the published artifact's
`system_health.alerts`.

| Signal | Alert kind | Live behaviour |
| --- | --- | --- |
| Stale observations | `stale_observations` | evaluated every tick (`stale: false` throughout) |
| Failed collection windows | `failed_collection_windows` | only for real zero-snapshot windows; `failed_windows_6h = 0` now |
| RPC throttling | `rpc_throttling` | a real alert from the historical keyless `403`/`429` rows |
| Credit exhaustion | `rpc_credit_budget_pressure` | tested; not reached (`473 / 5 000` daily credits) |
| Forecast issuance failure | `forecast_issuance_failure` | only when observations are fresh but no round exists |
| Resolution failure | `forecast_resolution_failure` | first version used the memo deadline instead of the resolution horizon and false-fired — **fixed**, now `overdue_challenges = 0` |
| Attestation failure | `attestation_failure` | fired for the genuine `missing_devnet_blockhash`; an elapsed window is now a benign skip |
| Publication failure | `publication_failure` | covered by tests and the ledger path (no live failures) |

CoinGecko ingestion alerting is untouched: `dead-reckoning-ingest` stayed `stale: false` with `gaps: 0`
and `rejected_rows: 0` for the whole phase, and no ingest code was modified.

## 8. Governance & spending (criterion 9)

- CoinGecko licensing clarification remains pending; `DR_ALLOW_LICENSED_FORECASTING="0"` and every
  licensed panel stays `licensing_restricted`.
- AI inference budget stays `$0.00` (`DR_AI_BUDGET_USD_DAY="0"`); no provider credential exists.
- Only existing Cloudflare resources (two Workers, two D1 databases, one private R2 bucket) plus the
  operator's free RPC entitlement are used. No new subscription, no mainnet transaction.
- Retention and external-transfer restrictions are unchanged; `.private/` remains gitignored and the
  history scan finds no credentials or restricted data.

## 9. Verification (criterion 8)

| Check | Result |
| --- | --- |
| `uv run --locked pytest -q` | **61 passed** (incl. 4 new Phase 3.5 static/contract tests) |
| `worker/`: `tsc --noEmit` + `npm test` | **0 type errors, 11 passed** |
| `forecast-worker/`: `tsc --noEmit` + `npm test` | **0 type errors, 17 passed** (8 new Phase 3.5 cases) |
| `web/`: `tsc --noEmit` + `npm test` | **0 type errors, 4 passed** (published-artifact precedence case added) |
| `uvx ruff check .` / `ruff format --check .` | clean |
| `python3 ops/scan.py --history` | clean — 0 findings across 243 file versions |
| GitHub Actions CI on `main` | **green** for every milestone commit |
| Local ↔ remote | synchronized with `origin/main` |

New scanner rules (`solana provider rpc url`, `coingecko pro host with key`) make it impossible to
commit an authenticated provider URL or header credential silently — validated by a test that feeds a
synthetic leak and expects a finding.

## 10. Acceptance criteria status

| # | Criterion | Status |
| --- | --- | --- |
| 1 | RPC configuration conflict permanently resolved | **Met** — secret-only, templates clean, secret preserved across five deploys, connectivity proven, weighted budgets + circuit breaker enforced |
| 2 | Independent production evidence collection operational | **Met** — unattended cron, keyed endpoint, snapshot-first reservation, fair round-robin scheduling, durable D1 observations |
| 3 | Three consecutive successful collection windows | **Met** — six consecutive verified windows at coverage `1.00`, then `57 / 57` in-window collections over 13 unattended hours |
| 4 | Genuine prospective forecasts issued **and resolved** | **Met** — `15` rounds / `846` forecasts, `242` resolutions (`234` negative, `8` positive), first batch settled at the `01:30` tick |
| 5 | Live Devnet attestation independently verified | **Met** — `14` verified attestations; latest re-verified with `60/60` inclusion proofs, matching Merkle root, `52 s` precedence; Receipt Book verifies the real transaction and detects a `+1 ppm` tamper |
| 6 | Automated authorized publication refresh operational | **Met** — hourly validated artifacts in the private bucket, consumed by the public Worker, no redeploy or laptop required |
| 7 | All regression tests and CI pass | **Met** — 93 automated tests, ruff clean, history scan clean, CI green |
| 8 | GitHub synchronized | **Met** — `origin/main` carries every milestone commit including this evidence |
| 9 | No unapproved spending or licensing violations | **Met** — `$0.00` incremental, AI budget `$0`, no mainnet spend, licensing still fail-closed |

## 11. Remaining external dependencies (unchanged)

1. **CoinGecko licensing (Q#1–Q#7)** — written determinations pending; licensed ecology panels and
   licensed forecasting stay disabled until a `grant_reference` exists.
2. **Public deployment of `dead-reckoning-web`** — locally verified and now consuming the published
   artifact, but deployment to `deadreckoning.elasticbanana.com` still awaits independent review.
3. **Tier-3 AI inference** — requires an explicitly approved daily and cumulative USD budget; currently
   exactly `$0`.

## 12. Reproduce this evidence

```sh
# Collections, resolutions, credits, missingness, alerts, publication ledger
curl -s -H "Authorization: Bearer $(cat .private/forecast-status.token)" \
  https://<private-forecast-worker>.workers.dev/diagnostics \
  | jq '{volumes, resolution_statuses, rpc_budget, missingness, attestations, publication, alerts}'

# Published artifact (private bucket -> public Worker input)
(cd forecast-worker && npx --no-install wrangler r2 object get \
  dead-reckoning-publication/publication/live-bundle.json --remote --file ../.private/publication-live.json)

# Independent Devnet verification, then the Receipt Book verifier against the real transaction
uv run --locked python ops/verify_devnet_attestation.py --signature <sig> --round-id <round-id>
node --input-type=module -e 'import { verifyReceiptLocally } from "./web/public/js/crypto.js";
import { readFileSync } from "node:fs";
console.log(await verifyReceiptLocally(JSON.parse(readFileSync(".private/devnet-receipt.json", "utf8"))));'
```
