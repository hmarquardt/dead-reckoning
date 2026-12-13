# Dead Reckoning — Hackathon Submission Package (`HACKATHON_SUBMISSION.md`)

> **Important Note on Changing Metrics & Form Fields:**
> All permanent research and operational metrics below are anchored to the frozen **December 13, 2026, `15:30 UTC` (`2026-12-13T15:30:00Z`) evidence cutoff** (see [`DECEMBER_13_FINAL_RESEARCH_REPORT.md`](DECEMBER_13_FINAL_RESEARCH_REPORT.md) and [`DECEMBER_13_EVIDENCE_MANIFEST.json`](DECEMBER_13_EVIDENCE_MANIFEST.json); production `main` frozen at `36f46ea` since December 8). Autonomous collection continues normally; transient live dashboards advancing after `15:30 UTC` are strictly separated from fixed dated research findings. Section 1 below matches the inspected fields of the authenticated Superteam Earn submission form without inventing character limits.
>
> **Official Deadline:** **December 15, 2026, 23:59 UTC** · **Operational Submission Target:** **December 14, 2026** *(Results scheduled December 22, 2026)*.

---

## 1. Copy-Ready Superteam Earn Submission Form Fields

Copy directly into the authenticated listing form at [`https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data`](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) (the demo video link is populated below; only the optional Tweet link remains pending owner posting).

### Link to Your Submission *(required)*

```text
https://deadreckoning.elasticbanana.com
```

### Tweet Link *(optional)*

```text
[PENDING — TO BE INSERTED UPON OWNER POSTING OF DRAFT X POST BELOW]
```

### Public GitHub repository *(required)*

```text
https://github.com/hmarquardt/dead-reckoning
```

### Demo video, maximum three minutes, viewable by anyone with the link *(required)*

```text
https://youtu.be/ZQ0o1N52QS8
```

### Project name and one-line pitch *(required)*

```text
Dead Reckoning — Every token has a life expectancy. Every prediction has a receipt: an open-source Solana market ecology observatory and pre-registered AI forecasting benchmark.
```

### What role does CoinGecko API play in your project? *(required)*

```text
CoinGecko Analyst API (with GeckoTerminal on-chain DEX data) powers Dead Reckoning's licensed Solana market-ecology observatory lane inside a physically isolated Cloudflare Worker (`dead-reckoning-ingest`). Every 15 minutes, it calls `GET /onchain/networks/solana/new_pools` for prospective multi-DEX pool discovery across Pump.fun, PumpSwap, Meteora, Raydium, and Orca, `GET /onchain/networks/solana/pools/multi/{addresses}` for batched liquidity, price, rolling volume, and trade-count snapshots across a seeded stratified cohort (explicitly retaining zero-liquidity failures rather than dropping dead pools), and `GET /key` for hourly credit reconciliation against local atomic ceilings. Those observations drive gap-safe lifecycle classification (`stable`, `expanding`, `contracting`, `distressed`, `dormant`), DEX concentration analysis, and dated, attributed editions of *The Daily Reckoning* published under the recorded owner-approved interpretation of CoinGecko support ticket #26850 (`explicit_written_approval_claimed: false`). Raw CoinGecko data is never redistributed publicly, never transmitted to external AI models, and never committed to Solana, and automated entitlement-expiry suspension and deletion controls remain active.
```

### How does your project use Solana? *(required)*

