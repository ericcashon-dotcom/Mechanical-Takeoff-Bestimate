"""Generator-side sanity check: does every truth point sit on its mark in the
pixels we are about to encode?

This is a fail-fast guard inside the generator. It is NOT the verification:
verify.py re-does the measurement from the finished files with independent
decoders and its own code, and imports nothing from this package.
"""

from __future__ import annotations

import math

import numpy as np
from PIL import Image

# The generator refuses to write a page whose marks are further than this from
# their truth points BEFORE encoding (verify.py allows 1.5 px after decoding).
GENERATOR_LIMIT_PX = 1.0


def _window(im: Image.Image, x: float, y: float, half: int) -> tuple[np.ndarray, int, int] | None:
    x0, y0 = int(math.floor(x)) - half, int(math.floor(y)) - half
    x1, y1 = x0 + 2 * half + 1, y0 + 2 * half + 1
    if x0 < 0 or y0 < 0 or x1 > im.width or y1 > im.height:
        return None
    return np.asarray(im.crop((x0, y0, x1, y1)).convert("L"), dtype=np.float64), x0, y0


def mark_centre(im: Image.Image, x: float, y: float, clear_r_px: float) -> tuple[float, float] | None:
    """Centre of symmetry of the ink inside the mark's clear disc.

    Iterated disc centroid: take the ink-weighted centroid inside a disc
    centred on the current estimate, move there, repeat. For a point-symmetric
    mark the fixed point is its centre. Returns None if there is no ink.
    """
    R = clear_r_px - 2.5
    if R < 3:
        raise ValueError("mark too small to measure")
    win = _window(im, x, y, int(math.ceil(clear_r_px)) + 4)
    if win is None:
        return None
    gray, ox, oy = win
    # Ink weight LINEAR in grey level between the local paper and ink levels. Linear matters: an
    # anti-aliased edge pixel must count in proportion to its coverage or the centre shifts by up
    # to ~0.1 px with the sub-pixel phase.
    paper, ink = float(np.percentile(gray, 90)), float(np.percentile(gray, 2))
    if paper - ink < 40.0:
        return None
    wt_all = np.clip((paper - gray) / (paper - ink), 0.0, 1.0)
    h, w = gray.shape
    cx, cy = x - ox, y - oy
    px = np.arange(w) + 0.5
    py = np.arange(h) + 0.5
    X, Y = np.meshgrid(px, py)
    for _ in range(200):
        # soft-edged disc window: a hard pixel mask would pull the result towards the pixel lattice
        wt = wt_all * np.clip(R + 0.5 - np.sqrt((X - cx) ** 2 + (Y - cy) ** 2), 0.0, 1.0)
        m = wt.sum()
        if m < 2.0:
            return None
        nx, ny = (wt * X).sum() / m, (wt * Y).sum() / m
        moved = math.hypot(nx - cx, ny - cy)
        cx, cy = nx, ny
        if moved < 1e-4:
            break
    return cx + ox, cy + oy


def check_marks(im: Image.Image, points: list[tuple[str, float, float, float]]) -> dict:
    """points: (name, x, y, clear radius) in pixel coordinates of `im`.
    Returns error statistics; raises if a mark is missing."""
    errs = []
    worst = ("", 0.0)
    sx = sy = 0.0
    for name, x, y, r in points:
        c = mark_centre(im, x, y, r)
        if c is None:
            raise AssertionError(f"truth point {name}: no mark found at ({x:.2f}, {y:.2f})")
        dx, dy = c[0] - x, c[1] - y
        e = math.hypot(dx, dy)
        errs.append(e)
        sx += dx
        sy += dy
        if e > worst[1]:
            worst = (name, e)
    n = max(1, len(errs))
    return {"n": len(errs), "maxErrPx": max(errs) if errs else 0.0, "worst": worst[0],
            "meanDxPx": sx / n, "meanDyPx": sy / n,
            "rmsErrPx": math.sqrt(sum(e * e for e in errs) / n)}
