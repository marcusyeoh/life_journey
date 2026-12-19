"""ONNX Runtime detectors for pickleball ball, player, and court keypoint tracking."""

from __future__ import annotations

import os
import sys
from typing import Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
import onnxruntime as ort

_LOGGED_PROVIDER = False


def select_ort_providers() -> List[str]:
    """Select ONNX Runtime execution providers based on ANALYTICS_ORT_DEVICE and availability."""
    pref = str(os.environ.get("ANALYTICS_ORT_DEVICE", "auto")).strip().lower()
    if pref == "cpu":
        return ["CPUExecutionProvider"]
    available = ort.get_available_providers()
    if pref in ("auto", "cuda", "") and "CUDAExecutionProvider" in available:
        return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    return ["CPUExecutionProvider"]


def _build_session_options(cpu_only: bool) -> ort.SessionOptions:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = int(os.environ.get("OMP_NUM_THREADS", "1"))
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    if cpu_only and os.environ.get("ORT_DISABLE_CPU_MEM_ARENA", "1") != "0":
        opts.enable_cpu_mem_arena = False
        opts.enable_mem_pattern = False
    return opts


def create_ort_session(model_path: str) -> ort.InferenceSession:
    """Create a CUDA-accelerated (when available) or CPU-optimized ONNX Runtime session."""
    global _LOGGED_PROVIDER
    if not os.path.isfile(model_path):
        raise FileNotFoundError(f"ONNX model not found: {model_path}")

    providers = select_ort_providers()
    use_cuda = providers[0] == "CUDAExecutionProvider"
    opts = _build_session_options(cpu_only=not use_cuda)

    if use_cuda:
        try:
            session = ort.InferenceSession(model_path, sess_options=opts, providers=providers)
        except Exception as err:
            print(
                f"[onnx_detectors] CUDAExecutionProvider init failed ({err}); falling back to CPUExecutionProvider.",
                file=sys.stderr,
                flush=True,
            )
            cpu_opts = _build_session_options(cpu_only=True)
            session = ort.InferenceSession(
                model_path, sess_options=cpu_opts, providers=["CPUExecutionProvider"]
            )
    else:
        session = ort.InferenceSession(model_path, sess_options=opts, providers=providers)

    if not _LOGGED_PROVIDER:
        active = session.get_providers()
        active_name = active[0] if active else "CPUExecutionProvider"
        print(f"[onnx_detectors] Active ORT provider: {active_name}", file=sys.stderr, flush=True)
        _LOGGED_PROVIDER = True

    return session


def letterbox(
    img: np.ndarray,
    new_shape: Tuple[int, int] = (640, 640),
    color: Tuple[int, int, int] = (114, 114, 114),
) -> Tuple[np.ndarray, float, Tuple[float, float]]:
    """Resize and pad image while preserving aspect ratio.

    Returns (padded_img, scale, (pad_x, pad_y)).
    """
    h, w = img.shape[:2]
    target_h, target_w = new_shape
    scale = min(target_h / h, target_w / w)
    new_unpad = (int(round(w * scale)), int(round(h * scale)))
    dw = (target_w - new_unpad[0]) / 2.0
    dh = (target_h - new_unpad[1]) / 2.0

    if (w, h) != new_unpad:
        img = cv2.resize(img, new_unpad, interpolation=cv2.INTER_LINEAR)

    top = int(round(dh - 0.1))
    bottom = int(round(dh + 0.1))
    left = int(round(dw - 0.1))
    right = int(round(dw + 0.1))

    padded = cv2.copyMakeBorder(
        img, top, bottom, left, right, cv2.BORDER_CONSTANT, value=color
    )
    return padded, scale, (dw, dh)


def prepare_blob(
    frame: np.ndarray, new_shape: Tuple[int, int] = (640, 640)
) -> Tuple[np.ndarray, float, Tuple[float, float], Tuple[int, int]]:
    """Letterbox and convert BGR frame to NCHW float32 tensor in [0, 1]."""
    orig_h, orig_w = frame.shape[:2]
    padded, scale, pad = letterbox(frame, new_shape=new_shape)
    rgb = padded[:, :, ::-1].transpose(2, 0, 1)
    blob = np.ascontiguousarray(rgb, dtype=np.float32) / 255.0
    return blob[None, ...], scale, pad, (orig_w, orig_h)


