"""CLI entry point for lightweight ONNX Runtime pickleball video analysis (v2)."""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import shutil
import subprocess
import sys
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import imageio_ffmpeg
import numpy as np

# Ensure sibling imports work when invoked as `python3 analytics_engine/run_analysis.py`
ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

from analytics_core import (  # noqa: E402
    BIRD_H,
    BIRD_W,
    COURT_CONNECTIONS,
    PickleballAnalytics,
    build_telemetry_payload,
    canonical_to_canvas_pt,
    canonical_to_canvas_pts,
    draw_court_blueprint,
)
from highlight_reel import (  # noqa: E402
    build_highlight_segments,
    detect_audio_paddle_hits,
    detect_audio_speech_intervals,
    filter_serve_validated_rallies,
    fuse_rally_activity,
    probe_has_audio,
    render_highlight_reel,
)
from onnx_detectors import (  # noqa: E402
    BallTrackerONNX,
    CourtDetectorONNX,
    PlayerTrackerONNX,
    create_ball_tracker,
    create_pose_tracker,
    prepare_blob,
)
from scoreboard import compute_rally_scoreboard  # noqa: E402
from trajectory_analytics import (  # noqa: E402
    BallPoint,
    BallTrajectoryAnalyzer,
    FrameRecord,
    MultiPlayerMovementTracker,
    render_bounce_map_png,
    render_player_scatter_png,
)


MODELS_DIR = os.path.join(ENGINE_DIR, "models")

PRESETS: Dict[str, Dict[str, Any]] = {
    "balanced": {
        "target_fps": 15.0,
        "max_width": 1280,
        "court_interval_sec": 1.0,
        "player_interval": 2,
    },
    "fast": {
        "target_fps": 10.0,
        "max_width": 960,
        "court_interval_sec": 1.5,
        "player_interval": 2,
    },
    "full": {
        "target_fps": None,
        "max_width": 1920,
        "court_interval_sec": 0.5,
        "player_interval": 1,
    },
}

DEFAULT_FILTERS: Dict[str, bool] = {
    "player_heatmap": True,
    "ball_heatmap": True,
    "kitchen_detection": True,
    "court_zone": True,
    "bounce_detection": True,
    "player_tracking": True,
    "keep_audio": True,
    "highlight_reel": True,
}

MAX_DURATION_SEC = float(os.environ.get("ANALYTICS_MAX_DURATION_SEC", "915.0"))

FAR_COLOR_BGR = (245, 210, 60)   # Cyan
NEAR_COLOR_BGR = (55, 185, 255)  # Amber
IN_COLOR_BGR = (85, 235, 130)    # Green
OUT_COLOR_BGR = (75, 85, 255)    # Red


def emit(payload: Dict[str, Any]) -> None:
    """Emit a single-line flushed JSON message to stdout."""
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def parse_filters(raw: Optional[str]) -> Dict[str, bool]:
    """Parse --filters JSON object or comma-separated filter list."""
    out = dict(DEFAULT_FILTERS)
    if not raw:
        return out
    text = raw.strip()
    if text.startswith("{"):
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            for k in out:
                if k in parsed:
                    out[k] = bool(parsed[k])
            return out
    enabled = {part.strip() for part in text.split(",") if part.strip()}
    for k in out:
        out[k] = k in enabled
    return out


def get_ffmpeg_bin() -> str:
    """Resolve ffmpeg binary from system PATH or imageio-ffmpeg."""
    return shutil.which("ffmpeg") or imageio_ffmpeg.get_ffmpeg_exe()


def probe_duration_ffmpeg(video_path: str, ffmpeg_bin: str) -> Optional[float]:
    """Fallback duration probe using ffmpeg stderr when OpenCV frame count is missing."""
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-i", video_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=15,
        )
        for line in proc.stderr.splitlines():
            if "Duration:" in line:
                part = line.split("Duration:", 1)[1].split(",", 1)[0].strip()
                hms = part.split(":")
                if len(hms) == 3:
                    return float(hms[0]) * 3600.0 + float(hms[1]) * 60.0 + float(hms[2])
    except Exception:
        pass
    return None


def video_has_audio(ffmpeg_bin: str, video_path: str) -> bool:
    """Check whether video_path contains an audio stream via ffmpeg -i stderr."""
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-i", video_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=15,
        )
        return "Audio:" in proc.stderr
    except Exception:
        return False


def compute_composite_layout(max_width: int) -> Tuple[int, int, int, int, int, int, int]:
    """Compute even 16:9 composite dimensions: Main (42%) | Bird's-Eye (26%) | 2x2 Grid (32%)."""
    out_w = max_width - (max_width % 2)
    out_h = int(round(out_w * 9.0 / 16.0))
    out_h -= out_h % 2

    main_w = int(round(out_w * 0.42))
    be_w = int(round(out_w * 0.26))
    grid_w = out_w - main_w - be_w
    if grid_w % 2 != 0:
        main_w += 1
        grid_w -= 1
    panel_w = grid_w // 2
    panel_h = out_h // 2
    return out_w, out_h, main_w, be_w, grid_w, panel_w, panel_h


def _draw_label_pill(
    img: np.ndarray,
    text: str,
    org: Tuple[int, int],
    bg_color: Tuple[int, int, int],
    text_color: Tuple[int, int, int] = (14, 18, 24),
    font_scale: float = 0.46,
) -> None:
    (tw, th), baseline = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, font_scale, 1)
    x, y = org
    x = max(2, min(x, img.shape[1] - tw - 10))
    y = max(th + 6, min(y, img.shape[0] - 4))
    cv2.rectangle(img, (x - 3, y - th - 4), (x + tw + 5, y + baseline + 2), bg_color, -1)
    cv2.putText(
        img, text, (x + 1, y - 1),
        cv2.FONT_HERSHEY_SIMPLEX, font_scale, text_color, 1, cv2.LINE_AA
    )


