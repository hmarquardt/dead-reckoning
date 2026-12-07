/**
 * Publication-only storage layer for the private publication bucket.
 *
 * Phase 3.5 contract:
 *   - Only authorized, sanitized *independent* research artifacts are ever written here. The
 *     artifact is rebuilt from the independent forecasting D1 database alone, so no licensed
 *     CoinGecko observation, no credential, no database identifier and no private key can leak.
 *   - Every artifact is re-validated fail-closed immediately before the write, and the write is
 *     recorded with its SHA-256 so a stale or partial refresh is detectable.
 *   - The public Worker receives a read binding to this bucket only; it has no access to the
 *     ingestion or forecasting databases, so a publication refresh never needs a redeploy or an
 *     active laptop.
 */

import { FEATURE_VERSION, sha256Hex, type IndependentEcologySummary } from "./forecast_engine.ts";

export const PUBLICATION_SCHEMA_VERSION = "public-bundle/v1.0";
/** The licensed research edition is a separate artifact with its own schema id. */
export const PUBLIC_EDITION_SCHEMA_VERSION = "public-edition/v1.0";
const VALID_PUBLICATION_SCHEMAS: ReadonlySet<string> = new Set([
  PUBLICATION_SCHEMA_VERSION,
  PUBLIC_EDITION_SCHEMA_VERSION,
]);
export const METHODOLOGY_VERSION = "observatory/v2.1";

export const ARTIFACT_INDEPENDENT = "independently_sourced_evidence";

export const VALID_PRESENTATION_MODES: ReadonlySet<string> = new Set([
  "live_authorized",
  "synthetic_demo",
  "insufficient_evidence",
  "licensing_restricted",
  "temporarily_unavailable",
]);

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "api_key",
  "coingecko_api_key",
  "coingecko_demo_api_key",
  "openai_api_key",
  "gemini_api_key",
  "anthropic_api_key",
  "deepseek_api_key",
  "dr_status_token",
  "dr_forecast_token",
  "solana_rpc_url",
  "secret",
  "private_key",
  "signer_secret",
  "authorization",
  "raw_payload",
  "raw_json",
  "nonce_hex_private",
  "d1_database_id",
  "account_id",
]);


function findForbiddenKeys(value: unknown, path = "$"): string[] {
  const hits: string[] = [];
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      hits.push(...findForbiddenKeys(value[i], `${path}[${i}]`));
    }
    return hits;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const kl = k.toLowerCase();
      if (
        FORBIDDEN_KEYS.has(kl) ||
        kl.includes("secret") ||
        kl.includes("api_key") ||
        kl.includes("private_key") ||
        kl.includes("bearer")
      ) {
        hits.push(`${path}.${k}`);
      }
      hits.push(...findForbiddenKeys(v, `${path}.${k}`));
    }
  }
  return hits;
}

export interface PublicArtifact {
  schema_version: string;
  artifact_id: string;
  provenance_tier: string;
  evidence_classification: string;
  source_tiers: string[];
  mixed_source_contributed: boolean;
  presentation_mode: string;
  generated_at_utc: string;
  methodology_version: string;
  feature_version: string;
  publication_authorization: {
    approved: boolean;
    scope: string;
    grant_reference: string | null;
    coingecko_licensing_status: string;
  };
  system_health: Record<string, unknown>;
  panels: Record<string, Record<string, unknown>>;
}

/** Fail-closed gate mirroring `observatory/publish.py` and the public Worker validator. */
const OWNER_INTERPRETATION_GRANT =
  "coingecko-support-ticket-26850-owner-approved-interpretation";
const PUBLIC_AGGREGATE_SCOPE = "dated_attributed_aggregate_research";
const PUBLIC_AGGREGATE_AUTHORITY = "owner_approved_interpretation";
const PUBLIC_RESTRICTED_PANELS: ReadonlySet<string> = new Set([
  "licensed_research",
  "lifecycle_atlas",
  "daily_reckoning",
  "observatory",
]);
const MUST_STAY_CLOSED = [
  "raw_data_redistribution",
  "llm_training_on_licensed_observations",
  "external_ai_transfer_of_licensed_evidence",
  "permanent_blockchain_commitment_of_licensed_data",
  "live_ai_inference_spending",
  "mainnet_transaction_expenditure",
] as const;
const BASE58_ENTITY_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;

type PanelMap = Record<string, Record<string, unknown>>;

