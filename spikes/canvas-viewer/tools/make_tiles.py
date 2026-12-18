#!/usr/bin/env python3
"""Cut a tile pyramid out of one page of a PDF (or out of an image file).

Spike tool, not product code. Run it with the virtualenv of this folder:

    .venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf \
        --dpi 300 --out tmp/tiles/e-box --filter box

Layout written:  <out>/info.json  and  <out>/<level>/<col>_<row>.<ext>

Pyramid convention (the same as src/core/tiles.ts):
  level 0 is the full-size raster (w x h); level k is ceil(w / 2^k) x ceil(h / 2^k);
  the coarsest level is the first that fits in one tile; tiles are 512 px,
  counted from the top-left; edge tiles are cropped, not padded.

Downsampling filters (each level is made from the one below, 2 x 2 -> 1):
  box    mean of the four pixels (what any "correct" resampler does)
  min    the darkest of the four (ink never fades, but everything fattens)
  pmean  power mean with exponent 0.5 on brightness: ((mean(sqrt(v)))^2).
         Between the two: ink fades about half as fast as with box.
  mix    mean of box and min
An odd width or height is padded by repeating the last column / row first.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None  # our own fixtures; a 155 megapixel sheet is expected here


def rasterize(src: str, dpi: float, page_index: int, mode: str) -> np.ndarray:
    """Returns the page as uint8 array, shape (h, w) for mode 'L' or (h, w, 3) for 'RGB'."""
    lower = src.lower()
    if lower.endswith(".pdf"):
        import pymupdf  # AGPL: development-time tool only, never shipped

        doc = pymupdf.open(src)
        page = doc[page_index]
        cs = pymupdf.csGRAY if mode == "L" else pymupdf.csRGB
        # A matrix, not dpi=: PyMuPDF 1.28.2 only accepts a whole-number dpi there.
        zoom = dpi / 72.0
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=cs, alpha=False, annots=False)
        n = 1 if mode == "L" else 3
        arr = np.frombuffer(pix.samples, dtype=np.uint8)
        if pix.stride != pix.width * n:
            arr = arr.reshape(pix.height, pix.stride)[:, : pix.width * n]
        arr = arr.reshape(pix.height, pix.width, n) if n == 3 else arr.reshape(pix.height, pix.width)
        return np.ascontiguousarray(arr)
    img = Image.open(src)
    img = img.convert(mode)
    return np.asarray(img)


def halve(a: np.ndarray, flt: str) -> np.ndarray:
    """2 x 2 -> 1 with edge replication for odd sizes."""
    h, w = a.shape[:2]
    if h % 2:
        a = np.concatenate([a, a[-1:, ...]], axis=0)
    if w % 2:
        a = np.concatenate([a, a[:, -1:, ...]], axis=1)
    p00 = a[0::2, 0::2]
    p01 = a[0::2, 1::2]
    p10 = a[1::2, 0::2]
    p11 = a[1::2, 1::2]
    if flt == "min":
        return np.minimum(np.minimum(p00, p01), np.minimum(p10, p11))
    s = p00.astype(np.float32) + p01 + p10 + p11
    box = s / 4.0
    if flt == "box":
        out = box
    elif flt == "mix":
        mn = np.minimum(np.minimum(p00, p01), np.minimum(p10, p11)).astype(np.float32)
        out = (box + mn) / 2.0
    elif flt == "pmean":
        r = (np.sqrt(p00.astype(np.float32) / 255.0) + np.sqrt(p01 / 255.0) + np.sqrt(p10 / 255.0) + np.sqrt(p11 / 255.0)) / 4.0
        out = r * r * 255.0
    else:
        raise SystemExit(f"unknown filter {flt}")
    return np.clip(np.rint(out), 0, 255).astype(np.uint8)


def save_tile(tile: np.ndarray, path: str, fmt: str) -> int:
    if fmt == "png-l":
        Image.fromarray(tile if tile.ndim == 2 else tile, "L" if tile.ndim == 2 else "RGB").save(path, "PNG")
    elif fmt == "png-1":
        g = tile if tile.ndim == 2 else np.asarray(Image.fromarray(tile).convert("L"))
        Image.fromarray(g, "L").point(lambda v: 255 if v >= 128 else 0, "1").save(path, "PNG")
    elif fmt == "png-rgb":
        Image.fromarray(tile).convert("RGB").save(path, "PNG")
    elif fmt == "png-rgba":
        Image.fromarray(tile).convert("RGBA").save(path, "PNG")
    elif fmt == "jpeg":
        Image.fromarray(tile).save(path, "JPEG", quality=85)
    elif fmt == "webp":
        Image.fromarray(tile).save(path, "WEBP", lossless=True)
    else:
        raise SystemExit(f"unknown format {fmt}")
    return os.path.getsize(path)


EXT = {"png-l": "png", "png-1": "png", "png-rgb": "png", "png-rgba": "png", "jpeg": "jpg", "webp": "webp"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--dpi", type=float, default=300)
    ap.add_argument("--page", type=int, default=0)
    ap.add_argument("--mode", choices=["L", "RGB"], default="L")
    ap.add_argument("--filter", choices=["box", "min", "pmean", "mix"], default="box")
    ap.add_argument("--format", choices=sorted(EXT), default="png-l")
    ap.add_argument("--tile", type=int, default=512)
    ap.add_argument("--crop", default=None, help="x,y,w,h in level-0 pixels: cut only this part (for small test sets)")
    ap.add_argument("--only-level0", action="store_true")
    ap.add_argument("--noise", type=float, default=0, help="add grey paper texture: Gaussian noise of this sigma (levels) around 235 paper / 30 ink; makes tiles decode like a real greyscale scan")
    args = ap.parse_args()

    t0 = time.perf_counter()
    base = rasterize(args.src, args.dpi, args.page, args.mode)
    t_raster = time.perf_counter() - t0
    if args.crop:
        x, y, w, h = (int(v) for v in args.crop.split(","))
        base = np.ascontiguousarray(base[y : y + h, x : x + w])
    if args.noise:
        rng = np.random.default_rng(1)
        paper = np.where(base > 127, 235, 30).astype(np.int16)
        for y in range(0, base.shape[0], 1024):  # in strips to bound memory
            blk = paper[y:y + 1024]
            blk += rng.normal(0, args.noise, blk.shape).astype(np.int16)
        base = np.clip(paper, 0, 255).astype(np.uint8)
        del paper
    H, W = base.shape[:2]
    ts = args.tile
    ext = EXT[args.format]

    levels = []
    total_bytes = 0
    total_tiles = 0
    a = base
    k = 0
    t1 = time.perf_counter()
    while True:
        h, w = a.shape[:2]
        assert w == math.ceil(W / 2**k) and h == math.ceil(H / 2**k), (k, w, h)
        cols, rows = math.ceil(w / ts), math.ceil(h / ts)
        d = os.path.join(args.out, str(k))
        os.makedirs(d, exist_ok=True)
        lvl_bytes = 0
        for r in range(rows):
            for c in range(cols):
                tile = a[r * ts : min(h, (r + 1) * ts), c * ts : min(w, (c + 1) * ts)]
                lvl_bytes += save_tile(tile, os.path.join(d, f"{c}_{r}.{ext}"), args.format)
        levels.append({"level": k, "width": w, "height": h, "cols": cols, "rows": rows, "bytes": lvl_bytes})
        total_bytes += lvl_bytes
        total_tiles += cols * rows
        if (w <= ts and h <= ts) or args.only_level0:
            break
        a = halve(a, args.filter)
        k += 1
    t_tiles = time.perf_counter() - t1

    info = {
        "source": os.path.basename(args.src),
        "dpi": args.dpi,
        "width": W,
        "height": H,
        "tileSize": ts,
        "maxLevel": levels[-1]["level"],
        "filter": args.filter,
        "format": args.format,
        "ext": ext,
        "mode": args.mode,
        "levels": levels,
        "tiles": total_tiles,
        "bytes": total_bytes,
        "rasterSeconds": round(t_raster, 3),
        "tileSeconds": round(t_tiles, 3),
    }
    with open(os.path.join(args.out, "info.json"), "w") as f:
        json.dump(info, f, indent=1)
    print(json.dumps({k: v for k, v in info.items() if k != "levels"}))
    for lv in levels:
        print("  level", lv["level"], f'{lv["width"]}x{lv["height"]}', f'{lv["cols"]}x{lv["rows"]} tiles', lv["bytes"], "bytes")


if __name__ == "__main__":
    sys.exit(main())
