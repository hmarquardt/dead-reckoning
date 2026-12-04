# Data governance · review of 2026-12-01 (updated 2026-12-02 — licensing determination, ticket #26850)

The hackathon grants project-specific Analyst API access through December 31, 2026. CoinGecko responded to our licensing inquiry on **2026-12-02** through **support ticket #26850**. Section 0 records what that response establishes, what the owner has additionally authorised as a good-faith interpretation, and what remains prohibited. [Official track terms](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) · [API terms, §§3–4, 6–11](https://www.coingecko.com/en/api_terms) · [Plan and licensing FAQ](https://www.coingecko.com/en/api/pricing)

## 0. Licensing determination of record (ticket #26850) and the owner interpretation

**Established by the written response** under applicable paid-plan terms:

| # | Finding | Consequence in code |
|---|---|---|
| 1 | Private **historical storage** is permitted during active API access. | `observatory/archive.py`, `worker/src/archive.ts`; `DR_HISTORICAL_ARCHIVE_ENABLED` |
| 2 | The **24-hour display-cache freshness** requirement is distinct from historical retention. | `RetentionPolicy.data_hours=24` stays the *working store*; archive retention is separate |
| 3 | **Conventional statistical survival and forecasting model fitting** is permitted. | `observatory/research.py`; `DR_LICENSED_RESEARCH_ENABLED` |
| 4 | **Dated, attributed research reports** with original findings and limited market figures may be **published and retained**. | `observatory/daily_reckoning.py`, `observatory/publish.py`; `DR_LICENSED_PUBLICATION_ENABLED` |
| 5 | **Raw data redistribution remains prohibited.** | No raw feeds, no bulk exports, no base58 entity identifiers, no public DB bindings |
| 6 | Stored licensed data is subject to **deletion on termination** of API access. | `observatory/deletion.py`, `worker/src/archive.ts` (`executeDeletion`), `DATA_GOVERNANCE.md` §5 |

**Owner-approved interpretation (explicitly recorded as such).** The project owner authorised proceeding under the good-faith interpretation that the *complimentary hackathon Analyst entitlement* carries **equivalent research rights through 2026-12-31T23:59:59Z**. This is:

- an **owner-approved interpretation for a time-limited, noncommercial hackathon project**;
- **not** an assertion that every outstanding licensing question has received explicit written approval.

The distinction is carried in code: `observatory/licensing.py` records
`explicit_written_approval_claimed: false` and stamps every artifact that relies on
the interpretation with the reference
`coingecko-support-ticket-26850-owner-approved-interpretation`. No further licensing
investigation is in scope, and CoinGecko has not been contacted again.

**Restrictions that the determination does not lift** (`PRESERVED_RESTRICTIONS` in
`observatory/licensing.py`, `worker/src/licensing.ts`):

| Restriction | State |
|---|---|
| Raw data redistribution | **Prohibited** — public surfaces carry bounded aggregates only |
| LLM training on licensed observations | **Prohibited** — `check_training_governance` unchanged |
| External AI transfer of licensed evidence | **Separately gated, disabled** — `check_ai_transfer_governance` unchanged |
| Permanent blockchain commitment of licensed data | **Separately gated, disabled** — Devnet attestations remain independent-only |
| Live AI inference spending | **Disabled** (`DR_AI_BUDGET_USD_DAY=0`) |
| Mainnet transaction expenditure | **Prohibited** |

Granular permissions were **not** replaced with a blanket allow flag: each capability has
its own gate, and every gate additionally requires a live entitlement.


## 1. Five artifact classifications and explicit retention authorization

Every Dead Reckoning artifact is assigned one of five mandatory classifications (`observatory/governance.py`) bound to an explicit `RetentionAuthorization`:

