#!/usr/bin/env node
/**
 * Recover already-published Daily Reckoning editions as per-date edition documents.
 *
 * Why this exists: until now the ingest Worker wrote only the *latest* edition to a single
 * key (`publication/licensed-edition.json`), so earlier dates were overwritten and the
 * observatory could never enumerate them. The producer now writes per-date documents plus
 * an index automatically; this script backfills the dates that predate that change.
 *
 * Source of truth: `RESEARCH_DIGESTS` in `worker/src/research.ts` — the reviewed editorial
 * findings that were published for each date — together with the shared attribution and
 * correction constants from the same module. Nothing is invented: a date with no digest is
 * skipped and reported, and every document records exactly where its content came from.
 *
 * Usage:
 *   node ops/backfill_editions.mjs [--out DIR]
 *   npx wrangler r2 object put dead-reckoning-publication/publication/editions/2026-12-03.json \
 *     --file ops/.editions/2026-12-03.json --remote
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  ATTRIBUTION,
  buildEditionDocument,
  EDITION_CORRECTIONS,
  RESEARCH_DIGESTS,
} from "../worker/src/research.ts";

const outIdx = process.argv.indexOf("--out");
const OUT = outIdx > -1 ? process.argv[outIdx + 1] : "ops/.editions";

/**
 * The revision note for a recovered edition. It is deliberately explicit: the document was
 * re-materialised from the digest that was published for that date, at the digest's own
 * content cutoff, not re-derived from today's data.
 */
const RECOVERY_NOTE =
  "Re-materialised from the reviewed research digest published for this date (worker/src/research.ts RESEARCH_DIGESTS); content cutoff is the digest as_of_utc.";

mkdirSync(OUT, { recursive: true });
const entries = [];

/**
 * When the single-key artifact is still available for a date, its `generated_at_utc` is the
 * authoritative publication time — prefer it over the digest's content cutoff and record
 * which one was used.
 */
const ORIGIN = process.env.DR_ARTIFACT_ORIGIN ?? "https://deadreckoning-artifacts.elasticbanana.com";
let liveArtifact = null;
try {
  const res = await fetch(`${ORIGIN}/publication/licensed-edition.json`);
  if (res.ok) liveArtifact = await res.json();
} catch {
  liveArtifact = null;
}

for (const [date, digest] of Object.entries(RESEARCH_DIGESTS).sort().reverse()) {
  const liveMatches =
    liveArtifact && String(liveArtifact.edition_date_utc) === date ? liveArtifact : null;
  const publishedAt = liveMatches ? String(liveMatches.generated_at_utc) : digest.as_of_utc;
  const publishedFrom = liveMatches
    ? "publication/licensed-edition.json (generated_at_utc)"
    : "research digest as_of_utc (content cutoff)";
  const editionLike = {
    artifact_id: `licensed-edition-${date}`,
    edition_date_utc: date,
    generated_at_utc: publishedAt,
    attribution: ATTRIBUTION,
    corrections: EDITION_CORRECTIONS,
    panels: {
      licensed_research: {
        edition: {
          slug: date,
          edition_date_utc: date,
          title: `The Daily Reckoning · ${date}`,
          summary:
            "Descriptive CoinGecko-derived population ecology for a bounded panel of long-tail Solana pools: lifecycle distribution, cohort composition, DEX concentration and data quality.",
        },
        research_digest: digest,
        limitations: digest.limitations,
      },
    },
  };
  const doc = buildEditionDocument(editionLike);
  doc.revisions = [
    { version: "v1.0", at_utc: publishedAt, note: "Licensed edition published for this date." },
    { version: "v1.0-recovered", at_utc: new Date().toISOString(), note: RECOVERY_NOTE },
  ];
  doc.provenance = {
    ...(doc.provenance ?? {}),
    generation: "recovery",
    recovered_from: liveMatches
      ? "published edition artifact + reviewed research digest"
      : "worker/src/research.ts RESEARCH_DIGESTS",
    published_at_source: publishedFrom,
    recovered_at_utc: new Date().toISOString(),
  };
  const file = join(OUT, `${date}.json`);
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  entries.push({ slug: date, generated_at_utc: publishedAt, file });
  console.log(`recovered ${date} -> ${file}`);
}

if (entries.length === 0) {
  console.error("no research digests found; nothing to recover");
  process.exit(1);
}

// Merge with any index already fetched alongside the documents, so recovery never drops a
// date the producer has since written.
const indexPath = join(OUT, "index.json");
let existing = { editions: [] };
try {
  existing = JSON.parse(await import("node:fs").then((m) => m.readFileSync(indexPath, "utf8")));
} catch {
  existing = { editions: [] };
}
const merged = new Map();
for (const e of existing.editions ?? []) merged.set(e.slug, e);
for (const e of entries) {
  if (!merged.has(e.slug)) merged.set(e.slug, { slug: e.slug, generated_at_utc: e.generated_at_utc });
}
const editions = [...merged.values()].sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
writeFileSync(
  indexPath,
  `${JSON.stringify({ schema_version: "public-edition/v1.0", editions }, null, 2)}\n`,
  "utf8",
);
console.log(`index -> ${indexPath} (${editions.map((e) => e.slug).join(", ")})`);
console.log(
  "dates without a reviewed digest are NOT created: a missing edition cannot be reconstructed without fabricating it.",
);
