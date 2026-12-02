/**
 * Private longitudinal licensed archive (Cloudflare R2) + deletion workflow.
 *
 * Contract (mirrors `observatory/archive.py`):
 *   - D1 stays the operational working store; `pruneD1` continues to enforce the
 *     6h raw / 24h normalized cache.  Archival copies normalized rows out first.
 *   - Provider raw payloads are NEVER archived (they stay a 6h display cache),
 *     which minimizes the licensed surface.
 *   - Writes are write-once keyed by receipt watermark, so a re-run or a restart
 *     resumes instead of duplicating, and an object is never overwritten with a
 *     smaller projection.
 *   - Each chunk records its SHA-256 in `archive_manifest`; `verifyArchive`
 *     re-reads the object and recomputes the digest.
 *   - Every path is gated by `archiveEnabled()`; nothing runs while the gate is
 *     closed or the entitlement has expired.
 */

import { SLOT, bytesToHex, sha256Bytes, utcIso } from "./core.ts";
import {
  type LicensingEnv,
  archiveEnabled,
  authorizedRetentionHours,
  isEntitlementActive,
  licensingState,
} from "./licensing.ts";

export interface ArchiveBucket {
  put(
    key: string,
    value: string | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    objects: { key: string }[];
    truncated?: boolean;
    cursor?: string;
  }>;
}

export interface ArchiveEnv extends LicensingEnv {
  DR_ARCHIVE_PREFIX?: string;
  DR_ARCHIVE_MIN_AGE_HOURS?: string;
  DR_ARCHIVE_CHUNK_ROWS?: string;
  DR_ARCHIVE_MAX_CHUNKS_PER_TICK?: string;
}

export const CONFIRMATION_PHRASE = "DELETE-LICENSED-DATA";
export const DEFAULT_ARCHIVE_PREFIX = "archive/licensed/solana";

export interface ArchiveConfig {
  enabled: boolean;
  prefix: string;
  minAgeHours: number;
  chunkRows: number;
  maxChunks: number;
  retentionHours: number;
}

function intSetting(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const n = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new RangeError(`Invalid ${name}`);
  }
  return n;
}

export function parseArchiveConfig(env: ArchiveEnv, now: number): ArchiveConfig {
  return {
    enabled: archiveEnabled(env, now),
    prefix: (env.DR_ARCHIVE_PREFIX ?? DEFAULT_ARCHIVE_PREFIX).replace(/\/+$/, ""),
    minAgeHours: intSetting(
      env.DR_ARCHIVE_MIN_AGE_HOURS,
      1,
      0,
      24,
      "DR_ARCHIVE_MIN_AGE_HOURS",
    ),
    chunkRows: intSetting(env.DR_ARCHIVE_CHUNK_ROWS, 2000, 100, 20000, "DR_ARCHIVE_CHUNK_ROWS"),
    maxChunks: intSetting(
      env.DR_ARCHIVE_MAX_CHUNKS_PER_TICK,
      4,
      1,
      20,
      "DR_ARCHIVE_MAX_CHUNKS_PER_TICK",
    ),
    retentionHours: authorizedRetentionHours(env, now),
  };
}

export interface ArchiveRow {
  slot: number;
  pool: string;
  source: string;
  provider: string | null;
  received: number;
  request: number | null;
  schema_version: number | null;
  liquidity: number | null;
  price: number | null;
  volume_h1: number | null;
  buys_h1: number | null;
  sells_h1: number | null;
}

/** Canonical NDJSON projection: deterministic column order, one trailing newline. */
export function serializeRows(rows: readonly ArchiveRow[], archivedAt: number): string {
  const lines = rows.map((r) =>
    JSON.stringify([
      r.slot,
      r.pool,
      r.source,
      r.provider,
      r.received,
      r.request,
      r.schema_version,
      r.liquidity,
      r.price,
      r.volume_h1,
      r.buys_h1,
      r.sells_h1,
      archivedAt,
    ]),
  );
  return lines.length === 0 ? "" : lines.join("\n") + "\n";
}

