"""The "scan" pipeline: turn the clean full-size master into what a scanner
would have produced, and return the exact coordinate transform it applied.

Order (each step optional):
  1. print reduction      box-average by an integer factor (a half-size print)
  2. skew                 rotate about the centre by a small angle, expand the
                          canvas, white fill, BILINEAR resampling (see below)
  3. sideways             exact quarter turns (pixel permutation)
  4. tone                 paper / ink grey levels (grey and colour scans)
  5. speckle              small black (and a few white) specks; never inside a
                          truth mark's clear disc, so marks stay verifiable
  6. blur                 slight Gaussian blur
  7. paper noise          low-amplitude grain (grey and colour scans)
  8. threshold            to 1 bit at mid grey

Steps 1-3 move pixels; they are mirrored exactly by the returned Affine, which
maps CONTINUOUS master pixel coordinates to continuous output pixel
coordinates (see geom.py for the convention). selftest.py proves that the
Pillow operations used here obey these maps for the installed Pillow.

Why bilinear for the skew: Pillow's Image.transform(BICUBIC) uses the a = -1
cubic kernel, which does not reproduce a linear ramp. Measured on Pillow
13.0.0 it displaces content by up to 0.094 px depending on the sub-pixel
phase; BILINEAR is geometrically exact (< 0.01 px). Truth beats sharpness.
"""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction

import numpy as np
from PIL import Image, ImageFilter

from .geom import Affine, skew_canvas

Image.MAX_IMAGE_PIXELS = None


@dataclass(frozen=True)
class Scan:
    dpi: int                              # resolution of the master AND of the stored scan
    reduction: Fraction = Fraction(1)     # print size / full size (1/2 = half-size print)
    skew_deg: float = 0.0                 # + = content turned clockwise as seen on screen
    sideways: int = 0                     # quarter turns: 0 | 90 | 180 | 270 degrees clockwise
    speckle_per_mp: float = 0.0           # specks per megapixel
    blur: float = 0.0                     # Gaussian radius, pixels
    paper_noise: float = 0.0              # sigma in grey levels
    paper_tone: int = 255
    ink_tone: int = 0
    bilevel: bool = False
    seed: int = 1

    def describe(self) -> dict:
        return {
            "dpi": self.dpi,
            "printReduction": float(self.reduction),
            "skewDegClockwise": self.skew_deg,
            "sidewaysDegClockwise": self.sideways,
            "specklePerMegapixel": self.speckle_per_mp,
            "blurRadiusPx": self.blur,
            "paperNoiseSigma": self.paper_noise,
            "paperTone": self.paper_tone,
            "inkTone": self.ink_tone,
            "bilevel": self.bilevel,
            "seed": self.seed,
        }


_SPECK_SHAPES = [
    [(0, 0)],
    [(0, 0), (1, 0)],
    [(0, 0), (0, 1)],
    [(0, 0), (1, 0), (0, 1), (1, 1)],
    [(0, 0), (1, 0), (0, 1)],
    [(1, 0), (0, 1), (1, 1), (2, 1), (1, 2)],
]


def _raw(seed: int, n: int) -> np.ndarray:
    """n deterministic uint64 values. PCG64's raw stream is covered by numpy's
    bit-generator stability guarantee (unlike Generator methods)."""
    return np.random.PCG64(seed).random_raw(n)


def _speckle(arr: np.ndarray, scan: Scan, protect: np.ndarray) -> int:
    """Paint specks into arr in place. protect: (N, 3) array of x, y, radius in
    output pixels. Returns how many specks were painted."""
    h, w = arr.shape[0], arr.shape[1]
    n = int(round(scan.speckle_per_mp * w * h / 1e6))
    if n <= 0:
        return 0
    r = _raw(scan.seed * 1000003 + 11, 3 * n).reshape(n, 3)
    xs = (r[:, 0] % np.uint64(w - 4)).astype(np.int64) + 1
    ys = (r[:, 1] % np.uint64(h - 4)).astype(np.int64) + 1
    shape = (r[:, 2] % np.uint64(len(_SPECK_SHAPES))).astype(np.int64)
    white = ((r[:, 2] >> np.uint64(8)) % np.uint64(100)) < 15       # 15 % are drop-outs
    level = ((r[:, 2] >> np.uint64(20)) % np.uint64(60)).astype(np.int64)  # darkness variation for grey scans
    keep = np.ones(n, dtype=bool)
    if len(protect):
        for i in range(0, n, 4096):
            dx = xs[i:i + 4096, None] + 1.0 - protect[None, :, 0]
            dy = ys[i:i + 4096, None] + 1.0 - protect[None, :, 1]
            keep[i:i + 4096] = ~((dx * dx + dy * dy) < (protect[None, :, 2] + 4.0) ** 2).any(axis=1)
    painted = 0
    for si, offs in enumerate(_SPECK_SHAPES):
        sel = keep & (shape == si)
        for is_white in (False, True):
            s2 = sel & (white == is_white)
            if not s2.any():
                continue
            painted += int(s2.sum())
            for ox, oy in offs:
                yy, xx = ys[s2] + oy, xs[s2] + ox
                if arr.ndim == 2:
                    arr[yy, xx] = scan.paper_tone if is_white else np.minimum(scan.ink_tone + level[s2], 255)
                else:
                    val = scan.paper_tone if is_white else np.minimum(scan.ink_tone + level[s2], 255)
                    arr[yy, xx, :] = val if is_white else val[:, None]
    return painted


