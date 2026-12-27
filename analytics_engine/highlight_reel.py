"""Auto-clip match highlight reel segmentation, 3-signal rally fusion, and FFmpeg rendering."""

from __future__ import annotations

import math
import os
import subprocess
import tempfile
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np


def detect_audio_paddle_hits(
    ffmpeg_bin: str,
    input_path: str,
    duration_sec: float = 0.0,
) -> List[float]:
    """Extract 16 kHz bandpass-filtered mono PCM and detect sharp paddle pop transients."""
    if not input_path or not os.path.isfile(input_path):
        return []

    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        input_path,
        "-vn",
        "-af",
        "highpass=f=1100,lowpass=f=4800",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "pipe:1",
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=45,
        )
    except Exception:
        return []

    if proc.returncode != 0 or not proc.stdout:
        return []

    raw = proc.stdout
    n_bytes = len(raw) - (len(raw) % 2)
    if n_bytes < 640:  # < 20 ms at 16 kHz
        return []

    samples = np.frombuffer(raw[:n_bytes], dtype=np.int16).astype(np.float32) / 32768.0
    sr = 16000.0
    win = 320   # 20 ms
    hop = 160   # 10 ms
    if samples.shape[0] < win:
        return []

    frames = np.lib.stride_tricks.sliding_window_view(samples, win)[::hop]
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    n_frames = rms.shape[0]
    if n_frames < 3:
        return []

    # Rolling ~0.5s median floor suppresses sustained chatter, wind, and hum
    half_med = 25
    padded = np.pad(rms, (half_med, half_med), mode="edge")
    med_windows = np.lib.stride_tricks.sliding_window_view(padded, 2 * half_med + 1)
    floor_rms = np.median(med_windows, axis=1)

    global_floor = float(np.percentile(rms, 35))
    min_abs_rms = max(0.006, global_floor * 2.1)
    min_excess = max(0.004, global_floor * 1.2)

    # Candidate impulsive local maxima rising sharply above local 0.5s median floor
    candidates: List[Tuple[float, int]] = []
    for i in range(1, n_frames - 1):
        val = float(rms[i])
        if val < min_abs_rms:
            continue
        if val < float(rms[i - 1]) or val < float(rms[i + 1]):
            continue
        local_floor = float(floor_rms[i])
        if val >= max(min_abs_rms, local_floor * 2.4) and (val - local_floor) >= min_excess:
            candidates.append((val, i))

    if not candidates:
        return []

    # Greedy peak picking by strongest energy first with >= 0.22s spacing
    candidates.sort(key=lambda item: item[0], reverse=True)
    min_spacing_sec = 0.22
    accepted_times: List[float] = []
    dur_limit = float(duration_sec or 0.0)

    for _, frame_i in candidates:
        t_sec = (frame_i * hop + win * 0.5) / sr
        if dur_limit > 0.0 and t_sec > dur_limit:
            continue
        if any(abs(t_sec - prev_t) < min_spacing_sec for prev_t in accepted_times):
            continue
        accepted_times.append(round(t_sec, 3))

    accepted_times.sort()
    return accepted_times


def detect_audio_speech_intervals(
    ffmpeg_bin: str,
    input_path: str,
    duration_sec: float = 0.0,
) -> List[Tuple[float, float]]:
    """Detect sustained 300-1000 Hz human voice / score-call intervals (>= 0.8s)."""
    if not input_path or not os.path.isfile(input_path):
        return []

    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        input_path,
        "-vn",
        "-af",
        "highpass=f=300,lowpass=f=1000",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "pipe:1",
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=45,
        )
    except Exception:
        return []

    if proc.returncode != 0 or not proc.stdout:
        return []

    raw = proc.stdout
    n_bytes = len(raw) - (len(raw) % 2)
    if n_bytes < 3200:  # < 100 ms at 16 kHz
        return []

    samples = np.frombuffer(raw[:n_bytes], dtype=np.int16).astype(np.float32) / 32768.0
    sr = 16000.0
    win = 1600  # 100 ms
    hop = 1600  # 100 ms
    if samples.shape[0] < win:
        return []

    frames = np.lib.stride_tricks.sliding_window_view(samples, win)[::hop]
    rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
    if len(rms) < 8:
        return []

    floor_rms = float(np.percentile(rms, 35))
    thresh = max(0.012, floor_rms * 2.2)
    active = rms >= thresh

    dur_limit = float(duration_sec or 0.0)
    raw_runs = _mask_to_intervals(active, win / sr, dur_limit if dur_limit > 0.0 else (len(rms) * win / sr))
    return [(round(s, 2), round(e, 2)) for s, e in raw_runs if (e - s) >= 0.8]


def _mask_to_intervals(mask: np.ndarray, step: float, dur_limit: float) -> List[Tuple[float, float]]:
    """Extract contiguous True intervals (start_sec, end_sec) from a boolean timeline mask."""
    intervals: List[Tuple[float, float]] = []
    n = len(mask)
    in_seg = False
    start_b = 0
    for b in range(n):
        if mask[b] and not in_seg:
            in_seg = True
            start_b = b
        elif not mask[b] and in_seg:
            in_seg = False
            s = start_b * step
            e = min(dur_limit, b * step)
            if e > s:
                intervals.append((s, e))
    if in_seg:
        s = start_b * step
        e = min(dur_limit, n * step)
        if e > s:
            intervals.append((s, e))
    return intervals


def _mark_interval(mask: np.ndarray, s: float, e: float, step: float) -> None:
    n = len(mask)
    if n == 0 or e <= s:
        return
    b0 = max(0, min(n - 1, int(math.floor(s / step))))
    b1 = max(b0, min(n - 1, int(math.ceil(e / step)) - 1))
    mask[b0 : b1 + 1] = True


def _has_point_over_barrier(
    mask: np.ndarray,
    t0: float,
    t1: float,
    step: float,
    min_run: int = 4,
) -> bool:
    """Return True if point_over_mask sustains >= min_run consecutive bins or >=45% density in [t0, t1]."""
    n = len(mask)
    if n == 0 or t1 <= t0:
        return False
    b0 = max(0, min(n - 1, int(math.floor(t0 / step))))
    b1 = max(b0, min(n - 1, int(math.ceil(t1 / step)) - 1))
    seg = mask[b0 : b1 + 1]
    if len(seg) == 0:
        return False
    cur_run = 0
    for flag in seg:
        if flag:
            cur_run += 1
            if cur_run >= min_run:
                return True
        else:
            cur_run = 0
    if (t1 - t0) >= 0.6 and float(np.mean(seg)) >= 0.45:
        return True
    return False


