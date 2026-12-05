-- Priority 2: durable transaction coverage queue scheduling (txcov/v1).
--
-- Persists pending coverage windows as `planned` as soon as eligible, tracks
-- bounded per-window attempts and last-touch timestamps so unstarted windows
-- get opportunities before repeatedly servicing expensive incomplete sweeps,
-- remembers whether signature pagination already crossed `window_start`, and
-- records each window's explicit maximum settlement deadline.

ALTER TABLE indep_coverage_windows ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE indep_coverage_windows ADD COLUMN last_touched_at REAL;
ALTER TABLE indep_coverage_windows ADD COLUMN reached_start INTEGER NOT NULL DEFAULT 0;
ALTER TABLE indep_coverage_windows ADD COLUMN max_settlement_utc INTEGER;

CREATE INDEX IF NOT EXISTS coverage_queue_idx
  ON indep_coverage_windows(protocol, status, attempts, window_end);
