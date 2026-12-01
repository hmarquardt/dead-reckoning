/**
 * CoinGecko API transport for Cloudflare Workers.
 * Enforces host-specific credentials, persistent cooldown, bounded retries,
 * hourly /key headroom + credit reconciliation, and promotional expiry.
 */

import {
  DEMO_BASE,
  EXPIRY,
  PRO_BASE,
  PUBLIC_BASE,
  retryDelay,
  utcIso,
} from "./core.ts";
import {
  BudgetError,
  FetchError,
  type Limits,
  PacingError,
  finishRequest,
  recordCreditReconciliation,
  recordResponseMeta,
  reserveCredit,
} from "./db.ts";

export type Provider = "pro" | "demo" | "public";

export interface ApiEnv {
  DR_PROVIDER?: string;
  COINGECKO_API_KEY?: string;
  COINGECKO_DEMO_API_KEY?: string;
}

export interface FetchResult {
  requestId: number;
  received: number;
  body: Record<string, unknown>;
}

export type FetchLike = typeof fetch;

function logEvent(event: string, fields: Record<string, unknown> = {}): void {
  console.log(
    JSON.stringify({ at: utcIso(Date.now() / 1000), event, ...fields }),
  );
}

export function resolveProvider(env: ApiEnv, nowSec: number): Provider {
  const key = (env.COINGECKO_API_KEY ?? "").trim();
  const demoKey = (env.COINGECKO_DEMO_API_KEY ?? "").trim();
  const mode = (env.DR_PROVIDER ?? "auto").trim();
  if (
    !["auto", "public", "pro", "demo"].includes(mode) ||
    (mode === "pro" && !key) ||
    (mode === "demo" && !demoKey)
  ) {
    throw new Error("Invalid provider or missing credential");
  }
  let provider: Provider =
    mode !== "public" && key && nowSec < EXPIRY ? "pro" : "public";
  if (mode === "demo" || (mode === "auto" && provider === "public" && demoKey)) {
    provider = "demo";
  }
  return provider;
}

export class WorkerAPI {
  readonly db: D1Database;
  readonly provider: Provider;
  readonly limits: Limits;
  private readonly key: string;
  private readonly demoKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly randFn: () => number;

  constructor(
    db: D1Database,
    env: ApiEnv,
    limits: Limits,
    deps?: {
      fetchImpl?: FetchLike;
      nowFn?: () => number;
      sleepFn?: (ms: number) => Promise<void>;
      randFn?: () => number;
    },
  ) {
    this.db = db;
    this.key = (env.COINGECKO_API_KEY ?? "").trim();
    this.demoKey = (env.COINGECKO_DEMO_API_KEY ?? "").trim();
    this.limits = limits;
    this.nowFn = deps?.nowFn ?? (() => Date.now() / 1000);
    this.fetchImpl = deps?.fetchImpl ?? ((...args) => fetch(...args));
    this.sleepFn =
      deps?.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.randFn = deps?.randFn ?? (() => Math.random());
    this.provider = resolveProvider(env, this.nowFn());
  }

  private async reserveWithPacing(
    route: string,
    credits = 1,
    maxWaitAttempts = 8,
  ): Promise<number> {
    for (let i = 0; i < maxWaitAttempts; i++) {
      try {
        return await reserveCredit(
          this.db,
          route,
          this.provider,
          credits,
          this.nowFn(),
          this.limits,
        );
      } catch (err) {
        if (err instanceof PacingError && i + 1 < maxWaitAttempts) {
          await this.sleepFn(1000);
          continue;
        }
        throw err;
      }
    }
    throw new PacingError("Local minute limit");
  }

