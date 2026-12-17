#!/usr/bin/env python3
"""Independent verification of the generated fixtures and their truth files.

    tools/fixtures/.venv/bin/python tools/fixtures/verify.py                 # everything that is present
    tools/fixtures/.venv/bin/python tools/fixtures/verify.py --quick         # the small fixtures only
    tools/fixtures/.venv/bin/python tools/fixtures/verify.py --only NAME     # one fixture (repeatable)
    tools/fixtures/.venv/bin/python tools/fixtures/verify.py --mutation-test # prove that the checks have teeth
    tools/fixtures/.venv/bin/python tools/fixtures/verify.py --require-all   # also fail if a fixture is absent
    tools/fixtures/.venv/bin/python tools/fixtures/verify.py --splash        # also measure poppler's Splash backend

Why pdftocairo and not pdftoppm as the second renderer: pdftoppm (poppler's
Splash backend) draws a full-page image of W pixels over W + 1 device pixels
at native resolution, so a mark is displaced by up to one pixel towards the
far corner. That is a property of that renderer, not of the fixtures; --splash
measures and reports it without gating on it. The cairo backend and MuPDF are
both pixel-exact.

This script deliberately imports NOTHING from the generator (fixturegen). It
reads manifest.json and the *.truth.json files, re-opens every fixture with
decoders the generator never used, and checks the truth against the pixels:

  renderer 1  MuPDF (PyMuPDF)   - page count, sizes, /Rotate, labels, filters,
                                  the displayed page rendered at native DPI,
                                  and the raw embedded image
  renderer 2  poppler (cairo)   - pdftocairo render of the displayed page,
                                  pdfimages -list for encoding and effective DPI
  own code    PNG / JPEG / TIFF header parsers for image metadata

THE central check: for every truth point, find the centre of the mark that is
actually in the pixels and require it to be within TOL_MARK_PX of the truth
coordinate, at the fixture's native resolution. Around it:

  * the mean error over a page must be near zero (a half-pixel convention slip
    moves every mark the same way and would hide inside the per-point limit);
  * the best-fit scale and rotation from truth to pixels must be nil (a scale
    or skew error far smaller than the per-point limit shows up here);
  * the drawn pipe runs and dimension lines, which a different rasteriser
    draws, must lie on the straight lines between their truth points;
  * every distance and run segment, recomputed from the truth coordinates and
    the true scale, must equal its stated feet within TOL_DISTANCE_REL, and
    every dimension label must read the same number of feet.

The tolerances below are part of the specification of the fixtures. If a check
fails, fix the generator (or, if the check itself measured the wrong thing,
fix what it measures). Do not relax a tolerance.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import zlib

TOL_MARK_PX = 1.5            # mark centre vs truth coordinate, pixels at native resolution
TOL_BIAS_PX = 0.40           # |mean error| over all marks of a page; catches a half-pixel convention slip
TOL_FIT_PX = 0.50            # best-fit scale/rotation from truth to pixels may move no point further than this
TOL_LINE_PX = 1.0            # a drawn run segment or dimension line vs the straight line between its truth points
TOL_DISTANCE_REL = 0.0002    # 0.02 %: distance recomputed from truth points and true scale vs stated feet
TOL_PAGE_PT = 0.01           # page sizes, PDF points

SPLASH = False               # --splash: also measure poppler's Splash backend (informational, never gates)

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DIR = os.path.normpath(os.path.join(HERE, "..", "..", "fixtures", "generated"))

try:
    import numpy as np
    import pymupdf
except ImportError as e:  # pragma: no cover
    print(f"error: {e}\nRun this with the fixture virtualenv: tools/fixtures/.venv/bin/python", file=sys.stderr)
    sys.exit(2)

pymupdf.TOOLS.mupdf_display_errors(False)      # we read MuPDF's warnings ourselves


# ---------------------------------------------------------------------------
# What the fixture specification promises, written down independently of the
# generator's catalogue. Sizes in inches of the UPRIGHT sheet before any skew.
# ---------------------------------------------------------------------------

D, E, E1, LETTER = (36.0, 24.0), (48.0, 36.0), (42.0, 30.0), (11.0, 8.5)
EIGHTH, QUARTER = "1/8\" = 1'-0\"", "1/4\" = 1'-0\""

SPEC = {
    "quick-letter.pdf": dict(pages=1, sheet=LETTER, dpi=150, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                             stated=QUARTER, true_fpi=4.0, skew=0.0, turn=0, rotate=0),
    "quick-letter-skew.pdf": dict(pages=1, sheet=LETTER, dpi=150, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                                  stated=QUARTER, true_fpi=4.0, skew=1.0, turn=0, rotate=0),
    "plan-arch-d-g4.pdf": dict(pages=1, sheet=D, dpi=300, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                               stated=EIGHTH, true_fpi=8.0, skew=0.8, turn=0, rotate=0),
    "plan-arch-d-jpeg.pdf": dict(pages=1, sheet=D, dpi=200, filter="DCTDecode", bpc=8, cs="DeviceGray",
                                 stated=EIGHTH, true_fpi=8.0, skew=-1.3, turn=0, rotate=0),
    "plan-half-size.pdf": dict(pages=1, sheet=(18.0, 12.0), dpi=300, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                               stated=EIGHTH, true_fpi=16.0, skew=0.0, turn=0, rotate=0),
    "plan-sideways.pdf": dict(pages=1, sheet=D, dpi=300, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                              stated=EIGHTH, true_fpi=8.0, skew=0.0, turn=90, rotate=0),
    "plan-rotate-flag.pdf": dict(pages=1, sheet=D, dpi=300, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                                 stated=EIGHTH, true_fpi=8.0, skew=0.0, turn=0, rotate=90),
    "set-12-sheets.pdf": dict(pages=12, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray", dpi=300),
    "plan-arch-e-g4.pdf": dict(pages=1, sheet=E, dpi=300, filter="CCITTFaxDecode", bpc=1, cs="DeviceGray",
                               stated=EIGHTH, true_fpi=8.0, skew=0.0, turn=0, rotate=0, px=(14400, 10800)),
    "plan-arch-e-400dpi-jpeg.pdf": dict(pages=1, sheet=E, dpi=400, filter="DCTDecode", bpc=8, cs="DeviceGray",
                                        stated=EIGHTH, true_fpi=8.0, skew=0.0, turn=0, rotate=0, px=(19200, 14400)),
    "plan-jbig2.pdf": dict(pages=1, sheet=D, filter="JBIG2Decode", bpc=1, cs="DeviceGray", stated=EIGHTH,
                           true_fpi=8.0, turn=0, rotate=0),
    "plan-jpx.pdf": dict(pages=1, sheet=D, filter="JPXDecode", bpc=8, cs="DeviceGray", stated=EIGHTH,
                         true_fpi=8.0, turn=0, rotate=0),
    "plan-flate-rgb.pdf": dict(pages=1, sheet=D, dpi=150, filter="FlateDecode", bpc=8, cs="DeviceRGB",
                               stated=EIGHTH, true_fpi=8.0, skew=0.0, turn=0, rotate=0, px=(5400, 3600)),
    "vector-cad.pdf": dict(pages=1, sheet=D, stated=EIGHTH, true_fpi=8.0, rotate=0),
    "plan.png": dict(pages=1, sheet=D, dpi=300, stated=EIGHTH, true_fpi=8.0, px=(10800, 7200), bpc=1, meta_dpi=300),
    "plan.jpg": dict(pages=1, sheet=D, dpi=200, stated=EIGHTH, true_fpi=8.0, bpc=8, meta_dpi=200),
    "plan-g4.tif": dict(pages=1, sheet=D, stated=EIGHTH, true_fpi=8.0, bpc=1),
    "set-3-pages.tif": dict(pages=3, bpc=1),
    "plan-no-dpi.png": dict(pages=1, meta_dpi=None),
    "blank-page.pdf": dict(pages=3),
    "encrypted-owner.pdf": dict(pages=1, sheet=LETTER, dpi=150, filter="CCITTFaxDecode", stated=QUARTER, true_fpi=4.0),
    "encrypted-user.pdf": dict(pages=1, sheet=LETTER, dpi=150, filter="CCITTFaxDecode", stated=QUARTER, true_fpi=4.0),
}


# ---------------------------------------------------------------------------
# bookkeeping
# ---------------------------------------------------------------------------

class Result:
    def __init__(self, name: str):
        self.name = name
        self.checks = 0
        self.fails: list[str] = []
        self.infos: list[str] = []
        self.stats: dict = {}
        self.seconds = 0.0

    def check(self, ok: bool, what: str, detail: str = "") -> bool:
        self.checks += 1
        if not ok:
            self.fails.append(f"{what}: {detail}" if detail else what)
        return bool(ok)

    def near(self, got: float, want: float, tol: float, what: str) -> bool:
        return self.check(got is not None and abs(got - want) <= tol, what, f"got {got!r}, expected {want!r} +/- {tol}")

    def rel(self, got: float, want: float, tol: float, what: str) -> bool:
        ok = got is not None and abs(got - want) <= tol * max(abs(want), 1e-12)
        return self.check(ok, what, f"got {got!r}, expected {want!r} within {tol * 100:g} %")

    def info(self, msg: str) -> None:
        self.infos.append(msg)

    @property
    def ok(self) -> bool:
        return not self.fails


def run(cmd: list[str], timeout: int = 900) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, timeout=timeout, check=False)


def mupdf_warnings() -> str:
    return pymupdf.TOOLS.mupdf_warnings().replace("\n", " | ")


# ---------------------------------------------------------------------------
# The measurement: where is the mark, really?
# ---------------------------------------------------------------------------

def find_mark_centre(gray: "np.ndarray", x: float, y: float, clear_r: float):
    """Centre of the mark near (x, y) in a 2-D uint8 array (0 = black ink).

    Every mark is drawn inside its own white disc of radius clear_r and is
    point-symmetric about the truth point. We take the ink-weighted centroid
    inside a measuring disc (radius clear_r - 2.5 px, soft 1 px edge) centred
    on the current estimate and move the estimate there, until it stops
    moving. The fixed point is the mark's centre of symmetry wherever the
    search started, so a truth coordinate that is off by 2 px is reported as
    a 2 px error rather than being absorbed.

    Ink weight is linear in grey level between the local paper and ink levels,
    so an anti-aliased edge pixel counts in proportion to its coverage.
    Returns (cx, cy) or None if there is no mark within reach.
    """
    R = clear_r - 2.5
    if R < 3.0:
        raise ValueError("mark too small to measure at this resolution")
    half = int(math.ceil(clear_r)) + 4
    ix, iy = int(math.floor(x)), int(math.floor(y))
    x0, y0, x1, y1 = ix - half, iy - half, ix + half + 1, iy + half + 1
    H, W = gray.shape
    if x0 < 0 or y0 < 0 or x1 > W or y1 > H:
        return None
    win = gray[y0:y1, x0:x1].astype(np.float64)
    paper, ink = float(np.percentile(win, 90)), float(np.percentile(win, 2))
    if paper - ink < 40.0:
        return None
    w_ink = np.clip((paper - win) / (paper - ink), 0.0, 1.0)
    X, Y = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
    reach = half - R - 1.0                       # how far the estimate may wander and stay inside the window
    cx, cy = float(x), float(y)
    for _ in range(400):
        wt = w_ink * np.clip(R + 0.5 - np.hypot(X - cx, Y - cy), 0.0, 1.0)
        m = float(wt.sum())
        if m < 2.0:
            return None
        nx, ny = float((wt * X).sum()) / m, float((wt * Y).sum()) / m
        step = math.hypot(nx - cx, ny - cy)
        cx, cy = nx, ny
        if math.hypot(cx - x, cy - y) > reach:
            return None
        if step < 1e-4:
            return cx, cy
    return None


def measure_points(gray, pts: list[tuple[str, float, float]], clear_r: float) -> dict:
    """pts: (name, x, y) expected positions in the pixel frame of `gray`."""
    out = {"n": len(pts), "missing": [], "max": 0.0, "worst": None, "meanDx": 0.0, "meanDy": 0.0, "rms": 0.0,
           "centres": {}, "over": []}
    sx = sy = s2 = 0.0
    n = 0
    for name, x, y in pts:
        c = find_mark_centre(gray, x, y, clear_r)
        if c is None:
            out["missing"].append(name)
            continue
        dx, dy = c[0] - x, c[1] - y
        e = math.hypot(dx, dy)
        out["centres"][name] = c
        n += 1
        sx += dx
        sy += dy
        s2 += e * e
        if e > out["max"]:
            out["max"], out["worst"] = e, name
        if e > TOL_MARK_PX:
            out["over"].append((name, round(e, 3)))
    if n:
        out["meanDx"], out["meanDy"], out["rms"] = sx / n, sy / n, math.sqrt(s2 / n)
    # Least-squares similarity (scale + rotation + shift) taking the truth points to the measured
    # centres. It averages over all marks, so it sees a scale or skew error far smaller than the
    # per-point tolerance: fitScale - 1 and fitRotDeg should both be zero.
    out["fitScale"], out["fitRotDeg"], out["fitEdgePx"] = 1.0, 0.0, 0.0
    if n >= 6:
        t = np.array([complex(x, y) for name, x, y in pts if name in out["centres"]])
        c = np.array([complex(*out["centres"][name]) for name, x, y in pts if name in out["centres"]])
        tz, cz = t - t.mean(), c - c.mean()
        den = float((abs(tz) ** 2).sum())
        if den > 0:
            a = complex((np.conj(tz) * cz).sum()) / den
            out["fitScale"], out["fitRotDeg"] = abs(a), math.degrees(math.atan2(a.imag, a.real))
            out["fitEdgePx"] = abs(a - 1.0) * float(abs(tz).max())
    return out


def check_marks(res: Result, where: str, m: dict) -> None:
    res.check(not m["missing"], f"{where}: every truth point has a mark within reach",
              f"no mark found for {len(m['missing'])} of {m['n']} points, e.g. {m['missing'][:5]}")
    res.check(not m["over"], f"{where}: every mark centre within {TOL_MARK_PX} px of its truth coordinate",
              f"{len(m['over'])} of {m['n']} points are further away, worst {m['worst']} at {m['max']:.3f} px; {m['over'][:5]}")
    res.check(abs(m["meanDx"]) <= TOL_BIAS_PX and abs(m["meanDy"]) <= TOL_BIAS_PX,
              f"{where}: mean error within {TOL_BIAS_PX} px (no systematic shift)",
              f"mean error is ({m['meanDx']:+.3f}, {m['meanDy']:+.3f}) px")
    res.check(m["fitEdgePx"] <= TOL_FIT_PX,
              f"{where}: best-fit scale and rotation error within {TOL_FIT_PX} px at the outermost mark",
              f"fitted scale {m['fitScale']:.6f}, rotation {m['fitRotDeg']:+.4f} deg = {m['fitEdgePx']:.3f} px at the outermost mark")


def fmt_marks(m: dict) -> str:
    return (f"max {m['max']:.3f} px, rms {m['rms']:.3f}, bias ({m['meanDx']:+.3f}, {m['meanDy']:+.3f}), "
            f"fit scale {(m['fitScale'] - 1) * 1e6:+.0f} ppm rot {m['fitRotDeg']:+.4f} deg")


# ---------------------------------------------------------------------------
# A second, different measurement: is the drawn LINEWORK where the truth says?
#
# The generator stamps the marks with one rasteriser and draws the pipe runs
# and dimension lines with another. If the two disagreed, every mark could sit
# exactly on its truth coordinate while the drawing a person looks at was
# somewhere else. So, between the marks, we also measure the lines themselves.
# ---------------------------------------------------------------------------

def _bilinear(gray: "np.ndarray", x: "np.ndarray", y: "np.ndarray") -> "np.ndarray":
    """Grey level at continuous pixel coordinates (pixel centres are at i + 0.5)."""
    xi, yi = x - 0.5, y - 0.5
    x0 = np.clip(np.floor(xi).astype(np.int64), 0, gray.shape[1] - 2)
    y0 = np.clip(np.floor(yi).astype(np.int64), 0, gray.shape[0] - 2)
    fx, fy = np.clip(xi - x0, 0.0, 1.0), np.clip(yi - y0, 0.0, 1.0)
    p00, p10 = gray[y0, x0].astype(np.float64), gray[y0, x0 + 1].astype(np.float64)
    p01, p11 = gray[y0 + 1, x0].astype(np.float64), gray[y0 + 1, x0 + 1].astype(np.float64)
    return p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) + p01 * (1 - fx) * fy + p11 * fx * fy


def line_offset(gray: "np.ndarray", a: tuple[float, float], b: tuple[float, float], clear_r: float, half: float):
    """Signed distance in pixels from the straight line a-b to the line that is actually drawn
    between those two truth points; None if it cannot be measured.

    Ink profiles are taken across the line (from -half to +half px) at 15 stations between the
    two clear discs. A station counts only when its profile shows exactly one stroke of ink with
    paper on both sides of it, so crossings, labels and a second line running alongside (a
    ceiling-grid line 6 px from a pipe, say) are left out instead of being averaged in. The
    result is the median over the stations; at least 3 are needed.
    """
    length = math.hypot(b[0] - a[0], b[1] - a[1])
    lo, hi = clear_r + 5.0, length - clear_r - 5.0
    if hi - lo < 6.0:
        return None                                   # the two clear discs leave no line to look at
    ux, uy = (b[0] - a[0]) / length, (b[1] - a[1]) / length
    nx, ny = -uy, ux
    s = np.arange(-half, half + 1e-9, 0.25)
    edge = np.abs(s) > half - 1.5
    offsets = []
    for t in np.linspace(lo, hi, 15):
        v = _bilinear(gray, a[0] + t * ux + s * nx, a[1] + t * uy + s * ny)
        paper = float(np.percentile(v, 90))
        if paper < 40.0:
            continue
        w = np.clip((paper - v) / paper, 0.0, 1.0)
        ink = w > 0.15
        strokes = int(ink[0]) + int(np.count_nonzero(ink[1:] & ~ink[:-1]))
        if strokes != 1 or bool(ink[edge].any()) or float(w.sum()) * 0.25 < 0.5:
            continue                                  # not exactly one line with paper on both sides of it
        offsets.append(float((s * w).sum() / w.sum()))
    return float(np.median(offsets)) if len(offsets) >= 3 else None


def measure_linework(gray: "np.ndarray", page: dict, pos: dict, clear_r: float) -> dict:
    """pos: {point name: (x, y)} expected positions in the pixel frame of `gray`.

    Looks at every run segment and every dimension interval (a distance with a label: a
    dimension line is drawn from tick to tick)."""
    half = max(4.0, 0.4 * clear_r)
    segments = []
    for r in page["runs"]:
        for p, q in zip(r["points"], r["points"][1:]):
            segments.append((f"{r['name']} {p}-{q}", p, q))
    for d in page["distances"]:
        if d["label"] is not None:
            segments.append((f"dimension {d['name']}", d["a"], d["b"]))
    out = {"segments": len(segments), "n": 0, "max": 0.0, "worst": None, "rms": 0.0, "mean": 0.0, "over": []}
    values = []
    for name, p, q in segments:
        o = line_offset(gray, pos[p], pos[q], clear_r, half)
        if o is None:
            continue
        values.append(o)
        if abs(o) >= out["max"]:
            out["max"], out["worst"] = abs(o), name
        if abs(o) > TOL_LINE_PX:
            out["over"].append((name, round(o, 3)))
    if values:
        out["n"] = len(values)
        out["mean"] = sum(values) / len(values)
        out["rms"] = math.sqrt(sum(v * v for v in values) / len(values))
    return out


def check_linework(res: Result, where: str, lw: dict) -> None:
    res.check(lw["n"] >= 3 and 2 * lw["n"] >= lw["segments"],
              f"{where}: at least half of the drawn lines could be measured between their truth points",
              f"only {lw['n']} of {lw['segments']}")
    res.check(not lw["over"],
              f"{where}: every drawn line within {TOL_LINE_PX} px of the straight line between its truth points",
              f"{len(lw['over'])} of {lw['n']} are further off, worst {lw['worst']} at {lw['max']:.3f} px; {lw['over'][:5]}")
    res.info(f"{where}: {lw['n']} of {lw['segments']} drawn lines measured between their truth points: "
             f"max offset {lw['max']:.3f} px ({lw['worst']}), rms {lw['rms']:.3f}, mean {lw['mean']:+.3f}")
    s = res.stats.setdefault("linework", {"max": 0.0, "n": 0, "segments": 0})
    s["max"], s["n"], s["segments"] = max(s["max"], lw["max"]), s["n"] + lw["n"], s["segments"] + lw["segments"]


# ---------------------------------------------------------------------------
# small parsers, all our own
# ---------------------------------------------------------------------------

def parse_feet_inches(text: str) -> float:
    m = re.fullmatch(r"(\d+)'-(\d+)(?: (\d+)/(\d+))?\"", text)
    if not m:
        raise ValueError(f"not feet-and-inches text: {text!r}")
    inches = int(m.group(2)) + (int(m.group(3)) / int(m.group(4)) if m.group(3) else 0.0)
    if inches >= 12:
        raise ValueError(f"inches >= 12 in {text!r}")
    return int(m.group(1)) + inches / 12.0


def parse_scale(text: str) -> float:
    """'1/8" = 1'-0"' -> real feet per inch of paper (8.0)."""
    m = re.fullmatch(r"(?:(\d+) )?(?:(\d+)/(\d+))?\" = 1'-0\"", text)
    if not m or not (m.group(1) or m.group(2)):
        raise ValueError(f"not a scale: {text!r}")
    inches = (int(m.group(1)) if m.group(1) else 0) + (int(m.group(2)) / int(m.group(3)) if m.group(2) else 0.0)
    return 1.0 / inches


