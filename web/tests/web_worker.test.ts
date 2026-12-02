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

  // 2. Licensed observations without grant_reference -> reject
  const licensed = structuredClone(validLive);
  licensed.evidence_classification = "licensed_observations";
  assert.throws(() => validatePublicArtifact(licensed), /publication_restricted_without_grant/);

  // 3. Mixed-source artifact with licensed input without grant_reference -> reject
  const mixed = structuredClone(validLive);
  mixed.mixed_source_contributed = true;
  mixed.source_tiers = ["independently_sourced_evidence", "licensed_observations"];
  assert.throws(() => validatePublicArtifact(mixed), /publication_mixed_source_without_grant/);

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
