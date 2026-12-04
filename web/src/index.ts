/**
 * Dead Reckoning Public Observatory Worker (`dead-reckoning-web`).
 *
 * Strictly isolated public presentation layer:
 *   - ZERO CoinGecko API credentials
 *   - ZERO AI inference credentials
 *   - ZERO direct bindings to private D1/R2 databases
 *   - Serves ONLY validated, fail-closed public bundles & static assets
 */

import { type PublicBundle, validatePublicArtifact } from "./publication.ts";

export interface WebEnv {
  ASSETS: Fetcher;
  /**
   * Read-only public origin of the publication bucket (its r2.dev URL).
   *
   * The Worker deliberately holds **no R2 binding at all**, so it cannot write, delete
   * or list anything: read-only artifact access is enforced by infrastructure, not by
   * convention. Everything served is still re-validated fail-closed at the edge.
   */
  PUBLICATION_ORIGIN?: string;
  /** Maximum accepted age of the published artifact before it is treated as stale. */
  PUBLICATION_MAX_AGE_S?: string;
  /** Maximum accepted age of the licensed research edition. */
  PUBLICATION_EDITION_MAX_AGE_S?: string;
  CANONICAL_ORIGIN?: string;
  PUBLIC_ANALYTICS_BEACON_TOKEN?: string;
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    // Cloudflare injects its own Web Analytics beacon at the edge for this zone.
    // CFLab's shared collector (analytics.aismallbizguru.com) is the only other
    // allowed script host: it is the same cookie-free collector used across the
    // operator's sites, so no third-party analytics vendor is introduced.
    "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com https://analytics.aismallbizguru.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com https://analytics.aismallbizguru.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
};

function withHeaders(
  body: BodyInit | null,
  status: number,
  contentType: string,
  cacheControl = "public, max-age=60",
): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      ...SECURITY_HEADERS,
    },
  });
}

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function sha256HexBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const LIVE_MAX_AGE_DEFAULT = 10800;
const EDITION_MAX_AGE_DEFAULT = 21600;

async function fetchPublishedArtifact(
  base: string,
  key: string,
  manifestKey: string,
  maxAge: number,
): Promise<
  | { ok: true; artifact: Record<string, unknown>; sha256: string; ageSeconds: number }
  | { ok: false; error: string }
> {
  let bundleRes: Response;
  let manifestRes: Response;
  try {
    [bundleRes, manifestRes] = await Promise.all([
      fetch(`${base}/${key}`, { cf: { cacheTtl: 30, cacheEverything: true } } as RequestInit),
      fetch(`${base}/${manifestKey}`, {
        cf: { cacheTtl: 30, cacheEverything: true },
      } as RequestInit),
    ]);
  } catch {
    return { ok: false, error: "publication_origin_unavailable" };
  }
  if (!bundleRes.ok || !manifestRes.ok) {
    return { ok: false, error: `publication_object_missing_${bundleRes.status}/${manifestRes.status}` };
  }
  const rawBytes = await bundleRes.arrayBuffer();
  let artifact: Record<string, unknown>;
  try {
    artifact = JSON.parse(new TextDecoder().decode(rawBytes)) as Record<string, unknown>;
    validatePublicArtifact(artifact);
  } catch (err) {
    return {
      ok: false,
      error: `publication_invalid:${err instanceof Error ? err.message : "unknown"}`,
    };
  }
  const manifest = (await manifestRes.json()) as Record<string, unknown>;
  const observedDigest = await sha256HexBytes(rawBytes);
  if (
    String(manifest.sha256 ?? "") !== observedDigest ||
    String(manifest.artifact_id ?? "") !== String(artifact.artifact_id ?? "")
  ) {
    return { ok: false, error: "publication_manifest_inconsistent" };
  }
  const ageSeconds = Math.max(
    0,
    Math.floor(Date.now() / 1000 - Date.parse(String(artifact.generated_at_utc)) / 1000),
  );
  if (!Number.isFinite(maxAge) || ageSeconds > maxAge) {
    return { ok: false, error: `publication_stale_${ageSeconds}s` };
  }
  return { ok: true, artifact, sha256: observedDigest, ageSeconds };
}

