"""The synthetic drawing: a mechanical/plumbing floor plan defined in REAL-WORLD FEET.

Model space: feet, origin at the building's grid corner A/1 (top-left on the
sheet), x to the right (east), y DOWN the sheet (south). A model point maps to
paper inches by  paper = origin + feet * scale  where scale is the STATED scale
in inches per foot. Nothing else moves a truth point on the full-size sheet.

A plan produces
* a display list (draw.Sheet) that raster.py / vector.py turn into pixels/paths,
* the truth: named points, named distances (dimension strings) and pipe runs.

Every truth point carries a Mark (see draw.Mark): a dimension tick sitting on
the crossing of a dimension line and a grid/wall line, or a small crosshair at
a pipe-run vertex.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass, field
from fractions import Fraction

from . import draw
from .draw import BLACK, BLUE, RED, Line, Mark, Poly, Ring, Sheet, Stroke, Text
from .geom import format_feet_inches, scale_text

F = Fraction


# ---------------------------------------------------------------------------
# Style: pen widths, text heights and mark sizes, all in PAPER INCHES.
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Style:
    pen_thin: float = 0.0100       # 3 px at 300 DPI
    pen_run: float = 0.0167        # 5 px
    pen_wall: float = 0.0233       # 7 px
    pen_ext: float = 0.0367        # 11 px
    pen_tick: float = 0.0200       # 6 px
    pen_border: float = 0.0300     # 9 px
    text_dim: float = 0.090        # cap heights
    text_note: float = 0.085
    text_room: float = 0.105
    text_small: float = 0.055
    text_title: float = 0.20
    tick_half: float = 0.050       # half length of the 45-degree dimension tick
    mark_clear: float = 0.075      # radius of the white disc around every truth point
    cross_half: float = 0.045      # half length of a crosshair arm
    dim_past: float = 0.125        # dimension line runs this far past its end ticks
    bubble_r: float = 0.21
    dim1: float = 0.95             # offset of the bay dimension string from the building
    dim2: float = 1.50             # offset of the overall dimension string
    bubble_off: float = 2.25       # offset of the grid-bubble centres
    margin: float = 0.5            # sheet border inset


STYLE_LARGE = Style()
STYLE_SMALL = Style(
    pen_thin=0.0133, pen_run=0.0200, pen_wall=0.0267, pen_ext=0.0400, pen_tick=0.0233, pen_border=0.0333,
    text_dim=0.075, text_note=0.068, text_room=0.080, text_small=0.050, text_title=0.14,
    tick_half=0.060, mark_clear=0.090, cross_half=0.055, dim_past=0.14, bubble_r=0.17,
    dim1=0.55, dim2=0.95, bubble_off=1.42, margin=0.3,
)


@dataclass(frozen=True)
class PlanSpec:
    key: str                       # unique cache key
    kind: str                      # "large" | "small"
    paper_w: float                 # full-size sheet, inches, UPRIGHT (landscape)
    paper_h: float
    scale: Fraction                # stated scale, inches per foot
    sheet_number: str
    sheet_name: str
    bays_x: tuple[int, ...] = ()   # feet
    bays_y: tuple[int, ...] = ()
    origin: tuple[float, float] = (0.0, 0.0)   # paper inches of grid corner A/1
    variant: int = 0
    sheet_index: int = 1
    sheet_total: int = 1
    color_markups: bool = False    # red/blue markups (only visible in colour renders)
    vector_extras: bool = False    # dense ceiling grid + hatching (vector-cad.pdf)
    style: Style = STYLE_LARGE


@dataclass(frozen=True)
class TruthPoint:
    name: str
    kind: str                      # "tick" | "cross"
    x_ft: float
    y_ft: float
    x_in: float                    # on the upright full-size sheet
    y_in: float
    clear_r_in: float


@dataclass(frozen=True)
class TruthDistance:
    name: str
    role: str                      # overall-width | overall-depth | bay | room | short | check
    a: str
    b: str
    feet: float
    label: str | None              # text drawn on the sheet; None = not drawn (check distance)


@dataclass(frozen=True)
class TruthRun:
    name: str
    description: str
    label: str
    points: tuple[str, ...]
    segment_feet: tuple[float, ...]
    total_feet: float


@dataclass
class Plan:
    spec: PlanSpec
    sheet: Sheet
    points: dict[str, TruthPoint] = field(default_factory=dict)
    distances: list[TruthDistance] = field(default_factory=list)
    runs: list[TruthRun] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)      # exactly the note lines drawn on the sheet
    extra_line_segments: int = 0                          # vector-cad only: ceiling grid, diffusers, hatch

    @property
    def stated_scale_text(self) -> str:
        return scale_text(self.spec.scale)

    @property
    def stated_feet_per_inch(self) -> float:
        return float(1 / self.spec.scale)


def _cum(bays) -> list[int]:
    out = [0]
    for b in bays:
        out.append(out[-1] + b)
    return out


_SQ = math.sqrt(0.5)


class _Builder:
    def __init__(self, spec: PlanSpec):
        self.spec = spec
        self.st = spec.style
        self.s = float(spec.scale)
        self.ox, self.oy = spec.origin
        self.sheet = Sheet(spec.paper_w, spec.paper_h)
        self.plan = Plan(spec, self.sheet)
        self.over: list = []       # painted after the base linework (dimensions, runs, labels)

    # -- coordinate helpers ---------------------------------------------------
    def P(self, xf, yf) -> tuple[float, float]:
        return (self.ox + float(xf) * self.s, self.oy + float(yf) * self.s)

    def add(self, *items) -> None:
        self.sheet.items.extend(items)

    # -- truth points ---------------------------------------------------------
    def _point(self, name: str, kind: str, xf: float, yf: float, strokes: tuple[Stroke, ...]) -> None:
        if name in self.plan.points:
            raise ValueError(f"duplicate truth point {name}")
        x, y = self.P(xf, yf)
        self.plan.points[name] = TruthPoint(name, kind, float(xf), float(yf), x, y, self.st.mark_clear)
        self.sheet.marks.append(Mark(name, kind, x, y, self.st.mark_clear, strokes))

    def tick(self, name: str, xf: float, yf: float, horizontal_dim: bool, cross_w: float) -> None:
        """Dimension tick on the crossing of a dimension line and a grid/wall line."""
        big = 10.0  # inches: longer than any clear radius, so clipped by the disc
        if horizontal_dim:
            dim_st, cross_st = Stroke(1, 0, big, self.st.pen_thin), Stroke(0, 1, big, cross_w)
        else:
            dim_st, cross_st = Stroke(0, 1, big, self.st.pen_thin), Stroke(1, 0, big, cross_w)
        self._point(name, "tick", xf, yf, (dim_st, cross_st, Stroke(_SQ, -_SQ, self.st.tick_half, self.st.pen_tick)))

    def cross(self, name: str, xf: float, yf: float) -> None:
        c, w = self.st.cross_half, self.st.pen_thin
        self._point(name, "cross", xf, yf, (Stroke(1, 0, c, w), Stroke(0, 1, c, w)))

    # -- dimension strings ------------------------------------------------------
    def dim_chain(self, prefix: str, stations: list, fixed, horizontal: bool, cross_w: float,
                  names: list[tuple[str, str]], text_side: int = -1) -> None:
        """A dimension string.

        stations: coordinates (feet) along the string; fixed: the other
        coordinate (feet) of the dimension line. names[i] = (distance name,
        role) for the interval stations[i] -> stations[i+1].
        """
        st = self.st
        pts = []
        for i, v in enumerate(stations):
            xf, yf = (v, fixed) if horizontal else (fixed, v)
            self.tick(f"{prefix}.{i}", float(xf), float(yf), horizontal, cross_w)
            pts.append((float(xf), float(yf)))
        (x0, y0), (x1, y1) = self.P(*pts[0]), self.P(*pts[-1])
        if horizontal:
            self.over.append(Line(x0 - st.dim_past, y0, x1 + st.dim_past, y1, st.pen_thin))
        else:
            self.over.append(Line(x0, y0 - st.dim_past, x1, y1 + st.dim_past, st.pen_thin))
        for i in range(len(stations) - 1):
            length = Fraction(stations[i + 1]) - Fraction(stations[i])
            label = format_feet_inches(length)
            (ax, ay), (bx, by) = self.P(*pts[i]), self.P(*pts[i + 1])
            gap = 0.045
            # A label that does not fit between its two ticks is written just beyond the second one.
            text_len = 0.8 * st.text_dim * len(label)
            span = math.hypot(bx - ax, by - ay)
            shift = 0.0 if span >= text_len + 2 * st.mark_clear + 0.05 else span / 2 + st.mark_clear + 0.05 + text_len / 2
            if horizontal:
                self.over.append(Text((ax + bx) / 2 + shift,
                                      ay + text_side * gap if text_side < 0 else ay + gap + st.text_dim,
                                      label, st.text_dim, ha="m", va="s"))
            else:
                self.over.append(Text(ax + text_side * gap if text_side < 0 else ax + gap + st.text_dim,
                                      (ay + by) / 2 + shift, label, st.text_dim, ha="m", va="s", rot=90))
            name, role = names[i]
            feet = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
            if abs(feet - float(length)) > 1e-9:
                raise AssertionError("dimension label does not equal the model distance")
            self.plan.distances.append(TruthDistance(name, role, f"{prefix}.{i}", f"{prefix}.{i + 1}", feet, label))

    def check_distance(self, name: str, a: str, b: str) -> None:
        pa, pb = self.plan.points[a], self.plan.points[b]
        self.plan.distances.append(
            TruthDistance(name, "check", a, b, math.hypot(pb.x_ft - pa.x_ft, pb.y_ft - pa.y_ft), None))

    # -- pipe runs --------------------------------------------------------------
    def run(self, idx: int, description: str, label: str, verts: list[tuple[float, float]],
            label_at: tuple[float, float] | None = None) -> None:
        """A pipe run: a polyline through `verts` (feet) with a crosshair at every vertex.

        label_at: where to write the run's label (feet, left end of the baseline);
        default is just below the first vertex."""
        st = self.st
        name = f"RUN-{idx}"
        verts = [(float(x), float(y)) for x, y in verts]
        pnames = []
        for i, (xf, yf) in enumerate(verts, start=1):
            pn = f"R{idx}.{i}"
            self.cross(pn, xf, yf)
            pnames.append(pn)
        seg = []
        for i in range(len(verts) - 1):
            (xa, ya), (xb, yb) = verts[i], verts[i + 1]
            d = math.hypot(xb - xa, yb - ya)
            if d <= 0:
                raise ValueError("zero-length run segment")
            seg.append(d)
            (pax, pay), (pbx, pby) = self.P(xa, ya), self.P(xb, yb)
            self.over.append(Line(pax, pay, pbx, pby, st.pen_run))
        self.plan.runs.append(TruthRun(name, description, label, tuple(pnames), tuple(seg), math.fsum(seg)))
        # vertex labels, placed diagonally away from the incident segments
        for i, (xf, yf) in enumerate(verts):
            dirs = []
            if i > 0:
                dirs.append(math.atan2(verts[i - 1][1] - yf, verts[i - 1][0] - xf))
            if i < len(verts) - 1:
                dirs.append(math.atan2(verts[i + 1][1] - yf, verts[i + 1][0] - xf))
            best, best_clear = None, -1.0
            for cand in (-45.0, -135.0, 45.0, 135.0):
                a = math.radians(cand)
                clear = min(abs(math.atan2(math.sin(a - d), math.cos(a - d))) for d in dirs)
                if clear > best_clear + 1e-9:
                    best, best_clear = a, clear
            px, py = self.P(xf, yf)
            off = st.mark_clear + 0.015
            tx, ty = px + math.cos(best) * off, py + math.sin(best) * off
            self.over.append(Text(tx, ty, f"{idx}.{i + 1}", st.text_small,
                                  ha="l" if math.cos(best) > 0 else "r", va="t" if math.sin(best) > 0 else "s"))
        # run label
        if label_at is None:
            px, py = self.P(*verts[0])
            lx, ly = px - st.mark_clear - 0.03, py + st.mark_clear + 0.05 + st.text_note
        else:
            lx, ly = self.P(*label_at)
        self.over.append(Text(lx, ly, f"{name}  {label}", st.text_note, ha="l", va="s", font="sansb"))

    # -- finishing ----------------------------------------------------------------
    def finish(self) -> Plan:
        self.sheet.items.extend(self.over)
        st = self.st
        marks = self.sheet.marks
        for m in marks:
            if not (st.margin + m.clear_r < m.x < self.spec.paper_w - st.margin - m.clear_r
                    and st.margin + m.clear_r < m.y < self.spec.paper_h - st.margin - m.clear_r):
                raise ValueError(f"{self.spec.key}: truth point {m.name} is outside the sheet border")
        # No two marks may touch: each needs its own clear disc.
        cells: dict[tuple[int, int], list[Mark]] = {}
        cell = 4 * st.mark_clear
        for m in marks:
            cx, cy = int(m.x // cell), int(m.y // cell)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for o in cells.get((cx + dx, cy + dy), ()):
                        if math.hypot(o.x - m.x, o.y - m.y) < o.clear_r + m.clear_r + 0.02:
                            raise ValueError(f"{self.spec.key}: truth points {o.name} and {m.name} are too close")
            cells.setdefault((cx, cy), []).append(m)
        return self.plan


# ---------------------------------------------------------------------------
# Shared sheet furniture
# ---------------------------------------------------------------------------

_NOTES = [
    "GENERAL NOTES:",
    "1. THIS SHEET IS A SYNTHETIC TEST FIXTURE. IT IS NOT A REAL BUILDING.",
    "2. ALL DIMENSIONS ARE TO GRID LINES AND WALL CENTRELINES U.N.O.",
    "3. VERIFY ALL DIMENSIONS IN FIELD. DO NOT SCALE DRAWINGS.",
    "4. PIPE RUNS ARE SHOWN DIAGRAMMATICALLY. CROSSHAIRS MARK RUN VERTICES.",
    "5. PROVIDE ISOLATION VALVES AT ALL BRANCHES FROM MAINS.",
    "6. COORDINATE ALL PIPING WITH STRUCTURE, DUCTWORK AND LIGHTING.",
]

_ROOM_NAMES = ["OFFICE", "STORAGE", "MECH RM", "ELEC RM", "JANITOR", "CONFERENCE", "BREAK RM", "LAB",
               "TOILET", "RECEIVING", "WORKSHOP", "FILES", "DATA RM", "LOBBY", "COPY RM", "LOCKERS"]


def _border_and_title_large(b: _Builder) -> float:
    """Sheet border and a right-hand title strip. Returns the x of the strip's left edge."""
    sp, st = b.spec, b.st
    m = st.margin
    w, h = sp.paper_w, sp.paper_h
    b.add(*draw.polyline([(m, m), (w - m, m), (w - m, h - m), (m, h - m)], st.pen_border, cap="square", closed=True))
    tw = 3.6
    x0 = w - m - tw
    b.add(Line(x0, m, x0, h - m, st.pen_border))
    rows = [h - m - 1.6, h - m - 2.6, h - m - 3.6, h - m - 5.2, h - m - 7.0]
    for y in rows:
        b.add(Line(x0, y, w - m, y, st.pen_thin))
    cx = x0 + tw / 2
    pad = 0.12
    b.add(Text(x0 + pad, h - m - 1.6 + pad + st.text_small, "SHEET NUMBER", st.text_small, font="ttf"))
    b.add(Text(cx, h - m - 0.45, sp.sheet_number, 0.62, ha="m", va="s", font="ttfb"))
    b.add(Text(x0 + pad, h - m - 2.6 + pad + st.text_small, "SCALE", st.text_small, font="ttf"))
    b.add(Text(cx, h - m - 1.6 - 0.3, scale_text(sp.scale), st.text_title, ha="m", va="s", font="ttfb"))
    b.add(Text(x0 + pad, h - m - 3.6 + pad + st.text_small, "SHEET", st.text_small, font="ttf"))
    b.add(Text(cx, h - m - 2.6 - 0.32, f"{sp.sheet_index} OF {sp.sheet_total}", 0.16, ha="m", va="s", font="ttf"))
    b.add(Text(x0 + pad, h - m - 5.2 + pad + st.text_small, "SHEET TITLE", st.text_small, font="ttf"))
    parts = sp.sheet_name.split(" - ")
    for i, part in enumerate(parts):
        size = min(st.text_title, (tw - 0.4) / (1.0 * max(1, len(part))))
        b.add(Text(cx, h - m - 5.2 + 0.62 + i * 0.36, part, size, ha="m", va="s", font="ttfb"))
    b.add(Text(x0 + pad, h - m - 7.0 + pad + st.text_small, "PROJECT", st.text_small, font="ttf"))
    b.add(Text(cx, h - m - 7.0 + 0.62, "FIXTURE BUILDING", st.text_title, ha="m", va="s", font="ttfb"))
    b.add(Text(cx, h - m - 7.0 + 1.0, "SYNTHETIC TEST SHEET", 0.13, ha="m", va="s", font="ttf"))
    b.add(Text(cx, h - m - 7.0 + 1.3, "NOT FOR CONSTRUCTION", 0.13, ha="m", va="s", font="ttf"))
    b.add(Text(cx, m + 0.75, "PIPE TAKEOFF", 0.28, ha="m", va="s", font="ttfb"))
    b.add(Text(cx, m + 1.15, "TEST FIXTURES", 0.2, ha="m", va="s", font="ttf"))
    return x0


