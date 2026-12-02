-- Legacy rows retain NULLs. Historical REAL values cannot recover raw u64 units.
ALTER TABLE indep_snapshots ADD COLUMN quote_raw TEXT;
ALTER TABLE indep_snapshots ADD COLUMN quote_decimals INTEGER;
ALTER TABLE indep_snapshots ADD COLUMN chain_time INTEGER;

-- One witnessed successful swap transaction per pool, irrespective of repeated discovery.
CREATE TABLE indep_swap_witnesses (
  pool TEXT NOT NULL, signature TEXT NOT NULL, block_time INTEGER NOT NULL,
  finalized_slot INTEGER NOT NULL, received REAL NOT NULL,
  PRIMARY KEY(pool, signature)
);
CREATE INDEX witnesses_by_window ON indep_swap_witnesses(pool, block_time);

-- Read-only interpretation for research. Keep the original outcome and forecast ledger intact.
CREATE VIEW independent_evaluation AS
SELECT c.challenge_id, c.round_id, f.feature_version, c.target, c.horizon_hours,
       r.status AS recorded_status, r.outcome AS recorded_outcome,
       CASE WHEN f.feature_version != 'independent/v2.0' AND c.target = 'swap_activity_persists'
              THEN 'indeterminate_transaction_coverage'
            WHEN f.feature_version != 'independent/v2.0' THEN 'excluded_legacy_timing'
            WHEN r.challenge_id IS NULL THEN 'pending'
            WHEN r.outcome IS NULL THEN r.status
            WHEN a.verified IS NOT 1 OR a.created_at > c.deadline_utc THEN 'unverified_round'
            ELSE 'scorable' END AS evaluation_status
FROM forecast_challenges c JOIN forecast_rounds f USING(round_id)
LEFT JOIN forecast_resolutions r USING(challenge_id)
LEFT JOIN forecast_attestations a ON a.round_id = c.round_id AND a.cluster = 'devnet';
