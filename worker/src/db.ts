/**
 * D1 operational storage, atomic credit reservation, fencing lease,
 * transactional ingestion, retention pruning, and health reporting.
 */

import {
  EXPIRY,
  type PoolIdentity,
  type Stratum,
  VERSION,
  blockLottery,
  parsePool,
  selectStratumWinners,
  utcIso,
  zlibCompress,
} from "./core.ts";

export class BudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetError";
  }
}

export class PacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PacingError";
  }
}

export class FetchError extends Error {
  readonly status: string | number;
  constructor(status: string | number) {
    super(String(status));
    this.name = "FetchError";
    this.status = status;
  }
}

export interface Limits {
  dailyCredits: number;
  monthlyCredits: number;
  perMinute: number;
  rawHours: number;
  dataHours: number;
  stratumQuota?: number;
  maxMonitoredPools?: number;
}

export interface LeaseRow {
  id: number;
  owner: string;
  fencing_token: number;
  leased_at: number;
  expires_at: number;
  active_from_slot: number;
  updated_at: number;
}

export interface LeaseResult {
  ok: boolean;
  reason?: string;
  lease: LeaseRow | null;
}

export async function acquireLease(
  db: D1Database,
  owner: string,
  slot: number,
  now: number,
  ttlSeconds = 120,
): Promise<LeaseResult> {
  const existing = await db
    .prepare(
      "SELECT id, owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at FROM collector_lease WHERE id = 1",
    )
    .first<LeaseRow>();

  if (!existing) {
    return { ok: false, reason: "lease_uninitialized", lease: null };
  }
  if (existing.owner !== owner) {
    return { ok: false, reason: "not_authoritative", lease: existing };
  }
  if (slot < existing.active_from_slot) {
    return { ok: false, reason: "awaiting_cutover_slot", lease: existing };
  }

  const res = await db
    .prepare(
      `UPDATE collector_lease
       SET leased_at = ?1, expires_at = ?2, updated_at = ?1
       WHERE id = 1 AND owner = ?3 AND active_from_slot <= ?4 AND expires_at <= ?1`,
    )
    .bind(now, now + ttlSeconds, owner, slot)
    .run();

  if (!res.meta || res.meta.changes !== 1) {
    return { ok: false, reason: "writer_busy", lease: existing };
  }

  const updated = await db
    .prepare(
      "SELECT id, owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at FROM collector_lease WHERE id = 1",
    )
    .first<LeaseRow>();
  return { ok: true, lease: updated ?? existing };
}

export async function releaseLease(
  db: D1Database,
  owner: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "UPDATE collector_lease SET expires_at = ?1, updated_at = ?1 WHERE id = 1 AND owner = ?2",
    )
    .bind(now, owner)
    .run();
}

export async function reserveCredit(
  db: D1Database,
  route: string,
  provider: string,
  credits: number,
  now: number,
  limits: Limits,
): Promise<number> {
  if (!Number.isInteger(credits) || credits <= 0) {
    throw new RangeError("Expected a positive integer credit reservation");
  }
  const midnight = Math.floor(now / 86400) * 86400;
  const monthCutoff = now - 31 * 86400;
  const minuteCutoff = now - 60;

  const inserted = await db
    .prepare(
      `INSERT INTO requests (at, provider, route, credits, status)
       SELECT ?1, ?2, ?3, ?4, 'reserved'
       WHERE (SELECT coalesce(sum(credits), 0) FROM requests WHERE at > ?5) + ?4 <= ?6
         AND (SELECT coalesce(sum(credits), 0) FROM requests WHERE at >= ?7) + ?4 <= ?8
         AND (SELECT count(*) FROM requests WHERE at > ?9) < ?10
         AND (
           ?2 != 'demo' OR (
             (SELECT coalesce(sum(credits), 0) FROM requests WHERE provider = 'demo' AND at >= ?7) + ?4 <= 300
             AND (SELECT coalesce(sum(credits), 0) FROM requests WHERE provider = 'demo' AND at > ?5) + ?4 <= 8000
           )
         )
       RETURNING id`,
    )
    .bind(
      now,
      provider,
      route,
      credits,
      monthCutoff,
      limits.monthlyCredits,
      midnight,
      limits.dailyCredits,
      minuteCutoff,
      limits.perMinute,
    )
    .first<{ id: number }>();

  if (inserted && typeof inserted.id === "number") {
    return inserted.id;
  }

  const counters = await db
    .prepare(
      `SELECT
         coalesce(sum(credits), 0) AS used,
         coalesce(sum(CASE WHEN at >= ?1 THEN credits ELSE 0 END), 0) AS today,
         coalesce(sum(CASE WHEN at > ?2 THEN 1 ELSE 0 END), 0) AS recent,
         coalesce(sum(CASE WHEN provider = 'demo' THEN credits ELSE 0 END), 0) AS demo_month,
         coalesce(sum(CASE WHEN provider = 'demo' AND at >= ?1 THEN credits ELSE 0 END), 0) AS demo_today
       FROM requests WHERE at > ?3`,
    )
    .bind(midnight, minuteCutoff, monthCutoff)
    .first<{
      used: number;
      today: number;
      recent: number;
      demo_month: number;
      demo_today: number;
    }>();

  if (counters) {
    if (
      counters.used + credits > limits.monthlyCredits ||
      counters.today + credits > limits.dailyCredits
    ) {
      throw new BudgetError("Local allocation exhausted");
    }
    if (
      provider === "demo" &&
      (counters.demo_today + credits > 300 ||
        counters.demo_month + credits > 8000)
    ) {
      throw new BudgetError("Demo allocation exhausted");
    }
    if (counters.recent >= limits.perMinute) {
      throw new PacingError("Local minute limit");
    }
  }
  throw new BudgetError("Reservation guard rejected");
}