def _view_title(b: _Builder, x: float, y: float, size: float) -> None:
    sp, st = b.spec, b.st
    b.add(Text(x, y, sp.sheet_name, size, font="sansb"))
    b.add(Line(x, y + 0.06, x + size * 0.82 * len(sp.sheet_name) + 0.3, y + 0.06, st.pen_run))
    b.add(Text(x, y + 0.1 + size * 0.75, f"SCALE: {scale_text(sp.scale)}", size * 0.62))


def _notes(b: _Builder, x: float, y: float, lines: list[str]) -> None:
    st = b.st
    for i, line in enumerate(lines):
        b.add(Text(x, y + i * st.text_note * 2.1, line, st.text_note, font="sansb" if i == 0 else "sans"))
    b.plan.notes = list(lines)


def _grid(b: _Builder, xs: list[int], ys: list[int]) -> None:
    """Column grid: dash-dot lines, bubbles at the top and left, columns at the crossings."""
    st, s = b.st, b.s
    W, D = xs[-1], ys[-1]
    pat = (0.55, 0.07, 0.09, 0.07)
    past = 0.35
    for i, xf in enumerate(xs):
        px, top = b.P(xf, 0)
        _, bot = b.P(xf, D)
        cy = top - st.bubble_off
        b.add(*draw.dashed(px, cy + st.bubble_r, px, bot + past, st.pen_thin, pat))
        b.add(Ring(px, cy, st.bubble_r, st.pen_thin))
        b.add(Text(px, cy, chr(ord("A") + i), st.bubble_r * 0.85, ha="m", va="m", font="sansb"))
    for j, yf in enumerate(ys):
        left, py = b.P(0, yf)
        right, _ = b.P(W, yf)
        cx = left - st.bubble_off
        b.add(*draw.dashed(cx + st.bubble_r, py, right + past, py, st.pen_thin, pat))
        b.add(Ring(cx, py, st.bubble_r, st.pen_thin))
        b.add(Text(cx, py, str(j + 1), st.bubble_r * 0.85, ha="m", va="m", font="sansb"))
    col = min(0.07, 0.6 * s)  # half size of a column, paper inches
    for xf in xs:
        for yf in ys:
            px, py = b.P(xf, yf)
            b.add(Poly(((px - col, py - col), (px + col, py - col), (px + col, py + col), (px - col, py + col))))


