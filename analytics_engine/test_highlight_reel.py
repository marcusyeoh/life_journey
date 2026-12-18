"""Tests for dead-ball rally segmentation and Match Highlight Reel generation."""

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
                # Active rally 1: crossing court at ~8 m/s
                phase = (t - 0.2) * 2.5
                xm = 3.0 + 1.5 * math.sin(phase)
                ym = 2.0 + 8.0 * abs(math.sin(phase * 0.7))
            elif 3.0 < t < 8.0:
                # Static dead ball inside court bounds with tiny detector jitter
                jitter = 0.02 if (i % 2 == 0) else -0.02
                xm = 3.0 + jitter
                ym = 5.0 - jitter
            elif 8.0 <= t <= 11.4:
                # Active rally 2: crossing court at ~8 m/s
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

        # 1) Long clip (12s): stray 0.8s toss (0 bounces) + 1.0s occluded rally bridged
        pts_long = []
        for i in range(int(12.0 * fps)):
            t = i * dt
            if 0.5 <= t <= 1.3:
                # Tiny stray toss (0.8s, 0 bounces) -> should be dropped
                xm, ym = 3.0 + (t - 0.5) * 4.0, 2.0 + (t - 0.5) * 3.0
                pts_long.append(BallPoint(i, t, (400.0, 300.0), None, (xm, ym), None))
            elif 4.5 <= t <= 6.2 or 7.3 <= t <= 9.5:
                # Active rally with 1.1s occlusion [6.2, 7.3] (< 1.6s) -> bridged into 1 rally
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

        # 2) Short synthetic clip (4.0s < 6s) with 1.0s rally and 0 bounces -> kept by fallback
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
        """Verify padding, merging, cumulative reel map, and build_summary integration."""
        rallies = [
            {"index": 1, "start_sec": 2.0, "end_sec": 4.0, "duration_sec": 2.0},
            {"index": 2, "start_sec": 5.5, "end_sec": 7.5, "duration_sec": 2.0},
            {"index": 3, "start_sec": 15.0, "end_sec": 18.0, "duration_sec": 3.0},
        ]
        # Padded: [1.2, 5.0], [4.7, 8.5] (overlap -> merged [1.2, 8.5]), [14.2, 19.0]
        segs, rmap = build_highlight_segments(rallies, duration_sec=20.0)
        self.assertEqual(len(segs), 2)
        self.assertEqual(segs[0]["rally_indices"], [1, 2])
        self.assertEqual(segs[0]["start_sec"], 1.2)
        self.assertEqual(segs[0]["end_sec"], 8.5)
        self.assertEqual(segs[0]["reel_start_sec"], 0.0)
        self.assertEqual(segs[0]["reel_end_sec"], 7.3)
        self.assertEqual(segs[1]["reel_start_sec"], 7.3)
        self.assertEqual(segs[1]["reel_end_sec"], 12.1)
        self.assertAlmostEqual(rmap["1"]["reel_start_sec"], 0.8, places=2)
        self.assertAlmostEqual(rmap["2"]["reel_start_sec"], 4.3, places=2)
        self.assertAlmostEqual(rmap["3"]["reel_start_sec"], 8.1, places=2)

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

            # Empty segments must return generated=False cleanly without raising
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
