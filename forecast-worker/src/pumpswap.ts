/**
 * Independent Solana Mainnet PumpSwap AMM decoder and bounded RPC collector.
 * Provenance: strictly `independently_sourced_evidence` (zero CoinGecko dependency).
 */

import type { RpcClient } from "./rpc.ts";
import { createRpcClient, methodCreditWeight } from "./rpc.ts";

export const PUMPSWAP_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const PUMPSWAP_DISCRIMINATOR_HEX = "f19a6d0411b16dbc";
export const PROVENANCE_INDEPENDENT = "independently_sourced_evidence";
export const SLOT = 900;

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const CANONICAL_QUOTES: Record<string, string> = {
  So11111111111111111111111111111111111111112: "native_wrapped_sol",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "major_stablecoin",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "major_stablecoin",
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: "major_stablecoin",
};

export function base58Encode(bytes: Uint8Array): string {
  let num = 0n;
  for (const b of bytes) {
    num = (num << 8n) + BigInt(b);
  }
  const chars: string[] = [];
  while (num > 0n) {
    chars.push(ALPHABET[Number(num % 58n)]);
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) chars.push("1");
    else break;
  }
  return chars.reverse().join("");
}

export function base58Decode(value: string): Uint8Array {
  let num = 0n;
  for (const c of value) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) throw new Error("invalid_base58");
    num = num * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  for (const c of value) {
    if (c === "1") bytes.push(0);
    else break;
  }
  return new Uint8Array(bytes.reverse());
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export interface DecodedPumpSwapPool {
  pool: string;
  poolBump: number;
  index: number;
  creator: string;
  baseMint: string;
  quoteMint: string;
  quoteAssetClass: string;
  lpMint: string;
  baseVault: string;
  quoteVault: string;
  lpSupply: number;
}

