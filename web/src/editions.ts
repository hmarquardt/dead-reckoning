/**
 * Edition registry logic — pure functions, no I/O.
 *
 * Publication flow this supports:
 *   1. the Python publisher puts a dated edition into the public bundle;
 *   2. `reconcileEditions()` (cron or on-demand) normalises it, hashes the public
 *      presentation fields and merges it into a durable registry;
 *   3. a content change bumps `card_version`, which changes the *pinned* card URL but
 *      never the permanent article URL;
 *   4. sitemap, RSS and Open Graph metadata all read the registry, so nothing has to be
 *      maintained by hand.
 */

import type { CardSpec } from "./cards.ts";

export type EditionRevisionKind = "initial" | "intraday_refresh" | "correction";

export interface EditionRecord {
  /** ISO date, also the permanent article slug. */
  slug: string;
  title: string;
  summary: string;
  published_at_utc: string;
  /** Publisher revision label, e.g. "v1.0". */
  revision: string;
  /** Semantic revision type: initial publication, routine intraday refresh, or explicit correction. */
  revision_kind?: EditionRevisionKind;
  /** True ONLY when an explicit editorial correction/erratum has been recorded for this edition. */
  corrected?: boolean;
  synthetic_draft: boolean;
  /** First published finding, used as the card accent line. */
  headline: string;
  /** Number of recorded revisions (initial + intraday refreshes + explicit corrections). */
  revisions: number;
  /** SHA-256 of the public presentation fields. */
  content_hash: string;
  /** 1-based; bumps on every substantive presentation change, pinning a new immutable card. */
  card_version: number;
  first_seen_utc: string;
  card_updated_utc: string;
  /** Which ingest produced the current record. */
  source: "bundle" | "registry";
}

export type EditionSeed = Omit<
  EditionRecord,
  "content_hash" | "card_version" | "first_seen_utc" | "card_updated_utc" | "source"
>;

const SLUG_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TITLE = 120;
const MAX_SUMMARY = 240;
const MAX_HEADLINE = 130;

/**
 * Patterns that must never reach a public image, meta tag or feed. Long base58 tokens and
 * 0x-hex strings are how mints, pool ids and wallet addresses look, and the licensed terms
 * keep restricted identifiers out of published artifacts entirely.
 */
const RESTRICTED_PATTERNS: RegExp[] = [
  // A base58 mint / pool id / signature: 32+ base58 chars that mix case and digits. A long
  // run of one letter ("xxxx…") is not an identifier and must not trip this guard.
  /(?=[1-9A-HJ-NP-Za-km-z]*[A-Z])(?=[1-9A-HJ-NP-Za-km-z]*[0-9])[1-9A-HJ-NP-Za-km-z]{32,}/,
  /\b0x[0-9a-fA-F]{20,}\b/,
  /\b(?:raw|unpublished)\s+observations?\b/i,
  /coingecko[_ -]?api[_ -]?key/i,
];

function collapse(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/<[^>]*>/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

export function containsRestrictedIdentifier(text: string): boolean {
  return RESTRICTED_PATTERNS.some((re) => re.test(text));
}

function hasExplicitCorrection(r: Record<string, unknown>, slug: string): boolean {
  if (r.is_corrected === true || r.corrected === true) return true;
  if (r.revision_kind === "correction") return true;
  if (
    Array.isArray(r.revisions) &&
    r.revisions.some(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        (entry as Record<string, unknown>).kind === "correction",
    )
  ) {
    return true;
  }
  if (Array.isArray(r.edition_corrections) && r.edition_corrections.length > 0) {
    return true;
  }
  if (
    Array.isArray(r.corrections) &&
    r.corrections.some((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const rec = entry as Record<string, unknown>;
      return rec.edition_slug === slug || rec.slug === slug;
    })
  ) {
    return true;
  }
  return false;
}

function resolveRevisionKind(
  r: Record<string, unknown>,
  corrected: boolean,
  revisionCount: number,
): EditionRevisionKind {
  if (corrected) return "correction";
  if (r.revision_kind === "initial" || r.revision_kind === "intraday_refresh") {
    return r.revision_kind;
  }
  return revisionCount > 1 ? "intraday_refresh" : "initial";
}

/**
 * Normalise one raw edition from the published bundle. Returns `null` when the record
 * cannot be published safely (bad slug, missing text, restricted identifier present), so a
 * malformed or mis-licensed edition is skipped rather than half-published.
 */
export function sanitiseEdition(raw: unknown): EditionSeed | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const slug = String(r.slug ?? r.edition_date_utc ?? "").slice(0, 10);
  if (!SLUG_RE.test(slug)) return null;

  const title = collapse(r.title, MAX_TITLE);
  const summary = collapse(r.summary, MAX_SUMMARY);
  if (!title || !summary) return null;

  const meta = (r.metadata ?? {}) as Record<string, unknown>;
  const findings = Array.isArray(r.findings)
    ? r.findings
    : Array.isArray(meta.original_findings)
      ? (meta.original_findings as unknown[])
      : [];
  const headline = collapse(findings[0], MAX_HEADLINE);

  const publishedRaw = typeof r.published_at_utc === "string" ? r.published_at_utc : "";
  const published = /^\d{4}-\d{2}-\d{2}T/.test(publishedRaw) ? publishedRaw : `${slug}T00:00:00Z`;
  if (containsRestrictedIdentifier(`${title} ${summary} ${headline}`)) return null;

  const revisionCount = Math.max(1, Array.isArray(r.revisions) ? r.revisions.length : 0);
  const corrected = hasExplicitCorrection(r, slug);
  const revisionKind = resolveRevisionKind(r, corrected, revisionCount);

  return {
    slug,
    title,
    summary,
    published_at_utc: published,
    revision: collapse(r.revision, 16) || "v1.0",
    revision_kind: revisionKind,
    corrected,
    synthetic_draft: r.synthetic_draft === true,
    headline,
    revisions: revisionCount,
  };
}

