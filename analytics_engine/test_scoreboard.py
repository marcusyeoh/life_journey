"""Unit tests for Rally-15 team scoreboard (next-server, serve-to-win freeze, match-point-14 logic)."""

import os
import sys
import unittest

ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

from scoreboard import compute_rally_scoreboard, detect_rally_ending_winner, detect_rally_server_side  # noqa: E402
from trajectory_analytics import BallPoint  # noqa: E402


def _make_serve_points(
    start_sec: float, end_sec: float, server_side: str, start_idx: int = 0
) -> list:
    """Build synthetic ball points showing a clear serve crossing the net from server_side."""
    pts = []
    n = max(4, int(round((end_sec - start_sec) * 10)))
    y_start = 12.2 if server_side == "near" else 1.2
    y_end = 3.2 if server_side == "near" else 10.2
    for i in range(n + 1):
        frac = i / max(n, 1)
        t_val = round(start_sec + frac * (end_sec - start_sec), 2)
        ym = y_start + frac * (y_end - y_start)
        pts.append(BallPoint(start_idx + i, t_val, None, None, (3.0, ym), None))
    return pts


class RallyScoreboardTests(unittest.TestCase):
    def test_next_server_determines_previous_rally_winner(self) -> None:
        """5 rallies with servers [near, far, near, near, far] -> winners [far, near, near, far]."""
        servers = ["near", "far", "near", "near", "far"]
        rallies = []
        all_pts = []
        idx = 0
        for r_i, srv in enumerate(servers):
            s = r_i * 10.0 + 2.0
            e = s + 4.0
            rallies.append({"index": r_i + 1, "start_sec": s, "end_sec": e, "duration_sec": 4.0})
            pts = _make_serve_points(s, s + 2.0, srv, start_idx=idx)
            all_pts.extend(pts)
            idx += len(pts)

        sb = compute_rally_scoreboard(
            rally_events=rallies,
            ball_points=all_pts,
            target_points=15,
            serve_to_win=True,
        )
        self.assertEqual(len(sb["rallies"]), 5)
        self.assertEqual(sb["rallies"][0]["server_side"], "near")
        self.assertEqual(sb["rallies"][0]["winner_team"], "far_team")
        self.assertEqual(sb["rallies"][0]["reason"], "next_server")
        self.assertEqual(sb["rallies"][1]["winner_team"], "near_team")
        self.assertEqual(sb["rallies"][2]["winner_team"], "near_team")
        self.assertEqual(sb["rallies"][3]["winner_team"], "far_team")
        self.assertEqual(sb["rallies"][3]["score_after"], {"near_team": 2, "far_team": 2})

    def test_rally_15_serve_to_win_freeze_and_match_point_14_logic(self) -> None:
        """Near at 13 wins -> 14; wins receiving at 14 -> freezes at 14; serves final -> 15 via logic."""
        # Rally 1: far serves, near serves R2 -> near wins R1 (13 -> 14)
        # Rally 2: far serves (wait: we want near receiving at 14! So start near=14? Or R1 near serves & wins -> 14, then test freeze!)
        # Build cleanly: start near=13, far=10.
        # R1: far serves -> next server (R2) is near -> near scores 13 -> 14? Wait: receiving team at 13 CAN score to 14!
        # R2: far serves -> next server (R3) is near -> near is AT 14 and RECEIVING -> freezes at 14, gains serve!
        # R3 (final): near serves -> ambiguous ending cue, game ends right after -> match_point_14_logic -> near wins 15!
        rallies = [
            {"index": 1, "start_sec": 2.0, "end_sec": 6.0, "duration_sec": 4.0},
            {"index": 2, "start_sec": 12.0, "end_sec": 16.0, "duration_sec": 4.0},
            {"index": 3, "start_sec": 22.0, "end_sec": 26.0, "duration_sec": 4.0},
        ]
        all_pts = []
        all_pts.extend(_make_serve_points(2.0, 4.0, "far", start_idx=0))
        all_pts.extend(_make_serve_points(12.0, 14.0, "far", start_idx=100))
        all_pts.extend(_make_serve_points(22.0, 24.0, "near", start_idx=200))

        # Test R1 winner = near (next server R2 is far? Make R2=near so R1->14, wait: we want R2 server=far so R2 freezes)
        # Let's make R1 server=near, R2 server=far (so far wins R1 -> 11), R3 server=near (near wins R2 while receiving? R2 server is far -> near wins R2? At 13 receiving -> 14, wait: start near=14, far=10!)
        sb_freeze = compute_rally_scoreboard(
            rally_events=rallies,
            ball_points=all_pts,
            target_points=15,
            serve_to_win=True,
            start_near=14,
            start_far=10,
        )
        # R1: near serves, R2 far serves -> far wins R1 (10 -> 11)
        self.assertEqual(sb_freeze["rallies"][0]["winner_team"], "far_team")
        self.assertEqual(sb_freeze["rallies"][0]["score_after"], {"near_team": 14, "far_team": 11})
        # R2: far serves, R3 near serves -> near wins R2 WHILE RECEIVING AT 14 -> freezes at 14!
        self.assertEqual(sb_freeze["rallies"][1]["winner_team"], "near_team")
        self.assertFalse(sb_freeze["rallies"][1]["point_awarded"])
        self.assertEqual(sb_freeze["rallies"][1]["score_after"], {"near_team": 14, "far_team": 11})
        # R3: final rally, near serves at 14 (ambiguous ending) -> match_point_14_logic -> near wins 15!
        self.assertEqual(sb_freeze["rallies"][2]["winner_team"], "near_team")
        self.assertEqual(sb_freeze["rallies"][2]["reason"], "match_point_14_logic")
        self.assertTrue(sb_freeze["rallies"][2]["point_awarded"])
        self.assertEqual(sb_freeze["final_score"], {"near_team": 15, "far_team": 11})
        self.assertEqual(sb_freeze["match_winner"], "near_team")

    def test_pure_rally_15_allows_winning_on_receive(self) -> None:
        rallies = [
            {"index": 1, "start_sec": 2.0, "end_sec": 6.0, "duration_sec": 4.0},
            {"index": 2, "start_sec": 12.0, "end_sec": 16.0, "duration_sec": 4.0},
        ]
        all_pts = []
        all_pts.extend(_make_serve_points(2.0, 4.0, "far", start_idx=0))
        all_pts.extend(_make_serve_points(12.0, 14.0, "near", start_idx=100))

        sb = compute_rally_scoreboard(
            rally_events=rallies,
            ball_points=all_pts,
            target_points=15,
            serve_to_win=False,
            start_near=14,
            start_far=10,
        )
        self.assertTrue(sb["rallies"][0]["point_awarded"])
        self.assertEqual(sb["rallies"][0]["score_after"], {"near_team": 15, "far_team": 10})

    def test_cv_ending_cue_fallback_on_last_rally(self) -> None:
        rally = {"index": 1, "start_sec": 2.0, "end_sec": 6.0, "duration_sec": 4.0}

        # OUT bounce on far side -> far team wins
        w_out, r_out, _ = detect_rally_ending_winner(
            rally, [], bounces=[{"time_sec": 5.8, "in_bounds": False, "side": "far"}]
        )
        self.assertEqual(w_out, "far")
        self.assertEqual(r_out, "out_bounce")

        # Double bounce on near side -> far team wins
        w_dbl, r_dbl, _ = detect_rally_ending_winner(
            rally,
            [],
            bounces=[
                {"time_sec": 4.9, "in_bounds": True, "side": "near"},
                {"time_sec": 5.6, "in_bounds": True, "side": "near"},
            ],
            audio_hit_times=[],
        )
        self.assertEqual(w_dbl, "far")
        self.assertEqual(r_dbl, "double_bounce")

        sb = compute_rally_scoreboard(
            rally_events=[rally],
            ball_points=[],
            bounces=[{"time_sec": 5.8, "in_bounds": False, "side": "far"}],
            start_near=5,
            start_far=5,
        )
        self.assertEqual(sb["final_score"], {"near_team": 5, "far_team": 6})
        self.assertEqual(sb["rallies"][0]["reason"], "out_bounce")

    def test_side_switch_at_8(self) -> None:
        rallies = [
            {"index": 1, "start_sec": 2.0, "end_sec": 6.0, "duration_sec": 4.0},
            {"index": 2, "start_sec": 12.0, "end_sec": 16.0, "duration_sec": 4.0},
            {"index": 3, "start_sec": 22.0, "end_sec": 26.0, "duration_sec": 4.0},
        ]
        all_pts = []
        all_pts.extend(_make_serve_points(2.0, 4.0, "near", start_idx=0))
        all_pts.extend(_make_serve_points(12.0, 14.0, "near", start_idx=100))
        # After near reaches 8 on R1, teams swap -> far side is now near_team!
        all_pts.extend(_make_serve_points(22.0, 24.0, "far", start_idx=200))

        sb = compute_rally_scoreboard(
            rally_events=rallies,
            ball_points=all_pts,
            target_points=15,
            serve_to_win=True,
            start_near=7,
            start_far=5,
            side_switch_at=8,
        )
        self.assertTrue(sb["rallies"][0]["swapped"])
        self.assertEqual(sb["rallies"][0]["score_after"], {"near_team": 8, "far_team": 5})
        # On R2 (swapped=True), next server (R3) is physically 'far' -> which is near_team!
        self.assertEqual(sb["rallies"][1]["winner_team"], "near_team")
        self.assertEqual(sb["rallies"][1]["score_after"], {"near_team": 9, "far_team": 5})

    def test_server_detection_uses_baseline_stance_fallback(self) -> None:
        rally = {"index": 1, "start_sec": 5.0, "end_sec": 9.0, "duration_sec": 4.0}
        fa = {
            70: [
                {"id": "Near-1", "side": "near", "court_m": (3.0, 12.6)},
                {"id": "Far-1", "side": "far", "court_m": (2.5, 5.2)},
            ]
        }
        pts = [BallPoint(70, 4.8, None, None, (3.0, 10.5), None)]
        srv, conf = detect_rally_server_side(rally, pts, fa)
        self.assertEqual(srv, "near")
        self.assertIn(conf, ("medium", "high"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
