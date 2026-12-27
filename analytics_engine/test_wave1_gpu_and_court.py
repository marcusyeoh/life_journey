"""Unit and integration tests for Wave 1 GPU auto-tiering, 1280px ball tracking, and court guardrails."""

import json
import os
import sys
import unittest

import cv2
import numpy as np

ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(ENGINE_DIR, "models")
if ENGINE_DIR not in sys.path:
    sys.path.insert(0, ENGINE_DIR)

import onnx_detectors  # noqa: E402
from onnx_detectors import (  # noqa: E402
    BallTrackerONNX,
    CourtDetectorONNX,
    PlayerPoseTrackerONNX,
    create_ball_tracker,
    create_pose_tracker,
    prepare_blob,
    select_ort_providers,
)


def _make_pose_output(src_pts: np.ndarray, blob_scale: float, blob_pad: tuple, conf: float = 0.92) -> np.ndarray:
    """Build synthetic (1, 41, 8400) YOLO-pose output predicting 12 keypoints."""
    out = np.zeros((1, 41, 8400), dtype=np.float32)
    out[0, 4, 0] = conf
    pad_x, pad_y = blob_pad
    for idx in range(12):
        out[0, 5 + idx * 3 + 0, 0] = float(src_pts[idx, 0] * blob_scale + pad_x)
        out[0, 5 + idx * 3 + 1, 0] = float(src_pts[idx, 1] * blob_scale + pad_y)
        out[0, 5 + idx * 3 + 2, 0] = 0.95
    return out


class _FakeInput:
    def __init__(self, shape):
        self.name = "images"
        self.shape = shape


class _FakePoseSession:
    def __init__(self, scale: float, pad: tuple):
        self.scale = scale
        self.pad = pad
        self.next_pts: np.ndarray = np.zeros((12, 2), dtype=np.float32)

    def get_inputs(self):
        return [_FakeInput([1, 3, 640, 640])]

    def get_providers(self):
        return ["CPUExecutionProvider"]

    def run(self, _outputs, _feeds):
        return [_make_pose_output(self.next_pts, self.scale, self.pad)]


