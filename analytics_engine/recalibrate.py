"""Fast court recalibration CLI using cached per-frame detections (no YOLO re-run)."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
import sys
import time
from typing import Any, Dict, List

import cv2

ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

from analytics_core import (  # noqa: E402
    PickleballAnalytics,
    build_telemetry_payload,
    canonical_to_canvas_pt,
    canonical_to_canvas_pts,
)
from highlight_reel import filter_serve_validated_rallies  # noqa: E402
from onnx_detectors import (  # noqa: E402
    BallTrackerONNX,
    CourtDetectorONNX,
    PlayerTrackerONNX,
)
from scoreboard import compute_rally_scoreboard  # noqa: E402
from trajectory_analytics import (  # noqa: E402
    BallTrajectoryAnalyzer,
    FrameRecord,
    MultiPlayerMovementTracker,
    render_bounce_map_png,
    render_player_scatter_png,
)


def emit(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def recalibrate_job(job_dir: str, corners_raw: str) -> int:
    t_start = time.monotonic()
    job_dir = os.path.abspath(job_dir)
    cache_path = os.path.join(job_dir, "detections_cache.json")
    if not os.path.isfile(cache_path):
        emit({"type": "error", "message": "detections_cache.json not found for this job."})
        return 1

    parsed_corners = json.loads(corners_raw)
    if not isinstance(parsed_corners, list) or len(parsed_corners) != 4:
        emit({"type": "error", "message": "Expected 4 [x, y] court corners."})
        return 1
    manual_corners = [[float(pt[0]), float(pt[1])] for pt in parsed_corners]

    with open(cache_path, "r", encoding="utf-8") as f:
        cache = json.load(f)

    src_w = int(cache["src_w"])
    src_h = int(cache["src_h"])
    src_fps = float(cache["src_fps"])
    processed_fps = float(cache["processed_fps"])
    duration_sec = float(cache["duration_sec"])
    out_w = int(cache["out_w"])
    out_h = int(cache["out_h"])
    preset_name = str(cache.get("preset", "balanced"))
    filters = dict(cache.get("filters") or {})
    audio_preserved = bool(cache.get("audio_preserved", False))
    orig_proc_time = float(cache.get("processing_time_sec", 0.0))

    manual_kps, manual_H = CourtDetectorONNX.from_manual_corners(manual_corners, src_w, src_h)
    proj_kps_canon = CourtDetectorONNX.project_points(manual_kps, manual_H)
    canvas_kpts = canonical_to_canvas_pts(proj_kps_canon)

    records: List[FrameRecord] = []
    for item in cache.get("frames", []):
        players = item.get("players") or []
        ball_bbox = item.get("ball_bbox")
        proj_players_canon = PlayerTrackerONNX.project_player_positions(players, manual_H)
        ball_proj_canon = (
            BallTrackerONNX.project_ball(ball_bbox, manual_H) if ball_bbox is not None else None
        )
        records.append(
            FrameRecord(
                raw_idx=int(item["raw_idx"]),
                processed_idx=int(item["processed_idx"]),
                time_sec=float(item["time_sec"]),
                keypoints=manual_kps,
                canvas_kpts=canvas_kpts,
                players=players,
                players_canon=proj_players_canon,
                ball_bbox=ball_bbox,
                ball_canon=ball_proj_canon,
            )
        )

    processed_frames = len(records)
    if processed_frames == 0:
        emit({"type": "error", "message": "Cached detections contain zero frames."})
        return 1

    enable_bounces = bool(filters.get("bounce_detection", True))
    enable_tracking = bool(filters.get("player_tracking", True))

    ball_analyzer = BallTrajectoryAnalyzer(processed_fps=processed_fps)
    ball_results = ball_analyzer.analyze(records, detect_bounces=enable_bounces)
    bounces_summary = ball_results["bounces"]
    ball_speed_summary = ball_results["ball_speed"]
    rally_events = ball_results["rallies_events"]

    movement_tracker = MultiPlayerMovementTracker(processed_fps=processed_fps)
    if enable_tracking:
        movement_summary = movement_tracker.track(records)
    else:
        movement_summary = movement_tracker.build_movement_summary()

    rally_events, _ = filter_serve_validated_rallies(
        rally_events=rally_events,
        ball_points=ball_analyzer.points,
        frame_assignments=movement_tracker.frame_assignments,
        bounces=bounces_summary.get("events", []),
        duration_sec=duration_sec,
    )

    scoreboard_summary = compute_rally_scoreboard(
        rally_events=rally_events,
        ball_points=ball_analyzer.points,
        bounces=bounces_summary.get("events", []),
        frame_assignments=movement_tracker.frame_assignments,
        audio_hit_times=None,
        target_points=15,
        serve_to_win=True,
    )

    analytics = PickleballAnalytics(filters=filters)
    analytics.set_video_context(total_frames=processed_frames, fps=processed_fps)

    for rec in records:
        i = rec.processed_idx
        ball_pt = ball_analyzer.points[i]
        canvas_players = [
            pt for pt in (canonical_to_canvas_pt(p) for p in rec.players_canon) if pt is not None
        ]
        canvas_ball = (
            ball_pt.canvas if enable_bounces else canonical_to_canvas_pt(rec.ball_canon)
        )
        analytics.update_counters(
            i,
            canvas_players,
            canvas_ball,
            court_locked=True,
            ball_detected=(rec.ball_bbox is not None),
            num_players_raw=len(rec.players),
        )

    analytics.finalize()

    cv2.imwrite(
        os.path.join(job_dir, "player_heatmap.png"),
        analytics.render_standalone_player_heatmap(),
    )
    cv2.imwrite(
        os.path.join(job_dir, "ball_heatmap.png"),
        analytics.render_standalone_ball_heatmap(),
    )
    cv2.imwrite(
        os.path.join(job_dir, "kitchen_zones.png"),
        analytics.render_standalone_kitchen_zones(),
    )
    cv2.imwrite(
        os.path.join(job_dir, "bounce_map.png"),
        render_bounce_map_png(ball_analyzer.points, bounces_summary),
    )
    cv2.imwrite(
        os.path.join(job_dir, "player_scatter.png"),
        render_player_scatter_png(movement_tracker, movement_summary),
    )

    recal_time_sec = time.monotonic() - t_start
    recal_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    summary = analytics.build_summary(
        duration_sec=duration_sec,
        src_fps=src_fps,
        processed_fps=processed_fps,
        processed_frames=processed_frames,
        out_width=out_w,
        out_height=out_h,
        preset=preset_name,
        processing_time_sec=orig_proc_time,
        bounces=bounces_summary,
        ball_speed=ball_speed_summary,
        movement=movement_summary,
        rally_events=rally_events,
        audio_preserved=audio_preserved,
        court_calibration="manual",
        recalibrated_at=recal_at,
        recalibration_time_sec=recal_time_sec,
        scoreboard=scoreboard_summary,
    )

    telemetry_payload = build_telemetry_payload(
        summary=summary,
        preset_name=preset_name,
        audio_preserved=audio_preserved,
        bounces_summary=bounces_summary,
        ball_speed_summary=ball_speed_summary,
        movement_summary=movement_summary,
        ball_points=ball_analyzer.points,
        frame_assignments=movement_tracker.frame_assignments,
    )

    cache["court_corners"] = manual_corners
    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(cache, f, separators=(",", ":"))

    with open(os.path.join(job_dir, "telemetry.json"), "w", encoding="utf-8") as f:
        json.dump(telemetry_payload, f, indent=2)

    with open(os.path.join(job_dir, "summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    emit({"type": "done", "recalibration_time_sec": round(recal_time_sec, 2)})
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Fast recalibration of cached pickleball analytics.")
    parser.add_argument("--job-dir", required=True, help="Path to completed job directory")
    parser.add_argument("--court-corners", required=True, help="JSON array of 4 normalized [x, y] corners")
    args = parser.parse_args()
    try:
        return recalibrate_job(args.job_dir, args.court_corners)
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