def filter_serve_validated_rallies(
    rally_events: Optional[Sequence[Dict[str, Any]]],
    ball_points: Optional[Sequence[Any]] = None,
    frame_assignments: Optional[Dict[int, List[Dict[str, Any]]]] = None,
    bounces: Optional[Sequence[Dict[str, Any]]] = None,
    duration_sec: float = 0.0,
) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Drop mid-court knock-backs and dead-ball tosses lacking serve evidence before scoring & cuts."""
    events = [dict(ev) for ev in (rally_events or []) if isinstance(ev, dict)]
    if not events:
        return [], {"input_count": 0, "kept_count": 0, "dropped_non_serve": 0}

    dur_limit = max(0.0, float(duration_sec or 0.0))
    frame_to_time: Dict[int, float] = {}
    ball_obs: List[Tuple[float, float]] = []
    if ball_points:
        for pt in ball_points:
            f_idx = getattr(pt, "frame_idx", None)
            t_sec = getattr(pt, "time_sec", None)
            if f_idx is not None and t_sec is not None:
                frame_to_time[int(f_idx)] = float(t_sec)
            cm = getattr(pt, "court_m", None)
            if cm is not None and t_sec is not None and len(cm) >= 2:
                ym = float(cm[1])
                if math.isfinite(ym):
                    ball_obs.append((float(t_sec), ym))
    ball_obs.sort(key=lambda item: item[0])

    # Build per-0.2s dead-player and engaged-player indicators for physics validation
    p_step = 0.2
    dead_player_bins: Dict[int, bool] = {}
    engaged_player_bins: Dict[int, bool] = {}

    player_obs: List[Tuple[float, float]] = []
    player_obs_frames = 0
    if frame_assignments:
        max_fidx = max((int(k) for k in frame_assignments.keys()), default=0)
        est_fps = 15.0
        if not frame_to_time and dur_limit > 0.0 and max_fidx > 0 and (max_fidx / 15.0) > dur_limit + 0.5:
            est_fps = max(1.0, max_fidx / dur_limit)
        for f_idx, plist in frame_assignments.items():
            if not plist:
                continue
            if int(f_idx) in frame_to_time:
                t_sec = frame_to_time[int(f_idx)]
            elif isinstance(plist[0], dict) and "time_sec" in plist[0]:
                t_sec = float(plist[0]["time_sec"])
            else:
                t_sec = float(f_idx) / est_fps
            frame_has_valid = False
            speeds: List[float] = []
            off_sideline = False
            by_side: Dict[str, List[Tuple[float, float, float]]] = {"far": [], "near": []}
            for p in plist:
                if not isinstance(p, dict):
                    continue
                cm = p.get("court_m")
                if cm is None or len(cm) < 2:
                    continue
                px, py = float(cm[0]), float(cm[1])
                spd = float(p.get("speed_ms", 0.0))
                if math.isfinite(px) and math.isfinite(py):
                    player_obs.append((t_sec, py))
                    frame_has_valid = True
                    speeds.append(spd)
                    if px < -0.35 or px > 6.45:
                        off_sideline = True
                    side_k = "far" if py < 6.7056 else "near"
                    by_side[side_k].append((px, py, spd))
            if frame_has_valid:
                player_obs_frames += 1
                converged = False
                for side_pts in by_side.values():
                    if len(side_pts) >= 2:
                        for a_i in range(len(side_pts)):
                            for b_i in range(a_i + 1, len(side_pts)):
                                x1, y1, s1 = side_pts[a_i]
                                x2, y2, s2 = side_pts[b_i]
                                if s1 < 1.1 and s2 < 1.1 and math.hypot(x1 - x2, y1 - y2) < 1.05:
                                    converged = True
                                    break
                            if converged:
                                break
                p_bin = int(max(0.0, t_sec) / p_step)
                if off_sideline or converged:
                    dead_player_bins[p_bin] = True
                elif speeds and max(speeds) >= 1.15:
                    engaged_player_bins[p_bin] = True
    player_obs.sort(key=lambda item: item[0])
    avg_players_per_obs = len(player_obs) / max(player_obs_frames, 1)
    has_reliable_player_obs = len(player_obs) > 0 and avg_players_per_obs >= 1.5

    def _compute_deep_nx_from_ball(s_t: float, e_t: float) -> Tuple[int, List[float]]:
        d_side: Optional[str] = None
        last_dt = -1e9
        d_times: List[float] = []
        t_side: Optional[str] = None
        last_tt = -1e9
        t_times: List[float] = []
        for t_b, ym in ball_obs:
            if t_b < s_t - 0.15 or t_b > e_t + 0.15:
                continue
            ds = "far" if ym <= 5.90 else ("near" if ym >= 7.50 else None)
            if ds is not None:
                if d_side is not None and ds != d_side and (t_b - last_dt) >= 0.30:
                    d_times.append(t_b)
                    last_dt = t_b
                d_side = ds
            ts = "far" if ym <= 6.35 else ("near" if ym >= 7.05 else None)
            if ts is not None:
                if t_side is not None and ts != t_side and (t_b - last_tt) >= 0.25:
                    t_times.append(t_b)
                    last_tt = t_b
                t_side = ts
        return len(d_times), (d_times if d_times else t_times)

    kept: List[Dict[str, Any]] = []
    for ev in events:
        s = max(0.0, float(ev.get("start_sec", 0.0)))
        e = max(s, float(ev.get("end_sec", s)))
        shots = int(ev.get("shots") or 0)
        net_x = int(ev.get("net_crossings") or 0)
        bnc = int(ev.get("bounces") or 0)

        nx_times_raw = ev.get("net_crossing_times")
        if "deep_net_crossings" in ev and ev.get("deep_net_crossings") is not None:
            deep_nx = int(ev.get("deep_net_crossings") or 0)
            nx_times = sorted(float(t) for t in (nx_times_raw or []))
        else:
            deep_nx, nx_times = _compute_deep_nx_from_ball(s, e)
            if isinstance(nx_times_raw, list) and nx_times_raw:
                nx_times = sorted(float(t) for t in nx_times_raw)

        # Leading dead-ball pickup trim ONLY (never trim trailing live rally action)
        if nx_times and (nx_times[0] - s) > 1.8:
            s = max(s, nx_times[0] - 1.2)
        dur = max(0.0, e - s)
        ev["start_sec"] = round(s, 2)
        ev["end_sec"] = round(e, 2)
        ev["duration_sec"] = round(dur, 2)

        in_ball_y = [ym for t_b, ym in ball_obs if (s - 0.15) <= t_b <= (e + 0.15)]
        y_span = (max(in_ball_y) - min(in_ball_y)) if len(in_ball_y) >= 2 else 0.0

        b0 = int(max(0.0, s) / p_step)
        b1 = max(b0 + 1, int(math.ceil(e / p_step)))
        obs_bins = [b for b in range(b0, b1) if b in dead_player_bins or b in engaged_player_bins]
        dead_frac = (
            sum(1 for b in obs_bins if dead_player_bins.get(b)) / len(obs_bins)
            if obs_bins
            else 0.0
        )

        # Rule 1: verified real exchange guardrail
        if (
            (deep_nx >= 2 and dur >= 1.1)
            or (net_x >= 3 and dur >= 1.2)
            or (shots >= 4 and (deep_nx >= 1 or net_x >= 2 or not ball_obs))
        ):
            kept.append(ev)
            continue

        # Rule 2: clip started mid-point at t=0
        if s <= 1.5 and (net_x >= 1 or shots >= 2 or dur >= 1.2):
            kept.append(ev)
            continue

        # Rule 3: blatant dead-ball bounce / single pickup
        if net_x == 0 and deep_nx == 0 and shots <= 1 and dur < 2.2 and bnc <= 1:
            continue

        # Rule 4: serve-validated / 1-crossing physics gate when player tracking is reliable
        if has_reliable_player_obs:
            p_lo = max(0.0, s - 2.5)
            p_hi = s + 0.6
            has_baseline_server = any(
                p_lo <= t_p <= p_hi and (py <= 2.6 or py >= 10.8)
                for t_p, py in player_obs
            )
            b_lo = max(0.0, s - 0.5)
            b_hi = min(e, s + 2.0)
            has_backcourt_launch = any(
                b_lo <= t_b <= b_hi and (ym <= 3.6 or ym >= 9.8)
                for t_b, ym in ball_obs
            )
            if deep_nx == 0 and net_x == 0 and ball_obs and dur < 3.5:
                continue
            if net_x <= 1 and shots <= 2:
                if dur < 1.19:
                    continue
                if not has_baseline_server and not has_backcourt_launch:
                    continue
                if in_ball_y and (y_span < 5.5 or dead_frac >= 0.60):
                    continue
            if not has_baseline_server and not has_backcourt_launch:
                continue

        kept.append(ev)

    # Empty-result safety floor: never wipe out every event on a cropped short clip
    if not kept:
        final_events = [dict(ev) for ev in events]
    else:
        final_events = kept

    for idx_1, ev in enumerate(final_events, start=1):
        ev["index"] = idx_1

    return final_events, {
        "input_count": len(events),
        "kept_count": len(final_events),
        "dropped_non_serve": len(events) - len(final_events),
    }


def match_visual_audio_hits(
    hits: Sequence[float],
    in_court_ball: Sequence[Tuple[float, float, float]],
    rally_events: Optional[Sequence[Dict[str, Any]]] = None,
    in_bounce_times: Optional[Sequence[float]] = None,
    tol_sec: float = 0.22,
) -> List[float]:
    """Filter acoustic paddle pops to those corroborated within +-tol_sec by visual ball impacts."""
    if not hits:
        return []
    visual_times: List[float] = []

    pts = sorted(in_court_ball, key=lambda item: item[0])
    for i in range(1, len(pts) - 1):
        t0, x0, y0 = pts[i - 1]
        t1, x1, y1 = pts[i]
        t2, x2, y2 = pts[i + 1]
        dt1 = t1 - t0
        dt2 = t2 - t1
        if not (0.03 <= dt1 <= 0.45 and 0.03 <= dt2 <= 0.45):
            continue
        vx1, vy1 = (x1 - x0) / dt1, (y1 - y0) / dt1
        vx2, vy2 = (x2 - x1) / dt2, (y2 - y1) / dt2
        s1 = math.hypot(vx1, vy1)
        s2 = math.hypot(vx2, vy2)
        dir_change = False
        if s1 >= 1.5 and s2 >= 1.5:
            cos_sim = (vx1 * vx2 + vy1 * vy2) / (s1 * s2)
            if cos_sim < 0.55:
                dir_change = True
        if dir_change or abs(vy2 - vy1) >= 2.8 or (s2 - s1) >= 3.2:
            visual_times.append(float(t1))

    for ev in rally_events or []:
        if not isinstance(ev, dict):
            continue
        for st in ev.get("shot_times") or []:
            try:
                visual_times.append(float(st))
            except (TypeError, ValueError):
                continue

    for tb in in_bounce_times or []:
        visual_times.append(float(tb))

    if not visual_times:
        return []

    visual_times.sort()
    matched: List[float] = []
    v_ptr = 0
    n_v = len(visual_times)
    for h in hits:
        hv = float(h)
        while v_ptr < n_v and visual_times[v_ptr] < hv - tol_sec:
            v_ptr += 1
        if v_ptr < n_v and abs(visual_times[v_ptr] - hv) <= tol_sec:
            matched.append(hv)
    return matched


def fuse_rally_activity(
    rally_events: Optional[Sequence[Dict[str, Any]]],
    duration_sec: float,
    ball_points: Optional[Sequence[Any]] = None,
    frame_assignments: Optional[Dict[int, List[Dict[str, Any]]]] = None,
    audio_hit_times: Optional[Sequence[float]] = None,
    ball_detected_pct: Optional[float] = None,
    bounces: Optional[Sequence[Dict[str, Any]]] = None,
    speech_intervals: Optional[Sequence[Tuple[float, float]]] = None,
    pose_timeline: Optional[Sequence[Dict[str, Any]]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Fuse rally trajectories, paddle pops, bounces, speech, footwork/NVZ stance, and player pose."""
    dur_limit = max(0.0, float(duration_sec or 0.0))
    hits = sorted(
        float(t) for t in (audio_hit_times or [])
        if 0.0 <= float(t) <= (dur_limit if dur_limit > 0.0 else float(t))
    )
    if dur_limit <= 0.0:
        return [], {
            "signals_used": [],
            "audio_hits_detected": len(hits),
            "indicators_used": [],
            "bounces_used": 0,
        }

    step = 0.1
    n_bins = max(1, int(math.ceil(dur_limit / step)))
    anchor_mask = np.zeros(n_bins, dtype=bool)
    signals_used: List[str] = []
    indicators_used: List[str] = []
    has_ball_signal = False
    has_audio_signal = False
    has_player_signal = False
    has_bounce_signal = False
    has_point_over_signal = False

    # Classify bounces into Point-Alive (IN-bounds) vs Point-Over (OUT or 2x same-side w/o pop)
    in_bounce_times: List[float] = []
    over_bounce_times: List[float] = []
    if bounces:
        sorted_bounces = sorted(
            (
                b for b in bounces
                if isinstance(b, dict) and "time_sec" in b and 0.0 <= float(b["time_sec"]) <= dur_limit
            ),
            key=lambda b: float(b["time_sec"]),
        )
        last_in_side: Optional[str] = None
        last_in_t = -1e9
        for b in sorted_bounces:
            tb = float(b["time_sec"])
            is_in = b.get("in_bounds", True) is not False
            side = b.get("side")
            if not is_in:
                over_bounce_times.append(tb)
                last_in_side = None
                continue
            if (
                last_in_side is not None
                and side is not None
                and side == last_in_side
                and (tb - last_in_t) <= 2.2
            ):
                pop_between = any((last_in_t + 0.05) < h < (tb - 0.05) for h in hits)
                if not pop_between:
                    over_bounce_times.append(tb)
                    last_in_side = None
                    continue
            in_bounce_times.append(tb)
            last_in_side = side if isinstance(side, str) else None
            last_in_t = tb

    # Precompute moving in-court ball & ball-exit masks (never standalone; ignores dead balls)
    in_court_ball: List[Tuple[float, float, float]] = []
    ball_in_play_times: List[float] = []
    fast_ball_times: List[float] = []
    ball_in_play_mask = np.zeros(n_bins, dtype=bool)
    ball_exit_mask = np.zeros(n_bins, dtype=bool)
    if ball_points:
        for pt in ball_points:
            cm = getattr(pt, "court_m", None)
            if cm is None:
                continue
            xm, ym = float(cm[0]), float(cm[1])
            t_b = float(getattr(pt, "time_sec", -1.0))
            if not (0.0 <= t_b <= dur_limit and math.isfinite(xm) and math.isfinite(ym)):
                continue
            if -0.8 <= xm <= 6.9 and -1.0 <= ym <= 14.4:
                in_court_ball.append((t_b, xm, ym))
            elif xm < -1.0 or xm > 7.1 or ym < -1.5 or ym > 15.0:
                _mark_interval(ball_exit_mask, t_b, min(dur_limit, t_b + 2.5), step)

        in_court_ball.sort(key=lambda item: item[0])
        for idx, (t_b, xm, ym) in enumerate(in_court_ball):
            is_moving = False
            is_fast = False
            for nb_dir in (-1, 1):
                j = idx + nb_dir
                while 0 <= j < len(in_court_ball):
                    t_nb, x_nb, y_nb = in_court_ball[j]
                    dt_b = abs(t_nb - t_b)
                    if dt_b > 0.8:
                        break
                    if dt_b >= 0.05:
                        v_b = math.hypot(x_nb - xm, y_nb - ym) / dt_b
                        if 0.60 <= v_b <= 48.0:
                            is_moving = True
                            if v_b >= 1.8:
                                is_fast = True
                                break
                    j += nb_dir
                if is_fast:
                    break
            if is_moving:
                ball_in_play_times.append(t_b)
                _mark_interval(ball_in_play_mask, max(0.0, t_b - 0.15), min(dur_limit, t_b + 0.15), step)
            if is_fast:
                fast_ball_times.append(t_b)

    # Precompute active player footwork/NVZ stance, athletic burst, pre-serve formation, net-retreat, & formation-break masks
    player_mask = np.zeros(n_bins, dtype=bool)
    player_burst_mask = np.zeros(n_bins, dtype=bool)
    raw_player_burst_mask = np.zeros(n_bins, dtype=bool)
    raw_player_active_mask = np.zeros(n_bins, dtype=bool)
    kitchen_mask = np.zeros(n_bins, dtype=bool)
    formation_break_mask = np.zeros(n_bins, dtype=bool)
    pre_serve_mask = np.zeros(n_bins, dtype=bool)
    retreat_dead_mask = np.zeros(n_bins, dtype=bool)
    frame_observed_mask = np.zeros(n_bins, dtype=bool)
    low_activity_mask = np.zeros(n_bins, dtype=bool)
    player_net_dist_tracks: Dict[str, List[Tuple[float, float]]] = {}
    if frame_assignments:
        frame_to_time: Dict[int, float] = {}
        if ball_points:
            for pt in ball_points:
                frame_to_time[int(pt.frame_idx)] = float(pt.time_sec)

        max_fidx = max((int(k) for k in frame_assignments.keys()), default=0)
        est_fps = 15.0
        if not frame_to_time and max_fidx > 0 and (max_fidx / 15.0) > dur_limit + 0.5:
            est_fps = max(1.0, max_fidx / dur_limit)

        for f_idx, plist in frame_assignments.items():
            if not plist:
                continue
            if int(f_idx) in frame_to_time:
                t_sec = frame_to_time[int(f_idx)]
            elif isinstance(plist[0], dict) and "time_sec" in plist[0]:
                t_sec = float(plist[0]["time_sec"])
            else:
                t_sec = float(f_idx) / est_fps

            if not (0.0 <= t_sec <= dur_limit):
                continue

            speeds = [float(p.get("speed_ms", 0.0)) for p in plist if isinstance(p, dict)]
            if not speeds:
                continue

            # Detect formation break: fence/sideline walk-off OR slow same-side convergence (paddle tap)
            recent_pop_or_bounce = any(
                (t_sec - 1.2) <= ev_t <= (t_sec + 0.2) for ev_t in hits
            ) or any((t_sec - 1.2) <= ev_t <= (t_sec + 0.2) for ev_t in in_bounce_times)

            is_formation_break = False
            by_side: Dict[str, List[Tuple[float, float, float]]] = {"far": [], "near": []}
            active_court_players = 0
            has_far = False
            has_near = False
            has_nvz_player = False
            has_behind_baseline = False

            for p_idx, p in enumerate(plist):
                if not isinstance(p, dict):
                    continue
                cm = p.get("court_m")
                if not cm or len(cm) < 2:
                    continue
                px, py = float(cm[0]), float(cm[1])
                spd = float(p.get("speed_ms", 0.0))
                if px < -0.3 or px > 6.4 or py < 0.7 or py > 12.7:
                    is_formation_break = True
                if py < 1.3 or py > 12.1:
                    has_behind_baseline = True
                side_key = p.get("side")
                if side_key not in ("far", "near"):
                    side_key = "far" if py < 6.7056 else "near"
                by_side[side_key].append((px, py, spd))
                p_key = str(p.get("id") or f"{side_key}_{p_idx}")
                player_net_dist_tracks.setdefault(p_key, []).append((t_sec, abs(py - 6.7056)))
                if -0.3 <= px <= 6.4 and 1.8 <= py <= 11.6:
                    active_court_players += 1
                    if side_key == "far":
                        has_far = True
                    else:
                        has_near = True
                    if 4.2 <= py <= 9.2:
                        has_nvz_player = True

            # Pre-serve doubles / singles formation detector (stationary server + diagonal receiver)
            if not is_formation_break and not recent_pop_or_bounce:
                far_list = by_side["far"]
                near_list = by_side["near"]
                far_deep_ready = any(py <= 2.3 and spd < 0.70 for _, py, spd in far_list)
                near_deep_ready = any(py >= 11.1 and spd < 0.70 for _, py, spd in near_list)
                far_nvz_ready = any(4.2 <= py <= 6.7 and spd < 0.85 for _, py, spd in far_list)
                near_nvz_ready = any(6.7 <= py <= 9.2 and spd < 0.85 for _, py, spd in near_list)
                far_all_back = len(far_list) >= 1 and all(py <= 3.0 for _, py, _ in far_list)
                near_all_back = len(near_list) >= 1 and all(py >= 10.4 for _, py, _ in near_list)
                is_doubles_preserve = (
                    (far_deep_ready and far_all_back and near_nvz_ready)
                    or (near_deep_ready and near_all_back and far_nvz_ready)
                )
                is_singles_preserve = (
                    far_deep_ready and near_deep_ready and not has_nvz_player
                )
                if is_doubles_preserve or is_singles_preserve:
                    b_c_ps = max(0, min(n_bins - 1, int(round(t_sec / step))))
                    pre_serve_mask[max(0, b_c_ps - 2) : min(n_bins - 1, b_c_ps + 2) + 1] = True

            if not is_formation_break and not recent_pop_or_bounce:
                for side_pts in by_side.values():
                    if len(side_pts) >= 2:
                        for a_i in range(len(side_pts)):
                            for b_i in range(a_i + 1, len(side_pts)):
                                x1, y1, s1 = side_pts[a_i]
                                x2, y2, s2 = side_pts[b_i]
                                if s1 < 1.0 and s2 < 1.0 and math.hypot(x1 - x2, y1 - y2) < 0.95:
                                    is_formation_break = True
                                    break
                            if is_formation_break:
                                break
                if not is_formation_break and has_behind_baseline and max(speeds) < 0.55:
                    is_formation_break = True

            b_center = max(0, min(n_bins - 1, int(round(t_sec / step))))
            b_lo = max(0, b_center - 2)
            b_hi = min(n_bins - 1, b_center + 2)
            frame_observed_mask[b_lo : b_hi + 1] = True

            # Record generous-bounds player motion/bursts BEFORE baseline-tight formation_break short-circuit
            if max(speeds) >= 1.35 or sum(1 for spd in speeds if spd >= 0.75) >= 2:
                has_generous_player = any(
                    isinstance(p, dict)
                    and p.get("court_m")
                    and len(p["court_m"]) >= 2
                    and -0.8 <= float(p["court_m"][0]) <= 6.9
                    and -1.2 <= float(p["court_m"][1]) <= 14.8
                    for p in plist
                )
                if has_generous_player:
                    raw_player_active_mask[b_lo : b_hi + 1] = True
                    if max(speeds) >= 2.2:
                        raw_player_burst_mask[b_lo : b_hi + 1] = True

            if is_formation_break and not recent_pop_or_bounce:
                formation_break_mask[b_lo : b_hi + 1] = True
                if max(speeds) < 0.65:
                    low_activity_mask[b_lo : b_hi + 1] = True
                continue

            is_active_footwork = (max(speeds) >= 1.35) or (sum(1 for spd in speeds if spd >= 0.75) >= 2)
            if max(speeds) >= 2.2:
                player_burst_mask[b_lo : b_hi + 1] = True
            is_kitchen_engaged = (
                (not is_active_footwork)
                and max(speeds) >= 0.42
                and active_court_players >= 2
                and has_far
                and has_near
                and has_nvz_player
            )
            if is_active_footwork or is_kitchen_engaged:
                player_mask[b_lo : b_hi + 1] = True
                if is_kitchen_engaged:
                    kitchen_mask[b_lo : b_hi + 1] = True
            elif max(speeds) < 0.65:
                low_activity_mask[b_lo : b_hi + 1] = True

    in_bounce_mask = np.zeros(n_bins, dtype=bool)
    for tb in in_bounce_times:
        _mark_interval(in_bounce_mask, max(0.0, tb - 0.05), min(dur_limit, tb + 1.8), step)

    # Post-point net-retreat kinematics (>=2 players actively walking away from net w/o live ball)
    if player_net_dist_tracks:
        retreat_counts = np.zeros(n_bins, dtype=np.int16)
        for track in player_net_dist_tracks.values():
            if len(track) < 3:
                continue
            track.sort(key=lambda item: item[0])
            retreating_bins: set[int] = set()
            lo_ptr = 0
            for t_now, d_now in track:
                while lo_ptr < len(track) and (t_now - track[lo_ptr][0]) > 0.9:
                    lo_ptr += 1
                best_retreat_v = 0.0
                for j in range(lo_ptr, len(track)):
                    t_prev, d_prev = track[j]
                    dt_r = t_now - t_prev
                    if dt_r < 0.4:
                        break
                    rv = (d_now - d_prev) / dt_r
                    if rv > best_retreat_v:
                        best_retreat_v = rv
                if best_retreat_v >= 0.55:
                    bc = max(0, min(n_bins - 1, int(round(t_now / step))))
                    for bb in range(max(0, bc - 1), min(n_bins - 1, bc + 1) + 1):
                        retreating_bins.add(bb)
            for bb in retreating_bins:
                retreat_counts[bb] += 1

        retreat_cand = (retreat_counts >= 2) & (~ball_in_play_mask) & (~in_bounce_mask) & (~kitchen_mask)
        if np.any(retreat_cand):
            for rs, re in _mask_to_intervals(retreat_cand, step, dur_limit):
                if (re - rs) >= 0.5:
                    _mark_interval(retreat_dead_mask, rs + 0.2, re, step)

    has_frame_obs = bool(np.any(frame_observed_mask))

    # Build 0.1s YOLO11n-pose biomechanics masks (athletic crouch/swing vs upright idle)
    pose_athletic_mask = np.zeros(n_bins, dtype=bool)
    pose_engaged_mask = np.zeros(n_bins, dtype=bool)
    pose_dead_mask = np.zeros(n_bins, dtype=bool)
    pose_turned_away_mask = np.zeros(n_bins, dtype=bool)
    pose_observed_mask = np.zeros(n_bins, dtype=bool)
    has_pose_signal = bool(pose_timeline)
    has_pose_used = False
    if pose_timeline:
        for pf in pose_timeline:
            if not isinstance(pf, dict) or "time_sec" not in pf:
                continue
            tp = float(pf["time_sec"])
            if not (0.0 <= tp <= dur_limit):
                continue
            n_pl = int(pf.get("n_players", 0) or 0)
            n_ath = int(pf.get("n_athletic", 0) or 0)
            n_up = int(pf.get("n_upright", 0) or 0)
            if n_pl > 0:
                _mark_interval(pose_observed_mask, max(0.0, tp - 0.35), min(dur_limit, tp + 0.35), step)
            if n_ath >= 1:
                _mark_interval(pose_athletic_mask, max(0.0, tp - 0.18), min(dur_limit, tp + 0.18), step)
                _mark_interval(pose_engaged_mask, max(0.0, tp - 0.25), min(dur_limit, tp + 0.25), step)
            elif n_pl > 0 and n_up == 0:
                _mark_interval(pose_engaged_mask, max(0.0, tp - 0.25), min(dur_limit, tp + 0.25), step)
            elif pf.get("pose_dead") and n_pl > 0:
                _mark_interval(pose_dead_mask, max(0.0, tp - 0.25), min(dur_limit, tp + 0.25), step)
            if pf.get("pose_turned_away") and n_ath == 0:
                _mark_interval(pose_turned_away_mask, max(0.0, tp - 0.25), min(dur_limit, tp + 0.25), step)

    audio_hit_rate = float(len(hits)) / max(dur_limit, 1.0)
    ball_reliable_prelim = bool(rally_events) and (
        len(rally_events) >= 2 or ball_detected_pct is None or float(ball_detected_pct) >= 12.0
    )
    noisy_audio_venue = (audio_hit_rate > 0.35 and dur_limit >= 25.0) or (has_frame_obs and audio_hit_rate > 0.45)
    matched_hits = match_visual_audio_hits(hits, in_court_ball, rally_events, in_bounce_times)
    visual_audio_match_active = bool(noisy_audio_venue and ball_reliable_prelim and len(in_court_ball) >= 6)
    active_hits = matched_hits if visual_audio_match_active else hits

    # Build auxiliary Point-Alive / Point-Over indicator timeline masks & weighted score (0..100)
    audio_pop_mask = np.zeros(n_bins, dtype=bool)
    for h in active_hits:
        _mark_interval(audio_pop_mask, max(0.0, h - 0.6), min(dur_limit, h + 0.6), step)

    point_over_bounce_mask = np.zeros(n_bins, dtype=bool)
    for t_ov in over_bounce_times:
        if t_ov + 0.8 < dur_limit:
            _mark_interval(point_over_bounce_mask, t_ov + 0.8, min(dur_limit, t_ov + 4.0), step)

    speech_mask = np.zeros(n_bins, dtype=bool)
    for sp_s, sp_e in speech_intervals or []:
        _mark_interval(speech_mask, max(0.0, float(sp_s)), min(dur_limit, float(sp_e)), step)
    speech_mask = speech_mask & (~audio_pop_mask)

    # Confirmed between-point idle stretches (>= 1.6s slow standing/strolling w/o ball or IN bounce)
    idle_dead_mask = np.zeros(n_bins, dtype=bool)
    confirmed_idle_candidates = low_activity_mask & (~ball_in_play_mask) & (~in_bounce_mask)
    if np.any(confirmed_idle_candidates):
        for s_idle, e_idle in _mask_to_intervals(confirmed_idle_candidates, step, dur_limit):
            if (e_idle - s_idle) >= 1.6:
                _mark_interval(idle_dead_mask, s_idle + 0.4, e_idle, step)

    # Conservative back-turned-to-net walk-back mask (>= 0.8s facing camera w/o athletic pose, tight pop, or kitchen)
    tight_audio_mask = np.zeros(n_bins, dtype=bool)
    for h in active_hits:
        _mark_interval(tight_audio_mask, max(0.0, h - 0.25), min(dur_limit, h + 0.25), step)
    turned_away_dead_mask = np.zeros(n_bins, dtype=bool)
    if np.any(pose_turned_away_mask):
        ta_cand = (
            pose_turned_away_mask
            & (~pose_athletic_mask)
            & (~tight_audio_mask)
        )
        if np.any(ta_cand):
            for s_ta, e_ta in _mask_to_intervals(ta_cand, step, dur_limit):
                if (e_ta - s_ta) >= 0.8:
                    _mark_interval(turned_away_dead_mask, s_ta, e_ta, step)

    alive_score = (
        40.0 * ball_in_play_mask.astype(np.float32)
        + 35.0 * audio_pop_mask.astype(np.float32)
        + 25.0 * in_bounce_mask.astype(np.float32)
        + 25.0 * player_mask.astype(np.float32)
        - 40.0 * point_over_bounce_mask.astype(np.float32)
        - 35.0 * formation_break_mask.astype(np.float32)
        - 35.0 * retreat_dead_mask.astype(np.float32)
        - 35.0 * ball_exit_mask.astype(np.float32)
        - 30.0 * speech_mask.astype(np.float32)
        - 30.0 * idle_dead_mask.astype(np.float32)
    )
    has_neg_indicator = (
        point_over_bounce_mask
        | formation_break_mask
        | retreat_dead_mask
        | ball_exit_mask
        | speech_mask
        | idle_dead_mask
    )
    point_over_mask = has_neg_indicator & (alive_score < 15.0)
    if np.any(point_over_mask):
        has_point_over_signal = True

    has_player_mask = bool(np.any(player_mask))
    confirmed_dead_tail_mask = np.zeros(n_bins, dtype=bool)
    non_live_player_mask = (
        formation_break_mask
        | retreat_dead_mask
        | idle_dead_mask
        | point_over_bounce_mask
        | turned_away_dead_mask
    )

    # 1a) Ball trajectory rally anchors (drops dead-time tosses & trims confirmed dead tails)
    for ev in rally_events or []:
        s = max(0.0, min(dur_limit, float(ev.get("start_sec", 0.0))))
        e = max(s, min(dur_limit, float(ev.get("end_sec", s))))
        if e - s < 0.05:
            continue
        if has_frame_obs:
            b0 = max(0, min(n_bins - 1, int(math.floor(s / step))))
            b1 = max(b0, min(n_bins - 1, int(math.ceil(e / step)) - 1))
            shots_val = ev.get("shots")
            low_shots = shots_val is None or int(shots_val) <= 1
            if (
                (e - s) < 2.2
                and int(ev.get("bounces", 0) or 0) == 0
                and low_shots
                and float(np.mean(point_over_mask[b0 : b1 + 1])) >= 0.50
                and float(np.mean(player_mask[b0 : b1 + 1])) < 0.25
            ):
                continue
            if (
                (e - s) < 1.6
                and ev.get("net_crossings") == 0
                and low_shots
                and (
                    float(np.mean(player_mask[b0 : b1 + 1])) < 0.35
                    or float(np.mean(point_over_mask[b0 : b1 + 1])) >= 0.40
                )
            ):
                continue
            dead_tail = 0
            for b in range(b1, b0 - 1, -1):
                if point_over_mask[b] and not ball_in_play_mask[b] and not in_bounce_mask[b]:
                    dead_tail += 1
                else:
                    break
            if dead_tail >= 15:
                trimmed_end = (b1 - dead_tail + 1) * step
                e = max(s + 0.3, min(e, trimmed_end))

            orig_e = e
            if (e - s) >= 4.0:
                # Check A — Confirmed double-bounce / out-bounce tail
                for t_ov in over_bounce_times:
                    if not ((s + 1.0) <= t_ov <= (e - 1.5)):
                        continue
                    hits_after = [h for h in hits if (t_ov + 0.4) <= h <= (e + 0.1)]
                    no_live_after = len(hits_after) == 0 or (
                        (e - t_ov) >= 3.0
                        and len(hits_after) <= 1
                        and not any(
                            0.0 < (hits_after[k] - hits_after[k - 1]) <= 2.2
                            for k in range(1, len(hits_after))
                        )
                    )
                    if not no_live_after:
                        continue
                    b_ov0 = max(b0, min(b1, int(math.floor((t_ov + 0.5) / step))))
                    if (
                        float(np.mean(kitchen_mask[b_ov0 : b1 + 1])) < 0.20
                        and float(np.mean(non_live_player_mask[b_ov0 : b1 + 1])) >= 0.45
                    ):
                        e = max(s + 0.3, min(e, t_ov + 0.5))
                        has_point_over_signal = True
                        break

                # Check B — Silent dead-ball toss-back / walking-back tail
                rally_hits = [h for h in hits if (s - 0.3) <= h <= (orig_e + 0.2)]
                ext_hits = [h for h in hits if (s - 0.5) <= h <= (orig_e + 0.5)]
                if len(rally_hits) >= 3:
                    live_rally_hits = [
                        h for h in rally_hits if any(0.0 < abs(h - o) <= 2.6 for o in ext_hits)
                    ]
                    if len(live_rally_hits) >= 2:
                        t_last_live = live_rally_hits[-1]
                        if (e - t_last_live) >= 3.4:
                            b_sil0 = max(b0, min(b1, int(math.floor((t_last_live + 1.2) / step))))
                            b_sil1 = max(b_sil0, min(b1, int(math.ceil(orig_e / step)) - 1))
                            if float(np.mean(kitchen_mask[b_sil0 : b_sil1 + 1])) < 0.20:
                                has_ov_in_tail = any(
                                    t_last_live <= t_ov <= orig_e for t_ov in over_bounce_times
                                )
                                pose_quiet = (not has_pose_signal) or (
                                    float(np.mean(pose_athletic_mask[b_sil0 : b_sil1 + 1])) < 0.25
                                )
                                vis_dead_tail = has_ov_in_tail or (
                                    float(np.mean(non_live_player_mask[b_sil0 : b_sil1 + 1])) >= 0.40
                                    and pose_quiet
                                )
                                if vis_dead_tail:
                                    e = max(s + 0.3, min(e, t_last_live + 1.5))
                                    has_point_over_signal = True

            if e < orig_e - 0.5:
                _mark_interval(confirmed_dead_tail_mask, e + 0.1, orig_e, step)
        _mark_interval(anchor_mask, s, e, step)
        has_ball_signal = True

    if np.any(confirmed_dead_tail_mask):
        point_over_mask = point_over_mask | confirmed_dead_tail_mask
        has_point_over_signal = True

    ball_anchor_mask = anchor_mask.copy()
    visual_evidence_mask = ball_anchor_mask | ball_in_play_mask | in_bounce_mask
    ball_reliable = has_ball_signal and (
        len(rally_events or []) >= 2 or ball_detected_pct is None or float(ball_detected_pct) >= 12.0
    )
    if visual_audio_match_active and not ball_reliable:
        visual_audio_match_active = False
        active_hits = hits

    # 1b) Choose V3 precision path (high-recall ball) vs low-recall audio-fallback path
    if ball_reliable:
        # Path 1 — High-Recall Direct Mode + PB Vision Pose Protection & Static Floor-Ball Splitting.
        pose_athletic_active = pose_athletic_mask & (~point_over_mask)
        dead_lull_mask = (
            (low_activity_mask | turned_away_dead_mask)
            & (~player_mask)
            & (~kitchen_mask)
            & (~pose_athletic_active if has_pose_signal else np.ones(n_bins, dtype=bool))
        )

        # Single-Side Dead-Ball / Serve-Prep Mask: physically dead ball stretches only
        # (baseline confinement, low-span bouncing/rolling, or silent single-side wait)
        single_side_dead_mask = np.zeros(n_bins, dtype=bool)
        if in_court_ball:
            has_audio_track = len(hits) > 0
            st_start: Optional[float] = None
            st_end: Optional[float] = None
            st_side: Optional[str] = None
            st_min_y = 0.0
            st_max_y = 0.0
            st_count = 0

            def _flush_single_side() -> None:
                if (
                    st_start is None
                    or st_end is None
                    or st_side is None
                    or st_count < 6
                    or (st_end - st_start) < 2.8
                ):
                    return
                span_dur = st_end - st_start
                is_baseline_confined = (
                    (st_max_y <= 4.4 and st_min_y >= -0.5 and (st_max_y - st_min_y) <= 3.2)
                    or (st_min_y >= 9.0 and (st_max_y - st_min_y) <= 4.5)
                )
                is_low_span = (span_dur >= 3.0) and ((st_max_y - st_min_y) <= 3.2)
                hits_inside = (
                    sum(1 for h in hits if (st_start + 0.3) <= h <= (st_end - 0.3))
                    if has_audio_track
                    else 99
                )
                is_silent_wait = has_audio_track and (span_dur >= 3.4) and (hits_inside <= 1)
                if is_baseline_confined or is_low_span or is_silent_wait:
                    _mark_interval(
                        single_side_dead_mask,
                        min(dur_limit, st_start + 0.3),
                        max(st_start + 0.3, st_end - 0.3),
                        step,
                    )

            for tb, _, ym in in_court_ball:
                side_b: Optional[str] = None
                if ym < 6.35:
                    side_b = "far"
                elif ym > 7.05:
                    side_b = "near"
                if st_start is None or st_end is None:
                    st_start = tb
                    st_end = tb
                    st_side = side_b
                    st_min_y = ym
                    st_max_y = ym
                    st_count = 1
                elif (tb - st_end) > 1.8 or (
                    side_b is not None and st_side is not None and side_b != st_side
                ):
                    _flush_single_side()
                    st_start = tb
                    st_end = tb
                    st_side = side_b
                    st_min_y = ym
                    st_max_y = ym
                    st_count = 1
                else:
                    if st_side is None and side_b is not None:
                        st_side = side_b
                    st_end = tb
                    if ym < st_min_y:
                        st_min_y = ym
                    if ym > st_max_y:
                        st_max_y = ym
                    st_count += 1
            _flush_single_side()

            # Sub-stretch baseline confinement pass (catches e.g. 55..57.9s behind baseline; protects far overhead volleys)
            bc_start: Optional[float] = None
            bc_end: Optional[float] = None
            bc_zone: Optional[str] = None
            bc_min_y = 0.0
            bc_max_y = 0.0
            bc_count = 0

            def _flush_baseline_confined() -> None:
                if (
                    bc_start is None
                    or bc_end is None
                    or bc_zone is None
                    or bc_count < 6
                    or (bc_end - bc_start) < 2.6
                ):
                    return
                span_bc = bc_max_y - bc_min_y
                if bc_zone == "far_base" and (bc_min_y < -0.5 or span_bc > 3.2):
                    return
                if bc_zone == "near_base" and span_bc > 4.5:
                    return
                _mark_interval(
                    single_side_dead_mask,
                    min(dur_limit, bc_start + 0.3),
                    max(bc_start + 0.3, bc_end - 0.7),
                    step,
                )

            for tb, _, ym in in_court_ball:
                z_b: Optional[str] = "far_base" if ym <= 4.4 else ("near_base" if ym >= 9.0 else None)
                if z_b is None:
                    _flush_baseline_confined()
                    bc_start = None
                    bc_end = None
                    bc_zone = None
                    bc_count = 0
                elif bc_start is None or bc_end is None or z_b != bc_zone or (tb - bc_end) > 1.8:
                    _flush_baseline_confined()
                    bc_start = tb
                    bc_end = tb
                    bc_zone = z_b
                    bc_min_y = ym
                    bc_max_y = ym
                    bc_count = 1
                else:
                    bc_end = tb
                    if ym < bc_min_y:
                        bc_min_y = ym
                    if ym > bc_max_y:
                        bc_max_y = ym
                    bc_count += 1
            _flush_baseline_confined()

        dead_ball_or_lull_mask = dead_lull_mask | single_side_dead_mask

        # Static floor-ball & serve-prep suppression: ignore bounces & fast ball dots inside confirmed dead lulls
        def _in_dead_lull(t_val: float) -> bool:
            bi = max(0, min(n_bins - 1, int(round(t_val / step))))
            if single_side_dead_mask[bi] or confirmed_dead_tail_mask[bi]:
                return True
            if not has_frame_obs:
                return False
            return bool(dead_ball_or_lull_mask[bi])

        eff_in_bounces = [tb for tb in in_bounce_times if not _in_dead_lull(tb)]
        eff_fast_balls = [bt for bt in fast_ball_times if not _in_dead_lull(bt)]

        def _has_net_flip_in(ls: float, le: float) -> bool:
            prev_side: Optional[str] = None
            prev_tb: Optional[float] = None
            prev_ym: Optional[float] = None
            for tb, _, ym in in_court_ball:
                if not (ls <= tb <= le and (-2.5 <= ym <= 15.0) and (ym < 6.35 or ym > 7.05)):
                    continue
                cur_side = "far" if ym < 6.35 else "near"
                if prev_side is not None and prev_tb is not None and prev_ym is not None:
                    dt_s = tb - prev_tb
                    if dt_s > 0.0 and abs(ym - prev_ym) / dt_s > 45.0:
                        # Skip impossible teleport jumps (e.g. player hand -> far neon shirt)
                        prev_side = cur_side
                        prev_tb = tb
                        prev_ym = ym
                        continue
                    if cur_side != prev_side:
                        return True
                prev_side = cur_side
                prev_tb = tb
                prev_ym = ym
            return False

        def _is_orphan_single_side_stub(st0: float, st1: float) -> bool:
            if (st1 - st0) >= 1.8:
                return False
            nx_deep = 0
            prev_side: Optional[str] = None
            prev_tb: Optional[float] = None
            prev_ym: Optional[float] = None
            for tb, _, ym in in_court_ball:
                if not (st0 <= tb <= st1 and (ym <= 5.90 or ym >= 7.50)):
                    continue
                cur_side = "far" if ym <= 5.90 else "near"
                if prev_side is not None and prev_tb is not None and prev_ym is not None:
                    dt_s = tb - prev_tb
                    if dt_s > 0.0 and abs(ym - prev_ym) / dt_s > 65.0:
                        # Skip impossible teleport transitions between pickup & background balls
                        prev_side = cur_side
                        prev_tb = tb
                        prev_ym = ym
                        continue
                    if cur_side != prev_side:
                        nx_deep += 1
                prev_side = cur_side
                prev_tb = tb
                prev_ym = ym
            hits_in_stub = sum(1 for h in hits if st0 <= h <= st1)
            if (st1 - st0) < 0.9 and hits_in_stub < 2:
                return True
            if nx_deep >= 2:
                return False
            return (hits_in_stub < 2) or (nx_deep < 2)

        def _split_interval_on_mask(
            seg_s: float,
            seg_e: float,
            mask: np.ndarray,
            min_blob_dur: float,
            min_run_dur: float,
            edge_pad: float,
            allow_net_flip: bool = False,
        ) -> List[Tuple[float, float]]:
            if (seg_e - seg_s) < min_blob_dur:
                return [(seg_s, seg_e)]
            b_scan0 = max(0, min(n_bins - 1, int(math.floor((seg_s + edge_pad) / step))))
            b_scan1 = max(b_scan0, min(n_bins - 1, int(math.ceil((seg_e - edge_pad) / step))))
            if b_scan1 <= b_scan0:
                return [(seg_s, seg_e)]
            pieces: List[Tuple[float, float]] = []
            cur_start = seg_s
            run_b0: Optional[int] = None
            for b in range(b_scan0, b_scan1 + 1):
                is_run = bool(mask[b]) and (b < b_scan1)
                if is_run:
                    if run_b0 is None:
                        run_b0 = b
                elif run_b0 is not None:
                    run_dur = (b - run_b0) * step
                    if run_dur >= min_run_dur:
                        ls = run_b0 * step
                        le = b * step
                        if allow_net_flip or not _has_net_flip_in(ls, le):
                            if ls - cur_start >= 0.5:
                                pieces.append((cur_start, ls))
                            cur_start = le
                    run_b0 = None
            if seg_e - cur_start >= 0.5:
                pieces.append((cur_start, seg_e))
            return pieces

        # Build turned-away walk-back split mask (extends up to +4.5s until live pop cadence or kitchen)
        live_pop_cadence_mask = np.zeros(n_bins, dtype=bool)
        for k in range(1, len(hits)):
            if 0.0 < (hits[k] - hits[k - 1]) <= 1.2:
                _mark_interval(
                    live_pop_cadence_mask,
                    max(0.0, hits[k - 1] - 0.2),
                    min(dur_limit, hits[k] + 0.2),
                    step,
                )

        turned_away_split_mask = turned_away_dead_mask.copy()
        if np.any(turned_away_dead_mask):
            for ts_ta, te_ta in _mask_to_intervals(turned_away_dead_mask, step, dur_limit):
                if (te_ta - ts_ta) < 0.9:
                    continue
                b_ext0 = max(0, min(n_bins - 1, int(math.floor(te_ta / step))))
                b_ext_lim = min(n_bins - 1, int(math.floor(min(dur_limit, te_ta + 4.5) / step)))
                for b in range(b_ext0, b_ext_lim + 1):
                    if (not live_pop_cadence_mask[b]) and (not kitchen_mask[b]):
                        turned_away_split_mask[b] = True
                    else:
                        break

        # Build zero-athletic lull mask (>=3.2s where pose observed players with 0 athletic stance and no live pop cadence)
        zero_athletic_lull_mask = np.zeros(n_bins, dtype=bool)
        if has_pose_signal and np.any(pose_observed_mask):
            za_cand = pose_observed_mask & (~pose_athletic_mask)
            for zs, ze in _mask_to_intervals(za_cand, step, dur_limit):
                if (ze - zs) < 3.2:
                    continue
                z_lo, z_hi = zs + 0.2, ze - 0.2
                z_hits = [h for h in hits if z_lo <= h <= z_hi]
                has_live_cadence = any(
                    0.0 < (z_hits[k] - z_hits[k - 1]) <= 1.1 for k in range(1, len(z_hits))
                )
                if not has_live_cadence:
                    _mark_interval(zero_athletic_lull_mask, z_lo, z_hi, step)

        split_dead_barrier = turned_away_split_mask | zero_athletic_lull_mask
        if np.any(split_dead_barrier):
            point_over_mask = point_over_mask | split_dead_barrier
            dead_ball_or_lull_mask = dead_ball_or_lull_mask | split_dead_barrier
            eff_in_bounces = [tb for tb in in_bounce_times if not _in_dead_lull(tb)]
            eff_fast_balls = [bt for bt in fast_ball_times if not _in_dead_lull(bt)]

        # Internal Dead-Pause Splitter: strip/split single-side serve-prep ball-bouncing & dead lulls
        raw_base_intervals = _mask_to_intervals(ball_anchor_mask, step, dur_limit)
        base_intervals: List[Tuple[float, float]] = []
        for s_iv, e_iv in raw_base_intervals:
            cur_s, cur_e = s_iv, e_iv
            modified_by_ss = False
            if np.any(single_side_dead_mask):
                b0_trim = max(0, min(n_bins - 1, int(math.floor(cur_s / step))))
                b1_trim = max(b0_trim, min(n_bins - 1, int(math.ceil(cur_e / step)) - 1))
                while b0_trim <= b1_trim and single_side_dead_mask[b0_trim]:
                    b0_trim += 1
                while b1_trim >= b0_trim and single_side_dead_mask[b1_trim]:
                    b1_trim -= 1
                if b0_trim > b1_trim:
                    continue
                new_s = max(cur_s, b0_trim * step)
                new_e = min(cur_e, (b1_trim + 1) * step)
                if new_s > cur_s + 1e-6 or new_e < cur_e - 1e-6:
                    modified_by_ss = True
                    cur_s, cur_e = new_s, new_e

            ss_pieces = _split_interval_on_mask(
                cur_s, cur_e, single_side_dead_mask, min_blob_dur=5.0, min_run_dur=2.0, edge_pad=0.0
            )
            if len(ss_pieces) > 1:
                modified_by_ss = True

            ta_pieces: List[Tuple[float, float]] = []
            for ps, pe in ss_pieces:
                if np.any(turned_away_split_mask):
                    sub = _split_interval_on_mask(
                        ps, pe, turned_away_split_mask, min_blob_dur=6.0, min_run_dur=1.0, edge_pad=0.5, allow_net_flip=True
                    )
                    if len(sub) > 1:
                        modified_by_ss = True
                    ta_pieces.extend(sub)
                else:
                    ta_pieces.append((ps, pe))

            za_pieces: List[Tuple[float, float]] = []
            for ps, pe in ta_pieces:
                if np.any(zero_athletic_lull_mask):
                    sub = _split_interval_on_mask(
                        ps, pe, zero_athletic_lull_mask, min_blob_dur=8.0, min_run_dur=3.0, edge_pad=0.5, allow_net_flip=True
                    )
                    if len(sub) > 1:
                        modified_by_ss = True
                    za_pieces.extend(sub)
                else:
                    za_pieces.append((ps, pe))

            pose_dead_split_mask = (
                pose_dead_mask & (~audio_pop_mask) & (~kitchen_mask) & (~pose_athletic_active)
                if has_pose_signal
                else np.zeros(n_bins, dtype=bool)
            )
            pose_pieces: List[Tuple[float, float]] = []
            for ps, pe in za_pieces:
                if np.any(pose_dead_split_mask):
                    sub = _split_interval_on_mask(
                        ps, pe, pose_dead_split_mask, min_blob_dur=6.0, min_run_dur=1.4, edge_pad=0.5, allow_net_flip=False
                    )
                    if len(sub) > 1:
                        modified_by_ss = True
                    pose_pieces.extend(sub)
                else:
                    pose_pieces.append((ps, pe))

            for ps, pe in pose_pieces:
                if has_frame_obs:
                    lull_pieces = _split_interval_on_mask(
                        ps, pe, dead_lull_mask, min_blob_dur=12.0, min_run_dur=2.2, edge_pad=2.0
                    )
                else:
                    lull_pieces = [(ps, pe)]
                for ls, le in lull_pieces:
                    if modified_by_ss and _is_orphan_single_side_stub(ls, le):
                        continue
                    if le - ls >= 0.5:
                        base_intervals.append((ls, le))

        direct_intervals: List[Tuple[float, float]] = []
        for s_iv, e_iv in base_intervals:
            ext_e = e_iv
            if eff_in_bounces:
                for tb in eff_in_bounces:
                    if e_iv < tb <= min(dur_limit, e_iv + 1.4):
                        if not _has_point_over_barrier(point_over_mask, e_iv, tb, step):
                            cand_e = min(dur_limit, tb + 0.4)
                            if cand_e > ext_e:
                                ext_e = cand_e
                                has_bounce_signal = True
            if eff_fast_balls:
                fast_cap = min(dur_limit, e_iv + 2.2)
                for bt in eff_fast_balls:
                    if bt <= ext_e:
                        continue
                    if bt > ext_e + 1.6 or bt > fast_cap:
                        break
                    if not _has_point_over_barrier(point_over_mask, ext_e, bt, step):
                        ext_e = min(fast_cap, bt)
                        has_ball_signal = True
            if np.any(kitchen_mask):
                b_start = max(0, min(n_bins - 1, int(math.floor(ext_e / step))))
                b_limit = max(
                    b_start,
                    min(n_bins - 1, int(math.floor(min(dur_limit, ext_e + 1.8) / step))),
                )
                last_k = -1
                gap_k = 0
                for b in range(b_start, b_limit + 1):
                    if point_over_mask[b]:
                        break
                    if kitchen_mask[b]:
                        last_k = b
                        gap_k = 0
                    else:
                        gap_k += 1
                        if gap_k > 3:
                            break
                if last_k >= b_start:
                    cand_k = min(dur_limit, (last_k + 1) * step)
                    if cand_k > ext_e:
                        ext_e = cand_k
                        has_player_signal = True
            # Pose-protected blurry-ball continuation (stays alive when athletes stay crouched/swinging)
            if has_pose_signal or np.any(player_burst_mask):
                pose_live_cue = (
                    (pose_athletic_active | kitchen_mask)
                    if has_pose_signal
                    else player_burst_mask
                )
                b_p_start = max(0, min(n_bins - 1, int(math.floor(ext_e / step))))
                p_cap_t = min(dur_limit, ext_e + 9.0, e_iv + 10.0)
                b_p_limit = max(b_p_start, min(n_bins - 1, int(math.floor(p_cap_t / step))))
                last_p = -1
                over_run = 0
                dead_run = 0
                retreat_run = 0
                ss_run = 0
                quiet_run = 0
                for b in range(b_p_start, b_p_limit + 1):
                    if point_over_mask[b]:
                        over_run += 1
                        if over_run >= 4:
                            break
                    else:
                        over_run = 0
                    if retreat_dead_mask[b]:
                        retreat_run += 1
                        if retreat_run >= 4:
                            break
                    else:
                        retreat_run = 0
                    if single_side_dead_mask[b]:
                        ss_run += 1
                        if ss_run >= 4:
                            break
                    else:
                        ss_run = 0
                    if pose_dead_mask[b] and low_activity_mask[b]:
                        dead_run += 1
                        if dead_run >= 8:
                            break
                    else:
                        dead_run = 0
                    if pose_live_cue[b]:
                        last_p = b
                        quiet_run = 0
                    else:
                        quiet_run += 1
                        if quiet_run >= 5:
                            break
                if last_p >= b_p_start:
                    cand_p = min(dur_limit, (last_p + 1) * step)
                    if cand_p > ext_e:
                        ext_e = cand_p
                        if has_pose_signal:
                            has_pose_used = True
                        has_player_signal = True
            # Prevent post_pad=1.3 from spilling into confirmed single_side_dead_mask
            if np.any(single_side_dead_mask):
                b_ss0 = max(0, min(n_bins - 1, int(math.floor(ext_e / step))))
                b_ss1 = max(b_ss0, min(n_bins - 1, int(math.floor(min(dur_limit, ext_e + 0.4) / step))))
                if bool(np.any(single_side_dead_mask[b_ss0 : b_ss1 + 1])):
                    ext_e = max(s_iv + 0.5, ext_e - 0.7)
            direct_intervals.append((s_iv, ext_e))

        # Ball-Blackout Live-Rally Recovery (pose engaged/athletic + burst + sparse ball + audio pop cluster)
        if has_pose_signal and has_frame_obs and len(hits) >= 2:
            hard_dead_bo = (
                point_over_bounce_mask
                | retreat_dead_mask
                | speech_mask
                | idle_dead_mask
                | single_side_dead_mask
                | pose_dead_mask
                | turned_away_dead_mask
                | confirmed_dead_tail_mask
            )
            blackout_cand = (
                (~ball_anchor_mask)
                & (~hard_dead_bo)
                & (pose_engaged_mask | kitchen_mask)
                & (player_mask | raw_player_active_mask | raw_player_burst_mask)
            )
            if np.any(blackout_cand):
                bc_bridged = blackout_cand.copy()
                gap_run = 0
                in_on = False
                for b in range(n_bins):
                    if blackout_cand[b]:
                        if in_on and 0 < gap_run <= 6:
                            bc_bridged[b - gap_run : b] = True
                        in_on = True
                        gap_run = 0
                    elif in_on:
                        gap_run += 1
                min_bo_hits = 3 if noisy_audio_venue else 2
                recovered_any = False
                for bs, be in _mask_to_intervals(bc_bridged, step, dur_limit):
                    if (be - bs) < 1.8:
                        continue
                    ball_pts_in = sum(1 for tb, _, _ in in_court_ball if bs <= tb <= be)
                    if ball_pts_in > 3:
                        continue
                    hits_in = sorted(h for h in hits if (bs - 0.5) <= h <= (be + 0.5))
                    if len(hits_in) < min_bo_hits:
                        continue
                    if not any(
                        (hits_in[k] - hits_in[k - 1]) <= 1.6 for k in range(1, len(hits_in))
                    ):
                        continue
                    b0_bo = max(0, min(n_bins - 1, int(math.floor(bs / step))))
                    b1_bo = max(b0_bo, min(n_bins - 1, int(math.ceil(be / step)) - 1))
                    if not bool(np.any(raw_player_burst_mask[b0_bo : b1_bo + 1])):
                        continue
                    if float(np.mean(pose_athletic_mask[b0_bo : b1_bo + 1])) < 0.30:
                        continue
                    rec_s = max(0.0, min(bs, hits_in[0]))
                    rec_e = min(dur_limit, max(be, hits_in[-1]))
                    direct_intervals.append((rec_s, rec_e))
                    recovered_any = True
                if recovered_any:
                    direct_intervals.sort(key=lambda iv: iv[0])
                    has_pose_used = True
                    has_player_signal = True
                    has_audio_signal = True

            # Conservative clip-start & strong-athletic missed-rally recovery
            extra_recovered = False
            if dur_limit >= 5.0:
                b_init_chk = min(n_bins - 1, int(math.floor(2.0 / step)))
                b_init_15 = max(1, min(n_bins, int(1.5 / step)))
                if (
                    not bool(np.any(ball_anchor_mask[: b_init_chk + 1]))
                    and float(np.mean(pose_athletic_mask[:b_init_15])) >= 0.55
                    and not bool(np.any(turned_away_dead_mask[:b_init_15]))
                ):
                    b_last = 0
                    for b in range(min(n_bins, int(2.5 / step))):
                        if turned_away_dead_mask[b]:
                            break
                        if pose_athletic_mask[b]:
                            b_last = b
                    if (b_last + 1) * step >= 1.0:
                        direct_intervals.append((0.0, min(dur_limit, (b_last + 1) * step)))
                        extra_recovered = True

            hard_dead_ath = (
                point_over_bounce_mask
                | retreat_dead_mask
                | speech_mask
                | single_side_dead_mask
                | pose_dead_mask
                | turned_away_dead_mask
                | confirmed_dead_tail_mask
            )
            ath_unanch = (~ball_anchor_mask) & (~hard_dead_ath) & pose_athletic_mask
            if np.any(ath_unanch):
                ath_bridged = ath_unanch.copy()
                gap_a = 0
                in_a = False
                for b in range(n_bins):
                    if ath_unanch[b]:
                        if in_a and 0 < gap_a <= 4:
                            ath_bridged[b - gap_a : b] = True
                        in_a = True
                        gap_a = 0
                    elif in_a:
                        gap_a += 1
                for as_, ae in _mask_to_intervals(ath_bridged, step, dur_limit):
                    if (ae - as_) < 2.0:
                        continue
                    if any(min(ae, ie) - max(as_, is_) > 0.2 for is_, ie in direct_intervals):
                        continue
                    b0_a = max(0, min(n_bins - 1, int(math.floor(as_ / step))))
                    b1_a = max(b0_a, min(n_bins - 1, int(math.ceil(ae / step)) - 1))
                    if (
                        bool(np.any(single_side_dead_mask[b0_a : b1_a + 1]))
                        or float(np.mean(pose_dead_mask[b0_a : b1_a + 1])) >= 0.25
                        or float(np.mean(turned_away_dead_mask[b0_a : b1_a + 1])) >= 0.15
                    ):
                        continue
                    if float(np.mean(pose_athletic_mask[b0_a : b1_a + 1])) < 0.70:
                        continue
                    hits_a = sorted(h for h in hits if (as_ - 0.5) <= h <= (ae + 0.5))
                    if len(hits_a) < 2 or not any(
                        (hits_a[k] - hits_a[k - 1]) <= 1.6 for k in range(1, len(hits_a))
                    ):
                        continue
                    direct_intervals.append((as_, ae))
                    extra_recovered = True
                    has_audio_signal = True
            if extra_recovered:
                direct_intervals.sort(key=lambda iv: iv[0])
                has_pose_used = True
                has_player_signal = True

        dead_state_mask = formation_break_mask | idle_dead_mask | retreat_dead_mask
        hard_dead_merge = (
            point_over_bounce_mask
            | retreat_dead_mask
            | idle_dead_mask
            | single_side_dead_mask
            | turned_away_dead_mask
            | split_dead_barrier
            | confirmed_dead_tail_mask
        )
        merged_intervals: List[Tuple[float, float]] = []
        for s_iv, e_iv in direct_intervals:
            if merged_intervals:
                prev_s, prev_e = merged_intervals[-1]
                gap = s_iv - prev_e
                if 0.0 < gap <= 2.5:
                    b0 = max(0, min(n_bins - 1, int(math.floor(prev_e / step))))
                    b1 = max(b0, min(n_bins - 1, int(math.ceil(s_iv / step)) - 1))
                    blocked_by_hard_dead = bool(np.any(hard_dead_merge[b0 : b1 + 1]))
                    blocked_by_po = _has_point_over_barrier(
                        point_over_mask, prev_e, s_iv, step
                    ) and not bool(np.any(audio_pop_mask[b0 : b1 + 1]))
                    if not blocked_by_hard_dead and not blocked_by_po:
                        if bool(np.any(kitchen_mask[b0 : b1 + 1])) or (
                            has_frame_obs
                            and float(np.mean(dead_state_mask[b0 : b1 + 1])) < 0.45
                            and float(np.mean(player_mask[b0 : b1 + 1])) >= 0.35
                        ) or (
                            bool(np.any(audio_pop_mask[b0 : b1 + 1]))
                            and bool(np.any(raw_player_burst_mask[b0 : b1 + 1]))
                        ):
                            merged_intervals[-1] = (prev_s, max(prev_e, e_iv))
                            has_player_signal = True
                            continue
            merged_intervals.append((s_iv, e_iv))
    else:
        # Path 2 — Low-Recall / Audio-Fallback Mode (sparse 640px outdoor/diagonal < 12% recall)
        def _mark_audio_cluster_fallback(cluster_hits: List[float]) -> None:
            nonlocal has_audio_signal, has_pose_used
            if len(cluster_hits) < 2:
                return
            c_start, c_end = cluster_hits[0], cluster_hits[-1]
            b0 = max(0, min(n_bins - 1, int(math.floor(c_start / step))))
            b1 = max(b0, min(n_bins - 1, int(math.ceil(c_end / step)) - 1))
            if bool(np.any(ball_anchor_mask[b0 : b1 + 1])):
                _mark_interval(anchor_mask, c_start, c_end, step)
                has_audio_signal = True
                return
            pose_engaged_here = has_pose_signal and float(np.mean(pose_athletic_mask[b0 : b1 + 1])) >= 0.50
            if has_frame_obs:
                min_hits = 2 if (ball_detected_pct is not None and float(ball_detected_pct) < 20.0) else 3
                if len(cluster_hits) < min_hits:
                    return
                if float(np.mean(point_over_mask[b0 : b1 + 1])) >= 0.25 and not pose_engaged_here:
                    return
                if has_player_mask:
                    if float(np.mean(player_mask[b0 : b1 + 1])) < 0.40 and not pose_engaged_here:
                        return
                elif float(np.mean(frame_observed_mask[b0 : b1 + 1])) >= 0.50 and not pose_engaged_here:
                    return
            else:
                if float(np.mean(point_over_mask[b0 : b1 + 1])) >= 0.40:
                    return
            if pose_engaged_here:
                # Extend up to +3.0s while athletic pose continues cleanly without dead barrier
                b_ext = b1
                b_lim = min(n_bins - 1, int(math.floor(min(dur_limit, c_end + 3.0) / step)))
                for b in range(b1 + 1, b_lim + 1):
                    if pose_athletic_mask[b] and not turned_away_dead_mask[b]:
                        b_ext = b
                    else:
                        break
                c_end = max(c_end, min(dur_limit, (b_ext + 1) * step))
                has_pose_used = True
            _mark_interval(anchor_mask, c_start, c_end, step)
            has_audio_signal = True

        # Clip-start mid-rally pose recovery (when video starts mid-point at t=0 with strong athletic pose)
        if has_pose_signal and dur_limit >= 5.0:
            b_init_end = min(n_bins - 1, int(math.floor(2.0 / step)))
            if (
                not bool(np.any(anchor_mask[: b_init_end + 1]))
                and float(np.mean(pose_athletic_mask[: min(n_bins, int(1.5 / step))])) >= 0.50
            ):
                b_last_ath = 0
                for b in range(min(n_bins, int(3.0 / step))):
                    if pose_athletic_mask[b] and not turned_away_dead_mask[b]:
                        b_last_ath = b
                if b_last_ath >= int(1.0 / step):
                    _mark_interval(anchor_mask, 0.0, min(dur_limit, (b_last_ath + 1) * step), step)
                    has_pose_used = True

        if len(active_hits) >= 2:
            cluster_dead_barrier = turned_away_dead_mask | pose_dead_mask | point_over_mask
            cluster: List[float] = [active_hits[0]]
            for h in active_hits[1:]:
                gap_h = h - cluster[-1]
                blocked_h = False
                if gap_h > 1.8:
                    bp0 = max(0, min(n_bins - 1, int(math.floor(cluster[-1] / step))))
                    bp1 = max(bp0, min(n_bins - 1, int(math.ceil(h / step)) - 1))
                    if bool(np.any(cluster_dead_barrier[bp0 : bp1 + 1])):
                        blocked_h = True
                if gap_h <= 3.2 and not blocked_h:
                    cluster.append(h)
                else:
                    _mark_audio_cluster_fallback(cluster)
                    cluster = [h]
            _mark_audio_cluster_fallback(cluster)

        active_mask = anchor_mask.copy()
        for _ in range(3):
            loop_changed = False
            if active_hits and np.any(active_mask):
                for s_iv, e_iv in _mask_to_intervals(active_mask, step, dur_limit):
                    cur_end = e_iv
                    for h in active_hits:
                        if cur_end < h <= cur_end + 3.4 and not _has_point_over_barrier(point_over_mask, cur_end, h, step):
                            _mark_interval(active_mask, cur_end, h, step)
                            cur_end = min(dur_limit, h)
                            has_audio_signal = True
                            loop_changed = True
            if ball_in_play_times and np.any(active_mask):
                for s_iv, e_iv in _mask_to_intervals(active_mask, step, dur_limit):
                    cur_end = e_iv
                    for bt in ball_in_play_times:
                        if cur_end < bt <= cur_end + 2.2 and not _has_point_over_barrier(point_over_mask, cur_end, bt, step):
                            _mark_interval(active_mask, cur_end, bt, step)
                            cur_end = min(dur_limit, bt)
                            has_ball_signal = True
                            loop_changed = True
            if has_player_mask and np.any(active_mask):
                intervals = _mask_to_intervals(active_mask, step, dur_limit)
                for (_, e1), (s2, _) in zip(intervals[:-1], intervals[1:]):
                    gap = s2 - e1
                    if 0.0 < gap <= 3.6 and not _has_point_over_barrier(point_over_mask, e1, s2, step):
                        b0 = max(0, min(n_bins - 1, int(math.floor(e1 / step))))
                        b1 = max(b0, min(n_bins - 1, int(math.ceil(s2 / step)) - 1))
                        if float(np.mean(player_mask[b0 : b1 + 1])) >= 0.65:
                            _mark_interval(active_mask, e1, s2, step)
                            has_player_signal = True
                            loop_changed = True
            if not loop_changed:
                break

        raw_intervals = _mask_to_intervals(active_mask, step, dur_limit)
        merged_intervals = []
        for s_iv, e_iv in raw_intervals:
            if (
                merged_intervals
                and (s_iv - merged_intervals[-1][1]) <= 2.0
                and not _has_point_over_barrier(point_over_mask, merged_intervals[-1][1], s_iv, step)
            ):
                merged_intervals[-1] = (merged_intervals[-1][0], max(merged_intervals[-1][1], e_iv))
            else:
                merged_intervals.append((s_iv, e_iv))

    # Serve-launch anchor snapping (trims pre-serve bouncing so pre_pad=1.0 lands right before serve)
    serve_anchors_found = 0
    fused_rallies: List[Dict[str, Any]] = []
    for s, e in merged_intervals:
        dur = max(0.0, e - s)
        if dur < 0.25:
            continue
        b_pre_lo = max(0, min(n_bins - 1, int(math.floor(max(0.0, s - 3.0) / step))))
        b_pre_hi = max(b_pre_lo, min(n_bins - 1, int(math.ceil(min(e, s + 2.0) / step)) - 1))
        has_preserve_near_start = bool(np.any(pre_serve_mask[b_pre_lo : b_pre_hi + 1]))

        if has_preserve_near_start:
            # Find candidate serve strike times from shot_times, matched_hits, or fast ball launch
            cand_strikes: List[float] = []
            for ev in rally_events or []:
                if not isinstance(ev, dict):
                    continue
                ev_s = float(ev.get("start_sec", -1.0))
                ev_e = float(ev.get("end_sec", ev_s))
                if ev_e < s - 0.5 or ev_s > e + 0.5:
                    continue
                for st in ev.get("shot_times") or []:
                    try:
                        tv = float(st)
                        if s <= tv <= min(e - 0.3, s + 2.8):
                            cand_strikes.append(tv)
                    except (TypeError, ValueError):
                        continue
            for mh in matched_hits:
                if max(0.0, s - 0.6) <= mh <= min(e - 0.3, s + 2.8):
                    cand_strikes.append(mh)
            for idx_b in range(1, len(in_court_ball)):
                t_p, x_p, y_p = in_court_ball[idx_b - 1]
                t_c, x_c, y_c = in_court_ball[idx_b]
                if t_c < s or t_c > min(e - 0.3, s + 2.8):
                    continue
                dt_l = t_c - t_p
                if 0.03 <= dt_l <= 0.45 and math.hypot(x_c - x_p, y_c - y_p) / dt_l >= 3.0:
                    cand_strikes.append(t_p)

            if cand_strikes:
                bs_s = max(0, min(n_bins - 1, int(math.floor(s / step))))
                bs_e = max(bs_s, min(n_bins - 1, int(math.ceil(min(e, s + 2.8) / step)) - 1))
                starts_in_preserve = bool(pre_serve_mask[bs_s]) or (
                    float(np.mean(pre_serve_mask[bs_s : min(bs_e, bs_s + 5) + 1])) >= 0.4
                )
                in_window = sorted(tv for tv in cand_strikes if s <= tv <= min(e - 0.3, s + 2.8))
                pre_window = sorted(tv for tv in cand_strikes if max(0.0, s - 0.6) <= tv < s)
                if starts_in_preserve and in_window:
                    # Prefer first strike after pre_serve_mask clears, else earliest strike
                    snapped = in_window[0]
                    for tv in in_window:
                        b_tv = max(0, min(n_bins - 1, int(round(tv / step))))
                        if not pre_serve_mask[b_tv]:
                            snapped = tv
                            break
                    s = snapped
                    serve_anchors_found += 1
                elif pre_window:
                    s = pre_window[-1]
                    serve_anchors_found += 1

        dur = max(0.0, e - s)
        if dur < 0.25:
            continue
        fused_rallies.append(
            {
                "index": len(fused_rallies) + 1,
                "start_sec": round(s, 2),
                "end_sec": round(e, 2),
                "duration_sec": round(dur, 2),
            }
        )

    if has_ball_signal:
        signals_used.append("ball")
    if has_audio_signal:
        signals_used.append("audio")
    if has_player_signal:
        signals_used.append("player_motion")

    indicators_used = list(signals_used)
    if has_bounce_signal:
        indicators_used.append("in_bounce")
    if np.any(player_mask):
        indicators_used.append("court_stance")
    if has_point_over_signal:
        indicators_used.append("point_over_gate")
    if visual_audio_match_active:
        indicators_used.append("visual_audio_match")
    if serve_anchors_found > 0:
        indicators_used.append("serve_anchor")
    if np.any(retreat_dead_mask):
        indicators_used.append("net_retreat_gate")
    if has_pose_used:
        indicators_used.append("pose_posture")

    fusion_info = {
        "signals_used": signals_used,
        "audio_hits_detected": int(len(hits)),
        "matched_audio_hits": int(len(matched_hits)),
        "serve_anchors_found": int(serve_anchors_found),
        "indicators_used": indicators_used,
        "bounces_used": int(len(in_bounce_times) + len(over_bounce_times)),
    }
    return fused_rallies, fusion_info