def _clip_box(box: Sequence[float], orig_w: int, orig_h: int) -> List[float]:
    x1, y1, x2, y2 = box
    return [
        float(np.clip(x1, 0.0, orig_w)),
        float(np.clip(y1, 0.0, orig_h)),
        float(np.clip(x2, 0.0, orig_w)),
        float(np.clip(y2, 0.0, orig_h)),
    ]


class BallTrackerONNX:
    """Single-ball detector returning the highest-confidence bbox and bird's-eye projection."""

    def __init__(self, model_path: str, conf: float = 0.15, iou: float = 0.45):
        self.session = create_ort_session(model_path)
        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        shape = inp.shape
        if (
            len(shape) >= 4
            and isinstance(shape[2], int)
            and isinstance(shape[3], int)
            and shape[2] > 0
            and shape[3] > 0
        ):
            self.input_size: Tuple[int, int] = (int(shape[3]), int(shape[2]))
        else:
            self.input_size = (640, 640)
        self.is_cuda: bool = "CUDAExecutionProvider" in self.session.get_providers()
        self.conf = float(conf)
        self.iou = float(iou)

    def detect_preprocessed(
        self,
        blob: np.ndarray,
        scale: float,
        pad: Tuple[float, float],
        orig_size: Tuple[int, int],
        H: Optional[np.ndarray] = None,
    ) -> Optional[List[float]]:
        """Run inference on preprocessed blob and return best [x1, y1, x2, y2] or None."""
        out = self.session.run(None, {self.input_name: blob})[0]
        preds = out[0].T  # (8400, 5)
        scores = preds[:, 4]
        mask = scores >= self.conf
        if not np.any(mask):
            return None

        preds = preds[mask]
        scores = scores[mask]
        pad_x, pad_y = pad
        cx, cy, bw, bh = preds[:, 0], preds[:, 1], preds[:, 2], preds[:, 3]
        x1 = (cx - bw * 0.5 - pad_x) / scale
        y1 = (cy - bh * 0.5 - pad_y) / scale
        w = bw / scale
        h = bh / scale

        boxes_xywh = np.stack([x1, y1, w, h], axis=1).tolist()
        idxs = cv2.dnn.NMSBoxes(boxes_xywh, scores.tolist(), self.conf, self.iou)
        if len(idxs) == 0:
            return None

        orig_w, orig_h = orig_size
        candidates: List[Tuple[float, List[float]]] = []
        for idx in np.asarray(idxs).flatten():
            i = int(idx)
            bx, by, bw_, bh_ = boxes_xywh[i]
            box = _clip_box((bx, by, bx + bw_, by + bh_), orig_w, orig_h)
            candidates.append((float(scores[i]), box))
        candidates.sort(key=lambda item: item[0], reverse=True)

        if H is not None:
            is_diagonal, img_bounds = self._classify_camera_and_court_bounds(H)
            # Pass 1: prefer highest-confidence ball strictly on or just around our court
            for _, box in candidates:
                proj = self.project_ball(box, H)
                if proj is not None and -85.0 <= proj[0] <= 485.0 and -160.0 <= proj[1] <= 1040.0:
                    return box
            # Pass 2: allow elevated airborne balls / high lobs using camera-angle-aware corridor
            if not is_diagonal:
                for _, box in candidates:
                    proj = self.project_ball(box, H)
                    if proj is not None and -110.0 <= proj[0] <= 510.0 and -550.0 <= proj[1] <= 1120.0:
                        return box
            elif img_bounds is not None:
                min_x, max_x, max_y = img_bounds
                pad_x = 0.08 * float(orig_w)
                pad_y = 0.08 * float(orig_h)
                for _, box in candidates:
                    cx = (box[0] + box[2]) * 0.5
                    cy = (box[1] + box[3]) * 0.5
                    if (min_x - pad_x) <= cx <= (max_x + pad_x) and cy <= (max_y + pad_y):
                        return box
            # All detections lie outside our court's valid corridor — ignore them
            return None

        return candidates[0][1]

    def detect_frame(
        self, frame: np.ndarray, H: Optional[np.ndarray] = None
    ) -> Optional[List[float]]:
        """Detect highest-confidence ball bbox [x1, y1, x2, y2] in BGR frame."""
        blob, scale, pad, orig_size = prepare_blob(frame, new_shape=self.input_size)
        return self.detect_preprocessed(blob, scale, pad, orig_size, H=H)

    def detect_dict(self, frame: np.ndarray) -> Dict[int, List[float]]:
        """Return {1: bbox} matching legacy BallTracker interface if detected."""
        bbox = self.detect_frame(frame)
        return {1: bbox} if bbox is not None else {}

    @staticmethod
    def _classify_camera_and_court_bounds(
        H: np.ndarray,
    ) -> Tuple[bool, Optional[Tuple[float, float, float]]]:
        """Classify diagonal vs centered camera and return court image span (min_x, max_x, max_y)."""
        try:
            H_inv = np.linalg.inv(H).astype(np.float32)
        except np.linalg.LinAlgError:
            return False, None
        dst_4 = np.array(
            [[[0.0, 0.0], [400.0, 0.0], [400.0, 880.0], [0.0, 880.0]]], dtype=np.float32
        )
        img_c = cv2.perspectiveTransform(dst_4, H_inv)[0]
        if not np.all(np.isfinite(img_c)):
            return False, None
        tl, tr, br, bl = img_c
        d_left = float(tl[0] - bl[0])
        d_right = float(tr[0] - br[0])
        is_diagonal = (d_left * d_right) >= 0.0
        xs = [float(p[0]) for p in img_c]
        max_y = max(float(bl[1]), float(br[1]))
        return is_diagonal, (min(xs), max(xs), max_y)

    @staticmethod
    def project_ball(
        bbox: Optional[Sequence[float]], H: Optional[np.ndarray]
    ) -> Optional[Tuple[float, float]]:
        """Project ball bbox center into canonical bird's-eye space via homography H."""
        if bbox is None or H is None:
            return None
        x1, y1, x2, y2 = bbox
        cx = (x1 + x2) * 0.5
        cy = (y1 + y2) * 0.5
        pt = np.array([[[cx, cy]]], dtype=np.float32)
        proj = cv2.perspectiveTransform(pt, H)[0][0]
        if not np.all(np.isfinite(proj)):
            return None
        return (float(proj[0]), float(proj[1]))

    def process_and_project(
        self,
        frame: np.ndarray,
        H: Optional[np.ndarray],
        preprocessed: Optional[Tuple[np.ndarray, float, Tuple[float, float], Tuple[int, int]]] = None,
    ) -> Tuple[Optional[List[float]], Optional[Tuple[float, float]]]:
        """Detect ball and project center into bird's-eye space."""
        expected_hw = (self.input_size[1], self.input_size[0])
        if preprocessed is not None and preprocessed[0].shape[2:] == expected_hw:
            blob, scale, pad, orig_size = preprocessed
            bbox = self.detect_preprocessed(blob, scale, pad, orig_size, H=H)
        else:
            bbox = self.detect_frame(frame, H=H)
        proj = self.project_ball(bbox, H)
        return bbox, proj


