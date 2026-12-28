"""Pure-geometry and signal-processing pickleball trajectory, bounce, and player movement analytics."""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from analytics_core import (
    BIRD_H,
    BIRD_W,
    CANONICAL_OFFSET_X,
    CANONICAL_OFFSET_Y,
    CANONICAL_SCALE,
    canonical_to_canvas_pt,
    draw_court_blueprint,
)


# Regulation pickleball court dimensions (meters)
COURT_WIDTH_M = 6.096
COURT_LENGTH_M = 13.4112
KITCHEN_DEPTH_M = 2.1336
NET_Y_M = COURT_LENGTH_M * 0.5            # 6.7056 m
KITCHEN_TOP_M = NET_Y_M - KITCHEN_DEPTH_M  # 4.5720 m
KITCHEN_BOTTOM_M = NET_Y_M + KITCHEN_DEPTH_M  # 8.8392 m

CANONICAL_W = 400.0
CANONICAL_H = 880.0

CANONICAL_TO_M_X = COURT_WIDTH_M / CANONICAL_W
CANONICAL_TO_M_Y = COURT_LENGTH_M / CANONICAL_H
M_TO_CANONICAL_X = CANONICAL_W / COURT_WIDTH_M
M_TO_CANONICAL_Y = CANONICAL_H / COURT_LENGTH_M

IN_BOUNDS_TOL_M = 0.15


def canonical_to_meters(pt: Optional[Sequence[float]]) -> Optional[Tuple[float, float]]:
    """Convert canonical [0..400, 0..880] point into physical meters [0..6.096, 0..13.4112]."""
    if pt is None:
        return None
    x, y = float(pt[0]), float(pt[1])
    if not (math.isfinite(x) and math.isfinite(y)):
        return None
    return (x * CANONICAL_TO_M_X, y * CANONICAL_TO_M_Y)


def meters_to_canonical(pt: Optional[Sequence[float]]) -> Optional[Tuple[float, float]]:
    """Convert physical meters point into canonical [0..400, 0..880] coordinates."""
    if pt is None:
        return None
    x_m, y_m = float(pt[0]), float(pt[1])
    if not (math.isfinite(x_m) and math.isfinite(y_m)):
        return None
    return (x_m * M_TO_CANONICAL_X, y_m * M_TO_CANONICAL_Y)


def meters_to_canvas(pt: Optional[Sequence[float]]) -> Optional[Tuple[float, float]]:
    """Convert physical meters point into (600, 900) bird's-eye canvas coordinates."""
    canon = meters_to_canonical(pt)
    if canon is None:
        return None
    return canonical_to_canvas_pt(canon)


def canvas_to_meters(pt: Optional[Sequence[float]]) -> Optional[Tuple[float, float]]:
    """Convert (600, 900) bird's-eye canvas point into physical court meters."""
    if pt is None:
        return None
    bx, by = float(pt[0]), float(pt[1])
    if not (math.isfinite(bx) and math.isfinite(by)):
        return None
    cx = (bx - CANONICAL_OFFSET_X) / CANONICAL_SCALE
    cy = (by - CANONICAL_OFFSET_Y) / CANONICAL_SCALE
    return canonical_to_meters((cx, cy))


@dataclass
class FrameRecord:
    """Lightweight Pass-1 detection record (no BGR pixel buffers cached)."""

    raw_idx: int
    processed_idx: int
    time_sec: float
    keypoints: Optional[np.ndarray]
    canvas_kpts: Optional[np.ndarray]
    players: List[List[float]]
    players_canon: List[Tuple[float, float]]
    ball_bbox: Optional[List[float]]
    ball_canon: Optional[Tuple[float, float]]


@dataclass
class BallPoint:
    """Processed ball trajectory sample at one processed frame."""

    frame_idx: int
    time_sec: float
    image: Optional[Tuple[float, float]]
    canonical: Optional[Tuple[float, float]]
    court_m: Optional[Tuple[float, float]]
    canvas: Optional[Tuple[float, float]]
    interpolated: bool = False
    outlier_dropped: bool = False