/** `seq` is a persisted, monotonically increasing chunk number, so two ticks can
 *  never derive the same object key (which would silently overwrite a chunk). */
export function partitionKey(prefix: string, row: ArchiveRow, seq: number): string {
  const day = utcIso(row.slot).slice(0, 10).replace(/-/g, "/");
  return `${prefix}/${day}/${row.slot}-${seq}.ndjson`;
}

/** Composite keyset cursor. `received` alone is not unique: one request writes every
 *  row of its batch with a single timestamp, so a chunk boundary can split a tie
 *  group and a `received > watermark` scan would skip the remainder forever. */
export interface ArchiveCursor {
  received: number;
  slot: number;
  pool: string;
  source: string;
}

export const EMPTY_CURSOR: ArchiveCursor = {
  received: 0,
  slot: 0,
  pool: "",
  source: "",
};

async function watermark(db: D1Database, name: string): Promise<number> {
  const row = await db
    .prepare("SELECT value FROM archive_state WHERE name = ?1")
    .bind(name)
    .first<{ value: number }>();
  return row?.value ?? 0;
}

async function setState(
  db: D1Database,
  name: string,
  value: number,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO archive_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(name, value, now)
    .run();
}

async function textState(
  db: D1Database,
  table: "archive_cursor" | "archive_health",
  name: string,
): Promise<{ value: string; updated_at: number } | null> {
  return await db
    .prepare(`SELECT value, updated_at FROM ${table} WHERE name = ?1`)
    .bind(name)
    .first<{ value: string; updated_at: number }>();
}

async function setTextState(
  db: D1Database,
  table: "archive_cursor" | "archive_health",
  name: string,
  value: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ${table} (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(name, value, now)
    .run();
}

export async function readCursor(db: D1Database): Promise<ArchiveCursor> {
  const row = await textState(db, "archive_cursor", "observations_keyset");
  if (!row) return { ...EMPTY_CURSOR };
  try {
    const parsed = JSON.parse(row.value) as Partial<ArchiveCursor>;
    return {
      received: Number(parsed.received ?? 0),
      slot: Number(parsed.slot ?? 0),
      pool: String(parsed.pool ?? ""),
      source: String(parsed.source ?? ""),
    };
  } catch {
    return { ...EMPTY_CURSOR };
  }
}

async function writeCursor(
  db: D1Database,
  cursor: ArchiveCursor,
  now: number,
): Promise<void> {
  await setTextState(
    db,
    "archive_cursor",
    "observations_keyset",
    JSON.stringify(cursor),
    now,
  );
  await setState(db, "received_through", cursor.received, now);
}

/** Persisted monotonic chunk sequence: every object key is written once per chunk. */
async function nextChunkSequence(db: D1Database, now: number): Promise<number> {
  const current = await watermark(db, "chunk_sequence");
  const next = Math.floor(current) + 1;
  await setState(db, "chunk_sequence", next, now);
  return next;
}

export interface ArchiveHealth {
  ok: boolean;
  at: number;
  detail: string;
}

export async function readArchiveHealth(
  db: D1Database,
): Promise<ArchiveHealth | null> {
  const row = await textState(db, "archive_health", "archive");
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<ArchiveHealth>;
    return {
      ok: parsed.ok === true,
      at: Number(parsed.at ?? row.updated_at),
      detail: String(parsed.detail ?? ""),
    };
  } catch {
    return { ok: false, at: row.updated_at, detail: "unparseable_health_state" };
  }
}

export async function recordArchiveHealth(
  db: D1Database,
  ok: boolean,
  detail: string,
  now: number,
): Promise<void> {
  await setTextState(
    db,
    "archive_health",
    "archive",
    JSON.stringify({ ok, at: now, detail }),
    now,
  );
}

export interface SlotDeficit {
  slot: number;
  present: number;
  archived: number;
  missing: number;
}

/** Slots below `beforeSlot` holding more rows than the archive can prove it copied.
 *  Single source of truth for the reconciliation sweep *and* the prune guard. */
