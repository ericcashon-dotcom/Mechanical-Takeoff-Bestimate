"""Small exact-as-possible geometry helpers: 2-D affine maps and feet-and-inches text.

Coordinate convention used everywhere in this package
----------------------------------------------------
* Origin top-left, x to the right, y DOWN.
* Raster coordinates are CONTINUOUS pixel coordinates: pixel (column i, row j)
  covers the square [i, i+1) x [j, j+1); its centre is (i + 0.5, j + 0.5).
  A truth point is a real-valued position in that frame, not a pixel index.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from fractions import Fraction


@dataclass(frozen=True)
class Affine:
    """x' = a*x + b*y + c ;  y' = d*x + e*y + f"""

    a: float = 1.0
    b: float = 0.0
    c: float = 0.0
    d: float = 0.0
    e: float = 1.0
    f: float = 0.0

    # -- constructors -----------------------------------------------------
    @staticmethod
    def identity() -> "Affine":
        return Affine()

    @staticmethod
    def translation(tx: float, ty: float) -> "Affine":
        return Affine(1.0, 0.0, tx, 0.0, 1.0, ty)

    @staticmethod
    def scaling(sx: float, sy: float | None = None) -> "Affine":
        return Affine(sx, 0.0, 0.0, 0.0, sx if sy is None else sy, 0.0)

    @staticmethod
    def rotation_cw(deg: float) -> "Affine":
        """Rotation about the origin. Positive = clockwise AS SEEN ON SCREEN
        (y points down), i.e. the +x axis turns towards +y."""
        t = math.radians(deg)
        c, s = math.cos(t), math.sin(t)
        return Affine(c, -s, 0.0, s, c, 0.0)

    @staticmethod
    def quarter_turns_cw(k: int, w: float, h: float) -> "Affine":
        """Exact rotation of a w x h frame by k*90 degrees clockwise (as seen
        on screen) into the frame of the rotated image/page.

        k=1: (x, y) -> (h - y, x)      new size (h, w)
        k=2: (x, y) -> (w - x, h - y)  new size (w, h)
        k=3: (x, y) -> (y, w - x)      new size (h, w)
        """
        k %= 4
        if k == 0:
            return Affine()
        if k == 1:
            return Affine(0.0, -1.0, h, 1.0, 0.0, 0.0)
        if k == 2:
            return Affine(-1.0, 0.0, w, 0.0, -1.0, h)
        return Affine(0.0, 1.0, 0.0, -1.0, 0.0, w)

    # -- algebra -----------------------------------------------------------
    def apply(self, x: float, y: float) -> tuple[float, float]:
        return (self.a * x + self.b * y + self.c, self.d * x + self.e * y + self.f)

    def then(self, other: "Affine") -> "Affine":
        """The map 'self first, then other'."""
        o, s = other, self
        return Affine(
            o.a * s.a + o.b * s.d,
            o.a * s.b + o.b * s.e,
            o.a * s.c + o.b * s.f + o.c,
            o.d * s.a + o.e * s.d,
            o.d * s.b + o.e * s.e,
            o.d * s.c + o.e * s.f + o.f,
        )

    def inverse(self) -> "Affine":
        det = self.a * self.e - self.b * self.d
        if det == 0:
            raise ValueError("singular affine")
        ia, ib = self.e / det, -self.b / det
        id_, ie = -self.d / det, self.a / det
        return Affine(ia, ib, -(ia * self.c + ib * self.f), id_, ie, -(id_ * self.c + ie * self.f))

    def as_tuple(self) -> tuple[float, float, float, float, float, float]:
        return (self.a, self.b, self.c, self.d, self.e, self.f)

    def linear_scale(self) -> float:
        """sqrt(|det|): the length scale factor of a similarity transform."""
        return math.sqrt(abs(self.a * self.e - self.b * self.d))

    def is_similarity(self, tol: float = 1e-12) -> bool:
        """True if the map preserves shape (rotation/reflection + uniform scale)."""
        s2a = self.a * self.a + self.d * self.d
        s2b = self.b * self.b + self.e * self.e
        dot = self.a * self.b + self.d * self.e
        return abs(s2a - s2b) <= tol * max(s2a, s2b) and abs(dot) <= tol * max(s2a, s2b)


def skew_canvas(w: int, h: int, deg: float) -> tuple[int, int, Affine]:
    """Rotate a w x h raster by a small angle about its centre and expand the
    canvas so nothing is cut off.

    Returns (new_w, new_h, forward) where forward maps continuous source pixel
    coordinates to continuous destination pixel coordinates. Positive deg turns
    the content clockwise as seen on screen.
    """
    t = math.radians(deg)
    c, s = math.cos(t), math.sin(t)
    # 1e-9 guard: an exact 0-degree skew must not grow the canvas by a pixel.
    new_w = int(math.ceil(abs(w * c) + abs(h * s) - 1e-9))
    new_h = int(math.ceil(abs(w * s) + abs(h * c) - 1e-9))
    fwd = (
        Affine.translation(-w / 2.0, -h / 2.0)
        .then(Affine.rotation_cw(deg))
        .then(Affine.translation(new_w / 2.0, new_h / 2.0))
    )
    return new_w, new_h, fwd


# ---------------------------------------------------------------------------
# Feet-and-inches text, as written on architectural drawings.
# ---------------------------------------------------------------------------

def format_feet_inches(feet: Fraction | int, max_denominator: int = 16) -> str:
    """Exact architectural text for a length, e.g. 120'-0", 18'-6", 5'-9 1/2".

    The value must be an exact multiple of 1/max_denominator inch; anything
    else raises, because a label that rounds would no longer equal the truth.
    """
    feet = Fraction(feet)
    if feet < 0:
        raise ValueError("negative length")
    total_in = feet * 12
    whole_ft = int(total_in // 12)
    rem_in = total_in - whole_ft * 12
    whole_in = int(rem_in // 1)
    frac = rem_in - whole_in
    if frac.denominator > max_denominator or (max_denominator % frac.denominator) != 0:
        raise ValueError(f"{feet} ft is not a multiple of 1/{max_denominator} inch")
    if frac == 0:
        return f"{whole_ft}'-{whole_in}\""
    return f"{whole_ft}'-{whole_in} {frac.numerator}/{frac.denominator}\""


def scale_text(inches_per_foot: Fraction) -> str:
    """Title-block scale text, e.g. Fraction(1, 8) -> 1/8" = 1'-0"."""
    f = Fraction(inches_per_foot)
    if f.denominator == 1:
        left = f'{f.numerator}"'
    elif f.numerator > f.denominator:
        whole = f.numerator // f.denominator
        rest = f - whole
        left = f'{whole} {rest.numerator}/{rest.denominator}"'
    else:
        left = f'{f.numerator}/{f.denominator}"'
    return f"{left} = 1'-0\""
