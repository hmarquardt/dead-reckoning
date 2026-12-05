/**
 * Phase 5.3 — attestation scheduler.
 *
 * The defect under repair: exactly one commitment was broadcast per tick, newest first, so the
 * conventional round always took the single slot and every scheduled AI round was retried 15
 * minutes later, long after its (origin − 300 s) window had closed. These tests pin the
 * replacement contract: both lanes in one tick, earliest deadline first, atomic duplicate
 * protection, re-verification instead of re-broadcast, bounded retries, and no backdating.
 */

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  MEMO_PROGRAM_ID,
  attestDueCommitments,
  canonicalMemoPayload,
} from "../src/attestation.ts";
import { base58Encode } from "../src/pumpswap.ts";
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

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const ORIGIN = 1_796_328_000;

type Db = ReturnType<typeof createTestD1>["db"];

function makeSigner(): { pubkey: string; seed: Uint8Array } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pubDer = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const privDer = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  return {
    pubkey: base58Encode(new Uint8Array(pubDer.subarray(pubDer.length - 32))),
    seed: new Uint8Array(privDer.subarray(privDer.length - 32)),
  };
}

/** The memo payload is the only printable run inside the signed message. */
function memoOf(base64Tx: string): string {
  const text = Buffer.from(base64Tx, "base64").toString("latin1");
  const start = text.indexOf("DR1|");
  if (start < 0) return "";
  let end = start;
  while (end < text.length) {
    const code = text.charCodeAt(end);
    if (code < 0x20 || code > 0x7e) break;
    end += 1;
  }
  return text.slice(start, end);
}

interface FakeDevnet {
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  sent: { signature: string; memo: string; at: number }[];
  polls: Record<string, number>;
  calls: string[];
}

function fakeDevnet(opts: {
  signer: { pubkey: string };
  clock: () => number;
  finalizeAfterPolls?: number;
  blockTimeOffset?: number;
  /** Transactions broadcast by an earlier pass, which a re-verification must be able to read. */
  known?: { signature: string; memo: string }[];
}): FakeDevnet {
  const blockhash = base58Encode(new Uint8Array(32).fill(7));
  const sent: FakeDevnet["sent"] = [];
  const readable = new Map<string, string>();
  for (const k of opts.known ?? []) readable.set(k.signature, k.memo);
  const polls: Record<string, number> = {};
  const calls: string[] = [];
  const fetchImpl = async (_input: string, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; params: unknown[] };
    calls.push(body.method);
    if (body.method === "getGenesisHash") {
      return Response.json({ jsonrpc: "2.0", id: 1, result: GENESIS });
    }
    if (body.method === "getLatestBlockhash") {
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { context: { slot: 1 }, value: { blockhash } },
      });
    }
    if (body.method === "sendTransaction") {
      const base64 = String(body.params[0]);
      const signature = base58Encode(Buffer.from(base64, "base64").subarray(1, 65));
      const memo = memoOf(base64);
      sent.push({ signature, memo, at: opts.clock() });
      readable.set(signature, memo);
      return Response.json({ jsonrpc: "2.0", id: 1, result: signature });
    }
    const signature = String(body.params[0]);
    polls[signature] = (polls[signature] ?? 0) + 1;
    const memo = readable.get(signature);
    if (memo === undefined) return Response.json({ jsonrpc: "2.0", id: 1, result: null });
    if (polls[signature] <= (opts.finalizeAfterPolls ?? 0)) {
      return Response.json({ jsonrpc: "2.0", id: 1, result: null });
    }
    return Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: {
        slot: 529_000_000,
        blockTime: opts.clock() + (opts.blockTimeOffset ?? -1),
        meta: { err: null, logMessages: [] },
        transaction: {
          signatures: [signature],
          message: {
            accountKeys: [{ pubkey: opts.signer.pubkey, signer: true }],
            instructions: [{ programId: MEMO_PROGRAM_ID, parsed: memo }],
          },
        },
      },
    });
  };
  return { fetchImpl, sent, polls, calls };
}

interface LaneSeed {
  roundId: string;
  deadline: number;
  createdAt: number;
  root: string;
}

async function seedLane(db: Db, l: LaneSeed): Promise<string> {
  const memo = canonicalMemoPayload(l.roundId, 6, l.root, l.deadline);
  await db
    .prepare(
      `INSERT INTO forecast_rounds
         (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
          feature_version, prompt_version, status)
       VALUES (?1,?2,?3,1,'swap_activity_persists','independently_sourced_evidence',
               'independent/v2.0','p','open')`,
    )
    .bind(l.roundId, l.createdAt, ORIGIN)
    .run();
  await db
    .prepare(
      `INSERT INTO forecast_commitments
         (round_id, merkle_root, leaf_count, memo_payload, cluster, deadline_utc, created_at)
       VALUES (?1,?2,6,?3,'local_merkle_staged',?4,?5)`,
    )
    .bind(l.roundId, l.root, memo, l.deadline, l.createdAt)
    .run();
  return memo;
}

