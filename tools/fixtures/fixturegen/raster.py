"""Rasterise a display list into an anti-aliased 8-bit master at a given DPI.

Two rasterisers, on purpose:

1. Ordinary linework and text: drawn with Pillow at SS x the target resolution
   in horizontal bands (bounded memory), then box-reduced. Geometry is good to
   about 1/(2*SS) pixel. Nothing here is ground truth.

2. Marks (the ground-truth targets): stamped afterwards at the target
   resolution in numpy, with exact area coverage for the axis-aligned strokes
   (see stamp_mark). No Pillow drawing convention is involved, so a Pillow
   upgrade cannot shift a truth mark.

Pillow drawing conventions relied on by (1) -- all asserted by selftest.py for
the installed Pillow:
* ImageDraw.rectangle([x0, y0, x1, y1]) fills pixel indices x0..x1 and y0..y1
  inclusive.
* ImageDraw.polygon truncates float coordinates, treats an integer coordinate
  k as the CENTRE of pixel k, and fills the boundary inclusively (so shapes
  come out about half a pixel fat on every side).
"""

from __future__ import annotations

import math
import os
from functools import lru_cache

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .draw import Disc, Line, Mark, Poly, Ring, Sheet, Text

Image.MAX_IMAGE_PIXELS = None  # we create very large images on purpose

SS_DEFAULT = 4          # supersampling factor for ordinary linework
BAND_ROWS = 512         # target-resolution rows rendered per band
MARK_SUBSAMPLES = 8     # per axis, for exact mark stamping


# ---------------------------------------------------------------------------
# Fonts. Bitstream Vera ships inside the pinned reportlab wheel, so the glyphs
# do not depend on what fonts the machine happens to have.
# ---------------------------------------------------------------------------

def font_path(bold: bool = False) -> str:
    import reportlab

    p = os.path.join(os.path.dirname(reportlab.__file__), "fonts", "VeraBd.ttf" if bold else "Vera.ttf")
    if not os.path.exists(p):
        raise FileNotFoundError(f"Bitstream Vera font not found in reportlab: {p}")
    return p


