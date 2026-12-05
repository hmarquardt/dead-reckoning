/**
 * Actionable operational diagnostics and durable alerting for the independent evidence pipeline.
 *
 * Alerts are deduplicated per hour so a persistent fault produces one actionable row rather than a
 * log storm, and every alert is derived from persisted D1 state (never from in-memory guesses).
 */

import type { FetchLike } from "./pumpswap.ts";

export type AlertSeverity = "critical" | "warning" | "info";

export interface OperationalAlert {
  kind: string;
  severity: AlertSeverity;
  detail: string;
  dedupe_key: string;
}

export interface OperationalMetrics {
  now: number;
  lastSnapshot: number | null;
  staleSeconds: number | null;
  stale: boolean;
  windowsObserved24h: number;
  windowsExpected24h: number;
  missingWindows24h: number;
  failedWindows6h: number;
  rpcThrottled24h: number;
  rpcThrottled1h: number;
  rpcCalls24h: number;
  blockedEndpoints: number;
  creditsUsedDay: number;
  creditsUsedMonth: number;
  dailyBudget: number;
  monthlyBudget: number;
  rounds24h: number;
  forecasts24h: number;
  resolutions24h: number;
  overdueChallenges: number;
  attestationVerified24h: number;
  attestationFailed24h: number;
  lastAttestationSignature: string | null;
  lastAttestationAt: number | null;
  lastAttestationReason: string | null;
  publicationStatus: string;
  publicationAt: number | null;
  publicationFailures24h: number;
  publicationArtifactId: string | null;
}

function utcDay(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 10);
}

function utcMonth(now: number): string {
  return new Date(now * 1000).toISOString().slice(0, 7);
}

export async function collectOperationalMetrics(
  db: D1Database,
  now: number,
  budgets: { dailyCredits: number; monthlyCredits: number },
): Promise<OperationalMetrics> {
  const since24h = now - 86_400;
  const since1h = now - 3_600;
  const dayBucket = `day:${utcDay(now)}`;
  const monthBucket = `month:${utcMonth(now)}`;

  const snap = await db
    .prepare("SELECT max(received) AS last_snapshot FROM indep_snapshots")
    .first<{ last_snapshot: number | null }>();
  const cov = await db
    .prepare(
      `SELECT sum(CASE WHEN snapshotted_pools > 0 THEN 1 ELSE 0 END) AS observed_24h
       FROM indep_coverage_log WHERE recorded_at > ?1`,
    )
    .bind(since24h)
    .first<{ observed_24h: number | null }>();
  const failedRes = await db
    .prepare(
      `SELECT count(*) AS n FROM indep_coverage_log
       WHERE recorded_at > ?1 AND snapshotted_pools = 0`,
    )
    .bind(now - 21_600)
    .first<{ n: number }>();
  const throttled24h = await db
    .prepare(
      "SELECT count(*) AS n FROM indep_rpc_ledger WHERE at > ?1 AND status IN ('403','429')",
    )
    .bind(since24h)
    .first<{ n: number }>();
  const throttled1h = await db
    .prepare(
      "SELECT count(*) AS n FROM indep_rpc_ledger WHERE at > ?1 AND status IN ('403','429')",
    )
    .bind(since1h)
    .first<{ n: number }>();
  const rpcCalls = await db
    .prepare("SELECT count(*) AS n FROM indep_rpc_ledger WHERE at > ?1")
    .bind(since24h)
    .first<{ n: number }>();
  const blocked = await db
    .prepare("SELECT count(*) AS n FROM indep_rpc_endpoint_state WHERE blocked_until > ?1")
    .bind(now)
    .first<{ n: number }>();
  const usage = await db
    .prepare("SELECT bucket, credits FROM indep_rpc_usage WHERE bucket IN (?1, ?2)")
    .bind(dayBucket, monthBucket)
    .all<{ bucket: string; credits: number }>();
  const rounds = await db
    .prepare("SELECT count(*) AS n FROM forecast_rounds WHERE created_at > ?1")
    .bind(since24h)
    .first<{ n: number }>();
  const forecasts = await db
    .prepare("SELECT count(*) AS n FROM forecast_records WHERE created_at > ?1")
    .bind(since24h)
    .first<{ n: number }>();
  const resolutions = await db
    .prepare("SELECT count(*) AS n FROM forecast_resolutions WHERE resolved_at > ?1")
    .bind(since24h)
    .first<{ n: number }>();
  const overdue = await db
    .prepare(
      `SELECT count(*) AS n FROM forecast_challenges c
       LEFT JOIN forecast_resolutions r ON r.challenge_id = c.challenge_id
       WHERE r.challenge_id IS NULL AND c.eligible = 1
         AND (c.origin_utc + c.horizon_hours * 3600 +
              CASE WHEN c.target = 'swap_activity_persists' THEN 8400 ELSE 2400 END) < ?1`,
    )
    .bind(now)
    .first<{ n: number }>();
  const attest = await db
    .prepare(
      "SELECT tx_signature, created_at, reason FROM forecast_attestations ORDER BY created_at DESC LIMIT 1",
    )
    .first<{ tx_signature: string | null; created_at: number; reason: string }>();
  const verified = await db.prepare("SELECT tx_signature, created_at FROM forecast_attestations WHERE verified = 1 ORDER BY created_at DESC LIMIT 1").first<{tx_signature: string; created_at: number}>();
  const attestCounts = await db
    .prepare(
      `SELECT sum(CASE WHEN verified = 1 THEN 1 ELSE 0 END) AS verified,
              sum(CASE WHEN verified = 0 AND reason NOT IN ('commitment_window_elapsed') THEN 1 ELSE 0 END) AS failed
       FROM forecast_attestations WHERE created_at > ?1`,
    )
    .bind(since24h)
    .first<{ verified: number | null; failed: number | null }>();
  const pub = await db
    .prepare("SELECT artifact_id, status, at FROM forecast_publication_log ORDER BY at DESC LIMIT 1")
    .first<{ artifact_id: string; status: string; at: number }>();
  const pubFailures = await db
    .prepare(
      "SELECT count(*) AS n FROM forecast_publication_log WHERE at > ?1 AND status = 'failed'",
    )
    .bind(since24h)
    .first<{ n: number }>();

  let usedDay = 0;
  let usedMonth = 0;
  for (const row of usage.results) {
    if (row.bucket === dayBucket) usedDay = Number(row.credits ?? 0);
    if (row.bucket === monthBucket) usedMonth = Number(row.credits ?? 0);
  }

  const lastSnapshot = snap?.last_snapshot ?? null;
  const staleSeconds = lastSnapshot === null ? null : Math.max(0, now - lastSnapshot);

  return {
    now,
    lastSnapshot,
    staleSeconds,
    stale: staleSeconds === null || staleSeconds > 1_800,
    windowsObserved24h: Number(cov?.observed_24h ?? 0),
    windowsExpected24h: 96,
    missingWindows24h: Math.max(0, 96 - Number(cov?.observed_24h ?? 0)),
    failedWindows6h: Number(failedRes?.n ?? 0),
    rpcThrottled24h: Number(throttled24h?.n ?? 0),
    rpcThrottled1h: Number(throttled1h?.n ?? 0),
    rpcCalls24h: Number(rpcCalls?.n ?? 0),
    blockedEndpoints: Number(blocked?.n ?? 0),
    creditsUsedDay: usedDay,
    creditsUsedMonth: usedMonth,
    dailyBudget: budgets.dailyCredits,
    monthlyBudget: budgets.monthlyCredits,
    rounds24h: Number(rounds?.n ?? 0),
    forecasts24h: Number(forecasts?.n ?? 0),
    resolutions24h: Number(resolutions?.n ?? 0),
    overdueChallenges: Number(overdue?.n ?? 0),
    attestationVerified24h: Number(attestCounts?.verified ?? 0),
    attestationFailed24h: Number(attestCounts?.failed ?? 0),
    lastAttestationSignature: verified?.tx_signature ?? null,
    lastAttestationAt: verified?.created_at ?? null,
    lastAttestationReason: attest?.reason ?? null,
    publicationStatus: pub?.status ?? "never",
    publicationAt: pub?.at ?? null,
    publicationFailures24h: Number(pubFailures?.n ?? 0),
    publicationArtifactId: pub?.artifact_id ?? null,
  };
}