```text
Solana powers both independent on-chain evidence collection (Mainnet) and tamper-evident forecast pre-registration (Devnet) inside a separate Cloudflare Worker (`dead-reckoning-forecast`) with zero CoinGecko credentials or bindings. On Solana Mainnet, Dead Reckoning queries finalized JSON-RPC (`getMultipleAccounts`, `getSignaturesForAddress`, `getTransaction`, `getBlockTime`) to decode 301-byte PumpSwap AMM Anchor Pool accounts, measure native quote/base vault balances in exact raw `u64` units (never mislabeled as USD), and resolve swap-activity windows through a durable `txcov/v1` coverage queue that explicitly censors incomplete windows. On Solana Devnet, before `1h`, `6h`, `24h`, and `72h` outcome windows open, statistical baselines and five pinned AI models have their salted `forecast/1` SHA-256 commitments batched into a `0x00`/`0x01` domain-separated Merkle tree and anchored via SPL Memo v2 (`DR1|<round_id>|<leaf_count>|<merkle_root>|<deadline_utc>`). A verified receipt proves when a forecast batch was committed, never that it was accurate; historical failed or expired attestations remain documented in the record, and only eligible verified commitments establish prospective blockchain accountability.
```

### Eligibility and terms acknowledgment

- [ ] Built on Solana and integrates the CoinGecko API as a core component of a working, live tool (not a mock-up or one-off article).
- [ ] Developed from scratch during the December 1–15, 2026 hackathon build window.
- [ ] Entered in a single track only (*Long Tail: Analytics, Data & Media with CoinGecko Data*).
- [ ] Public repository contains zero leaked API keys or raw licensed datasets; `.env.example` holds empty credential placeholders only.
- [ ] CoinGecko API and GeckoTerminal attribution is visibly linked near all CoinGecko-derived research; non-commercial research scope and official track terms acknowledged.

---

## 2. Plain-English Project Description (For Nontechnical Readers)

Think of **Dead Reckoning** as a **wildlife observatory studying cryptocurrencies in their natural habitat**.

Every day, thousands of new tokens are born on the Solana blockchain. Most market websites behave like highlight reels — they show whatever is famous or rising right now and quietly forget the thousands of tokens that run out of liquidity or stop trading a few hours later. If a biologist only counted the animals that survived to adulthood, they would never learn how long newborns actually live.

Dead Reckoning takes a field-scientist's approach instead:

- **Tagging and watching newborns without interfering:** Every fifteen minutes across 283.5 consecutive hours (`1,135` of `1,135` scheduled windows), our automated observatory used CoinGecko's market data to observe `24,057` newly created Solana trading pools and follow `768` monitored pools over their 24-hour cohorts — keeping track of the ones that collapsed just as carefully as the ones that thrived. It never trades, never connects to anyone's wallet, and never gives investment advice.
- **Finding different species of trouble:** Conditional on cohort enrollment with positive USD liquidity (`n = 750`), Kaplan–Meier survival against a 50% liquidity drop at 24 hours is `60.73%` (with `88.8%` of observed drops occurring in the very first hour of enrollment; 7-day and 30-day survival cannot be observed under our 24-hour working-store rotation). Just as striking, across `481` one-hour halving windows, `242` (`140` distinct pools) showed halved liquidity without an accompanying 50% token price crash — and `0` of `140` distinct pools recovered to 50% within two hours (nor within full follow-up), contrasting with `5` recoveries among `239` price-repricing windows.
- **Double-checking with direct field measurements:** In a completely separate system (`259.75` hours of integer-unit PumpSwap telemetry), Dead Reckoning reads Solana's public blockchain directly to check actual token vaults and transactions on its own (`3` of `20` pools experienced `>=50%` drawdowns, with `0` recovering to `>=80%` and `1` brief 15-minute rebound above `50%`). Crucially, `205` of `253` missing swap-activity windows concentrated in just two ultra-busy pools — showing why missing observations in fast-moving markets are *not* harmless noise (informative censoring), and why we never guess unobserved outcomes.
- **Testing whether AI can actually forecast the weather:** Alongside measuring what happened, Dead Reckoning ran `481` prospective forecast rounds (`63,906` forecasts, including `135` AI rounds, `26,325` AI predictions, and `675` abstentions for ~$2.69 in inference spend). Five well-known AI models and simple statistical baselines looked at the exact same snapshot of on-chain evidence over `1h`, `6h`, `24h`, and `72h` horizons (`12` of `18` `72h` rounds matured by cutoff).
- **Sealing predictions in timestamped envelopes:** Before each outcome window opened, forecast batches were sealed into a digital fingerprint and stamped onto the Solana Devnet ledger (`474` of `481` rounds verified ahead of deadline). Just like a sealed, postmarked envelope, a verified stamp proves *when* a prediction was made so nobody can rewrite history later — though it never guarantees the prediction was right, and historical failures/expirations remain openly documented.
- **Reporting honest findings — even when the answer is "no edge shown":** Across `40` eligible AI model-cohort comparisons, zero models achieved a positive Brier Skill Score against the retrospective empirical climatology reference or significant edge over our deployable historical base rate — so rankings remain withheld. Publishing a well-verified null result with explicit boundaries is what makes this a scientific instrument rather than marketing.

