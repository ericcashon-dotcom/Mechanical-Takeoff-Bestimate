"""Convention self-test for the installed Pillow / numpy.

The truth files are only right if a handful of library conventions hold:
which way ROTATE_270 turns, where Image.transform puts a pixel, that reduce()
and GaussianBlur do not shift anything. This module proves them on small
synthetic images. generate.py runs it before every generation and refuses to
write fixtures if any assertion fails (for example after a Pillow upgrade).
"""

from __future__ import annotations

import io
import math

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from . import codecs, tiffw
from .draw import Mark, Stroke
from .geom import Affine, skew_canvas
from .markcheck import mark_centre
from .raster import stamp_mark

_BLOBS = [(61.3, 47.8), (333.6, 52.2), (201.25, 150.5), (77.7, 251.1), (340.4, 239.9)]


def _blob_image(w: int = 400, h: int = 300, sigma: float = 3.0) -> Image.Image:
    yy, xx = np.mgrid[0:h, 0:w]
    a = np.zeros((h, w), dtype=np.float64)
    for bx, by in _BLOBS:
        a += np.exp(-(((xx + 0.5 - bx) ** 2) + ((yy + 0.5 - by) ** 2)) / (2 * sigma * sigma))
    return Image.fromarray(np.rint(np.clip(255.0 - 255.0 * a, 0, 255)).astype(np.uint8))


def _centroid(im: Image.Image, x: float, y: float, r: int = 14) -> tuple[float, float]:
    a = 255.0 - np.asarray(im.convert("L"), dtype=np.float64)
    x0, y0 = int(round(x)) - r, int(round(y)) - r
    win = a[y0:y0 + 2 * r, x0:x0 + 2 * r].copy()
    win[win < 3] = 0                      # ignore the 8-bit rounding noise in the tails
    yy, xx = np.mgrid[0:2 * r, 0:2 * r]
    m = win.sum()
    return x0 + ((xx + 0.5) * win).sum() / m, y0 + ((yy + 0.5) * win).sum() / m


def _max_err(src: Image.Image, im: Image.Image, T: Affine) -> float:
    """Largest distance between where T says a blob of `src` went and where it is in `im`.
    The reference is the blob's MEASURED centroid in src (8-bit rounding moves it slightly
    off its nominal centre)."""
    worst = 0.0
    for bx, by in _BLOBS:
        sx, sy = _centroid(src, bx, by)
        ex, ey = T.apply(sx, sy)
        cx, cy = _centroid(im, ex, ey)
        worst = max(worst, math.hypot(cx - ex, cy - ey))
    return worst


