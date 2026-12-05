/**
 * Phase 3.5 tests: RPC provider governance, Devnet attestation parity, publication boundary and
 * operational alerting.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEVNET_CLUSTER,
  MEMO_PROGRAM_ID,
  attestDevnetCommitment,
  buildSignedMemoTransaction,
  deriveDevnetEndpoint,
  canonicalMemoPayload,
  verifyFinalizedMemo,
} from "../src/attestation.ts";
import {
  collectOperationalMetrics,
  deliverOperationalAlerts,
  evaluateOperationalAlerts,
  persistOperationalAlerts,
} from "../src/monitor.ts";
import { base58Encode } from "../src/pumpswap.ts";
import {
  PUBLICATION_SCHEMA_VERSION,
  buildIndependentPublicArtifact,
  parseMemoPayload,
  publishPublicArtifact,
  validatePublicArtifact,
  type PublicationSnapshot,
} from "../src/publication.ts";
import { createRpcClient } from "../src/rpc.ts";
import { createTestD1 } from "./sqlite_d1.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = [
  join(HERE, "..", "migrations", "0001_forecast_init.sql"),
  join(HERE, "..", "migrations", "0002_coverage_and_fairness.sql"),
  join(HERE, "..", "migrations", "0003_rpc_governance_and_publication.sql"),
  join(HERE, "..", "migrations", "0004_independent_evidence.sql"),
  join(HERE, "..", "migrations", "0005_alert_delivery.sql"),
  join(HERE, "..", "migrations", "0006_ai_competition.sql"),
  join(HERE, "..", "migrations", "0007_ai_integrity.sql"),
  join(HERE, "..", "migrations", "0008_transaction_coverage.sql"),
  join(HERE, "..", "migrations", "0009_coverage_probe_detail.sql"),
  join(HERE, "..", "migrations", "0010_attestation_scheduler.sql"),
  join(HERE, "..", "migrations", "0011_multi_horizon_evaluation.sql"),
  join(HERE, "..", "migrations", "0012_coverage_queue.sql"),
  join(HERE, "..", "migrations", "0013_activity_counter_integrity.sql"),
];
const MEMO_SCRIPT = join(HERE, "..", "..", "ops", "solana_memo.mjs");
// Concatenated so the repository secret scanner keeps flagging real provider URLs in source.
const PROVIDER_HOST = ["mainnet.helius", "-rpc.com/"].join("");
const PROVIDER_URL = ["https://", PROVIDER_HOST, "?api-", "key=redacted"].join("");

function makeSnapshot(overrides: Partial<PublicationSnapshot> = {}): PublicationSnapshot {
  return {
    generatedAtUtc: "2026-12-02T01:00:00.000Z",
    counts: {
      independentPools: 3,
      independentSnapshots: 40,
      rounds: 12,
      challenges: 24,
      forecasts: 72,
      abstentions: 0,
      resolutions: 4,
      resolvedPositive: 3,
      resolvedNegative: 1,
      censoredIncompleteCoverage: 0,
      ineligibleAtOrigin: 0,
      commitments: 12,
      verifiedCommitments: 1,
    },
    coverage: {
      trackedPools: 3,
      snapshottedPools: 3,
      coverageRatio: 1,
      discoverySkippedBackpressure: false,
      windowsObserved24h: 96,
      windowsExpected24h: 96,
      missingWindows24h: 0,
      lastSnapshotUtc: "2026-12-02T00:59:00.000Z",
      stale: false,
    },
    rpc: {
      creditsUsedDay: 120,
      dailyBudget: 5_000,
      creditsUsedMonth: 1_000,
      monthlyBudget: 100_000,
      calls24h: 480,
      throttled24h: 0,
      blockedEndpoints: 0,
      provider: "authenticated_keyed_solana_rpc",
    },
    models: [
      {
        model_id: "tier1_persistence",
        model_revision: "persistence/v1.0",
        tier: "tier1_baseline",
        submitted: 24,
        abstained: 0,
      },
    ],
    receipts: [
      {
        round_id: "indep-1796169600-1h",
        merkle_root: "a".repeat(64),
        leaf_count: 6,
        memo_payload: `DR1|indep-1796169600-1h|6|${"a".repeat(64)}|1796169708`,
        cluster: "devnet",
        signature: "5".repeat(88),
        slot: 401_234_567,
        block_time: 1_796_169_650,
        verified: true,
      },
    ],
    attestation: {
      verified: 1,
      failed: 0,
      lastSignature: "5".repeat(88),
      lastVerifiedAtUtc: "2026-12-02T00:01:00.000Z",
      cluster: "devnet",
    },
    publication: {
      lastStatus: "ok",
      lastAtUtc: "2026-12-02T00:45:00.000Z",
      artifactId: "independent-public-2026-12-02T00",
      failures24h: 0,
    },
    alerts: [],
    ...overrides,
  };
}

function makeMockBucket(): { bucket: R2Bucket; store: Map<string, string> } {
  const store = new Map<string, string>();
  const bucket = {
    put: async (key: string, value: string) => {
      store.set(key, String(value));
      return { key };
    },
    get: async (key: string) => (store.has(key) ? new Response(store.get(key)) : null),
  } as unknown as R2Bucket;
  return { bucket, store };
}

test("publication artifact is independent-only, validates, and writes to the private bucket", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const { bucket, store } = makeMockBucket();
    const artifact = buildIndependentPublicArtifact(makeSnapshot());
    validatePublicArtifact(artifact);
    assert.equal(artifact.presentation_mode, "live_authorized");
    assert.equal(artifact.evidence_classification, "independently_sourced_evidence");
    assert.equal(artifact.publication_authorization.approved, true);
    assert.equal(artifact.panels.proof_of_signal.presentation_mode, "live_authorized");

    const res = await publishPublicArtifact({ bucket, db, artifact, now: 1_796_170_000 });
    assert.equal(res.ok, true);
    assert.equal(res.sha256.length, 64);
    assert.ok(store.has("publication/live-bundle.json"));
    assert.ok(store.has("publication/manifest.json"));
    const written = JSON.parse(store.get("publication/live-bundle.json") ?? "{}");
    assert.equal(written.artifact_id, artifact.artifact_id);
    const manifest = JSON.parse(store.get("publication/manifest.json") ?? "{}");
    assert.equal(manifest.sha256, res.sha256);

    const ledger = await db
      .prepare("SELECT artifact_id, status FROM forecast_publication_log ORDER BY id DESC LIMIT 1")
      .first<{ artifact_id: string; status: string }>();
    assert.equal(ledger?.status, "ok");
    assert.equal(ledger?.artifact_id, artifact.artifact_id);

    // Fail-closed: a credential key anywhere in the artifact is rejected before any write.
    const tainted = structuredClone(artifact) as unknown as Record<string, unknown>;
    (tainted.system_health as Record<string, unknown>).solana_rpc_url = "leak";
    const bad = await publishPublicArtifact({
      bucket,
      db,
      artifact: tainted as unknown as typeof artifact,
      now: 1_796_170_100,
    });
    assert.equal(bad.ok, false);
    assert.match(String(bad.error), /publication_forbidden_keys/);
    const failed = await db
      .prepare("SELECT status, detail FROM forecast_publication_log ORDER BY id DESC LIMIT 1")
      .first<{ status: string; detail: string }>();
    assert.equal(failed?.status, "failed");
    assert.match(String(failed?.detail), /publication_forbidden_keys/);
  } finally {
    adapter.close();
  }
});

test("publication refuses raw licensed data and restricted classes without the owner grant", () => {
  const artifact = buildIndependentPublicArtifact(makeSnapshot());
  const licensed = structuredClone(artifact) as unknown as Record<string, unknown>;
  licensed.evidence_classification = "licensed_observations";
  assert.throws(
    () => validatePublicArtifact(licensed),
    /publication_raw_licensed_observations/,
  );

  const mixed = structuredClone(artifact) as unknown as Record<string, unknown>;
  mixed.mixed_source_contributed = true;
  mixed.source_tiers = ["independently_sourced_evidence", "restricted_derivatives"];
  assert.throws(() => validatePublicArtifact(mixed), /publication_restricted_without_grant/);

  const unapproved = structuredClone(artifact) as unknown as Record<string, unknown>;
  (unapproved.publication_authorization as Record<string, unknown>).approved = false;
  assert.throws(() => validatePublicArtifact(unapproved), /publication_not_approved/);
});


function makeRestrictedEdition() {
  const grant = "coingecko-support-ticket-26850-owner-approved-interpretation";
  return {
    schema_version: PUBLICATION_SCHEMA_VERSION,
    artifact_id: "licensed-edition-2026-12-02",
    edition_date_utc: "2026-12-02",
    provenance_tier: "licensed_derived_aggregates",
    evidence_classification: "restricted_derivatives",
    source_tiers: ["restricted_derivatives"],
    mixed_source_contributed: false,
    presentation_mode: "live_authorized",
    generated_at_utc: "2026-12-02T21:00:00Z",
    methodology_version: "observatory/v2.1",
    publication_authorization: {
      approved: true,
      scope: "dated_attributed_aggregate_research",
      grant_reference: grant,
      authority_source: "owner_approved_interpretation",
      explicit_written_approval_claimed: false,
    },
    licensing: {
      preserved_restrictions: [
        "raw_data_redistribution",
        "llm_training_on_licensed_observations",
        "external_ai_transfer_of_licensed_evidence",
        "permanent_blockchain_commitment_of_licensed_data",
        "live_ai_inference_spending",
        "mainnet_transaction_expenditure",
      ],
    },
    panels: {
      licensed_research: {
        presentation_mode: "live_authorized",
        evidence_classification: "restricted_derivatives",
        aggregate_only: true,
        attribution: "Data by Coingecko API - On-chain data provided by GeckoTerminal",
        population: { monitored_pools: 63, distinct_base_mints: 62 },
      },
    },
  } as unknown as Record<string, unknown>;
}


test("the narrow public aggregate permission accepts only the recorded owner interpretation", () => {
  const edition = makeRestrictedEdition();
  assert.equal(validatePublicArtifact(edition).artifact_id, "licensed-edition-2026-12-02");

  const selfIssued = structuredClone(edition);
  (selfIssued.publication_authorization as Record<string, unknown>).grant_reference = "self";
  assert.throws(() => validatePublicArtifact(selfIssued), /publication_restricted_without_grant/);

  const overclaim = structuredClone(edition);
  (overclaim.publication_authorization as Record<string, unknown>).explicit_written_approval_claimed = true;
  assert.throws(
    () => validatePublicArtifact(overclaim),
    /publication_restricted_overclaims_written_approval/,
  );

  const wrongScope = structuredClone(edition);
  (wrongScope.publication_authorization as Record<string, unknown>).scope = "bulk_export";
  assert.throws(() => validatePublicArtifact(wrongScope), /publication_restricted_scope_invalid/);

  const notAggregate = structuredClone(edition);
  (notAggregate.panels as Record<string, Record<string, unknown>>).licensed_research.aggregate_only = false;
  assert.throws(
    () => validatePublicArtifact(notAggregate),
    /publication_restricted_panel_not_aggregate/,
  );

  const entity = structuredClone(edition);
  (entity.panels as Record<string, Record<string, unknown>>).licensed_research.example_pool =
    "So11111111111111111111111111111111111111112";
  assert.throws(
    () => validatePublicArtifact(entity),
    /publication_restricted_panel_entity_identifier/,
  );

  const released = structuredClone(edition);
  (released.licensing as Record<string, unknown>).preserved_restrictions = [
    "raw_data_redistribution",
  ];
  assert.throws(
    () => validatePublicArtifact(released),
    /publication_preserved_restriction_missing/,
  );
});




test("RPC client refuses public endpoints and hard-stops on exhausted credit budgets", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    let fetched = 0;
    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(init?.redirect, "manual"); // workerd supports manual and follow only
      fetched += 1;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200 });
    };

    // 1. Keyless public endpoints are refused by policy (no client, no request).
    const publicOnly = await createRpcClient({
      db,
      urls: ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"],
      now: 1_796_170_000,
      maxCallsPerTick: 12,
      creditsPerTick: 24,
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      cooldownSeconds: 900,
      fetchImpl,
    });
    assert.equal(publicOnly.stats().budgetExhausted, "no_permitted_endpoint");
    await assert.rejects(() => publicOnly.call("getSlot", []), /no_permitted_endpoint/);
    assert.equal(fetched, 0);

    // 2. A day whose weighted credits are already spent performs zero HTTP calls.
    await db
      .prepare("INSERT INTO indep_rpc_usage (bucket, credits, calls, updated_at) VALUES (?1,?2,?3,?4)")
      .bind("day:2026-12-02", 5_000, 400, 1_796_170_000)
      .run();
    const spent = await createRpcClient({
      db,
      urls: [PROVIDER_URL],
      now: 1_796_170_000,
      maxCallsPerTick: 12,
      creditsPerTick: 24,
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      cooldownSeconds: 900,
      fetchImpl,
    });
    assert.equal(spent.stats().budgetExhausted, "daily_credit_budget_exhausted");
    await assert.rejects(() => spent.call("getSlot", []), /daily_credit_budget_exhausted/);
    assert.equal(fetched, 0);

    // 3. Per-tick weighted credit ceiling is enforced before the provider is contacted.
    await db.prepare("DELETE FROM indep_rpc_usage").run();
    const tipped = await createRpcClient({
      db,
      urls: [PROVIDER_URL],
      now: 1_796_179_000,
      maxCallsPerTick: 12,
      creditsPerTick: 1,
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
      maxCallsPerSecond: 50,
      allowPublicHosts: false,
      cooldownSeconds: 900,
      fetchImpl,
    });
    await tipped.call("getSlot", []);
    await assert.rejects(() => tipped.call("getSlot", []), /tick_credit_budget_exhausted/);
    assert.equal(fetched, 1);
    assert.equal(tipped.stats().credits, 1);
  } finally {
    adapter.close();
  }
});

test("Devnet memo transaction matches the zero-dependency reference wire format byte-for-byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dr-devnet-"));
  const keyPath = join(dir, "devnet-signer.json");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(
    keyPath,
    JSON.stringify({
      network: "devnet-only",
      pubkey: "",
      publicKeyPem: publicKey.export({ format: "pem", type: "spki" }),
      privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }),
    }),
  );
  const memo = "DR1|indep-1796169600-1h|6|" + "b".repeat(64) + "|1796169708";
  const reference = JSON.parse(
    execFileSync(
      process.execPath,
      [MEMO_SCRIPT, "build-offline", "--memo", memo, "--keypair", keyPath],
      { encoding: "utf8" },
    ),
  ) as { txBase64: string; signatureBase58: string; signerPubkey: string };

  const keypair = JSON.parse(readFileSync(keyPath, "utf8")) as { privateKeyPem: string };
  const der = createPrivateKey(keypair.privateKeyPem).export({
    format: "der",
    type: "pkcs8",
  }) as Buffer;
  const seed = new Uint8Array(der.subarray(der.length - 32));

  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode("offline-blockhash")),
  );
  const blockhash = base58Encode(digest);
  const built = await buildSignedMemoTransaction(
    { pubkey: reference.signerPubkey, seed },
    blockhash,
    memo,
  );
  assert.equal(built.verifiedLocal, true);
  assert.equal(built.signatureBase58, reference.signatureBase58);
  assert.equal(built.txBase64, reference.txBase64);
});

function makeDevnetKeypair(): { pubkey: string; seed: Uint8Array } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pubDer = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const privDer = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  return {
    pubkey: base58Encode(new Uint8Array(pubDer.subarray(pubDer.length - 32))),
    seed: new Uint8Array(privDer.subarray(privDer.length - 32)),
  };
}

test("finalized memo verification fails closed on precedence, payload and execution errors", () => {
  const memo = canonicalMemoPayload("indep-1796169600-1h", 6, "d".repeat(64), 1_796_169_708);
  const good = {
    slot: 401_000_000,
    blockTime: 1_796_169_660,
    meta: { err: null, logMessages: [] },
    transaction: {
      signatures: ["test-sig"],
      message: { accountKeys: [{pubkey: "test-signer", signer: true}], instructions: [{ programId: MEMO_PROGRAM_ID, parsed: memo }] },
    },
  };
  assert.deepEqual(
    verifyFinalizedMemo({
      tx: good,
      expectedSignature: "test-sig", expectedSigner: "test-signer",
      expectedMemo: memo,
      precedenceDeadlineUtc: 1_796_169_708,
      resolutionDeadlineUtc: 1_796_173_200,
    }),
    {
      valid: true,
      reason: "verified",
      blockTime: 1_796_169_660,
      slot: 401_000_000,
      precedenceMarginS: 1_796_169_708 - 1_796_169_660,
    },
  );

  // Finalized after the memo deadline (i.e. not prospective) fails closed.
  const late = verifyFinalizedMemo({
    tx: good,
    expectedSignature: "test-sig", expectedSigner: "test-signer",
      expectedMemo: memo,
    precedenceDeadlineUtc: 1_796_169_600,
  });
  assert.equal(late.valid, false);
  assert.equal(late.reason, "commitment_not_prior_to_origin");

  const wrongPayload = verifyFinalizedMemo({
    tx: good,
    expectedSignature: "test-sig", expectedSigner: "test-signer",
      expectedMemo: memo.replace("6", "7"),
    precedenceDeadlineUtc: 1_796_169_708,
  });
  assert.equal(wrongPayload.reason, "expected_memo_payload_not_found");

  const failedTx = verifyFinalizedMemo({
    tx: { ...good, meta: { err: { InstructionError: [0, "Custom"] }, logMessages: [] } },
    expectedSignature: "test-sig", expectedSigner: "test-signer",
      expectedMemo: memo,
    precedenceDeadlineUtc: 1_796_169_708,
  });
  assert.equal(failedTx.reason, "transaction_execution_error");

  assert.equal(
    verifyFinalizedMemo({ tx: null, expectedSignature: "test-sig", expectedSigner: "test-signer",
      expectedMemo: memo, precedenceDeadlineUtc: null }).reason,
    "transaction_not_found_or_not_finalized",
  );
});

test("devnet attestation broadcasts, verifies finality and records the commitment", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  const origin = 1_796_169_600;
  const roundId = "indep-1796169600-1h";
  const root = "c".repeat(64);
  const memo = canonicalMemoPayload(roundId, 6, root, origin + 108);
  try {
    await db
      .prepare(
        `INSERT INTO forecast_rounds
           (round_id, created_at, origin_utc, horizon_hours, target, provenance_tier,
            feature_version, prompt_version, status)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`,
      )
      .bind(
        roundId,
        origin + 50,
        origin,
        1,
        "quote_reserve_drop_50",
        "independently_sourced_evidence",
        "features/v1.0",
        "pos-prompt/v1.0",
        "open",
      )
      .run();
    await db
      .prepare(
        `INSERT INTO forecast_commitments
           (round_id, merkle_root, leaf_count, memo_payload, cluster, deadline_utc, created_at)
         VALUES (?1,?2,?3,?4,'local_merkle_staged',?5,?6)`,
      )
      .bind(roundId, root, 6, memo, origin + 108, origin + 50)
      .run();

    const signer = makeDevnetKeypair();
    const blockhash = base58Encode(new Uint8Array(32).fill(7));
    let signature = "";
    const seen: string[] = [];
    const fetchImpl = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method: string; params: string[] };
      if (body.method === "sendTransaction") signature = base58Encode(Buffer.from(body.params[0], "base64").subarray(1, 65));
      seen.push(body.method);
      const result =
        body.method === "getGenesisHash" ? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" : body.method === "getLatestBlockhash"
          ? { context: { slot: 1 }, value: { blockhash } }
          : body.method === "sendTransaction"
            ? signature
            : {
                slot: 401_000_000,
                blockTime: origin + 60,
                meta: { err: null, logMessages: [`Program log: Memo (len 15): "${memo}"`] },
                transaction: {
                  signatures: [signature],
                  message: { accountKeys: [{pubkey: signer.pubkey, signer: true}], instructions: [{ programId: MEMO_PROGRAM_ID, parsed: memo }] },
                },
              };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    };

    const out = await attestDevnetCommitment({
      db,
      signer,
      rpcUrl: "https://api.devnet.solana.com",
      now: origin + 100,
      fetchImpl,
      pollAttempts: 1,
      pollIntervalMs: 1,
    });
    assert.equal(out.attempted, true);
    assert.equal(out.outcomes[0].verified, true);
    assert.equal(out.outcomes[0].cluster, DEVNET_CLUSTER);
    assert.ok(seen.includes("sendTransaction"));

    const commitment = await db
      .prepare(
        "SELECT cluster, tx_signature, finalized_slot, block_time, verified FROM forecast_commitments WHERE round_id = ?1",
      )
      .bind(roundId)
      .first<{ cluster: string; tx_signature: string; finalized_slot: number; block_time: number; verified: number }>();
    assert.equal(commitment?.cluster, "devnet");
    assert.equal(commitment?.verified, 1);
    assert.equal(commitment?.block_time, origin + 60);
    assert.equal(commitment?.tx_signature.length > 0, true);

    const attestation = await db
      .prepare("SELECT cluster, verified, reason, signer FROM forecast_attestations WHERE round_id = ?1")
      .bind(roundId)
      .first<{ cluster: string; verified: number; reason: string; signer: string }>();
    assert.equal(attestation?.cluster, "devnet");
    assert.equal(attestation?.verified, 1);
    assert.equal(attestation?.reason, "verified");
    assert.equal(attestation?.signer, signer.pubkey);

    // A commitment whose broadcast window elapsed is skipped without another Devnet transaction.
    await db
      .prepare(
        "UPDATE forecast_commitments SET verified = 0, cluster = 'local_merkle_staged' WHERE round_id = ?1",
      )
      .bind(roundId)
      .run();
    await db.prepare("DELETE FROM forecast_attestations WHERE round_id = ?1").bind(roundId).run();
    const expired = await attestDevnetCommitment({
      db,
      signer,
      rpcUrl: "https://api.devnet.solana.com",
      now: origin + 10_000,
      fetchImpl,
      pollAttempts: 1,
      pollIntervalMs: 1,
    });
    assert.equal(expired.attempted, false);
    assert.equal(expired.skipped_reason, "commitment_window_elapsed");
    const skippedRow = await db
      .prepare("SELECT reason, tx_signature FROM forecast_attestations WHERE round_id = ?1")
      .bind(roundId)
      .first<{ reason: string; tx_signature: string | null }>();
    assert.equal(skippedRow?.reason, "commitment_window_elapsed");
    assert.equal(skippedRow?.tx_signature, null);

    // Mainnet submission is structurally impossible.
    await assert.rejects(
      () =>
        attestDevnetCommitment({
          db,
          signer,
          rpcUrl: "https://api.mainnet-beta.solana.com",
          now: origin + 200,
          fetchImpl,
        }),
      /mainnet_submission_prohibited/,
    );
  } finally {
    adapter.close();
  }
});


test("operational alerts escalate on stale data, credit pressure and publication failure, deduped hourly", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  const now = 1_796_173_000;
  try {
    await db
      .prepare(
        `INSERT INTO indep_snapshots
           (slot, pool, received, finalized_slot, provenance_tier)
         VALUES (?1,?2,?3,?4,?5)`,
      )
      .bind(1_796_160_000, "pool1", now - 7_200, 1, "independently_sourced_evidence")
      .run();
    await db
      .prepare("INSERT INTO indep_rpc_usage (bucket, credits, calls, updated_at) VALUES (?1,?2,?3,?4)")
      .bind("day:2026-12-02", 4_800, 40, now)
      .run();
    await db
      .prepare(
        `INSERT INTO forecast_publication_log (at, artifact_id, target, sha256, bytes, status, detail)
         VALUES (?1,?2,?3,'',0,'failed','publication_forbidden_keys')`,
      )
      .bind(now - 60, "artifact-x", "publication/live-bundle.json")
      .run();
    // An elapsed (skipped) attestation window is not a failure and must not alert.
    await db
      .prepare(
        `INSERT INTO forecast_attestations
           (round_id, cluster, signer, memo_payload, verified, reason, created_at)
         VALUES (?1,'devnet',?2,?3,0,'commitment_window_elapsed',?4)`,
      )
      .bind("round-elapsed", "signer-x", "DR1|round-elapsed|1|" + "0".repeat(64) + "|1", now - 30)
      .run();

    // A challenge inside its resolution horizon is NOT overdue; one past maturity + grace is.
    await db
      .prepare(
        `INSERT INTO forecast_challenges
           (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
            origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
            provenance_tier, evidence_hash, evidence_json, eligible)
         VALUES (?1,?2,?3,?4,'s','independent_chain_native',?5,?5,?5,1,'quote_reserve_drop_50',
                 'independently_sourced_evidence','h','{}',1)`,
      )
      .bind("ch-in-horizon", "r-1", "p-1", "m-1", now - 1_800)
      .run();
    await db
      .prepare(
        `INSERT INTO forecast_challenges
           (challenge_id, round_id, subject_id, cluster_id, stratum, lifecycle_state,
            origin_utc, cutoff_utc, deadline_utc, horizon_hours, target,
            provenance_tier, evidence_hash, evidence_json, eligible)
         VALUES (?1,?2,?3,?4,'s','independent_chain_native',?5,?5,?5,1,'quote_reserve_drop_50',
                 'independently_sourced_evidence','h','{}',1)`,
      )
      .bind("ch-overdue", "r-2", "p-2", "m-2", now - 7_200)
      .run();

    const metrics = await collectOperationalMetrics(db, now, {
      dailyCredits: 5_000,
      monthlyCredits: 100_000,
    });
    assert.equal(metrics.stale, true);
    assert.equal(metrics.creditsUsedDay, 4_800);
    assert.equal(metrics.overdueChallenges, 1);

    const alerts = evaluateOperationalAlerts(metrics);
    const kinds = alerts.map((a) => a.kind);
    assert.ok(kinds.includes("stale_observations"));
    assert.ok(kinds.includes("rpc_credit_budget_pressure"));
    assert.ok(kinds.includes("publication_failure"));
    assert.ok(!kinds.includes("attestation_failure"));
    assert.ok(kinds.includes("forecast_resolution_failure"));

    const firstWrite = await persistOperationalAlerts(db, now, alerts);
    assert.ok(firstWrite >= 3);
    const secondWrite = await persistOperationalAlerts(db, now, alerts);
    assert.equal(secondWrite, 0);
    const stored = await db
      .prepare("SELECT count(*) AS n FROM ops_alerts")
      .first<{ n: number }>();
    assert.equal(Number(stored?.n), firstWrite);
  } finally {
    adapter.close();
  }
});

test("devnet endpoint derivation reuses the provider entitlement for devnet only", () => {
  const derived = deriveDevnetEndpoint({
    configured: "",
    mainnetSecret: PROVIDER_URL,
  });
  assert.equal(derived.family, "keyed_devnet");
  assert.ok(derived.url.includes("api-devnet.helius-rpc.com"));
  assert.ok(derived.url.includes("api-key=redacted"));

  assert.deepEqual(deriveDevnetEndpoint({ configured: "", mainnetSecret: "" }), {
    url: "https://api.devnet.solana.com",
    family: "public_devnet",
  });
  assert.deepEqual(
    deriveDevnetEndpoint({
      configured: "https://api.devnet.solana.com",
      mainnetSecret: PROVIDER_URL,
    }).family,
    "keyed_devnet",
  );
  assert.deepEqual(
    deriveDevnetEndpoint({
      configured: ["https://api-devnet.helius", "-rpc.com/?api-", "key=redacted"].join(""),
      mainnetSecret: "",
    }).family,
    "configured",
  );
  assert.throws(
    () => deriveDevnetEndpoint({ configured: "https://api.mainnet-beta.solana.com", mainnetSecret: "" }),
    /mainnet_submission_prohibited/,
  );
});

test("attestation requires a supported Devnet endpoint, exact memo instruction and identified signer", () => {
  assert.throws(() => deriveDevnetEndpoint({configured:"https://rpc.example", mainnetSecret:""}), /unapproved_devnet/);
  const opts = {expectedMemo:"test memo",expectedSignature:"sig",expectedSigner:"project",
    precedenceDeadlineUtc:20, tx:{slot:1,blockTime:10,meta:{err:null,logMessages:["test memo"]},
      transaction:{signatures:["sig"],message:{accountKeys:[{pubkey:"another", signer:true}],instructions:[] as object[]}}}};
  assert.equal(verifyFinalizedMemo(opts).valid,false);
  opts.tx.transaction.message.instructions.push({programId:MEMO_PROGRAM_ID,parsed:"test memo"});
  assert.equal(verifyFinalizedMemo(opts).reason,"unexpected_transaction_or_signer");
});
test("public receipts carry a verifiable on-chain memo anchor and published proof scope", () => {
  const artifact = buildIndependentPublicArtifact(makeSnapshot());
  const receipt = (artifact.panels.receipt_book.commitments as Record<string, unknown>[])[0];
  assert.equal(
    receipt.explorer_url,
    ["https://explorer.solana.com/tx/", "5".repeat(88), "?cluster=devnet"].join(""),
  );
  const memo = receipt.memo_fields as Record<string, unknown>;
  assert.equal(memo.version, "DR1");
  assert.equal(memo.round_id, "indep-1796169600-1h");
  assert.equal(memo.leaf_count, 6);
  assert.equal(memo.merkle_root, "a".repeat(64));
  assert.equal(memo.deadline_utc, 1_796_169_708);
  assert.match(String(receipt.proof_scope), /Individual per-forecast inclusion proofs/);
  assert.match(
    String(receipt.verification_command),
    /ops\/verify_devnet_attestation\.py --signature .* --round-id indep-1796169600-1h/,
  );

  // A malformed memo is reported honestly rather than parsed into a false claim.
  const bad = parseMemoPayload("not-a-dr1-memo");
  assert.equal(bad.merkle_root, null);
  assert.equal(bad.leaf_count, null);
});


test("publication verifies its own read-back so a split write cannot be published silently", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const artifact = buildIndependentPublicArtifact(makeSnapshot());
    let body: string | null = null;
    const corruptingBucket = {
      async put(key: string, value: string | Uint8Array) {
        body = typeof value === "string" ? value : new TextDecoder().decode(value);
        if (key.endsWith("live-bundle.json")) {
          body = body.replace("live_authorized", "live_authorized ");
        }
      },
      async get() {
        return body === null ? null : { text: async () => body as string };
      },
      async delete() {},
      async list() {
        return { objects: [] };
      },
    } as unknown as R2Bucket;
    const res = await publishPublicArtifact({
      bucket: corruptingBucket,
      db,
      artifact,
      now: 1_796_170_500,
    });
    assert.equal(res.ok, false);
    assert.match(String(res.error), /publication_consistency_check_failed/);
    const ledger = await db
      .prepare("SELECT status FROM forecast_publication_log ORDER BY at DESC LIMIT 1")
      .first<{ status: string }>();
    assert.equal(ledger?.status, "failed");
  } finally {
    adapter.close();
  }
});


test("operator alerts are actually delivered, deduped, and their failures are recorded", async () => {
  const { db, adapter } = createTestD1(SCHEMA);
  try {
    const now = 1_796_170_000;
    const dedupeKey = ["stale_observations", String(Math.floor(now / 3600))].join(":");
    const alerts = [
      {
        kind: "stale_observations",
        severity: "critical" as const,
        detail: "fixture",
        dedupe_key: dedupeKey,
      },
    ];
    assert.equal(await persistOperationalAlerts(db, now, alerts), 1);

    // No webhook configured: report it honestly instead of claiming delivery.
    const notConfigured = await deliverOperationalAlerts({
      db,
      now,
      alerts,
      webhookUrl: "",
    });
    assert.equal(notConfigured.attempted, false);
    assert.equal(notConfigured.reason, "not_configured");

    const sent: { url: string; body: string }[] = [];
    const okDelivery = await deliverOperationalAlerts({
      db,
      now,
      alerts,
      webhookUrl: "https://hooks.example.invalid/operator",
      fetchImpl: (async (url: string, init: RequestInit) => {
        sent.push({ url: String(url), body: String(init.body) });
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
    });
    assert.equal(okDelivery.delivered, 1);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].url.endsWith("/operator"));
    const payload = JSON.parse(sent[0].body);
    assert.equal(payload.kind, "stale_observations");
    assert.equal(payload.severity, "critical");
    const receipt = await db
      .prepare("SELECT status, detail FROM ops_alert_delivery WHERE dedupe_key = ?1")
      .bind(dedupeKey)
      .first<{ status: number; detail: string }>();
    assert.equal(Number(receipt?.status), 204);
    assert.equal(receipt?.detail, "delivered");

    // Re-evaluating the same alert does not re-notify the operator.
    const second = await deliverOperationalAlerts({
      db,
      now: now + 1,
      alerts,
      webhookUrl: "https://hooks.example.invalid/operator",
    });
    assert.equal(second.reason, "nothing_new");

    // A rejected webhook is recorded as failed, never silently dropped.
    const failingAlert = { ...alerts[0], dedupe_key: "fresh_key" };
    assert.equal(await persistOperationalAlerts(db, now, [failingAlert]), 1);
    const failing = await deliverOperationalAlerts({
      db,
      now,
      alerts: [failingAlert],
      webhookUrl: "https://hooks.example.invalid/operator",
      fetchImpl: (async () =>
        new Response("nope", { status: 500 })) as unknown as typeof fetch,
    });
    assert.equal(failing.failed, 1);
    assert.equal(failing.reason, "delivery_failed");
  } finally {
    adapter.close();
  }
});
