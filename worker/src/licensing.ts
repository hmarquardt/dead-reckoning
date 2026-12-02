/**
 * CoinGecko licensing determination and entitlement gates for the ingestion Worker.
 *
 * Mirrors `observatory/licensing.py`.  Determination of record: support ticket
 * #26850 (2026-12-02) plus the owner-approved interpretation that the
 * complimentary hackathon Analyst entitlement carries equivalent research rights
 * through 2026-12-31T23:59:59Z.  Preserved restrictions (raw redistribution, LLM
 * training, external AI transfer, permanent onchain commitment of licensed data,
 * live AI spend, mainnet expenditure) are never lifted here.
 *
 * Every gate defaults closed: activation requires an explicit environment flag
 * *and* a live entitlement.
 */

export const LICENSING_TICKET = "26850";
export const OWNER_INTERPRETATION_REFERENCE =
  "coingecko-support-ticket-26850-owner-approved-interpretation";
/** 2027-01-01T00:00:00Z (exclusive) — the end of 2026-12-31 UTC. */
export const DEFAULT_ENTITLEMENT_EXPIRY = Date.UTC(2027, 0, 1, 0, 0, 0) / 1000;
/** 2026-12-02T00:00:00Z — start of the authorized research/archive window. */
export const DEFAULT_RESEARCH_EPOCH = Date.UTC(2026, 11, 2, 0, 0, 0) / 1000;
export const MAX_RETENTION_HOURS = 24 * 366;

export interface LicensingEnv {
  DR_ENTITLEMENT_EXPIRES_AT?: string;
  DR_LICENSING_EPOCH_START?: string;
  DR_ENTITLEMENT_RENEWAL_REFERENCE?: string;
  DR_HISTORICAL_ARCHIVE_ENABLED?: string;
  DR_LICENSED_RESEARCH_ENABLED?: string;
  DR_LICENSED_PUBLICATION_ENABLED?: string;
}

export const GRANTED_RIGHTS: Readonly<Record<string, string>> = {
  private_historical_storage:
    "Private longitudinal storage is permitted during active API access.",
  display_cache_freshness_distinct_from_history:
    "The 24h display-cache rule is separate from historical retention.",
  conventional_statistical_model_fitting:
    "Conventional survival/forecasting model fitting is permitted.",
  dated_attributed_research_publication:
    "Dated attributed reports with limited figures may be published and kept.",
};

export const PRESERVED_RESTRICTIONS: Readonly<Record<string, string>> = {
  raw_data_redistribution: "Raw data redistribution remains prohibited.",
  llm_training_on_licensed_observations: "LLM training remains prohibited.",
  external_ai_transfer_of_licensed_evidence:
    "External AI transfer of licensed evidence remains separately gated.",
  permanent_blockchain_commitment_of_licensed_data:
    "Permanent onchain commitments of licensed data remain separately gated.",
  live_ai_inference_spending: "Live AI inference spending remains disabled.",
  mainnet_transaction_expenditure: "Mainnet expenditure remains prohibited.",
  deletion_on_termination:
    "Stored licensed data must be deleted at entitlement termination.",
};

const ISO_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|z|[+-]\d{2}:?\d{2})$/;

export class EntitlementExpiredError extends Error {
  constructor(message = "CoinGecko entitlement expired") {
    super(message);
    this.name = "EntitlementExpiredError";
  }
}

/** Strict timezone-aware ISO-8601 parsing; naive timestamps are rejected. */
export function parseUtc(value: string): number {
  const raw = value.trim();
  if (!ISO_RE.test(raw)) {
    throw new RangeError(`Invalid or timezone-naive timestamp: ${value}`);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`Unparseable timestamp: ${value}`);
  }
  return ms / 1000;
}

