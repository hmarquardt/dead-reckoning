/**
 * Independent Solana Mainnet PumpSwap AMM decoder and bounded RPC collector.
 * Provenance: strictly `independently_sourced_evidence` (zero CoinGecko dependency).
 */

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

export function classifyPumpSwapTx(txResult: unknown): ClassifiedTx | null {
  if (!txResult || typeof txResult !== "object") return null;
  const tx = txResult as Record<string, unknown>;
  const meta = (tx.meta as Record<string, unknown> | null) ?? null;
  if (!meta || meta.err !== null) return null;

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

  let pool: string | null = null;
  for (const ix of allIx) {
    if (
      ix.programId === PUMPSWAP_PROGRAM_ID &&
      Array.isArray(ix.accounts) &&
      typeof ix.accounts[0] === "string"
    ) {
      pool = ix.accounts[0];
      break;
    }
  }
  if (!pool) return null;

  const logs = Array.isArray(meta.logMessages) ? meta.logMessages : [];
  let kind: ClassifiedTx["kind"] = "other";
  for (const line of logs) {
    if (typeof line !== "string") continue;
    if (line.includes("Instruction: CreatePool")) {
      kind = "create_pool";
      break;
    }
    if (line.includes("Instruction: Buy")) {
      kind = "buy";
      break;
    }
    if (line.includes("Instruction: Sell")) {
      kind = "sell";
      break;
    }
    if (line.includes("Instruction: Deposit")) {
      kind = "deposit";
      break;
    }
    if (line.includes("Instruction: Withdraw")) {
      kind = "withdraw";
      break;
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

  return {
    pool,
    kind,
    slot: Number(tx.slot ?? 0),
    blockTime: typeof tx.blockTime === "number" ? tx.blockTime : null,
    signer,
  };
}

export type FetchLike = typeof fetch;

export async function runIndependentPumpSwapTick(
  db: D1Database,
  rpcUrlOrList: string | string[],
  slot: number,
  now: number,
  maxRpcCalls: number,
  maxPoolsTracked: number,
  fetchImpl: FetchLike = (...args) => fetch(...args),
): Promise<{
  rpcCalls: number;
  discovered: number;
  snapshotted: number;
  trackedPools: number;
  coverageRatio: number;
  discoverySkippedBackpressure: boolean;
  endpointHost: string;
}> {
  const rpcUrls = (Array.isArray(rpcUrlOrList) ? rpcUrlOrList : rpcUrlOrList.split(","))
    .map((u) => u.trim())
    .filter((u) => u.length > 0);
  if (rpcUrls.length === 0) {
    rpcUrls.push("https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com");
  }

  let rpcCalls = 0;
  let activeUrlIdx = 0;
  let lastEndpointHost = new URL(rpcUrls[0]).host;

  const rpc = async (method: string, params: unknown[]): Promise<Record<string, unknown>> => {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < rpcUrls.length; attempt++) {
      if (rpcCalls >= maxRpcCalls) {
        throw new Error("rpc_budget_exceeded");
      }
      const idx = (activeUrlIdx + attempt) % rpcUrls.length;
      const url = rpcUrls[idx];
      const host = new URL(url).host;
      rpcCalls += 1;
      const t0 = Date.now();
      let status = "transport";
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "DeadReckoningObservatory/1.0",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: rpcCalls, method, params }),
        });
        status = String(res.status);
        if (!res.ok) {
          const retryable = res.status === 403 || res.status === 429 || res.status >= 500;
          lastErr = new Error(`rpc_http_${res.status}`);
          if (retryable && attempt + 1 < rpcUrls.length && rpcCalls < maxRpcCalls) {
            continue;
          }
          throw lastErr;
        }
        const body = (await res.json()) as Record<string, unknown>;
        if (body.error) {
          status = "rpc_error";
          throw new Error("rpc_error");
        }
        activeUrlIdx = idx;
        lastEndpointHost = host;
        return body;
      } catch (err) {
        if (!lastErr) lastErr = err instanceof Error ? err : new Error(String(err));
        if (attempt + 1 >= rpcUrls.length || rpcCalls >= maxRpcCalls) {
          throw lastErr;
        }
      } finally {
        await db
          .prepare(
            "INSERT INTO indep_rpc_ledger (at, method, status, latency_ms) VALUES (?1, ?2, ?3, ?4)",
          )
          .bind(now, method, status, Date.now() - t0)
          .run();
      }
    }
    throw lastErr ?? new Error("rpc_failed");
  };

  // Reserve 2 RPC calls upfront for snapshotting tracked pools so open horizons are never starved
  const existingRes = await db
    .prepare("SELECT pool FROM indep_pools")
    .all<{ pool: string }>();
  const existingSet = new Set(existingRes.results.map((r) => r.pool));
  const reservedForSnapshots = existingSet.size > 0 ? 2 : 0;
  const discoveryCap = Math.max(0, maxRpcCalls - reservedForSnapshots);
  const discoverySkippedBackpressure = existingSet.size > 0 && discoveryCap < 3;

  const activity = new Map<
    string,
    { swaps: number; deposits: number; withdraws: number; signers: Set<string> }
  >();
  let discovered = 0;

  if (!discoverySkippedBackpressure && rpcCalls < discoveryCap) {
    // 1. Discover recent finalized PumpSwap transactions (bounded within discoveryCap)
    const sigResp = await rpc("getSignaturesForAddress", [
      PUMPSWAP_PROGRAM_ID,
      { limit: 8, commitment: "finalized" },
    ]);
    const sigs = Array.isArray(sigResp.result)
      ? (sigResp.result as Record<string, unknown>[]).filter((s) => s.err === null)
      : [];

    for (const s of sigs.slice(0, 6)) {
      if (rpcCalls + 2 + reservedForSnapshots > maxRpcCalls) break;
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
        if (!parsed) continue;
        const rec = activity.get(parsed.pool) ?? {
          swaps: 0,
          deposits: 0,
          withdraws: 0,
          signers: new Set<string>(),
        };
        if (parsed.kind === "buy" || parsed.kind === "sell") rec.swaps += 1;
        else if (parsed.kind === "deposit") rec.deposits += 1;
        else if (parsed.kind === "withdraw") rec.withdraws += 1;
        if (parsed.signer) rec.signers.add(parsed.signer);
        activity.set(parsed.pool, rec);
      } catch {
        continue;
      }
    }

    // 2. Enroll newly discovered pools up to maxPoolsTracked
    const room = Math.max(0, maxPoolsTracked - existingSet.size);
    const newCandidates = [...activity.keys()]
      .filter((p) => !existingSet.has(p))
      .slice(0, Math.min(room, 4));

    if (newCandidates.length > 0 && rpcCalls + 2 + reservedForSnapshots <= maxRpcCalls) {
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
      if (decoded.length > 0 && rpcCalls + 1 + reservedForSnapshots <= maxRpcCalls) {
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
  }

  // 3. Fair round-robin snapshot of tracked independent pools (2 batched RPC calls for up to 20 pools!)
  const totalTrackedRow = await db
    .prepare("SELECT count(*) AS n FROM indep_pools")
    .first<{ n: number }>();
  const totalTracked = Number(totalTrackedRow?.n ?? 0);

  const trackedRes = await db
    .prepare(
      `SELECT p.pool, p.base_vault, p.quote_vault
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
      base_vault: string;
      quote_vault: string;
    }>();
  const tracked = trackedRes.results;
  let snapshotted = 0;

  if (tracked.length > 0 && rpcCalls + 2 <= maxRpcCalls) {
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
    const pVals =
      ((pResp.result as Record<string, unknown>).value as (Record<
        string,
        unknown
      > | null)[]) ?? [];
    const vVals = (vObj.value as (Record<string, unknown> | null)[]) ?? [];

    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < tracked.length; i++) {
      const t = tracked[i];
      let lpSupply: number | null = null;
      const pv = pVals[i];
      if (pv && Array.isArray(pv.data)) {
        try {
          lpSupply = decodePumpSwapPool(t.pool, String(pv.data[0])).lpSupply;
        } catch {
          lpSupply = null;
        }
      }
      const bv = vVals[2 * i];
      const qv = vVals[2 * i + 1];
      const bAmt =
        ((((bv?.data as Record<string, unknown>)?.parsed as Record<string, unknown>)
          ?.info as Record<string, unknown>)?.tokenAmount as Record<string, unknown>)
          ?.uiAmount ?? null;
      const qAmt =
        ((((qv?.data as Record<string, unknown>)?.parsed as Record<string, unknown>)
          ?.info as Record<string, unknown>)?.tokenAmount as Record<string, unknown>)
          ?.uiAmount ?? null;
      const act = activity.get(t.pool);
      stmts.push(
        db
          .prepare(
            `INSERT OR REPLACE INTO indep_snapshots
               (slot, pool, received, finalized_slot, base_vault_amount,
                quote_vault_amount, lp_supply, swap_count, deposit_count,
                withdraw_count, unique_signers, provenance_tier)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)`,
          )
          .bind(
            slot,
            t.pool,
            now,
            finSlot,
            typeof bAmt === "number" ? bAmt : null,
            typeof qAmt === "number" ? qAmt : null,
            lpSupply,
            act?.swaps ?? 0,
            act?.deposits ?? 0,
            act?.withdraws ?? 0,
            act?.signers.size ?? 0,
            PROVENANCE_INDEPENDENT,
          ),
      );
      snapshotted += 1;
    }
    if (stmts.length > 0) await db.batch(stmts);
  }

  const coverageRatio =
    totalTracked > 0 ? Math.round((snapshotted / totalTracked) * 10000) / 10000 : 1.0;

  await db
    .prepare(
      `INSERT OR REPLACE INTO indep_coverage_log
         (slot, tracked_pools, snapshotted_pools, coverage_ratio,
          discovery_skipped_backpressure, rpc_calls_used, rpc_budget,
          endpoint_host, recorded_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`,
    )
    .bind(
      slot,
      totalTracked,
      snapshotted,
      coverageRatio,
      discoverySkippedBackpressure ? 1 : 0,
      rpcCalls,
      maxRpcCalls,
      lastEndpointHost,
      now,
    )
    .run();

  return {
    rpcCalls,
    discovered,
    snapshotted,
    trackedPools: totalTracked,
    coverageRatio,
    discoverySkippedBackpressure,
    endpointHost: lastEndpointHost,
  };
}
