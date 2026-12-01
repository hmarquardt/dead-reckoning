-- Dead Reckoning D1 operational schema (schema parity with observatory/store.py v1 + Phase 0.5 lease & credit reconciliation).
-- All numeric timestamps are Unix UTC epoch seconds.

CREATE TABLE IF NOT EXISTS cooldown (
    until REAL
);

CREATE TABLE IF NOT EXISTS health (
    name TEXT PRIMARY KEY,
    at REAL,
    value REAL
);

CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY,
    at REAL NOT NULL,
    provider TEXT,
    route TEXT,
    credits INTEGER,
    status TEXT
);
CREATE INDEX IF NOT EXISTS requests_at ON requests(at);

CREATE TABLE IF NOT EXISTS response_meta (
    request INTEGER PRIMARY KEY,
    received REAL,
    http_date TEXT,
    cache_age TEXT
);

CREATE TABLE IF NOT EXISTS raw (
    request INTEGER PRIMARY KEY,
    at REAL,
    body BLOB
);

CREATE TABLE IF NOT EXISTS checkpoints (
    slot INTEGER,
    task TEXT,
    received REAL,
    provider TEXT,
    request INTEGER,
    rows_ok INTEGER,
    invalid INTEGER,
    missing INTEGER,
    PRIMARY KEY (slot, task)
);

CREATE TABLE IF NOT EXISTS pools (
    pool TEXT PRIMARY KEY,
    base TEXT,
    quote TEXT,
    dex TEXT,
    created REAL,
    first_seen REAL,
    stratum TEXT,
    frame INTEGER,
    selected INTEGER,
    eligible_n INTEGER,
    pilot INTEGER
);
CREATE INDEX IF NOT EXISTS pools_selected_frame ON pools(selected, first_seen, frame);

CREATE TABLE IF NOT EXISTS observations (
    slot INTEGER,
    pool TEXT,
    source TEXT,
    provider TEXT,
    received REAL,
    request INTEGER,
    schema_version INTEGER,
    liquidity REAL,
    price REAL,
    volume_h1 REAL,
    buys_h1 INTEGER,
    sells_h1 INTEGER,
    PRIMARY KEY (slot, pool, source)
);
CREATE INDEX IF NOT EXISTS observations_received ON observations(received);

CREATE TABLE IF NOT EXISTS gaps (
    slot INTEGER,
    scope TEXT,
    reason TEXT,
    until_slot INTEGER,
    PRIMARY KEY (slot, scope, reason)
);

CREATE TABLE IF NOT EXISTS stream (
    fingerprint TEXT PRIMARY KEY,
    channel TEXT,
    pool TEXT,
    event_at REAL,
    received REAL,
    schema_version INTEGER,
    request INTEGER,
    payload TEXT
);

CREATE TABLE IF NOT EXISTS collector_lease (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    owner TEXT NOT NULL,
    fencing_token INTEGER NOT NULL,
    leased_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    active_from_slot INTEGER NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_reconciliation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at REAL NOT NULL,
    provider TEXT NOT NULL,
    local_reserved_31d INTEGER NOT NULL,
    local_consumed_200 INTEGER NOT NULL,
    local_uncertain INTEGER NOT NULL,
    vendor_total_monthly INTEGER,
    vendor_key_monthly INTEGER,
    vendor_remaining_monthly INTEGER,
    delta_reserved_vs_vendor INTEGER,
    note TEXT
);
CREATE INDEX IF NOT EXISTS credit_reconciliation_at ON credit_reconciliation(at);
