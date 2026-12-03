# Independent Solana Evidence Pipeline

Dead Reckoning maintains an **independently sourced** Solana onchain observation pipeline that operates with zero dependency on CoinGecko pool lists, CoinGecko API keys, or third-party USD pricing feeds. This pipeline serves two scientific goals:

1. **Longitudinal continuity:** Under CoinGecko's default 24-hour normalized retention limit, licensed observations cannot resolve 24-hour or 72-hour forecast targets or support multi-day survival cohorts. Direct finalized Solana blockchain observations are classified as `independently_sourced_evidence` and can be retained longitudinally without infringing provider licensing terms.
2. **Independent sampling frame:** Auditing aggregator discovery bias (e.g., Pump.fun representing 77.1% of CoinGecko page-1 Solana new-pool discoveries) requires a chain-native discovery frame that observes protocol activity directly on Solana Mainnet.

## Selected Protocol: PumpSwap AMM

| Property | Value |
| --- | --- |
| Network | Solana Mainnet (`https://api.mainnet-beta.solana.com`) |
| Program ID | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` (PumpSwap AMM) |
| Commitment level | `finalized` exclusively (eliminates rollback/fork ambiguity) |
| Account binary size | 301 bytes (Anchor account) |
| Verified Anchor discriminator | `f19a6d0411b16dbc` (first 8 bytes) |
| Python implementation | `observatory/solana_pilot.py` (isolated `.private/independent.sqlite`) |
| Production Worker implementation | `forecast-worker/src/pumpswap.ts` (isolated D1 `dead-reckoning-forecast`) |

### Empirically Verified Binary `Pool` Account Layout

Verified live against Solana Mainnet finalized accounts and cross-checked with `getMultipleAccounts(..., encoding="jsonParsed")` on decoded vault/mint addresses:

| Byte Range | Type | Field | Notes |
| --- | --- | --- | --- |
| `0..8` | `bytes[8]` | `discriminator` | Must equal `f19a6d0411b16dbc` |
| `8` | `u8` | `pool_bump` | PDA bump seed |
| `9..11` | `u16 LE` | `index` | Pool index for `(creator, base_mint, quote_mint)` |
| `11..43` | `pubkey (32B)` | `creator` | Base58-encoded pool creator |
| `43..75` | `pubkey (32B)` | `base_mint` | Base SPL token mint (cluster key for correlated evaluation) |
| `75..107` | `pubkey (32B)` | `quote_mint` | Quote SPL token mint (`So111...112` -> `native_wrapped_sol`) |
| `107..139` | `pubkey (32B)` | `lp_mint` | LP token mint |
| `139..171` | `pubkey (32B)` | `base_vault` | SPL token account holding base token reserves |
| `171..203` | `pubkey (32B)` | `quote_vault` | SPL token account holding native quote reserves |
| `203..211` | `u64 LE` | `lp_supply` | Current LP token supply (raw integer) |

## Independent Discovery & Aggregator CPI Handling

1. Query `getSignaturesForAddress(PUMPSWAP_PROGRAM_ID, { limit: 8, commitment: "finalized" })` and filter `err === null`.
2. Fetch bounded finalized transactions (`getTransaction`, `jsonParsed`, `maxSupportedTransactionVersion: 0`, `commitment: "finalized"`). If a newly finalized signature transiently returns `null` from a public RPC backend node, skip cleanly without crashing.
3. **Inner-instruction scanning (`classify_pumpswap_tx` / `classifyPumpSwapTx`):** Many Solana PumpSwap swaps execute via routers/aggregators (e.g., Jupiter) as Cross-Program Invocations (CPIs). The classifier therefore inspects **both** `transaction.message.instructions` and `meta.innerInstructions[*].instructions` to extract the PumpSwap `pool` address (`accounts[0]`), instruction kind (`create_pool`, `buy`, `sell`, `deposit`, `withdraw`, `other`), and fee-payer signer.
4. Batch-decode new pools and base mint metadata (`decimals`, `supply`, `mintAuthority`, `freezeAuthority`) using `getMultipleAccounts`.
5. Snapshot all tracked pools in just **2 batched `getMultipleAccounts` calls** (one `base64` batch for `lp_supply`, one `jsonParsed` batch for `base_vault` + `quote_vault` token amounts) — supporting up to 20 tracked pools within `<= 12` RPC calls per 15-minute tick.

## Native Reserves vs. USD Valuation Invariant

- Independent snapshots store **native token quantities** (`base_vault_amount`, `quote_vault_amount`, `lp_supply`) alongside `quote_asset_class` (`native_wrapped_sol`, `major_stablecoin`, or `exotic_non_canonical`).
- Native quote vault balances are **never** labeled or converted into USD liquidity without an independently authorized pricing source.

## Independent Chain-Native Forecast Targets

All three chain-native targets are defined strictly over `independently_sourced_evidence` and remain resolvable over 1h, 6h, 24h, and 72h horizons:

| Target | Definition over `[origin_slot, origin_slot + H]` | Eligibility |
| --- | --- | --- |
| `quote_reserve_drop_50` | Native `quote_vault_amount` falls strictly below `50%` of its pre-cutoff finalized origin balance (`q0 > 0`). | Pre-cutoff snapshot with `quote_vault_amount > 0` |
| `swap_activity_persists` | At least one finalized PumpSwap buy/sell transaction (`sum(swap_count) > 0`) is observed in the horizon window. | Valid pre-cutoff snapshot |
| `lp_supply_change` | Finalized `lp_supply` changes from its pre-cutoff origin value (`lp != lp0`). | Pre-cutoff snapshot with non-null `lp_supply` |

Resolution enforces full coverage (`4 * H` 15-minute slots) before recording `resolved_negative`; incomplete coverage without an observed positive trigger resolves strictly as `censored_incomplete_coverage` (`outcome = None`).

### Transaction-coverage protocol (`txcov/v1`, Phase 5.2)

For `swap_activity_persists`, a *positive* answer still comes from a single qualifying witness, but a
*negative* answer now requires a demonstrated complete transaction sweep:

| Element | Rule |
| --- | --- |
| Interval | The exact challenge window `[origin_utc, origin_utc + 3600]`, finalized; sweeping starts at `window_end + 300 s` |
| Sweep | `getSignaturesForAddress` on the pool account, newest→oldest, 1,000 per page, durable `before` cursor, ≤3 pages/tick |
| Completeness | The cursor provably crossed `window_start`, **every** in-window signature was fetched and classified, and no gap was recorded |
| Never proof | A short or empty page from an account with no observed history (a misconfigured address is indistinguishable from a quiet one) |
| Evidence | `indep_coverage_windows` (boundary, cursor, counters, gaps, `evidence_digest`); `indep_coverage_signatures` (one classification per signature, reused across overlapping windows) |
| Decision | `resolved_negative` + `coverage_protocol='txcov/v1'` only for `status='complete'`; otherwise `censored_incomplete_coverage` with the reason (`partial`, `failed`, `unsupported_version`) |
| Deferral | A challenge whose sweep is `partial` is held open until `window_end + 7200 s`, then censored explicitly |
| Cost | Collection and coverage share one per-tick RPC budget: 10 calls for collection, 2 reserved for coverage, out of the unchanged published cap |

Retrospective recovery is not used: a censored challenge is final and never re-enters the cohort.


## Empirical Mainnet Pilot Results (2026-12-01)

- **Endpoint:** `https://api.mainnet-beta.solana.com` (`solana-core 4.4.2`), typical latency `180–700 ms` per JSON-RPC call.
- **Local pilot runs (`uv run --locked python -m observatory.solana_pilot run`):**
  - Run 1 (outer instructions): 10 RPC calls, 1 PumpSwap pool independently discovered and snapshotted into `.private/independent.sqlite`.
  - Run 2 (outer + inner CPI instructions): 7 RPC calls, 1 additional distinct PumpSwap pool discovered and both pools snapshotted (`total_independent_pools = 2`, `total_independent_snapshots = 2`, `provenance_tier = "independently_sourced_evidence"`).
