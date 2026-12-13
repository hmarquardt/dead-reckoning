# Dead Reckoning — Hackathon Demo Video Screenplay (`SCRIPT.md`)

- **Project:** Dead Reckoning — The Solana Market Ecology Observatory (`Elastic Banana / Research`)
- **Hackathon:** CoinGecko × Superteam Long Tail Solana Hackathon (`Analytics, Data & Media with CoinGecko Data`)
- **Production URL:** `https://deadreckoning.elasticbanana.com`
- **Repository:** `https://github.com/hmarquardt/dead-reckoning`
- **Evidence Lock:** `2026-12-13T15:30:00Z` canonical cutoff ([canonical-evidence-manifest.json](canonical-evidence-manifest.json), [evidence-lock-manifest.json](evidence-lock-manifest.json))
- **Measured Runtime:** **167.93 seconds (2:47.93)** (`5,038` frames @ `30 fps`) — comfortably inside the `165–170 s` target and under the `180 s` ceiling
- **Tagline:** *Every token has a life expectancy. Every prediction has a receipt.*
- **Owner-Approved Narrator:** OpenAI `openai_realtime` · `gpt-realtime-2.1` · Voice **`marin`** · Speed `1.00` (`mix_c_plus7db`, mastered at `-14.01 LUFS` / `-1.45 dBTP` in final MP4; Dec 13 v1 Marin cut archived in `out/archive/marin-dec13-v1-2026-12-13/`; Cedar v2 & Onyx v1 archived in `out/archive/`)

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
| **Mainnet** | `MAIN-net` |
| **Merkle** | `MER-kul` |
| **SPL Memo** | `S-P-L MEM-oh` |

---

## Scene-by-Scene Narration Script (Synchronized to Actual Marin Timings)

### Scene 1 — What Happens After Launch? (`0:00.00 – 0:22.35` · speech `20.05 s`)
- **Speech Cue:** `0:01.40 – 0:21.45` (`43` words · `128.7` WPM · `WER 0.0000`)

> Dead Reckoning studies cryptocurrencies the way a field scientist studies wildlife. Thousands of Solana tokens launch every day, and price charts act like highlight reels — forgetting pools that vanish overnight. We follow selected pools without interfering, recording failures as carefully as successes.

### Scene 2 — Introducing Dead Reckoning (`0:22.35 – 0:40.90` · speech `16.95 s`)
- **Speech Cue:** `0:23.05 – 0:40.00` (`37` words · `131.0` WPM · `WER 0.0000` · cached)

> Built by Elastic Banana Research, this open-source observatory watches Solana markets every fifteen minutes with zero trading and zero wallet connections — keeping licensed CoinGecko discovery strictly separate from independent Solana checks while stating every limitation openly.

### Scene 3 — CoinGecko Market Ecology Research (`0:40.90 – 1:09.35` · speech `26.85 s`)
- **Speech Cue:** `0:41.60 – 1:08.45` (`63` words · `140.8` WPM · `WER 0.0000`)

> Using CoinGecko Analyst API and GeckoTerminal across eleven days with zero gaps, we observed over twenty-four thousand pools and followed seven hundred sixty-eight in daily cohorts, where the estimated proportion avoiding a fifty-percent liquidity loss over twenty-four hours after enrollment is nearly sixty-one percent. Zero of one hundred forty distinct non-repricing pools recovered to at least half their pre-drop liquidity within two hours.

### Scene 4 — Proof of Signal AI Competition (`1:09.35 – 1:37.30` · speech `26.35 s`)
- **Speech Cue:** `1:10.05 – 1:36.40` (`54` words · `123.0` WPM · `WER 0.0000`)

> In an isolated worker reading Solana Mainnet PumpSwap vaults directly, five leading AI models compete against conventional baselines on identical frozen evidence across one, six, twenty-four, and seventy-two hour horizons — over sixty-three thousand forecasts including twelve matured seventy-two-hour rounds. Across forty model comparisons, zero beat the retrospective empirical reference, so rankings stay withheld.

### Scene 5 — Solana Devnet Receipt Verification (`1:37.30 – 1:58.55` · speech `19.75 s`)
- **Speech Cue:** `1:38.00 – 1:57.75` (`50` words · `151.9` WPM · `WER 0.0000` · cached)

