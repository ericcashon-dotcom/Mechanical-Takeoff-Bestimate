"""A deliberately small, fully deterministic PDF writer for scanned pages.

Written by hand (rather than through a PDF library) so that
* the bytes are reproducible: no dates, no random IDs;
* every structural detail a viewer must honour is under our control:
  /MediaBox, /Rotate, /PageLabels, the image filter and its parameters;
* the code that WRITES the files shares nothing with the independent readers
  (MuPDF, poppler) that verify.py uses to check them.

One page = one image XObject painted over the whole MediaBox.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field


def num(v: float) -> str:
    """Shortest exact-enough PDF number (6 decimals)."""
    r = round(float(v), 6)
    if r == int(r):
        return str(int(r))
    return ("%.6f" % r).rstrip("0").rstrip(".")


def pdf_string(s: str) -> str:
    return "(" + s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)") + ")"


@dataclass
class PageImage:
    width: int
    height: int
    data: bytes
    filter: str                    # CCITTFaxDecode | DCTDecode | JBIG2Decode | JPXDecode | FlateDecode
    colorspace: str                # DeviceGray | DeviceRGB
    bits: int                      # bits per component


@dataclass
class Page:
    width_pt: float                # MediaBox (unrotated)
    height_pt: float
    image: PageImage | None = None  # None = a page with no content at all
    rotate: int = 0
    label: str | None = None


@dataclass
class _Doc:
    objs: list[bytes | None] = field(default_factory=list)

    def reserve(self) -> int:
        self.objs.append(None)
        return len(self.objs)

    def put(self, n: int, body: bytes) -> None:
        self.objs[n - 1] = body

    def add(self, body: bytes) -> int:
        self.objs.append(body)
        return len(self.objs)

    def stream(self, dict_body: str, data: bytes) -> int:
        head = f"<< {dict_body} /Length {len(data)} >>\nstream\n".encode("latin-1")
        return self.add(head + data + b"\nendstream")


def _image_dict(img: PageImage) -> str:
    d = (f"/Type /XObject /Subtype /Image /Width {img.width} /Height {img.height} "
         f"/ColorSpace /{img.colorspace} /BitsPerComponent {img.bits} /Filter /{img.filter}")
    if img.filter == "CCITTFaxDecode":
        d += f" /DecodeParms << /K -1 /Columns {img.width} /Rows {img.height} /BlackIs1 false >>"
    return d


def page_label_tree(labels: list[str | None]) -> str | None:
    """A /PageLabels number tree. Consecutive labels that share a prefix and
    count up by one become a single decimal range (/S /D /P /St); anything else
    is a prefix-only label. Both forms occur in real drawing sets."""
    if not any(labels):
        return None
    import re

    def split(lab: str | None):
        if lab is None:
            return None
        m = re.fullmatch(r"(.*?)(\d+)", lab)
        if not m or (len(m.group(2)) > 1 and m.group(2)[0] == "0"):
            return None
        return m.group(1), int(m.group(2))

    nums = []
    i = 0
    while i < len(labels):
        sp = split(labels[i])
        j = i + 1
        if sp is not None:
            while j < len(labels):
                sj = split(labels[j])
                if sj is None or sj[0] != sp[0] or sj[1] != sp[1] + (j - i):
                    break
                j += 1
        if sp is not None and j - i >= 2:
            nums.append(f"{i} << /S /D /P {pdf_string(sp[0])} /St {sp[1]} >>")
        else:
            j = i + 1
            nums.append(f"{i} << /P {pdf_string(labels[i] or '')} >>")
        i = j
    return "<< /Nums [ " + " ".join(nums) + " ] >>"


def build_pdf(pages: list[Page], title: str, version: str = "1.4") -> bytes:
    doc = _Doc()
    catalog = doc.reserve()
    pages_obj = doc.reserve()
    kids = []
    for pg in pages:
        res = "<< >>"
        contents = ""
        if pg.image is not None:
            im = doc.stream(_image_dict(pg.image), pg.image.data)
            proc = "/ImageB" if pg.image.colorspace == "DeviceGray" else "/ImageC"
            res = f"<< /ProcSet [ /PDF {proc} ] /XObject << /Im0 {im} 0 R >> >>"
            c = doc.stream("", f"q {num(pg.width_pt)} 0 0 {num(pg.height_pt)} 0 0 cm /Im0 Do Q\n".encode("ascii"))
            contents = f" /Contents {c} 0 R"
        rot = f" /Rotate {pg.rotate}" if pg.rotate else ""
        kids.append(doc.add((f"<< /Type /Page /Parent {pages_obj} 0 R /MediaBox [ 0 0 {num(pg.width_pt)} "
                             f"{num(pg.height_pt)} ]{rot} /Resources {res}{contents} >>").encode("latin-1")))
    doc.put(pages_obj, (f"<< /Type /Pages /Count {len(kids)} /Kids [ " + " ".join(f"{k} 0 R" for k in kids)
                        + " ] >>").encode("latin-1"))
    labels = page_label_tree([p.label for p in pages])
    cat = f"<< /Type /Catalog /Pages {pages_obj} 0 R"
    if labels:
        cat += f" /PageLabels {labels}"
    doc.put(catalog, (cat + " >>").encode("latin-1"))
    info = doc.add((f"<< /Title {pdf_string(title)} /Producer (pipe-takeoff fixture generator) "
                    f"/Creator (tools/fixtures/generate.py) >>").encode("latin-1"))

    out = bytearray(f"%PDF-{version}\n".encode("ascii") + b"%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(doc.objs, start=1):
        if body is None:
            raise RuntimeError("unfilled PDF object")
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(doc.objs) + 1}\n".encode("ascii")
    out += b"0000000000 65535 f \n"
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode("ascii")
    file_id = hashlib.md5(("pipe-takeoff-fixture:" + title).encode("utf-8")).hexdigest().upper()
    out += (f"trailer\n<< /Size {len(doc.objs) + 1} /Root {catalog} 0 R /Info {info} 0 R "
            f"/ID [ <{file_id}> <{file_id}> ] >>\nstartxref\n{xref}\n%%EOF\n").encode("ascii")
    return bytes(out)