---

## 3. Draft Final Promotional X Post (DRAFT — DO NOT POST YET)

> **Status:** Draft ready for owner posting alongside the verified December 13 submission package and published YouTube demo (`https://youtu.be/ZQ0o1N52QS8`). **Do not post until owner approves final X publication.** Tags `@coingecko_api` and `@superteam` with CF Lab UTM attribution (`cflab-analytics` site 12).

```text
Thousands of tokens launch on Solana every day — almost none are studied systematically.

We built Dead Reckoning for the @coingecko_api × @superteam Long Tail Hackathon: an open-source Solana market ecology observatory & pre-registered AI forecasting benchmark.

After 283.5h of zero-gap CoinGecko telemetry (24,057 pools observed):
- Conditional 24h cohort survival is 60.73% (88.8% of drops within hour 1 of enrollment; 7d/30d unmeasured)
- Non-repricing liquidity halvings: 0/140 distinct pools recovered >=50%
- 474 verified Solana Devnet SPL Memo forecast receipts (timing proof, never accuracy)
- 5 AI models vs statistics across 63,906 forecasts: 0/40 positive skill comparisons -> rankings honestly withheld

Live observatory: https://deadreckoning.elasticbanana.com/?utm_source=x&utm_medium=social&utm_campaign=long_tail_hackathon_submission
Code: https://github.com/hmarquardt/dead-reckoning
Demo video: https://youtu.be/ZQ0o1N52QS8

Every token has a life expectancy. Every prediction has a receipt.
```

---

## 4. Project Identity & Official Event Reference