def render_main_view(
    frame: np.ndarray,
    players: List[List[float]],
    ball_bbox: Optional[List[float]],
    keypoints: Optional[np.ndarray],
    target_size: Tuple[int, int],
    tracked_players: Optional[List[Dict[str, Any]]] = None,
    ball_trail_pts: Optional[Sequence[BallPoint]] = None,
    active_bounces: Optional[Sequence[Tuple[Dict[str, Any], float]]] = None,
    hud_lines: Optional[Sequence[str]] = None,
    enable_bounce_overlay: bool = True,
    enable_player_overlay: bool = True,
) -> np.ndarray:
    """Draw detections, trails, bounce ripples & HUD on frame and fit inside Main View column."""
    annotated = frame.copy()

    if keypoints is not None and len(keypoints) >= 12:
        # Outer court boundary + kitchen lines + backcourt center service lines
        clean_edges = (
            (0, 2), (2, 11), (11, 9), (9, 0),
            (3, 5), (6, 8),
            (1, 4), (7, 10),
        )
        for a, b in clean_edges:
            p1 = (int(round(keypoints[a][0])), int(round(keypoints[a][1])))
            p2 = (int(round(keypoints[b][0])), int(round(keypoints[b][1])))
            cv2.line(annotated, p1, p2, (255, 215, 70), 2, cv2.LINE_AA)
        # Net line midpoint between top and bottom kitchen lines
        net_l = (
            int(round(0.5 * (keypoints[3][0] + keypoints[6][0]))),
            int(round(0.5 * (keypoints[3][1] + keypoints[6][1]))),
        )
        net_r = (
            int(round(0.5 * (keypoints[5][0] + keypoints[8][0]))),
            int(round(0.5 * (keypoints[5][1] + keypoints[8][1]))),
        )
        cv2.line(annotated, net_l, net_r, (90, 225, 255), 2, cv2.LINE_AA)
        for pt in keypoints:
            px, py = int(round(pt[0])), int(round(pt[1]))
            cv2.circle(annotated, (px, py), 4, (255, 95, 75), -1, cv2.LINE_AA)

    if enable_player_overlay and tracked_players:
        matched_bboxes = set()
        for tp in tracked_players:
            bbox = tp.get("bbox")
            if not bbox:
                continue
            matched_bboxes.add(tuple(round(v, 1) for v in bbox))
            x1, y1, x2, y2 = map(int, map(round, bbox))
            col = FAR_COLOR_BGR if tp.get("side") == "far" else NEAR_COLOR_BGR
            cv2.rectangle(annotated, (x1, y1), (x2, y2), col, 2, cv2.LINE_AA)
            spd = float(tp.get("speed_ms", 0.0))
            lbl = f"{tp['id']} {spd:.1f}m/s" if spd >= 0.4 else str(tp["id"])
            _draw_label_pill(annotated, lbl, (x1, max(20, y1 - 4)), col)
        for box in players:
            key = tuple(round(v, 1) for v in box)
            if key in matched_bboxes:
                continue
            x1, y1, x2, y2 = map(int, map(round, box))
            cv2.rectangle(annotated, (x1, y1), (x2, y2), (0, 210, 110), 1, cv2.LINE_AA)
    else:
        for box in players:
            x1, y1, x2, y2 = map(int, map(round, box))
            cv2.rectangle(annotated, (x1, y1), (x2, y2), (0, 235, 115), 2, cv2.LINE_AA)

    if enable_bounce_overlay and ball_trail_pts:
        valid_trail = [pt for pt in ball_trail_pts if pt.image is not None]
        n_tr = len(valid_trail)
        for idx, pt in enumerate(valid_trail):
            bx, by = int(round(pt.image[0])), int(round(pt.image[1]))  # type: ignore[index]
            age_ratio = (idx + 1) / max(n_tr, 1)
            col = (0, int(130 + 115 * age_ratio), 255)
            radius = max(2, int(2 + 5 * age_ratio))
            thickness = 1 if pt.interpolated else -1
            cv2.circle(annotated, (bx, by), radius, col, thickness, cv2.LINE_AA)
            if idx > 0:
                px, py = int(round(valid_trail[idx - 1].image[0])), int(round(valid_trail[idx - 1].image[1]))  # type: ignore[index]
                if abs(pt.frame_idx - valid_trail[idx - 1].frame_idx) <= 2:
                    cv2.line(annotated, (px, py), (bx, by), col, max(1, int(1 + 2 * age_ratio)), cv2.LINE_AA)

        latest = valid_trail[-1] if valid_trail else None
        if latest is not None and latest.image is not None:
            lx, ly = int(round(latest.image[0])), int(round(latest.image[1]))
            cv2.circle(annotated, (lx, ly), 7, (0, 230, 255), -1, cv2.LINE_AA)
            cv2.circle(annotated, (lx, ly), 9, (255, 255, 255), 1, cv2.LINE_AA)
    elif ball_bbox is not None:
        x1, y1, x2, y2 = map(int, map(round, ball_bbox))
        cv2.rectangle(annotated, (x1, y1), (x2, y2), (0, 225, 255), 2, cv2.LINE_AA)
        cv2.putText(
            annotated,
            "Ball",
            (x1, max(16, y1 - 8)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (0, 225, 255),
            2,
            cv2.LINE_AA,
        )

    if enable_bounce_overlay and active_bounces:
        for ev, progress in active_bounces:
            img_pt = ev.get("image")
            if not img_pt:
                continue
            bx, by = int(round(img_pt[0])), int(round(img_pt[1]))
            is_in = bool(ev.get("in_bounds", False))
            col = IN_COLOR_BGR if is_in else OUT_COLOR_BGR
            r_outer = int(round(14 + 18 * progress))
            thick = max(1, int(round(3 - 2 * progress)))
            cv2.circle(annotated, (bx, by), r_outer, col, thick, cv2.LINE_AA)
            cv2.circle(annotated, (bx, by), 5, col, -1, cv2.LINE_AA)
            tag = f"BOUNCE: {'IN' if is_in else 'OUT'}"
            _draw_label_pill(annotated, tag, (bx + 14, max(26, by - 12)), col, font_scale=0.50)

    target_w, target_h = target_size
    src_h, src_w = annotated.shape[:2]
    scale = min(target_w / max(src_w, 1), target_h / max(src_h, 1))
    fit_w = max(1, int(round(src_w * scale)))
    fit_h = max(1, int(round(src_h * scale)))
    resized = cv2.resize(annotated, (fit_w, fit_h), interpolation=cv2.INTER_AREA)

    col_img = np.full((target_h, target_w, 3), (11, 15, 20), dtype=np.uint8)
    off_x = (target_w - fit_w) // 2
    off_y = (target_h - fit_h) // 2
    col_img[off_y : off_y + fit_h, off_x : off_x + fit_w] = resized

    cv2.putText(
        col_img, "MAIN VIEW", (12, 24),
        cv2.FONT_HERSHEY_SIMPLEX, 0.52, (225, 235, 245), 1, cv2.LINE_AA
    )

    if hud_lines:
        hud_w = min(target_w - 20, 295)
        hud_h = 16 + 18 * len(hud_lines)
        hx0, hy0 = 10, target_h - hud_h - 10
        overlay = col_img.copy()
        cv2.rectangle(overlay, (hx0, hy0), (hx0 + hud_w, hy0 + hud_h), (12, 17, 25), -1)
        cv2.addWeighted(overlay, 0.72, col_img, 0.28, 0, col_img)
        cv2.rectangle(col_img, (hx0, hy0), (hx0 + hud_w, hy0 + hud_h), (65, 85, 110), 1)
        for idx, line in enumerate(hud_lines):
            cv2.putText(
                col_img,
                line,
                (hx0 + 8, hy0 + 18 + idx * 18),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.42,
                (225, 235, 248),
                1,
                cv2.LINE_AA,
            )

    return col_img


_BASE_BIRD_CANVAS: Optional[np.ndarray] = None


def _get_base_bird_canvas() -> np.ndarray:
    global _BASE_BIRD_CANVAS
    if _BASE_BIRD_CANVAS is None:
        base = np.full((BIRD_H, BIRD_W, 3), (14, 19, 27), dtype=np.uint8)
        draw_court_blueprint(base)
        _BASE_BIRD_CANVAS = base
    return _BASE_BIRD_CANVAS.copy()


def render_birdseye(
    canvas_kpts: Optional[np.ndarray],
    canvas_players: List[Tuple[float, float]],
    canvas_ball: Optional[Tuple[float, float]],
    target_size: Tuple[int, int],
    tracked_players: Optional[List[Dict[str, Any]]] = None,
    player_trails: Optional[Dict[str, List[Tuple[float, float]]]] = None,
    ball_trail_canvas: Optional[Sequence[Tuple[float, float]]] = None,
    past_bounces: Optional[Sequence[Dict[str, Any]]] = None,
    active_bounces: Optional[Sequence[Tuple[Dict[str, Any], float]]] = None,
    enable_bounce_overlay: bool = True,
    enable_player_overlay: bool = True,
) -> Tuple[np.ndarray, np.ndarray]:
    """Render Bird's-Eye court canvas (600x900) and resized column (be_w x out_h)."""
    bird = _get_base_bird_canvas()

    if enable_player_overlay and player_trails:
        for tid, pts in player_trails.items():
            col = FAR_COLOR_BGR if tid.startswith("Far") else NEAR_COLOR_BGR
            seg: List[Tuple[int, int]] = []
            prev_pt: Optional[Tuple[float, float]] = None
            for px, py in pts:
                if prev_pt is not None and math.hypot(px - prev_pt[0], py - prev_pt[1]) > 120.0:
                    if len(seg) > 1:
                        cv2.polylines(bird, [np.array(seg, dtype=np.int32)], False, col, 2, cv2.LINE_AA)
                    seg = []
                ix, iy = int(round(px)), int(round(py))
                if 0 <= ix < BIRD_W and 0 <= iy < BIRD_H:
                    seg.append((ix, iy))
                prev_pt = (px, py)
            if len(seg) > 1:
                cv2.polylines(bird, [np.array(seg, dtype=np.int32)], False, col, 2, cv2.LINE_AA)

    if enable_player_overlay and tracked_players:
        for tp in tracked_players:
            c_pt = tp.get("canvas")
            if not c_pt:
                continue
            px, py = int(round(c_pt[0])), int(round(c_pt[1]))
            if 0 <= px < BIRD_W and 0 <= py < BIRD_H:
                col = FAR_COLOR_BGR if tp.get("side") == "far" else NEAR_COLOR_BGR
                cv2.circle(bird, (px, py), 10, col, -1, cv2.LINE_AA)
                cv2.circle(bird, (px, py), 10, (245, 250, 255), 1, cv2.LINE_AA)
                short_id = tp["id"].replace("Far-", "F").replace("Near-", "N")
                cv2.putText(
                    bird, short_id, (px - 9, py + 4),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.36, (12, 16, 22), 1, cv2.LINE_AA
                )
    else:
        for pt in canvas_players:
            px, py = int(round(pt[0])), int(round(pt[1]))
            if 0 <= px < BIRD_W and 0 <= py < BIRD_H:
                cv2.circle(bird, (px, py), 9, (65, 235, 130), -1, cv2.LINE_AA)
                cv2.circle(bird, (px, py), 9, (240, 250, 245), 1, cv2.LINE_AA)

    if enable_bounce_overlay:
        if past_bounces:
            for ev in past_bounces[-10:]:
                c_pt = ev.get("canvas")
                if not c_pt:
                    continue
                bx, by = int(round(c_pt[0])), int(round(c_pt[1]))
                if 0 <= bx < BIRD_W and 0 <= by < BIRD_H:
                    col = IN_COLOR_BGR if ev.get("in_bounds") else OUT_COLOR_BGR
                    cv2.circle(bird, (bx, by), 5, col, 1, cv2.LINE_AA)
        if active_bounces:
            for ev, progress in active_bounces:
                c_pt = ev.get("canvas")
                if not c_pt:
                    continue
                bx, by = int(round(c_pt[0])), int(round(c_pt[1]))
                if 0 <= bx < BIRD_W and 0 <= by < BIRD_H:
                    col = IN_COLOR_BGR if ev.get("in_bounds") else OUT_COLOR_BGR
                    cv2.circle(bird, (bx, by), int(round(10 + 12 * progress)), col, 2, cv2.LINE_AA)
                    cv2.circle(bird, (bx, by), 5, col, -1, cv2.LINE_AA)

        if ball_trail_canvas:
            n_bt = len(ball_trail_canvas)
            for idx, b_pt in enumerate(ball_trail_canvas):
                bx, by = int(round(b_pt[0])), int(round(b_pt[1]))
                if 0 <= bx < BIRD_W and 0 <= by < BIRD_H:
                    age_ratio = (idx + 1) / max(n_bt, 1)
                    col = (0, int(130 + 115 * age_ratio), 255)
                    cv2.circle(bird, (bx, by), max(2, int(2 + 4 * age_ratio)), col, -1, cv2.LINE_AA)

    if canvas_ball is not None:
        bx, by = int(round(canvas_ball[0])), int(round(canvas_ball[1]))
        if 0 <= bx < BIRD_W and 0 <= by < BIRD_H:
            cv2.circle(bird, (bx, by), 7, (0, 225, 255), -1, cv2.LINE_AA)
            cv2.circle(bird, (bx, by), 7, (255, 255, 255), 1, cv2.LINE_AA)

    col_img = cv2.resize(bird, target_size, interpolation=cv2.INTER_AREA)
    cv2.putText(
        col_img, "BIRD'S-EYE", (10, 24),
        cv2.FONT_HERSHEY_SIMPLEX, 0.52, (225, 235, 245), 1, cv2.LINE_AA
    )
    return bird, col_img


def render_analytics_grid(
    analytics: PickleballAnalytics,
    canvas_players: List[Tuple[float, float]],
    bird_canvas: np.ndarray,
    panel_size: Tuple[int, int],
    bounce_count: Optional[int] = None,
    peak_ball_kmh: Optional[float] = None,
    frame_idx: Optional[int] = None,
    heatmap_refresh_interval: int = 1,
    current_time_sec: Optional[float] = None,
) -> np.ndarray:
    """Assemble 2x2 analytics dashboard column."""
    ph = analytics.panel_player_heatmap(
        panel_size,
        bird_reference=bird_canvas,
        frame_idx=frame_idx,
        refresh_interval=heatmap_refresh_interval,
    )
    bh = analytics.panel_ball_heatmap(
        panel_size,
        bird_reference=bird_canvas,
        frame_idx=frame_idx,
        refresh_interval=heatmap_refresh_interval,
    )
    kd = analytics.panel_kitchen_intrusion(canvas_players, panel_size)
    rl = analytics.panel_rally_tempo(
        panel_size,
        bounce_count=bounce_count,
        peak_ball_kmh=peak_ball_kmh,
        current_time_sec=current_time_sec,
    )
    top = cv2.hconcat([ph, bh])
    bot = cv2.hconcat([kd, rl])
    return cv2.vconcat([top, bot])


def save_thumbnail(composite_frame: np.ndarray, out_path: str, width: int = 640) -> None:
    """Save a ~640px wide JPEG thumbnail from a composite frame."""
    h, w = composite_frame.shape[:2]
    scale = width / max(w, 1)
    thumb_h = max(1, int(round(h * scale)))
    thumb = cv2.resize(composite_frame, (width, thumb_h), interpolation=cv2.INTER_AREA)
    cv2.imwrite(out_path, thumb, [cv2.IMWRITE_JPEG_QUALITY, 88])


_CPU_H264_CODEC_ARGS: List[str] = [
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "24",
    "-pix_fmt", "yuv420p",
]
_NVENC_H264_CODEC_ARGS: List[str] = [
    "-c:v", "h264_nvenc",
    "-preset", "p4",
    "-rc", "vbr",
    "-cq", "23",
    "-pix_fmt", "yuv420p",
]
_NVENC_SUPPORT_CACHE: Dict[str, bool] = {}


def _ffmpeg_supports_nvenc(ffmpeg_bin: str) -> bool:
    """Check and cache whether the FFmpeg binary advertises h264_nvenc."""
    if ffmpeg_bin in _NVENC_SUPPORT_CACHE:
        return _NVENC_SUPPORT_CACHE[ffmpeg_bin]
    supported = False
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-encoders"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=10,
        )
        supported = "h264_nvenc" in (proc.stdout or "")
    except Exception:
        supported = False
    _NVENC_SUPPORT_CACHE[ffmpeg_bin] = supported
    return supported


