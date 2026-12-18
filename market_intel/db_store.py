#!/usr/bin/env python3
"""SQLite storage, normalization, court-density enrichment, and backfill module.

Uses Python 3.12 standard library only (zero external dependencies).
Manages `clubs`, `venues`, `meets_current`, `meet_snapshots`, and `scrape_runs`.
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, timedelta, timezone
import json
import math
from pathlib import Path
import re
import sqlite3
import sys
from typing import Any

MYT = timezone(timedelta(hours=8))
SCHEMA_PATH = Path(__file__).resolve().parent / "db_schema.sql"

# Curated GPS centroids (latitude, longitude) for Greater KL / Klang Valley sub-areas.
# Used ONLY as fallback when a venue does not yet have direct GPS coordinates from Reclub.
SUB_AREA_CENTROIDS: dict[str, tuple[float, float]] = {
    # KL City
    "KLCC": (3.1579, 101.7116),
    "Chow Kit": (3.1645, 101.6980),
    "Mont Kiara": (3.1707, 101.6525),
    "Bukit Kiara": (3.1444, 101.6410),
    "Hartamas": (3.1610, 101.6500),
    "Desa ParkCity": (3.1865, 101.6295),
    "Bangsar South": (3.1110, 101.6660),
    "Bangsar": (3.1292, 101.6787),
    "Bukit Jalil": (3.0585, 101.6917),
    "TTDI": (3.1422, 101.6295),
    "Kepong": (3.2130, 101.6370),
    "Setapak": (3.1995, 101.7145),
    "Wangsa Maju": (3.2038, 101.7370),
    "Sentul": (3.1840, 101.6920),
    "Segambut": (3.1860, 101.6670),
    "Sungai Besi": (3.0630, 101.7090),
    "Jalan Ipoh": (3.1850, 101.6815),
    "Kuchai Lama": (3.0905, 101.6875),
    "Old Klang Road": (3.0980, 101.6750),
    "Mid Valley": (3.1178, 101.6774),
    "Bukit Bintang": (3.1466, 101.7113),
    "TRX": (3.1420, 101.7190),
    "KL Sentral / Brickfields": (3.1340, 101.6865),
    "Sri Petaling": (3.0695, 101.6935),
    "Titiwangsa": (3.1780, 101.7055),
    "Pudu / Imbi": (3.1365, 101.7130),
    "Cheras KL": (3.1060, 101.7270),
    "Setiawangsa / Keramat": (3.1765, 101.7415),
    "Dutamas / Solaris": (3.1735, 101.6645),
    "Damansara Heights": (3.1475, 101.6615),
    "Seputeh / OUG": (3.0815, 101.6730),
    "Kuala Lumpur": (3.1390, 101.6869),
    # Selangor / Klang Valley
    "Kota Damansara": (3.1530, 101.5840),
    "Ara Damansara": (3.1125, 101.5835),
    "Mutiara Damansara": (3.1560, 101.6110),
    "Damansara Perdana": (3.1655, 101.6120),
    "Damansara Utama": (3.1365, 101.6215),
    "Damansara Jaya": (3.1280, 101.6160),
    "Bandar Utama": (3.1470, 101.6155),
    "Kelana Jaya": (3.1070, 101.6005),
    "Tropicana": (3.1305, 101.5950),
    "Petaling Jaya": (3.1073, 101.6067),
    "Damansara": (3.1490, 101.6120),
    "USJ": (3.0465, 101.5855),
    "Subang Jaya": (3.0738, 101.5875),
    "Sunway": (3.0730, 101.6075),
    "Puchong": (3.0220, 101.6165),
    "Setia Alam": (3.1015, 101.4485),
    "Shah Alam": (3.0733, 101.5185),
    "Cyberjaya": (2.9213, 101.6559),
    "Putrajaya": (2.9264, 101.6964),
    "Kajang": (2.9935, 101.7874),
    "Bangi": (2.9610, 101.7550),
    "Seri Kembangan": (3.0250, 101.7070),
    "Ampang Selangor": (3.1490, 101.7620),
    "Klang": (3.0449, 101.4456),
    "Rawang": (3.3213, 101.5767),
    "Selayang": (3.2495, 101.6525),
    "Batu Caves / Gombak": (3.2379, 101.6840),
    "Sungai Buloh": (3.2080, 101.5760),
    "Cheras Selangor": (3.0430, 101.7690),
    "Selangor": (3.0738, 101.5183),
}


def configure_console_utf8() -> None:
    """Safely configure stdout/stderr to UTF-8 on Windows PowerShell."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def today_myt_iso() -> str:
    """Return current date in MYT (UTC+8) as YYYY-MM-DD."""
    return datetime.now(MYT).date().isoformat()


