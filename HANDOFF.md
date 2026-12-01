# Dead Reckoning — Phase 0 Handoff

**Last updated:** 2026-12-01 UTC  
**Repository:** `~/dead-reckoning` (local `main` branch; no remote push or public deployment before Phase 0 review)  
**Target production URL:** `https://deadreckoning.elasticbanana.com`  
**Competition:** CoinGecko × Superteam Long Tail Solana Hackathon (deadline: **December 15, 2026, 23:59 UTC**)

---

## 1. Current implementation status

Phase 0 is **complete and operational**. Prospective Solana pool collection is running unattended via macOS `launchd`, empirically verified against CoinGecko's Analyst Pro API and keyless GeckoTerminal API, backed by an offline test suite and pre-commit secret scanning.

### Implemented modules and scripts

| Path | Responsibility | Status |
|---|---|---|
| `observatory/__main__.py` | CLI entrypoint (`tick`, `status`, `audit`, `controls`, `export`, `purge`), `flock` serialization (`writer.lock` vs `audit.lock`), automatic retention pruning, and post-expiry cutover | Complete |
| `observatory/store.py` | SQLite WAL store (`secure_delete=ON`, `user_version=1`), atomic `BEGIN IMMEDIATE` credit/rate reservation (`reserve`), rolling 31-day + daily + Demo caps, and bounded retention pruning (`prune`) | Complete |
| `observatory/api.py` | Provider routing (`pro` / `demo` / `public`), host-isolated API key headers, hourly `/key` headroom guard, exponential backoff + jitter, `Retry-After` + persistent 429 cooldown, and HTTP `Date`/`Age` logging (`response_meta`) | Complete |
| `observatory/ingest.py` | Strict Solana pool schema validation (`parse`), deterministic seeded SHA-256 stratified sampling (`rank`), 4-hour block lottery + Pro supplemental page 2–10 enrollment, batched multi-pool re-observation (`<=20` pools/call), explicit gap tracking, and single-transaction commit | Complete |
| `observatory/stream.py` | Authenticated Action Cable WebSocket sampling for `OnchainTrade` (G2) and `OnchainPoolStats` (G5), SHA-256 event deduplication, bounded frame/time limits, and 6-hour scheduled cadence with jittered retries | Complete |
| `observatory/export.py` | In-memory DuckDB to Zstd-compressed UTC-day Parquet partitions under `.private/parquet/` with atomic `.partial` rename | Complete |
| `observatory/governance.py` | Full observation/export/audit purge (`erase_observations`) preserving the 32-day budget ledger, plus one-time promotional expiry epoch reset (`expire_promotion` at `2027-01-01T00:00:00Z`) | Complete |
| `observatory/audit.py` | Bounded sequential capability probes (`audit`), fixed-fixture historical/impaired controls (`controls`), backward OHLCV & wallet PnL pagination checks (`depth_controls`), and `/key` meter lag calibration (`meter`) | Complete |
| `observatory/forecast.py` | Phase 0 offline Proof of Signal contract: `Challenge` validation, `as_of()` strict receipt-time cutoff (`origin - 120s`, 20-min freshness), `ModelAdapter` protocol, canonical JSON commitment (`SHA-256("dead-reckoning/forecast/v1\0" || canonical_json)`), and constant-time `verify_reveal()` | Complete |
| `ops/local_agent.py` | Installs/stops user-scoped macOS `launchd` agent (`com.elasticbanana.dead-reckoning`, `StartInterval=60`) | Complete & active |
| `ops/scan.py` + `.githooks/pre-commit` | Scans staged blobs and Git history (`--history`) for credentials, private artifact paths, and unreviewed binaries without echoing matched secrets | Complete & active |
| `tests/test_station.py` | 26 offline unit/integration tests using synthetic fixtures and mocked HTTP/crash scenarios | Complete (26/26 pass) |

### Documentation suite

- [README.md](README.md) — Quick start, CoinGecko/Solana usage overview, and review index.
- [PHASE_0_REPORT.md](PHASE_0_REPORT.md) — Empirical commissioning summary, volumes, credits, and open conditions.
- [ARCHITECTURE.md](ARCHITECTURE.md) — Storage layers, failure/recovery semantics, hosting alternatives, and Proof of Signal protocol.
- [METHODOLOGY.md](METHODOLOGY.md) — Frozen observational protocol v1.0, sampling/censoring rules, operational lifecycle definitions, and Proof of Signal v1 target/scoring contract.
- [API_CAPABILITIES.md](API_CAPABILITIES.md) — Empirically verified Pro vs keyless capability matrix and pagination/metering behavior.
- [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md) — Licensing controls, local security posture, attribution rules, termination purge policy, and 6 questions prepared for CoinGecko clarification.
- [COST_MODEL.md](COST_MODEL.md) — Sustainable credit cadence arithmetic, storage estimates, and hosting cost options.
- [RUNBOOK.md](RUNBOOK.md) — Start, health inspection, recovery, durable Linux handoff, retention, and purge procedures.
- [ROADMAP.md](ROADMAP.md) — Competition submission contract, prior-art survey, and Dec 1–31 execution schedule.