- **Production autonomous deployment:** Deployed to isolated Cloudflare Worker `dead-reckoning-forecast` with dedicated D1 database `dead-reckoning-forecast` (`<d1-forecast-database-id>`), capped at `12` RPC calls/tick (`<= 1,152` RPC calls/day) and `20` tracked pools.

## Storage & Provenance Isolation

- Local independent state lives in `.private/independent.sqlite` (gitignored, mode `0600`), completely separate from `.private/observatory.sqlite`.
- Production independent state lives in Cloudflare D1 `dead-reckoning-forecast`, completely separate from `dead-reckoning-ingest`, with zero CoinGecko credentials or bindings.

## Phase 3.5 — Provider-Governed Production Collection

- **Authenticated endpoint as a secret only:** `SOLANA_RPC_URL` is an encrypted Worker secret. It is
  absent from `wrangler.jsonc`, absent from all templates, never logged, never returned by
  `/diagnostics`, and never published. Deployment preserves it (verified by `wrangler secret list`
  before and after deploy).
- **Blocked public endpoints are refused by policy and by a persisted circuit breaker:** the keyless
  hosts that produced `403`/`429` became a documented empirical finding rather than a retry loop —
  `indep_rpc_endpoint_state` blocks a host on `403`/`429` (or three consecutive failures) for
  `DR_RPC_ENDPOINT_COOLDOWN_S`, and no later tick retries it inside that window.
- **Weighted credit budget:** every method carries a Helius-compatible credit weight, and spend is
  persisted per UTC day/month in `indep_rpc_usage` with hard per-tick, daily and monthly ceilings. An
  exhausted budget stops the window cleanly (no calls, no spend) and raises
  `rpc_credit_budget_pressure`.
- **Rate limiting:** requests are paced under `DR_RPC_MAX_CALLS_PER_SECOND` before the provider is
  contacted.
- **Reporting:** each window records `indep_coverage_log.rpc_credits_used`, and `/diagnostics` exposes
  `rpc_budget`, `missingness` (`windows_observed_24h` / `windows_expected_24h` / `missing_windows_24h`),
  `latest_coverage` and deduplicated `alerts` so missingness, coverage and RPC consumption are explicit
  rather than inferred.

## Known Limitations

- Provider rate limits and free-tier credit ceilings still bound sampling: `getSignaturesForAddress` every 15 minutes (`limit=8`) captures a bounded, non-exhaustive sample of active PumpSwap pools rather than every swap on Solana.
- For complete historical swap counts across high-throughput windows, per-pool signature pagination or a dedicated RPC / Geyser stream would be required (out of scope for $0 incremental infrastructure cost).

## Related Documents

- [ARCHITECTURE.md](ARCHITECTURE.md)
- [FORECAST_PROTOCOL.md](FORECAST_PROTOCOL.md)
- [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)
- [PHASE_2_REPORT.md](PHASE_2_REPORT.md)
