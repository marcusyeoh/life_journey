#!/usr/bin/env python3
"""Fast zero-dependency CLI checker for the Greater KL Pickleball SQLite database."""

from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import date, timedelta
import math
from pathlib import Path
import sqlite3
import sys

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from db_store import configure_console_utf8, today_myt_iso  # noqa: E402


def _median(vals: list[float]) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    m = n // 2
    return s[m] if n % 2 else (s[m - 1] + s[m]) / 2.0


def _fmt_rm(v: float | None) -> str:
    return f"RM {v:5.2f}" if v is not None and math.isfinite(v) else "   —   "


def _resolve_ref_date(conn: sqlite3.Connection, ref_date_arg: str | None) -> date:
    if ref_date_arg and ref_date_arg.lower() == "auto":
        row = conn.execute("SELECT MAX(snapshot_date) AS mx FROM meet_snapshots").fetchone()
        if row and row["mx"]:
            return date.fromisoformat(row["mx"])
        return date.fromisoformat(today_myt_iso())
    if ref_date_arg:
        return date.fromisoformat(ref_date_arg)
    return date.fromisoformat(today_myt_iso())


def print_summary(
    conn: sqlite3.Connection,
    ref_date: date,
    days: int,
    include_coaching: bool,
    max_rate: float | None,
) -> None:
    end_date = ref_date + timedelta(days=days - 1)
    where = [
        "m.event_date BETWEEN ? AND ?",
        "m.is_cancelled = 0",
        "m.is_ended = 0",
    ]
    params: list[object] = [ref_date.isoformat(), end_date.isoformat()]
    if not include_coaching:
        where.append("m.is_coaching_or_drill = 0")
    if max_rate is not None:
        where.append("m.rate_per_hour_myr IS NOT NULL AND m.rate_per_hour_myr <= ?")
        params.append(max_rate)

    rows = conn.execute(
        f"""
        SELECT m.*, v.venue_name, v.area_region, v.sub_area
        FROM meets_current m
        JOIN venues v ON v.venue_key = m.venue_key
        WHERE {' AND '.join(where)}
        ORDER BY m.event_date, m.start_hour_24
        """,
        params,
    ).fetchall()

    fees = [float(r["fee_myr"]) for r in rows if r["fee_myr"] is not None]
    rates = [float(r["rate_per_hour_myr"]) for r in rows if r["rate_per_hour_myr"] is not None]
    play_rates = [
        float(r["effective_rate_per_hour_myr"])
        for r in rows
        if r["effective_rate_per_hour_myr"] is not None
    ]
    kl_cnt = sum(1 for r in rows if r["area_region"] == "KL City")
    sel_cnt = sum(1 for r in rows if r["area_region"] != "KL City")

    print(f"=== Greater KL Pickleball Bird's-Eye ({ref_date.isoformat()} .. {end_date.isoformat()}, T+0..T+{days-1}) ===")
    print(
        f"Active games: {len(rows)} (KL City: {kl_cnt}, Selangor: {sel_cnt}) | "
        f"Median Fee: {_fmt_rm(_median(fees)).strip()} | "
        f"Median RM/hr: {_fmt_rm(_median(rates)).strip()} | "
        f"Median Play-hr: {_fmt_rm(_median(play_rates)).strip()}"
    )
    print()

    by_area: dict[str, list[sqlite3.Row]] = defaultdict(list)
    for r in rows:
        by_area[r["sub_area"]].append(r)

    top_areas = sorted(by_area.items(), key=lambda kv: (-len(kv[1]), kv[0]))[:15]
    print(f"{'Sub-Area':<24} {'Region':<10} {'Games':>5} {'Med Fee':>9} {'Med RM/hr':>10} {'Med Play/hr':>12}")
    print("-" * 76)
    for area, grp in top_areas:
        reg = "KL City" if grp[0]["area_region"] == "KL City" else "Selangor"
        af = [float(x["fee_myr"]) for x in grp if x["fee_myr"] is not None]
        ar = [float(x["rate_per_hour_myr"]) for x in grp if x["rate_per_hour_myr"] is not None]
        ap = [float(x["effective_rate_per_hour_myr"]) for x in grp if x["effective_rate_per_hour_myr"] is not None]
        print(
            f"{area[:23]:<24} {reg:<10} {len(grp):>5} "
            f"{_fmt_rm(_median(af)):>9} {_fmt_rm(_median(ar)):>10} {_fmt_rm(_median(ap)):>12}"
        )