def create_ball_tracker(
    models_dir: str, conf: float = 0.15, iou: float = 0.45
) -> BallTrackerONNX:
    """Select 1280px ball model on active CUDA GPUs, otherwise 640px CPU model."""
    model_640 = os.path.join(models_dir, "ball_tracking.onnx")
    model_1280 = os.path.join(models_dir, "ball_tracking_1280.onnx")
    if os.path.isfile(model_1280) and "CUDAExecutionProvider" in select_ort_providers():
        tracker = BallTrackerONNX(model_1280, conf=conf, iou=iou)
        if tracker.is_cuda:
            return tracker
    return BallTrackerONNX(model_640, conf=conf, iou=iou)


class PlayerTrackerONNX:
    """Multi-player detector using cv2.dnn.NMSBoxes and bottom-center homography projection."""

    def __init__(self, model_path: str, conf: float = 0.50, iou: float = 0.45):
        self.session = create_ort_session(model_path)
        self.input_name = self.session.get_inputs()[0].name
        self.conf = float(conf)
        self.iou = float(iou)

    def detect_preprocessed(
        self,
        blob: np.ndarray,
        scale: float,
        pad: Tuple[float, float],
        orig_size: Tuple[int, int],
    ) -> List[List[float]]:
        """Run inference on preprocessed blob and return NMS-filtered [x1, y1, x2, y2] boxes."""
        out = self.session.run(None, {self.input_name: blob})[0]
        preds = out[0].T  # (8400, 5)
        scores = preds[:, 4]
        mask = scores >= self.conf
        if not np.any(mask):
            return []

        preds = preds[mask]
        scores = scores[mask]
        pad_x, pad_y = pad
        cx, cy, bw, bh = preds[:, 0], preds[:, 1], preds[:, 2], preds[:, 3]
        x1 = (cx - bw * 0.5 - pad_x) / scale
        y1 = (cy - bh * 0.5 - pad_y) / scale
        w = bw / scale
        h = bh / scale

        boxes_xywh = np.stack([x1, y1, w, h], axis=1).tolist()
        idxs = cv2.dnn.NMSBoxes(boxes_xywh, scores.tolist(), self.conf, self.iou)
        if len(idxs) == 0:
            return []

        orig_w, orig_h = orig_size
        out_boxes: List[List[float]] = []
        for idx in np.asarray(idxs).flatten():
            bx, by, bw_, bh_ = boxes_xywh[int(idx)]
            out_boxes.append(_clip_box((bx, by, bx + bw_, by + bh_), orig_w, orig_h))
        return out_boxes

    def detect_players(self, frame: np.ndarray) -> List[List[float]]:
        """Detect player bounding boxes [x1, y1, x2, y2] in BGR frame."""
        blob, scale, pad, orig_size = prepare_blob(frame)
        return self.detect_preprocessed(blob, scale, pad, orig_size)

    @staticmethod
    def project_player_positions(
        boxes: Sequence[Sequence[float]], H: Optional[np.ndarray]
    ) -> List[Tuple[float, float]]:
        """Project each player's bottom-center point into bird's-eye space via H."""
        if H is None or not boxes:
            return []
        pts = np.array(
            [[[(b[0] + b[2]) * 0.5, b[3]]] for b in boxes], dtype=np.float32
        )
        proj = cv2.perspectiveTransform(pts, H).reshape(-1, 2)
        out: List[Tuple[float, float]] = []
        for p in proj:
            if np.all(np.isfinite(p)):
                out.append((float(p[0]), float(p[1])))
        return out

    def detect_and_project(
        self,
        frame: np.ndarray,
        H: Optional[np.ndarray],
        preprocessed: Optional[Tuple[np.ndarray, float, Tuple[float, float], Tuple[int, int]]] = None,
    ) -> Tuple[List[List[float]], List[Tuple[float, float]]]:
        """Detect players and return (boxes, projected_bottom_centers)."""
        if preprocessed is not None:
            blob, scale, pad, orig_size = preprocessed
            boxes = self.detect_preprocessed(blob, scale, pad, orig_size)
        else:
            boxes = self.detect_players(frame)
        projected = self.project_player_positions(boxes, H)
        return boxes, projected