def read_pgm(data: bytes):
    m = re.match(rb"P5\s+(\d+)\s+(\d+)\s+(\d+)\s", data)
    if not m or int(m.group(3)) != 255:
        raise ValueError("not an 8-bit binary PGM")
    w, h = int(m.group(1)), int(m.group(2))
    return np.frombuffer(data, dtype=np.uint8, count=w * h, offset=m.end()).reshape(h, w)


def png_info(data: bytes) -> dict:
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    out, pos = {"chunks": []}, 8
    while pos < len(data):
        n, typ = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + n]
        crc = struct.unpack(">I", data[pos + 8 + n:pos + 12 + n])[0]
        if zlib.crc32(typ + body) & 0xFFFFFFFF != crc:
            raise ValueError(f"bad CRC in PNG chunk {typ!r}")
        out["chunks"].append(typ.decode("latin-1"))
        if typ == b"IHDR":
            out["width"], out["height"], out["bitDepth"], out["colorType"] = struct.unpack(">IIBB", body[:10])
        elif typ == b"pHYs":
            out["pHYs"] = struct.unpack(">IIB", body)
        pos += 12 + n
    return out


def jpeg_info(data: bytes) -> dict:
    if data[:2] != b"\xff\xd8":
        raise ValueError("not a JPEG")
    out, pos = {}, 2
    while pos < len(data):
        if data[pos] != 0xFF:
            raise ValueError("bad JPEG marker")
        marker = data[pos + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            pos += 2
            continue
        n = struct.unpack(">H", data[pos + 2:pos + 4])[0]
        body = data[pos + 4:pos + 2 + n]
        if marker == 0xE0 and body[:5] == b"JFIF\x00":
            out["jfifUnits"], out["xDensity"], out["yDensity"] = struct.unpack(">BHH", body[7:12])
        elif marker in (0xC0, 0xC1, 0xC2):
            out["process"] = {0xC0: "baseline", 0xC1: "extended", 0xC2: "progressive"}[marker]
            out["precision"], out["height"], out["width"], out["components"] = struct.unpack(">BHHB", body[:6])
        elif marker == 0xDA:
            break
        pos += 2 + n
    return out


def tiff_pages(data: bytes) -> list[dict]:
    if data[:4] == b"II*\x00":
        e = "<"
    elif data[:4] == b"MM\x00*":
        e = ">"
    else:
        raise ValueError("not a classic TIFF")
    size = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8}
    fmt = {1: "B", 3: "H", 4: "I"}
    pages, off = [], struct.unpack(e + "I", data[4:8])[0]
    while off:
        n = struct.unpack(e + "H", data[off:off + 2])[0]
        tags = {}
        for i in range(n):
            ent = data[off + 2 + 12 * i:off + 14 + 12 * i]
            tag, typ, cnt = struct.unpack(e + "HHI", ent[:8])
            total = size.get(typ, 1) * cnt
            raw = ent[8:8 + total] if total <= 4 else data[struct.unpack(e + "I", ent[8:12])[0]:][:total]
            if typ == 5:
                vals = [struct.unpack(e + "II", raw[8 * k:8 * k + 8]) for k in range(cnt)]
                vals = [a / b for a, b in vals]
            elif typ in fmt:
                vals = list(struct.unpack(e + fmt[typ] * cnt, raw))
            else:
                vals = [raw]
            tags[tag] = vals[0] if cnt == 1 else vals
        pages.append(tags)
        off = struct.unpack(e + "I", data[off + 2 + 12 * n:off + 6 + 12 * n])[0]
    return pages