export async function archiveDeficits(
  db: D1Database,
  beforeSlot: number,
  limit = 50,
): Promise<SlotDeficit[]> {
  const res = await db
    .prepare(
      `SELECT o.slot AS slot, count(*) AS present,
              coalesce(c.row_count, 0) AS archived
       FROM observations o
       LEFT JOIN archive_slot_counts c ON c.slot = o.slot
       WHERE o.slot < ?1
       GROUP BY o.slot
       HAVING count(*) > coalesce(c.row_count, 0)
       ORDER BY o.slot LIMIT ?2`,
    )
    .bind(beforeSlot, limit)
    .all<{ slot: number; present: number; archived: number }>();
  return (res.results ?? []).map((r) => ({
    slot: Number(r.slot),
    present: Number(r.present),
    archived: Number(r.archived),
    missing: Number(r.present) - Number(r.archived),
  }));
}

export async function recordSlotCounts(
  db: D1Database,
  rows: readonly ArchiveRow[],
  now: number,
): Promise<void> {
  const perSlot = new Map<number, { count: number; last: number }>();
  for (const row of rows) {
    const entry = perSlot.get(row.slot) ?? { count: 0, last: 0 };
    entry.count += 1;
    entry.last = Math.max(entry.last, row.received);
    perSlot.set(row.slot, entry);
  }
  for (const [slot, entry] of perSlot) {
    await db
      .prepare(
        `INSERT INTO archive_slot_counts (slot, row_count, last_received, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(slot) DO UPDATE SET
           row_count = archive_slot_counts.row_count + excluded.row_count,
           last_received = max(archive_slot_counts.last_received, excluded.last_received),
           updated_at = excluded.updated_at`,
      )
      .bind(slot, entry.count, entry.last, now)
      .run();
  }
}

export const ROW_COLUMNS = `slot, pool, source, provider, received, request, schema_version,
                liquidity, price, volume_h1, buys_h1, sells_h1`;

/** Same check as :func:`archiveDeficits` but keyed on the exact `received` cutoff
 *  that :func:`pruneD1` deletes by — the two must agree or the guard is useless. */
export async function archiveDeficitsByReceived(
  db: D1Database,
  beforeReceived: number,
  limit = 50,
): Promise<SlotDeficit[]> {
  const res = await db
    .prepare(
      `SELECT o.slot AS slot, count(*) AS present,
              coalesce(c.row_count, 0) AS archived
       FROM observations o
       LEFT JOIN archive_slot_counts c ON c.slot = o.slot
       WHERE o.received < ?1
       GROUP BY o.slot
       HAVING count(*) > coalesce(c.row_count, 0)
       ORDER BY o.slot LIMIT ?2`,
    )
    .bind(beforeReceived, limit)
    .all<{ slot: number; present: number; archived: number }>();
  return (res.results ?? []).map((r) => ({
    slot: Number(r.slot),
    present: Number(r.present),
    archived: Number(r.archived),
    missing: Number(r.present) - Number(r.archived),
  }));
}

export interface PruneGuard {
  safe: boolean;
  archive_enabled: boolean;
  archive_healthy: boolean;
  unarchived_slots: number;
  unarchived_rows: number;
  reason: string;
  sample_slots: number[];
}

/**
 * Refuse to prune the operational cache unless the archive can prove it already
 * holds every row that pruning would delete.  With the archive gate closed this is
 * a no-op, preserving the pre-existing 6h/24h cache behaviour exactly.
 */
