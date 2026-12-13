# Dead Reckoning — YouTube / Demo Upload Description (`YOUTUBE_DESCRIPTION.md`)

**Title:** Dead Reckoning — The Solana Market Ecology Observatory (CoinGecko × Superteam Long Tail Hackathon)

**Description:**

Every token has a life expectancy. Every prediction has a receipt.

Dead Reckoning is an open-source Solana market ecology observatory and pre-registered Proof of Signal forecasting benchmark built from scratch by Elastic Banana Research during December 1–15, 2026 for the CoinGecko × Superteam Long Tail Solana Hackathon ("Long Tail: Analytics, Data & Media with CoinGecko Data" track).

Think of Dead Reckoning as a wildlife observatory studying cryptocurrencies in their natural habitat: tracking newly launched Solana pools forward every 15 minutes — keeping zero-liquidity failures rather than dropping dead pools — and testing whether five leading AI models can beat simple statistical baselines on identical frozen on-chain evidence.

Live Observatory: https://deadreckoning.elasticbanana.com
Open-Source Repository: https://github.com/hmarquardt/dead-reckoning
Project Charter: https://deadreckoning.elasticbanana.com/about
The Daily Reckoning: https://deadreckoning.elasticbanana.com/daily-reckoning

---

### Chapters

0:00 Studying tokens like wildlife
0:22 Open-source observatory architecture
0:41 CoinGecko market ecology & non-repricing halvings
1:09 Proof of Signal: 5 AI models vs. statistical baselines
1:37 Solana Devnet cryptographic forecast receipts
1:59 Informative censoring & honest negative findings
2:26 Scope limits, live observatory & links

---

### Verified On-Chain Receipt Featured in This Demo (`2026-12-13T15:30:00Z` Cutoff)

- Round ID: `ai-1797165000-24h` (24-hour AI forecasting cohort, 320 committed forecasts)
- Cluster: Solana Devnet (`Finalized`, Slot `532,623,331`, verified directly via `api.devnet.solana.com`)
- Transaction: https://explorer.solana.com/tx/3TdLRQDLEynS9M1byzq2pVDPAVYA9Mr7qCQkW59vbJaiGuv3x4my36Nmt4WhcGVDiGJWiDHe871PuxJVjmU1DzdM?cluster=devnet
- SPL Memo v2 Payload: `DR1|ai-1797165000-24h|320|219be09c1ca467aca6f1ab44a13ce490be9cc1c5a863bf8545bbf8e2f49de26d|1797165656`
- Finalized `2026-12-13 12:31:20 UTC` — 9 minutes 36 seconds (`576 s`) strictly before deadline (`12:40:56 UTC`). Across the experiment through December 13 (15:30 UTC), 474 of 481 batches verified on Devnet. A receipt proves when predictions were committed, never that they were accurate.

---

### Key Evidence Summary (Frozen `2026-12-13T15:30:00Z` Cutoff)

- **CoinGecko Market Ecology:** 1,135 of 1,135 scheduled 15-minute windows completed (283.5 hours, 0 gaps); 24,057 distinct observed pools and 768 monitored pools. Conditional on cohort enrollment with positive liquidity (n = 750), 24-hour Kaplan–Meier survival is 60.73% (88.8% of drops within hour 1 of enrollment); 7-day and 30-day survival are unmeasured under 24-hour cohort retention and never extrapolated. Across 481 one-hour halvings, 0 of 140 distinct non-repricing pools recovered within 2 hours or full follow-up.
- **Independent Solana Panel & Informative Censoring:** Over 10.82 days of integer-unit PumpSwap telemetry, 3 of 20 independent pools experienced >=50% drawdowns (0 recovered >=80%; 1 brief 15-minute >=50% rebound); 205 of 253 post-Dec 5 missing swap windows concentrated in two hyperactive pools and are never guessed.
- **Proof of Signal AI Benchmark:** 63,906 prospective forecasts across 481 rounds (including 12 of 18 matured 72-hour rounds), 5 pinned AI models (~$2.69 actual AI spend), and 0 of 40 positive Brier Skill Score comparisons against the retrospective empirical climatology reference — rankings stay honestly withheld.

---

### Disclosures, Scientific Scope & Attribution

- **AI-Generated Narration Disclosure:** Narration in this video is synthesized using OpenAI's `gpt-realtime-2.1` (`marin` voice) and verified word-for-word against the screenplay using independent `whisper-1` speech-to-text alignment. All screen footage is genuine browser video of `deadreckoning.elasticbanana.com` and `explorer.solana.com` captured on December 13, 2026 (live `/` CoinGecko dashboard panels excluded). Background underscore (`mix_c_plus7db`) is an original procedural composition authored for this project.
- **Non-Commercial Research Scope:** No trading execution, no wallet connections, no financial advice, and no fabricated dashboards.
- **Strict Lane Isolation:** Licensed CoinGecko observations and independently sourced Solana Mainnet PumpSwap observations are collected by physically isolated Cloudflare Workers and never pooled or sent to AI models together.
- **Attribution:** Data by CoinGecko API · Powered by CoinGecko (https://www.coingecko.com/en/api) · On-chain data provided by GeckoTerminal (https://www.geckoterminal.com) · On-chain receipts committed to Solana Devnet via SPL Memo v2.
- **Independence:** Superteam, CoinGecko, Solana, GeckoTerminal, Helius, Cloudflare, OpenRouter, and AI model providers have not endorsed or sponsored this project.
