# Data governance · review of 2026-12-01 (updated Phase 2 — Proof of Signal & Independent Evidence)

The hackathon grants project-specific Analyst API access through December 31, 2026. Written licensing clarification on Questions #1–#7 below has been requested directly from CoinGecko (Brian Lee) and remains pending; all conservative retention, training, and external-AI transfer restrictions remain strictly enforced in code and infrastructure. [Official track terms](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) · [API terms, §§3–4, 6–11](https://www.coingecko.com/en/api_terms) · [Plan and licensing FAQ](https://www.coingecko.com/en/api/pricing)

## 1. Five artifact classifications and explicit retention authorization

Every Dead Reckoning artifact is assigned one of five mandatory classifications (`observatory/governance.py`) bound to an explicit `RetentionAuthorization`:

| Classification | Examples | Current authorized retention | Publish / commit onchain? |
|---|---|---|---|
| **`licensed_observations`** | Raw CoinGecko JSON, normalized pool/price/volume rows, per-pool exports | **6h raw / 24h normalized** working cache only (`RetentionPolicy` rejects `>24h` without explicit written `grant_reference`) | **No.** Keep strictly private; never commit raw values or provider-payload hashes onchain. |
| **`restricted_derivatives`** | Streaming statistical summaries, running histograms, KM risk tables, transition matrices, and calibration stats derived from licensed data (`observatory/distill.py`) | **<=24h only unless explicit written `grant_reference` exists.** **Non-reconstructability, aggregation, anonymization, or mathematical transformation NEVER automatically grants retention permission.** | **No** without written authorization. Developed and validated solely on synthetic fixtures until CoinGecko clarifies Questions #1–#2. |
| **`original_research`** | Methodology, source code, synthetic validation drafts, model-authored forecast envelopes (zero provider data/hashes), and clearly dated research publications (*The Daily Reckoning*) | Project-owned; dated research publications containing limited attributed market figures rely on CoinGecko's published research-report retention exception (subject to Q#2 & Q#7 confirmation for the promotional hackathon plan) | Model-authored forecast digests (zero provider data) are project-owned; live *The Daily Reckoning* editions require active subscription publication & Q#7 confirmation. Never used to archive bulk restricted datasets. |
| **`independently_sourced_evidence`** | Direct finalized Solana JSON-RPC reads (`getAccountInfo`, `getMultipleAccounts`, `getSignaturesForAddress` via `observatory/provider.py:SolanaRpcProviderAdapter`) | Independent chain-native provenance (configurable up to 365d, kept strictly separated from licensed tables/columns) | Governed independently of CoinGecko; zero licensed CoinGecko fields mixed in. |
| **`operational_metadata`** | Request ledger, credit reservations, vendor `/key` reconciliations, latency, error/gap counts, lease state, schema versions | 32-day budget ledger / operational continuity | Operational counts (zero market values/addresses/secrets) are safe for internal telemetry and review reports. |

**Model training & external AI transfer restrictions (enforced in code in Phase 2):**
- `observatory/models.py:check_training_governance` raises `PermissionError` whenever any statistical model or baseline attempts to fit on `licensed_observations` without explicit `training_authorized=True` and a written `grant_reference`.
- `observatory/models.py:check_ai_transfer_governance` raises `PermissionError` before any HTTP call whenever a Tier 3 AI adapter receives `licensed_observations` without `external_ai_transfer_authorized=True` and a written `grant_reference`.
- Production Cloudflare forecasting (`dead-reckoning-forecast`) runs in a **physically isolated Worker + D1 database** with zero CoinGecko credentials or bindings (`DR_ALLOW_LICENSED_FORECASTING="0"`, `DR_AI_BUDGET_USD_DAY="0"`), operating exclusively on `independently_sourced_evidence` (direct Solana Mainnet PumpSwap observations).
- *The Daily Reckoning* package pipeline (`observatory/daily_reckoning.py`) blocks non-synthetic editions derived from `licensed_observations` or `restricted_derivatives` unless a written `grant_reference` is supplied, and rejects any base58 Solana pool/mint address inside narrative findings (`PermissionError`).