export async function pruneGuard(
  db: D1Database,
  env: ArchiveEnv,
  now: number,
  dataHours: number,
): Promise<PruneGuard> {
  const config = parseArchiveConfig(env, now);
  if (!config.enabled) {
    return {
      safe: true,
      archive_enabled: false,
      archive_healthy: true,
      unarchived_slots: 0,
      unarchived_rows: 0,
      reason: "archive_disabled",
      sample_slots: [],
    };
  }
  const health = await readArchiveHealth(db);
  const healthy = health !== null && health.ok;
  const deficits = await archiveDeficitsByReceived(
    db,
    now - dataHours * 3600,
    50,
  );
  const rows = deficits.reduce((sum, d) => sum + d.missing, 0);
  if (!healthy) {
    return {
      safe: false,
      archive_enabled: true,
      archive_healthy: false,
      unarchived_slots: deficits.length,
      unarchived_rows: rows,
      reason: health ? `archive_unhealthy:${health.detail}` : "archive_never_ran",
      sample_slots: deficits.slice(0, 5).map((d) => d.slot),
    };
  }
  if (deficits.length > 0) {
    return {
      safe: false,
      archive_enabled: true,
      archive_healthy: true,
      unarchived_slots: deficits.length,
      unarchived_rows: rows,
      reason: "archive_incomplete",
      sample_slots: deficits.slice(0, 5).map((d) => d.slot),
    };
  }
  return {
    safe: true,
    archive_enabled: true,
    archive_healthy: true,
    unarchived_slots: 0,
    unarchived_rows: 0,
    reason: "archive_complete",
    sample_slots: [],
  };
}

/** Write one immutable, digest-recorded NDJSON chunk plus its manifest row. */
async function writeChunk(
  db: D1Database,
  bucket: ArchiveBucket,
  prefix: string,
  kind: string,
  rows: readonly ArchiveRow[],
  now: number,
): Promise<{ key: string; bytes: number; digest: string }> {
  const body = serializeRows(rows, now);
  const bytes = new TextEncoder().encode(body);
  const digest = bytesToHex(await sha256Bytes(bytes));
  const seq = await nextChunkSequence(db, now);
  const key = partitionKey(prefix, rows[0], seq);
  await bucket.put(key, body, {
    httpMetadata: { contentType: "application/x-ndjson" },
  });
  const first = rows[0];
  const last = rows[rows.length - 1];
  await db
    .prepare(
      `INSERT INTO archive_manifest
         (partition, kind, first_slot, last_slot, row_count, bytes, sha256, object_key, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(partition) DO UPDATE SET
         first_slot=excluded.first_slot, last_slot=excluded.last_slot,
         row_count=excluded.row_count, bytes=excluded.bytes,
         sha256=excluded.sha256, object_key=excluded.object_key,
         updated_at=excluded.updated_at`,
    )
    .bind(key, kind, first.slot, last.slot, rows.length, bytes.length, digest, key, now)
    .run();
  return { key, bytes: bytes.length, digest };
}

export interface ArchiveTickResult {
  enabled: boolean;
  chunks: number;
  rows: number;
  bytes: number;
  watermark: number;
  reconciled_slots: number;
  ok: boolean;
  reason?: string;
}

/**
 * Copy normalized observations into the private archive bucket, ahead of pruning.
 * Returns without side effects when the gate is closed.
 *
 * Two passes per tick, both bounded by `DR_ARCHIVE_MAX_CHUNKS_PER_TICK`:
 *   1. Keyset cursor pass over `(received, slot, pool, source)`. The composite
 *      key is what makes `received`-tied batches safe at a chunk boundary.
 *   2. Reconciliation pass: any slot below the aging cut whose D1 row count still
 *      exceeds the archived count is re-archived in full. This is the only path a
 *      delayed/retried row can take, and it is recorded as its own manifest kind.
 */
