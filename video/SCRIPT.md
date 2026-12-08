# Dead Reckoning — Hackathon Demo Video Screenplay (`SCRIPT.md`)

- **Project:** Dead Reckoning — The Solana Market Ecology Observatory (`Elastic Banana / Research`)
- **Hackathon:** CoinGecko × Superteam Long Tail Solana Hackathon (`Analytics, Data & Media with CoinGecko Data`)
- **Production URL:** `https://deadreckoning.elasticbanana.com`
- **Repository:** `https://github.com/hmarquardt/dead-reckoning`
- **Evidence Lock:** `independent-public-2026-12-08T16` (`2026-12-08T16:15:48Z`, see [evidence-lock-manifest.json](evidence-lock-manifest.json))
- **Measured Runtime:** **166.05 seconds (2:46.05)** — comfortably under the 180-second hard ceiling
- **Tagline:** *Every token has a life expectancy. Every prediction has a receipt.*
- **Owner-Approved Narrator:** OpenAI `gpt-4o-mini-tts` · Voice **`cedar`** · Speed `1.00` · Mastered at `-14.0 LUFS` / `<= -1.4 dBTP` *(Onyx v1 preserved in `out/archive/`)*

---

## Voice Direction & Pronunciation Guide

> Speak as a seasoned science documentary narrator — warm, mature, intelligent, curious, and quietly authoritative. Conversational and unhurried rather than theatrical. Natural breathing, intentional brief pauses at dashes and sentence boundaries, and subtle understated emphasis on analytical contrasts. Avoid hype, corporate enthusiasm, salesmanship, or promotional cadence.

| Term | Pronunciation Guide |
| --- | --- |
| **CoinGecko** | `coin-GEK-oh` |
| **Solana** | `soh-LAH-nah` |
| **PumpSwap** | `pump-swahp` (spaced `Pump Swap` in `tts_text` for crisp plosive separation) |
| **Devnet** | `DEV-net` |
| **GeckoTerminal** | `gek-oh-TER-mi-nal` |
| **Meteora** | `mee-tee-OR-ah` |
| **Raydium** | `RAY-dee-um` |
| **Merkle** | `MER-kul` |
| **SPL Memo** | `S-P-L MEM-oh` |

---

## Scene-by-Scene Narration Script (Synchronized to Actual Cedar Timings)

### Scene 1 — What Happens After Launch? (`0:00.00 – 0:18.15` · speech `15.85 s`)
- **Target Window:** `0:00–0:20`
- **Speech Cue:** `0:01.40 – 0:17.25` (`43` words · `162.8` WPM)

> Thousands of tokens launch on Solana every day, and almost none are followed afterward. Price charts rarely show whether liquidity survived the next afternoon. The simplest question in this market — does a new pool still exist? — rarely has an honest answer.

### Scene 2 — Introducing Dead Reckoning (`0:18.15 – 0:39.35` · speech `19.60 s`)
- **Target Window:** `0:20–0:40`
- **Speech Cue:** `0:18.85 – 0:38.45` (`40` words · `122.4` WPM)

> Dead Reckoning is an open-source Solana market ecology observatory by Elastic Banana Research. Built for researchers, protocol engineers, and skeptical market analysts, it observes new pools every fifteen minutes — measuring survival, dormancy, and collapse while stating its own uncertainty.

### Scene 3 — CoinGecko Market Ecology Research (`0:39.35 – 1:10.85` · speech `29.90 s`)
- **Target Window:** `0:40–1:10`
- **Speech Cue:** `0:40.05 – 1:09.95` (`65` words · `130.4` WPM)

> Market ecology begins with CoinGecko Analyst API and GeckoTerminal data. Every fifteen minutes, an isolated collector samples new Solana pools across Pump.fun, PumpSwap, Meteora, and Raydium — retaining zero-liquidity failures. As of December eighth, over two thousand pools entered the twenty-four-hour discovery frame with zero gaps; inside the smaller monitored cohort of sixty pools, sixty-three percent are stable and twenty-three percent are dormant or distressed.

### Scene 4 — Proof of Signal AI Competition (`1:10.85 – 1:39.35` · speech `26.90 s`)
- **Target Window:** `1:10–1:40`
- **Speech Cue:** `1:11.55 – 1:38.45` (`64` words · `142.8` WPM)