/**
 * Licensed research edition: a separate, independently validated public artifact.
 *
 * The two writers never share a key: the forecast Worker owns
 * `publication/live-bundle.json`, the ingestion Worker owns
 * `publication/licensed-edition.json`. Each is validated on its own terms, so a
 * failure in one can never weaken the other.
 */
async function loadLicensedEdition(
  env: WebEnv,
): Promise<
  | { ok: true; edition: Record<string, unknown>; sha256: string; ageSeconds: number }
  | { ok: false; error: string }
> {
  if (!env.PUBLICATION_ORIGIN) return { ok: false, error: "publication_origin_not_configured" };
  const base = env.PUBLICATION_ORIGIN.replace(/\/+$/, "");
  const maxAge = Number(env.PUBLICATION_EDITION_MAX_AGE_S ?? String(EDITION_MAX_AGE_DEFAULT));
  const res = await fetchPublishedArtifact(
    base,
    "publication/licensed-edition.json",
    "publication/licensed-manifest.json",
    maxAge,
  );
  if (!res.ok) return res;
  return { ok: true, edition: res.artifact, sha256: res.sha256, ageSeconds: res.ageSeconds };
}

/** Attach the validated edition panels without re-labelling the independent artifact. */
function mergeEdition(
  bundle: PublicBundle,
  edition: Record<string, unknown>,
  sha256: string,
  ageSeconds: number,
): PublicBundle {
  const panels = {
    ...bundle.panels,
    ...((edition.panels as Record<string, Record<string, unknown>>) ?? {}),
  };
  const auth = (edition.publication_authorization as Record<string, unknown>) ?? {};
  return {
    ...bundle,
    panels,
    mixed_source_contributed: true,
    source_tiers: Array.from(
      new Set([...(bundle.source_tiers ?? []), "restricted_derivatives"]),
    ),
    publication_authorization: {
      ...bundle.publication_authorization,
      grant_reference: (auth.grant_reference as string) ?? null,
      coingecko_licensing_status:
        (auth.coingecko_licensing_status as string) ??
        bundle.publication_authorization.coingecko_licensing_status,
    },
    licensing: edition.licensing as PublicBundle["licensing"],
    licensed_edition: {
      artifact_id: String(edition.artifact_id ?? ""),
      edition_date_utc: String(edition.edition_date_utc ?? ""),
      generated_at_utc: String(edition.generated_at_utc ?? ""),
      sha256,
      age_seconds: ageSeconds,
      authority_source: String(auth.authority_source ?? ""),
      explicit_written_approval_claimed: auth.explicit_written_approval_claimed === true,
      scope: String(auth.scope ?? ""),
    },
  };
}

async function loadValidatedBundle(
  env: WebEnv,
  mode: "live" | "demo",
  origin: string,
): Promise<
  | { ok: true; bundle: PublicBundle; freshness?: Record<string, unknown> }
  | { ok: false; error: string }