def skew_canvas_px(w: int, h: int, deg: float) -> tuple[int, int]:
    """Smallest whole-pixel canvas that holds a w x h raster turned by deg about its centre."""
    t = math.radians(deg)
    c, s = abs(math.cos(t)), abs(math.sin(t))
    return int(math.ceil(w * c + h * s - 1e-9)), int(math.ceil(w * s + h * c - 1e-9))


# ---------------------------------------------------------------------------
# truth-file consistency (no pixels involved)
# ---------------------------------------------------------------------------

def apply_affine(a: list[float], x: float, y: float) -> tuple[float, float]:
    return a[0] * x + a[1] * y + a[2], a[3] * x + a[4] * y + a[5]


def check_truth_page(res: Result, tag: str, page: dict, pdf: bool) -> None:
    """Everything that must hold between the numbers of one truth page."""
    pts = {p["name"]: p for p in page.get("points", [])}
    res.check(len(pts) == len(page.get("points", [])), f"{tag}: point names are unique")
    if not pts:
        return
    stated = page["statedFeetPerInch"]
    true_fpi = page["trueFeetPerInch"]
    res.rel(parse_scale(page["statedScaleText"]), stated, 1e-9, f"{tag}: stated scale text equals statedFeetPerInch")
    res.rel(true_fpi, stated / page["printReduction"], 1e-9, f"{tag}: true scale = stated scale / print reduction")
    frames = []                                   # (label, coordinate getter, feet per unit)
    if pdf:
        W, H = page["displayedSizePt"]
        res.rel(page["trueFeetPerPt"], true_fpi / 72.0, 1e-9, f"{tag}: trueFeetPerPt = trueFeetPerInch / 72")
        frames.append(("pt", lambda p: (p["xPt"], p["yPt"]), true_fpi / 72.0))
        frames.append(("frac", lambda p: (p["xFrac"] * W, p["yFrac"] * H), true_fpi / 72.0))
        bad = [n for n, p in pts.items() if abs(p["xFrac"] * W - p["xPt"]) > 2e-6 or abs(p["yFrac"] * H - p["yPt"]) > 2e-6]
        res.check(not bad, f"{tag}: xFrac,yFrac x displayed size equals xPt,yPt", f"{bad[:5]}")
        bad = [n for n, p in pts.items() if not (0 < p["xPt"] < W and 0 < p["yPt"] < H)]
        res.check(not bad, f"{tag}: every point is on the displayed page", f"{bad[:5]}")
        aff = page["feetToDisplayedPt"]
        bad = [n for n, p in pts.items()
               if math.dist(apply_affine(aff, p["xFt"], p["yFt"]), (p["xPt"], p["yPt"])) > 1e-4]
        res.check(not bad, f"{tag}: feetToDisplayedPt maps each point's feet to its xPt,yPt (names not swapped)", f"{bad[:5]}")
        sc = math.sqrt(abs(aff[0] * aff[4] - aff[1] * aff[3]))
        res.rel(1.0 / sc, true_fpi / 72.0, 1e-7, f"{tag}: feetToDisplayedPt scale equals the true scale")
        res.check(abs(aff[0] - aff[4]) < 1e-6 * sc and abs(aff[1] + aff[3]) < 1e-6 * sc,
                  f"{tag}: feetToDisplayedPt is a rotation plus uniform scale (no shear, no mirror)", f"{aff}")
    im = page.get("image")
    if im and "xPx" in next(iter(pts.values())):
        dpi = im["dpi"]
        res.rel(page["trueFeetPerPx"], true_fpi / dpi, 1e-9, f"{tag}: trueFeetPerPx = trueFeetPerInch / dpi")
        frames.append(("px", lambda p: (p["xPx"], p["yPx"]), true_fpi / dpi))
        bad = [n for n, p in pts.items() if not (0 < p["xPx"] < im["widthPx"] and 0 < p["yPx"] < im["heightPx"])]
        res.check(not bad, f"{tag}: every point is inside the stored image", f"{bad[:5]}")
        aff = page["feetToImagePx"]
        bad = [n for n, p in pts.items()
               if math.dist(apply_affine(aff, p["xFt"], p["yFt"]), (p["xPx"], p["yPx"])) > 1e-4]
        res.check(not bad, f"{tag}: feetToImagePx maps each point's feet to its xPx,yPx (names not swapped)", f"{bad[:5]}")
        if not pdf:
            Wp, Hp = im["widthPx"], im["heightPx"]
            frames.append(("frac", lambda p: (p["xFrac"] * Wp, p["yFrac"] * Hp), true_fpi / dpi))
            bad = [n for n, p in pts.items()
                   if abs(p["xFrac"] * Wp - p["xPx"]) > 2e-6 or abs(p["yFrac"] * Hp - p["yPx"]) > 2e-6]
            res.check(not bad, f"{tag}: xFrac,yFrac x image size equals xPx,yPx", f"{bad[:5]}")
    frames.append(("feet", lambda p: (p["xFt"], p["yFt"]), 1.0))

    worst = 0.0
    n_dist = 0

    def one(label: str, a: str, b: str, feet: float) -> None:
        nonlocal worst, n_dist
        if a not in pts or b not in pts:
            res.check(False, f"{tag}: {label} refers to known points", f"{a}, {b}")
            return
        for fname, get, k in frames:
            (xa, ya), (xb, yb) = get(pts[a]), get(pts[b])
            got = math.hypot(xb - xa, yb - ya) * k
            rel = abs(got - feet) / feet
            worst = max(worst, rel)
            n_dist += 1
            res.check(rel <= TOL_DISTANCE_REL, f"{tag}: {label} recomputed from {fname} coordinates and the true scale",
                      f"got {got:.6f} ft, truth says {feet:.6f} ft ({rel * 100:.4f} % off, limit {TOL_DISTANCE_REL * 100:g} %)")

    roles = set()
    for d in page["distances"]:
        roles.add(d["role"])
        one(f"distance {d['name']}", d["a"], d["b"], d["feet"])
        if d["label"] is not None:
            res.near(parse_feet_inches(d["label"]), d["feet"], 1e-6, f"{tag}: label {d['label']} of {d['name']} equals its feet")
    for r in page["runs"]:
        res.check(len(r["segmentFeet"]) == len(r["points"]) - 1, f"{tag}: {r['name']} has one length per segment")
        for i, seg in enumerate(r["segmentFeet"]):
            one(f"{r['name']} segment {i + 1}", r["points"][i], r["points"][i + 1], seg)
        res.rel(math.fsum(r["segmentFeet"]), r["totalFeet"], 1e-7, f"{tag}: {r['name']} total equals the sum of its segments")
    res.stats.setdefault("distChecks", 0)
    res.stats["distChecks"] += n_dist
    res.stats["distWorstRel"] = max(res.stats.get("distWorstRel", 0.0), worst)
    res.check({"overall-width", "overall-depth", "bay", "room", "short"} <= roles,
              f"{tag}: has overall width, overall depth, bay, room and short dimensions", f"roles {sorted(roles)}")
    labelled = [d for d in page["distances"] if d["label"] is not None]
    short = [d["feet"] for d in labelled if d["role"] == "short"]
    res.check(bool(short) and all(5.0 <= f <= 7.0 for f in short), f"{tag}: the short dimension is around 6 ft", f"{short}")
    bw, bd = page["buildingFeet"]
    res.check([d["feet"] for d in labelled if d["role"] == "overall-width"] == [float(bw)]
              and [d["feet"] for d in labelled if d["role"] == "overall-depth"] == [float(bd)],
              f"{tag}: the overall dimensions equal buildingFeet {bw} x {bd}")
    if max(page["paperSizeIn"]) >= 24.0:          # the letter-size sheet holds a small building on purpose
        longest = max((d["feet"] for d in labelled), default=0.0)
        res.check(longest > 100.0, f"{tag}: a full-size sheet has a dimension longer than 100 ft", f"longest is {longest} ft")
    res.check(len(page["runs"]) >= 4, f"{tag}: at least four pipe runs")
    res.check(any(len(r["points"]) == 2 for r in page["runs"]), f"{tag}: one straight single-segment run")
    res.check(any(len(r["points"]) >= 15 for r in page["runs"]), f"{tag}: one long run with many segments")


