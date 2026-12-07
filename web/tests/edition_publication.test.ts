/**
 * Edition publication pipeline: duplicate handling, corrections, failure isolation and
 * historical preservation. These are the behaviours that decide whether an automated
 * publisher is safe to leave running without a human watching it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { cardSvg, layoutCard, wrapText } from "../src/cards.ts";
import {
  editionCardSpec,
  planReconcile,
  sanitiseEdition,
  contentHash,
  sortEditions,
  type EditionRecord,
} from "../src/editions.ts";
import { memoryStore } from "../src/registry.ts";
import {
  editionIndex,
  parseEditionCardPath,
  reconcileEditions,
  serveEditionCard,
} from "../src/edition-publication.ts";

/** PNG signature bytes: enough to prove bytes round-trip without a rasteriser. */
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function editionRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slug: "2026-12-04",
    title: "Most liquidity halvings are not withdrawals",
    summary: "47 apparent crashes decomposed into repricing, zero and near-zero reserves.",
    published_at_utc: "2026-12-04T16:00:49Z",
    revision: "v1.0",
    synthetic_draft: false,
    findings: ["47 apparent crashes: 14 repricing, 4 exact zero, 28 near zero, 1 moderate"],
    revisions: [{ version: "v1.0", at_utc: "2026-12-04T16:00:49Z", note: "Initial licensed edition" }],
    ...overrides,
  };
}

function deps(now = "2026-12-04T17:00:00Z") {
  const store = memoryStore();
  return { store, render: async () => FAKE_PNG, nowUtc: () => now };
}

test("publishes a new edition once, and a repeat reconcile writes nothing", async () => {
  const store = memoryStore();
  const d = { store, render: async () => FAKE_PNG, nowUtc: () => "2026-12-04T17:00:00Z" };

  const first = await reconcileEditions(d, [editionRaw()]);
  assert.deepEqual(first.published, ["2026-12-04@v1"]);
  assert.equal(first.cards_rendered, 1);
  assert.equal((await store.listEditions())[0].card_version, 1);

  // Duplicate generation guard: same content, no second version, no second render.
  let renders = 0;
  const second = await reconcileEditions(
    { ...d, render: async () => (renders++, FAKE_PNG) },
    [editionRaw()],
  );
  assert.deepEqual(second.published, []);
  assert.deepEqual(second.unchanged, ["2026-12-04@v1"]);
  assert.equal(renders, 0);
  assert.equal((await store.listEditions())[0].card_version, 1);
});

test("a correction bumps the card version, keeps the article URL and preserves v1", async () => {
  const store = memoryStore();
  const d = { store, render: async () => FAKE_PNG, nowUtc: () => "2026-12-04T17:00:00Z" };
  await reconcileEditions(d, [editionRaw()]);

  const corrected = await reconcileEditions(
    { ...d, nowUtc: () => "2026-12-05T09:30:00Z" },
    [
      editionRaw({
        title: "Most liquidity halvings are not withdrawals (corrected)",
        summary: "Corrected decomposition published after corroboration.",
      }),
    ],
  );
  assert.deepEqual(corrected.published, ["2026-12-04@v2"]);

  const records = await store.listEditions();
  assert.equal(records.length, 1, "a correction never creates a second edition");
  const record = records[0];
  assert.equal(record.card_version, 2);
  assert.equal(record.first_seen_utc, "2026-12-04T17:00:00Z", "first-seen is preserved");
  assert.equal(record.card_updated_utc, "2026-12-05T09:30:00Z");

  // Both card versions remain addressable: the correction adds a pin, it does not replace.
  assert.deepEqual(await store.cardVersions("2026-12-04"), [1, 2]);
  const v1 = await serveEditionCard({ ...d, store }, { slug: "2026-12-04", version: 1 });
  assert.ok(v1, "the superseded preview image must still resolve");
  assert.equal(v1.version, 1);
  assert.equal(v1.immutable, true);
  assert.equal((await serveEditionCard({ ...d, store }, { slug: "2026-12-04", version: 2 }))?.version, 2);
});