/**
 * Narrowly scoped public permission for original, dated, attributed aggregate
 * research derived from licensed CoinGecko observations.
 *
 * Basis of record: the owner's approved interpretation of support ticket #26850 plus
 * the hackathon Analyst entitlement. It is deliberately NOT an explicit written
 * approval of every use, and the artifact must say so.
 */
function validateRestrictedAggregates(
  obj: Record<string, unknown>,
  auth: Record<string, unknown>,
  panels: PanelMap,
): void {
  if (String(auth.grant_reference ?? "") !== OWNER_INTERPRETATION_GRANT) {
    throw new Error("publication_restricted_without_grant");
  }
  if (String(auth.authority_source ?? "") !== PUBLIC_AGGREGATE_AUTHORITY) {
    throw new Error("publication_restricted_authority_invalid");
  }
  if (String(auth.scope ?? "") !== PUBLIC_AGGREGATE_SCOPE) {
    throw new Error("publication_restricted_scope_invalid");
  }
  if (auth.explicit_written_approval_claimed !== false) {
    throw new Error("publication_restricted_overclaims_written_approval");
  }
  if (String(obj.presentation_mode) === "synthetic_demo") {
    throw new Error("publication_restricted_synthetic_demo");
  }
  const restricted = Object.entries(panels).filter(
    ([, p]) => p && p.evidence_classification === "restricted_derivatives",
  );
  if (restricted.length === 0) {
    throw new Error("publication_restricted_panel_missing");
  }
  for (const [name, panel] of restricted) {
    if (!PUBLIC_RESTRICTED_PANELS.has(name)) {
      throw new Error(`publication_restricted_panel_unauthorized:${name}`);
    }
    if (panel.aggregate_only !== true) {
      throw new Error(`publication_restricted_panel_not_aggregate:${name}`);
    }
    if (String(panel.attribution ?? "").trim() === "") {
      throw new Error(`publication_restricted_panel_missing_attribution:${name}`);
    }
    const serialized = JSON.stringify(panel);
    for (const key of ["raw_payload", "raw_json", "raw_body", "observations_raw"]) {
      if (serialized.includes(key)) {
        throw new Error(`publication_restricted_panel_raw_payload:${name}`);
      }
    }
    if (BASE58_ENTITY_RE.test(serialized)) {
      throw new Error(`publication_restricted_panel_entity_identifier:${name}`);
    }
  }
  const licensing = (obj.licensing ?? {}) as Record<string, unknown>;
  const recorded = licensing.preserved_restrictions;
  if (Array.isArray(recorded)) {
    for (const key of MUST_STAY_CLOSED) {
      if (!recorded.includes(key)) {
        throw new Error(`publication_preserved_restriction_missing:${key}`);
      }
    }
  } else if (recorded && typeof recorded === "object") {
    for (const key of MUST_STAY_CLOSED) {
      if ((recorded as Record<string, unknown>)[key] === true) {
        throw new Error(`publication_preserved_restriction_released:${key}`);
      }
    }
  }
}