def build_highlight_segments(
    rally_events: Sequence[Dict[str, Any]],
    duration_sec: float,
    pre_pad: float = 1.5,
    post_pad: float = 2.8,
    merge_gap: float = 2.2,
    source_rallies: Optional[Sequence[Dict[str, Any]]] = None,
) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, float]]]:
    """Pad, merge, and map rally events into contiguous highlight reel segments.

    Returns (segments, rally_reel_map) where rally_reel_map maps stringified
    rally indices (e.g. "1") to {"reel_start_sec": ..., "reel_end_sec": ...}.
    When source_rallies is provided, rally_reel_map maps every original rally index
    onto the fused segments.
    """
    dur_limit = float(duration_sec or 0.0)
    if not rally_events or dur_limit <= 0.0:
        return [], {}

    padded: List[Dict[str, Any]] = []
    for pos, ev in enumerate(rally_events):
        rally_idx = int(ev.get("index", pos + 1))
        raw_start = max(0.0, min(dur_limit, float(ev.get("start_sec", 0.0))))
        raw_end = max(raw_start, min(dur_limit, float(ev.get("end_sec", raw_start))))
        if raw_end - raw_start < 0.05:
            continue
        pad_start = max(0.0, raw_start - float(pre_pad))
        pad_end = min(dur_limit, raw_end + float(post_pad))
        padded.append(
            {
                "pad_start": pad_start,
                "pad_end": pad_end,
                "rallies": [(rally_idx, raw_start, raw_end)],
            }
        )

    if not padded:
        return [], {}

    padded.sort(key=lambda item: (item["pad_start"], item["pad_end"]))

    merged: List[Dict[str, Any]] = [
        {
            "start": padded[0]["pad_start"],
            "end": padded[0]["pad_end"],
            "rallies": list(padded[0]["rallies"]),
        }
    ]
    for item in padded[1:]:
        cur = merged[-1]
        if (item["pad_start"] - cur["end"]) < float(merge_gap):
            cur["end"] = max(cur["end"], item["pad_end"])
            cur["rallies"].extend(item["rallies"])
        else:
            merged.append(
                {
                    "start": item["pad_start"],
                    "end": item["pad_end"],
                    "rallies": list(item["rallies"]),
                }
            )

    segments: List[Dict[str, Any]] = []
    raw_bounds: List[Tuple[float, float, float, float]] = []
    rally_reel_map: Dict[str, Dict[str, float]] = {}
    reel_cursor = 0.0

    for seg in merged:
        s = float(seg["start"])
        e = float(seg["end"])
        seg_dur = max(0.0, e - s)
        if seg_dur < 0.05:
            continue
        reel_start = reel_cursor
        reel_end = reel_cursor + seg_dur
        reel_cursor = reel_end

        rally_indices: List[int] = []
        if source_rallies is None:
            for r_idx, r_start, r_end in seg["rallies"]:
                rally_indices.append(r_idx)
                r_reel_start = max(reel_start, min(reel_end, reel_start + (r_start - s)))
                r_reel_end = max(r_reel_start, min(reel_end, reel_start + (r_end - s)))
                rally_reel_map[str(r_idx)] = {
                    "reel_start_sec": round(r_reel_start, 2),
                    "reel_end_sec": round(r_reel_end, 2),
                }

        raw_bounds.append((s, e, reel_start, reel_end))
        segments.append(
            {
                "index": len(segments) + 1,
                "start_sec": round(s, 2),
                "end_sec": round(e, 2),
                "duration_sec": round(seg_dur, 2),
                "reel_start_sec": round(reel_start, 2),
                "reel_end_sec": round(reel_end, 2),
                "rally_indices": rally_indices,
            }
        )

    if source_rallies is not None and segments:
        for pos, ev in enumerate(source_rallies):
            r_idx = int(ev.get("index", pos + 1))
            r_start = max(0.0, min(dur_limit, float(ev.get("start_sec", 0.0))))
            r_end = max(r_start, min(dur_limit, float(ev.get("end_sec", r_start))))
            best_seg_i = 0
            best_overlap = -1.0
            best_dist = float("inf")
            for seg_i, (s, e, _, _) in enumerate(raw_bounds):
                overlap = min(e, r_end) - max(s, r_start)
                if overlap > best_overlap:
                    best_overlap = overlap
                    best_seg_i = seg_i
                dist = min(abs(r_start - s), abs(r_end - e))
                if best_overlap <= 0.0 and dist < best_dist:
                    best_dist = dist
                    if overlap >= 0.0 or best_overlap < 0.0:
                        best_seg_i = seg_i

            s, e, reel_start, reel_end = raw_bounds[best_seg_i]
            if r_idx not in segments[best_seg_i]["rally_indices"]:
                segments[best_seg_i]["rally_indices"].append(r_idx)
            r_reel_start = max(reel_start, min(reel_end, reel_start + (r_start - s)))
            r_reel_end = max(r_reel_start, min(reel_end, reel_start + (r_end - s)))
            rally_reel_map[str(r_idx)] = {
                "reel_start_sec": round(r_reel_start, 2),
                "reel_end_sec": round(r_reel_end, 2),
            }

    return segments, rally_reel_map