export function evaluateOperationalAlerts(m: OperationalMetrics): OperationalAlert[] {
  const alerts: OperationalAlert[] = [];
  const hourKey = Math.floor(m.now / 3_600);
  const dayKey = utcDay(m.now);

  if (m.lastSnapshot === null) {
    alerts.push({
      kind: "no_independent_observations",
      severity: "critical",
      detail: "No independent PumpSwap snapshot has ever been persisted.",
      dedupe_key: `no_independent_observations:${dayKey}`,
    });
  } else if (m.stale) {
    alerts.push({
      kind: "stale_observations",
      severity: "critical",
      detail: `Last independent snapshot is ${m.staleSeconds}s old (threshold 1800s).`,
      dedupe_key: `stale_observations:${hourKey}`,
    });
  }

  if (m.failedWindows6h > 0) {
    alerts.push({
      kind: "failed_collection_windows",
      severity: "warning",
      detail: `${m.failedWindows6h} collection window(s) in the last 6h persisted zero snapshots.`,
      dedupe_key: `failed_collection_windows:${hourKey}`,
    });
  }

  if (m.rpcThrottled1h > 0) {
    alerts.push({
      kind: "rpc_throttling",
      severity: m.rpcThrottled1h >= 3 ? "critical" : "warning",
      detail: `${m.rpcThrottled1h} provider 403/429 response(s) in the last hour.`,
      dedupe_key: `rpc_throttling:${hourKey}`,
    });
  }

  if (m.dailyBudget > 0 && m.creditsUsedDay >= m.dailyBudget * 0.9) {
    alerts.push({
      kind: "rpc_credit_budget_pressure",
      severity: "critical",
      detail: `Daily RPC credits used ${m.creditsUsedDay}/${m.dailyBudget} (>=90%).`,
      dedupe_key: `rpc_credit_budget_pressure_day:${dayKey}`,
    });
  }
  if (m.monthlyBudget > 0 && m.creditsUsedMonth >= m.monthlyBudget * 0.9) {
    alerts.push({
      kind: "rpc_credit_budget_pressure",
      severity: "critical",
      detail: `Monthly RPC credits used ${m.creditsUsedMonth}/${m.monthlyBudget} (>=90%).`,
      dedupe_key: `rpc_credit_budget_pressure_month:${utcMonth(m.now)}`,
    });
  }

  if (!m.stale && m.rounds24h === 0) {
    alerts.push({
      kind: "forecast_issuance_failure",
      severity: "warning",
      detail: "Observations are fresh but no forecast round was issued in the last 24h.",
      dedupe_key: `forecast_issuance_failure:${hourKey}`,
    });
  }
  if (m.overdueChallenges > 0) {
    alerts.push({
      kind: "forecast_resolution_failure",
      severity: "warning",
      detail: `${m.overdueChallenges} challenge(s) are past their resolution horizon without an outcome.`,
      dedupe_key: `forecast_resolution_failure:${hourKey}`,
    });
  }
  const benignAttestationReasons = new Set([
    "verified",
    "commitment_window_elapsed",
    "no_unverified_commitment",
    "attestation_cooldown",
  ]);
  if (
    m.attestationFailed24h > 0 &&
    !benignAttestationReasons.has(String(m.lastAttestationReason))
  ) {
    alerts.push({
      kind: "attestation_failure",
      severity: "warning",
      detail: `Last attestation attempt failed: ${m.lastAttestationReason ?? "unknown"}.`,
      dedupe_key: `attestation_failure:${hourKey}`,
    });
  }
  if (m.publicationStatus === "failed") {
    alerts.push({
      kind: "publication_failure",
      severity: "critical",
      detail: `Last publication refresh failed (${m.publicationArtifactId ?? "unknown"}).`,
      dedupe_key: `publication_failure:${hourKey}`,
    });
  }

  return alerts;
}

