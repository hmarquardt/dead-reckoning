-- Phase 4.1: operator alert delivery receipts.
-- Persisting an alert is not delivering it (Phase 4 finding F9). One row per delivery
-- attempt keeps a silent channel failure observable. Additive only.
CREATE TABLE IF NOT EXISTS ops_alert_delivery (
    at REAL NOT NULL,
    dedupe_key TEXT NOT NULL,
    channel TEXT NOT NULL,
    status INTEGER NOT NULL,
    detail TEXT NOT NULL,
    PRIMARY KEY (dedupe_key, channel)
);
CREATE INDEX IF NOT EXISTS ops_alert_delivery_at ON ops_alert_delivery(at);
