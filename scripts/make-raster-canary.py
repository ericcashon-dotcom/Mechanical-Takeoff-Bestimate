"""Writes the canary PDF of the raster pipeline's start-up self-test
(docs/ARCHITECTURE.md 8.11 Q1): three pages of 128 x 128 points, each one image of
128 x 128 pixels that covers the page, coded as CCITT G4, JBIG2 and JPEG 2000, each with
one solid black box. Rendered at one pixel per point the box is BOX[2] x BOX[3] dark
pixels; the self-test demands a quarter of that inside the box, on every page.

    <python of tools/fixtures> scripts/make-raster-canary.py

Output: src/raster/assets/canary.pdf and src/raster/assets/canaryInfo.ts. Both are
committed: the file is synthetic, 3 KB, and its bytes are reproducible (the encoders are
the pinned ones of tools/fixtures/requirements.txt and jbig2enc). Run it again only when
the canary itself has to change; `npm run build` does not run it.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools", "fixtures"))

from PIL import Image, ImageDraw  # noqa: E402

from fixturegen import codecs, pdfw  # noqa: E402

SIZE = 128
BOX = (32, 32, 64, 64)  # x, y, width, height in pixels of the page drawn at 1 px per point


def picture(mode: str) -> Image.Image:
    im = Image.new(mode, (SIZE, SIZE), 1 if mode == "1" else 255)
    ImageDraw.Draw(im).rectangle((BOX[0], BOX[1], BOX[0] + BOX[2] - 1, BOX[1] + BOX[3] - 1), fill=0)
    return im


def jpx_lossless(im: Image.Image) -> bytes:
    import io

    buf = io.BytesIO()
    im.save(buf, format="JPEG2000", irreversible=False)
    data = buf.getvalue()
    if data[4:8] != b"jP  ":
        raise RuntimeError("Pillow did not write a JP2 container")
    return data


def main() -> None:
    out_dir = os.path.join(ROOT, "src", "raster", "assets")
    os.makedirs(out_dir, exist_ok=True)
    scratch = os.path.join(ROOT, "tmp", "canary")
    os.makedirs(scratch, exist_ok=True)
    codecs.SCRATCH_DIR = scratch
    bw = picture("1")
    grey = picture("L")
    images = [
        ("g4", pdfw.PageImage(SIZE, SIZE, codecs.encode_g4(bw), "CCITTFaxDecode", "DeviceGray", 1)),
        ("jbig2", pdfw.PageImage(SIZE, SIZE, codecs.encode_jbig2(bw), "JBIG2Decode", "DeviceGray", 1)),
        ("jpx", pdfw.PageImage(SIZE, SIZE, jpx_lossless(grey), "JPXDecode", "DeviceGray", 8)),
    ]
    pages = [pdfw.Page(float(SIZE), float(SIZE), image=im) for _, im in images]
    data = pdfw.build_pdf(pages, "pipe-takeoff raster canary", version="1.5")
    with open(os.path.join(out_dir, "canary.pdf"), "wb") as f:
        f.write(data)
    info = {
        "schema": "pipe-takeoff.raster-canary/1",
        "byteLength": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "scale": 1,
        "pageSizePx": [SIZE, SIZE],
        "pages": [{"codec": name, "box": list(BOX), "darkPixels": BOX[2] * BOX[3]} for name, _ in images],
    }
    lines = [
        "/**",
        " * What the canary of the start-up self-test must show (docs/ARCHITECTURE.md 8.11 Q1).",
        " * WRITTEN BY scripts/make-raster-canary.py together with canary.pdf; do not edit by hand.",
        " * A unit test holds the two together (tests/unit/raster/canary.spec.ts).",
        " */",
        "export const CANARY = " + json.dumps(info, indent=2) + " as const;",
        "",
    ]
    with open(os.path.join(out_dir, "canaryInfo.ts"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print(f"canary.pdf: {len(data)} bytes, sha256 {info['sha256']}")


if __name__ == "__main__":
    main()
