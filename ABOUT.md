# About Dead Reckoning — project charter

Dead Reckoning is an independent research observatory for the long tail of Solana tokens, published by
**Elastic Banana Research** and entered in the **Long Tail: a CoinGecko API Hackathon on Solana**.

Live site: <https://deadreckoning.elasticbanana.com/about>

## Why it exists

Thousands of tokens launch on Solana every day and almost none are followed afterwards. Aggregators show
price; they rarely show whether a pool still holds liquidity a day later, whether trading stopped, or
whether it ever came back. Dead Reckoning observes a bounded cohort of newly discovered pools every fifteen
minutes and publishes survival and lifecycle statistics that state their own uncertainty. In parallel it
runs a forecasting competition: statistical baselines and large language models predict the same events
from the same frozen evidence, with forecast batches scheduled for Solana Devnet commitment before their outcome window
opens (historical failed or expired attestations remain documented, and only eligible verified commitments establish
prospective blockchain accountability).

The point is not confident-sounding predictions. It is to make the measurement auditable — including the
possibility that it shows nothing useful at all.

## The hackathon

| Item | Value |
|---|---|
| Event | Long Tail: a CoinGecko API Hackathon on Solana |
| Organisers | CoinGecko API and Superteam (listing hosted on Superteam Earn) |
| Build window | 1–15 December 2026 |
| Results | 22 December 2026, as scheduled by the sponsor |
| Prize pool | $125,000+ across five tracks and 25 winners (five per track) |
| This track | Long Tail: Analytics, Data & Media with CoinGecko Data |
| Track prizes | 1st $8,988 · 2nd $7,988 · 3rd $7,238 · 4th $1,548 · 5th $1,548 (USDC + one-year API plan; USDC to 1st–3rd only) |
| API access | Complimentary Analyst plan until 31 December 2026; key may not be shared, sold or published; no resale of CoinGecko data |

Sources: [hackathon page](https://superteam.fun/earn/hackathon/long-tail) ·
[track listing](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data).

## How this extends the suggested study

The track suggests a **launchpad survival study**: how many tokens still have real liquidity after 7 and 30
days, by launchpad, as a live dashboard. Dead Reckoning adds three things that brief implies but does not
specify:

1. **Prospective resolution** — a cohort is fixed at discovery and observed forward; outcomes resolve from
   observations that did not exist when the prediction was committed.
2. **Censoring as a first-class result** — a pool that stops being observed is censored, never silently
   counted as dead or alive; every survival figure carries its censoring fraction.
3. **Forecasts with receipts** — survival statistics describe the past; the competition asks whether those
   statistics, or an AI agent, can predict the next step, and commits each forecast to Devnet before the
   window opens.

The 7/30-day question is answered only at horizons the evidence actually supports: as of 8 December 2026,
1 h, 6 h, 24 h and 72 h horizons are all active and resolving as cohorts mature (~165+ hours archived in
the CoinGecko lane and verified 1 h/6 h/24 h/72 h rounds in the independent Solana lane), while 30-day
horizons lie outside the 15-day build window and are never projected.

## Research questions

| # | Question | What would count against a positive answer |
|---|---|---|
| Q1 | How long do newly launched long-tail pools retain usable liquidity? | Bands overlapping the no-information curve, or cohorts too censored to estimate |
| Q2 | Do pools occupy distinguishable lifecycle states? | Transition matrices indistinguishable from one lumped state |
| Q3 | Is dormancy temporary or terminal, and how often does revival follow? | Revival rates whose intervals include zero |
| Q4 | When USD liquidity falls, is that a withdrawal or a repricing? | A decomposition that cannot separate price from reserve moves |
| Q5 | Do AI agents forecast better than statistical baselines on identical evidence? | Matched-case intervals straddling zero - or a cohort with no positive outcomes |
| Q6 | What is a forecast worth per unit of latency and dollars? | Cost per resolved forecast rising faster than measured skill |

## Scientific commitments

- **Point-in-time evidence.** Features use only rows received before a strict cutoff.
- **Pre-registration.** Evidence, roster and Merkle root are committed before the outcome window opens.
- **Censoring and eligibility are reported, never hidden.** Censored, ineligible, unverified and legacy-timing cohorts appear as separate populations.
- **Correlated observations are clustered** by token mint, and intervals resample clusters.
- **No retroactive editing.** Corrections are published as corrections.
- **Separated evidence lanes.** Licensed CoinGecko aggregates and independent Solana chain evidence are measured and evaluated separately, never pooled.

## Published corrections

1. **3 December 2026 - lifecycle denominator.** An earlier edition classified 138 rows for 69 pools; the denominator was corrected and the correction retained in the edition record.
2. **4 December 2026 - liquidity decomposition.** A first draft reported 43 one-hour halvings with 20 attributed to zero-reserve reporting artefacts. Corroboration showed collapses persist rather than clear, and the count was wrong: the corrected decomposition is **47 halvings - 14 repricing, 4 exact zero, 28 near-zero, 1 moderate**. The superseded interpretation was withdrawn before publication.
3. **Attestation scheduler.** Four scheduled AI rounds expired unattested because one commitment per tick was consumed by the conventional lane; the scheduler now claims by earliest deadline and attests both lanes in one tick. The expired rounds remain expired in the record.

## Roles and independence

| Role | Party |
|---|---|
| Organiser & platform | Superteam |
| Sponsor & data provider | CoinGecko API |
| Blockchain | Solana |
| On-chain DEX data surface | GeckoTerminal |
| RPC infrastructure | Helius |
| Hosting & edge | Cloudflare |
| Model routing | OpenRouter |
| Publisher and operator | Elastic Banana |

Superteam, CoinGecko, Solana, GeckoTerminal, Helius, Cloudflare, OpenRouter and the AI model providers have
**not endorsed this project and do not sponsor it**. Names are used descriptively; no third-party logo is
reproduced; no partnership or official status is claimed.
