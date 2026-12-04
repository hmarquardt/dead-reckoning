import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { verifyReceiptLocally } from "../public/js/crypto.js";
import { type WebEnv, handleWebRequest } from "../src/index.ts";
import { validatePublicArtifact } from "../src/publication.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, "..", "public");

function makeMockAssets(overrides?: Record<string, string>): Fetcher {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (overrides && u.pathname in overrides) {
        return new Response(overrides[u.pathname], {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const rel = u.pathname === "/" ? "index.html" : u.pathname.replace(/^\/+/, "");
      try {
        const buf = readFileSync(join(PUBLIC_DIR, rel));
        const ct = rel.endsWith(".json")
          ? "application/json"
          : rel.endsWith(".css")
            ? "text/css"
            : rel.endsWith(".js")
              ? "text/javascript"
              : "text/html";
        return new Response(buf, { status: 200, headers: { "Content-Type": ct } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  } as unknown as Fetcher;
}


/** Stand-in for the publication bucket's public read-only origin. */
function stubPublicationOrigin(stored: () => Record<string, unknown> | null) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (!url.origin.startsWith("https://pub.example")) {
      throw new Error(`unexpected_origin:${url.origin}`);
    }
    const obj = stored();
    if (obj === null) return new Response("missing", { status: 404 });
    if (url.pathname === "/publication/live-bundle.json") {
      return new Response(JSON.stringify(obj), { status: 200 });
    }
    if (url.pathname === "/publication/manifest.json") {
      const body = JSON.stringify(obj);
      return new Response(
        JSON.stringify({
          artifact_id: (obj as Record<string, unknown>).artifact_id,
          sha256: createHash("sha256").update(body).digest("hex"),
          bytes: body.length,
          generated_at_utc: (obj as Record<string, unknown>).generated_at_utc,
        }),
        { status: 200 },
      );
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

test("validatePublicArtifact fails closed on credentials, restricted data, and mixed sources", () => {
  const validLive = JSON.parse(readFileSync(join(PUBLIC_DIR, "bundles", "live-bundle.json"), "utf-8"));
  assert.equal(validatePublicArtifact(validLive).presentation_mode, "live_authorized");

  // 1. Forbidden secret/credential key nested anywhere -> reject
  const withSecret = structuredClone(validLive);
  withSecret.panels.observatory.coingecko_api_key = "leak";
  assert.throws(() => validatePublicArtifact(withSecret), /publication_forbidden_keys/);

  // 2. Raw licensed observations are never publishable, grant or not.
  const licensed = structuredClone(validLive);
  licensed.evidence_classification = "licensed_observations";
  assert.throws(
    () => validatePublicArtifact(licensed),
    /publication_raw_licensed_observations/,
  );

  // 3. Mixed-source artifact claiming restricted derivatives without the recorded
  //    owner interpretation -> reject.
  const mixed = structuredClone(validLive);
  mixed.mixed_source_contributed = true;
  mixed.source_tiers = ["independently_sourced_evidence", "restricted_derivatives"];
  assert.throws(() => validatePublicArtifact(mixed), /publication_restricted_without_grant/);

  // 4. Unapproved artifact -> reject
  const unapproved = structuredClone(validLive);
  unapproved.publication_authorization.approved = false;
  assert.throws(() => validatePublicArtifact(unapproved), /publication_not_approved/);
});

test("dead-reckoning-web serves validated APIs, RSS, sitemap, robots, OG SVG & blocks direct /data", async () => {
  const env: WebEnv = {
    ASSETS: makeMockAssets(),
    CANONICAL_ORIGIN: "https://deadreckoning.elasticbanana.com",
    // The bundled fallback is dated 2026-12-01, so the freshness bound is widened here;
    // the bound itself is exercised by the dedicated staleness test below.
    PUBLICATION_MAX_AGE_S: "999999999",
  };

  // Live & Demo snapshots succeed with strict security headers
  const rLive = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=live"), env);
  assert.equal(rLive.status, 200);
  assert.equal(rLive.headers.get("X-Frame-Options"), "DENY");
  assert.equal(rLive.headers.get("X-Content-Type-Options"), "nosniff");
  assert.ok((rLive.headers.get("Content-Security-Policy") || "").includes("default-src 'self'"));
  const liveJson = (await rLive.json()) as Record<string, unknown>;
  assert.equal(liveJson.presentation_mode, "live_authorized");

  const rDemo = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=demo"), env);
  assert.equal(rDemo.status, 200);
  const demoJson = (await rDemo.json()) as Record<string, unknown>;
  assert.equal(demoJson.presentation_mode, "synthetic_demo");

  // Direct /bundles/*.json fetch blocked (403) so nothing bypasses fail-closed validation
  const rDirect = await handleWebRequest(new Request("https://preview.local/bundles/live-bundle.json"), env);
  assert.equal(rDirect.status, 403);

  // Health, RSS, Sitemap, Robots, OG SVG
  const rHealth = await handleWebRequest(new Request("https://preview.local/api/health"), env);
  assert.equal(rHealth.status, 200);
  const hJson = (await rHealth.json()) as Record<string, unknown>;
  assert.equal(hJson.has_private_bindings, false);

  const rRss = await handleWebRequest(new Request("https://preview.local/rss.xml"), env);
  assert.equal(rRss.status, 200);
  assert.ok((await rRss.text()).includes("<rss version=\"2.0\""));

  const rSite = await handleWebRequest(new Request("https://preview.local/sitemap.xml"), env);
  assert.equal(rSite.status, 200);
  assert.ok((await rSite.text()).includes("https://deadreckoning.elasticbanana.com/atlas"));

  const rRobots = await handleWebRequest(new Request("https://preview.local/robots.txt"), env);
  assert.equal(rRobots.status, 200);
  assert.ok((await rRobots.text()).includes("Sitemap: https://deadreckoning.elasticbanana.com/sitemap.xml"));

  const rOg = await handleWebRequest(new Request("https://preview.local/og/card.svg?section=proof-of-signal"), env);
  assert.equal(rOg.status, 200);
  assert.ok((await rOg.text()).includes("PROOF OF SIGNAL"));

  // Corrupted artifact fails closed with HTTP 503
  const badEnv: WebEnv = {
    ASSETS: makeMockAssets({ "/bundles/live-bundle.json": JSON.stringify({ api_key: "oops" }) }),
    PUBLICATION_MAX_AGE_S: "999999999",
  };
  const rFail = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=live"), badEnv);
  assert.equal(rFail.status, 503);
  const failBody = (await rFail.json()) as Record<string, unknown>;
  assert.equal(failBody.presentation_mode, "temporarily_unavailable");
});

test("client-side Web Crypto receipt verifier passes authentic demo receipts and catches +1 ppm tamper", async () => {
  const demo = JSON.parse(readFileSync(join(PUBLIC_DIR, "bundles", "demo-bundle.json"), "utf-8"));
  const commits = demo.panels.receipt_book.commitments as Record<string, unknown>[];
  assert.ok(commits.length >= 1);

  for (const receipt of commits.slice(0, 4)) {
    const okRes = await verifyReceiptLocally(receipt);
    assert.equal(okRes.ok, true, `Expected valid receipt ${String(receipt.challenge_id)}`);
  }

  // Mutate probability by 1 ppm -> must FAIL digest & Merkle checks
  const tampered = structuredClone(commits[0]);
  tampered.probability_ppm = Number(tampered.probability_ppm) + 1;
  const badRes = await verifyReceiptLocally(tampered);
  assert.equal(badRes.ok, false);
});

test("published artifact from the read-only public origin takes precedence and fails closed", async () => {
  const live = JSON.parse(readFileSync(join(PUBLIC_DIR, "bundles", "live-bundle.json"), "utf-8"));
  let published: Record<string, unknown> | null = structuredClone(live) as Record<string, unknown>;
  published.artifact_id = "independent-public-2026-12-02T01";
  published.system_health = { publication: { status: "ok" } };

  const restore = stubPublicationOrigin(() => published);
  try {
    const env: WebEnv = {
      ASSETS: makeMockAssets(),
      PUBLICATION_ORIGIN: "https://pub.example",
      PUBLICATION_MAX_AGE_S: "999999999",
    };
    const rPub = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=live"), env);
    assert.equal(rPub.status, 200);
    const pubJson = (await rPub.json()) as Record<string, unknown>;
    assert.equal(pubJson.artifact_id, "independent-public-2026-12-02T01");
    const fresh = pubJson.publication_freshness as Record<string, unknown>;
    assert.equal(fresh.stale, false);
    assert.match(String(fresh.sha256), /^[0-9a-f]{64}$/);

    // A published artifact carrying a credential key is never served (503, not the static bundle).
    const tainted = structuredClone(live) as Record<string, unknown>;
    tainted.dr_forecast_token = "leak";
    published = tainted;
    const rTainted = await handleWebRequest(
      new Request("https://preview.local/api/snapshot?mode=live"),
      env,
    );
    assert.equal(rTainted.status, 503);
    assert.equal(
      ((await rTainted.json()) as Record<string, unknown>).presentation_mode,
      "temporarily_unavailable",
    );

    // Demo mode never reads the publication origin.
    published = null;
    const rDemo = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=demo"), env);
    assert.equal(rDemo.status, 200);
    assert.equal(
      ((await rDemo.json()) as Record<string, unknown>).presentation_mode,
      "synthetic_demo",
    );
  } finally {
    restore();
  }
});

test("a stale or manifest-inconsistent published artifact is not served as live", async () => {
  const live = JSON.parse(readFileSync(join(PUBLIC_DIR, "bundles", "live-bundle.json"), "utf-8"));
  let published: Record<string, unknown> | null = structuredClone(live);
  const restore = stubPublicationOrigin(() => published);
  try {
    // The bundled fixture is dated 2026-12-01, so a 60s freshness bound must reject it.
    const staleEnv: WebEnv = {
      ASSETS: makeMockAssets(),
      PUBLICATION_ORIGIN: "https://pub.example",
      PUBLICATION_MAX_AGE_S: "60",
    };
    const rStale = await handleWebRequest(
      new Request("https://preview.local/api/snapshot?mode=live"),
      staleEnv,
    );
    assert.equal(rStale.status, 503);
    assert.match(String(((await rStale.json()) as Record<string, unknown>).error), /publication_stale/);

    const healthStale = await handleWebRequest(new Request("https://preview.local/api/health"), staleEnv);
    assert.equal(healthStale.status, 503);

    // Freshness is irrelevant if the bytes disagree with the manifest, so serve a
    // body whose digest cannot match and require a closed failure.
    const freshEnv: WebEnv = {
      ASSETS: makeMockAssets(),
      PUBLICATION_ORIGIN: "https://pub.example",
      PUBLICATION_MAX_AGE_S: "999999999",
    };
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname.endsWith("manifest.json")) {
        return new Response(
          JSON.stringify({ artifact_id: "other", sha256: "0".repeat(64) }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(published), { status: 200 });
    }) as typeof fetch;
    try {
      const rInconsistent = await handleWebRequest(
        new Request("https://preview.local/api/snapshot?mode=live"),
        freshEnv,
      );
      assert.equal(rInconsistent.status, 503);
      assert.match(
        String(((await rInconsistent.json()) as Record<string, unknown>).error),
        /publication_manifest_inconsistent/,
      );
    } finally {
      globalThis.fetch = original;
    }
    // The bundled fallback obeys the same bound, so an unconfigured origin cannot serve
    // stale data as live.
    const fallback = await handleWebRequest(
      new Request("https://preview.local/api/snapshot?mode=live"),
      { ASSETS: makeMockAssets(), PUBLICATION_MAX_AGE_S: "60" },
    );
    assert.equal(fallback.status, 503);
    assert.match(String(((await fallback.json()) as Record<string, unknown>).error), /publication_stale/);
  } finally {
    restore();
  }
});

test("read-only origin rejects demo, unknown lineage, self-issued grant and missing object", async () => {
  const read = (mode: string) => JSON.parse(readFileSync(join(PUBLIC_DIR, "bundles", mode + "-bundle.json"), "utf8"));
  const cases: (Record<string, unknown> | null)[] = [
    read("demo"),
    { ...read("live"), source_tiers: ["unknown"] },
    {
      ...read("live"),
      source_tiers: ["restricted_derivatives"],
      publication_authorization: { approved: true, grant_reference: "self" },
    },
    null,
  ];
  for (const obj of cases) {
    const restore = stubPublicationOrigin(() => obj);
    try {
      const env: WebEnv = {
        ASSETS: makeMockAssets(),
        PUBLICATION_ORIGIN: "https://pub.example",
        PUBLICATION_MAX_AGE_S: "999999999",
      };
      assert.equal(
        (await handleWebRequest(new Request("https://preview.local/api/snapshot"), env)).status,
        503,
      );
    } finally {
      restore();
    }
  }
});

test("calibration whiskers display source Wilson limits", async () => {
  const {renderCalibrationSvg} = await import("../public/js/charts.js");
  const chart = renderCalibrationSvg({bins: [{bin: "a", n: 4, mean_predicted: .5, empirical_rate: .5, ci:{ci_low:.15,ci_high:.85}}]}, "model", "cal");
  assert.ok(chart.includes("0.150–0.850"));
});


function makeEdition() {
  return {
    schema_version: "public-edition/v1.0",
    artifact_id: "licensed-edition-2026-12-02",
    edition_date_utc: "2026-12-02",
    generated_at_utc: new Date().toISOString(),
    provenance_tier: "licensed_derived_aggregates",
    evidence_classification: "restricted_derivatives",
    source_tiers: ["restricted_derivatives"],
    mixed_source_contributed: false,
    presentation_mode: "live_authorized",
    methodology_version: "observatory/phase4.2-worker-aggregates",
    publication_authorization: {
      approved: true,
      scope: "dated_attributed_aggregate_research",
      grant_reference: "coingecko-support-ticket-26850-owner-approved-interpretation",
      authority_source: "owner_approved_interpretation",
      explicit_written_approval_claimed: false,
      coingecko_licensing_status: "ticket_26850_owner_interpretation",
    },
    licensing: {
      preserved_restrictions: [
        "raw_data_redistribution",
        "llm_training_on_licensed_observations",
        "external_ai_transfer_of_licensed_evidence",
        "permanent_blockchain_commitment_of_licensed_data",
        "live_ai_inference_spending",
        "mainnet_transaction_expenditure",
      ],
    },
    attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal",
    panels: {
      licensed_research: {
        presentation_mode: "live_authorized",
        evidence_classification: "restricted_derivatives",
        aggregate_only: true,
        attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal",
        lifecycle_distribution: { stable: 3, distressed: 1 },
        population: { monitored_pools: 4, total_pools: 10, distinct_base_mints: 4 },
      },
    },
  } as Record<string, unknown>;
}

function stubOriginWithEdition(edition: Record<string, unknown> | null) {
  const live = JSON.parse(readFileSync(join(PUBLIC_DIR, "bundles", "live-bundle.json"), "utf-8"));
  const original = globalThis.fetch;
  // One stable serialization *and one stable timestamp*, so the served bytes and the
  // manifest digest agree even when the two fetches straddle a millisecond boundary.
  // (Re-stamping inside the handler made this test flaky under load.)
  const stamp = new Date().toISOString();
  const editionBody =
    edition === null ? null : JSON.stringify({ ...edition, generated_at_utc: stamp });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.pathname.endsWith("live-bundle.json")) {
      return new Response(JSON.stringify(live), { status: 200 });
    }
    if (url.pathname.endsWith("publication/manifest.json")) {
      const body = JSON.stringify(live);
      return new Response(
        JSON.stringify({
          artifact_id: live.artifact_id,
          sha256: createHash("sha256").update(body).digest("hex"),
        }),
        { status: 200 },
      );
    }
    if (url.pathname.endsWith("licensed-edition.json")) {
      if (editionBody === null) return new Response("missing", { status: 404 });
      return new Response(editionBody, { status: 200 });
    }
    if (url.pathname.endsWith("licensed-manifest.json")) {
      if (editionBody === null) return new Response("missing", { status: 404 });
      return new Response(
        JSON.stringify({
          artifact_id: edition?.artifact_id,
          sha256: createHash("sha256").update(editionBody).digest("hex"),
        }),
        { status: 200 },
      );
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}


test("licensed research edition is served, merged, and attributed under the owner interpretation", async () => {
  const restore = stubOriginWithEdition(makeEdition());
  try {
    const env: WebEnv = {
      ASSETS: makeMockAssets(),
      PUBLICATION_ORIGIN: "https://pub.example",
      PUBLICATION_MAX_AGE_S: "999999999",
      PUBLICATION_EDITION_MAX_AGE_S: "999999999",
    };
    const res = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=live"), env);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    const panels = body.panels as Record<string, Record<string, unknown>>;
    assert.ok(panels.licensed_research, "licensed panel must be present");
    assert.equal(panels.licensed_research.aggregate_only, true);
    assert.equal(body.mixed_source_contributed, true);
    assert.ok((body.source_tiers as string[]).includes("restricted_derivatives"));
    const edition = body.licensed_edition as Record<string, unknown>;
    assert.equal(edition.authority_source, "owner_approved_interpretation");
    assert.equal(edition.explicit_written_approval_claimed, false);
    assert.match(String(edition.sha256), /^[0-9a-f]{64}$/);

    const rResearch = await handleWebRequest(new Request("https://preview.local/api/research"), env);
    assert.equal(rResearch.status, 200);
    const research = (await rResearch.json()) as Record<string, unknown>;
    assert.equal(research.evidence_classification, "restricted_derivatives");

    const rHealth = await handleWebRequest(new Request("https://preview.local/api/health"), env);
    const health = (await rHealth.json()) as Record<string, unknown>;
    assert.equal((health.licensed_edition as Record<string, unknown>).status, "live_authorized");
  } finally {
    restore();
  }
});

test("a missing or leaking licensed edition degrades to independent-only, never fabricates", async () => {
  const env: WebEnv = {
    ASSETS: makeMockAssets(),
    PUBLICATION_ORIGIN: "https://pub.example",
    PUBLICATION_MAX_AGE_S: "999999999",
    PUBLICATION_EDITION_MAX_AGE_S: "999999999",
  };

  const restoreMissing = stubOriginWithEdition(null);
  try {
    const res = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=live"), env);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal((body.panels as Record<string, unknown>).licensed_research, undefined);
    assert.equal(body.mixed_source_contributed, false);
    assert.equal(
      (body.licensed_edition_status as Record<string, unknown>).presentation_mode,
      "temporarily_unavailable",
    );
  } finally {
    restoreMissing();
  }

  const leaky = makeEdition();
  (leaky.panels as Record<string, Record<string, unknown>>).licensed_research.example_pool =
    "So11111111111111111111111111111111111111112";
  const restoreLeaky = stubOriginWithEdition(leaky);
  try {
    const res = await handleWebRequest(new Request("https://preview.local/api/snapshot?mode=live"), env);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal((body.panels as Record<string, unknown>).licensed_research, undefined);
  } finally {
    restoreLeaky();
  }
});

/**
 * 2026-12-04 presentation integrity: inline SVG favicon and CFLab analytics.
 *
 * Both are static-presentation concerns, so they are pinned here rather than in a
 * browser suite: the favicon must stay self-contained (no extra request, no text)
 * and the analytics integration must reuse the shared CFLab collector with the
 * registered site id, allowed by exactly the two CSP hosts it needs.
 */
test("serves a self-contained inline SVG favicon with no extra request", () => {
  const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
  const icon = html.match(/<link rel="icon"[^>]*href="([^"]+)"/);
  assert.ok(icon, "index.html must declare a favicon");
  const href = icon![1];
  assert.ok(href.startsWith("data:image/svg+xml,"), "favicon must be an inline SVG data URI");
  const svg = decodeURIComponent(href.slice("data:image/svg+xml,".length));
  assert.ok(svg.startsWith("<svg"), "decoded payload must be SVG");
  assert.ok(!/<text/i.test(svg), "favicon must not contain text");
  assert.ok(!/href="http/.test(svg), "favicon must not reference external assets");
  assert.match(svg, /#0b1220/, "dark observatory tile background");
  assert.match(svg, /#5eead4|#2dd4bf/, "teal sweep/crosshair accent");
  assert.match(svg, /viewBox="0 0 32 32"/, "square 32x32 viewport scales to 16x16");
  // No asset file is added: the only favicon is the inline URI.
  assert.ok(!html.includes("/favicon.ico"));
});

test("loads the shared CFLab collector and permits it in the CSP", async () => {
  const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
  const script = html.match(/<script[^>]*src="https:\/\/analytics\.aismallbizguru\.com\/script\.js"[^>]*>/);
  assert.ok(script, "index.html must load the CFLab collector");
  const site = script![0].match(/data-site="(as_[A-Za-z0-9]{22})"/);
  assert.ok(site, "collector must carry the registered site id");

  const env: WebEnv = {
    ASSETS: makeMockAssets({ "/": html }),
    PUBLICATION_R2: undefined as never,
    CANONICAL_ORIGIN: "https://deadreckoning.elasticbanana.com",
  } as unknown as WebEnv;
  const res = await handleWebRequest(new Request("https://deadreckoning.elasticbanana.com/"), env);
  const csp = res.headers.get("content-security-policy") || "";
  assert.match(csp, /script-src[^;]*https:\/\/analytics\.aismallbizguru\.com/);
  assert.match(csp, /connect-src[^;]*https:\/\/analytics\.aismallbizguru\.com/);
  assert.match(csp, /img-src[^;]*data:/);
  // Cloudflare's own beacon stays allowed; nothing else is added.
  assert.match(csp, /script-src[^;]*https:\/\/static\.cloudflareinsights\.com/);
});

test("analytics events stay minimal and never carry licensed or evidence fields", () => {
  const app = readFileSync(join(PUBLIC_DIR, "js", "app.js"), "utf-8");
  for (const name of [
    "section_view",
    "mode_change",
    "benchmark_click",
    "receipt_verify",
    "receipt_tamper_test",
    "outbound_click",
    "rss_click",
    "edition_open",
  ]) {
    assert.ok(app.includes(`track("${name}"`), `app.js must emit ${name}`);
  }
  // The adapter must be a no-op when the collector is absent or blocked.
  assert.match(app, /function track\(name, props\)/);
  assert.match(app, /if \(!lib \|\| typeof lib\.track !== "function"\) return;/);
  const analyticsBlock = app.slice(app.indexOf("function initAnalytics"), app.indexOf("function init()"));
  for (const forbidden of ["evidence", "probability", "pool", "mint", "signature", "observations"]) {
    assert.ok(
      !analyticsBlock.includes(forbidden),
      `analytics payloads must not reference ${forbidden}`,
    );
  }
});

/**
 * 2026-12-04 presentation work: server-rendered per-route social metadata, real PNG
 * cards, permanent edition URLs and the seventh navigation destination.
 */
test("serves route-specific Open Graph and Twitter metadata with absolute PNG cards", async () => {
  const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
  const cases: [string, string][] = [
    ["/", "observatory"],
    ["/atlas", "atlas"],
    ["/proof-of-signal", "proof-of-signal"],
    ["/receipts", "receipts"],
    ["/daily-reckoning", "daily-reckoning"],
    ["/methodology", "methodology"],
    ["/about", "about"],
  ];
  const env: WebEnv = {
    ASSETS: makeMockAssets({ "/": html }),
    CANONICAL_ORIGIN: "https://deadreckoning.elasticbanana.com",
  } as unknown as WebEnv;
  for (const [route, card] of cases) {
    const res = await handleWebRequest(
      new Request(`https://deadreckoning.elasticbanana.com${route}`),
      env,
    );
    assert.equal(res.status, 200, `${route} must render HTML`);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const body = await res.text();
    const image = `https://deadreckoning.elasticbanana.com/og/${card}.png?v=`;
    assert.ok(body.includes(image), `${route} must advertise ${card}.png`);
    assert.ok(body.includes('property="og:image:width" content="1200"'), "og:image:width");
    assert.ok(body.includes('property="og:image:height" content="630"'), "og:image:height");
    assert.ok(body.includes('name="twitter:card" content="summary_large_image"'), "twitter card");
    assert.ok(body.includes('property="og:image:type" content="image/png"'), "png type");
    assert.ok(body.includes(`rel="canonical" href="https://deadreckoning.elasticbanana.com${route}`));
    assert.ok(!body.includes("card.svg"), `${route} must not advertise the SVG card`);
    assert.ok(body.includes("og:image:alt"), "alt text for crawlers");
  }

  // An edition date with no registry record is a soft 404: the canonical URL is kept, but
  // the page is marked noindex and falls back to the section card rather than advertising
  // a card for an edition that does not exist.
  const unknown = await handleWebRequest(
    new Request("https://deadreckoning.elasticbanana.com/daily-reckoning/2099-01-01"),
    env,
  );
  const unknownBody = await unknown.text();
  assert.ok(unknownBody.includes('name="robots" content="noindex, follow"'));
  assert.ok(unknownBody.includes("/og/daily-reckoning.png?v="));
  assert.ok(
    unknownBody.includes(
      'rel="canonical" href="https://deadreckoning.elasticbanana.com/daily-reckoning/2099-01-01"',
    ),
  );
});

test("a published edition renders pinned Open Graph metadata from the registry", async () => {
  const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
  const record = {
    slug: "2026-12-04",
    title: "Most liquidity halvings are not withdrawals",
    summary: "47 apparent crashes decomposed into repricing, zero and near-zero reserves.",
    published_at_utc: "2026-12-04T16:00:49Z",
    revision: "v1.1",
    synthetic_draft: false,
    headline: "47 apparent crashes",
    revisions: 2,
    content_hash: "abc",
    card_version: 2,
    first_seen_utc: "2026-12-04T16:05:00Z",
    card_updated_utc: "2026-12-05T09:30:00Z",
    source: "bundle",
  };
  const kv = {
    async get(key: string, type?: string) {
      if (key !== "editions/index.json") return null;
      return type === "json" ? [record] : JSON.stringify([record]);
    },
    async put() {},
  };
  const env = {
    ASSETS: makeMockAssets({ "/": html }),
    CANONICAL_ORIGIN: "https://deadreckoning.elasticbanana.com",
    EDITIONS: kv,
  } as unknown as WebEnv;

  const res = await handleWebRequest(
    new Request("https://deadreckoning.elasticbanana.com/daily-reckoning/2026-12-04"),
    env,
  );
  const body = await res.text();
  // Pinned, immutable card for the current content version: a correction changes this URL
  // and leaves the article URL untouched.
  assert.ok(
    body.includes('content="https://deadreckoning.elasticbanana.com/og/edition-2026-12-04-v2.png"'),
  );
  assert.ok(
    body.includes(
      'rel="canonical" href="https://deadreckoning.elasticbanana.com/daily-reckoning/2026-12-04"',
    ),
  );
  assert.ok(body.includes(record.title));
  assert.ok(body.includes(record.summary));
  assert.ok(!body.includes("noindex"), "a published edition is indexable");
});

test("serves real PNG cards with a long cache and rejects unknown slugs", async () => {
  // Real PNG bytes from the committed card, served through a byte-accurate fetcher.
  const png = readFileSync(join(PUBLIC_DIR, "og", "observatory.png"));
  const byteAssets = {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (u.pathname === "/og/observatory.png") {
        return new Response(new Uint8Array(png), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return new Response("missing", { status: 404 });
    },
  } as unknown as Fetcher;
  const env: WebEnv = {
    ASSETS: byteAssets,
    CANONICAL_ORIGIN: "https://deadreckoning.elasticbanana.com",
  } as unknown as WebEnv;
  const ok = await handleWebRequest(
    new Request("https://deadreckoning.elasticbanana.com/og/observatory.png"),
    env,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/png");
  assert.match(ok.headers.get("cache-control") ?? "", /immutable/);
  const bytes = new Uint8Array(await ok.arrayBuffer());
  assert.deepEqual(Array.from(bytes.slice(1, 4)), [0x50, 0x4e, 0x47], "PNG magic bytes");

  const bad = await handleWebRequest(
    new Request("https://deadreckoning.elasticbanana.com/og/not-a-card.png"),
    env,
  );
  assert.equal(bad.status, 404);
});

test("index.html exposes seven primary destinations and a hackathon acknowledgement", () => {
  const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf-8");
  const nav = html.slice(html.indexOf('class="primary-nav"'), html.indexOf("</nav>"));
  const links = [...nav.matchAll(/data-nav="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, [
    "/",
    "/atlas",
    "/proof-of-signal",
    "/receipts",
    "/daily-reckoning",
    "/methodology",
    "/about",
  ]);
  assert.ok(html.includes("footer-hackathon"));
  assert.ok(html.includes("Long Tail Hackathon"));
  assert.ok(/have not endorsed it and are not sponsors/.test(html), "explicit non-endorsement");
});