> Before each outcome window opens, forecasts are hashed into a Merkle root and committed to Solana Devnet as an SPL Memo. Four hundred seventy-four of four hundred eighty-one batches verified ahead of deadline — including this December thirteenth batch of three hundred twenty forecasts. A receipt proves timing, never accuracy.

### Scene 6 — The Daily Reckoning & Early Findings (`1:58.55 – 2:26.05` · speech `26.00 s`)
- **Speech Cue:** `1:59.25 – 2:25.25` (`55` words · `126.9` WPM · `WER 0.0000` · cached)

> Each day, The Daily Reckoning keeps dated CoinGecko aggregates separate from independent Solana checks, where three of twenty pools saw fifty-percent drawdowns and zero recovered eighty percent. Over eighty percent of missing swap windows hit two hyperactive pools and are never guessed. With AI spending under three dollars, publishing that honest negative result matters most.

### Scene 7 — Closing & Project Links (`2:26.05 – 2:47.95` · speech `19.30 s`)
- **Speech Cue:** `2:26.85 – 2:46.15` (`41` words · `127.5` WPM · `WER 0.0000` · cached)

> Seven-day and thirty-day survival remain outside our twenty-four-hour cohort retention window and are never extrapolated. Explore Dead Reckoning live at deadreckoning dot elasticbanana dot com, with open-source code on GitHub. Every token has a life expectancy. Every prediction has a receipt.

---

## Factual Verification & Qualification Table (Canonical `2026-12-13T15:30:00Z`)

| Spoken Claim | Verified Evidence & Qualification |
| --- | --- |
| 11+ days zero-gap CoinGecko telemetry; >24,000 pools; 768 monitored | `1,135/1,135` scheduled 15-minute windows (`283.5 h` span, `0` gaps), `24,057` distinct pools observed, `768` monitored pools in daily `24h` cohorts (`63` active in trailing cohort). |
| Est. nearly 61% avoiding >=50% liquidity loss over 24h after enrollment; 0/140 distinct non-repricing pools recovered to >=50% within 2h | Conditional Kaplan–Meier survival `S(24h) = 60.73%` (`95% CI 57.13%–64.12%`, `n = 750`, `261/294` drops within hour 1 of cohort enrollment); empirical `1h` non-repricing halving windows (`242` windows across `140` distinct pools; `140/140` observed at `+120m`): `0/140` recovered to at least `50%` of pre-drop liquidity within two hours (classification does not prove on-chain LP withdrawal). |
| Separate Solana worker; 5 AI models vs baselines across 1h/6h/24h/72h; >63,000 forecasts; 12 matured 72h rounds; 0/40 beat empirical reference | `dead-reckoning-forecast` holds zero CoinGecko credentials; `63,906` forecasts across `481` rounds (`12/18` matured `72h` rounds, `360` challenges; `5` distinct AI models verified in live `/proof-of-signal` DOM); `0/40` positive `BSS_c` cells against the retrospective empirical climatology reference (`evaluation_status: "withheld"`). |
| 474/481 batches verified on Solana Devnet; Dec 13 batch of 320 forecasts; proves timing, never accuracy | `474/481` verified Devnet commitments; featured round `ai-1797165000-24h` (`320` leaves, tx `3TdLRQDLEynS9M1byzq2pVDPAVYA9Mr7qCQkW59vbJaiGuv3x4my36Nmt4WhcGVDiGJWiDHe871PuxJVjmU1DzdM`, Slot `532,623,331`, finalized `2026-12-13T12:31:20Z` vs deadline `12:40:56Z`, `576 s` / `9m 36s` headroom). |
| Full E1: 3/20 drawdowns (0 recovered 80%); >80% missing swaps in 2 pools; AI spend < $3; 7d/30d unmeasured | Over `10.82` days (`259.75 h`) E1 PumpSwap tracking: `3/20` `>=50%` drawdowns (`1` brief 15m `>=50%` rebound, `0` `>=80%` recoveries; `2` distinct collapsing pools in `v3.0` vs `0` in rolling `71.75h` window); `205/253` (`81.0%`) post-Dec 5 censored swap windows in 2 hyperactive pools (unobserved outcomes never inferred); `$2.6883` actual AI spend (`$2.7056` budget ledger); `7d`/`30d` survival unmeasured (`n_risk = 0` past `24h`). |
