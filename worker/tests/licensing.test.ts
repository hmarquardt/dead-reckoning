import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  type ArchiveBucket,
  CONFIRMATION_PHRASE,
  archiveTick,
  deletionPlan,
  executeDeletion,
  licensedStorageInventory,
  parseArchiveConfig,
  pruneGuard,
  serializeRows,
  verifyArchive,
} from "../src/archive.ts";
import { type Env, runTick } from "../src/index.ts";
import {
  ATTRIBUTION,
  PUBLIC_EDITION_KEY,
  PUBLIC_EDITION_MANIFEST_KEY,
  PUBLIC_EDITIONS_PREFIX,
  RESEARCH_WRITER,
  acquireWriterLease,
  assertPrivatePrefix,
  buildAutomatedResearchDigest,
  buildEditionDocument,
  buildPublicEdition,
  collectResearchSnapshot,
  publishLicensedResearch,
  releaseWriterLease,
} from "../src/research.ts";
import {
  DEFAULT_ENTITLEMENT_EXPIRY,
  OWNER_INTERPRETATION_REFERENCE,
  authorizedRetentionHours,
  entitlementExpiry,
  horizonsResolvable,
  isEntitlementActive,
  licensingState,
  parseUtc,
} from "../src/licensing.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_1 = path.resolve(__dirname, "../migrations/0001_init.sql");
const MIGRATION_2 = path.resolve(
  __dirname,
  "../migrations/0002_licensed_archive.sql",
);
const MIGRATION_3 = path.resolve(
  __dirname,
  "../migrations/0003_archive_completeness.sql",
);

const NOW = 1_796_200_000; // 2026-12-02T20:00:00Z
const POOL = "P".repeat(32);

function makeDb() {
  const { db, adapter } = createTestD1(MIGRATION_1);
  adapter.exec(readFileSync(MIGRATION_2, "utf-8"));
  adapter.exec(readFileSync(MIGRATION_3, "utf-8"));
  return { db, adapter };
}

interface FakeBucket extends ArchiveBucket {
  readonly objects: Map<string, string>;
}

function fakeBucket(): FakeBucket {
  const objects = new Map<string, string>();
  const decoder = new TextDecoder();
  return {
    objects,
    async put(key, value) {
      objects.set(
        key,
        typeof value === "string" ? value : decoder.decode(value),
      );
    },
    async get(key) {
      const body = objects.get(key);
      return body === undefined ? null : { text: async () => body };
    },
    async delete(key) {
      objects.delete(key);
    },
    async list(options?: { prefix?: string }) {
      const prefix = options?.prefix ?? "";
      return {
        objects: [...objects.keys()]
          .filter((k) => k.startsWith(prefix))
          .sort()
          .map((key) => ({ key })),
      };
    },
  };
}

function seedObservations(
  adapter: ReturnType<typeof createTestD1>["adapter"],
  count = 6,
) {
  for (let i = 0; i < count; i++) {
    const slot = NOW - (count - i) * 900;
    adapter.exec(
      `INSERT OR REPLACE INTO observations
         (slot, pool, source, provider, received, request, schema_version,
          liquidity, price, volume_h1, buys_h1, sells_h1)
       VALUES (${slot}, '${POOL}', 'snapshot', 'pro', ${slot + 5}, ${i},
               1, ${1000 + i}, 1.5, 20.0, 2, 1);`,
    );
  }
}

function enabledEnv(overrides: Partial<Env> = {}): Env {
  return {
    DR_HISTORICAL_ARCHIVE_ENABLED: "1",
    DR_LICENSED_RESEARCH_ENABLED: "1",
    DR_LICENSED_PUBLICATION_ENABLED: "1",
    DR_ARCHIVE_MIN_AGE_HOURS: "0",
    ...overrides,
  } as Env;
}

describe("licensing determination and entitlement gates", () => {
  it("records the determination and every preserved restriction", () => {
    const state = licensingState({}, NOW) as Record<string, never>;
    const determination = state.determination as Record<string, unknown>;
    assert.equal(determination.ticket, "26850");
    assert.equal(determination.owner_interpretation, true);
    assert.equal(determination.explicit_written_approval_claimed, false);
    assert.equal(determination.reference, OWNER_INTERPRETATION_REFERENCE);

    const gates = state.gates as Record<string, boolean>;
    assert.equal(gates.raw_redistribution, false);
    assert.equal(gates.llm_training, false);
    assert.equal(gates.external_ai_transfer, false);
    assert.equal(gates.permanent_onchain_commitment_of_licensed_data, false);
    assert.equal(gates.live_ai_inference_spend, false);
    assert.equal(gates.mainnet_expenditure, false);
    // Default activation state: every licensed gate stays closed.
    assert.equal(gates.historical_archive, false);
    assert.equal(gates.licensed_research, false);
    assert.equal(gates.licensed_publication, false);
  });

  it("defaults to the end of 2026-12-31 UTC and honours an earlier boundary", () => {
    assert.equal(entitlementExpiry({}), DEFAULT_ENTITLEMENT_EXPIRY);
    assert.equal(
      new Date(DEFAULT_ENTITLEMENT_EXPIRY * 1000).toISOString(),
      "2027-01-01T00:00:00.000Z",
    );
    const env = { DR_ENTITLEMENT_EXPIRES_AT: "2026-12-20T00:00:00Z" };
    assert.equal(entitlementExpiry(env), parseUtc("2026-12-20T00:00:00Z"));
    assert.equal(isEntitlementActive(env, parseUtc("2026-12-19T23:59:59Z")), true);
    assert.equal(isEntitlementActive(env, parseUtc("2026-12-20T00:00:01Z")), false);
  });

  it("rejects naive, too-early, and malformed entitlement boundaries", () => {
    assert.throws(
      () => entitlementExpiry({ DR_ENTITLEMENT_EXPIRES_AT: "2027-02-01T00:00:00" }),
      /timezone-naive/,
    );
    assert.throws(
      () =>
        entitlementExpiry({ DR_ENTITLEMENT_EXPIRES_AT: "2026-11-01T00:00:00Z" }),
      /later than the licensing determination/,
    );
  });

  it("keeps gates closed once the entitlement lapses, even if flags are set", () => {
    const env = enabledEnv({ DR_ENTITLEMENT_EXPIRES_AT: "2026-12-10T00:00:00Z" });
    const expired = parseUtc("2026-12-11T00:00:00Z");
    const state = licensingState(env, expired) as Record<string, never>;
    const gates = state.gates as Record<string, boolean>;
    assert.equal(gates.historical_archive, false);
    assert.equal(gates.licensed_research, false);
    assert.equal(gates.licensed_publication, false);
    assert.equal(authorizedRetentionHours(env, expired), 24);
    assert.equal(horizonsResolvable(env, expired)["24h"], false);
  });

  it("activates long-horizon retention only while the archive gate is open", () => {
    const closed = licensingState({}, NOW) as Record<string, never>;
    assert.equal(closed.retention_hours_authorized, 24);
    assert.deepEqual(closed.horizons_resolvable, {
      "1h": true,
      "6h": true,
      "24h": false,
      "72h": false,
    });

    const open = licensingState(enabledEnv(), NOW) as Record<string, never>;
    assert.ok((open.retention_hours_authorized as number) >= 24 * 30);
    assert.deepEqual(open.horizons_resolvable, {
      "1h": true,
      "6h": true,
      "24h": true,
      "72h": true,
    });
  });
});