def _build_h264_video_codec_args(ffmpeg_bin: str) -> List[str]:
    """Select H.264 encoder args based on ANALYTICS_FFMPEG_ENCODER and NVENC availability."""
    pref = str(os.environ.get("ANALYTICS_FFMPEG_ENCODER", "auto")).strip().lower()
    if pref in ("auto", "nvenc", "") and _ffmpeg_supports_nvenc(ffmpeg_bin):
        return list(_NVENC_H264_CODEC_ARGS)
    return list(_CPU_H264_CODEC_ARGS)


def _run_h264_transcode_once(
    ffmpeg_bin: str,
    raw_path: str,
    final_path: str,
    codec_args: Sequence[str],
    audio_source_path: Optional[str] = None,
) -> subprocess.CompletedProcess:
    cmd = [ffmpeg_bin, "-y", "-i", raw_path]
    if audio_source_path:
        cmd.extend([
            "-i", audio_source_path,
            "-map", "0:v:0",
            "-map", "1:a:0?",
            *codec_args,
            "-c:a", "aac",
            "-b:a", "128k",
            "-shortest",
        ])
    else:
        cmd.extend([*codec_args, "-an"])
    cmd.extend(["-movflags", "+faststart", final_path])
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def transcode_to_h264(
    ffmpeg_bin: str,
    raw_path: str,
    final_path: str,
    audio_source_path: Optional[str] = None,
) -> bool:
    """Transcode raw mp4v composite into browser-ready H.264 MP4; preserve audio if requested & available."""
    preferred_args = _build_h264_video_codec_args(ffmpeg_bin)
    codec_candidates: List[List[str]] = [preferred_args]
    if preferred_args != _CPU_H264_CODEC_ARGS:
        codec_candidates.append(list(_CPU_H264_CODEC_ARGS))

    has_audio_src = bool(audio_source_path and os.path.isfile(audio_source_path))
    last_proc: Optional[subprocess.CompletedProcess] = None

    for idx, codec_args in enumerate(codec_candidates):
        if has_audio_src:
            proc_audio = _run_h264_transcode_once(
                ffmpeg_bin, raw_path, final_path, codec_args, audio_source_path=audio_source_path
            )
            if proc_audio.returncode == 0 and os.path.exists(final_path) and os.path.getsize(final_path) > 0:
                return video_has_audio(ffmpeg_bin, final_path)

        proc_silent = _run_h264_transcode_once(ffmpeg_bin, raw_path, final_path, codec_args, audio_source_path=None)
        last_proc = proc_silent
        if proc_silent.returncode == 0 and os.path.exists(final_path) and os.path.getsize(final_path) > 0:
            return False

        if idx == 0 and len(codec_candidates) > 1:
            print(
                "[run_analysis] h264_nvenc encode failed on host; falling back to CPU libx264.",
                file=sys.stderr,
                flush=True,
            )

    err_tail = last_proc.stderr.strip().splitlines()[-8:] if last_proc and last_proc.stderr else ["unknown error"]
    raise RuntimeError("ffmpeg H.264 transcode failed: " + " | ".join(err_tail))


