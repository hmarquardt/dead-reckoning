-- Phase 5: Proof of Signal AI competition (OpenRouter).
-- Additive only. All money is integer micro-USD (1e-6 USD) so no float drift.

CREATE TABLE IF NOT EXISTS ai_budget (
    bucket TEXT PRIMARY KEY,              -- 'day:YYYY-MM-DD' | 'total'
    reserved_micro INTEGER NOT NULL DEFAULT 0,
    spent_micro INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_rounds (
    round_id TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    cutoff_utc INTEGER NOT NULL,
    origin_utc INTEGER NOT NULL,
    deadline_utc INTEGER NOT NULL,
    horizon_hours INTEGER NOT NULL,
    evidence_digest TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    model_roster TEXT NOT NULL,
    merkle_root TEXT,
    leaf_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_inference (
    round_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    provider TEXT,
    returned_model TEXT,
    dispatched_at REAL NOT NULL,
    responded_at REAL,
    latency_ms REAL,
    http_status INTEGER,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    cost_micro INTEGER NOT NULL DEFAULT 0,
    reserved_micro INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,                 -- ok | invalid_output | http_error | timeout | budget_refused
    detail TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (round_id, model_id)
);

CREATE INDEX IF NOT EXISTS ai_inference_status ON ai_inference(status);
