"""Tests for dead-ball rally segmentation, 3-signal fusion, and Match Highlight Reel generation."""

from __future__ import annotations

import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

import imageio_ffmpeg

ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

from analytics_core import PickleballAnalytics  # noqa: E402
from highlight_reel import (  # noqa: E402
    build_highlight_segments,
    detect_audio_paddle_hits,
    filter_serve_validated_rallies,
    fuse_rally_activity,
    probe_has_audio,
    render_highlight_reel,
)
from trajectory_analytics import (  # noqa: E402
    BallPoint,
    BallTrajectoryAnalyzer,
    COURT_LENGTH_M,
    COURT_WIDTH_M,
)


def _probe_duration_sec(ffmpeg_bin: str, video_path: str) -> float:
    proc = subprocess.run(
        [ffmpeg_bin, "-hide_banner", "-i", video_path],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=15,
    )
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
    if not m:
        raise AssertionError(f"Could not parse duration from ffmpeg stderr:\n{proc.stderr}")
    return int(m.group(1)) * 3600.0 + int(m.group(2)) * 60.0 + float(m.group(3))


class TestHighlightReelAndRallySegmentation(unittest.TestCase):
    def test_dead_ball_rally_segmentation(self) -> None:
        """Two active rallies separated by a 5s static/dead ball must produce 2 rallies."""
        fps = 15.0
        dt = 1.0 / fps
        total_sec = 12.0
        n_frames = int(round(total_sec * fps))

        points = []
        for i in range(n_frames):
            t = i * dt
            if 0.2 <= t <= 3.0:
                phase = (t - 0.2) * 2.5
                xm = 3.0 + 1.5 * math.sin(phase)
                ym = 2.0 + 8.0 * abs(math.sin(phase * 0.7))
            elif 3.0 < t < 8.0:
                jitter = 0.02 if (i % 2 == 0) else -0.02
                xm = 3.0 + jitter
                ym = 5.0 - jitter
            elif 8.0 <= t <= 11.4:
                phase = (t - 8.0) * 2.7
                xm = 2.8 + 1.6 * math.cos(phase)
                ym = 3.0 + 7.5 * abs(math.sin(phase * 0.65))
            else:
                xm = 3.0
                ym = 5.0

            xm = max(0.2, min(COURT_WIDTH_M - 0.2, xm))
            ym = max(0.2, min(COURT_LENGTH_M - 0.2, ym))
            img_pt = (200.0 + xm * 100.0, 100.0 + ym * 40.0)
            points.append(
                BallPoint(
                    frame_idx=i,
                    time_sec=t,
                    image=img_pt,
                    canonical=(xm * 65.0, ym * 65.0),
                    court_m=(xm, ym),
                    canvas=None,
                )
            )

        bounces = [
            {"time_sec": 1.1, "in_bounds": True},
            {"time_sec": 2.3, "in_bounds": True},
            {"time_sec": 9.1, "in_bounds": True},
            {"time_sec": 10.4, "in_bounds": True},
        ]

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        rallies = analyzer._segment_rallies(points, bounces)

        self.assertEqual(len(rallies), 2, f"Expected 2 rallies, got {rallies}")
        self.assertLess(rallies[0]["end_sec"], 4.0)
        self.assertGreaterEqual(rallies[1]["start_sec"], 7.8)
        self.assertEqual(rallies[0]["index"], 1)
        self.assertEqual(rallies[1]["index"], 2)

    def test_rally_hysteresis_and_short_clip_fallback(self) -> None:
        """Bridge <1.6s occlusion, drop stray <1.5s toss on >=6s clip, keep <6s clip."""
        fps = 15.0
        dt = 1.0 / fps

        pts_long = []
        for i in range(int(12.0 * fps)):
            t = i * dt
            if 0.5 <= t <= 1.3:
                xm, ym = 3.0 + (t - 0.5) * 4.0, 2.0 + (t - 0.5) * 3.0
                pts_long.append(BallPoint(i, t, (400.0, 300.0), None, (xm, ym), None))
            elif 4.5 <= t <= 6.2 or 7.3 <= t <= 9.5:
                xm = 2.0 + ((t - 4.5) * 3.5) % 3.0
                ym = 3.0 + abs(math.sin((t - 4.5) * 3.0)) * 7.0
                pts_long.append(BallPoint(i, t, (400.0, 300.0), None, (xm, ym), None))
            else:
                pts_long.append(BallPoint(i, t, (400.0, 300.0), None, (3.0, 5.0), None))

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        rallies_long = analyzer._segment_rallies(pts_long, [{"time_sec": 5.2}, {"time_sec": 8.4}])
        self.assertEqual(len(rallies_long), 1, f"Expected 1 bridged rally, got {rallies_long}")
        self.assertGreaterEqual(rallies_long[0]["start_sec"], 4.3)
        self.assertGreaterEqual(rallies_long[0]["end_sec"], 9.0)

        pts_short = []
        for i in range(int(4.0 * fps)):
            t = i * dt
            if 1.0 <= t <= 2.0:
                xm = 1.5 + (t - 1.0) * 4.0
                ym = 2.0 + (t - 1.0) * 5.0
            else:
                xm, ym = 3.0, 5.0
            pts_short.append(BallPoint(i, t, (400.0, 300.0), None, (xm, ym), None))

        rallies_short = analyzer._segment_rallies(pts_short, [])
        self.assertEqual(len(rallies_short), 1, f"Expected 1 rally in short clip, got {rallies_short}")

    def test_build_highlight_segments_and_summary(self) -> None:
        """Verify 1.5/2.8/2.2 default padding, merging, cumulative reel map, and build_summary."""
        rallies = [
            {"index": 1, "start_sec": 2.0, "end_sec": 4.0, "duration_sec": 2.0},
            {"index": 2, "start_sec": 5.5, "end_sec": 7.5, "duration_sec": 2.0},
            {"index": 3, "start_sec": 15.0, "end_sec": 18.0, "duration_sec": 3.0},
        ]
        # Defaults (1.5/2.8/2.2): [0.5, 6.8], [4.0, 10.3] -> merged [0.5, 10.3]; [13.5, 20.0]
        segs, rmap = build_highlight_segments(rallies, duration_sec=20.0)
        self.assertEqual(len(segs), 2)
        self.assertEqual(segs[0]["rally_indices"], [1, 2])
        self.assertEqual(segs[0]["start_sec"], 0.5)
        self.assertEqual(segs[0]["end_sec"], 10.3)
        self.assertEqual(segs[0]["reel_start_sec"], 0.0)
        self.assertEqual(segs[0]["reel_end_sec"], 9.8)
        self.assertEqual(segs[1]["reel_start_sec"], 9.8)
        self.assertEqual(segs[1]["reel_end_sec"], 16.3)
        self.assertAlmostEqual(rmap["1"]["reel_start_sec"], 1.5, places=2)
        self.assertAlmostEqual(rmap["2"]["reel_start_sec"], 5.0, places=2)
        self.assertAlmostEqual(rmap["3"]["reel_start_sec"], 11.3, places=2)

        analytics = PickleballAnalytics()
        summary_default = analytics.build_summary(
            duration_sec=20.0,
            src_fps=30.0,
            processed_fps=15.0,
            processed_frames=300,
            out_width=1280,
            out_height=720,
            preset="balanced",
            processing_time_sec=1.0,
        )
        self.assertIsNone(summary_default["highlights"])
        self.assertNotIn("highlights", summary_default["assets"])

        summary_hl = analytics.build_summary(
            duration_sec=20.0,
            src_fps=30.0,
            processed_fps=15.0,
            processed_frames=300,
            out_width=1280,
            out_height=720,
            preset="balanced",
            processing_time_sec=1.0,
            highlights={"enabled": True, "generated": True, "filename": "Highlights.mp4"},
        )
        self.assertEqual(summary_hl["assets"]["highlights"], "Highlights.mp4")

    def test_render_highlight_reel_real_ffmpeg(self) -> None:
        """Generate a 12s MP4 with sine audio, render 2 segments, verify output & metadata."""
        ffmpeg_bin = imageio_ffmpeg.get_ffmpeg_exe()
        tmp_dir = tempfile.mkdtemp(prefix="hl_test_")
        try:
            src_mp4 = os.path.join(tmp_dir, "input.mp4")
            hl_mp4 = os.path.join(tmp_dir, "Highlights.mp4")

            gen_cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=12:size=320x240:rate=15",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=12",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-shortest",
                src_mp4,
            ]
            proc = subprocess.run(gen_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60)
            self.assertEqual(proc.returncode, 0, f"Synthetic MP4 generation failed:\n{proc.stderr}")
            self.assertTrue(probe_has_audio(ffmpeg_bin, src_mp4))

            segments = [
                {"index": 1, "start_sec": 1.0, "end_sec": 3.5, "rally_indices": [1]},
                {"index": 2, "start_sec": 7.5, "end_sec": 10.0, "rally_indices": [2]},
            ]
            meta = render_highlight_reel(
                ffmpeg_bin=ffmpeg_bin,
                input_path=src_mp4,
                output_path=hl_mp4,
                segments=segments,
                duration_sec=12.0,
                keep_audio=True,
                threads=2,
            )

            self.assertTrue(meta["enabled"])
            self.assertTrue(meta["generated"], f"Highlight reel failed: {meta}")
            self.assertEqual(meta["filename"], "Highlights.mp4")
            self.assertEqual(meta["clip_count"], 2)
            self.assertAlmostEqual(meta["original_duration_sec"], 12.0, places=2)
            self.assertAlmostEqual(meta["highlight_duration_sec"], 5.0, places=2)
            self.assertAlmostEqual(meta["dead_time_removed_sec"], 7.0, places=2)
            self.assertAlmostEqual(meta["time_saved_pct"], 58.3, places=1)
            self.assertTrue(meta["audio_preserved"])

            self.assertEqual(
                meta["rally_reel_map"],
                {
                    "1": {"reel_start_sec": 0.0, "reel_end_sec": 2.5},
                    "2": {"reel_start_sec": 2.5, "reel_end_sec": 5.0},
                },
            )

            self.assertTrue(os.path.isfile(hl_mp4))
            self.assertGreater(os.path.getsize(hl_mp4), 5000)
            self.assertTrue(probe_has_audio(ffmpeg_bin, hl_mp4))

            out_dur = _probe_duration_sec(ffmpeg_bin, hl_mp4)
            self.assertGreaterEqual(out_dur, 4.5)
            self.assertLessEqual(out_dur, 7.0)
            self.assertLess(out_dur, 12.0)

            empty_meta = render_highlight_reel(
                ffmpeg_bin=ffmpeg_bin,
                input_path=src_mp4,
                output_path=os.path.join(tmp_dir, "Empty.mp4"),
                segments=[],
                duration_sec=12.0,
            )
            self.assertFalse(empty_meta["generated"])
            self.assertEqual(empty_meta["reason"], "no_segments")
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_low_recall_ball_dropout_with_audio_fusion(self) -> None:
        """Low-recall ball loss at t=6s with audio pops through 12.2s keeps rally >14.5s, cuts 10s silence."""
        duration_sec = 25.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 6.0, "duration_sec": 4.0}]
        audio_hits = [2.4, 3.9, 5.2, 7.4, 9.1, 10.7, 12.2]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            audio_hit_times=audio_hits,
            ball_detected_pct=11.6,
        )
        self.assertEqual(len(fused), 1, f"Expected 1 fused rally, got {fused}")
        self.assertGreaterEqual(fused[0]["end_sec"], 12.2)
        self.assertIn("ball", info["signals_used"])
        self.assertIn("audio", info["signals_used"])
        self.assertEqual(info["audio_hits_detected"], 7)

        segs, rmap = build_highlight_segments(
            fused,
            duration_sec=duration_sec,
            source_rallies=rally_events,
        )
        self.assertEqual(len(segs), 1)
        self.assertGreater(segs[0]["end_sec"], 14.5)
        self.assertLess(segs[0]["end_sec"], 18.0)
        self.assertIn("1", rmap)

    def test_player_motion_bridge_and_no_standalone_walking(self) -> None:
        """2.0s mid-rally dropout with 2.0 m/s players merges; walking alone creates no fake clip."""
        duration_sec = 24.0
        rally_events = [
            {"index": 1, "start_sec": 2.0, "end_sec": 5.0, "duration_sec": 3.0},
            {"index": 2, "start_sec": 7.0, "end_sec": 10.0, "duration_sec": 3.0},
        ]
        ball_points = [BallPoint(i, i * 0.1, None, None, None, None) for i in range(240)]
        frame_assignments = {}
        for i in range(50, 71):  # 5.0s .. 7.0s mid-rally dropout
            frame_assignments[i] = [{"id": "Near-1", "side": "near", "speed_ms": 2.0}]
        for i in range(160, 201):  # 16.0s .. 20.0s dead time walking
            frame_assignments[i] = [{"id": "Near-1", "side": "near", "speed_ms": 2.0}]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 1, f"Expected merged rally without standalone walking clip, got {fused}")
        self.assertLessEqual(fused[0]["start_sec"], 2.1)
        self.assertGreaterEqual(fused[0]["end_sec"], 9.9)
        self.assertLessEqual(fused[0]["end_sec"], 10.1)
        self.assertIn("player_motion", info["signals_used"])

        segs, rmap = build_highlight_segments(
            fused,
            duration_sec=duration_sec,
            source_rallies=rally_events,
        )
        self.assertEqual(len(segs), 1)
        self.assertIn("1", rmap)
        self.assertIn("2", rmap)
        self.assertLess(rmap["1"]["reel_start_sec"], rmap["2"]["reel_start_sec"])

    def test_audio_hit_detection_and_afade_render(self) -> None:
        """Real FFmpeg PCM detect_audio_paddle_hits ignores 300 Hz hum, catches 2.5 kHz bursts, renders <15s."""
        ffmpeg_bin = imageio_ffmpeg.get_ffmpeg_exe()
        tmp_dir = tempfile.mkdtemp(prefix="hl_audio_test_")
        try:
            src_mp4 = os.path.join(tmp_dir, "pop_hum.mp4")
            hl_mp4 = os.path.join(tmp_dir, "Highlights.mp4")

            burst_expr = (
                "0.15*sin(2*PI*300*t) + "
                "0.75*sin(2*PI*2500*t)*("
                "between(t,2.0,2.05)+between(t,3.2,3.25)+between(t,4.5,4.55)+"
                "between(t,9.5,9.55)+between(t,10.8,10.85)"
                ")"
            )
            gen_cmd = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-f",
                "lavfi",
                "-i",
                "testsrc=duration=15:size=320x240:rate=15",
                "-f",
                "lavfi",
                "-i",
                f"aevalsrc='{burst_expr}':s=16000:d=15",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-shortest",
                src_mp4,
            ]
            proc = subprocess.run(gen_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60)
            self.assertEqual(proc.returncode, 0, f"Synthetic burst MP4 failed:\n{proc.stderr}")

            hits = detect_audio_paddle_hits(ffmpeg_bin, src_mp4, duration_sec=15.0)
            self.assertGreaterEqual(len(hits), 4, f"Expected ~5 pop hits, got {hits}")
            expected_times = [2.025, 3.225, 4.525, 9.525, 10.825]
            matched = sum(1 for et in expected_times if any(abs(h - et) <= 0.12 for h in hits))
            self.assertGreaterEqual(matched, 4, f"Expected burst hits near {expected_times}, got {hits}")
            # Ensure continuous 300 Hz hum in silent gaps did not trigger false positives
            hum_false = [h for h in hits if 5.2 <= h <= 8.8 or h >= 11.5]
            self.assertEqual(hum_false, [], f"Hum caused false hits: {hum_false}")

            fused, fusion_info = fuse_rally_activity(
                rally_events=[],
                duration_sec=15.0,
                audio_hit_times=hits,
                ball_detected_pct=0.0,
            )
            self.assertGreaterEqual(len(fused), 1)
            segs, rmap = build_highlight_segments(fused, duration_sec=15.0, pre_pad=0.6, post_pad=0.8, merge_gap=1.0)
            meta = render_highlight_reel(
                ffmpeg_bin=ffmpeg_bin,
                input_path=src_mp4,
                output_path=hl_mp4,
                segments=segs,
                duration_sec=15.0,
                keep_audio=True,
                threads=2,
                rally_reel_map=rmap,
                fusion_info=fusion_info,
            )
            self.assertTrue(meta["generated"], f"afade render failed: {meta}")
            self.assertTrue(meta["audio_preserved"])
            self.assertIn("audio", meta["signals_used"])
            self.assertEqual(meta["audio_hits_detected"], len(hits))
            self.assertTrue(os.path.isfile(hl_mp4))
            self.assertGreater(os.path.getsize(hl_mp4), 5000)

            out_dur = _probe_duration_sec(ffmpeg_bin, hl_mp4)
            self.assertLess(out_dur, 15.0)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_lob_audio_gap_extends_through_smash(self) -> None:
        """On low-recall video (<12%), a 3.1s high-lob hangtime gap bridges via audio fallback."""
        duration_sec = 18.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 5.0, "duration_sec": 3.0}]
        # 3.1s silent hangtime gap between 4.2s lob and 7.3s smash + follow-up at 8.9s
        audio_hits = [2.5, 4.2, 7.3, 8.9]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            audio_hit_times=audio_hits,
            ball_detected_pct=8.0,
        )
        self.assertEqual(len(fused), 1, f"Expected 1 continuous rally through lob, got {fused}")
        self.assertGreaterEqual(fused[0]["end_sec"], 8.9)
        self.assertIn("audio", info["signals_used"])

    def test_kitchen_dink_battle_chains_iteratively(self) -> None:
        """On high-recall video, active NVZ kitchen stance bridges two rallies without trailing bloat."""
        duration_sec = 16.0
        rally_events = [
            {"index": 1, "start_sec": 2.0, "end_sec": 4.5, "duration_sec": 2.5},
            {"index": 2, "start_sec": 6.6, "end_sec": 8.5, "duration_sec": 1.9},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(160)]
        frame_assignments = {}
        # Both teams at kitchen shuffling softly (0.5 m/s) during the 2.1s mid-rally dropout
        for i in range(45, 67):
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 0.5, "court_m": (2.5, 5.1)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.45, "court_m": (3.2, 8.4)},
            ]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused), 1, f"Expected 1 bridged kitchen dink rally, got {fused}")
        self.assertGreaterEqual(fused[0]["end_sec"], 8.5)
        self.assertLessEqual(fused[0]["end_sec"], 8.6)
        self.assertIn("player_motion", info["signals_used"])

    def test_moving_ball_extends_rally_while_dead_ball_ignored(self) -> None:
        """On low-recall video (<12%), slow 0.7 m/s ball flight extends rally; dead ball ignored."""
        duration_sec = 16.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 4.5, "duration_sec": 2.5}]
        ball_points = []
        for i in range(160):
            t_val = round(i * 0.1, 2)
            if 4.6 <= t_val <= 7.4:
                # Slow soft dink drifting across court at 0.7 m/s
                cm = (2.5, 5.0 + (t_val - 4.6) * 0.7)
            elif 9.5 <= t_val <= 13.0:
                # Stationary dead ball lying on floor at rest
                cm = (4.2, 10.5)
            else:
                cm = None
            ball_points.append(BallPoint(i, t_val, None, None, cm, None))

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            ball_detected_pct=8.0,
        )
        self.assertEqual(len(fused), 1, f"Expected 1 rally extended by slow ball flight, got {fused}")
        self.assertGreaterEqual(fused[0]["end_sec"], 7.3)
        self.assertLess(fused[0]["end_sec"], 9.5)

    def test_in_bounds_bounce_keeps_rally_alive(self) -> None:
        """An IN-bounds bounce within 1.4s after rally close extends cleanly to bounce + 0.4s."""
        duration_sec = 14.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 4.0, "duration_sec": 2.0}]
        bounces = [{"time_sec": 5.1, "in_bounds": True, "side": "near"}]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            bounces=bounces,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 1, f"Expected 1 extended rally on IN bounce, got {fused}")
        self.assertAlmostEqual(fused[0]["end_sec"], 5.5, delta=0.15)
        self.assertIn("in_bounce", info["indicators_used"])

    def test_out_bounce_and_formation_break_stops_trailing_extension(self) -> None:
        """An OUT bounce + fence walk-off triggers Point-Over and stops trailing footwork bleed."""
        duration_sec = 14.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 4.5, "duration_sec": 2.5}]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(140)]
        bounces = [{"time_sec": 4.6, "in_bounds": False, "side": "far"}]
        frame_assignments = {}
        # Players walk off toward far back fence (y=0.3m) from 4.8s..8.2s
        for i in range(48, 83):
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 1.6, "court_m": (2.5, 0.3)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.9, "court_m": (3.0, 9.5)},
            ]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            bounces=bounces,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 1)
        self.assertLess(fused[0]["end_sec"], 5.8, f"Point-Over should stop fence-walk extension: {fused}")
        self.assertIn("point_over_gate", info["indicators_used"])

    def test_double_bounce_same_side_ends_rally_without_audio_pop(self) -> None:
        """2 bounces on same side within 2.2s with no pop end rally; a pop between them keeps it alive."""
        duration_sec = 14.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 4.5, "duration_sec": 2.5}]
        bounces_double = [
            {"time_sec": 4.2, "in_bounds": True, "side": "near"},
            {"time_sec": 5.1, "in_bounds": True, "side": "near"},
        ]
        # Players walk/move after double bounce (5.5s..8.2s) -> Point-Over should prevent extending to 8.2s
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(140)]
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 1.4, "court_m": (3.0, 9.5)},
                {"id": "Far-1", "side": "far", "speed_ms": 0.9, "court_m": (2.5, 3.0)},
            ]
            for i in range(55, 83)
        }

        fused_double, info_double = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            bounces=bounces_double,
            audio_hit_times=[],
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused_double), 1)
        self.assertLess(fused_double[0]["end_sec"], 6.6)
        self.assertIn("point_over_gate", info_double["indicators_used"])

        # Same 2 bounces WITH a paddle pop in between -> second bounce IS a valid live shot (clean +0.4s finish)
        fused_live, info_live = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            bounces=bounces_double,
            audio_hit_times=[4.7],
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused_live), 1)
        self.assertAlmostEqual(fused_live[0]["end_sec"], 5.5, delta=0.15)
        self.assertIn("in_bounce", info_live["indicators_used"])

    def test_adjacent_court_audio_pops_during_idle_dead_time_are_cut(self) -> None:
        """Adjacent-court pops every 1.8s while players stand/stroll must not merge rallies."""
        duration_sec = 45.0
        rally_events = [
            {"index": 1, "start_sec": 2.0, "end_sec": 10.0, "duration_sec": 8.0},
            {"index": 2, "start_sec": 28.0, "end_sec": 36.0, "duration_sec": 8.0},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(450)]
        frame_assignments = {}
        for i in range(100, 281):
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 0.35, "court_m": (2.5, 3.0)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.30, "court_m": (3.2, 10.5)},
            ]
        # Continuous adjacent-court audio pops every 1.8s throughout confirmed dead time
        audio_hits = [round(10.0 + k * 1.8, 2) for k in range(1, 10)]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=audio_hits,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused), 2, f"Expected 2 separate rallies, got {fused}")
        self.assertIn("point_over_gate", info["indicators_used"])

        segs, _ = build_highlight_segments(
            fused,
            duration_sec=duration_sec,
            pre_pad=1.0,
            post_pad=1.8,
            merge_gap=1.0,
            source_rallies=rally_events,
        )
        self.assertEqual(len(segs), 2)
        total_hl_dur = sum(float(s["duration_sec"]) for s in segs)
        self.assertLessEqual(total_hl_dur, 30.0, f"Expected >=30% cut, got {total_hl_dur}s")

    def test_confirmed_idle_between_points_splits_without_fence_walkoff(self) -> None:
        """9.5s slow in-court standing/strolling must activate point_over_gate and split rallies."""
        duration_sec = 30.0
        rally_events = [
            {"index": 1, "start_sec": 2.0, "end_sec": 8.0, "duration_sec": 6.0},
            {"index": 2, "start_sec": 17.5, "end_sec": 24.0, "duration_sec": 6.5},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(300)]
        frame_assignments = {
            i: [
                {"id": "Far-1", "side": "far", "speed_ms": 0.35, "court_m": (2.5, 3.0)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.35, "court_m": (3.2, 10.5)},
            ]
            for i in range(80, 176)
        }

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 2, f"Expected 2 separate rallies, got {fused}")
        self.assertIn("point_over_gate", info["indicators_used"])

        segs, _ = build_highlight_segments(
            fused,
            duration_sec=duration_sec,
            pre_pad=1.0,
            post_pad=1.8,
            merge_gap=1.0,
            source_rallies=rally_events,
        )
        self.assertEqual(len(segs), 2)

    def test_player_trailing_extension_does_not_compound_across_iterations(self) -> None:
        """Continuous player jogging after last evidence caps at ~3.2s instead of compounding 5x."""
        duration_sec = 20.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 5.0, "duration_sec": 3.0}]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(200)]
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 1.9, "court_m": (3.0, 9.5)},
                {"id": "Far-1", "side": "far", "speed_ms": 1.7, "court_m": (2.5, 3.0)},
            ]
            for i in range(50, 151)
        }

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 1)
        self.assertLessEqual(fused[0]["end_sec"], 8.4, f"Extension compounded past cap: {fused}")

    def test_ball_toss_false_anchor_during_idle_dead_time_is_dropped(self) -> None:
        """A short 1.4s ball toss with 0 bounces & <=1 shot during idle dead time must be dropped."""
        duration_sec = 32.0
        rally_events = [
            {"index": 1, "start_sec": 2.0, "end_sec": 7.0, "duration_sec": 5.0, "bounces": 2, "shots": 4},
            {"index": 2, "start_sec": 15.0, "end_sec": 16.4, "duration_sec": 1.4, "bounces": 0, "shots": 1},
            {"index": 3, "start_sec": 24.0, "end_sec": 29.0, "duration_sec": 5.0, "bounces": 2, "shots": 4},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(320)]
        frame_assignments = {
            i: [
                {"id": "Far-1", "side": "far", "speed_ms": 0.3, "court_m": (2.5, 3.0)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.3, "court_m": (3.2, 10.5)},
            ]
            for i in range(70, 241)
        }

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 2, f"Expected false ball-toss anchor to be dropped: {fused}")
        self.assertLessEqual(fused[0]["end_sec"], 7.2)
        self.assertGreaterEqual(fused[1]["start_sec"], 23.8)

    def test_non_nvz_jogging_trailing_extension_caps_at_2s(self) -> None:
        """Non-NVZ post-point jogging caps at <= 2.0s past evidence (preserving 3.2s for NVZ dinks)."""
        duration_sec = 20.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 5.0, "duration_sec": 3.0}]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(200)]
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 1.9, "court_m": (3.0, 10.8)},
                {"id": "Far-1", "side": "far", "speed_ms": 1.7, "court_m": (2.5, 2.5)},
            ]
            for i in range(50, 140)
        }

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=60.0,
        )
        self.assertEqual(len(fused), 1)
        self.assertLessEqual(fused[0]["end_sec"], 7.2, f"Non-NVZ jog extended past 2.0s cap: {fused}")

    def test_indoor_multicourt_audio_bleed_during_between_point_walking_is_cut(self) -> None:
        """Dense adjacent-court pops (0.75/s) + baseline walking must not glue rallies or bleed starts."""
        duration_sec = 60.0
        rally_events = [
            {"index": 1, "start_sec": 10.0, "end_sec": 15.0, "duration_sec": 5.0, "bounces": 2, "shots": 5, "net_crossings": 3},
            {"index": 2, "start_sec": 25.0, "end_sec": 30.0, "duration_sec": 5.0, "bounces": 2, "shots": 5, "net_crossings": 3},
            {"index": 3, "start_sec": 42.0, "end_sec": 47.0, "duration_sec": 5.0, "bounces": 2, "shots": 5, "net_crossings": 3},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(600)]
        # Players walk/jog at 1.4 m/s near baselines throughout the entire 60s
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 1.4, "court_m": (3.0, 11.2)},
                {"id": "Far-1", "side": "far", "speed_ms": 1.4, "court_m": (2.5, 2.2)},
            ]
            for i in range(0, 600)
        }
        # Dense indoor multi-court adjacent pops every 1.3s (~45 hits -> 0.75 hits/s)
        audio_hits = [round(1.0 + k * 1.3, 2) for k in range(45)]

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=audio_hits,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused), 3, f"Expected 3 separate rallies without bleed, got {fused}")
        for ev, orig in zip(fused, rally_events):
            self.assertGreaterEqual(ev["start_sec"], orig["start_sec"] - 0.6, f"Pre-serve bleed: {ev}")
            self.assertLessEqual(ev["end_sec"], orig["end_sec"] + 1.6, f"Post-point tail bleed: {ev}")

        segs, _ = build_highlight_segments(
            fused,
            duration_sec=duration_sec,
            pre_pad=1.0,
            post_pad=1.2,
            merge_gap=0.6,
            source_rallies=rally_events,
        )
        self.assertEqual(len(segs), 3)
        total_hl = sum(float(s["duration_sec"]) for s in segs)
        self.assertLessEqual(total_hl, 30.0, f"Expected >=50% dead time removed, got {total_hl}s")

    def test_point_finish_to_one_second_before_serve_cut(self) -> None:
        """Each clip ends ~1.2s after point finish and resumes ~1.0s before next serve."""
        duration_sec = 32.0
        rally_events = [
            {"index": 1, "start_sec": 5.0, "end_sec": 12.0, "duration_sec": 7.0, "bounces": 2, "shots": 6},
            {"index": 2, "start_sec": 18.5, "end_sec": 25.0, "duration_sec": 6.5, "bounces": 2, "shots": 5},
        ]
        segs, _ = build_highlight_segments(
            rally_events,
            duration_sec=duration_sec,
            pre_pad=1.0,
            post_pad=1.2,
            merge_gap=0.6,
        )
        self.assertEqual(len(segs), 2)
        self.assertAlmostEqual(segs[0]["end_sec"], 13.2, delta=0.15)
        self.assertAlmostEqual(segs[1]["start_sec"], 17.5, delta=0.15)

    def test_visual_matched_audio_rejects_adjacent_court_pops_and_keeps_real_hits(self) -> None:
        """Noisy indoor pops without visual ball impact must be rejected; matched hits stay."""
        duration_sec = 50.0
        rally_events = [
            {"index": 1, "start_sec": 6.0, "end_sec": 12.0, "duration_sec": 6.0, "bounces": 1, "shots": 3, "shot_times": [6.2, 9.0, 11.8]},
            {"index": 2, "start_sec": 30.0, "end_sec": 36.0, "duration_sec": 6.0, "bounces": 1, "shots": 3, "shot_times": [30.2, 33.0, 35.8]},
        ]
        ball_points = []
        for i in range(500):
            t_val = round(i * 0.1, 2)
            if 6.0 <= t_val <= 12.0:
                # Reversing direction across net
                phase = (t_val - 6.0) % 2.0
                ym = 2.0 + (phase * 4.5 if phase < 1.0 else (2.0 - phase) * 4.5)
                cm = (3.0, ym)
            elif 30.0 <= t_val <= 36.0:
                phase = (t_val - 30.0) % 2.0
                ym = 2.0 + (phase * 4.5 if phase < 1.0 else (2.0 - phase) * 4.5)
                cm = (3.0, ym)
            else:
                cm = None
            ball_points.append(BallPoint(i, t_val, None, None, cm, None))
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 1.3, "court_m": (3.0, 10.5)},
                {"id": "Far-1", "side": "far", "speed_ms": 1.3, "court_m": (2.5, 2.5)},
            ]
            for i in range(500)
        }
        # Dense raw audio pops (0.70/s) + exact real shot pops
        raw_hits = sorted(set([round(0.5 + k * 1.4, 2) for k in range(35)] + [6.2, 9.0, 11.8, 30.2, 33.0, 35.8]))

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=raw_hits,
            ball_detected_pct=55.0,
        )
        self.assertIn("visual_audio_match", info["indicators_used"])
        self.assertLess(info["matched_audio_hits"], info["audio_hits_detected"])
        self.assertEqual(len(fused), 2, f"Expected 2 clean rallies, got {fused}")

    def test_presserve_formation_snaps_clip_start_to_one_second_before_serve(self) -> None:
        """Pre-serve doubles bouncing trims to serve launch so pre_pad=1.0 starts 1s before serve."""
        duration_sec = 26.0
        # Rally tracker opened slightly early during pre-serve bounce (10.2s), actual serve struck at 12.0s
        rally_events = [
            {"index": 1, "start_sec": 10.2, "end_sec": 17.5, "duration_sec": 7.3, "bounces": 2, "shots": 4, "shot_times": [12.0, 13.8, 15.6, 17.2]},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(260)]
        frame_assignments = {}
        # 8.0s .. 11.9s: doubles pre-serve formation (far deep server + near receiver deep + partner at NVZ)
        for i in range(80, 120):
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 0.25, "court_m": (1.8, 0.9)},
                {"id": "Far-2", "side": "far", "speed_ms": 0.20, "court_m": (4.2, 1.1)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.30, "court_m": (4.4, 12.2)},
                {"id": "Near-2", "side": "near", "speed_ms": 0.25, "court_m": (1.8, 8.2)},
            ]
        # 12.0s .. 17.5s: active rally movement
        for i in range(120, 176):
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 1.6, "court_m": (2.2, 4.8)},
                {"id": "Near-1", "side": "near", "speed_ms": 1.5, "court_m": (3.2, 8.6)},
            ]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=[12.0, 13.8, 15.6, 17.2],
            ball_detected_pct=55.0,
        )
        self.assertIn("serve_anchor", info["indicators_used"])
        self.assertEqual(len(fused), 1)
        self.assertAlmostEqual(fused[0]["start_sec"], 12.0, delta=0.25)

        segs, _ = build_highlight_segments(
            fused,
            duration_sec=duration_sec,
            pre_pad=1.0,
            post_pad=1.1,
            merge_gap=0.5,
        )
        self.assertEqual(len(segs), 1)
        self.assertAlmostEqual(segs[0]["start_sec"], 11.0, delta=0.25)

    def test_player_net_retreat_ends_rally_when_ball_flies_off_camera(self) -> None:
        """When >=2 players walk away from net with ball off-camera, net_retreat_gate halts tail."""
        duration_sec = 16.0
        rally_events = [
            {"index": 1, "start_sec": 2.0, "end_sec": 6.0, "duration_sec": 4.0, "bounces": 1, "shots": 3},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(160)]
        frame_assignments = {}
        # 6.0s .. 9.5s: both players turn away from net toward baselines at ~1.1 m/s
        for i in range(60, 96):
            dt = (i - 60) * 0.1
            frame_assignments[i] = [
                {"id": "Near-1", "side": "near", "speed_ms": 1.1, "court_m": (3.0, min(12.2, 8.2 + dt * 1.1))},
                {"id": "Far-1", "side": "far", "speed_ms": 1.1, "court_m": (2.5, max(1.2, 5.1 - dt * 1.1))},
            ]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
        )
        self.assertIn("net_retreat_gate", info["indicators_used"])
        self.assertEqual(len(fused), 1)
        self.assertLessEqual(fused[0]["end_sec"], 7.0, f"Net retreat should cut walking tail: {fused}")

    def test_serve_validated_filter_drops_midcourt_knockback_and_dead_toss(self) -> None:
        """Non-serve mid-court knock-backs & 1-shot dead bounces are dropped before scoring & cuts."""
        from scoreboard import compute_rally_scoreboard

        raw_rallies = [
            # Real serve-started rally (baseline server present)
            {"index": 1, "start_sec": 10.0, "end_sec": 16.0, "duration_sec": 6.0, "bounces": 2, "shots": 3, "net_crossings": 2},
            # Mid-court dead-ball knock-back (players & ball only in mid-court)
            {"index": 2, "start_sec": 22.0, "end_sec": 24.2, "duration_sec": 2.2, "bounces": 1, "shots": 2, "net_crossings": 1},
            # 1-shot dead bounce/toss (0 net crossings)
            {"index": 3, "start_sec": 29.0, "end_sec": 30.1, "duration_sec": 1.1, "bounces": 1, "shots": 1, "net_crossings": 0},
            # Sustained real rally (kept even if baseline server feet cropped)
            {"index": 4, "start_sec": 36.0, "end_sec": 43.0, "duration_sec": 7.0, "bounces": 2, "shots": 6, "net_crossings": 4},
        ]
        ball_points = []
        for i in range(460):
            t_val = round(i * 0.1, 2)
            if 10.0 <= t_val <= 11.5:
                cm = (2.5, 11.6)
            elif 22.0 <= t_val <= 24.2:
                cm = (3.0, 6.2)
            elif 36.0 <= t_val <= 37.5:
                cm = (3.0, 6.5)
            else:
                cm = None
            ball_points.append(BallPoint(i, t_val, None, None, cm, None))
        frame_assignments = {}
        # Baseline server behind near baseline before R1 (8.0..10.5s)
        for i in range(80, 106):
            frame_assignments[i] = [
                {"id": "Near-1", "side": "near", "speed_ms": 0.3, "court_m": (3.2, 12.1)},
                {"id": "Far-1", "side": "far", "speed_ms": 0.3, "court_m": (2.5, 4.5)},
            ]
        # Mid-court only around R2, R3, and R4
        for i in range(200, 400):
            frame_assignments[i] = [
                {"id": "Near-1", "side": "near", "speed_ms": 0.8, "court_m": (3.0, 7.8)},
                {"id": "Far-1", "side": "far", "speed_ms": 0.8, "court_m": (2.5, 5.6)},
            ]

        kept, stats = filter_serve_validated_rallies(
            rally_events=raw_rallies,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            duration_sec=46.0,
        )
        self.assertEqual(stats["dropped_non_serve"], 2)
        self.assertEqual(len(kept), 2)
        self.assertEqual([r["index"] for r in kept], [1, 2])
        self.assertAlmostEqual(kept[0]["start_sec"], 10.0)
        self.assertAlmostEqual(kept[1]["start_sec"], 36.0)

        sb = compute_rally_scoreboard(
            rally_events=kept,
            ball_points=ball_points,
            bounces=[],
            frame_assignments=frame_assignments,
        )
        self.assertEqual(len(sb.get("rallies", [])), 2)

    def test_serve_validated_filter_keeps_clip_start_and_short_serve_ace(self) -> None:
        """Keep a t=0 mid-point start and a quick 1.2s serve+return when baseline server exists."""
        raw_rallies = [
            {"index": 1, "start_sec": 0.4, "end_sec": 2.4, "duration_sec": 2.0, "bounces": 1, "shots": 2, "net_crossings": 1},
            {"index": 2, "start_sec": 12.0, "end_sec": 13.2, "duration_sec": 1.2, "bounces": 1, "shots": 2, "net_crossings": 1},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(180)]
        frame_assignments = {
            i: [
                {"id": "Far-1", "side": "far", "speed_ms": 0.3, "court_m": (2.2, 1.2)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.3, "court_m": (3.2, 11.8)},
            ]
            for i in range(95, 130)
        }
        kept, stats = filter_serve_validated_rallies(
            rally_events=raw_rallies,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            duration_sec=18.0,
        )
        self.assertEqual(stats["dropped_non_serve"], 0)
        self.assertEqual(len(kept), 2)

    def test_segment_rallies_ignores_teleport_out_bounce_and_splits_2_2s_gap(self) -> None:
        """Teleport spikes (>48 m/s) & OUT bounces don't revive rallies; 2.2s gap splits them."""
        analyzer = BallTrajectoryAnalyzer(processed_fps=10.0)
        pts = []
        # Rally 1: 1.0s .. 3.0s moving cleanly across court (~5 m/s)
        for i in range(0, 100):
            t_val = round(i * 0.1, 2)
            cm = None
            if 10 <= i <= 30:
                cm = (3.0, 2.0 + ((i - 10) % 10) * 0.8)
            elif i == 40:
                # Single teleport jump (>48 m/s neighbor check)
                cm = (0.5, 1.0)
            elif i == 41:
                cm = (5.8, 12.0)
            elif 53 <= i <= 75:
                # Rally 2 starts at 5.3s (2.3s gap after 3.0s)
                cm = (3.0, 11.0 - ((i - 53) % 10) * 0.8)
            pts.append(BallPoint(i, t_val, None, None, cm, None))
        # OUT bounce inside the dead gap (4.2s) must NOT extend/bridge rallies
        bounces = [{"time_sec": 4.2, "in_bounds": False, "side": "far"}]
        events = analyzer._segment_rallies(pts, bounces)
        self.assertEqual(len(events), 2, f"Expected 2 split rallies, got {events}")
        self.assertLessEqual(events[0]["end_sec"], 3.1)
        self.assertGreaterEqual(events[1]["start_sec"], 5.2)

    def test_low_ball_pct_18_with_multiple_rallies_keeps_visual_audio_match_active(self) -> None:
        """With 18% ball recall & >=2 rallies, noisy indoor audio pops must stay visual-gated."""
        duration_sec = 60.0
        rally_events = [
            {"index": 1, "start_sec": 8.0, "end_sec": 13.0, "duration_sec": 5.0, "bounces": 2, "shots": 4, "shot_times": [8.2, 10.0, 11.5, 12.8]},
            {"index": 2, "start_sec": 26.0, "end_sec": 31.0, "duration_sec": 5.0, "bounces": 2, "shots": 4, "shot_times": [26.2, 28.0, 29.5, 30.8]},
            {"index": 3, "start_sec": 44.0, "end_sec": 49.0, "duration_sec": 5.0, "bounces": 2, "shots": 4, "shot_times": [44.2, 46.0, 47.5, 48.8]},
        ]
        ball_points = []
        for i in range(600):
            t_val = round(i * 0.1, 2)
            cm = None
            for s_t, e_t in ((8.0, 13.0), (26.0, 31.0), (44.0, 49.0)):
                if s_t <= t_val <= e_t:
                    phase = (t_val - s_t) % 2.0
                    cm = (3.0, 2.0 + (phase * 4.5 if phase < 1.0 else (2.0 - phase) * 4.5))
                    break
            ball_points.append(BallPoint(i, t_val, None, None, cm, None))
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 1.3, "court_m": (3.0, 10.5)},
                {"id": "Far-1", "side": "far", "speed_ms": 1.3, "court_m": (2.5, 2.5)},
            ]
            for i in range(600)
        }
        # ~0.75 hits/s adjacent-court pops across entire 60s
        audio_hits = sorted(set([round(0.8 + k * 1.35, 2) for k in range(43)] + [8.2, 10.0, 12.8, 26.2, 28.0, 30.8, 44.2, 46.0, 48.8]))

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=audio_hits,
            ball_detected_pct=18.0,
        )
        self.assertIn("visual_audio_match", info["indicators_used"])
        self.assertEqual(len(fused), 3, f"Expected 3 separated rallies, got {fused}")
        segs, _ = build_highlight_segments(fused, duration_sec=duration_sec, pre_pad=1.0, post_pad=1.1, merge_gap=0.5)
        self.assertEqual(len(segs), 3)
        self.assertLessEqual(sum(float(s["duration_sec"]) for s in segs), 30.0)

    def test_centered_court_clears_img_pt_for_rejected_offcourt_balls(self) -> None:
        """On a centered court, off-court ball projections clear img_pt so they cannot create fake rallies."""
        from trajectory_analytics import FrameRecord
        import numpy as np

        centered_kps = np.zeros((12, 2), dtype=np.float32)
        centered_kps[0] = [400.0, 300.0]   # TL
        centered_kps[2] = [880.0, 300.0]   # TR
        centered_kps[9] = [100.0, 680.0]   # BL
        centered_kps[11] = [1180.0, 680.0] # BR

        records = []
        for i in range(60):
            t_val = round(i * 0.1, 2)
            # Moving ball strictly on adjacent left court (canon_x = -350 => ~-5.3m)
            records.append(
                FrameRecord(
                    processed_idx=i,
                    raw_idx=i,
                    time_sec=t_val,
                    keypoints=centered_kps,
                    canvas_kpts=None,
                    players=[],
                    players_canon={},
                    ball_bbox=[20.0 + (i % 10) * 12.0, 350.0, 30.0 + (i % 10) * 12.0, 360.0],
                    ball_canon=(-350.0, 440.0 + (i % 10) * 15.0),
                )
            )
        analyzer = BallTrajectoryAnalyzer(processed_fps=10.0)
        analyzer.analyze(records, detect_bounces=False)
        self.assertEqual(len(analyzer.rally_events), 0, f"Rejected off-court balls leaked: {analyzer.rally_events}")
        self.assertTrue(all(pt.image is None for pt in analyzer.points))

    def test_serve_validated_filter_skips_rule4_when_player_tracking_is_sparse(self) -> None:
        """When avg detected players per observed frame < 1.5, Rule 4 must not drop real rallies."""
        raw_rallies = [
            {"index": 1, "start_sec": 12.0, "end_sec": 15.5, "duration_sec": 3.5, "bounces": 1, "shots": 2, "net_crossings": 1},
            {"index": 2, "start_sec": 28.0, "end_sec": 31.2, "duration_sec": 3.2, "bounces": 1, "shots": 2, "net_crossings": 1},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, (3.0, 6.2), None) for i in range(400)]
        # Only 1 mid-court player detected per observed frame (avg_players_per_obs = 1.0 < 1.5)
        frame_assignments = {
            i: [{"id": "Near-1", "side": "near", "speed_ms": 1.1, "court_m": (3.0, 7.6)}]
            for i in range(100, 340)
        }
        kept, stats = filter_serve_validated_rallies(
            rally_events=raw_rallies,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            duration_sec=40.0,
        )
        self.assertEqual(stats["dropped_non_serve"], 0)
        self.assertEqual(len(kept), 2)

    def test_v3_net_tape_jitter_has_zero_deep_crossings(self) -> None:
        """80ms net-tape jitter around y=6.7m must report zero deep_net_crossings."""
        analyzer = BallTrajectoryAnalyzer(processed_fps=25.0)
        pts = [
            BallPoint(i, round(i * 0.04, 2), None, None, (3.0, 6.2 if (i % 2 == 0) else 7.2), None)
            for i in range(10)
        ]
        ev = [{"index": 1, "start_sec": 0.0, "end_sec": 0.36, "duration_sec": 0.36, "bounces": 0}]
        analyzer._count_rally_shots(pts, ev, [])
        self.assertEqual(ev[0]["deep_net_crossings"], 0)

    def test_v3_no_trailing_player_walking_bloat_on_high_recall(self) -> None:
        """On high-recall video, trailing player jogging after rally end adds zero tail bloat."""
        duration_sec = 20.0
        rally_events = [
            {"index": 1, "start_sec": 4.0, "end_sec": 8.0, "duration_sec": 4.0},
            {"index": 2, "start_sec": 14.0, "end_sec": 18.0, "duration_sec": 4.0},
        ]
        frame_assignments = {
            i: [
                {"id": "Near-1", "side": "near", "speed_ms": 2.0, "court_m": (3.0, 10.0)},
                {"id": "Far-1", "side": "far", "speed_ms": 2.0, "court_m": (2.5, 3.0)},
            ]
            for i in range(40, 140)
        }
        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused), 2)
        self.assertLessEqual(fused[0]["end_sec"], 8.1)

    def test_v3_trims_leading_dead_ball_pickup_before_first_net_crossing(self) -> None:
        """Leading dead-ball pickup >1.8s before first net crossing trims to ~1.2s before crossing."""
        raw_rallies = [
            {
                "index": 1,
                "start_sec": 10.0,
                "end_sec": 19.0,
                "duration_sec": 9.0,
                "bounces": 2,
                "shots": 6,
                "net_crossings": 4,
                "deep_net_crossings": 4,
                "net_crossing_times": [14.0, 15.2, 16.5, 18.0],
            }
        ]
        kept, _ = filter_serve_validated_rallies(raw_rallies, duration_sec=25.0)
        self.assertEqual(len(kept), 1)
        self.assertAlmostEqual(kept[0]["start_sec"], 12.8, delta=0.15)
        self.assertAlmostEqual(kept[0]["end_sec"], 19.0, delta=0.15)

    def test_v3_does_not_chop_live_kitchen_ending_after_last_net_crossing(self) -> None:
        """Trailing live rally action after last net crossing must never be trimmed away."""
        raw_rallies = [
            {
                "index": 1,
                "start_sec": 72.08,
                "end_sec": 79.33,
                "duration_sec": 7.25,
                "bounces": 4,
                "shots": 8,
                "net_crossings": 5,
                "deep_net_crossings": 4,
                "net_crossing_times": [72.4, 73.1, 73.8, 74.3],
            }
        ]
        kept, _ = filter_serve_validated_rallies(raw_rallies, duration_sec=90.0)
        self.assertEqual(len(kept), 1)
        self.assertAlmostEqual(kept[0]["end_sec"], 79.33, delta=0.05)

    def test_v3_kitchen_mask_protects_nvz_dink_ending_without_baseline_walking_bloat(self) -> None:
        """Active NVZ kitchen stance protects <=1.8s tail; baseline jogging adds 0.0s bloat."""
        duration_sec = 20.0
        rally_events = [{"index": 1, "start_sec": 2.0, "end_sec": 4.5, "duration_sec": 2.5}]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(200)]
        # Active NVZ kitchen players from 4.5s to 6.0s
        nvz_fa = {
            i: [
                {"id": "Far-1", "side": "far", "speed_ms": 0.55, "court_m": (2.5, 5.1)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.50, "court_m": (3.2, 8.4)},
            ]
            for i in range(45, 61)
        }
        fused_nvz, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=nvz_fa,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused_nvz), 1)
        self.assertGreaterEqual(fused_nvz[0]["end_sec"], 5.9)
        self.assertLessEqual(fused_nvz[0]["end_sec"], 6.4)

        # Baseline jogging from 4.5s to 8.0s must NOT extend the rally
        base_fa = {
            i: [
                {"id": "Far-1", "side": "far", "speed_ms": 1.8, "court_m": (2.5, 2.2)},
                {"id": "Near-1", "side": "near", "speed_ms": 1.8, "court_m": (3.2, 11.2)},
            ]
            for i in range(45, 81)
        }
        fused_base, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=base_fa,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused_base), 1)
        self.assertLessEqual(fused_base[0]["end_sec"], 4.6)

    def test_pose_posture_keeps_blurry_ball_rally_alive_and_stops_when_upright(self) -> None:
        """Crouched/swinging pose extends blurry-ball rally; upright idle stops cleanly."""
        duration_sec = 32.0
        rally_events = [{"index": 1, "start_sec": 12.0, "end_sec": 18.5, "duration_sec": 6.5}]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(320)]
        pose_timeline = []
        frame_assignments = {}
        # 18.5s .. 23.5s: ball blurred out, players crouched (athletic)
        for k in range(185, 236, 2):
            t_v = round(k * 0.1, 2)
            pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 2, "n_upright": 0, "pose_dead": False})
            frame_assignments[k] = [
                {"id": "Far-1", "side": "far", "speed_ms": 1.1, "court_m": (2.5, 4.8)},
                {"id": "Near-1", "side": "near", "speed_ms": 1.0, "court_m": (3.2, 8.6)},
            ]
        # 24.0s .. 27.5s: point ended, players upright & slow
        for k in range(240, 276, 2):
            t_v = round(k * 0.1, 2)
            pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 0, "n_upright": 2, "pose_dead": True})
            frame_assignments[k] = [
                {"id": "Far-1", "side": "far", "speed_ms": 0.3, "court_m": (2.5, 3.0)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.3, "court_m": (3.2, 10.5)},
            ]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
            pose_timeline=pose_timeline,
        )
        self.assertEqual(len(fused), 1)
        self.assertGreaterEqual(fused[0]["end_sec"], 23.0)
        self.assertLessEqual(fused[0]["end_sec"], 24.5)
        self.assertIn("pose_posture", info["indicators_used"])

    def test_internal_dead_pause_splits_merged_floor_ball_blob(self) -> None:
        """A >=12s merged blob with >=2.2s dead lull (slow upright players, 0 net crossings) splits."""
        duration_sec = 90.0
        rally_events = [{"index": 1, "start_sec": 50.0, "end_sec": 80.0, "duration_sec": 30.0}]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(900)]
        frame_assignments = {}
        pose_timeline = []
        # 50..63.5s active, 64..68s stationary dead lull (upright players, static floor ball), 68.5..80s active
        for i in range(500, 801):
            t_v = round(i * 0.1, 2)
            if 64.0 <= t_v <= 68.0:
                frame_assignments[i] = [
                    {"id": "Far-1", "side": "far", "speed_ms": 0.3, "court_m": (2.5, 3.0)},
                    {"id": "Near-1", "side": "near", "speed_ms": 0.25, "court_m": (3.2, 10.5)},
                ]
                if i % 2 == 0:
                    pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 0, "n_upright": 2, "pose_dead": True})
            else:
                frame_assignments[i] = [
                    {"id": "Far-1", "side": "far", "speed_ms": 1.8, "court_m": (2.5, 4.8)},
                    {"id": "Near-1", "side": "near", "speed_ms": 1.6, "court_m": (3.2, 8.6)},
                ]
                if i % 2 == 0:
                    pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 2, "n_upright": 0, "pose_dead": False})

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
            pose_timeline=pose_timeline,
        )
        self.assertEqual(len(fused), 2, f"Expected merged floor-ball blob to split cleanly: {fused}")
        self.assertLessEqual(fused[0]["end_sec"], 64.5)
        self.assertGreaterEqual(fused[1]["start_sec"], 67.5)

    def test_single_side_serve_prep_ball_bouncing_splits_merged_blob(self) -> None:
        """Ball visibly tracked on near side (67.5..72.0s) splits merged blob even if crouched."""
        duration_sec = 92.0
        rally_events = [{"index": 1, "start_sec": 58.0, "end_sec": 86.0, "duration_sec": 28.0}]
        ball_points = []
        for i in range(920):
            t_v = round(i * 0.1, 2)
            cm = None
            if 58.0 <= t_v <= 66.5 or 72.5 <= t_v <= 86.0:
                # Active net-crossing rallies
                cm = (3.0, 3.0 if (i // 8) % 2 == 0 else 10.5)
            elif 67.5 <= t_v <= 72.0:
                # Serve-prep ball bouncing behind near baseline on ONE side only
                cm = (2.5, 11.5 + 2.0 * abs(math.sin(t_v * 3.0)))
            ball_points.append(BallPoint(i, t_v, None, None, cm, None))
        frame_assignments = {}
        pose_timeline = []
        for i in range(580, 861):
            t_v = round(i * 0.1, 2)
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 1.6, "court_m": (2.5, 4.6)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.6 if 67.5 <= t_v <= 72.0 else 1.5, "court_m": (3.2, 11.8)},
            ]
            if i % 2 == 0:
                # Even with crouched knee (n_athletic=1) during serve prep, ball stays on one side -> split!
                pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 1, "n_upright": 1, "pose_dead": False})

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
            pose_timeline=pose_timeline,
        )
        self.assertEqual(len(fused), 2, f"Expected serve-prep single-side ball bouncing to split blob: {fused}")
        self.assertLessEqual(fused[0]["end_sec"], 68.0)
        self.assertGreaterEqual(fused[1]["start_sec"], 71.5)

    def test_upright_walkoff_and_paddle_tap_does_not_extend_rally_tail(self) -> None:
        """Upright players walking fast (maxP=3.0 m/s) after rally end do NOT extend the tail."""
        duration_sec = 92.0
        rally_events = [
            {"index": 1, "start_sec": 72.0, "end_sec": 86.2, "duration_sec": 14.2},
            {"index": 2, "start_sec": 12.0, "end_sec": 18.0, "duration_sec": 6.0},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(920)]
        frame_assignments = {}
        pose_timeline = []
        # 86.4..90.5s: upright paddle-tap & fast walk-off (maxP=3.0 m/s, pose_dead=True, n_athletic=0)
        for i in range(864, 906):
            t_v = round(i * 0.1, 2)
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 2.4, "court_m": (2.5, 4.0)},
                {"id": "Near-1", "side": "near", "speed_ms": 3.0, "court_m": (3.2, 10.5)},
            ]
            if i % 2 == 0:
                pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 0, "n_upright": 2, "pose_dead": True})

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
            pose_timeline=pose_timeline,
        )
        self.assertEqual(len(fused), 2, f"Expected 2 rallies: {fused}")
        self.assertLessEqual(fused[1]["end_sec"], 86.8, f"Upright walk-off extended rally tail: {fused[1]}")

    def test_ball_blackout_live_rally_recovered_by_pose_motion_and_audio(self) -> None:
        """0 ball frames at 42..46s with athletic pose + burst + 4 audio hits recovers rally; 0..10s upright stays cut."""
        duration_sec = 60.0
        rally_events = [
            {"index": 1, "start_sec": 12.0, "end_sec": 18.0, "duration_sec": 6.0},
            {"index": 2, "start_sec": 28.0, "end_sec": 33.0, "duration_sec": 5.0},
        ]
        ball_points = [BallPoint(i, round(i * 0.1, 2), None, None, None, None) for i in range(600)]
        frame_assignments = {}
        pose_timeline = []
        # 0..10s: dead upright wait
        for i in range(0, 101):
            t_v = round(i * 0.1, 2)
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": 0.3, "court_m": (2.5, 3.0)},
                {"id": "Near-1", "side": "near", "speed_ms": 0.3, "court_m": (3.2, 10.5)},
            ]
            if i % 2 == 0:
                pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 0, "n_upright": 2, "pose_dead": True})
        # 42..46s: true ball blackout live rally (athletic crouch + sprint burst + audio hits)
        for i in range(420, 461):
            t_v = round(i * 0.1, 2)
            spd = 2.8 if 43.0 <= t_v <= 44.5 else 1.6
            frame_assignments[i] = [
                {"id": "Far-1", "side": "far", "speed_ms": spd, "court_m": (2.5, 4.2)},
                {"id": "Near-1", "side": "near", "speed_ms": 1.5, "court_m": (3.2, 9.5)},
            ]
            if i % 2 == 0:
                pose_timeline.append({"time_sec": t_v, "n_players": 2, "n_athletic": 2, "n_upright": 0, "pose_dead": False})
        audio_hits = [42.0, 42.9, 43.9, 44.7]

        fused, info = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=audio_hits,
            ball_detected_pct=55.0,
            pose_timeline=pose_timeline,
        )
        self.assertEqual(len(fused), 3, f"Expected blackout rally at 42..46s recovered: {fused}")
        self.assertTrue(any(41.5 <= r["start_sec"] <= 42.6 and 44.5 <= r["end_sec"] <= 46.8 for r in fused), f"Unexpected recovered rally bounds: {fused}")
        self.assertFalse(any(r["start_sec"] < 10.0 for r in fused), f"Dead wait 0..10s must stay cut: {fused}")
        self.assertIn("pose_posture", info["indicators_used"])

    def test_far_side_overhead_volley_is_not_cut_as_single_side_dead(self) -> None:
        """Far-side overhead volleys projecting y=-2.0..4.2m (span 6.2m) must NOT be cut."""
        duration_sec = 40.0
        rally_events = [
            {"index": 1, "start_sec": 12.0, "end_sec": 18.0, "duration_sec": 6.0},
            {"index": 2, "start_sec": 29.4, "end_sec": 33.2, "duration_sec": 3.8},
        ]
        ball_points = []
        for i in range(400):
            t_v = round(i * 0.1, 2)
            cm = None
            if 29.4 <= t_v <= 29.9:
                cm = (3.0, 10.5 if i % 2 == 0 else 1.5)
            elif 30.0 <= t_v <= 33.2:
                # High far-side overhead volley projecting y=-2.0..4.2m (span 6.2m)
                cm = (3.0, -2.0 + 6.2 * abs(math.sin(t_v * 2.1)))
            ball_points.append(BallPoint(i, t_v, None, None, cm, None))
        frame_assignments = {
            i: [
                {"id": "Far-1", "side": "far", "speed_ms": 3.5, "court_m": (2.5, 4.5)},
                {"id": "Near-1", "side": "near", "speed_ms": 2.8, "court_m": (3.2, 8.5)},
            ]
            for i in range(290, 336)
        }
        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=duration_sec,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            ball_detected_pct=55.0,
        )
        self.assertEqual(len(fused), 2, f"Far-side overhead volley rally must not be dropped: {fused}")
        self.assertGreaterEqual(fused[1]["end_sec"], 32.8)

    def test_static_background_ball_banner_suppressed_in_trajectory_analyzer(self) -> None:
        """Static banner false-positive at (930, 5) over >10s is stripped and rallies split cleanly."""
        from trajectory_analytics import BallTrajectoryAnalyzer, FrameRecord
        import numpy as np

        fps = 24.0
        n_frames = 360  # 15.0s
        records = []
        for i in range(n_frames):
            t_v = i / fps
            if 1.0 <= t_v <= 4.5:
                # Real rally #1 crossing the court
                phase = (t_v - 1.0) % 1.4
                cy = 120.0 + (phase / 0.7) * 640.0 if phase < 0.7 else 760.0 - ((phase - 0.7) / 0.7) * 640.0
                bbox = [520.0, 260.0 + cy * 0.25, 534.0, 274.0 + cy * 0.25]
                canon = (200.0, cy)
            elif 10.5 <= t_v <= 14.0:
                # Real rally #2 crossing the court
                phase = (t_v - 10.5) % 1.4
                cy = 120.0 + (phase / 0.7) * 640.0 if phase < 0.7 else 760.0 - ((phase - 0.7) / 0.7) * 640.0
                bbox = [540.0, 260.0 + cy * 0.25, 554.0, 274.0 + cy * 0.25]
                canon = (210.0, cy)
            else:
                # Dead time: detector snaps to static wall banner logo at (930, 5)
                jx = (i % 3) - 1.0
                bbox = [923.0 + jx, 0.0, 937.0 + jx, 10.0]
                canon = (220.0, 80.0)
            records.append(
                FrameRecord(
                    raw_idx=i,
                    processed_idx=i,
                    time_sec=t_v,
                    keypoints=None,
                    canvas_kpts=None,
                    players=[],
                    players_canon=[],
                    ball_bbox=bbox,
                    ball_canon=canon,
                )
            )

        analyzer = BallTrajectoryAnalyzer(processed_fps=fps)
        res = analyzer.analyze(records, detect_bounces=True)
        # Banner detections around (930, 5) must be completely stripped
        banner_remaining = sum(
            1
            for p in analyzer.points
            if p.image is not None and math.hypot(p.image[0] - 930.0, p.image[1] - 5.0) <= 24.0
        )
        self.assertEqual(banner_remaining, 0, "Static banner false positives must be stripped")
        self.assertEqual(len(res["rallies_events"]), 2, f"Expected 2 cleanly separated rallies: {res['rallies_events']}")
        self.assertLessEqual(res["rallies_events"][0]["end_sec"], 5.0)
        self.assertGreaterEqual(res["rallies_events"][1]["start_sec"], 10.0)

    def test_dead_ball_toss_back_double_bounce_tail_is_trimmed_and_splits_rallies(self) -> None:
        """Double-bounce + audio silence + dead toss-back trims tail and keeps next rally separate."""
        rally_events = [
            {
                "index": 1,
                "start_sec": 49.5,
                "end_sec": 59.7,
                "duration_sec": 10.2,
                "bounces": 5,
                "net_crossings": 5,
                "shots": 7,
            },
            {
                "index": 2,
                "start_sec": 63.4,
                "end_sec": 72.0,
                "duration_sec": 8.6,
                "bounces": 6,
                "net_crossings": 6,
                "shots": 8,
            },
        ]
        bounces = [
            {"time_sec": 55.9, "side": "near", "in_bounds": True},
            {"time_sec": 56.6, "side": "near", "in_bounds": True},
        ]
        audio_hits = [
            49.2, 49.6, 50.0, 51.2, 51.7, 52.0,
            56.3,  # isolated dead-ball pickup tap
            63.1, 64.2, 64.9, 65.6, 66.0, 67.1, 67.8, 69.0, 70.4, 72.0,
        ]
        ball_points = [
            BallPoint(495, 49.5, None, None, (3.2, 2.0), None),
            BallPoint(510, 51.0, None, None, (3.0, 9.5), None),
            BallPoint(520, 52.0, None, None, (3.1, 4.0), None),
            BallPoint(594, 59.4, None, None, (2.1, 13.5), None),
            BallPoint(597, 59.7, None, None, (1.5, 10.6), None),
            BallPoint(634, 63.4, None, None, (3.5, 2.5), None),
            BallPoint(660, 66.0, None, None, (3.0, 9.5), None),
            BallPoint(710, 71.0, None, None, (3.2, 3.5), None),
        ]
        frame_assignments = {}
        for idx in range(480, 730, 2):
            t_s = idx / 10.0
            if 55.0 <= t_s <= 62.5:
                # Players walking back / standing behind baseline during dead pause
                frame_assignments[idx] = [
                    {"id": 1, "side": "near", "court_m": (2.2, 13.8), "speed_ms": 0.4, "time_sec": t_s},
                    {"id": 2, "side": "near", "court_m": (4.0, 14.0), "speed_ms": 0.3, "time_sec": t_s},
                    {"id": 3, "side": "far", "court_m": (2.5, 4.4), "speed_ms": 0.3, "time_sec": t_s},
                ]
            else:
                frame_assignments[idx] = [
                    {"id": 1, "side": "near", "court_m": (2.2, 9.5), "speed_ms": 2.4, "time_sec": t_s},
                    {"id": 2, "side": "near", "court_m": (4.0, 9.8), "speed_ms": 2.0, "time_sec": t_s},
                    {"id": 3, "side": "far", "court_m": (2.5, 3.8), "speed_ms": 2.1, "time_sec": t_s},
                ]

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=80.0,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=audio_hits,
            ball_detected_pct=30.0,
            bounces=bounces,
        )
        self.assertEqual(len(fused), 2, f"Expected 2 cleanly split rallies: {fused}")
        self.assertLessEqual(fused[0]["end_sec"], 54.5)
        self.assertGreaterEqual(fused[1]["start_sec"], 63.0)

        segs, _ = build_highlight_segments(
            fused, duration_sec=80.0, pre_pad=1.0, post_pad=1.3, merge_gap=1.4, source_rallies=rally_events
        )
        self.assertEqual(len(segs), 2, f"Expected 2 separate highlight clips: {segs}")
        self.assertGreaterEqual(segs[1]["start_sec"] - segs[0]["end_sec"], 6.0)

    def test_live_lob_retreat_with_continuous_audio_is_not_trimmed(self) -> None:
        """Deep lob retreat behind baseline with continuous paddle pops must stay intact."""
        rally_events = [
            {
                "index": 1,
                "start_sec": 78.7,
                "end_sec": 93.1,
                "duration_sec": 14.4,
                "bounces": 8,
                "net_crossings": 9,
                "shots": 14,
            }
        ]
        audio_hits = [
            78.7, 79.5, 79.8, 80.9, 81.2, 81.8, 82.3, 82.8, 83.6, 84.2,
            84.7, 85.1, 85.7, 86.6, 87.2, 88.1, 89.1, 89.9, 90.9, 91.9, 92.8,
        ]
        ball_points = [
            BallPoint(790, 79.0, None, None, (3.0, 2.0), None),
            BallPoint(830, 83.0, None, None, (3.2, 10.0), None),
            BallPoint(860, 86.0, None, None, (3.1, 1.5), None),
            BallPoint(900, 90.0, None, None, (3.3, 9.2), None),
            BallPoint(930, 93.0, None, None, (3.0, 3.0), None),
        ]
        frame_assignments = {}
        for idx in range(780, 940, 2):
            t_s = idx / 10.0
            near_y = 14.2 if 84.0 <= t_s <= 88.0 else 10.5
            frame_assignments[idx] = [
                {"id": 1, "side": "near", "court_m": (2.4, near_y), "speed_ms": 2.9, "time_sec": t_s},
                {"id": 2, "side": "near", "court_m": (4.0, near_y), "speed_ms": 2.5, "time_sec": t_s},
                {"id": 3, "side": "far", "court_m": (2.6, 3.5), "speed_ms": 2.4, "time_sec": t_s},
            ]

        fused, _ = fuse_rally_activity(
            rally_events=rally_events,
            duration_sec=98.0,
            ball_points=ball_points,
            frame_assignments=frame_assignments,
            audio_hit_times=audio_hits,
            ball_detected_pct=30.0,
        )
        self.assertEqual(len(fused), 1)
        self.assertGreaterEqual(fused[0]["end_sec"], 92.8)

    def test_player_movement_tracker_rejects_adjacent_court_players_at_1_5m_outside(self) -> None:
        """Adjacent-court players standing 1.5m outside sideline must be rejected."""
        from trajectory_analytics import FrameRecord, MultiPlayerMovementTracker, meters_to_canonical

        adj_canon = meters_to_canonical((-1.5, 4.0))
        in_canon = meters_to_canonical((2.8, 4.0))
        recs = [
            FrameRecord(
                raw_idx=i,
                processed_idx=i,
                time_sec=i / 15.0,
                keypoints=None,
                canvas_kpts=None,
                players=[[10, 10, 40, 90], [200, 10, 240, 90]],
                players_canon=[adj_canon, in_canon],
                ball_bbox=None,
                ball_canon=None,
            )
            for i in range(5)
        ]
        tracker = MultiPlayerMovementTracker(processed_fps=15.0)
        tracker.track(recs)
        for plist in tracker.frame_assignments.values():
            self.assertEqual(len(plist), 1, f"Adjacent-court player at xm=-1.5m must be filtered: {plist}")
            self.assertGreaterEqual(plist[0]["court_m"][0], -1.15)


if __name__ == "__main__":
    unittest.main(verbosity=2)