| Classification | Examples | Current authorized retention | Publish / commit onchain? |
|---|---|---|---|
| **`licensed_observations`** | Raw CoinGecko JSON, normalized pool/price/volume rows, per-pool exports | **6h raw / 24h normalized operational working store** (D1 / `station.sqlite`, unchanged) **plus** an authorized private longitudinal archive (`observatory/archive.py`; retention = full authorized window, default 720h, gated by `DR_HISTORICAL_ARCHIVE_ENABLED`) | **No raw publication.** Only bounded aggregates may cross the publication boundary. Never commit raw values or provider-payload hashes onchain. |
| **`restricted_derivatives`** | Streaming statistical summaries, running histograms, KM risk tables, transition matrices, calibration stats, and licensed model fits (`observatory/distill.py`, `observatory/research.py`) | Retained in the private longitudinal archive for the authorized window; published only as bounded aggregates inside a dated research report. **Non-reconstructability, aggregation, anonymization, or mathematical transformation still never grants retention permission by itself.** | Aggregates only, under the recorded ticket #26850 reference. No bulk tables. |
| **`original_research`** | Methodology, source code, synthetic validation drafts, model-authored forecast envelopes (zero provider data/hashes), and clearly dated research publications (*The Daily Reckoning*) | Project-owned; dated research publications containing limited attributed market figures rely on CoinGecko's published research-report retention exception (subject to Q#2 & Q#7 confirmation for the promotional hackathon plan) | Model-authored forecast digests (zero provider data) are project-owned; live *The Daily Reckoning* editions require active subscription publication & Q#7 confirmation. Never used to archive bulk restricted datasets. |
| **`independently_sourced_evidence`** | Direct finalized Solana JSON-RPC reads (`getAccountInfo`, `getMultipleAccounts`, `getSignaturesForAddress` via `observatory/provider.py:SolanaRpcProviderAdapter`) | Independent chain-native provenance (configurable up to 365d, kept strictly separated from licensed tables/columns) | Governed independently of CoinGecko; zero licensed CoinGecko fields mixed in. |
| **`operational_metadata`** | Request ledger, credit reservations, vendor `/key` reconciliations, latency, error/gap counts, lease state, schema versions | 32-day budget ledger / operational continuity | Operational counts (zero market values/addresses/secrets) are safe for internal telemetry and review reports. |

**Model training & external AI transfer restrictions (enforced in code):**
- `observatory/models.py:check_training_governance` still raises `PermissionError` whenever any model fits on `licensed_observations` without `training_authorized=True` and a `grant_reference`. The *only* supported source of that authorization is `observatory/licensing.py:training_authorization()`, which returns it **only** while `DR_LICENSED_RESEARCH_ENABLED=1` *and* the entitlement is live, and records the ticket #26850 reference. No caller may pass a bare `True`.
- `observatory/models.py:check_ai_transfer_governance` still raises `PermissionError` before any HTTP call whenever a Tier 3 AI adapter receives `licensed_observations`. **Nothing supplies that authorization**, so external AI transfer remains disabled.
- Production Cloudflare forecasting (`dead-reckoning-forecast`) remains a **physically isolated Worker + D1 database** with zero CoinGecko credentials or bindings (`DR_ALLOW_LICENSED_FORECASTING="0"`, `DR_AI_BUDGET_USD_DAY="0"`), operating exclusively on `independently_sourced_evidence` (direct Solana Mainnet PumpSwap observations). Licensing activation did **not** broaden it.
- *The Daily Reckoning* (`observatory/daily_reckoning.py`) blocks non-synthetic editions derived from `licensed_observations` or `restricted_derivatives` unless `DR_LICENSED_PUBLICATION_ENABLED=1` and the entitlement is live; the grant reference then defaults to the recorded ticket #26850 interpretation. Any base58 Solana pool/mint address inside narrative findings remains a hard `PermissionError`.

## 2. *The Daily Reckoning* and CoinGecko's research-report retention exception

CoinGecko's published API Terms and licensing documentation generally prohibit copying, storing, or deriving from API data outside express permission and require permanent deletion upon termination (with written certification on request). However, CoinGecko's published licensing terms recognize a **research-report retention exception** for clearly dated research reports or publications containing original analytical commentary alongside **limited, properly attributed market figures**, legitimately published during an active paid subscription. On-chain publishing of CoinGecko data remains separately restricted because onchain records are immutable.

*The Daily Reckoning* (`daily-reckoning/v1.0` in `observatory/distill.py` and `observatory/daily_reckoning.py`) is designed strictly within these guardrails:
- Clearly dated (`YYYY-MM-DD`) original analytical narrative with methodology, uncertainty, and censoring disclosures, persisted privately as Markdown + machine-readable JSON under `.private/editions/`.
- Hard anti-circumvention caps enforced in code (`DailyReckoningEdition` & `generate_daily_reckoning_package`): maximum **12** aggregate attributed figures per edition, mandatory CoinGecko + GeckoTerminal attribution, and automatic `PermissionError` rejection of any per-entity Solana base58 address or bulk dataset dump.
- **No circumvention:** *The Daily Reckoning* will never be used to archive or publish restricted derivative tables or circumvent deletion obligations. Non-synthetic publication referencing CoinGecko data is enabled only through `DR_LICENSED_PUBLICATION_ENABLED=1` + a live entitlement, and is limited to ≤12 aggregate attributed figures with no per-entity identifiers.

### 2.1 Edition registry: presentation state only

The automated edition pipeline keeps a Workers KV registry (`EDITIONS`) so that dated
editions, their cards and their sitemap/RSS entries survive bundle churn. What it stores is
deliberately narrow:

| Stored | Not stored |
|---|---|
| edition slug (a date) | raw observations |
| the already-published title and summary | licensed market figures beyond the published text |
| a SHA-256 over those public fields | pool, token or wallet identifiers |
| the rendered 1200x630 card PNG | evidence packets, forecasts, model outputs |
| the list of card versions | any credential or API key |

