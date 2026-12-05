-- Priority 4: activity counter integrity.
--
-- Historical rows in `indep_snapshots` are preserved untouched. Their legacy
-- `NOT NULL DEFAULT 0` counter columns (`swap_count`, `deposit_count`,
-- `withdraw_count`, `unique_signers`) were populated from an instantaneous
-- 6-tx global program discovery sample and defaulted missing pools to 0.
--
-- We annotate all existing historical rows as `legacy_unmeasured_zero` and add
-- nullable `observed_*` columns plus `activity_counters_status` so all new
-- vault-state snapshots represent unmeasured transaction counts explicitly as
-- unavailable (NULL + 'unavailable_not_sampled') rather than 0.

ALTER TABLE indep_snapshots ADD COLUMN activity_counters_status TEXT NOT NULL DEFAULT 'legacy_unmeasured_zero';
ALTER TABLE indep_snapshots ADD COLUMN observed_swaps INTEGER;
ALTER TABLE indep_snapshots ADD COLUMN observed_deposits INTEGER;
ALTER TABLE indep_snapshots ADD COLUMN observed_withdraws INTEGER;
ALTER TABLE indep_snapshots ADD COLUMN observed_unique_signers INTEGER;
