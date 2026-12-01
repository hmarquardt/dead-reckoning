import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { WorkerAPI } from "../src/api.ts";
import {
  EXPIRY,
  NET,
  SLOT,
  batchTaskKey,
  blockLottery,
  parsePool,
  rankHex,
  selectStratumWinner,
  slotFor,
} from "../src/core.ts";
import {
  BudgetError,
  FetchError,
  PacingError,
  acquireLease,
  expirePromotionD1,
  ingestBatch,
  pruneD1,
  reserveCredit,
} from "../src/db.ts";
import { type Env, handleFetch, parseLimits, runTick } from "../src/index.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = path.resolve(__dirname, "../migrations/0001_init.sql");
const FIXTURES_PATH = path.resolve(__dirname, "../../tests/parity_fixtures.json");

const A = "A".repeat(32);
const B = "B".repeat(32);
const C = "C".repeat(32);
const NOW = 1796157000; // 2026-12-01T20:30:00Z (within promotional grant window)
const SLOT_NOW = slotFor(NOW);

function makePool(address = A, liquidity: unknown = "100", volume: unknown = null) {
  return {
    id: "solana_" + address,
    type: "pool",
    attributes: {
      address,
      pool_created_at: "2026-01-01T00:00:00Z",
      reserve_in_usd: liquidity,
      transactions: { h1: { buys: 0, sells: 1 } },
      volume_usd: { h1: volume },
    },
    relationships: {
      base_token: { data: { id: "solana_" + B } },
      quote_token: { data: { id: "solana_" + C } },
      dex: { data: { id: "dex" } },
    },
  };
}

function seedLease(
  adapter: ReturnType<typeof createTestD1>["adapter"],
  owner = "cloudflare-worker",
  activeFromSlot = 0,
  fencingToken = 1,
  expiresAt = 0,
) {
  adapter.exec(
    `INSERT OR REPLACE INTO collector_lease
       (id, owner, fencing_token, leased_at, expires_at, active_from_slot, updated_at)
     VALUES (1, '${owner}', ${fencingToken}, 0, ${expiresAt}, ${activeFromSlot}, 0);`,
  );
}

describe("Cross-language parity with Python reference", () => {
  const fixture = JSON.parse(readFileSync(FIXTURES_PATH, "utf-8"));

  it("matches rank() SHA-256 hex vectors exactly", async () => {
    for (const [input, expectedHex] of Object.entries<string>(
      fixture.rank_vectors,
    )) {
      assert.equal(await rankHex(input), expectedHex, `rank mismatch for ${input}`);
    }
  });

  it("matches 4-hour block lottery offsets and supplemental pages", async () => {
    for (const item of fixture.lotteries) {
      const res = await blockLottery(item.lottery_slot);
      assert.equal(res.block, item.block);
      assert.equal(res.offset, item.offset);
      assert.equal(res.lotteryOffset, item.offset);
      assert.equal(res.isLotterySlot, true);
      assert.equal(res.supplementalPage, item.supplemental_page);
    }
  });

  it("matches parsePool() valid rows and rejects all invalid rows", () => {
    for (const { row, expected } of fixture.valid_pools) {
      const parsed = parsePool(row, fixture.now);
      assert.deepEqual(parsed, expected);
    }
    for (const bad of fixture.invalid_pools) {
      assert.throws(() => parsePool(bad, fixture.now));
    }
  });

  it("matches stratum winner selection and batch task key", async () => {
    const members = fixture.stratum_winner.members.map((pool: string) => ({
      pool,
      base: B,
      quote: C,
      dex: "dex",
      created: null,
    }));
    const winner = await selectStratumWinner(fixture.stratum_winner.slot, members);
    assert.equal(winner, fixture.stratum_winner.winner);
    assert.equal(
      await batchTaskKey(fixture.batch_task.pools),
      fixture.batch_task.task,
    );
  });
});