def measured_distance_report(res: Result, page: dict, centres: dict, feet_per_px: float) -> None:
    """Distances between MEASURED mark centres (from an independent render) against the label text.
    Gate: consistent with 1.5 px at each end. Also keeps the worst relative error of long dimensions."""
    for d in page["distances"]:
        if d["a"] not in centres or d["b"] not in centres:
            continue
        (xa, ya), (xb, yb) = centres[d["a"]], centres[d["b"]]
        got = math.hypot(xb - xa, yb - ya) * feet_per_px
        want = parse_feet_inches(d["label"]) if d["label"] else d["feet"]
        err = abs(got - want)
        res.check(err <= 2 * TOL_MARK_PX * feet_per_px,
                  f"measured mark-to-mark distance {d['name']} agrees with its label",
                  f"measured {got:.4f} ft, label says {want:.4f} ft")
        res.stats["measDistMaxPx"] = max(res.stats.get("measDistMaxPx", 0.0), err / feet_per_px)
        if want / feet_per_px >= 1500:                       # long: at least 1500 px
            res.stats["measLongWorstRel"] = max(res.stats.get("measLongWorstRel", 0.0), err / want)
    for r in page["runs"]:
        if not all(n in centres for n in r["points"]):
            continue
        got = sum(math.dist(centres[r["points"][i]], centres[r["points"][i + 1]]) for i in range(len(r["points"]) - 1))
        got *= feet_per_px
        res.stats["measRunWorstRel"] = max(res.stats.get("measRunWorstRel", 0.0), abs(got - r["totalFeet"]) / r["totalFeet"])


# ---------------------------------------------------------------------------
# PDF fixtures
# ---------------------------------------------------------------------------

def pix_gray(pix) -> "np.ndarray":
    a = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n == 1:
        return a[..., 0]
    return np.rint(a[..., :3].astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)).astype(np.uint8)


TMP_DIR: str | None = None            # set in main(); pdftocairo cannot write TIFF to a pipe


def gray_from_plain_tiff(data: bytes) -> "np.ndarray":
    """8-bit greyscale pixels of an uncompressed single-page TIFF (our own parser)."""
    tags = tiff_pages(data)[0]
    if tags.get(259, 1) != 1 or tags.get(258) != 8 or tags.get(277, 1) != 1 or tags.get(262) != 1:
        raise ValueError(f"unexpected TIFF layout: compression {tags.get(259)}, bits {tags.get(258)}, "
                         f"samples {tags.get(277)}, photometric {tags.get(262)}")
    w, h = tags[256], tags[257]
    offs = tags[273] if isinstance(tags[273], list) else [tags[273]]
    cnts = tags[279] if isinstance(tags[279], list) else [tags[279]]
    if all(offs[i] + cnts[i] == offs[i + 1] for i in range(len(offs) - 1)) and sum(cnts) == w * h:
        return np.frombuffer(data, dtype=np.uint8, count=w * h, offset=offs[0]).reshape(h, w)
    return np.frombuffer(b"".join(data[o:o + c] for o, c in zip(offs, cnts)), dtype=np.uint8).reshape(h, w)


def cairo_page(path: str, page_no: int, dpi: int, password: str | None) -> "np.ndarray | None":
    """The displayed page rendered by poppler's cairo backend (pdftocairo) at dpi, as grey pixels."""
    root = os.path.join(TMP_DIR or os.path.dirname(path), f"cairo-{os.getpid()}")
    cmd = ["pdftocairo", "-r", str(dpi), "-gray", "-tiff", "-tiffcompression", "none", "-singlefile",
           "-f", str(page_no), "-l", str(page_no)]
    if password is not None:
        cmd += ["-upw", password]
    out = run(cmd + [path, root])
    tif = root + ".tif"
    try:
        if out.returncode != 0 or not os.path.exists(tif):
            return None
        with open(tif, "rb") as f:
            data = f.read()
        return gray_from_plain_tiff(data)
    finally:
        if os.path.exists(tif):
            os.remove(tif)


def splash_page(path: str, page_no: int, dpi: int, password: str | None) -> "np.ndarray | None":
    """The displayed page rendered by poppler's Splash backend (pdftoppm). Informational only."""
    cmd = ["pdftoppm", "-r", str(dpi), "-gray", "-f", str(page_no), "-l", str(page_no)]
    if password is not None:
        cmd += ["-upw", password]
    out = run(cmd + [path])
    if out.returncode != 0 or not out.stdout:
        return None
    return read_pgm(out.stdout)


def splash_report(res: Result, tag: str, path: str, page_no: int, dpi: int, password: str | None,
                  pts: list[tuple[str, float, float]], clear_r: float) -> None:
    """Measure pdftoppm's rendering of the same marks and fit its stretch. Never gates."""
    g = splash_page(path, page_no, dpi, password)
    if g is None:
        res.info(f"{tag}: pdftoppm (Splash) did not render the page")
        return
    m = measure_points(g, pts, clear_r)
    line = f"{tag}: pdftoppm (Splash, informational) {g.shape[1]}x{g.shape[0]}: {fmt_marks(m)}"
    if len(m["centres"]) >= 8:
        xs = np.array([x for n, x, y in pts if n in m["centres"]])
        ys = np.array([y for n, x, y in pts if n in m["centres"]])
        dx = np.array([m["centres"][n][0] - x for n, x, y in pts if n in m["centres"]])
        dy = np.array([m["centres"][n][1] - y for n, x, y in pts if n in m["centres"]])
        if np.ptp(xs) > 50 and np.ptp(ys) > 50:
            ax, ay = np.polyfit(xs, dx, 1), np.polyfit(ys, dy, 1)
            line += (f"; fitted stretch {ax[0] * g.shape[1]:+.2f} px over the width, "
                     f"{ay[0] * g.shape[0]:+.2f} px over the height")
    res.info(line)
    s = res.stats.setdefault("splash", {"max": 0.0})
    s["max"] = max(s["max"], m["max"])


def poppler_images(path: str, password: str | None) -> list[dict]:
    cmd = ["pdfimages", "-list"] + (["-upw", password] if password is not None else []) + [path]
    out = run(cmd)
    rows = []
    for line in out.stdout.decode("latin-1").splitlines()[2:]:
        f = line.split()
        if len(f) >= 14:
            rows.append({"page": int(f[0]), "width": int(f[3]), "height": int(f[4]), "color": f[5], "bpc": int(f[7]),
                         "enc": f[8], "xppi": float(f[12]), "yppi": float(f[13])})
    return rows


POPPLER_ENC = {"CCITTFaxDecode": "ccitt", "DCTDecode": "jpeg", "JBIG2Decode": "jbig2", "JPXDecode": "jpx",
               "FlateDecode": "image"}


def verify_pdf_page(res: Result, doc, i: int, page: dict, path: str, *, use_poppler: bool, password: str | None,
                    pop_images: list[dict] | None, spec: dict | None) -> None:
    tag = f"page {i + 1}"
    pg = doc[i]
    W, H = page["displayedSizePt"]
    mw, mh = page["mediaBoxPt"]
    res.check(pg.rotation == page["rotate"], f"{tag}: /Rotate", f"MuPDF says {pg.rotation}, truth says {page['rotate']}")
    res.near(pg.rect.width, W, TOL_PAGE_PT, f"{tag}: displayed width (pt)")
    res.near(pg.rect.height, H, TOL_PAGE_PT, f"{tag}: displayed height (pt)")
    res.near(pg.mediabox.width, mw, TOL_PAGE_PT, f"{tag}: MediaBox width (pt)")
    res.near(pg.mediabox.height, mh, TOL_PAGE_PT, f"{tag}: MediaBox height (pt)")
    want_disp = (mw, mh) if page["rotate"] in (0, 180) else (mh, mw)
    res.check(abs(want_disp[0] - W) < 1e-6 and abs(want_disp[1] - H) < 1e-6, f"{tag}: displayed size is the MediaBox turned by /Rotate")
    label = pg.get_label()
    res.check(label == (page.get("pageLabel") or ""), f"{tag}: page label", f"MuPDF says {label!r}, truth says {page.get('pageLabel')!r}")

    images = pg.get_images(full=True)
    im = page.get("image")
    if im is None:
        res.check(len(images) == 0, f"{tag}: no image on the page", f"found {len(images)}")
    else:
        res.check(len(images) == 1, f"{tag}: exactly one image on the page", f"found {len(images)}")
    if page.get("vector"):
        verify_vector_page(res, doc, pg, page, path, use_poppler, spec)
        return
    dpi = None
    if im is not None and images:
        xref = images[0][0]
        dpi = im["dpi"]
        filt = doc.xref_get_key(xref, "Filter")[1].lstrip("/")
        res.check(filt == im["filter"], f"{tag}: image filter", f"file has {filt}, truth says {im['filter']}")
        res.check(int(doc.xref_get_key(xref, "Width")[1]) == im["widthPx"] and int(doc.xref_get_key(xref, "Height")[1]) == im["heightPx"],
                  f"{tag}: image size in pixels", f"file has {doc.xref_get_key(xref, 'Width')[1]} x {doc.xref_get_key(xref, 'Height')[1]}")
        res.check(doc.xref_get_key(xref, "ColorSpace")[1].lstrip("/") == im["colorSpace"], f"{tag}: image colour space")
        res.check(int(doc.xref_get_key(xref, "BitsPerComponent")[1]) == im["bitsPerComponent"], f"{tag}: bits per component")
        res.near(im["widthPx"] * 72.0 / dpi, mw, TOL_PAGE_PT, f"{tag}: image width / dpi equals the MediaBox width")
        res.near(im["heightPx"] * 72.0 / dpi, mh, TOL_PAGE_PT, f"{tag}: image height / dpi equals the MediaBox height")
        if pop_images is not None:
            rows = [r for r in pop_images if r["page"] == i + 1]
            ok = len(rows) == 1 and rows[0]["enc"] == POPPLER_ENC[im["filter"]] and rows[0]["width"] == im["widthPx"] \
                and rows[0]["height"] == im["heightPx"] and rows[0]["bpc"] == im["bitsPerComponent"]
            res.check(ok, f"{tag}: poppler pdfimages agrees on encoding, size and depth", f"{rows}")
            if len(rows) == 1:
                res.check(abs(rows[0]["xppi"] - dpi) <= 1 and abs(rows[0]["yppi"] - dpi) <= 1,
                          f"{tag}: poppler's effective image resolution equals the truth dpi", f"{rows[0]['xppi']} x {rows[0]['yppi']} vs {dpi}")
    if spec is not None:
        check_spec_page(res, tag, page, spec)

    blank = page.get("blank")
    if blank is not None or not page.get("points"):
        zoom = 150.0 / 72.0
        pix = pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY, alpha=False)
        g = pix_gray(pix)
        res.check(int(g.min()) == 255, f"{tag}: blank page renders pure white in MuPDF", f"darkest pixel {int(g.min())}")
        if use_poppler:
            pg2 = cairo_page(path, i + 1, 150, password)
            res.check(pg2 is not None and int(pg2.min()) == 255, f"{tag}: blank page renders pure white in poppler (cairo)")
        res.check(not page.get("points"), f"{tag}: a blank page has no truth points")
        return

    check_truth_page(res, tag, page, pdf=True)
    clear_r = page["markClearRadiusPx"]
    k = dpi / 72.0
    disp_pts = [(p["name"], p["xPt"] * k, p["yPt"] * k) for p in page["points"]]
    img_pts = [(p["name"], p["xPx"], p["yPx"]) for p in page["points"]]
    exp_w, exp_h = int(round(W * k)), int(round(H * k))

    # renderer 1: MuPDF, the displayed page at native resolution
    pix = pg.get_pixmap(matrix=pymupdf.Matrix(k, k), colorspace=pymupdf.csGRAY, alpha=False)
    g = pix_gray(pix)
    res.check((pix.width, pix.height) == (exp_w, exp_h), f"{tag}: MuPDF render size at {dpi} DPI",
              f"got {pix.width} x {pix.height}, expected {exp_w} x {exp_h}")
    m1 = measure_points(g, disp_pts, clear_r)
    check_marks(res, f"{tag} MuPDF displayed page", m1)
    res.info(f"{tag}: MuPDF displayed page @ {dpi} DPI {pix.width}x{pix.height}: {m1['n']} marks, {fmt_marks(m1)}")
    measured_distance_report(res, page, m1["centres"], page["trueFeetPerPx"])
    check_linework(res, f"{tag} MuPDF displayed page",
                   measure_linework(g, page, {n: (x, y) for n, x, y in disp_pts}, clear_r))
    keep_gray = g if use_poppler else None
    del g, pix

    # the raw embedded image, decoded by MuPDF without any page transform
    pe = pymupdf.Pixmap(doc, images[0][0])
    res.check((pe.width, pe.height) == (im["widthPx"], im["heightPx"]), f"{tag}: decoded embedded image size")
    ge = pix_gray(pe)
    m2 = measure_points(ge, img_pts, clear_r)
    check_marks(res, f"{tag} embedded image", m2)
    res.info(f"{tag}: embedded image {pe.width}x{pe.height} ({im['filter']}): {fmt_marks(m2)}")
    del ge, pe

    # renderer 2: poppler's cairo backend
    m3 = None
    if use_poppler:
        gp = cairo_page(path, i + 1, dpi, password)
        if res.check(gp is not None, f"{tag}: poppler (cairo) renders the page"):
            res.check((gp.shape[1], gp.shape[0]) == (exp_w, exp_h), f"{tag}: poppler (cairo) render size",
                      f"got {gp.shape[1]} x {gp.shape[0]}, expected {exp_w} x {exp_h}")
            m3 = measure_points(gp, disp_pts, clear_r)
            check_marks(res, f"{tag} poppler (cairo) displayed page", m3)
            same = keep_gray is not None and gp.shape == keep_gray.shape and bool(np.array_equal(gp, keep_gray))
            res.info(f"{tag}: poppler (cairo) displayed page {gp.shape[1]}x{gp.shape[0]}: {fmt_marks(m3)}"
                     f"; pixel-identical to the MuPDF render: {'yes' if same else 'no'}")
        del gp
    del keep_gray
    if SPLASH:
        splash_report(res, tag, path, i + 1, dpi, password, disp_pts, clear_r)
    for key, m in (("mupdf", m1), ("embedded", m2), ("poppler", m3)):
        if m is not None:
            res.stats["fitWorstPpm"] = max(res.stats.get("fitWorstPpm", 0.0), abs(m["fitScale"] - 1) * 1e6)
            res.stats["fitWorstRotDeg"] = max(res.stats.get("fitWorstRotDeg", 0.0), abs(m["fitRotDeg"]))
            s = res.stats.setdefault(key, {"max": 0.0, "n": 0, "bias": (0.0, 0.0)})
            if m["max"] >= s["max"]:
                s["max"] = m["max"]
            if max(abs(m["meanDx"]), abs(m["meanDy"])) >= max(abs(s["bias"][0]), abs(s["bias"][1])):
                s["bias"] = (m["meanDx"], m["meanDy"])
            s["n"] += m["n"] - len(m["missing"])