class BallTrajectoryAnalyzer:
    """MAD outlier cleaning, short-gap interpolation, bounce detection, speed & rally segmentation."""

    def __init__(
        self,
        processed_fps: float,
        min_event_gap_sec: float = 0.45,
        min_score: float = 0.34,
        court_margin_m: float = 1.2,
    ):
        self.fps = max(float(processed_fps or 15.0), 1.0)
        self.max_interp_gap = max(2, int(round(0.40 * self.fps)))

        win = max(7, int(round(0.65 * self.fps)))
        if win % 2 == 0:
            win += 1
        self.window_size = win
        self.half_window = win // 2

        self.min_event_gap_sec = float(min_event_gap_sec)
        self.min_score = float(min_score)
        self.court_margin_m = float(court_margin_m)
        self.max_center_velocity = 2800.0
        self.max_speed_ratio = 12.0

        self.points: List[BallPoint] = []
        self.bounces: List[Dict[str, Any]] = []
        self.ball_speed: Dict[str, Any] = {
            "peak_kmh": 0.0,
            "peak_mph": 0.0,
            "avg_kmh": 0.0,
            "avg_mph": 0.0,
            "samples": 0,
        }
        self.rally_events: List[Dict[str, Any]] = []

    def analyze(
        self,
        records: Sequence[FrameRecord],
        detect_bounces: bool = True,
        audio_hit_times: Optional[Sequence[float]] = None,
    ) -> Dict[str, Any]:
        """Run full cleaning, interpolation, bounce detection, speed & rally telemetry."""
        is_diagonal_court = False
        for rec in records:
            kps = getattr(rec, "keypoints", None)
            if kps is None:
                continue
            kps_arr = np.asarray(kps, dtype=np.float32)
            if kps_arr.ndim == 2 and kps_arr.shape[0] >= 12 and kps_arr.shape[1] >= 2:
                corners = kps_arr[[0, 2, 9, 11], :2]
                if np.all(np.isfinite(corners)):
                    d_left = float(corners[0, 0] - corners[2, 0])
                    d_right = float(corners[1, 0] - corners[3, 0])
                    is_diagonal_court = (d_left * d_right) >= 0.0
                    break

        raw_points: List[BallPoint] = []
        for rec in records:
            img_pt: Optional[Tuple[float, float]] = None
            if rec.ball_bbox is not None and len(rec.ball_bbox) >= 4:
                x1, y1, x2, y2 = rec.ball_bbox[:4]
                img_pt = (float((x1 + x2) * 0.5), float((y1 + y2) * 0.5))
            canon = rec.ball_canon
            court_m = canonical_to_meters(canon)
            # Reject wildly impossible or adjacent-court homography projections while allowing high lobs
            if court_m is not None:
                xm, ym = court_m
                if is_diagonal_court:
                    # Diagonal cameras shift airborne balls sideways in flat-ground projection; keep img_pt
                    if not (-8.0 <= xm <= COURT_WIDTH_M + 8.0 and -10.0 <= ym <= COURT_LENGTH_M + 10.0):
                        canon = None
                        court_m = None
                else:
                    # Centered behind-baseline: drop img_pt too so off-court balls never leak into _segment_rallies
                    if not (-1.6 <= xm <= COURT_WIDTH_M + 1.6 and -4.5 <= ym <= COURT_LENGTH_M + 3.0):
                        canon = None
                        court_m = None
                        img_pt = None
            canvas = canonical_to_canvas_pt(canon) if canon is not None else None
            raw_points.append(
                BallPoint(
                    frame_idx=int(rec.processed_idx),
                    time_sec=float(rec.time_sec),
                    image=img_pt,
                    canonical=canon,
                    court_m=court_m,
                    canvas=canvas,
                )
            )

        cleaned = self._remove_static_background_balls(raw_points)
        cleaned = self._remove_outliers(cleaned)
        interpolated = self._interpolate_short_gaps(cleaned)
        self.points = interpolated

        self.bounces = self._detect_bounces(interpolated) if detect_bounces else []
        self.ball_speed = self._compute_ball_speed(interpolated)
        self.rally_events = self._segment_rallies(interpolated, self.bounces)
        self._count_rally_shots(
            interpolated,
            self.rally_events,
            self.bounces,
            audio_hit_times=audio_hit_times,
        )

        return {
            "bounces": self.build_bounces_summary(),
            "ball_speed": dict(self.ball_speed),
            "rallies_events": list(self.rally_events),
        }

    def build_bounces_summary(self) -> Dict[str, Any]:
        zones = {
            "top_backcourt": 0,
            "top_kitchen": 0,
            "bottom_kitchen": 0,
            "bottom_backcourt": 0,
            "out": 0,
        }
        sides = {"far": 0, "near": 0}
        in_count = 0
        out_count = 0
        for ev in self.bounces:
            if ev["in_bounds"]:
                in_count += 1
            else:
                out_count += 1
            z = ev["zone"]
            if z in zones:
                zones[z] += 1
            s = ev["side"]
            if s in sides:
                sides[s] += 1

        total = len(self.bounces)
        return {
            "total": total,
            "in_bounds": in_count,
            "out_of_bounds": out_count,
            "in_pct": round(100.0 * in_count / total, 1) if total > 0 else 0.0,
            "zones": zones,
            "sides": sides,
            "events": list(self.bounces),
        }

    def _remove_static_background_balls(self, points: List[BallPoint]) -> List[BallPoint]:
        """Drop motionless background false positives (wall banners, lights, cones)."""
        cleaned = [BallPoint(**p.__dict__) for p in points]
        n = len(cleaned)
        if n < 120:
            return cleaned

        valid: List[Tuple[int, float, float, float]] = []
        for idx, p in enumerate(cleaned):
            if p.image is not None:
                valid.append((idx, float(p.image[0]), float(p.image[1]), float(p.time_sec)))
        min_hits = max(35, int(0.05 * n))
        if len(valid) < min_hits:
            return cleaned

        cell_pts: Dict[Tuple[int, int], List[Tuple[int, float, float, float]]] = {}
        for item in valid:
            cell = (int(item[1] // 16.0), int(item[2] // 16.0))
            cell_pts.setdefault(cell, []).append(item)

        top_cells = sorted(cell_pts.keys(), key=lambda c: len(cell_pts[c]), reverse=True)[:20]
        static_centers: List[Tuple[float, float]] = []
        for gx, gy in top_cells:
            nb_pts: List[Tuple[int, float, float, float]] = []
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    nb_pts.extend(cell_pts.get((gx + dx, gy + dy), ()))
            if len(nb_pts) < min_hits:
                continue
            mx = float(np.median([p[1] for p in nb_pts]))
            my = float(np.median([p[2] for p in nb_pts]))
            if any(math.hypot(mx - sx, my - sy) <= 24.0 for sx, sy in static_centers):
                continue
            cluster = [p for p in nb_pts if math.hypot(p[1] - mx, p[2] - my) <= 18.0]
            if len(cluster) < min_hits:
                continue
            ts = [p[3] for p in cluster]
            if (max(ts) - min(ts)) < 10.0:
                continue
            xs = np.asarray([p[1] for p in cluster], dtype=np.float32)
            ys = np.asarray([p[2] for p in cluster], dtype=np.float32)
            if float(np.std(xs)) < 7.0 and float(np.std(ys)) < 7.0:
                static_centers.append((mx, my))

        if static_centers:
            for p in cleaned:
                if p.image is None:
                    continue
                px, py = float(p.image[0]), float(p.image[1])
                if any(math.hypot(px - sx, py - sy) <= 24.0 for sx, sy in static_centers):
                    p.image = None
                    p.canonical = None
                    p.court_m = None
                    p.canvas = None
                    p.outlier_dropped = True

        return cleaned

    def _remove_outliers(self, points: List[BallPoint]) -> List[BallPoint]:
        cleaned = [BallPoint(**p.__dict__) for p in points]
        n = len(cleaned)
        if n < 5:
            return cleaned

        coords = np.array(
            [p.image if p.image is not None else [np.nan, np.nan] for p in cleaned],
            dtype=np.float32,
        )
        valid_indices = np.where(~np.isnan(coords[:, 0]) & ~np.isnan(coords[:, 1]))[0]
        if len(valid_indices) < 5:
            return cleaned

        steps = []
        for left, right in zip(valid_indices[:-1], valid_indices[1:]):
            gap = max(1, int(right - left))
            steps.append(float(np.linalg.norm(coords[right] - coords[left]) / gap))

        floor_px = max(80.0, 2400.0 / self.fps)
        thresh = self._robust_threshold(np.asarray(steps, dtype=np.float32), floor=floor_px)

        for pos in range(1, len(valid_indices) - 1):
            prev_idx = int(valid_indices[pos - 1])
            idx = int(valid_indices[pos])
            next_idx = int(valid_indices[pos + 1])

            prev_dist = float(np.linalg.norm(coords[idx] - coords[prev_idx]) / max(1, idx - prev_idx))
            next_dist = float(np.linalg.norm(coords[next_idx] - coords[idx]) / max(1, next_idx - idx))
            bridge_dist = float(
                np.linalg.norm(coords[next_idx] - coords[prev_idx]) / max(1, next_idx - prev_idx)
            )
            if prev_dist > thresh and next_dist > thresh and bridge_dist < thresh:
                cleaned[idx].image = None
                cleaned[idx].canonical = None
                cleaned[idx].court_m = None
                cleaned[idx].canvas = None
                cleaned[idx].outlier_dropped = True

        return cleaned

    def _interpolate_short_gaps(self, points: List[BallPoint]) -> List[BallPoint]:
        out = [BallPoint(**p.__dict__) for p in points]
        valid = [i for i, p in enumerate(out) if p.image is not None]
        for left, right in zip(valid[:-1], valid[1:]):
            gap = right - left
            if gap <= 1 or (gap - 1) > self.max_interp_gap:
                continue
            lp = out[left]
            rp = out[right]
            has_court = (
                lp.canonical is not None
                and rp.canonical is not None
                and lp.court_m is not None
                and rp.court_m is not None
            )
            for idx in range(left + 1, right):
                alpha = (idx - left) / float(gap)
                img = self._lerp(lp.image, rp.image, alpha)  # type: ignore[arg-type]
                canon = self._lerp(lp.canonical, rp.canonical, alpha) if has_court else None  # type: ignore[arg-type]
                court_m = canonical_to_meters(canon) if canon is not None else None
                canvas = canonical_to_canvas_pt(canon) if canon is not None else None
                out[idx].image = img
                out[idx].canonical = canon
                out[idx].court_m = court_m
                out[idx].canvas = canvas
                out[idx].interpolated = True
        return out

    def _detect_bounces(self, points: List[BallPoint]) -> List[Dict[str, Any]]:
        n = len(points)
        if n < self.window_size:
            return []

        coords = np.array(
            [p.image if p.image is not None else [np.nan, np.nan] for p in points],
            dtype=np.float32,
        )
        court_coords = np.array(
            [p.court_m if p.court_m is not None else [np.nan, np.nan] for p in points],
            dtype=np.float32,
        )
        velocity = self._compute_pixel_velocity(coords, points)

        raw_events: List[Dict[str, Any]] = []
        half = self.half_window
        for center_idx in range(half, n - half):
            start_idx = center_idx - half
            end_idx = center_idx + half + 1
            win = coords[start_idx:end_idx]
            win_v = velocity[start_idx:end_idx]
            if np.isnan(win).any() or np.isnan(win_v).any():
                continue

            court_win = court_coords[start_idx:end_idx]
            if np.isnan(court_win).any():
                court_win = None

            score = self._score_window(win, win_v, half, court_window=court_win)
            if score < self.min_score:
                continue

            pt = points[center_idx]
            if pt.image is None:
                continue

            # Resolve court position (use center or nearest neighbor within 1 frame if homography dropped)
            court_m = pt.court_m
            if court_m is None:
                for offset in (-1, 1):
                    nb = center_idx + offset
                    if 0 <= nb < n and points[nb].court_m is not None:
                        court_m = points[nb].court_m
                        break
            if court_m is None:
                continue

            xm, ym = court_m
            if not (
                -self.court_margin_m <= xm <= COURT_WIDTH_M + self.court_margin_m
                and -self.court_margin_m <= ym <= COURT_LENGTH_M + self.court_margin_m
            ):
                continue

            in_bounds, zone, side = self._classify_court_position(xm, ym)
            canon = meters_to_canonical((xm, ym))
            canvas = canonical_to_canvas_pt(canon)
            raw_events.append(
                {
                    "frame": int(pt.frame_idx),
                    "time_sec": round(float(pt.time_sec), 3),
                    "image": [round(float(pt.image[0]), 1), round(float(pt.image[1]), 1)],
                    "court_m": [round(float(xm), 3), round(float(ym), 3)],
                    "canonical": [round(float(canon[0]), 1), round(float(canon[1]), 1)] if canon else None,
                    "canvas": [round(float(canvas[0]), 1), round(float(canvas[1]), 1)] if canvas else None,
                    "in_bounds": in_bounds,
                    "zone": zone,
                    "side": side,
                    "confidence": round(float(score), 3),
                }
            )

        # Temporal NMS
        selected: List[Dict[str, Any]] = []
        for ev in sorted(raw_events, key=lambda e: e["confidence"], reverse=True):
            if any(abs(ev["time_sec"] - kept["time_sec"]) < self.min_event_gap_sec for kept in selected):
                continue
            selected.append(ev)

        selected.sort(key=lambda e: e["frame"])
        for idx, ev in enumerate(selected, start=1):
            ev["index"] = idx
        return selected

    def _compute_pixel_velocity(self, coords: np.ndarray, points: List[BallPoint]) -> np.ndarray:
        vel = np.full(len(coords), np.nan, dtype=np.float32)
        for i in range(1, len(coords)):
            if np.isnan(coords[i]).any() or np.isnan(coords[i - 1]).any():
                continue
            dt = max(points[i].time_sec - points[i - 1].time_sec, 1.0 / self.fps)
            vel[i] = float(np.linalg.norm(coords[i] - coords[i - 1]) / dt)
        if len(vel) > 1 and np.isnan(vel[0]) and not np.isnan(vel[1]):
            vel[0] = vel[1]
        return vel

    def _score_window(
        self,
        window: np.ndarray,
        velocity: np.ndarray,
        center: int,
        court_window: Optional[np.ndarray] = None,
    ) -> float:
        centered = window - np.mean(window, axis=0)
        scale = max(float(np.std(centered)), 1.0)
        normalized = centered / scale

        smooth = self._smooth(window)
        if float(np.max(np.ptp(smooth, axis=0))) < 12.0:
            return 0.0

        center_pt = smooth[center]
        span = min(5, center, len(smooth) - 1 - center)
        if span < 3:
            return 0.0

        before = smooth[center - span : center]
        after = smooth[center + 1 : center + 1 + span]
        before_center = np.mean(before, axis=0)
        after_center = np.mean(after, axis=0)

        v_in = center_pt - before_center
        v_out = after_center - center_pt
        if float(np.linalg.norm(v_in)) < 4.0 or float(np.linalg.norm(v_out)) < 4.0:
            return 0.0

        turn_degrees = self._angle_between(v_in, v_out)
        deviation = self._point_line_distance(center_pt, before_center, after_center)
        if deviation < 2.5:
            return 0.0

        v_center = float(velocity[center])
        local_v = velocity[max(0, center - 4) : min(len(velocity), center + 5)]
        median_v = float(np.nanmedian(local_v))
        peak_v = float(np.nanmax(local_v))
        speed_ratio = peak_v / max(median_v, 1.0)
        if v_center > self.max_center_velocity or speed_ratio > self.max_speed_ratio:
            return 0.0

        y_norm = normalized[:, 1]
        y_slope_in = self._line_slope(np.arange(center + 1), y_norm[: center + 1])
        y_slope_out = self._line_slope(np.arange(len(y_norm) - center), y_norm[center:])
        y_reversal = (y_slope_in > 0.05) and (y_slope_out < -0.05)

        sub_y = window[center - span : center + span + 1, 1]
        local_y_peak = bool(window[center, 1] >= float(np.max(sub_y)) - 4.0)
        local_y_valley = bool(window[center, 1] <= float(np.min(sub_y)) + 4.0)
        y_extreme = local_y_peak or local_y_valley
        if not (y_reversal or y_extreme):
            return 0.0

        court_turn = 0.0
        court_deviation = 0.0
        if court_window is not None:
            cs = self._smooth(court_window)
            c_center = cs[center]
            c_before = np.mean(cs[center - span : center], axis=0)
            c_after = np.mean(cs[center + 1 : center + 1 + span], axis=0)
            court_turn = self._angle_between(c_center - c_before, c_after - c_center)
            court_deviation = self._point_line_distance(c_center, c_before, c_after)

        angle_score = min(1.0, turn_degrees / 95.0)
        deviation_score = min(1.0, deviation / 18.0)
        speed_score = min(1.0, max(0.0, speed_ratio - 1.0) / 2.0)
        reversal_score = 1.0 if y_reversal else 0.0
        extreme_score = 1.0 if y_extreme else 0.0
        court_score = max(min(1.0, court_turn / 75.0), min(1.0, court_deviation / 0.55))

        return float(
            0.28 * angle_score
            + 0.24 * deviation_score
            + 0.12 * speed_score
            + 0.16 * reversal_score
            + 0.10 * extreme_score
            + 0.10 * court_score
        )

    @staticmethod
    def _classify_court_position(x_m: float, y_m: float) -> Tuple[bool, str, str]:
        side = "far" if y_m < NET_Y_M else "near"
        in_bounds = (
            -IN_BOUNDS_TOL_M <= x_m <= COURT_WIDTH_M + IN_BOUNDS_TOL_M
            and -IN_BOUNDS_TOL_M <= y_m <= COURT_LENGTH_M + IN_BOUNDS_TOL_M
        )
        if not in_bounds:
            return False, "out", side
        if y_m < KITCHEN_TOP_M:
            zone = "top_backcourt"
        elif y_m < NET_Y_M:
            zone = "top_kitchen"
        elif y_m <= KITCHEN_BOTTOM_M:
            zone = "bottom_kitchen"
        else:
            zone = "bottom_backcourt"
        return True, zone, side

    def _compute_ball_speed(self, points: List[BallPoint]) -> Dict[str, Any]:
        raw_samples: List[Tuple[int, float]] = []
        for i in range(1, len(points)):
            p1 = points[i - 1]
            p2 = points[i]
            if p1.interpolated or p2.interpolated:
                continue
            if p1.court_m is None or p2.court_m is None:
                continue
            dt = p2.time_sec - p1.time_sec
            if dt <= 1e-4 or dt > (2.5 / self.fps + 0.05):
                continue
            dist_m = math.hypot(p2.court_m[0] - p1.court_m[0], p2.court_m[1] - p1.court_m[1])
            v_ms = dist_m / dt
            if 1.5 <= v_ms <= 42.0:
                raw_samples.append((i, v_ms))

        # Suppress isolated single-frame detector jump spikes when surrounded by slower steps
        speeds_ms: List[float] = []
        if len(raw_samples) >= 3:
            vals = [s[1] for s in raw_samples]
            med = float(np.median(vals))
            for idx, (f_i, v_ms) in enumerate(raw_samples):
                if v_ms > max(22.0, med * 2.8):
                    # Require corroboration from an adjacent sample within 2 frames
                    has_neighbor = any(
                        j != idx and abs(raw_samples[j][0] - f_i) <= 2 and raw_samples[j][1] >= v_ms * 0.55
                        for j in range(len(raw_samples))
                    )
                    if not has_neighbor:
                        continue
                speeds_ms.append(v_ms)
        else:
            speeds_ms = [s[1] for s in raw_samples]

        if not speeds_ms:
            return {
                "peak_kmh": 0.0,
                "peak_mph": 0.0,
                "avg_kmh": 0.0,
                "avg_mph": 0.0,
                "samples": 0,
            }

        arr = np.asarray(speeds_ms, dtype=np.float64)
        peak_ms = float(np.max(arr))
        avg_ms = float(np.mean(arr))
        return {
            "peak_kmh": round(peak_ms * 3.6, 1),
            "peak_mph": round(peak_ms * 2.23694, 1),
            "avg_kmh": round(avg_ms * 3.6, 1),
            "avg_mph": round(avg_ms * 2.23694, 1),
            "samples": int(len(speeds_ms)),
        }

    def _segment_rallies(
        self, points: List[BallPoint], bounces: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        if not points:
            return []

        n = len(points)
        bounce_times = [
            float(b["time_sec"])
            for b in bounces
            if "time_sec" in b and b.get("in_bounds", True) is not False
        ]

        # Estimate frame diagonal for fallback normalized speed/spread when court_m is absent
        img_pts = [pt.image for pt in points if pt.image is not None]
        if img_pts:
            max_x = max(float(p[0]) for p in img_pts)
            max_y = max(float(p[1]) for p in img_pts)
            if max_x <= 1.05 and max_y <= 1.05:
                img_diag = math.hypot(1.0, 1.0)
            else:
                img_diag = math.hypot(max(640.0, max_x), max(360.0, max_y))
        else:
            img_diag = math.hypot(1280.0, 720.0)
        img_diag = max(img_diag, 1e-6)

        # Precompute per-frame instantaneous speed (court m/s preferred, else normalized diag/sec)
        max_step_dt = max(0.6, 5.0 / self.fps)
        speed_ms_arr: List[Optional[float]] = [None] * n
        norm_speed_arr: List[Optional[float]] = [None] * n

        valid_indices = [
            i for i, pt in enumerate(points)
            if pt.court_m is not None or pt.image is not None
        ]
        valid_ratio = len(valid_indices) / max(n, 1)
        for pos, idx in enumerate(valid_indices):
            pt = points[idx]
            best_ms: Optional[float] = None
            best_norm: Optional[float] = None
            for nb_pos in (pos - 1, pos + 1):
                if not (0 <= nb_pos < len(valid_indices)):
                    continue
                nb_idx = valid_indices[nb_pos]
                nb = points[nb_idx]
                dt = abs(pt.time_sec - nb.time_sec)
                if dt <= 1e-4 or dt > max_step_dt:
                    continue
                if pt.court_m is not None and nb.court_m is not None:
                    d_m = math.hypot(
                        pt.court_m[0] - nb.court_m[0],
                        pt.court_m[1] - nb.court_m[1],
                    )
                    v_ms = d_m / dt
                    if best_ms is None or v_ms > best_ms:
                        best_ms = v_ms
                elif pt.image is not None and nb.image is not None:
                    d_px = math.hypot(
                        pt.image[0] - nb.image[0],
                        pt.image[1] - nb.image[1],
                    )
                    v_norm = (d_px / img_diag) / dt
                    if best_norm is None or v_norm > best_norm:
                        best_norm = v_norm
            speed_ms_arr[idx] = best_ms
            norm_speed_arr[idx] = best_norm

        # Rolling ~1.6s window spatial bounding spread check for static/loitering dead balls
        half_loiter_win = 0.8
        loitering_arr: List[bool] = [False] * n
        left_ptr = 0
        right_ptr = 0
        for i, pt in enumerate(points):
            t_cur = pt.time_sec
            while left_ptr < n and points[left_ptr].time_sec < t_cur - half_loiter_win:
                left_ptr += 1
            while right_ptr < n and points[right_ptr].time_sec <= t_cur + half_loiter_win:
                right_ptr += 1

            win_slice = points[left_ptr:right_ptr]
            if pt.court_m is not None:
                c_pts = [(p.time_sec, p.court_m) for p in win_slice if p.court_m is not None]
                if len(c_pts) >= 3 and (c_pts[-1][0] - c_pts[0][0]) >= 0.5:
                    xs = [c[1][0] for c in c_pts]
                    ys = [c[1][1] for c in c_pts]
                    spread_m = math.hypot(max(xs) - min(xs), max(ys) - min(ys))
                    if spread_m < 0.95:
                        loitering_arr[i] = True
            elif pt.image is not None:
                i_pts = [(p.time_sec, p.image) for p in win_slice if p.image is not None]
                if len(i_pts) >= 3 and (i_pts[-1][0] - i_pts[0][0]) >= 0.5:
                    xs = [c[1][0] for c in i_pts]
                    ys = [c[1][1] for c in i_pts]
                    spread_norm = math.hypot(max(xs) - min(xs), max(ys) - min(ys)) / img_diag
                    if spread_norm < 0.022:
                        loitering_arr[i] = True

        # Per-frame active classification & adaptive time-based rally hysteresis
        if valid_ratio >= 0.25:
            close_gap_sec = 2.1
        elif valid_ratio <= 0.10:
            close_gap_sec = 2.6
        else:
            frac = (0.25 - valid_ratio) / (0.25 - 0.10)
            close_gap_sec = 2.1 + frac * (2.6 - 2.1)

        rallies: List[Tuple[float, float]] = []
        active = False
        start_t = 0.0
        last_active_t = 0.0

        for i, pt in enumerate(points):
            in_court = False
            if pt.court_m is not None:
                xm, ym = pt.court_m
                in_court = (
                    -1.0 <= xm <= COURT_WIDTH_M + 1.0
                    and -1.2 <= ym <= COURT_LENGTH_M + 1.2
                )
            elif pt.image is not None:
                in_court = True

            s_ms = speed_ms_arr[i]
            s_norm = norm_speed_arr[i]
            fast_motion = (not loitering_arr[i]) and (
                (s_ms is not None and 2.2 <= s_ms <= 65.0)
                or (s_ms is None and s_norm is not None and 0.055 <= s_norm <= 4.0)
            )
            near_bounce = any(abs(pt.time_sec - bt) <= 0.35 for bt in bounce_times)
            is_active = (in_court and fast_motion) or near_bounce

            if is_active:
                if not active:
                    active = True
                    start_t = pt.time_sec
                last_active_t = pt.time_sec
            elif active:
                if (pt.time_sec - last_active_t) >= close_gap_sec:
                    if last_active_t > start_t:
                        rallies.append((start_t, last_active_t))
                    active = False

        if active and last_active_t > start_t:
            rallies.append((start_t, last_active_t))

        clip_duration = (
            max(0.0, points[-1].time_sec - points[0].time_sec) + (1.0 / self.fps)
            if points
            else 0.0
        )

        events: List[Dict[str, Any]] = []
        for start_sec, end_sec in rallies:
            dur = max(0.0, end_sec - start_sec)
            if dur < 0.25:
                continue
            b_count = sum(
                1 for b in bounces if (start_sec - 0.15) <= b["time_sec"] <= (end_sec + 0.15)
            )
            if clip_duration >= 6.0 and dur < 1.5 and b_count == 0:
                continue
            events.append(
                {
                    "index": len(events) + 1,
                    "start_sec": round(start_sec, 2),
                    "end_sec": round(end_sec, 2),
                    "duration_sec": round(dur, 2),
                    "bounces": int(b_count),
                }
            )
        return events

    def _count_rally_shots(
        self,
        points: Sequence[BallPoint],
        rally_events: List[Dict[str, Any]],
        bounces: Sequence[Dict[str, Any]],
        audio_hit_times: Optional[Sequence[float]] = None,
    ) -> None:
        """Count shots/exchanges per rally via net crossings, non-bounce reversals, and gated audio pops."""
        if not rally_events:
            return

        bounce_times_all = [
            float(b["time_sec"]) for b in bounces if isinstance(b, dict) and "time_sec" in b
        ]
        audio_all = sorted(
            float(t) for t in (audio_hit_times or []) if math.isfinite(float(t))
        )

        # Fallback image diagonal when court_m is missing
        img_pts = [pt.image for pt in points if pt.image is not None]
        if img_pts:
            max_x = max(float(p[0]) for p in img_pts)
            max_y = max(float(p[1]) for p in img_pts)
            if max_x <= 1.05 and max_y <= 1.05:
                img_diag = math.hypot(1.0, 1.0)
            else:
                img_diag = math.hypot(max(640.0, max_x), max(360.0, max_y))
        else:
            img_diag = math.hypot(1280.0, 720.0)
        img_diag = max(img_diag, 1e-6)

        net_deadband_m = 0.35
        min_shot_gap_sec = 0.25
        deep_far_y_m = 5.90
        deep_near_y_m = 7.50
        min_deep_gap_sec = 0.30

        for ev in rally_events:
            start_sec = float(ev.get("start_sec", 0.0))
            end_sec = float(ev.get("end_sec", start_sec))
            w_start = start_sec - 0.15
            w_end = end_sec + 0.15

            win_pts = [pt for pt in points if w_start <= pt.time_sec <= w_end]
            win_bounces = [bt for bt in bounce_times_all if w_start <= bt <= w_end]
            win_audio = [ta for ta in audio_all if w_start <= ta <= w_end]

            # Step A: Hysteresis net crossings (tight + deep full-court) in calibrated meters
            crossing_times: List[float] = []
            last_side: Optional[str] = None
            last_side_t: Optional[float] = None
            last_cross_t = -1e9
            deep_crossing_times: List[float] = []
            last_deep_side: Optional[str] = None
            last_deep_side_t: Optional[float] = None
            last_deep_cross_t = -1e9

            for pt in win_pts:
                if pt.court_m is None:
                    continue
                ym = float(pt.court_m[1])
                if ym < NET_Y_M - net_deadband_m:
                    side = "far"
                elif ym > NET_Y_M + net_deadband_m:
                    side = "near"
                else:
                    side = None

                if side is not None:
                    if last_side is not None and side != last_side:
                        t_cross = (
                            0.5 * (last_side_t + pt.time_sec)
                            if last_side_t is not None
                            else pt.time_sec
                        )
                        if (t_cross - last_cross_t) >= min_shot_gap_sec:
                            crossing_times.append(round(t_cross, 2))
                            last_cross_t = t_cross
                    last_side = side
                    last_side_t = pt.time_sec

                if ym <= deep_far_y_m:
                    d_side = "far"
                elif ym >= deep_near_y_m:
                    d_side = "near"
                else:
                    d_side = None

                if d_side is not None:
                    if last_deep_side is not None and d_side != last_deep_side:
                        t_dcross = (
                            0.5 * (last_deep_side_t + pt.time_sec)
                            if last_deep_side_t is not None
                            else pt.time_sec
                        )
                        if (t_dcross - last_deep_cross_t) >= min_deep_gap_sec:
                            deep_crossing_times.append(round(t_dcross, 2))
                            last_deep_cross_t = t_dcross
                    last_deep_side = d_side
                    last_deep_side_t = pt.time_sec

            shot_times: List[float] = list(crossing_times)
            last_crossing = crossing_times[-1] if crossing_times else -1e9

            # Step B: Non-bounce trajectory reversals (only when not already paired with a net crossing)
            def _has_crossing_soon(t_val: float) -> bool:
                return any(0.0 <= (tc - t_val) <= 0.90 for tc in crossing_times)

            valid_c = [pt for pt in win_pts if pt.court_m is not None]
            if len(valid_c) >= 3:
                for idx in range(1, len(valid_c) - 1):
                    p0, p1, p2 = valid_c[idx - 1], valid_c[idx], valid_c[idx + 1]
                    assert p0.court_m is not None and p1.court_m is not None and p2.court_m is not None
                    dx1 = float(p1.court_m[0]) - float(p0.court_m[0])
                    dy1 = float(p1.court_m[1]) - float(p0.court_m[1])
                    dx2 = float(p2.court_m[0]) - float(p1.court_m[0])
                    dy2 = float(p2.court_m[1]) - float(p1.court_m[1])
                    n1 = math.hypot(dx1, dy1)
                    n2 = math.hypot(dx2, dy2)
                    if n1 < 0.35 or n2 < 0.35:
                        continue
                    cos_angle = (dx1 * dx2 + dy1 * dy2) / (n1 * n2)
                    if cos_angle >= -0.25:
                        continue
                    t_rev = float(p1.time_sec)
                    if any(abs(t_rev - bt) <= 0.20 for bt in win_bounces):
                        continue
                    if any(abs(t_rev - st) < 0.25 for st in shot_times):
                        continue
                    if _has_crossing_soon(t_rev):
                        continue
                    if (t_rev > last_crossing and crossing_times) or any(
                        abs(t_rev - ta) <= 0.20 for ta in win_audio
                    ):
                        shot_times.append(round(t_rev, 2))
            else:
                valid_i = [pt for pt in win_pts if pt.image is not None]
                min_px = 0.015 * img_diag
                for idx in range(1, len(valid_i) - 1):
                    p0, p1, p2 = valid_i[idx - 1], valid_i[idx], valid_i[idx + 1]
                    assert p0.image is not None and p1.image is not None and p2.image is not None
                    dx1 = float(p1.image[0]) - float(p0.image[0])
                    dy1 = float(p1.image[1]) - float(p0.image[1])
                    dx2 = float(p2.image[0]) - float(p1.image[0])
                    dy2 = float(p2.image[1]) - float(p1.image[1])
                    n1 = math.hypot(dx1, dy1)
                    n2 = math.hypot(dx2, dy2)
                    if n1 < min_px or n2 < min_px:
                        continue
                    cos_angle = (dx1 * dx2 + dy1 * dy2) / (n1 * n2)
                    if cos_angle >= -0.25:
                        continue
                    t_rev = float(p1.time_sec)
                    if any(abs(t_rev - bt) <= 0.20 for bt in win_bounces):
                        continue
                    if any(abs(t_rev - st) < 0.25 for st in shot_times):
                        continue
                    if _has_crossing_soon(t_rev):
                        continue
                    if (not crossing_times) or (t_rev > last_crossing) or any(
                        abs(t_rev - ta) <= 0.20 for ta in win_audio
                    ):
                        shot_times.append(round(t_rev, 2))

            # Step C: Gated audio paddle pops (fills occlusion gaps or trailing final hit only)
            raw_ball_times = [
                pt.time_sec
                for pt in win_pts
                if not pt.interpolated and (pt.court_m is not None or pt.image is not None)
            ]
            for t_aud in win_audio:
                if any(abs(t_aud - st) <= 0.28 for st in shot_times):
                    continue
                if any(abs(t_aud - bt) <= 0.16 for bt in win_bounces):
                    continue
                has_ball_gap = not any(abs(t_aud - rt) <= 0.25 for rt in raw_ball_times)
                after_last_cross = bool(crossing_times) and (
                    (last_crossing + 0.28) <= t_aud <= (end_sec + 0.15)
                )
                if has_ball_gap or after_last_cross:
                    shot_times.append(round(t_aud, 2))

            deduped: List[float] = []
            for t_val in sorted(shot_times):
                if not deduped or (t_val - deduped[-1]) >= min_shot_gap_sec:
                    deduped.append(round(t_val, 2))

            if not deduped:
                deduped = [round(start_sec, 2)]

            ev["net_crossings"] = int(len(crossing_times))
            ev["deep_net_crossings"] = int(len(deep_crossing_times))
            ev["net_crossing_times"] = list(crossing_times)
            ev["shots"] = int(len(deduped))
            ev["shot_times"] = deduped

    @staticmethod
    def _robust_threshold(values: np.ndarray, floor: float) -> float:
        if len(values) == 0:
            return floor
        median = float(np.median(values))
        mad = float(np.median(np.abs(values - median)))
        return max(floor, median + 6.0 * max(mad, 1.0))

    @staticmethod
    def _smooth(pts: np.ndarray) -> np.ndarray:
        if len(pts) < 3:
            return pts
        out = pts.copy()
        out[1:-1] = (pts[:-2] + 2.0 * pts[1:-1] + pts[2:]) * 0.25
        return out

    @staticmethod
    def _lerp(a: Sequence[float], b: Sequence[float], alpha: float) -> Tuple[float, float]:
        return (
            float(a[0] + (b[0] - a[0]) * alpha),
            float(a[1] + (b[1] - a[1]) * alpha),
        )

    @staticmethod
    def _line_slope(x: np.ndarray, y: np.ndarray) -> float:
        if len(x) < 2:
            return 0.0
        xf = np.asarray(x, dtype=np.float64)
        yf = np.asarray(y, dtype=np.float64)
        xm = float(np.mean(xf))
        ym = float(np.mean(yf))
        dx = xf - xm
        denom = float(np.dot(dx, dx))
        if denom <= 1e-12:
            return 0.0
        return float(np.dot(dx, yf - ym) / denom)

    @staticmethod
    def _angle_between(vec_a: np.ndarray, vec_b: np.ndarray) -> float:
        denom = float(np.linalg.norm(vec_a) * np.linalg.norm(vec_b))
        if denom <= 1e-6:
            return 0.0
        cos_val = float(np.clip(np.dot(vec_a, vec_b) / denom, -1.0, 1.0))
        return float(math.degrees(math.acos(cos_val)))

    @staticmethod
    def _point_line_distance(pt: np.ndarray, line_start: np.ndarray, line_end: np.ndarray) -> float:
        line = line_end - line_start
        denom = float(np.linalg.norm(line))
        if denom <= 1e-6:
            return float(np.linalg.norm(pt - line_start))
        num = abs(float(line[0] * (pt[1] - line_start[1]) - line[1] * (pt[0] - line_start[0])))
        return num / denom


@dataclass
class _PlayerTrackState:
    track_id: str
    side: str
    last_pos_m: Tuple[float, float]
    last_smooth_m: Tuple[float, float]
    last_time_sec: float
    last_frame_idx: int
    distance_m: float = 0.0
    active_frames: int = 0
    kitchen_frames: int = 0
    peak_speed_ms: float = 0.0
    pos_history: List[Tuple[int, float, Tuple[float, float]]] = None  # type: ignore[assignment]
    trail_m: List[Tuple[int, float, float]] = None  # type: ignore[assignment]

    def __post_init__(self) -> None:
        if self.pos_history is None:
            self.pos_history = []
        if self.trail_m is None:
            self.trail_m = []


class MultiPlayerMovementTracker:
    """Persistent Far/Near player tracking (singles & doubles) with distance, speed & kitchen metrics."""

    def __init__(self, processed_fps: float, max_speed_ms: float = 10.5):
        self.fps = max(float(processed_fps or 15.0), 1.0)
        self.max_speed_ms = float(max_speed_ms)
        self.tracks: Dict[str, _PlayerTrackState] = {}
        self.frame_assignments: Dict[int, List[Dict[str, Any]]] = {}

    def track(self, records: Sequence[FrameRecord]) -> Dict[str, Any]:
        """Assign persistent player IDs across all frames and compute movement telemetry."""
        self.tracks = {}
        self.frame_assignments = {}

        for rec in records:
            frame_idx = int(rec.processed_idx)
            time_sec = float(rec.time_sec)

            # Pair raw image bboxes with canonical projections (matching PlayerTrackerONNX order)
            candidates_by_side: Dict[str, List[Dict[str, Any]]] = {"far": [], "near": []}
            for det_idx, canon_pt in enumerate(rec.players_canon):
                meter_pt = canonical_to_meters(canon_pt)
                if meter_pt is None:
                    continue
                xm, ym = meter_pt
                # Filter out off-court spectators and adjacent-court players
                if not (-1.15 <= xm <= COURT_WIDTH_M + 1.15 and -2.5 <= ym <= COURT_LENGTH_M + 3.5):
                    continue
                side = "far" if ym < NET_Y_M else "near"
                bbox = rec.players[det_idx] if det_idx < len(rec.players) else None
                candidates_by_side[side].append(
                    {
                        "det_idx": det_idx,
                        "bbox": bbox,
                        "canon": canon_pt,
                        "meter": (xm, ym),
                        "side": side,
                    }
                )

            frame_out: List[Dict[str, Any]] = []
            for side in ("far", "near"):
                slot_names = ["Far-1", "Far-2"] if side == "far" else ["Near-1", "Near-2"]
                dets = candidates_by_side[side]
                if not dets:
                    continue
                # Keep at most 2 detections per side, strictly preferring in-court players over sideline candidates
                if len(dets) > 2:
                    dets.sort(
                        key=lambda d: (
                            0 if (-0.25 <= d["meter"][0] <= COURT_WIDTH_M + 0.25) else 1,
                            abs(d["meter"][0] - COURT_WIDTH_M * 0.5),
                        )
                    )
                    dets = dets[:2]

                assignments = self._assign_side(side, slot_names, dets, frame_idx, time_sec)
                for tid, det, inst_speed in assignments:
                    xm, ym = det["meter"]
                    canvas_pt = canonical_to_canvas_pt(det["canon"])
                    frame_out.append(
                        {
                            "id": tid,
                            "side": side,
                            "bbox": det["bbox"],
                            "court_m": [round(xm, 3), round(ym, 3)],
                            "canvas": [round(canvas_pt[0], 1), round(canvas_pt[1], 1)] if canvas_pt else None,
                            "speed_ms": round(inst_speed, 2),
                        }
                    )

            self.frame_assignments[frame_idx] = frame_out

        return self.build_movement_summary()

    def _assign_side(
        self,
        side: str,
        slot_names: List[str],
        dets: List[Dict[str, Any]],
        frame_idx: int,
        time_sec: float,
    ) -> List[Tuple[str, Dict[str, Any], float]]:
        existing = [self.tracks[name] for name in slot_names if name in self.tracks]
        matched_tracks: Dict[str, Dict[str, Any]] = {}
        used_dets: set[int] = set()

        if existing:
            pairs: List[Tuple[float, str, int]] = []
            for tr in existing:
                dt = max(time_sec - tr.last_time_sec, 1.0 / self.fps)
                max_jump = min(4.5, max(1.6, self.max_speed_ms * dt + 0.5))
                for di, det in enumerate(dets):
                    dist = math.hypot(
                        det["meter"][0] - tr.last_pos_m[0],
                        det["meter"][1] - tr.last_pos_m[1],
                    )
                    if dist <= max_jump:
                        pairs.append((dist, tr.track_id, di))
            pairs.sort(key=lambda item: item[0])

            for dist, tid, di in pairs:
                if tid in matched_tracks or di in used_dets:
                    continue
                matched_tracks[tid] = dets[di]
                used_dets.add(di)

        # Initialize unmatched detections into free slots (deterministic left-to-right on first sight)
        unmatched_idxs = [i for i in range(len(dets)) if i not in used_dets]
        if unmatched_idxs:
            unmatched_idxs.sort(key=lambda i: dets[i]["meter"][0])
            for di in unmatched_idxs:
                free_slot = next(
                    (name for name in slot_names if name not in self.tracks and name not in matched_tracks),
                    None,
                )
                if free_slot is not None:
                    matched_tracks[free_slot] = dets[di]
                    used_dets.add(di)

        results: List[Tuple[str, Dict[str, Any], float]] = []
        for tid in slot_names:
            det = matched_tracks.get(tid)
            if det is None:
                continue
            inst_speed = self._update_track(tid, side, det["meter"], frame_idx, time_sec)
            results.append((tid, det, inst_speed))
        return results

    def _update_track(
        self,
        tid: str,
        side: str,
        pos_m: Tuple[float, float],
        frame_idx: int,
        time_sec: float,
    ) -> float:
        xm, ym = pos_m
        in_kitchen = (
            (KITCHEN_TOP_M - 0.15) <= ym <= (KITCHEN_BOTTOM_M + 0.15)
            and (-0.30 <= xm <= COURT_WIDTH_M + 0.30)
        )

        tr = self.tracks.get(tid)
        if tr is None:
            tr = _PlayerTrackState(
                track_id=tid,
                side=side,
                last_pos_m=pos_m,
                last_smooth_m=pos_m,
                last_time_sec=time_sec,
                last_frame_idx=frame_idx,
                active_frames=1,
                kitchen_frames=1 if in_kitchen else 0,
            )
            tr.pos_history.append((frame_idx, time_sec, pos_m))
            tr.trail_m.append((frame_idx, xm, ym))
            self.tracks[tid] = tr
            return 0.0

        # Smooth position (EMA alpha=0.25) to suppress homography wobble on far side
        alpha = 0.25
        smooth_m = (
            alpha * xm + (1.0 - alpha) * tr.last_smooth_m[0],
            alpha * ym + (1.0 - alpha) * tr.last_smooth_m[1],
        )

        dt = time_sec - tr.last_time_sec
        step_dist = math.hypot(smooth_m[0] - tr.last_smooth_m[0], smooth_m[1] - tr.last_smooth_m[1])

        if dt > 1e-4:
            step_speed = step_dist / dt
            if step_speed <= self.max_speed_ms and step_dist >= 0.04:
                tr.distance_m += step_dist

        tr.last_pos_m = pos_m
        tr.last_smooth_m = smooth_m
        tr.last_time_sec = time_sec
        tr.last_frame_idx = frame_idx
        tr.active_frames += 1
        if in_kitchen:
            tr.kitchen_frames += 1

        tr.pos_history.append((frame_idx, time_sec, smooth_m))
        if len(tr.pos_history) > 12:
            tr.pos_history.pop(0)
        tr.trail_m.append((frame_idx, smooth_m[0], smooth_m[1]))

        # Compute instantaneous speed over ~0.4s window to reject single-frame spikes
        win_speed = 0.0
        target_lookback_sec = 0.40
        ref_entry = None
        for entry in tr.pos_history:
            if (time_sec - entry[1]) >= target_lookback_sec * 0.6:
                ref_entry = entry
            else:
                break
        if ref_entry is not None and (time_sec - ref_entry[1]) >= 0.12:
            w_dt = time_sec - ref_entry[1]
            w_dist = math.hypot(smooth_m[0] - ref_entry[2][0], smooth_m[1] - ref_entry[2][1])
            cand_speed = w_dist / w_dt
            if cand_speed <= self.max_speed_ms:
                win_speed = cand_speed
                if win_speed > tr.peak_speed_ms:
                    tr.peak_speed_ms = win_speed
        elif dt > 1e-4:
            cand_speed = step_dist / dt
            if cand_speed <= self.max_speed_ms:
                win_speed = cand_speed

        return win_speed

    def build_movement_summary(self) -> Dict[str, Any]:
        players_out: Dict[str, Dict[str, Any]] = {}
        side_acc: Dict[str, Dict[str, float]] = {
            "far": {"dist": 0.0, "frames": 0, "kitchen": 0, "peak": 0.0},
            "near": {"dist": 0.0, "frames": 0, "kitchen": 0, "peak": 0.0},
        }

        for tid in ("Far-1", "Far-2", "Near-1", "Near-2"):
            tr = self.tracks.get(tid)
            if tr is None or tr.active_frames < 2:
                continue
            active_sec = max(tr.active_frames / self.fps, 1e-6)
            avg_ms = tr.distance_m / active_sec
            peak_ms = max(tr.peak_speed_ms, avg_ms)
            kitchen_pct = 100.0 * tr.kitchen_frames / max(tr.active_frames, 1)

            players_out[tid] = {
                "id": tid,
                "side": tr.side,
                "distance_m": round(tr.distance_m, 2),
                "avg_speed_ms": round(avg_ms, 2),
                "avg_speed_kmh": round(avg_ms * 3.6, 1),
                "peak_speed_ms": round(peak_ms, 2),
                "peak_speed_kmh": round(peak_ms * 3.6, 1),
                "kitchen_pct": round(kitchen_pct, 1),
                "active_frames": int(tr.active_frames),
            }

            sa = side_acc[tr.side]
            sa["dist"] += tr.distance_m
            sa["frames"] += tr.active_frames
            sa["kitchen"] += tr.kitchen_frames
            sa["peak"] = max(sa["peak"], peak_ms)

        sides_out: Dict[str, Dict[str, Any]] = {}
        for side in ("far", "near"):
            sa = side_acc[side]
            frames = int(sa["frames"])
            active_sec = max(frames / self.fps, 1e-6)
            avg_ms = (sa["dist"] / active_sec) if frames > 0 else 0.0
            peak_ms = sa["peak"]
            kitchen_pct = (100.0 * sa["kitchen"] / frames) if frames > 0 else 0.0
            sides_out[side] = {
                "distance_m": round(sa["dist"], 2),
                "avg_speed_ms": round(avg_ms, 2),
                "avg_speed_kmh": round(avg_ms * 3.6, 1),
                "peak_speed_ms": round(peak_ms, 2),
                "peak_speed_kmh": round(peak_ms * 3.6, 1),
                "kitchen_pct": round(kitchen_pct, 1),
                "active_frames": frames,
            }

        total_dist = sides_out["far"]["distance_m"] + sides_out["near"]["distance_m"]
        total_frames = sides_out["far"]["active_frames"] + sides_out["near"]["active_frames"]
        overall_avg_ms = (total_dist / max(total_frames / self.fps, 1e-6)) if total_frames > 0 else 0.0
        overall_peak_ms = max(sides_out["far"]["peak_speed_ms"], sides_out["near"]["peak_speed_ms"])

        return {
            "total_distance_m": round(total_dist, 2),
            "avg_speed_ms": round(overall_avg_ms, 2),
            "avg_speed_kmh": round(overall_avg_ms * 3.6, 1),
            "peak_speed_ms": round(overall_peak_ms, 2),
            "peak_speed_kmh": round(overall_peak_ms * 3.6, 1),
            "sides": sides_out,
            "players": players_out,
        }

    def get_trails_up_to(self, frame_idx: int, max_len: int = 40) -> Dict[str, List[Tuple[float, float]]]:
        """Return recent canvas-coordinate trails per tracked player up to frame_idx."""
        out: Dict[str, List[Tuple[float, float]]] = {}
        for tid, tr in self.tracks.items():
            pts: List[Tuple[float, float]] = []
            for f_idx, xm, ym in tr.trail_m:
                if f_idx > frame_idx:
                    break
                if (frame_idx - f_idx) <= max_len:
                    c_pt = meters_to_canvas((xm, ym))
                    if c_pt is not None:
                        pts.append(c_pt)
            if pts:
                out[tid] = pts
        return out


# ---------- Standalone 600x900 PNG Renderers ----------

def render_bounce_map_png(
    ball_points: Sequence[BallPoint],
    bounces_summary: Dict[str, Any],
) -> np.ndarray:
    """Render high-res 600x900 bounce & cleaned ball trajectory PNG."""
    canvas = np.full((BIRD_H, BIRD_W, 3), (14, 19, 27), dtype=np.uint8)
    draw_court_blueprint(canvas)

    # Draw faint cleaned ball trajectories (split segments on gaps or >3.5m jumps)
    traj_overlay = canvas.copy()
    seg: List[Tuple[int, int]] = []
    prev_m: Optional[Tuple[float, float]] = None
    prev_f: Optional[int] = None

    for pt in ball_points:
        if pt.court_m is None or pt.canvas is None:
            if len(seg) > 1:
                cv2.polylines(
                    traj_overlay, [np.array(seg, dtype=np.int32)], False, (195, 165, 65), 1, cv2.LINE_AA
                )
            seg = []
            prev_m = None
            prev_f = None
            continue

        if prev_m is not None and prev_f is not None:
            jump_m = math.hypot(pt.court_m[0] - prev_m[0], pt.court_m[1] - prev_m[1])
            if jump_m > 3.5 or (pt.frame_idx - prev_f) > 3:
                if len(seg) > 1:
                    cv2.polylines(
                        traj_overlay,
                        [np.array(seg, dtype=np.int32)],
                        False,
                        (195, 165, 65),
                        1,
                        cv2.LINE_AA,
                    )
                seg = []

        bx, by = int(round(pt.canvas[0])), int(round(pt.canvas[1]))
        if 0 <= bx < BIRD_W and 0 <= by < BIRD_H:
            seg.append((bx, by))
        prev_m = pt.court_m
        prev_f = pt.frame_idx

    if len(seg) > 1:
        cv2.polylines(
            traj_overlay, [np.array(seg, dtype=np.int32)], False, (195, 165, 65), 1, cv2.LINE_AA
        )
    canvas = cv2.addWeighted(canvas, 0.62, traj_overlay, 0.38, 0)

    # Draw numbered green In / red Out bounce markers
    events = bounces_summary.get("events", [])
    for ev in events:
        c_pt = ev.get("canvas")
        if not c_pt:
            continue
        bx, by = int(round(c_pt[0])), int(round(c_pt[1]))
        if not (0 <= bx < BIRD_W and 0 <= by < BIRD_H):
            continue
        is_in = bool(ev.get("in_bounds", False))
        fill_col = (85, 225, 120) if is_in else (75, 85, 250)
        ring_col = (220, 255, 230) if is_in else (210, 215, 255)
        cv2.circle(canvas, (bx, by), 13, fill_col, -1, cv2.LINE_AA)
        cv2.circle(canvas, (bx, by), 13, ring_col, 2, cv2.LINE_AA)

        label = str(ev.get("index", ""))
        tx = bx - (4 if len(label) == 1 else 8)
        ty = by + 4
        cv2.putText(
            canvas, label, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (12, 16, 22), 2, cv2.LINE_AA
        )

    cv2.putText(
        canvas, "Bounce & Shot Map", (24, 34),
        cv2.FONT_HERSHEY_SIMPLEX, 0.78, (240, 245, 250), 2, cv2.LINE_AA
    )
    cv2.putText(
        canvas, "Green = In Bounds   Red = Out", (24, 56),
        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (185, 200, 215), 1, cv2.LINE_AA
    )

    total = int(bounces_summary.get("total", 0))
    in_b = int(bounces_summary.get("in_bounds", 0))
    out_b = int(bounces_summary.get("out_of_bounds", 0))
    in_pct = float(bounces_summary.get("in_pct", 0.0))
    z = bounces_summary.get("zones", {})
    top_bc = int(z.get("top_backcourt", 0))
    kit = int(z.get("top_kitchen", 0)) + int(z.get("bottom_kitchen", 0))
    bot_bc = int(z.get("bottom_backcourt", 0))

    cv2.putText(
        canvas,
        f"Total: {total} | In: {in_b} ({in_pct:.0f}%) | Out: {out_b}",
        (24, BIRD_H - 40),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.50,
        (220, 232, 244),
        1,
        cv2.LINE_AA,
    )
    cv2.putText(
        canvas,
        f"Zones | Top BC: {top_bc} | NVZ: {kit} | Bot BC: {bot_bc} | Out: {out_b}",
        (24, BIRD_H - 18),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.46,
        (175, 195, 215),
        1,
        cv2.LINE_AA,
    )
    return canvas


def render_player_scatter_png(
    tracker: MultiPlayerMovementTracker,
    movement_summary: Dict[str, Any],
) -> np.ndarray:
    """Render high-res 600x900 Far (cyan) / Near (amber) player movement trails & scatter PNG."""
    canvas = np.full((BIRD_H, BIRD_W, 3), (14, 19, 27), dtype=np.uint8)
    draw_court_blueprint(canvas)

    far_col = (245, 210, 60)   # Cyan in BGR
    near_col = (55, 185, 255)  # Amber in BGR

    scatter_overlay = canvas.copy()
    for tid in ("Far-1", "Far-2", "Near-1", "Near-2"):
        tr = tracker.tracks.get(tid)
        if tr is None or len(tr.trail_m) < 2:
            continue
        col = far_col if tr.side == "far" else near_col

        seg: List[Tuple[int, int]] = []
        prev_m: Optional[Tuple[float, float]] = None
        for _, xm, ym in tr.trail_m:
            c_pt = meters_to_canvas((xm, ym))
            if c_pt is None:
                continue
            bx, by = int(round(c_pt[0])), int(round(c_pt[1]))
            if not (0 <= bx < BIRD_W and 0 <= by < BIRD_H):
                continue
            if prev_m is not None and math.hypot(xm - prev_m[0], ym - prev_m[1]) > 2.5:
                if len(seg) > 1:
                    cv2.polylines(
                        scatter_overlay, [np.array(seg, dtype=np.int32)], False, col, 2, cv2.LINE_AA
                    )
                seg = []
            seg.append((bx, by))
            prev_m = (xm, ym)
            cv2.circle(scatter_overlay, (bx, by), 2, col, -1, cv2.LINE_AA)

        if len(seg) > 1:
            cv2.polylines(
                scatter_overlay, [np.array(seg, dtype=np.int32)], False, col, 2, cv2.LINE_AA
            )

    canvas = cv2.addWeighted(canvas, 0.32, scatter_overlay, 0.68, 0)

    # Draw latest/mean position label for each active player
    for tid in ("Far-1", "Far-2", "Near-1", "Near-2"):
        tr = tracker.tracks.get(tid)
        if tr is None or not tr.trail_m:
            continue
        col = far_col if tr.side == "far" else near_col
        _, xm, ym = tr.trail_m[-1]
        c_pt = meters_to_canvas((xm, ym))
        if c_pt is not None:
            bx, by = int(round(c_pt[0])), int(round(c_pt[1]))
            if 0 <= bx < BIRD_W and 0 <= by < BIRD_H:
                cv2.circle(canvas, (bx, by), 8, col, -1, cv2.LINE_AA)
                cv2.circle(canvas, (bx, by), 8, (245, 250, 255), 2, cv2.LINE_AA)
                tx = min(bx + 11, BIRD_W - 62)
                cv2.putText(
                    canvas, tid, (tx, by + 4),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.44, (240, 245, 250), 1, cv2.LINE_AA
                )

    cv2.putText(
        canvas, "Player Trails & Scatter", (24, 34),
        cv2.FONT_HERSHEY_SIMPLEX, 0.78, (240, 245, 250), 2, cv2.LINE_AA
    )
    cv2.putText(
        canvas, "Cyan = Far Side   Amber = Near Side", (24, 56),
        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (185, 200, 215), 1, cv2.LINE_AA
    )

    total_d = float(movement_summary.get("total_distance_m", 0.0))
    far_d = float(movement_summary.get("sides", {}).get("far", {}).get("distance_m", 0.0))
    near_d = float(movement_summary.get("sides", {}).get("near", {}).get("distance_m", 0.0))
    peak_ms = float(movement_summary.get("peak_speed_ms", 0.0))
    peak_kmh = float(movement_summary.get("peak_speed_kmh", 0.0))

    cv2.putText(
        canvas,
        f"Distance: {total_d:.1f} m (Far {far_d:.1f} m | Near {near_d:.1f} m)",
        (24, BIRD_H - 40),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.50,
        (220, 232, 244),
        1,
        cv2.LINE_AA,
    )
    cv2.putText(
        canvas,
        f"Peak Sprint: {peak_ms:.1f} m/s ({peak_kmh:.1f} km/h)",
        (24, BIRD_H - 18),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.48,
        (175, 195, 215),
        1,
        cv2.LINE_AA,
    )
    return canvas