test("a failed render keeps the edition published and is retried on the next pass", async () => {
  const store = memoryStore();
  const failing = {
    store,
    render: async () => {
      throw new Error("wasm rasteriser unavailable");
    },
    nowUtc: () => "2026-12-03T18:00:00Z",
  };
  const outcome = await reconcileEditions(failing, [editionRaw({ slug: "2026-12-03" })]);
  assert.deepEqual(outcome.published, ["2026-12-03@v1"], "the edition is still published");
  assert.equal(outcome.cards_rendered, 0);
  assert.equal(outcome.card_failures.length, 1);
  assert.match(outcome.card_failures[0].error, /rasteriser/);
  assert.equal((await store.listEditions()).length, 1, "the article is served regardless of the image");

  // Next pass: content unchanged, but the missing card is retried and now succeeds.
  const recovered = await reconcileEditions(
    { ...failing, render: async () => FAKE_PNG },
    [editionRaw({ slug: "2026-12-03" })],
  );
  assert.deepEqual(recovered.published, []);
  assert.equal(recovered.cards_rendered, 1);
  assert.equal((await store.listEditions())[0].card_version, 1, "a retry must not mint a new version");
});

test("an edition that disappears from the bundle keeps its permanent URL", async () => {
  const store = memoryStore();
  const d = { store, render: async () => FAKE_PNG, nowUtc: () => "2026-12-02T12:00:00Z" };
  await reconcileEditions(d, [editionRaw({ slug: "2026-12-01" }), editionRaw({ slug: "2026-12-02" })]);
  assert.equal((await store.listEditions()).length, 2);

  // Next bundle only lists the newer edition, as a refresh that drops the previous one.
  await reconcileEditions(d, [editionRaw({ slug: "2026-12-02" })]);
  const records = await store.listEditions();
  assert.deepEqual(records.map((r) => r.slug).sort(), ["2026-12-01", "2026-12-02"]);
  assert.ok(await serveEditionCard(d, { slug: "2026-12-01" }), "historical card still resolves");
});

test("invalid or restricted editions are rejected, never half-published", async () => {
  const store = memoryStore();
  const d = { store, render: async () => FAKE_PNG, nowUtc: () => "2026-12-04T17:00:00Z" };
  const outcome = await reconcileEditions(d, [
    editionRaw({ slug: "not-a-date" }),
    editionRaw({ slug: "2026-12-05", summary: "" }),
    // A mint-like base58 identifier must never reach a public artifact.
    editionRaw({ slug: "2026-12-06", summary: "Pool 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU collapsed" }),
    editionRaw({ slug: "2026-12-07" }),
    editionRaw({ slug: "2026-12-07", title: "duplicate in the same bundle" }),
  ]);
  assert.deepEqual(outcome.published, ["2026-12-07@v1"]);
  assert.deepEqual(outcome.rejected.map((r) => r.slug).sort(), [
    "2026-12-05",
    "2026-12-06",
    "2026-12-07",
    "not-a-date",
  ]);
  assert.deepEqual((await store.listEditions()).map((r) => r.slug), ["2026-12-07"]);
});

test("sanitisation strips markup and caps length without inventing text", () => {
  const clean = sanitiseEdition(editionRaw({ summary: "<b>47</b> crashes\n\n observed" }));
  assert.equal(clean?.summary, "47 crashes observed");
  const long = sanitiseEdition(editionRaw({ title: "x".repeat(400) }));
  assert.ok(long && long.title.length <= 120);
  assert.equal(sanitiseEdition(null), null);
  assert.equal(sanitiseEdition({ slug: "2026-12-04" }), null, "title and summary are required");
});

test("content hash is stable across key order and changes with any public field", async () => {
  const seed = sanitiseEdition(editionRaw());
  assert.ok(seed);
  const a = await contentHash(seed);
  assert.equal(await contentHash({ ...seed }), a);
  assert.notEqual(await contentHash({ ...seed, summary: `${seed.summary} Corrected.` }), a);
  const reordered = Object.fromEntries(Object.entries(editionRaw()).reverse());
  const d = sanitiseEdition(reordered);
  assert.ok(d);
  assert.equal(await contentHash(d), a);
});

