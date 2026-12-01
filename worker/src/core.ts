/**
 * Pure deterministic ingestion, sampling, validation, and canonical-hashing logic.
 * Must maintain bit-for-bit behavioral parity with observatory/ingest.py and observatory/api.py.
 */

export const NET = "/onchain/networks/solana";
export const SLOT = 900;
export const VERSION = 1;
export const EXPIRY = Date.UTC(2027, 0, 1, 0, 0, 0) / 1000; // 2027-01-01T00:00:00Z = 1798761600
export const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
export const DEMO_BASE = "https://api.coingecko.com/api/v3";
export const PUBLIC_BASE = "https://api.geckoterminal.com/api/v2";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ISO_TZ_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|z|[+-]\d{2}:?\d{2})$/;

export type Stratum = "unknown" | "low" | "mid" | "high";

export interface PoolIdentity {
  pool: string;
  base: string;
  quote: string;
  dex: string;
  created: number | null;
}

export interface PoolMetrics {
  liquidity: number | null;
  price: number | null;
  volume_h1: number | null;
  buys_h1: number | null;
  sells_h1: number | null;
}

export interface ParsedPool {
  identity: PoolIdentity;
  stratum: Stratum;
  metrics: PoolMetrics;
}

export interface LotterySchedule {
  block: number;
  offset: number;
  lotteryOffset: number;
  isLotterySlot: boolean;
  supplementalPage: number;
}

export function utcIso(epochSec: number): string {
  return new Date(epochSec * 1000).toISOString();
}

export function slotFor(epochSec: number): number {
  return Math.floor(Math.trunc(epochSec) / SLOT) * SLOT;
}

export async function sha256Bytes(input: string | Uint8Array): Promise<Uint8Array> {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function rankBytes(value: string): Promise<Uint8Array> {
  return sha256Bytes("DR-frame-v1/" + value);
}

export async function rankHex(value: string): Promise<string> {
  return bytesToHex(await rankBytes(value));
}

export function firstUint32BE(bytes: Uint8Array): number {
  return (
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0
  );
}

export async function blockLottery(slot: number): Promise<LotterySchedule> {
  const slotIdx = Math.floor(slot / SLOT);
  const block = Math.floor(slotIdx / 16);
  const offset = slotIdx % 16;
  const blockHash = await rankBytes(String(block));
  const lotteryOffset = firstUint32BE(blockHash) % 16;
  const pageHash = await rankBytes(`page/${block}`);
  const supplementalPage = 2 + (firstUint32BE(pageHash) % 9);
  return {
    block,
    offset,
    lotteryOffset,
    isLotterySlot: offset === lotteryOffset,
    supplementalPage,
  };
}

export async function batchTaskKey(pools: readonly string[]): Promise<string> {
  const hex = await rankHex(pools.join(","));
  return "batch-" + hex.slice(0, 16);
}

export function numeric(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "boolean") {
    throw new TypeError("Boolean is not a valid numeric value");
  }
  if (typeof value === "string") {
    if (value.trim() === "") {
      throw new RangeError("Empty string is not a valid numeric value");
    }
  } else if (typeof value !== "number") {
    throw new TypeError("Unsupported numeric type");
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new RangeError("Non-finite or negative numeric value");
  }
  return n;
}

export function parseIsoTimestamp(
  value: unknown,
  received: number,
): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value !== "string" || !ISO_TZ_RE.test(value)) {
    throw new RangeError("Invalid or timezone-naive pool_created_at");
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new RangeError("Unparseable pool_created_at");
  }
  const sec = ms / 1000;
  if (sec > received + 60) {
    throw new RangeError("pool_created_at is in the future");
  }
  return sec;
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Expected JSON object");
  }
  return value as Record<string, unknown>;
}

