-- Phase 3.5: RPC provider governance, operational alerting, Devnet attestations & publication ledger.

-- Weighted RPC credit consumption per method/endpoint (Helius-compatible credit model).
ALTER TABLE indep_rpc_ledger ADD COLUMN credits REAL NOT NULL DEFAULT 0;
ALTER TABLE indep_rpc_ledger ADD COLUMN endpoint_host TEXT;
CREATE INDEX IF NOT EXISTS irl_host_idx ON indep_rpc_ledger(endpoint_host);

-- Persisted circuit breaker: a blocked public/keyless endpoint is never retried until cooldown expires.
CREATE TABLE IF NOT EXISTS indep_rpc_endpoint_state (
    host TEXT PRIMARY KEY,
    last_status TEXT NOT NULL,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    blocked_until REAL NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at REAL NOT NULL
);

-- Weighted provider credit budget ledger (day:YYYY-MM-DD / month:YYYY-MM buckets).
CREATE TABLE IF NOT EXISTS indep_rpc_usage (
    bucket TEXT PRIMARY KEY,
    credits REAL NOT NULL DEFAULT 0,
    calls INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL
);

-- Durable operational alerts, deduplicated by key so a persistent fault emits one actionable row.
CREATE TABLE IF NOT EXISTS ops_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL,
    detail TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS oa_at_idx ON ops_alerts(at);

-- Devnet-only attestation audit trail (never mainnet).
CREATE TABLE IF NOT EXISTS forecast_attestations (
    round_id TEXT NOT NULL,
    cluster TEXT NOT NULL,
    signer TEXT NOT NULL,
    memo_payload TEXT NOT NULL,
    tx_signature TEXT,
    finalized_slot INTEGER,
    block_time INTEGER,
    verified INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT '',
    origin_utc INTEGER,
    horizon_hours INTEGER,
    created_at REAL NOT NULL,
    PRIMARY KEY (round_id, cluster)
);

-- Publication refresh ledger for the private publication bucket.
CREATE TABLE IF NOT EXISTS forecast_publication_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    artifact_id TEXT NOT NULL,
    target TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    status TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS fpl_at_idx ON forecast_publication_log(at);

-- Weighted RPC credit consumption recorded per collection window.
ALTER TABLE indep_coverage_log ADD COLUMN rpc_credits_used REAL NOT NULL DEFAULT 0;