test("card paths parse for pinned and latest forms only", () => {
  assert.deepEqual(parseEditionCardPath("/og/edition-2026-12-04.png"), {
    slug: "2026-12-04",
    version: undefined,
  });
  assert.deepEqual(parseEditionCardPath("/og/edition-2026-12-04-v3.png"), {
    slug: "2026-12-04",
    version: 3,
  });
  assert.equal(parseEditionCardPath("/og/edition-2026-12-04.svg"), null);
  assert.equal(parseEditionCardPath("/og/observatory.png"), null);
  assert.equal(parseEditionCardPath("/og/edition-nope.png"), null);
});

test("an unknown pin returns no card instead of re-rendering history", async () => {
  const d = deps();
  await reconcileEditions(d, [editionRaw()]);
  assert.equal(await serveEditionCard(d, { slug: "2026-12-04", version: 9 }), null);
  assert.equal(await serveEditionCard(d, { slug: "2099-01-01" }), null);
});

test("card layout always fits above the footer rule, even for pathological copy", () => {
  const specs = [
    editionCardSpec({
      slug: "2026-12-04",
      title: "Most liquidity halvings are not withdrawals",
      summary: "47 apparent crashes decomposed.",
      headline: "47 apparent crashes: 14 repricing, 4 exact zero, 28 near zero, 1 moderate",
      card_version: 1,
      revisions: 1,
      synthetic_draft: false,
    } as EditionRecord),
    {
      kicker: "THE DAILY RECKONING · 2026-12-04",
      title: "A ".repeat(60).trim(),
      subtitle: "word ".repeat(40).trim(),
      note: "note ".repeat(30).trim(),
    },
    { kicker: "X", title: "y".repeat(200), subtitle: "z".repeat(200), note: "" },
  ];
  for (const spec of specs) {
    const layout = layoutCard(spec);
    assert.ok(layout.bottom <= 496, `layout bottom ${layout.bottom} must clear the rule at 522`);
    const svg = cardSvg(spec);
    assert.match(svg, /width="1200" height="630"/);
    assert.ok(svg.includes("DEAD RECKONING"));
    assert.ok(!layout.titleLines.some((l) => l.includes("<")), "titles are escaped, never markup");
  }
});

test("wrapText respects width and never loses words", () => {
  const words = "one two three four five six seven eight nine ten";
  const lines = wrapText(words, 56, 300);
  assert.equal(lines.join(" "), words);
  for (const line of lines) assert.ok(line.length <= Math.floor(300 / (56 * 0.54)) + 1);
});

test("corrections are labelled on the card without changing the article slug", () => {
  const record = {
    slug: "2026-12-04",
    title: "Corrected headline",
    summary: "Corrected decomposition.",
    headline: "47 apparent crashes",
    card_version: 2,
    revisions: 2,
    revision_kind: "correction",
    corrected: true,
    synthetic_draft: false,
    published_at_utc: "2026-12-04T16:00:49Z",
    revision: "v1.1",
    content_hash: "x",
    first_seen_utc: "2026-12-04T17:00:00Z",
    card_updated_utc: "2026-12-05T09:30:00Z",
    source: "bundle",
  } as EditionRecord;
  assert.match(editionCardSpec(record).kicker, /CORRECTED/);
  assert.match(editionCardSpec(record).kicker, /2026-12-04/);
});

test("reconcile plan sorts newest first and exposes stable public URLs", async () => {
  const plan = await planReconcile(
    [],
    [editionRaw({ slug: "2026-12-01" }), editionRaw({ slug: "2026-12-04" })],
    "2026-12-04T17:00:00Z",
  );
  assert.deepEqual(sortEditions(plan.upserts).map((r) => r.slug), ["2026-12-04", "2026-12-01"]);
  const index = editionIndex(plan.upserts);
  assert.equal(index[0].card_url, "/og/edition-2026-12-04-v1.png");
  assert.equal(index[0].canonical_url, "/daily-reckoning/2026-12-04");
});

