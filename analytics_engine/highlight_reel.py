"""Auto-clip match highlight reel segmentation and FFmpeg rendering."""

from __future__ import annotations

import os
import subprocess
import tempfile
from typing import Any, Dict, List, Optional, Sequence, Tuple


def build_highlight_segments(
    rally_events: Sequence[Dict[str, Any]],
    duration_sec: float,
    pre_pad: float = 0.8,
    post_pad: float = 1.0,
    merge_gap: float = 1.2,
) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, float]]]:
    """Pad, merge, and map rally events into contiguous highlight reel segments.

    Returns (segments, rally_reel_map) where rally_reel_map maps stringified
    rally indices (e.g. "1") to {"reel_start_sec": ..., "reel_end_sec": ...}.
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
    rally_reel_map: Dict[str, Dict[str, float]] = {}
    reel_cursor = 0.0

    for seg_idx, seg in enumerate(merged, start=1):
        s = float(seg["start"])
        e = float(seg["end"])
        seg_dur = max(0.0, e - s)
        if seg_dur < 0.05:
            continue
        reel_start = reel_cursor
        reel_end = reel_cursor + seg_dur
        reel_cursor = reel_end

        rally_indices: List[int] = []
        for r_idx, r_start, r_end in seg["rallies"]:
            rally_indices.append(r_idx)
            r_reel_start = max(reel_start, min(reel_end, reel_start + (r_start - s)))
            r_reel_end = max(r_reel_start, min(reel_end, reel_start + (r_end - s)))
            rally_reel_map[str(r_idx)] = {
                "reel_start_sec": round(r_reel_start, 2),
                "reel_end_sec": round(r_reel_end, 2),
            }

        segments.append(
            {
                "index": seg_idx,
                "start_sec": round(s, 2),
                "end_sec": round(e, 2),
                "duration_sec": round(seg_dur, 2),
                "reel_start_sec": round(reel_start, 2),
                "reel_end_sec": round(reel_end, 2),
                "rally_indices": rally_indices,
            }
        )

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
    """Build an FFmpeg filter_complex_script concatenating trimmed video (and audio) clips."""
    lines: List[str] = []
    concat_inputs: List[str] = []

    for i, seg in enumerate(segments):
        s = float(seg["_raw_start"])
        e = float(seg["_raw_end"])
        lines.append(f"[0:v]trim=start={s:.3f}:end={e:.3f},setpts=PTS-STARTPTS[v{i}];")
        concat_inputs.append(f"[v{i}]")
        if use_audio:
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
) -> Dict[str, Any]:
    """Render Highlights.mp4 via FFmpeg filter_complex_script and return highlight metadata."""
    filename = os.path.basename(output_path) or "Highlights.mp4"
    orig_dur = round(max(0.0, float(duration_sec or 0.0)), 2)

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

    final_map = dict(rally_reel_map) if rally_reel_map else computed_map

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
        "segments": public_segments,
        "rally_reel_map": final_map,
    }