export function decodePumpSwapPool(
  poolAddress: string,
  base64Data: string,
): DecodedPumpSwapPool {
  const raw = decodeBase64(base64Data);
  if (raw.length < 211) {
    throw new RangeError(`PumpSwap pool account too short: ${raw.length}`);
  }
  const disc = bytesToHex(raw.subarray(0, 8));
  if (disc !== PUMPSWAP_DISCRIMINATOR_HEX) {
    throw new RangeError(`Unexpected PumpSwap discriminator: ${disc}`);
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const poolBump = raw[8];
  const index = view.getUint16(9, true);
  const creator = base58Encode(raw.subarray(11, 43));
  const baseMint = base58Encode(raw.subarray(43, 75));
  const quoteMint = base58Encode(raw.subarray(75, 107));
  const lpMint = base58Encode(raw.subarray(107, 139));
  const baseVault = base58Encode(raw.subarray(139, 171));
  const quoteVault = base58Encode(raw.subarray(171, 203));
  const lpSupplyBig = view.getBigUint64(203, true);
  const lpSupply = Number(
    lpSupplyBig > BigInt(Number.MAX_SAFE_INTEGER)
      ? BigInt(Number.MAX_SAFE_INTEGER)
      : lpSupplyBig,
  );
  return {
    pool: poolAddress,
    poolBump,
    index,
    creator,
    baseMint,
    quoteMint,
    quoteAssetClass: CANONICAL_QUOTES[quoteMint] ?? "exotic_non_canonical",
    lpMint,
    baseVault,
    quoteVault,
    lpSupply,
  };
}

export interface ClassifiedTx {
  pool: string;
  kind: "create_pool" | "buy" | "sell" | "deposit" | "withdraw" | "other";
  slot: number;
  blockTime: number | null;
  signer: string | null;
}

// Discriminators and first account positions from pump-public-docs/idl/pump_amm.json.
const INSTRUCTION_KIND: Record<string, ClassifiedTx["kind"]> = {
  "66063d1201daebea": "buy", "c62e1552b4d9e870": "buy",
  "33e685a4017f83ad": "sell", "e992d18ecf6840bc": "create_pool",
  "f223c68952e1f2b6": "deposit", "b712469c946da122": "withdraw",
};

export function classifyPumpSwapTx(txResult: unknown): ClassifiedTx[] {
  if (!txResult || typeof txResult !== "object") return [];
  const tx = txResult as Record<string, unknown>;
  const meta = (tx.meta as Record<string, unknown> | null) ?? null;
  if (!meta || meta.err !== null) return [];

  const transaction = (tx.transaction as Record<string, unknown> | null) ?? null;
  const msg = (transaction?.message as Record<string, unknown> | null) ?? null;
  const outer = Array.isArray(msg?.instructions) ? msg.instructions : [];
  const innerGroups = Array.isArray(meta.innerInstructions)
    ? meta.innerInstructions
    : [];
  const allIx: Record<string, unknown>[] = [];
  for (const ix of outer) {
    if (ix && typeof ix === "object") allIx.push(ix as Record<string, unknown>);
  }
  for (const grp of innerGroups) {
    const inner = (grp as Record<string, unknown>)?.instructions;
    if (Array.isArray(inner)) {
      for (const ix of inner) {
        if (ix && typeof ix === "object") allIx.push(ix as Record<string, unknown>);
      }
    }
  }

  const keys = Array.isArray(msg?.accountKeys) ? msg.accountKeys : [];
  let signer: string | null = null;
  for (const k of keys) {
    if (k && typeof k === "object" && (k as Record<string, unknown>).signer === true) {
      const pk = (k as Record<string, unknown>).pubkey;
      if (typeof pk === "string") {
        signer = pk;
        break;
      }
    }
  }

  const events: ClassifiedTx[] = [];
  for (const ix of allIx) {
    if (ix.programId !== PUMPSWAP_PROGRAM_ID || !Array.isArray(ix.accounts) ||
        typeof ix.accounts[0] !== "string" || typeof ix.data !== "string") continue;
    try {
      const kind = INSTRUCTION_KIND[bytesToHex(base58Decode(ix.data).subarray(0, 8))];
      if (kind) events.push({ pool: ix.accounts[0], kind, slot: Number(tx.slot),
        blockTime: typeof tx.blockTime === "number" ? tx.blockTime : null, signer });
    } catch { /* Invalid instruction encoding supplies no evidence. */ }
  }
  return events;
}

export type FetchLike = typeof fetch;

export interface IndependentTickOptions {
  db: D1Database;
  rpcUrls: string[];
  slot: number;
  now: number;
  receiptClock?: () => number;
  maxRpcCalls: number;
  creditsPerTick: number;
  dailyCredits: number;
  monthlyCredits: number;
  maxCallsPerSecond: number;
  allowPublicHosts: boolean;
  endpointCooldownSeconds: number;
  maxPoolsTracked: number;
  fetchImpl: FetchLike;
  /**
   * Shared RPC client. When supplied, the caller has already applied the tick's call
   * and credit caps; the lanes then share one budget instead of each opening its own
   * (which would silently exceed the published per-tick ceiling).
   */
  client?: RpcClient;
}

export interface IndependentTickResult {
  rpcCalls: number;
  rpcCredits: number;
  rpcCreditsLimit: number;
  throttled: number;
  blockedSkipped: number;
  discovered: number;
  snapshotted: number;
  trackedPools: number;
  coverageRatio: number;
  discoverySkippedBackpressure: boolean;
  endpointHost: string | null;
  permittedHosts: string[];
  budgetExhausted: string | null;
  discoveryError: string | null;
  snapshotError: string | null;
  observationStatus: "ok" | "partial" | "failed";
}

export async function runIndependentPumpSwapTick(
  opts: IndependentTickOptions,
): Promise<IndependentTickResult> {
  const { db, slot, now, maxRpcCalls, maxPoolsTracked, fetchImpl } = opts;
  const client = opts.client ?? (await createRpcClient({
    db,
    urls: opts.rpcUrls,
    now,
    maxCallsPerTick: maxRpcCalls,
    creditsPerTick: opts.creditsPerTick,
    dailyCredits: opts.dailyCredits,
    monthlyCredits: opts.monthlyCredits,
    maxCallsPerSecond: opts.maxCallsPerSecond,
    allowPublicHosts: opts.allowPublicHosts,
    cooldownSeconds: opts.endpointCooldownSeconds,
    fetchImpl,
  }));
  const rpc = client.call;

  let discoveryError: string | null = null;

  // Reserve credits upfront for snapshotting tracked pools so open horizons are never starved.
  const existingRes = await db
    .prepare("SELECT pool FROM indep_pools")
    .all<{ pool: string }>();
  const existingSet = new Set(existingRes.results.map((r) => r.pool));
  const snapshotCreditWeight = (methodCreditWeight("getMultipleAccounts") * 2 + methodCreditWeight("getBlockTime"));
  const discoveryCreditCap = Math.max(
    0,
    opts.creditsPerTick - (existingSet.size > 0 ? snapshotCreditWeight : 0),
  );
  const discoverySkippedBackpressure = existingSet.size > 0 && discoveryCreditCap < 3;
  const snapshotReserve = existingSet.size > 0 ? snapshotCreditWeight : 0;
  // The injected client is shared with the coverage lane, so collection also respects
  // its own call share: otherwise it would consume the whole tick budget and leave
  // nothing for the reserved coverage slice.
  const withinCallShare = (): boolean => client.stats().calls < maxRpcCalls;
  const canSpend = (weight: number): boolean =>
    withinCallShare() && client.remainingCredits() >= weight + snapshotReserve;
  const canSpendTracked = (): boolean =>
    withinCallShare() &&
    client.remainingCredits() >=
      methodCreditWeight("getMultipleAccounts") * 2 + methodCreditWeight("getBlockTime");

  const activity = new Map<
    string,
    { swaps: number; deposits: number; withdraws: number; signers: Set<string> }
  >();
  let discovered = 0;

  if (!discoverySkippedBackpressure && discoveryCreditCap >= 2) {
    try {
      // 1. Discover recent finalized PumpSwap transactions (bounded within discoveryCreditCap)
      const sigResp = await rpc("getSignaturesForAddress", [
        PUMPSWAP_PROGRAM_ID,
        { limit: 8, commitment: "finalized" },
      ]);
      const sigs = Array.isArray(sigResp.result)
        ? (sigResp.result as Record<string, unknown>[]).filter((s) => s.err === null)
        : [];

      for (const s of sigs.slice(0, 6)) {
        if (!canSpend(methodCreditWeight("getTransaction"))) break;
        try {
        const txResp = await rpc("getTransaction", [
          s.signature,
          {
            encoding: "jsonParsed",
            maxSupportedTransactionVersion: 1,
            commitment: "finalized",
          },
        ]);
        const parsed = classifyPumpSwapTx(txResp.result);
        for (const event of parsed) {
        if ((event.kind === "buy" || event.kind === "sell") && event.blockTime !== null &&
            typeof s.signature === "string" && Number.isSafeInteger(event.slot)) {
          await db.prepare(`INSERT OR IGNORE INTO indep_swap_witnesses
            (pool,signature,block_time,finalized_slot,received) VALUES (?1,?2,?3,?4,?5)`)
            .bind(event.pool, s.signature, event.blockTime, event.slot, opts.receiptClock?.() ?? now).run();
        }
        const rec = activity.get(event.pool) ?? {
          swaps: 0,
          deposits: 0,
          withdraws: 0,
          signers: new Set<string>(),
        };
        if (event.kind === "buy" || event.kind === "sell") rec.swaps += 1;
        else if (event.kind === "deposit") rec.deposits += 1;
        else if (event.kind === "withdraw") rec.withdraws += 1;
        if (event.signer) rec.signers.add(event.signer);
        activity.set(event.pool, rec);
        }
      } catch {
        continue;
      }
    }

    // 2. Enroll newly discovered pools up to maxPoolsTracked
    const room = Math.max(0, maxPoolsTracked - existingSet.size);
    const newCandidates = [...activity.keys()]
      .filter((p) => !existingSet.has(p))
      .slice(0, Math.min(room, 4));

    if (newCandidates.length > 0 && canSpend(methodCreditWeight("getMultipleAccounts"))) {
      const accResp = await rpc("getMultipleAccounts", [
        newCandidates,
        { encoding: "base64", commitment: "finalized" },
      ]);
      const resObj = accResp.result as Record<string, unknown>;
      const ctxSlot = Number((resObj.context as Record<string, unknown>).slot ?? 0);
      const vals = (resObj.value as (Record<string, unknown> | null)[]) ?? [];
      const decoded: DecodedPumpSwapPool[] = [];
      for (let i = 0; i < newCandidates.length; i++) {
        const v = vals[i];
        if (!v || v.owner !== PUMPSWAP_PROGRAM_ID || !Array.isArray(v.data)) continue;
        try {
          decoded.push(decodePumpSwapPool(newCandidates[i], String(v.data[0])));
        } catch {
          continue;
        }
      }
      if (decoded.length > 0 && canSpend(methodCreditWeight("getMultipleAccounts"))) {
        const mintResp = await rpc("getMultipleAccounts", [
          decoded.map((d) => d.baseMint),
          { encoding: "jsonParsed", commitment: "finalized" },
        ]);
        const mVals =
          ((mintResp.result as Record<string, unknown>).value as (Record<
            string,
            unknown
          > | null)[]) ?? [];
        const stmts: D1PreparedStatement[] = [];
        for (let i = 0; i < decoded.length; i++) {
          const d = decoded[i];
          const mInfo =
            (((mVals[i]?.data as Record<string, unknown>)?.parsed as Record<
              string,
              unknown
            >)?.info as Record<string, unknown>) ?? {};
          stmts.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO indep_pools
                   (pool, protocol, base_mint, quote_mint, quote_asset_class,
                    lp_mint, base_vault, quote_vault, creator, first_discovered_at,
                    discovery_slot, mint_decimals, mint_supply_raw,
                    mint_authority_active, freeze_authority_active, provenance_tier)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)`,
              )
              .bind(
                d.pool,
                "pumpswap",
                d.baseMint,
                d.quoteMint,
                d.quoteAssetClass,
                d.lpMint,
                d.baseVault,
                d.quoteVault,
                d.creator,
                now,
                ctxSlot,
                typeof mInfo.decimals === "number" ? mInfo.decimals : null,
                typeof mInfo.supply === "string" ? mInfo.supply : null,
                "mintAuthority" in mInfo ? (mInfo.mintAuthority !== null ? 1 : 0) : null,
                "freezeAuthority" in mInfo
                  ? mInfo.freezeAuthority !== null
                    ? 1
                    : 0
                  : null,
                PROVENANCE_INDEPENDENT,
              ),
          );
          discovered += 1;
        }
        if (stmts.length > 0) await db.batch(stmts);
      }
    }
    } catch (err) {
      discoveryError = err instanceof Error ? err.message : String(err);
    }
  }

  // 3. Fair round-robin snapshot of tracked independent pools (2 batched RPC calls for up to 20 pools!)
  const totalTrackedRow = await db
    .prepare("SELECT count(*) AS n FROM indep_pools")
    .first<{ n: number }>();
  const totalTracked = Number(totalTrackedRow?.n ?? 0);

  const trackedRes = await db
    .prepare(
      `SELECT p.pool, p.base_vault, p.quote_vault, p.quote_mint
       FROM indep_pools p
       LEFT JOIN (
         SELECT pool, max(slot) AS last_slot FROM indep_snapshots GROUP BY pool
       ) ls ON ls.pool = p.pool
       ORDER BY coalesce(ls.last_slot, 0) ASC, p.first_discovered_at ASC
       LIMIT ?1`,
    )
    .bind(maxPoolsTracked)
    .all<{
      pool: string;
      quote_mint: string;
      base_vault: string;
      quote_vault: string;
    }>();
  const tracked = trackedRes.results;
  let snapshotted = 0;
  let snapshotError: string | null = null;

  if (tracked.length > 0 && canSpendTracked()) {
    try {
      const pResp = await rpc("getMultipleAccounts", [
        tracked.map((t) => t.pool),
        { encoding: "base64", commitment: "finalized" },
      ]);
    const vaultAddrs: string[] = [];
    for (const t of tracked) {
      vaultAddrs.push(t.base_vault, t.quote_vault);
    }
    const vResp = await rpc("getMultipleAccounts", [
      vaultAddrs,
      { encoding: "jsonParsed", commitment: "finalized" },
    ]);
    const vObj = vResp.result as Record<string, unknown>;
    const finSlot = Number((vObj.context as Record<string, unknown>).slot ?? 0);
    const received = opts.receiptClock?.() ?? now;
    const chainTime = (await rpc("getBlockTime", [finSlot])).result;
    if (typeof chainTime !== "number" || !Number.isSafeInteger(chainTime) ||
        !Number.isSafeInteger(finSlot) || finSlot <= 0) throw new Error("missing_snapshot_chain_time");
    const pVals =
      ((pResp.result as Record<string, unknown>).value as (Record<
        string,
        unknown
      > | null)[]) ?? [];
    const vVals = (vObj.value as (Record<string, unknown> | null)[]) ?? [];

    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < tracked.length; i++) {
      const t = tracked[i];
      const pv = pVals[i];
      if (pv?.owner !== PUMPSWAP_PROGRAM_ID || !Array.isArray(pv.data)) continue;
      let decoded: DecodedPumpSwapPool;
      try { decoded = decodePumpSwapPool(t.pool, String(pv.data[0])); } catch { continue; }
      if (decoded.quoteVault !== t.quote_vault || decoded.baseVault !== t.base_vault ||
          decoded.quoteMint !== t.quote_mint) continue;
      const vaultBalance = (v: Record<string, unknown> | null, mint: string) => {
        const parsed = (v?.data as { parsed?: { type: string; info?: {
          mint: string; tokenAmount?: { amount: string; decimals: number }
        } } })?.parsed;
        const amt = parsed?.info?.tokenAmount;
        if (parsed?.type !== "account" || parsed.info?.mint !== mint || !amt ||
            !/^\d{1,20}$/.test(amt.amount) || !Number.isInteger(amt.decimals) ||
            amt.decimals < 0 || amt.decimals > 255 || BigInt(amt.amount) > 0xffffffffffffffffn) return null;
        return { raw: amt.amount, decimals: amt.decimals, ui: Number(amt.amount) / 10 ** amt.decimals };
      };
      const base = vaultBalance(vVals[2 * i], decoded.baseMint);
      const quote = vaultBalance(vVals[2 * i + 1], decoded.quoteMint);
      if (!base || !quote) continue;
      // Vault-state snapshots (`getMultipleAccounts`) do NOT measure per-pool 15m
      // transaction counts; the 6-tx global program discovery slice above is only for
      // discovering new pools and recording finalized swap witnesses. Represent
      // unmeasured activity counters explicitly as unavailable (NULL in `observed_*`
      // + `activity_counters_status = 'unavailable_not_sampled'`) rather than zero.
      // Legacy NOT NULL columns keep their schema default 0 only for backward compatibility.
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO indep_snapshots
               (slot, pool, received, finalized_slot, base_vault_amount,
                quote_vault_amount, lp_supply, swap_count, deposit_count,
                withdraw_count, unique_signers, provenance_tier, quote_raw, quote_decimals, chain_time,
                activity_counters_status, observed_swaps, observed_deposits,
                observed_withdraws, observed_unique_signers)
             VALUES (?1,?2,?3,?4,?5,?6,?7,0,0,0,0,?8,?9,?10,?11,'unavailable_not_sampled',NULL,NULL,NULL,NULL)`,
          )
          .bind(
            slot,
            t.pool,
            received,
            finSlot,
            base.ui,
            quote.ui,
            decoded.lpSupply,
            PROVENANCE_INDEPENDENT,
            quote.raw,
            quote.decimals,
            chainTime,
          ),
      );
      snapshotted += 1;
    }
      if (stmts.length > 0) await db.batch(stmts);
    } catch (err) {
      snapshotted = 0;
      snapshotError = err instanceof Error ? err.message : String(err);
    }
  }

  const coverageRatio =
    totalTracked > 0 ? Math.round((snapshotted / totalTracked) * 10000) / 10000 : 1.0;
  const stats = client.stats();

  await db
    .prepare(
      `INSERT OR REPLACE INTO indep_coverage_log
         (slot, tracked_pools, snapshotted_pools, coverage_ratio,
          discovery_skipped_backpressure, rpc_calls_used, rpc_budget,
          endpoint_host, recorded_at, rpc_credits_used)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`,
    )
    .bind(
      slot,
      totalTracked,
      snapshotted,
      coverageRatio,
      discoverySkippedBackpressure ? 1 : 0,
      stats.calls,
      maxRpcCalls,
      stats.endpointHost ?? stats.permittedHosts[0] ?? "none",
      now,
      stats.credits,
    )
    .run();

  const observationStatus: IndependentTickResult["observationStatus"] =
    stats.budgetExhausted === "no_permitted_endpoint"
      ? "failed"
      : totalTracked > 0 && snapshotted === totalTracked
        ? "ok"
        : snapshotted > 0
          ? "partial"
          : "failed";

  return {
    rpcCalls: stats.calls,
    rpcCredits: stats.credits,
    rpcCreditsLimit: stats.creditsLimit,
    throttled: stats.throttled,
    blockedSkipped: stats.blockedSkipped,
    discovered,
    snapshotted,
    trackedPools: totalTracked,
    coverageRatio,
    discoverySkippedBackpressure,
    endpointHost: stats.endpointHost,
    permittedHosts: stats.permittedHosts,
    budgetExhausted: stats.budgetExhausted,
    discoveryError,
    snapshotError,
    observationStatus,
  };
}

