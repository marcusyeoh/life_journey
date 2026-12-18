#!/usr/bin/env python3
"""Export rolling T+0..T+3 market intelligence JSON & map HTML from SQLite.

Produces `market_insights_data.json` atomically (tmp -> validate -> os.replace)
with full backward compatibility for https://lifejourneypickleball.com/market_insights
plus enriched `geo_venues`, `area_time_heatmap`, `horizon_stats`, and `daily_history`.
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from db_store import MYT, configure_console_utf8, today_myt_iso  # noqa: E402

HEATMAP_COLUMNS = [
    "Weekday Morning",
    "Weekday Afternoon",
    "Weekday Evening",
    "Weekend Morning",
    "Weekend Afternoon",
    "Weekend Evening",
]


def _percentile(sorted_vals: list[float], q: float) -> float | None:
    n = len(sorted_vals)
    if n == 0:
        return None
    if n == 1:
        return sorted_vals[0]
    pos = q * (n - 1)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return sorted_vals[lo]
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def _num_stats(total_count: int, raw_values: list[float | None]) -> dict[str, Any]:
    vals = sorted(float(v) for v in raw_values if v is not None and math.isfinite(float(v)))
    pc = len(vals)
    if pc == 0:
        return {
            "count": total_count,
            "priced_count": 0,
            "mean": None,
            "median": None,
            "p25": None,
            "p75": None,
            "min": None,
            "max": None,
        }
    return {
        "count": total_count,
        "priced_count": pc,
        "mean": round(sum(vals) / pc, 2),
        "median": round(_percentile(vals, 0.50), 2),  # type: ignore[arg-type]
        "p25": round(_percentile(vals, 0.25), 2),  # type: ignore[arg-type]
        "p75": round(_percentile(vals, 0.75), 2),  # type: ignore[arg-type]
        "min": round(vals[0], 2),
        "max": round(vals[-1], 2),
    }


def _compute_bundle(records: list[dict[str, Any]]) -> dict[str, Any]:
    non_coach = [r for r in records if not r["is_coaching_or_drill"]]
    kl = [r for r in records if r["region"] == "KL City"]
    sel = [r for r in records if r["region"] == "Selangor / Klang Valley"]
    kl_nc = [r for r in non_coach if r["region"] == "KL City"]
    sel_nc = [r for r in non_coach if r["region"] == "Selangor / Klang Valley"]

    peak_cnt = sum(1 for r in non_coach if r["peak_window"] == "Peak")
    dupr_tagged_cnt = sum(
        1 for r in non_coach if r["skill_bucket"] != "Open / All Levels / Unspecified"
    )
    play_hr_vals = [r["effective_rate_per_hour_myr"] for r in non_coach if r["effective_rate_per_hour_myr"] is not None]

    return {
        "total_count": len(records),
        "non_coaching_count": len(non_coach),
        "region_counts": {
            "KL City": len(kl),
            "Selangor / Klang Valley": len(sel),
        },
        "non_coaching_region_counts": {
            "KL City": len(kl_nc),
            "Selangor / Klang Valley": len(sel_nc),
        },
        "overall": {
            "fee_myr": _num_stats(len(records), [r["fee_myr"] for r in records]),
            "rate_per_hour_myr": _num_stats(len(records), [r["rate_per_hour_myr"] for r in records]),
            "effective_rate_per_hour_myr": _num_stats(
                len(records), [r["effective_rate_per_hour_myr"] for r in records]
            ),
            "duration_hours": _num_stats(len(records), [r["hours"] for r in records]),
        },
        "non_coaching": {
            "fee_myr": _num_stats(len(non_coach), [r["fee_myr"] for r in non_coach]),
            "rate_per_hour_myr": _num_stats(len(non_coach), [r["rate_per_hour_myr"] for r in non_coach]),
            "effective_rate_per_hour_myr": _num_stats(
                len(non_coach), [r["effective_rate_per_hour_myr"] for r in non_coach]
            ),
            "duration_hours": _num_stats(len(non_coach), [r["hours"] for r in non_coach]),
            "peak_share_pct": round((peak_cnt / len(non_coach)) * 100.0, 1) if non_coach else 0.0,
            "skill_tagged_share_pct": round((dupr_tagged_cnt / len(non_coach)) * 100.0, 1) if non_coach else 0.0,
            "play_hr_coverage_count": len(play_hr_vals),
            "play_hr_coverage_pct": round((len(play_hr_vals) / len(non_coach)) * 100.0, 1) if non_coach else 0.0,
            "by_region": {
                "KL City": {
                    "fee_myr": _num_stats(len(kl_nc), [r["fee_myr"] for r in kl_nc]),
                    "rate_per_hour_myr": _num_stats(len(kl_nc), [r["rate_per_hour_myr"] for r in kl_nc]),
                },
                "Selangor / Klang Valley": {
                    "fee_myr": _num_stats(len(sel_nc), [r["fee_myr"] for r in sel_nc]),
                    "rate_per_hour_myr": _num_stats(len(sel_nc), [r["rate_per_hour_myr"] for r in sel_nc]),
                },
            },
        },
    }


def _resolve_ref_date(conn: sqlite3.Connection, ref_date_arg: str | None) -> date:
    if ref_date_arg and ref_date_arg.lower() == "auto":
        row = conn.execute("SELECT MAX(snapshot_date) AS mx FROM meet_snapshots").fetchone()
        if row and row["mx"]:
            return date.fromisoformat(row["mx"])
        return date.fromisoformat(today_myt_iso())
    if ref_date_arg:
        return date.fromisoformat(ref_date_arg)
    return date.fromisoformat(today_myt_iso())


def _slot_label(day_type: str, time_slot: str) -> str | None:
    if day_type not in {"Weekday", "Weekend"}:
        return None
    if time_slot == "Morning (<12pm)":
        return f"{day_type} Morning"
    if time_slot == "Afternoon (12–6pm)":
        return f"{day_type} Afternoon"
    if time_slot == "Evening (6pm+)":
        return f"{day_type} Evening"
    return None


def build_export_payload(db_path: Path, ref_date_arg: str | None = None) -> dict[str, Any]:
    """Query SQLite and assemble the full market_insights_data.json payload."""
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    try:
        ref_date = _resolve_ref_date(conn, ref_date_arg)
        ref_iso = ref_date.isoformat()
        end_date = ref_date + timedelta(days=3)
        end_iso = end_date.isoformat()

        rows = conn.execute(
            """
            SELECT
                m.*,
                v.venue_name,
                v.address,
                v.postcode,
                v.latitude,
                v.longitude,
                v.coord_source,
                v.area_region,
                v.sub_area
            FROM meets_current m
            JOIN venues v ON v.venue_key = m.venue_key
            WHERE m.is_cancelled = 0
            ORDER BY COALESCE(m.event_date, '9999-99-99'), COALESCE(m.start_hour_24, 99), m.meet_code
            """
        ).fetchall()

        meets: list[dict[str, Any]] = []
        venue_all_counts: Counter[str] = Counter()

        for r in rows:
            ev_date = r["event_date"]
            is_ended = bool(r["is_ended"])
            lead_days: int | None = None
            if ev_date:
                try:
                    ev_dt = date.fromisoformat(ev_date)
                    lead_days = (ev_dt - ref_date).days
                    if ev_dt < ref_date:
                        is_ended = True
                except ValueError:
                    pass

            if not ev_date:
                window_bucket = "undated"
            elif ref_iso <= ev_date <= end_iso and not is_ended:
                window_bucket = "target_4day"
            elif is_ended or ev_date < ref_iso:
                window_bucket = "benchmark_recent"
            else:
                window_bucket = "benchmark_upcoming"

            if window_bucket == "target_4day":
                venue_all_counts[r["venue_key"]] += 1

            try:
                fmt_tags = json.loads(r["format_tags"]) if r["format_tags"] else []
            except json.JSONDecodeError:
                fmt_tags = []

            day_type = "Unknown"
            if r["is_weekend"] is not None:
                day_type = "Weekend" if r["is_weekend"] else "Weekday"

            raw_skill = (r["skill_raw"] or "").strip()
            dupr_label = "" if (not raw_skill or raw_skill == "Open / All Levels / Unspecified") else raw_skill

            if r["is_peak"] == 1:
                peak_window = "Peak"
            elif r["is_peak"] == 0:
                peak_window = "Off-Peak"
            else:
                peak_window = "Unknown"

            num_p = r["num_players"]
            max_p = r["max_players"]
            fill_rate = round(num_p / max_p, 4) if (num_p is not None and max_p and max_p > 0) else None
            fee = r["fee_myr"]
            init_fee = r["initial_fee_myr"]
            price_delta = round(fee - init_fee, 2) if (fee is not None and init_fee is not None) else None

            meets.append({
                "code": r["meet_code"],
                "title": r["title"],
                "club": r["club_name"] or "",
                "date": ev_date,
                "day_type": day_type,
                "time": r["start_time_str"] or "",
                "start_hour_24": r["start_hour_24"],
                "peak_window": peak_window,
                "hours": r["duration_hours"],
                "is_ended": is_ended,
                "window_bucket": window_bucket,
                "region": r["area_region"],
                "sub_area": r["sub_area"],
                "venue": r["venue_name"],
                "fee_myr": fee,
                "rate_per_hour_myr": r["rate_per_hour_myr"],
                "dupr": dupr_label,
                "skill_bucket": r["skill_bucket"] or "Open / All Levels / Unspecified",
                "primary_format": r["primary_format"] or "Social",
                "format_tags": fmt_tags,
                "is_coaching_or_drill": bool(r["is_coaching_or_drill"]),
                "max_players": max_p,
                "court_count": r["court_count"],
                "pax_per_court": r["pax_per_court"],
                "pax_per_court_source": r["pax_per_court_source"],
                "is_singles": bool(r["is_singles"]),
                "play_time_ratio": r["play_time_ratio"],
                "effective_play_hours": r["effective_play_hours"],
                "effective_rate_per_hour_myr": r["effective_rate_per_hour_myr"],
                # Additive rolling-DB / geo / fill fields
                "venue_key": r["venue_key"],
                "time_slot": r["time_slot"] or "Unknown",
                "latitude": r["latitude"],
                "longitude": r["longitude"],
                "coord_source": r["coord_source"],
                "num_players": num_p,
                "fill_rate": fill_rate,
                "lead_days": lead_days,
                "initial_fee_myr": init_fee,
                "price_delta_myr": price_delta,
            })

        target_4day = [m for m in meets if m["window_bucket"] == "target_4day"]
        benchmark = [m for m in meets if m["window_bucket"] in {"benchmark_upcoming", "benchmark_recent"}]

        # Geo venues (non-coaching target_4day)
        venue_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for m in target_4day:
            if not m["is_coaching_or_drill"]:
                venue_groups[m["venue_key"]].append(m)

        geo_venues: list[dict[str, Any]] = []
        for vkey, items in venue_groups.items():
            first = items[0]
            if first["latitude"] is None or first["longitude"] is None:
                continue
            rates = sorted(x["rate_per_hour_myr"] for x in items if x["rate_per_hour_myr"] is not None)
            fees = sorted(x["fee_myr"] for x in items if x["fee_myr"] is not None)
            play_rates = sorted(
                x["effective_rate_per_hour_myr"] for x in items if x["effective_rate_per_hour_myr"] is not None
            )
            fills = [x["fill_rate"] for x in items if x["fill_rate"] is not None]
            peak_cnt = sum(1 for x in items if x["peak_window"] == "Peak")
            sample_meets = [
                {
                    "code": x["code"],
                    "title": x["title"],
                    "date": x["date"],
                    "time": x["time"],
                    "fee_myr": x["fee_myr"],
                    "rate_per_hour_myr": x["rate_per_hour_myr"],
                    "skill_bucket": x["skill_bucket"],
                    "url": f"https://reclub.co/m/{x['code']}",
                }
                for x in items[:5]
            ]
            geo_venues.append({
                "venue_key": vkey,
                "venue_name": first["venue"],
                "region": first["region"],
                "sub_area": first["sub_area"],
                "latitude": first["latitude"],
                "longitude": first["longitude"],
                "coord_source": first["coord_source"],
                "meet_count": len(items),
                "all_meets_count": venue_all_counts[vkey],
                "priced_count": len(rates),
                "median_fee_myr": round(_percentile(fees, 0.50), 2) if fees else None,
                "median_rm_hr": round(_percentile(rates, 0.50), 2) if rates else None,
                "median_play_rm_hr": round(_percentile(play_rates, 0.50), 2) if play_rates else None,
                "min_rm_hr": round(rates[0], 2) if rates else None,
                "max_rm_hr": round(rates[-1], 2) if rates else None,
                "avg_fill_rate": round(sum(fills) / len(fills), 4) if fills else None,
                "peak_share_pct": round((peak_cnt / len(items)) * 100.0, 1) if items else 0.0,
                "sample_meets": sample_meets,
            })
        geo_venues.sort(key=lambda x: (-x["meet_count"], x["venue_name"]))

        # Sub-area x Time-of-Day Heatmap (non-coaching target_4day)
        area_items: dict[str, list[dict[str, Any]]] = defaultdict(list)
        area_region_map: dict[str, Counter[str]] = defaultdict(Counter)
        for m in target_4day:
            if m["is_coaching_or_drill"]:
                continue
            area_items[m["sub_area"]].append(m)
            area_region_map[m["sub_area"]][m["region"]] += 1

        top_areas = sorted(area_items.keys(), key=lambda a: (-len(area_items[a]), a))[:18]
        heatmap_rows: list[dict[str, Any]] = []
        for area in top_areas:
            aitems = area_items[area]
            all_rates = sorted(x["rate_per_hour_myr"] for x in aitems if x["rate_per_hour_myr"] is not None)
            cells: dict[str, dict[str, Any]] = {}
            by_col: dict[str, list[dict[str, Any]]] = defaultdict(list)
            for x in aitems:
                lbl = _slot_label(x["day_type"], x["time_slot"])
                if lbl:
                    by_col[lbl].append(x)
            for col in HEATMAP_COLUMNS:
                citems = by_col.get(col, [])
                crates = sorted(x["rate_per_hour_myr"] for x in citems if x["rate_per_hour_myr"] is not None)
                cfees = sorted(x["fee_myr"] for x in citems if x["fee_myr"] is not None)
                cells[col] = {
                    "count": len(citems),
                    "median_rm_hr": round(_percentile(crates, 0.50), 2) if crates else None,
                    "p25_rm_hr": round(_percentile(crates, 0.25), 2) if crates else None,
                    "p75_rm_hr": round(_percentile(crates, 0.75), 2) if crates else None,
                    "median_fee_myr": round(_percentile(cfees, 0.50), 2) if cfees else None,
                }
            dom_region = area_region_map[area].most_common(1)[0][0]
            heatmap_rows.append({
                "sub_area": area,
                "region": dom_region,
                "total_count": len(aitems),
                "median_rm_hr": round(_percentile(all_rates, 0.50), 2) if all_rates else None,
                "cells": cells,
            })

        # Horizon stats from meet_snapshots (lead_days 0..7)
        snap_rows = conn.execute(
            """
            SELECT lead_days, fee_myr, rate_per_hour_myr, fill_rate, is_cancelled
            FROM meet_snapshots
            WHERE lead_days BETWEEN 0 AND 7
            """
        ).fetchall()
        by_lead: dict[int, list[sqlite3.Row]] = defaultdict(list)
        for sr in snap_rows:
            by_lead[int(sr["lead_days"])].append(sr)
        horizon_stats: list[dict[str, Any]] = []
        for ld in sorted(by_lead.keys()):
            grp = by_lead[ld]
            active_grp = [g for g in grp if not g["is_cancelled"]]
            fees = sorted(float(g["fee_myr"]) for g in active_grp if g["fee_myr"] is not None)
            rates = sorted(float(g["rate_per_hour_myr"]) for g in active_grp if g["rate_per_hour_myr"] is not None)
            fills = [float(g["fill_rate"]) for g in active_grp if g["fill_rate"] is not None]
            horizon_stats.append({
                "lead_days": ld,
                "label": f"T+{ld}",
                "snapshots_count": len(grp),
                "active_count": len(active_grp),
                "cancelled_count": sum(1 for g in grp if g["is_cancelled"]),
                "median_fee_myr": round(_percentile(fees, 0.50), 2) if fees else None,
                "median_rm_hr": round(_percentile(rates, 0.50), 2) if rates else None,
                "avg_fill_rate": round(sum(fills) / len(fills), 4) if fills else None,
            })

        # Daily history index across event_dates (non-coaching active meets)
        by_ev_date: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for m in meets:
            if m["date"] and not m["is_coaching_or_drill"]:
                by_ev_date[m["date"]].append(m)
        daily_history: list[dict[str, Any]] = []
        for evd in sorted(by_ev_date.keys()):
            grp = by_ev_date[evd]
            fees = sorted(x["fee_myr"] for x in grp if x["fee_myr"] is not None)
            rates = sorted(x["rate_per_hour_myr"] for x in grp if x["rate_per_hour_myr"] is not None)
            kl_c = sum(1 for x in grp if x["region"] == "KL City")
            sel_c = sum(1 for x in grp if x["region"] != "KL City")
            daily_history.append({
                "event_date": evd,
                "count": len(grp),
                "kl_count": kl_c,
                "selangor_count": sel_c,
                "median_fee_myr": round(_percentile(fees, 0.50), 2) if fees else None,
                "median_rm_hr": round(_percentile(rates, 0.50), 2) if rates else None,
            })

        now_utc = datetime.now(timezone.utc)
        now_myt = now_utc.astimezone(MYT)
        window_label = f"{ref_date.strftime('%a %b')} {ref_date.day} – {end_date.strftime('%a %b')} {end_date.day}, {end_date.year}"

        benchmark_upcoming_cnt = sum(1 for m in meets if m["window_bucket"] == "benchmark_upcoming")
        benchmark_recent_cnt = sum(1 for m in meets if m["window_bucket"] == "benchmark_recent")
        undated_cnt = sum(1 for m in meets if m["window_bucket"] == "undated")
        kl_cnt = sum(1 for m in meets if m["region"] == "KL City")
        sel_cnt = sum(1 for m in meets if m["region"] == "Selangor / Klang Valley")
        priced_cnt = sum(1 for m in meets if m["fee_myr"] is not None)

        return {
            "meta": {
                "schema_version": "1.2.0",
                "generated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "generated_at_myt": now_myt.strftime("%Y-%m-%d %H:%M MYT"),
                "snapshot_date": ref_iso,
                "source_mode": "sqlite_rolling_db",
                "primary_window": {
                    "start_date": ref_iso,
                    "end_date": end_iso,
                    "days": 4,
                    "label": window_label,
                },
                "window_label": window_label,
                "coverage_note": (
                    "Public Reclub web SSR & club activity listings for Greater KL / Klang Valley "
                    "(excludes private/invite-only mobile-app meets, cancelled meets, and non-KL regions)."
                ),
                "counts": {
                    "total_meets": len(meets),
                    "target_4day": len(target_4day),
                    "benchmark": len(benchmark),
                    "benchmark_upcoming": benchmark_upcoming_cnt,
                    "benchmark_recent": benchmark_recent_cnt,
                    "undated": undated_cnt,
                    "kl_city": kl_cnt,
                    "selangor": sel_cnt,
                    "priced_meets": priced_cnt,
                },
            },
            "summary": {
                "target_4day": _compute_bundle(target_4day),
                "benchmark": _compute_bundle(benchmark),
                "all_collected": _compute_bundle(meets),
            },
            "geo_venues": geo_venues,
            "area_time_heatmap": {
                "columns": HEATMAP_COLUMNS,
                "rows": heatmap_rows,
            },
            "horizon_stats": horizon_stats,
            "daily_history": daily_history,
            "meets": meets,
        }
    finally:
        conn.close()


def write_json_atomic(payload: dict[str, Any], out_path: Path) -> None:
    """Write JSON safely via temp file + parse validation + atomic replace."""
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")

    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    tmp_path.write_text(serialized, encoding="utf-8")

    # Validate before swapping live file
    parsed = json.loads(tmp_path.read_text(encoding="utf-8"))
    if not isinstance(parsed.get("meets"), list):
        raise ValueError("Export validation failed: 'meets' missing or invalid.")

    os.replace(tmp_path, out_path)


def build_embedded_map_html(payload: dict[str, Any], html_path: Path) -> None:
    """Inject payload JSON into dashboard_map.html so file:// viewing works offline."""
    html_path = Path(html_path)
    template_path = SCRIPT_DIR / "dashboard_map.html"
    if html_path.exists():
        template_text = html_path.read_text(encoding="utf-8")
    elif template_path.exists():
        template_text = template_path.read_text(encoding="utf-8")
    else:
        raise FileNotFoundError(f"Map HTML template not found: {template_path}")

    safe_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    replacement = (
        "<!-- __EMBEDDED_DATA_START__ -->\n"
        f"  <script>window.__MARKET_DATA__ = {safe_json};</script>\n"
        "  <!-- __EMBEDDED_DATA_END__ -->"
    )
    pattern = re.compile(
        r"<!-- __EMBEDDED_DATA_START__ -->.*?<!-- __EMBEDDED_DATA_END__ -->",
        re.DOTALL,
    )
    if not pattern.search(template_text):
        raise ValueError("Embedded data markers not found in dashboard_map.html")

    updated = pattern.sub(lambda _m: replacement, template_text, count=1)
    tmp_html = html_path.with_suffix(".html.tmp")
    tmp_html.write_text(updated, encoding="utf-8")
    os.replace(tmp_html, html_path)


