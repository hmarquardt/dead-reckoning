/**
 * Edition publication pipeline.
 *
 * Runs inside the Worker (cron and on-demand), so publishing no longer depends on the
 * operator's laptop: whenever the public bundle carries a new or corrected dated edition,
 * the registry is updated, a card is rendered and pinned, and every derived surface —
 * metadata, index, RSS, sitemap — follows automatically.
 */

import { cardSvg } from "./cards.ts";
import { editionCardSpec, planReconcile, sortEditions, type EditionRecord } from "./editions.ts";
import type { EditionStore } from "./registry.ts";
import type { SvgRasteriser } from "./raster.ts";

export interface PublicationDeps {
  store: EditionStore;
  render: SvgRasteriser;
  /** Injected so tests are deterministic. */
  nowUtc: () => string;
}

export interface ReconcileOutcome {
  published: string[];
  unchanged: string[];
  rejected: { slug: string; reason: string }[];
  cards_rendered: number;
  /** Editions whose record was kept but whose card failed; retried on the next pass. */
  card_failures: { slug: string; version: number; error: string }[];
}

/**
 * Reconcile freshly published editions into the registry.
 *
 * Failure behaviour, deliberately chosen:
 *   * the registry record is written **before** the card is rendered, so a rendering
 *     failure can never withhold a published edition from its permanent URL, the feed or
 *     the sitemap;
 *   * a failed card is reported, not retried in a loop, and the next pass retries it
 *     because the store reports no bytes for that version;
 *   * a rejected (invalid or restricted) edition is skipped entirely rather than
 *     partially published.
 */
export async function reconcileEditions(deps: PublicationDeps, incoming: unknown[]): Promise<ReconcileOutcome> {
  const nowUtc = deps.nowUtc();
  const existing = await deps.store.listEditions();
  const plan = await planReconcile(existing, incoming, nowUtc);

  const outcome: ReconcileOutcome = {
    published: [],
    unchanged: plan.unchanged.map((r) => `${r.slug}@v${r.card_version}`),
    rejected: plan.rejected,
    cards_rendered: 0,
    card_failures: [],
  };

  for (const record of plan.upserts) {
    // Write the record first: the article, feed and sitemap must not wait on an image.
    await deps.store.putEdition(record);
    outcome.published.push(`${record.slug}@v${record.card_version}`);
  }

  // Render for new records, and retry any record whose card is missing.
  const needsCard: EditionRecord[] = [...plan.upserts];
  for (const record of plan.unchanged) {
    const versions = await deps.store.cardVersions(record.slug);
    if (!versions.includes(record.card_version)) needsCard.push(record);
  }

  for (const record of needsCard) {
    try {
      const png = await deps.render(cardSvg(editionCardSpec(record)));
      await deps.store.putCard(record.slug, record.card_version, png);
      outcome.cards_rendered += 1;
    } catch (error) {
      outcome.card_failures.push({
        slug: record.slug,
        version: record.card_version,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return outcome;
}

export interface CardRequest {
  slug: string;
  /** Explicit pinned version, or undefined for "latest". */
  version?: number;
}

/** Parse `/og/edition-2026-12-04-v2.png` and `/og/edition-2026-12-04.png`. */
export function parseEditionCardPath(pathname: string): CardRequest | null {
  const match = pathname.match(/^\/og\/edition-(\d{4}-\d{2}-\d{2})(?:-v(\d+))?\.png$/);
  if (!match) return null;
  return { slug: match[1], version: match[2] ? Number(match[2]) : undefined };
}

/**
 * Serve a card: pinned versions are immutable, "latest" is short-lived so a correction
 * reaches crawlers quickly. Cards are rendered on demand when the registry has no bytes
 * (first request after a cold start, or after a failed render) and then persisted.
 */
export async function serveEditionCard(
  deps: PublicationDeps,
  request: CardRequest,
  scope: "live" | "demo" = "live",
): Promise<{ png: Uint8Array; version: number; immutable: boolean } | null> {
  const editions = await deps.store.listEditions();
  const record = editions.find((e) => e.slug === request.slug);
  if (!record) return null;
  // Synthetic demonstration editions are never served through live discovery.
  if (scope === "live" && record.synthetic_draft) return null;
  const version = request.version ?? record.card_version;
  if (version < 1 || version > record.card_version) return null;

  const stored = await deps.store.getCard(record.slug, version);
  if (stored) return { png: stored, version, immutable: request.version !== undefined };


  // Only the current version can be re-rendered; older versions are immutable history and
  // must already exist (we never re-mint a past card from newer content).
  if (version !== record.card_version) return null;
  try {
    const png = await deps.render(cardSvg(editionCardSpec(record)));
    await deps.store.putCard(record.slug, version, png);
    return { png, version, immutable: request.version !== undefined };
  } catch {
    return null;
  }
}

/** Edition listing used by `/api/editions`, the sitemap, the feed and the client. */
export function editionIndex(records: EditionRecord[]): Record<string, unknown>[] {
  return sortEditions(records).map((r) => ({
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    published_at_utc: r.published_at_utc,
    revision: r.revision,
    revision_kind: r.revision_kind ?? (r.corrected ? "correction" : r.revisions > 1 ? "intraday_refresh" : "initial"),
    corrected: r.corrected === true,
    revisions: r.revisions,
    synthetic_draft: r.synthetic_draft,
    content_hash: r.content_hash,
    card_version: r.card_version,
    canonical_url: `/daily-reckoning/${r.slug}`,
    card_url: `/og/edition-${r.slug}-v${r.card_version}.png`,
    first_seen_utc: r.first_seen_utc,
    card_updated_utc: r.card_updated_utc,
  }));
}
