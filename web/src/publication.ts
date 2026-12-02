/**
 * Versioned fail-closed public publication boundary for `dead-reckoning-web`.
 *
 * Mirrors `observatory/publish.py:validate_public_artifact()` at the Cloudflare Worker edge.
 * Rejects any artifact missing provenance/authorization metadata, carrying restricted or
 * mixed-source licensed data without a written grant_reference, or containing credential/private keys.
 */

export const PUBLICATION_SCHEMA_VERSION = "public-bundle/v1.0";

export const VALID_PRESENTATION_MODES = new Set([
  "live_authorized",
  "synthetic_demo",
  "insufficient_evidence",
  "licensing_restricted",
  "temporarily_unavailable",
]);

const RESTRICTED_CLASSES = new Set([
  "licensed_observations",
  "restricted_derivatives",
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

const BASE58_ENTITY_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/;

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
  };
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

  if (obj.schema_version !== PUBLICATION_SCHEMA_VERSION) {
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
  const grantRef = typeof auth.grant_reference === "string" && auth.grant_reference.trim().length > 0;
  const mixed = Boolean(obj.mixed_source_contributed);
  const sourceTiers = Array.isArray(obj.source_tiers)
    ? obj.source_tiers.map((s) => String(s))
    : [cls];

  if (mode !== "synthetic_demo") {
    if (RESTRICTED_CLASSES.has(cls) && !grantRef) {
      throw new Error(`publication_restricted_without_grant:${cls}`);
    }
    if (mixed && sourceTiers.some((t) => RESTRICTED_CLASSES.has(t)) && !grantRef) {
      throw new Error("publication_mixed_source_without_grant");
    }
  }

  const panels = obj.panels as Record<string, Record<string, unknown>> | undefined;
  if (!panels || typeof panels !== "object") {
    throw new Error("publication_missing_panels");
  }

  for (const [pname, panel] of Object.entries(panels)) {
    if (!panel || typeof panel !== "object") continue;
    const pmode = String(panel.presentation_mode ?? "");
    const pcls = String(panel.evidence_classification ?? "");
    if (!VALID_PRESENTATION_MODES.has(pmode)) {
      throw new Error(`publication_panel_invalid_mode:${pname}`);
    }
    if (pmode === "live_authorized" && RESTRICTED_CLASSES.has(pcls) && !grantRef) {
      throw new Error(`publication_panel_restricted_without_grant:${pname}`);
    }
    if (pmode !== "synthetic_demo" && RESTRICTED_CLASSES.has(pcls)) {
      if (BASE58_ENTITY_RE.test(JSON.stringify(panel))) {
        throw new Error(`publication_panel_entity_leak:${pname}`);
      }
    }
  }

  return obj as unknown as PublicBundle;
}
