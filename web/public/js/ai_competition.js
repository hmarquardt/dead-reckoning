/**
 * Authoritative model-row resolution for the /proof-of-signal AI competition panel.
 *
 * Matches roster entries to published model summary records using exact canonical
 * identifiers only — never fragile substring matching (which previously matched
 * `claude-haiku` while dropping DeepSeek, Gemini, OpenAI, and GLM).
 */

/**
 * Resolve the authoritative summary record for a roster competitor.
 *
 * Resolution precedence:
 *   1. Exact canonical `model_id` equality (`summary.model_id === rosterEntry.model_id`)
 *   2. Exact `slot` equality (`summary.slot === rosterEntry.slot`)
 *   3. Exact legacy slot-prefixed identifier (`summary.model_id === "ai:" + rosterEntry.slot`)
 *
 * @param {Array<Record<string, unknown>>} models
 * @param {{ family?: string, model_id?: string, slot?: string }} rosterEntry
 * @returns {Record<string, unknown> | null}
 */
export function resolveCompetitorSummary(models, rosterEntry) {
  if (!Array.isArray(models) || !rosterEntry) return null;

  const targetModelId =
    typeof rosterEntry.model_id === "string" && rosterEntry.model_id.length > 0
      ? rosterEntry.model_id
      : null;
  const targetSlot =
    typeof rosterEntry.slot === "string" && rosterEntry.slot.length > 0
      ? rosterEntry.slot
      : null;

  if (targetModelId) {
    const byModelId = models.find(
      (m) => m && typeof m.model_id === "string" && m.model_id === targetModelId,
    );
    if (byModelId) return byModelId;
  }

  if (targetSlot) {
    const bySlot = models.find(
      (m) => m && typeof m.slot === "string" && m.slot === targetSlot,
    );
    if (bySlot) return bySlot;

    const legacyId = `ai:${targetSlot}`;
    const byLegacyId = models.find(
      (m) => m && typeof m.model_id === "string" && m.model_id === legacyId,
    );
    if (byLegacyId) return byLegacyId;
  }

  return null;
}

/**
 * Build display-ready rows for every competitor on the AI competition roster.
 *
 * @param {Array<{ family?: string, model_id?: string, slot?: string }>} roster
 * @param {Array<Record<string, unknown>>} models
 */
export function mapAiCompetitionRows(roster, models) {
  return (Array.isArray(roster) ? roster : []).map((entry) => {
    const summary = resolveCompetitorSummary(models, entry) || {};
    return {
      family: entry.family ?? "",
      model_id: entry.model_id ?? "",
      slot: entry.slot ?? "",
      requests: summary.requests ?? null,
      ok: summary.ok ?? null,
      failed: summary.failed ?? null,
      predictions: summary.predictions ?? null,
      abstentions: summary.abstentions ?? null,
      invalid_outputs: summary.invalid_outputs ?? null,
      pending: summary.pending ?? null,
      mean_latency_ms: summary.mean_latency_ms ?? null,
    };
  });
}