def check_spec_page(res: Result, tag: str, page: dict, spec: dict) -> None:
    """The page against what the fixture specification promises (independent of the catalogue)."""
    im = page.get("image")
    for key, field in (("filter", "filter"), ("bpc", "bitsPerComponent"), ("cs", "colorSpace"), ("dpi", "dpi")):
        if key in spec and im is not None and field in im:
            res.check(im[field] == spec[key], f"{tag}: specification says {field} = {spec[key]}", f"truth has {im[field]}")
    if "px" in spec and im is not None:
        res.check((im["widthPx"], im["heightPx"]) == tuple(spec["px"]), f"{tag}: specification says {spec['px']} px",
                  f"truth has {im['widthPx']} x {im['heightPx']}")
    if "rotate" in spec and "rotate" in page:
        res.check(page["rotate"] == spec["rotate"], f"{tag}: specification says /Rotate {spec['rotate']}")
    if "stated" in spec:
        res.check(page.get("statedScaleText") == spec["stated"], f"{tag}: specification says scale text {spec['stated']}",
                  f"truth has {page.get('statedScaleText')}")
    if "true_fpi" in spec:
        res.near(page.get("trueFeetPerInch"), spec["true_fpi"], 1e-9, f"{tag}: specification says {spec['true_fpi']} true feet per inch")
    if "sheet" in spec and im is not None and "dpi" in im and "skew" in spec:
        dpi = im["dpi"]
        w, h = int(round(spec["sheet"][0] * dpi)), int(round(spec["sheet"][1] * dpi))
        w, h = skew_canvas_px(w, h, spec["skew"])
        if spec.get("turn", 0) in (90, 270):
            w, h = h, w
        res.check((im["widthPx"], im["heightPx"]) == (w, h),
                  f"{tag}: image is the {spec['sheet'][0]:g} x {spec['sheet'][1]:g} in sheet at {dpi} DPI, skew {spec['skew']:+g}, turned {spec.get('turn', 0)}",
                  f"truth has {im['widthPx']} x {im['heightPx']}, expected {w} x {h}")
        if "displayedSizePt" in page:
            dw, dh = (w, h) if spec.get("rotate", 0) in (0, 180) else (h, w)
            res.near(page["displayedSizePt"][0], dw * 72.0 / dpi, TOL_PAGE_PT, f"{tag}: displayed width matches the specification")
            res.near(page["displayedSizePt"][1], dh * 72.0 / dpi, TOL_PAGE_PT, f"{tag}: displayed height matches the specification")
        res.near(page.get("skewDegClockwise", 0.0), spec["skew"], 1e-9, f"{tag}: skew angle matches the specification")
        res.check(page.get("contentRotationDegClockwise") == (spec.get("turn", 0) + spec.get("rotate", 0)) % 360,
                  f"{tag}: content rotation matches the specification")


def verify_vector_page(res: Result, doc, pg, page: dict, path: str, use_poppler: bool, spec: dict | None) -> None:
    tag = "page 1"
    if spec is not None:
        check_spec_page(res, tag, page, spec)
        res.near(page["displayedSizePt"][0], spec["sheet"][0] * 72.0, TOL_PAGE_PT, f"{tag}: vector page width matches the specification")
        res.near(page["displayedSizePt"][1], spec["sheet"][1] * 72.0, TOL_PAGE_PT, f"{tag}: vector page height matches the specification")
    check_truth_page(res, tag, page, pdf=True)
    fonts = pg.get_fonts(full=True)          # (xref, ext, type, basefont, name, encoding, referencer)
    not_embedded = sorted(f[3] for f in fonts if f[1] == "n/a")
    embedded = sorted(f"{f[3]} ({f[2]}, {f[1]})" for f in fonts if f[1] != "n/a")
    res.check(any(n == "Helvetica" for n in not_embedded), f"{tag}: Helvetica is used and NOT embedded", f"fonts: {fonts}")
    res.check(any("TrueType" in e or "ttf" in e for e in embedded), f"{tag}: one embedded TrueType font", f"fonts: {fonts}")
    res.info(f"{tag}: fonts not embedded: {not_embedded}; embedded: {embedded}")
    content = pg.read_contents()
    n_l = len(re.findall(rb"(?<![\w/])l(?=\s)", content))
    res.check(n_l >= page["vector"]["lineSegments"], f"{tag}: content stream holds at least the stated number of line segments",
              f"found {n_l} 'l' operators, truth says {page['vector']['lineSegments']}")
    res.check(n_l >= 20000, f"{tag}: tens of thousands of line segments", f"found {n_l}")
    res.info(f"{tag}: content stream {len(content):,d} bytes uncompressed, {n_l:,d} lineto operators, no image XObject")
    # The text is real text here, so what the truth says is written on the sheet can be read back.
    readers = [("MuPDF", pg.get_text())]
    if use_poppler and shutil.which("pdftotext"):
        out = run(["pdftotext", "-layout", path, "-"])
        if res.check(out.returncode == 0, f"{tag}: poppler pdftotext reads the page"):
            readers.append(("poppler pdftotext", out.stdout.decode("utf-8", "replace")))
    for who, text in readers:
        wanted = [("stated scale", page["statedScaleText"]), ("sheet number", page["sheetNumber"]), ("sheet name", page["sheetName"])]
        wanted += [("dimension label", lab) for lab in sorted({d["label"] for d in page["distances"] if d["label"]})]
        wanted += [("run name", r["name"]) for r in page["runs"]] + [("run label", r["label"]) for r in page["runs"]]
        wanted += [("note", n) for n in page["notes"]]
        missing = [f"{what} {value!r}" for what, value in wanted if value not in text]
        res.check(not missing, f"{tag}: {who} can extract every text the truth says is on the sheet "
                               f"(scale, sheet number and name, dimension labels, run labels, notes)",
                  f"{len(missing)} of {len(wanted)} not found, e.g. {missing[:4]}")
    dpi = page["verifyDpi"]
    k = dpi / 72.0
    clear_r = page["markClearRadiusPx"]
    W, H = page["displayedSizePt"]
    pts = [(p["name"], p["xPt"] * k, p["yPt"] * k) for p in page["points"]]
    t = time.perf_counter()
    pix = pg.get_pixmap(matrix=pymupdf.Matrix(k, k), colorspace=pymupdf.csGRAY, alpha=False)
    dt = time.perf_counter() - t
    res.check((pix.width, pix.height) == (int(round(W * k)), int(round(H * k))), f"{tag}: MuPDF render size at {dpi} DPI")
    g = pix_gray(pix)
    m1 = measure_points(g, pts, clear_r)
    check_marks(res, f"{tag} MuPDF render", m1)
    res.info(f"{tag}: MuPDF render @ {dpi} DPI {pix.width}x{pix.height} in {dt:.1f} s: {m1['n']} marks, {fmt_marks(m1)}")
    measured_distance_report(res, page, m1["centres"], page["trueFeetPerInch"] / dpi)
    check_linework(res, f"{tag} MuPDF render", measure_linework(g, page, {n: (x, y) for n, x, y in pts}, clear_r))
    res.stats["mupdf"] = {"max": m1["max"], "n": m1["n"] - len(m1["missing"]), "bias": (m1["meanDx"], m1["meanDy"])}
    del g, pix
    if use_poppler:
        t = time.perf_counter()
        gp = cairo_page(path, 1, dpi, None)
        dt = time.perf_counter() - t
        if res.check(gp is not None, f"{tag}: poppler (cairo) renders the page"):
            m3 = measure_points(gp, pts, clear_r)
            check_marks(res, f"{tag} poppler (cairo) render", m3)
            res.info(f"{tag}: poppler (cairo) render {gp.shape[1]}x{gp.shape[0]} in {dt:.1f} s: {fmt_marks(m3)}")
            res.stats["poppler"] = {"max": m3["max"], "n": m3["n"] - len(m3["missing"]), "bias": (m3["meanDx"], m3["meanDy"])}
        del gp
    if SPLASH:
        splash_report(res, tag, path, 1, dpi, None, pts, clear_r)