export function validatePublicArtifact(raw: unknown): PublicArtifact {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("publication_invalid_object");
  }
  const obj = raw as Record<string, unknown>;
  const required = [
    "schema_version",
    "artifact_id",
    "provenance_tier",
    "evidence_classification",
    "presentation_mode",
    "generated_at_utc",
    "methodology_version",
    "publication_authorization",
  ];
  for (const field of required) {
    if (!obj[field]) throw new Error(`publication_missing_field:${field}`);
  }
  if (!VALID_PUBLICATION_SCHEMAS.has(String(obj.schema_version))) {
    throw new Error(`publication_unsupported_schema:${String(obj.schema_version)}`);
  }
  const mode = String(obj.presentation_mode);
  if (!VALID_PRESENTATION_MODES.has(mode)) {
    throw new Error(`publication_invalid_mode:${mode}`);
  }
  const badKeys = findForbiddenKeys(obj);
  if (badKeys.length > 0) {
    throw new Error(`publication_forbidden_keys:${badKeys[0]}`);
  }
  const auth = obj.publication_authorization as Record<string, unknown> | null;
  if (!auth || auth.approved !== true) {
    throw new Error("publication_not_approved");
  }
  const cls = String(obj.evidence_classification);
  const allowed = new Set(["original_research", "operational_metadata", "independently_sourced_evidence"]);
  if (cls === "licensed_observations") {
    throw new Error("publication_raw_licensed_observations");
  }
  if ((mode === "synthetic_demo") !== (obj.synthetic === true)) throw new Error("publication_mode_mismatch");
  const panels = obj.panels as PanelMap | undefined;
  if (!panels || typeof panels !== "object") {
    throw new Error("publication_missing_panels");
  }
  const sources = obj.source_tiers;
  const restrictedUsed =
    cls === "restricted_derivatives" ||
    (Array.isArray(sources) && sources.includes("restricted_derivatives")) ||
    Object.values(panels).some(
      (p) => p && p.evidence_classification === "restricted_derivatives",
    );
  if (!restrictedUsed) {
    if (!allowed.has(cls)) throw new Error("publication_restricted_without_grant");
    if (!allowed.has(String(obj.provenance_tier)) || !Array.isArray(sources) ||
        !sources.length || sources.some(t => !allowed.has(String(t)))) {
      throw new Error("publication_mixed_source_without_grant");
    }
  } else {
    validateRestrictedAggregates(obj, auth, panels);
  }
  for (const [pname, panel] of Object.entries(panels)) {
    if (!panel || typeof panel !== "object" || Array.isArray(panel)) throw new Error("invalid_panel");
    const pmode = String(panel.presentation_mode ?? "");
    const pcls = String(panel.evidence_classification ?? "");
    if (!VALID_PRESENTATION_MODES.has(pmode)) {
      throw new Error(`publication_panel_invalid_mode:${pname}`);
    }
    const restrictedOk =
      restrictedUsed &&
      pcls === "restricted_derivatives" &&
      PUBLIC_RESTRICTED_PANELS.has(pname);
    if (!allowed.has(pcls) && !restrictedOk) {
      throw new Error("publication_panel_restricted_without_grant");
    }
    if ((pmode === "synthetic_demo") !== (mode === "synthetic_demo")) throw new Error("publication_panel_mode_mismatch");
  }
  return obj as unknown as PublicArtifact;
}

export interface PublicationSnapshot {
  generatedAtUtc: string;
  counts: {
    independentPools: number;
    independentSnapshots: number;
    rounds: number;
    challenges: number;
    forecasts: number;
    abstentions: number;
    resolutions: number;
    resolvedPositive: number;
    resolvedNegative: number;
    censoredIncompleteCoverage: number;
    ineligibleAtOrigin: number;
    commitments: number;
    verifiedCommitments: number;
  };
  coverage: {
    trackedPools: number;
    snapshottedPools: number;
    coverageRatio: number;
    discoverySkippedBackpressure: boolean;
    windowsObserved24h: number;
    windowsExpected24h: number;
    missingWindows24h: number;
    lastSnapshotUtc: string | null;
    stale: boolean;
  };
  rpc: {
    creditsUsedDay: number;
    dailyBudget: number;
    creditsUsedMonth: number;
    monthlyBudget: number;
    calls24h: number;
    throttled24h: number;
    blockedEndpoints: number;
    provider: string;
  };
  models: {
    model_id: string;
    model_revision: string;
    tier: string;
    submitted: number;
    abstained: number;
  }[];
  cohorts?: Record<string, unknown>[];
  receipts: {
    round_id: string;
    merkle_root: string;
    leaf_count: number;
    memo_payload: string;
    cluster: string;
    signature: string | null;
    slot: number | null;
    block_time: number | null;
    verified: boolean;
    /**
     * Lifecycle: `locally_committed` (merkle root only), `submitted` (broadcast, not yet
     * finalized), `finalized_unverified` (finalized but not before its deadline, so never
     * counted as prospective), `verified` (prospective on-chain anchor) or `expired`
     * (window closed without a broadcast).
     */
    status?: string;
    deadline_utc?: number;
    attempts?: number;
    attestation_reason?: string | null;
    /** Added at publication time; absent on the raw snapshot input. */
    explorer_url?: string | null;
    memo_fields?: {
      round_id: string | null;
      leaf_count: number | null;
      merkle_root: string | null;
      deadline_utc: number | null;
    };
    proof_scope?: string;
    verification_command?: string | null;
  }[];
  attestation: {
    verified: number;
    failed: number;
    lastSignature: string | null;
    lastVerifiedAtUtc: string | null;
    cluster: string;
  };
  publication: {
    lastStatus: string;
    lastAtUtc: string | null;
    artifactId: string | null;
    failures24h: number;
  };
  alerts: { kind: string; severity: string; detail: string }[];
  independentEcology?: IndependentEcologySummary;
  ai?: {
    protocol_version: string;
    roster_version: string;
    schedule_hours: number[];
    roster: { slot: string; model_id: string; family: string }[];
    rounds: number;
    cases: number;
    predictions: number;
    abstentions: number;
    commitments: number;
    verified: number;
    models: {
      slot?: string;
      model_id: string;
      requests: number;
      ok: number;
      failed: number;
      invalid_outputs?: number;
      predictions: number | null;
      abstentions: number | null;
      pending?: number | null;
      mean_latency_ms: number | null;
    }[];
    evaluation: { eligible_resolved: number; censored: number; status: string };
    budget: {
      daily_usd: number;
      cumulative_usd: number;
      spent_total_usd: number;
      spent_today_usd: number;
      remaining_total_usd: number;
      requests: number;
    };
  };
}