@lru_cache(maxsize=256)
def _font(bold: bool, em_px: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(font_path(bold), em_px)


@lru_cache(maxsize=4)
def cap_ratio(bold: bool) -> float:
    """Cap height / em size for the raster font (measured, not assumed)."""
    f = ImageFont.truetype(font_path(bold), 1000)
    l, t, r, b = f.getbbox("H", anchor="ls")
    return (b - t) / 1000.0


def _gray(color: tuple[int, int, int]) -> int:
    r, g, b = color
    return int(round(0.299 * r + 0.587 * g + 0.114 * b))


# ---------------------------------------------------------------------------
# Ordinary items
# ---------------------------------------------------------------------------

def _item_yrange(it, sheet: Sheet) -> tuple[float, float]:
    """Conservative vertical extent in paper inches (for band culling)."""
    if isinstance(it, Line):
        pad = it.w
        return min(it.y0, it.y1) - pad, max(it.y0, it.y1) + pad
    if isinstance(it, Poly):
        ys = [p[1] for p in it.pts]
        return min(ys), max(ys)
    if isinstance(it, Disc):
        return it.cy - it.r, it.cy + it.r
    if isinstance(it, Ring):
        return it.cy - it.r - it.w, it.cy + it.r + it.w
    if isinstance(it, Text):
        ext = it.size * (1.2 * len(it.s) + 3.0)
        return it.y - ext, it.y + ext
    raise TypeError(type(it))


def _draw_line(d: ImageDraw.ImageDraw, it: Line, k: float, yoff: float, ink) -> None:
    x0, y0, x1, y1 = it.x0 * k, it.y0 * k - yoff, it.x1 * k, it.y1 * k - yoff
    hw = it.w * k / 2.0
    ext = hw if it.cap == "square" else 0.0
    if y0 == y1 or x0 == x1:
        # Axis-aligned: an exact rectangle, inclusive pixel index ranges.
        if y0 == y1:
            xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
            rx0, rx1, ry0, ry1 = xa - ext, xb + ext, y0 - hw, y0 + hw
        else:
            ya, yb = (y0, y1) if y0 <= y1 else (y1, y0)
            rx0, rx1, ry0, ry1 = x0 - hw, x0 + hw, ya - ext, yb + ext
        ix0, ix1 = int(round(rx0)), int(round(rx1)) - 1
        iy0, iy1 = int(round(ry0)), int(round(ry1)) - 1
        if ix1 >= ix0 and iy1 >= iy0:
            d.rectangle([ix0, iy0, ix1, iy1], fill=ink)
    else:
        length = math.hypot(x1 - x0, y1 - y0)
        ux, uy = (x1 - x0) / length, (y1 - y0) / length
        # Pillow fattens polygons by ~0.5 px on every side: draw 0.5 px smaller.
        h = max(hw - 0.5, 0.25)
        e = ext - 0.5
        ax, ay, bx, by = x0 - ux * e, y0 - uy * e, x1 + ux * e, y1 + uy * e
        nx, ny = -uy * h, ux * h
        pts = [(ax + nx, ay + ny), (bx + nx, by + ny), (bx - nx, by - ny), (ax - nx, ay - ny)]
        d.polygon([(int(round(px - 0.5)), int(round(py - 0.5))) for px, py in pts], fill=ink)
    if it.cap == "round":
        for cx, cy in ((x0, y0), (x1, y1)):
            _draw_disc_px(d, cx, cy, hw, ink)


def _draw_disc_px(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, ink) -> None:
    ix0, ix1 = int(round(cx - r)), int(round(cx + r)) - 1
    iy0, iy1 = int(round(cy - r)), int(round(cy + r)) - 1
    if ix1 >= ix0 and iy1 >= iy0:
        d.ellipse([ix0, iy0, ix1, iy1], fill=ink)


def _draw_ring(d: ImageDraw.ImageDraw, it: Ring, k: float, yoff: float, ink) -> None:
    cx, cy = it.cx * k, it.cy * k - yoff
    ro, ri = (it.r + it.w / 2) * k - 0.5, (it.r - it.w / 2) * k + 0.5
    n = 96
    prev = None
    for i in range(n + 1):
        a = 2 * math.pi * i / n
        c, s = math.cos(a), math.sin(a)
        cur = ((cx + ro * c, cy + ro * s), (cx + ri * c, cy + ri * s))
        if prev is not None:
            quad = [prev[0], cur[0], cur[1], prev[1]]
            d.polygon([(int(round(px - 0.5)), int(round(py - 0.5))) for px, py in quad], fill=ink)
        prev = cur


def _draw_text(band: Image.Image, it: Text, k: float, yoff: float, ink) -> None:
    bold = it.font in ("sansb", "ttfb")
    cr = cap_ratio(bold)
    em = max(4, int(round(it.size * k / cr)))
    font = _font(bold, em)
    cap_px = em * cr
    ascent, descent = font.getmetrics()
    width = font.getlength(it.s)
    pad = 4
    tw, th = int(math.ceil(width)) + 2 * pad, ascent + descent + 2 * pad
    tmp = Image.new("L", (tw, th), 0)
    ImageDraw.Draw(tmp).text((pad, pad + ascent), it.s, fill=255, font=font, anchor="ls")
    ax = pad + {"l": 0.0, "m": width / 2.0, "r": width}[it.ha]
    ay = pad + ascent - {"s": 0.0, "m": cap_px / 2.0, "t": cap_px}[it.va]
    if it.rot == 90:
        tmp = tmp.transpose(Image.Transpose.ROTATE_90)   # counter-clockwise
        ax, ay = ay, tw - ax
    elif it.rot != 0:
        raise ValueError("text rotation must be 0 or 90")
    px = int(round(it.x * k - ax))
    py = int(round(it.y * k - yoff - ay))
    # clip to the band ourselves
    bx0, by0 = max(px, 0), max(py, 0)
    bx1, by1 = min(px + tmp.width, band.width), min(py + tmp.height, band.height)
    if bx1 <= bx0 or by1 <= by0:
        return
    mask = tmp.crop((bx0 - px, by0 - py, bx1 - px, by1 - py))
    band.paste(ink, (bx0, by0, bx1, by1), mask)


def _draw_item(d: ImageDraw.ImageDraw, band: Image.Image, it, k: float, yoff: float, rgb: bool) -> None:
    ink = it.color if rgb else _gray(it.color)
    if isinstance(it, Line):
        _draw_line(d, it, k, yoff, ink)
    elif isinstance(it, Poly):
        d.polygon([(int(round(x * k - 0.5)), int(round(y * k - yoff - 0.5))) for x, y in it.pts], fill=ink)
    elif isinstance(it, Disc):
        _draw_disc_px(d, it.cx * k, it.cy * k - yoff, it.r * k, ink)
    elif isinstance(it, Ring):
        _draw_ring(d, it, k, yoff, ink)
    elif isinstance(it, Text):
        _draw_text(band, it, k, yoff, ink)
    else:
        raise TypeError(type(it))


# ---------------------------------------------------------------------------
# Marks: exact stamping
# ---------------------------------------------------------------------------

def _overlap(edges: np.ndarray, lo: float, hi: float) -> np.ndarray:
    """Exact length of [lo, hi] inside each unit pixel whose edges are edges[i], edges[i+1]."""
    return np.clip(np.minimum(edges[1:], hi) - np.maximum(edges[:-1], lo), 0.0, 1.0)


def stamp_mark(arr: np.ndarray, m: Mark, dpi: float, subsamples: int = MARK_SUBSAMPLES) -> None:
    """Stamp one mark into arr (H x W uint8, or H x W x 3) in place, centred on
    its real-valued position.

    Coverage per pixel:
    * axis-aligned strokes (every crosshair arm, and the two lines of a tick):
      EXACT area coverage, as a product of 1-D overlaps. A crosshair is
      therefore rendered with no sampling error at all.
    * other strokes (the 45-degree slash of a tick) and the clear disc: point
      sampling on a subsamples x subsamples grid per pixel. The slash's edges
      cross that grid at every phase, so its error averages out; the disc's
      rim lies outside the radius any measurement uses.
    """
    S = subsamples
    H, W = arr.shape[0], arr.shape[1]
    cx, cy, g = m.x * dpi, m.y * dpi, m.clear_r * dpi
    x0, x1 = max(0, int(math.floor(cx - g - 1))), min(W, int(math.ceil(cx + g + 1)))
    y0, y1 = max(0, int(math.floor(cy - g - 1))), min(H, int(math.ceil(cy + g + 1)))
    if x1 <= x0 or y1 <= y0:
        raise ValueError(f"mark {m.name} lies off the sheet")
    if x0 > cx - g or x1 < cx + g or y0 > cy - g or y1 < cy + g:
        raise ValueError(f"mark {m.name}: clear zone is cut by the sheet edge")
    h, w = y1 - y0, x1 - x0
    ex = np.arange(x0, x1 + 1, dtype=np.float64) - cx        # pixel edges relative to the centre
    ey = np.arange(y0, y1 + 1, dtype=np.float64) - cy
    xs = x0 + (np.arange(w * S, dtype=np.float64) + 0.5) / S - cx
    ys = y0 + (np.arange(h * S, dtype=np.float64) + 0.5) / S - cy
    X, Y = np.meshgrid(xs, ys)

    def sampled(mask: np.ndarray) -> np.ndarray:
        return mask.reshape(h, S, w, S).mean(axis=(1, 3))

    D = sampled((X * X + Y * Y) <= g * g)                     # clear-disc coverage
    paper = np.ones((h, w), dtype=np.float64)                 # product of (1 - coverage) over the strokes
    for st in m.strokes:
        L, hw = st.half_len * dpi, st.w * dpi / 2.0
        if abs(st.uy) < 1e-12 and abs(abs(st.ux) - 1.0) < 1e-12:        # along x
            K = _overlap(ey, -hw, hw)[:, None] * _overlap(ex, -L, L)[None, :]
        elif abs(st.ux) < 1e-12 and abs(abs(st.uy) - 1.0) < 1e-12:      # along y
            K = _overlap(ey, -L, L)[:, None] * _overlap(ex, -hw, hw)[None, :]
        else:
            t = X * st.ux + Y * st.uy
            n = -X * st.uy + Y * st.ux
            K = sampled((np.abs(t) <= L) & (np.abs(n) <= hw))
        paper *= 1.0 - K
    K = (1.0 - paper) * D                                     # ink, clipped to the disc
    patch = arr[y0:y1, x0:x1].astype(np.float64)
    if arr.ndim == 2:
        new = patch * (1.0 - D) + 255.0 * (D - K) + _gray(m.color) * K
    else:
        col = np.array(m.color, dtype=np.float64)
        new = patch * (1.0 - D)[..., None] + 255.0 * (D - K)[..., None] + col * K[..., None]
    arr[y0:y1, x0:x1] = np.clip(np.rint(new), 0, 255).astype(np.uint8)


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------

def render_master(sheet: Sheet, dpi: int, *, rgb: bool = False, ss: int = SS_DEFAULT,
                  band_rows: int = BAND_ROWS) -> Image.Image:
    """Render the sheet at full paper size and `dpi` to an 'L' (or 'RGB') image."""
    Wf, Hf = sheet.paper_w * dpi, sheet.paper_h * dpi
    W, H = int(round(Wf)), int(round(Hf))
    if abs(W - Wf) > 1e-6 or abs(H - Hf) > 1e-6:
        raise ValueError(f"paper size x dpi is not a whole number of pixels: {Wf} x {Hf}")
    mode = "RGB" if rgb else "L"
    white = (255, 255, 255) if rgb else 255
    out = Image.new(mode, (W, H), white)
    k = float(dpi * ss)

    n_bands = (H + band_rows - 1) // band_rows
    per_band: list[list] = [[] for _ in range(n_bands)]
    for it in sheet.items:
        ya, yb = _item_yrange(it, sheet)
        b0 = max(0, int(math.floor(ya * dpi)) // band_rows)
        b1 = min(n_bands - 1, int(math.ceil(yb * dpi)) // band_rows)
        for b in range(b0, b1 + 1):
            per_band[b].append(it)

    for b in range(n_bands):
        r0 = b * band_rows
        r1 = min(H, r0 + band_rows)
        band = Image.new(mode, (W * ss, (r1 - r0) * ss), white)
        d = ImageDraw.Draw(band)
        yoff = float(r0 * ss)
        for it in per_band[b]:
            _draw_item(d, band, it, k, yoff, rgb)
        out.paste(band.reduce(ss) if ss > 1 else band, (0, r0))
        del band, d

    if sheet.marks:
        arr = np.array(out)
        for m in sheet.marks:
            stamp_mark(arr, m, float(dpi))
        out = Image.fromarray(arr, mode)
    return out
