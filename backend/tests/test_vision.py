import time

import cv2
import numpy as np
import pytest

from backend.app.main import Station
from backend.app.vision import Calibration, DICTIONARY, detect_frame, marker_png


def jpeg(x=None, y=None):
    frame = np.full((480, 640), 255, dtype=np.uint8)
    if x is not None:
        frame[y-36:y+36, x-36:x+36] = cv2.aruco.generateImageMarker(DICTIONARY, 0, 72)
    return cv2.imencode(".jpg", frame)[1].tobytes()


def config(points=None):
    return Calibration(points=points or [(0, 0), (1, 0), (1, 1), (0, 1)],
                       width_m=1.0, height_m=1.0, frame_width=640, frame_height=480)


def test_cv_pipeline_boundary_and_lost_marker(monkeypatch):
    now = 10.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    station = Station()
    station.vision.calibrate(config())
    station.indoor_fence = {"x_m": .5, "y_m": .5, "radius_m": .15}
    station.observe_camera(detect_frame(jpeg(320, 240)))
    assert station.vision.state()["position"] == pytest.approx({"x_m": .5, "y_m": .5}, abs=.003)
    for _ in range(3):
        now += .24
        station.observe_camera(detect_frame(jpeg(485, 240)))
    assert station.events[0]["source"] == "camera"
    assert station.events[0]["evidence"]["distance_m"] == pytest.approx(.26)
    assert "lat" not in station.events[0]["evidence"]["position"]
    now += 1.1
    assert station.state()["vision"]["status"] == "lost"
    assert station.state()["vision"]["position"] is None
    for _ in range(3):
        now += .24
        station.observe_camera(detect_frame(jpeg(320, 240)))
    assert [e["type"] for e in station.events] == ["return", "boundary"]
    station.observe_camera(detect_frame(jpeg()))
    assert station.state()["vision"]["position"] is None


def test_invalid_calibration_and_printable_marker():
    station = Station()
    with pytest.raises(ValueError):
        station.vision.calibrate(config([(0,0),(1,1),(1,0),(0,1)]))
    assert marker_png().startswith(b"\x89PNG")


def test_two_measured_checkpoints_detect_bias_and_expire(monkeypatch):
    now = 10.
    monkeypatch.setattr(time, "monotonic", lambda: now)
    vision = Station().vision
    vision.calibrate(config())
    for x,y,reference in [(320,240,"center"),(160,360,"quarter")]:
        for _ in range(8):
            now += .15
            vision.observe(detect_frame(jpeg(x,y)))
        assert vision.check_reference(reference)["within_tolerance"]
    assert not vision.check_reference("center")["within_tolerance"]
    now += 1.2
    with pytest.raises(ValueError):
        vision.check_reference("quarter")
    vision.observe(detect_frame(jpeg(160,360)))
    with pytest.raises(ValueError):
        vision.check_reference("quarter")


def test_rotated_corner_order_rejected():
    with pytest.raises(ValueError):
        Station().vision.calibrate(config([(1,0),(1,1),(0,1),(0,0)]))


def test_oblique_surface_with_soft_focus_recovers_quarter_reference():
    flat = cv2.imdecode(np.frombuffer(jpeg(160,360), np.uint8), cv2.IMREAD_GRAYSCALE)
    source = np.float32([[0,0],[640,0],[640,480],[0,480]])
    corners = np.float32([[118,93],[540,54],[603,402],[38,437]])
    view = cv2.warpPerspective(flat, cv2.getPerspectiveTransform(source,corners),
                               (640,480), borderValue=180)
    view = cv2.GaussianBlur(view,(3,3),.8)
    vision = Station().vision
    vision.calibrate(config((corners / [640,480]).tolist()))
    point = vision.observe(detect_frame(cv2.imencode(".jpg",view)[1].tobytes()))
    assert point == pytest.approx({"x_m":.25,"y_m":.25}, abs=.01)
