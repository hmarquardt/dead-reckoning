# Operating the private station

## First start

Use an encrypted local filesystem, macOS or Linux, and uv. From the repository root run `uv sync --locked`. To create a private configuration file **only if absent**, use `(umask 077; set -C; cat .env.example > .env)`. Edit it locally. The timer reads the file on each invocation. Keep credentials out of command arguments, shell transcripts, Git and browser code.

```sh
git config --local core.hooksPath .githooks
uv run --locked pytest -q
uv run --locked python -m observatory tick
uv run --locked python -m observatory status
```

On macOS run `uv run --locked python ops/local_agent.py install`. launchd checks once per minute and at load. One tick claims the current quarter-hour and skips completed work. Inspect it with `launchctl print "gui/$(id -u)/com.elasticbanana.dead-reckoning"`. A successful periodic job normally shows an exited process between invocations. Stop and remove its timer with `uv run --locked python ops/local_agent.py stop`. The installed local agent requires the user login session. Record any downtime when transferring to a durable host.

| Variable | Default and effect |
|---|---|
| DR_PROVIDER | auto selects a valid promotional Pro credential, then a configured Demo credential, then keyless. Explicit pro/demo requires that credential. Public mode sends no key. At promotion expiry the scheduled path stops without a successor key. |
| COINGECKO_API_KEY / COINGECKO_DEMO_API_KEY | Optional, separate host-specific headers. Configure only the key needed. |
| DR_DAILY_CREDITS / DR_MONTHLY_CREDITS | 1,200 per UTC day and 30,000 in any rolling 31 days. Zero pauses new reservations. Demo additionally clamps to 300/8,000. A shared ledger conservatively counts all providers and attempts. |
| DR_PER_MINUTE | 10 in the trailing 60 seconds, configurable 1–30. Lower to 4 for a stand-alone keyless experiment. |
| DR_RAW_HOURS | 6, bounded 0–24. Zero disables saving new raw REST/stream payloads. |
| DR_DATA_HOURS | 24 for normalized rows, cohort registry, checkpoints, audit summaries and private exports. Increase only within approved research rights. |
| DR_WS_SECONDS | 6 per channel, 0–10. Zero disables routine streams. Up to one successful sample per channel per six-hour block. Short failures have bounded, jittered retries; confirmation without data is recorded. |

Initial local setup verified FileVault and mode 600 for the project key file. The local Time Machine exclusion is set on both `.env` and `.private/`. On a new Mac apply `tmutil addexclusion .private .env` and check with `tmutil isexcluded .private .env`. Review independent backup applications separately. Exclusions only govern future backups.

## Health, credits and recovery

`status` prints UTC last observation and snapshot times, staleness after 30 minutes, enrollment and observation counts, missing/invalid counts, stream count, recent requests and conservative reservations. Logs in `.private/service.log` and `.private/errors.log` belong to the timer. Successful requests log route labels, status and request ID. Store health includes HTTP date/age when returned on newer requests. Treat receipt time as availability and check for cached responses when interpreting changes. A repeated price alone does not prove an outage.

Use these read-only SQL summaries locally. No market values or addresses are printed.

```sh
sqlite3 -header .private/station.sqlite "SELECT datetime(slot,'unixepoch') AS utc_slot,provider,source,count(*) AS rows FROM observations GROUP BY slot,provider,source ORDER BY slot;"
sqlite3 -header .private/station.sqlite "SELECT reason,count(*) AS gaps FROM gaps GROUP BY reason;"
sqlite3 -header .private/station.sqlite "SELECT provider,status,count(*) AS attempts,sum(credits) AS reserved FROM requests GROUP BY provider,status;"
```