def _build_hud_lines(
    tracked_players: List[Dict[str, Any]],
    running_dist: Dict[str, float],
    prev_pos_m: Dict[str, Tuple[float, float]],
) -> Sequence[str]:
    """Update running far/near distance & return compact Main View HUD strings."""
    far_spd = 0.0
    near_spd = 0.0
    for tp in tracked_players:
        tid = tp["id"]
        cm = tp.get("court_m")
        if cm:
            xm, ym = float(cm[0]), float(cm[1])
            if tid in prev_pos_m:
                sx = 0.25 * xm + 0.75 * prev_pos_m[tid][0]
                sy = 0.25 * ym + 0.75 * prev_pos_m[tid][1]
                d = math.hypot(sx - prev_pos_m[tid][0], sy - prev_pos_m[tid][1])
                if 0.04 <= d <= 1.8:
                    side_key = "far" if tp.get("side") == "far" else "near"
                    running_dist[side_key] += d
                prev_pos_m[tid] = (sx, sy)
            else:
                prev_pos_m[tid] = (xm, ym)
        spd = float(tp.get("speed_ms", 0.0))
        if tp.get("side") == "far":
            far_spd = max(far_spd, spd)
        else:
            near_spd = max(near_spd, spd)

    return (
        f"FAR   {running_dist['far']:5.1f}m | {far_spd:3.1f}m/s ({far_spd * 3.6:4.1f}km/h)",
        f"NEAR  {running_dist['near']:5.1f}m | {near_spd:3.1f}m/s ({near_spd * 3.6:4.1f}km/h)",
    )


