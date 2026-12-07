/**
 * Licensed-edition source: the producer side of the publication contract.
 *
 * `worker/src/research.ts` (the licensed ingest Worker) publishes dated editions to its own
 * keys in the public bucket:
 *
 *   publication/editions/index.json     — ordered list of published dates
 *   publication/editions/<slug>.json    — one immutable, self-contained edition document
 *   publication/licensed-edition.json   — the latest edition (legacy single-key form)
 *
 * The observatory bundle (`publication/live-bundle.json`) is rebuilt from the independent
 * forecasting database only and therefore has no `daily_reckoning` panel. Reading editions
 * from the bundle was the broken half of the contract — this module reads them from the
 * licensed producer's keys instead.
 */

export interface LicensedEditionDocument {
  schema_version: string;
  slug: string;
  edition_date_utc: string;
  title: string;
  summary: string;
  published_at_utc: string;
  revision: string;
  revision_kind?: "initial" | "intraday_refresh" | "correction";
  is_corrected?: boolean;
  findings: string[];
  revisions: { version: string; at_utc: string; kind?: string; note: string }[];
  corrections?: unknown[];
  edition_corrections?: unknown[];
  limitations?: string[];
  provenance?: Record<string, unknown>;
}

const EDITIONS_INDEX_KEY = "publication/editions/index.json";
const LATEST_EDITION_KEY = "publication/licensed-edition.json";

function originOf(env: { PUBLICATION_ORIGIN?: string }, fallbackOrigin: string): string {
  return (env.PUBLICATION_ORIGIN ?? fallbackOrigin).replace(/\/+$/, "");
}

async function getJson(url: string, timeoutMs = 8000): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "dead-reckoning-web/1.0" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Accept the per-date document, or the legacy single-key artifact that nests it. */
function coerceDocument(raw: unknown): LicensedEditionDocument | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.slug === "string" && typeof r.title === "string") {
    return r as unknown as LicensedEditionDocument;
  }
  // Legacy artifact: panels.licensed_research.edition + research_digest.
  const panel = (r.panels as Record<string, unknown> | undefined)?.licensed_research as
    | Record<string, unknown>
    | undefined;
  const edition = panel?.edition as Record<string, unknown> | undefined;
  if (!edition || typeof edition.slug !== "string") return null;
  const digest = panel?.research_digest as Record<string, unknown> | null | undefined;
  const findings = Array.isArray(digest?.findings)
    ? (digest.findings as Record<string, unknown>[]).map((f) => String(f.headline ?? "")).filter(Boolean)
    : [];
  const corrections = Array.isArray(r.corrections) ? (r.corrections as unknown[]) : [];
  return {
    schema_version: String(r.schema_version ?? "public-edition/v1.0"),
    slug: String(edition.slug),
    edition_date_utc: String(edition.edition_date_utc ?? edition.slug),
    title: String(edition.title ?? `The Daily Reckoning · ${edition.slug}`),
    summary: String(edition.summary ?? ""),
    published_at_utc: String(r.generated_at_utc ?? edition.published_at_utc ?? ""),
    revision: String(edition.revision ?? "v1.0"),
    findings,
    revisions: [{ version: "v1.0", at_utc: String(r.generated_at_utc ?? ""), note: "Publisher edition artifact" }],
    corrections,
    limitations: Array.isArray(panel?.limitations) ? (panel.limitations as string[]) : [],
    provenance: { artifact_id: r.artifact_id, source: "licensed-edition" },
  };
}

/**
 * Every published licensed edition, newest first. Never throws: a missing or malformed
 * artifact yields an empty list, so a producer outage cannot break the public site.
 */
export async function loadLicensedEditions(
  env: { PUBLICATION_ORIGIN?: string },
  fallbackOrigin: string,
): Promise<LicensedEditionDocument[]> {
  const base = originOf(env, fallbackOrigin);
  const index = await getJson(`${base}/${EDITIONS_INDEX_KEY}`);
  const slugs: string[] = [];
  if (Array.isArray(index)) {
    for (const entry of index) {
      const slug = typeof entry === "string" ? entry : String((entry as Record<string, unknown>)?.slug ?? "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(slug)) slugs.push(slug);
    }
  } else if (index && typeof index === "object") {
    const editions = (index as Record<string, unknown>).editions;
    if (Array.isArray(editions)) {
      for (const entry of editions) {
        const slug = String((entry as Record<string, unknown>)?.slug ?? "");
        if (/^\d{4}-\d{2}-\d{2}$/.test(slug)) slugs.push(slug);
      }
    }
  }

  const documents: LicensedEditionDocument[] = [];
  for (const slug of [...new Set(slugs)]) {
    const doc = coerceDocument(await getJson(`${base}/publication/editions/${slug}.json`));
    if (doc) documents.push(doc);
  }
  if (documents.length === 0) {
    // No per-date index yet: fall back to the latest single-key edition so a fresh
    // deployment still surfaces the newest published edition immediately.
    const latest = coerceDocument(await getJson(`${base}/${LATEST_EDITION_KEY}`));
    if (latest) documents.push(latest);
  }
  return documents.sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
}