export async function archiveTick(
  db: D1Database,
  bucket: ArchiveBucket | undefined,
  env: ArchiveEnv,
  now: number,
): Promise<ArchiveTickResult> {
  const config = parseArchiveConfig(env, now);
  const empty: ArchiveTickResult = {
    enabled: config.enabled,
    chunks: 0,
    rows: 0,
    bytes: 0,
    watermark: 0,
    reconciled_slots: 0,
    ok: false,
  };
  if (!config.enabled) {
    return { ...empty, ok: true, reason: "archive_disabled" };
  }
  if (!bucket) {
    return { ...empty, reason: "archive_bucket_unbound" };
  }
  if (!isEntitlementActive(env, now)) {
    return { ...empty, reason: "entitlement_expired" };
  }

  const cut = now - config.minAgeHours * 3600;
  let cursor = await readCursor(db);
  let chunks = 0;
  let rowsTotal = 0;
  let bytesTotal = 0;

  try {
    while (chunks < config.maxChunks) {
      const res = await db
        .prepare(
          `SELECT ${ROW_COLUMNS}
           FROM observations
           WHERE (received, slot, pool, source) > (?1, ?2, ?3, ?4)
             AND received <= ?5
           ORDER BY received, slot, pool, source
           LIMIT ?6`,
        )
        .bind(
          cursor.received,
          cursor.slot,
          cursor.pool,
          cursor.source,
          cut,
          config.chunkRows,
        )
        .all<ArchiveRow>();
      const rows = res.results ?? [];
      if (rows.length === 0) {
        break;
      }
      const written = await writeChunk(
        db,
        bucket,
        config.prefix,
        "observations",
        rows,
        now,
      );
      await recordSlotCounts(db, rows, now);
      const last = rows[rows.length - 1];
      cursor = {
        received: Number(last.received),
        slot: Number(last.slot),
        pool: String(last.pool),
        source: String(last.source),
      };
      await writeCursor(db, cursor, now);
      chunks += 1;
      rowsTotal += rows.length;
      bytesTotal += written.bytes;
    }

    // Reconciliation pass: bounded, only for slots old enough that no legitimate
    // writer can still append, and only when the counts disagree.
    const cutSlot = Math.floor(cut / SLOT) * SLOT;
    let reconciled = 0;
    if (chunks < config.maxChunks) {
      const deficits = await archiveDeficits(
        db,
        cutSlot,
        Math.min(10, config.maxChunks - chunks),
      );
      for (const deficit of deficits) {
        const res = await db
          .prepare(
            `SELECT ${ROW_COLUMNS} FROM observations WHERE slot = ?1
             ORDER BY received, pool, source`,
          )
          .bind(deficit.slot)
          .all<ArchiveRow>();
        const rows = res.results ?? [];
        if (rows.length === 0) continue;
        const written = await writeChunk(
          db,
          bucket,
          config.prefix,
          "slot_reconciliation",
          rows,
          now,
        );
        await db
          .prepare(
            `INSERT INTO archive_slot_counts (slot, row_count, last_received, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(slot) DO UPDATE SET
               row_count = excluded.row_count,
               last_received = max(archive_slot_counts.last_received, excluded.last_received),
               updated_at = excluded.updated_at`,
          )
          .bind(deficit.slot, rows.length, rows[rows.length - 1].received, now)
          .run();
        reconciled += 1;
        chunks += 1;
        rowsTotal += rows.length;
        bytesTotal += written.bytes;
      }
    }

    await setState(db, "last_run", now, now);
    const throughput = chunks === 0 ? 0 : rowsTotal / chunks;
    await db
      .prepare(
        `INSERT INTO archive_state (name, value, updated_at) VALUES ('rows_per_chunk', ?1, ?2)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(throughput, now)
      .run();
    await recordArchiveHealth(
      db,
      true,
      `chunks=${chunks} rows=${rowsTotal} reconciled=${reconciled}`,
      now,
    );
    return {
      enabled: true,
      chunks,
      rows: rowsTotal,
      bytes: bytesTotal,
      watermark: cursor.received,
      reconciled_slots: reconciled,
      ok: true,
    };
  } catch (err) {
    // A failed archival must never look like a successful one: the prune guard
    // reads this state and refuses to delete rows it cannot prove are archived.
    const detail = err instanceof Error ? err.message : String(err);
    await recordArchiveHealth(db, false, detail.slice(0, 300), now);
    return {
      enabled: true,
      chunks,
      rows: rowsTotal,
      bytes: bytesTotal,
      watermark: cursor.received,
      reconciled_slots: 0,
      ok: false,
      reason: `archive_failed:${detail.slice(0, 120)}`,
    };
  }
}

/** Re-read archived objects and recompute their digests (integrity verification). */
export async function verifyArchive(
  db: D1Database,
  bucket: ArchiveBucket | undefined,
  options: { limit?: number; now?: number; retentionHours?: number } = {},
): Promise<Record<string, unknown>> {
  if (!bucket) {
    return { ok: false, verified: 0, mismatches: [], reason: "bucket_unbound" };
  }
  const now = options.now ?? Date.now() / 1000;
  const retentionHours = options.retentionHours ?? 24;
  const deficits = await archiveDeficitsByReceived(
    db,
    now - retentionHours * 3600,
    50,
  );
  const unarchivedRows = deficits.reduce((sum, d) => sum + d.missing, 0);
  const rows = await db
    .prepare(
      `SELECT partition, object_key, sha256, row_count
       FROM archive_manifest ORDER BY updated_at DESC LIMIT ?1`,
    )
    .bind(options.limit ?? 50)
    .all<{
      partition: string;
      object_key: string;
      sha256: string;
      row_count: number;
    }>();
  const mismatches: Record<string, unknown>[] = [];
  let verified = 0;
  for (const row of rows.results ?? []) {
    const object = await bucket.get(row.object_key);
    if (!object) {
      mismatches.push({ partition: row.partition, reason: "missing_object" });
      continue;
    }
    const body = await object.text();
    const digest = bytesToHex(await sha256Bytes(new TextEncoder().encode(body)));
    if (digest !== row.sha256) {
      mismatches.push({
        partition: row.partition,
        reason: "digest_mismatch",
        expected: row.sha256,
        observed: digest,
      });
    } else {
      verified += 1;
    }
  }
  return {
    ok: mismatches.length === 0 && unarchivedRows === 0,
    verified,
    checked: (rows.results ?? []).length,
    mismatches,
    completeness: {
      ok: unarchivedRows === 0,
      unarchived_slots: deficits.length,
      unarchived_rows: unarchivedRows,
      sample_slots: deficits.slice(0, 5).map((d) => d.slot),
    },
    health: await readArchiveHealth(db),
  };
}

export interface StorageInventory {
  operational: Record<string, number>;
  operationalTotal: number;
  archive: { chunks: number; rows: number; bytes: number };
  watermark: number;
  retentionHours: number;
  health: ArchiveHealth | null;
  unarchived: { slots: number; rows: number; sample_slots: number[] };
  locations: Record<string, string>[];
}

const LICENSED_TABLES = [
  "observations",
  "pools",
  "raw",
  "response_meta",
  "stream",
  "checkpoints",
  "gaps",
] as const;

/** Count every licensed storage location without deleting anything. */
export async function licensedStorageInventory(
  db: D1Database,
  env: ArchiveEnv,
  now: number,
): Promise<StorageInventory> {
  const operational: Record<string, number> = {};
  for (const table of LICENSED_TABLES) {
    const row = await db
      .prepare(`SELECT count(*) AS n FROM ${table}`)
      .first<{ n: number }>();
    operational[table] = Number(row?.n ?? 0);
  }
  const manifest = await db
    .prepare(
      `SELECT count(*) AS chunks, coalesce(sum(row_count), 0) AS rows,
              coalesce(sum(bytes), 0) AS bytes FROM archive_manifest`,
    )
    .first<{ chunks: number; rows: number; bytes: number }>();
  const deficits = await archiveDeficitsByReceived(
    db,
    now - Math.min(24, authorizedRetentionHours(env, now)) * 3600,
    20,
  );
  return {
    operational,
    operationalTotal: Object.values(operational).reduce((a, b) => a + b, 0),
    archive: {
      chunks: Number(manifest?.chunks ?? 0),
      rows: Number(manifest?.rows ?? 0),
      bytes: Number(manifest?.bytes ?? 0),
    },
    watermark: (await readCursor(db)).received,
    retentionHours: authorizedRetentionHours(env, now),
    health: await readArchiveHealth(db),
    unarchived: {
      slots: deficits.length,
      rows: deficits.reduce((sum, d) => sum + d.missing, 0),
      sample_slots: deficits.slice(0, 5).map((d) => d.slot),
    },
    locations: [
      {
        location: "d1:dead-reckoning-ingest",
        contents: "normalized observations, pools, raw cache, checkpoints, gaps",
        time_travel:
          "30-day D1 Time Travel snapshots persist until the database is deleted",
      },
      {
        location: `r2:${(env.DR_ARCHIVE_PREFIX ?? DEFAULT_ARCHIVE_PREFIX).replace(/\/+$/, "")}`,
        contents: "archived normalized observation chunks + manifest",
        time_travel: "no versioning enabled; do not enable replication copies",
      },
      {
        location: "d1:dead-reckoning-forecast",
        contents: "independently sourced Solana evidence only (no licensed data)",
        time_travel: "not applicable",
      },
    ],
  };
}

export interface DeletionPlan {
  dryRun: boolean;
  confirmationRequired: string;
  licenceState: Record<string, unknown>;
  inventory: StorageInventory;
  deletedOnTermination: Record<string, number>;
  preserved: string[];
  retentionUnresolved: string[];
  backupLimitations: string[];
}

/** Dry run: exact counts and affected storage locations. */
export async function deletionPlan(
  db: D1Database,
  env: ArchiveEnv,
  now: number,
): Promise<DeletionPlan> {
  const inventory = await licensedStorageInventory(db, env, now);
  return {
    dryRun: true,
    confirmationRequired: CONFIRMATION_PHRASE,
    licenceState: licensingState(env, now),
    inventory,
    deletedOnTermination: {
      ...inventory.operational,
      archive_rows: inventory.archive.rows,
      archive_chunks: inventory.archive.chunks,
    },
    preserved: [
      "dated attributed research publications (Daily Reckoning)",
      "project-authored methodology, code and documentation",
      "independently sourced Solana chain evidence",
      "32-day operational credit/budget ledger",
    ],
    retentionUnresolved: [
      "unpublished licensed derivative exports (owner decision required)",
    ],
    backupLimitations: [
      "D1 Time Travel retains 30 days of recoverable snapshots; deleting rows does not clear them — the database must be deleted.",
      "R2 object versioning is not enabled for the licensed archive; if enabled later, delete noncurrent versions too.",
      "Cloudflare account-level logs and analytics are out of scope for row deletion.",
    ],
  };
}

/** Delete licensed rows and archived objects after an explicit confirmation. */
export async function executeDeletion(
  db: D1Database,
  bucket: ArchiveBucket | undefined,
  env: ArchiveEnv,
  confirm: string,
  now: number,
): Promise<Record<string, unknown>> {
  if (confirm !== CONFIRMATION_PHRASE) {
    throw new Error("deletion_requires_confirmation_phrase");
  }
  const prefix = (env.DR_ARCHIVE_PREFIX ?? DEFAULT_ARCHIVE_PREFIX).replace(
    /\/+$/,
    "",
  );
  const deletedObjects: string[] = [];
  if (bucket) {
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, limit: 1000, cursor });
      for (const object of page.objects ?? []) {
        await bucket.delete(object.key);
        deletedObjects.push(object.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  await db.batch([
    ...LICENSED_TABLES.map((table) => db.prepare(`DELETE FROM ${table}`)),
    db.prepare("DELETE FROM archive_manifest"),
    db.prepare("DELETE FROM archive_state"),
    db
      .prepare(
        `INSERT INTO licensing_state (name, value, updated_at) VALUES ('licensed_purged', ?1, ?2)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(utcIso(now), now),
  ]);
  return {
    deleted_at: utcIso(now),
    deleted_objects: deletedObjects.length,
    deleted_tables: [...LICENSED_TABLES],
    archive_bucket_bound: Boolean(bucket),
    note: "D1 Time Travel snapshots require deleting the database to clear.",
  };
}