def verify_pdf(res: Result, path: str, truth: dict, use_poppler: bool) -> None:
    name = truth["name"]
    spec = SPEC.get(name)
    enc = truth.get("encryption")
    password = None
    pymupdf.TOOLS.mupdf_warnings()
    doc = pymupdf.open(path)
    if enc is not None:
        if enc["opensWithoutPassword"]:
            res.check(not doc.needs_pass, "opens without a password (owner password only)")
            res.check("Standard" in (doc.metadata.get("encryption") or ""), "the file really is encrypted",
                      f"MuPDF reports encryption {doc.metadata.get('encryption')!r}")
        else:
            res.check(bool(doc.needs_pass), "needs a password before it can be read")
            failed = False
            try:
                doc[0].get_pixmap(dpi=36)
            except Exception:
                failed = True
            res.check(failed, "rendering without the password fails")
            res.check(doc.authenticate("wrong-password") == 0, "a wrong password is rejected")
            res.check(doc.authenticate(enc["userPassword"]) > 0, f"user password {enc['userPassword']!r} opens it")
            password = enc["userPassword"]
        meta = doc.metadata.get("encryption") or ""
        want = {"AES-128 (V4 R4)": "V4 R4 128-bit AES", "RC4-128 (V2 R3)": "V2 R3 128-bit RC4",
                "AES-256 (V5 R6)": "V5 R6 256-bit AES"}[enc["algorithm"]]
        res.check(want in meta, f"encryption algorithm is {enc['algorithm']}", f"MuPDF reports {meta!r}")
        res.info(f"MuPDF reports encryption: {meta}")
        if shutil.which("qpdf"):
            out = run(["qpdf", "--show-encryption"] + ([f"--password={password}"] if password else []) + [path])
            txt = out.stdout.decode("latin-1")
            first = " / ".join(line.strip() for line in txt.splitlines()[:3])
            res.check(out.returncode == 0 and "R = " in txt, "qpdf can read the encryption dictionary", first)
            res.info(f"qpdf --show-encryption: {first}")
            rc = run(["qpdf", "--requires-password", path]).returncode      # 0 needs one, 3 encrypted but opens, 2 plain
            res.check(rc == (3 if enc["opensWithoutPassword"] else 0),
                      "qpdf --requires-password agrees (0 = needs a password, 3 = encrypted but opens without)", f"exit code {rc}")
    else:
        res.check(not doc.needs_pass, "not password protected")
    res.check(not doc.is_repaired, "MuPDF opened the file without repairing it", mupdf_warnings())
    res.check(doc.page_count == truth["pageCount"], "page count", f"MuPDF says {doc.page_count}, truth says {truth['pageCount']}")
    if spec and "pages" in spec:
        res.check(truth["pageCount"] == spec["pages"], f"specification says {spec['pages']} page(s)")
    if use_poppler:
        cmd = ["pdfinfo"] + (["-upw", password] if password else []) + [path]
        out = run(cmd)
        m = re.search(r"^Pages:\s+(\d+)", out.stdout.decode("latin-1"), re.M)
        res.check(out.returncode == 0 and m is not None and int(m.group(1)) == truth["pageCount"],
                  "poppler pdfinfo agrees on the page count", out.stderr.decode("latin-1")[:200])
        if enc is not None and not enc["opensWithoutPassword"]:
            res.check(run(["pdfinfo", path]).returncode != 0, "poppler refuses the file without the password")
    pop_images = poppler_images(path, password) if use_poppler else None
    for i, page in enumerate(truth["pages"]):
        if i >= doc.page_count:
            break
        res.check(page["index"] == i, f"page {i + 1}: index field")
        page_spec = spec if (spec and truth["pageCount"] == 1) else (
            {k: v for k, v in (spec or {}).items() if k in ("filter", "bpc", "cs", "dpi")} or None)
        if page.get("blank") is not None:
            page_spec = None
        verify_pdf_page(res, doc, i, page, path, use_poppler=use_poppler, password=password,
                        pop_images=pop_images, spec=page_spec)
    w = mupdf_warnings()
    res.check(w == "", "MuPDF raised no warnings while reading the file", w[:300])
    check_set_properties(res, truth)
    doc.close()


def check_set_properties(res: Result, truth: dict) -> None:
    name, pages = truth["name"], truth["pages"]
    if name == "set-12-sheets.pdf":
        labels = [p["pageLabel"] for p in pages]
        res.check(labels == [p["sheetNumber"] for p in pages] and len(set(labels)) == 12, "12 distinct page labels equal to the sheet numbers", f"{labels}")
        res.check(labels[0] == "P-101", "first sheet is P-101")
        sizes = {tuple(sorted((round(v / 72.0, 1) for v in p["displayedSizePt"]), reverse=True)) for p in pages}
        res.check(any(abs(s[0] - 36) < 1 for s in sizes) and any(abs(s[0] - 42) < 1 for s in sizes),
                  "mixed page sizes: ARCH D and ARCH E1", f"{sorted(sizes)}")
        res.check(any(p["displayedSizePt"][1] > p["displayedSizePt"][0] for p in pages), "at least one portrait page")
        totals = [tuple(r["totalFeet"] for r in p["runs"]) for p in pages]
        res.check(len(set(totals)) == 12, "the 12 sheets are different plans (run totals differ)")
    if name == "mixed-orientation.pdf":
        res.check({p["rotate"] for p in pages} == {0, 90, 180, 270}, "every /Rotate value 0, 90, 180, 270 occurs")
        res.check(any(p["contentRotationDegClockwise"] != 0 for p in pages) and any(p["contentRotationDegClockwise"] == 0 and p["rotate"] != 0 for p in pages),
                  "has pages shown sideways and pages turned upright by /Rotate")
    if name == "blank-page.pdf":
        kinds = [p.get("blank") for p in pages]
        res.check("empty" in kinds and "white" in kinds and None in kinds, "an empty page, a white scan and a normal sheet", f"{kinds}")


# ---------------------------------------------------------------------------
# image fixtures
# ---------------------------------------------------------------------------

def verify_image(res: Result, path: str, truth: dict, use_second: bool) -> None:
    name = truth["name"]
    spec = SPEC.get(name)
    with open(path, "rb") as f:
        data = f.read()
    pages = truth["pages"]
    if spec and "pages" in spec:
        res.check(truth["pageCount"] == spec["pages"], f"specification says {spec['pages']} page(s)")
    fmt = pages[0]["image"]["format"]
    meta_dpi = pages[0]["image"]["dpiMetadata"]
    if spec and "meta_dpi" in spec:
        res.check(meta_dpi == spec["meta_dpi"], f"specification says resolution metadata = {spec['meta_dpi']}")
    if fmt == "PNG":
        info = png_info(data)
        im = pages[0]["image"]
        res.check((info["width"], info["height"]) == (im["widthPx"], im["heightPx"]), "PNG IHDR size", f"{info}")
        res.check(info["bitDepth"] == im["bitsPerComponent"] and info["colorType"] == 0, "PNG is greyscale with the stated bit depth", f"{info}")
        if meta_dpi is None:
            res.check("pHYs" not in info, "PNG has NO pHYs chunk (no resolution metadata)", f"chunks {info['chunks']}")
        else:
            want = int(meta_dpi / 0.0254 + 0.5)
            res.check(info.get("pHYs") == (want, want, 1), f"PNG pHYs says {want} pixels per metre", f"{info.get('pHYs')}")
            res.info(f"pHYs {info.get('pHYs')}: {want} px/m is {want * 0.0254:.4f} DPI, not exactly {meta_dpi} (PNG stores whole pixels per metre)")
        res.info(f"PNG chunks: {' '.join(dict.fromkeys(info['chunks']))}")
    elif fmt == "JPEG":
        info = jpeg_info(data)
        im = pages[0]["image"]
        res.check((info["width"], info["height"]) == (im["widthPx"], im["heightPx"]), "JPEG SOF size", f"{info}")
        res.check(info["components"] == 1 and info["precision"] == 8 and info["process"] == "baseline", "JPEG is 8-bit greyscale baseline", f"{info}")
        res.check(info.get("jfifUnits") == 1 and info.get("xDensity") == meta_dpi and info.get("yDensity") == meta_dpi,
                  f"JFIF density is {meta_dpi} dots per inch", f"{info}")
    elif fmt == "TIFF":
        ifds = tiff_pages(data)
        res.check(len(ifds) == truth["pageCount"], "TIFF directory count equals the page count", f"{len(ifds)}")
        for i, (tags, page) in enumerate(zip(ifds, pages)):
            im = page["image"]
            res.check((tags.get(256), tags.get(257)) == (im["widthPx"], im["heightPx"]), f"page {i + 1}: TIFF size tags")
            res.check(tags.get(259) == 4, f"page {i + 1}: TIFF compression is CCITT Group 4", f"{tags.get(259)}")
            res.check(tags.get(262) == 0 and tags.get(258) == 1, f"page {i + 1}: 1 bit per sample, WhiteIsZero")
            res.check(tags.get(282) == meta_dpi and tags.get(283) == meta_dpi and tags.get(296) == 2,
                      f"page {i + 1}: resolution tags say {meta_dpi} DPI", f"{tags.get(282)}, {tags.get(283)}, unit {tags.get(296)}")
        if shutil.which("tiffinfo"):
            out = run(["tiffinfo", path])
            txt = out.stdout.decode("latin-1")
            res.check(out.returncode == 0 and txt.count("TIFF Directory") == truth["pageCount"] and out.stderr.strip() == b"",
                      "libtiff tiffinfo reads every directory without complaint", out.stderr.decode("latin-1")[:200])
    else:
        res.check(False, "known image format", fmt)

    pymupdf.TOOLS.mupdf_warnings()
    doc = pymupdf.open(path)
    res.check(doc.page_count == truth["pageCount"], "page count (MuPDF)", f"{doc.page_count}")
    for i, page in enumerate(pages):
        tag = f"page {i + 1}"
        im = page["image"]
        if spec and truth["pageCount"] == 1:
            check_spec_page(res, tag, page, {k: v for k, v in spec.items() if k not in ("filter", "cs")})
        check_truth_page(res, tag, page, pdf=False)
        pg = doc[i]
        zoom = im["widthPx"] / pg.rect.width
        pix = pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY, alpha=False)
        if not res.check((pix.width, pix.height) == (im["widthPx"], im["heightPx"]), f"{tag}: MuPDF decodes to the stated pixel size",
                         f"{pix.width} x {pix.height}"):
            continue
        if meta_dpi is not None:
            res.near(pg.rect.width, im["widthPx"] * 72.0 / meta_dpi, 0.05, f"{tag}: MuPDF page width follows the resolution metadata")
        else:
            res.info(f"{tag}: no resolution metadata; MuPDF assumes {im['widthPx'] * 72.0 / pg.rect.width:.0f} DPI")
        g = pix_gray(pix)
        pts = [(p["name"], p["xPx"], p["yPx"]) for p in page["points"]]
        clear_r = page["markClearRadiusPx"]
        m1 = measure_points(g, pts, clear_r)
        check_marks(res, f"{tag} MuPDF", m1)
        res.info(f"{tag}: MuPDF {pix.width}x{pix.height}: {m1['n']} marks, {fmt_marks(m1)}")
        measured_distance_report(res, page, m1["centres"], page["trueFeetPerPx"])
        check_linework(res, f"{tag} MuPDF", measure_linework(g, page, {n: (x, y) for n, x, y in pts}, clear_r))
        res.stats.setdefault("mupdf", {"max": 0.0, "n": 0, "bias": (0.0, 0.0)})
        s = res.stats["mupdf"]
        s["max"], s["n"] = max(s["max"], m1["max"]), s["n"] + m1["n"] - len(m1["missing"])
        if max(abs(m1["meanDx"]), abs(m1["meanDy"])) >= max(abs(s["bias"][0]), abs(s["bias"][1])):
            s["bias"] = (m1["meanDx"], m1["meanDy"])
        del g, pix
        if use_second and shutil.which("convert"):
            out = run(["convert", f"{path}[{i}]", "-depth", "8", "gray:-"])
            if out.returncode == 0 and len(out.stdout) == im["widthPx"] * im["heightPx"]:
                g2 = np.frombuffer(out.stdout, dtype=np.uint8).reshape(im["heightPx"], im["widthPx"])
                m2 = measure_points(g2, pts, clear_r)
                check_marks(res, f"{tag} ImageMagick", m2)
                res.info(f"{tag}: ImageMagick decode: {fmt_marks(m2)}")
                res.stats["second"] = {"max": max(m2["max"], res.stats.get("second", {}).get("max", 0.0)), "n": m2["n"],
                                       "bias": (m2["meanDx"], m2["meanDy"])}
            else:
                res.info(f"{tag}: ImageMagick cross-check not available ({out.stderr.decode('latin-1').strip()[:120] or 'unexpected output size'})")
    w = mupdf_warnings()
    res.check(w == "", "MuPDF raised no warnings while reading the file", w[:300])
    if name == "set-3-pages.tif":
        res.check(any(p["image"]["heightPx"] > p["image"]["widthPx"] for p in pages) and any(p["skewDegClockwise"] != 0 for p in pages),
                  "has a portrait (sideways) page and a skewed page")


