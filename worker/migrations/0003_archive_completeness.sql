-- Phase 4.1 additive migration: loss-proof archival bookkeeping.
--
-- 0002 introduced the manifest/state tables. This migration adds the three things
-- needed so that archival can never silently lose data:
--   * archive_cursor      — composite keyset cursor (received, slot, pool, source), so
--                           rows that share a `received` value are never skipped at a
--                           chunk boundary (the 0002 numeric watermark could skip them).
--   * archive_slot_counts — per-slot archived row counts, used to *prove* completeness
--                           before the operational cache is pruned.
--   * archive_health      — last archival outcome, so a failure suppresses pruning
--                           instead of quietly letting rows expire.
--   * writer_lease        — a lease distinct from `collector_lease` (single-row), so a
--                           research/preview writer can never race the collector.
--
-- Additive only: no existing table, row or index is altered. Safe while ingestion runs.

CREATE TABLE IF NOT EXISTS archive_cursor (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS archive_slot_counts (
    slot INTEGER PRIMARY KEY,
    row_count INTEGER NOT NULL,
    last_received REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS archive_health (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS writer_lease (
    name TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expires_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

-- Keyset paging and reconciliation both order by (slot, pool, source).
CREATE INDEX IF NOT EXISTS observations_slot_pool ON observations(slot, pool, source);