def run_pipeline(args: argparse.Namespace) -> int:
    t_start = time.monotonic()
    input_path = os.path.abspath(args.input)
    output_dir = os.path.abspath(args.output_dir)
    os.makedirs(output_dir, exist_ok=True)

    preset_name = args.preset if args.preset in PRESETS else "balanced"
    preset_cfg = PRESETS[preset_name]
    filters = parse_filters(args.filters)
    ffmpeg_bin = get_ffmpeg_bin()

    cap = cv2.VideoCapture(input_path)
    if not cap.isOpened():
        emit({"type": "error", "message": "Unable to open uploaded video file."})
        return 1

    src_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    if not math.isfinite(src_fps) or src_fps <= 0.1 or src_fps > 240.0:
        src_fps = 30.0
    raw_frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)

    if src_w <= 0 or src_h <= 0:
        cap.release()
        emit({"type": "error", "message": "Invalid video dimensions."})
        return 1

    duration_sec = (
        (raw_frame_count / src_fps)
        if raw_frame_count > 0
        else (probe_duration_ffmpeg(input_path, ffmpeg_bin) or 0.0)
    )
    if duration_sec > MAX_DURATION_SEC:
        cap.release()
        emit({"type": "error", "message": "Video exceeds 15 minute maximum duration."})
        return 1

    ball_tracker = create_ball_tracker(MODELS_DIR, conf=0.15)
    target_fps_cfg = preset_cfg["target_fps"]
    player_interval = max(1, int(preset_cfg["player_interval"]))
    if ball_tracker.is_cuda and args.preset == "balanced":
        try:
            gpu_fps = float(os.environ.get("ANALYTICS_GPU_BALANCED_FPS", "24.0"))
            if gpu_fps > 0.0:
                target_fps_cfg = gpu_fps
        except ValueError:
            target_fps_cfg = 24.0
        player_interval = 1

    if target_fps_cfg is None or src_fps <= float(target_fps_cfg):
        processed_fps = src_fps
        frame_step = 1.0
    else:
        processed_fps = float(target_fps_cfg)
        frame_step = src_fps / processed_fps

    print(
        f"[run_analysis] Hardware tier: {'CUDA' if ball_tracker.is_cuda else 'CPU'} | "
        f"preset={args.preset} | target_fps={round(processed_fps, 2)} | "
        f"player_interval={player_interval} | "
        f"ball_input={ball_tracker.input_size[0]}x{ball_tracker.input_size[1]}",
        file=sys.stderr,
        flush=True,
    )

    est_total_frames = (
        max(1, int(round(duration_sec * processed_fps)))
        if duration_sec > 0
        else max(1, int(round((raw_frame_count or 1) / frame_step)))
    )

    out_w, out_h, main_w, be_w, _grid_w, panel_w, panel_h = compute_composite_layout(
        preset_cfg["max_width"]
    )

    emit(
        {
            "type": "meta",
            "src_fps": round(src_fps, 2),
            "target_fps": round(processed_fps, 2),
            "duration_sec": round(duration_sec, 2),
            "total_frames": est_total_frames,
            "width": out_w,
            "height": out_h,
        }
    )

    manual_corners: Optional[List[List[float]]] = None
    if getattr(args, "court_corners", None):
        parsed_corners = json.loads(args.court_corners)
        if not isinstance(parsed_corners, list) or len(parsed_corners) != 4:
            emit({"type": "error", "message": "Invalid --court-corners payload (expected 4 [x, y] pairs)."})
            return 1
        manual_corners = [[float(pt[0]), float(pt[1])] for pt in parsed_corners]

    court_detector: Optional[CourtDetectorONNX] = None
    manual_kps: Optional[np.ndarray] = None
    manual_H: Optional[np.ndarray] = None
    if manual_corners is not None:
        try:
            manual_kps, manual_H = CourtDetectorONNX.from_manual_corners(manual_corners, src_w, src_h)
        except Exception as exc:
            cap.release()
            emit({"type": "error", "message": f"Invalid court corners: {exc}"})
            return 1
    else:
        court_detector = CourtDetectorONNX(
            os.path.join(MODELS_DIR, "court_detection.onnx"),
            conf=0.50,
            max_stale_frames=max(5, int(round(1.0 * processed_fps))),
        )
    player_tracker = PlayerTrackerONNX(
        os.path.join(MODELS_DIR, "player_tracking.onnx"), conf=0.50
    )
    pose_tracker = create_pose_tracker(MODELS_DIR, conf=0.30, iou=0.50)

    court_interval = max(1, int(round(float(preset_cfg["court_interval_sec"]) * processed_fps)))
    pose_target_fps = 12.0 if (pose_tracker is not None and pose_tracker.is_cuda) else 6.0
    pose_interval = max(1, int(round(processed_fps / pose_target_fps)))
    if pose_tracker is None or not pose_tracker.is_cuda:
        pose_interval = max(player_interval, pose_interval)
    pose_timeline: List[Dict[str, Any]] = []
    pose_prev_wrists: Dict[str, Any] = {}

    records: List[FrameRecord] = []
    cached_kps: Optional[np.ndarray] = None
    cached_H: Optional[np.ndarray] = None
    cached_players: List[List[float]] = []
    ref_frame_saved = False
    ref_target_idx = min(15, max(0, est_total_frames // 10))
    ref_frame_path = os.path.join(output_dir, "reference_frame.jpg")
    raw_idx = 0
    processed_frames = 0
    sample_dt = 1.0 / max(processed_fps, 1.0)
    next_sample_sec = 0.0
    pts_valid = False
    prev_raw_pts_sec = -1.0
    last_frame_time_sec = 0.0
    last_emit_t = t_start

    # ---------- Pass 1 (0% -> 72%): ONNX Detection + Lightweight Records ----------
    try:
        while True:
            ret = cap.grab()
            if not ret:
                break

            raw_pts_sec = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0) / 1000.0
            if raw_idx == 0:
                frame_pts_sec = raw_pts_sec if (0.0 <= raw_pts_sec < 1.0) else 0.0
                prev_raw_pts_sec = frame_pts_sec
            elif raw_pts_sec > prev_raw_pts_sec + 1e-4 and (raw_pts_sec - prev_raw_pts_sec) <= 5.0:
                pts_valid = True
                frame_pts_sec = raw_pts_sec
                prev_raw_pts_sec = raw_pts_sec
            elif pts_valid:
                frame_pts_sec = prev_raw_pts_sec + (1.0 / max(src_fps, 1.0))
                prev_raw_pts_sec = frame_pts_sec
            else:
                frame_pts_sec = raw_idx / max(src_fps, 1.0)

            if frame_pts_sec + 1e-4 < next_sample_sec:
                raw_idx += 1
                continue
            while next_sample_sec <= frame_pts_sec + 1e-4:
                next_sample_sec += sample_dt

            if frame_pts_sec > MAX_DURATION_SEC:
                cap.release()
                emit({"type": "error", "message": "Video exceeds 15 minute maximum duration."})
                return 1

            ok_ret, frame = cap.retrieve()
            if not ok_ret or frame is None:
                raw_idx += 1
                continue

            if not ref_frame_saved and (processed_frames >= ref_target_idx or processed_frames == 0):
                fh, fw = frame.shape[:2]
                r_scale = min(1.0, 960.0 / max(fw, fh, 1))
                rw = max(2, int(round(fw * r_scale)))
                rh = max(2, int(round(fh * r_scale)))
                ref_img = cv2.resize(frame, (rw, rh), interpolation=cv2.INTER_AREA) if r_scale < 1.0 else frame
                cv2.imwrite(ref_frame_path, ref_img, [cv2.IMWRITE_JPEG_QUALITY, 88])
                if processed_frames >= ref_target_idx:
                    ref_frame_saved = True

            preprocessed = prepare_blob(frame, new_shape=(640, 640))
            if processed_frames == 0 or (processed_frames % player_interval == 0):
                players = player_tracker.detect_preprocessed(*preprocessed)
                cached_players = players
            else:
                players = cached_players

            if manual_H is not None:
                kps, H = manual_kps, manual_H
            else:
                if cached_H is None or (processed_frames % court_interval == 0):
                    det_kps, det_H = court_detector.get_keypoints_and_homography(  # type: ignore[union-attr]
                        frame, preprocessed=preprocessed, player_boxes=players
                    )
                    if det_H is not None:
                        try:
                            h_inv = np.linalg.inv(det_H).astype(np.float32)
                            ref_pts = CourtDetectorONNX.get_reference_points().reshape(-1, 1, 2)
                            cached_kps = cv2.perspectiveTransform(ref_pts, h_inv).reshape(12, 2).astype(np.float32)
                        except np.linalg.LinAlgError:
                            cached_kps = det_kps
                        cached_H = det_H
                kps, H = cached_kps, cached_H

            proj_players_canon = player_tracker.project_player_positions(players, H)

            if pose_tracker is not None and H is not None and (
                processed_frames == 0 or (processed_frames % pose_interval == 0)
            ):
                pose_feat, pose_prev_wrists = pose_tracker.extract_court_pose_features(
                    frame, H, frame_pts_sec, prev_wrists=pose_prev_wrists
                )
                pose_timeline.append(pose_feat)

            ball_bbox, ball_proj_canon = ball_tracker.process_and_project(
                frame, H, preprocessed=preprocessed
            )

            canvas_kpts = None
            if kps is not None and H is not None:
                proj_kps_canon = CourtDetectorONNX.project_points(kps, H)
                canvas_kpts = canonical_to_canvas_pts(proj_kps_canon)

            records.append(
                FrameRecord(
                    raw_idx=raw_idx,
                    processed_idx=processed_frames,
                    time_sec=frame_pts_sec,
                    keypoints=(kps.copy() if kps is not None else None),
                    canvas_kpts=(canvas_kpts.copy() if canvas_kpts is not None else None),
                    players=players,
                    players_canon=proj_players_canon,
                    ball_bbox=ball_bbox,
                    ball_canon=ball_proj_canon,
                )
            )

            last_frame_time_sec = frame_pts_sec
            processed_frames += 1
            raw_idx += 1

            now = time.monotonic()
            if processed_frames % 5 == 0 or (now - last_emit_t) >= 0.5:
                elapsed = max(now - t_start, 1e-3)
                pct = min(72.0, round(72.0 * processed_frames / max(est_total_frames, 1), 1))
                rate = processed_frames / elapsed
                rem = max(0, est_total_frames - processed_frames)
                eta = round((rem / max(rate, 1e-3)) + max(2.0, est_total_frames * 0.015), 1)
                emit(
                    {
                        "type": "progress",
                        "stage": "analyzing",
                        "processed_frames": processed_frames,
                        "total_frames": max(est_total_frames, processed_frames),
                        "percent": pct,
                        "eta_sec": eta,
                    }
                )
                last_emit_t = now
    finally:
        cap.release()

    # Explicitly release ONNX detector sessions/weights before trajectory post-processing and H.264 encoding
    court_detector = None
    player_tracker = None
    pose_tracker = None
    ball_tracker = None
    gc.collect()

    if processed_frames == 0:
        emit({"type": "error", "message": "No frames could be decoded from video."})
        return 1

    # ---------- Post-process (72% -> 78%): Trajectory, Bounces & Player Tracking ----------
    emit(
        {
            "type": "progress",
            "stage": "analyzing",
            "processed_frames": processed_frames,
            "total_frames": processed_frames,
            "percent": 73.0,
            "eta_sec": max(3.0, round(processed_frames * 0.02, 1)),
        }
    )

    enable_bounces = bool(filters.get("bounce_detection", True))
    enable_tracking = bool(filters.get("player_tracking", True))

    audio_hit_times: List[float] = (
        detect_audio_paddle_hits(ffmpeg_bin, input_path, duration_sec)
        if probe_has_audio(ffmpeg_bin, input_path)
        else []
    )

    ball_analyzer = BallTrajectoryAnalyzer(processed_fps=processed_fps)
    ball_results = ball_analyzer.analyze(
        records,
        detect_bounces=enable_bounces,
        audio_hit_times=audio_hit_times,
    )
    bounces_summary = ball_results["bounces"]
    ball_speed_summary = ball_results["ball_speed"]
    rally_events = ball_results["rallies_events"]

    movement_tracker = MultiPlayerMovementTracker(processed_fps=processed_fps)
    if enable_tracking:
        movement_summary = movement_tracker.track(records)
    else:
        movement_summary = movement_tracker.build_movement_summary()

    rally_events, serve_filter_info = filter_serve_validated_rallies(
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
        audio_hit_times=audio_hit_times,
        target_points=15,
        serve_to_win=True,
    )

    emit(
        {
            "type": "progress",
            "stage": "analyzing",
            "processed_frames": processed_frames,
            "total_frames": processed_frames,
            "percent": 78.0,
            "eta_sec": max(3.0, round(processed_frames * 0.018, 1)),
        }
    )

    # ---------- Pass 2 (78% -> 92%): Re-read Video & Render Clean Overlays ----------
    analytics = PickleballAnalytics(filters=filters)
    analytics.set_video_context(total_frames=processed_frames, fps=processed_fps)
    analytics.set_rally_events(rally_events)

    raw_video_path = os.path.join(output_dir, ".raw_overlay.mp4")
    final_video_path = os.path.join(output_dir, "Main_overlay.mp4")
    summary_path = os.path.join(output_dir, "summary.json")
    telemetry_path = os.path.join(output_dir, "telemetry.json")

    actual_duration_sec = max(duration_sec, last_frame_time_sec + sample_dt)
    render_fps = (
        round(processed_frames / actual_duration_sec, 3)
        if (
            actual_duration_sec > 1.0
            and processed_frames > 10
            and abs((processed_frames / actual_duration_sec) - processed_fps) > 0.25
        )
        else processed_fps
    )
    writer = cv2.VideoWriter(
        raw_video_path, cv2.VideoWriter_fourcc(*"mp4v"), render_fps, (out_w, out_h)
    )
    if not writer.isOpened():
        emit({"type": "error", "message": "Failed to initialize video writer."})
        return 1

    cap2 = cv2.VideoCapture(input_path)
    if not cap2.isOpened():
        writer.release()
        if os.path.exists(raw_video_path):
            os.remove(raw_video_path)
        emit({"type": "error", "message": "Unable to re-open video for overlay rendering."})
        return 1

    thumb_frame: Optional[np.ndarray] = None
    thumb_target_idx = max(0, processed_frames // 4)
    bounce_events = bounces_summary["events"]
    peak_ball_kmh = float(ball_speed_summary.get("peak_kmh", 0.0))
    running_dist = {"far": 0.0, "near": 0.0}
    prev_pos_m: Dict[str, Tuple[float, float]] = {}

    cap2_raw_idx = 0
    render_start_t = time.monotonic()
    last_emit_t = render_start_t
    heatmap_refresh_interval = max(1, int(round(processed_fps * 0.5)))

    try:
        for rec in records:
            while cap2_raw_idx < rec.raw_idx:
                if not cap2.grab():
                    break
                cap2_raw_idx += 1

            if not cap2.grab():
                break
            ok_ret, frame = cap2.retrieve()
            cap2_raw_idx += 1
            if not ok_ret or frame is None:
                continue

            i = rec.processed_idx
            ball_pt = ball_analyzer.points[i]
            canvas_players = [
                pt for pt in (canonical_to_canvas_pt(p) for p in rec.players_canon) if pt is not None
            ]
            canvas_ball = ball_pt.canvas if enable_bounces else canonical_to_canvas_pt(rec.ball_canon)

            analytics.update_geometry_from_keypoints(rec.canvas_kpts)
            analytics.update_counters(
                i,
                canvas_players,
                canvas_ball,
                court_locked=(rec.canvas_kpts is not None),
                ball_detected=(rec.ball_bbox is not None),
                num_players_raw=len(rec.players),
            )

            tracked_now = movement_tracker.frame_assignments.get(i, []) if enable_tracking else []
            hud_lines = (
                _build_hud_lines(tracked_now, running_dist, prev_pos_m)
                if enable_tracking
                else None
            )

            trail_slice = ball_analyzer.points[max(0, i - 11) : i + 1] if enable_bounces else []
            trail_canvas = [p.canvas for p in trail_slice if p.canvas is not None]

            active_bounces: List[Tuple[Dict[str, Any], float]] = []
            past_bounces: List[Dict[str, Any]] = []
            bounces_so_far = 0
            if enable_bounces:
                for ev in bounce_events:
                    if ev["frame"] <= i:
                        bounces_so_far += 1
                    dt_b = rec.time_sec - float(ev["time_sec"])
                    if -0.04 <= dt_b <= 0.45:
                        prog = min(1.0, max(0.0, dt_b / 0.45))
                        active_bounces.append((ev, prog))
                    elif dt_b > 0.45:
                        past_bounces.append(ev)

            player_trails = (
                movement_tracker.get_trails_up_to(i, max_len=36) if enable_tracking else None
            )

            main_col = render_main_view(
                frame,
                rec.players,
                rec.ball_bbox,
                rec.keypoints,
                (main_w, out_h),
                tracked_players=tracked_now,
                ball_trail_pts=trail_slice,
                active_bounces=active_bounces,
                hud_lines=hud_lines,
                enable_bounce_overlay=enable_bounces,
                enable_player_overlay=enable_tracking,
            )
            bird_canvas, bird_col = render_birdseye(
                rec.canvas_kpts,
                canvas_players,
                canvas_ball,
                (be_w, out_h),
                tracked_players=tracked_now,
                player_trails=player_trails,
                ball_trail_canvas=trail_canvas,
                past_bounces=past_bounces,
                active_bounces=active_bounces,
                enable_bounce_overlay=enable_bounces,
                enable_player_overlay=enable_tracking,
            )
            grid_col = render_analytics_grid(
                analytics,
                canvas_players,
                bird_canvas,
                (panel_w, panel_h),
                bounce_count=bounces_so_far if enable_bounces else None,
                peak_ball_kmh=peak_ball_kmh if enable_bounces else None,
                frame_idx=i,
                heatmap_refresh_interval=heatmap_refresh_interval,
                current_time_sec=rec.time_sec,
            )

            composite = cv2.hconcat([main_col, bird_col, grid_col])
            writer.write(composite)

            if thumb_frame is None or i == thumb_target_idx:
                thumb_frame = composite.copy()

            now = time.monotonic()
            if (i + 1) % 8 == 0 or (now - last_emit_t) >= 0.5 or (i + 1) == processed_frames:
                pct = round(78.0 + 14.0 * (i + 1) / max(processed_frames, 1), 1)
                elapsed_r = max(now - render_start_t, 1e-3)
                rate_r = (i + 1) / elapsed_r
                rem_r = max(0, processed_frames - (i + 1))
                eta = round((rem_r / max(rate_r, 1e-3)) + 3.0, 1)
                emit(
                    {
                        "type": "progress",
                        "stage": "rendering",
                        "processed_frames": i + 1,
                        "total_frames": processed_frames,
                        "percent": min(92.0, pct),
                        "eta_sec": eta,
                    }
                )
                last_emit_t = now
    finally:
        cap2.release()
        writer.release()

    analytics.finalize()

    # ---------- Transcode (92% -> 100%) ----------
    emit({"type": "progress", "stage": "transcoding", "percent": 94.0, "eta_sec": 3.0})

    audio_source = input_path if filters.get("keep_audio", True) else None
    try:
        audio_preserved = transcode_to_h264(
            ffmpeg_bin, raw_video_path, final_video_path, audio_source_path=audio_source
        )
    finally:
        if os.path.exists(raw_video_path):
            os.remove(raw_video_path)

    # ---------- Highlight Reel (96% -> 99%) ----------
    highlights_meta: Dict[str, Any]
    if filters.get("highlight_reel", True):
        emit({"type": "progress", "stage": "transcoding", "percent": 96.0, "eta_sec": 4.0})
        try:
            ffmpeg_threads = max(1, int(os.environ.get("FFMPEG_THREADS", "4")))
        except ValueError:
            ffmpeg_threads = 4
        hl_audio_hits = (
            [t for t in audio_hit_times if t <= actual_duration_sec]
            if actual_duration_sec > 0.0
            else list(audio_hit_times)
        )
        speech_intervals = (
            detect_audio_speech_intervals(ffmpeg_bin, input_path, actual_duration_sec)
            if probe_has_audio(ffmpeg_bin, input_path)
            else []
        )
        clean_ball_detected_frames = sum(
            1 for p in ball_analyzer.points if p.image is not None and not p.interpolated
        )
        ball_detected_pct = 100.0 * clean_ball_detected_frames / max(processed_frames, 1)
        fused_rallies, fusion_info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=actual_duration_sec,
            ball_points=ball_analyzer.points,
            frame_assignments=movement_tracker.frame_assignments,
            audio_hit_times=hl_audio_hits,
            ball_detected_pct=ball_detected_pct,
            bounces=bounce_events,
            speech_intervals=speech_intervals,
            pose_timeline=pose_timeline,
        )
        hl_segments, rally_reel_map = build_highlight_segments(
            fused_rallies,
            actual_duration_sec,
            pre_pad=1.0,
            post_pad=1.3,
            merge_gap=1.4,
            source_rallies=rally_events,
        )
        highlights_meta = render_highlight_reel(
            ffmpeg_bin,
            input_path,
            os.path.join(output_dir, "Highlights.mp4"),
            hl_segments,
            actual_duration_sec,
            keep_audio=bool(filters.get("keep_audio", True)),
            threads=ffmpeg_threads,
            rally_reel_map=rally_reel_map,
            fusion_info=fusion_info,
        )
    else:
        highlights_meta = {
            "enabled": False,
            "generated": False,
            "filename": "Highlights.mp4",
            "reason": "disabled",
            "clip_count": 0,
            "original_duration_sec": round(float(actual_duration_sec), 2),
            "highlight_duration_sec": 0.0,
            "dead_time_removed_sec": 0.0,
            "time_saved_pct": 0.0,
            "audio_preserved": False,
            "signals_used": [],
            "audio_hits_detected": 0,
            "segments": [],
            "rally_reel_map": {},
        }

    # ---------- Standalone 600x900 PNGs, Thumbnail, Telemetry & Summary ----------
    cv2.imwrite(
        os.path.join(output_dir, "player_heatmap.png"),
        analytics.render_standalone_player_heatmap(),
    )
    cv2.imwrite(
        os.path.join(output_dir, "ball_heatmap.png"),
        analytics.render_standalone_ball_heatmap(),
    )
    cv2.imwrite(
        os.path.join(output_dir, "kitchen_zones.png"),
        analytics.render_standalone_kitchen_zones(),
    )
    cv2.imwrite(
        os.path.join(output_dir, "bounce_map.png"),
        render_bounce_map_png(ball_analyzer.points, bounces_summary),
    )
    cv2.imwrite(
        os.path.join(output_dir, "player_scatter.png"),
        render_player_scatter_png(movement_tracker, movement_summary),
    )
    if thumb_frame is not None:
        save_thumbnail(thumb_frame, os.path.join(output_dir, "thumbnail.jpg"), width=640)

    processing_time_sec = time.monotonic() - t_start
    summary = analytics.build_summary(
        duration_sec=actual_duration_sec,
        src_fps=src_fps,
        processed_fps=processed_fps,
        processed_frames=processed_frames,
        out_width=out_w,
        out_height=out_h,
        preset=preset_name,
        processing_time_sec=processing_time_sec,
        bounces=bounces_summary,
        ball_speed=ball_speed_summary,
        movement=movement_summary,
        rally_events=rally_events,
        audio_preserved=audio_preserved,
        court_calibration=("manual" if manual_corners is not None else "auto"),
        highlights=highlights_meta,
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

    detections_cache = {
        "schema_version": "1.0",
        "src_w": int(src_w),
        "src_h": int(src_h),
        "src_fps": round(float(src_fps), 3),
        "processed_fps": round(float(processed_fps), 3),
        "duration_sec": round(float(actual_duration_sec), 3),
        "out_w": int(out_w),
        "out_h": int(out_h),
        "preset": preset_name,
        "filters": dict(filters),
        "audio_preserved": bool(audio_preserved),
        "processing_time_sec": round(float(processing_time_sec), 2),
        "court_corners": manual_corners,
        "frames": [
            {
                "raw_idx": int(rec.raw_idx),
                "processed_idx": int(rec.processed_idx),
                "time_sec": round(float(rec.time_sec), 4),
                "players": [[round(float(v), 1) for v in box] for box in rec.players],
                "ball_bbox": (
                    [round(float(v), 1) for v in rec.ball_bbox]
                    if rec.ball_bbox is not None
                    else None
                ),
            }
            for rec in records
        ],
    }

    with open(os.path.join(output_dir, "detections_cache.json"), "w", encoding="utf-8") as f:
        json.dump(detections_cache, f, separators=(",", ":"))
    if os.environ.get("ANALYTICS_SAVE_POSE_TIMELINE") == "1" and pose_timeline:
        with open(os.path.join(output_dir, "pose_timeline.json"), "w", encoding="utf-8") as f:
            json.dump(pose_timeline, f, separators=(",", ":"))

    with open(telemetry_path, "w", encoding="utf-8") as f:
        json.dump(telemetry_payload, f, indent=2)

    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    emit({"type": "done", "summary_path": summary_path, "video_path": final_video_path})
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run ONNX pickleball video analytics.")
    parser.add_argument("--input", required=True, help="Path to input video file")
    parser.add_argument("--output-dir", required=True, help="Output directory for job assets")
    parser.add_argument(
        "--preset",
        default="balanced",
        choices=["balanced", "fast", "full"],
        help="Processing speed/resolution preset",
    )
    parser.add_argument(
        "--filters",
        default=json.dumps(DEFAULT_FILTERS),
        help="JSON dict or comma-separated filter toggles",
    )
    parser.add_argument(
        "--court-corners",
        default=None,
        help="Optional JSON array of 4 normalized [x, y] court corners [TL, TR, BR, BL]",
    )
    args = parser.parse_args()
    try:
        return run_pipeline(args)
    except Exception as exc:
        emit({"type": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