  async checkHeadroom(): Promise<void> {
    const now = this.nowFn();
    let entry = await this.db
      .prepare("SELECT at, value FROM health WHERE name = 'account_remaining'")
      .first<{ at: number; value: number }>();

    if (!entry || entry.at < now - 3600) {
      const { received, body } = await this.fetch("usage", "/key", undefined, 1);
      const remaining = body.current_remaining_monthly_calls;
      const total = body.current_total_monthly_calls;
      const keyTotal = body.api_key_current_total_monthly_calls;
      if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0) {
        throw new BudgetError("Account meter unavailable");
      }
      await this.db
        .prepare(
          "INSERT OR REPLACE INTO health (name, at, value) VALUES ('account_remaining', ?1, ?2)",
        )
        .bind(received, remaining)
        .run();
      await recordCreditReconciliation(
        this.db,
        received,
        this.provider,
        typeof total === "number" ? Math.trunc(total) : null,
        typeof keyTotal === "number" ? Math.trunc(keyTotal) : null,
        Math.trunc(remaining),
        "hourly_headroom_check",
      );
      entry = { at: received, value: remaining };
    }

    if (entry.value < Math.max(1200, this.limits.dailyCredits * 2)) {
      throw new BudgetError("Account headroom guard");
    }
  }

  async fetch(
    route: string,
    path: string,
    params?: Record<string, string | number>,
    tries = 3,
    credits = 1,
  ): Promise<FetchResult> {
    if (this.provider === "public" && !path.startsWith("/onchain/")) {
      throw new FetchError("requires_pro");
    }

    for (let attempt = 0; attempt < tries; attempt++) {
      const cooldown = await this.db
        .prepare("SELECT max(until) AS until FROM cooldown")
        .first<{ until: number | null }>();
      if (cooldown?.until && this.nowFn() < cooldown.until) {
        throw new FetchError("provider_cooldown");
      }
      if (this.provider === "pro" && this.nowFn() >= EXPIRY) {
        throw new FetchError("entitlement_expired");
      }

      const requestId = await this.reserveWithPacing(route, credits);

      if (this.provider === "pro" && this.nowFn() >= EXPIRY) {
        await finishRequest(this.db, requestId, "expired_before_send");
        throw new FetchError("entitlement_expired");
      }

      let baseUrl: string;
      const headers: Record<string, string> = { Accept: "application/json" };
      if (this.provider === "pro") {
        baseUrl = PRO_BASE + path;
        headers["x-cg-pro-api-key"] = this.key;
      } else if (this.provider === "demo") {
        baseUrl = DEMO_BASE + path;
        headers["x-cg-demo-api-key"] = this.demoKey;
      } else {
        baseUrl = PUBLIC_BASE + path.replace(/^\/onchain/, "");
      }

      const url = new URL(baseUrl);
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          url.searchParams.set(k, String(v));
        }
      }

      let status: number | "transport" = "transport";
      let retryAfter: string | null = null;
      let response: Response | null = null;

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          response = await this.fetchImpl(url.toString(), {
            method: "GET",
            headers,
            redirect: "manual",
            signal: controller.signal,
          });
          status = response.status;
          retryAfter = response.headers.get("retry-after");
        } finally {
          clearTimeout(timer);
        }
      } catch {
        status = "transport";
      }

      const received = this.nowFn();
      await finishRequest(this.db, requestId, status);
      logEvent("request", {
        provider: this.provider,
        route,
        status,
        reservation: requestId,
      });

      if (status === 200 && response) {
        await recordResponseMeta(
          this.db,
          requestId,
          received,
          response.headers.get("date"),
          response.headers.get("age"),
        );
        let parsed: unknown;
        try {
          parsed = await response.json();
        } catch {
          throw new FetchError("invalid_json");
        }
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed)
        ) {
          throw new FetchError("invalid_json");
        }
        return {
          requestId,
          received,
          body: parsed as Record<string, unknown>,
        };
      }

      const shouldRetry =
        status === "transport" ||
        status === 429 ||
        (typeof status === "number" && status >= 500);
      const delay = retryDelay(retryAfter, attempt, received, this.randFn());

      if (status === 429) {
        await this.db.batch([
          this.db
            .prepare("DELETE FROM cooldown WHERE until <= ?1")
            .bind(received),
          this.db
            .prepare("INSERT INTO cooldown (until) VALUES (?1)")
            .bind(received + delay),
        ]);
      }

      // Keep in-invocation retries bounded for Worker execution budgets (<= 15s per wait).
      if (!shouldRetry || attempt + 1 === tries || delay > 15) {
        throw new FetchError(status);
      }
      await this.sleepFn(Math.ceil(delay * 1000));
    }

    throw new FetchError("retries_exhausted");
  }
}