---

## 2. Architecture and decisions

- **Single-host private Python instrument:** Python 3.13 in a locked `uv` environment (`uv.lock`), invoked every 60 seconds by `launchd` (`observatory tick`), with zero external infrastructure cost during Phase 0.
- **SQLite WAL + DuckDB Parquet split:** SQLite (`journal_mode=WAL`, `secure_delete=ON`) provides single-writer transactional integrity across observations, pool enrollment, raw cache, gaps, and checkpoints, plus concurrent `BEGIN IMMEDIATE` credit reservation across `writer.lock` and `audit.lock`. DuckDB builds self-contained Zstd Parquet partitions under `.private/parquet/` via atomic rename without network extensions.
- **Anti-bias prospective sampling:** Every 15-minute UTC slot ingests `new_pools` page 1 without minimum liquidity/volume/trending filters (retaining zero-liquidity and null-reserve pools). Enrollment uses a frozen SHA-256 seed (`DR-frame-v1/`) to run a 4-hour block lottery (1 of 16 slots per block), stratifies unseen pools into `unknown` / `low` (`<$1k`) / `mid` (`$1k–<$10k`) / `high` (`>=$10k`), records `eligible_n` per stratum, and on Pro adds a seeded supplemental page (2–10) on the lottery slot.
- **Anti-leakage forecast boundary:** `observatory/forecast.py` freezes features at `s = origin_utc - 120s` strictly by receipt time (never slot time), excludes raw provider payloads and raw-data hashes from commitments, and uses RFC 8785-compatible canonical JSON over ASCII/integer fields for deterministic SHA-256 digests.
- **Retention & licensing posture:** Conservative rolling working cache (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`) until CoinGecko clarifies archive rights. Promotional Pro routing hard-stops at `2027-01-01T00:00:00Z` (`EXPIRY`), automatically erasing mixed-source observations/exports once and routing only to a configured successor Demo key (or staying offline).
- **Future hosting path:** Existing always-on encrypted Linux host (`systemd` timer, zero rewrite) is preferred for continuous private acquisition; Cloudflare Workers Cron + D1 + R2 + static vanilla-JS UI (`deadreckoning.elasticbanana.com`) is documented as the eventual public presentation/aggregate layer once review and licensing clear. No Cloudflare resources have been provisioned yet.

---

## 3. Verified API capabilities

Full details are in [API_CAPABILITIES.md](API_CAPABILITIES.md); private schema/coverage JSON outputs are in `.private/audit-{pro,public,controls,depth,meter}.json`.

| Capability | Authenticated Pro (`pro-api.coingecko.com`) | Keyless (`api.geckoterminal.com`) | Key empirical takeaway |
|---|---|---|---|
| Usage meter (`/key`) | 200 (`Other`, 500 rpm, 500,000 credits/mo) | N/A | Meter is delayed (3 rapid reads stayed at `35` across an intervening call); treat local ledger as hard ceiling and `/key` as hourly headroom guard. |
| New Solana pools (`/new_pools`) | 200 on pages 1, 2, 11 (20 pools each; 0 overlap between p1 & p2) | 200 on pages 1 & 2 | Rolling 48h list; page 1 exhibited 100% turnover across 15-minute ticks. |
| Trending Solana pools | 200 (20 pools) | 200 (20 pools) | Diagnostic comparator only — excluded from prospective risk set. |
| Onchain Megafilter | 200 (20 quiet pools age `>=168h`, `24h tx <=0`; page 2 returned 20) | 401 | Supports server-side filtering and pagination; direct lookup of quiet pool returned 200 and empty trades list. |
| Pool/token metadata & multi-pool snapshot | 200 (pool info, token info, multi-pool batch) | 200 | Multi-pool snapshot returns up to 20 pools per call; descriptive metadata excluded from normalized schema. |
| Historical pool OHLCV (`/ohlcv/day`) | 200 at latest/30d/180d; empty list at 365d/730d. Fixed Raydium SOL/USDC backward walk returned 180 + 36 candles back to `2026-04-30` (0 overlap), then empty; Dec 2022 & Dec 2024 empty | 200 at latest/30d/180d; 401 at 365d/730d | Backward page via `oldest_timestamp - 1`. Do not assume multi-year backfill coverage. |
| Historical holder counts (`/holders_chart`) | 200 (`days=7`: 104 pts; `days=max`: 99 weekly pts `2025-01-13` to `2026-11-30`) | 401 | Token-specific coverage interval; ISO timestamps. |
| Top holders & Top traders | 200 (top-3 requested & returned) | 401 | Current snapshot only; no historical leaderboard verified. |
| Wallet PnL (`/wallets/{addr}/pnl`) | 200; fixed-wallet pages 1 & 2 (`per_page=1`) each returned 1 `token_stats` entry | 401 | Public trade participant read-only lookup; no wallet signing. |
| Recent & historical trades | Recent: 200 (300 trades, ~12 min on busy pool). Range: 200 at 1d (cursor paging: 0 overlap on equal timestamps), 200 at 30d (2 trades), 200 empty at 365d | Recent: 200; Range: 401 | Max request window 30d; always paginate equal-timestamp trades with opaque `meta.next_cursor`. |
| WebSocket G2 (`OnchainTrade`) & G5 (`OnchainPoolStats`) | Authenticated, confirmed, persisted 1 G2 event (5 frames) & 2 G5 events (7 frames) in 8s samples | Skipped (paid only) | G2 timestamps are **milliseconds**; G5 timestamps are **seconds** (`stream.py` normalizes both to UTC seconds). |
| Impaired-project control (Cashio Dollar) | 200 on token metadata and pools (1 pool) | Not repeated | Proves at least one historically impaired mint remains queryable, but does not imply a complete census of failed/unindexed tokens. |

---

## 4. Ingestion health and observed data volumes

Verified live at `2026-12-01T20:16:14Z` including an unattended `launchd` Pro tick at `2026-12-01T20:15:32Z`:

- **Service health:** `com.elasticbanana.dead-reckoning` loaded and active (`runs=32`, `last exit code=0`, `.private/errors.log` is 0 bytes, `stale=false`, `snapshot_stale=false`).
- **Completed slots:** 4 consecutive 15-minute UTC slots (`19:30`, `19:45` keyless commissioning; `20:00`, `20:15` authenticated Pro), 8 checkpoints total, **0 gaps**, **0 rejected rows**, **0 omitted pools**.
- **Pools discovered:** 80 distinct Solana pools (20 new pools every 15-minute slot):
  - Strata across frames: `19:30` (3 `mid`, 17 `unknown`), `19:45` (3 `low`, 16 `mid`, 1 `unknown`), `20:00` (2 `high`, 10 `low`, 8 `mid`), `20:15` (2 `high`, 5 `low`, 13 `mid`).
  - Venue mix: `pump-fun` (64), `meteora-dbc` (5), `meteora-damm-v2` (5), `pumpswap` (4), `stonkfun` (1), `raydium-launchlab` (1).
- **Tracked panel:** 2 commissioning pilot pools (`pilot=1`, 1 `mid` + 1 `unknown`) re-observed at every slot. Next scheduled enrollment lottery is **`2026-12-01T20:30:00Z`** (`block=124733`, offset 2, supplemental page 10), followed by `2026-12-02T00:00:00Z` (`block=124734`, offset 0, page 4).
- **Normalized & exported volumes:**
  - `observations`: 88 rows (80 discovery + 8 snapshot).
  - `stream`: 3 events (1 `OnchainTrade`, 2 `OnchainPoolStats`).
  - `raw`: 8 compressed JSON blobs (29,591 bytes total; 1,128–6,569 bytes each).
  - `.private/station.sqlite`: 143,360 bytes (WAL 0 bytes).
  - `.private/parquet/1796083200.parquet`: 88 rows, 13,334 bytes (Zstd).
- **Local security controls:** FileVault On; `.env` mode `0600` (only `COINGECKO_API_KEY` set); `.private/` mode `0700`; Time Machine exclusion confirmed on both `.private` and `.env`.

---

## 5. API credit consumption

- **Vendor account allocation:** 500,000 credits/month, 500 requests/minute.
- **Vendor meter snapshots:** `1` used (`19:47:51Z`) → `26` used (`19:51:41Z`) → `35` used (`20:00:46Z`, `499,965` remaining).
- **Local conservative ledger (`reserved_31d = 139` across 77 requests):**
  - `pro` REST (`200`): **46** attempts / **46** units (26 main audit, 11 fixed/depth controls, 4 meter calibration, 1 headroom check, 2 scheduled `discovery`, 2 scheduled `snapshot`).
  - `pro` WebSocket (`data`): **2** attempts / **64** units (32 reserved per channel; vendor bills 0.1/response).
  - `public` keyless: **29** attempts / **29** units (13 audit 200, 11 audit 401, 1 audit 429, 2 commissioning `discovery`, 2 commissioning `snapshot`).
- **Configured local caps & remaining headroom:**
  - Daily cap (`DR_DAILY_CREDITS=1200`): 139 / 1,200 used (11.6%).
  - Rolling 31-day cap (`DR_MONTHLY_CREDITS=30000`): 139 / 30,000 used (0.46%).
  - Per-minute pacing (`DR_PER_MINUTE=10`): never exceeded by Pro.
- **Steady-state projection:** `382 + 96 * ceil(P/20)` reserved units/day (e.g., 478/day at `P=2`, 670/day at `P=48`, well inside 1,200/day and 30,000/31d; see [COST_MODEL.md](COST_MODEL.md)).

---

## 6. Test results

All verification checks pass offline without spending API credits:

- **`uv run --locked pytest -v`:** **26 passed in 0.42s** (0 failed, 0 skipped), covering:
  - Stratified sampling, deduplication, and replay idempotency (`test_sampling_and_replay`, `test_nonpilot_sampling`)
  - Strict schema/timestamp/numeric validation (`test_bad_schema` ×5, `test_identity_and_created_time`)
  - Transactional rollback and killed-writer WAL crash recovery (`test_recovery_after_partial_write`, `test_reopen_after_killed_writer`, `test_restart_skips_success_and_retries_unfinished`, `test_missing_is_gap`)
  - Budget, concurrent reservation, rate-window persistence, and Demo ceiling enforcement (`test_credit_limits`, `test_concurrent_budget`, `test_rate_window_persists`, `test_demo_allocation_counts_only_demo_within_shared_ceiling`)
  - Retry backoff, header/host isolation, 429 cooldown, and expiry routing (`test_retry_and_auth_isolation`, `test_retry_after`, `test_expiry_once`, `test_expired_promo_routes_to_demo`)
  - Stream deduplication, private Parquet export + retention pruning, purge preserving the budget meter, secret scanning, offline forecast cutoff/reveal verification, and backward OHLCV/PnL pagination (`test_stream_replay`, `test_private_export_and_retention`, `test_purge_preserves_meter`, `test_scan_reports_rules_only`, `test_forecast_cutoff_and_reveal`, `test_depth_controls_backward_pagination_and_pnl`).
- **`uvx --offline ruff check .` & `uvx --offline ruff format --check .`:** All checks passed; 21 files formatted.
- **`python3 ops/scan.py --history`:** Passed with zero secret/private-artifact/binary findings across all commits and indexed blobs.
- **Markdown link integrity check:** Zero broken internal links across all repository documentation.

---

## 7. Outstanding issues

1. **CoinGecko archive & publication licensing (blocking extended retention / public derived data):** Retention is intentionally capped at 6h raw / 24h normalized (`DR_RAW_HOURS=6`, `DR_DATA_HOURS=24`). Until CoinGecko answers the 6 governance questions in [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md), 72-hour forecast settlement and multi-day survival curves cannot be retained/published without either written permission or an independently licensed chain-native frame.
2. **Mac sleep/logout continuity:** `com.elasticbanana.dead-reckoning` runs in the macOS user GUI session and pauses during sleep or logout (recording `missed_slots` on wake). For uninterrupted multi-day follow-up, transfer the station cleanly to an approved always-on encrypted Linux host per [RUNBOOK.md](RUNBOOK.md) or port REST ingestion to Cloudflare Workers Cron + D1.
3. **First non-pilot lottery verification:** Verify after `2026-12-01T20:30:00Z` that `block=124733` executes `discovery-page-10` and enrolls non-pilot pools (`pilot=0`) cleanly.
4. **Parquet export is manual:** `observatory export` is not invoked inside `observatory tick`. Either run it on demand before analysis or schedule it periodically in Phase 1 if DuckDB reads Parquet directly.
5. **Mint-level vs pool-level scope:** Current ingestion tracks Solana pools only; mint-level emergence/collapse and venue-migration corroboration require multi-pool / chain-native mint tracking in Phase 1.
6. **Pre-release gate:** Repository has no configured Git remote and must remain local/unpushed and undeployed until Phase 0 review is approved.

---

## 8. Operational commands

All commands run from `~/dead-reckoning` without exposing `.env` contents:

```sh
# Health & status (read-only)
uv run --locked python -m observatory status
launchctl print "gui/$(id -u)/com.elasticbanana.dead-reckoning"
tail -n 30 .private/service.log
cat .private/errors.log

# Safe aggregate SQL checks (no market values or addresses)
sqlite3 -header .private/station.sqlite "SELECT datetime(slot,'unixepoch') AS utc_slot,provider,source,count(*) AS rows FROM observations GROUP BY slot,provider,source ORDER BY slot;"
sqlite3 -header .private/station.sqlite "SELECT reason,count(*) AS gaps FROM gaps GROUP BY reason;"
sqlite3 -header .private/station.sqlite "SELECT provider,status,count(*) AS attempts,sum(credits) AS reserved FROM requests GROUP BY provider,status;"

# Manual tick (safe/idempotent within a completed slot) and Parquet export
uv run --locked python -m observatory tick
uv run --locked python -m observatory export

# LaunchAgent lifecycle (do not stop unless intentionally halting collection)
uv run --locked python ops/local_agent.py install
uv run --locked python ops/local_agent.py stop

# Manual bounded capability re-audits (spends Pro credits within caps)
DR_PROVIDER=pro uv run --locked python -m observatory audit
DR_PROVIDER=pro uv run --locked python -m observatory controls

# Verification & hygiene
uv run --locked pytest -q
uvx --offline ruff check .
uvx --offline ruff format --check .
python3 ops/scan.py --history
git status --short --ignored

# Intended deletion / revocation purge ONLY (preserves 32-day budget ledger)
uv run --locked python -m observatory purge --confirm-delete-observations
```

---

## 9. Recommended Phase 1 implementation sequence

Aligned with [ROADMAP.md](ROADMAP.md) and the December 15, 2026 submission deadline:

1. **Licensing & continuity gate (Dec 1–3):**
   - Review Phase 0 outputs and send the 6 clarification questions in [DATA_GOVERNANCE.md](DATA_GOVERNANCE.md) to CoinGecko.
   - Verify the `20:30 UTC` non-pilot lottery enrollment and subsequent 6-hour WebSocket sample (`00:00 UTC`).
   - Decide host continuity (keep awake Mac, cut over to always-on encrypted Linux host, or port REST ingestion to Cloudflare Workers Cron + D1) and adjust `DR_DATA_HOURS` only within approved rights.
2. **Versioned lifecycle labeling & censoring engine (Dec 3–5):**
   - Implement `METHODOLOGY.md` v1.0 operational state flags (`emergence`, `growth`, `active`, `decline`, `distress`, `dormancy`, `collapse`, `revival`, `migration_candidate`) as deterministic, versioned as-of DuckDB/SQL queries over normalized observations.
   - Compute explicit right-censoring, coverage denominators, index lag, and sensitivity bounds (0.5× and 2× distress cutoffs; complete-case vs all-positive/all-negative censored bounds) with unit tests on synthetic edge cases.
3. **Proof of Signal forecast engine & statistical baselines (Dec 5–8):**
   - Extend `observatory/forecast.py` with an append-only forecast journal, pre-registered challenge roster generator, and immutable settlement ledger.
   - Implement the three required statistical baselines on identical as-of features: training-only stratum prevalence, persistence, and discrete-time logistic hazard.
   - Integrate an authorized AI forecasting adapter (respecting data-transfer governance) behind `ModelAdapter`, enforcing integer `probability_ppm` or explicit abstention, plus chronological mint-grouped walk-forward scoring (Brier score, clipped log loss, calibration bins, paired bootstrap intervals).
4. **Solana cryptographic receipt anchoring & verifier (Dec 8–11):**
   - Add a dedicated devnet Solana Memo commitment submitter (anchoring only protocol version, round ID, and SHA-256 digest / Merkle root — zero raw market data) using a dedicated project signer.
   - Build an independent RPC verifier that checks finalized transaction slot, block time `< origin_utc`, deadline compliance, and reveal digest/Merkle path match.
   - Run live prospective forecast rounds early enough for 1h/6h/24h (and 72h if archive rights permit) settlement before December 15.
5. **Read-only public report & submission packaging (Dec 11–15):**
   - Build a static vanilla-JS read-only observatory report for `https://deadreckoning.elasticbanana.com` backed exclusively by an allowlisted aggregate read model (with `>=10` mint suppression floor, cohort denominators, uncertainty intervals, timestamps, CoinGecko + GeckoTerminal attribution, and interactive receipt verification).
   - Capture 2–4 approved screenshots/GIFs, record the `<=3` minute demo video, re-run clean-checkout verification and `python3 ops/scan.py --history`, and publish/submit only after release authorization (target packaging December 14).