/** Canonical JSON, so the hash is stable regardless of key order. */
function canonicalJson(value: Record<string, unknown>): string {
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(value[k])}`).join(",")}}`;
}

/**
 * SHA-256 over the substantive public presentation fields only.
 * Routine bookkeeping bumps (revision counters without substantive copy/correction changes)
 * do not alter the hash and therefore never mint unnecessary social-card versions.
 */
export async function contentHash(record: EditionSeed): Promise<string> {
  const payload = canonicalJson({
    slug: record.slug,
    title: record.title,
    summary: record.summary,
    headline: record.headline,
    corrected: record.corrected === true,
    synthetic_draft: record.synthetic_draft,
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ReconcilePlan {
  /** New or changed records that must be written and given a card. */
  upserts: EditionRecord[];
  /** Records already current: no write, no re-render (duplicate guard). */
  unchanged: EditionRecord[];
  /** Raw editions that failed validation. */
  rejected: { slug: string; reason: string }[];
}

/**
 * Merge freshly published editions into the durable registry.
 *
 * Invariants:
 *   * a registry record is never deleted or downgraded, so historical editions survive a
 *     bundle that stops listing them;
 *   * an unchanged edition produces no write (the duplicate-generation guard);
 *   * a changed edition keeps its `first_seen_utc` and increments `card_version`, minting
 *     a new immutable card URL while the article URL stays identical.
 */
export async function planReconcile(
  existing: EditionRecord[],
  incoming: unknown[],
  nowUtc: string,
): Promise<ReconcilePlan> {
  const prior = new Map(existing.map((e) => [e.slug, e]));
  const upserts: EditionRecord[] = [];
  const unchanged: EditionRecord[] = [];
  const rejected: { slug: string; reason: string }[] = [];
  const seen = new Set<string>();

  for (const raw of incoming) {
    const clean = sanitiseEdition(raw);
    if (!clean) {
      const slug = String((raw as Record<string, unknown> | null)?.slug ?? "unknown");
      rejected.push({ slug, reason: "invalid_or_restricted" });
      continue;
    }
    if (seen.has(clean.slug)) {
      rejected.push({ slug: clean.slug, reason: "duplicate_in_bundle" });
      continue;
    }
    seen.add(clean.slug);

    const hash = await contentHash(clean);
    const previous = prior.get(clean.slug);
    if (previous && previous.content_hash === hash) {
      unchanged.push(previous);
      continue;
    }
    upserts.push({
      ...clean,
      // Preserve prior explicit correction flag so subsequent intraday refreshes can never
      // silently erase a previously recorded correction on this edition.
      corrected: clean.corrected === true || previous?.corrected === true,
      revision_kind:
        clean.corrected === true || previous?.corrected === true
          ? "correction"
          : (clean.revision_kind ?? (previous ? "intraday_refresh" : "initial")),
      published_at_utc: previous?.published_at_utc ?? clean.published_at_utc,
      content_hash: hash,
      card_version: previous ? previous.card_version + 1 : 1,
      first_seen_utc: previous?.first_seen_utc ?? nowUtc,
      card_updated_utc: nowUtc,
      source: "bundle",
    });
  }

  // Anything only in the registry is preserved exactly as it was.
  for (const p of existing) {
    if (!seen.has(p.slug)) unchanged.push(p);
  }
  return { upserts, unchanged, rejected };
}

export function sortEditions(records: EditionRecord[]): EditionRecord[] {
  return [...records].sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
}

export function findEdition(records: EditionRecord[], slug: string): EditionRecord | undefined {
  return records.find((r) => r.slug === slug);
}

/** Pinned, immutable card path. A correction changes the version, not the article URL. */
export function pinnedCardPath(slug: string, version: number): string {
  return `/og/edition-${slug}-v${version}.png`;
}

export function latestCardPath(slug: string): string {
  return `/og/edition-${slug}.png`;
}

/** Card content, derived only from fields the publisher already made public. */
export function editionCardSpec(record: EditionRecord): CardSpec {
  // Reserve the CORRECTED badge strictly for explicitly recorded editorial corrections.
  // Routine intraday data refreshes bump `card_version` for cache-busting without implying
  // that previously published figures were erroneous.
  const corrected = record.corrected === true;
  const kicker = `THE DAILY RECKONING · ${record.slug}${record.synthetic_draft ? " · SYNTHETIC" : ""}${corrected ? " · CORRECTED" : ""}`;
  // Publisher titles often begin with their own brand/date stamp; the kicker already
  // carries both, so strip the duplicate prefix rather than repeat it in 78 pt type.
  let title = record.title
    .replace(/^the\s+daily\s+reckoning\s*[—–-]\s*\d{4}-\d{2}-\d{2}(\s*utc)?\s*/i, "")
    .trim();
  if (record.synthetic_draft) title = title.replace(/\s*\(synthetic[^)]*\)\s*$/i, "").trim();
  // If stripping leaves nothing meaningful, keep the publisher's own title verbatim: the
  // card may be long, but it must never paraphrase or invent a headline.
  if (title.length < 12) title = record.title;
  // Hierarchy: dated headline, then the first published finding (the statistic), then a
  // standing line about provenance. When an edition carries no finding headline the
  // summary takes the subtitle slot rather than leaving it empty.
  return {
    kicker,
    title,
    subtitle: record.headline || record.summary,
    note: "Figures as published · denominations and limitations stated",
  };
}