describe("private licensed archive in R2", () => {
  it("archives once, resumes from its watermark, and verifies digests", async () => {
    const { db, adapter } = makeDb();
    seedObservations(adapter, 6);
    const bucket = fakeBucket();
    const env = enabledEnv();

    const first = await archiveTick(db, bucket, env, NOW);
    assert.equal(first.enabled, true);
    assert.equal(first.chunks, 1);
    assert.equal(first.rows, 6);
    assert.ok(first.bytes > 0);
    assert.equal(bucket.objects.size, 1);

    const key = [...bucket.objects.keys()][0];
    assert.match(key, /^archive\/licensed\/solana\/\d{4}\/\d{2}\/\d{2}\//);
    const lines = bucket.objects.get(key)!.trimEnd().split("\n");
    assert.equal(lines.length, 6);
    // Deterministic projection: no provider raw payload, fixed column order.
    assert.deepEqual(JSON.parse(lines[0]).slice(0, 3), [
      NOW - 6 * 900,
      POOL,
      "snapshot",
    ]);

    // Idempotent: nothing new to archive, nothing rewritten.
    const second = await archiveTick(db, bucket, env, NOW);
    assert.equal(second.chunks, 0);
    assert.equal(bucket.objects.size, 1);

    const manifest = await db
      .prepare("SELECT count(*) AS n FROM archive_manifest")
      .first<{ n: number }>();
    assert.equal(Number(manifest?.n), 1);

    const verified = await verifyArchive(db, bucket);
    assert.equal(verified.ok, true);
    assert.equal(verified.verified, 1);

    // Tampering with the stored object is detected.
    bucket.objects.set(key, bucket.objects.get(key)!.replace("1000", "1"));
    const tampered = await verifyArchive(db, bucket);
    assert.equal(tampered.ok, false);
  });

  it("writes nothing while the archive gate is closed or unbound", async () => {
    const { db, adapter } = makeDb();
    seedObservations(adapter, 3);
    const bucket = fakeBucket();

    const closed = await archiveTick(
      db,
      bucket,
      { DR_HISTORICAL_ARCHIVE_ENABLED: "0" } as Env,
      NOW,
    );
    assert.equal(closed.enabled, false);
    assert.equal(bucket.objects.size, 0);

    const unbound = await archiveTick(db, undefined, enabledEnv(), NOW);
    assert.equal(unbound.reason, "archive_bucket_unbound");
    assert.equal(bucket.objects.size, 0);
  });

  it("never overwrites an earlier chunk when new rows arrive later", async () => {
    const { db, adapter } = makeDb();
    seedObservations(adapter, 2);
    const bucket = fakeBucket();
    const env = enabledEnv();

    await archiveTick(db, bucket, env, NOW);
    const originalKeys = [...bucket.objects.keys()];
    const originalBody = bucket.objects.get(originalKeys[0])!;

    // A later chunk uses a fresh key and leaves the first object untouched.
    adapter.exec(
      `INSERT OR REPLACE INTO observations
         (slot, pool, source, provider, received, request, schema_version,
          liquidity, price, volume_h1, buys_h1, sells_h1)
       VALUES (${NOW - 900}, '${POOL}', 'snapshot', 'pro', ${NOW - 800}, 99,
               1, 1250.0, 1.6, 21.0, 3, 1);`,
    );
    const later = await archiveTick(db, bucket, env, NOW + 60);
    assert.equal(later.chunks, 1);
    assert.equal(bucket.objects.size, 2);
    assert.equal(bucket.objects.get(originalKeys[0]), originalBody);
    assert.equal((await verifyArchive(db, bucket)).ok, true);
  });

  it("parses bounded archive configuration", () => {
    const config = parseArchiveConfig(enabledEnv(), NOW);
    assert.equal(config.enabled, true);
    assert.equal(config.minAgeHours, 0);
    assert.equal(config.chunkRows, 2000);
    assert.equal(config.retentionHours, authorizedRetentionHours(enabledEnv(), NOW));
    assert.throws(
      () =>
        parseArchiveConfig(
          enabledEnv({ DR_ARCHIVE_CHUNK_ROWS: "999999" }),
          NOW,
        ),
      /Invalid DR_ARCHIVE_CHUNK_ROWS/,
    );
  });

  it("serializes the canonical projection deterministically", () => {
    const row = {
      slot: NOW,
      pool: POOL,
      source: "snapshot",
      provider: "pro",
      received: NOW + 1,
      request: 7,
      schema_version: 1,
      liquidity: 100.5,
      price: 1.5,
      volume_h1: 20,
      buys_h1: 2,
      sells_h1: 1,
    };
    const a = serializeRows([row], NOW);
    const b = serializeRows([row], NOW);
    assert.equal(a, b);
    assert.ok(a.endsWith("\n"));
    assert.equal(JSON.parse(a.trimEnd()).length, 13);
    assert.equal(serializeRows([], NOW), "");
  });
});


describe("entitlement suspension and licensed deletion workflow", () => {
  it("suspends collection and issues no provider request after expiry", async () => {
    const { db, adapter } = makeDb();
    seedObservations(adapter, 2);
    adapter.exec(
      `INSERT OR REPLACE INTO collector_lease
         (id, owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at)
       VALUES (1, 'cloudflare-worker', 1, 0, 0, 0, 0);`,
    );
    let fetches = 0;
    const env = enabledEnv({
      DB: db,
      DR_ENTITLEMENT_EXPIRES_AT: "2026-12-02T12:00:00Z",
    } as Partial<Env>);
    const expiredNow = parseUtc("2026-12-03T00:00:00Z");

    const result = await runTick(env, {
      nowFn: () => expiredNow,
      fetchImpl: (async () => {
        fetches += 1;
        throw new Error("provider must not be called after expiry");
      }) as unknown as typeof fetch,
    });

    assert.equal(result.ran, true);
    assert.equal(result.reason, "entitlement_expired");
    assert.equal(fetches, 0);
  });

  it("reports a dry-run plan and only deletes with the confirmation phrase", async () => {
    const { db, adapter } = makeDb();
    seedObservations(adapter, 4);
    const bucket = fakeBucket();
    const env = enabledEnv({ DB: db } as Partial<Env>);
    await archiveTick(db, bucket, env, NOW);

    const inventory = await licensedStorageInventory(db, env, NOW);
    assert.ok(inventory.operationalTotal >= 4);
    assert.equal(inventory.archive.rows, 4);
    assert.ok(
      inventory.locations.some((l) => l.location.startsWith("d1:")),
    );

    const plan = await deletionPlan(db, env, NOW);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.confirmationRequired, CONFIRMATION_PHRASE);
    assert.ok(plan.deletedOnTermination.archive_rows >= 4);
    assert.ok(
      plan.backupLimitations.some((line) => line.includes("Time Travel")),
    );
    assert.ok(
      plan.preserved.some((item) => item.includes("dated attributed")),
    );

    await assert.rejects(
      () => executeDeletion(db, bucket, env, "nope", NOW),
      /deletion_requires_confirmation_phrase/,
    );
    assert.equal(bucket.objects.size, 1);

    const result = await executeDeletion(
      db,
      bucket,
      env,
      CONFIRMATION_PHRASE,
      NOW,
    );
    assert.equal(result.deleted_objects, 1);
    assert.equal(bucket.objects.size, 0);

    const observations = await db
      .prepare("SELECT count(*) AS n FROM observations")
      .first<{ n: number }>();
    assert.equal(Number(observations?.n), 0);
    const manifest = await db
      .prepare("SELECT count(*) AS n FROM archive_manifest")
      .first<{ n: number }>();
    assert.equal(Number(manifest?.n), 0);
    const marker = await db
      .prepare("SELECT value FROM licensing_state WHERE name = 'licensed_purged'")
      .first<{ value: string }>();
    assert.ok(marker?.value);
  });
});