- **Project Title:** Dead Reckoning — The Solana Market Ecology Observatory
- **Tagline:** *Every token has a life expectancy. Every prediction has a receipt.*
- **Publisher / Team:** Elastic Banana Research (independent entry)
- **Build Window:** Built from scratch during **December 1–15, 2026** (Git commit history starts `2026-12-01`)
- **Hackathon:** [Long Tail: A CoinGecko API Hackathon on Solana](https://superteam.fun/earn/hackathon/long-tail) (`$125,000+` total prize pool · 5 tracks · 25 winners, verified `2026-12-08`)
- **Target Track Listing:** [Long Tail: Analytics, Data & Media with CoinGecko Data](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) *(1st `$8,988` · 2nd `$7,988` · 3rd `$7,238` · 4th `$1,548` · 5th `$1,548` — USDC to 1st–3rd + one-year CoinGecko API plans)*
- **Official Submission Deadline:** **December 15, 2026, 23:59 UTC** *(Operational submission target: **December 14, 2026**; results scheduled December 22, 2026)*
- **Live Application URL:** [`https://deadreckoning.elasticbanana.com`](https://deadreckoning.elasticbanana.com)
- **Public Repository URL:** [`https://github.com/hmarquardt/dead-reckoning`](https://github.com/hmarquardt/dead-reckoning)
- **Demo Video URL (≤ 3 min):** [`https://youtu.be/ZQ0o1N52QS8`](https://youtu.be/ZQ0o1N52QS8) *(Public YouTube video · `2:48` / `168 s` · Marin `gpt-realtime-2.1` + Mix C · owner playback approved at `feat/hackathon-video-production` checkpoint `79378d9`, oEmbed & unauthenticated watch verified)*

---

## 5. Technical Project Summary

Thousands of tokens launch on Solana every day, and almost none are followed afterward. Price tickers rarely show whether a long-tail liquidity pool still exists a day later, whether trading halted into dormancy, or whether any AI or statistical model can actually predict pool survival ahead of time.

**Dead Reckoning** is an open-source, continuously operating Solana market ecology observatory and forecasting benchmark deployed across three physically isolated Cloudflare Workers plus a reproducible Python research engine. Every 15 minutes, it (1) samples and classifies newly created Solana liquidity pools using the CoinGecko Analyst API and GeckoTerminal surface without survivorship bias, (2) independently monitors a separate Solana Mainnet PumpSwap panel directly via finalized JSON-RPC, (3) runs a fair multi-horizon (`1h`, `6h`, `24h`, `72h`) forecasting competition pitting statistical baselines against five pinned AI models on identical frozen evidence packets, (4) schedules forecast batches for commitment as domain-separated Merkle roots on Solana Devnet via SPL Memo v2 **before** their outcome windows open (with historical failed or expired attestations openly documented, and only eligible verified commitments establishing prospective blockchain accountability), and (5) publishes dated, attributed research dispatches (*The Daily Reckoning*) that explicitly report censoring, denominators, and negative/null results rather than hiding them.

---

## 6. Intended Users & Problem Statement

- **Intended Users:** DeFi researchers, Solana protocol/launchpad engineers, quantitative market analysts, and skeptical readers evaluating long-tail token survival and AI forecasting claims.
- **Problem Statement:** Long-tail Solana markets suffer from three structural blind spots:
  1. **Survivorship bias:** Standard dashboards drop zero-liquidity failures and hide observation gaps.
  2. **Unverifiable forecasts:** Claims of AI predictive skill are rarely pre-registered on frozen point-in-time evidence or scored with proper probabilistic rules.
  3. **Licensing & data-provenance blur:** Projects frequently mix licensed API feeds into third-party AI prompts or permanent on-chain writes without clear governance boundaries.
- **Non-Commercial Research Scope:** Dead Reckoning offers zero trading execution, zero wallet connection, zero financial advice, and zero fabricated metrics.

---

## 7. CoinGecko API Integration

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

## 8. Solana Integration

1. **Direct Solana Mainnet Evidence (`forecast-worker/`, zero CoinGecko bindings):**
   - Queries finalized Solana Mainnet JSON-RPC (`getMultipleAccounts`, `getSignaturesForAddress`, `getTransaction`, `getBlockTime`) to decode 301-byte PumpSwap AMM (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`) Anchor `Pool` accounts, read raw `u64` quote/base vault balances (never summed as USD), and resolve swap-activity windows via the `txcov/v1` durable coverage queue with explicit censoring for incomplete windows.
2. **Solana Devnet Cryptographic Forecast Receipts (`SPL Memo v2`):**
   - Before each `1h`, `6h`, `24h`, and `72h` forecast window opens, all baseline and AI probabilities are hashed into salted `forecast/1` SHA-256 commitments and batched into a `0x00`/`0x01` domain-separated Merkle tree ([`ATTESTATION_PROTOCOL.md`](ATTESTATION_PROTOCOL.md)).
   - The batch root, round ID, leaf count, and deadline are anchored on Solana Devnet via `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` (`DR1|<round_id>|<leaf_count>|<merkle_root>|<deadline_utc>`).
   - **Verified Live Devnet Example** *(independent JSON-RPC verified at December 13 cutoff)*:
     - Round `ai-1797165000-24h` (`320` forecast leaves) — [`3TdLRQDLEynS9M1byzq2pVDPAVYA9Mr7qCQkW59vbJaiGuv3x4my36Nmt4WhcGVDiGJWiDHe871PuxJVjmU1DzdM`](https://explorer.solana.com/tx/3TdLRQDLEynS9M1byzq2pVDPAVYA9Mr7qCQkW59vbJaiGuv3x4my36Nmt4WhcGVDiGJWiDHe871PuxJVjmU1DzdM?cluster=devnet) (Slot `532,623,331`, finalized `2026-12-13T12:31:20Z` — `576 s` strictly before deadline `12:40:56Z`; secondary matured `72h` receipt `ai-1796863500-72h`: `2RucuSQTAw7MWbx6VEqTCEJErUXoikN3NpgMFwhF9JLCbbv34i2bBKxXeW21WBib54JiVKpsmB2FKbXRGgqcupHz`, Slot `531,367,537`, `562 s` headroom).
   - **Explicit Limitation & Accountability Qualification:** A verified Devnet receipt proves *when* a forecast batch was committed relative to the outcome window — **never** that the forecast was accurate. Historical failed or expired attestations remain explicitly documented in the record (`474/481` verified as of `2026-12-13T15:30:00Z`; `273/274` since December 8), and **only eligible verified commitments establish prospective blockchain accountability**. Verifying an individual forecast additionally requires its canonical reveal envelope and Merkle inclusion proof (demonstrated interactively via Web Crypto in Synthetic Demo mode on `/receipts`).

---

## 9. Originality & Distinguishing Features

- **Physical Two-Lane Architecture:** Three isolated Cloudflare Workers (`dead-reckoning-ingest`, `dead-reckoning-forecast`, `dead-reckoning-web`) enforce licensing and provenance boundaries at the infrastructure level, not merely by policy.
- **Fail-Closed Publication & Zero Fabricated Metrics:** Public bundles pass strict schema, freshness, digest, and anti-leakage checks (`web/src/publication.ts`); synthetic demonstration mode is persistently labeled in amber and generated by the real Python engine on seeded fixtures.
- **Scientific Restraint & Null-Result Reporting:** Evaluates models strictly by proper scoring rules (Brier score, clipped log loss, Murphy decomposition, mint-clustered bootstrap 95% CIs) and **withholds rankings** whenever no model beats empirical climatology.
- **Transparent Correction Record:** Every methodological defect discovered during live operation (lifecycle denominator, liquidity halving decomposition, attestation scheduler) is documented openly as a dated correction on `/about` and in [`ABOUT.md`](ABOUT.md).

---

## 10. Dated Research Findings & Limitations (`2026-12-13T15:30:00Z` Cutoff)

> **Permanent Canonical Snapshot:** All metrics below reflect the frozen **`2026-12-13T15:30:00Z`** (`slot 1797175800`) assessment documented in [`DECEMBER_13_FINAL_RESEARCH_REPORT.md`](DECEMBER_13_FINAL_RESEARCH_REPORT.md) and [`DECEMBER_13_EVIDENCE_MANIFEST.json`](DECEMBER_13_EVIDENCE_MANIFEST.json). Transient live dashboard panels continuing to update after cutoff are never substituted silently into dated claims.

### CoinGecko Licensed Market-Ecology Lane (`licensed-edition-2026-12-13`)
- **Population & Zero-Gap Continuity:** `1,135` of `1,135` scheduled 15-minute slots completed (`283.5 h` span; `1,041/1,041` SHA-256 verified R2 archive chunks, `95,323` deduplicated observations); `24,057` distinct observed pools (`2,060` in trailing 24-hour discovery frame across `1,996` base mints) and `768` longitudinally monitored pools (`63` active in trailing cohort; `494,348/500,000` CoinGecko credits remaining).
- **Conditional 24-Hour Survival & Early Shock:** Conditional on cohort enrollment with positive USD liquidity (`n = 750`, `294` events, `456` right-censored including `415` rotated at `24.0 h` and `41` active pre-`24h`), Kaplan–Meier survival against a `>=50%` liquidity drop at `24 h` is **`60.73%`** (`95% log-log CI 57.13%–64.12%`; Manski sensitivity bounds `0.00%–60.80%` across all censored and `55.33%–60.80%` across pre-24h early censored). Of `294` drops, `261` (`88.8%`) occurred within the first hour of **cohort enrollment** (`S(1h) = 0.6520`). Because working-store retention rotates cohorts at 24 hours (`n_risk = 0` at `48h`/`72h`/`168h`), **7-day and 30-day survival are unsupported and never extrapolated**.
- **Repricing vs. Non-Repricing Halvings:** Across `63,854` matched 1-hour windows (`481` liquidity halvings), `239` were repricing-classified (`159` distinct pools; `5/239` recovered `>=50%` within 2h) and `242` were non-repricing-classified (`140` distinct pools). Within two hours (`241/242` and `140/140` observed at exact `+120 m`), **`0/242` overlapping windows and `0/140` distinct pools** (`95% Wilson CI 0.0%–2.67%`; `0/140` in full 24h follow-up) recovered to `>=50%`. These are empirical snapshot classifications rather than proof of on-chain LP withdrawal; likewise, `0/35` exact-zero-liquidity events ever revived (`CI 0.0%–9.89%`).
- **Eleven Dated *Daily Reckoning* Dispatches:** Published continuously from `2026-12-03` through `2026-12-13` (`0` corrections required) with visible CoinGecko API and GeckoTerminal attribution under ticket `#26850` owner-approved interpretation.

### Independent Solana Mainnet PumpSwap Lane (`10.82-Day` E1 Telemetry)
- **Panel & Epoch-Pure Coverage:** `20` tracked PumpSwap pools over `259.75 h` (`10.82 days`, `20,720` E1 integer-unit `quote_raw` snapshots after excluding `213` pre-epoch `E0` records), `1,115/1,119` full-run slots (`543/543` since December 8), and **`90.86%`** post-December 5 `txcov/v1` binary transaction resolution (`2,515/2,768`; `17,126/100,000` Helius credits).
- **Drawdowns, Rebounds & Informative Censoring:** Over full E1, `3/20` pools remained reserve-immobile (`6/20` since Dec 8), while **`3/20` experienced `>=50%` drawdowns** (`Pool #13` on Dec 2 + Dec 10 secondary; `Pool #05` on Dec 6; `Pool #09` brief `0.4904x` dip on Dec 13 `03:30Z`), with **`1/3` recovering `>=50%` in 15m (`Pool #09`)** and **`0/3` recovering `>=80%`**. Separately, eligible `v3.0` multi-horizon forecasting cohorts contain **`2` distinct collapsing pools** (`Pool #05`, `Pool #13`), explaining why the live dashboard's rolling `71.75h` window reads `0` persistent collapses. Critically, **`205/253` (`81.0%`)** of post-Dec 5 censored swap windows concentrated in two ultra-active pools (`Pool #06` `160` censored + all `55/55` positives; `Pool #09` `45/45` censored); censored outcomes are unobserved and never inferred.
- **Proof of Signal AI Competition:** `63,906` prospective forecasts across `481` rounds (`135` AI rounds, `26,325` AI predictions, `675` abstentions, **`$2.6883`** actual AI spend / `$2.7056` budget ledger against `$10.00` cap), including `12/18` matured `72h` rounds (`360` challenges) and `474/481` verified Solana Devnet receipts (`273/274` since Dec 8; `86/86` AI rounds).
- **Predictive Skill & Inference Economics Verdict:** **Rankings strictly withheld (`evaluation_status: "withheld"`).** Across `40` eligible AI model-cohort comparisons against the **retrospective in-sample empirical climatology reference** (not a deployable competitor), **`0/40` achieved a positive Brier Skill Score** (best `BSS_c = -0.0029`), nor did any model achieve significant superiority over the strictly prospective `Beta(0.5, 9.5)` historical base rate. Within this experiment, AI inference has not demonstrated incremental predictive benefit sufficient to justify additional inference expense; by contrast, a zero-cost `$0.00` point-in-time statistical rules baseline achieved `AUROC = 0.9564` (`Brier = 0.0771`, `n = 746`, `12` positives) on 1h swap forecasting.

### Explicit Limitations
- Discovery-frame (`2,060`/24h), monitored CoinGecko (`63` active / `768` total), and independent PumpSwap (`20` pools) populations are strictly separate and never pooled; CoinGecko `60.73%` survival is conditional on positive-liquidity enrollment and non-informative administrative censoring (`24h` cutoff).
- Both CoinGecko `1h` halving events (`140` distinct non-repricing pools across `242` windows) and PumpSwap `v3.0` collapses (`N_eff = 2` pools; `Pool #06` alone accounts for `55/55` uncensored swap-burst positives) reflect repeated measurements and sparse independent effective sample sizes.
- `30-day` and `7-day` survival lie outside the 24-hour CoinGecko working-store horizon (`n_risk = 0` beyond 24h) and are never extrapolated.

---

## 11. Embedded Repository Screenshots (`2026-12-08`)

| # | Subject | Repository Path | Live vs. Synthetic |
| :---: | --- | --- | --- |
| 1 | **Live Observatory** (`/`) | [`docs/screenshots/submission-01-live-observatory-2026-12-08.png`](docs/screenshots/submission-01-live-observatory-2026-12-08.png) | Live Authorized |
| 2 | **Substantive CoinGecko Research** (*The Daily Reckoning* `/daily-reckoning/2026-12-08`) | [`docs/screenshots/submission-04-daily-reckoning-2026-12-08.png`](docs/screenshots/submission-04-daily-reckoning-2026-12-08.png) | Live Authorized (dated dispatch, ticket `#26850`) |
| 3 | **Proof of Signal AI Competition** (`/proof-of-signal`) | [`docs/screenshots/submission-01-proof-of-signal-2026-12-08.png`](docs/screenshots/submission-01-proof-of-signal-2026-12-08.png) | Live Authorized (independent Solana lane) |
| 4 | **Receipt Book — Cryptographic Accountability** (`/receipts`) | [`docs/screenshots/submission-02-receipt-book-devnet-2026-12-08.png`](docs/screenshots/submission-02-receipt-book-devnet-2026-12-08.png) | Live Authorized (Solana Devnet) |
| 5 *(Bonus)* | **Solana Explorer Devnet SPL Memo v2 Transaction** | [`docs/screenshots/submission-03-solana-explorer-memo-2026-12-08.png`](docs/screenshots/submission-03-solana-explorer-memo-2026-12-08.png) | Public Solana Devnet Explorer |

---

## 12. Official Eligibility & Disqualifier Checklist

| Requirement / Rule | Status | Evidence |
| --- | :---: | --- |
| Built on Solana | **PASS** | Direct Solana Mainnet PumpSwap RPC (`forecast-worker/`) + Solana Devnet SPL Memo v2 receipts (`474/481` verified as of Dec 13 `15:30 UTC`) |
| CoinGecko API integrated as core component | **PASS** | Autonomous 15-min CoinGecko Analyst API collector (`worker/`, `1,135/1,135` windows) driving `11` dated *Daily Reckoning* dispatches & population ecology |
| Working tool with live output (not a mock-up or one-off article) | **PASS** | Live 24/7 production site at `https://deadreckoning.elasticbanana.com` + automated Python/JS verification suites |
| Built during December 1–15, 2026 window | **PASS** | Full repository git history starts `2026-12-01` |
| Public GitHub repository + `.env.example` with zero leaked secrets | **PASS** | `python3 ops/scan.py --history` clean across full git history; `.env.example` has empty credential slots |
| Linked, visible CoinGecko & GeckoTerminal attribution | **PASS** *(live since `2026-12-08T20:59:54Z`)* | Production `dead-reckoning-web` (`f3adc896`) serves linked attribution across footer, CoinGecko Population Research, Daily Reckoning, and Lifecycle Atlas + 5-model `/proof-of-signal` fix |
| No fabricated results or hidden limitations | **PASS** | Rankings withheld (`0/40` `BSS_c > 0`), censoring & denominators disclosed, synthetic demo persistently labeled in amber |
| Single-track submission only | **PASS** | Entered exclusively in *Analytics, Data & Media with CoinGecko Data* |
| Demo video ≤ 3 min publicly viewable | **PASS** | Published & owner-approved on YouTube at [`https://youtu.be/ZQ0o1N52QS8`](https://youtu.be/ZQ0o1N52QS8) (`2:48`, oEmbed HTTP 200 & public watch verified; Marin `gpt-realtime-2.1` + Mix C checkpoint `79378d9`) |

---

## 13. Completed Pre-Submission & December 13 Readiness Steps

1. **Completed (`2026-12-08T20:59:54Z`) — Readiness Deployment (`dead-reckoning-web` `f3adc896`):** Merged `feat/hackathon-submission-readiness` into `main` (`36f46ea`) and deployed `dead-reckoning-web`, serving the authoritative 5-model `/proof-of-signal` renderer, updated hackathon facts on `/about` & `/methodology`, linked CoinGecko/GeckoTerminal attribution across surfaces, and `/js/ai_competition.js`.
2. **Completed (`2026-12-13T15:30:00Z` cutoff) — Final Scientific Assessment & Documentation Refresh:** Captured immutable read-only cutoff snapshot, verified R2 archive (`1,041/1,041`) and Devnet receipts via RPC, and published [`DECEMBER_13_FINAL_RESEARCH_REPORT.md`](DECEMBER_13_FINAL_RESEARCH_REPORT.md) + [`DECEMBER_13_EVIDENCE_MANIFEST.json`](DECEMBER_13_EVIDENCE_MANIFEST.json).
3. **Completed (`79378d9` & YouTube Upload) — Final Demo Video Refresh, Playback Approval & Upload:** Synchronized `video/canonical-evidence-manifest.json` to the `2026-12-13T15:30:00Z` cutoff, verified 5-model `/proof-of-signal` DOM rendering, rendered the `167.93 s` (`2:48`) Marin + Mix C video under `video/DEC13_REFRESH_RUNBOOK.md`, received owner playback approval at checkpoint `79378d9`, and verified public unauthenticated YouTube availability at [`https://youtu.be/ZQ0o1N52QS8`](https://youtu.be/ZQ0o1N52QS8).

---

## 14. Outstanding Manual Owner Actions (Operational Target: Dec 14 · Official Deadline: Dec 15, 2026, 23:59 UTC)

- [x] Freeze December 13 (`15:30 UTC`) scientific assessment, documentation package, and final demo video render on isolated branches.
- [x] Play back the final rendered MP4 on `feat/hackathon-video-production` (checkpoint `79378d9`), verify audiovisual quality, and approve repository integration.
- [x] Upload the final ≤3-minute demo video to YouTube (`2:48`, viewable by anyone with the link, disclosing `marin` `gpt-realtime-2.1` AI-generated narration) at [`https://youtu.be/ZQ0o1N52QS8`](https://youtu.be/ZQ0o1N52QS8) and update `README.md` and `HACKATHON_SUBMISSION.md`.
- [ ] On December 14 (operational target; strictly prior to **December 15, 2026, 23:59 UTC**), submit the authenticated Superteam Earn listing form at [`https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data`](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data) using Section 1 above.
- [ ] Publish the draft X post (Section 3 above) only after owner approval of the final video and submission links, and optionally paste its URL into `[PENDING — TO BE INSERTED UPON OWNER POSTING OF DRAFT X POST BELOW]`.