async function read(db: Db, roundId: string) {
  return db
    .prepare(
      `SELECT a.verified, a.reason, a.tx_signature AS tx, c.attempts
         FROM forecast_attestations a JOIN forecast_commitments c USING(round_id)
        WHERE a.round_id = ?1`,
    )
    .bind(roundId)
    .first<{ verified: number; reason: string; tx: string | null; attempts: number }>();
}

/** Both lanes, one tick, earliest deadline first. */
test("conventional and AI commitments are both attested in the same tick", async () => {
  const { db } = createTestD1(SCHEMA);
  const signer = makeSigner();
  let now = ORIGIN - 600;
  const clock = () => now;
  const ai = {
    roundId: "ai-1796327400-1h",
    deadline: ORIGIN - 200,
    createdAt: ORIGIN - 590,
    root: "a".repeat(64),
  };
  const conventional = {
    roundId: "indep-1796327400-1h",
    deadline: ORIGIN - 20,
    createdAt: ORIGIN - 600,
    root: "c".repeat(64),
  };
  const aiMemo = await seedLane(db, ai);
  const convMemo = await seedLane(db, conventional);
  const devnet = fakeDevnet({ signer, clock });

  const res = await attestDueCommitments({
    db,
    signer,
    rpcUrl: "https://api.devnet.solana.com",
    now,
    clock,
    fetchImpl: devnet.fetchImpl as never,
    maxSubmissions: 2,
    maxPolls: 2,
    pollIntervalMs: 1,
  });

  assert.equal(res.submitted, 2);
  assert.equal(res.verified, 2);
  assert.equal(devnet.sent.length, 2);
  // Earliest deadline (the AI round) goes first, even though it was created later.
  assert.equal(devnet.sent[0].memo, aiMemo);
  assert.equal(devnet.sent[1].memo, convMemo);
  assert.equal((await read(db, ai.roundId))?.verified, 1);
  assert.equal((await read(db, conventional.roundId))?.verified, 1);
});

test("an overlapping execution cannot broadcast the same commitment twice", async () => {
  const { db } = createTestD1(SCHEMA);
  const signer = makeSigner();
  const now = ORIGIN - 600;
  const clock = () => now;
  const l = { roundId: "ai-1796327400-2h", deadline: ORIGIN - 200, createdAt: now, root: "b".repeat(64) };
  await seedLane(db, l);
  const devnet = fakeDevnet({ signer, clock });
  const run = () =>
    attestDueCommitments({
      db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
      fetchImpl: devnet.fetchImpl as never, maxSubmissions: 2, maxPolls: 2, pollIntervalMs: 1,
    });

  const [a, b] = await Promise.all([run(), run()]);
  assert.equal(devnet.sent.length, 1, "exactly one broadcast for one commitment");
  assert.equal(a.submitted + b.submitted, 1);
  assert.equal((await read(db, l.roundId))?.verified, 1);
  assert.equal((await read(db, l.roundId))?.attempts, 1);
});

test("slow finality is re-read, never re-broadcast", async () => {
  const { db } = createTestD1(SCHEMA);
  const signer = makeSigner();
  let now = ORIGIN - 400;
  const clock = () => now;
  const l = { roundId: "ai-1796327400-3h", deadline: ORIGIN - 120, createdAt: now, root: "d".repeat(64) };
  const memo = await seedLane(db, l);

  // First pass: the transaction is accepted but never appears finalized inside the budget.
  const slow = fakeDevnet({ signer, clock, finalizeAfterPolls: 99 });
  const first = await attestDueCommitments({
    db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
    fetchImpl: slow.fetchImpl as never, maxSubmissions: 1, maxPolls: 2, pollIntervalMs: 1,
  });
  assert.equal(first.submitted, 1);
  assert.equal(first.verified, 0);
  const afterFirst = await read(db, l.roundId);
  assert.equal(afterFirst?.reason, "transaction_not_found_or_not_finalized");
  assert.ok(afterFirst?.tx, "the signature is persisted for re-reading");

  // Backoff has not elapsed: nothing is broadcast.
  const quick = fakeDevnet({ signer, clock });
  const tooSoon = await attestDueCommitments({
    db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
    fetchImpl: quick.fetchImpl as never, maxSubmissions: 1, maxPolls: 2, pollIntervalMs: 1,
    retryBackoffSeconds: 120,
  });
  assert.equal(tooSoon.submitted, 0);
  assert.equal(tooSoon.deferred, 1);
  assert.equal(quick.sent.length, 0);

  // After the backoff the same signature is verified -- no second broadcast.
  now += 200;
  const fresh = fakeDevnet({
    signer,
    clock,
    known: [{ signature: String(afterFirst?.tx), memo }],
  });
  const second = await attestDueCommitments({
    db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
    fetchImpl: fresh.fetchImpl as never, maxSubmissions: 1, maxPolls: 2, pollIntervalMs: 1,
    retryBackoffSeconds: 120,
  });
  assert.equal(fresh.sent.length, 0, "re-verification must not broadcast");
  assert.equal(second.reverified, 1);
  assert.equal(second.verified, 1);
  const afterSecond = await read(db, l.roundId);
  assert.equal(afterSecond?.verified, 1);
  assert.equal(afterSecond?.tx, afterFirst?.tx);
});