describe("worker configuration keeps activation closed by default", () => {
  function loadConfig(): Record<string, never> {
    const raw = readFileSync(
      path.resolve(__dirname, "../wrangler.jsonc"),
      "utf-8",
    );
    return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ""));
  }

  it("activates archival, research and the narrow publication permission", () => {
    const config = loadConfig();
    const vars = config.vars as Record<string, string>;
    assert.equal(vars.DR_R2_ARCHIVE_ENABLED, "1");
    assert.equal(vars.DR_HISTORICAL_ARCHIVE_ENABLED, "1");
    assert.equal(vars.DR_LICENSED_RESEARCH_ENABLED, "1");
    // Phase 4.2: narrowly scoped public aggregate research is enabled under the
    // recorded owner interpretation of ticket #26850.
    assert.equal(vars.DR_LICENSED_PUBLICATION_ENABLED, "1");
    // Retention defaults unchanged: D1 stays the 6h/24h operational store.
    assert.equal(vars.DR_RAW_HOURS, "6");
    assert.equal(vars.DR_DATA_HOURS, "24");
    // Credit ceilings are untouched by licensing activation.
    assert.equal(vars.DR_DAILY_CREDITS, "1200");
    assert.equal(vars.DR_MONTHLY_CREDITS, "30000");
    assert.equal(vars.DR_MAX_MONITORED_POOLS, "100");
  });

  it("binds the private archive plus the public bucket, and nothing else", () => {
    const config = loadConfig();
    const buckets = (config.r2_buckets ?? []) as { binding: string; bucket_name: string }[];
    assert.deepEqual(
      buckets.map((b) => b.binding),
      ["ARCHIVE_R2", "PUBLICATION_R2"],
    );
    assert.deepEqual(
      buckets.map((b) => b.bucket_name),
      ["dead-reckoning-licensed-archive", "dead-reckoning-publication"],
    );
    const vars = (config.vars ?? {}) as Record<string, string>;
    assert.equal(vars.DR_HISTORICAL_ARCHIVE_ENABLED, "1");
    assert.equal(vars.DR_R2_ARCHIVE_ENABLED, "1");
    assert.equal(vars.DR_LICENSED_RESEARCH_ENABLED, "1");
    // Only the aggregate edition may be written to the public bucket; the raw
    // observations, AI transfer and onchain gates remain closed.
    assert.equal(vars.DR_LICENSED_PUBLICATION_ENABLED, "1");
    assert.equal(buckets.length, 2);
  });
});


