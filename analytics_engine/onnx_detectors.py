"""ONNX Runtime detectors for pickleball ball, player, and court keypoint tracking."""

from __future__ import annotations

import math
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
        self._frame_counter: int = 0
        self._hotspot_counts: Dict[Tuple[int, int], int] = {}
        self._hotspot_first_seen: Dict[Tuple[int, int], int] = {}
        self._static_blacklist: List[Tuple[float, float]] = []
        self._last_ball_xy: Optional[Tuple[float, float]] = None
        self._last_ball_frame: int = -999
        self._last_ball_vel: Tuple[float, float] = (0.0, 0.0)

    @staticmethod
    def _compute_court_roi(
        H: Optional[np.ndarray], orig_w: int, orig_h: int
    ) -> Optional[Tuple[int, int, int, int]]:
        """Project court + generous airborne lob headroom to pixel ROI (x1, y1, x2, y2)."""
        if H is None or orig_w <= 0 or orig_h <= 0:
            return None
        try:
            H_inv = np.linalg.inv(H).astype(np.float32)
        except np.linalg.LinAlgError:
            return None
        dst_pts = np.array(
            [[[0.0, 0.0], [400.0, 0.0], [400.0, 880.0], [0.0, 880.0]]],
            dtype=np.float32,
        )
        img_pts = cv2.perspectiveTransform(dst_pts, H_inv)[0]
        if not np.all(np.isfinite(img_pts)):
            return None
        xs = np.clip(img_pts[:, 0], 0.0, float(orig_w))
        ys = np.clip(img_pts[:, 1], 0.0, float(orig_h))
        min_x = float(np.min(xs))
        max_x = float(np.max(xs))
        min_y = float(np.min(ys))
        max_y = float(np.max(ys))
        court_w = max(1.0, max_x - min_x)
        court_h = max(1.0, max_y - min_y)
        rx1 = int(max(0, math.floor(min_x - 0.14 * court_w)))
        rx2 = int(min(orig_w, math.ceil(max_x + 0.14 * court_w)))
        ry1 = int(max(0, math.floor(min_y - max(0.55 * court_h, 0.25 * orig_h))))
        ry2 = int(min(orig_h, math.ceil(max_y + 0.16 * court_h)))
        if (rx2 - rx1) < 160 or (ry2 - ry1) < 120:
            return None
        return (rx1, ry1, rx2, ry2)

    def _select_best_candidate(
        self, valid_cands: Sequence[Tuple[float, List[float]]]
    ) -> List[float]:
        """Rank corridor-valid candidates by confidence + temporal trajectory continuity."""
        if len(valid_cands) == 1:
            return valid_cands[0][1]
        dt_f = self._frame_counter - self._last_ball_frame
        if self._last_ball_xy is None or not (1 <= dt_f <= 4):
            return valid_cands[0][1]
        lx, ly = self._last_ball_xy
        vx, vy = self._last_ball_vel
        pred_x = lx + vx * dt_f
        pred_y = ly + vy * dt_f
        speed = float(np.hypot(vx, vy))
        allow_r = max(48.0, 28.0 * dt_f + 0.8 * speed * dt_f)
        best_box = valid_cands[0][1]
        best_score = -1e9
        for conf_s, box in valid_cands:
            cx = 0.5 * (box[0] + box[2])
            cy = 0.5 * (box[1] + box[3])
            dist = float(np.hypot(cx - pred_x, cy - pred_y))
            if dist <= allow_r:
                bonus = 0.25 * (1.0 - dist / (allow_r * 1.25))
            elif dist > allow_r * 2.5:
                bonus = -0.10
            else:
                bonus = 0.0
            score = conf_s + bonus
            if score > best_score:
                best_score = score
                best_box = box
        return best_box

    def _record_ball_track(self, box: List[float]) -> List[float]:
        cx = 0.5 * (box[0] + box[2])
        cy = 0.5 * (box[1] + box[3])
        dt_f = self._frame_counter - self._last_ball_frame
        if self._last_ball_xy is not None and 1 <= dt_f <= 3:
            raw_vx = (cx - self._last_ball_xy[0]) / float(dt_f)
            raw_vy = (cy - self._last_ball_xy[1]) / float(dt_f)
            if float(np.hypot(raw_vx, raw_vy)) <= 160.0:
                pvx, pvy = self._last_ball_vel
                self._last_ball_vel = (0.65 * raw_vx + 0.35 * pvx, 0.65 * raw_vy + 0.35 * pvy)
            else:
                self._last_ball_vel = (0.0, 0.0)
        else:
            self._last_ball_vel = (0.0, 0.0)
        self._last_ball_xy = (cx, cy)
        self._last_ball_frame = self._frame_counter
        return box

    def detect_preprocessed(
        self,
        blob: np.ndarray,
        scale: float,
        pad: Tuple[float, float],
        orig_size: Tuple[int, int],
        H: Optional[np.ndarray] = None,
        roi_offset: Tuple[float, float] = (0.0, 0.0),
        full_size: Optional[Tuple[int, int]] = None,
    ) -> Optional[List[float]]:
        """Run inference on preprocessed blob and return best [x1, y1, x2, y2] or None."""
        self._frame_counter += 1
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

        ox, oy = float(roi_offset[0]), float(roi_offset[1])
        orig_w, orig_h = full_size if full_size is not None else orig_size
        candidates: List[Tuple[float, List[float]]] = []
        for idx in np.asarray(idxs).flatten():
            i = int(idx)
            bx, by, bw_, bh_ = boxes_xywh[i]
            box = _clip_box((bx + ox, by + oy, bx + bw_ + ox, by + bh_ + oy), orig_w, orig_h)
            candidates.append((float(scores[i]), box))
        candidates.sort(key=lambda item: item[0], reverse=True)

        # Online static-hotspot suppression: blacklist motionless wall-banner/light fixtures
        seen_cells_this_frame: set[Tuple[int, int]] = set()
        for _, box in candidates:
            cx_b = 0.5 * (box[0] + box[2])
            cy_b = 0.5 * (box[1] + box[3])
            cell = (int(cx_b // 12.0), int(cy_b // 12.0))
            if cell in seen_cells_this_frame:
                continue
            seen_cells_this_frame.add(cell)
            cnt = self._hotspot_counts.get(cell, 0) + 1
            self._hotspot_counts[cell] = cnt
            first_f = self._hotspot_first_seen.setdefault(cell, self._frame_counter)
            elapsed_f = self._frame_counter - first_f + 1
            if cnt >= 40 and elapsed_f >= 50 and (cnt / float(elapsed_f)) >= 0.45:
                hx = (cell[0] + 0.5) * 12.0
                hy = (cell[1] + 0.5) * 12.0
                if len(self._static_blacklist) < 32 and not any(
                    float(np.hypot(hx - bx_, hy - by_)) <= 20.0
                    for bx_, by_ in self._static_blacklist
                ):
                    self._static_blacklist.append((hx, hy))

        if self._static_blacklist:
            candidates = [
                (sc, b)
                for (sc, b) in candidates
                if not any(
                    float(np.hypot(0.5 * (b[0] + b[2]) - hx, 0.5 * (b[1] + b[3]) - hy)) <= 22.0
                    for hx, hy in self._static_blacklist
                )
            ]
            if not candidates:
                return None

        if H is not None:
            is_diagonal, img_bounds = self._classify_camera_and_court_bounds(H)
            # Pass 1: prefer ball strictly on or just around our court (ranked with trajectory continuity)
            pass1: List[Tuple[float, List[float]]] = []
            for sc, box in candidates:
                proj = self.project_ball(box, H)
                if proj is not None and -85.0 <= proj[0] <= 485.0 and -160.0 <= proj[1] <= 1040.0:
                    pass1.append((sc, box))
            if pass1:
                return self._record_ball_track(self._select_best_candidate(pass1))
            # Pass 2: allow elevated airborne balls / high lobs using camera-angle-aware corridor
            pass2: List[Tuple[float, List[float]]] = []
            if not is_diagonal:
                for sc, box in candidates:
                    proj = self.project_ball(box, H)
                    if proj is not None and -110.0 <= proj[0] <= 510.0 and -550.0 <= proj[1] <= 1120.0:
                        pass2.append((sc, box))
            elif img_bounds is not None:
                min_x, max_x, max_y = img_bounds
                pad_x = 0.08 * float(orig_w)
                pad_y = 0.08 * float(orig_h)
                for sc, box in candidates:
                    cx = (box[0] + box[2]) * 0.5
                    cy = (box[1] + box[3]) * 0.5
                    if (min_x - pad_x) <= cx <= (max_x + pad_x) and cy <= (max_y + pad_y):
                        pass2.append((sc, box))
            if pass2:
                return self._record_ball_track(self._select_best_candidate(pass2))
            # All detections lie outside our court's valid corridor — ignore them
            return None

        return self._record_ball_track(self._select_best_candidate(candidates))

    def detect_frame(
        self, frame: np.ndarray, H: Optional[np.ndarray] = None
    ) -> Optional[List[float]]:
        """Detect highest-confidence ball bbox [x1, y1, x2, y2] in BGR frame (with Court-ROI zoom)."""
        orig_h, orig_w = frame.shape[:2]
        roi = self._compute_court_roi(H, orig_w, orig_h) if H is not None else None
        if roi is not None:
            rx1, ry1, rx2, ry2 = roi
            rw, rh = rx2 - rx1, ry2 - ry1
            if (rw * rh) < 0.78 * float(orig_w * orig_h):
                crop = frame[ry1:ry2, rx1:rx2]
                blob, scale, pad, crop_size = prepare_blob(crop, new_shape=self.input_size)
                return self.detect_preprocessed(
                    blob,
                    scale,
                    pad,
                    crop_size,
                    H=H,
                    roi_offset=(float(rx1), float(ry1)),
                    full_size=(orig_w, orig_h),
                )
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
        use_roi = False
        if H is not None and frame is not None and frame.ndim >= 2:
            oh, ow = frame.shape[:2]
            roi = self._compute_court_roi(H, ow, oh)
            if roi is not None:
                rw, rh = roi[2] - roi[0], roi[3] - roi[1]
                use_roi = (rw * rh) < 0.78 * float(ow * oh)
        if not use_roi and preprocessed is not None and preprocessed[0].shape[2:] == expected_hw:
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


class PlayerPoseTrackerONNX:
    """17-keypoint COCO pose detector (YOLO11n-pose) for on-court pickleball posture analysis."""

    COURT_WIDTH_M = 6.096
    COURT_LENGTH_M = 13.4112

    def __init__(self, model_path: str, conf: float = 0.30, iou: float = 0.50):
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
            self.input_size: Tuple[int, int] = (int(shape[2]), int(shape[3]))  # (H, W)
        else:
            self.input_size = (480, 640)
        self.is_cuda = "CUDAExecutionProvider" in self.session.get_providers()
        self.conf = float(conf)
        self.iou = float(iou)

    @staticmethod
    def _joint_angle_deg(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
        """Compute interior joint angle (degrees) at vertex b formed by a-b-c."""
        ba = a - b
        bc = c - b
        na = float(np.linalg.norm(ba))
        nc = float(np.linalg.norm(bc))
        if na < 1e-3 or nc < 1e-3:
            return 180.0
        cosv = max(-1.0, min(1.0, float(np.dot(ba, bc) / (na * nc))))
        return float(np.degrees(np.arccos(cosv)))

    def detect_poses_from_output(
        self,
        out: np.ndarray,
        scale: float,
        pad: Tuple[float, float],
        orig_size: Tuple[int, int],
    ) -> List[Dict[str, Any]]:
        """Decode raw (1, 56, N) YOLO-pose output into NMS-filtered person dicts with 17 kps."""
        arr = np.squeeze(out)
        if arr.ndim != 2:
            return []
        if arr.shape[0] < arr.shape[1]:
            arr = arr.T  # (N, 56)
        if arr.shape[1] < 56:
            return []

        scores = arr[:, 4]
        mask = scores >= self.conf
        if not np.any(mask):
            return []
        preds = arr[mask]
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
        out_dets: List[Dict[str, Any]] = []
        for idx in np.asarray(idxs).flatten():
            i = int(idx)
            bx, by, bw_, bh_ = boxes_xywh[i]
            kps = preds[i, 5:56].reshape(17, 3).copy()
            kps[:, 0] = np.clip((kps[:, 0] - pad_x) / scale, 0.0, float(max(orig_w - 1, 1)))
            kps[:, 1] = np.clip((kps[:, 1] - pad_y) / scale, 0.0, float(max(orig_h - 1, 1)))
            out_dets.append(
                {
                    "conf": float(scores[i]),
                    "box": _clip_box((bx, by, bx + bw_, by + bh_), orig_w, orig_h),
                    "kps": kps,
                }
            )
        return out_dets

    def detect_poses(self, frame: np.ndarray) -> List[Dict[str, Any]]:
        """Run YOLO11n-pose on BGR frame and return person pose dicts."""
        blob, scale, pad, orig_size = prepare_blob(frame, new_shape=self.input_size)
        out = self.session.run(None, {self.input_name: blob})[0]
        return self.detect_poses_from_output(out, scale, pad, orig_size)

    def extract_court_pose_features(
        self,
        frame: np.ndarray,
        H: Optional[np.ndarray],
        time_sec: float,
        prev_wrists: Optional[Dict[str, Tuple[Any, ...]]] = None,
    ) -> Tuple[Dict[str, Any], Dict[str, Tuple[float, float, float, List[np.ndarray]]]]:
        """Detect on-court players and compute crouch/stance/wrist-swing biomechanics."""
        if H is None:
            return (
                {
                    "time_sec": round(float(time_sec), 3),
                    "n_players": 0,
                    "n_athletic": 0,
                    "n_upright": 0,
                    "min_knee_deg": 180.0,
                    "max_wrist_vel": 0.0,
                    "pose_dead": False,
                },
                {},
            )

        dets = self.detect_poses(frame)
        return self.summarize_poses_on_court(dets, H, time_sec, prev_wrists=prev_wrists)

    @classmethod
    def summarize_poses_on_court(
        cls,
        dets: Sequence[Dict[str, Any]],
        H: Optional[np.ndarray],
        time_sec: float,
        prev_wrists: Optional[Dict[str, Tuple[Any, ...]]] = None,
    ) -> Tuple[Dict[str, Any], Dict[str, Tuple[float, float, float, List[np.ndarray]]]]:
        """Filter poses strictly to our court via homography H and summarize posture state."""
        if H is None or not dets:
            return (
                {
                    "time_sec": round(float(time_sec), 3),
                    "n_players": 0,
                    "n_athletic": 0,
                    "n_upright": 0,
                    "min_knee_deg": 180.0,
                    "max_wrist_vel": 0.0,
                    "pose_dead": False,
                },
                {},
            )

        prev_map = prev_wrists or {}
        new_wrists: Dict[str, Tuple[float, float, float, List[np.ndarray]]] = {}
        n_players = 0
        n_athletic = 0
        n_upright = 0
        n_turned_away = 0
        min_knee_all = 180.0
        max_wvel_all = 0.0

        # Filter to our court (+/-0.85m sideline) and cap at 2 players closest to court center per side
        side_cands: Dict[str, List[Tuple[float, float, float, Dict[str, Any]]]] = {"far": [], "near": []}
        for det in dets:
            kps = np.asarray(det["kps"], dtype=np.float32)
            box = det["box"]
            la, ra = kps[15], kps[16]
            if la[2] >= 0.35 and ra[2] >= 0.35:
                fx = float(0.5 * (la[0] + ra[0]))
                fy = float(max(la[1], ra[1]))
            else:
                fx = float(0.5 * (box[0] + box[2]))
                fy = float(box[3])

            proj = cv2.perspectiveTransform(
                np.array([[[fx, fy]]], dtype=np.float32), H
            )[0][0]
            if not np.all(np.isfinite(proj)):
                continue
            xm = float(proj[0]) * (cls.COURT_WIDTH_M / 400.0)
            ym = float(proj[1]) * (cls.COURT_LENGTH_M / 880.0)
            if not (-0.85 <= xm <= cls.COURT_WIDTH_M + 0.85 and -1.8 <= ym <= cls.COURT_LENGTH_M + 2.2):
                continue
            side_k = "far" if ym < 6.7056 else "near"
            side_cands[side_k].append((abs(xm - cls.COURT_WIDTH_M * 0.5), xm, ym, det))

        kept_dets: List[Tuple[float, float, Dict[str, Any]]] = []
        for side_k in ("far", "near"):
            c_list = side_cands[side_k]
            if len(c_list) > 2:
                c_list.sort(key=lambda item: item[0])
                c_list = c_list[:2]
            for _, xm, ym, det in c_list:
                kept_dets.append((xm, ym, det))

        for xm, ym, det in kept_dets:
            kps = np.asarray(det["kps"], dtype=np.float32)
            box = det["box"]
            la, ra = kps[15], kps[16]
            fx = float(0.5 * (la[0] + ra[0])) if (la[2] >= 0.35 and ra[2] >= 0.35) else float(0.5 * (box[0] + box[2]))

            ls, rs = kps[5], kps[6]
            lh, rh = kps[11], kps[12]
            lk, rk = kps[13], kps[14]
            lw, rw = kps[9], kps[10]

            sh_ok = bool(ls[2] >= 0.25 or rs[2] >= 0.25)
            hp_ok = bool(lh[2] >= 0.25 or rh[2] >= 0.25)
            if sh_ok and hp_ok:
                s_mid = np.array(
                    [
                        0.5 * (ls[0] + rs[0])
                        if (ls[2] >= 0.25 and rs[2] >= 0.25)
                        else (ls[0] if ls[2] >= rs[2] else rs[0]),
                        0.5 * (ls[1] + rs[1])
                        if (ls[2] >= 0.25 and rs[2] >= 0.25)
                        else (ls[1] if ls[2] >= rs[2] else rs[1]),
                    ],
                    dtype=np.float32,
                )
                h_mid = np.array(
                    [
                        0.5 * (lh[0] + rh[0])
                        if (lh[2] >= 0.25 and rh[2] >= 0.25)
                        else (lh[0] if lh[2] >= rh[2] else rh[0]),
                        0.5 * (lh[1] + rh[1])
                        if (lh[2] >= 0.25 and rh[2] >= 0.25)
                        else (lh[1] if lh[2] >= rh[2] else rh[1]),
                    ],
                    dtype=np.float32,
                )
                torso_len = max(12.0, float(np.linalg.norm(s_mid - h_mid)))
            else:
                torso_len = max(15.0, 0.32 * float(box[3] - box[1]))
                h_mid = np.array([fx, float(box[1]) + 0.55 * float(box[3] - box[1])], dtype=np.float32)

            k_angles: List[float] = []
            if lh[2] >= 0.25 and lk[2] >= 0.25 and la[2] >= 0.25:
                k_angles.append(cls._joint_angle_deg(lh[:2], lk[:2], la[:2]))
            if rh[2] >= 0.25 and rk[2] >= 0.25 and ra[2] >= 0.25:
                k_angles.append(cls._joint_angle_deg(rh[:2], rk[:2], ra[:2]))
            has_knee = bool(k_angles)
            min_knee = min(k_angles) if has_knee else 170.0

            stance_r = (
                abs(float(la[0] - ra[0])) / torso_len
                if (la[2] >= 0.25 and ra[2] >= 0.25)
                else 0.0
            )

            ready_w = False
            wrist_pts: List[np.ndarray] = []
            for wp in (lw, rw):
                if wp[2] >= 0.25:
                    wrist_pts.append(wp[:2].copy())
                    if float(wp[1]) < float(h_mid[1]) + 0.15 * torso_len:
                        ready_w = True

            w_vel = 0.0
            best_d = 1.8
            matched_prev: Optional[List[np.ndarray]] = None
            matched_dt = 0.2
            for entry in prev_map.values():
                if len(entry) == 4:
                    prev_t, pxm, pym, pws = entry
                    cand_dt = max(0.08, min(1.0, float(time_sec) - float(prev_t)))
                else:
                    pxm, pym, pws = entry
                    cand_dt = 0.2
                dd = float(np.hypot(xm - pxm, ym - pym))
                if dd < best_d:
                    best_d = dd
                    matched_prev = pws
                    matched_dt = cand_dt
            if matched_prev and wrist_pts:
                dists = [
                    min(float(np.linalg.norm(wp - pwp)) for pwp in matched_prev)
                    for wp in wrist_pts
                ]
                w_vel = (max(dists) / torso_len) * (0.2 / matched_dt)
            if wrist_pts:
                pid_key = f"{int(round(xm * 1.2))}_{int(round(ym * 0.8))}"
                new_wrists[pid_key] = (float(time_sec), xm, ym, wrist_pts)

            is_athletic = (
                (min_knee < 152.0)
                or (stance_r >= 0.62 and ready_w and min_knee < 163.0)
                or (w_vel >= 2.2)
            )
            is_upright = has_knee and (min_knee >= 160.0) and (stance_r < 0.55) and (w_vel < 1.4)

            # Near-side player turned away from net (facing camera walking back to baseline)
            nose = kps[0]
            is_turned_away = (
                (ym > 6.7056)
                and (nose[2] >= 0.45)
                and (ls[2] >= 0.30 and rs[2] >= 0.30)
                and (float(ls[0] - rs[0]) >= 0.14 * torso_len)
                and (w_vel < 1.6)
                and (min_knee >= 150.0)
            )

            n_players += 1
            if is_athletic:
                n_athletic += 1
            if is_upright:
                n_upright += 1
            if is_turned_away:
                n_turned_away += 1
            if min_knee < min_knee_all:
                min_knee_all = min_knee
            if w_vel > max_wvel_all:
                max_wvel_all = w_vel

        return (
            {
                "time_sec": round(float(time_sec), 3),
                "n_players": int(n_players),
                "n_athletic": int(n_athletic),
                "n_upright": int(n_upright),
                "n_turned_away": int(n_turned_away),
                "min_knee_deg": round(float(min_knee_all), 1),
                "max_wrist_vel": round(float(max_wvel_all), 2),
                "pose_dead": bool(n_players > 0 and n_upright == n_players),
                "pose_turned_away": bool(n_turned_away >= 1 and n_athletic == 0),
            },
            new_wrists,
        )


def create_pose_tracker(
    models_dir: str, conf: float = 0.30, iou: float = 0.50
) -> Optional[PlayerPoseTrackerONNX]:
    """Load optional YOLO11n-pose ONNX model for biomechanics-aware rally cutting."""
    model_path = os.path.join(models_dir, "yolo11n-pose.onnx")
    if not os.path.isfile(model_path):
        return None
    try:
        return PlayerPoseTrackerONNX(model_path, conf=conf, iou=iou)
    except Exception as exc:
        print(f"[onnx_detectors] Failed to load yolo11n-pose.onnx ({exc}); skipping pose.", file=sys.stderr, flush=True)
        return None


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
