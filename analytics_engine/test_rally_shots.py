"""Tests for rally shot-per-point counting and HUD rally tempo alignment."""

from __future__ import annotations

import os
import sys
import unittest

import numpy as np

ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

from analytics_core import PickleballAnalytics, canonical_to_canvas_pt  # noqa: E402
from trajectory_analytics import (  # noqa: E402
    BallPoint,
    BallTrajectoryAnalyzer,
    FrameRecord,
    NET_Y_M,
    meters_to_canonical,
)


def _make_point(idx: int, t_sec: float, x_m: float, y_m: float, interpolated: bool = False) -> BallPoint:
    canon = meters_to_canonical((x_m, y_m))
    canvas = canonical_to_canvas_pt(canon) if canon is not None else None
    return BallPoint(
        frame_idx=idx,
        time_sec=t_sec,
        image=(300.0 + x_m * 30.0, 120.0 + y_m * 30.0),
        canonical=canon,
        court_m=(x_m, y_m),
        canvas=canvas,
        interpolated=interpolated,
    )


def _make_rally_points(
    fps: float,
    t_start: float,
    shot_y_waypoints: list[tuple[float, float]],
    gap_windows: list[tuple[float, float]] | None = None,
) -> list[BallPoint]:
    """Generate smooth back-and-forth ball flight across waypoints [(t, y_m), ...]."""
    gap_windows = gap_windows or []
    pts: list[BallPoint] = []
    dt = 1.0 / fps
    idx = 0
    t_end = shot_y_waypoints[-1][0]
    while True:
        t = round(t_start + idx * dt, 3)
        if t > t_end + 1e-6:
            break
        in_gap = any(gs <= t <= ge for gs, ge in gap_windows)
        if in_gap:
            pts.append(
                BallPoint(
                    frame_idx=idx,
                    time_sec=t,
                    image=None,
                    canonical=None,
                    court_m=None,
                    canvas=None,
                )
            )
        else:
            # Piece-wise linear interpolation along waypoints
            y_val = shot_y_waypoints[-1][1]
            for k in range(len(shot_y_waypoints) - 1):
                t0, y0 = shot_y_waypoints[k]
                t1, y1 = shot_y_waypoints[k + 1]
                if t0 <= t <= t1:
                    frac = (t - t0) / max(t1 - t0, 1e-6)
                    y_val = y0 + frac * (y1 - y0)
                    break
            pts.append(_make_point(idx, t, 3.0, y_val))
        idx += 1
    return pts


