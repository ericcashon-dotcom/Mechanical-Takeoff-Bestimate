"""Image encoders for the embedded page images, plus tiny container parsers
used to pull the raw compressed payload out of what Pillow writes."""

from __future__ import annotations

import io
import os
import shutil
import struct
import subprocess
import tempfile
import zlib

from PIL import Image

Image.MAX_IMAGE_PIXELS = None


class EncoderUnavailable(RuntimeError):
    """An optional external encoder (e.g. jbig2) is not installed."""


def tiff_ifds(data: bytes) -> list[dict[int, tuple[int, int, bytes]]]:
    """Minimal classic-TIFF reader: every IFD as {tag: (type, count, raw value/offset field)}."""
    if data[:4] == b"II*\x00":
        e = "<"
    elif data[:4] == b"MM\x00*":
        e = ">"
    else:
        raise ValueError("not a classic TIFF")
    out = []
    off = struct.unpack(e + "I", data[4:8])[0]
    while off:
        n = struct.unpack(e + "H", data[off:off + 2])[0]
        tags = {}
        for i in range(n):
            ent = data[off + 2 + 12 * i: off + 14 + 12 * i]
            tag, typ, cnt = struct.unpack(e + "HHI", ent[:8])
            tags[tag] = (typ, cnt, ent[8:12])
        out.append(tags)
        off = struct.unpack(e + "I", data[off + 2 + 12 * n: off + 6 + 12 * n])[0]
    return out


def _tiff_scalar(data: bytes, entry: tuple[int, int, bytes]) -> int:
    typ, cnt, raw = entry
    if cnt != 1:
        raise ValueError("expected a single value")
    if typ == 3:
        return struct.unpack("<H", raw[:2])[0]
    if typ == 4:
        return struct.unpack("<I", raw)[0]
    raise ValueError(f"unexpected TIFF field type {typ}")


def encode_g4(im: Image.Image) -> bytes:
    """CCITT Group 4 (T.6) payload for a mode-"1" image, white paper = 1.

    The payload codes PAPER as fax-white, which is what a PDF /CCITTFaxDecode
    filter with the default /BlackIs1 false expects, and what a TIFF with
    PhotometricInterpretation 0 (WhiteIsZero) expects.

    Pillow (libtiff) writes the data; we ask for a single strip and lift the
    strip out of the TIFF it produced.
    """
    if im.mode != "1":
        raise ValueError("G4 needs a 1-bit image")
    # libtiff codes raw 0 bits as fax-white. Pillow hands it 1 = white, so invert.
    # NOT ImageChops.invert: a mode-"1" image may store white as byte 1 (Image.new("1", size, 1))
    # or as 255 (point(..., mode="1")), and ImageChops.invert turns the former into all-white.
    inv = im.convert("L").point(lambda v: 0 if v >= 128 else 255, mode="1")
    buf = io.BytesIO()
    inv.save(buf, format="TIFF", compression="group4", tiffinfo={278: im.height})
    data = buf.getvalue()
    ifd = tiff_ifds(data)[0]
    if _tiff_scalar(data, ifd[259]) != 4:
        raise RuntimeError("Pillow did not write Group 4 data")
    if 266 in ifd and _tiff_scalar(data, ifd[266]) != 1:
        raise RuntimeError("unexpected TIFF FillOrder")
    if ifd[273][1] != 1 or ifd[279][1] != 1:
        raise RuntimeError("Pillow wrote more than one strip; a PDF needs exactly one")
    off, cnt = _tiff_scalar(data, ifd[273]), _tiff_scalar(data, ifd[279])
    return data[off:off + cnt]


def encode_jpeg(im: Image.Image, quality: int, dpi: int | None = None) -> bytes:
    """Baseline JPEG (grey or RGB). dpi, if given, goes into the JFIF header."""
    buf = io.BytesIO()
    kw = {"quality": quality, "optimize": False, "progressive": False}
    if dpi:
        kw["dpi"] = (dpi, dpi)
    im.save(buf, format="JPEG", **kw)
    return buf.getvalue()


def encode_jpx(im: Image.Image, ratio: float = 25.0) -> bytes:
    """Lossy JPEG 2000 in a JP2 container (what /JPXDecode expects)."""
    buf = io.BytesIO()
    im.save(buf, format="JPEG2000", irreversible=True, quality_mode="rates", quality_layers=[ratio])
    data = buf.getvalue()
    if data[4:8] != b"jP  ":
        raise RuntimeError("Pillow did not write a JP2 container")
    return data


def encode_flate(raw: bytes, level: int = 6) -> bytes:
    return zlib.compress(raw, level)


SCRATCH_DIR: str | None = None      # where encoders that need a real file may put it; None = system temp dir


def jbig2_tool() -> str | None:
    return shutil.which("jbig2")


def encode_jbig2(im: Image.Image) -> bytes:
    """Lossless JBIG2 generic-region stream in the embedded form a PDF
    /JBIG2Decode filter expects (no file header, no globals), via jbig2enc."""
    tool = jbig2_tool()
    if tool is None:
        raise EncoderUnavailable("the 'jbig2' encoder (jbig2enc) is not installed (apt-get install jbig2)")
    if im.mode != "1":
        raise ValueError("JBIG2 needs a 1-bit image")
    scratch = os.path.abspath(SCRATCH_DIR) if SCRATCH_DIR else None
    with tempfile.TemporaryDirectory(prefix=".fx-jbig2-", dir=scratch) as d:
        src = os.path.join(d, "page.pbm")
        im.save(src, format="PPM")           # Pillow writes mode "1" as binary PBM (P4)
        res = subprocess.run([tool, "-p", src], cwd=d, capture_output=True, check=False)
        if res.returncode != 0 or not res.stdout:
            raise RuntimeError(f"jbig2 failed ({res.returncode}): {res.stderr.decode(errors='replace')[:400]}")
        return res.stdout
