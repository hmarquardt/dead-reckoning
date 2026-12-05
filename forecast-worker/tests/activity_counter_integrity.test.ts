/**
 * Priority 4 — Activity counter integrity tests.
 *
 * Verifies:
 *   - Historical snapshot rows are preserved untouched and annotated `legacy_unmeasured_zero`
 *   - New vault-state snapshots mark activity counters explicitly as unavailable
 *     (`NULL` in `observed_*` + `activity_counters_status = 'unavailable_not_sampled'`)
 *   - Observed reserve immobility is reported separately from transaction-verified inactivity
 *   - Published independent ecology summary passes fail-closed validation with zero entity IDs
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  QUOTE_UNIT_EPOCH_START_UTC,
  collectIndependentEcologySummary,
} from "../src/forecast_engine.ts";
import {
  buildIndependentPublicArtifact,
  validatePublicArtifact,
} from "../src/publication.ts";
import { PUMPSWAP_PROGRAM_ID, base58Encode, runIndependentPumpSwapTick } from "../src/pumpswap.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = [
  "0001_forecast_init.sql",
  "0002_coverage_and_fairness.sql",
  "0003_rpc_governance_and_publication.sql",
  "0004_independent_evidence.sql",
  "0005_alert_delivery.sql",
  "0006_ai_competition.sql",
  "0007_ai_integrity.sql",
  "0008_transaction_coverage.sql",
  "0009_coverage_probe_detail.sql",
  "0010_attestation_scheduler.sql",
  "0011_multi_horizon_evaluation.sql",
  "0012_coverage_queue.sql",
  "0013_activity_counter_integrity.sql",
].map((f) => join(HERE, "..", "migrations", f));

function makePoolAccountBase64(): string {
  const buf = new Uint8Array(301);
  buf.set([0xf1, 0x9a, 0x6d, 0x04, 0x11, 0xb1, 0x6d, 0xbc], 0);
  buf[8] = 254;
  const view = new DataView(buf.buffer);
  view.setUint16(9, 1, true);
  buf.fill(0x11, 11, 43);
  buf.fill(0x22, 43, 75);
  buf.set(
    Buffer.from("069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001", "hex"),
    75,
  );
  buf.fill(0x44, 107, 139);
  buf.fill(0x55, 139, 171);
  buf.fill(0x66, 171, 203);
  view.setBigUint64(203, 1000000n, true);
  return Buffer.from(buf).toString("base64");
}

test("new vault snapshots represent unmeasured activity counters as unavailable (NULL) while preserving legacy rows", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const poolAddr = base58Encode(new Uint8Array(32).fill(0x77));
    const signerAddr = base58Encode(new Uint8Array(32).fill(0x88));

    // Seed a historical pre-fix row with its original 0 values (must be preserved untouched).
    const t0 = QUOTE_UNIT_EPOCH_START_UTC + 7200;
    adapter.raw.exec(
      `INSERT INTO indep_pools
         (pool, protocol, base_mint, quote_mint, quote_asset_class, lp_mint, base_vault,
          quote_vault, creator, first_discovered_at, discovery_slot, provenance_tier)
       VALUES ('${poolAddr}','pumpswap','${base58Encode(new Uint8Array(32).fill(0x22))}',
               'So11111111111111111111111111111111111111112','native_wrapped_sol',
               '${base58Encode(new Uint8Array(32).fill(0x44))}','${base58Encode(new Uint8Array(32).fill(0x55))}',
               '${base58Encode(new Uint8Array(32).fill(0x66))}','${base58Encode(new Uint8Array(32).fill(0x11))}',
               ${t0 - 3600}, 100, 'independently_sourced_evidence');
       INSERT INTO indep_snapshots
         (slot, pool, received, finalized_slot, base_vault_amount, quote_vault_amount,
          lp_supply, swap_count, deposit_count, withdraw_count, unique_signers,
          provenance_tier, quote_raw, quote_decimals, chain_time)
       VALUES (${t0}, '${poolAddr}', ${t0 + 5}, 101, 500, 100, 1000000, 0, 0, 0, 0,
               'independently_sourced_evidence', '100000000000', 9, ${t0 + 4});`,
    );

    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { method, params, id } = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params: unknown[];
      };
      let result: unknown = null;
      if (method === "getSignaturesForAddress") {
        result = [{ signature: "sig-disc-1", err: null, slot: 105 }];
      } else if (method === "getTransaction") {
        result = {
          slot: 105,
          blockTime: t0 + 900,
          meta: {
            err: null,
            innerInstructions: [
              {
                index: 0,
                instructions: [
                  {
                    programId: PUMPSWAP_PROGRAM_ID,
                    data: base58Encode(Uint8Array.from([0x66, 0x06, 0x3d, 0x12, 0x01, 0xda, 0xeb, 0xea])),
                    accounts: [poolAddr],
                  },
                ],
              },
            ],
          },
          transaction: {
            message: { accountKeys: [{ pubkey: signerAddr, signer: true }], instructions: [] },
          },
        };
      } else if (method === "getBlockTime") {
        result = t0 + 905;
      } else if (method === "getMultipleAccounts") {
        const addrs = params[0] as string[];
        const opts = params[1] as { encoding?: string };
        if (opts.encoding === "base64") {
          result = {
            context: { slot: 106 },
            value: addrs.map(() => ({
              owner: PUMPSWAP_PROGRAM_ID,
              data: [makePoolAccountBase64(), "base64"],
            })),
          };
        } else {
          result = {
            context: { slot: 106 },
            value: addrs.map((_, idx) => ({
              data: {
                parsed: {
                  type: "account",
                  info: {
                    mint:
                      idx % 2 === 0
                        ? base58Encode(new Uint8Array(32).fill(0x22))
                        : "So11111111111111111111111111111111111111112",
                    tokenAmount: {
                      decimals: 9,
                      amount: idx % 2 === 0 ? "500000000000" : "100000000000",
                    },
                  },
                },
              },
            })),
          };
        }
      }
      return Response.json({ jsonrpc: "2.0", id, result });
    };

    const tick = await runIndependentPumpSwapTick({
      db,
      rpcUrls: ["https://mock-rpc.example"],
      slot: t0 + 900,
      now: t0 + 910,
      maxRpcCalls: 12,
      creditsPerTick: 24,
      dailyCredits: 5000,
      monthlyCredits: 100000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      endpointCooldownSeconds: 900,
      maxPoolsTracked: 20,
      fetchImpl,
    });
    assert.equal(tick.snapshotted, 1);

    const rows = await db
      .prepare(
        `SELECT slot, activity_counters_status, observed_swaps, observed_deposits,
                observed_withdraws, observed_unique_signers
           FROM indep_snapshots ORDER BY slot ASC`,
      )
      .all<{
        slot: number;
        activity_counters_status: string;
        observed_swaps: number | null;
        observed_deposits: number | null;
        observed_withdraws: number | null;
        observed_unique_signers: number | null;
      }>();

    assert.equal(rows.results.length, 2);
    // Legacy row preserved untouched and explicitly annotated.
    assert.equal(rows.results[0].activity_counters_status, "legacy_unmeasured_zero");
    assert.equal(rows.results[0].observed_swaps, null);
    // New row explicitly marked unavailable with NULL counters (never copied from global discovery slice).
    assert.equal(rows.results[1].activity_counters_status, "unavailable_not_sampled");
    assert.equal(rows.results[1].observed_swaps, null);
    assert.equal(rows.results[1].observed_deposits, null);
    assert.equal(rows.results[1].observed_withdraws, null);
    assert.equal(rows.results[1].observed_unique_signers, null);

    // Witness from discovery was still genuinely recorded in indep_swap_witnesses!
    const witness = await db
      .prepare("SELECT count(*) AS n FROM indep_swap_witnesses WHERE pool = ?1")
      .bind(poolAddr)
      .first<{ n: number }>();
    assert.equal(witness?.n, 1);

    // Ecology summary separates reserve immobility from transaction-verified inactivity and passes publication validation.
    const ecology = await collectIndependentEcologySummary(db, t0 + 920);
    assert.equal(ecology.reserve_immobility.immobile_pools, 1);
    assert.match(ecology.reserve_immobility.caveat, /not proof of zero trading/i);
    assert.equal(ecology.activity_counters.status, "unavailable_not_sampled");
    assert.equal(ecology.activity_counters.legacy_unmeasured_zero_rows, 1);
    assert.equal(ecology.activity_counters.unavailable_marked_rows, 1);
    assert.equal(ecology.transaction_coverage_24h.swap_witnesses_24h, 1);

    const artifact = buildIndependentPublicArtifact({
      generatedAtUtc: new Date((t0 + 920) * 1000).toISOString(),
      counts: {
        independentPools: 1,
        independentSnapshots: 2,
        rounds: 0,
        challenges: 0,
        forecasts: 0,
        abstentions: 0,
        resolutions: 0,
        resolvedPositive: 0,
        resolvedNegative: 0,
        censoredIncompleteCoverage: 0,
        ineligibleAtOrigin: 0,
        commitments: 0,
        verifiedCommitments: 0,
      },
      coverage: {
        trackedPools: 1,
        snapshottedPools: 1,
        coverageRatio: 1,
        discoverySkippedBackpressure: false,
        windowsObserved24h: 2,
        windowsExpected24h: 96,
        missingWindows24h: 94,
        lastSnapshotUtc: new Date((t0 + 910) * 1000).toISOString(),
        stale: false,
      },
      rpc: {
        creditsUsedDay: 5,
        dailyBudget: 5000,
        creditsUsedMonth: 5,
        monthlyBudget: 100000,
        calls24h: 5,
        throttled24h: 0,
        blockedEndpoints: 0,
        provider: "authenticated_keyed_solana_rpc",
      },
      models: [],
      receipts: [],
      attestation: {
        verified: 0,
        failed: 0,
        lastSignature: null,
        lastVerifiedAtUtc: null,
        cluster: "devnet",
      },
      publication: {
        lastStatus: "ok",
        lastAtUtc: null,
        artifactId: null,
        failures24h: 0,
      },
      alerts: [],
      independentEcology: ecology,
    });
    const validated = validatePublicArtifact(artifact);
    assert.ok(validated.panels.observatory.independent_ecology);
    // Zero base58 entity identifiers leaked into ecology summary.
    assert.doesNotMatch(
      JSON.stringify(validated.panels.observatory.independent_ecology),
      /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/,
    );
  } finally {
    adapter.close();
  }
});