## 2. *The Daily Reckoning* and CoinGecko's research-report retention exception

CoinGecko's published API Terms and licensing documentation generally prohibit copying, storing, or deriving from API data outside express permission and require permanent deletion upon termination (with written certification on request). However, CoinGecko's published licensing terms recognize a **research-report retention exception** for clearly dated research reports or publications containing original analytical commentary alongside **limited, properly attributed market figures**, legitimately published during an active paid subscription. On-chain publishing of CoinGecko data remains separately restricted because onchain records are immutable.

*The Daily Reckoning* (`daily-reckoning/v1.0` in `observatory/distill.py` and `observatory/daily_reckoning.py`) is designed strictly within these guardrails:
- Clearly dated (`YYYY-MM-DD`) original analytical narrative with methodology, uncertainty, and censoring disclosures, persisted privately as Markdown + machine-readable JSON under `.private/editions/`.
- Hard anti-circumvention caps enforced in code (`DailyReckoningEdition` & `generate_daily_reckoning_package`): maximum **12** aggregate attributed figures per edition, mandatory CoinGecko + GeckoTerminal attribution, and automatic `PermissionError` rejection of any per-entity Solana base58 address or bulk dataset dump.
- **No circumvention:** *The Daily Reckoning* will never be used to archive or publish restricted derivative tables or circumvent deletion obligations. Non-synthetic publication referencing CoinGecko data remains blocked in code (`PermissionError`) pending written confirmation of Question #7.

## 3. Retention enforcement audit (Phase 1–2)

Audited across every storage surface on `2026-12-01 UTC` (`observatory/governance.py:audit_retention`):

