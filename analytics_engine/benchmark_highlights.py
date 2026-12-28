"""Golden-clip regression benchmark suite for Life Journey pickleball highlight cutting.

Usage:
    # Full end-to-end GPU run (populates cache under %TEMP%/life_journey_benchmark_cache)
    python analytics_engine/benchmark_highlights.py --mode full

    # Sub-second re-score using cached telemetry/summary + live FFmpeg audio
    python analytics_engine/benchmark_highlights.py --mode fast
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Sequence, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import highlight_reel as hr  # noqa: E402


def _find_ffmpeg() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def _overlap_sec(a: Tuple[float, float], b: Tuple[float, float]) -> float:
    return max(0.0, min(a[1], b[1]) - max(a[0], b[0]))


def _interval_union_coverage(target: Sequence[float], segments: Sequence[Dict[str, Any]]) -> float:
    ts, te = float(target[0]), float(target[1])
    dur = te - ts
    if dur <= 0.0:
        return 100.0
    covered = 0.0
    for seg in segments:
        covered += _overlap_sec((ts, te), (float(seg["start_sec"]), float(seg["end_sec"])))
    return min(100.0, 100.0 * covered / dur)


def _load_pose_timeline(case_cache_dir: Path) -> Optional[List[Dict[str, Any]]]:
    p = case_cache_dir / "pose_timeline.json"
    if not p.is_file():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else None
    except Exception:
        return None


def _reconstruct_from_telemetry(
    tel: Dict[str, Any],
) -> Tuple[List[Any], Dict[int, List[Dict[str, Any]]]]:
    ball_points: List[Any] = []
    frame_assignments: Dict[int, List[Dict[str, Any]]] = {}
    for fr in tel.get("frames") or []:
        fidx = int(fr.get("frame", 0))
        t_sec = float(fr.get("time_sec", 0.0))
        if fr.get("ball_court_m") and not fr.get("ball_interpolated"):
            ball_points.append(
                SimpleNamespace(
                    frame_idx=fidx,
                    time_sec=t_sec,
                    court_m=tuple(fr["ball_court_m"]),
                    image=fr.get("ball_image"),
                    interpolated=False,
                )
            )
        players = fr.get("players")
        if players:
            plist: List[Dict[str, Any]] = []
            for p in players:
                if isinstance(p, dict):
                    q = dict(p)
                    q["time_sec"] = t_sec
                    plist.append(q)
            if plist:
                frame_assignments[fidx] = plist
    return ball_points, frame_assignments


def _run_full_analysis(
    video_path: Path,
    case_cache_dir: Path,
    case: Dict[str, Any],
    defaults: Dict[str, Any],
) -> Tuple[bool, str]:
    case_cache_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable,
        str(SCRIPT_DIR / "run_analysis.py"),
        "--input",
        str(video_path),
        "--output-dir",
        str(case_cache_dir),
        "--preset",
        str(case.get("preset") or defaults.get("preset", "balanced")),
    ]
    corners = case.get("court_corners")
    if corners:
        cmd.extend(["--court-corners", json.dumps(corners)])

    env = dict(os.environ)
    env["ANALYTICS_SAVE_POSE_TIMELINE"] = "1"
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-8:]
        return False, " | ".join(tail) or f"run_analysis exited {proc.returncode}"
    return True, ""


def _evaluate_case(
    case: Dict[str, Any],
    defaults: Dict[str, Any],
    video_path: Path,
    case_cache_dir: Path,
    mode: str,
    ffmpeg_bin: str,
) -> Dict[str, Any]:
    summary_path = case_cache_dir / "summary.json"
    telemetry_path = case_cache_dir / "telemetry.json"

    if mode == "full" or not (summary_path.is_file() and telemetry_path.is_file()):
        ok, err = _run_full_analysis(video_path, case_cache_dir, case, defaults)
        if not ok:
            return {"id": case["id"], "status": "FAIL", "errors": [err], "segments": []}

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    tel = json.loads(telemetry_path.read_text(encoding="utf-8"))
    dur = float(summary.get("duration_sec") or 0.0)
    dq = summary.get("detection_quality") or {}
    court_lock_pct = float(dq.get("court_lock_pct") or 0.0)
    ball_pct = float(dq.get("ball_detected_pct") or 0.0)

    if mode == "full":
        hl = summary.get("highlights") or {}
        segments = hl.get("segments") or []
        hl_dur = float(hl.get("highlight_duration_sec") or 0.0)
        saved_pct = float(hl.get("time_saved_pct") or 0.0)
        indicators = list(hl.get("indicators_used") or [])
    else:
        rallies = (summary.get("rallies") or {}).get("events") or []
        bounces_raw = tel.get("bounces")
        if isinstance(bounces_raw, dict):
            bounces = bounces_raw.get("events") or []
        else:
            bounces = bounces_raw or []
        ball_points, frame_assignments = _reconstruct_from_telemetry(tel)
        hits = hr.detect_audio_paddle_hits(ffmpeg_bin, str(video_path), dur)
        speech = hr.detect_audio_speech_intervals(ffmpeg_bin, str(video_path), dur)
        pose_tl = _load_pose_timeline(case_cache_dir)
        fused, fusion_info = hr.fuse_rally_activity(
            rally_events=rallies,
            duration_sec=dur,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=hits,
            ball_detected_pct=ball_pct,
            bounces=bounces,
            speech_intervals=speech,
            pose_timeline=pose_tl,
        )
        segments, _ = hr.build_highlight_segments(
            fused,
            dur,
            pre_pad=float(case.get("pre_pad", defaults.get("pre_pad", 1.0))),
            post_pad=float(case.get("post_pad", defaults.get("post_pad", 1.3))),
            merge_gap=float(case.get("merge_gap", defaults.get("merge_gap", 1.4))),
            source_rallies=rallies,
        )
        hl_dur = round(sum(float(s["end_sec"]) - float(s["start_sec"]) for s in segments), 2)
        saved_pct = round(100.0 * max(0.0, dur - hl_dur) / dur, 1) if dur > 0.0 else 0.0
        indicators = list(fusion_info.get("indicators_used") or [])

    min_rally_cov = float(case.get("min_rally_coverage_pct", defaults.get("min_rally_coverage_pct", 85.0)))
    max_dead_kept = float(case.get("max_dead_gap_kept_pct", defaults.get("max_dead_gap_kept_pct", 20.0)))
    min_court = float(case.get("min_court_lock_pct", defaults.get("min_court_lock_pct", 95.0)))
    min_ball = float(case.get("min_ball_detected_pct", 0.0))
    min_saved = float(case.get("min_time_saved_pct", 0.0))
    max_saved = float(case.get("max_time_saved_pct", 100.0))

    errors: List[str] = []
    rally_covs: List[float] = []
    for idx, r_win in enumerate(case.get("expected_rallies") or [], start=1):
        cov = _interval_union_coverage(r_win, segments)
        rally_covs.append(round(cov, 1))
        if cov < min_rally_cov:
            errors.append(f"R{idx} {r_win} coverage {cov:.1f}% < {min_rally_cov:.1f}%")

    gap_kepts: List[float] = []
    for idx, g_win in enumerate(case.get("expected_dead_gaps") or [], start=1):
        kept = _interval_union_coverage(g_win, segments)
        gap_kepts.append(round(kept, 1))
        if kept > max_dead_kept:
            errors.append(f"Gap{idx} {g_win} kept {kept:.1f}% > {max_dead_kept:.1f}%")

    if court_lock_pct < min_court:
        errors.append(f"court_lock {court_lock_pct:.1f}% < {min_court:.1f}%")
    if ball_pct < min_ball:
        errors.append(f"ball_pct {ball_pct:.1f}% < {min_ball:.1f}%")
    if saved_pct < min_saved or saved_pct > max_saved:
        errors.append(f"time_saved {saved_pct:.1f}% outside [{min_saved:.1f}%, {max_saved:.1f}%]")

    return {
        "id": case["id"],
        "status": "PASS" if not errors else "FAIL",
        "duration_sec": round(dur, 1),
        "hl_dur_sec": round(hl_dur, 1),
        "saved_pct": round(saved_pct, 1),
        "clips": len(segments),
        "court_lock_pct": round(court_lock_pct, 1),
        "ball_pct": round(ball_pct, 1),
        "rally_covs": rally_covs,
        "gap_kepts": gap_kepts,
        "indicators": indicators,
        "segments": [(s["start_sec"], s["end_sec"]) for s in segments],
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run golden-clip highlight reel benchmarks.")
    parser.add_argument("--cases", default=str(SCRIPT_DIR / "benchmark_cases.json"))
    parser.add_argument("--videos-dir", default=str(Path.home() / "Downloads"))
    parser.add_argument("--cache-dir", default=str(Path(tempfile.gettempdir()) / "life_journey_benchmark_cache"))
    parser.add_argument("--mode", choices=["fast", "full"], default="fast")
    parser.add_argument("--only", default=None, help="Run only one case ID")
    parser.add_argument("--strict", action="store_true", help="Fail if a referenced video file is missing")
    args = parser.parse_args()

    spec = json.loads(Path(args.cases).read_text(encoding="utf-8"))
    defaults = spec.get("defaults") or {}
    videos_dir = Path(args.videos_dir)
    cache_dir = Path(args.cache_dir)
    ffmpeg_bin = _find_ffmpeg()

    cases = spec.get("cases") or []
    if args.only:
        cases = [c for c in cases if c.get("id") == args.only]
        if not cases:
            print(f"Case ID not found: {args.only}", file=sys.stderr)
            return 1

    results: List[Dict[str, Any]] = []
    any_fail = False

    for case in cases:
        cid = case["id"]
        vpath = videos_dir / case["filename"]
        if not vpath.is_file():
            if args.strict:
                print(f"[FAIL] {cid}: missing video {vpath}")
                any_fail = True
            else:
                print(f"[SKIP] {cid}: video not found at {vpath}")
            continue
        res = _evaluate_case(case, defaults, vpath, cache_dir / cid, args.mode, ffmpeg_bin)
        results.append(res)
        if res["status"] != "PASS":
            any_fail = True

    print("")
    print(f"{'CASE':<18} {'STATUS':<6} {'CLIPS':>5} {'HL/ORIG':>12} {'SAVED':>6} {'BALL%':>6} {'COURT%':>6}  SEGMENTS")
    print("-" * 100)
    for r in results:
        if "duration_sec" not in r:
            print(f"{r['id']:<18} {r['status']:<6}  ERR: {'; '.join(r['errors'])}")
            continue
        ratio = f"{r['hl_dur_sec']:.1f}/{r['duration_sec']:.1f}s"
        print(
            f"{r['id']:<18} {r['status']:<6} {r['clips']:>5} {ratio:>12} "
            f"{r['saved_pct']:>5.1f}% {r['ball_pct']:>5.1f}% {r['court_lock_pct']:>5.1f}%  {r['segments']}"
        )
        if r["rally_covs"]:
            print(f"   rally_cov%: {r['rally_covs']}  dead_gap_kept%: {r['gap_kepts']}")
        for e in r["errors"]:
            print(f"   -> {e}")

    return 1 if any_fail else 0


if __name__ == "__main__":
    raise SystemExit(main())