export function entitlementExpiry(env: LicensingEnv): number {
  const raw = (env.DR_ENTITLEMENT_EXPIRES_AT ?? "").trim();
  const value = raw === "" ? DEFAULT_ENTITLEMENT_EXPIRY : parseUtc(raw);
  if (value <= DEFAULT_RESEARCH_EPOCH) {
    throw new RangeError(
      "DR_ENTITLEMENT_EXPIRES_AT must be later than the licensing determination date",
    );
  }
  return value;
}

export function researchEpochStart(env: LicensingEnv): number {
  const raw = (env.DR_LICENSING_EPOCH_START ?? "").trim();
  return raw === "" ? DEFAULT_RESEARCH_EPOCH : parseUtc(raw);
}

export function isEntitlementActive(env: LicensingEnv, now: number): boolean {
  return now < entitlementExpiry(env);
}

export function renewalReference(env: LicensingEnv): string {
  return (env.DR_ENTITLEMENT_RENEWAL_REFERENCE ?? "").trim();
}

function flag(raw: string | undefined): boolean {
  return (raw ?? "0").trim() === "1";
}

export function archiveEnabled(env: LicensingEnv, now: number): boolean {
  return flag(env.DR_HISTORICAL_ARCHIVE_ENABLED) && isEntitlementActive(env, now);
}

export function researchEnabled(env: LicensingEnv, now: number): boolean {
  return flag(env.DR_LICENSED_RESEARCH_ENABLED) && isEntitlementActive(env, now);
}

export function publicationEnabled(env: LicensingEnv, now: number): boolean {
  return flag(env.DR_LICENSED_PUBLICATION_ENABLED) && isEntitlementActive(env, now);
}

/** Hours of licensed retention authorized under the current entitlement. */
export function authorizedRetentionHours(
  env: LicensingEnv,
  now: number,
): number {
  if (!archiveEnabled(env, now)) {
    return 24;
  }
  const hours = Math.round(
    (entitlementExpiry(env) - researchEpochStart(env)) / 3600,
  );
  return Math.max(24, Math.min(MAX_RETENTION_HOURS, hours));
}

export function licensingState(
  env: LicensingEnv,
  now: number,
): Record<string, unknown> {
  const expiry = entitlementExpiry(env);
  const active = now < expiry;
  return {
    determination: {
      ticket: LICENSING_TICKET,
      established_utc: "2026-12-02",
      reference: OWNER_INTERPRETATION_REFERENCE,
      owner_interpretation: true,
      explicit_written_approval_claimed: false,
    },
    entitlement: {
      expires_utc: new Date(expiry * 1000).toISOString(),
      active,
      research_epoch_start_utc: new Date(
        researchEpochStart(env) * 1000,
      ).toISOString(),
      hours_remaining: Math.max(0, Math.floor((expiry - now) / 3600)),
      renewal_reference: renewalReference(env) || null,
    },
    gates: {
      licensed_collection: active,
      historical_archive: archiveEnabled(env, now),
      licensed_research: researchEnabled(env, now),
      licensed_publication: publicationEnabled(env, now),
      external_ai_transfer: false,
      llm_training: false,
      raw_redistribution: false,
      permanent_onchain_commitment_of_licensed_data: false,
      live_ai_inference_spend: false,
      mainnet_expenditure: false,
    },
    retention_hours_authorized: authorizedRetentionHours(env, now),
    horizons_resolvable: horizonsResolvable(env, now),
    granted_rights: GRANTED_RIGHTS,
    preserved_restrictions: PRESERVED_RESTRICTIONS,
  };
}

/**
 * Which forecast horizons the authorized retention can actually resolve.
 * Requires horizon + 1h feature lookback + 1h settlement margin <= retention.
 */
export function horizonsResolvable(
  env: LicensingEnv,
  now: number,
): Record<string, boolean> {
  const retention = authorizedRetentionHours(env, now);
  const out: Record<string, boolean> = {};
  for (const horizon of [1, 6, 24, 72]) {
    out[`${horizon}h`] = horizon + 1 + 1 <= retention;
  }
  return out;
}