export async function finishRequest(
  db: D1Database,
  requestId: number,
  status: string | number,
): Promise<void> {
  await db
    .prepare("UPDATE requests SET status = ?1 WHERE id = ?2")
    .bind(String(status), requestId)
    .run();
}

export async function recordResponseMeta(
  db: D1Database,
  requestId: number,
  received: number,
  httpDate: string | null,
  cacheAge: string | null,
): Promise<void> {
  await db
    .prepare(
      "INSERT OR REPLACE INTO response_meta (request, received, http_date, cache_age) VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(requestId, received, httpDate, cacheAge)
    .run();
}

export async function recordGap(
  db: D1Database,
  slot: number,
  scope: string,
  reason: string,
  untilSlot?: number,
): Promise<void> {
  await db
    .prepare(
      "INSERT OR IGNORE INTO gaps (slot, scope, reason, until_slot) VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(slot, scope, String(reason), untilSlot ?? slot)
    .run();
}

export async function recordCreditReconciliation(
  db: D1Database,
  now: number,
  provider: string,
  vendorTotal: number | null,
  vendorKey: number | null,
  vendorRemaining: number | null,
  note: string,
): Promise<void> {
  const cutoff = now - 31 * 86400;
  const row = await db
    .prepare(
      `SELECT
         coalesce(sum(credits), 0) AS reserved_31d,
         coalesce(sum(CASE WHEN status = '200' THEN credits ELSE 0 END), 0) AS consumed_200,
         coalesce(sum(CASE WHEN status IN ('reserved', 'transport', 'expired_before_send') THEN credits ELSE 0 END), 0) AS uncertain
       FROM requests
       WHERE at > ?1 AND provider = ?2`,
    )
    .bind(cutoff, provider)
    .first<{
      reserved_31d: number;
      consumed_200: number;
      uncertain: number;
    }>();

  const reserved = row?.reserved_31d ?? 0;
  const consumed = row?.consumed_200 ?? 0;
  const uncertain = row?.uncertain ?? 0;
  const delta = vendorTotal !== null ? reserved - vendorTotal : null;

  await db
    .prepare(
      `INSERT INTO credit_reconciliation
         (at, provider, local_reserved_31d, local_consumed_200, local_uncertain,
          vendor_total_monthly, vendor_key_monthly, vendor_remaining_monthly,
          delta_reserved_vs_vendor, note)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    )
    .bind(
      now,
      provider,
      reserved,
      consumed,
      uncertain,
      vendorTotal,
      vendorKey,
      vendorRemaining,
      delta,
      note,
    )
    .run();
}

export interface IngestSummary {
  rowsOk: number;
  invalid: number;
  missing: number;
  enrolled: number;
  selected: number;
}

export async function ingestBatch(
  db: D1Database,
  slot: number,
  task: string,
  provider: string,
  requestId: number,
  received: number,
  body: Record<string, unknown>,
  expected: Set<string> | null,
  rawHours: number,
  stratumQuota = 1,
  maxMonitoredPools = 100,
): Promise<IngestSummary> {
  const rows = body.data;
  if (!Array.isArray(rows)) {
    throw new FetchError("missing_data_array");
  }

  const source = expected === null ? task : "snapshot";
  const parsed = new Map<
    string,
    {
      identity: PoolIdentity;
      stratum: Stratum;
      metrics: ReturnType<typeof parsePool>["metrics"];
    }
  >();
  let invalid = 0;

  for (const row of rows) {
    try {
      const item = parsePool(row, received);
      if (expected !== null && !expected.has(item.identity.pool)) {
        throw new RangeError("Unexpected pool in snapshot batch");
      }
      parsed.set(item.identity.pool, item);
    } catch {
      invalid += 1;
    }
  }

  if (rows.length > 0 && parsed.size === 0) {
    throw new FetchError("invalid_pool_schema");
  }

  const already = await db
    .prepare("SELECT 1 FROM checkpoints WHERE slot = ?1 AND task = ?2")
    .bind(slot, task)
    .first();
  if (already) {
    return {
      rowsOk: parsed.size,
      invalid,
      missing: 0,
      enrolled: 0,
      selected: 0,
    };
  }

  const existingPools = new Set<string>();
  if (expected === null && parsed.size > 0) {
    const keys = [...parsed.keys()];
    const placeholders = keys.map((_, i) => `?${i + 1}`).join(",");
    const res = await db
      .prepare(`SELECT pool FROM pools WHERE pool IN (${placeholders})`)
      .bind(...keys)
      .all<{ pool: string }>();
    for (const r of res.results) {
      existingPools.add(r.pool);
    }
  }

  const hasDiscovery = await db
    .prepare("SELECT 1 FROM checkpoints WHERE task = 'discovery' LIMIT 1")
    .first();
  const pilot = !hasDiscovery;
  const lottery = await blockLottery(slot);
  const sample = pilot || lottery.isLotterySlot;

  const groups = new Map<Stratum, PoolIdentity[]>();
  for (const [pool, item] of parsed.entries()) {
    if (expected === null && !existingPools.has(pool)) {
      const list = groups.get(item.stratum) ?? [];
      list.push(item.identity);
      groups.set(item.stratum, list);
    }
  }

  const stmts: D1PreparedStatement[] = [];

  if (rawHours > 0) {
    const compressed = await zlibCompress(JSON.stringify(body));
    stmts.push(
      db
        .prepare("INSERT INTO raw (request, at, body) VALUES (?1, ?2, ?3)")
        .bind(requestId, received, compressed),
    );
  }

  for (const [pool, item] of parsed.entries()) {
    const m = item.metrics;
    stmts.push(
      db
        .prepare(
          `INSERT INTO observations
             (slot, pool, source, provider, received, request, schema_version,
              liquidity, price, volume_h1, buys_h1, sells_h1)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
           ON CONFLICT DO NOTHING`,
        )
        .bind(
          slot,
          pool,
          source,
          provider,
          received,
          requestId,
          VERSION,
          m.liquidity,
          m.price,
          m.volume_h1,
          m.buys_h1,
          m.sells_h1,
        ),
    );
  }

  let enrolled = 0;
  let selectedCount = 0;
  let remainingSlots = 0;
  if (sample && groups.size > 0) {
    const activeRow = await db
      .prepare(
        "SELECT count(*) AS n FROM pools WHERE selected = 1 AND first_seen >= ?1",
      )
      .bind(slot - 96 * 3600)
      .first<{ n: number }>();
    const activeSelected = activeRow?.n ?? 0;
    remainingSlots = Math.max(0, maxMonitoredPools - activeSelected);
  }

  for (const stratum of [...groups.keys()].sort()) {
    const members = groups.get(stratum)!;
    const take = sample ? Math.min(stratumQuota, members.length, remainingSlots) : 0;
    const winners =
      take > 0 ? await selectStratumWinners(slot, members, take) : new Set<string>();
    remainingSlots -= winners.size;
    for (const identity of members) {
      const isWinner = winners.has(identity.pool) ? 1 : 0;
      enrolled += 1;
      selectedCount += isWinner;
      stmts.push(
        db
          .prepare(
            `INSERT INTO pools
               (pool, base, quote, dex, created, first_seen, stratum, frame,
                selected, eligible_n, pilot)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
          )
          .bind(
            identity.pool,
            identity.base,
            identity.quote,
            identity.dex,
            identity.created,
            received,
            stratum,
            slot,
            isWinner,
            members.length,
            pilot ? 1 : 0,
          ),
      );
    }
  }

  if (task === "discovery") {
    stmts.push(
      db
        .prepare(
          "INSERT OR REPLACE INTO health (name, at, value) VALUES ('discovery', ?1, ?2)",
        )
        .bind(received, slot),
    );
  }

  const missingPools: string[] = [];
  if (expected !== null) {
    for (const pool of expected) {
      if (!parsed.has(pool)) {
        missingPools.push(pool);
        stmts.push(
          db
            .prepare(
              "INSERT OR IGNORE INTO gaps (slot, scope, reason, until_slot) VALUES (?1, ?2, 'omitted_from_batch', ?1)",
            )
            .bind(slot, pool),
        );
      }
    }
  }

  if (invalid > 0 || rows.length === 0) {
    const reason = invalid > 0 ? "invalid_rows" : "empty_response";
    stmts.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO gaps (slot, scope, reason, until_slot) VALUES (?1, ?2, ?3, ?1)",
        )
        .bind(slot, task, reason),
    );
  }

  stmts.push(
    db
      .prepare(
        `INSERT INTO checkpoints
           (slot, task, received, provider, request, rows_ok, invalid, missing)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      )
      .bind(
        slot,
        task,
        received,
        provider,
        requestId,
        parsed.size,
        invalid,
        missingPools.length,
      ),
  );

  await db.batch(stmts);
  return {
    rowsOk: parsed.size,
    invalid,
    missing: missingPools.length,
    enrolled,
    selected: selectedCount,
  };
}

export async function pruneD1(
  db: D1Database,
  now: number,
  rawHours: number,
  dataHours: number,
): Promise<void> {
  const rawCut = now - rawHours * 3600;
  const cut = now - dataHours * 3600;
  const streamCut = Math.min(now, Math.max(cut, rawCut));
  const ledgerCut = now - 32 * 86400;

  await db.batch([
    db.prepare("DELETE FROM raw WHERE at < ?1").bind(rawCut),
    db.prepare("DELETE FROM stream WHERE received < ?1").bind(streamCut),
    db.prepare("DELETE FROM response_meta WHERE received < ?1").bind(cut),
    db.prepare("DELETE FROM observations WHERE received < ?1").bind(cut),
    db.prepare("DELETE FROM pools WHERE first_seen < ?1").bind(cut),
    db.prepare("DELETE FROM checkpoints WHERE received < ?1").bind(cut),
    db.prepare("DELETE FROM gaps WHERE slot < ?1").bind(cut),
    db.prepare("DELETE FROM requests WHERE at < ?1").bind(ledgerCut),
    db.prepare("DELETE FROM credit_reconciliation WHERE at < ?1").bind(ledgerCut),
  ]);
}

export async function expirePromotionD1(
  db: D1Database,
  now: number,
  expiry: number = EXPIRY,
): Promise<boolean> {
  if (now < expiry) {
    return false;
  }
  const closed = await db
    .prepare("SELECT 1 FROM health WHERE name = 'promotion_closed'")
    .first();
  if (closed) {
    return false;
  }
  await db.batch([
    db.prepare("DELETE FROM observations"),
    db.prepare("DELETE FROM pools"),
    db.prepare("DELETE FROM raw"),
    db.prepare("DELETE FROM response_meta"),
    db.prepare("DELETE FROM stream"),
    db.prepare("DELETE FROM checkpoints"),
    db.prepare("DELETE FROM gaps"),
    db.prepare("DELETE FROM health"),
    db
      .prepare(
        "INSERT INTO health (name, at, value) VALUES ('promotion_closed', ?1, 1)",
      )
      .bind(now),
  ]);
  return true;
}

export async function getHealthReport(
  db: D1Database,
  now: number,
  collectorId: string,
  limits: Limits,
  r2ArchiveEnabled: boolean,
): Promise<Record<string, unknown>> {
  const [
    countsRow,
    obsTimesRow,
    leaseRow,
    accountRow,
    credits31Row,
    requests24Res,
    errors24Res,
    gapsRes,
    recentSlotsRes,
    latestReconRow,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT
           (SELECT count(*) FROM pools) AS pools,
           (SELECT coalesce(sum(selected), 0) FROM pools) AS selected,
           (SELECT count(*) FROM observations) AS observations,
           (SELECT count(*) FROM checkpoints) AS checkpoints,
           (SELECT count(*) FROM gaps) AS gaps,
           (SELECT count(*) FROM stream) AS stream,
           (SELECT count(*) FROM raw) AS raw_blobs,
           (SELECT coalesce(sum(invalid), 0) FROM checkpoints) AS rejected_rows,
           (SELECT coalesce(sum(missing), 0) FROM checkpoints) AS omitted_pools`,
      )
      .first<Record<string, number>>(),
    db
      .prepare(
        `SELECT
           (SELECT max(received) FROM observations) AS last_obs,
           (SELECT max(received) FROM observations WHERE source = 'snapshot') AS last_snapshot,
           (SELECT max(slot) FROM checkpoints WHERE task = 'discovery') AS last_discovery_slot`,
      )
      .first<{
        last_obs: number | null;
        last_snapshot: number | null;
        last_discovery_slot: number | null;
      }>(),
    db
      .prepare(
        "SELECT owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at FROM collector_lease WHERE id = 1",
      )
      .first<LeaseRow>(),
    db
      .prepare(
        "SELECT at, value FROM health WHERE name = 'account_remaining'",
      )
      .first<{ at: number; value: number }>(),
    db
      .prepare(
        `SELECT
           coalesce(sum(credits), 0) AS reserved_31d,
           coalesce(sum(CASE WHEN at >= ?2 THEN credits ELSE 0 END), 0) AS reserved_today_utc,
           coalesce(sum(CASE WHEN status = '200' THEN credits ELSE 0 END), 0) AS consumed_200_31d,
           coalesce(sum(CASE WHEN status = 'data' THEN credits ELSE 0 END), 0) AS stream_reserved_31d,
           coalesce(sum(CASE WHEN status IN ('reserved', 'transport', 'expired_before_send') THEN credits ELSE 0 END), 0) AS uncertain_31d
         FROM requests WHERE at > ?1`,
      )
      .bind(now - 31 * 86400, Math.floor(now / 86400) * 86400)
      .first<Record<string, number>>(),
    db
      .prepare(
        `SELECT provider, status, count(*) AS attempts, sum(credits) AS reserved
         FROM requests WHERE at > ?1
         GROUP BY provider, status ORDER BY provider, status`,
      )
      .bind(now - 86400)
      .all(),
    db
      .prepare(
        `SELECT provider, route, status, count(*) AS attempts
         FROM requests WHERE at > ?1 AND status NOT IN ('200', 'data')
         GROUP BY provider, route, status ORDER BY attempts DESC`,
      )
      .bind(now - 86400)
      .all(),
    db
      .prepare(
        "SELECT reason, count(*) AS count FROM gaps GROUP BY reason ORDER BY count DESC",
      )
      .all(),
    db
      .prepare(
        `SELECT slot, task, provider, rows_ok, invalid, missing, received
         FROM checkpoints ORDER BY slot DESC, task ASC LIMIT 16`,
      )
      .all<{
        slot: number;
        task: string;
        provider: string;
        rows_ok: number;
        invalid: number;
        missing: number;
        received: number;
      }>(),
    db
      .prepare(
        `SELECT at, provider, local_reserved_31d, local_consumed_200, local_uncertain,
                vendor_total_monthly, vendor_key_monthly, vendor_remaining_monthly,
                delta_reserved_vs_vendor, note
         FROM credit_reconciliation ORDER BY id DESC LIMIT 1`,
      )
      .first<Record<string, unknown>>(),
  ]);

  const lastObs = obsTimesRow?.last_obs ?? null;
  const lastSnap = obsTimesRow?.last_snapshot ?? null;

  return {
    at: utcIso(now),
    event: "health",
    collector: collectorId,
    lease: leaseRow
      ? {
          owner: leaseRow.owner,
          fencing_token: leaseRow.fencing_token,
          active_from_slot: utcIso(leaseRow.active_from_slot),
          active_from_slot_epoch: leaseRow.active_from_slot,
          leased_at: utcIso(leaseRow.leased_at),
          expires_at: utcIso(leaseRow.expires_at),
        }
      : null,
    last_observation: lastObs ? utcIso(lastObs) : null,
    stale: !lastObs || now - lastObs > 1800,
    last_snapshot: lastSnap ? utcIso(lastSnap) : null,
    snapshot_stale: !lastSnap || now - lastSnap > 1800,
    last_discovery_slot: obsTimesRow?.last_discovery_slot
      ? utcIso(obsTimesRow.last_discovery_slot)
      : null,
    volumes: countsRow ?? {},
    gaps_by_reason: gapsRes.results,
    api_errors_24h: errors24Res.results,
    credits: {
      ...(credits31Row ?? {}),
      daily_cap: limits.dailyCredits,
      monthly_cap: limits.monthlyCredits,
      per_minute_cap: limits.perMinute,
      requests_24h: requests24Res.results,
      vendor_account_remaining: accountRow
        ? { at: utcIso(accountRow.at), remaining: accountRow.value }
        : null,
      latest_reconciliation: latestReconRow ?? null,
    },
    recent_checkpoints: recentSlotsRes.results.map((r) => ({
      slot: utcIso(r.slot),
      task: r.task,
      provider: r.provider,
      rows_ok: r.rows_ok,
      invalid: r.invalid,
      missing: r.missing,
      received: utcIso(r.received),
    })),
    governance: {
      raw_hours: limits.rawHours,
      data_hours: limits.dataHours,
      r2_archive_enabled: r2ArchiveEnabled,
      ws_coverage_mode: "out_of_band_sampled_only",
      stratum_quota: limits.stratumQuota ?? 1,
      max_monitored_pools: limits.maxMonitoredPools ?? 100,
    },
  };
}