def run_selftest() -> list[str]:
    """Returns one line per check. Raises AssertionError on the first failure."""
    lines = []
    src = _blob_image()
    w, h = src.size

    def ok(name: str, value: float, limit: float) -> None:
        if not value <= limit:
            raise AssertionError(f"selftest {name}: {value:.4f} exceeds {limit}")
        lines.append(f"ok  {name}: {value:.4f} (limit {limit})")

    # 1. skew = Image.transform(AFFINE, inverse map, BILINEAR) follows geom.skew_canvas
    for deg in (1.0, -1.3, 0.5):
        w2, h2, fwd = skew_canvas(w, h, deg)
        out = src.transform((w2, h2), Image.Transform.AFFINE, fwd.inverse().as_tuple(),
                            resample=Image.Resampling.BILINEAR, fillcolor=255)
        ok(f"skew {deg:+.1f} deg, blob centroid error px", _max_err(src, out, fwd), 0.03)
        if out.getpixel((0, 0)) != 255:
            raise AssertionError("selftest: skew fill colour is not white")

    # 2. quarter turns are exact pixel permutations matching geom.Affine.quarter_turns_cw
    arr = np.asarray(src)
    for k, op in ((1, Image.Transpose.ROTATE_270), (2, Image.Transpose.ROTATE_180), (3, Image.Transpose.ROTATE_90)):
        q = Affine.quarter_turns_cw(k, w, h)
        out = np.asarray(src.transpose(op))
        for (px, py) in ((0, 0), (w - 1, 0), (5, 9), (123, 77), (w - 1, h - 1)):
            ex, ey = q.apply(px + 0.5, py + 0.5)
            if out[int(math.floor(ey)), int(math.floor(ex))] != arr[py, px]:
                raise AssertionError(f"selftest: quarter turn {k} does not match Pillow transpose")
        ok(f"quarter turn x{k}, blob centroid error px", _max_err(src, Image.fromarray(out), q), 0.02)

    # 3. reduce(2) is a 2x2 box average: (x, y) -> (x/2, y/2)
    ok("reduce(2), blob centroid error px", _max_err(src, src.reduce(2), Affine.scaling(0.5)), 0.03)

    # 4. Gaussian blur does not move anything
    ok("GaussianBlur(0.7), blob centroid error px", _max_err(src, src.filter(ImageFilter.GaussianBlur(0.7)), Affine()), 0.02)

    # 5. ImageDraw.rectangle fills inclusive index ranges
    t = Image.new("L", (40, 40), 0)
    ImageDraw.Draw(t).rectangle([10, 12, 19, 15], fill=255)
    a = np.asarray(t)
    if int((a > 0).sum()) != 40 or not a[12, 10] or not a[15, 19] or a[16, 19] or a[15, 20]:
        raise AssertionError("selftest: ImageDraw.rectangle is not inclusive [x0..x1] x [y0..y1]")
    lines.append("ok  ImageDraw.rectangle fills inclusive pixel index ranges")

    # 6. the mark stamper puts the mark's centre on the requested real-valued position, and the
    #    iterated-centroid measurement finds it again from a start that is deliberately off
    worst = 0.0
    for (mx, my) in ((50.0, 50.0), (50.37, 49.81), (49.5, 50.25), (50.125, 50.9)):
        for strokes in ((Stroke(1, 0, 13.5, 3.0), Stroke(0, 1, 13.5, 3.0)),
                        (Stroke(1, 0, 999.0, 3.0), Stroke(0, 1, 999.0, 7.0),
                         Stroke(math.sqrt(0.5), -math.sqrt(0.5), 15.0, 6.0))):
            canvas = np.full((100, 100), 255, dtype=np.uint8)
            canvas[40:60, :] = 0                      # pre-existing ink that the mark must clear away
            stamp_mark(canvas, Mark("t", "cross", mx, my, 22.5, strokes), 1.0)
            c = mark_centre(Image.fromarray(canvas), mx + 0.8, my - 0.6, 22.5)
            if c is None:
                raise AssertionError("selftest: stamped mark not found")
            worst = max(worst, math.hypot(c[0] - mx, c[1] - my))
    ok("mark stamper + measurement, centre error px", worst, 0.02)

    # 7. threshold: 128 and above is paper
    t = Image.fromarray(np.array([[0, 127, 128, 255]], dtype=np.uint8)).point(lambda v: 255 if v >= 128 else 0, mode="1")
    if list(np.asarray(t).astype(int)[0]) != [0, 0, 1, 1]:
        raise AssertionError("selftest: threshold convention changed")
    lines.append("ok  threshold: grey >= 128 becomes paper (1), below becomes ink (0)")

    # 8. G4 payload + our TIFF container decode back to the same bits (ink stays ink)
    for white in (1, 255):                 # both ways Pillow may store "white" in a mode-"1" image
        bi = Image.new("1", (64, 48), white)
        ImageDraw.Draw(bi).rectangle([10, 12, 30, 20], fill=0)
        tif = tiffw.build_g4_tiff([tiffw.G4Page(64, 48, codecs.encode_g4(bi), 300)])
        back = Image.open(io.BytesIO(tif))
        back.load()
        want = np.asarray(bi.convert("L")) > 127
        if back.size != (64, 48) or not np.array_equal(np.asarray(back.convert("L")) > 127, want) \
                or int((~want).sum()) != 21 * 9:
            raise AssertionError("selftest: G4 round trip changed the picture (polarity or container error)")
    lines.append("ok  CCITT G4 payload in the hand-written TIFF container round-trips, ink stays ink")
    return lines
