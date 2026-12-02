-- Licensing activation (ticket #26850 owner interpretation).
-- Private licensed archive manifest/state.  No licensed market values are stored
-- in these tables: only object keys, counts, digests and watermarks.

CREATE TABLE IF NOT EXISTS archive_manifest (
    partition TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    first_slot INTEGER,
    last_slot INTEGER,
    row_count INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    object_key TEXT NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS archive_state (
    name TEXT PRIMARY KEY,
    value REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS licensing_state (
    name TEXT PRIMARY KEY,
    value TEXT,
    updated_at REAL NOT NULL
);

-- Archive scans page by receipt time and slot; both selectors are indexed.
CREATE INDEX IF NOT EXISTS observations_slot ON observations(slot);
