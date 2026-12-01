# Dead Reckoning — Phase 1 Handoff

**Last updated:** 2026-12-01 21:48 UTC  
**Repository:** `~/dead-reckoning` (local `main` branch; unpushed pending Phase 1 review)  
**Canonical future public URL:** `https://deadreckoning.elasticbanana.com` (not yet deployed)  
**Competition:** CoinGecko × Superteam Long Tail Solana Hackathon (deadline: **December 15, 2026, 23:59 UTC**)

---

## 1. Current implementation status

Phase 0, Phase 0.5, and **Phase 1 (including Research Distillation & Longitudinal Independence)** are complete, tested, and verified alongside uninterrupted Cloudflare production ingestion.

### Live production infrastructure (private, $0.00/mo incremental cost)

| Component | Identifier / Location | Status |
|---|---|---|
| Ingestion Worker | `dead-reckoning-ingest` (`worker/`, version `b5cb785d`, `*/15 * * * *`, `1 ms` startup, `12.29 KiB` gzip) | **Active** — 5 consecutive verified Cloudflare windows (`20:45`–`21:45 UTC`), `DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100` |
| Operational D1 DB | `dead-reckoning-ingest` (`<d1-ingest-database-id>`, `ENAM`) | **Active** — 220 pools (`213` distinct mints), 8 monitored pools, 10 consecutive slots, 0 gaps, 6h raw / 24h normalized TTL |
| Protected Operator API | `GET /health` and `GET /diagnostics` on `https://<private-ingest-worker>.workers.dev` | **Active** — constant-time `Bearer DR_STATUS_TOKEN` (`401` + `noindex, nofollow` otherwise); aggregate-only, zero raw licensed addresses/prices |
| Local Workbench | `observatory/` (Python 3.13 + DuckDB/Parquet) | **Active** — Market Ecology Engine, lifecycle classifier, KM survival, PIT features, forecast contract, streaming distillation, diagnostics CLI |
| Local `launchd` Agent | `com.elasticbanana.dead-reckoning` (`~/Library/LaunchAgents/...plist`) | **Disabled without deleting plist** — rollback standby |
| Private R2 Archive | Gated (`DR_R2_ARCHIVE_ENABLED=0`) | **Disabled** pending written CoinGecko archive permission |
| Public App Worker | `https://deadreckoning.elasticbanana.com` | **Not yet deployed** (Phase 2/3 after review & licensing clearance) |

### Phase 1 Python & Worker module inventory

- `observatory/governance.py` — 5 mandatory artifact classifications (`licensed_observations`, `restricted_derivatives`, `original_research`, `independently_sourced_evidence`, `operational_metadata`), strict `RetentionAuthorization` & `RetentionPolicy`, `audit_retention()`, `erase_observations()`, `expire_promotion()`.
- `observatory/identity.py` — 8-level population hierarchy, canonical Solana quote/DEX classifiers, symbol impersonation & collision detection, slot-level mint deduplication (`aggregate_mint_panel`).
- `observatory/sampling.py` — Empirical sampling audit, 100/250/500 bounded capacity model (`capacity_scenarios`), aligned credit reconciliation (`reconcile_credits`).
- `observatory/lifecycle.py` — `lifecycle/v1.1` 10-state deterministic classifier with hysteresis, persistence, gap safety, independent flags, and human-readable explanations.
- `observatory/analytics.py` — Textbook-validated Kaplan–Meier (delayed entry, Greenwood SE, log-log 95% CIs, censoring bounds, 0.5×/2× cutoffs), age-conditioned survival, recurrent transitions with Wilson CIs, HHI/Gini concentration, DEX comparison, turnover, and USD co-movement migration proxies.
- `observatory/features.py` — `features/v1.0` strict receipt-time PIT feature extractor (`origin - 120s`, 20m freshness, zero look-ahead).
- `observatory/forecast.py` — 7 targets × 4 horizons (`1h`, `6h`, `24h`, `72h`), `retention_resolvability()`, `resolve_challenge()`, canonical salted SHA-256 commitment/reveal, Brier & clipped log loss scoring.
- `observatory/distill.py` — Streaming `RunningDistribution` (Welford + histograms + merge), `OnlineSurvivalRiskTable`, `OnlineTransitionAccumulator`, `OnlineForecastCalibration`, `PopulationEcologyDistiller` (`research-artifact/v1.0`), and *The Daily Reckoning* (`daily-reckoning/v1.0`) with anti-circumvention guards.
- `observatory/provider.py` — Provider-independent `ObservationProvider` interface (`CoinGeckoProviderAdapter` vs `SolanaRpcProviderAdapter`).
- `observatory/diagnostics.py` — Private CLI inspecting local SQLite, remote `/health`, remote `/diagnostics`, and capacity scenarios.
- `worker/src/{core,db,api,index}.ts` — Production TypeScript Worker with cross-language parity, lease fencing, `DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100`, and protected `/health` + `/diagnostics`.

---

## 2. Observed production metrics (as of `2026-12-01T21:48:09Z`)