def _paper_noise(arr: np.ndarray, scan: Scan) -> None:
    """Add approximately Gaussian grain in place (sum of four uniform bytes)."""
    h, w = arr.shape[0], arr.shape[1]
    rows = max(1, (1 << 22) // w)
    bitgen = np.random.PCG64(scan.seed * 1000003 + 29)
    k = scan.paper_noise / 147.8017   # std of the sum of four uniform bytes
    for y0 in range(0, h, rows):
        y1 = min(h, y0 + rows)
        cnt = (y1 - y0) * w
        raw = bitgen.random_raw((cnt + 1) // 2).view(np.uint8).reshape(-1, 4)[:cnt]
        noise = (raw.sum(axis=1, dtype=np.int32) - 510).astype(np.float32) * k
        blk = arr[y0:y1].astype(np.float32)
        if arr.ndim == 2:
            blk += noise.reshape(y1 - y0, w)
        else:
            blk += noise.reshape(y1 - y0, w, 1)
        arr[y0:y1] = np.clip(np.rint(blk), 0, 255).astype(np.uint8)


def run_scan(master: Image.Image, scan: Scan, protect_master: list[tuple[float, float, float]]
             ) -> tuple[Image.Image, Affine, dict]:
    """Apply the scan pipeline.

    protect_master: (x, y, radius) of every truth mark's clear disc in MASTER
    pixel coordinates. Returns (image, master_px -> image_px transform, stats).
    The image is mode "1" if scan.bilevel, else the master's mode.
    """
    im = master
    rgb = im.mode == "RGB"
    white = (255, 255, 255) if rgb else 255
    T = Affine.identity()

    # 1. print reduction
    if scan.reduction != 1:
        inv = 1 / Fraction(scan.reduction)
        if inv.denominator != 1:
            raise NotImplementedError("print reduction must be 1/n")
        n = int(inv)
        if im.width % n or im.height % n:
            raise ValueError("master size is not divisible by the reduction factor")
        im = im.reduce(n)
        T = T.then(Affine.scaling(1.0 / n))

    # 2. skew
    if scan.skew_deg:
        w2, h2, fwd = skew_canvas(im.width, im.height, scan.skew_deg)
        im = im.transform((w2, h2), Image.Transform.AFFINE, fwd.inverse().as_tuple(),
                          resample=Image.Resampling.BILINEAR, fillcolor=white)
        T = T.then(fwd)

    # 3. sideways
    k = (scan.sideways // 90) % 4
    if scan.sideways % 90:
        raise ValueError("sideways must be a multiple of 90")
    if k:
        q = Affine.quarter_turns_cw(k, im.width, im.height)
        op = {1: Image.Transpose.ROTATE_270, 2: Image.Transpose.ROTATE_180, 3: Image.Transpose.ROTATE_90}[k]
        im = im.transpose(op)   # Pillow's ROTATE_270 is 90 degrees clockwise
        T = T.then(q)

    stats = {"specks": 0}
    scale = T.linear_scale()
    need_array = scan.speckle_per_mp > 0 or scan.paper_noise > 0 or scan.paper_tone != 255 or scan.ink_tone != 0

    # 4. tone
    if scan.paper_tone != 255 or scan.ink_tone != 0:
        lo, hi = scan.ink_tone, scan.paper_tone
        lut = [int(round(lo + v * (hi - lo) / 255.0)) for v in range(256)]
        im = im.point(lut * (3 if rgb else 1))

    arr = np.array(im) if need_array else None

    # 5. speckle
    if scan.speckle_per_mp > 0:
        prot = np.array([(*T.apply(x, y), r * scale) for x, y, r in protect_master], dtype=np.float64).reshape(-1, 3)
        stats["specks"] = _speckle(arr, scan, prot)
    if arr is not None and scan.blur > 0:
        im = Image.fromarray(arr)
        arr = None

    # 6. blur
    if scan.blur > 0:
        im = im.filter(ImageFilter.GaussianBlur(scan.blur))
        if scan.paper_noise > 0:
            arr = np.array(im)

    # 7. paper noise
    if scan.paper_noise > 0:
        _paper_noise(arr, scan)
    if arr is not None:
        im = Image.fromarray(arr)

    # 8. threshold
    if scan.bilevel:
        if rgb:
            raise ValueError("bilevel scans must come from a grey master")
        im = im.point(lambda v: 255 if v >= 128 else 0, mode="1")
    return im, T, stats
