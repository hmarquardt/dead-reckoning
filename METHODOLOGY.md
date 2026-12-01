# Observational protocol v1.0

Effective 2026-12-01 UTC. The estimand is the probability of a market event within a fixed horizon for pools first observed by this station on Solana mainnet. The first analysis population is exchange pools. A future mint-level result requires coverage of alternative pools. Report denominators, entry dates, follow-up coverage, protocol version and uncertainty alongside any rate.

## Identity, clocks and entry

| Variable | Definition |
|---|---|
| Mint | Chain and case-sensitive mint account. Symbols and names can collide or change. Wrapped SOL and stablecoin quote mints have explicit identities. |
| Pool | Chain and pool address, linked to both mints and DEX. Two venues for one mint are distinct observations. Count each pool once when aggregating reserve. |
| Provider creation time | Timestamp attached to the pool by the provider. Token creation requires an independently sourced mint initialization signature and finalized block time. Until then mint birth is unknown. |
| First seen | Earliest validated station receipt for the identity during the retained study window. Registry expiry or station resets truncate this history. |
| Slot | Scheduled 15-minute UTC bucket. Actual availability for modeling begins at receipt. A snapshot received late retains its real receipt time. |
| Stream time | G2 trade and G5 rolling-stat event clocks are normalized to UTC seconds. Receipt remains separate. REST acquisition time is an upper bound on when the station could know a value. |

## Enrollment and follow-up

1. Observe the newest page at every quarter hour. Log all validated rows, including zero liquidity, no trades and unknown liquidity. No minimum volume, security score, trending rank or CoinGecko listing is required.
2. Divide UTC into four-hour blocks. Hash the block number with the frozen seed in `observatory/ingest.py` to select one of sixteen quarter hours in advance. At that slot also fetch a predetermined page from 2–10 on Pro. Record the page in the checkpoint. Pages are moving lists. Repeating an address across pages never creates a second entrant within the registry window.
3. Among previously unseen pools on each selected page, stratify first-reported USD reserve into below 1,000, 1,000 to below 10,000, at least 10,000, and missing. Within each nonempty stratum select the address with the lowest seeded SHA-256 rank for that slot. Record stratum size for **every** eligible pool. The first frame is a commissioning pilot and is analyzed separately. Do not replace missing, quiet or failed entrants with successful ones.
4. Poll every selected pool every 15 minutes in groups of up to 20. Administrative follow-up ends at 96 hours or earlier if the approved retention window ends. Publication eligibility for a complete 72-hour target requires a longer approved history than the default 24-hour working cache. Cohorts that age out are censored.

The time lottery spreads observations across the day. The extra page gives older launches a chance of entry when page one turns over quickly. The within-frame sampling fraction is 1/N for N eligible pools in a stratum. Weight within-frame summaries by N. Inference across frames must account for block selection, page selection, overlap and missing requests. Pool visibility on the upstream index is unknown, so a population-wide inverse-probability weight cannot be recovered from these data. Repeated enrollment after registry expiry is a new observation episode. For a licensed longitudinal analysis, freeze identities for the full study and exclude previously enrolled episodes.

Audit the oldest and newest creation times per frame, overlap with the preceding frame, missing pages, DEX mix and share of missing reserve. Report results separately by enrollment page and stratum. Product audits of trending pools, failed projects and old active controls do not enter the prospective risk set. Track never-indexed mints in a future independent finalized-Solana mint-creation sample. This will estimate index coverage and the share of launches that never acquire a pool.

## Operational labels

These are prospective thresholds for testing. They have not been calibrated on this pilot. Use one comparable snapshot per pool per slot, preferring the scheduled snapshot to discovery. L is pool reserve in USD, T is the reported rolling one-hour buy plus sell count, and V is rolling one-hour USD volume. Null values make the corresponding condition unknown. Never sum overlapping rolling windows. A rule requiring continuous coverage needs valid receipts at each scheduled slot with no inter-receipt gap over 20 minutes. A threshold crossing lies between the previous valid receipt and the current one. Sustained events are recognized only when the confirmation interval finishes.

