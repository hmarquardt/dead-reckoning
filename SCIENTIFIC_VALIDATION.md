# Scientific validation · 2 December 2026

**Predictive skill is unestablished.** A finalized buy contradicts one historical swap-negative label, and all 119 initial swap negatives lack a complete transaction search. The first reserve-drop label is independently corroborated. Its batch never received a timely Devnet receipt.

## Frozen evaluation population

The 14:15:48 UTC R2 publication and its private D1 publication ledger agree on SHA-256 `6a8c9cf9338dc6edaf288a449b5a0084090b47fa31302f544163e44f932f69a3`. For the following table, join on challenge ID, select resolutions recorded by epoch 1796220949, then group by target and horizon. This gives 13 settled rounds, 11 distinct pools and eight distinct base mints. Both targets were evaluated at one hour. The 6h, 24h and 72h strata each have zero production cases. Three model records per settled challenge yield 726 forecast scores. Counting them as 726 independent outcomes would triple the denominator.

| Historical label | Positive / eligible labels | Prevalence | Negative | Positive base mints |
|---|---:|---:|---:|---:|
| Quote vault below half its origin balance at a sampled observation, 1h | 6 / 121 | 4.96% | 115 | 5 |
| At least one swap, 1h | 2 / 121 | 1.65% | 119 | 2 |
| Combined administrative count | 8 / 242 | 3.31% | 234 | — |

### Matched historical losses

Entries give mean Brier / natural-log loss, lower is better. These reconstruct the old labels for diagnosis. The prevalence in the preceding table is an outcome summary and was never used as a predictor. The fixed constant is 0.5. The changing base rate uses a uniform Beta(1,1) prior and only same-target, same-horizon labels whose resolution was available **strictly before** each forecast cutoff. This retrospective benchmark was not an entrant. All three recorded heuristics and both benchmarks cover exactly the same 121 cases per column.

| Predictor | Reserve, 1h | Swaps, 1h |
|---|---:|---:|
| Fixed constant | .250000 / .693147 | .250000 / .693147 |
| Past-only base rate | .087029 / .300795 | .042154 / .166301 |
| Issued persistence | .155599 / .499819 | .038636 / .201272 |
| Issued liquidity/activity rule | .329952 / .866510 | .133687 / .425589 |
| Issued EWMA trend | .219430 / .668642 | .174934 / .535209 |

Both candidate heuristics lose to persistence on both targets and both scores. The reserve base rate beats all three. Swap persistence slightly improves historical Brier over the past-only rate and loses on log loss. An always-negative classifier would score 96.7% pooled accuracy while missing every positive. None of these results establishes genuine swap prevalence, calibration, or forward predictive skill. An independent 14:32 extract added ten negatives to each target without adding a positive. The audit calculation can be repeated with the five independent D1 table arrays named in [the archive checker](ops/audit_forecast_archive.py), using `python3 ops/audit_forecast_archive.py DIRECTORY --as-of 1796220949`. Keep full reveals private.

Repeated hourly observations share pools, mints and market conditions. v1 adjacent one-hour windows are approximately contiguous, with actual origin shifts of seconds between rounds; longer horizons, if issued hourly, overlap more strongly. Removing one entire mint at a time left rule-minus-persistence Brier differences between +.1620 and +.2014 for reserves and +.0677 and +.1195 for swaps. Removing one entire round gave +.1709 to +.1840 and +.0897 to +.1006 respectively. These are sensitivity ranges. Eight observed mint clusters and less than one day cannot support a precise market-time or two-way cluster interval. Using wrapped SOL as the base mint can also put different economic tokens into one cluster.

## Independent Mainnet event reconstruction