test("long published headlines keep their full subtitle instead of being truncated", () => {
  // The real 2026-12-04 headline is four lines at display size. The accent line may be
  // dropped to make room, but published copy must not be clipped mid-sentence.
  const spec = {
    kicker: "THE DAILY RECKONING · 2026-12-04",
    title:
      "Most one-hour liquidity halvings are not withdrawals — and the ones that look like data errors are persistent collapses",
    subtitle:
      "Descriptive CoinGecko-derived population ecology for a bounded panel of long-tail Solana pools: lifecycle distribution, cohort composition, DEX concentration and data quality.",
    note: "47 apparent one-hour liquidity crashes in a 24-hour window",
  };
  const layout = layoutCard(spec);
  assert.ok(layout.bottom <= 496);
  assert.equal(layout.subLines.join(" "), spec.subtitle, "subtitle is complete");
  assert.equal(layout.titleLines.join(" "), spec.title, "title is complete");
});

test("the CORRECTED label is reserved exclusively for explicit corrections, never routine intraday refreshes", async () => {
  const store = memoryStore();
  const v1Bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
  const v2Bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2]);
  const v3Bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 3]);
  const renderedKickers: string[] = [];
  let renderSeq = 0;
  const render = async (svg: string) => {
    const m = svg.match(/THE DAILY RECKONING[^<]*/);
    renderedKickers.push(m ? m[0] : "");
    renderSeq += 1;
    return renderSeq === 1 ? v1Bytes : renderSeq === 2 ? v2Bytes : v3Bytes;
  };

  // 1. Original dated publication carrying global historical errata from another date.
  const initialDoc = editionRaw({
    slug: "2026-12-07",
    title: "Matched licensed pools show 4 liquidity halvings",
    published_at_utc: "2026-12-07T00:00:49Z",
    revision: "v1.0",
    revision_kind: "initial",
    is_corrected: false,
    corrections: [
      { at_utc: "2026-12-03T00:00:00Z", scope: "lifecycle_denominator", detail: "Historical Dec 3 note" },
    ],
    edition_corrections: [],
    findings: ["Matched licensed pools show 4 liquidity halvings"],
    revisions: [{ version: "v1.0", at_utc: "2026-12-07T00:00:49Z", kind: "initial", note: "Initial" }],
  });
  const o1 = await reconcileEditions({ store, render, nowUtc: () => "2026-12-07T00:07:00Z" }, [initialDoc]);
  assert.deepEqual(o1.published, ["2026-12-07@v1"]);
  assert.doesNotMatch(renderedKickers[0], /CORRECTED/);
  assert.equal((await store.listEditions())[0].corrected, false);
  assert.equal((await store.listEditions())[0].revision_kind, "initial");

  // 2. Identical refresh (even if bookkeeping revision string bumped): NO new card version or render!
  const dupRefresh = {
    ...initialDoc,
    revision: "v1.1",
    revisions: [
      ...(initialDoc.revisions as unknown[]),
      { version: "v1.1", at_utc: "2026-12-07T01:00:49Z", kind: "intraday_refresh", note: "No-op tick" },
    ],
  };
  const o2 = await reconcileEditions({ store, render, nowUtc: () => "2026-12-07T01:07:00Z" }, [dupRefresh]);
  assert.deepEqual(o2.published, [], "identical presentation fields must not mint a new card");
  assert.equal(o2.cards_rendered, 0);
  assert.equal((await store.listEditions())[0].card_version, 1);

  // 3. Substantive intraday refresh: bumps card_version to v2, preserves published_at_utc & v1 card,
  //    and MUST NOT label the card CORRECTED!
  const intradayDoc = {
    ...initialDoc,
    title: "Matched licensed pools show 6 liquidity halvings",
    findings: ["Matched licensed pools show 6 liquidity halvings"],
    revision: "v1.1",
    revision_kind: "intraday_refresh",
    is_corrected: false,
    revisions: [
      ...(initialDoc.revisions as unknown[]),
      { version: "v1.1", at_utc: "2026-12-07T12:00:49Z", kind: "intraday_refresh", note: "Routine intraday refresh" },
    ],
  };
  const o3 = await reconcileEditions({ store, render, nowUtc: () => "2026-12-07T12:07:00Z" }, [intradayDoc]);
  assert.deepEqual(o3.published, ["2026-12-07@v2"]);
  assert.equal(o3.cards_rendered, 1);
  assert.doesNotMatch(renderedKickers[1], /CORRECTED/, "routine intraday refresh must NOT carry CORRECTED");
  const recV2 = (await store.listEditions())[0];
  assert.equal(recV2.card_version, 2);
  assert.equal(recV2.corrected, false);
  assert.equal(recV2.revision_kind, "intraday_refresh");
  assert.equal(recV2.published_at_utc, "2026-12-07T00:00:49Z");

  // 4. Explicit editorial correction: bumps card_version to v3, stamps CORRECTED, and keeps v1 & v2 immutable!
  const correctedDoc = {
    ...intradayDoc,
    title: "Matched licensed pools show 5 liquidity halvings after denominator audit",
    findings: ["Matched licensed pools show 5 liquidity halvings after denominator audit"],
    revision: "v1.2",
    revision_kind: "correction",
    is_corrected: true,
    edition_corrections: [
      { edition_slug: "2026-12-07", at_utc: "2026-12-07T15:00:00Z", detail: "Removed duplicate slot row." },
    ],
    revisions: [
      ...(intradayDoc.revisions as unknown[]),
      { version: "v1.2", at_utc: "2026-12-07T15:00:00Z", kind: "correction", note: "Explicit erratum" },
    ],
  };
  const o4 = await reconcileEditions({ store, render, nowUtc: () => "2026-12-07T15:07:00Z" }, [correctedDoc]);
  assert.deepEqual(o4.published, ["2026-12-07@v3"]);
  assert.match(renderedKickers[2], /CORRECTED/, "explicit correction MUST carry CORRECTED");
  const recV3 = (await store.listEditions())[0];
  assert.equal(recV3.corrected, true);
  assert.equal(recV3.revision_kind, "correction");
  assert.equal(recV3.published_at_utc, "2026-12-07T00:00:49Z");

  // All historical social card versions remain immutably retrievable.
  assert.deepEqual(await store.cardVersions("2026-12-07"), [1, 2, 3]);
  assert.deepEqual(Array.from((await serveEditionCard({ store, render, nowUtc: () => "" }, { slug: "2026-12-07", version: 1 }))!.png), Array.from(v1Bytes));
  assert.deepEqual(Array.from((await serveEditionCard({ store, render, nowUtc: () => "" }, { slug: "2026-12-07", version: 2 }))!.png), Array.from(v2Bytes));
  assert.deepEqual(Array.from((await serveEditionCard({ store, render, nowUtc: () => "" }, { slug: "2026-12-07", version: 3 }))!.png), Array.from(v3Bytes));

  // Edition index exposes clean editorial metadata without breaking existing fields.
  const idx = editionIndex([recV3])[0];
  assert.equal(idx.corrected, true);
  assert.equal(idx.revision_kind, "correction");
  assert.equal(idx.canonical_url, "/daily-reckoning/2026-12-07");
  assert.equal(idx.card_url, "/og/edition-2026-12-07-v3.png");
});

test("a pinned card is write-once: concurrent reconciles cannot overwrite pixels", async () => {
  const store = memoryStore();
  const first = new Uint8Array([1, 2, 3]);
  const second = new Uint8Array([9, 9, 9]);
  const d = { store, render: async () => first, nowUtc: () => "2026-12-04T17:00:00Z" };
  await reconcileEditions(d, [editionRaw()]);
  assert.deepEqual(Array.from((await store.getCard("2026-12-04", 1)) ?? []), [1, 2, 3]);

  // A racing writer with different bytes for the same version is ignored.
  await store.putCard("2026-12-04", 1, second);
  assert.deepEqual(Array.from((await store.getCard("2026-12-04", 1)) ?? []), [1, 2, 3]);
});