def probe_has_audio(ffmpeg_bin: str, input_path: str) -> bool:
    """Check whether input_path contains an audio stream via ffmpeg -hide_banner -i."""
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-i", input_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=15,
        )
        return "Audio:" in (proc.stderr or "")
    except Exception:
        return False


def _normalize_segments(
    segments: Sequence[Any],
    duration_sec: float,
) -> List[Dict[str, Any]]:
    """Normalize segment dicts or (start, end) pairs and compute cumulative reel times."""
    dur_limit = float(duration_sec or 0.0)
    normalized: List[Dict[str, Any]] = []
    reel_cursor = 0.0

    for idx_0, seg in enumerate(segments):
        if isinstance(seg, dict):
            s = float(seg.get("start_sec", 0.0))
            e = float(seg.get("end_sec", 0.0))
            raw_indices = seg.get("rally_indices")
            if isinstance(raw_indices, (list, tuple)) and len(raw_indices) > 0:
                rally_indices = [int(x) for x in raw_indices]
            elif "rally_indices" in seg:
                rally_indices = []
            else:
                rally_indices = [int(seg.get("index", idx_0 + 1))]
        elif isinstance(seg, (list, tuple)) and len(seg) >= 2:
            s = float(seg[0])
            e = float(seg[1])
            rally_indices = [idx_0 + 1]
        else:
            continue

        s = max(0.0, s)
        if dur_limit > 0.0:
            s = min(dur_limit, s)
            e = min(dur_limit, e)
        if e - s < 0.05:
            continue

        seg_dur = e - s
        reel_start = reel_cursor
        reel_end = reel_cursor + seg_dur
        reel_cursor = reel_end

        normalized.append(
            {
                "index": len(normalized) + 1,
                "start_sec": round(s, 2),
                "end_sec": round(e, 2),
                "duration_sec": round(seg_dur, 2),
                "reel_start_sec": round(reel_start, 2),
                "reel_end_sec": round(reel_end, 2),
                "rally_indices": rally_indices,
                "_raw_start": s,
                "_raw_end": e,
            }
        )

    return normalized