/** Build the sanitized independent-evidence artifact (aggregates only, never entity identifiers). */
export function buildIndependentPublicArtifact(snap: PublicationSnapshot): PublicArtifact {
  const c = snap.counts;
  const resolved = c.resolvedPositive + c.resolvedNegative;
  const evidenceMode = resolved >= 1 ? "live_authorized" : "insufficient_evidence";
  const hourStamp = snap.generatedAtUtc.slice(0, 13).replace(/[:]/g, "");

  return {
    schema_version: PUBLICATION_SCHEMA_VERSION,
    artifact_id: `independent-public-${hourStamp}`,
    provenance_tier: ARTIFACT_INDEPENDENT,
    evidence_classification: ARTIFACT_INDEPENDENT,
    source_tiers: [ARTIFACT_INDEPENDENT],
    mixed_source_contributed: false,
    presentation_mode: "live_authorized",
    generated_at_utc: snap.generatedAtUtc,
    methodology_version: METHODOLOGY_VERSION,
    feature_version: FEATURE_VERSION,
    publication_authorization: {
      approved: true,
      scope: "public_independent_onchain_evidence",
      grant_reference: null,
      coingecko_licensing_status: "clarification_pending_written_response",
    },
    system_health: {
      provenance_tier: ARTIFACT_INDEPENDENT,
      licensed_inputs: false,
      ai_inference_enabled: false,
      licensed_forecasting_enabled: false,
      mainnet_spend_usd: 0,
      attestation_cluster: snap.attestation.cluster,
      rpc_provider: snap.rpc.provider,
      rpc_credit_headroom_pct: Math.round(
        Math.max(0, 100 * (1 - snap.rpc.creditsUsedDay / Math.max(1, snap.rpc.dailyBudget))),
      ),
      publication: {
        status: snap.publication.lastStatus,
        last_refresh_utc: snap.publication.lastAtUtc,
        failures_24h: snap.publication.failures24h,
      },
      alerts: snap.alerts.slice(0, 10),
    },
    panels: {
      observatory: {
        presentation_mode: "live_authorized",
        evidence_classification: ARTIFACT_INDEPENDENT,
        independent_pools: c.independentPools,
        independent_snapshots: c.independentSnapshots,
        last_snapshot_utc: snap.coverage.lastSnapshotUtc,
        discovery_skipped_backpressure: snap.coverage.discoverySkippedBackpressure,
        ...(snap.independentEcology ? { independent_ecology: snap.independentEcology } : {}),
        presentation_note:
          "Independent PumpSwap on-chain evidence only. Licensed CoinGecko ecology panels remain gated pending written clarification.",
      },
      data_quality: {
        presentation_mode: "live_authorized",
        evidence_classification: ARTIFACT_INDEPENDENT,
        coverage_ratio: snap.coverage.coverageRatio,
        tracked_pools: snap.coverage.trackedPools,
        snapshotted_pools: snap.coverage.snapshottedPools,
        windows_observed_24h: snap.coverage.windowsObserved24h,
        windows_expected_24h: snap.coverage.windowsExpected24h,
        missing_windows_24h: snap.coverage.missingWindows24h,
        stale: snap.coverage.stale,
        rpc: {
          credits_used_day: snap.rpc.creditsUsedDay,
          daily_budget: snap.rpc.dailyBudget,
          credits_used_month: snap.rpc.creditsUsedMonth,
          monthly_budget: snap.rpc.monthlyBudget,
          calls_24h: snap.rpc.calls24h,
          throttled_24h: snap.rpc.throttled24h,
          blocked_endpoints: snap.rpc.blockedEndpoints,
        },
      },
      proof_of_signal: {
        presentation_mode: evidenceMode,
        evidence_classification: ARTIFACT_INDEPENDENT,
        rounds: c.rounds,
        challenges: c.challenges,
        forecasts_issued: c.forecasts,
        abstentions: c.abstentions,
        resolutions: c.resolutions,
        resolved_positive: c.resolvedPositive,
        resolved_negative: c.resolvedNegative,
        censored_incomplete_coverage: c.censoredIncompleteCoverage,
        ineligible_at_origin: c.ineligibleAtOrigin,
        models: snap.models,
        cohorts: snap.cohorts ?? [],
        evaluation_status: "withheld",
        evaluation_note: "Totals count archived decisions. Legacy outcomes are excluded from skill evaluation. Sampled transaction history cannot establish absence.",
      },
      ai_competition: buildAiPanel(snap.ai),
      receipt_book: {
        presentation_mode: "live_authorized",
        evidence_classification: ARTIFACT_INDEPENDENT,
        attestation_cluster: snap.attestation.cluster,
        commitments_total: c.commitments,
        verified_total: c.verifiedCommitments,
        recent_commitments_by_status: countByStatus(snap.receipts),
        status_definitions: {
          locally_committed: "Merkle root committed locally; no Devnet broadcast was made.",
          submitted: "Broadcast to Devnet; finality not yet observed.",
          finalized_unverified: "Finalized on Devnet, but not before its own deadline, so it is not prospective evidence.",
          verified: "Finalized and observed before the deadline: a prospective on-chain anchor.",
          expired: "The commitment window closed before a broadcast; never backdated.",
        },
        verified_attestations: snap.attestation.verified,
        failed_attestations: snap.attestation.failed,
        last_attestation_signature: snap.attestation.lastSignature,
        last_attestation_utc: snap.attestation.lastVerifiedAtUtc,
        commitments: snap.receipts.map((r) => ({
          ...r,
          explorer_url: r.signature
            ? `https://explorer.solana.com/tx/${r.signature}?cluster=${r.cluster}`
            : null,
          memo_fields: parseMemoPayload(r.memo_payload),
          proof_scope: RECEIPT_PROOF_SCOPE,
          verification_command: r.signature
            ? `python3 ops/verify_devnet_attestation.py --signature ${r.signature} --round-id ${r.round_id}`
            : null,
        })),
      },
    },
  };
}