- **Ingestion continuity:** 10 consecutive 15-minute slots (`19:30`–`21:45 UTC`), 5 consecutive Cloudflare cron ticks (`20:45`, `21:00`, `21:15`, `21:30`, `21:45 UTC`), **0 gaps**, **0 rejected rows**, **0 omitted pools**.
- **Population:** 220 pools discovered across 7 DEXs (`pump-fun` 167, `stonkfun` 13, `pumpswap` 13, `meteora-dbc` 13, `meteora-damm-v2` 12, `raydium-launchlab` 1, `raydium` 1), 213 distinct base mints (`7` multi-pool mints), 21 quote mints (`186` wSOL, `3` USDC, `31` exotic), avg discovery lag `82.2s` (max `398.2s`).
- **Monitored panel:** 8 pools (`2` pilot + `6` non-pilot), 56 snapshot rows (`avg_snapshot_slots = 7`), expanding conservatively toward `<=100` pools starting at the `2026-12-02T00:00:00Z` lottery (`DR_STRATUM_QUOTA=2`, `DR_MAX_MONITORED_POOLS=100`).
- **Credits:** `153` `reserved_31d` (`77` confirmed HTTP 200 REST, `64` WS audit reserved, `12` keyless non-200 audit, `0` uncertain). Vendor `/key` reconciliation (`21:00:50Z`): `50` vendor monthly calls / `499,950` remaining of `500,000`.
- **Cloudflare incremental cost:** **$0.00/month** on existing Workers Paid account across pilot (`P=8`), Phase 1 target (`P=100`, 15m -> `606` credits/day, ~1.32M D1 writes/31d = 2.6% of 50M inclusion), and bounded `P=500` (60m).

---

## 3. Verification & test results

- **Python (`uv run --locked pytest -v`):** **42/42 passed** (`0.48s`) — `test_station.py` (28), `test_phase1.py` (8), `test_distill.py` (6).
- **Worker TypeScript (`cd worker && npm run typecheck && npm test`):** **0 type errors, 11/11 passed** (`0.19s`) on real `node:sqlite` (including cross-language parity with `tests/parity_fixtures.json`).
- **Lint & secret scan:** `uvx --offline ruff check .` & `ruff format --check .` pass; `python3 ops/scan.py --history` passes with **0 findings**; all internal Markdown links verified valid.
- **Local retention audit:** `audit_retention()` returns `compliant: true` (`0` findings; leftover `.private/d1-migration.sql` removed and `*.sql` auto-pruning enabled).

---

## 4. Known limitations & unresolved licensing questions

1. **CoinGecko Q#1–Q#7 ([DATA_GOVERNANCE.md](DATA_GOVERNANCE.md)):** 24h working retention blocks 72h forecast settlement (`unavailable_retention_exceeded`), model fitting on licensed data remains paused, R2 archive remains disabled, and live *The Daily Reckoning* publication awaits Q#7 confirmation of the published-research-report exception on the promotional hackathon grant.
2. **Representativeness:** Discovery frames capture ~1–7 minute launchpad turnover slices (`unidentifiable_without_chain_native_frame`); never describe the panel as representative of all Solana tokens.
3. **Sample size maturity:** Monitored panel is `n=8` until upcoming 4-hour lotteries (`00:00`, `05:15 UTC`) expand it toward ~100 pools; analytics properly flag `unstable: true` when `n < 10`.
4. **D1 Time Travel:** Full termination erasure on Cloudflare requires `wrangler d1 delete dead-reckoning-ingest` to remove managed 30-day recovery snapshots.

---

## 5. Operational commands

```sh
# Remote Cloudflare production diagnostics & health (uses .private/worker-status.token)
uv run --locked python -m observatory.diagnostics remote-health
uv run --locked python -m observatory.diagnostics remote-diagnostics
uv run --locked python -m observatory.diagnostics capacity

# Local workbench diagnostics & retention audit
uv run --locked python -m observatory.diagnostics local

# Full offline verification (Python + Worker TypeScript + lint + secret history scan)
uv run --locked pytest -v
(cd worker && npm run typecheck && npm test)
uvx --offline ruff check .
python3 ops/scan.py --history

# Live Worker logs & D1 metrics
(cd worker && npx --no-install wrangler tail dead-reckoning-ingest)
(cd worker && npx --no-install wrangler d1 info dead-reckoning-ingest)
```

---

## 6. Recommended Phase 2 implementation sequence

1. **Licensing confirmation & 100-pool expansion check:** Verify the `2026-12-02T00:00:00Z` lottery expands the panel under `DR_STRATUM_QUOTA=2` cleanly within budget; act on CoinGecko's answers to Q#1–Q#7 (retention, AI transfer, research-report exception).
2. **Proof of Signal live forecast engine (1h & 6h horizons first — immediately resolvable under 24h retention):**
   - Implement append-only forecast journal, pre-registered challenge roster generator, and automated horizon settlement (`observatory/forecast.py:resolve_challenge`).
   - Implement the three statistical baselines (stratum prevalence, persistence, discrete-time logistic hazard) and authorized AI forecasting adapter behind `ModelAdapter` (respecting Q#3 data-transfer rules; train on synthetic/independent data unless licensed training is authorized).
   - Wire `OnlineForecastCalibration` and paired mint/block bootstrap scoring comparisons.
3. **Solana cryptographic attestation & independent RPC verifier:**
   - Implement dedicated devnet Solana Memo commitment submitter (anchoring only protocol version, round ID, and forecast digest / Merkle root — zero raw market data or provider-data hashes) with a dedicated project signer.
   - Implement independent finalized-RPC verifier checking transaction finality, `blockTime < origin_utc`, deadline compliance, and reveal match.
   - Optionally wire low-volume `SolanaRpcProviderAdapter` mint-birth verification under `independently_sourced_evidence`.
4. **Separate public read-only observatory & hackathon packaging (Dec 11–15):**
   - Build a separate read-only Cloudflare Worker for `https://deadreckoning.elasticbanana.com` serving only allowlisted aggregate projections (`>=10` mint suppression floor), Proof of Signal leaderboard + receipt verifier, and (if Q#7 clears) dated *The Daily Reckoning* editions with full CoinGecko + GeckoTerminal attribution.
   - Capture 2–4 screenshots/GIFs, record the `<=3` minute demo video, re-run full secret/history scan and clean-checkout verification, and publish/submit after release authorization (deadline **December 15, 2026, 23:59 UTC**).
