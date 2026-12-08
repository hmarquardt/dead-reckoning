# Dead Reckoning — Hackathon Demo Video Screenplay (`SCRIPT.md`)

- **Project:** Dead Reckoning — The Solana Market Ecology Observatory (`Elastic Banana / Research`)
- **Hackathon:** CoinGecko × Superteam Long Tail Solana Hackathon (`Analytics, Data & Media with CoinGecko Data`)
- **Production URL:** `https://deadreckoning.elasticbanana.com`
- **Repository:** `https://github.com/hmarquardt/dead-reckoning`
- **Measured Runtime:** **168.80 seconds (2:48.80)** — under the 180-second hard ceiling
- **Tagline:** *Every token has a life expectancy. Every prediction has a receipt.*
- **Active Narration Provider:** OpenAI `gpt-4o-mini-tts` · Voice `onyx` · Speed `1.00` · Mastered at `-14.0 LUFS` / `-1.50 dBTP`

---

## Voice Direction & Pronunciation Guide

> Speak as a seasoned science documentary narrator — mature, intelligent, curious, and quietly authoritative. Conversational and unhurried rather than theatrical. Natural breathing, intentional brief pauses at dashes and sentence boundaries, and subtle understated emphasis on analytical contrasts. Avoid hype, corporate enthusiasm, salesmanship, or promotional cadence.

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

## Scene-by-Scene Narration Script (Synchronized to Measured Timings)

### Scene 1 — What Happens After Launch? (`0:00.00 – 0:18.85` · speech `16.55 s`)
- **Target Window:** `0:00–0:20`
- **Speech Cue:** `0:01.40 – 0:17.95` (`43` words · `155.9` WPM)

> Thousands of tokens launch on Solana every day, and almost none are followed afterward. Price charts rarely show whether liquidity survived the next afternoon. The simplest question in this market — does a new pool still exist? — rarely has an honest answer.

### Scene 2 — Introducing Dead Reckoning (`0:18.85 – 0:39.75` · speech `19.30 s`)
- **Target Window:** `0:20–0:40`
- **Speech Cue:** `0:19.55 – 0:38.85` (`40` words · `124.4` WPM)

> Dead Reckoning is an open-source Solana market ecology observatory by Elastic Banana Research. Built for researchers, protocol engineers, and skeptical market analysts, it observes new pools every fifteen minutes — measuring survival, dormancy, and collapse while stating its own uncertainty.

### Scene 3 — CoinGecko Market Ecology Research (`0:39.75 – 1:12.40` · speech `31.05 s`)
- **Target Window:** `0:40–1:10`
- **Speech Cue:** `0:40.45 – 1:11.50` (`62` words · `119.8` WPM)

> Market ecology begins with CoinGecko Analyst API and GeckoTerminal data. Every fifteen minutes, an isolated collector samples newly discovered Solana pools across Pump.fun, PumpSwap, Meteora, and Raydium — retaining zero-liquidity failures instead of hiding them. In the latest twenty-four-hour window, over two thousand pools entered the discovery frame with zero gaps: sixty percent stable, and over a quarter already dormant or distressed.

### Scene 4 — Proof of Signal AI Competition (`1:12.40 – 1:42.20` · speech `28.20 s`)
- **Target Window:** `1:10–1:40`
- **Speech Cue:** `1:13.10 – 1:41.30` (`61` words · `129.8` WPM)

> Describing the past is only half the instrument. In a physically separate worker with zero CoinGecko credentials, Dead Reckoning reads PumpSwap vaults directly from Solana Mainnet for Proof of Signal. Five pinned language models compete against statistical baselines on identical frozen evidence across one, six, twenty-four, and seventy-two hour horizons. No model has shown predictive skill yet, so rankings stay withheld.

### Scene 5 — Solana Devnet Receipt Verification (`1:42.20 – 2:05.90` · speech `22.20 s`)
- **Target Window:** `1:40–2:05`
- **Speech Cue:** `1:42.90 – 2:05.10` (`59` words · `159.5` WPM)