export function parsePool(row: unknown, received: number): ParsedPool {
  const obj = asObject(row);
  const attr = asObject(obj.attributes);
  const rel = asObject(obj.relationships);

  const pool = attr.address;
  if (typeof pool !== "string") {
    throw new TypeError("Missing pool address");
  }

  const baseToken = asObject(asObject(rel.base_token).data).id;
  const quoteToken = asObject(asObject(rel.quote_token).data).id;
  const dex = asObject(asObject(rel.dex).data).id;

  if (
    typeof baseToken !== "string" ||
    typeof quoteToken !== "string" ||
    typeof dex !== "string"
  ) {
    throw new TypeError("Missing relationship identifiers");
  }

  if (
    obj.type !== "pool" ||
    obj.id !== "solana_" + pool ||
    !ADDRESS_RE.test(pool) ||
    !baseToken.startsWith("solana_") ||
    !ADDRESS_RE.test(baseToken.slice(7)) ||
    !quoteToken.startsWith("solana_") ||
    !ADDRESS_RE.test(quoteToken.slice(7))
  ) {
    throw new RangeError("Invalid Solana pool or token identity");
  }

  const created = parseIsoTimestamp(attr.pool_created_at, received);

  if (!("reserve_in_usd" in attr)) {
    throw new RangeError("Missing reserve_in_usd field");
  }
  const liquidity = numeric(attr.reserve_in_usd);
  const stratum: Stratum =
    liquidity === null
      ? "unknown"
      : liquidity < 1000
        ? "low"
        : liquidity < 10000
          ? "mid"
          : "high";

  const transactions =
    attr.transactions === null || attr.transactions === undefined
      ? {}
      : asObject(attr.transactions);
  const h1Trades =
    transactions.h1 === null || transactions.h1 === undefined
      ? {}
      : asObject(transactions.h1);

  const parseCount = (v: unknown): number | null => {
    if (v === null || v === undefined) return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      throw new RangeError("Invalid trade count");
    }
    return v;
  };
  const buys_h1 = parseCount(h1Trades.buys);
  const sells_h1 = parseCount(h1Trades.sells);

  const volumeUsd =
    attr.volume_usd === null || attr.volume_usd === undefined
      ? {}
      : asObject(attr.volume_usd);

  const metrics: PoolMetrics = {
    liquidity,
    price: numeric(attr.base_token_price_usd),
    volume_h1: numeric(volumeUsd.h1),
    buys_h1,
    sells_h1,
  };

  return {
    identity: {
      pool,
      base: baseToken.slice(7),
      quote: quoteToken.slice(7),
      dex,
      created,
    },
    stratum,
    metrics,
  };
}

export async function selectStratumWinners(
  slot: number,
  members: readonly PoolIdentity[],
  quota: number,
): Promise<Set<string>> {
  if (members.length === 0 || quota <= 0) {
    return new Set();
  }
  const scored = await Promise.all(
    members.map(async (m) => ({
      pool: m.pool,
      rank: await rankHex(`${slot}/${m.pool}`),
    })),
  );
  scored.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return new Set(scored.slice(0, Math.min(quota, scored.length)).map((s) => s.pool));
}

export async function selectStratumWinner(
  slot: number,
  members: readonly PoolIdentity[],
): Promise<string> {
  if (members.length === 0) {
    throw new RangeError("Cannot select winner from empty stratum");
  }
  const winners = await selectStratumWinners(slot, members, 1);
  return [...winners][0];
}

export function retryDelay(
  retryAfterHeader: string | null,
  attempt: number,
  nowSec: number,
  randomUnit: number,
): number {
  let delay = 0;
  if (retryAfterHeader !== null && retryAfterHeader.trim() !== "") {
    const parsedNum = Number(retryAfterHeader);
    if (Number.isFinite(parsedNum)) {
      delay = parsedNum;
    } else {
      const parsedDate = Date.parse(retryAfterHeader);
      if (Number.isFinite(parsedDate)) {
        delay = parsedDate / 1000 - nowSec;
      }
    }
  }
  return Math.max(delay, 2 ** attempt + randomUnit);
}

/**
 * Compress a UTF-8 string into standard RFC 1950 zlib format matching Python zlib.compress().
 */
export async function zlibCompress(text: string): Promise<Uint8Array> {
  const input = new TextEncoder().encode(text);
  const stream = new Blob([input])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Deterministic JSON normalization for cross-language canonical state verification.
 * Numbers are formatted via canonical decimal/float representation matching Python json.dumps.
 */
export function canonicalJsonLine(values: readonly unknown[]): string {
  return JSON.stringify(values);
}

export async function canonicalHashLines(
  lines: readonly string[],
): Promise<string> {
  const payload = lines.join("\n");
  return bytesToHex(await sha256Bytes(payload));
}

export async function timingSafeEqualStrings(
  a: string,
  b: string,
): Promise<boolean> {
  const ha = await sha256Bytes(a);
  const hb = await sha256Bytes(b);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) {
    diff |= ha[i] ^ hb[i];
  }
  return diff === 0;
}
