"""Pair features of the two ReaderNet ordering heads.

This is the reference for `frontend/src/workers/detection.worker.js`
(`panelPairFeatures`, `bubblePairFeatures`, `chooseAssignmentDetailed`): any
change here must be mirrored there. `feature_parity.mjs` runs the worker functions and
pins their output in `fixtures/feature_parity.json`. Coordinates are page-normalized.
"""

from __future__ import annotations

import math

import numpy as np

PANEL_FEATURES = 96
BUBBLE_FEATURES = 102
EPSILON = 1e-6


def canonical_polygon(points, width: float, height: float) -> np.ndarray:
    """Normalize four points, sort them clockwise, start at the top-left one."""
    polygon = [
        (min(max(x, 0), width) / max(1, width), min(max(y, 0), height) / max(1, height))
        for x, y in points
    ]
    if len(polygon) != 4:
        raise ValueError("A panel polygon must have exactly four points")
    cx = sum(p[0] for p in polygon) / 4
    cy = sum(p[1] for p in polygon) / 4
    polygon.sort(key=lambda p: math.atan2(p[1] - cy, p[0] - cx))
    start = min(range(4), key=lambda i: polygon[i][0] + polygon[i][1])
    return np.asarray(polygon[start:] + polygon[:start], dtype=np.float64)


def box_polygon(box, width: float, height: float) -> np.ndarray:
    """The browser only has detector boxes, seen as four-point polygons."""
    x, y, w, h = box
    return canonical_polygon([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], width, height)


def polygon_area(polygon: np.ndarray) -> float:
    x, y = polygon[:, 0], polygon[:, 1]
    return float(abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) * 0.5)


def polygon_descriptor(polygon: np.ndarray) -> np.ndarray:
    """22 values: points, center, min, max, size, area, ratio, edge slants."""
    low, high = polygon.min(axis=0), polygon.max(axis=0)
    size = high - low
    return np.concatenate([
        polygon.ravel(), polygon.mean(axis=0), low, high, size,
        [
            polygon_area(polygon), size[0] / max(size[1], EPSILON),
            polygon[1, 1] - polygon[0, 1], polygon[2, 1] - polygon[3, 1],
            polygon[3, 0] - polygon[0, 0], polygon[2, 0] - polygon[1, 0],
        ],
    ])


def _overlap(a0, a1, b0, b1, size_a, size_b) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0)) / max(min(size_a, size_b), EPSILON)


def panel_pair_features(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """96 features telling whether canonical panel `a` is read before `b`."""
    da, db = polygon_descriptor(a), polygon_descriptor(b)
    diff = da - db
    dx, dy = diff[8], diff[9]
    return np.concatenate([
        da, db, diff, np.abs(diff),
        [
            dx, dy, abs(dx), abs(dy),
            _overlap(da[10], da[12], db[10], db[12], da[14], db[14]),
            _overlap(da[11], da[13], db[11], db[13], da[15], db[15]),
            float(dx > 0), float(dy < 0),
        ],
    ])


def bubble_descriptor(box, panel: np.ndarray, width: float, height: float) -> np.ndarray:
    """18 values: page-relative box then panel-relative box."""
    x, y, w, h = box
    x1, y1, x2, y2 = x / width, y / height, (x + w) / width, (y + h) / height
    cx, cy, bw, bh = (x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1
    low = panel.min(axis=0)
    pw, ph = np.maximum(panel.max(axis=0) - low, EPSILON)
    return np.asarray([
        x1, y1, x2, y2, cx, cy, bw, bh, bw * bh, bw / max(bh, EPSILON),
        (x1 - low[0]) / pw, (y1 - low[1]) / ph, (x2 - low[0]) / pw, (y2 - low[1]) / ph,
        (cx - low[0]) / pw, (cy - low[1]) / ph, bw / pw, bh / ph,
    ])


def bubble_pair_features(a, b, panel: np.ndarray, width: float, height: float) -> np.ndarray:
    """102 features telling whether bubble box `a` is read before `b` in `panel`."""
    da, db = (bubble_descriptor(box, panel, width, height) for box in (a, b))
    diff = da - db
    dx, dy = diff[4], diff[5]
    return np.concatenate([
        da, db, diff, np.abs(diff), polygon_descriptor(panel),
        [
            dx, dy, abs(dx), abs(dy),
            _overlap(da[0], da[2], db[0], db[2], da[6], db[6]),
            _overlap(da[1], da[3], db[1], db[3], da[7], db[7]),
            float(dx > 0), float(dy < 0),
        ],
    ])


def signed_distance(point, polygon: np.ndarray) -> float:
    """Distance to the polygon border, positive inside."""
    px, py = point
    inside, distance = False, math.inf
    for index in range(len(polygon)):
        ax, ay = polygon[index - 1]
        bx, by = polygon[index]
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        t = min(1.0, max(0.0, ((px - ax) * dx + (py - ay) * dy) / length)) if length > 0 else 0.0
        distance = min(distance, math.hypot(px - (ax + t * dx), py - (ay + t * dy)))
        if (ay > py) != (by > py) and px < (bx - ax) * (py - ay) / (by - ay) + ax:
            inside = not inside
    return distance if inside or distance <= 1e-9 else -distance


def assign_bubble(box, panels: list[np.ndarray], width: float, height: float) -> tuple[int, str]:
    """Panel index of a bubble: smallest panel containing its center, else nearest border."""
    x, y, w, h = box
    center = ((x + w / 2) / width, (y + h / 2) / height)
    distances = [signed_distance(center, panel) for panel in panels]
    containing = [index for index, value in enumerate(distances) if value >= 0]
    if len(containing) == 1:
        return containing[0], "center_inside"
    if containing:
        return min(containing, key=lambda i: (polygon_area(panels[i]), i)), "smallest_containing"
    return max(range(len(panels)), key=lambda i: (distances[i], -i)), "nearest_boundary"
