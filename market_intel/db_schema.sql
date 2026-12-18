-- Greater KL / Klang Valley Pickleball Market Intelligence Database Schema
-- SQLite 3 (WAL mode recommended)

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Club registry (replaces static seed_urls.json over time)
CREATE TABLE IF NOT EXISTS clubs (
    club_slug        TEXT PRIMARY KEY,
    club_name        TEXT,
    club_url         TEXT NOT NULL,
    is_active        INTEGER NOT NULL DEFAULT 1,
    discovered_at    TEXT NOT NULL,
    last_crawled_at  TEXT,
    last_meet_seen   TEXT
);

-- 2. Normalized venue directory (with GPS or sub-area centroid fallback)
CREATE TABLE IF NOT EXISTS venues (
    venue_key        TEXT PRIMARY KEY,
    venue_name       TEXT NOT NULL,
    address          TEXT,
    postcode         TEXT,
    latitude         REAL,
    longitude        REAL,
    coord_source     TEXT NOT NULL DEFAULT 'none', -- 'venue_gps' | 'sub_area_centroid' | 'none'
    area_region      TEXT NOT NULL,                -- 'KL City' | 'Selangor / Klang Valley'
    sub_area         TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

-- 3. Latest known truth per unique meet (1 row = 1 real game)
CREATE TABLE IF NOT EXISTS meets_current (
    meet_code                   TEXT PRIMARY KEY,
    url                         TEXT NOT NULL,
    club_slug                   TEXT,
    club_name                   TEXT,
    venue_key                   TEXT REFERENCES venues(venue_key),
    title                       TEXT NOT NULL,
    event_date                  TEXT,              -- YYYY-MM-DD in MYT (fixed event axis)
    day_of_week                 TEXT,
    is_weekend                  INTEGER,
    start_time_str              TEXT,
    start_hour_24               REAL,
    time_slot                   TEXT,              -- 'Morning (<12pm)' | 'Afternoon (12–6pm)' | 'Evening (6pm+)' | 'Unknown'
    is_peak                     INTEGER,
    duration_hours              REAL,
    fee_myr                     REAL,
    initial_fee_myr             REAL,              -- preserved from first observation (detects price drops)
    fee_raw                     TEXT,
    rate_per_hour_myr           REAL,
    max_players                 INTEGER,
    num_players                 INTEGER,
    court_count                 INTEGER,
    pax_per_court               REAL,
    pax_per_court_source        TEXT,
    is_singles                  INTEGER NOT NULL DEFAULT 0,
    play_time_ratio             REAL,
    effective_play_hours        REAL,
    effective_rate_per_hour_myr REAL,
    dupr_min                    REAL,
    dupr_max                    REAL,
    skill_raw                   TEXT,
    skill_bucket                TEXT,
    primary_format              TEXT,              -- 'Social' | 'King Court' | 'DUPR-Rated' | 'Drilling' | 'Coaching'
    format_tags                 TEXT,              -- JSON array string
    is_dupr_rated               INTEGER NOT NULL DEFAULT 0,
    is_king_court               INTEGER NOT NULL DEFAULT 0,
    is_social                   INTEGER NOT NULL DEFAULT 0,
    is_coaching_or_drill        INTEGER NOT NULL DEFAULT 0,
    is_cancelled                INTEGER NOT NULL DEFAULT 0,
    is_ended                    INTEGER NOT NULL DEFAULT 0,
    source_type                 TEXT,
    first_seen_at               TEXT NOT NULL,
    last_seen_at                TEXT NOT NULL
);

-- 4. Append-only daily rolling-horizon snapshots (T+0 .. T+3+ time series)
CREATE TABLE IF NOT EXISTS meet_snapshots (
    meet_code                   TEXT NOT NULL REFERENCES meets_current(meet_code),
    snapshot_date               TEXT NOT NULL,     -- YYYY-MM-DD in MYT (observation axis)
    observed_at                 TEXT NOT NULL,     -- ISO UTC timestamp
    event_date_at_obs           TEXT,              -- YYYY-MM-DD in MYT at observation time
    lead_days                   INTEGER,           -- event_date_at_obs - snapshot_date (0 = T+0, 1 = T+1, ...)
    fee_myr                     REAL,
    rate_per_hour_myr           REAL,
    effective_rate_per_hour_myr REAL,
    num_players                 INTEGER,
    max_players                 INTEGER,
    fill_rate                   REAL,              -- num_players / max_players
    is_cancelled                INTEGER NOT NULL DEFAULT 0,
    is_ended                    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (meet_code, snapshot_date)
);

-- 5. Pipeline execution audit log
CREATE TABLE IF NOT EXISTS scrape_runs (
    run_id            INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at        TEXT NOT NULL,
    finished_at       TEXT,
    run_type          TEXT NOT NULL,               -- 'daily' | 'weekly_discovery' | 'backfill'
    snapshot_date     TEXT,
    clubs_scanned     INTEGER DEFAULT 0,
    meets_fetched     INTEGER DEFAULT 0,
    meets_upserted    INTEGER DEFAULT 0,
    snapshots_written INTEGER DEFAULT 0,
    fetch_errors      INTEGER DEFAULT 0,
    status            TEXT NOT NULL DEFAULT 'running', -- 'running' | 'ok' | 'partial' | 'failed'
    notes             TEXT
);

CREATE INDEX IF NOT EXISTS idx_meets_event_date
    ON meets_current(event_date, is_cancelled, is_ended, is_coaching_or_drill);
CREATE INDEX IF NOT EXISTS idx_meets_venue
    ON meets_current(venue_key);
CREATE INDEX IF NOT EXISTS idx_snap_date_lead
    ON meet_snapshots(snapshot_date, lead_days);
CREATE INDEX IF NOT EXISTS idx_snap_event_lead
    ON meet_snapshots(event_date_at_obs, lead_days);

-- Rolling 4-day window (T+0 .. T+3 in MYT)
CREATE VIEW IF NOT EXISTS v_rolling_4day AS
SELECT
    m.*,
    v.venue_name,
    v.address,
    v.postcode,
    v.latitude,
    v.longitude,
    v.coord_source,
    v.area_region,
    v.sub_area,
    CAST(julianday(m.event_date) - julianday(date('now', '+8 hours')) AS INTEGER) AS lead_days
FROM meets_current m
JOIN venues v ON v.venue_key = m.venue_key
WHERE m.event_date BETWEEN date('now', '+8 hours') AND date('now', '+8 hours', '+3 days')
  AND m.is_cancelled = 0
  AND m.is_ended = 0;

-- All active upcoming meets (T+0 onwards in MYT)
CREATE VIEW IF NOT EXISTS v_active_upcoming AS
SELECT
    m.*,
    v.venue_name,
    v.address,
    v.postcode,
    v.latitude,
    v.longitude,
    v.coord_source,
    v.area_region,
    v.sub_area,
    CAST(julianday(m.event_date) - julianday(date('now', '+8 hours')) AS INTEGER) AS lead_days
FROM meets_current m
JOIN venues v ON v.venue_key = m.venue_key
WHERE m.event_date >= date('now', '+8 hours')
  AND m.is_cancelled = 0
  AND m.is_ended = 0;

-- Horizon summary across snapshot dates & lead times
CREATE VIEW IF NOT EXISTS v_horizon_summary AS
SELECT
    snapshot_date,
    lead_days,
    COUNT(*) AS total_meets,
    SUM(CASE WHEN is_cancelled = 0 AND is_ended = 0 THEN 1 ELSE 0 END) AS active_meets,
    SUM(CASE WHEN is_cancelled = 1 THEN 1 ELSE 0 END) AS cancelled_meets,
    ROUND(AVG(CASE WHEN is_cancelled = 0 THEN fee_myr END), 2) AS avg_fee,
    ROUND(AVG(CASE WHEN is_cancelled = 0 THEN rate_per_hour_myr END), 2) AS avg_rate_hr,
    ROUND(AVG(CASE WHEN is_cancelled = 0 THEN fill_rate END), 4) AS avg_fill_rate
FROM meet_snapshots
GROUP BY snapshot_date, lead_days;