> {
  // Published LIVE artifacts are refreshed hourly by the private forecasting Worker into
  // the dedicated publication bucket. The public Worker reads them over HTTPS from the
  // bucket's public origin and holds NO write-capable binding of any kind.
  if (mode === "live" && env.PUBLICATION_ORIGIN) {
    const base = env.PUBLICATION_ORIGIN.replace(/\/+$/, "");
    const maxAge = Number(env.PUBLICATION_MAX_AGE_S ?? "10800");
    try {
      const [bundleRes, manifestRes] = await Promise.all([
        fetch(`${base}/publication/live-bundle.json`, {
          cf: { cacheTtl: 30, cacheEverything: true },
        } as RequestInit),
        fetch(`${base}/publication/manifest.json`, {
          cf: { cacheTtl: 30, cacheEverything: true },
        } as RequestInit),
      ]);
      if (!bundleRes.ok || !manifestRes.ok) {
        return {
          ok: false,
          error: `publication_object_missing_${bundleRes.status}/${manifestRes.status}`,
        };
      }
      const rawBytes = await bundleRes.arrayBuffer();
      let published: PublicBundle;
      try {
        published = validatePublicArtifact(
          JSON.parse(new TextDecoder().decode(rawBytes)),
        );
        if (published.presentation_mode === "synthetic_demo") {
          throw new Error("unexpected_demo");
        }
      } catch (err) {
        // A published artifact that fails validation is never served, not even partially.
        return {
          ok: false,
          error: `publication_r2_invalid:${err instanceof Error ? err.message : "unknown"}`,
        };
      }
      // Consistency: the manifest and the live object are two separate writes, so the
      // served bytes must match the digest and artifact id the manifest advertises.
      const manifest = (await manifestRes.json()) as Record<string, unknown>;
      const observedDigest = await sha256HexBytes(rawBytes);
      if (
        String(manifest.sha256 ?? "") !== observedDigest ||
        String(manifest.artifact_id ?? "") !== published.artifact_id
      ) {
        return { ok: false, error: "publication_manifest_inconsistent" };
      }
      const ageSeconds = Math.max(
        0,
        Math.floor(Date.now() / 1000 - Date.parse(published.generated_at_utc) / 1000),
      );
      const stale = !Number.isFinite(maxAge) || ageSeconds > maxAge;
      if (stale) {
        // Freshness is a release condition: a stale artifact must not be served as live.
        return { ok: false, error: `publication_stale_${ageSeconds}s` };
      }
      return {
        ok: true,
        bundle: published,
        freshness: {
          age_seconds: ageSeconds,
          stale: false,
          max_age_seconds: maxAge,
          sha256: observedDigest,
          artifact_id: published.artifact_id,
        },
      };
    } catch {
      return { ok: false, error: "publication_origin_unavailable" };
    }
  }

  const assetPath = mode === "demo" ? "/bundles/demo-bundle.json" : "/bundles/live-bundle.json";
  const res = await env.ASSETS.fetch(new Request(`${origin}${assetPath}`, { method: "GET" }));
  if (!res.ok) {
    return { ok: false, error: `asset_unavailable_${res.status}` };
  }
  try {
    const raw = await res.json();
    const bundle = validatePublicArtifact(raw);
    if ((mode === "demo") !== (bundle.presentation_mode === "synthetic_demo")) throw new Error("unexpected_artifact_mode");
    if (mode === "live") {
      // The bundled snapshot is only a fallback. It must obey the same freshness bound as
      // the published artifact, otherwise an unconfigured origin would serve stale data
      // as if it were live.
      const maxAge = Number(env.PUBLICATION_MAX_AGE_S ?? "10800");
      const ageSeconds = Math.max(
        0,
        Math.floor(Date.now() / 1000 - Date.parse(bundle.generated_at_utc) / 1000),
      );
      if (!Number.isFinite(maxAge) || ageSeconds > maxAge) {
        return { ok: false, error: `publication_stale_${ageSeconds}s` };
      }
      return {
        ok: true,
        bundle,
        freshness: {
          age_seconds: ageSeconds,
          stale: false,
          max_age_seconds: maxAge,
          source: "bundled_fallback",
        },
      };
    }
    return { ok: true, bundle };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "publication_validation_failed",
    };
  }
}

