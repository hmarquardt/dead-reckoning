-- Dedicated D1 schema for dead-reckoning-forecast Worker.
-- Strictly isolated from dead-reckoning-ingest (zero licensed CoinGecko data).

CREATE TABLE IF NOT EXISTS forecast_lease (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner TEXT NOT NULL,
    leased_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS indep_pools (
    pool TEXT PRIMARY KEY,
    protocol TEXT NOT NULL,
    base_mint TEXT NOT NULL,
    quote_mint TEXT NOT NULL,
    quote_asset_class TEXT NOT NULL,
    lp_mint TEXT NOT NULL,
    base_vault TEXT NOT NULL,
    quote_vault TEXT NOT NULL,
    creator TEXT NOT NULL,
    first_discovered_at REAL NOT NULL,
    discovery_slot INTEGER NOT NULL,
    mint_decimals INTEGER,
    mint_supply_raw TEXT,
    mint_authority_active INTEGER,
    freeze_authority_active INTEGER,
    provenance_tier TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS indep_snapshots (
    slot INTEGER NOT NULL,
    pool TEXT NOT NULL,
    received REAL NOT NULL,
    finalized_slot INTEGER NOT NULL,
    base_vault_amount REAL,
    quote_vault_amount REAL,
    lp_supply INTEGER,
    swap_count INTEGER NOT NULL DEFAULT 0,
    deposit_count INTEGER NOT NULL DEFAULT 0,
    withdraw_count INTEGER NOT NULL DEFAULT 0,
    unique_signers INTEGER NOT NULL DEFAULT 0,
    provenance_tier TEXT NOT NULL,
    PRIMARY KEY (slot, pool)
);
CREATE INDEX IF NOT EXISTS is_slot_idx ON indep_snapshots(slot);

CREATE TABLE IF NOT EXISTS indep_rpc_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL,
    latency_ms REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS irl_at_idx ON indep_rpc_ledger(at);

CREATE TABLE IF NOT EXISTS forecast_rounds (
    round_id TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    origin_utc INTEGER NOT NULL,
    horizon_hours INTEGER NOT NULL,
    target TEXT NOT NULL,
    provenance_tier TEXT NOT NULL,
    feature_version TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS forecast_challenges (
    challenge_id TEXT PRIMARY KEY,
    round_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    cluster_id TEXT NOT NULL,
    stratum TEXT NOT NULL,
    lifecycle_state TEXT NOT NULL,
    origin_utc INTEGER NOT NULL,
    cutoff_utc INTEGER NOT NULL,
    deadline_utc INTEGER NOT NULL,
    horizon_hours INTEGER NOT NULL,
    target TEXT NOT NULL,
    provenance_tier TEXT NOT NULL,
    evidence_hash TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    eligible INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS fc_origin_idx ON forecast_challenges(origin_utc);

CREATE TABLE IF NOT EXISTS forecast_records (
    challenge_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    model_revision TEXT NOT NULL,
    tier TEXT NOT NULL,
    is_trained INTEGER NOT NULL,
    prompt_version TEXT,
    feature_version TEXT NOT NULL,
    inference_settings_json TEXT NOT NULL,
    evidence_hash TEXT NOT NULL,
    probability_ppm INTEGER,
    abstain_reason TEXT,
    decision_utc INTEGER NOT NULL,
    latency_ms REAL NOT NULL,
    cost_usd REAL NOT NULL DEFAULT 0.0,
    commitment_digest TEXT NOT NULL,
    nonce_hex TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    created_at REAL NOT NULL,
    PRIMARY KEY (challenge_id, model_id)
);

CREATE TABLE IF NOT EXISTS forecast_resolutions (
    challenge_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    outcome INTEGER,
    resolved_at REAL NOT NULL,
    observed_slots INTEGER NOT NULL,
    expected_slots INTEGER NOT NULL,
    explanation TEXT NOT NULL,
    provenance_tier TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS forecast_commitments (
    round_id TEXT NOT NULL,
    merkle_root TEXT NOT NULL,
    leaf_count INTEGER NOT NULL,
    memo_payload TEXT NOT NULL,
    cluster TEXT NOT NULL,
    tx_signature TEXT,
    finalized_slot INTEGER,
    block_time INTEGER,
    deadline_utc INTEGER NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    PRIMARY KEY (round_id, merkle_root)
);