# ---------------------------------------------------------------------------
# deliberately broken fixtures
# ---------------------------------------------------------------------------

def verify_broken(res: Result, path: str, truth: dict, directory: str) -> None:
    with open(path, "rb") as f:
        data = f.read()
    b = truth["broken"]
    if b["what"] == "text":
        res.check(not data.startswith(b"%PDF"), "does not start with %PDF")
        res.check(all(c in (9, 10, 13) or 32 <= c < 127 for c in data), "is plain ASCII text")
        try:
            doc = pymupdf.open(path)
            res.check(False, "MuPDF refuses to open it", f"opened with {doc.page_count} pages")
        except Exception as e:
            res.check(True, "MuPDF refuses to open it")
            res.info(f"MuPDF: {type(e).__name__}: {str(e)[:100]}")
        if shutil.which("pdfinfo"):
            out = run(["pdfinfo", path])
            res.check(out.returncode != 0, "poppler pdfinfo refuses it")
            res.info(f"poppler pdfinfo exit code {out.returncode}: {out.stderr.decode('latin-1').strip().splitlines()[0][:100] if out.stderr.strip() else ''}")
        return
    res.check(len(data) == b["keptBytes"], "file length equals keptBytes")
    res.check(data.startswith(b"%PDF-"), "starts with a PDF header")
    res.check(b"%%EOF" not in data and b"startxref" not in data and b"endstream" not in data,
              "has no %%EOF, no startxref and no endstream (cut inside the image stream)")
    a, z = b["imageStreamByteRange"]
    res.check(a < b["keptBytes"] < z, "the cut lies inside the image stream")
    src = os.path.join(directory, b["sourceFixture"])
    if os.path.exists(src):
        with open(src, "rb") as f:
            full = f.read()
        res.check(hashlib.sha256(full).hexdigest() == b["sourceSha256"] and full[:len(data)] == data and len(full) == b["sourceBytes"],
                  f"is exactly the first {len(data)} bytes of {b['sourceFixture']}")
    else:
        res.info(f"{b['sourceFixture']} is not present; prefix check skipped")
    # How independent readers treat it. Recorded, and one requirement: nobody may open it CLEANLY.
    pymupdf.TOOLS.mupdf_warnings()
    clean = False
    try:
        doc = pymupdf.open(path)
        pages = doc.page_count
        repaired = doc.is_repaired
        note = f"MuPDF opens it: page_count={pages}, is_repaired={repaired}"
        try:
            pix = doc[0].get_pixmap(dpi=72, colorspace=pymupdf.csGRAY)
            g = pix_gray(pix)
            note += f"; page 1 renders {pix.width}x{pix.height} px, darkest pixel {int(g.min())} ({'blank' if int(g.min()) == 255 else 'has ink'})"
        except Exception as e:
            note += f"; rendering page 1 raises {type(e).__name__}"
        w = mupdf_warnings()
        note += f"; warnings: {w[:200]}"
        clean = (not repaired) and w == ""
        res.info(note)
    except Exception as e:
        res.info(f"MuPDF refuses to open it: {type(e).__name__}: {str(e)[:100]}")
    res.check(not clean, "MuPDF does not open the truncated file cleanly (it fails, repairs or warns)")
    if shutil.which("pdfinfo"):
        out = run(["pdfinfo", path])
        err = out.stderr.decode("latin-1").strip().splitlines()
        res.info(f"poppler pdfinfo exit code {out.returncode}; first messages: {' | '.join(err[:3])[:220]}")
        res.check(out.returncode != 0 or len(err) > 0, "poppler does not read the truncated file cleanly")
    if shutil.which("qpdf"):
        out = run(["qpdf", "--check", path])
        res.info(f"qpdf --check exit code {out.returncode} (0 = clean, 2 = errors, 3 = warnings)")
        res.check(out.returncode != 0, "qpdf --check reports damage")


# ---------------------------------------------------------------------------
# driver
# ---------------------------------------------------------------------------