describe("loss-proof archival bookkeeping (Phase 4.1)", () => {
  function insertRow(
    adapter: ReturnType<typeof createTestD1>["adapter"],
    slot: number,
    pool: string,
    received: number,
  ) {
    adapter.exec(
      `INSERT OR REPLACE INTO observations
         (slot, pool, source, provider, received, request, schema_version,
          liquidity, price, volume_h1, buys_h1, sells_h1)
       VALUES (${slot}, '${pool}', 'snapshot', 'pro', ${received}, 1,
               1, 1000.0, 1.5, 20.0, 2, 1);`,
    );
  }

  it("never skips a received-tie group split across a chunk boundary", async () => {
    const { db, adapter } = makeDb();
    const slot = NOW - 900;
    const received = NOW - 600;
    // 101 rows share one request timestamp; the chunk cap is the minimum 100, so the
    // old `received > watermark` scan would lose row 101 forever.
    for (let i = 0; i < 101; i++) {
      insertRow(adapter, slot, `${POOL.slice(0, 28)}${String(i).padStart(4, "0")}`, received);
    }
    const bucket = fakeBucket();
    const env = enabledEnv({ DR_ARCHIVE_CHUNK_ROWS: "100", DR_ARCHIVE_MAX_CHUNKS_PER_TICK: "1" });

    const first = await archiveTick(db, bucket, env, NOW);
    assert.equal(first.rows, 100);
    assert.equal(first.ok, true);
    // Pruning must be refused while one row is still unarchived. The guard is
    // evaluated at the moment those rows become eligible for deletion.
    const blocked = await pruneGuard(db, env, NOW + 86_400, 24);
    assert.equal(blocked.safe, false);
    assert.equal(blocked.unarchived_rows, 1);
    assert.equal(blocked.reason, "archive_incomplete");

    const second = await archiveTick(db, bucket, env, NOW);
    assert.equal(second.rows, 1);
    assert.equal(second.chunks, 1);
    assert.equal(bucket.objects.size, 2);

    const guard = await pruneGuard(db, env, NOW + 86_400, 24);
    assert.equal(guard.safe, true);
    assert.equal(guard.reason, "archive_complete");
  });

  it("gives every chunk a unique key so no object is ever overwritten", async () => {
    const { db, adapter } = makeDb();
    const slot = NOW - 900;
    insertRow(adapter, slot, `${POOL.slice(0, 30)}AA`, NOW - 600);
    const bucket = fakeBucket();
    const env = enabledEnv();

    await archiveTick(db, bucket, env, NOW);
    insertRow(adapter, slot, `${POOL.slice(0, 30)}AB`, NOW - 300);
    await archiveTick(db, bucket, env, NOW + 60);

    // Same day and same slot: only the monotonic chunk sequence keeps keys distinct.
    assert.equal(bucket.objects.size, 2);
    const keys = [...bucket.objects.keys()];
    assert.notEqual(keys[0], keys[1]);
    const verified = await verifyArchive(db, bucket, { now: NOW + 60, retentionHours: 24 });
    assert.equal(verified.ok, true);
    assert.equal(verified.verified, 2);
  });

  it("reconciles a delayed record that arrived behind the cursor", async () => {
    const { db, adapter } = makeDb();
    const slot = NOW - 900;
    insertRow(adapter, slot, `${POOL.slice(0, 30)}AA`, NOW - 800);
    const bucket = fakeBucket();
    const env = enabledEnv();

    await archiveTick(db, bucket, env, NOW);
    // A late write for the already-archived slot, stamped behind the cursor.
    insertRow(adapter, slot, `${POOL.slice(0, 30)}AB`, NOW - 900);
    const blocked = await pruneGuard(db, env, NOW + 86_400, 24);
    assert.equal(blocked.safe, false);
    assert.equal(blocked.unarchived_rows, 1);

    const reconciled = await archiveTick(db, bucket, env, NOW + 60);
    assert.equal(reconciled.reconciled_slots, 1);
    assert.equal(reconciled.ok, true);
    const kinds = await db
      .prepare("SELECT kind FROM archive_manifest ORDER BY updated_at, partition")
      .all<{ kind: string }>();
    assert.deepEqual(
      kinds.results.map((k) => k.kind).sort(),
      ["observations", "slot_reconciliation"],
    );
    const guard = await pruneGuard(db, env, NOW + 86_400, 24);
    assert.equal(guard.safe, true);
  });

  it("records a failed archival and refuses to prune the unarchived rows", async () => {
    const { db, adapter } = makeDb();
    insertRow(adapter, NOW - 900, POOL, NOW - 600);
    const failing: FakeBucket = {
      ...fakeBucket(),
      async put() {
        throw new Error("r2_write_rejected");
      },
    } as FakeBucket;
    const env = enabledEnv();

    const result = await archiveTick(db, failing, env, NOW);
    assert.equal(result.ok, false);
    assert.match(String(result.reason), /archive_failed/);

    const guard = await pruneGuard(db, env, NOW + 86_400, 24);
    assert.equal(guard.safe, false);
    assert.equal(guard.archive_healthy, false);

    // The operational cache is untouched: the row is still there to archive later.
    const remaining = await db
      .prepare("SELECT count(*) AS n FROM observations")
      .first<{ n: number }>();
    assert.equal(Number(remaining?.n), 1);
  });

  it("leaves the pre-existing prune behaviour untouched while the gate is closed", async () => {
    const { db, adapter } = makeDb();
    insertRow(adapter, NOW - 900, POOL, NOW - 600);
    const guard = await pruneGuard(db, {} as Env, NOW, 24);
    assert.equal(guard.safe, true);
    assert.equal(guard.archive_enabled, false);
    assert.equal(guard.reason, "archive_disabled");
  });
});

