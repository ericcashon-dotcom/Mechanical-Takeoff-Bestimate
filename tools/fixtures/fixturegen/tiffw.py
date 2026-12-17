"""A minimal deterministic TIFF writer for Group 4 pages.

Written by hand because the usual scanner output is a bilevel G4 TIFF with
PhotometricInterpretation = WhiteIsZero, one strip per page, and Pillow can
only produce that through a very slow per-pixel code path.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass


@dataclass
class G4Page:
    width: int
    height: int
    data: bytes          # CCITT T.6 payload, paper coded as fax-white
    dpi: int


def build_g4_tiff(pages: list[G4Page]) -> bytes:
    out = bytearray(b"II*\x00\x00\x00\x00\x00")   # first IFD offset patched below
    prev_next_ptr = 4
    total = len(pages)
    for idx, pg in enumerate(pages):
        if len(out) % 2:
            out += b"\x00"
        strip_off = len(out)
        out += pg.data
        if len(out) % 2:
            out += b"\x00"
        res_off = len(out)
        out += struct.pack("<II", pg.dpi, 1) * 2          # XResolution, YResolution rationals
        entries = [
            (254, 4, 1, 2 if total > 1 else 0),           # NewSubfileType: page of a multi-page file
            (256, 4, 1, pg.width),
            (257, 4, 1, pg.height),
            (258, 3, 1, 1),                               # BitsPerSample
            (259, 3, 1, 4),                               # Compression: CCITT T.6
            (262, 3, 1, 0),                               # Photometric: WhiteIsZero
            (266, 3, 1, 1),                               # FillOrder: MSB first
            (273, 4, 1, strip_off),
            (274, 3, 1, 1),                               # Orientation: top-left
            (277, 3, 1, 1),                               # SamplesPerPixel
            (278, 4, 1, pg.height),                       # RowsPerStrip
            (279, 4, 1, len(pg.data)),
            (282, 5, 1, res_off),
            (283, 5, 1, res_off + 8),
            (293, 4, 1, 0),                               # T6Options
            (296, 3, 1, 2),                               # ResolutionUnit: inch
        ]
        if total > 1:
            entries.append((297, 3, 2, idx | (total << 16)))   # PageNumber: (page, total) as two SHORTs
        entries.sort()
        ifd_off = len(out)
        out[prev_next_ptr:prev_next_ptr + 4] = struct.pack("<I", ifd_off)
        out += struct.pack("<H", len(entries))
        for tag, typ, cnt, val in entries:
            if typ == 3 and cnt == 1:
                out += struct.pack("<HHIHH", tag, typ, cnt, val, 0)
            else:
                out += struct.pack("<HHII", tag, typ, cnt, val)
        prev_next_ptr = len(out)
        out += b"\x00\x00\x00\x00"
    return bytes(out)
