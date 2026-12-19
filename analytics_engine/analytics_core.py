"""Core pickleball analytics: heatmaps, court zones, kitchen intrusion, rally tempo, and summary generation."""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

import cv2
import numpy as np


BIRD_W = 600
BIRD_H = 900
CANONICAL_SCALE = 0.85
CANONICAL_OFFSET_X = 130.0
CANONICAL_OFFSET_Y = 76.0

COURT_CONNECTIONS: Tuple[Tuple[int, int], ...] = (
    (0, 1), (1, 2),
    (3, 4), (4, 5),
    (6, 7), (7, 8),
    (9, 10), (10, 11),
    (0, 3), (3, 6), (6, 9),
    (1, 4), (4, 7), (7, 10),
    (2, 5), (5, 8), (8, 11),
)


def canonical_to_canvas_pt(pt: Optional[Sequence[float]]) -> Optional[Tuple[float, float]]:
    """Map a single (x, y) point from canonical [0..400, 0..880] into (600, 900) canvas coords."""
    if pt is None:
        return None
    x, y = float(pt[0]), float(pt[1])
    return (
        x * CANONICAL_SCALE + CANONICAL_OFFSET_X,
        y * CANONICAL_SCALE + CANONICAL_OFFSET_Y,
    )


def canonical_to_canvas_pts(pts: Optional[np.ndarray]) -> Optional[np.ndarray]:
    """Map (N, 2) canonical points into (600, 900) canvas coords."""
    if pts is None:
        return None
    arr = np.asarray(pts, dtype=np.float32).reshape(-1, 2).copy()
    arr[:, 0] = arr[:, 0] * CANONICAL_SCALE + CANONICAL_OFFSET_X
    arr[:, 1] = arr[:, 1] * CANONICAL_SCALE + CANONICAL_OFFSET_Y
    return arr


def draw_court_blueprint(canvas: np.ndarray, line_color: Tuple[int, int, int] = (210, 220, 230)) -> None:
    """Draw a clean canonical pickleball court outline on a (BIRD_H, BIRD_W, 3) canvas."""
    x0 = int(round(0 * CANONICAL_SCALE + CANONICAL_OFFSET_X))
    x1 = int(round(400 * CANONICAL_SCALE + CANONICAL_OFFSET_X))
    xm = int(round(200 * CANONICAL_SCALE + CANONICAL_OFFSET_X))

    y0 = int(round(0 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))
    yk_top = int(round(300 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))
    ynet = int(round(440 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))
    yk_bot = int(round(580 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))
    y1 = int(round(880 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))

    # Court surface & subtle NVZ tint
    cv2.rectangle(canvas, (x0, y0), (x1, y1), (28, 38, 52), -1)
    cv2.rectangle(canvas, (x0, yk_top), (x1, yk_bot), (38, 52, 72), -1)

    # Outer boundary & kitchen lines
    cv2.rectangle(canvas, (x0, y0), (x1, y1), line_color, 2, cv2.LINE_AA)
    cv2.line(canvas, (x0, yk_top), (x1, yk_top), line_color, 2, cv2.LINE_AA)
    cv2.line(canvas, (x0, yk_bot), (x1, yk_bot), line_color, 2, cv2.LINE_AA)
    # Center service lines (only backcourts, not through kitchen)
    cv2.line(canvas, (xm, y0), (xm, yk_top), line_color, 2, cv2.LINE_AA)
    cv2.line(canvas, (xm, yk_bot), (xm, y1), line_color, 2, cv2.LINE_AA)
    # Net line (dashed look via brighter accent)
    cv2.line(canvas, (x0 - 8, ynet), (x1 + 8, ynet), (110, 220, 255), 2, cv2.LINE_AA)