def _build_filter_script(segments: Sequence[Dict[str, Any]], use_audio: bool) -> str:
    """Build an FFmpeg filter script concatenating trimmed video and micro-faded audio clips."""
    lines: List[str] = []
    concat_inputs: List[str] = []

    for i, seg in enumerate(segments):
        s = float(seg["_raw_start"])
        e = float(seg["_raw_end"])
        seg_dur = max(0.0, e - s)
        lines.append(f"[0:v]trim=start={s:.3f}:end={e:.3f},setpts=PTS-STARTPTS[v{i}];")
        concat_inputs.append(f"[v{i}]")
        if use_audio:
            fade_d = round(min(0.12, seg_dur / 4.0), 3)
            out_st = round(max(0.0, seg_dur - fade_d), 3)
            if fade_d >= 0.005:
                lines.append(
                    f"[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS,"
                    f"afade=t=in:st=0:d={fade_d:.3f},afade=t=out:st={out_st:.3f}:d={fade_d:.3f}[a{i}];"
                )
            else:
                lines.append(f"[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{i}];")
            concat_inputs.append(f"[a{i}]")

    n = len(segments)
    if use_audio:
        lines.append(f"{''.join(concat_inputs)}concat=n={n}:v=1:a=1[outv][outa]")
    else:
        lines.append(f"{''.join(concat_inputs)}concat=n={n}:v=1:a=0[outv]")

    return "\n".join(lines) + "\n"