> To prevent retroactive editing, every forecast batch is hashed into a Merkle root and committed to Solana Devnet as an SPL Memo before its outcome window opens. In the Receipt Book, anyone can inspect a live round — like this twenty-four-hour AI batch of three hundred twenty forecasts — on Solana Explorer and verify its timestamp precedes the deadline.

### Scene 6 — The Daily Reckoning & Early Findings (`2:05.90 – 2:33.75` · speech `26.35 s`)
- **Target Window:** `2:05–2:30`
- **Speech Cue:** `2:06.60 – 2:32.95` (`55` words · `125.2` WPM)

> Each day, Dead Reckoning publishes The Daily Reckoning — a dated, attributed dispatch pairing bounded CoinGecko aggregates with separate Solana chain measurements, never pooled together. Early findings show persistent drawdowns rarely recover within twenty-four hours, censoring concentrates in active pools, and every model still trails simple climatology — reported openly as a valid scientific outcome.

### Scene 7 — Closing & Project Links (`2:33.75 – 2:48.80` · speech `11.80 s`)
- **Target Window:** `2:30–2:45`
- **Speech Cue:** `2:34.55 – 2:46.35` (`26` words · `132.2` WPM)

> Dead Reckoning is live at deadreckoning dot elasticbanana dot com, with open-source code on GitHub. Every token has a life expectancy. Every prediction has a receipt.

---

## Factual Verification Table (Audited Against Dec 8, 2026 Production Evidence)

| Spoken Claim | Verified Source & Exact Measurement |
| --- | --- |
| Fixed 15-minute observation schedule | `README.md`, `worker/` & `forecast-worker/` cron schedules (`96/96` trailing 24h windows) |
| Over 2,000 pools in 24h discovery frame, 0 gaps | Live `/api/snapshot` (`2026-12-08T14:30Z`): `2,033` discovery frame pools, `53,704` archived observations, `0` recorded gaps |
| ~60% stable, >25% dormant or distressed | Live `/api/snapshot`: `38/63` (`60.3%`) stable; `16/63` (`25.4%`) dormant (`14`) or distressed (`2`) |
| Physically separate worker with zero CoinGecko credentials | `README.md` Architecture & `DATA_GOVERNANCE.md`: `dead-reckoning-forecast` holds zero CoinGecko bindings or secrets |
| 5 pinned AI models across 1h, 6h, 24h, 72h horizons | Live `/api/snapshot`: `deepseek/deepseek-v4.1-flash`, `google/gemini-3.5-flash-lite`, `openai/gpt-5.4-mini`, `anthropic/claude-haiku-5.5`, `z-ai/glm-5.3-flash`; active `1h`/`6h`/`24h`/`72h` cohorts |
| No model has demonstrated predictive skill; rankings withheld | `README.md`, `DECEMBER_7_RESEARCH_BRIEF.md` §2.4 & live `/proof-of-signal` (`evaluation_status: "withheld"`, universal `BSS < 0` vs climatology) |
| 24h AI batch of 320 forecasts verified on Solana Explorer Devnet before deadline | Live `/api/receipts` & Solana Explorer Devnet: `ai-1796733000-24h`, `320` leaves, tx `54L85vVAh3kQYo7JPTwnYw2NkUAkDkSDDLstsvny9NAVN1jYj79ei3CXhEsmEcvR2gu39j1qcatUpmBKrferVm2K`, finalized `2026-12-08 12:31:56 UTC` (`slot 530,823,416`) vs deadline `12:41:16 UTC` (`560 s` headroom) |
| Persistent drawdowns rarely recover within 24h; censoring concentrates in active pools; models trail climatology | `DECEMBER_7_RESEARCH_BRIEF.md` §6 (`4/4` 24h drawdowns persisted, `0` recoveries to `>=80%`; `2/20` pools generated `90.2%` of censoring; all models `BSS < 0`) & live `2026-12-08` *Daily Reckoning* |
