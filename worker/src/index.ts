/**
 * Dead Reckoning Private Ingestion Worker.
 *
 * - Scheduled Cron Trigger (every 15 minutes UTC): enforces durable ownership lease,
 *   retention pruning, promotional expiry, headroom/credit reconciliation, stratified
 *   discovery, supplemental lottery page, batched snapshots, and gap recording.
 * - Protected read-only health endpoint (GET /health): requires Bearer DR_STATUS_TOKEN.
 *   Never serves raw licensed market payloads or public endpoints.
 */

import { type ApiEnv, type FetchLike, WorkerAPI } from "./api.ts";
import {
  type ArchiveBucket,
  type ArchiveEnv,
  CONFIRMATION_PHRASE,
  archiveTick,
  deletionPlan,
  executeDeletion,
  licensedStorageInventory,
  pruneGuard,
  verifyArchive,
} from "./archive.ts";
import {
  EXPIRY,
  NET,
  SLOT,
  batchTaskKey,
  blockLottery,
  slotFor,
  timingSafeEqualStrings,
  utcIso,
} from "./core.ts";
import {
  BudgetError,
  FetchError,
  type Limits,
  acquireLease,
  expirePromotionD1,
  getDiagnosticsReport,
  getHealthReport,
  ingestBatch,
  pruneD1,
  recordGap,
  releaseLease,
} from "./db.ts";
import { entitlementExpiry, isEntitlementActive, licensingState } from "./licensing.ts";
import {
  RESEARCH_PREFIX,
  publishLicensedResearch,
} from "./research.ts";

export interface Env extends ApiEnv, ArchiveEnv {
  DB: D1Database;
  /** Private licensed archive bucket. */
  ARCHIVE_R2?: ArchiveBucket;
  /** Public publication bucket: receives ONLY the sanitized aggregate edition. */
  PUBLICATION_R2?: ArchiveBucket;
  DR_DAILY_CREDITS?: string;
  DR_MONTHLY_CREDITS?: string;
  DR_PER_MINUTE?: string;
  DR_RAW_HOURS?: string;
  DR_DATA_HOURS?: string;
  DR_STRATUM_QUOTA?: string;
  DR_MAX_MONITORED_POOLS?: string;
  DR_COLLECTOR_ID?: string;
  DR_R2_ARCHIVE_ENABLED?: string;
  DR_STATUS_TOKEN?: string;
}

