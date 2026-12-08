# Dead Reckoning — Hackathon Submission Package (`HACKATHON_SUBMISSION.md`)

> **Important Note on Changing Metrics & Authenticated Form Fields:**
> All live operational and research metrics below are explicitly dated **`as of 2026-12-08T19:15:48Z`** (snapshot `independent-public-2026-12-08T19`, licensed edition `licensed-edition-2026-12-08`) and marked **`[REFRESH ON DEC 13]`** where values will advance prior to final submission. This document **does not fabricate** the authenticated Superteam Earn submission form's exact field labels or character limits; the owner will map these verified sections into the live form at submission time.

---

## 1. Project Identity

- **Project Title:** Dead Reckoning — The Solana Market Ecology Observatory
- **Tagline:** *Every token has a life expectancy. Every prediction has a receipt.*
- **Publisher / Team:** Elastic Banana Research (independent entry)
- **Build Window:** Built from scratch during **December 1–15, 2026** (Git commit history starts `2026-12-01`)

---

## 2. Official Submission Destination & Event Facts

- **Hackathon:** [Long Tail: A CoinGecko API Hackathon on Solana](https://superteam.fun/earn/hackathon/long-tail) (`$125,000+` total prize pool · 5 tracks · 25 winners, verified `2026-12-08`)
- **Target Track Listing:** [Long Tail: Analytics, Data & Media with CoinGecko Data](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) *(1st `$8,988` · 2nd `$7,988` · 3rd `$7,238` · 4th `$1,548` · 5th `$1,548` — USDC to 1st–3rd + one-year CoinGecko API plans)*
- **Submission Deadline:** **December 15, 2026 at 23:59:59 UTC** *(Results scheduled December 22, 2026)*
- **Live Application URL:** [`https://deadreckoning.elasticbanana.com`](https://deadreckoning.elasticbanana.com)
- **Public Repository URL:** [`https://github.com/hmarquardt/dead-reckoning`](https://github.com/hmarquardt/dead-reckoning)
- **Demo Video URL (≤ 3 min):** **[DEMO VIDEO LINK — PENDING FINAL UPLOAD]** *(Will be populated after the owner-initiated December 13 final evidence refresh and YouTube/Loom upload; creative selections locked on `feat/hackathon-video-production`)*

---

## 3. Project Summary

Thousands of tokens launch on Solana every day, and almost none are followed afterward. Price tickers rarely show whether a long-tail liquidity pool still exists a day later, whether trading halted into dormancy, or whether any AI or statistical model can actually predict pool survival ahead of time.

**Dead Reckoning** is an open-source, continuously operating Solana market ecology observatory and forecasting benchmark deployed across three physically isolated Cloudflare Workers plus a reproducible Python research engine. Every 15 minutes, it (1) samples and classifies newly created Solana liquidity pools using the CoinGecko Analyst API and GeckoTerminal surface without survivorship bias, (2) independently monitors a separate Solana Mainnet PumpSwap panel directly via finalized JSON-RPC, (3) runs a fair multi-horizon (`1h`, `6h`, `24h`, `72h`) forecasting competition pitting statistical baselines against five pinned AI models on identical frozen evidence packets, (4) commits every forecast batch as a domain-separated Merkle root to Solana Devnet via SPL Memo v2 **before** its outcome window opens, and (5) publishes dated, attributed research dispatches (*The Daily Reckoning*) that explicitly report censoring, denominators, and negative/null results rather than hiding them.

---

## 4. Intended Users & Problem Statement

- **Intended Users:** DeFi researchers, Solana protocol/launchpad engineers, quantitative market analysts, and skeptical readers evaluating long-tail token survival and AI forecasting claims.
- **Problem Statement:** Long-tail Solana markets suffer from three structural blind spots:
  1. **Survivorship bias:** Standard dashboards drop zero-liquidity failures and hide observation gaps.
  2. **Unverifiable forecasts:** Claims of AI predictive skill are rarely pre-registered on frozen point-in-time evidence or scored with proper probabilistic rules.
  3. **Licensing & data-provenance blur:** Projects frequently mix licensed API feeds into third-party AI prompts or permanent on-chain writes without clear governance boundaries.
- **Non-Commercial Research Scope:** Dead Reckoning offers zero trading execution, zero wallet connection, zero financial advice, and zero fabricated metrics.

---

## 5. CoinGecko API Integration

- **Production Endpoints (`https://pro-api.coingecko.com/api/v3`):**
  - `GET /onchain/networks/solana/new_pools` — prospective 15-minute discovery of newly created Solana DEX liquidity pools across Pump.fun, PumpSwap, Meteora, Raydium, and Orca.
  - `GET /onchain/networks/solana/pools/multi/{addresses}` — batched 15-minute snapshots of USD reserve liquidity, token prices, rolling volume, and trade counts for the actively monitored cohort.
  - `GET /key` — hourly vendor credit-balance reconciliation against atomic local credit guardrails (`1,200/day`, `30,000/31-day`).
- **Methodology:** Seeded stratified sampling from the 24-hour discovery frame into an actively monitored cohort, explicitly retaining zero-liquidity and null-reserve observations; gap-safe `lifecycle/v1.1` state classification (`stable`, `expanding`, `contracting`, `distressed`, `dormant`, `unclassified`) with hysteresis buffers.
- **Attribution & Strict Licensing Controls:**
  - Linked, visible attribution displayed near every CoinGecko-derived research surface per the [CoinGecko Attribution Guide](https://brand.coingecko.com/resources/attribution-guide): *Data provided by [CoinGecko API](https://www.coingecko.com/en/api) · [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com)*.
  - Enforces a 6h raw / 24h normalized working-store TTL in private D1 (`dead-reckoning-ingest`) plus a private SHA-256 longitudinal archive in R2 under the recorded owner-approved interpretation of CoinGecko support ticket `#26850` (`explicit_written_approval_claimed: false`; see [`DATA_GOVERNANCE.md`](DATA_GOVERNANCE.md)).
  - **Zero licensed data** is ever transmitted to third-party AI forecasting models (`check_ai_transfer_governance`), **zero licensed data** is ever committed to Solana, and **zero raw datasets or base58 pool IDs** are publicly redistributed.
  - Automated entitlement-expiry suspension and verified deletion workflows (`observatory/deletion.py`, `worker/src/archive.ts`) remain active.

---

## 6. Solana Integration

1. **Direct Solana Mainnet Evidence (`forecast-worker/`, zero CoinGecko bindings):**
   - Queries finalized Solana Mainnet JSON-RPC (`getMultipleAccounts`, `getSignaturesForAddress`, `getTransaction`, `getBlockTime`) to decode 301-byte PumpSwap AMM (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`) Anchor `Pool` accounts, read raw `u64` quote/base vault balances (never summed as USD), and resolve swap-activity windows via the `txcov/v1` durable coverage queue with explicit censoring for incomplete windows.
2. **Solana Devnet Cryptographic Forecast Receipts (`SPL Memo v2`):**
   - Before each `1h`, `6h`, `24h`, and `72h` forecast window opens, all baseline and AI probabilities are hashed into salted `forecast/1` SHA-256 commitments and batched into a `0x00`/`0x01` domain-separated Merkle tree ([`ATTESTATION_PROTOCOL.md`](ATTESTATION_PROTOCOL.md)).
   - The batch root, round ID, leaf count, and deadline are anchored on Solana Devnet via `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` (`DR1|<round_id>|<leaf_count>|<merkle_root>|<deadline_utc>`).
   - **Verified Live Devnet Example** *(indep. RPC-verified `2026-12-08`, `[REFRESH ON DEC 13]` if featuring a newer matured round)*:
     - Round `ai-1796733000-24h` (`320` forecast leaves) — [`54L85vVAh3kQYo7JPTwnYw2NkUAkDkSDDLstsvny9NAVN1jYj79ei3CXhEsmEcvR2gu39j1qcatUpmBKrferVm2K`](https://explorer.solana.com/tx/54L85vVAh3kQYo7JPTwnYw2NkUAkDkSDDLstsvny9NAVN1jYj79ei3CXhEsmEcvR2gu39j1qcatUpmBKrferVm2K?cluster=devnet) (Slot `530,823,416`, finalized `2026-12-08T12:31:56Z` — `560 s` strictly before deadline `12:41:16Z`).
   - **Explicit Limitation:** A Devnet receipt proves *when* a forecast batch was committed relative to the outcome window — **never** that the forecast was accurate. Verifying an individual forecast additionally requires its canonical reveal envelope and Merkle inclusion proof (demonstrated interactively via Web Crypto in Synthetic Demo mode on `/receipts`).

---

## 7. Originality & Distinguishing Features

- **Physical Two-Lane Architecture:** Three isolated Cloudflare Workers (`dead-reckoning-ingest`, `dead-reckoning-forecast`, `dead-reckoning-web`) enforce licensing and provenance boundaries at the infrastructure level, not merely by policy.
- **Fail-Closed Publication & Zero Fabricated Metrics:** Public bundles pass strict schema, freshness, digest, and anti-leakage checks (`web/src/publication.ts`); synthetic demonstration mode is persistently labeled in amber and generated by the real Python engine on seeded fixtures.
- **Scientific Restraint & Null-Result Reporting:** Evaluates models strictly by proper scoring rules (Brier score, clipped log loss, Murphy decomposition, mint-clustered bootstrap 95% CIs) and **withholds rankings** whenever no model beats empirical climatology.
- **Transparent Correction Record:** Every methodological defect discovered during live operation (lifecycle denominator, liquidity halving decomposition, attestation scheduler) is documented openly as a dated correction on `/about` and in [`ABOUT.md`](ABOUT.md).

---

## 8. Dated Research Findings & Limitations (`as of 2026-12-08T19:15:48Z`)

> **All counts below are dated `2026-12-08T19:15:48Z` and marked `[REFRESH ON DEC 13]` for the final pre-submission update.**

### CoinGecko Licensed Market-Ecology Lane (`licensed-edition-2026-12-08`) `[REFRESH ON DEC 13]`
- **Population & Coverage:** `2,057` newly discovered pools in the trailing 24-hour discovery frame; `70` actively monitored pools (`68` distinct base mints) across `96` consecutive 15-minute windows with **`0` recorded gaps** and **`165.75 h`** archived span (`1h`, `6h`, `24h`, and `72h` horizons all active as `evidence_available`).
- **Published Edition Headline (`2026-12-08`, rev `v1.15`):** Paired CoinGecko pools show `2` liquidity halvings across `9` matched pools (median end-to-start ratio `1.0208`); earlier `2026-12-08` intraday snapshot also measured `14/60` (`23.3%`) monitored pools dormant or distressed and `63.3%` stable.

### Independent Solana Mainnet PumpSwap Lane (`independent-public-2026-12-08T19`) `[REFRESH ON DEC 13]`
- **Panel & Coverage:** `20` tracked PumpSwap pools, `12,553` finalized vault balance snapshots, `91.01%` 24-hour binary transaction resolution rate (`txcov/v1`, `324` resolved, `32` explicitly censored).
- **Observed Drawdowns & Reserve Immobility (`71.75 h` post-epoch window):** `1` of `20` independent pools recorded a persistent `>=50%` quote-reserve drawdown with `0` recoveries to `>=80%` so far; `12` of `20` pools remained reserve-immobile (median unchanged run `71.75 h`), while `8` moved.
- **Proof of Signal AI Competition:** `31,326` prospective forecasts across `250` rounds (`6,242` challenges), including `63` AI rounds (`2,520` cases, `12,080` AI probabilities, `520` abstentions, `$1.2440` spent of `$10.00` cumulative cap) and `244/250` verified Solana Devnet receipts across `1h`, `6h`, `24h`, and `72h` (`8` verified `72h` rounds with `60` resolved challenges).
- **Predictive Skill Status:** **Rankings strictly withheld (`evaluation_status: "withheld"`).** No evaluated AI or conventional model has demonstrated positive Brier Skill Score (`BSS > 0`) over empirical climatology — an early, small-sample, valid scientific outcome.

### Explicit Limitations
- Discovery-frame populations (`~2,000+` pools/24h) are strictly distinct from the smaller actively monitored cohort (`~60–70` pools) and independent PumpSwap panel (`20` pools); lanes are never pooled.
- Informative censoring concentrates in the busiest pools (`txcov/v1`), so censored windows are reported explicitly rather than imputed.
- Positive drawdown event counts remain small (`N_eff = 1` collapsing pool in the independent lane as of Dec 8); 30-day survival lies outside the 15-day build window and is never extrapolated.

---

## 9. Embedded Repository Screenshots (`2026-12-08`)

| # | Subject | Repository Path | Live vs. Synthetic |
| :---: | --- | --- | --- |
| 1 | **Live Observatory** (`/`) | [`docs/screenshots/submission-01-live-observatory-2026-12-08.png`](docs/screenshots/submission-01-live-observatory-2026-12-08.png) | Live Authorized |
| 2 | **Substantive CoinGecko Research** (*The Daily Reckoning* `/daily-reckoning/2026-12-08`) | [`docs/screenshots/submission-04-daily-reckoning-2026-12-08.png`](docs/screenshots/submission-04-daily-reckoning-2026-12-08.png) | Live Authorized (dated dispatch, ticket `#26850`) |
| 3 | **Proof of Signal AI Competition** (`/proof-of-signal`) | [`docs/screenshots/submission-01-proof-of-signal-2026-12-08.png`](docs/screenshots/submission-01-proof-of-signal-2026-12-08.png) | Live Authorized (independent Solana lane) |
| 4 | **Receipt Book — Cryptographic Accountability** (`/receipts`) | [`docs/screenshots/submission-02-receipt-book-devnet-2026-12-08.png`](docs/screenshots/submission-02-receipt-book-devnet-2026-12-08.png) | Live Authorized (Solana Devnet) |
| 5 *(Bonus)* | **Solana Explorer Devnet SPL Memo v2 Transaction** | [`docs/screenshots/submission-03-solana-explorer-memo-2026-12-08.png`](docs/screenshots/submission-03-solana-explorer-memo-2026-12-08.png) | Public Solana Devnet Explorer |

---

## 10. Official Eligibility & Disqualifier Checklist

| Requirement / Rule | Status | Evidence |
| --- | :---: | --- |
| Built on Solana | **PASS** | Direct Solana Mainnet PumpSwap RPC (`forecast-worker/`) + Solana Devnet SPL Memo v2 receipts (`244` verified as of Dec 8) |
| CoinGecko API integrated as core component | **PASS** | Autonomous 15-min CoinGecko Analyst API collector (`worker/`) driving dated *Daily Reckoning* research & population ecology |
| Working tool with live output (not a mock-up or one-off article) | **PASS** | Live 24/7 production site at `https://deadreckoning.elasticbanana.com` + `225` passing automated tests |
| Built during December 1–15, 2026 window | **PASS** | Full repository git history starts `2026-12-01` |
| Public GitHub repository + `.env.example` with zero leaked secrets | **PASS** | `python3 ops/scan.py --history` clean across full git history; `.env.example` has empty credential slots |
| Linked, visible CoinGecko & GeckoTerminal attribution | **PASS** *(pending web deploy of readiness branch)* | Linked attribution added across footer, CoinGecko Population Research, Daily Reckoning, and Lifecycle Atlas |
| No fabricated results or hidden limitations | **PASS** | Rankings withheld (`BSS < 0`), censoring & denominators disclosed, synthetic demo persistently labeled in amber |
| Single-track submission only | **PASS** | Entered exclusively in *Analytics, Data & Media with CoinGecko Data* |
| Demo video ≤ 3 min publicly viewable | **MANUAL ACTION REQUIRED** | Video pipeline frozen for Dec 13 refresh (`feat/hackathon-video-production`); owner upload required before Dec 15 |

---

## 11. December 13 Final Evidence-Refresh Checklist

1. **Merge & Deploy Readiness Branch (`feat/hackathon-submission-readiness`) via Deployment Gates:**
   - Merge `feat/hackathon-submission-readiness` into `main` and deploy `dead-reckoning-web` via standard Cloudflare deployment gate so production serves (a) the authoritative 5-model `/proof-of-signal` display fix, (b) updated `$125,000+` / 5 tracks / 25 winners `/about` facts, (c) updated `/methodology` live status table, (d) linked CoinGecko/GeckoTerminal attribution near every CoinGecko panel, and (e) `/js/ai_competition.js` in `assetPaths`.
2. **Refresh Dated `[REFRESH ON DEC 13]` Figures:**
   - Pull fresh `/api/snapshot`, `/api/editions`, and `/api/receipts` on December 13, incorporate matured 72-hour cohort results where scientifically appropriate, and update dated counts in `README.md` and `HACKATHON_SUBMISSION.md` (and re-capture dated screenshots if desired).
3. **Execute Final Demo Video Refresh (`feat/hackathon-video-production`):**
   - Follow `video/DEC13_REFRESH_RUNBOOK.md` (`npm run test:verifier && npm run refresh:final`) using locked **Marin (`gpt-realtime-2.1`)** + **Mix C (`mix_c_plus7db`)**, targeting `165–170 s`, with Scene 3 capturing `/methodology` + dated `/daily-reckoning/2026-12-13`.

---

## 12. Outstanding Manual Owner Actions (Before Dec 15, 2026 23:59:59 UTC)

- [ ] Review and merge `feat/hackathon-submission-readiness` into `main`, then deploy `dead-reckoning-web` through standard deployment gates.
- [ ] On December 13, run the final evidence refresh for documentation and demo video (`video/DEC13_REFRESH_RUNBOOK.md`).
- [ ] Upload the final ≤3-minute demo video to YouTube or Loom (public/unlisted, viewable by anyone with the link, disclosing AI-generated narration) and replace `[DEMO VIDEO LINK — PENDING FINAL UPLOAD]` in `README.md` and `HACKATHON_SUBMISSION.md`.
- [ ] Complete and submit the authenticated Superteam Earn listing form at [`https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data`](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) (including team X/Twitter handle(s)) prior to `2026-12-15T23:59:59Z`.
- [ ] Do not publish any social post until owner approves final video & submission links.
