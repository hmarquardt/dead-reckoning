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

import { bytesToHex, sha256Bytes, utcIso } from "./core.ts";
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

export function partitionKey(prefix: string, row: ArchiveRow, seq: number): string {
  const day = utcIso(row.slot).slice(0, 10).replace(/-/g, "/");
  return `${prefix}/${day}/${row.slot}-${seq}.ndjson`;
}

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

export interface ArchiveTickResult {
  enabled: boolean;
  chunks: number;
  rows: number;
  bytes: number;
  watermark: number;
  reason?: string;
}

/**
 * Copy normalized observations into the private archive bucket, ahead of pruning.
 * Returns without side effects when the gate is closed.
 */
export async function archiveTick(
  db: D1Database,
  bucket: ArchiveBucket | undefined,
  env: ArchiveEnv,
  now: number,
): Promise<ArchiveTickResult> {
  const config = parseArchiveConfig(env, now);
  if (!config.enabled) {
    return { enabled: false, chunks: 0, rows: 0, bytes: 0, watermark: 0 };
  }
  if (!bucket) {
    return {
      enabled: true,
      chunks: 0,
      rows: 0,
      bytes: 0,
      watermark: 0,
      reason: "archive_bucket_unbound",
    };
  }
  if (!isEntitlementActive(env, now)) {
    return {
      enabled: true,
      chunks: 0,
      rows: 0,
      bytes: 0,
      watermark: 0,
      reason: "entitlement_expired",
    };
  }

  const cut = now - config.minAgeHours * 3600;
  let mark = await watermark(db, "received_through");
  let chunks = 0;
  let rowsTotal = 0;
  let bytesTotal = 0;

  while (chunks < config.maxChunks) {
    const res = await db
      .prepare(
        `SELECT slot, pool, source, provider, received, request, schema_version,
                liquidity, price, volume_h1, buys_h1, sells_h1
         FROM observations
         WHERE received > ?1 AND received <= ?2
         ORDER BY received, slot, pool, source
         LIMIT ?3`,
      )
      .bind(mark, cut, config.chunkRows)
      .all<ArchiveRow>();
    const rows = res.results ?? [];
    if (rows.length === 0) {
      break;
    }
    const body = serializeRows(rows, now);
    const bytes = new TextEncoder().encode(body);
    const digest = bytesToHex(await sha256Bytes(bytes));
    const seq = chunks + 1;
    const first = rows[0];
    const last = rows[rows.length - 1];
    const key = partitionKey(config.prefix, first, seq);
    await bucket.put(key, body, {
      httpMetadata: { contentType: "application/x-ndjson" },
    });
    await db
      .prepare(
        `INSERT INTO archive_manifest
           (partition, kind, first_slot, last_slot, row_count, bytes, sha256, object_key, updated_at)
         VALUES (?1, 'observations', ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(partition) DO UPDATE SET
           first_slot=excluded.first_slot, last_slot=excluded.last_slot,
           row_count=excluded.row_count, bytes=excluded.bytes,
           sha256=excluded.sha256, object_key=excluded.object_key,
           updated_at=excluded.updated_at`,
      )
      .bind(
        key,
        first.slot,
        last.slot,
        rows.length,
        bytes.length,
        digest,
        key,
        now,
      )
      .run();
    mark = last.received;
    await setState(db, "received_through", mark, now);
    chunks += 1;
    rowsTotal += rows.length;
    bytesTotal += bytes.length;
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
  return {
    enabled: true,
    chunks,
    rows: rowsTotal,
    bytes: bytesTotal,
    watermark: mark,
  };
}

/** Re-read archived objects and recompute their digests (integrity verification). */
export async function verifyArchive(
  db: D1Database,
  bucket: ArchiveBucket | undefined,
  options: { limit?: number } = {},
): Promise<Record<string, unknown>> {
  if (!bucket) {
    return { ok: false, verified: 0, mismatches: [], reason: "bucket_unbound" };
  }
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
    ok: mismatches.length === 0,
    verified,
    checked: (rows.results ?? []).length,
    mismatches,
  };
}

export interface StorageInventory {
  operational: Record<string, number>;
  operationalTotal: number;
  archive: { chunks: number; rows: number; bytes: number };
  watermark: number;
  retentionHours: number;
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
  return {
    operational,
    operationalTotal: Object.values(operational).reduce((a, b) => a + b, 0),
    archive: {
      chunks: Number(manifest?.chunks ?? 0),
      rows: Number(manifest?.rows ?? 0),
      bytes: Number(manifest?.bytes ?? 0),
    },
    watermark: await watermark(db, "received_through"),
    retentionHours: authorizedRetentionHours(env, now),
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