/** Persist alerts with hourly dedupe keys so a persistent fault stays visible but quiet. */
export async function persistOperationalAlerts(
  db: D1Database,
  now: number,
  alerts: OperationalAlert[],
): Promise<number> {
  let written = 0;
  for (const alert of alerts) {
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO ops_alerts (at, kind, severity, detail, dedupe_key)
         VALUES (?1,?2,?3,?4,?5)`,
      )
      .bind(now, alert.kind, alert.severity, alert.detail, alert.dedupe_key)
      .run();
    if (res.meta?.changes === 1) written += 1;
  }
  return written;
}

export interface AlertDelivery {
  attempted: boolean;
  delivered: number;
  failed: number;
  reason?: string;
}

/**
 * Operator delivery for newly persisted alerts.
 *
 * Persistence alone is not delivery (Phase 4 finding F9). Only alerts that were *just*
 * inserted are sent, so the hourly dedupe key throttles the operator channel too. The
 * webhook URL is a Worker secret (`DR_ALERT_WEBHOOK_URL`); when it is absent the pipeline
 * reports `not_configured` instead of pretending an alert was delivered.
 */
export async function deliverOperationalAlerts(opts: {
  db: D1Database;
  now: number;
  alerts: OperationalAlert[];
  webhookUrl: string | undefined;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<AlertDelivery> {
  const url = (opts.webhookUrl ?? "").trim();
  if (url === "") {
    return { attempted: false, delivered: 0, failed: 0, reason: "not_configured" };
  }
  if (!/^https:\/\//i.test(url)) {
    return { attempted: false, delivered: 0, failed: 0, reason: "invalid_webhook_url" };
  }
  const fresh: OperationalAlert[] = [];
  for (const alert of opts.alerts) {
    const row = await opts.db
      .prepare("SELECT at FROM ops_alerts WHERE dedupe_key = ?1")
      .bind(alert.dedupe_key)
      .first<{ at: number }>();
    if (row && Number(row.at) === opts.now) fresh.push(alert);
  }
  if (fresh.length === 0) {
    return { attempted: true, delivered: 0, failed: 0, reason: "nothing_new" };
  }
  let delivered = 0;
  let failed = 0;
  const doFetch = opts.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  for (const alert of fresh) {
    let status = 0;
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service: "dead-reckoning-forecast",
          at_utc: new Date(opts.now * 1000).toISOString(),
          kind: alert.kind,
          severity: alert.severity,
          detail: alert.detail,
        }),
      });
      status = res.status;
    } catch {
      status = 0;
    }
    const ok = status >= 200 && status < 300;
    if (ok) delivered += 1;
    else failed += 1;
    // Record the outcome so a silent delivery failure is itself observable.
    await opts.db
      .prepare(
        `INSERT OR IGNORE INTO ops_alert_delivery (at, dedupe_key, channel, status, detail)
         VALUES (?1,?2,'webhook',?3,?4)`,
      )
      .bind(opts.now, alert.dedupe_key, status, ok ? "delivered" : "failed")
      .run();
  }
  return {
    attempted: true,
    delivered,
    failed,
    reason: failed === 0 ? "delivered" : "delivery_failed",
  };
}