Ingest refuses any edition whose text matches a restricted-identifier pattern (base58
mint/pool ids, 0x addresses, raw-observation wording, API-key wording), so a mis-licensed
field cannot reach an image, a meta tag or a feed. Card rendering reads only the sanitised
record; it never touches the research archive.

## 3. Retention enforcement audit (Phase 1–2)

Audited across every storage surface on `2026-12-01 UTC` (`observatory/governance.py:audit_retention`):

| Storage surface | Retention control | Audit result |
|---|---|---|
| **Cloudflare D1 (`dead-reckoning-ingest`)** | `pruneD1()` runs every 15m (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`, budget ledger `32d`). AES-256 at rest, TLS 1.3 in transit, private Worker binding only. | Compliant for working cache. **Time Travel nuance:** Workers Paid D1 retains 30-day recovery snapshots unless the database is dropped; termination requires `wrangler d1 delete`. |
| **Cloudflare D1 (`dead-reckoning-forecast`)** | Physically isolated DB holding **only** `independently_sourced_evidence` (Solana PumpSwap RPC) and project-authored forecast/Merkle records. Zero CoinGecko bindings or secrets. | Compliant; independent of CoinGecko retention. |
| **Cloudflare R2 (`ARCHIVE_R2`, `dead-reckoning-licensed-archive`)** | Gated twice: bucket binding unbound by default **and** `DR_R2_ARCHIVE_ENABLED=0` / `DR_HISTORICAL_ARCHIVE_ENABLED=0`. Provisioning + binding steps are documented in [LICENSING_ACTIVATION.md](LICENSING_ACTIVATION.md) §4. | Prepared but inert until explicitly activated. Writes are write-once chunks with SHA-256 manifest records; provider raw payloads are never written. |
| **Local `.private/archive.sqlite`** | `observatory/archive.py`; retention = authorized window, `min_age_hours` keeps the newest window in the operational store, per-table watermarks make flushes idempotent and restart-safe, `verify()` recomputes every partition digest. | Designed, tested (`tests/test_licensing.py`), inert until `DR_HISTORICAL_ARCHIVE_ENABLED=1`. |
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
- **Termination & expiry:** At the effective entitlement boundary (default `2027-01-01T00:00:00Z`; override with `DR_ENTITLEMENT_EXPIRES_AT`, record a renewal with `DR_ENTITLEMENT_RENEWAL_REFERENCE`), licensed collection is **suspended automatically** in both local Python (`observatory/api.py`, `observatory/licensing.py`) and the Cloudflare Worker (`worker/src/licensing.ts`): no provider request is issued, and the one-time working-cache purge still runs while the 32-day credit ledger and lease metadata are preserved.
  Confirmed deletion now covers **every** licensed location — operational store, longitudinal archive (local SQLite and R2), exports — and is exercised by `python3 -m observatory delete-licensed` (dry run by default; requires `--confirm-delete-observations`) or `POST /licensing` with `X-Confirm-Delete: DELETE-LICENSED-DATA`. Early revocation additionally requires `wrangler secret delete COINGECKO_API_KEY` and `wrangler d1 delete dead-reckoning-ingest` (clearing D1 Time Travel snapshots). Qualifying dated research publications, independently sourced Solana evidence and project methodology are preserved; artifacts whose post-termination rights remain unresolved are listed and left untouched.
- **Incident handling:** Fence off collectors, rotate `COINGECKO_API_KEY` and `DR_STATUS_TOKEN`, inspect access logs, and follow CoinGecko §8 notification procedures without sharing raw payloads or credentials.

## 6. Question status after ticket #26850

| # | Question | Status |
|---|---|---|
| 1 | Private longitudinal archive vs. the 24h cache-refresh language | **Answered** — historical storage permitted during active access; freshness is a display constraint (§0 rows 1–2). |
| 2 | Retention/publication of survival curves, calibrated probabilities and distilled statistics | **Partially answered** — conventional statistical fitting permitted; publication limited to dated, attributed reports with limited figures. Bulk derivative redistribution remains prohibited. |
| 3 | External/zero-retention AI inference and model fitting | **Model fitting answered and enabled**; **external AI transfer remains unresolved and separately gated (disabled)**. |
| 4 | Onchain commitment survival after expiry | **Unresolved and separately gated.** Independent Solana evidence attestations continue unaffected. |
| 5 | Whether key expiration is termination, and destruction certification | **Unresolved.** Treated conservatively: collection suspends at the boundary, deletion workflow is ready and not executed automatically. |
| 6 | Cloudflare D1/R2 storage eligibility, incl. Time Travel snapshots | **Accepted for operational storage; Time Travel nuance documented** (30-day snapshots clear only on database deletion). |
| 7 | Whether the promotional grant carries the research-report exception | **Answered for dated attributed reports** under the owner-approved interpretation (§0). |

No further licensing investigation is in scope for this project.