const CANONICAL_QUOTES: Record<string, string> = {
  So11111111111111111111111111111111111111112: "native_wrapped_sol",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "major_stablecoin",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "major_stablecoin",
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: "major_stablecoin",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "major_stablecoin",
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: "liquid_staking_sol",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "liquid_staking_sol",
};

export async function getDiagnosticsReport(
  db: D1Database,
  now: number,
  collectorId: string,
  limits: Limits,
  r2ArchiveEnabled: boolean,
): Promise<Record<string, unknown>> {
  const [
    health,
    popRow,
    dexRes,
    stratumRes,
    quoteRes,
    latestMonitoredRes,
    completenessRow,
  ] = await Promise.all([
    getHealthReport(db, now, collectorId, limits, r2ArchiveEnabled),
    db
      .prepare(
        `SELECT
           count(*) AS total_pools,
           count(DISTINCT base) AS distinct_base_mints,
           count(DISTINCT quote) AS distinct_quote_mints,
           coalesce(sum(selected), 0) AS selected_pools,
           count(DISTINCT CASE WHEN selected = 1 THEN base END) AS selected_distinct_mints,
           coalesce(sum(CASE WHEN pilot = 1 AND selected = 1 THEN 1 ELSE 0 END), 0) AS pilot_selected,
           round(avg(CASE WHEN created IS NOT NULL THEN first_seen - created END), 1) AS avg_discovery_lag_s,
           round(max(CASE WHEN created IS NOT NULL THEN first_seen - created END), 1) AS max_discovery_lag_s
         FROM pools`,
      )
      .first<Record<string, number | null>>(),
    db
      .prepare(
        `SELECT dex, count(*) AS discovered,
                coalesce(sum(selected), 0) AS selected,
                count(DISTINCT base) AS distinct_mints,
                round(avg(CASE WHEN created IS NOT NULL THEN first_seen - created END), 1) AS avg_lag_s
         FROM pools GROUP BY dex ORDER BY discovered DESC`,
      )
      .all(),
    db
      .prepare(
        `SELECT stratum, count(*) AS discovered, coalesce(sum(selected), 0) AS selected
         FROM pools GROUP BY stratum ORDER BY stratum`,
      )
      .all(),
    db
      .prepare("SELECT quote, count(*) AS pools FROM pools GROUP BY quote")
      .all<{ quote: string; pools: number }>(),
    db
      .prepare(
        `SELECT p.stratum, o.liquidity, o.volume_h1, o.buys_h1, o.sells_h1,
                (SELECT count(DISTINCT slot) FROM observations o2 WHERE o2.pool = p.pool AND o2.source = 'snapshot') AS snapshot_slots
         FROM pools p
         LEFT JOIN observations o
           ON o.pool = p.pool
          AND o.slot = (SELECT max(slot) FROM observations o3 WHERE o3.pool = p.pool)
          AND o.source = COALESCE(
                (SELECT 'snapshot' FROM observations o4 WHERE o4.pool = p.pool AND o4.slot = o.slot AND o4.source = 'snapshot' LIMIT 1),
                o.source
              )
         WHERE p.selected = 1`,
      )
      .all<{
        stratum: string;
        liquidity: number | null;
        volume_h1: number | null;
        buys_h1: number | null;
        sells_h1: number | null;
        snapshot_slots: number;
      }>(),
    db
      .prepare(
        `SELECT
           (SELECT count(DISTINCT slot) FROM checkpoints WHERE task = 'discovery') AS discovery_slots,
           (SELECT count(*) FROM observations WHERE source = 'snapshot') AS snapshot_rows,
           (SELECT count(*) FROM gaps) AS gap_rows`,
      )
      .first<Record<string, number>>(),
  ]);

  const quoteClasses: Record<string, number> = {};
  for (const r of quoteRes.results) {
    const cls = CANONICAL_QUOTES[r.quote] ?? "exotic_non_canonical";
    quoteClasses[cls] = (quoteClasses[cls] ?? 0) + r.pools;
  }

  // Aggregate monitored panel state snapshot (zero raw addresses or individual prices exposed)
  const panelSummary = {
    monitored_total: latestMonitoredRes.results.length,
    unknown_liquidity: 0,
    below_100_usd: 0,
    below_1000_usd: 0,
    active_ge_1000_with_tx: 0,
    zero_h1_tx: 0,
    avg_snapshot_slots: 0,
  };
  let totalSnaps = 0;
  for (const r of latestMonitoredRes.results) {
    totalSnaps += r.snapshot_slots ?? 0;
    const tx =
      r.buys_h1 !== null && r.sells_h1 !== null ? r.buys_h1 + r.sells_h1 : null;
    if (r.liquidity === null) {
      panelSummary.unknown_liquidity += 1;
    } else {
      if (r.liquidity < 100) panelSummary.below_100_usd += 1;
      if (r.liquidity < 1000) panelSummary.below_1000_usd += 1;
      if (r.liquidity >= 1000 && tx !== null && tx > 0) {
        panelSummary.active_ge_1000_with_tx += 1;
      }
    }
    if (tx === 0) panelSummary.zero_h1_tx += 1;
  }
  if (latestMonitoredRes.results.length > 0) {
    panelSummary.avg_snapshot_slots =
      Math.round((totalSnaps / latestMonitoredRes.results.length) * 100) / 100;
  }

  const selectedNow = Number(popRow?.selected_pools ?? 0);
  const batchesNow = Math.max(1, Math.ceil(selectedNow / 20));
  const projectedDailyCredits = 96 + 6 + 24 + 96 * batchesNow;

  return {
    at: utcIso(now),
    event: "diagnostics",
    collector: collectorId,
    health: {
      stale: health.stale,
      snapshot_stale: health.snapshot_stale,
      last_observation: health.last_observation,
      last_snapshot: health.last_snapshot,
      lease: health.lease,
      gaps_by_reason: health.gaps_by_reason,
    },
    population: {
      ...(popRow ?? {}),
      multi_pool_mint_overhead:
        Number(popRow?.total_pools ?? 0) -
        Number(popRow?.distinct_base_mints ?? 0),
      representativeness: "unidentifiable_without_chain_native_frame",
      dex_representation: dexRes.results,
      stratum_distribution: stratumRes.results,
      quote_asset_classes: quoteClasses,
    },
    monitored_panel_aggregate: panelSummary,
    coverage: completenessRow ?? {},
    credits_and_capacity: {
      ...(health.credits as Record<string, unknown>),
      current_batches_per_slot: batchesNow,
      projected_daily_credits_current_panel: projectedDailyCredits,
      projected_31d_credits_current_panel: projectedDailyCredits * 31,
      stratum_quota: limits.stratumQuota ?? 1,
      max_monitored_pools: limits.maxMonitoredPools ?? 100,
    },
    governance: health.governance,
  };
}