class PickleballAnalytics:
    """Maintains per-frame heatmaps, court zones, kitchen intrusion, and rally tempo."""

    def __init__(self, filters: Optional[Dict[str, bool]] = None):
        default_filters = {
            "player_heatmap": True,
            "ball_heatmap": True,
            "kitchen_detection": True,
            "court_zone": True,
            "bounce_detection": True,
            "player_tracking": True,
            "keep_audio": True,
            "highlight_reel": True,
        }
        if filters:
            for k in default_filters:
                if k in filters:
                    default_filters[k] = bool(filters[k])
        self.filters = default_filters

        self.canvas_w = BIRD_W
        self.canvas_h = BIRD_H
        self.player_heat_accum: Optional[np.ndarray] = None
        self.ball_heat_accum: Optional[np.ndarray] = None

        # Kitchen & zone counters
        self.zone_counts: Dict[str, int] = defaultdict(int)
        self.players_in_kitchen: Set[int] = set()
        self.kitchen_hits_last_frame: int = 0
        self.frames_with_player_in_kitchen: int = 0
        self.total_players_in_kitchen: int = 0

        # Detection quality counters
        self.court_locked_frames: int = 0
        self.ball_detected_frames: int = 0
        self.total_players_detected: int = 0

        # Heatmap parameters
        self.stamp_radius_player = 14
        self.stamp_sigma_player = 8.0
        self.stamp_radius_ball = 10
        self.stamp_sigma_ball = 5.0

        self._base_inc_player = 1.5
        self._base_inc_ball = 2.0
        self.increment_per_hit_player = self._base_inc_player
        self.increment_per_hit_ball = self._base_inc_ball

        self.blur_kernel = 15
        self.clip_percentiles = (2.0, 98.0)
        self.gamma = 0.90
        self.heat_alpha_player = 0.62
        self.heat_alpha_ball = 0.62

        self._player_kernel = self._make_gaussian_kernel(
            self.stamp_radius_player, self.stamp_sigma_player
        )
        self._ball_kernel = self._make_gaussian_kernel(
            self.stamp_radius_ball, self.stamp_sigma_ball
        )

        # Video context
        self._total_frames: int = 1
        self._fps: float = 15.0

        # Dynamic kitchen band & court bounds (in canvas coords)
        self._kitchen_y_min: Optional[float] = None
        self._kitchen_y_max: Optional[float] = None
        self._kitchen_ema_alpha = 0.2

        self._court_bounds: Optional[Tuple[float, float, float, float]] = None
        self._bounds_alpha = 0.2

        # Rally state machine
        self._rally_active = False
        self._rally_frames = 0
        self._gap_frames = 0
        self._gap_threshold = max(3, int(round(2.2 * self._fps)))
        self._rallies: List[int] = []
        self._elapsed_frames = 0
        self._precomputed_rallies: Optional[List[Dict[str, Any]]] = None

        # Dynamic zone polygons in canvas coords
        self._zone_polys: Dict[str, Optional[np.ndarray]] = {
            "backcourt_top": None,
            "kitchen": None,
            "backcourt_bottom": None,
        }

        self._cached_heat_color: Dict[str, Tuple[int, Tuple[int, int], np.ndarray]] = {}
        self._gamma_lut: Optional[Tuple[float, np.ndarray]] = None

        self.set_canvas_size(BIRD_W, BIRD_H)

    def set_canvas_size(self, width: int, height: int) -> None:
        self.canvas_w = int(width)
        self.canvas_h = int(height)
        self._cached_heat_color.clear()
        self._init_canonical_geometry()
        if self.filters.get("player_heatmap", True):
            self.player_heat_accum = np.zeros((self.canvas_h, self.canvas_w), dtype=np.float32)
        else:
            self.player_heat_accum = None
        if self.filters.get("ball_heatmap", True):
            self.ball_heat_accum = np.zeros((self.canvas_h, self.canvas_w), dtype=np.float32)
        else:
            self.ball_heat_accum = None

    def _init_canonical_geometry(self) -> None:
        """Lock court bounds, kitchen band, and zone polygons to the canonical regulation rectangle."""
        x0 = float(CANONICAL_OFFSET_X)
        x1 = float(400.0 * CANONICAL_SCALE + CANONICAL_OFFSET_X)
        y0 = float(CANONICAL_OFFSET_Y)
        yk_top = float(300.0 * CANONICAL_SCALE + CANONICAL_OFFSET_Y)
        yk_bot = float(580.0 * CANONICAL_SCALE + CANONICAL_OFFSET_Y)
        y1 = float(880.0 * CANONICAL_SCALE + CANONICAL_OFFSET_Y)

        self._kitchen_y_min = yk_top
        self._kitchen_y_max = yk_bot
        self._court_bounds = (x0, y0, x1, y1)
        self._zone_polys["backcourt_top"] = np.array(
            [[x0, y0], [x1, y0], [x1, yk_top], [x0, yk_top]], dtype=np.float32
        )
        self._zone_polys["kitchen"] = np.array(
            [[x0, yk_top], [x1, yk_top], [x1, yk_bot], [x0, yk_bot]], dtype=np.float32
        )
        self._zone_polys["backcourt_bottom"] = np.array(
            [[x0, yk_bot], [x1, yk_bot], [x1, y1], [x0, y1]], dtype=np.float32
        )

    def set_video_context(self, total_frames: int, fps: float = 15.0) -> None:
        """Tune adaptive heatmap gain/gamma/contrast and rally gap threshold to processed fps."""
        self._total_frames = max(int(total_frames or 1), 1)
        self._fps = max(float(fps or 15.0), 1.0)
        self._gap_threshold = max(3, int(round(2.2 * self._fps)))

        ref_frames = self._fps * 300.0
        raw_gain = (ref_frames / self._total_frames) ** 0.5
        gain = float(np.clip(raw_gain, 0.80, 1.80))

        self.increment_per_hit_player = self._base_inc_player * gain
        self.increment_per_hit_ball = self._base_inc_ball * gain

        n30s = self._fps * 30.0
        n10m = self._fps * 600.0
        self.gamma = float(np.clip(np.interp(self._total_frames, [n30s, n10m], [0.90, 1.05]), 0.90, 1.05))
        lo = float(np.interp(self._total_frames, [n30s, n10m], [4.0, 1.5]))
        hi = float(np.interp(self._total_frames, [n30s, n10m], [98.5, 99.2]))
        self.clip_percentiles = (lo, hi)

    def update_geometry_from_keypoints(self, canvas_kpts: Optional[np.ndarray]) -> None:
        """Keep court bounds, kitchen band, and zone polygons locked to canonical regulation geometry."""
        if self._court_bounds is None or self._kitchen_y_min is None:
            self._init_canonical_geometry()

    def update_kitchen_from_keypoints(self, proj_kpts: Optional[np.ndarray]) -> None:
        if proj_kpts is None:
            return
        pts = np.asarray(proj_kpts, dtype=np.float32).reshape(-1, 2)
        if pts.shape[0] < 12:
            return
        row1_y = float(np.mean(pts[3:6, 1]))
        row2_y = float(np.mean(pts[6:9, 1]))
        y_min_new = min(row1_y, row2_y)
        y_max_new = max(row1_y, row2_y)

        if self._kitchen_y_min is None or self._kitchen_y_max is None:
            self._kitchen_y_min = y_min_new
            self._kitchen_y_max = y_max_new
        else:
            a = self._kitchen_ema_alpha
            self._kitchen_y_min = (1.0 - a) * self._kitchen_y_min + a * y_min_new
            self._kitchen_y_max = (1.0 - a) * self._kitchen_y_max + a * y_max_new

    def update_court_bounds_from_keypoints(self, proj_kpts: Optional[np.ndarray]) -> None:
        if proj_kpts is None:
            return
        pts = np.asarray(proj_kpts, dtype=np.float32).reshape(-1, 2)
        if pts.size == 0:
            return
        xmin, ymin = float(np.min(pts[:, 0])), float(np.min(pts[:, 1]))
        xmax, ymax = float(np.max(pts[:, 0])), float(np.max(pts[:, 1]))

        if self._court_bounds is None:
            self._court_bounds = (xmin, ymin, xmax, ymax)
        else:
            ax = self._bounds_alpha
            pxmin, pymin, pxmax, pymax = self._court_bounds
            self._court_bounds = (
                (1.0 - ax) * pxmin + ax * xmin,
                (1.0 - ax) * pymin + ax * ymin,
                (1.0 - ax) * pxmax + ax * xmax,
                (1.0 - ax) * pymax + ax * ymax,
            )

    def update_zones_from_keypoints(self, proj_kpts: Optional[np.ndarray]) -> None:
        if proj_kpts is None:
            return
        pts = np.asarray(proj_kpts, dtype=np.float32).reshape(-1, 2)
        if pts.shape[0] < 12:
            return

        def row_lr(i: int) -> Tuple[np.ndarray, np.ndarray]:
            return pts[i * 3 + 0], pts[i * 3 + 2]

        l0, r0 = row_lr(0)
        l1, r1 = row_lr(1)
        l2, r2 = row_lr(2)
        l3, r3 = row_lr(3)

        self._zone_polys["backcourt_top"] = np.array([l0, r0, r1, l1], dtype=np.float32)
        self._zone_polys["kitchen"] = np.array([l1, r1, r2, l2], dtype=np.float32)
        self._zone_polys["backcourt_bottom"] = np.array([l2, r2, r3, l3], dtype=np.float32)

    def update_counters(
        self,
        frame_idx: int,
        canvas_players: Optional[Iterable[Tuple[float, float]]],
        canvas_ball: Optional[Tuple[float, float]],
        court_locked: bool = False,
        ball_detected: bool = False,
        num_players_raw: Optional[int] = None,
    ) -> None:
        """Update per-frame zone occupancy, kitchen presence, heatmaps, and rally state machine."""
        players_list = list(canvas_players or [])

        if court_locked:
            self.court_locked_frames += 1
        if ball_detected:
            self.ball_detected_frames += 1
        self.total_players_detected += (
            num_players_raw if num_players_raw is not None else len(players_list)
        )

        # Zone occupancy counts
        for pt in players_list:
            zone = self._get_zone(pt)
            if zone:
                self.zone_counts[zone] += 1

        # Kitchen intrusion this frame
        current_in = {i for i, pt in enumerate(players_list) if self._in_kitchen(pt)}
        self.players_in_kitchen = current_in
        self.kitchen_hits_last_frame = len(current_in)
        if current_in:
            self.frames_with_player_in_kitchen += 1
            self.total_players_in_kitchen += len(current_in)

        # Heat accumulation
        if self.player_heat_accum is not None:
            for pt in players_list:
                x, y = int(round(pt[0])), int(round(pt[1]))
                self._stamp(
                    self.player_heat_accum, x, y, self._player_kernel, self.increment_per_hit_player
                )

        if self.ball_heat_accum is not None and canvas_ball is not None:
            x, y = int(round(canvas_ball[0])), int(round(canvas_ball[1]))
            self._stamp(
                self.ball_heat_accum, x, y, self._ball_kernel, self.increment_per_hit_ball
            )

        # Rally state machine
        self._elapsed_frames += 1
        in_play = self._ball_in_bounds(canvas_ball)
        if in_play:
            self._rally_active = True
            self._rally_frames += 1
            self._gap_frames = 0
        elif self._rally_active:
            self._gap_frames += 1
            if self._gap_frames >= self._gap_threshold:
                if self._rally_frames > 0:
                    self._rallies.append(self._rally_frames)
                self._rally_active = False
                self._rally_frames = 0
                self._gap_frames = 0

    def finalize(self) -> None:
        """Close any in-progress rally at the end of the video."""
        if self._rally_active and self._rally_frames > 0:
            self._rallies.append(self._rally_frames)
            self._rally_active = False
            self._rally_frames = 0
            self._gap_frames = 0

    # ---------- Panel renderers (for composite 2x2 grid) ----------
    def panel_player_heatmap(
        self,
        panel_size: Tuple[int, int],
        bird_reference: Optional[np.ndarray] = None,
        frame_idx: Optional[int] = None,
        refresh_interval: int = 1,
    ) -> np.ndarray:
        return self._render_heatmap_panel(
            self.player_heat_accum,
            panel_size,
            "Player Heatmap",
            bird_reference=bird_reference,
            alpha=self.heat_alpha_player,
            cache_key="player",
            frame_idx=frame_idx,
            refresh_interval=refresh_interval,
        )

    def panel_ball_heatmap(
        self,
        panel_size: Tuple[int, int],
        bird_reference: Optional[np.ndarray] = None,
        frame_idx: Optional[int] = None,
        refresh_interval: int = 1,
    ) -> np.ndarray:
        return self._render_heatmap_panel(
            self.ball_heat_accum,
            panel_size,
            "Ball Heatmap",
            bird_reference=bird_reference,
            alpha=self.heat_alpha_ball,
            cache_key="ball",
            frame_idx=frame_idx,
            refresh_interval=refresh_interval,
        )

    def panel_kitchen_intrusion(
        self,
        projected_players: Optional[Iterable[Tuple[float, float]]],
        panel_size: Tuple[int, int],
    ) -> np.ndarray:
        w, h = panel_size
        img = np.full((h, w, 3), (14, 19, 27), dtype=np.uint8)

        if not self.filters.get("kitchen_detection", True):
            cv2.putText(
                img,
                "Kitchen (off)",
                (10, 26),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                (170, 175, 185),
                1,
                cv2.LINE_AA,
            )
            return img

        sx = w / max(self.canvas_w, 1)
        sy = h / max(self.canvas_h, 1)

        if self.filters.get("court_zone", True):
            top_poly = self._scale_poly(self._zone_polys.get("backcourt_top"), sx, sy)
            kit_poly = self._scale_poly(self._zone_polys.get("kitchen"), sx, sy)
            bot_poly = self._scale_poly(self._zone_polys.get("backcourt_bottom"), sx, sy)
            if top_poly is not None and kit_poly is not None and bot_poly is not None:
                cv2.fillPoly(img, [top_poly], (42, 48, 60))
                cv2.fillPoly(img, [kit_poly], (30, 65, 155))
                cv2.fillPoly(img, [bot_poly], (42, 48, 60))
                cv2.polylines(img, [top_poly, kit_poly, bot_poly], True, (150, 165, 185), 1, cv2.LINE_AA)
            else:
                y_min, y_max = self._current_kitchen_bounds_with_fallback()
                x0 = int(CANONICAL_OFFSET_X * sx)
                x1 = int((400 * CANONICAL_SCALE + CANONICAL_OFFSET_X) * sx)
                cv2.rectangle(img, (x0, int(y_min * sy)), (x1, int(y_max * sy)), (30, 65, 155), -1)

        current_in: List[int] = []
        for i, pt in enumerate(projected_players or []):
            px, py = int(round(pt[0] * sx)), int(round(pt[1] * sy))
            in_k = self._in_kitchen(pt)
            if in_k:
                current_in.append(i)
            color = (60, 80, 255) if in_k else (80, 235, 120)
            cv2.circle(img, (px, py), 5, color, -1, cv2.LINE_AA)
            cv2.putText(
                img, f"P{i}", (px + 6, py - 4),
                cv2.FONT_HERSHEY_SIMPLEX, 0.4, (240, 245, 250), 1, cv2.LINE_AA
            )

        cv2.putText(
            img, "Kitchen (NVZ)", (10, 22),
            cv2.FONT_HERSHEY_SIMPLEX, 0.52, (235, 240, 245), 1, cv2.LINE_AA
        )
        if current_in:
            label = f"In kitchen: {', '.join(f'P{pid}' for pid in current_in)}"
            col = (80, 215, 255)
        else:
            label = "In kitchen: none"
            col = (155, 165, 175)
        cv2.putText(
            img, label, (10, 44),
            cv2.FONT_HERSHEY_SIMPLEX, 0.45, col, 1, cv2.LINE_AA
        )
        return img

    def set_rally_events(self, rally_events: Optional[Sequence[Dict[str, Any]]]) -> None:
        """Use post-processed trajectory rallies so the HUD matches summary/timeline rally metrics."""
        self._precomputed_rallies = [dict(ev) for ev in rally_events] if rally_events is not None else None

    def panel_rally_tempo(
        self,
        panel_size: Tuple[int, int],
        bounce_count: Optional[int] = None,
        peak_ball_kmh: Optional[float] = None,
        current_time_sec: Optional[float] = None,
    ) -> np.ndarray:
        w, h = panel_size
        img = np.full((h, w, 3), (14, 19, 27), dtype=np.uint8)

        fps = float(self._fps or 15.0)
        if self._precomputed_rallies is not None:
            t = (
                float(current_time_sec)
                if current_time_sec is not None
                else (self._elapsed_frames / fps)
            )
            completed = [
                ev for ev in self._precomputed_rallies if float(ev.get("end_sec", 0.0)) <= t
            ]
            active_ev = next(
                (
                    ev
                    for ev in self._precomputed_rallies
                    if float(ev.get("start_sec", 0.0)) <= t <= float(ev.get("end_sec", 0.0))
                ),
                None,
            )
            rally_active = active_ev is not None
            current_s = max(0.0, t - float(active_ev["start_sec"])) if active_ev else 0.0
            current_shots = 0
            if active_ev is not None:
                shot_times = active_ev.get("shot_times") or []
                max_ev_shots = int(active_ev.get("shots", len(shot_times)))
                if shot_times:
                    current_shots = min(
                        max_ev_shots,
                        sum(1 for st in shot_times if float(st) <= t + 0.05),
                    )
            hist_durs = [float(ev.get("duration_sec", 0.0)) for ev in completed]
            rally_count = len(completed)
            avg_s = float(np.mean(hist_durs)) if hist_durs else 0.0
            max_s = float(np.max(hist_durs)) if hist_durs else 0.0
            total_shots_so_far = (
                sum(int(ev.get("shots", 0)) for ev in completed) + current_shots
            )
            elapsed_min = t / 60.0
        else:
            rally_active = self._rally_active
            current_s = self._rally_frames / fps
            hist_frames = self._rallies[:]
            rally_count = len(hist_frames)
            avg_s = (float(np.mean(hist_frames)) / fps) if hist_frames else 0.0
            max_s = (float(np.max(hist_frames)) / fps) if hist_frames else 0.0
            current_shots = 0
            total_shots_so_far = 0
            elapsed_min = (self._elapsed_frames / fps) / 60.0

        tempo = (rally_count / elapsed_min) if elapsed_min > 1e-6 else 0.0

        cv2.putText(
            img, "Rally Length & Tempo", (10, 22),
            cv2.FONT_HERSHEY_SIMPLEX, 0.52, (235, 240, 245), 1, cv2.LINE_AA
        )

        box_t = 36
        box_h = max(34, min(46, h // 5))
        cv2.rectangle(img, (10, box_t), (w - 10, box_t + box_h), (42, 52, 68), 1)
        cur_txt = (
            f"Current: {current_s:3.1f}s | {current_shots} sh"
            if (rally_active and current_shots > 0)
            else f"Current: {current_s:4.1f}s"
        )
        cv2.putText(
            img,
            cur_txt,
            (18, box_t + int(box_h * 0.68)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (90, 230, 170) if rally_active else (160, 170, 180),
            1,
            cv2.LINE_AA,
        )

        bar_left = 10
        bar_right = max(w - 10, 20)
        bar_width = bar_right - bar_left
        base_y = box_t + box_h + 14
        bar_h = max(16, min(22, h // 12))
        gap = 8
        scale_s = max(5.0, current_s, avg_s, max_s, 1.0)

        def draw_bar(label: str, val_s: float, row: int) -> None:
            y_top = base_y + row * (bar_h + gap)
            y_bot = y_top + bar_h
            frac = float(np.clip(val_s / scale_s, 0.0, 1.0))
            x_end = bar_left + int(frac * bar_width)
            cv2.rectangle(img, (bar_left, y_top), (bar_right, y_bot), (38, 48, 62), 1)
            if x_end > bar_left:
                cv2.rectangle(img, (bar_left, y_top), (x_end, y_bot), (70, 175, 250), -1)
            cv2.putText(
                img,
                f"{label}: {val_s:4.1f}s",
                (bar_left + 6, y_bot - 4),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.42,
                (235, 240, 245),
                1,
                cv2.LINE_AA,
            )

        draw_bar("Avg", avg_s, 0)
        draw_bar("Max", max_s, 1)

        tempo_y = base_y + 2 * (bar_h + gap) + 22
        cv2.putText(
            img,
            f"Rallies: {rally_count} | {tempo:4.1f}/min",
            (10, min(tempo_y, h - 10)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.42,
            (200, 215, 230),
            1,
            cv2.LINE_AA,
        )
        if (bounce_count is not None or total_shots_so_far > 0) and tempo_y + 22 < h - 6:
            if bounce_count is not None and total_shots_so_far > 0:
                stats_txt = f"Bounces: {int(bounce_count)} | Shots: {total_shots_so_far}"
            elif bounce_count is not None:
                stats_txt = f"Bounces: {int(bounce_count)}"
            else:
                stats_txt = f"Shots: {total_shots_so_far}"
            cv2.putText(
                img,
                stats_txt,
                (10, tempo_y + 22),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.42,
                (120, 235, 165),
                1,
                cv2.LINE_AA,
            )
        if peak_ball_kmh is not None and tempo_y + 44 < h - 4:
            speed_txt = f"Peak Ball: {peak_ball_kmh:4.1f} km/h" if peak_ball_kmh > 0 else "Peak Ball: --"
            cv2.putText(
                img,
                speed_txt,
                (10, tempo_y + 44),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.40,
                (0, 220, 255),
                1,
                cv2.LINE_AA,
            )
        return img

    # ---------- Standalone 600x900 PNG renderers ----------
    def render_standalone_player_heatmap(self) -> np.ndarray:
        """Render a high-resolution (600x900) standalone player heatmap PNG."""
        return self._render_standalone_heatmap(
            self.player_heat_accum,
            title="Player Court Heatmap",
            subtitle="Projected foot positions across court",
            alpha=self.heat_alpha_player,
        )

    def render_standalone_ball_heatmap(self) -> np.ndarray:
        """Render a high-resolution (600x900) standalone ball heatmap PNG."""
        return self._render_standalone_heatmap(
            self.ball_heat_accum,
            title="Ball Trajectory Heatmap",
            subtitle="Projected ball density in bird's-eye space",
            alpha=self.heat_alpha_ball,
        )

    def render_standalone_kitchen_zones(self) -> np.ndarray:
        """Render a high-resolution (600x900) court zones & kitchen occupancy PNG."""
        canvas = np.full((BIRD_H, BIRD_W, 3), (14, 19, 27), dtype=np.uint8)
        draw_court_blueprint(canvas)

        top_poly = self._scale_poly(self._zone_polys.get("backcourt_top"), 1.0, 1.0)
        kit_poly = self._scale_poly(self._zone_polys.get("kitchen"), 1.0, 1.0)
        bot_poly = self._scale_poly(self._zone_polys.get("backcourt_bottom"), 1.0, 1.0)

        overlay = canvas.copy()
        if self.filters.get("court_zone", True) and top_poly is not None and kit_poly is not None and bot_poly is not None:
            cv2.fillPoly(overlay, [top_poly], (65, 110, 165))
            cv2.fillPoly(overlay, [kit_poly], (45, 95, 210))
            cv2.fillPoly(overlay, [bot_poly], (65, 145, 120))
            canvas = cv2.addWeighted(canvas, 0.55, overlay, 0.45, 0)
            cv2.polylines(canvas, [top_poly, kit_poly, bot_poly], True, (220, 230, 240), 2, cv2.LINE_AA)
        else:
            x0 = int(round(CANONICAL_OFFSET_X))
            x1 = int(round(400 * CANONICAL_SCALE + CANONICAL_OFFSET_X))
            y_min, y_max = self._current_kitchen_bounds_with_fallback()
            cv2.rectangle(overlay, (x0, int(y_min)), (x1, int(y_max)), (45, 95, 210), -1)
            canvas = cv2.addWeighted(canvas, 0.55, overlay, 0.45, 0)

        c_top = int(self.zone_counts.get("backcourt_top", 0))
        c_kit = int(self.zone_counts.get("kitchen", 0))
        c_bot = int(self.zone_counts.get("backcourt_bottom", 0))
        tot = c_top + c_kit + c_bot
        p_top = (100.0 * c_top / tot) if tot > 0 else 0.0
        p_kit = (100.0 * c_kit / tot) if tot > 0 else 0.0
        p_bot = (100.0 * c_bot / tot) if tot > 0 else 0.0

        cx = BIRD_W // 2
        y_top_mid = int(round(150 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))
        y_kit_mid = int(round(440 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))
        y_bot_mid = int(round(730 * CANONICAL_SCALE + CANONICAL_OFFSET_Y))

        for label, pct, cy in (
            ("TOP BACKCOURT", p_top, y_top_mid),
            ("KITCHEN (NVZ)", p_kit, y_kit_mid),
            ("BOTTOM BACKCOURT", p_bot, y_bot_mid),
        ):
            cv2.putText(
                canvas, label, (cx - 105, cy - 10),
                cv2.FONT_HERSHEY_SIMPLEX, 0.62, (235, 242, 250), 2, cv2.LINE_AA
            )
            cv2.putText(
                canvas, f"{pct:5.1f}% occupancy", (cx - 95, cy + 20),
                cv2.FONT_HERSHEY_SIMPLEX, 0.55, (140, 235, 195), 1, cv2.LINE_AA
            )

        cv2.putText(
            canvas, "Court Zones & Kitchen NVZ", (24, 34),
            cv2.FONT_HERSHEY_SIMPLEX, 0.78, (240, 245, 250), 2, cv2.LINE_AA
        )
        pres_pct = (
            100.0 * self.frames_with_player_in_kitchen / max(self._elapsed_frames, 1)
        )
        cv2.putText(
            canvas,
            f"Kitchen presence: {pres_pct:.1f}% of frames | Total zone hits: {tot}",
            (24, BIRD_H - 22),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.52,
            (190, 205, 220),
            1,
            cv2.LINE_AA,
        )
        return canvas

    def _render_standalone_heatmap(
        self,
        accum: Optional[np.ndarray],
        title: str,
        subtitle: str,
        alpha: float,
    ) -> np.ndarray:
        base = np.full((BIRD_H, BIRD_W, 3), (14, 19, 27), dtype=np.uint8)
        draw_court_blueprint(base)

        if accum is None:
            cv2.putText(
                base, f"{title} (disabled)", (24, 38),
                cv2.FONT_HERSHEY_SIMPLEX, 0.75, (200, 205, 215), 2, cv2.LINE_AA
            )
            return base

        heat_color = self._colorize_accum(accum)
        if np.any(accum > 0):
            # Mask out zero-heat pixels so court lines stay crisp where there is no activity
            k = self.blur_kernel if self.blur_kernel % 2 == 1 else self.blur_kernel + 1
            blurred = cv2.GaussianBlur(accum, (k, k), 0) if k > 1 else accum
            mask = blurred > (float(blurred.max()) * 0.02)
            blended = cv2.addWeighted(base, 1.0 - alpha, heat_color, alpha, 0)
            out = base.copy()
            out[mask] = blended[mask]
        else:
            out = base

        cv2.putText(
            out, title, (24, 34),
            cv2.FONT_HERSHEY_SIMPLEX, 0.78, (240, 245, 250), 2, cv2.LINE_AA
        )
        cv2.putText(
            out, subtitle, (24, BIRD_H - 22),
            cv2.FONT_HERSHEY_SIMPLEX, 0.50, (185, 200, 215), 1, cv2.LINE_AA
        )
        return out

    # ---------- Summary builder ----------
    def build_summary(
        self,
        duration_sec: float,
        src_fps: float,
        processed_fps: float,
        processed_frames: int,
        out_width: int,
        out_height: int,
        preset: str,
        processing_time_sec: float,
        bounces: Optional[Dict[str, Any]] = None,
        ball_speed: Optional[Dict[str, Any]] = None,
        movement: Optional[Dict[str, Any]] = None,
        rally_events: Optional[List[Dict[str, Any]]] = None,
        audio_preserved: bool = False,
        court_calibration: str = "auto",
        recalibrated_at: Optional[str] = None,
        recalibration_time_sec: Optional[float] = None,
        highlights: Optional[Dict[str, Any]] = None,
        scoreboard: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Assemble the exact JSON summary schema required by backend and frontend."""
        fps = max(float(processed_fps or self._fps or 15.0), 1e-6)
        if rally_events is not None:
            events_out = list(rally_events)
            durations_sec = [round(float(ev["duration_sec"]), 2) for ev in events_out]
        else:
            durations_sec = [round(f / fps, 2) for f in self._rallies]
            events_out = []
            cursor = 0.0
            for idx, dur in enumerate(durations_sec, start=1):
                events_out.append(
                    {
                        "index": idx,
                        "start_sec": round(cursor, 2),
                        "end_sec": round(cursor + dur, 2),
                        "duration_sec": dur,
                        "bounces": 0,
                    }
                )
                cursor += dur

        rally_count = len(durations_sec)
        avg_sec = round(float(np.mean(durations_sec)), 2) if durations_sec else 0.0
        longest_sec = round(float(np.max(durations_sec)), 2) if durations_sec else 0.0
        shortest_sec = round(float(np.min(durations_sec)), 2) if durations_sec else 0.0
        elapsed_min = max((max(self._elapsed_frames, processed_frames) / fps) / 60.0, 1e-6)
        tempo_per_min = round(rally_count / elapsed_min, 2)
        shots_per_rally = [int(ev.get("shots", 0)) for ev in events_out if "shots" in ev]
        total_shots = int(sum(shots_per_rally)) if shots_per_rally else 0
        avg_shots = round(float(np.mean(shots_per_rally)), 2) if shots_per_rally else 0.0
        longest_shots = int(np.max(shots_per_rally)) if shots_per_rally else 0

        pf = max(int(processed_frames), 1)
        kitchen_presence_pct = round(100.0 * self.frames_with_player_in_kitchen / pf, 1)
        avg_players_in_kitchen = round(self.total_players_in_kitchen / pf, 2)

        c_top = int(self.zone_counts.get("backcourt_top", 0))
        c_kit = int(self.zone_counts.get("kitchen", 0))
        c_bot = int(self.zone_counts.get("backcourt_bottom", 0))
        total_zone_hits = c_top + c_kit + c_bot
        if total_zone_hits > 0:
            backcourt_top_pct = round(100.0 * c_top / total_zone_hits, 1)
            kitchen_pct = round(100.0 * c_kit / total_zone_hits, 1)
            backcourt_bottom_pct = round(100.0 * c_bot / total_zone_hits, 1)
        else:
            backcourt_top_pct = 0.0
            kitchen_pct = 0.0
            backcourt_bottom_pct = 0.0

        bounces_out = bounces or {
            "total": 0,
            "in_bounds": 0,
            "out_of_bounds": 0,
            "in_pct": 0.0,
            "zones": {
                "top_backcourt": 0,
                "top_kitchen": 0,
                "bottom_kitchen": 0,
                "bottom_backcourt": 0,
                "out": 0,
            },
            "sides": {"far": 0, "near": 0},
            "events": [],
        }
        ball_speed_out = ball_speed or {
            "peak_kmh": 0.0,
            "peak_mph": 0.0,
            "avg_kmh": 0.0,
            "avg_mph": 0.0,
            "samples": 0,
        }
        empty_side = {
            "distance_m": 0.0,
            "avg_speed_ms": 0.0,
            "avg_speed_kmh": 0.0,
            "peak_speed_ms": 0.0,
            "peak_speed_kmh": 0.0,
            "kitchen_pct": 0.0,
            "active_frames": 0,
        }
        movement_out = movement or {
            "total_distance_m": 0.0,
            "avg_speed_ms": 0.0,
            "avg_speed_kmh": 0.0,
            "peak_speed_ms": 0.0,
            "peak_speed_kmh": 0.0,
            "sides": {"far": dict(empty_side), "near": dict(empty_side)},
            "players": {},
        }

        assets: Dict[str, str] = {
            "video": "Main_overlay.mp4",
            "player_heatmap": "player_heatmap.png",
            "ball_heatmap": "ball_heatmap.png",
            "kitchen_zones": "kitchen_zones.png",
            "bounce_map": "bounce_map.png",
            "player_scatter": "player_scatter.png",
            "thumbnail": "thumbnail.jpg",
            "reference_frame": "reference_frame.jpg",
            "telemetry": "telemetry.json",
        }
        if highlights and highlights.get("generated"):
            assets["highlights"] = str(highlights.get("filename") or "Highlights.mp4")

        return {
            "duration_sec": round(float(duration_sec), 2),
            "src_fps": round(float(src_fps), 2),
            "processed_fps": round(float(processed_fps), 2),
            "processed_frames": int(processed_frames),
            "resolution": {"width": int(out_width), "height": int(out_height)},
            "preset": str(preset),
            "court_calibration": str(court_calibration),
            "filters": dict(self.filters),
            "audio_preserved": bool(audio_preserved),
            "rallies": {
                "count": rally_count,
                "avg_sec": avg_sec,
                "longest_sec": longest_sec,
                "shortest_sec": shortest_sec,
                "tempo_per_min": tempo_per_min,
                "durations_sec": durations_sec,
                "total_shots": total_shots,
                "avg_shots": avg_shots,
                "longest_shots": longest_shots,
                "events": events_out,
            },
            "bounces": bounces_out,
            "ball_speed": ball_speed_out,
            "movement": movement_out,
            "kitchen": {
                "frames_with_player_in_kitchen": int(self.frames_with_player_in_kitchen),
                "kitchen_presence_pct": kitchen_presence_pct,
                "avg_players_in_kitchen": avg_players_in_kitchen,
                "total_zone_hits": total_zone_hits,
            },
            "zones": {
                "backcourt_top_pct": backcourt_top_pct,
                "kitchen_pct": kitchen_pct,
                "backcourt_bottom_pct": backcourt_bottom_pct,
                "counts": {
                    "backcourt_top": c_top,
                    "kitchen": c_kit,
                    "backcourt_bottom": c_bot,
                },
            },
            "detection_quality": {
                "court_lock_pct": round(100.0 * self.court_locked_frames / pf, 1),
                "ball_detected_pct": round(100.0 * self.ball_detected_frames / pf, 1),
                "avg_players_detected": round(self.total_players_detected / pf, 2),
            },
            "processing_time_sec": round(float(processing_time_sec), 2),
            "recalibrated_at": recalibrated_at,
            "recalibration_time_sec": (
                round(float(recalibration_time_sec), 2)
                if recalibration_time_sec is not None
                else None
            ),
            "highlights": highlights,
            "scoreboard": scoreboard,
            "assets": assets,
        }

    # ---------- Internal helpers ----------
    def _apply_gamma_lut(self, heat8: np.ndarray) -> np.ndarray:
        if not self.gamma or self.gamma == 1.0:
            return heat8
        if self._gamma_lut is None or abs(self._gamma_lut[0] - self.gamma) > 1e-6:
            table = np.clip(
                ((np.arange(256, dtype=np.float32) / 255.0) ** (1.0 / self.gamma)) * 255.0,
                0,
                255,
            ).astype(np.uint8)
            self._gamma_lut = (self.gamma, table)
        return cv2.LUT(heat8, self._gamma_lut[1])

    def _colorize_accum(self, accum: np.ndarray) -> np.ndarray:
        k = self.blur_kernel if self.blur_kernel % 2 == 1 else self.blur_kernel + 1
        blurred = cv2.GaussianBlur(accum, (k, k), 0) if k > 1 else accum
        heat8 = self._apply_gamma_lut(self._to_uint8_with_auto_contrast(blurred))
        return cv2.applyColorMap(heat8, cv2.COLORMAP_JET)

    def _colorize_accum_for_panel(
        self, accum: np.ndarray, panel_size: Tuple[int, int]
    ) -> np.ndarray:
        w, h = panel_size
        small = cv2.resize(accum, (w, h), interpolation=cv2.INTER_AREA)
        k = max(3, int(round(self.blur_kernel * (w / max(BIRD_W, 1)))) | 1)
        blurred = cv2.GaussianBlur(small, (k, k), 0)
        heat8 = self._apply_gamma_lut(self._to_uint8_with_auto_contrast(blurred))
        return cv2.applyColorMap(heat8, cv2.COLORMAP_JET)

    def _render_heatmap_panel(
        self,
        accum: Optional[np.ndarray],
        panel_size: Tuple[int, int],
        title: str,
        bird_reference: Optional[np.ndarray] = None,
        alpha: float = 0.60,
        cache_key: Optional[str] = None,
        frame_idx: Optional[int] = None,
        refresh_interval: int = 1,
    ) -> np.ndarray:
        w, h = panel_size
        out = np.full((h, w, 3), (14, 19, 27), dtype=np.uint8)

        if accum is None:
            cv2.putText(
                out, f"{title} (off)", (10, 26),
                cv2.FONT_HERSHEY_SIMPLEX, 0.52, (170, 175, 185), 1, cv2.LINE_AA
            )
            return out

        color: Optional[np.ndarray] = None
        if cache_key is not None and frame_idx is not None and refresh_interval > 1:
            cached = self._cached_heat_color.get(cache_key)
            if (
                cached is not None
                and cached[1] == (w, h)
                and (frame_idx - cached[0]) < refresh_interval
            ):
                color = cached[2]

        if color is None:
            color = self._colorize_accum_for_panel(accum, (w, h))
            if cache_key is not None and frame_idx is not None:
                self._cached_heat_color[cache_key] = (frame_idx, (w, h), color)

        if bird_reference is not None:
            bird_resized = cv2.resize(bird_reference, (w, h), interpolation=cv2.INTER_AREA)
            blended = cv2.addWeighted(bird_resized, 1.0 - alpha, color, alpha, 0)
            cv2.putText(
                blended, title, (10, 22),
                cv2.FONT_HERSHEY_SIMPLEX, 0.52, (235, 240, 245), 1, cv2.LINE_AA
            )
            return blended

        cv2.putText(
            color, title, (10, 22),
            cv2.FONT_HERSHEY_SIMPLEX, 0.52, (235, 240, 245), 1, cv2.LINE_AA
        )
        return color.copy()

    def _to_uint8_with_auto_contrast(self, arr: np.ndarray) -> np.ndarray:
        nz = arr[arr > 0]
        if nz.size == 0:
            return np.zeros_like(arr, dtype=np.uint8)
        lo_p, hi_p = self.clip_percentiles
        lo = float(np.percentile(nz, lo_p))
        hi = float(np.percentile(nz, hi_p))
        if hi <= lo:
            hi, lo = float(nz.max()), float(nz.min())
        arr_clip = np.clip(arr, lo, hi)
        norm = (arr_clip - lo) / max(hi - lo, 1e-6)
        return np.clip(norm * 255.0, 0, 255).astype(np.uint8)

    @staticmethod
    def _make_gaussian_kernel(radius: int, sigma: float) -> np.ndarray:
        ax = np.arange(-radius, radius + 1, dtype=np.float32)
        xx, yy = np.meshgrid(ax, ax)
        kernel = np.exp(-(xx ** 2 + yy ** 2) / (2.0 * sigma ** 2))
        kernel /= float(kernel.sum()) + 1e-12
        return kernel.astype(np.float32)

    def _stamp(
        self, accum: np.ndarray, x: int, y: int, kernel: np.ndarray, weight: float
    ) -> None:
        if not (0 <= x < self.canvas_w and 0 <= y < self.canvas_h):
            return
        r = (kernel.shape[0] - 1) // 2
        x0 = max(x - r, 0)
        y0 = max(y - r, 0)
        x1 = min(x + r + 1, self.canvas_w)
        y1 = min(y + r + 1, self.canvas_h)
        kx0 = r - (x - x0)
        ky0 = r - (y - y0)
        kx1 = kx0 + (x1 - x0)
        ky1 = ky0 + (y1 - y0)
        accum[y0:y1, x0:x1] += kernel[ky0:ky1, kx0:kx1] * weight

    def _current_kitchen_bounds_with_fallback(self) -> Tuple[float, float]:
        if self._kitchen_y_min is not None and self._kitchen_y_max is not None:
            return self._kitchen_y_min, self._kitchen_y_max
        return (
            300.0 * CANONICAL_SCALE + CANONICAL_OFFSET_Y,
            580.0 * CANONICAL_SCALE + CANONICAL_OFFSET_Y,
        )

    def _get_zone(self, pt: Tuple[float, float]) -> Optional[str]:
        _, y = pt
        y_min, y_max = self._current_kitchen_bounds_with_fallback()
        if y <= y_min:
            return "backcourt_top"
        if y <= y_max:
            return "kitchen"
        return "backcourt_bottom"

    def _in_kitchen(self, pt: Tuple[float, float]) -> bool:
        _, y = pt
        y_min, y_max = self._current_kitchen_bounds_with_fallback()
        y_eps = 0.01 * self.canvas_h
        return (y_min - y_eps) <= y <= (y_max + y_eps)

    def _ball_in_bounds(self, ball_proj: Optional[Tuple[float, float]]) -> bool:
        if ball_proj is None or self._court_bounds is None:
            return False
        x, y = ball_proj
        xmin, ymin, xmax, ymax = self._court_bounds
        tol = 8.0
        return (xmin - tol) <= x <= (xmax + tol) and (ymin - tol) <= y <= (ymax + tol)

    @staticmethod
    def _scale_poly(
        poly: Optional[np.ndarray], sx: float, sy: float
    ) -> Optional[np.ndarray]:
        if poly is None:
            return None
        out = poly.copy()
        out[:, 0] *= sx
        out[:, 1] *= sy
        return out.astype(np.int32)


def build_telemetry_payload(
    summary: Dict[str, Any],
    preset_name: str,
    audio_preserved: bool,
    bounces_summary: Dict[str, Any],
    ball_speed_summary: Dict[str, Any],
    movement_summary: Dict[str, Any],
    ball_points: Sequence[Any],
    frame_assignments: Dict[int, List[Dict[str, Any]]],
) -> Dict[str, Any]:
    """Build structured telemetry.json payload shared by full analysis and fast recalibration."""
    return {
        "schema_version": "2.0",
        "meta": {
            "duration_sec": summary["duration_sec"],
            "src_fps": summary["src_fps"],
            "processed_fps": summary["processed_fps"],
            "processed_frames": summary["processed_frames"],
            "preset": preset_name,
            "court_calibration": summary.get("court_calibration", "auto"),
            "audio_preserved": bool(audio_preserved),
            "court_calibration_m": {
                "width": 6.096,
                "length": 13.4112,
                "kitchen_depth": 2.1336,
                "net_y": 6.7056,
            },
        },
        "rallies": summary["rallies"],
        "bounces": bounces_summary,
        "ball_speed": ball_speed_summary,
        "movement": movement_summary,
        "frames": [
            {
                "frame": int(pt.frame_idx),
                "time_sec": round(float(pt.time_sec), 3),
                "ball_image": (
                    [round(pt.image[0], 1), round(pt.image[1], 1)]
                    if pt.image is not None
                    else None
                ),
                "ball_court_m": (
                    [round(pt.court_m[0], 3), round(pt.court_m[1], 3)]
                    if pt.court_m is not None
                    else None
                ),
                "ball_interpolated": bool(pt.interpolated),
                "players": [
                    {
                        "id": p["id"],
                        "side": p["side"],
                        "court_m": p["court_m"],
                        "speed_ms": p["speed_ms"],
                    }
                    for p in frame_assignments.get(pt.frame_idx, [])
                ],
            }
            for pt in ball_points
        ],
    }