def _outer_dims(b: _Builder, xs: list[int], ys: list[int]) -> None:
    st, s = b.st, b.s
    W, D = xs[-1], ys[-1]
    y1, y2 = -st.dim1 / s, -st.dim2 / s
    b.dim_chain("TOP1", xs, y1, True, st.pen_thin, [(f"bay-x-{i + 1}", "bay") for i in range(len(xs) - 1)])
    b.dim_chain("TOP2", [0, W], y2, True, st.pen_thin, [("overall-width", "overall-width")])
    b.dim_chain("LEFT1", ys, y1, False, st.pen_thin, [(f"bay-y-{j + 1}", "bay") for j in range(len(ys) - 1)])
    b.dim_chain("LEFT2", [0, D], y2, False, st.pen_thin, [("overall-depth", "overall-depth")])


def _door(b: _Builder, hx, hy, width, into: int, hinge_left: bool = True) -> None:
    """Door leaf + swing arc. (hx, hy) = hinge on a horizontal wall; into = -1 north, +1 south."""
    st = b.st
    px, py = b.P(hx, hy)
    r = float(width) * b.s
    b.add(Line(px, py, px, py + into * r, st.pen_thin))
    if hinge_left:
        a0, a1 = (270.0, 360.0) if into < 0 else (90.0, 0.0)
    else:
        a0, a1 = (270.0, 180.0) if into < 0 else (90.0, 180.0)
    b.add(*draw.arc(px, py, r, a0, a1, st.pen_thin * 0.8))


