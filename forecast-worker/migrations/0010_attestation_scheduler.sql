-- Phase 5.3: attestation scheduling repair.
--
-- The scheduler broadcasts several commitments per tick (one per lane) instead of a single
-- newest-first candidate, so it needs an atomic claim to guarantee that two overlapping
-- executions can never submit the same commitment twice. The claim is time-bounded: an
-- expired claim is reclaimable, exactly like the AI round claim.

ALTER TABLE forecast_commitments ADD COLUMN claim_owner TEXT;
ALTER TABLE forecast_commitments ADD COLUMN claim_expires_at REAL;
ALTER TABLE forecast_commitments ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS commitments_due
  ON forecast_commitments(verified, deadline_utc);

-- One bounded diagnostic inference per model configuration, ever. The primary key is the
-- configuration id, so a second attempt is refused by the database rather than by policy.
CREATE TABLE IF NOT EXISTS ai_diagnostics (
  diagnostic_id TEXT NOT NULL PRIMARY KEY,
  model_id TEXT NOT NULL,
  config_json TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  http_status INTEGER,
  finish_reason TEXT,
  reasoning_tokens INTEGER,
  completion_tokens INTEGER,
  provider TEXT,
  cost_micro INTEGER NOT NULL DEFAULT 0,
  observed_at REAL NOT NULL
);