- **Crash or duplicate runner.** Run `tick` again. Completed task IDs and observation keys survive restarts. The scheduler retries a busy lock on its next invocation. A pending request reservation can represent an attempt interrupted before a response. Keep it in the ledger.
- **429, transport or server errors.** The collector uses bounded exponential backoff with jitter, observes Retry-After and persists a 429 cooldown. If throttling persists, reduce cadence/load or lower the rate setting. Do not clear the ledger to restart. A 401 or 403 requires checking the key, host and permission for the specific endpoint.
- **Budget exhausted or quota meter unavailable.** Collection pauses. Verify the account dashboard privately, inspect the 24h and rolling totals, and wait for capacity. Hourly account checks protect headroom. Other applications can change global usage between checks.
- **Missing market data.** Partial multi-pool results create pool-specific gaps. Invalid rows are counted. An empty market window is marked explicitly. A missed scheduled range is recorded on recovery without inserting invented observations. Investigate elevated omission rates and keep subjects in the risk set until properly censored.
- **Smoke and replay.** Run `tick`, capture status, then run it again within the same slot. Completed REST requests and normalized rows should stay constant. After the next quarter-hour, inspect counts by slot and verify that at least one previously selected pool received another snapshot. An hourly meter check or independently scheduled WS sample may add ledger entries. Synthetic tests also terminate a writer inside a transaction and reopen the same database.
- **Audit.** `DR_PROVIDER=pro uv run --locked python -m observatory audit` and `DR_PROVIDER=pro uv run --locked python -m observatory controls` refresh `.private/audit-*.json`. These use the same caps, take several minutes and are manual. A quiet socket can confirm entitlement and still provide zero events during a short test. The live report distinguishes both states.
- **Export.** `uv run --locked python -m observatory export` regenerates private UTC-day Parquet partitions with DuckDB. Failed partial exports are cleaned by the next maintenance tick. Keep exports inside the managed directory. Private joins may have missing metadata after registry expiry.

## Durable handoff

On an approved existing encrypted Linux host, sync the source and run `uv sync --locked`. Stop the old timer and any manual audit. Close every writer and checkpoint SQLite with `sqlite3 .private/station.sqlite 'PRAGMA wal_checkpoint(TRUNCATE)'`. Move the private station directory and credential through a separately approved encrypted channel with restricted permissions. Keep the original stopped until the new station passes integrity and replay checks. Never start a fresh empty ledger for a running subscription during cutover.

Run the same absolute `.venv/bin/python -m observatory tick` with the repository as its working directory in a systemd oneshot service. Use a persistent timer with `OnCalendar=*-*-* *:*:00`, a dedicated user, `UMask=0077`, an encrypted local volume and automatic clock synchronization. Verify a real second window, then handle the retired copy under the deletion policy. Cloudflare would require a scheduler/storage port. No remote credentials were used for deployment.

## Retention, expiry and deletion

Ticks prune expired data on the running host, truncate the WAL and retire whole Parquet partitions conservatively from their earliest possible timestamp. Working cache expiration applies on the next maintenance pass. An offline machine must run maintenance immediately on return. Database requests retain provider, route, time, status and reserved units for 32 days so restarts or purges cannot reset budgets.

At 2027-01-01 00:00 UTC the first tick erases the mixed-source licensed working set and private audit/export copies, then begins a fresh epoch. Without a Demo key the station stays offline. If CoinGecko revokes access sooner, stop the timer and any audit, then run the following **only for an intended deletion**.

```sh
uv run --locked python -m observatory purge --confirm-delete-observations
uv run --locked python -m observatory status
```

Verify zero pools, observations, streams and checkpoints. Check the private Parquet directory, audit JSON, any separately authorized backups, filesystem snapshots and retired hosts. The budget ledger remains. For full account termination remove the local credential from its source and handle any copies and certification obligations with the operator. File deletion or SQLite compaction alone cannot certify erasure from independent backups.

Before any release run `python3 ops/scan.py --history` and inspect `git status --short --ignored`. The pre-commit hook scans staged blobs. History mode scans every reachable commit tree and the index without echoing matched secrets. Binary files require separate review before a future public submission.
