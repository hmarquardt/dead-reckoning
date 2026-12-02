# Dead Reckoning — Phase 4 handoff

**Release decision on 2 December 2026: hold.** The independent review confirmed the first reserve drop, disproved its paired swap-negative label, and excluded the old cohort from predictive-skill evaluation. Migration 0004 preserves every original row and provides the `independent_evaluation` view. Private forecast Worker recovery and remaining operational risks are recorded in the [audit register](PHASE_4_AUDIT.md). Cline follow-up and the six independent decisions are in [deployment readiness](DEPLOYMENT_READINESS.md). The separate licensing activation branch at 3c7d154 was neither integrated nor assessed here.

## Archived Phase 3.5 handoff

The following describes the earlier checkpoint. Phase 4 supersedes its scientific, security and readiness conclusions.

**Last updated:** 2026-12-02 14:10 UTC
**Repository:** `~/dead-reckoning` (local `main`, synchronized with `origin/main`, CI green)
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (public deployment still pending independent review)
**Competition:** CoinGecko × Superteam Long Tail Solana Hackathon (deadline **December 15, 2026, 23:59 UTC**)

---

## 1. Current implementation status

Phases 0, 0.5, 1 (+ Research Distillation), 2, 3 and **Phase 3.5 (Recovery & Operational Activation)**
are complete, with **93 automated tests** (61 Python + 11 ingest Worker + 17 forecast Worker + 4 web
Worker) and a green CI run on `main`.

| Component | Identifier / Location | Status |
| --- | --- | --- |
| Licensed Ingestion Worker | `dead-reckoning-ingest` (`worker/`, `*/15 * * * *`) + D1 `<d1-ingest-database-id>` | **Active & healthy** — `440` pools, `594` observations, `0` gaps; uninterrupted throughout Phase 3.5 |
| Independent Forecasting Worker | `dead-reckoning-forecast` (`forecast-worker/`, version `1b8ddb46`, `*/15 * * * *`) + D1 `<d1-forecast-database-id>` | **Active** — keyed provider endpoint via encrypted secret, weighted credit budgets, persisted circuit breaker, autonomous Devnet attestation lane, hourly publication refresh |
| Publication bucket | R2 `dead-reckoning-publication` (private) | **Active** — validated `publication/live-bundle.json` + `manifest.json` refreshed every 15 min |
| Public Observatory Worker | `dead-reckoning-web` (`web/`) | **Complete & locally verified** — zero private D1 bindings, read-only-by-convention publication binding, fail-closed edge validator; not deployed publicly |
| Devnet signer | `6opBRnfeinTk5aeTErx59XPjNqZgof4pAtErQmUSTB48` | **Funded (`1.0` Devnet SOL)** and provisioned to Cloudflare as the encrypted `DR_DEVNET_SIGNER` secret |

---

## 2. RPC configuration conflict — permanently resolved

- `SOLANA_RPC_URL` and `SOLANA_RPC_FALLBACK_URL` are **absent from every Wrangler template**. The
  authenticated endpoint exists only as an encrypted Worker secret.
- Deployment preservation verified: `wrangler secret list` reports `SOLANA_RPC_URL`,
  `DR_FORECAST_TOKEN` and `DR_DEVNET_SIGNER` both before and after deploying new code.
- `forecast-worker/src/rpc.ts` refuses public/keyless hosts unless `DR_ALLOW_PUBLIC_RPC_FALLBACK="1"`,
  charges weighted credits (Helius-compatible weights) against per-tick/day/month ceilings persisted in
  `indep_rpc_usage`, paces requests under the provider per-second limit, and blocks a `403`/`429`
  endpoint in `indep_rpc_endpoint_state` for `DR_RPC_ENDPOINT_COOLDOWN_S` so no later tick retries it.
- `/diagnostics.controls` exposes only booleans and limits — never the URL. `rpc_endpoint_configured`
  and `devnet_endpoint_family` are the only endpoint signals emitted internally.

## 3. Independent evidence collection (live)

- Collection runs unattended on the keyed endpoint. **Six consecutive scheduled windows were verified**
  (`00:00` → `01:15` UTC) at `coverage_ratio = 1.0`, then the pipeline ran for **13 further hours with
  no operator involvement**: `1 073` snapshots across `20` tracked PumpSwap pools, `57 / 57`
  in-window collections (`failed_windows_6h = 0`, `overdue_challenges = 0`), `100 %` HTTP 200 RPC
  statuses, and `473` weighted credits consumed of the `5 000`/day and `100 000`/month ceilings.
- Prospective forecast batches are issued hourly at the top of the hour by design; each 1-hour horizon
  resolves after four covered 15-minute windows (`resolveMaturedIndependentChallenges`), producing
  `resolved_positive` / `resolved_negative` / `censored_incomplete_coverage` deterministically.
  **Live evidence:** `15` rounds, `282` challenges, `846` forecasts and **`242` resolutions**
  (`234` negative, `8` positive, `0` censored). The first batch (`indep-1796169600-1h`) predicted a
  50 % quote-reserve drawdown (0.227/0.350/0.426) and resolved `resolved_positive`; its
  `swap_activity_persists` twin resolved `resolved_negative` at full `4/4` coverage.

## 4. Devnet attestation

- `forecast-worker/src/attestation.ts` builds the same legacy Memo v2 wire transaction as
  `ops/solana_memo.mjs` (asserted byte-for-byte by test), signs with Ed25519 via WebCrypto, and
  rejects any `mainnet` endpoint before construction.
- Attestation runs **inline in the same tick** that creates the round, so the transaction finalizes
  inside the `deadline_utc = origin_utc - 1` broadcast window the commitment promises. Commitments
  whose window has elapsed are skipped with `commitment_window_elapsed` and **no** transaction is
  spent on them.
- `ops/verify_devnet_attestation.py` independently re-fetches the finalized Devnet transaction,
  rebuilds the Merkle root from persisted records, verifies every inclusion proof, checks temporal
  precedence, and emits a Receipt Book-compatible receipt for browser verification.

## 5. Operational monitoring

`/diagnostics` (Bearer-protected) now reports `rpc_budget` (weighted credits per bucket + endpoint
circuit-breaker state), `missingness` (observed/expected/missing windows, failed windows, overdue
challenges), `attestations`, `publication`, and deduplicated `alerts` from `ops_alerts`. Alert kinds
and thresholds are catalogued in [RUNBOOK.md](RUNBOOK.md#operational-alert-catalogue).

## 6. Remaining operator actions

1. **Licensing:** CoinGecko Q#1–Q#7 written determinations remain pending; licensed ecology panels stay
   `licensing_restricted` and licensed forecasting stays disabled (`DR_ALLOW_LICENSED_FORECASTING="0"`).
2. **Public deployment:** `dead-reckoning-web` is verified locally (Chromium + WebKit in Phase 3) and
   now consumes the published R2 artifact; deployment to `deadreckoning.elasticbanana.com` still awaits
   independent review.
3. **AI inference budget:** remains exactly `$0` (`DR_AI_BUDGET_USD_DAY="0"`); no paid subscription or
   mainnet expenditure was introduced.
