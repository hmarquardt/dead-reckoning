/**
 * Versioned fail-closed public publication boundary for `dead-reckoning-web`.
 *
 * Mirrors `observatory/publish.py:validate_public_artifact()` at the Cloudflare Worker edge.
 * Rejects any artifact missing provenance/authorization metadata, carrying restricted or
 * mixed-source licensed data without a written grant_reference, or containing credential/private keys.
 */

export const PUBLICATION_SCHEMA_VERSION = "public-bundle/v1.0";
/** The licensed research edition is a separate artifact with its own schema id. */
export const PUBLIC_EDITION_SCHEMA_VERSION = "public-edition/v1.0";
const VALID_PUBLICATION_SCHEMAS: ReadonlySet<string> = new Set([
  PUBLICATION_SCHEMA_VERSION,
  PUBLIC_EDITION_SCHEMA_VERSION,
]);

export const VALID_PRESENTATION_MODES = new Set([
  "live_authorized",
  "synthetic_demo",
  "insufficient_evidence",
  "licensing_restricted",
  "temporarily_unavailable",
]);

const FORBIDDEN_KEYS = new Set([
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
  "solana_rpc_fallback_url",
  "rpc_url",
  "helius_api_key",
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


export interface PublicBundle {
  schema_version: string;
  artifact_id: string;
  provenance_tier: string;
  evidence_classification: string;
  source_tiers?: string[];
  mixed_source_contributed?: boolean;
  presentation_mode: string;
  generated_at_utc: string;
  methodology_version: string;
  publication_authorization: {
    approved: boolean;
    scope?: string;
    grant_reference?: string | null;
    coingecko_licensing_status?: string;
    authority_source?: string;
    explicit_written_approval_claimed?: boolean;
  };
  licensing?: Record<string, unknown>;
  licensed_edition?: Record<string, unknown>;
  system_health?: Record<string, unknown>;
  panels: Record<string, Record<string, unknown>>;
}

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

export function validatePublicArtifact(raw: unknown): PublicBundle {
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
    if (!obj[field]) {
      throw new Error(`publication_missing_field:${field}`);
    }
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

  const auth = obj.publication_authorization as Record<string, unknown>;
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

  return obj as unknown as PublicBundle;
}