class Wave1GpuAndCourtTests(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_ort_device = os.environ.get("ANALYTICS_ORT_DEVICE")

    def tearDown(self) -> None:
        if self._orig_ort_device is None:
            os.environ.pop("ANALYTICS_ORT_DEVICE", None)
        else:
            os.environ["ANALYTICS_ORT_DEVICE"] = self._orig_ort_device

    def test_model_meta_contains_1280(self) -> None:
        meta_path = os.path.join(MODELS_DIR, "model_meta.json")
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        self.assertIn("ball_tracking_1280", meta)
        entry = meta["ball_tracking_1280"]
        self.assertEqual(entry["export_imgsz"], 1280)
        self.assertEqual(entry["inputs"][0]["shape"], [1, 3, 1280, 1280])
        self.assertEqual(entry["outputs"][0]["shape"], [1, 5, 33600])

    def test_create_ball_tracker_cpu_fallback_uses_640(self) -> None:
        os.environ["ANALYTICS_ORT_DEVICE"] = "cpu"
        tracker = create_ball_tracker(MODELS_DIR, conf=0.15)
        self.assertFalse(tracker.is_cuda)
        self.assertEqual(tracker.input_size, (640, 640))

    def test_create_ball_tracker_cuda_uses_1280_and_handles_640_preprocessed(self) -> None:
        os.environ.pop("ANALYTICS_ORT_DEVICE", None)
        if "CUDAExecutionProvider" not in select_ort_providers():
            self.skipTest("CUDAExecutionProvider unavailable on this host")

        tracker = create_ball_tracker(MODELS_DIR, conf=0.15)
        self.assertTrue(tracker.is_cuda)
        self.assertEqual(tracker.input_size, (1280, 1280))

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        preprocessed_640 = prepare_blob(frame, new_shape=(640, 640))
        bbox, proj = tracker.process_and_project(frame, None, preprocessed=preprocessed_640)
        self.assertIsNone(bbox)
        self.assertIsNone(proj)

    def test_ball_tracker_ignores_mismatched_preprocessed_blob(self) -> None:
        observed_shapes = []

        class _FakeBallSession:
            def get_inputs(self):
                return [_FakeInput([1, 3, 1280, 1280])]

            def get_providers(self):
                return ["CUDAExecutionProvider", "CPUExecutionProvider"]

            def run(self, _outputs, feeds):
                blob = feeds["images"]
                observed_shapes.append(tuple(blob.shape))
                return [np.zeros((1, 5, 33600), dtype=np.float32)]

        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: _FakeBallSession()
            tracker = BallTrackerONNX("fake_1280.onnx", conf=0.15)
            frame = np.zeros((720, 1280, 3), dtype=np.uint8)
            preprocessed_640 = prepare_blob(frame, new_shape=(640, 640))
            tracker.process_and_project(frame, None, preprocessed=preprocessed_640)
        finally:
            onnx_detectors.create_ort_session = orig_create

        self.assertEqual(observed_shapes, [(1, 3, 1280, 1280)])

    def test_validate_homography_with_players(self) -> None:
        # Realistic court in 1280x720 video
        norm_corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        _kps, real_H = CourtDetectorONNX.from_manual_corners(norm_corners, 1280, 720)

        # 4 players standing inside the real court
        player_boxes = [
            [470.0, 220.0, 520.0, 310.0],
            [720.0, 220.0, 770.0, 310.0],
            [360.0, 480.0, 430.0, 620.0],
            [820.0, 480.0, 890.0, 620.0],
        ]
        self.assertTrue(CourtDetectorONNX.validate_homography_with_players(real_H, player_boxes))

        # Hallucinated diagonal walkway off to the far left edge of the image (0 players inside)
        walkway_corners = [[0.01, 0.15], [0.12, 0.15], [0.14, 0.55], [0.02, 0.55]]
        _wkps, fake_H = CourtDetectorONNX.from_manual_corners(walkway_corners, 1280, 720)
        self.assertFalse(CourtDetectorONNX.validate_homography_with_players(fake_H, player_boxes))

        # Fewer than min_players_inside should not reject an otherwise valid court
        self.assertTrue(CourtDetectorONNX.validate_homography_with_players(fake_H, [player_boxes[0]]))

    def test_static_tripod_lock_pan_reset_and_player_rejection(self) -> None:
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        preprocessed = prepare_blob(frame, new_shape=(640, 640))
        _blob, scale, pad, _orig = preprocessed
        norm_corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        real_kps, _ = CourtDetectorONNX.from_manual_corners(norm_corners, 1280, 720)
        walkway_kps, _ = CourtDetectorONNX.from_manual_corners(
            [[0.01, 0.15], [0.12, 0.15], [0.14, 0.55], [0.02, 0.55]], 1280, 720
        )
        player_boxes = [
            [470.0, 220.0, 520.0, 310.0],
            [720.0, 220.0, 770.0, 310.0],
            [360.0, 480.0, 430.0, 620.0],
            [820.0, 480.0, 890.0, 620.0],
        ]

        fake_sess = _FakePoseSession(scale, pad)
        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: fake_sess
            detector = CourtDetectorONNX("fake_court.onnx", conf=0.50, ema_alpha=0.35)
        finally:
            onnx_detectors.create_ort_session = orig_create

        fake_sess.next_pts = real_kps.copy()
        for step in range(1, 5):
            kps, H = detector.get_keypoints_and_homography(
                frame, preprocessed=preprocessed, player_boxes=player_boxes
            )
            self.assertIsNotNone(H)
            self.assertIsNotNone(kps)
            self.assertTrue(detector.last_detection_fresh)
            if step <= 3:
                self.assertAlmostEqual(detector._active_ema_alpha, 0.35, places=5)
            else:
                self.assertAlmostEqual(detector._active_ema_alpha, 0.12, places=5)
        self.assertGreaterEqual(detector._stable_hits, 4)

        # Hallucinated walkway with 0 players inside gets rejected via _fallback without advancing _stable_hits
        prev_stable = detector._stable_hits
        fake_sess.next_pts = walkway_kps.copy()
        kps_fb, H_fb = detector.get_keypoints_and_homography(
            frame, preprocessed=preprocessed, player_boxes=player_boxes
        )
        self.assertIsNotNone(H_fb)
        self.assertFalse(detector.last_detection_fresh)
        self.assertEqual(detector._stable_hits, prev_stable)

        # Large camera pan (>= 45 px mean keypoint shift) resets _stable_hits to 0
        fake_sess.next_pts = real_kps.copy() + np.array([120.0, 0.0], dtype=np.float32)
        shifted_players = [[b[0] + 120.0, b[1], b[2] + 120.0, b[3]] for b in player_boxes]
        kps_pan, H_pan = detector.get_keypoints_and_homography(
            frame, preprocessed=preprocessed, player_boxes=shifted_players
        )
        self.assertIsNotNone(H_pan)
        self.assertIsNotNone(kps_pan)
        self.assertTrue(detector.last_detection_fresh)
        self.assertEqual(detector._stable_hits, 0)

    def test_ball_tracker_rejects_adjacent_court_and_keeps_high_lob(self) -> None:
        norm_corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        _kps, real_H = CourtDetectorONNX.from_manual_corners(norm_corners, 1280, 720)
        inv_H = np.linalg.inv(real_H)

        def _img_pt_for_canon(cx: float, cy: float) -> tuple:
            pt = np.array([[[cx, cy]]], dtype=np.float32)
            out = cv2.perspectiveTransform(pt, inv_H)[0][0]
            return float(out[0]), float(out[1])

        def _make_ball_output(dets: list, blob_scale: float, blob_pad: tuple) -> np.ndarray:
            out = np.zeros((1, 5, 33600), dtype=np.float32)
            pad_x, pad_y = blob_pad
            for idx, (ix, iy, conf) in enumerate(dets):
                out[0, 0, idx] = ix * blob_scale + pad_x
                out[0, 1, idx] = iy * blob_scale + pad_y
                out[0, 2, idx] = 14.0 * blob_scale
                out[0, 3, idx] = 14.0 * blob_scale
                out[0, 4, idx] = conf
            return out

        next_dets = []

        class _FakeBallSession:
            def get_inputs(self):
                return [_FakeInput([1, 3, 1280, 1280])]

            def get_providers(self):
                return ["CPUExecutionProvider"]

            def run(self, _outputs, _feeds):
                return [_make_ball_output(next_dets, scale, pad)]

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        blob, scale, pad, orig_size = prepare_blob(frame, new_shape=(1280, 1280))
        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: _FakeBallSession()
            tracker = BallTrackerONNX("fake_1280.onnx", conf=0.15)

            # 1) Single detection on adjacent left court (canon_x = -250) -> rejected (None)
            left_x, left_y = _img_pt_for_canon(-250.0, 440.0)
            next_dets = [(left_x, left_y, 0.88)]
            self.assertIsNone(tracker.detect_preprocessed(blob, scale, pad, orig_size, H=real_H))

            # 2) Adjacent court higher confidence + our court lower confidence -> picks our court
            our_x, our_y = _img_pt_for_canon(200.0, 440.0)
            next_dets = [(left_x, left_y, 0.92), (our_x, our_y, 0.40)]
            chosen = tracker.detect_preprocessed(blob, scale, pad, orig_size, H=real_H)
            self.assertIsNotNone(chosen)
            proj = tracker.project_ball(chosen, real_H)
            self.assertIsNotNone(proj)
            self.assertAlmostEqual(proj[0], 200.0, delta=10.0)

            # 3) High lob projecting behind far baseline inside horizontal corridor -> kept
            lob_x, lob_y = _img_pt_for_canon(200.0, -250.0)
            next_dets = [(lob_x, lob_y, 0.65)]
            lob_box = tracker.detect_preprocessed(blob, scale, pad, orig_size, H=real_H)
            self.assertIsNotNone(lob_box)
            lob_proj = tracker.project_ball(lob_box, real_H)
            self.assertIsNotNone(lob_proj)
            self.assertAlmostEqual(lob_proj[0], 200.0, delta=15.0)
        finally:
            onnx_detectors.create_ort_session = orig_create

    def test_ball_tracker_diagonal_camera_keeps_airborne_ball_above_court(self) -> None:
        diag_corners = [[0.59, 0.52], [0.77, 0.53], [0.47, 0.89], [0.18, 0.67]]
        _kps, diag_H = CourtDetectorONNX.from_manual_corners(diag_corners, 1280, 720)
        is_diag, bounds = BallTrackerONNX._classify_camera_and_court_bounds(diag_H)
        self.assertTrue(is_diag)
        self.assertIsNotNone(bounds)

        def _make_ball_output(dets: list, blob_scale: float, blob_pad: tuple) -> np.ndarray:
            out = np.zeros((1, 5, 33600), dtype=np.float32)
            pad_x, pad_y = blob_pad
            for idx, (ix, iy, conf) in enumerate(dets):
                out[0, 0, idx] = ix * blob_scale + pad_x
                out[0, 1, idx] = iy * blob_scale + pad_y
                out[0, 2, idx] = 14.0 * blob_scale
                out[0, 3, idx] = 14.0 * blob_scale
                out[0, 4, idx] = conf
            return out

        next_dets = []

        class _FakeBallSession:
            def get_inputs(self):
                return [_FakeInput([1, 3, 1280, 1280])]

            def get_providers(self):
                return ["CPUExecutionProvider"]

            def run(self, _outputs, _feeds):
                return [_make_ball_output(next_dets, scale, pad)]

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        blob, scale, pad, orig_size = prepare_blob(frame, new_shape=(1280, 1280))
        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: _FakeBallSession()
            tracker = BallTrackerONNX("fake_1280.onnx", conf=0.15)

            # Airborne ball high above center of diagonal court -> projects far sideways in flat-ground x,
            # yet sits cleanly inside the court's 2D horizontal image span -> MUST be kept!
            air_x, air_y = 600.0, 220.0
            proj_air = tracker.project_ball([air_x - 7, air_y - 7, air_x + 7, air_y + 7], diag_H)
            self.assertIsNotNone(proj_air)
            self.assertTrue(proj_air[0] < -110.0 or proj_air[0] > 510.0)
            next_dets = [(air_x, air_y, 0.80)]
            self.assertIsNotNone(tracker.detect_preprocessed(blob, scale, pad, orig_size, H=diag_H))

            # Ball far outside diagonal court's horizontal span -> MUST be rejected!
            next_dets = [(50.0, 350.0, 0.85)]
            self.assertIsNone(tracker.detect_preprocessed(blob, scale, pad, orig_size, H=diag_H))
        finally:
            onnx_detectors.create_ort_session = orig_create

    def test_model_meta_contains_yolo11n_pose(self) -> None:
        meta_path = os.path.join(MODELS_DIR, "model_meta.json")
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        self.assertIn("yolo11n_pose", meta)
        entry = meta["yolo11n_pose"]
        self.assertEqual(entry["task"], "pose")
        self.assertEqual(entry["inputs"][0]["shape"], [1, 3, 480, 640])
        self.assertEqual(entry["outputs"][0]["shape"], [1, 56, 6300])
        os.environ["ANALYTICS_ORT_DEVICE"] = "cpu"
        tracker = create_pose_tracker(MODELS_DIR)
        self.assertIsNotNone(tracker)
        self.assertEqual(tracker.input_size, (480, 640))

    def test_pose_tracker_crouch_vs_upright_and_adjacent_court_filter(self) -> None:
        norm_corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        _kps, real_H = CourtDetectorONNX.from_manual_corners(norm_corners, 1280, 720)

        def _make_person(cx: float, fy: float, knee_bend_x: float) -> dict:
            kps = np.zeros((17, 3), dtype=np.float32)
            # Shoulders (5,6), hips (11,12), knees (13,14), ankles (15,16)
            kps[5] = [cx - 18, fy - 120, 0.95]
            kps[6] = [cx + 18, fy - 120, 0.95]
            kps[11] = [cx - 14, fy - 70, 0.95]
            kps[12] = [cx + 14, fy - 70, 0.95]
            kps[13] = [cx - 14 - knee_bend_x, fy - 35, 0.95]
            kps[14] = [cx + 14 + knee_bend_x, fy - 35, 0.95]
            kps[15] = [cx - 10, fy, 0.95]
            kps[16] = [cx + 10, fy, 0.95]
            return {"conf": 0.9, "box": [cx - 30, fy - 140, cx + 30, fy], "kps": kps}

        # 1) Crouched athletic on-court player (knee bend ~125 deg)
        crouch_det = _make_person(640.0, 520.0, knee_bend_x=22.0)
        summary_c, _ = PlayerPoseTrackerONNX.summarize_poses_on_court([crouch_det], real_H, 1.0)
        self.assertEqual(summary_c["n_players"], 1)
        self.assertEqual(summary_c["n_athletic"], 1)
        self.assertFalse(summary_c["pose_dead"])
        self.assertLess(summary_c["min_knee_deg"], 154.0)

        # 2) Upright idle on-court player (straight legs ~180 deg)
        upright_det = _make_person(640.0, 520.0, knee_bend_x=0.0)
        summary_u, _ = PlayerPoseTrackerONNX.summarize_poses_on_court([upright_det], real_H, 2.0)
        self.assertEqual(summary_u["n_players"], 1)
        self.assertEqual(summary_u["n_athletic"], 0)
        self.assertTrue(summary_u["pose_dead"])

        # 3) Off-court adjacent player (left edge x=40px) -> filtered out
        adj_det = _make_person(40.0, 420.0, knee_bend_x=22.0)
        summary_a, _ = PlayerPoseTrackerONNX.summarize_poses_on_court([adj_det], real_H, 3.0)
        self.assertEqual(summary_a["n_players"], 0)

    def test_pose_tracker_missing_knees_never_fabricates_pose_dead(self) -> None:
        norm_corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        _kps, real_H = CourtDetectorONNX.from_manual_corners(norm_corners, 1280, 720)
        kps = np.zeros((17, 3), dtype=np.float32)
        cx, fy = 640.0, 520.0
        kps[5] = [cx - 18, fy - 120, 0.95]
        kps[6] = [cx + 18, fy - 120, 0.95]
        kps[11] = [cx - 14, fy - 70, 0.95]
        kps[12] = [cx + 14, fy - 70, 0.95]
        # Knees (13, 14) occluded/missing (conf = 0.0)
        kps[15] = [cx - 10, fy, 0.95]
        kps[16] = [cx + 10, fy, 0.95]
        det = {"conf": 0.9, "box": [cx - 30, fy - 140, cx + 30, fy], "kps": kps}
        summary, _ = PlayerPoseTrackerONNX.summarize_poses_on_court([det], real_H, 1.0)
        self.assertEqual(summary["n_players"], 1)
        self.assertEqual(summary["n_upright"], 0)
        self.assertFalse(summary["pose_dead"])

    def test_ball_tracker_blacklists_static_banner_hotspot_and_picks_real_ball(self) -> None:
        diag_corners = [[0.29, 0.26], [0.50, 0.24], [0.92, 0.65], [0.34, 0.91]]
        _kps, diag_H = CourtDetectorONNX.from_manual_corners(diag_corners, 1280, 720)
        inv_H = np.linalg.inv(diag_H)

        def _img_pt_for_canon(cx: float, cy: float) -> tuple:
            pt = np.array([[[cx, cy]]], dtype=np.float32)
            out = cv2.perspectiveTransform(pt, inv_H)[0][0]
            return float(out[0]), float(out[1])

        def _make_ball_output(dets: list, blob_scale: float, blob_pad: tuple) -> np.ndarray:
            out = np.zeros((1, 5, 33600), dtype=np.float32)
            pad_x, pad_y = blob_pad
            for idx, (ix, iy, conf) in enumerate(dets):
                out[0, 0, idx] = ix * blob_scale + pad_x
                out[0, 1, idx] = iy * blob_scale + pad_y
                out[0, 2, idx] = 14.0 * blob_scale
                out[0, 3, idx] = 14.0 * blob_scale
                out[0, 4, idx] = conf
            return out

        next_dets = []

        class _FakeBallSession:
            def get_inputs(self):
                return [_FakeInput([1, 3, 1280, 1280])]

            def get_providers(self):
                return ["CPUExecutionProvider"]

            def run(self, _outputs, _feeds):
                return [_make_ball_output(next_dets, scale, pad)]

        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        blob, scale, pad, orig_size = prepare_blob(frame, new_shape=(1280, 1280))
        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: _FakeBallSession()
            tracker = BallTrackerONNX("fake_1280.onnx", conf=0.15)
            # Feed 52 frames with high-conf (0.85) static banner dot at (930, 6) + moving real ball (0.45)
            chosen_after = None
            for f_idx in range(55):
                real_x, real_y = _img_pt_for_canon(200.0, 200.0 + (f_idx % 20) * 25.0)
                # Static banner at (930, 6) + moving real ball on court
                next_dets = [(930.0 + (f_idx % 3) - 1.0, 6.0, 0.85), (real_x, real_y, 0.45)]
                box = tracker.detect_preprocessed(blob, scale, pad, orig_size, H=diag_H)
                if f_idx == 54:
                    chosen_after = (box, real_x, real_y)
            self.assertGreaterEqual(len(tracker._static_blacklist), 1)
            self.assertIsNotNone(chosen_after[0])
            cx_chosen = 0.5 * (chosen_after[0][0] + chosen_after[0][2])
            cy_chosen = 0.5 * (chosen_after[0][1] + chosen_after[0][3])
            self.assertAlmostEqual(cx_chosen, chosen_after[1], delta=15.0)
            self.assertAlmostEqual(cy_chosen, chosen_after[2], delta=15.0)
        finally:
            onnx_detectors.create_ort_session = orig_create

    def test_ball_tracker_court_roi_zoom_maps_bbox_to_full_frame(self) -> None:
        # Wide frame (1280x720) where court sits in center (~35% area) -> Court-ROI zoom activates
        wide_corners = [[0.41, 0.25], [0.59, 0.25], [0.72, 0.78], [0.28, 0.78]]
        _kps, wide_H = CourtDetectorONNX.from_manual_corners(wide_corners, 1280, 720)
        roi = BallTrackerONNX._compute_court_roi(wide_H, 1280, 720)
        self.assertIsNotNone(roi)
        rx1, ry1, rx2, ry2 = roi
        self.assertGreater(rx1, 100)
        self.assertLess((rx2 - rx1) * (ry2 - ry1), 0.78 * 1280 * 720)

        # Place fake ball at full-frame (640, 360) -> inside crop at (640 - rx1, 360 - ry1)
        crop_w, crop_h = rx2 - rx1, ry2 - ry1
        _, crop_scale, crop_pad, _ = prepare_blob(np.zeros((crop_h, crop_w, 3), dtype=np.uint8), new_shape=(640, 640))

        class _FakeRoiSession:
            def get_inputs(self):
                return [_FakeInput([1, 3, 640, 640])]

            def get_providers(self):
                return ["CPUExecutionProvider"]

            def run(self, _outputs, _feeds):
                out = np.zeros((1, 5, 8400), dtype=np.float32)
                bx = (640.0 - rx1) * crop_scale + crop_pad[0]
                by = (360.0 - ry1) * crop_scale + crop_pad[1]
                out[0, :, 0] = [bx, by, 14.0 * crop_scale, 14.0 * crop_scale, 0.80]
                return [out]

        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: _FakeRoiSession()
            tracker = BallTrackerONNX("fake_640.onnx", conf=0.15)
            frame = np.zeros((720, 1280, 3), dtype=np.uint8)
            bbox, proj = tracker.process_and_project(frame, wide_H)
            self.assertIsNotNone(bbox)
            self.assertIsNotNone(proj)
            cx = 0.5 * (bbox[0] + bbox[2])
            cy = 0.5 * (bbox[1] + bbox[3])
            self.assertAlmostEqual(cx, 640.0, delta=4.0)
            self.assertAlmostEqual(cy, 360.0, delta=4.0)
        finally:
            onnx_detectors.create_ort_session = orig_create

    def test_ball_tracker_trajectory_continuity_prefers_in_flight_ball_over_distractor(self) -> None:
        corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        _kps, real_H = CourtDetectorONNX.from_manual_corners(corners, 1280, 720)
        frame = np.zeros((720, 1280, 3), dtype=np.uint8)
        blob, scale, pad, orig_size = prepare_blob(frame, new_shape=(640, 640))
        next_dets = []

        class _FakeTrajSession:
            def get_inputs(self):
                return [_FakeInput([1, 3, 640, 640])]

            def get_providers(self):
                return ["CPUExecutionProvider"]

            def run(self, _outputs, _feeds):
                out = np.zeros((1, 5, 8400), dtype=np.float32)
                for idx, (ix, iy, conf) in enumerate(next_dets):
                    out[0, :, idx] = [ix * scale + pad[0], iy * scale + pad[1], 14.0 * scale, 14.0 * scale, conf]
                return [out]

        orig_create = onnx_detectors.create_ort_session
        try:
            onnx_detectors.create_ort_session = lambda _path: _FakeTrajSession()
            tracker = BallTrackerONNX("fake_640.onnx", conf=0.15)
            # Frame 1 & 2: ball flying steadily left-to-right across mid-court
            next_dets = [(520.0, 420.0, 0.50)]
            tracker.detect_preprocessed(blob, scale, pad, orig_size, H=real_H)
            next_dets = [(545.0, 420.0, 0.50)]
            tracker.detect_preprocessed(blob, scale, pad, orig_size, H=real_H)
            # Frame 3: continuing ball at (570, 420, conf=0.35) vs far-away higher-conf distractor (860, 260, conf=0.48)
            next_dets = [(860.0, 260.0, 0.48), (570.0, 420.0, 0.35)]
            box = tracker.detect_preprocessed(blob, scale, pad, orig_size, H=real_H)
            self.assertIsNotNone(box)
            cx = 0.5 * (box[0] + box[2])
            self.assertAlmostEqual(cx, 570.0, delta=6.0)
        finally:
            onnx_detectors.create_ort_session = orig_create

    def test_pose_tracker_detects_near_player_turned_away_and_caps_adjacent_court(self) -> None:
        corners = [[0.25, 0.25], [0.75, 0.25], [0.90, 0.90], [0.10, 0.90]]
        _kps, real_H = CourtDetectorONNX.from_manual_corners(corners, 1280, 720)

        def _make_near(cx: float, fy: float, facing_cam: bool) -> dict:
            kps = np.zeros((17, 3), dtype=np.float32)
            kps[0] = [cx, fy - 135, 0.90 if facing_cam else 0.05]
            # Facing camera -> left shoulder (5) is on image-RIGHT of right shoulder (6)
            if facing_cam:
                kps[5] = [cx + 22, fy - 115, 0.95]
                kps[6] = [cx - 22, fy - 115, 0.95]
            else:
                kps[5] = [cx - 22, fy - 115, 0.95]
                kps[6] = [cx + 22, fy - 115, 0.95]
            kps[11] = [cx - 14, fy - 65, 0.95]
            kps[12] = [cx + 14, fy - 65, 0.95]
            kps[13] = [cx - 14, fy - 32, 0.95]
            kps[14] = [cx + 14, fy - 32, 0.95]
            kps[15] = [cx - 10, fy, 0.95]
            kps[16] = [cx + 10, fy, 0.95]
            return {"conf": 0.9, "box": [cx - 30, fy - 140, cx + 30, fy], "kps": kps}

        # Two near players turned away facing camera + 1 extra sideline player -> capped to 2 and flagged turned_away
        dets = [_make_near(520.0, 600.0, True), _make_near(740.0, 600.0, True), _make_near(1160.0, 600.0, False)]
        summary, _ = PlayerPoseTrackerONNX.summarize_poses_on_court(dets, real_H, 5.0)
        self.assertEqual(summary["n_players"], 2)
        self.assertEqual(summary["n_turned_away"], 2)
        self.assertTrue(summary["pose_turned_away"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
