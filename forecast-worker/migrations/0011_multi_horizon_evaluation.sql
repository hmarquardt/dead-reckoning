-- Multi-horizon prospective evaluation view (Priority 1).
--
-- Keeps 1h (`independent/v2.0`) and multi-horizon (`independent/v3.0`) cohorts
-- cleanly separated by `feature_version`, `target`, and `horizon_hours`, while
-- recognizing both prospective protocol versions as scorable once verified and
-- matured. Legacy pre-v2.0 rows keep their excluded classifications unchanged.

DROP VIEW IF EXISTS independent_evaluation;
CREATE VIEW independent_evaluation AS
SELECT c.challenge_id, c.round_id, f.feature_version, c.target, c.horizon_hours,
       r.status AS recorded_status, r.outcome AS recorded_outcome,
       CASE WHEN f.feature_version NOT IN ('independent/v2.0', 'independent/v3.0')
                 AND c.target = 'swap_activity_persists'
              THEN 'indeterminate_transaction_coverage'
            WHEN f.feature_version NOT IN ('independent/v2.0', 'independent/v3.0')
              THEN 'excluded_legacy_timing'
            WHEN r.challenge_id IS NULL THEN 'pending'
            WHEN r.outcome IS NULL THEN r.status
            WHEN a.verified IS NOT 1 OR a.created_at > c.deadline_utc THEN 'unverified_round'
            ELSE 'scorable' END AS evaluation_status
FROM forecast_challenges c JOIN forecast_rounds f USING(round_id)
LEFT JOIN forecast_resolutions r USING(challenge_id)
LEFT JOIN forecast_attestations a ON a.round_id = c.round_id AND a.cluster = 'devnet';