def _run_ffmpeg_highlight(
    ffmpeg_bin: str,
    input_path: str,
    output_path: str,
    segments: Sequence[Dict[str, Any]],
    use_audio: bool,
    threads: int,
) -> Tuple[bool, str]:
    """Execute FFmpeg with a filter script file and always clean up the temp script."""
    script_text = _build_filter_script(segments, use_audio=use_audio)
    out_dir = os.path.dirname(os.path.abspath(output_path))
    os.makedirs(out_dir, exist_ok=True)

    script_path: Optional[str] = None
    try:
        fd, script_path = tempfile.mkstemp(
            prefix="hl_filter_", suffix=".ffscript", dir=out_dir
        )
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(script_text)

        # FFmpeg 7.0+ / 9.x uses -/filter_complex <file>; older FFmpeg uses -filter_complex_script <file>
        last_err = ""
        for filter_flag in ("-/filter_complex", "-filter_complex_script"):
            cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-i",
                input_path,
                filter_flag,
                script_path,
                "-map",
                "[outv]",
            ]
            if use_audio:
                cmd.extend(["-map", "[outa]"])
            cmd.extend(
                [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "22",
                    "-pix_fmt",
                    "yuv420p",
                ]
            )
            if use_audio:
                cmd.extend(["-c:a", "aac", "-b:a", "128k"])
            else:
                cmd.append("-an")
            cmd.extend(
                [
                    "-movflags",
                    "+faststart",
                    "-threads",
                    str(max(1, int(threads))),
                    output_path,
                ]
            )

            proc = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=600,
            )
            if proc.returncode == 0:
                if not os.path.isfile(output_path) or os.path.getsize(output_path) <= 0:
                    return False, "ffmpeg produced empty output"
                return True, ""

            stderr_text = proc.stderr or ""
            err_tail = stderr_text.strip().splitlines()[-6:]
            last_err = " | ".join(err_tail) or f"ffmpeg exited with {proc.returncode}"
            if "Unrecognized option" in stderr_text or "Option not found" in stderr_text:
                continue
            return False, last_err

        return False, last_err
    except Exception as exc:
        return False, str(exc)
    finally:
        if script_path and os.path.exists(script_path):
            try:
                os.remove(script_path)
            except OSError:
                pass