class RallyShotCountingTests(unittest.TestCase):
    def test_six_shot_rally_with_three_bounces_not_double_counted(self) -> None:
        """6 net crossings with 3 floor bounces inside the rally must count 6 shots."""
        fps = 15.0
        # Start near (11.5m) -> 6 crossings across net (6.7m) ending far (2.0m)
        waypoints = [
            (0.0, 11.5),
            (0.8, 1.8),   # cross #1 (~0.4s)
            (1.6, 11.2),  # cross #2 (~1.2s)
            (2.4, 2.2),   # cross #3 (~2.0s)
            (3.2, 10.8),  # cross #4 (~2.8s)
            (4.0, 2.0),   # cross #5 (~3.6s)
            (4.8, 11.4),  # cross #6 (~4.4s)
        ]
        points = _make_rally_points(fps, 0.0, waypoints)
        bounces = [{"time_sec": 0.65}, {"time_sec": 1.45}, {"time_sec": 3.05}]
        rallies = [
            {"index": 1, "start_sec": 0.0, "end_sec": 4.8, "duration_sec": 4.8, "bounces": 3}
        ]

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        analyzer._count_rally_shots(points, rallies, bounces, audio_hit_times=None)

        self.assertEqual(rallies[0]["net_crossings"], 6)
        self.assertEqual(rallies[0]["shots"], 6)
        self.assertEqual(len(rallies[0]["shot_times"]), 6)

    def test_final_shot_into_net_with_trailing_audio_pop(self) -> None:
        """4 net crossings followed by a final hit into the net (audio pop) counts 5 shots."""
        fps = 15.0
        waypoints = [
            (0.0, 11.5),
            (0.8, 2.0),   # cross #1 (~0.4s)
            (1.6, 11.0),  # cross #2 (~1.2s)
            (2.4, 2.1),   # cross #3 (~2.0s)
            (3.2, 10.9),  # cross #4 (~2.8s)
            (3.9, 7.6),   # hit toward net, stops on near side
        ]
        points = _make_rally_points(fps, 0.0, waypoints)
        rallies = [
            {"index": 1, "start_sec": 0.0, "end_sec": 3.9, "duration_sec": 3.9, "bounces": 1}
        ]
        bounces = [{"time_sec": 1.4}]
        # Trailing paddle strike at 3.55s (> 0.28s after last crossing ~2.8s)
        audio_hits = [3.55]

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        analyzer._count_rally_shots(points, rallies, bounces, audio_hit_times=audio_hits)

        self.assertEqual(rallies[0]["net_crossings"], 4)
        self.assertEqual(rallies[0]["shots"], 5)

    def test_adjacent_court_audio_noise_ignored_when_ball_tracked(self) -> None:
        """Audio pops from neighboring courts during clean mid-flight tracking must be ignored."""
        fps = 15.0
        waypoints = [
            (0.0, 11.5),
            (1.0, 2.0),   # cross #1 (~0.5s)
            (2.0, 11.5),  # cross #2 (~1.5s)
            (3.0, 2.0),   # cross #3 (~2.5s)
        ]
        points = _make_rally_points(fps, 0.0, waypoints)
        rallies = [
            {"index": 1, "start_sec": 0.0, "end_sec": 3.0, "duration_sec": 3.0, "bounces": 0}
        ]
        # Neighbor court pops at 0.90s and 1.95s while ball is clearly detected (no gap, before last crossing)
        noisy_audio = [0.90, 1.95]

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        analyzer._count_rally_shots(points, rallies, [], audio_hit_times=noisy_audio)

        self.assertEqual(rallies[0]["net_crossings"], 3)
        self.assertEqual(rallies[0]["shots"], 3)

    def test_audio_pop_fills_real_ball_detection_gap(self) -> None:
        """Audio pop inside a genuine ball dropout gap mid-rally is counted."""
        fps = 15.0
        # Gap around 1.0s..2.1s hides a fast volley strike (~1.15s) before net crossing #2 (~1.95s)
        waypoints = [
            (0.0, 11.5),
            (0.8, 2.0),   # cross #1 (~0.4s)
            (1.6, 5.5),   # inside gap (far side)
            (2.6, 11.5),  # cross #2 (~2.0s)
        ]
        points = _make_rally_points(fps, 0.0, waypoints, gap_windows=[(1.0, 2.1)])
        rallies = [
            {"index": 1, "start_sec": 0.0, "end_sec": 2.6, "duration_sec": 2.6, "bounces": 0}
        ]
        audio_hits = [1.20]

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        analyzer._count_rally_shots(points, rallies, [], audio_hit_times=audio_hits)

        self.assertEqual(rallies[0]["net_crossings"], 2)
        self.assertEqual(rallies[0]["shots"], 3)

    def test_hud_and_summary_align_and_no_06s_fragmentation(self) -> None:
        """HUD panel_rally_tempo and build_summary must match precomputed rallies and report shot metrics."""
        fps = 15.0
        # Build synthetic FrameRecords with a 0.6s ball occlusion gap inside 1 rally
        records: list[FrameRecord] = []
        waypoints = [
            (0.2, 11.5),
            (1.0, 2.0),   # cross #1
            (1.8, 11.2),  # cross #2
            (2.6, 2.0),   # cross #3
            (3.4, 11.0),  # cross #4
        ]
        n_frames = int(round(4.0 * fps))
        for i in range(n_frames):
            t_sec = round(i / fps, 3)
            # Simulate 0.6s occlusion between 1.5s and 2.1s
            if 1.5 <= t_sec <= 2.1 or t_sec < 0.2 or t_sec > 3.4:
                ball_canon = None
                ball_bbox = None
            else:
                y_val = waypoints[-1][1]
                for k in range(len(waypoints) - 1):
                    t0, y0 = waypoints[k]
                    t1, y1 = waypoints[k + 1]
                    if t0 <= t_sec <= t1:
                        frac = (t_sec - t0) / max(t1 - t0, 1e-6)
                        y_val = y0 + frac * (y1 - y0)
                        break
                ball_canon = meters_to_canonical((3.0, y_val))
                ball_bbox = [295.0, 195.0, 305.0, 205.0]
            records.append(
                FrameRecord(
                    raw_idx=i,
                    processed_idx=i,
                    time_sec=t_sec,
                    keypoints=None,
                    canvas_kpts=None,
                    players=[],
                    players_canon=[],
                    ball_bbox=ball_bbox,
                    ball_canon=ball_canon,
                )
            )

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        res = analyzer.analyze(records, detect_bounces=False, audio_hit_times=[])
        rally_events = res["rallies_events"]

        self.assertEqual(len(rally_events), 1, f"0.6s gap must not split 1 rally: {rally_events}")
        self.assertGreaterEqual(rally_events[0]["shots"], 4)

        analytics = PickleballAnalytics()
        analytics.set_video_context(total_frames=n_frames, fps=fps)
        analytics.set_rally_events(rally_events)

        # Fallback counter also must not split on 0.6s dropout (threshold >= 2.2s)
        self.assertGreaterEqual(analytics._gap_threshold, int(round(2.2 * fps)))

        hud_mid = analytics.panel_rally_tempo((320, 240), bounce_count=2, current_time_sec=2.0)
        hud_end = analytics.panel_rally_tempo((320, 240), bounce_count=2, current_time_sec=4.0)
        self.assertEqual(hud_mid.shape, (240, 320, 3))
        self.assertEqual(hud_end.shape, (240, 320, 3))
        self.assertGreater(int(np.count_nonzero(hud_end)), 0)

        analytics.finalize()
        summary = analytics.build_summary(
            duration_sec=4.0,
            src_fps=fps,
            processed_fps=fps,
            processed_frames=n_frames,
            out_width=1280,
            out_height=720,
            preset="balanced",
            processing_time_sec=1.0,
            rally_events=rally_events,
        )
        r_sum = summary["rallies"]
        self.assertEqual(r_sum["count"], 1)
        self.assertEqual(r_sum["total_shots"], rally_events[0]["shots"])
        self.assertEqual(r_sum["longest_shots"], rally_events[0]["shots"])
        self.assertEqual(r_sum["avg_shots"], float(rally_events[0]["shots"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