/** Parse the committed memo `DR1|<round>|<leaves>|<root>|<deadline>` so a visitor can
 *  compare the on-chain commitment against the published root without any private data. */
export function parseMemoPayload(memo: string): {
  version: string | null;
  round_id: string | null;
  leaf_count: number | null;
  merkle_root: string | null;
  deadline_utc: number | null;
} {
  const parts = String(memo ?? "").split("|");
  if (parts.length !== 5 || parts[0] !== "DR1") {
    return {
      version: parts[0] ?? null,
      round_id: null,
      leaf_count: null,
      merkle_root: null,
      deadline_utc: null,
    };
  }
  const leaves = Number(parts[2]);
  const deadline = Number(parts[4]);
  return {
    version: parts[0],
    round_id: parts[1],
    leaf_count: Number.isFinite(leaves) ? leaves : null,
    merkle_root: parts[3],
    deadline_utc: Number.isFinite(deadline) ? deadline : null,
  };
}

export const RECEIPT_PROOF_SCOPE =
  "Verifiable publicly: the Devnet memo transaction signature, its cluster, the committed memo text (round id, leaf count, Merkle root, deadline) and the finality slot/block time. Individual per-forecast inclusion proofs and reveal material are deliberately not published.";

/** Distribution of commitment lifecycle states over the published window. */
export function countByStatus(receipts: { status?: string }[]): Record<string, number> {
  const out: Record<string, number> = {
    locally_committed: 0,
    submitted: 0,
    finalized_unverified: 0,
    verified: 0,
    expired: 0,
  };
  for (const r of receipts) {
    const key = r.status ?? "locally_committed";
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/**
 * Public AI competition panel. Aggregates only: no credential, no per-case record,
 * no billing identifier. Comparative scoring stays `insufficient_evidence` until the
 * matched-case minimum is met, and the panel says so instead of ranking models.
 */
export function buildAiPanel(ai: PublicationSnapshot["ai"]): Record<string, unknown> {
  const base = {
    presentation_mode: "temporarily_unavailable",
    evidence_classification: ARTIFACT_INDEPENDENT,
    protocol_version: "ai-comp/v1",
    status: "not_started",
    limitations: [
      "AI competitors receive independently sourced Solana evidence only; no CoinGecko observation or licensed derivative is ever sent.",
      "A model that fails to beat persistence is a valid research result; no AI model has demonstrated predictive skill here.",
    ],
  };
  if (!ai) return base;
  const evaluationStatus =
    ai.evaluation.eligible_resolved > 0 ? "collecting" : "insufficient_evidence";
  return {
    ...base,
    presentation_mode: ai.rounds > 0 ? "live_authorized" : "insufficient_evidence",
    status: ai.rounds > 0 ? "running" : "not_started",
    roster_version: ai.roster_version,
    schedule_utc_hours: ai.schedule_hours,
    roster: ai.roster,
    rounds: ai.rounds,
    cases: ai.cases,
    forecasts_issued: ai.predictions,
    abstentions: ai.abstentions,
    commitments: ai.commitments,
    verified_commitments: ai.verified,
    models: ai.models,
    evaluation: {
      status: evaluationStatus,
      eligible_resolved: ai.evaluation.eligible_resolved,
      censored: ai.evaluation.censored,
      ranking_published: false,
      note:
        "Scores and skill comparisons are withheld until matched-case minimums are met for the same target, horizon and origin. Ranking is not a live result.",
    },
    budget: {
      authorized_daily_usd: ai.budget.daily_usd,
      authorized_cumulative_hackathon_usd: ai.budget.cumulative_usd,
      spent_total_usd: Math.round(ai.budget.spent_total_usd * 1e6) / 1e6,
      spent_today_usd: Math.round(ai.budget.spent_today_usd * 1e6) / 1e6,
      remaining_total_usd: Math.round(ai.budget.remaining_total_usd * 1e6) / 1e6,
      inference_requests: ai.budget.requests,
    },
  };
}

/** Deterministic key ordering at every nesting level (a replacer array would silently prune it). */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export interface PublishResult {
  ok: boolean;
  artifact_id: string;
  sha256: string;
  bytes: number;
  target: string;
  error?: string;
}

/** Validate, hash and write the artifact into the private publication bucket. */
export async function publishPublicArtifact(opts: {
  bucket: R2Bucket;
  db: D1Database;
  artifact: PublicArtifact;
  now: number;
  key?: string;
}): Promise<PublishResult> {
  const key = opts.key ?? "publication/live-bundle.json";
  const artifactId = String(opts.artifact.artifact_id ?? "unknown");
  try {
    const validated = validatePublicArtifact(opts.artifact);
    const body = `${stableStringify(validated)}\n`;
    const digest = await sha256Hex(body);
    const bytes = new TextEncoder().encode(body).length;
    const manifest = JSON.stringify(
      {
        schema_version: validated.schema_version,
        artifact_id: validated.artifact_id,
        sha256: digest,
        bytes,
        generated_at_utc: validated.generated_at_utc,
        provenance_tier: validated.provenance_tier,
        presentation_mode: validated.presentation_mode,
      },
      null,
      2,
    );
    await opts.bucket.put(key, body, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
      customMetadata: { sha256: digest, artifact_id: validated.artifact_id },
    });
    await opts.bucket.put("publication/manifest.json", manifest, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
    // Read the object back: the manifest and the live object are two separate writes,
    // so a partial/stale refresh is only detectable by re-reading and re-hashing.
    const readBack = await opts.bucket.get(key);
    const observed = readBack
      ? await sha256Hex(await readBack.text())
      : "";
    if (observed !== digest) {
      throw new Error(
        `publication_consistency_check_failed:${observed === "" ? "object_missing" : "digest_mismatch"}`,
      );
    }
    await opts.db
      .prepare(
        `INSERT INTO forecast_publication_log (at, artifact_id, target, sha256, bytes, status, detail)
         VALUES (?1,?2,?3,?4,?5,'ok','')`,
      )
      .bind(opts.now, artifactId, key, digest, bytes)
      .run();
    return { ok: true, artifact_id: artifactId, sha256: digest, bytes, target: key };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    await opts.db
      .prepare(
        `INSERT INTO forecast_publication_log (at, artifact_id, target, sha256, bytes, status, detail)
         VALUES (?1,?2,?3,'',0,'failed',?4)`,
      )
      .bind(opts.now, artifactId, key, detail)
      .run();
    return { ok: false, artifact_id: artifactId, sha256: "", bytes: 0, target: key, error: detail };
  }
}
