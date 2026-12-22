"""turn each rebuilt atlas the way the last one faced, and keep it wide.

UMAP only means something up to rotation and reflection, and a rebuild can come
out facing any way. so a new map is lined up with the one being served, then
turned only if that leaves it a poor fit for a screen.
"""

import numpy as np

# width over height the map should fill: between a desktop window and a square
FRAME = 1.4
# a turn has to be worth at least this much size
WORTH = 0.95


def placed_before(snapshot: dict | None, ids: list[str]) -> np.ndarray:
    """each track's spot on the served map, nan for the ones it doesn't have."""
    spots = {p["id"]: (p["x"], p["y"]) for p in (snapshot or {}).get("points", [])}
    return np.array([spots.get(i, (np.nan, np.nan)) for i in ids], dtype=float)


def fit(points: np.ndarray) -> np.ndarray:
    """centred, longest side running from -1 to 1, shape kept."""
    lo, hi = points.min(axis=0), points.max(axis=0)
    return (points - (lo + hi) / 2) / max((hi - lo).max() / 2, 1e-9)


def line_up(points: np.ndarray, before: np.ndarray) -> np.ndarray:
    """rotated and mirrored so the tracks both maps share sit closest."""
    shared = ~np.isnan(before).any(axis=1)
    if shared.sum() < 3:
        return points
    a = points[shared] - points[shared].mean(axis=0)
    b = before[shared] - before[shared].mean(axis=0)
    u, _, vt = np.linalg.svd(a.T @ b)
    return points @ u @ vt


def turned(points: np.ndarray, degrees: float) -> np.ndarray:
    t = np.radians(degrees)
    return points @ np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]])


def size_in_frame(points: np.ndarray) -> float:
    width, height = np.ptp(points, axis=0)
    return float(min(FRAME / max(width, 1e-9), 1 / max(height, 1e-9)))


def steady(points: np.ndarray, before: np.ndarray) -> np.ndarray:
    points = line_up(fit(np.asarray(points, dtype=float)), before)
    turns = sorted(range(-90, 90, 3), key=abs)
    sizes = [size_in_frame(turned(points, t)) for t in turns]
    smallest = next(t for t, s in zip(turns, sizes) if s >= WORTH * max(sizes))
    return fit(turned(points, smallest))
