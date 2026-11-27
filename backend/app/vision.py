"""ArUco coordinates on a calibrated flat surface, measured in metres."""

import time
from collections import deque

import cv2
import numpy as np
from pydantic import BaseModel, Field


class Calibration(BaseModel):
    points: list[tuple[float, float]] = Field(min_length=4, max_length=4)
    width_m: float = Field(gt=0.05, le=30)
    height_m: float = Field(gt=0.05, le=30)
    frame_width: int = Field(ge=160, le=1280)
    frame_height: int = Field(ge=120, le=1280)


DICTIONARY = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
MARKER_ID = 0


def marker_png() -> bytes:
    code = cv2.aruco.generateImageMarker(DICTIONARY, MARKER_ID, 480)
    padded = cv2.copyMakeBorder(code, 80, 80, 80, 80, cv2.BORDER_CONSTANT, value=255)
    return cv2.imencode(".png", padded)[1].tobytes()


def detect_frame(jpeg: bytes) -> tuple[int, int, tuple[float, float] | None, float | None]:
    if not 0 < len(jpeg) <= 350_000:
        raise ValueError("Размер JPEG должен быть до 350 КБ")
    frame = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_GRAYSCALE)
    if frame is None or max(frame.shape) > 1280 or min(frame.shape) < 120:
        raise ValueError("Не удалось прочитать кадр камеры")
    height, width = frame.shape
    corners, ids, _ = cv2.aruco.ArucoDetector(DICTIONARY).detectMarkers(frame)
    matches = [i for i, tag in enumerate(ids.flatten()) if tag == MARKER_ID] if ids is not None else []
    if len(matches) != 1:
        return width, height, None, None
    quad = corners[matches[0]].reshape(4, 2)
    # The intersection of the diagonals stays centered under perspective.
    a, b, c, d = np.column_stack((quad, np.ones(4)))
    center = np.cross(np.cross(a, c), np.cross(b, d))
    size = float(np.sqrt(cv2.contourArea(quad)))
    shortest_edge = np.linalg.norm(quad - np.roll(quad, 1, axis=0), axis=1).min()
    if abs(center[2]) < 1e-8 or size < 16 or shortest_edge < 12:
        return width, height, None, None
    x, y = center[:2] / center[2]
    return width, height, (float(x), float(y)), size


class Vision:
    def __init__(self):
        self.transform = None
        self.calibration = None
        self.point = None
        self.pixel = None
        self.size = None
        self.last_at = None
        self.generation = 0
        self.seq = 0
        self.recent = deque(maxlen=8)

    def clear(self):
        self.generation += 1
        self.transform = self.calibration = None
        self.point = self.pixel = self.size = self.last_at = None
        self.recent.clear()

    def calibrate(self, config: Calibration):
        corners = np.asarray(config.points, dtype=np.float32)
        if not np.isfinite(corners).all() or (corners < 0).any() or (corners > 1).any():
            raise ValueError("Выберите четыре точки внутри кадра")
        if not cv2.isContourConvex(corners) or cv2.contourArea(corners, oriented=True) < 0.015:
            raise ValueError("Выберите углы по часовой стрелке, начиная с верхнего левого")
        tl, tr, br, bl = corners
        if (tl[1]+tr[1] >= bl[1]+br[1] or tl[0]+bl[0] >= tr[0]+br[0]):
            raise ValueError("Сначала верхний левый угол, затем верхний правый, нижний правый и нижний левый")
        target = np.float32([[0, config.height_m], [config.width_m, config.height_m],
                             [config.width_m, 0], [0, 0]])
        transform = cv2.getPerspectiveTransform(corners, target)
        if not np.isfinite(transform).all() or abs(np.linalg.det(transform)) < 1e-10:
            raise ValueError("Калибровочная область вырождена")
        self.clear()
        self.transform, self.calibration = transform, config

    def observe(self, measurement):
        width, height, pixel, size = measurement
        now = time.monotonic()
        if self.last_at is None or now - self.last_at >= 1:
            self.recent.clear()
        self.last_at = now
        self.seq += 1
        self.pixel = [pixel[0] / width, pixel[1] / height] if pixel else None
        self.size = size
        self.point = None
        if self.calibration and (width, height) != (self.calibration.frame_width, self.calibration.frame_height):
            self.clear()
            raise ValueError("Размер кадра изменился. Повторите калибровку")
        if self.pixel is None or self.transform is None:
            self.recent.clear()
            return None
        position = cv2.perspectiveTransform(np.float32([[self.pixel]]), self.transform)[0, 0]
        x, y = map(float, position)
        if 0 <= x <= self.calibration.width_m and 0 <= y <= self.calibration.height_m:
            self.point = {"x_m": x, "y_m": y}
            self.recent.append((now, x, y))
        else:
            self.recent.clear()
        return self.point

    def check_reference(self, reference):
        if not self.calibration or self.state()["status"] != "tracked":
            raise ValueError("Положите центр маркера на контрольную отметку")
        if self.reference_samples() < 8:
            raise ValueError("Удерживайте маркер неподвижно до получения восьми свежих кадров")
        fx, fy = {"center": (.5, .5), "quarter": (.25, .25)}[reference]
        target = np.array([fx*self.calibration.width_m, fy*self.calibration.height_m])
        errors = [float(np.linalg.norm(np.array([x,y]) - target)) for _,x,y in self.recent]
        return {"reference":reference, "count":len(errors), "max_error_m":max(errors),
                "within_tolerance":max(errors) <= .02, "tolerance_m":.02}

    def reference_samples(self):
        now = time.monotonic()
        return sum(now - t < 3 for t, _, _ in self.recent)

    def state(self):
        age = None if self.last_at is None else int((time.monotonic() - self.last_at) * 1000)
        fresh = age is not None and age < 1000
        status = "uncalibrated" if self.calibration is None else "lost"
        if self.calibration and fresh and self.pixel:
            status = "tracked" if self.point else "outside_plane"
        return {"status": status, "age_ms": age, "reference_samples":self.reference_samples() if fresh else 0,
                "calibration": self.calibration.model_dump() if self.calibration else None,
                "pixel": self.pixel if fresh else None, "size_px": self.size if fresh else None,
                "position": self.point if fresh else None}