def main(argv: list[str] | None = None) -> int:
    configure_console_utf8()
    p = argparse.ArgumentParser(description="Export market_insights_data.json from SQLite DB.")
    p.add_argument("--db", default="reclub_kl_intel/data/reclub_kl.db", help="Path to SQLite DB")
    p.add_argument(
        "--out",
        default="reclub_kl_intel/data/market_insights_data.json",
        help="Output JSON path",
    )
    p.add_argument(
        "--ref-date",
        default=None,
        help="Reference T+0 date YYYY-MM-DD in MYT, or 'auto' for latest snapshot_date (default: today MYT)",
    )
    p.add_argument(
        "--build-map-html",
        default=None,
        help="Optional path to write standalone embedded dashboard_map.html",
    )
    args = p.parse_args(argv)

    payload = build_export_payload(Path(args.db), ref_date_arg=args.ref_date)
    write_json_atomic(payload, Path(args.out))

    t4 = payload["summary"]["target_4day"]
    print(
        f"Exported {args.out} | window={payload['meta']['window_label']} "
        f"| target_4day={t4['total_count']} ({t4['non_coaching_count']} non-coaching) "
        f"| geo_venues={len(payload['geo_venues'])} | total_meets={len(payload['meets'])}"
    )

    if args.build_map_html:
        build_embedded_map_html(payload, Path(args.build_map_html))
        print(f"Built embedded map HTML: {args.build_map_html}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