> Describing the past is only half the instrument. In a physically separate worker with zero CoinGecko credentials, Dead Reckoning reads PumpSwap vaults directly from Solana Mainnet for Proof of Signal. Five pinned language models compete against statistical baselines on identical frozen evidence across one, six, twenty-four, and seventy-two hour horizons. As of December eighth, no model has shown predictive skill, so rankings stay withheld.

### Scene 5 — Solana Devnet Receipt Verification (`1:39.35 – 2:03.75` · speech `22.90 s`)
- **Target Window:** `1:40–2:05`
- **Speech Cue:** `1:40.05 – 2:02.95` (`63` words · `165.1` WPM)

> Every forecast batch is hashed into a Merkle root and committed to Solana Devnet as an SPL Memo before its outcome window opens. In the Receipt Book, inspect this December eighth twenty-four-hour AI batch of three hundred twenty forecasts on Solana Explorer to verify its timestamp precedes the deadline. A receipt proves when a forecast was made — never that it was right.

### Scene 6 — The Daily Reckoning & Early Findings (`2:03.75 – 2:30.00` · speech `24.75 s`)
- **Target Window:** `2:05–2:30`
- **Speech Cue:** `2:04.45 – 2:29.20` (`55` words · `133.3` WPM)

> Each day, The Daily Reckoning pairs bounded CoinGecko aggregates with separate Solana chain measurements, never pooled. In the December eighth data, one of twenty independent pools saw a fifty-percent quote-reserve drawdown with zero recoveries so far, censoring concentrates in the busiest pools, and every model still trails climatology — an early, small-sample, valid scientific outcome.

### Scene 7 — Closing & Project Links (`2:30.00 – 2:46.05` · speech `13.45 s`)
- **Target Window:** `2:30–2:45`
- **Speech Cue:** `2:30.80 – 2:44.25` (`26` words · `116.0` WPM)

> Dead Reckoning is live at deadreckoning dot elasticbanana dot com, with open-source code on GitHub. Every token has a life expectancy. Every prediction has a receipt.

---

## Factual Verification & Qualification Table (Locked `2026-12-08T16:15Z`)

| Spoken Claim | Verified Evidence & Qualification |
| --- | --- |
| Over 2,000 pools in 24h discovery frame, 0 gaps | Live `/api/snapshot` (`independent-public-2026-12-08T16`): `2,037` discovery-frame pools, `54,420` archived observations, `0` recorded gaps over `96` windows |
| Smaller monitored cohort of 60 pools: 63% stable, 23% dormant or distressed | Live `/api/snapshot`: `60` actively monitored pools (`59` distinct base mints) — strictly distinguished from the `2,037`-pool discovery frame; `38/60` (`63.3%`) stable, `14/60` (`23.3%`) dormant (`11`) or distressed (`3`) |
| Physically separate worker with zero CoinGecko credentials; 5 pinned AI models across 1h/6h/24h/72h | `dead-reckoning-forecast` Worker holds zero CoinGecko secrets/bindings; `30,386` forecasts across `243` rounds (`61` AI rounds, `11,680` AI probabilities) |
| As of Dec 8, no model has shown predictive skill; rankings withheld | Live `/proof-of-signal` (`evaluation_status: "withheld"`) & `DECEMBER_7_RESEARCH_BRIEF.md` §2.4 (all scorable cohorts `BSS < 0` vs climatology) |
| Dec 8 24h AI batch of 320 forecasts verified on Solana Explorer Devnet before deadline; proves timing, not accuracy | Independently verified via `api.devnet.solana.com` (`finalized`): `ai-1796733000-24h`, `320` leaves, tx `54L85vVAh3kQYo7JPTwnYw2NkUAkDkSDDLstsvny9NAVN1jYj79ei3CXhEsmEcvR2gu39j1qcatUpmBKrferVm2K`, Slot `530,823,416`, `blockTime 2026-12-08T12:31:56Z` < deadline `12:41:16Z` (`560 s` headroom); explicitly states a receipt proves timing, never accuracy |
| 1 of 20 independent pools saw a ≥50% quote-reserve drawdown with 0 recoveries so far; censoring concentrates in busiest pools; all models trail climatology | Live `2026-12-08` *Daily Reckoning* (`1` of `20` pools crossed `<50%` over `71.75 h`, `0` recoveries to `>=80%`) & `DECEMBER_7_RESEARCH_BRIEF.md` §3.3 (`2/20` pools = `90.2%` of censoring) & §6 (`BSS < 0`); explicitly qualified as early & small-sample |