| State or transition | Rule v1.0 |
|---|---|
| Emergence | First observed pool for the subject. Mint-level emergence requires an observed pool linked to the mint. |
| Growth | Over six covered hours L doubles from a positive starting value, ends at or above $1,000 and T is positive at the end. |
| Active | L at least $1,000 and T positive. Record insufficient evidence separately when neither activity nor dormancy is established. |
| Decline | L at most half of a positive six-hour starting reserve for two consecutive receipts. |
| Liquidity distress | Two consecutive slots below $1,000 or at most 20% of the trailing 24-hour positive median reserve. The relative rule requires 24 hours of covered pre-event history. |
| Trading dormancy | T=0 and V=0 at every receipt across six continuous hours. A silent socket, a delisting or an empty trades response alone cannot establish dormancy. |
| Operational collapse | L below $100 and T=0 and V=0 across 24 covered hours. This is a reversible economic label. It gives no information about fraud or developer intent. |
| Revival | Following confirmed dormancy or collapse, L at least $1,000 and T positive at every slot across one covered hour. Record the preceding episode and the time of confirmation. |
| Liquidity migration candidate | In a covered six-hour window one pool loses at least half its positive reserve, another pool for the same mint gains at least half the absolute loss, and their combined reserve remains at least 80% of its initial level. Report a co-movement until chain flows corroborate a transfer. |

Store flags independently. For a single display state, prioritize collapse, revival, dormancy, distress, decline, growth, active, emergence, then unknown. Mint-level collapse requires the collapse rule for all known eligible pools and a contemporaneous scan for alternative venues. Missing coverage or a newly discovered alternate pool yields unknown. The current collector establishes pool evidence only.

## Censoring and inference

Time origin for prospective analysis is first receipt. For age-since-creation studies, treat entry as delayed when a reliable pool creation time exists. Unknown mint birth excludes mint-age comparisons. Right-censor at study end, retention expiry or last adequately observed time before dropout. Keep outage intervals and first reappearance. For an interval-spanning transition use interval-censored estimates or provide earliest/latest sensitivity bounds. Never carry a collapse label across an unobserved interval. Report both complete-case estimates and sensitivity bounds treating censored outcomes as all-positive or all-negative. Dropout could depend on liquidity.

Use first-event Kaplan–Meier with delayed entry only for adequately timed, right-censored outcomes. Report the number at risk and uncertainty by entry stratum. Use interval-censored survival estimates for ambiguous onset and competing risks for migration versus collapse. Analyze revival as a recurrent or multi-state event. Cluster uncertainty by mint and acquisition block. Report censored counts and repeat results with distress thresholds at half and twice the primary cutoff.

## Proof of Signal v1 target contract

For each registered forecast origin t, freeze inputs at s = t minus two minutes and require a finalized pre-t commitment. Request four probabilities for each target, with H equal to 1, 6, 24 and 72 hours. The first target is first **newly confirmed distress** in (t, t+H] among pools outside distress at t. The second is **active at the horizon** on the first scheduled observation on or after t+H, with a 20-minute receipt tolerance. Target three, evaluated only among confirmed dormant pools, is **confirmed revival** in the same interval. The model sees only features received by s. Eligibility at t uses the latest valid pre-s state with a 20-minute freshness limit. A negative ever-event label requires full interval coverage. Censor unknown target states and publish the scoring coverage. New cohorts may lack enough history for a particular target.

Use a chronological, mint-grouped walk-forward evaluation. Freeze eligible subjects, feature transforms, versioned prompts, model version, seed, target definition and baselines before each round. Fit transforms only on training data. Purge training labels whose outcome windows touch a test decision and embargo 72 hours between tuning and final testing. Fix a separate calibration window. Backfilled charts and provider corrections are available only as of arrival. Settlement uses the prespecified observation policy and independently versioned corrections.

Compare models with the same as-of features and cohort against training-only stratum prevalence, persistence and a discrete-time logistic hazard baseline. Score calibrated probabilities by Brier score and log loss (clip only for the latter at 0.000001 and 0.999999). Report per horizon and target, calibration bins with sample sizes, abstention and coverage. Show paired differences with mint/block bootstrap intervals. Publish sample sizes before ranking agents. Model or provider failure is an explicit abstention. Track coverage penalties separately to prevent cherry-picking.

The forecast envelope and independent precedence check are specified in [ARCHITECTURE.md](ARCHITECTURE.md). Late or uncommitted forecasts are ineligible for the prospective leaderboard.

## Research basis

Gandal, Hamrick, Moore and Vasek study abandonment and resurrection using historical trading activity. Their exchange-listed population and longer timescale motivate separate admission and revival rules for short-lived Solana pools. Fantazzini and co-authors compare mortality definitions and forecasting horizons. A public mortality rate depends on how disappearance is defined and which assets enter the sample. Sources reviewed 2026-12-01. [Gandal et al.](https://discovery.ucl.ac.uk/id/eprint/10133233/) · [Crypto-Coins and Credit Risk](https://www.mdpi.com/1911-8074/15/7/304)