def print_area_matches(
    conn: sqlite3.Connection,
    area_query: str,
    ref_date: date,
    days: int,
    include_coaching: bool,
    max_rate: float | None,
) -> None:
    end_date = ref_date + timedelta(days=days - 1)
    like = f"%{area_query.strip().lower()}%"
    where = [
        "m.event_date BETWEEN ? AND ?",
        "m.is_cancelled = 0",
        "m.is_ended = 0",
        "(LOWER(v.sub_area) LIKE ? OR LOWER(v.venue_name) LIKE ? OR LOWER(v.address) LIKE ?)",
    ]
    params: list[object] = [ref_date.isoformat(), end_date.isoformat(), like, like, like]
    if not include_coaching:
        where.append("m.is_coaching_or_drill = 0")
    if max_rate is not None:
        where.append("m.rate_per_hour_myr IS NOT NULL AND m.rate_per_hour_myr <= ?")
        params.append(max_rate)

    rows = conn.execute(
        f"""
        SELECT m.*, v.venue_name, v.sub_area
        FROM meets_current m
        JOIN venues v ON v.venue_key = m.venue_key
        WHERE {' AND '.join(where)}
        ORDER BY m.event_date, COALESCE(m.rate_per_hour_myr, 999), m.start_hour_24
        """,
        params,
    ).fetchall()

    print(f"=== Matches for '{area_query}' ({ref_date.isoformat()} .. {end_date.isoformat()}): {len(rows)} games ===")
    print(f"{'Date':<10} {'Time':<8} {'RM/hr':>8} {'Fee':>8} {'Hrs':>4} {'Sub-Area':<18} {'Venue / Title'}")
    print("-" * 100)
    for r in rows[:60]:
        hrs = f"{r['duration_hours']:.1f}" if r["duration_hours"] is not None else " — "
        print(
            f"{r['event_date']:<10} {(r['start_time_str'] or ''):<8} "
            f"{_fmt_rm(r['rate_per_hour_myr']):>8} {_fmt_rm(r['fee_myr']):>8} {hrs:>4} "
            f"{r['sub_area'][:17]:<18} {r['venue_name']} | {r['title'][:45]} ({r['meet_code']})"
        )


def print_horizon(conn: sqlite3.Connection) -> None:
    rows = conn.execute(
        """
        SELECT snapshot_date, lead_days, total_meets, active_meets, cancelled_meets,
               avg_fee, avg_rate_hr, avg_fill_rate
        FROM v_horizon_summary
        WHERE lead_days BETWEEN 0 AND 7
        ORDER BY snapshot_date DESC, lead_days ASC
        LIMIT 40
        """
    ).fetchall()
    print("=== Rolling Horizon Snapshots (T+0 .. T+7) ===")
    print(f"{'Snap Date':<11} {'Lead':>5} {'Total':>6} {'Active':>7} {'Cancel':>7} {'Avg Fee':>9} {'Avg RM/hr':>10} {'Fill %':>8}")
    print("-" * 70)
    for r in rows:
        fill = f"{r['avg_fill_rate'] * 100:5.1f}%" if r["avg_fill_rate"] is not None else "   —  "
        print(
            f"{r['snapshot_date']:<11} T+{r['lead_days']:<3} {r['total_meets']:>6} "
            f"{r['active_meets']:>7} {r['cancelled_meets']:>7} "
            f"{_fmt_rm(r['avg_fee']):>9} {_fmt_rm(r['avg_rate_hr']):>10} {fill:>8}"
        )


def print_runs(conn: sqlite3.Connection) -> None:
    rows = conn.execute(
        """
        SELECT run_id, started_at, run_type, snapshot_date, clubs_scanned,
               meets_fetched, meets_upserted, fetch_errors, status
        FROM scrape_runs
        ORDER BY run_id DESC
        LIMIT 15
        """
    ).fetchall()
    print("=== Recent Scrape Runs ===")
    print(f"{'ID':>4} {'Type':<17} {'Snap Date':<11} {'Clubs':>6} {'Fetched':>8} {'Saved':>7} {'Errs':>5} {'Status':<8} {'Started (UTC)'}")
    print("-" * 92)
    for r in rows:
        print(
            f"{r['run_id']:>4} {r['run_type']:<17} {(r['snapshot_date'] or ''):<11} "
            f"{(r['clubs_scanned'] or 0):>6} {(r['meets_fetched'] or 0):>8} "
            f"{(r['meets_upserted'] or 0):>7} {(r['fetch_errors'] or 0):>5} "
            f"{r['status']:<8} {r['started_at']}"
        )


def main(argv: list[str] | None = None) -> int:
    configure_console_utf8()
    p = argparse.ArgumentParser(description="Query the KL Pickleball SQLite database.")
    p.add_argument("--db", default="reclub_kl_intel/data/reclub_kl.db", help="Path to SQLite DB")
    p.add_argument("--ref-date", default="auto", help="T+0 date YYYY-MM-DD or 'auto' (default: auto)")
    p.add_argument("--days", type=int, default=4, help="Window days starting at T+0 (default: 4)")
    p.add_argument("--max-rate", type=float, default=None, help="Filter max RM/hr")
    p.add_argument("--include-coaching", action="store_true", help="Include coaching/drilling sessions")
    p.add_argument("--summary", action="store_true", help="Print bird's-eye KPI & top sub-areas")
    p.add_argument("--area", default=None, help="Filter games by sub-area or venue substring")
    p.add_argument("--horizon", action="store_true", help="Print T+0..T+7 snapshot horizon stats")
    p.add_argument("--runs", action="store_true", help="Print recent scrape_runs audit log")
    args = p.parse_args(argv)

    db_path = Path(args.db)
    if not db_path.exists():
        print(f"Database not found: {db_path}", file=sys.stderr)
        return 1

    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    try:
        ref_date = _resolve_ref_date(conn, args.ref_date)
        did_any = False
        if args.summary or not (args.area or args.horizon or args.runs):
            print_summary(conn, ref_date, args.days, args.include_coaching, args.max_rate)
            did_any = True
        if args.area:
            if did_any:
                print()
            print_area_matches(conn, args.area, ref_date, args.days, args.include_coaching, args.max_rate)
            did_any = True
        if args.horizon:
            if did_any:
                print()
            print_horizon(conn)
            did_any = True
        if args.runs:
            if did_any:
                print()
            print_runs(conn)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