def render_highlight_reel(
    ffmpeg_bin: str,
    input_path: str,
    output_path: str,
    segments: Sequence[Any],
    duration_sec: float,
    keep_audio: bool = True,
    threads: int = 4,
    enabled: bool = True,
    rally_reel_map: Optional[Dict[str, Dict[str, float]]] = None,
    fusion_info: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Render Highlights.mp4 via FFmpeg filter script and return highlight metadata."""
    filename = os.path.basename(output_path) or "Highlights.mp4"
    orig_dur = round(max(0.0, float(duration_sec or 0.0)), 2)
    signals_used = list((fusion_info or {}).get("signals_used", []))
    indicators_used = list((fusion_info or {}).get("indicators_used", []))
    audio_hits_detected = int((fusion_info or {}).get("audio_hits_detected", 0))

    def _fail(reason: str) -> Dict[str, Any]:
        return {
            "enabled": bool(enabled),
            "generated": False,
            "filename": filename,
            "reason": reason,
            "clip_count": 0,
            "original_duration_sec": orig_dur,
            "highlight_duration_sec": 0.0,
            "dead_time_removed_sec": 0.0,
            "time_saved_pct": 0.0,
            "audio_preserved": False,
            "signals_used": signals_used,
            "indicators_used": indicators_used,
            "audio_hits_detected": audio_hits_detected,
            "segments": [],
            "rally_reel_map": {},
        }

    if not enabled:
        return _fail("disabled")

    if not input_path or not os.path.isfile(input_path):
        return _fail("input_missing")

    norm_segments = _normalize_segments(segments, duration_sec)
    if not norm_segments:
        return _fail("no_segments")

    has_audio = bool(keep_audio) and probe_has_audio(ffmpeg_bin, input_path)
    audio_preserved = has_audio

    ok, err_msg = _run_ffmpeg_highlight(
        ffmpeg_bin=ffmpeg_bin,
        input_path=input_path,
        output_path=output_path,
        segments=norm_segments,
        use_audio=has_audio,
        threads=threads,
    )
    if not ok and has_audio:
        # Retry video-only if audio trim/concat failed on an irregular audio stream
        audio_preserved = False
        ok, err_msg = _run_ffmpeg_highlight(
            ffmpeg_bin=ffmpeg_bin,
            input_path=input_path,
            output_path=output_path,
            segments=norm_segments,
            use_audio=False,
            threads=threads,
        )

    if not ok:
        if os.path.exists(output_path):
            try:
                os.remove(output_path)
            except OSError:
                pass
        return _fail(f"ffmpeg_failed: {err_msg}")

    total_hl_float = sum(float(s["_raw_end"]) - float(s["_raw_start"]) for s in norm_segments)
    hl_dur = round(total_hl_float, 2)
    dead_removed = round(max(0.0, orig_dur - hl_dur), 2)
    saved_pct = round(100.0 * dead_removed / orig_dur, 1) if orig_dur > 0.0 else 0.0

    public_segments: List[Dict[str, Any]] = []
    computed_map: Dict[str, Dict[str, float]] = {}
    for seg in norm_segments:
        clean_seg = {
            "index": seg["index"],
            "start_sec": seg["start_sec"],
            "end_sec": seg["end_sec"],
            "duration_sec": seg["duration_sec"],
            "reel_start_sec": seg["reel_start_sec"],
            "reel_end_sec": seg["reel_end_sec"],
            "rally_indices": list(seg["rally_indices"]),
        }
        public_segments.append(clean_seg)
        for r_idx in seg["rally_indices"]:
            computed_map[str(r_idx)] = {
                "reel_start_sec": seg["reel_start_sec"],
                "reel_end_sec": seg["reel_end_sec"],
            }

    final_map = dict(rally_reel_map) if rally_reel_map is not None else computed_map

    return {
        "enabled": True,
        "generated": True,
        "filename": filename,
        "clip_count": len(public_segments),
        "original_duration_sec": orig_dur,
        "highlight_duration_sec": hl_dur,
        "dead_time_removed_sec": dead_removed,
        "time_saved_pct": saved_pct,
        "audio_preserved": bool(audio_preserved),
        "signals_used": signals_used,
        "indicators_used": indicators_used,
        "audio_hits_detected": audio_hits_detected,
        "segments": public_segments,
        "rally_reel_map": final_map,
    }