The [official PumpSwap IDL](https://github.com/pump-fun/pump-public-docs/blob/e244b35ba70864c029411e81ed1bbd4dee4d2926/idl/pump_amm.json) specifies the Pool account discriminator `f19a6d0411b16dbc`. After the 8-byte discriminator come bump (u8), index (u16 LE), six public keys (creator, base, quote, LP mint, base vault, quote vault) and LP supply (u64 LE at 203). Subsequent fields can extend this prefix. The direct finalized Mainnet pool account matched that discriminator and its vault address at bytes 171–202 matched the vault actually read. Its base was wrapped SOL. Its quote was a **six-decimal exotic token**. An absolute threshold of 5 or 100 units does not have comparable meaning across these mints.

Using the public Mainnet endpoint independently of the collector, we paged the quote vault's signature history in batches of 1,000 until crossing the origin context slot (10,000 signatures). We selected successful transactions touching that vault at or immediately before the relevant snapshot contexts. We matched its account index, mint and post-token balance. The independent checks returned:

| D1 finalized context | Transaction slot | Exact quote base units | Evidence |
|---:|---:|---:|---|
| 476359292 | 476359291 | 84097934015634 | [Origin vault transaction](https://explorer.solana.com/tx/2RgR6Af9i5JzdpKo9MBCHDvPb2XzsgeFq1EGLeVtuxdqSx617eyp7xupGykF2yUPcVdRofvqYoNZ9G2kTDmj6Vhb) |
| 476367673 | 476367671 | 40135981907371 | [In-window buy](https://explorer.solana.com/tx/4KG5uS8REQYmnF4C7Np5AgxkUxSKfHuJm3eBX5MaX3Aw17qPGjiLrGyLBz5GjHLiLkDn341Y35zBF6wgnkSNUdM3) |
| 476371862 | 476369978 | 1198 | [Later vault transaction](https://explorer.solana.com/tx/wGwAXuPCAPpGseq53kyPMrV3LvWrC5okKy3WxyXh9HPL3ZCCFLpfaUpzAMbMfndCBKPmdyhCuTAETfcGuKPMSQG) |

Twice 40,135,981,907,371 is strictly less than 84,097,934,015,634. The middle transaction succeeded at epoch 1796171452, inside (1796169709, 1796173309]. Its PumpSwap instruction names the pool in account zero and contains discriminator `c62e1552b4d9e870` for `buy_exact_quote_in`. Thus the paired historical activity negative is demonstrably wrong. Vault balances alone do not identify the cause of a balance change.

## Research methods and residual uncertainty

- **Identity and sampling.** `identity.py` deduplicates (slot,pool), preferring snapshots then latest receipts. Tracking a mint uses its chain address. A mint with multiple venues can supply several correlated pool outcomes. Creation dates refer to pools; token birth is generally unknown. `worker/src/db.ts` implements a deterministic within-observed-stratum selection capped by remaining capacity. The conditional lottery fraction is k/n under an exchangeable hash-rank interpretation. Page exposure, inter-poll births and upstream inclusion probabilities are unknown. Previously observed addresses can re-enter once the limited working cache expires. The independent lane recruits recently active PumpSwap pools up to a fixed cap and selects the first eligible addresses in lexical order. Some tracked pools can have zero forecast selection probability. No defensible population weights for all Solana mints follow.
- **Lifecycle.** Rolling h1 buys, sells and volume are overlapping measurements. Consecutive zero readings and liquidity hysteresis define operational states. Missing slots reset continuous counters. A state transition marks confirmation on the sampling grid. Entry at discovery selects survivors, right censoring may be informative, and gaps can hide a first passage and recovery. Recurrent transition counts weight high-transition subjects more heavily. Wilson intervals on those transitions ignore within-subject correlation. Use as descriptive counts. Separate first-observed distress from time to irreversible token failure.
- **Survival calculations.** For three subjects at risk at t=2, one event and one tied censor, a fourth entering exactly at t=2 is excluded from that risk set. Product-limit survival is 2/3, Greenwood SE is sqrt(2/27), log-log 95% limits [.054073,.945206]. At t=5 two remain at risk and one fails, giving 1/3. This hand reference agrees with the implementation. Conditional survival now withholds unsupported horizons. Unknown or impossible pool creation dates are excluded from age-since-creation analysis. Greenwood assumes independent censoring and subjects. With few risk sets, terminal zero bands and late entry warrant caution.
- **Point-in-time features.** Python filters receipt and slot before deduplication and now rejects a pool first discovered after cutoff. Live v1 wrote a single tick-start clock into many stages. Historical feature values can be reconstructed from the stored packet, but that clock cannot prove when evidence arrived. The revised independent cohort freezes exact origin reserve units, decimals, context slot and receipt in the packet. Rule thresholds in absolute units abstain outside wrapped-SOL quote pools. LP supply is clamped above the safe JS integer range and is unsuitable for a live LP-change target.
- **Scoring.** The binned Murphy identity for unrounded forecast probabilities needs the within-bin residual. For probabilities [.11,.19] and outcomes [0,1], the residual is −.0384 and raw Brier is .3341. Clipped log loss uses natural logarithms with epsilon 0.000001. The mint bootstrap draws whole clusters with replacement, then takes an observation-weighted mean. It handles repeated observations inside a mint but cannot remove common market-time shocks. Resolved-only scoring can select an easier or more active subset. `evaluation.py` now withholds full-sample skill for unequal case sets and guards matched comparisons against one-class or too-few-cluster samples. Ranking still needs target, horizon, revision, temporal support and both event-class counts; row-count thresholds alone are insufficient. No fitted model or external AI was used in this audit.
- **Outcome protocol.** v1 outcomes remain immutable. Migration 0004 exposes archived status alongside eligibility in `independent_evaluation`. All v1 activity outcomes are indeterminate for evaluation, including positives that lack a durable correctly attributed witness. All v1 reserve rows are excluded from prospective skill because of the clock and evidence limitations. v2 requires four distinct covered elapsed-time bins per hour for a sampled reserve negative, and compares exact raw integers from the same vault with the same decimals. A witnessed in-window event suffices for a positive. A missing witness always censors activity. Selection of observed positives means the resulting swap-positive-only subset cannot support a conventional binary leaderboard.

Reference and adversarial fixtures are in [the scientific tests](tests/test_phase4.py), [the Python evaluation tests](tests/test_phase2.py) and [the Worker integration tests](forecast-worker/tests/forecast_worker.test.ts).