def now_utc_iso() -> str:
    """Return current UTC timestamp as ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def init_db(db_path: Path, schema_path: Path | None = None) -> sqlite3.Connection:
    """Initialize SQLite database in WAL mode and return an open connection."""
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 30000;")

    s_path = schema_path or SCHEMA_PATH
    sql_text = s_path.read_text(encoding="utf-8")
    conn.executescript(sql_text)
    conn.commit()
    return conn


def make_venue_key(venue_name: str, sub_area: str) -> str:
    """Build a deterministic normalized key for a venue."""
    v = re.sub(r"[^a-z0-9]+", "-", (venue_name or "").lower()).strip("-")
    s = re.sub(r"[^a-z0-9]+", "-", (sub_area or "").lower()).strip("-")
    if not v or v in {"unspecified", "unspecified-venue"}:
        return f"unspecified-{s or 'kl'}"
    # Avoid duplicating sub_area if already embedded in venue name
    if s and s not in v:
        return f"{v}--{s}"[:120]
    return v[:120]


def extract_club_slug(club_url: str | None) -> str | None:
    """Extract canonical club slug from https://reclub.co/clubs/@slug."""
    if not club_url:
        return None
    m = re.search(r"/clubs/@?([A-Za-z0-9_.-]+)", club_url.strip())
    return m.group(1).lower() if m else None


def compute_time_slot(start_hour_24: float | None) -> str:
    """Map decimal 24h start hour into Morning / Afternoon / Evening buckets."""
    if start_hour_24 is None or not math.isfinite(start_hour_24):
        return "Unknown"
    if start_hour_24 < 12.0:
        return "Morning (<12pm)"
    if start_hour_24 < 18.0:
        return "Afternoon (12–6pm)"
    return "Evening (6pm+)"