# ---------------------------------------------------------------------------
# The large plan (ARCH D / E1 / E sheets)
# ---------------------------------------------------------------------------

def build_large(spec: PlanSpec) -> Plan:
    b = _Builder(spec)
    st, s = b.st, b.s
    rnd = random.Random(spec.variant * 7919 + 17)
    xs, ys = _cum(spec.bays_x), _cum(spec.bays_y)
    W, D = xs[-1], ys[-1]

    _border_and_title_large(b)
    _grid(b, xs, ys)

    # exterior wall on the outer grid lines
    b.add(*draw.polyline([b.P(0, 0), b.P(W, 0), b.P(W, D), b.P(0, D)], st.pen_ext, cap="square", closed=True))

    # corridor (east-west), walls 4 ft south of a grid line so they never sit on one
    cw = [F(6), F(13, 2), F(11, 2), F(6), F(25, 4), F(6)][spec.variant % 6]
    # the grid line nearest mid-depth that leaves room for the runs on both sides
    fits = [j for j in range(1, len(ys) - 1) if ys[j] + 4 >= 40 and float(D - (ys[j] + 4 + cw)) >= 46]
    if not fits:
        raise ValueError(f"{spec.key}: building too shallow for the run layout")
    jm = min(fits, key=lambda j: (abs(ys[j] + 4 + float(cw) / 2 - D / 2), j))
    yc0 = F(ys[jm] + 4)
    yc1 = yc0 + cw
    if W < 156:
        raise ValueError(f"{spec.key}: building too narrow for the run layout")

    offs_n = [F(3), F(4), F(5), F(7, 2), F(9, 2), F(10, 3), F(17, 4)]
    offs_s = [F(4), F(3), F(11, 2), F(13, 3), F(5), F(15, 4)]
    part_n = [F(xs[i]) + rnd.choice(offs_n) for i in range(1, len(xs) - 1)]
    part_s = [F(xs[i]) - rnd.choice(offs_s) for i in range(1, len(xs) - 1)]
    # drop one partition on each side to get one double-width room (never the first two north ones:
    # the room dimension needs them)
    if len(part_n) > 4:
        del part_n[rnd.randrange(3, len(part_n))]
    if len(part_s) > 4:
        del part_s[rnd.randrange(1, len(part_s))]
    for xp in part_n:
        b.add(Line(*b.P(xp, 0), *b.P(xp, yc0), st.pen_wall))
    for xp in part_s:
        b.add(Line(*b.P(xp, yc1), *b.P(xp, D), st.pen_wall))

    door_w = F(3)
    gaps_n, gaps_s = [], []
    room_no = 100 * (1 + spec.variant % 4)
    names = _ROOM_NAMES[:]
    rnd.shuffle(names)
    k = 0
    for side, parts, gaps, ya, yb in (("n", part_n, gaps_n, F(0), yc0), ("s", part_s, gaps_s, yc1, F(D))):
        edges = [F(0)] + parts + [F(W)]
        for i in range(len(edges) - 1):
            x0, x1 = edges[i], edges[i + 1]
            hinge = x0 + 2
            gaps.append((hinge, hinge + door_w))
            if side == "n":
                _door(b, hinge, yc0, door_w, -1)
            else:
                _door(b, hinge, yc1, door_w, +1)
            k += 1
            cxp, cyp = b.P((x0 + x1) / 2, (ya + yb) / 2)
            b.add(Text(cxp, cyp, names[k % len(names)], st.text_room, ha="m", va="s"))
            b.add(Text(cxp, cyp + st.text_room * 1.7, str(room_no + k), st.text_room, ha="m", va="s"))
    for yw, gaps in ((yc0, gaps_n), (yc1, gaps_s)):
        x = F(0)
        for g0, g1 in gaps:
            b.add(Line(*b.P(x, yw), *b.P(g0, yw), st.pen_wall))
            x = g1
        b.add(Line(*b.P(x, yw), *b.P(W, yw), st.pen_wall))

    _outer_dims(b, xs, ys)

    # room dimension: between the first two north partitions (wall centrelines)
    yr = 13
    b.dim_chain("ROOM", [part_n[0], part_n[1]], yr, True, st.pen_wall, [("room-width", "room")])

    # corridor width: the short dimension. Needs both walls unbroken around it.
    clear_ft = 2.5 + st.mark_clear / s
    def ok(xc: float) -> bool:
        for g0, g1 in gaps_n + gaps_s:
            if float(g0) - clear_ft < xc < float(g1) + clear_ft:
                return False
        for xp in part_n + part_s:
            if abs(float(xp) - xc) < clear_ft:
                return False
        return all(abs(xg - xc) >= clear_ft for xg in xs)
    xcorr = next((c for c in (W // 2 + d for d in range(0, 30)) if ok(c)), None)
    if xcorr is None:
        raise ValueError(f"{spec.key}: no place for the corridor dimension")
    b.dim_chain("CORR", [yc0, yc1], xcorr, False, st.pen_wall, [("corridor-width", "short")])

    # --- pipe runs ---------------------------------------------------------------
    def path(start, moves):
        x, y = F(start[0]), F(start[1])
        out = [(x, y)]
        for dx, dy in moves:
            x, y = x + F(dx), y + F(dy)
            out.append((x, y))
        return out

    v = [rnd.randrange(0, 3) for _ in range(8)]
    # per-sheet length variations, so that the sheets of a set do not share run totals
    e = [rnd.choice([F(0), F(1, 2), F(1), F(3, 2), F(2)]) for _ in range(5)]

    # RUN-1: one straight segment
    y1 = 6 + v[0] - 1
    b.run(1, "straight, one segment", '2" CW', [(10 + v[1] * 2, y1), (W - 30 - v[2] * 3, y1)])

    # RUN-2: several 90-degree turns
    b.run(2, "six 90-degree turns", '1-1/2" HW',
          path((8 + v[3], yc0 - 8), [(0, -14), (22 + e[0], 0), (0, 8), (18 + e[1], 0), (0, -12), (16, 0), (0, 6)]))

    # RUN-3: 45-degree turns
    b.run(3, "45-degree turns", '3" SAN',
          path((min(W // 2 + 6, W - 80) + v[4], yc1 + 8),
               [(14 + e[2], 0), (8, 8), (16, 0), (10, -10), (12, 0), (6, 6), (0, 8)]))

    # RUN-4: long run, many segments, mixed 90 and 45 degree turns
    if s >= 0.09:
        cycle = [(16, 0), (0, -6), (14, 0), (4, 4), (18, 0), (0, -5), (12, 0), (5, 5), (15, 0), (0, 2)]
    else:   # 1/16 in scale: a 2 ft jog is only 1/8 in on paper, too short for two crosshairs
        cycle = [(16, 0), (0, -8), (14, 0), (4, 4), (18, 0), (0, -5), (12, 0), (5, 5), (15, 0), (0, 4)]
    assert sum(dy for _, dy in cycle) == 0 and sum(dx for dx, _ in cycle) == 84
    moves, x = [], 5
    while x + 84 <= W - 8:
        moves += cycle
        x += 84
    xe = W - 6
    # east to the far bay, north to the corridor, a 45-degree jog, through the corridor, west, 45 again
    moves += [(xe - x, 0), (0, -(D - 6 - (yc1 + 5))), (-4, -4), (0, -(cw + 7)), (-14, 0), (-5, -5)]
    b.run(4, "long run, many segments", '4" CHWS', path((5, D - 6), moves))

    # RUN-5: 22.5-degree turns (vertices are not on any lattice)
    hx, hy = float(W - 76 + v[5]), 16.0 + v[6]
    pts5 = [(hx, hy)]
    for heading, length in ((0.0, 12.0 + float(e[3])), (22.5, 10.0), (0.0, 8.0), (-22.5, 10.0), (0.0, 9.0), (-45.0, 6.0), (-67.5, 5.0)):
        a = math.radians(heading)
        hx, hy = hx + length * math.cos(a), hy + length * math.sin(a)
        pts5.append((hx, hy))
    b.run(5, "22.5-degree turns", '2-1/2" CHWR', pts5)

    # RUN-6: short segments (feet and inches), scaled up on small-scale sheets so marks never touch
    f6 = F(1) if s >= 0.125 else (F(3, 2) if s >= 0.09 else F(2))
    m6 = [(3, 0), (0, 2), (F(5, 2), 0), (0, -2), (F(17, 4) + e[4] / 2, 0), (0, F(7, 2)), (2, 2), (3, 0)]
    b.run(6, "short segments", '3/4" CW',
          path((10 + v[7], yc1 + 8), [(F(dx) * f6, F(dy) * f6) for dx, dy in m6]),
          label_at=(10 + v[7] - 1, float(yc1) + 8 - 0.2 / s))

    # check distances that are not drawn: diagonals catch non-square scaling
    b.check_distance("diag-grid", "TOP1.0", f"LEFT1.{len(ys) - 1}")
    b.check_distance("diag-run1-run4", "R1.1", f"R4.{len(moves) + 1}")
    b.check_distance("diag-overall", "TOP2.1", "LEFT2.1")

    # view title and notes under the plan
    bx, by = b.P(0, D)
    _view_title(b, bx, by + 1.0, 0.2)
    _notes(b, bx + 9.5, by + 0.85, _NOTES)

    if spec.color_markups:
        _markups(b, W, D, float(yc0), float(yc1))
    if spec.vector_extras:
        _vector_extras(b, xs, ys, float(yc0), float(yc1), part_n, part_s)
    return b.finish()


def _markups(b: _Builder, W: float, D: float, yc0: float, yc1: float) -> None:
    """Reviewer's red and blue markups (only meaningful on colour fixtures)."""
    st = b.st
    # red revision cloud in the north zone
    x0, y0, x1, y1 = W * 0.30, 16.0, W * 0.30 + 44.0, 34.0
    (ax, ay), (bx, by) = b.P(x0, y0), b.P(x1, y1)
    r = 0.22
    def scallops(xa, ya, xb, yb, base):
        n = max(2, int(round(math.hypot(xb - xa, yb - ya) / (2 * r))))
        out = []
        for i in range(n):
            cx = xa + (xb - xa) * (i + 0.5) / n
            cy = ya + (yb - ya) * (i + 0.5) / n
            rr = math.hypot(xb - xa, yb - ya) / (2 * n)
            out += draw.arc(cx, cy, rr, base, base + 180.0, st.pen_wall, RED)
        return out
    b.over += scallops(ax, ay, bx, ay, 180.0) + scallops(bx, ay, bx, by, 270.0)
    b.over += scallops(bx, by, ax, by, 0.0) + scallops(ax, by, ax, ay, 90.0)
    b.over.append(Text(ax + 0.2, by + 0.3, "REV 2 - RELOCATE CW MAIN TO CLEAR DUCT", 0.14, color=RED, font="sansb"))
    tx, ty = bx + 0.35, ay + 0.1
    b.over.append(Poly(((tx, ty + 0.5), (tx + 0.58, ty + 0.5), (tx + 0.29, ty)), RED))
    b.over.append(Text(tx + 0.29, ty + 0.42, "2", 0.16, ha="m", va="s", color=(255, 255, 255), font="sansb"))
    # blue markups in the south zone
    pts = [b.P(W * 0.22, yc1 + 26), b.P(W * 0.22 + 30, yc1 + 26), b.P(W * 0.22 + 30, yc1 + 38), b.P(W * 0.22 + 52, yc1 + 38)]
    b.over += draw.polyline(pts, 0.035, BLUE, cap="round")
    b.over.append(Text(pts[1][0] + 0.15, pts[1][1] - 0.12, 'ADD 2" HW BRANCH - VERIFY ROUTE', 0.14, color=BLUE, font="sansb"))
    cx, cy = b.P(W * 0.62, yc0 - 20)
    b.over.append(Ring(cx, cy, 0.55, 0.03, BLUE))
    b.over.append(Text(cx + 0.7, cy + 0.05, "CONFIRM VALVE LOCATION", 0.14, color=BLUE, font="sansb"))
    b.over.append(Line(cx + 0.66, cy, cx + 0.56, cy, 0.03, BLUE))


def _vector_extras(b: _Builder, xs, ys, yc0: float, yc1: float, part_n, part_s) -> None:
    """Dense extra linework for vector-cad.pdf: a 1 ft ceiling grid drawn tile by
    tile (CAD exports really do repeat shared edges), diffusers, and wall hatch."""
    st = b.st
    W, D = xs[-1], ys[-1]
    thin = st.pen_thin * 0.5
    gray = (120, 120, 120)
    n = 0
    for (ya, yb) in ((0.0, yc0), (yc1, float(D))):
        j = 0
        y = ya + 1.0
        while y + 1.0 <= yb - 1.0 + 1e-9:
            i = 0
            x = 1.0
            while x + 1.0 <= W - 1.0 + 1e-9:
                p = [b.P(x, y), b.P(x + 1, y), b.P(x + 1, y + 1), b.P(x, y + 1)]
                b.add(*draw.polyline(p, thin, gray, closed=True))
                n += 4
                if i % 12 == 6 and j % 10 == 4 and x + 2.0 <= W - 1.0 and y + 2.0 <= yb - 1.0:
                    # a 2 ft diffuser: inner square + diagonals
                    q = [b.P(x + 0.3, y + 0.3), b.P(x + 1.7, y + 0.3), b.P(x + 1.7, y + 1.7), b.P(x + 0.3, y + 1.7)]
                    b.add(*draw.polyline(q, thin, BLACK, closed=True))
                    b.add(Line(*q[0], *q[2], thin), Line(*q[1], *q[3], thin))
                    n += 6
                x += 1.0
                i += 1
            y += 1.0
            j += 1
    # diagonal hatch in a band just inside the exterior wall (poche), 6 in apart
    band = 1.0
    t = 0.0
    while t < W:
        b.add(Line(*b.P(t, 0), *b.P(min(t + band, W), band if t + band <= W else W - t), thin))
        b.add(Line(*b.P(t, D), *b.P(min(t + band, W), D - (band if t + band <= W else W - t)), thin))
        t += 0.5
        n += 2
    t = 0.0
    while t < D:
        b.add(Line(*b.P(0, t), *b.P(band, min(t + band, D)), thin))
        b.add(Line(*b.P(W, t), *b.P(W - band, min(t + band, D)), thin))
        t += 0.5
        n += 2
    b.plan.extra_line_segments = n


# ---------------------------------------------------------------------------
# The small plan (letter size, 1/4" = 1'-0")
# ---------------------------------------------------------------------------

def build_small(spec: PlanSpec) -> Plan:
    b = _Builder(spec)
    st = b.st
    xs, ys = _cum(spec.bays_x), _cum(spec.bays_y)
    W, D = xs[-1], ys[-1]
    if (W, D) != (28, 14):
        raise ValueError("the small plan is laid out for a 28 ft x 14 ft building")
    m = st.margin
    w, h = spec.paper_w, spec.paper_h
    # border and a bottom title strip
    b.add(*draw.polyline([(m, m), (w - m, m), (w - m, h - m), (m, h - m)], st.pen_border, cap="square", closed=True))
    ty = h - m - 0.85
    b.add(Line(m, ty, w - m, ty, st.pen_border))
    for x in (w - m - 1.6, w - m - 3.9, w - m - 6.3):
        b.add(Line(x, ty, x, h - m, st.pen_thin))
    b.add(Text(w - m - 1.5, ty + 0.16, "SHEET", st.text_small, font="ttf"))
    b.add(Text(w - m - 0.8, h - m - 0.17, spec.sheet_number, 0.26, ha="m", va="s", font="ttfb"))
    b.add(Text(w - m - 3.8, ty + 0.16, "SCALE", st.text_small, font="ttf"))
    b.add(Text(w - m - 2.75, h - m - 0.22, scale_text(spec.scale), st.text_title, ha="m", va="s", font="ttfb"))
    b.add(Text(w - m - 6.2, ty + 0.16, "SHEET TITLE", st.text_small, font="ttf"))
    b.add(Text(w - m - 5.1, h - m - 0.22, spec.sheet_name, 0.085, ha="m", va="s", font="ttfb"))
    b.add(Text(m + 0.15, ty + 0.36, "PIPE TAKEOFF TEST FIXTURES", st.text_title, font="ttfb"))
    b.add(Text(m + 0.15, ty + 0.62, "SYNTHETIC TEST SHEET - NOT FOR CONSTRUCTION", st.text_note, font="ttf"))

    _grid(b, xs, ys)
    # exterior wall with one door per room in the north wall
    doors = [(F(2), F(9, 2)), (F(9), F(23, 2)), (F(20), F(45, 2))]
    x = F(0)
    for g0, g1 in doors:
        b.add(Line(*b.P(x, 0), *b.P(g0, 0), st.pen_ext, cap="square" if x == 0 else "butt"))
        _door(b, g0, 0, g1 - g0, +1)
        x = g1
    b.add(Line(*b.P(x, 0), *b.P(W, 0), st.pen_ext, cap="square"))
    b.add(*draw.polyline([b.P(W, 0), b.P(W, D), b.P(0, D), b.P(0, 0)], st.pen_ext, cap="square"))
    part = [F(6), F(35, 2)]
    for xp in part:
        b.add(Line(*b.P(xp, 0), *b.P(xp, D), st.pen_wall))
    for (xf, yf, text) in ((3, 8.3, "JAN"), (3, 8.9, "101"), (15.6, 1.3, "MECH RM"), (15.6, 1.95, "102"),
                           (24.9, 1.6, "STORAGE 103")):
        b.add(Text(*b.P(xf, yf), text, st.text_room, ha="m", va="s"))

    _outer_dims(b, xs, ys)
    # interior string: west wall -> partition -> partition (6'-0" short, 11'-6" room)
    yr = 5
    big = 10.0
    b._point("INT.0", "tick", 0.0, float(yr), (Stroke(1, 0, big, st.pen_thin), Stroke(0, 1, big, st.pen_ext),
                                               Stroke(_SQ, -_SQ, st.tick_half, st.pen_tick)))
    for i, xp in enumerate(part, start=1):
        b.tick(f"INT.{i}", float(xp), float(yr), True, st.pen_wall)
    (ax, ay), (bx, by) = b.P(0, yr), b.P(part[1], yr)
    b.over.append(Line(ax - st.dim_past, ay, bx + st.dim_past, by, st.pen_thin))
    stations = [F(0)] + part
    for i, (name, role) in enumerate((("short-room", "short"), ("room-width", "room"))):
        length = stations[i + 1] - stations[i]
        label = format_feet_inches(length)
        (px0, py0), (px1, _) = b.P(stations[i], yr), b.P(stations[i + 1], yr)
        b.over.append(Text((px0 + px1) / 2, py0 - 0.045, label, st.text_dim, ha="m", va="s"))
        b.plan.distances.append(TruthDistance(name, role, f"INT.{i}", f"INT.{i + 1}", float(length), label))

    b.run(1, "straight, one segment", '1" CW', [(2, 3.25), (26, 3.25)])
    b.run(2, "five 90-degree turns", '3/4" HW',
          [(7.5, 10.5), (7.5, 7.5), (10.5, 7.5), (10.5, 6), (13, 6), (13, 9.5), (16, 9.5)], label_at=(8.1, 9.3))
    b.run(3, "45-degree turns", '2" SAN', [(19, 6.25), (21.5, 6.25), (23, 7.75), (25, 7.75), (26.5, 9.25)],
          label_at=(21.4, 10.3))
    b.run(4, "long run, many segments", '1-1/4" CHWS',
          [(1.25, 12.75), (3.25, 12.75), (3.25, 11.75), (4.75, 11.75), (5.75, 12.75), (8.25, 12.75), (8.25, 11.5),
           (10.25, 11.5), (10.25, 12.75), (13.25, 12.75), (14.25, 11.75), (16.25, 11.75), (16.25, 12.75),
           (19.25, 12.75), (19.25, 11.5), (21.75, 11.5), (22.75, 12.5), (24.75, 12.5), (24.75, 11.25), (26.5, 11.25)],
          label_at=(0.6, 10.9))

    b.check_distance("diag-grid", "TOP1.0", f"LEFT1.{len(ys) - 1}")
    b.check_distance("diag-run1-run4", "R1.1", "R4.20")
    b.check_distance("diag-overall", "TOP2.1", "LEFT2.1")

    bx0, by0 = b.P(0, D)
    b.add(Text(bx0 - 1.4, by0 + 0.72, spec.sheet_name, 0.1, font="sansb"))
    b.add(Text(bx0 - 1.4, by0 + 0.92, f"SCALE: {scale_text(spec.scale)}", 0.07))
    _notes(b, bx0 + 3.2, by0 + 0.62, _NOTES[:5])
    return b.finish()


def build_plan(spec: PlanSpec) -> Plan:
    if spec.kind == "large":
        return build_large(spec)
    if spec.kind == "small":
        return build_small(spec)
    raise ValueError(spec.kind)
