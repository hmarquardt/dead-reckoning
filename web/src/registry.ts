/**
 * Durable edition registry.
 *
 * The public Worker holds no bucket capability (read-only by construction), so the
 * registry lives in a KV namespace that is bound to this Worker alone: presentation state
 * only — slugs, already-published titles/summaries, hashes and rendered cards. No raw
 * observations, no licensed market data, nothing that is not already public.
 */

import type { EditionRecord } from "./editions.ts";

export interface EditionStore {
  listEditions(): Promise<EditionRecord[]>;
  putEdition(record: EditionRecord): Promise<void>;
  /** Rendered card bytes for one pinned version. */
  getCard(slug: string, version: number): Promise<Uint8Array | null>;
  putCard(slug: string, version: number, png: Uint8Array): Promise<void>;
  /** Versions retained for a slug, newest last (historical previews are preserved). */
  cardVersions(slug: string): Promise<number[]>;
}

const INDEX_KEY = "editions/index.json";

function versionsKey(slug: string): string {
  return `editions/${slug}/versions.json`;
}

function cardKey(slug: string, version: number): string {
  return `editions/${slug}/card-v${version}.png`;
}

/** KV-backed store. One index read serves sitemap, RSS, metadata and the edition listing. */
export function kvStore(kv: KVNamespace): EditionStore {
  return {
    async listEditions() {
      const raw = await kv.get(INDEX_KEY, "json");
      return Array.isArray(raw) ? (raw as EditionRecord[]) : [];
    },
    async putEdition(record) {
      const records = await this.listEditions();
      const next = records.filter((r) => r.slug !== record.slug).concat(record);
      next.sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
      await kv.put(INDEX_KEY, JSON.stringify(next));
    },
    async getCard(slug, version) {
      const buf = await kv.get(cardKey(slug, version), "arrayBuffer");
      return buf ? new Uint8Array(buf) : null;
    },
    async putCard(slug, version, png) {
      // Write-once: a pinned version is immutable. Two concurrent reconciles must never
      // race to overwrite the same version with different pixels.
      if (await this.getCard(slug, version)) return;
      await kv.put(cardKey(slug, version), png);
      const versions = await this.cardVersions(slug);
      if (!versions.includes(version)) {
        versions.push(version);
        versions.sort((a, b) => a - b);
        await kv.put(versionsKey(slug), JSON.stringify(versions));
      }
    },
    async cardVersions(slug) {
      const raw = await kv.get(versionsKey(slug), "json");
      return Array.isArray(raw) ? (raw as number[]) : [];
    },
  };
}

/** In-memory store with the same contract, used by tests and by `wrangler dev` without KV. */
export function memoryStore(seed: EditionRecord[] = []): EditionStore & { cards: Map<string, Uint8Array> } {
  const editions = new Map(seed.map((e) => [e.slug, e]));
  const cards = new Map<string, Uint8Array>();
  const versions = new Map<string, number[]>();
  return {
    cards,
    async listEditions() {
      return [...editions.values()].sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
    },
    async putEdition(record) {
      editions.set(record.slug, record);
    },
    async getCard(slug, version) {
      return cards.get(`${slug}:${version}`) ?? null;
    },
    async putCard(slug, version, png) {
      if (cards.has(`${slug}:${version}`)) return;
      cards.set(`${slug}:${version}`, png);
      const list = versions.get(slug) ?? [];
      if (!list.includes(version)) {
        versions.set(slug, [...list, version].sort((a, b) => a - b));
      }
    },
    async cardVersions(slug) {
      return versions.get(slug) ?? [];
    },
  };
}
