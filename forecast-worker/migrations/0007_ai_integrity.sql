-- Phase 5.1: AI lane integrity and accounting repair.
-- Additive only. Historical rows are never rewritten without a recorded correction.

ALTER TABLE ai_rounds ADD COLUMN evidence_frozen_at REAL;
ALTER TABLE ai_rounds ADD COLUMN pilot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_inference ADD COLUMN provider_request_id TEXT;

-- Every non-dispatch movement of a reservation is recorded here before it is applied.
-- `key` makes each adjustment idempotent: re-running the reconciler is a no-op.
CREATE TABLE IF NOT EXISTS ai_budget_adjustments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    key TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL,
    bucket TEXT NOT NULL,
    delta_reserved_micro INTEGER NOT NULL DEFAULT 0,
    delta_spent_micro INTEGER NOT NULL DEFAULT 0,
    delta_requests INTEGER NOT NULL DEFAULT 0,
    reason TEXT NOT NULL,
    evidence TEXT NOT NULL DEFAULT '',
    applied INTEGER NOT NULL DEFAULT 0
);

-- Immutable record of any correction applied to historical accounting or records.
CREATE TABLE IF NOT EXISTS ai_accounting_corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    key TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL,
    detail TEXT NOT NULL,
    affected_rows INTEGER NOT NULL DEFAULT 0,
    delta_micro INTEGER NOT NULL DEFAULT 0
);