test("an expired commitment is recorded once and never backdated", async () => {
  const { db } = createTestD1(SCHEMA);
  const signer = makeSigner();
  const now = ORIGIN + 60;
  const clock = () => now;
  const l = { roundId: "indep-1796327400-4h", deadline: ORIGIN - 30, createdAt: ORIGIN - 300, root: "e".repeat(64) };
  await seedLane(db, l);
  const devnet = fakeDevnet({ signer, clock });
  const run = () =>
    attestDueCommitments({
      db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
      fetchImpl: devnet.fetchImpl as never, maxSubmissions: 2, maxPolls: 2, pollIntervalMs: 1,
    });

  const first = await run();
  assert.equal(first.submitted, 0);
  assert.equal(first.expired, 1);
  assert.equal(first.skipped_reason, "commitment_window_elapsed");
  assert.equal(devnet.sent.length, 0, "expired commitments are never broadcast");
  const row = await read(db, l.roundId);
  assert.equal(row?.reason, "commitment_window_elapsed");
  assert.equal(row?.verified, 0);
  assert.equal(row?.tx, null);

  // A later run adds nothing and still does not broadcast.
  const second = await run();
  assert.equal(second.submitted, 0);
  assert.equal(second.considered, 0, "terminal rows leave the queue");
  assert.equal(devnet.sent.length, 0);
});

test("attempts are bounded so a failing round cannot storm Devnet", async () => {
  const { db } = createTestD1(SCHEMA);
  const signer = makeSigner();
  const now = ORIGIN - 300;
  const clock = () => now;
  const l = { roundId: "ai-1796327400-5h", deadline: ORIGIN - 100, createdAt: now, root: "f".repeat(64) };
  await seedLane(db, l);
  const devnet = fakeDevnet({ signer, clock, finalizeAfterPolls: 99 });

  for (let i = 0; i < 5; i++) {
    await attestDueCommitments({
      db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
      fetchImpl: devnet.fetchImpl as never, maxSubmissions: 1, maxPolls: 1, pollIntervalMs: 1,
      retryBackoffSeconds: 0, maxAttemptsPerRound: 3,
    });
  }
  // One broadcast, re-read at most three times, then the round is left to expire.
  assert.equal(devnet.sent.length, 1, "a broadcast transaction is never re-broadcast");
  assert.equal((await read(db, l.roundId))?.attempts, 3);
  const pollsBefore = devnet.calls.filter((c) => c === "getTransaction").length;
  const after = await attestDueCommitments({
    db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
    fetchImpl: devnet.fetchImpl as never, maxSubmissions: 1, maxPolls: 1, pollIntervalMs: 1,
    retryBackoffSeconds: 0, maxAttemptsPerRound: 3,
  });
  assert.equal(after.submitted + after.reverified, 0, "the attempt bound holds");
  assert.equal(devnet.calls.filter((c) => c === "getTransaction").length, pollsBefore);
});

test("an existing late-finality record is preserved, not rewritten as expired", async () => {
  const { db } = createTestD1(SCHEMA);
  const signer = makeSigner();
  const now = ORIGIN + 600;
  const clock = () => now;
  const l = { roundId: "indep-1796327400-6h", deadline: ORIGIN - 30, createdAt: ORIGIN - 300, root: "9".repeat(64) };
  await seedLane(db, l);
  // A transaction that finalized, but whose finality was observed after the deadline.
  await db
    .prepare(
      `INSERT INTO forecast_attestations
         (round_id, cluster, signer, memo_payload, tx_signature, finalized_slot, block_time,
          verified, reason, origin_utc, horizon_hours, created_at)
       VALUES (?1,'devnet',?2,'memo','sig-late',529000001,?3,0,'finality_observed_after_deadline',?4,1,?5)`,
    )
    .bind(l.roundId, signer.pubkey, ORIGIN - 60, ORIGIN, ORIGIN - 20)
    .run();

  const devnet = fakeDevnet({ signer, clock });
  const res = await attestDueCommitments({
    db, signer, rpcUrl: "https://api.devnet.solana.com", now, clock,
    fetchImpl: devnet.fetchImpl as never, maxSubmissions: 2, maxPolls: 1, pollIntervalMs: 1,
  });
  assert.equal(res.submitted, 0);
  assert.equal(devnet.sent.length, 0);
  const row = await db
    .prepare("SELECT reason, tx_signature FROM forecast_attestations WHERE round_id = ?1")
    .bind(l.roundId)
    .first<{ reason: string; tx_signature: string | null }>();
  assert.equal(row?.reason, "finality_observed_after_deadline");
  assert.equal(row?.tx_signature, "sig-late");
});
