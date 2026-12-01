-- Phase 3.0: Backpressure, fairness, and RPC coverage telemetry for independent PumpSwap collector.

CREATE TABLE IF NOT EXISTS indep_coverage_log (
    slot INTEGER PRIMARY KEY,
    tracked_pools INTEGER NOT NULL,
    snapshotted_pools INTEGER NOT NULL,
    coverage_ratio REAL NOT NULL,
    discovery_skipped_backpressure INTEGER NOT NULL DEFAULT 0,
    rpc_calls_used INTEGER NOT NULL,
    rpc_budget INTEGER NOT NULL,
    endpoint_host TEXT NOT NULL,
    recorded_at REAL NOT NULL
);
