"""Rally-scoring team scoreboard using next-rally server, match-point-14 logic, and CV ending cues."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple


NET_Y_M = 6.7056
FAR_BASELINE_Y_M = 0.0
NEAR_BASELINE_Y_M = 13.4112


def _opposite_side(side: Optional[str]) -> Optional[str]:
    if side == "near":
        return "far"
    if side == "far":
        return "near"
    return None


def _side_to_team(side: Optional[str], swapped: bool) -> Optional[str]:
    if side == "near":
        return "far_team" if swapped else "near_team"
    if side == "far":
        return "near_team" if swapped else "far_team"
    return None


def _team_to_side(team: Optional[str], swapped: bool) -> Optional[str]:
    if team == "near_team":
        return "far" if swapped else "near"
    if team == "far_team":
        return "near" if swapped else "far"
    return None


def _collect_frame_times(
    ball_points: Optional[Sequence[Any]],
    frame_assignments: Optional[Dict[int, List[Dict[str, Any]]]],
    fallback_duration: float = 0.0,
) -> Dict[int, float]:
    frame_to_time: Dict[int, float] = {}
    if ball_points:
        for pt in ball_points:
            f_idx = getattr(pt, "frame_idx", None)
            t_sec = getattr(pt, "time_sec", None)
            if f_idx is not None and t_sec is not None:
                frame_to_time[int(f_idx)] = float(t_sec)
    if not frame_to_time and frame_assignments:
        max_fidx = max((int(k) for k in frame_assignments.keys()), default=0)
        est_fps = 15.0
        if fallback_duration > 0.0 and max_fidx > 0 and (max_fidx / 15.0) > fallback_duration + 0.5:
            est_fps = max(1.0, max_fidx / fallback_duration)
        for f_idx, plist in frame_assignments.items():
            if plist and isinstance(plist[0], dict) and "time_sec" in plist[0]:
                frame_to_time[int(f_idx)] = float(plist[0]["time_sec"])
            else:
                frame_to_time[int(f_idx)] = float(f_idx) / est_fps
    return frame_to_time


def _valid_ball_coords(
    ball_points: Optional[Sequence[Any]], t0: float, t1: float
) -> List[Tuple[float, float, float]]:
    if not ball_points:
        return []
    pts: List[Tuple[float, float, float]] = []
    for pt in ball_points:
        cm = getattr(pt, "court_m", None)
        t_sec = getattr(pt, "time_sec", None)
        if cm is None or t_sec is None:
            continue
        t_val = float(t_sec)
        if not (t0 <= t_val <= t1):
            continue
        xm, ym = float(cm[0]), float(cm[1])
        if math.isfinite(xm) and math.isfinite(ym):
            pts.append((t_val, xm, ym))
    pts.sort(key=lambda item: item[0])
    return pts


def detect_rally_server_side(
    rally: Dict[str, Any],
    ball_points: Optional[Sequence[Any]],
    frame_assignments: Optional[Dict[int, List[Dict[str, Any]]]] = None,
    _frame_to_time: Optional[Dict[int, float]] = None,
) -> Tuple[Optional[str], str]:
    """Detect which side ('near' or 'far') served the rally."""
    start_sec = float(rally.get("start_sec", 0.0))
    end_sec = float(rally.get("end_sec", start_sec))
    win_end = min(end_sec + 0.4, start_sec + 3.0)

    votes = {"near": 0.0, "far": 0.0}
    pts = _valid_ball_coords(ball_points, start_sec - 0.5, win_end)

    # 1) First net crossing direction (+3.0)
    prev_side_zone: Optional[str] = None
    for _, _, ym in pts:
        if ym < NET_Y_M - 0.35:
            zone = "far"
        elif ym > NET_Y_M + 0.35:
            zone = "near"
        else:
            zone = None
        if zone is not None:
            if prev_side_zone is not None and zone != prev_side_zone:
                votes[prev_side_zone] += 3.0
                break
            prev_side_zone = zone

    # 2) Initial ball position & travel direction (+2.0 or deep start +1.2)
    early_pts = [p for p in pts if p[0] <= min(end_sec + 0.2, start_sec + 1.5)]
    if len(early_pts) >= 2:
        y0 = early_pts[0][2]
        dy = early_pts[-1][2] - y0
        if y0 < NET_Y_M - 0.8 and dy > 0.3:
            votes["far"] += 2.0
        elif y0 > NET_Y_M + 0.8 and dy < -0.3:
            votes["near"] += 2.0
        elif y0 < 3.5:
            votes["far"] += 1.2
        elif y0 > 9.9:
            votes["near"] += 1.2
    elif len(early_pts) == 1:
        y0 = early_pts[0][2]
        if y0 < 3.5:
            votes["far"] += 1.2
        elif y0 > 9.9:
            votes["near"] += 1.2

    # 3) Baseline player stance shortly before/at rally start (+0.8)
    if frame_assignments:
        ft_map = (
            _frame_to_time
            if _frame_to_time is not None
            else _collect_frame_times(ball_points, frame_assignments, max(end_sec, 1.0))
        )
        far_deep = False
        near_deep = False
        for f_idx, plist in frame_assignments.items():
            t_sec = ft_map.get(int(f_idx))
            if t_sec is None or not ((start_sec - 1.2) <= t_sec <= (start_sec + 0.3)):
                continue
            for p in plist or []:
                if not isinstance(p, dict):
                    continue
                cm = p.get("court_m")
                if not cm or len(cm) < 2:
                    continue
                py = float(cm[1])
                if not math.isfinite(py):
                    continue
                if py <= 1.8:
                    far_deep = True
                elif py >= 11.6:
                    near_deep = True
        if far_deep and not near_deep:
            votes["far"] += 0.8
        elif near_deep and not far_deep:
            votes["near"] += 0.8

    near_v = votes["near"]
    far_v = votes["far"]
    if near_v > far_v and near_v >= 1.2 and (near_v - far_v) >= 0.8:
        return "near", ("high" if near_v >= 3.0 else "medium")
    if far_v > near_v and far_v >= 1.2 and (far_v - near_v) >= 0.8:
        return "far", ("high" if far_v >= 3.0 else "medium")
    return None, "low"


def detect_rally_ending_winner(
    rally: Dict[str, Any],
    ball_points: Optional[Sequence[Any]],
    bounces: Optional[Sequence[Dict[str, Any]]] = None,
    audio_hit_times: Optional[Sequence[float]] = None,
) -> Tuple[Optional[str], str, str]:
    """Estimate rally winner side from CV ending cues (OUT bounce, double bounce, net fault, winner)."""
    start_sec = float(rally.get("start_sec", 0.0))
    end_sec = float(rally.get("end_sec", start_sec))
    win_start = max(start_sec - 0.1, end_sec - 2.5)
    win_end = end_sec + 1.2

    hits = sorted(float(t) for t in (audio_hit_times or []) if math.isfinite(float(t)))
    window_bounces = sorted(
        (
            b for b in (bounces or [])
            if isinstance(b, dict)
            and "time_sec" in b
            and win_start <= float(b["time_sec"]) <= win_end
        ),
        key=lambda b: float(b["time_sec"]),
    )

    # 1) OUT bounce on side S -> opposite team hit it out, so side S wins
    out_bounces = [b for b in window_bounces if b.get("in_bounds", True) is False]
    if out_bounces:
        last_out = out_bounces[-1]
        side = last_out.get("side")
        if side in ("near", "far"):
            return side, "out_bounce", "medium"

    # 2) Double bounce on same side S within 2.2s without a paddle pop in between -> opposite wins
    in_bounces = [b for b in window_bounces if b.get("in_bounds", True) is not False]
    for b1, b2 in zip(in_bounces[:-1], in_bounces[1:]):
        s1 = b1.get("side")
        s2 = b2.get("side")
        t1 = float(b1["time_sec"])
        t2 = float(b2["time_sec"])
        if s1 in ("near", "far") and s1 == s2 and (t2 - t1) <= 2.2:
            pop_between = any((t1 + 0.05) < h < (t2 - 0.05) for h in hits)
            if not pop_between:
                return _opposite_side(s1), "double_bounce", "medium"

    pts = _valid_ball_coords(ball_points, win_start, win_end)

    # 3) Net fault: ball approaches net on side S and dies within 1.8m of net without crossing
    if len(pts) >= 2:
        last_y = pts[-1][2]
        prev_y = pts[-2][2]
        if abs(last_y - NET_Y_M) <= 1.8:
            side_last = "far" if last_y < NET_Y_M else "near"
            moving_toward_net = (
                (side_last == "far" and prev_y < last_y)
                or (side_last == "near" and prev_y > last_y)
            )
            if moving_toward_net:
                return _opposite_side(side_last), "net_fault", "low"

    # 4) Unreturned IN bounce on side S after crossing net into S -> opposite side (hitter) wins
    if in_bounces:
        last_in = in_bounces[-1]
        side = last_in.get("side")
        t_in = float(last_in["time_sec"])
        if side in ("near", "far"):
            crossed_after = any(
                (t_pt > t_in + 0.05)
                and (
                    (side == "near" and y_pt < NET_Y_M - 0.35)
                    or (side == "far" and y_pt > NET_Y_M + 0.35)
                )
                for t_pt, _, y_pt in pts
            )
            if not crossed_after:
                return _opposite_side(side), "winner_shot", "low"

    return None, "unknown", "low"


def compute_rally_scoreboard(
    rally_events: Optional[Sequence[Dict[str, Any]]],
    ball_points: Optional[Sequence[Any]] = None,
    bounces: Optional[Sequence[Dict[str, Any]]] = None,
    frame_assignments: Optional[Dict[int, List[Dict[str, Any]]]] = None,
    audio_hit_times: Optional[Sequence[float]] = None,
    target_points: int = 15,
    serve_to_win: bool = True,
    start_near: int = 0,
    start_far: int = 0,
    side_switch_at: Optional[int] = None,
) -> Dict[str, Any]:
    """Build Rally-15 team scoreboard using next-server winner inference + match-point-14 logic."""
    target = max(1, int(target_points))
    mp = target - 1
    events = list(rally_events or [])
    ft_map = _collect_frame_times(
        ball_points,
        frame_assignments,
        max((float(ev.get("end_sec", 0.0)) for ev in events), default=0.0),
    )

    precomputed: List[Dict[str, Any]] = []
    for pos, ev in enumerate(events):
        srv_side, srv_conf = detect_rally_server_side(
            ev, ball_points, frame_assignments, _frame_to_time=ft_map
        )
        end_win_side, end_reason, end_conf = detect_rally_ending_winner(
            ev, ball_points, bounces=bounces, audio_hit_times=audio_hit_times
        )
        precomputed.append(
            {
                "index": int(ev.get("index", pos + 1)),
                "start_sec": round(float(ev.get("start_sec", 0.0)), 2),
                "end_sec": round(float(ev.get("end_sec", ev.get("start_sec", 0.0))), 2),
                "server_side": srv_side,
                "server_conf": srv_conf,
                "ending_winner_side": end_win_side,
                "ending_reason": end_reason,
                "ending_conf": end_conf,
            }
        )

    scores = {"near_team": max(0, int(start_near)), "far_team": max(0, int(start_far))}
    swapped = False
    if side_switch_at is not None and max(scores["near_team"], scores["far_team"]) >= int(side_switch_at):
        swapped = True

    rallies_out: List[Dict[str, Any]] = []
    n_rallies = len(precomputed)
    for i, item in enumerate(precomputed):
        srv_side = item["server_side"]
        srv_team = _side_to_team(srv_side, swapped)
        end_win_side = item["ending_winner_side"]
        end_reason = item["ending_reason"]
        end_conf = item["ending_conf"]

        winner_team: Optional[str] = None
        winner_side: Optional[str] = None
        reason = "unknown"
        confidence = "low"

        next_srv_side = precomputed[i + 1]["server_side"] if (i + 1 < n_rallies) else None

        if i + 1 < n_rallies and next_srv_side in ("near", "far"):
            # Account for potential side switch right after rally i (when a team sits at switch - 1)
            eff_swapped_next = swapped
            if side_switch_at is not None and not swapped:
                switch_val = int(side_switch_at)
                candidate_team_no_swap = _side_to_team(next_srv_side, False)
                if candidate_team_no_swap and scores[candidate_team_no_swap] == switch_val - 1:
                    eff_swapped_next = swapped
            winner_team = _side_to_team(next_srv_side, eff_swapped_next)
            winner_side = _team_to_side(winner_team, swapped)
            reason = "next_server"
            confidence = "high"
        elif i == n_rallies - 1:
            # Last rally Match-Point-14 logic: if the game ended immediately after, the 14 team won!
            near_at_mp = scores["near_team"] == mp
            far_at_mp = scores["far_team"] == mp
            if serve_to_win and srv_team is not None and scores[srv_team] == mp:
                winner_team = srv_team
                winner_side = _team_to_side(winner_team, swapped)
                reason = "match_point_14_logic"
                confidence = "high"
            elif near_at_mp ^ far_at_mp:
                winner_team = "near_team" if near_at_mp else "far_team"
                winner_side = _team_to_side(winner_team, swapped)
                reason = "match_point_14_logic"
                confidence = "high"
            elif end_win_side in ("near", "far"):
                winner_side = end_win_side
                winner_team = _side_to_team(end_win_side, swapped)
                reason = end_reason
                confidence = end_conf
        elif end_win_side in ("near", "far"):
            winner_side = end_win_side
            winner_team = _side_to_team(end_win_side, swapped)
            reason = end_reason
            confidence = end_conf

        point_awarded = False
        if winner_team in ("near_team", "far_team"):
            if (
                serve_to_win
                and scores[winner_team] == mp
                and srv_team is not None
                and winner_team != srv_team
            ):
                point_awarded = False
            else:
                scores[winner_team] += 1
                point_awarded = True

        if (
            side_switch_at is not None
            and not swapped
            and max(scores["near_team"], scores["far_team"]) >= int(side_switch_at)
        ):
            swapped = True

        rallies_out.append(
            {
                "index": item["index"],
                "start_sec": item["start_sec"],
                "end_sec": item["end_sec"],
                "server_side": srv_side,
                "server_team": srv_team,
                "winner_side": winner_side,
                "winner_team": winner_team,
                "ending_winner_side": end_win_side,
                "ending_reason": end_reason,
                "reason": reason,
                "confidence": confidence,
                "point_awarded": point_awarded,
                "score_after": {
                    "near_team": scores["near_team"],
                    "far_team": scores["far_team"],
                },
                "swapped": swapped,
            }
        )

    match_winner: Optional[str] = None
    if scores["near_team"] >= target and scores["near_team"] > scores["far_team"]:
        match_winner = "near_team"
    elif scores["far_team"] >= target and scores["far_team"] > scores["near_team"]:
        match_winner = "far_team"

    return {
        "mode": "rally_15_serve_to_win" if (target == 15 and serve_to_win) else f"rally_{target}",
        "target_points": target,
        "serve_to_win": bool(serve_to_win),
        "start_score": {
            "near_team": max(0, int(start_near)),
            "far_team": max(0, int(start_far)),
        },
        "side_switch_at": int(side_switch_at) if side_switch_at is not None else None,
        "final_score": {
            "near_team": scores["near_team"],
            "far_team": scores["far_team"],
        },
        "match_winner": match_winner,
        "rallies": rallies_out,
    }