class CourtDetectorONNX:
    """12-keypoint court skeleton detector with RANSAC homography and EMA smoothing/fallback."""

    def __init__(
        self,
        model_path: str,
        conf: float = 0.50,
        ema_alpha: float = 0.35,
        max_stale_frames: int = 15,
    ):
        self.session = create_ort_session(model_path)
        self.input_name = self.session.get_inputs()[0].name
        self.conf = float(conf)
        self.ema_alpha = float(ema_alpha)
        self.max_stale_frames = int(max_stale_frames)
        self.dst_pts = self.get_reference_points()
        self.connect_pairs = self.get_connect_pairs()

        self._last_src_pts: Optional[np.ndarray] = None
        self._last_H: Optional[np.ndarray] = None
        self._stale_count: int = 0
        self._stable_hits: int = 0
        self._active_ema_alpha: float = float(ema_alpha)
        self.last_detection_fresh: bool = False

    @staticmethod
    def get_reference_points() -> np.ndarray:
        """Canonical 12-keypoint court coordinates (4 rows x 3 cols)."""
        return np.array(
            [
                [0, 0],      # 0: top left
                [200, 0],    # 1: top middle
                [400, 0],    # 2: top right
                [0, 300],    # 3: top left kitchen
                [200, 300],  # 4: top middle kitchen
                [400, 300],  # 5: top right kitchen (fixed from [400, 400])
                [0, 580],    # 6: bottom left kitchen
                [200, 580],  # 7: bottom middle kitchen
                [400, 580],  # 8: bottom right kitchen
                [0, 880],    # 9: bottom left
                [200, 880],  # 10: bottom middle
                [400, 880],  # 11: bottom right
            ],
            dtype=np.float32,
        )

    @staticmethod
    def get_connect_pairs() -> List[Tuple[int, int]]:
        return [
            (0, 1), (1, 2),
            (3, 4), (4, 5),
            (6, 7), (7, 8),
            (9, 10), (10, 11),
            (0, 3), (3, 6), (6, 9),
            (1, 4), (4, 7), (7, 10),
            (2, 5), (5, 8), (8, 11),
        ]

    @classmethod
    def from_manual_corners(
        cls, norm_corners: Sequence[Sequence[float]], frame_w: int, frame_h: int
    ) -> Tuple[np.ndarray, np.ndarray]:
        """Build exact 12-keypoint court grid and homography H from 4 normalized [TL, TR, BR, BL] corners."""
        if len(norm_corners) != 4:
            raise ValueError("Expected exactly 4 court corners [TL, TR, BR, BL].")
        src_4 = np.array(
            [[float(pt[0]) * float(frame_w), float(pt[1]) * float(frame_h)] for pt in norm_corners],
            dtype=np.float32,
        )
        dst_4 = np.array([[0.0, 0.0], [400.0, 0.0], [400.0, 880.0], [0.0, 880.0]], dtype=np.float32)
        H = cv2.getPerspectiveTransform(src_4, dst_4)
        if H is None or not np.all(np.isfinite(H)) or abs(float(np.linalg.det(H))) < 1e-9:
            raise ValueError("Degenerate manual court corners.")
        H_inv = np.linalg.inv(H).astype(np.float32)
        ref_pts = cls.get_reference_points().reshape(-1, 1, 2)
        kps = cv2.perspectiveTransform(ref_pts, H_inv).reshape(12, 2).astype(np.float32)
        return kps, H

    @staticmethod
    def _is_valid_court_geometry(src_pts: np.ndarray) -> bool:
        """Reject inverted/collapsed keypoint predictions (e.g., left/right row swaps)."""
        for r in range(4):
            lx, mx, rx = src_pts[r * 3 + 0, 0], src_pts[r * 3 + 1, 0], src_pts[r * 3 + 2, 0]
            if not (lx < mx < rx):
                return False
        row_ys = [float(np.mean(src_pts[r * 3 : (r + 1) * 3, 1])) for r in range(4)]
        if not (row_ys[0] < row_ys[1] < row_ys[2] < row_ys[3]):
            return False
        top_w = float(src_pts[2, 0] - src_pts[0, 0])
        bot_w = float(src_pts[11, 0] - src_pts[9, 0])
        if bot_w <= 1.0 or (top_w / bot_w) < 0.18:
            return False
        return True

    @staticmethod
    def validate_homography_with_players(
        H: Optional[np.ndarray],
        player_boxes: Optional[Sequence[Sequence[float]]],
        min_players_inside: int = 2,
    ) -> bool:
        """Reject hallucinated courts (e.g. diagonal walkways) where players don't stand in-bounds."""
        if H is None:
            return False
        if not player_boxes or len(player_boxes) < int(min_players_inside):
            return True
        pts = np.array(
            [[[(float(b[0]) + float(b[2])) * 0.5, float(b[3])]] for b in player_boxes],
            dtype=np.float32,
        )
        proj = cv2.perspectiveTransform(pts, H).reshape(-1, 2)
        inside_count = 0
        for p in proj:
            if not np.all(np.isfinite(p)):
                continue
            if -90.0 <= float(p[0]) <= 490.0 and -140.0 <= float(p[1]) <= 1020.0:
                inside_count += 1
        return inside_count >= int(min_players_inside)

    def _fallback(self) -> Tuple[Optional[np.ndarray], Optional[np.ndarray]]:
        self.last_detection_fresh = False
        self._stale_count += 1
        if self._last_H is not None and self._stale_count <= self.max_stale_frames:
            return self._last_src_pts, self._last_H
        return None, None

    def get_keypoints_and_homography(
        self,
        frame: np.ndarray,
        preprocessed: Optional[Tuple[np.ndarray, float, Tuple[float, float], Tuple[int, int]]] = None,
        player_boxes: Optional[Sequence[Sequence[float]]] = None,
    ) -> Tuple[Optional[np.ndarray], Optional[np.ndarray]]:
        """Detect 12 court keypoints and compute smoothed RANSAC homography H."""
        if preprocessed is not None:
            blob, scale, pad, _ = preprocessed
        else:
            blob, scale, pad, _ = prepare_blob(frame)

        out = self.session.run(None, {self.input_name: blob})[0]
        preds = out[0].T  # (8400, 41)
        best_idx = int(np.argmax(preds[:, 4]))
        if float(preds[best_idx, 4]) < self.conf:
            return self._fallback()

        raw_kpts = preds[best_idx, 5:].reshape(12, 3)
        pad_x, pad_y = pad
        src_pts = np.empty((12, 2), dtype=np.float32)
        src_pts[:, 0] = (raw_kpts[:, 0] - pad_x) / scale
        src_pts[:, 1] = (raw_kpts[:, 1] - pad_y) / scale
        kpt_confs = raw_kpts[:, 2]

        valid_mask = kpt_confs >= 0.25
        if int(np.sum(valid_mask)) < 6 or not self._is_valid_court_geometry(src_pts):
            return self._fallback()

        # EMA smooth keypoints with static tripod lock and pan reset
        disp: Optional[float] = None
        if self._last_src_pts is not None:
            disp = float(np.mean(np.linalg.norm(src_pts - self._last_src_pts, axis=1)))
            if disp < 45.0:
                alpha = 0.12 if self._stable_hits >= 3 else self.ema_alpha
                smoothed = (
                    alpha * src_pts
                    + (1.0 - alpha) * self._last_src_pts
                ).astype(np.float32)
            else:
                alpha = self.ema_alpha
                smoothed = src_pts
        else:
            alpha = self.ema_alpha
            smoothed = src_pts

        H, mask = cv2.findHomography(
            smoothed[valid_mask], self.dst_pts[valid_mask], method=cv2.RANSAC, ransacReprojThreshold=12.0
        )
        if H is None or not np.all(np.isfinite(H)) or abs(float(np.linalg.det(H))) < 1e-9:
            return self._fallback()

        inlier_count = int(np.sum(mask)) if mask is not None else int(np.sum(valid_mask))
        if inlier_count < 6:
            return self._fallback()

        proj_canon = cv2.perspectiveTransform(
            smoothed[valid_mask].reshape(-1, 1, 2), H
        ).reshape(-1, 2)
        reproj_err = np.linalg.norm(proj_canon - self.dst_pts[valid_mask], axis=1)
        if not np.all(np.isfinite(reproj_err)) or float(np.median(reproj_err)) > 45.0:
            return self._fallback()

        if player_boxes is not None and not self.validate_homography_with_players(H, player_boxes):
            return self._fallback()

        self._active_ema_alpha = alpha
        if disp is not None and disp >= 45.0:
            self._stable_hits = 0
        elif disp is not None:
            self._stable_hits += 1
        else:
            self._stable_hits = 1

        self._last_src_pts = smoothed
        self._last_H = H
        self._stale_count = 0
        self.last_detection_fresh = True
        return smoothed, H

    @staticmethod
    def project_points(
        points: Sequence[Sequence[float]], H: Optional[np.ndarray]
    ) -> Optional[np.ndarray]:
        """Project (N, 2) image-space points into canonical bird's-eye space."""
        if H is None or len(points) == 0:
            return None
        pts = np.asarray(points, dtype=np.float32).reshape(-1, 1, 2)
        projected = cv2.perspectiveTransform(pts, H)
        return projected.reshape(-1, 2)