function buildOgCardSvg(title: string, subtitle: string, badge: string): string {
  const safeTitle = xmlEscape(title.slice(0, 64));
  const safeSub = xmlEscape(subtitle.slice(0, 96));
  const safeBadge = xmlEscape(badge.slice(0, 40));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1116"/>
      <stop offset="100%" stop-color="#111d24"/>
    </linearGradient>
    <linearGradient id="curve" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#14b8a6"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <g stroke="#1f313c" stroke-width="1" opacity="0.55">
    <line x1="80" y1="140" x2="1120" y2="140"/>
    <line x1="80" y1="260" x2="1120" y2="260"/>
    <line x1="80" y1="380" x2="1120" y2="380"/>
    <line x1="80" y1="500" x2="1120" y2="500"/>
    <line x1="340" y1="120" x2="340" y2="520"/>
    <line x1="600" y1="120" x2="600" y2="520"/>
    <line x1="860" y1="120" x2="860" y2="520"/>
  </g>
  <path d="M 80 190 L 210 190 L 210 245 L 360 245 L 360 315 L 540 315 L 540 375 L 760 375 L 760 430 L 1120 430"
        fill="none" stroke="url(#curve)" stroke-width="4" opacity="0.55"/>
  <text x="80" y="92" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="18" letter-spacing="3">ELASTIC BANANA / RESEARCH</text>
  <rect x="860" y="66" width="260" height="36" rx="4" fill="#132a2e" stroke="#14b8a6" stroke-width="1.5"/>
  <text x="990" y="89" text-anchor="middle" fill="#5eead4" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" letter-spacing="1.5">${safeBadge}</text>
  <text x="80" y="218" fill="#f1f5f9" font-family="system-ui, -apple-system, sans-serif" font-size="68" font-weight="700" letter-spacing="-1">${safeTitle}</text>
  <text x="80" y="276" fill="#cbd5e1" font-family="system-ui, -apple-system, sans-serif" font-size="28">${safeSub}</text>
  <text x="80" y="558" fill="#14b8a6" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="20">Every token has a life expectancy. Every prediction has a receipt.</text>
  <text x="1120" y="558" text-anchor="end" fill="#64748b" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="18">deadreckoning.elasticbanana.com</text>
</svg>`;
}

export async function handleWebRequest(request: Request, env: WebEnv): Promise<Response> {
  const url = new URL(request.url);
  const canonical = (env.CANONICAL_ORIGIN ?? "https://deadreckoning.elasticbanana.com").replace(
    /\/$/,
    "",
  );

  if (request.method !== "GET" && request.method !== "HEAD") {
    return withHeaders(
      JSON.stringify({ error: "method_not_allowed" }),
      405,
      "application/json; charset=utf-8",
      "no-store",
    );
  }

  // Public sanitized health endpoint (never exposes private tokens, DB IDs, or credentials)
  if (url.pathname === "/api/health") {
    const [live, edition] = await Promise.all([
      loadValidatedBundle(env, "live", url.origin),
      loadLicensedEdition(env),
    ]);
    return withHeaders(
      JSON.stringify(
        {
          service: "dead-reckoning-web",
          status: live.ok ? "ok" : "temporarily_unavailable",
          has_private_bindings: false,
          bindings: {
            assets: true,
            // No R2 binding: reads go over HTTPS to the public origin, so the Worker
            // holds no write, delete or list capability at all.
            publication_origin: Boolean(env.PUBLICATION_ORIGIN),
            publication_write_capable_binding: false,
            private_ingestion_database: false,
            private_forecasting_database: false,
          },
          publication_boundary: "fail_closed_v2_read_only_origin",
          live_bundle_valid: live.ok,
          publication_freshness: live.ok ? (live.freshness ?? null) : null,
          licensed_edition: {
            status: edition.ok ? "live_authorized" : "temporarily_unavailable",
            error: edition.ok ? null : edition.error,
            artifact_id: edition.ok ? String(edition.edition.artifact_id ?? "") : null,
            age_seconds: edition.ok ? edition.ageSeconds : null,
            sha256: edition.ok ? edition.sha256 : null,
          },
          generated_at_utc: live.ok ? live.bundle.generated_at_utc : null,
        },
        null,
        2,
      ),
      live.ok ? 200 : 503,
      "application/json; charset=utf-8",
      "no-store",
    );
  }

  // Sanitized public snapshot API
  if (url.pathname === "/api/snapshot") {
    const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
    const loaded = await loadValidatedBundle(env, mode, url.origin);
    if (!loaded.ok) {
      return withHeaders(
        JSON.stringify({
          presentation_mode: "temporarily_unavailable",
          error: loaded.error,
          message: "Public publication artifact failed fail-closed validation or is unavailable.",
        }),
        503,
        "application/json; charset=utf-8",
        "no-store",
      );
    }
    let body: Record<string, unknown> = loaded.freshness
      ? { ...loaded.bundle, publication_freshness: loaded.freshness }
      : { ...loaded.bundle };
    if (mode === "live") {
      // The licensed research edition is a separate artifact with its own manifest,
      // freshness bound and validation. It is merged only after it passes on its own
      // terms; a stale or invalid edition degrades to independent-only, never to a
      // fabricated panel.
      const edition = await loadLicensedEdition(env);
      body = edition.ok
        ? {
            ...mergeEdition(loaded.bundle, edition.edition, edition.sha256, edition.ageSeconds),
            publication_freshness: loaded.freshness ?? null,
          }
        : {
            ...body,
            licensed_edition_status: {
              presentation_mode: "temporarily_unavailable",
              error: edition.error,
            },
          };
    }
    return withHeaders(
      JSON.stringify(body, null, 2),
      200,
      "application/json; charset=utf-8",
      mode === "demo" ? "public, max-age=300" : "public, max-age=60",
    );
  }

  // Sanitized public receipts endpoint
  if (url.pathname === "/api/receipts") {
    const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
    const loaded = await loadValidatedBundle(env, mode, url.origin);
    if (!loaded.ok) {
      return withHeaders(
        JSON.stringify({ presentation_mode: "temporarily_unavailable", error: loaded.error }),
        503,
        "application/json; charset=utf-8",
        "no-store",
      );
    }
    return withHeaders(
      JSON.stringify(
        {
          schema_version: loaded.bundle.schema_version,
          presentation_mode: loaded.bundle.presentation_mode,
          generated_at_utc: loaded.bundle.generated_at_utc,
          receipt_book: loaded.bundle.panels.receipt_book,
        },
        null,
        2,
      ),
      200,
      "application/json; charset=utf-8",
      "public, max-age=60",
    );
  }

  // Licensed CoinGecko aggregate research edition (validated separately)
  if (url.pathname === "/api/research") {
    const edition = await loadLicensedEdition(env);
    if (!edition.ok) {
      return withHeaders(
        JSON.stringify({
          presentation_mode: "temporarily_unavailable",
          error: edition.error,
          message:
            "Licensed research edition is unavailable or failed validation; independent evidence is unaffected.",
        }),
        503,
        "application/json; charset=utf-8",
        "no-store",
      );
    }
    return withHeaders(
      JSON.stringify(
        {
          ...edition.edition,
          publication_freshness: {
            age_seconds: edition.ageSeconds,
            sha256: edition.sha256,
            source: "licensed_edition",
          },
        },
        null,
        2,
      ),
      200,
      "application/json; charset=utf-8",
      "public, max-age=60",
    );
  }

  // Sanitized Daily Reckoning editions endpoint
  if (url.pathname === "/api/editions") {
    const mode = url.searchParams.get("mode") === "demo" ? "demo" : "live";
    const loaded = await loadValidatedBundle(env, mode, url.origin);
    if (!loaded.ok) {
      return withHeaders(
        JSON.stringify({ presentation_mode: "temporarily_unavailable", error: loaded.error }),
        503,
        "application/json; charset=utf-8",
        "no-store",
      );
    }
    return withHeaders(
      JSON.stringify(
        {
          schema_version: loaded.bundle.schema_version,
          presentation_mode: loaded.bundle.presentation_mode,
          generated_at_utc: loaded.bundle.generated_at_utc,
          daily_reckoning: loaded.bundle.panels.daily_reckoning,
        },
        null,
        2,
      ),
      200,
      "application/json; charset=utf-8",
      "public, max-age=120",
    );
  }

  // Dynamic Open Graph social card SVG
  if (url.pathname === "/og/card.svg") {
    const section = url.searchParams.get("section") ?? "observatory";
    const titles: Record<string, [string, string, string]> = {
      observatory: ["DEAD RECKONING", "The Solana Market Ecology Observatory", "OBSERVATORY"],
      atlas: ["LIFECYCLE ATLAS", "Cohort Survival, Transitions & Distress", "SURVIVAL ATLAS"],
      "proof-of-signal": [
        "PROOF OF SIGNAL",
        "AI Agents vs. Statistical Models on Frozen Evidence",
        "BENCHMARK",
      ],
      receipts: ["RECEIPT BOOK", "Independent Cryptographic Forecast Verification", "SOLANA MEMO V2"],
      "daily-reckoning": [
        "THE DAILY RECKONING",
        "Dated Solana Market Ecology Research Dispatches",
        "PUBLICATION",
      ],
      methodology: [
        "UNDER THE HOOD",
        "Observational Protocol, Censoring & Data Governance",
        "METHODOLOGY",
      ],
    };
    const [t, s, b] = titles[section] ?? titles.observatory;
    return withHeaders(buildOgCardSvg(t, s, b), 200, "image/svg+xml; charset=utf-8", "public, max-age=3600");
  }

  // RSS 2.0 Feed for The Daily Reckoning
  if (url.pathname === "/rss.xml") {
    const live = await loadValidatedBundle(env, "live", url.origin);
    const demo = await loadValidatedBundle(env, "demo", url.origin);
    const liveEds =
      live.ok && Array.isArray(live.bundle.panels.daily_reckoning?.editions)
        ? (live.bundle.panels.daily_reckoning.editions as Record<string, unknown>[])
        : [];
    const demoEds =
      demo.ok && Array.isArray(demo.bundle.panels.daily_reckoning?.editions)
        ? (demo.bundle.panels.daily_reckoning.editions as Record<string, unknown>[])
        : [];
    const items = (liveEds.length > 0 ? liveEds : demoEds)
      .map((ed) => {
        const link = `${canonical}/daily-reckoning/${xmlEscape(String(ed.slug ?? ""))}`;
        return `    <item>
      <title>${xmlEscape(String(ed.title ?? "The Daily Reckoning"))}</title>
      <link>${link}</link>
      <guid isPermaLink="true">${link}</guid>
      <pubDate>${new Date(String(ed.published_at_utc ?? new Date().toISOString())).toUTCString()}</pubDate>
      <description>${xmlEscape(String(ed.summary ?? ""))}</description>
    </item>`;
      })
      .join("\n");
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>The Daily Reckoning — Elastic Banana Research</title>
    <link>${canonical}/daily-reckoning</link>
    <atom:link href="${canonical}/rss.xml" rel="self" type="application/rss+xml"/>
    <description>Dated Solana Market Ecology research dispatches and Proof of Signal benchmarks.</description>
    <language>en-us</language>
${items}
  </channel>
</rss>`;
    return withHeaders(rss, 200, "application/rss+xml; charset=utf-8", "public, max-age=300");
  }

  // Sitemap XML
  if (url.pathname === "/sitemap.xml") {
    const routes = [
      "/",
      "/atlas",
      "/proof-of-signal",
      "/receipts",
      "/daily-reckoning",
      "/daily-reckoning/2026-12-01",
      "/methodology",
    ];
    const entries = routes
      .map(
        (r) => `  <url>
    <loc>${canonical}${r}</loc>
    <changefreq>hourly</changefreq>
  </url>`,
      )
      .join("\n");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</urlset>`;
    return withHeaders(xml, 200, "application/xml; charset=utf-8", "public, max-age=3600");
  }

  // Robots.txt
  if (url.pathname === "/robots.txt") {
    const txt = `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${canonical}/sitemap.xml\n`;
    return withHeaders(txt, 200, "text/plain; charset=utf-8", "public, max-age=3600");
  }

  // Block direct unvalidated fetches of /bundles/*.json so every data read goes through /api/*
  if (url.pathname.startsWith("/bundles/") || url.pathname.startsWith("/data/")) {
    return withHeaders(
      JSON.stringify({ error: "use_validated_api_endpoint" }),
      403,
      "application/json; charset=utf-8",
      "no-store",
    );
  }

  // Static assets & SPA fallback with security headers
  const assetPaths = ["/styles.css", "/js/app.js", "/js/crypto.js", "/js/charts.js"];
  const assetPath = assetPaths.includes(url.pathname) ? url.pathname : "/";
  const assetResp = await env.ASSETS.fetch(new Request(new URL(assetPath, url.origin), request));
  const headers = new Headers(assetResp.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(assetResp.body, {
    status: assetResp.status,
    statusText: assetResp.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: WebEnv): Promise<Response> {
    return handleWebRequest(request, env);
  },
};