def _to_finite_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _to_int_nonneg(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        iv = int(round(float(val)))
        return iv if iv >= 0 else None
    except (TypeError, ValueError):
        return None


def _is_valid_kl_coord(lat: float | None, lng: float | None) -> bool:
    """Sanity check coordinates lie within Greater KL / Klang Valley bounds."""
    if lat is None or lng is None:
        return False
    return (2.4 <= lat <= 3.6) and (101.0 <= lng <= 102.2)


def _normalize_format_tags(raw_tags: Any) -> list[str]:
    if isinstance(raw_tags, list):
        return [str(t).strip() for t in raw_tags if str(t).strip()]
    if isinstance(raw_tags, str):
        s = raw_tags.strip()
        if not s:
            return []
        if s.startswith("["):
            try:
                parsed = json.loads(s)
                if isinstance(parsed, list):
                    return [str(t).strip() for t in parsed if str(t).strip()]
            except json.JSONDecodeError:
                pass
        return [p.strip() for p in s.split(",") if p.strip()]
    return []


def derive_court_density_and_format(record: dict[str, Any]) -> dict[str, Any]:
    """Derive primary_format, coaching/drill flag, court density, and effective play-hr rate."""
    title = str(record.get("title") or "")
    notes = str(record.get("notes") or "")
    blob = f"{title}\n{notes[:2000]}"
    title_low = title.lower()
    blob_low = blob.lower()

    tags = _normalize_format_tags(record.get("format_tags"))
    tags_low = " ".join(tags).lower()

    is_king = bool(
        record.get("is_king_court")
        or re.search(r"\b(king\s*(of\s*(the\s*)?)?court|koc|queen\s*court)\b", blob_low)
    )
    is_dupr = bool(record.get("is_dupr_rated") or re.search(r"\bdupr\b", blob_low))
    is_social = bool(
        record.get("is_social")
        or re.search(r"\b(social|open\s*play|casual|mixer|fun\s*play)\b", blob_low)
    )
    has_drill_kw = bool(
        re.search(r"\b(drill|drilling|ball\s*machine)\b", blob_low)
    )
    has_coach_kw = bool(
        re.search(
            r"\b(coaching|coach|clinic|1-to-1|1\s*on\s*1|1\s*on\s*2|private\s*coach|guided\s*drill)\b",
            blob_low,
        )
    )
    is_coaching_or_drill = bool(
        record.get("is_coaching_or_drill")
        if record.get("is_coaching_or_drill") is not None
        else (has_coach_kw or has_drill_kw or "coaching" in tags_low or "drill" in tags_low)
    )

    # Determine mutually exclusive primary_format matching frontend categories:
    # 'Social' | 'King Court' | 'DUPR-Rated' | 'Drilling' | 'Coaching'
    existing_pf = record.get("primary_format")
    if existing_pf in {"Social", "King Court", "DUPR-Rated", "Drilling", "Coaching"}:
        primary_format = existing_pf
    elif has_coach_kw and not is_social and not has_drill_kw:
        primary_format = "Coaching"
    elif has_coach_kw and not is_social and "1-to-1" in title_low:
        primary_format = "Coaching"
    elif has_drill_kw and not is_social:
        primary_format = "Drilling"
    elif has_coach_kw and not is_social:
        primary_format = "Coaching"
    elif is_king:
        primary_format = "King Court"
    elif is_dupr:
        primary_format = "DUPR-Rated"
    elif is_coaching_or_drill and not is_social:
        primary_format = "Drilling" if has_drill_kw else "Coaching"
    else:
        primary_format = "Social"

    if primary_format in {"Coaching", "Drilling"}:
        is_coaching_or_drill = True

    is_singles = bool(
        record.get("is_singles")
        if record.get("is_singles") is not None
        else re.search(r"\bsingles\b", blob_low)
    )

    max_players = _to_int_nonneg(record.get("max_players"))
    if max_players == 0:
        max_players = None
    court_count = _to_int_nonneg(record.get("court_count"))
    if court_count == 0:
        court_count = None

    pax_per_court = _to_finite_float(record.get("pax_per_court"))
    pax_source = record.get("pax_per_court_source")

    # Parse court_count from text if missing
    if court_count is None:
        cm = re.search(r"\b(\d{1,2})\s*(?:courts?|cts?)\b", blob, re.IGNORECASE)
        if cm:
            c_val = int(cm.group(1))
            if 1 <= c_val <= 20:
                court_count = c_val

    # Parse explicit pax_per_court if missing
    if pax_per_court is None:
        # e.g. "6pax/court", "6/court", "7 per court", "8/ct", "4/5pax per court"
        pm = re.search(
            r"\b(\d{1,2})(?:\s*/\s*(\d{1,2}))?\s*(?:pax|players?|ppl)?\s*(?:/|per)\s*(?:court|ct)\b",
            blob,
            re.IGNORECASE,
        )
        if pm:
            p1 = float(pm.group(1))
            p2 = float(pm.group(2)) if pm.group(2) else None
            val = (p1 + p2) / 2.0 if p2 and p2 >= p1 else p1
            if 2.0 <= val <= 16.0:
                pax_per_court = round(val, 2)
                pax_source = "explicit"
        elif court_count and max_players and max_players >= court_count * 2:
            ratio = round(max_players / court_count, 2)
            if 2.0 <= ratio <= 16.0:
                pax_per_court = ratio
                pax_source = "notes_courts"
        elif max_players and 4 <= max_players <= 10 and (court_count == 1 or "1 court" in blob_low):
            pax_per_court = float(max_players)
            pax_source = "single_court_cap"

    duration_hours = _to_finite_float(record.get("duration_hours") or record.get("hours"))
    fee_myr = _to_finite_float(record.get("fee_myr"))
    rate_per_hour_myr = _to_finite_float(record.get("rate_per_hour_myr"))
    if rate_per_hour_myr is None and fee_myr is not None and duration_hours and duration_hours > 0:
        rate_per_hour_myr = round(fee_myr / duration_hours, 2)

    play_time_ratio = _to_finite_float(record.get("play_time_ratio"))
    effective_play_hours = _to_finite_float(record.get("effective_play_hours"))
    effective_rate = _to_finite_float(record.get("effective_rate_per_hour_myr"))

    if pax_per_court and pax_per_court > 0:
        on_court = 2.0 if is_singles else 4.0
        if play_time_ratio is None:
            play_time_ratio = round(min(1.0, on_court / pax_per_court), 4)
        if effective_play_hours is None and duration_hours and duration_hours > 0:
            effective_play_hours = round(duration_hours * play_time_ratio, 2)
        if effective_rate is None and fee_myr is not None and effective_play_hours and effective_play_hours > 0:
            effective_rate = round(fee_myr / effective_play_hours, 2)

    return {
        "primary_format": primary_format,
        "format_tags_list": tags,
        "is_dupr_rated": is_dupr,
        "is_king_court": is_king,
        "is_social": is_social,
        "is_coaching_or_drill": is_coaching_or_drill,
        "is_singles": is_singles,
        "max_players": max_players,
        "court_count": court_count,
        "pax_per_court": pax_per_court,
        "pax_per_court_source": pax_source,
        "play_time_ratio": play_time_ratio,
        "effective_play_hours": effective_play_hours,
        "effective_rate_per_hour_myr": effective_rate,
        "rate_per_hour_myr": rate_per_hour_myr,
    }


def resolve_venue_coords(
    lat: float | None,
    lng: float | None,
    sub_area: str,
    area_region: str,
) -> tuple[float | None, float | None, str]:
    """Use direct KL venue GPS if valid, otherwise fall back to sub-area centroid."""
    if _is_valid_kl_coord(lat, lng):
        return round(float(lat), 6), round(float(lng), 6), "venue_gps"
    if sub_area in SUB_AREA_CENTROIDS:
        clat, clng = SUB_AREA_CENTROIDS[sub_area]
        return clat, clng, "sub_area_centroid"
    fallback_key = "Kuala Lumpur" if area_region == "KL City" else "Selangor"
    if fallback_key in SUB_AREA_CENTROIDS:
        clat, clng = SUB_AREA_CENTROIDS[fallback_key]
        return clat, clng, "sub_area_centroid"
    return None, None, "none"


def seed_clubs_from_json(conn: sqlite3.Connection, seeds_path: Path) -> int:
    """Upsert club_urls from seed_urls.json into the clubs table."""
    seeds_path = Path(seeds_path)
    if not seeds_path.exists():
        return 0
    data = json.loads(seeds_path.read_text(encoding="utf-8"))
    club_urls = [u for u in data.get("club_urls", []) if isinstance(u, str)]
    now_iso = now_utc_iso()
    count = 0
    for cu in club_urls:
        slug = extract_club_slug(cu)
        if not slug:
            continue
        canonical_url = f"https://reclub.co/clubs/@{slug}"
        conn.execute(
            """
            INSERT INTO clubs (club_slug, club_url, is_active, discovered_at)
            VALUES (?, ?, 1, ?)
            ON CONFLICT(club_slug) DO UPDATE SET
                club_url = excluded.club_url
            """,
            (slug, canonical_url, now_iso),
        )
        count += 1
    conn.commit()
    return count


def get_active_club_urls(conn: sqlite3.Connection) -> list[str]:
    """Return active club URLs from the clubs registry."""
    rows = conn.execute(
        "SELECT club_url FROM clubs WHERE is_active = 1 ORDER BY club_slug"
    ).fetchall()
    return [r["club_url"] for r in rows]


def get_tracked_upcoming_meet_urls(
    conn: sqlite3.Connection,
    ref_date_iso: str,
) -> list[tuple[str, str]]:
    """Return (url, meet_code) for active upcoming meets to re-check through T+0."""
    rows = conn.execute(
        """
        SELECT url, meet_code
        FROM meets_current
        WHERE event_date >= ? AND is_ended = 0
        ORDER BY event_date, meet_code
        """,
        (ref_date_iso,),
    ).fetchall()
    return [(r["url"], r["meet_code"]) for r in rows]


def upsert_meet_and_snapshot(
    conn: sqlite3.Connection,
    record: dict[str, Any],
    snapshot_date: str,
    observed_at: str | None = None,
) -> None:
    """Upsert club, venue, meets_current, and daily meet_snapshots row for one record."""
    obs_ts = observed_at or record.get("fetched_at") or now_utc_iso()
    meet_code = str(record["meet_code"]).strip().upper()
    url = str(record.get("url") or f"https://reclub.co/m/{meet_code}").strip()

    club_url = str(record.get("club_url") or "").strip()
    club_slug = str(record.get("club_slug") or extract_club_slug(club_url) or "").strip() or None
    club_name = str(record.get("club_name") or "").strip() or None

    event_date = str(record.get("date_iso") or "").strip() or None
    if club_slug:
        conn.execute(
            """
            INSERT INTO clubs (club_slug, club_name, club_url, is_active, discovered_at, last_meet_seen)
            VALUES (?, ?, ?, 1, ?, ?)
            ON CONFLICT(club_slug) DO UPDATE SET
                club_name = COALESCE(NULLIF(excluded.club_name, ''), clubs.club_name),
                last_meet_seen = COALESCE(
                    MAX(COALESCE(clubs.last_meet_seen, ''), COALESCE(excluded.last_meet_seen, '')),
                    clubs.last_meet_seen
                )
            """,
            (
                club_slug,
                club_name,
                club_url or f"https://reclub.co/clubs/@{club_slug}",
                obs_ts,
                event_date,
            ),
        )

    venue_name = str(record.get("venue_name") or record.get("venue") or "").strip() or "Unspecified Venue"
    area_region = str(record.get("area_region") or "Selangor / Klang Valley").strip()
    sub_area = str(record.get("sub_area") or "Unspecified").strip()
    address = str(record.get("address") or "").strip() or None
    postcode = str(record.get("postcode") or "").strip() or None
    venue_key = make_venue_key(venue_name, sub_area)

    raw_lat = _to_finite_float(record.get("latitude"))
    raw_lng = _to_finite_float(record.get("longitude"))
    lat, lng, coord_source = resolve_venue_coords(raw_lat, raw_lng, sub_area, area_region)

    # Preserve real venue_gps over centroid fallbacks on conflict
    conn.execute(
        """
        INSERT INTO venues (
            venue_key, venue_name, address, postcode,
            latitude, longitude, coord_source,
            area_region, sub_area, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(venue_key) DO UPDATE SET
            venue_name = COALESCE(NULLIF(excluded.venue_name, ''), venues.venue_name),
            address = COALESCE(NULLIF(excluded.address, ''), venues.address),
            postcode = COALESCE(NULLIF(excluded.postcode, ''), venues.postcode),
            latitude = CASE
                WHEN excluded.coord_source = 'venue_gps' THEN excluded.latitude
                WHEN venues.coord_source = 'venue_gps' THEN venues.latitude
                ELSE COALESCE(excluded.latitude, venues.latitude)
            END,
            longitude = CASE
                WHEN excluded.coord_source = 'venue_gps' THEN excluded.longitude
                WHEN venues.coord_source = 'venue_gps' THEN venues.longitude
                ELSE COALESCE(excluded.longitude, venues.longitude)
            END,
            coord_source = CASE
                WHEN excluded.coord_source = 'venue_gps' THEN 'venue_gps'
                WHEN venues.coord_source = 'venue_gps' THEN 'venue_gps'
                ELSE excluded.coord_source
            END,
            area_region = excluded.area_region,
            sub_area = excluded.sub_area,
            updated_at = excluded.updated_at
        """,
        (venue_key, venue_name, address, postcode, lat, lng, coord_source, area_region, sub_area, obs_ts),
    )

    derived = derive_court_density_and_format(record)
    start_hour_24 = _to_finite_float(record.get("start_hour_24"))
    time_slot = compute_time_slot(start_hour_24)
    duration_hours = _to_finite_float(record.get("duration_hours") or record.get("hours"))
    fee_myr = _to_finite_float(record.get("fee_myr"))
    num_players = _to_int_nonneg(record.get("num_players"))
    max_players = derived["max_players"]
    is_cancelled = 1 if record.get("is_cancelled") else 0
    is_ended = 1 if record.get("is_ended") else 0
    is_weekend = None if record.get("is_weekend") is None else (1 if record.get("is_weekend") else 0)
    is_peak = None if record.get("is_peak") is None else (1 if record.get("is_peak") else 0)

    conn.execute(
        """
        INSERT INTO meets_current (
            meet_code, url, club_slug, club_name, venue_key, title,
            event_date, day_of_week, is_weekend, start_time_str, start_hour_24, time_slot, is_peak,
            duration_hours, fee_myr, initial_fee_myr, fee_raw, rate_per_hour_myr,
            max_players, num_players, court_count, pax_per_court, pax_per_court_source,
            is_singles, play_time_ratio, effective_play_hours, effective_rate_per_hour_myr,
            dupr_min, dupr_max, skill_raw, skill_bucket,
            primary_format, format_tags,
            is_dupr_rated, is_king_court, is_social, is_coaching_or_drill,
            is_cancelled, is_ended, source_type, first_seen_at, last_seen_at
        )
        VALUES (
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?
        )
        ON CONFLICT(meet_code) DO UPDATE SET
            url = excluded.url,
            club_slug = COALESCE(excluded.club_slug, meets_current.club_slug),
            club_name = COALESCE(NULLIF(excluded.club_name, ''), meets_current.club_name),
            venue_key = excluded.venue_key,
            title = excluded.title,
            event_date = COALESCE(excluded.event_date, meets_current.event_date),
            day_of_week = COALESCE(excluded.day_of_week, meets_current.day_of_week),
            is_weekend = COALESCE(excluded.is_weekend, meets_current.is_weekend),
            start_time_str = COALESCE(excluded.start_time_str, meets_current.start_time_str),
            start_hour_24 = COALESCE(excluded.start_hour_24, meets_current.start_hour_24),
            time_slot = excluded.time_slot,
            is_peak = COALESCE(excluded.is_peak, meets_current.is_peak),
            duration_hours = COALESCE(excluded.duration_hours, meets_current.duration_hours),
            fee_myr = COALESCE(excluded.fee_myr, meets_current.fee_myr),
            initial_fee_myr = COALESCE(meets_current.initial_fee_myr, excluded.initial_fee_myr),
            fee_raw = COALESCE(excluded.fee_raw, meets_current.fee_raw),
            rate_per_hour_myr = COALESCE(excluded.rate_per_hour_myr, meets_current.rate_per_hour_myr),
            max_players = COALESCE(excluded.max_players, meets_current.max_players),
            num_players = COALESCE(excluded.num_players, meets_current.num_players),
            court_count = COALESCE(excluded.court_count, meets_current.court_count),
            pax_per_court = COALESCE(excluded.pax_per_court, meets_current.pax_per_court),
            pax_per_court_source = COALESCE(excluded.pax_per_court_source, meets_current.pax_per_court_source),
            is_singles = excluded.is_singles,
            play_time_ratio = COALESCE(excluded.play_time_ratio, meets_current.play_time_ratio),
            effective_play_hours = COALESCE(excluded.effective_play_hours, meets_current.effective_play_hours),
            effective_rate_per_hour_myr = COALESCE(
                excluded.effective_rate_per_hour_myr, meets_current.effective_rate_per_hour_myr
            ),
            dupr_min = COALESCE(excluded.dupr_min, meets_current.dupr_min),
            dupr_max = COALESCE(excluded.dupr_max, meets_current.dupr_max),
            skill_raw = COALESCE(excluded.skill_raw, meets_current.skill_raw),
            skill_bucket = COALESCE(excluded.skill_bucket, meets_current.skill_bucket),
            primary_format = excluded.primary_format,
            format_tags = excluded.format_tags,
            is_dupr_rated = excluded.is_dupr_rated,
            is_king_court = excluded.is_king_court,
            is_social = excluded.is_social,
            is_coaching_or_drill = excluded.is_coaching_or_drill,
            is_cancelled = excluded.is_cancelled,
            is_ended = excluded.is_ended,
            source_type = COALESCE(excluded.source_type, meets_current.source_type),
            last_seen_at = excluded.last_seen_at
        """,
        (
            meet_code,
            url,
            club_slug,
            club_name,
            venue_key,
            str(record.get("title") or meet_code),
            event_date,
            record.get("day_of_week"),
            is_weekend,
            record.get("start_time_str"),
            start_hour_24,
            time_slot,
            is_peak,
            duration_hours,
            fee_myr,
            fee_myr,  # initial_fee_myr on first insert
            record.get("fee_raw"),
            derived["rate_per_hour_myr"],
            max_players,
            num_players,
            derived["court_count"],
            derived["pax_per_court"],
            derived["pax_per_court_source"],
            1 if derived["is_singles"] else 0,
            derived["play_time_ratio"],
            derived["effective_play_hours"],
            derived["effective_rate_per_hour_myr"],
            _to_finite_float(record.get("dupr_min")),
            _to_finite_float(record.get("dupr_max")),
            record.get("skill_raw"),
            record.get("skill_bucket"),
            derived["primary_format"],
            json.dumps(derived["format_tags_list"], ensure_ascii=False),
            1 if derived["is_dupr_rated"] else 0,
            1 if derived["is_king_court"] else 0,
            1 if derived["is_social"] else 0,
            1 if derived["is_coaching_or_drill"] else 0,
            is_cancelled,
            is_ended,
            record.get("source_type"),
            obs_ts,
            obs_ts,
        ),
    )

    lead_days: int | None = None
    if event_date:
        try:
            lead_days = (date.fromisoformat(event_date) - date.fromisoformat(snapshot_date)).days
        except ValueError:
            lead_days = None

    fill_rate: float | None = None
    if num_players is not None and max_players and max_players > 0:
        fill_rate = round(num_players / max_players, 4)

    conn.execute(
        """
        INSERT INTO meet_snapshots (
            meet_code, snapshot_date, observed_at, event_date_at_obs, lead_days,
            fee_myr, rate_per_hour_myr, effective_rate_per_hour_myr,
            num_players, max_players, fill_rate, is_cancelled, is_ended
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(meet_code, snapshot_date) DO UPDATE SET
            observed_at = excluded.observed_at,
            event_date_at_obs = excluded.event_date_at_obs,
            lead_days = excluded.lead_days,
            fee_myr = COALESCE(excluded.fee_myr, meet_snapshots.fee_myr),
            rate_per_hour_myr = COALESCE(excluded.rate_per_hour_myr, meet_snapshots.rate_per_hour_myr),
            effective_rate_per_hour_myr = COALESCE(
                excluded.effective_rate_per_hour_myr, meet_snapshots.effective_rate_per_hour_myr
            ),
            num_players = COALESCE(excluded.num_players, meet_snapshots.num_players),
            max_players = COALESCE(excluded.max_players, meet_snapshots.max_players),
            fill_rate = COALESCE(excluded.fill_rate, meet_snapshots.fill_rate),
            is_cancelled = excluded.is_cancelled,
            is_ended = excluded.is_ended
        """,
        (
            meet_code,
            snapshot_date,
            obs_ts,
            event_date,
            lead_days,
            fee_myr,
            derived["rate_per_hour_myr"],
            derived["effective_rate_per_hour_myr"],
            num_players,
            max_players,
            fill_rate,
            is_cancelled,
            is_ended,
        ),
    )


def start_run(conn: sqlite3.Connection, run_type: str, snapshot_date: str) -> int:
    cur = conn.execute(
        """
        INSERT INTO scrape_runs (started_at, run_type, snapshot_date, status)
        VALUES (?, ?, ?, 'running')
        """,
        (now_utc_iso(), run_type, snapshot_date),
    )
    conn.commit()
    return int(cur.lastrowid)


def finish_run(
    conn: sqlite3.Connection,
    run_id: int,
    *,
    clubs_scanned: int = 0,
    meets_fetched: int = 0,
    meets_upserted: int = 0,
    snapshots_written: int = 0,
    fetch_errors: int = 0,
    status: str = "ok",
    notes: str | None = None,
) -> None:
    conn.execute(
        """
        UPDATE scrape_runs SET
            finished_at = ?,
            clubs_scanned = ?,
            meets_fetched = ?,
            meets_upserted = ?,
            snapshots_written = ?,
            fetch_errors = ?,
            status = ?,
            notes = ?
        WHERE run_id = ?
        """,
        (
            now_utc_iso(),
            clubs_scanned,
            meets_fetched,
            meets_upserted,
            snapshots_written,
            fetch_errors,
            status,
            notes,
            run_id,
        ),
    )
    conn.commit()


def backfill_from_raw_json(
    db_path: Path,
    raw_json_path: Path,
    seeds_path: Path | None,
    snapshot_date: str,
) -> dict[str, int]:
    """Backfill SQLite database from an existing kl_meets_raw.json snapshot."""
    # Import lazily to avoid circular import at module load time
    from collect_reclub_kl import classify_geography

    raw_records = json.loads(Path(raw_json_path).read_text(encoding="utf-8"))
    conn = init_db(db_path)
    try:
        clubs_seeded = seed_clubs_from_json(conn, seeds_path) if seeds_path else 0
        run_id = start_run(conn, "backfill", snapshot_date)
        upserted = 0
        for rec in raw_records:
            rec_copy = dict(rec)
            # Re-run improved geography classification on backfill to fix historical mis-tags
            is_kl, area_region, sub_area, postcode, _ = classify_geography(
                str(rec_copy.get("venue_name") or ""),
                str(rec_copy.get("address") or ""),
                str(rec_copy.get("club_name") or ""),
                str(rec_copy.get("title") or ""),
            )
            if is_kl and area_region and sub_area:
                rec_copy["area_region"] = area_region
                rec_copy["sub_area"] = sub_area
                if postcode and not rec_copy.get("postcode"):
                    rec_copy["postcode"] = postcode

            upsert_meet_and_snapshot(
                conn,
                rec_copy,
                snapshot_date=snapshot_date,
                observed_at=rec_copy.get("fetched_at") or f"{snapshot_date}T04:00:00+00:00",
            )
            upserted += 1
        conn.commit()
        finish_run(
            conn,
            run_id,
            clubs_scanned=clubs_seeded,
            meets_fetched=len(raw_records),
            meets_upserted=upserted,
            snapshots_written=upserted,
            fetch_errors=0,
            status="ok",
            notes=f"Backfilled from {Path(raw_json_path).name}",
        )
        return {
            "clubs_seeded": clubs_seeded,
            "meets_upserted": upserted,
        }
    finally:
        conn.close()


def main(argv: list[str] | None = None) -> int:
    configure_console_utf8()
    p = argparse.ArgumentParser(description="Initialize or backfill KL Reclub SQLite database.")
    p.add_argument("--db", default="reclub_kl_intel/data/reclub_kl.db", help="Path to SQLite DB")
    p.add_argument("--seeds", default=None, help="Optional path to seed_urls.json")
    p.add_argument("--backfill", default=None, help="Optional path to kl_meets_raw.json to import")
    p.add_argument(
        "--snapshot-date",
        default=today_myt_iso(),
        help="Snapshot date YYYY-MM-DD in MYT (default: today MYT)",
    )
    args = p.parse_args(argv)

    db_path = Path(args.db)
    seeds_path = Path(args.seeds) if args.seeds else None

    if args.backfill:
        res = backfill_from_raw_json(db_path, Path(args.backfill), seeds_path, args.snapshot_date)
        print(
            f"Backfill complete -> DB: {db_path} | clubs_seeded={res['clubs_seeded']} "
            f"| meets_upserted={res['meets_upserted']} | snapshot_date={args.snapshot_date}"
        )
    else:
        conn = init_db(db_path)
        try:
            seeded = seed_clubs_from_json(conn, seeds_path) if seeds_path else 0
            print(f"Initialized SQLite DB: {db_path} (clubs_seeded={seeded})")
        finally:
            conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
