-- Phase 5.2: bounded transaction coverage for swap-activity outcomes.
--
-- A negative swap outcome may only be resolved when a complete, paginated,
-- deduplicated signature sweep over an explicit finalized interval exists. The
-- window row is the durable coverage boundary; cursor_before is the durable
-- pagination cursor, so a window can be advanced across ticks and isolates
-- without re-reading pages that were already classified.

CREATE TABLE IF NOT EXISTS indep_coverage_windows (
  pool TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  protocol TEXT NOT NULL,
  method TEXT NOT NULL,
  -- planned | partial | complete | failed | unsupported_version
  status TEXT NOT NULL,
  cursor_before TEXT,
  cursor_block_time INTEGER,
  pages INTEGER NOT NULL DEFAULT 0,
  signatures_seen INTEGER NOT NULL DEFAULT 0,
  signatures_in_window INTEGER NOT NULL DEFAULT 0,
  txs_fetched INTEGER NOT NULL DEFAULT 0,
  swaps_found INTEGER NOT NULL DEFAULT 0,
  gaps INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  evidence_digest TEXT,
  opened_at REAL NOT NULL,
  closed_at REAL,
  PRIMARY KEY (pool, window_start, window_end, protocol)
);
CREATE INDEX IF NOT EXISTS coverage_pending
  ON indep_coverage_windows(protocol, status, window_end);

-- One row per signature examined, so overlapping forecast windows reuse the same
-- transaction evidence instead of paying for it twice.
CREATE TABLE IF NOT EXISTS indep_coverage_signatures (
  pool TEXT NOT NULL,
  signature TEXT NOT NULL,
  block_time INTEGER,
  finalized_slot INTEGER,
  -- swap | non_swap | unsupported_version | error
  classification TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  first_window_start INTEGER NOT NULL,
  first_window_end INTEGER NOT NULL,
  observed_at REAL NOT NULL,
  PRIMARY KEY (pool, signature)
);
CREATE INDEX IF NOT EXISTS coverage_signatures_window
  ON indep_coverage_signatures(pool, block_time);

-- Feasibility probe results (method comparison). Aggregates only.
CREATE TABLE IF NOT EXISTS indep_coverage_probes (
  run_id TEXT NOT NULL,
  method TEXT NOT NULL,
  pool TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  credits INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  signatures INTEGER NOT NULL DEFAULT 0,
  in_window INTEGER NOT NULL DEFAULT 0,
  txs INTEGER NOT NULL DEFAULT 0,
  swaps INTEGER NOT NULL DEFAULT 0,
  complete INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  observed_at REAL NOT NULL,
  PRIMARY KEY (run_id, method, pool)
);

-- Legacy resolutions keep NULL here: they were produced without coverage proof.
ALTER TABLE forecast_resolutions ADD COLUMN coverage_protocol TEXT;

-- Provider diagnostics for the AI lane: the finish reason and the hidden
-- reasoning spend are what distinguish "starved" from "refused".
ALTER TABLE ai_inference ADD COLUMN finish_reason TEXT;
ALTER TABLE ai_inference ADD COLUMN reasoning_tokens INTEGER;
ALTER TABLE ai_inference ADD COLUMN provider_meta TEXT NOT NULL DEFAULT '';