def verify_fixture(entry: dict, directory: str, use_poppler: bool) -> Result:
    name = entry["name"]
    res = Result(name)
    t0 = time.perf_counter()
    path = os.path.join(directory, name)
    try:
        with open(os.path.join(directory, entry["truthFile"]), encoding="utf-8") as f:
            truth = json.load(f)
        res.check(truth["name"] == name and truth["kind"] == entry["kind"], "truth file belongs to this fixture")
        res.check(truth["schema"] == "pipe-takeoff.fixture-truth/1", "truth schema", truth.get("schema"))
        size = os.path.getsize(path)
        res.check(size == truth["file"]["bytes"] == entry["bytes"], "file size equals truth and manifest", f"{size} vs {truth['file']['bytes']} vs {entry['bytes']}")
        if truth["file"]["sha256"] is not None:
            h = hashlib.sha256()
            with open(path, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            res.check(h.hexdigest() == truth["file"]["sha256"] == entry["sha256"], "sha256 equals truth and manifest")
        else:
            res.check(truth["file"]["reproducible"] is False, "a file without a checksum is declared non-reproducible")
        kind = truth["kind"]
        if kind in ("pdf-scan", "pdf-vector", "pdf-encrypted"):
            verify_pdf(res, path, truth, use_poppler)
        elif kind == "image":
            verify_image(res, path, truth, use_poppler)
        elif kind == "broken":
            verify_broken(res, path, truth, directory)
        else:
            res.check(False, "known fixture kind", kind)
    except Exception as e:  # a crash in the verifier is a failure, never a pass
        import traceback
        res.check(False, "verification ran to completion", f"{type(e).__name__}: {e}\n{traceback.format_exc(limit=4)}")
    res.seconds = time.perf_counter() - t0
    return res


def summary_line(res: Result) -> str:
    s = res.stats
    parts = []
    for key, label in (("mupdf", "MuPDF"), ("embedded", "embedded"), ("poppler", "cairo"), ("second", "ImageMagick")):
        if key in s:
            parts.append(f"{label} max {s[key]['max']:.2f} px")
    if "mupdf" in s:
        parts.insert(0, f"{s['mupdf']['n']} marks")
    if "linework" in s:
        parts.append(f"{s['linework']['n']} drawn lines max {s['linework']['max']:.2f} px")
    if "distChecks" in s:
        parts.append(f"{s['distChecks']} distance checks, worst {s['distWorstRel'] * 100:.1e} %")
    if "measLongWorstRel" in s:
        parts.append(f"measured long dims within {s['measLongWorstRel'] * 100:.4f} %")
    return "; ".join(parts)


# ---------------------------------------------------------------------------
# mutation test: corrupt a truth file in memory and demand that verification fails
# ---------------------------------------------------------------------------

def _compose(m: list[float], a: list[float]) -> list[float]:
    """The affine 'a first, then m'."""
    return [m[0] * a[0] + m[1] * a[3], m[0] * a[1] + m[1] * a[4], m[0] * a[2] + m[1] * a[5] + m[2],
            m[3] * a[0] + m[4] * a[3], m[3] * a[1] + m[4] * a[4], m[3] * a[2] + m[4] * a[5] + m[5]]


def _move_everything(page: dict, m: list[float]) -> None:
    """Simulate a generator whose truth is INTERNALLY CONSISTENT but does not match the pixels:
    move every point by the pixel-space affine m and update px, pt, fractions, both feet->page
    affines and (for a scale change) the true scale with it. Only valid for unrotated pages."""
    dpi = page["image"]["dpi"]
    W, H = page["displayedSizePt"]
    k = 72.0 / dpi
    for p in page["points"]:
        x, y = apply_affine(m, p["xPx"], p["yPx"])
        p["xPx"], p["yPx"] = x, y
        p["xPt"], p["yPt"] = x * k, y * k
        p["xFrac"], p["yFrac"] = p["xPt"] / W, p["yPt"] / H
    page["feetToImagePx"] = _compose(m, page["feetToImagePx"])
    page["feetToDisplayedPt"] = _compose([m[0], m[1], m[2] * k, m[3], m[4], m[5] * k], page["feetToDisplayedPt"])
    scale = math.sqrt(abs(m[0] * m[4] - m[1] * m[3]))
    for key in ("trueFeetPerInch", "trueFeetPerPt", "trueFeetPerPx", "statedFeetPerInch"):
        page[key] /= scale


PIXEL_CHECKS = ("mark centre within", "has a mark within reach", "mean error within", "best-fit scale", "mark-to-mark distance",
                "drawn line within", "drawn lines could be measured")


def mutation_test(directory: str, use_poppler: bool) -> bool:
    name = "quick-letter-skew.pdf"
    path = os.path.join(directory, name)
    with open(path + ".truth.json", encoding="utf-8") as f:
        truth = json.load(f)
    page0 = truth["pages"][0]
    cx, cy = page0["image"]["widthPx"] / 2.0, page0["image"]["heightPx"] / 2.0

    def about_centre(a: float, b: float, d: float, e: float) -> list[float]:
        return [a, b, cx - a * cx - b * cy, d, e, cy - d * cx - e * cy]

    def rot(deg: float) -> list[float]:
        t = math.radians(deg)
        return about_centre(math.cos(t), -math.sin(t), math.sin(t), math.cos(t))

    def m_scale_fields(p, k):
        for key in ("trueFeetPerInch", "trueFeetPerPt", "trueFeetPerPx"):
            p[key] *= k

    def m_one_point(p):
        q = p["points"][7]
        q["xPx"] += 2.0
        q["xPt"] += 2.0 * 72.0 / p["image"]["dpi"]
        q["xFrac"] = q["xPt"] / p["displayedSizePt"][0]

    def m_swap(p):
        a, b = p["points"][20], p["points"][30]
        for key in ("xPx", "yPx", "xPt", "yPt", "xFrac", "yFrac"):
            a[key], b[key] = b[key], a[key]

    def m_distance(p):
        p["distances"][0]["feet"] *= 1.0003

    def m_label(p):
        d = next(d for d in p["distances"] if d["label"] == "6'-0\"")
        d["label"] = "6'-1\""

    def m_segment(p):
        p["runs"][3]["segmentFeet"][4] *= 1.001

    def m_wider(p):
        p["displayedSizePt"][0] += 72.0 / p["image"]["dpi"]

    # (description, mutation, expected outcome): "pass", "pixels" = the pixel checks themselves must
    # reject it (the truth stays internally consistent), "any" = some check must reject it.
    cases = [
        ("unmodified truth (control)", lambda p: None, "pass"),
        ("all points shifted +2.0 px in x", lambda p: _move_everything(p, [1, 0, 2.0, 0, 1, 0]), "pixels"),
        ("all points shifted +0.5 px in x and y (half-pixel convention slip)", lambda p: _move_everything(p, [1, 0, 0.5, 0, 1, 0.5]), "pixels"),
        ("all points scaled 0.3 % about the page centre", lambda p: _move_everything(p, about_centre(1.003, 0, 0, 1.003)), "pixels"),
        ("all points rotated 0.15 degree about the page centre (wrong skew)", lambda p: _move_everything(p, rot(0.15)), "pixels"),
        ("all points rotated 1.0 degree (skew ignored altogether)", lambda p: _move_everything(p, rot(-1.0)), "pixels"),
        ("all points mirrored left-right", lambda p: _move_everything(p, about_centre(-1, 0, 0, 1)), "pixels"),
        ("all points turned 180 degrees (wrong quarter turn)", lambda p: _move_everything(p, about_centre(-1, 0, 0, -1)), "pixels"),
        ("one point shifted 2.0 px", m_one_point, "pixels"),
        ("coordinates of two points swapped (both still on a mark)", m_swap, "any"),
        ("true scale wrong by 0.05 %", lambda p: m_scale_fields(p, 1.0005), "any"),
        ("true scale off by a factor of 2 (half-size print not declared)", lambda p: m_scale_fields(p, 2.0), "any"),
        ("one distance wrong by 0.03 %", m_distance, "any"),
        ("one run segment wrong by 0.1 %", m_segment, "any"),
        ("a dimension label that does not match its feet", m_label, "any"),
        ("page declared 1 px wider than it is", m_wider, "any"),
        ("wrong filter declared", lambda p: p["image"].__setitem__("filter", "DCTDecode"), "any"),
    ]
    print(f"mutation test on {name}: the real truth must pass; every corrupted copy must be rejected")
    all_ok = True
    for label, mutate, want in cases:
        t = copy.deepcopy(truth)
        mutate(t["pages"][0])
        res = Result(name)
        doc = pymupdf.open(path)
        pop = poppler_images(path, None) if use_poppler else None
        try:
            verify_pdf_page(res, doc, 0, t["pages"][0], path, use_poppler=use_poppler, password=None, pop_images=pop,
                            spec=SPEC[name])
        except Exception as e:
            res.check(False, "verification ran to completion", f"{type(e).__name__}: {e}")
        doc.close()
        pixel_fails = [f for f in res.fails if any(k in f for k in PIXEL_CHECKS)]
        other_fails = [f for f in res.fails if f not in pixel_fails]
        if want == "pass":
            good = res.ok
        elif want == "pixels":
            good = bool(pixel_fails)
        else:
            good = not res.ok
        all_ok &= good
        verdict = "accepted" if res.ok else f"rejected by {len(pixel_fails)} pixel check(s) and {len(other_fails)} other check(s)"
        first = (pixel_fails or other_fails or [""])[0]
        print(f"  {'ok ' if good else 'BAD'} {label}: {verdict}" + (f"\n        e.g. {first[:170]}" if first else ""))

    # A different kind of fault, made in the PIXELS: the truth and the marks agree with each other,
    # but the drawing is somewhere else (as if the two rasterisers in the generator disagreed).
    # Everything is moved 2 px right and down, then each mark's disc is put back where it was.
    dpi = page0["image"]["dpi"]
    k = dpi / 72.0
    clear_r = page0["markClearRadiusPx"]
    doc = pymupdf.open(path)
    g = pix_gray(doc[0].get_pixmap(matrix=pymupdf.Matrix(k, k), colorspace=pymupdf.csGRAY, alpha=False)).copy()
    doc.close()
    pts = [(p["name"], p["xPt"] * k, p["yPt"] * k) for p in page0["points"]]
    pos = {n: (x, y) for n, x, y in pts}
    moved = np.full_like(g, 255)
    moved[2:, 2:] = g[:-2, :-2]
    for _, x, y in pts:
        x0, y0 = int(x - clear_r) - 2, int(y - clear_r) - 2
        x1, y1 = int(x + clear_r) + 3, int(y + clear_r) + 3
        X, Y = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5)
        disc = np.hypot(X - x, Y - y) <= clear_r
        moved[y0:y1, x0:x1][disc] = g[y0:y1, x0:x1][disc]
    for label, image, want_marks_ok, want_lines_ok in (
            ("pixels unmodified (control for the linework check)", g, True, True),
            ("pixels: the drawing moved 2 px relative to the marks; truth and marks still agree", moved, True, False)):
        rm, rl = Result(name), Result(name)
        check_marks(rm, "page 1", measure_points(image, pts, clear_r))
        lw = measure_linework(image, page0, pos, clear_r)
        check_linework(rl, "page 1", lw)
        good = rm.ok == want_marks_ok and rl.ok == want_lines_ok
        all_ok &= good
        print(f"  {'ok ' if good else 'BAD'} {label}: mark checks {'pass' if rm.ok else 'FAIL'}, "
              f"linework check {'passes' if rl.ok else 'REJECTS it'} (max line offset {lw['max']:.3f} px, {lw['n']} of {lw['segments']} lines measured)"
              + (f"\n        e.g. {rl.fails[0][:170]}" if rl.fails else ""))
    print("mutation test " + ("PASSED: every corruption was caught and the real truth was accepted" if all_ok else "FAILED"))
    return all_ok


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", default=DEFAULT_DIR, help="fixture directory (default: fixtures/generated)")
    ap.add_argument("--only", action="append", default=[], metavar="NAME", help="verify only this fixture (repeatable)")
    ap.add_argument("--quick", action="store_true", help="verify only the fixtures marked quick")
    ap.add_argument("--no-poppler", action="store_true", help="skip the second renderer (poppler / ImageMagick)")
    ap.add_argument("--splash", action="store_true",
                    help="also measure pdftoppm (poppler's Splash backend); informational, see the note at the top")
    ap.add_argument("--require-all", action="store_true", help="fail if any catalogue fixture is absent")
    ap.add_argument("--mutation-test", action="store_true", help="corrupt a truth file in memory and check that it is rejected")
    ap.add_argument("--json", metavar="FILE", help="also write the results as JSON")
    ap.add_argument("-v", "--verbose", action="store_true", help="print the per-page measurements")
    args = ap.parse_args(argv)

    global SPLASH, TMP_DIR
    use_poppler = not args.no_poppler
    if use_poppler and not (shutil.which("pdftocairo") and shutil.which("pdfimages") and shutil.which("pdfinfo")):
        print("error: poppler-utils (pdftocairo, pdfimages, pdfinfo) not found; install it or pass --no-poppler", file=sys.stderr)
        return 2
    SPLASH = args.splash and shutil.which("pdftoppm") is not None
    TMP_DIR = os.path.join(args.dir, ".verify-tmp")
    os.makedirs(TMP_DIR, exist_ok=True)
    try:
        return _main(args, use_poppler)
    finally:
        shutil.rmtree(TMP_DIR, ignore_errors=True)


def _main(args, use_poppler: bool) -> int:
    if args.mutation_test:
        return 0 if mutation_test(args.dir, use_poppler) else 1

    with open(os.path.join(args.dir, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    pop_v = run(["pdftocairo", "-v"]).stderr.decode("latin-1").splitlines()[0] if use_poppler else "not used"
    print(f"verify.py: fixtures in {args.dir}")
    print(f"renderers: {pymupdf.__doc__.splitlines()[0]} | {pop_v}")
    print(f"tolerances: mark centre {TOL_MARK_PX} px, mean bias {TOL_BIAS_PX} px, best-fit {TOL_FIT_PX} px, "
          f"drawn lines {TOL_LINE_PX} px, distances {TOL_DISTANCE_REL * 100:g} %")
    results, absent = [], []
    t0 = time.perf_counter()
    for entry in manifest["fixtures"]:
        if args.only and entry["name"] not in args.only:
            continue
        if args.quick and not entry["quick"]:
            continue
        if not entry["present"]:
            absent.append((entry["name"], entry.get("reason", "")))
            print(f"ABSENT {entry['name']:30s} {entry.get('reason', '')}")
            continue
        res = verify_fixture(entry, args.dir, use_poppler)
        results.append(res)
        print(f"{'PASS  ' if res.ok else 'FAIL  '} {res.name:30s} {res.checks:5d} checks {res.seconds:6.1f} s  {summary_line(res)}")
        if args.verbose or not res.ok:
            for line in res.infos:
                print(f"         . {line}")
        for line in res.fails[:12]:
            print(f"         FAILED {line}")
        if len(res.fails) > 12:
            print(f"         ... and {len(res.fails) - 12} more failed checks")
    passed = sum(1 for r in results if r.ok)
    total_checks = sum(r.checks for r in results)
    total_marks = sum(r.stats.get("mupdf", {}).get("n", 0) for r in results)
    worst = max((r.stats.get(k, {}).get("max", 0.0) for r in results for k in ("mupdf", "embedded", "poppler", "second")), default=0.0)
    total_lines = sum(r.stats.get("linework", {}).get("n", 0) for r in results)
    worst_line = max((r.stats.get("linework", {}).get("max", 0.0) for r in results), default=0.0)
    print(f"RESULT: {passed} of {len(results)} fixtures passed, {len(results) - passed} failed, {len(absent)} absent; "
          f"{total_checks} checks; {total_marks} truth points measured; worst mark error {worst:.3f} px "
          f"(limit {TOL_MARK_PX}); {total_lines} drawn lines measured, worst offset {worst_line:.3f} px "
          f"(limit {TOL_LINE_PX}); {time.perf_counter() - t0:.1f} s")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump({"passed": passed, "failed": len(results) - passed, "absent": [a[0] for a in absent],
                       "fixtures": [{"name": r.name, "ok": r.ok, "checks": r.checks, "seconds": round(r.seconds, 2),
                                     "fails": r.fails, "infos": r.infos,
                                     "stats": {k: v for k, v in r.stats.items()}} for r in results]}, f, indent=1)
    if passed != len(results):
        return 1
    if args.require_all and absent:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