| Storage surface | Retention control | Audit result |
|---|---|---|
| **Cloudflare D1 (`dead-reckoning-ingest`)** | `pruneD1()` runs every 15m (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`, budget ledger `32d`). AES-256 at rest, TLS 1.3 in transit, private Worker binding only. | Compliant for working cache. **Time Travel nuance:** Workers Paid D1 retains 30-day recovery snapshots unless the database is dropped; termination requires `wrangler d1 delete`. |
| **Cloudflare D1 (`dead-reckoning-forecast`)** | Physically isolated DB holding **only** `independently_sourced_evidence` (Solana PumpSwap RPC) and project-authored forecast/Merkle records. Zero CoinGecko bindings or secrets. | Compliant; independent of CoinGecko retention. |
| **Cloudflare R2** | Explicitly gated (`DR_R2_ARCHIVE_ENABLED=0`). | Zero licensed observations written to R2 pending CoinGecko Q#1 & Q#6. |
| **Cloudflare Worker (`dead-reckoning-web`)** | Public read-only static Worker (`web/`). **Zero D1/R2 bindings, zero CoinGecko secrets, zero AI secrets.** Fail-closed edge validation (`web/src/publication.ts`) blocks unapproved licensed/restricted/mixed-source artifacts (`HTTP 503`) and direct `/data/*.json` fetches (`HTTP 403`). | Compliant; public custom domain NOT attached pending Phase 3 review. |
| **Local SQLite & Parquet (`.private/`)** | `store.prune()` enforces 6h raw / 24h normalized on `.private/station.sqlite` and auto-prunes `*.sql` migration artifacts. Independent Solana pilot uses physically separate `.private/independent.sqlite`. | Verified compliant (`audit_retention().compliant == True`). |
| **Logs & backups** | `.private/*.log` hold non-sensitive JSON events only (truncated >2 MB). FileVault is On; `.env` (`0600`) and `.private/` (`0700`) excluded from Time Machine (`tmutil isexcluded`). | Compliant. Audit independent backup tools separately. |

## 4. Independent Solana onchain evidence deployment (Phase 2)

Upgraded from Phase 1.1 evaluation to an operational independent collection pipeline (`observatory/solana_pilot.py` and `forecast-worker/src/pumpswap.ts`; full details in [INDEPENDENT_EVIDENCE.md](INDEPENDENT_EVIDENCE.md)):

| Source | Capabilities & provenance | Rate limits & cost | Phase 2 status |
|---|---|---|---|
| **Direct Solana Mainnet RPC — PumpSwap AMM** (`api.mainnet-beta.solana.com`, `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`) | Finalized tx discovery (outer + inner CPI instructions), verified 301-byte Anchor `Pool` decoding, batched `getMultipleAccounts` native vault balances (`base_vault_amount`, `quote_vault_amount`, `lp_supply`), and SPL mint authorities. Never mislabels native balances as USD. | `$0`, bounded strictly to `<=12` RPC calls/tick (`<=1,152`/day) and `<=20` tracked pools. | **Operational** in local `.private/independent.sqlite` and isolated Cloudflare Worker `dead-reckoning-forecast` (`independently_sourced_evidence`). |
| **Dedicated RPC (Helius / Shyft)** | Higher RPS (`10–50+ RPS`), DAS API, filtered GPA, webhooks, Yellowstone gRPC. | Free tiers credit-metered; paid tiers unapproved. | Optional future scale-up; not required at Phase 2 pilot scale. |
| **CoinGecko Analyst API** | Normalized multi-DEX Solana pools, USD reserves, rolling 1h/24h volume & trade counts, holder charts, wallet PnL, Megafilter. | `$0` promotional grant through Dec 31, 2026 (`500k` credits/mo). | Central analytical data source (`dead-reckoning-ingest`); strictly isolated under 6h raw / 24h normalized TTL pending Brian Lee's written response to Q#1–Q#7. |

## 5. Attribution, termination, and incident handling

- **Attribution:** Display “Data by Coingecko API”, prominent legible “Powered by Coingecko” (size >= 10), and GeckoTerminal onchain attribution at every future public presentation surface; prepare §7 end-user terms/privacy disclosures prior to public release.
- **Termination & expiry:** At `2027-01-01T00:00:00Z`, both local Python and the Cloudflare Worker automatically execute a one-time promotional expiry purge of working observations/raw cache while preserving the 32-day credit ledger and lease metadata. Early revocation requires `observatory purge --confirm-delete-observations`, `wrangler secret delete COINGECKO_API_KEY`, and `wrangler d1 delete dead-reckoning-ingest` (clearing D1 Time Travel snapshots).
- **Incident handling:** Fence off collectors, rotate `COINGECKO_API_KEY` and `DR_STATUS_TOKEN`, inspect access logs, and follow CoinGecko §8 notification procedures without sharing raw payloads or credentials.

## 6. Open questions prepared for CoinGecko clarification

1. Does the hackathon agreement permit a private, encrypted longitudinal archive of immutable observations (e.g. 96-hour follow-up and 30-day cohorts), and how does the 24-hour cache-refresh language apply to historical research evidence?
2. Which cohort survival curves, lifecycle flags, calibrated probabilities, aggregate accuracy scores, and streaming distilled statistics (`restricted_derivatives`) may be retained past 24 hours or published, and are minimum aggregation floors or delays required?
3. May licensed observations or derived feature vectors be sent to zero-retention AI inference providers for forecasting, and does statistical/ML model fitting require separate permission?
4. Can a public Solana Memo commitment and subsequent reveal of a project-authored forecast (zero raw fields or provider-data hashes) survive promotional expiry, and what attribution applies to the verifier?
5. Does promotional key expiration constitute termination, or can working state continue under Demo or a successor plan, and what destruction certification applies?
6. Does private regional Cloudflare D1/R2 storage (`ENAM`, AES-256 at rest, TLS 1.3 in transit) qualify under the same terms, including D1's managed 30-day Time Travel recovery window (absent database deletion)?
7. Does the hackathon promotional Analyst grant carry the same published-research-report retention exception as standard paid Analyst plans for clearly dated original publications containing limited attributed market figures (such as *The Daily Reckoning*)?