describe("Worker D1 ingestion, fencing, budgets, and monitoring", () => {
  it("enforces durable ownership lease and cutover slot boundary", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      const env: Env = { DB: db, DR_PROVIDER: "public" };
      let fetchCalls = 0;
      const deps = {
        nowFn: () => NOW,
        fetchImpl: (async () => {
          fetchCalls += 1;
          return new Response(JSON.stringify({ data: [makePool()] }), { status: 200 });
        }) as typeof fetch,
      };

      // Uninitialized lease blocks collection safely.
      let res = await runTick(env, deps);
      assert.equal(res.ran, false);
      assert.equal(res.reason, "lease_uninitialized");
      assert.equal(fetchCalls, 0);

      // Local-mac owner fences out Cloudflare Worker.
      seedLease(adapter, "local-mac", 0, 1, 0);
      res = await runTick(env, deps);
      assert.equal(res.ran, false);
      assert.equal(res.reason, "not_authoritative");
      assert.equal(fetchCalls, 0);

      // Future active_from_slot holds Cloudflare until cutover slot.
      seedLease(adapter, "cloudflare-worker", SLOT_NOW + SLOT, 2, 0);
      res = await runTick(env, deps);
      assert.equal(res.ran, false);
      assert.equal(res.reason, "awaiting_cutover_slot");
      assert.equal(fetchCalls, 0);

      // Concurrent active run lock blocks duplicate invocation.
      seedLease(adapter, "cloudflare-worker", SLOT_NOW, 2, NOW + 60);
      res = await runTick(env, deps);
      assert.equal(res.ran, false);
      assert.equal(res.reason, "writer_busy");
      assert.equal(fetchCalls, 0);

      // Valid lease allows ingestion and releases lock afterward.
      seedLease(adapter, "cloudflare-worker", SLOT_NOW, 2, NOW - 1);
      res = await runTick(env, deps);
      assert.equal(res.ran, true);
      assert.equal(res.healthy, true);
      assert.equal(fetchCalls, 2); // discovery + snapshot

      // Re-acquiring immediately works because releaseLease ran.
      const again = await acquireLease(db, "cloudflare-worker", SLOT_NOW, NOW + 1);
      assert.equal(again.ok, true);
    } finally {
      adapter.close();
    }
  });

  it("handles replay idempotency, retry of failed snapshot, and missed slots", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      seedLease(adapter, "cloudflare-worker", 0, 1, 0);
      let failSnapshot = true;
      const urls: string[] = [];
      const env: Env = { DB: db, DR_PROVIDER: "public" };

      const makeDeps = (t: number) => ({
        nowFn: () => t,
        sleepFn: async () => {},
        randFn: () => 0.1,
        fetchImpl: (async (input: string | URL | Request) => {
          const url = String(input);
          urls.push(url);
          if (url.includes("/pools/multi/") && failSnapshot) {
            return new Response("err", { status: 503 });
          }
          return new Response(JSON.stringify({ data: [makePool()] }), {
            status: 200,
            headers: { Date: "Tue, 01 Dec 2026 20:00:00 GMT" },
          });
        }) as typeof fetch,
      });

      const r1 = await runTick(env, makeDeps(NOW));
      assert.equal(r1.healthy, false);

      failSnapshot = false;
      const r2 = await runTick(env, makeDeps(NOW + 10));
      assert.equal(r2.healthy, true);

      // Replaying completed slot makes 0 API calls.
      const beforeReplay = urls.length;
      const r3 = await runTick(env, makeDeps(NOW + 20));
      assert.equal(r3.healthy, true);
      assert.equal(urls.length, beforeReplay);

      const obsCount = await db
        .prepare("SELECT count(*) AS n FROM observations")
        .first<{ n: number }>();
      assert.equal(obsCount?.n, 2);

      // Jumping forward 3 slots records missed_slots gap.
      await runTick(env, makeDeps(NOW + 2700));
      const missed = await db
        .prepare("SELECT count(*) AS n FROM gaps WHERE reason = 'missed_slots'")
        .first<{ n: number }>();
      assert.equal(missed?.n, 1);
    } finally {
      adapter.close();
    }
  });

  it("enforces atomic daily, monthly, per-minute, and Demo credit limits", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      const limits = {
        dailyCredits: 2,
        monthlyCredits: 3,
        perMinute: 10,
        rawHours: 6,
        dataHours: 24,
      };
      await reserveCredit(db, "r", "pro", 2, NOW, limits);
      await assert.rejects(
        () => reserveCredit(db, "r", "pro", 1, NOW, limits),
        BudgetError,
      );
      await reserveCredit(db, "r", "pro", 1, NOW + 86400, limits);
      await assert.rejects(
        () => reserveCredit(db, "r", "pro", 1, NOW + 2 * 86400, limits),
        BudgetError,
      );

      // Per-minute pacing guard
      const paceLimits = { ...limits, dailyCredits: 100, monthlyCredits: 100, perMinute: 1 };
      await reserveCredit(db, "r", "pro", 1, NOW + 5 * 86400, paceLimits);
      await assert.rejects(
        () => reserveCredit(db, "r", "pro", 1, NOW + 5 * 86400 + 30, paceLimits),
        PacingError,
      );

      // Demo 300/day ceiling independent of Pro spend
      const bigLimits = { ...limits, dailyCredits: 1200, monthlyCredits: 30000, perMinute: 30 };
      await reserveCredit(db, "paid", "pro", 400, NOW + 10 * 86400, bigLimits);
      await reserveCredit(db, "demo", "demo", 300, NOW + 10 * 86400, bigLimits);
      await assert.rejects(
        () => reserveCredit(db, "demo", "demo", 1, NOW + 10 * 86400, bigLimits),
        BudgetError,
      );
    } finally {
      adapter.close();
    }
  });

  it("isolates headers, records 429 cooldown, and logs /key credit reconciliation", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      const seenHeaders: Headers[] = [];
      const env: Env = {
        DB: db,
        DR_PROVIDER: "pro",
        COINGECKO_API_KEY: "synthetic-pro-key",
      };
      const api = new WorkerAPI(db, env, parseLimits(env), {
        nowFn: () => NOW,
        sleepFn: async () => {},
        randFn: () => 0.1,
        fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
          seenHeaders.push(new Headers(init?.headers));
          const url = String(input);
          if (url.endsWith("/key")) {
            return new Response(
              JSON.stringify({
                current_total_monthly_calls: 42,
                api_key_current_total_monthly_calls: 42,
                current_remaining_monthly_calls: 499958,
              }),
              { status: 200 },
            );
          }
          return new Response("throttled", {
            status: 429,
            headers: { "Retry-After": "90" },
          });
        }) as typeof fetch,
      });

      await api.checkHeadroom();
      assert.equal(seenHeaders[0].get("x-cg-pro-api-key"), "synthetic-pro-key");

      const recon = await db
        .prepare("SELECT vendor_total_monthly, vendor_remaining_monthly FROM credit_reconciliation")
        .first<{ vendor_total_monthly: number; vendor_remaining_monthly: number }>();
      assert.equal(recon?.vendor_total_monthly, 42);
      assert.equal(recon?.vendor_remaining_monthly, 499958);

      await assert.rejects(() => api.fetch("discovery", NET + "/new_pools"), FetchError);
      await assert.rejects(
        () => api.fetch("discovery", NET + "/new_pools"),
        /provider_cooldown/,
      );
    } finally {
      adapter.close();
    }
  });

  it("prunes expired working data and handles promotion expiry while keeping ledger and lease", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      seedLease(adapter, "cloudflare-worker", 0, 2, 0);
      await reserveCredit(db, "discovery", "pro", 1, NOW, parseLimits({ DB: db }));
      await ingestBatch(
        db,
        SLOT_NOW,
        "discovery",
        "pro",
        1,
        NOW,
        { data: [makePool(A, "0"), makePool(B, "500"), makePool(C, null)] },
        null,
        6,
      );
      await pruneD1(db, NOW + 25 * 3600, 6, 24);
      assert.equal(
        (await db.prepare("SELECT count(*) AS n FROM observations").first<{ n: number }>())?.n,
        0,
      );
      assert.equal(
        (await db.prepare("SELECT count(*) AS n FROM requests").first<{ n: number }>())?.n,
        1,
      );

      // Re-insert and trigger promotional expiry at 2027-01-01T00:00:00Z
      await ingestBatch(
        db,
        SLOT_NOW,
        "discovery",
        "pro",
        1,
        EXPIRY - 10,
        { data: [makePool(A, "0")] },
        null,
        6,
      );
      const expired = await expirePromotionD1(db, EXPIRY);
      assert.equal(expired, true);
      assert.equal(
        (await db.prepare("SELECT count(*) AS n FROM observations").first<{ n: number }>())?.n,
        0,
      );
      assert.equal(
        (await db.prepare("SELECT count(*) AS n FROM collector_lease").first<{ n: number }>())?.n,
        1,
      );
      // Second call is a no-op
      assert.equal(await expirePromotionD1(db, EXPIRY + 10), false);
    } finally {
      adapter.close();
    }
  });

  it("protects read-only /health endpoint with Bearer token and exposes operational telemetry", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      seedLease(adapter, "cloudflare-worker", SLOT_NOW, 3, NOW);
      const token = "a".repeat(32);
      const env: Env = { DB: db, DR_STATUS_TOKEN: token, DR_COLLECTOR_ID: "cloudflare-worker" };

      // Missing auth -> 401
      const rUnauth = await handleFetch(new Request("https://ingest.example/health"), env, () => NOW);
      assert.equal(rUnauth.status, 401);
      assert.equal(rUnauth.headers.get("X-Robots-Tag"), "noindex, nofollow");

      // Wrong token -> 401
      const rWrong = await handleFetch(
        new Request("https://ingest.example/health", {
          headers: { Authorization: "Bearer wrong-token" },
        }),
        env,
        () => NOW,
      );
      assert.equal(rWrong.status, 401);

      // POST -> 405
      const rPost = await handleFetch(
        new Request("https://ingest.example/health", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        () => NOW,
      );
      assert.equal(rPost.status, 405);

      // Valid GET /health -> 200 with structured monitoring JSON
      const rOk = await handleFetch(
        new Request("https://ingest.example/health", {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        () => NOW,
      );
      assert.equal(rOk.status, 200);
      const payload = (await rOk.json()) as Record<string, unknown>;
      assert.equal(payload.event, "health");
      assert.equal(payload.collector, "cloudflare-worker");
      assert.equal((payload.lease as Record<string, unknown>).fencing_token, 3);
      assert.equal(
        (payload.governance as Record<string, unknown>).r2_archive_enabled,
        false,
      );

      // Valid GET /diagnostics -> 200 with aggregate ecology/population diagnostics
      const rDiagUnauth = await handleFetch(
        new Request("https://ingest.example/diagnostics"),
        env,
        () => NOW,
      );
      assert.equal(rDiagUnauth.status, 401);

      const rDiag = await handleFetch(
        new Request("https://ingest.example/diagnostics", {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env,
        () => NOW,
      );
      assert.equal(rDiag.status, 200);
      const diag = (await rDiag.json()) as Record<string, unknown>;
      assert.equal(diag.event, "diagnostics");
      assert.equal(
        (diag.population as Record<string, unknown>).representativeness,
        "unidentifiable_without_chain_native_frame",
      );
    } finally {
      adapter.close();
    }
  });

  it("enforces deterministic stratum quota and max monitored pools cap matching Python", async () => {
    const { db, adapter } = createTestD1(SCHEMA);
    try {
      const D = "D".repeat(32);
      const E = "E".repeat(32);
      const F = "F".repeat(32);
      const rows = [
        makePool(A, "500"),
        makePool(B, "600"),
        makePool(C, "700"),
        makePool(D, "20000"),
        makePool(E, "25000"),
        makePool(F, "30000"),
      ];
      await reserveCredit(db, "discovery", "pro", 1, NOW, parseLimits({ DB: db }));
      const sum = await ingestBatch(
        db,
        SLOT_NOW,
        "discovery",
        "pro",
        1,
        NOW,
        { data: rows },
        null,
        6,
        2, // stratumQuota=2
        3, // maxMonitoredPools=3
      );
      assert.equal(sum.enrolled, 6);
      assert.equal(sum.selected, 3);
      const highSel = await db
        .prepare("SELECT sum(selected) AS n FROM pools WHERE stratum = 'high'")
        .first<{ n: number }>();
      const lowSel = await db
        .prepare("SELECT sum(selected) AS n FROM pools WHERE stratum = 'low'")
        .first<{ n: number }>();
      assert.equal(highSel?.n, 2);
      assert.equal(lowSel?.n, 1);
    } finally {
      adapter.close();
    }
  });
});
