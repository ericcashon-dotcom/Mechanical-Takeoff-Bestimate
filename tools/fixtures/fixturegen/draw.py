"""Display list: the drawing as resolution-independent primitives.

All coordinates are PAPER INCHES on the upright, full-size sheet: origin at the
sheet's top-left corner, x right, y down. The same display list is rasterised
by raster.py (scanned fixtures) and written as vector paths by vector.py.

Paint order is list order. Marks are special: they are stamped AFTER every
ordinary item, each one first clearing a white disc around its truth point so
that nothing else on the drawing can touch the mark (see Mark).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

Color = tuple[int, int, int]
BLACK: Color = (0, 0, 0)
WHITE: Color = (255, 255, 255)
RED: Color = (214, 32, 32)
BLUE: Color = (24, 64, 208)


@dataclass(frozen=True)
class Line:
    x0: float
    y0: float
    x1: float
    y1: float
    w: float                      # stroke width, inches
    color: Color = BLACK
    cap: str = "butt"             # "butt" | "square" | "round"


@dataclass(frozen=True)
class Poly:
    pts: tuple[tuple[float, float], ...]   # filled polygon
    color: Color = BLACK


@dataclass(frozen=True)
class Disc:
    cx: float
    cy: float
    r: float
    color: Color = BLACK


@dataclass(frozen=True)
class Ring:
    cx: float
    cy: float
    r: float                      # radius to the stroke centreline
    w: float
    color: Color = BLACK


@dataclass(frozen=True)
class Text:
    x: float
    y: float
    s: str
    size: float                   # CAP HEIGHT in inches
    ha: str = "l"                 # "l" | "m" | "r"
    va: str = "s"                 # "s" baseline | "m" middle of cap height | "t" cap top
    rot: int = 0                  # 0, or 90 = reads bottom-to-top
    font: str = "sans"            # "sans" | "sansb" | "ttf" | "ttfb"
    color: Color = BLACK


@dataclass(frozen=True)
class Stroke:
    """One straight stroke of a mark, centred on the mark's truth point."""
    ux: float                     # unit direction
    uy: float
    half_len: float               # inches; may exceed the clear radius (then clipped by it)
    w: float                      # inches


@dataclass(frozen=True)
class Mark:
    """A verifiable target for one truth point.

    Rendering: paint a white disc of radius clear_r centred on (x, y), then the
    strokes, clipped to that disc. Every stroke passes through the centre and
    is symmetric about it, so the ink inside the disc is point-symmetric about
    the truth point and its centroid IS the truth point.

    kind "cross": a small plus sign that fits wholly inside the disc.
    kind "tick":  dimension line + extension/grid/wall line + 45-degree tick,
                  the first two running right through the disc.
    """
    name: str
    kind: str
    x: float
    y: float
    clear_r: float
    strokes: tuple[Stroke, ...]
    color: Color = BLACK


@dataclass
class Sheet:
    paper_w: float                # inches
    paper_h: float
    items: list = field(default_factory=list)
    marks: list[Mark] = field(default_factory=list)

    def add(self, *items) -> None:
        self.items.extend(items)


# -- helpers that expand into primitives -----------------------------------

def dashed(x0: float, y0: float, x1: float, y1: float, w: float, pattern: tuple[float, ...],
           color: Color = BLACK) -> list[Line]:
    """A dashed line as explicit segments. pattern = (dash, gap, dash, gap, ...) in inches."""
    length = math.hypot(x1 - x0, y1 - y0)
    if length <= 0:
        return []
    ux, uy = (x1 - x0) / length, (y1 - y0) / length
    out: list[Line] = []
    pos = 0.0
    i = 0
    while pos < length - 1e-9:
        seg = pattern[i % len(pattern)]
        end = min(length, pos + seg)
        if i % 2 == 0 and end > pos:
            out.append(Line(x0 + ux * pos, y0 + uy * pos, x0 + ux * end, y0 + uy * end, w, color))
        pos = end
        i += 1
    return out


def polyline(pts: list[tuple[float, float]], w: float, color: Color = BLACK, cap: str = "butt",
             closed: bool = False) -> list[Line]:
    out = []
    n = len(pts)
    for i in range(n if closed else n - 1):
        (xa, ya), (xb, yb) = pts[i], pts[(i + 1) % n]
        out.append(Line(xa, ya, xb, yb, w, color, cap))
    return out


def arc(cx: float, cy: float, r: float, a0_deg: float, a1_deg: float, w: float, color: Color = BLACK,
        step_deg: float = 6.0) -> list[Line]:
    """Circular arc approximated by short chords. Angles in degrees, 0 = +x, positive = towards +y."""
    n = max(2, int(math.ceil(abs(a1_deg - a0_deg) / step_deg)))
    pts = []
    for i in range(n + 1):
        a = math.radians(a0_deg + (a1_deg - a0_deg) * i / n)
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return polyline(pts, w, color, cap="round")