function logEvent(event: string, fields: Record<string, unknown> = {}): void {
  console.log(
    JSON.stringify({ at: utcIso(Date.now() / 1000), event, ...fields }),
  );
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

export function parseLimits(env: Env): Limits {
  return {
    dailyCredits: intSetting(
      env.DR_DAILY_CREDITS,
      1200,
      0,
      1_000_000,
      "DR_DAILY_CREDITS",
    ),
    monthlyCredits: intSetting(
      env.DR_MONTHLY_CREDITS,
      30_000,
      0,
      1_000_000,
      "DR_MONTHLY_CREDITS",
    ),
    perMinute: intSetting(env.DR_PER_MINUTE, 10, 1, 30, "DR_PER_MINUTE"),
    rawHours: intSetting(env.DR_RAW_HOURS, 6, 0, 24, "DR_RAW_HOURS"),
    dataHours: intSetting(env.DR_DATA_HOURS, 24, 1, 24 * 365, "DR_DATA_HOURS"),
    stratumQuota: intSetting(env.DR_STRATUM_QUOTA, 1, 1, 4, "DR_STRATUM_QUOTA"),
    maxMonitoredPools: intSetting(
      env.DR_MAX_MONITORED_POOLS,
      100,
      1,
      500,
      "DR_MAX_MONITORED_POOLS",
    ),
  };
}

export interface TickResult {
  ran: boolean;
  healthy: boolean;
  slot: number;
  reason?: string;
}

export async function runTick(
  env: Env,
  deps?: {
    fetchImpl?: FetchLike;
    nowFn?: () => number;
    sleepFn?: (ms: number) => Promise<void>;
    randFn?: () => number;
  },
): Promise<TickResult> {
  const nowFn = deps?.nowFn ?? (() => Date.now() / 1000);
  const now = nowFn();
  const slot = slotFor(now);
  const collectorId = (env.DR_COLLECTOR_ID ?? "cloudflare-worker").trim();
  const limits = parseLimits(env);

  const lease = await acquireLease(env.DB, collectorId, slot, now, 120);
  if (!lease.ok) {
    logEvent("lease_skipped", {
      collector: collectorId,
      slot,
      reason: lease.reason,
      current_owner: lease.lease?.owner ?? null,
      active_from_slot: lease.lease?.active_from_slot ?? null,
    });
    return { ran: false, healthy: true, slot, reason: lease.reason };
  }

  try {
    if (now >= entitlementExpiry(env)) {
      await expirePromotionD1(env.DB, now, entitlementExpiry(env));
    }
    // Licensed archival must run *before* pruning removes the working cache.
    const archived = await archiveTick(env.DB, env.ARCHIVE_R2, env, now);
    if (archived.enabled) {
      logEvent("archive", {
        chunks: archived.chunks,
        rows: archived.rows,
        bytes: archived.bytes,
        reconciled_slots: archived.reconciled_slots,
        ok: archived.ok,
        reason: archived.reason ?? null,
      });
      if (!archived.ok) {
        await recordGap(
          env.DB,
          slot,
          "archive",
          archived.reason ?? "archive_failed",
        );
      }
    }
    // Pruning is gated on proven archival completeness: a failed archival run, a
    // watermark tie, a retry or a delayed record can only ever delay pruning, never
    // delete an unarchived licensed row.
    const guard = await pruneGuard(env.DB, env, now, limits.dataHours);
    if (guard.safe) {
      await pruneD1(env.DB, now, limits.rawHours, limits.dataHours);
    } else {
      logEvent("prune_deferred", {
        reason: guard.reason,
        unarchived_slots: guard.unarchived_slots,
        unarchived_rows: guard.unarchived_rows,
        sample_slots: guard.sample_slots,
      });
      await recordGap(env.DB, slot, "prune", guard.reason);
    }

    // Licensed research runs on the Worker itself: no laptop, no third-party CI and
    // no licensed rows leaving the private boundary. Hourly is enough for descriptive
    // ecology; the whole run is bounded and idempotent per artifact id.
    if (slot % 3600 === 0) {
      const research = await publishLicensedResearch({
        db: env.DB,
        bucket: env.ARCHIVE_R2,
        publicBucket: env.PUBLICATION_R2,
        env,
        now,
      });
      if (research.ran || research.reason !== "research_gate_closed") {
        logEvent("licensed_research", {
          ran: research.ran,
          artifact_id: research.artifact_id || null,
          key: research.key || null,
          horizons: research.horizons,
          reason: research.reason ?? null,
        });
      }
    }

    const api = new WorkerAPI(env.DB, env, limits, deps);
    if (!isEntitlementActive(env, now)) {
      // Entitlement lapsed: collection is suspended, working state is pruned and
      // no provider request is ever issued.  Deletion stays an explicit operator
      // step (`POST /licensing` with the confirmation phrase).
      logEvent("collection_suspended", {
        reason: "entitlement_expired",
        slot,
      });
      return { ran: true, healthy: true, slot, reason: "entitlement_expired" };
    }
    if (api.provider === "public" && now >= EXPIRY) {
      logEvent("offline", { reason: "premium_window_closed", slot });
      return { ran: true, healthy: true, slot, reason: "premium_window_closed" };
    }

    if (api.provider === "pro") {
      await api.checkHeadroom();
    }

    const lastHealth = await env.DB
      .prepare("SELECT max(value) AS last_slot FROM health WHERE name = 'discovery'")
      .first<{ last_slot: number | null }>();
    if (
      lastHealth?.last_slot !== null &&
      lastHealth?.last_slot !== undefined &&
      slot - lastHealth.last_slot > SLOT
    ) {
      await recordGap(
        env.DB,
        lastHealth.last_slot + SLOT,
        "station",
        "missed_slots",
        slot - SLOT,
      );
    }

    const completedRes = await env.DB
      .prepare("SELECT task FROM checkpoints WHERE slot = ?1")
      .bind(slot)
      .all<{ task: string }>();
    const completed = new Set(completedRes.results.map((r) => r.task));

    let healthy = true;

    const collect = async (
      task: string,
      path: string,
      expected: Set<string> | null = null,
      params?: Record<string, string | number>,
    ): Promise<void> => {
      if (completed.has(task)) {
        return;
      }
      try {
        const route = expected === null ? "discovery" : "snapshot";
        const result = await api.fetch(route, path, params);
        const summary = await ingestBatch(
          env.DB,
          slot,
          task,
          api.provider,
          result.requestId,
          result.received,
          result.body,
          expected,
          limits.rawHours,
          limits.stratumQuota ?? 1,
          limits.maxMonitoredPools ?? 100,
        );
        completed.add(task);
        logEvent("checkpoint", {
          task,
          slot,
          rows: summary.rowsOk,
          invalid: summary.invalid,
          missing: summary.missing,
          enrolled: summary.enrolled,
          selected: summary.selected,
        });
      } catch (err) {
        if (err instanceof FetchError || err instanceof BudgetError) {
          healthy = false;
          await recordGap(env.DB, slot, task, err.message);
          logEvent("gap", { task, slot, reason: err.message });
          return;
        }
        throw err;
      }
    };

    await collect("discovery", NET + "/new_pools");

    const lottery = await blockLottery(slot);
    if (api.provider === "pro" && lottery.isLotterySlot) {
      await collect(
        `discovery-page-${lottery.supplementalPage}`,
        NET + "/new_pools",
        null,
        { page: lottery.supplementalPage },
      );
    }

    const selectedRes = await env.DB
      .prepare(
        `SELECT pool FROM pools
         WHERE selected = 1 AND first_seen >= ?1 AND frame <= ?2
         ORDER BY pool`,
      )
      .bind(slot - 96 * 3600, slot)
      .all<{ pool: string }>();
    const pools = selectedRes.results.map((r) => r.pool);

    for (let i = 0; i < pools.length; i += 20) {
      const batch = pools.slice(i, i + 20);
      const task = await batchTaskKey(batch);
      await collect(
        task,
        NET + "/pools/multi/" + batch.join(","),
        new Set(batch),
      );
    }

    return { ran: true, healthy, slot };
  } catch (err) {
    if (err instanceof BudgetError || err instanceof FetchError) {
      logEvent("collection_paused", { slot, reason: err.message });
      return { ran: true, healthy: false, slot, reason: err.message };
    }
    throw err;
  } finally {
    await releaseLease(env.DB, collectorId, nowFn());
  }
}

export async function handleFetch(
  request: Request,
  env: Env,
  nowFn: () => number = () => Date.now() / 1000,
): Promise<Response> {
  const securityHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
  };

  const url = new URL(request.url);
  const isDeletionRequest = url.pathname === "/licensing" && request.method === "POST";
  const isResearchRun = url.pathname === "/research" && request.method === "POST";
  if (request.method !== "GET" && !isDeletionRequest && !isResearchRun) {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: securityHeaders,
    });
  }

  const expectedToken = (env.DR_STATUS_TOKEN ?? "").trim();
  const auth = request.headers.get("Authorization") ?? "";
  const prefix = "Bearer ";
  const providedToken = auth.startsWith(prefix) ? auth.slice(prefix.length) : "";

  if (
    expectedToken.length < 16 ||
    providedToken.length === 0 ||
    !(await timingSafeEqualStrings(providedToken, expectedToken))
  ) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: securityHeaders,
    });
  }

  const limits = parseLimits(env);
  const collectorId = (env.DR_COLLECTOR_ID ?? "cloudflare-worker").trim();
  const r2Enabled = (env.DR_R2_ARCHIVE_ENABLED ?? "0").trim() === "1";

  if (url.pathname === "/licensing") {
    const now = nowFn();
    const body: Record<string, unknown> = {
      at: utcIso(now),
      event: "licensing",
      state: licensingState(env, now),
      inventory: await licensedStorageInventory(env.DB, env, now),
    };
    if (isDeletionRequest) {
      const confirm = request.headers.get("X-Confirm-Delete") ?? "";
      try {
        body["deletion"] =
          confirm === CONFIRMATION_PHRASE
            ? await executeDeletion(
                env.DB,
                env.ARCHIVE_R2,
                env,
                confirm,
                nowFn(),
              )
            : { executed: false, reason: "confirmation_phrase_required" };
        if (confirm !== CONFIRMATION_PHRASE) {
          return new Response(JSON.stringify(body, null, 2), {
            status: 400,
            headers: securityHeaders,
          });
        }
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: "deletion_failed",
            reason: err instanceof Error ? err.message : "unknown",
          }),
          { status: 409, headers: securityHeaders },
        );
      }
    } else {
      body["deletion_plan"] = await deletionPlan(env.DB, env, now);
      if (url.searchParams.get("verify_archive") === "1") {
        body["archive_verification"] = await verifyArchive(
          env.DB,
          env.ARCHIVE_R2,
          { now, retentionHours: limits.dataHours },
        );
      }
    }
    return new Response(JSON.stringify(body, null, 2), {
      status: 200,
      headers: securityHeaders,
    });
  }

  if (url.pathname === "/research") {
    const now = nowFn();
    if (request.method === "POST") {
      const result = await publishLicensedResearch({
        db: env.DB,
        bucket: env.ARCHIVE_R2,
        publicBucket: env.PUBLICATION_R2,
        env,
        now,
      });
      return new Response(
        JSON.stringify(
          { at: utcIso(now), event: "research", state: licensingState(env, now), result },
          null,
          2,
        ),
        { status: result.ran ? 200 : 409, headers: securityHeaders },
      );
    }
    const manifest = env.ARCHIVE_R2
      ? await env.ARCHIVE_R2.get(`${RESEARCH_PREFIX}/manifest.json`)
      : null;
    return new Response(
      JSON.stringify(
        {
          at: utcIso(now),
          event: "research",
          state: licensingState(env, now),
          latest_preview: manifest ? JSON.parse(await manifest.text()) : null,
        },
        null,
        2,
      ),
      { status: 200, headers: securityHeaders },
    );
  }

  if (url.pathname === "/health") {
    const report = await getHealthReport(
      env.DB,
      nowFn(),
      collectorId,
      limits,
      r2Enabled,
    );
    return new Response(JSON.stringify(report, null, 2), {
      status: 200,
      headers: securityHeaders,
    });
  }

  if (url.pathname === "/diagnostics") {
    const report = await getDiagnosticsReport(
      env.DB,
      nowFn(),
      collectorId,
      limits,
      r2Enabled,
    );
    return new Response(JSON.stringify(report, null, 2), {
      status: 200,
      headers: securityHeaders,
    });
  }

  return new Response(JSON.stringify({ error: "not_found" }), {
    status: 404,
    headers: securityHeaders,
  });
}

export default {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const result = await runTick(env);
    logEvent("scheduled_complete", {
      ran: result.ran,
      healthy: result.healthy,
      slot: result.slot,
      reason: result.reason ?? null,
    });
  },

  async fetch(
    request: Request,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    return handleFetch(request, env);
  },
};
