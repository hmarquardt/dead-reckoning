# Cost and capacity · 2026-12-01

The account reports 500,000 monthly credits and 500 requests/minute. The station defaults to **1,200 reserved credits per UTC day**, **30,000 in any rolling 31 days**, and **10 attempts per rolling minute**. That leaves at least 470,000 of the advertised allocation outside this station's maximum monthly budget, for forecasting, development and other authorized account use. Reservations are local spending limits. CoinGecko's delayed account meter is the billing reference. External consumers of the same account are outside the local ledger. [API pricing](https://www.coingecko.com/en/api/pricing) · [Usage meter](https://docs.coingecko.com/reference/api-usage)

## Sustainable cadence

Let P be concurrent selected pools, U distinct selected base mints and B=ceil(P/20). One normal Analyst day has 96 first-page calls, six supplemental-page calls, 96B snapshot calls, and approximately 24 hourly usage checks. Two short stream samples every six hours add eight reservations of 32 units. The daily local estimate is **382 + 96B** before retries or audits. The documented socket bill depends on responses. Every retry reserves again, including transient failures. A very fast producer can send frames already in flight at close. The fixed deadline, frame cap and one-pool subscription control that exposure. The local WS reservation is conservative and is not a vendor-side spending cap.

| Scenario | Arithmetic | Implication |
|---|---|---|
| Commissioning, P=2 | 478 reserved/day, 14,818 per 31d | Instrument checks and discovery dominate. Both pools are reobserved every 15 minutes. |
| 24h rolling study, P=48 | 670/day, 20,770 per 31d | Fits both limits with room for retries and probes. This is a capacity example. Actual filled strata determine P. |
| Extended archive, P=192 | 1,342/day, 41,602 per 31d | Exceeds current allocation. At a planned 30-minute **snapshot** cadence (48 batches/day) and unchanged discovery, 862/day or 26,722 per 31d would fit. That change requires an updated observation protocol and implementation. |
| Demo successor | Hard ceilings of 300/day and 8,000/31d, no sockets or supplemental paid pages | At P≤20, 96 discovery + 96 snapshot calls/day ≈5,952 per 31d. Actual Demo key entitlement must be tested after switching. |
| Keyless | $0, shared dynamic ceiling | Suitable for bounded experiments. Premium expiry leaves the station offline without a configured successor key. The keyless service is unsuitable for a production schedule. |

For a cost per tracked token, use distinct mints in the active risk set. At 48 pools representing 40 distinct mints, 670/40 = **16.75 reserved units per mint-day** including shared overhead. At the listed $129 monthly renewal and 500,000 included calls the accounting allocation is about $0.0043 per mint-day at full plan utilization. If these 40 mints alone justified the whole subscription, the effective cost would be $129/(40×30) ≈ **$0.108 per mint-day**. The promotional access has no additional subscription cost through its grant window. No paid subscription, overage option or hosting service was activated. [Published pricing](https://www.coingecko.com/en/api/pricing)

## Storage

The first two 20-resource discovery responses compressed to 5,750 and 6,334 bytes. Both two-pool snapshots compressed to 1,140 bytes. A private 66-row Parquet export used about 12 KiB on disk. These small samples include format overhead. At 48 tracked pools a planning load is up to 2,040 discovery rows and 4,608 snapshot rows per day. Allow 250–650 bytes per raw compressed resource (roughly 1.7–4.3 MB/day of flow), 200–500 bytes per normalized row (1.3–3.3 MB/day), plus registry, indexes, WAL, logs and file overhead. At 50–200 bytes/row a complete Parquet copy adds 0.33–1.33 MB/day. Measure with real data before sizing an archive.

Six-hour raw and 24-hour normalized retention limit the live working set. At the above load a hypothetical licensed 31-day archive would add roughly 93–236 MB of raw plus normalized data before indexes, exports and backups. SQLite may reuse freed pages without shrinking the file. Purge compacts the store.

## Hosting and sustainability

Current incremental infrastructure spend is $0 on the existing Mac. An already-operated encrypted Linux host offers continuous private acquisition at its existing operating cost. A REST-only Cloudflare port at this scale would run 96 acquisition slots/day, plus retries. D1 Free lists 100,000 rows written and five million read/day with 5 GB total storage. Account for index writes and other applications before deciding capacity. R2 Standard lists 10 GB-month free storage and separate operation allowances. Workers Paid starts at $5/month and R2 Standard excess storage lists $0.015/GB-month. These are published allowances and prices, not a verified entitlement or invoice for this account. [D1](https://developers.cloudflare.com/d1/platform/pricing/) · [R2](https://developers.cloudflare.com/r2/pricing/) · [Workers](https://developers.cloudflare.com/workers/platform/pricing/)

The promotion ends at the UTC year boundary used by the collector. No renewal is assumed. A separately configured Demo key can support a smaller panel. Long-horizon research requires archive permission or independently acquired historical observations. Budget for AI inference and Solana transaction fees separately in Phase 1 after approval. No premium or hosting purchase is needed to replay synthetic tests.