describe("autonomous licensed research preview (Phase 4.1)", () => {
  const SAFE_POOL = "TestPool".padEnd(32, "z");
  const SAFE_MINT = "TestMint".padEnd(32, "z");

  function seedPanel(
    adapter: ReturnType<typeof createTestD1>["adapter"],
    pools = 24,
    windows = 8,
  ) {
    for (let p = 0; p < pools; p++) {
      const pool = `${SAFE_POOL.slice(0, 28)}${String(p).padStart(4, "0")}`;
      const base = `${SAFE_MINT.slice(0, 28)}${String(p % 8).padStart(4, "0")}`;
      adapter.exec(
        `INSERT OR REPLACE INTO pools
           (pool, base, quote, dex, created, first_seen, stratum, frame, selected, eligible_n, pilot)
         VALUES ('${pool}', '${base}', 'quote', 'pumpswap', ${NOW - 400000},
                 ${NOW - windows * 900}, 's', 1, 1, 3, 0);`,
      );
      for (let w = 0; w < windows; w++) {
        const slot = NOW - (windows - w) * 900;
        const liquidity = p % 3 === 0 ? 500.0 : 25_000.0;
        adapter.exec(
          `INSERT OR REPLACE INTO observations
             (slot, pool, source, provider, received, request, schema_version,
              liquidity, price, volume_h1, buys_h1, sells_h1)
           VALUES (${slot}, '${pool}', 'snapshot', 'pro', ${slot + 5}, 1, 1,
                   ${liquidity}, 1.5, 20.0, ${p % 3 === 0 ? 0 : 2}, 1);`,
        );
      }
    }
  }

  it("writes nothing while the research gate is closed", async () => {
    const { db, adapter } = makeDb();
    seedPanel(adapter, 24, 8);
    const bucket = fakeBucket();
    const result = await publishLicensedResearch({
      db,
      bucket,
      env: enabledEnv({ DR_LICENSED_RESEARCH_ENABLED: "0" }),
      now: NOW,
    });
    assert.equal(result.ran, false);
    assert.equal(result.reason, "research_gate_closed");
    assert.equal(bucket.objects.size, 0);
  });

  it("publishes a private, attributed, aggregate-only preview without a laptop", async () => {
    const { db, adapter } = makeDb();
    seedPanel(adapter, 24, 16);
    const bucket = fakeBucket();
    const env = enabledEnv();
    await archiveTick(db, bucket, env, NOW);

    const result = await publishLicensedResearch({ db, bucket, env, now: NOW });
    assert.equal(result.ran, true);
    assert.match(result.key, /^preview\/research\/\d{4}\/\d{2}\/\d{2}\//);
    assert.ok(result.bytes > 0);

    const body = bucket.objects.get(result.key)!;
    const artifact = JSON.parse(body);
    assert.equal(artifact.access_scope, "private_preview");
    assert.equal(artifact.public_boundary, "blocked");
    assert.equal(artifact.licensing.raw_data_included, false);
    assert.equal(artifact.licensing.grant_reference, OWNER_INTERPRETATION_REFERENCE);
    assert.equal(artifact.attribution, ATTRIBUTION);
    assert.ok(artifact.population.total_pools >= 24);
    assert.ok(artifact.lifecycle.states.length >= 1);
    assert.ok(artifact.cohorts.length >= 1);
    assert.ok(artifact.dex_concentration.length >= 1);

    // Aggregates only: no pool/mint identifier, no raw payload.
    assert.doesNotMatch(body, /TestPool|TestMint/);
    assert.doesNotMatch(body, /raw_payload|raw_json/);

    // Long horizons stay unavailable until the archived span supports them.
    const byHorizon = Object.fromEntries(
      artifact.horizon_readiness.map((h: { horizon: string; status: string; reason: string | null }) => [h.horizon, h]),
    );
    assert.equal(byHorizon["1h"].status, "evidence_available");
    assert.equal(byHorizon["6h"].status, "insufficient_evidence");
    assert.equal(byHorizon["6h"].reason, "archived_span_too_short");
    assert.equal(byHorizon["24h"].status, "insufficient_evidence");
    assert.equal(byHorizon["24h"].reason, "archived_span_too_short");
    assert.equal(byHorizon["72h"].status, "insufficient_evidence");

    // Manifest is written after the artifact and points at it.
    const manifest = JSON.parse(bucket.objects.get("preview/research/manifest.json")!);
    assert.equal(manifest.latest_key, result.key);
    assert.equal(manifest.sha256, result.sha256);

    // Writer coordination: nothing outside preview/research is touched.
    for (const key of bucket.objects.keys()) {
      assert.ok(
        key.startsWith("preview/research/") || key.startsWith("archive/licensed/"),
        `unexpected key ${key}`,
      );
      assert.ok(!key.startsWith("publication/"));
    }
  });

  it("refuses a second concurrent research writer and protects reserved prefixes", async () => {
    const { db, adapter } = makeDb();
    seedPanel(adapter, 24, 4);
    const bucket = fakeBucket();
    const env = enabledEnv();

    assert.equal(await acquireWriterLease(db, RESEARCH_WRITER, NOW), true);
    const busy = await publishLicensedResearch({ db, bucket, env, now: NOW });
    assert.equal(busy.ran, false);
    assert.equal(busy.reason, "writer_busy");
    await releaseWriterLease(db, RESEARCH_WRITER, NOW);

    assert.throws(() => assertPrivatePrefix("publication/live-bundle.json"));
    assert.throws(() => assertPrivatePrefix("archive/licensed/solana/x.ndjson"));
    assert.doesNotThrow(() => assertPrivatePrefix("preview/research/m.json"));

    const ok = await publishLicensedResearch({ db, bucket, env, now: NOW + 1 });
    assert.equal(ok.ran, true);
  });
});


describe("public aggregate edition (Phase 4.2)", () => {
  const SAFE = "TestPool".padEnd(32, "z");

  function seed(adapter: ReturnType<typeof createTestD1>["adapter"]) {
    for (let i = 0; i < 24; i++) {
      const pool = `${SAFE.slice(0, 28)}${String(i).padStart(4, "0")}`;
      const base = `${SAFE.slice(0, 28)}${String(i % 6).padStart(4, "0")}`;
      adapter.exec(
        `INSERT OR REPLACE INTO pools (pool,base,quote,dex,created,first_seen,stratum,frame,selected,eligible_n,pilot)
         VALUES ('${pool}','${base}','q','pumpswap',${NOW - 400000},${NOW - 16 * 900},'s',1,1,3,0);`,
      );
      for (let w = 0; w < 16; w++) {
        const slot = NOW - (16 - w) * 900;
        adapter.exec(
          `INSERT OR REPLACE INTO observations (slot,pool,source,provider,received,request,schema_version,liquidity,price,volume_h1,buys_h1,sells_h1)
           VALUES (${slot},'${pool}','snapshot','pro',${slot + 5},1,1,${i % 4 === 0 ? 400 : 25000},1.5,20,${i % 4 === 0 ? 0 : 2},1);`,
        );
      }
    }
  }

  it("writes a dated, attributed, aggregate-only edition beside the independent artifact", async () => {
    const { db, adapter } = makeDb();
    seed(adapter);
    const privateBucket = fakeBucket();
    const publicBucket = fakeBucket();
    const env = enabledEnv();
    await archiveTick(db, privateBucket, env, NOW);

    const result = await publishLicensedResearch({
      db,
      bucket: privateBucket,
      publicBucket,
      env,
      now: NOW,
    });
    assert.equal(result.ran, true);
    assert.deepEqual(result.public_edition, {
      key: PUBLIC_EDITION_KEY,
      sha256: result.public_edition?.sha256,
    });

    const edition = JSON.parse(publicBucket.objects.get(PUBLIC_EDITION_KEY)!);
    assert.equal(edition.evidence_classification, "restricted_derivatives");
    assert.equal(edition.publication_authorization.grant_reference, OWNER_INTERPRETATION_REFERENCE);
    assert.equal(edition.publication_authorization.authority_source, "owner_approved_interpretation");
    assert.equal(edition.publication_authorization.explicit_written_approval_claimed, false);
    assert.equal(edition.publication_authorization.scope, "dated_attributed_aggregate_research");
    assert.equal(edition.panels.licensed_research.aggregate_only, true);
    assert.match(edition.attribution, /Coingecko/);
    assert.ok(edition.panels.licensed_research.lifecycle_distribution.stable >= 1);
    assert.ok(edition.panels.licensed_research.cohorts.length >= 1);
    assert.ok(edition.panels.licensed_research.dex_concentration.pumpswap.pools_discovered >= 24);

    // Aggregates only: nothing identifying may appear, and raw data is never written.
    const serialized = publicBucket.objects.get(PUBLIC_EDITION_KEY)!;
    assert.doesNotMatch(serialized, /TestPool/);
    assert.doesNotMatch(serialized, /raw_payload|raw_json/);

    const manifest = JSON.parse(publicBucket.objects.get(PUBLIC_EDITION_MANIFEST_KEY)!);
    assert.equal(manifest.sha256, result.public_edition?.sha256);
    assert.equal(manifest.evidence_classification, "restricted_derivatives");

    // The public bucket receives ONLY edition artifacts, never archive chunks. Each dated
    // edition is also written once as an immutable per-date document, plus an index the
    // observatory registry enumerates (this is the producer half of the contract).
    for (const key of publicBucket.objects.keys()) {
      assert.ok(
        key.startsWith("publication/licensed-") || key.startsWith("publication/editions/"),
        `unexpected public key ${key}`,
      );
    }

    const date = edition.edition_date_utc as string;
    const doc = JSON.parse(publicBucket.objects.get(`publication/editions/${date}.json`)!);
    assert.equal(doc.schema_version, "public-edition/v1.0");
    assert.equal(doc.slug, date);
    assert.equal(doc.published_at_utc, edition.generated_at_utc);
    assert.ok(Array.isArray(doc.findings));
    assert.ok(Array.isArray(doc.corrections) && doc.corrections.length >= 1);
    assert.match(String(doc.attribution), /Coingecko/);
    assert.equal(doc.provenance.generation, "automatic");
    assert.doesNotMatch(JSON.stringify(doc), /TestPool/);

    const index = JSON.parse(publicBucket.objects.get("publication/editions/index.json")!);
    assert.deepEqual(
      index.editions.map((e: { slug: string }) => e.slug),
      [date],
    );

    // Re-running must not rewrite a published per-date document or duplicate index entries.
    await publishLicensedResearch({ db, bucket: privateBucket, publicBucket, env, now: NOW + 60 });
    const index2 = JSON.parse(publicBucket.objects.get("publication/editions/index.json")!);
    assert.equal(index2.editions.filter((e: { slug: string }) => e.slug === date).length, 1);
  });

  it("writes no public edition while the publication gate is closed", async () => {
    const { db, adapter } = makeDb();
    seed(adapter);
    const privateBucket = fakeBucket();
    const publicBucket = fakeBucket();
    const env = enabledEnv({ DR_LICENSED_PUBLICATION_ENABLED: "0" });
    await archiveTick(db, privateBucket, env, NOW);
    const result = await publishLicensedResearch({
      db,
      bucket: privateBucket,
      publicBucket,
      env,
      now: NOW,
    });
    assert.equal(result.ran, true);
    assert.equal(result.public_edition ?? null, null);
    assert.equal(publicBucket.objects.size, 0);
  });

  it("revises the Dec 5 empty shell in place with verified findings and preserves prior index dates", async () => {
    const { db, adapter } = makeDb();
    seed(adapter);
    const privateBucket = fakeBucket();
    const publicBucket = fakeBucket();
    const env = enabledEnv();
    const dec5Now = parseUtc("2026-12-05T16:30:00Z");
    await archiveTick(db, privateBucket, env, dec5Now);

    // Pre-populate prior index dates + the empty-shell v1.0 Dec 5 document.
    await publicBucket.put(
      `${PUBLIC_EDITIONS_PREFIX}index.json`,
      JSON.stringify({
        schema_version: "public-edition/v1.0",
        editions: [
          { slug: "2026-12-05", generated_at_utc: "2026-12-05T00:00:49.671Z", sha256: "old" },
          { slug: "2026-12-04", generated_at_utc: "2026-12-04T15:30:00Z", sha256: "dec4" },
          { slug: "2026-12-03", generated_at_utc: "2026-12-03T14:30:00Z", sha256: "dec3" },
        ],
      }),
    );
    await publicBucket.put(
      `${PUBLIC_EDITIONS_PREFIX}2026-12-05.json`,
      JSON.stringify({
        schema_version: "public-edition/v1.0",
        slug: "2026-12-05",
        edition_date_utc: "2026-12-05",
        title: "The Daily Reckoning · 2026-12-05",
        summary: "Descriptive summary",
        published_at_utc: "2026-12-05T00:00:49.671Z",
        revision: "v1.0",
        revisions: [
          {
            version: "v1.0",
            at_utc: "2026-12-05T00:00:49.671Z",
            note: "Licensed edition built from archived aggregates by the ingest Worker.",
          },
        ],
        findings: [],
      }),
    );

    const res = await publishLicensedResearch({
      db,
      bucket: privateBucket,
      publicBucket,
      env,
      now: dec5Now,
    });
    assert.equal(res.ran, true);

    const doc = JSON.parse(publicBucket.objects.get(`${PUBLIC_EDITIONS_PREFIX}2026-12-05.json`)!);
    // Original publication timestamp preserved, revision bumped v1.0 -> v1.1 with history intact.
    assert.equal(doc.published_at_utc, "2026-12-05T00:00:49.671Z");
    assert.equal(doc.revision, "v1.1");
    assert.equal(doc.revisions.length, 2);
    assert.equal(doc.revisions[0].version, "v1.0");
    assert.equal(doc.revisions[1].version, "v1.1");
    assert.ok(doc.findings.length >= 6);
    assert.match(doc.title, /Half of the independent panel is frozen/i);

    // Prior dates in index.json are preserved (never wiped!).
    const index = JSON.parse(publicBucket.objects.get(`${PUBLIC_EDITIONS_PREFIX}index.json`)!);
    assert.deepEqual(
      index.editions.map((e: { slug: string }) => e.slug),
      ["2026-12-05", "2026-12-04", "2026-12-03"],
    );

    // Repeat run with identical findings does NOT add a spurious v1.2 revision.
    await publishLicensedResearch({
      db,
      bucket: privateBucket,
      publicBucket,
      env,
      now: dec5Now + 60,
    });
    const docAfter = JSON.parse(publicBucket.objects.get(`${PUBLIC_EDITIONS_PREFIX}2026-12-05.json`)!);
    assert.equal(docAfter.revision, "v1.1");
    assert.equal(docAfter.revisions.length, 2);
  });

  it("generates a deterministic multi-domain daily digest and explicit status-update fallback with zero LLM calls", async () => {
    const { db, adapter } = makeDb();
    seed(adapter);
    const dec6Now = parseUtc("2026-12-06T12:00:00Z");
    const snap = await collectResearchSnapshot(db, dec6Now);
    const fakeIndepBundle = {
      panels: {
        observatory: {
          independent_ecology: {
            window_hours: 72,
            observation_start_utc: "2026-12-03T12:00:00Z",
            observation_end_utc: "2026-12-06T12:00:00Z",
            pools_monitored: 20,
            pools_with_post_epoch_history: 20,
            post_epoch_snapshots: 5760,
            reserve_immobility: {
              immobile_pools: 10,
              moving_pools: 10,
              median_unchanged_run_hours: 68,
            },
            native_reserves: {
              mean_end_to_start_ratio: 1.05,
              median_end_to_start_ratio: 1.0,
              drawdowns_50pct_any: 1,
              persistent_collapses: 1,
              observed_recoveries_80pct: 0,
              zero_quote_raw_observations: 0,
            },
            transaction_coverage_24h: {
              protocol: "txcov/v1",
              binary_resolved: 260,
              resolved_negative_verified: 252,
              resolved_positive: 8,
              censored: 40,
              windows_complete: 252,
              windows_witnessed_positive: 8,
              windows_planned: 2,
              windows_partial: 3,
              windows_failed: 1,
              swap_witnesses_24h: 10,
            },
            activity_counters: {
              status: "unavailable_not_sampled",
              legacy_unmeasured_zero_rows: 6600,
              unavailable_marked_rows: 1920,
            },
            horizons: [
              { horizon_hours: 1, feature_version: "independent/v2.0", rounds: 100, challenges: 2000, resolved: 1900, verified_rounds: 95 },
              { horizon_hours: 24, feature_version: "independent/v3.0", rounds: 4, challenges: 80, resolved: 0, verified_rounds: 4 },
            ],
          },
        },
        proof_of_signal: { rounds: 104, challenges: 2080, verified_commitments: 99, resolved_positive: 8 },
        ai_competition: {
          rounds: 21,
          verified_commitments: 17,
          evaluation: { eligible_resolved: 400, censored: 200 },
        },
      },
    };

    const digest = buildAutomatedResearchDigest(snap, fakeIndepBundle, "2026-12-06", dec6Now);
    assert.equal(digest.digest_type, "research_findings");
    assert.ok(digest.findings.length >= 6);
    const ids = new Set(digest.findings.map((f) => f.id));
    assert.ok(ids.has("matched-population-liquidity"));
    assert.ok(ids.has("lifecycle-and-distress"));
    assert.ok(ids.has("independent-native-reserves"));
    assert.ok(ids.has("independent-drawdowns-recoveries"));
    assert.ok(ids.has("transaction-coverage-censoring"));
    assert.ok(ids.has("forecast-competition-progress"));
    assert.ok(ids.has("measurement-integrity"));
    for (const f of digest.findings) {
      assert.ok(f.denominator.length > 0);
      assert.ok(f.lane === "coingecko" || f.lane === "independent");
    }
    assert.match(digest.units_and_attribution.attribution, /Coingecko/);
    assert.ok(digest.limitations.length >= 3);

    // Status-update fallback: when there is no qualifying finding, never fabricate or return null.
    const emptyDb = makeDb();
    const emptySnap = await collectResearchSnapshot(emptyDb.db, dec6Now);
    const statusDigest = buildAutomatedResearchDigest(emptySnap, null, "2026-12-06", dec6Now);
    assert.equal(statusDigest.digest_type, "research_status_update");
    assert.match(statusDigest.headline, /status update/i);
    assert.ok(statusDigest.findings.length >= 1);
    const ed = buildPublicEdition(emptySnap, enabledEnv(), dec6Now, null);
    const doc = buildEditionDocument(ed);
    assert.ok((doc.findings as string[]).length >= 1);
  });

  it("distinguishes initial, intraday_refresh, and explicit correction without churning revisions on identical refreshes", async () => {
    const { db, adapter } = makeDb();
    seed(adapter);
    const privateBucket = fakeBucket();
    const publicBucket = fakeBucket();
    const env = enabledEnv();
    const dec8Now = parseUtc("2026-12-08T00:00:49Z");

    // Seed independent bundle v1 (100 rounds).
    const makeIndep = (rounds: number) =>
      JSON.stringify({
        panels: {
          observatory: {
            independent_ecology: {
              window_hours: 72,
              observation_start_utc: "2026-12-05T00:00:00Z",
              observation_end_utc: "2026-12-08T00:00:00Z",
              pools_monitored: 20,
              pools_with_post_epoch_history: 20,
              post_epoch_snapshots: 5700,
              reserve_immobility: { immobile_pools: 12, moving_pools: 8, median_unchanged_run_hours: 72 },
              native_reserves: {
                mean_end_to_start_ratio: 0.94,
                median_end_to_start_ratio: 1,
                drawdowns_50pct_any: 1,
                persistent_collapses: 1,
                observed_recoveries_80pct: 0,
                zero_quote_raw_observations: 0,
              },
              transaction_coverage_24h: {
                protocol: "txcov/v1",
                binary_resolved: 344,
                resolved_negative_verified: 328,
                resolved_positive: 16,
                censored: 20,
                windows_complete: 318,
                windows_witnessed_positive: 28,
                windows_planned: 9,
                windows_partial: 4,
                windows_failed: 1,
                swap_witnesses_24h: 333,
              },
              activity_counters: {
                status: "unavailable_not_sampled",
                legacy_unmeasured_zero_rows: 6633,
                unavailable_marked_rows: 3920 + rounds,
              },
              horizons: [{ horizon_hours: 1, feature_version: "independent/v2.0", rounds, challenges: rounds * 20, resolved: rounds * 19, verified_rounds: rounds }],
            },
          },
          proof_of_signal: { rounds, challenges: rounds * 20, verified_commitments: rounds, resolved_positive: 16 },
          ai_competition: { rounds: 47, verified_commitments: 43, evaluation: { eligible_resolved: 1168, censored: 352 } },
        },
      });
    await publicBucket.put("publication/live-bundle.json", makeIndep(199));

    // 1. Original dated publication.
    await archiveTick(db, privateBucket, env, dec8Now);
    await publishLicensedResearch({ db, bucket: privateBucket, publicBucket, env, now: dec8Now });
    const docKey = `${PUBLIC_EDITIONS_PREFIX}2026-12-08.json`;
    const initial = JSON.parse(publicBucket.objects.get(docKey)!);
    assert.equal(initial.revision, "v1.0");
    assert.equal(initial.revision_kind, "initial");
    assert.equal(initial.is_corrected, false, "global historical errata must NOT mark Dec 8 as corrected");
    assert.equal(initial.revisions.length, 1);
    assert.equal(initial.revisions[0].kind, "initial");
    assert.ok(initial.corrections.length >= 1, "global historical errata record stays preserved");
    assert.deepEqual(initial.edition_corrections, []);

    // 2. Routine hourly refresh where only non-substantive rolling operational counts tick
    //    (rounds 199 -> 200, headline/summary/lead finding unchanged): NO new revision!
    await publicBucket.put("publication/live-bundle.json", makeIndep(200));
    await publishLicensedResearch({ db, bucket: privateBucket, publicBucket, env, now: dec8Now + 3600 });
    const afterIdentical = JSON.parse(publicBucket.objects.get(docKey)!);
    assert.equal(afterIdentical.revision, "v1.0", "non-substantive counter ticks must not churn revisions");
    assert.equal(afterIdentical.revisions.length, 1);
    assert.equal(afterIdentical.published_at_utc, initial.published_at_utc);

    // 3. Substantive intraday change (additional pools drop into distressed state, changing lead finding):
    //    bumps revision as `intraday_refresh` while keeping `is_corrected: false` and preserving `published_at_utc`!
    for (let i = 0; i < 6; i++) {
      const pool = `${SAFE.slice(0, 28)}${String(i).padStart(4, "0")}`;
      adapter.exec(
        `INSERT OR REPLACE INTO observations (slot,pool,source,provider,received,request,schema_version,liquidity,price,volume_h1,buys_h1,sells_h1)
         VALUES (${NOW},'${pool}','snapshot','pro',${NOW + 10},2,1,50,1.5,0,0,0);`,
      );
    }
    await publishLicensedResearch({ db, bucket: privateBucket, publicBucket, env, now: dec8Now + 7200 });
    const refreshed = JSON.parse(publicBucket.objects.get(docKey)!);
    assert.equal(refreshed.published_at_utc, initial.published_at_utc, "original timestamp preserved");
    assert.equal(refreshed.revision, "v1.1");
    assert.equal(refreshed.revision_kind, "intraday_refresh");
    assert.equal(refreshed.is_corrected, false, "routine intraday refresh must NEVER mark edition corrected");
    assert.equal(refreshed.revisions.length, 2);
    assert.equal(refreshed.revisions[0].kind, "initial");
    assert.equal(refreshed.revisions[1].kind, "intraday_refresh");
  });
});
