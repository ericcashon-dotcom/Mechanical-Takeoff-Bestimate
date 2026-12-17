"""Build fixtures: pixels -> container files, plus the truth files and manifest.

Nothing in here measures anything in the finished files; that is verify.py's
job, with independent decoders. What this module does guarantee before it
writes a file:

* the transform from model feet to stored pixels is a pure similarity whose
  scale equals (stated scale / print reduction) -- asserted;
* every named distance, recomputed from the pixel coordinates it is about to
  publish, equals the model distance to 1 part in 10^9 -- asserted;
* every truth mark, measured in the pixels about to be encoded, sits within
  markcheck.GENERATOR_LIMIT_PX of its truth coordinate -- asserted.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import platform
import subprocess
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from functools import lru_cache

from PIL import Image

from . import GENERATOR_VERSION, MANIFEST_SCHEMA, TRUTH_SCHEMA, codecs, pdfw, tiffw
from .catalog import FixtureDef, PageDef, all_fixtures
from .geom import Affine
from .markcheck import GENERATOR_LIMIT_PX, check_marks
from .plan import Plan, PlanSpec, build_plan
from .raster import render_master
from .scan import run_scan

Image.MAX_IMAGE_PIXELS = None

LOG_NAME = "generation-log.json"
MANIFEST_NAME = "manifest.json"

CONVENTIONS = {
    "origin": "top-left corner of the DISPLAYED page (after /Rotate) or of the image; x to the right, y DOWN",
    "xFrac_yFrac": "position as a fraction of the displayed page (or image) width and height",
    "xPt_yPt": "PDF points (1/72 inch) on the displayed page, top-left origin, y down",
    "xPx_yPx": ("CONTINUOUS pixel coordinates in the stored image, before any /Rotate: pixel (column i, row j) "
                "covers [i, i+1) x [j, j+1) and its centre is (i + 0.5, j + 0.5)"),
    "affine": "[a, b, c, d, e, f] means x' = a*x + b*y + c ; y' = d*x + e*y + f",
    "feet": "model feet: origin at grid corner A/1, x east (right on the upright sheet), y south (down)",
    "angles": "degrees, positive = clockwise as seen on screen",
    "trueFeetPerInch": "real feet per inch of the page as scanned/printed = stated feet per inch / printReduction",
}


class FixtureSkipped(RuntimeError):
    """A fixture that cannot be produced on this machine (missing optional encoder)."""


# ---------------------------------------------------------------------------
# small utilities
# ---------------------------------------------------------------------------

def r6(v: float) -> float:
    v = round(float(v), 6)
    return 0.0 if v == 0 else v


def r9(v: float) -> float:
    v = round(float(v), 9)
    return 0.0 if v == 0 else v


def r12(v: float) -> float:
    v = round(float(v), 12)
    return 0.0 if v == 0 else v


def _inline(obj) -> str:
    return json.dumps(obj, separators=(", ", ": "), ensure_ascii=False)


def pretty(obj, level: int = 0) -> str:
    """JSON that a person can read: small records on one line, the rest indented."""
    pad = "  " * level
    if isinstance(obj, dict):
        flat = all(not isinstance(v, dict) and not (isinstance(v, list) and any(isinstance(x, (dict, list)) for x in v))
                   for v in obj.values())
        if flat:
            s = _inline(obj)
            if len(s) <= 240:
                return s
        items = [f"{pad}  {json.dumps(k)}: {pretty(v, level + 1)}" for k, v in obj.items()]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    if isinstance(obj, list):
        if all(not isinstance(x, (dict, list)) for x in obj):
            s = _inline(obj)
            if len(s) <= 240 or level > 3:
                return s
        items = [f"{pad}  {pretty(v, level + 1)}" for v in obj]
        return "[\n" + ",\n".join(items) + "\n" + pad + "]"
    return json.dumps(obj, ensure_ascii=False)


def write_bytes(path: str, data: bytes) -> None:
    tmp = path + ".part"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def write_json(path: str, obj) -> None:
    write_bytes(path, (pretty(obj) + "\n").encode("utf-8"))


def tool_versions() -> dict:
    import numpy
    import PIL
    import pikepdf
    import reportlab
    from PIL import features

    v = {
        "python": platform.python_version(),
        "pillow": PIL.__version__,
        "numpy": numpy.__version__,
        "reportlab": reportlab.Version,
        "pikepdf": pikepdf.__version__,
        "libqpdf": pikepdf.__libqpdf_version__,
        "pillow.freetype": features.version("freetype2"),          # rasterises every glyph on the sheets
        "pillow.libtiff": features.version("libtiff"),              # CCITT G4 encoder
        "pillow.libjpeg": features.version("jpg"),                  # libjpeg API level
        "pillow.libjpeg_turbo": features.version("libjpeg_turbo"),  # the JPEG encoder actually used
        "pillow.openjpeg": features.version("jpg_2000"),            # JPEG 2000 encoder
        "pillow.zlib": features.version("zlib"),                    # zlib API level (PNG)
        "pillow.zlib_ng": features.version("zlib_ng"),              # the deflate implementation behind it
        "python.zlib": __import__("zlib").ZLIB_RUNTIME_VERSION,     # FlateDecode streams in the PDFs
    }
    tool = codecs.jbig2_tool()
    if tool:
        try:
            out = subprocess.run([tool, "-V"], capture_output=True, text=True, check=False)
            v["jbig2enc"] = (out.stdout + out.stderr).strip().splitlines()[0]
        except Exception:  # pragma: no cover - informational only
            v["jbig2enc"] = "present (version unknown)"
    else:
        v["jbig2enc"] = None
    return v


# ---------------------------------------------------------------------------
# caches
# ---------------------------------------------------------------------------

@lru_cache(maxsize=64)
def get_plan(spec: PlanSpec) -> Plan:
    return build_plan(spec)


class MasterCache:
    """Rendered masters, most recently used first, bounded by total bytes."""

    def __init__(self, max_bytes: int = 700_000_000):
        self.max_bytes = max_bytes
        self._d: OrderedDict = OrderedDict()
        self.render_seconds = 0.0

    def get(self, spec: PlanSpec, dpi: int, rgb: bool) -> Image.Image:
        key = (spec, dpi, rgb)
        if key in self._d:
            self._d.move_to_end(key)
            return self._d[key]
        t = time.perf_counter()
        im = render_master(get_plan(spec).sheet, dpi, rgb=rgb)
        self.render_seconds += time.perf_counter() - t
        self._d[key] = im
        self._evict()
        return im

    def _evict(self) -> None:
        def size(i: Image.Image) -> int:
            return i.width * i.height * len(i.getbands())
        while len(self._d) > 1 and sum(size(i) for i in self._d.values()) > self.max_bytes:
            self._d.popitem(last=False)

    def clear(self) -> None:
        self._d.clear()


# ---------------------------------------------------------------------------
# one page
# ---------------------------------------------------------------------------

@dataclass
class PageBuild:
    pdef: PageDef
    plan: Plan | None = None
    image: Image.Image | None = None        # the scanned image, ready to encode
    T: Affine | None = None                 # master px -> image px
    dpi: int = 0
    scan_stats: dict = field(default_factory=dict)
    check: dict = field(default_factory=dict)
    seconds: dict = field(default_factory=dict)


def build_page(pdef: PageDef, cache: MasterCache) -> PageBuild:
    if pdef.blank == "empty":
        return PageBuild(pdef)
    if pdef.blank == "white":
        w = int(round(pdef.blank_size_in[0] * pdef.blank_dpi))
        h = int(round(pdef.blank_size_in[1] * pdef.blank_dpi))
        return PageBuild(pdef, image=Image.new("1", (w, h), 255), dpi=pdef.blank_dpi)
    if pdef.plan is None or pdef.scan is None:
        raise ValueError("page needs a plan and a scan")
    plan = get_plan(pdef.plan)
    scan = pdef.scan
    dpi = scan.dpi
    sec = {}
    before = cache.render_seconds
    master = cache.get(pdef.plan, dpi, pdef.rgb)
    sec["render"] = cache.render_seconds - before
    t = time.perf_counter()
    protect = [(p.x_in * dpi, p.y_in * dpi, p.clear_r_in * dpi) for p in plan.points.values()]
    im, T, stats = run_scan(master, scan, protect)
    sec["scan"] = time.perf_counter() - t
    if not T.is_similarity(1e-12):
        raise AssertionError("scan transform is not a similarity")
    t = time.perf_counter()
    k = T.linear_scale()
    pts = [(p.name, *T.apply(p.x_in * dpi, p.y_in * dpi), p.clear_r_in * dpi * k) for p in plan.points.values()]
    chk = check_marks(im, pts)
    sec["selfcheck"] = time.perf_counter() - t
    if chk["maxErrPx"] > GENERATOR_LIMIT_PX:
        raise AssertionError(f"{pdef.plan.key}: mark {chk['worst']} is {chk['maxErrPx']:.3f} px from its truth point "
                             f"before encoding (limit {GENERATOR_LIMIT_PX})")
    return PageBuild(pdef, plan, im, T, dpi, stats, chk, sec)


def _encode_pdf_image(pb: PageBuild) -> pdfw.PageImage:
    im, codec = pb.image, pb.pdef.codec
    w, h = im.size
    if codec == "g4":
        return pdfw.PageImage(w, h, codecs.encode_g4(im), "CCITTFaxDecode", "DeviceGray", 1)
    if codec == "jbig2":
        try:
            return pdfw.PageImage(w, h, codecs.encode_jbig2(im), "JBIG2Decode", "DeviceGray", 1)
        except codecs.EncoderUnavailable as e:
            raise FixtureSkipped(str(e)) from e
    cs = {"L": "DeviceGray", "RGB": "DeviceRGB"}.get(im.mode)
    if cs is None:
        raise ValueError(f"codec {codec} needs a grey or RGB image, got mode {im.mode}")
    if codec == "jpeg":
        return pdfw.PageImage(w, h, codecs.encode_jpeg(im, pb.pdef.jpeg_quality), "DCTDecode", cs, 8)
    if codec == "jpx":
        return pdfw.PageImage(w, h, codecs.encode_jpx(im), "JPXDecode", cs, 8)
    if codec == "flate":
        return pdfw.PageImage(w, h, codecs.encode_flate(im.tobytes()), "FlateDecode", cs, 8)
    raise ValueError(codec)


# ---------------------------------------------------------------------------
# truth
# ---------------------------------------------------------------------------

def _plan_truth(plan: Plan, feet_to_px: Affine | None, px_to_disp: Affine | None, disp_size: tuple[float, float],
                frac_size: tuple[float, float], feet_per_px: float | None, feet_per_pt: float | None) -> dict:
    """Points, distances and runs. feet_to_px / px_to_disp may be None (vector
    pages have no pixels; image files have no points)."""
    points = []
    px_of: dict[str, tuple[float, float]] = {}
    pt_of: dict[str, tuple[float, float]] = {}
    for p in plan.points.values():
        rec = {"name": p.name, "kind": p.kind, "xFt": r9(p.x_ft), "yFt": r9(p.y_ft)}
        if feet_to_px is not None:
            xpx, ypx = feet_to_px.apply(p.x_ft, p.y_ft)
            px_of[p.name] = (xpx, ypx)
            if px_to_disp is not None:
                xd, yd = px_to_disp.apply(xpx, ypx)
                pt_of[p.name] = (xd, yd)
                rec.update(xFrac=r12(xd / disp_size[0]), yFrac=r12(yd / disp_size[1]), xPt=r6(xd), yPt=r6(yd))
            else:
                rec.update(xFrac=r12(xpx / frac_size[0]), yFrac=r12(ypx / frac_size[1]))
            rec.update(xPx=r6(xpx), yPx=r6(ypx))
        else:
            xd, yd = p.x_in * 72.0, p.y_in * 72.0
            pt_of[p.name] = (xd, yd)
            rec.update(xFrac=r12(xd / disp_size[0]), yFrac=r12(yd / disp_size[1]), xPt=r6(xd), yPt=r6(yd))
        points.append(rec)

    def dist_feet(a: str, b: str) -> float:
        if px_of:
            (xa, ya), (xb, yb) = px_of[a], px_of[b]
            return math.hypot(xb - xa, yb - ya) * feet_per_px
        (xa, ya), (xb, yb) = pt_of[a], pt_of[b]
        return math.hypot(xb - xa, yb - ya) * feet_per_pt

    distances = []
    for d in plan.distances:
        got = dist_feet(d.a, d.b)
        if abs(got - d.feet) > 1e-9 * max(1.0, d.feet):
            raise AssertionError(f"distance {d.name}: coordinates give {got!r} ft, model says {d.feet!r} ft")
        distances.append({"name": d.name, "role": d.role, "a": d.a, "b": d.b, "feet": r9(d.feet), "label": d.label})
    runs = []
    for r in plan.runs:
        for i, seg in enumerate(r.segment_feet):
            got = dist_feet(r.points[i], r.points[i + 1])
            if abs(got - seg) > 1e-9 * max(1.0, seg):
                raise AssertionError(f"run {r.name} segment {i}: coordinates give {got!r} ft, model says {seg!r} ft")
        runs.append({"name": r.name, "description": r.description, "label": r.label, "points": list(r.points),
                     "totalFeet": r9(r.total_feet), "segmentFeet": [r9(s) for s in r.segment_feet]})
    return {"points": points, "distances": distances, "runs": runs, "notes": list(plan.notes)}


def _sheet_header(plan: Plan) -> dict:
    sp = plan.spec
    return {
        "sheetNumber": sp.sheet_number,
        "sheetName": sp.sheet_name,
        "paperSizeIn": [sp.paper_w, sp.paper_h],
        "buildingFeet": [sum(sp.bays_x), sum(sp.bays_y)],
        "statedScaleText": plan.stated_scale_text,
        "statedFeetPerInch": r9(plan.stated_feet_per_inch),
    }


def raster_page_truth(index: int, pb: PageBuild, *, image_block: dict | None, rotate: int = 0,
                      pdf: bool = True) -> dict:
    """Truth for one page that is a raster scan (a PDF page or an image file page)."""
    pdef = pb.pdef
    out: dict = {"index": index}
    if pdf:
        out["pageLabel"] = pdef.label
    out["blank"] = pdef.blank
    if pb.image is None:                      # a page with no content stream
        w_pt, h_pt = pdef.blank_size_in[0] * 72.0, pdef.blank_size_in[1] * 72.0
        out.update(mediaBoxPt=[r6(w_pt), r6(h_pt)], rotate=rotate, displayedSizePt=[r6(w_pt), r6(h_pt)], image=None,
                   points=[], distances=[], runs=[])
        return out
    dpi = pb.dpi
    wpx, hpx = pb.image.size
    w_pt, h_pt = wpx * 72.0 / dpi, hpx * 72.0 / dpi
    q = (rotate // 90) % 4
    if rotate % 90:
        raise ValueError("rotate must be a multiple of 90")
    disp = (w_pt, h_pt) if q % 2 == 0 else (h_pt, w_pt)
    px_to_disp = Affine.scaling(72.0 / dpi).then(Affine.quarter_turns_cw(q, w_pt, h_pt))
    if pdf:
        out.update(mediaBoxPt=[r6(w_pt), r6(h_pt)], rotate=rotate, displayedSizePt=[r6(disp[0]), r6(disp[1])])
    out["image"] = image_block
    if pb.plan is None:                       # blank white scan
        out.update(points=[], distances=[], runs=[])
        return out

    plan, scan = pb.plan, pdef.scan
    sp = plan.spec
    s = float(sp.scale)
    feet_to_px = Affine(s * dpi, 0.0, sp.origin[0] * dpi, 0.0, s * dpi, sp.origin[1] * dpi).then(pb.T)
    if not feet_to_px.is_similarity(1e-12):
        raise AssertionError("feet -> pixel transform is not a similarity")
    stated = plan.stated_feet_per_inch
    red = float(scan.reduction)
    true_fpi = stated / red
    feet_per_px = 1.0 / feet_to_px.linear_scale()
    if abs(feet_per_px * dpi / true_fpi - 1.0) > 1e-12:
        raise AssertionError("true scale does not match the pixel transform")
    feet_per_pt = true_fpi / 72.0
    clear_px = {p.clear_r_in for p in plan.points.values()}
    if len(clear_px) != 1:
        raise AssertionError("marks on one sheet must share a clear radius")
    clear_r_px = clear_px.pop() * dpi * pb.T.linear_scale()

    out.update(_sheet_header(plan))
    out.update(
        printReduction=r9(red),
        trueFeetPerInch=r9(true_fpi),
        trueFeetPerPx=r12(feet_per_px),
        scanDpi=dpi,
        contentRotationDegClockwise=(scan.sideways + rotate) % 360,
        skewDegClockwise=scan.skew_deg,
        scan=scan.describe(),
        feetToImagePx=[r9(v) for v in feet_to_px.as_tuple()],
        markClearRadiusPx=r6(clear_r_px),
    )
    if pdf:
        out["trueFeetPerPt"] = r12(feet_per_pt)
        out["feetToDisplayedPt"] = [r9(v) for v in feet_to_px.then(px_to_disp).as_tuple()]
        out["markClearRadiusPt"] = r6(clear_r_px * 72.0 / dpi)
    out["generatorSelfCheck"] = {"maxMarkErrorPx": round(pb.check["maxErrPx"], 3),
                                 "note": "measured by the generator before encoding; verify.py is the real check"}
    out.update(_plan_truth(plan, feet_to_px, px_to_disp if pdf else None, disp, (float(wpx), float(hpx)),
                           feet_per_px, feet_per_pt))
    return out


def vector_page_truth(plan: Plan, stats: dict, verify_dpi: int) -> dict:
    sp = plan.spec
    w_pt, h_pt = sp.paper_w * 72.0, sp.paper_h * 72.0
    s = float(sp.scale)
    stated = plan.stated_feet_per_inch
    clear = {p.clear_r_in for p in plan.points.values()}
    if len(clear) != 1:
        raise AssertionError("marks on one sheet must share a clear radius")
    clear_in = clear.pop()
    out = {"index": 0, "pageLabel": None, "blank": None, "mediaBoxPt": [r6(w_pt), r6(h_pt)], "rotate": 0,
           "displayedSizePt": [r6(w_pt), r6(h_pt)], "image": None, "vector": stats}
    out.update(_sheet_header(plan))
    out.update(
        printReduction=1.0,
        trueFeetPerInch=r9(stated),
        trueFeetPerPt=r12(stated / 72.0),
        contentRotationDegClockwise=0,
        skewDegClockwise=0.0,
        feetToDisplayedPt=[r9(v) for v in (s * 72.0, 0.0, sp.origin[0] * 72.0, 0.0, s * 72.0, sp.origin[1] * 72.0)],
        markClearRadiusPt=r6(clear_in * 72.0),
        verifyDpi=verify_dpi,
        markClearRadiusPx=r6(clear_in * verify_dpi),
    )
    out.update(_plan_truth(plan, None, None, (w_pt, h_pt), (w_pt, h_pt), None, stated / 72.0))
    return out


# ---------------------------------------------------------------------------
# fixtures
# ---------------------------------------------------------------------------

@dataclass
class Built:
    data: bytes
    truth_pages: list[dict]
    extra: dict = field(default_factory=dict)       # extra top-level truth keys
    reproducible: bool = True
    seconds: dict = field(default_factory=dict)
    max_self_err: float = 0.0


def _add_seconds(total: dict, part: dict) -> None:
    for k, v in part.items():
        total[k] = total.get(k, 0.0) + v


def build_scan_pdf(fx: FixtureDef, cache: MasterCache) -> Built:
    pages, truths, sec, worst = [], [], {}, 0.0
    version = "1.4"
    for i, pdef in enumerate(fx.pages):
        pb = build_page(pdef, cache)
        _add_seconds(sec, pb.seconds)
        worst = max(worst, pb.check.get("maxErrPx", 0.0))
        if pb.image is None:
            w_pt, h_pt = pdef.blank_size_in[0] * 72.0, pdef.blank_size_in[1] * 72.0
            pages.append(pdfw.Page(w_pt, h_pt, None, pdef.rotate, pdef.label))
            truths.append(raster_page_truth(i, pb, image_block=None, rotate=pdef.rotate))
            continue
        t = time.perf_counter()
        pim = _encode_pdf_image(pb)
        _add_seconds(sec, {"encode": time.perf_counter() - t})
        if pim.filter == "JPXDecode":
            version = "1.5"
        w_pt, h_pt = pim.width * 72.0 / pb.dpi, pim.height * 72.0 / pb.dpi
        pages.append(pdfw.Page(w_pt, h_pt, pim, pdef.rotate, pdef.label))
        block = {"widthPx": pim.width, "heightPx": pim.height, "filter": pim.filter, "colorSpace": pim.colorspace,
                 "bitsPerComponent": pim.bits, "dpi": pb.dpi, "streamBytes": len(pim.data)}
        if pim.filter == "DCTDecode":
            block["jpegQuality"] = pdef.jpeg_quality
        truths.append(raster_page_truth(i, pb, image_block=block, rotate=pdef.rotate))
    data = pdfw.build_pdf(pages, f"pipe-takeoff fixture: {fx.name}", version)
    return Built(data, truths, {"pdfVersion": version}, True, sec, worst)


def build_vector_pdf(fx: FixtureDef) -> Built:
    from . import vector

    plan = get_plan(fx.pages[0].plan)
    t = time.perf_counter()
    data, stats = vector.build_vector_pdf(plan.sheet, f"pipe-takeoff fixture: {fx.name}")
    stats = dict(stats)
    stats["extraLineSegments"] = plan.extra_line_segments
    stats["fonts"] = [{"name": "Helvetica", "embedded": False}, {"name": "Helvetica-Bold", "embedded": False},
                      {"name": "BitstreamVeraSans-Roman", "embedded": True},
                      {"name": "BitstreamVeraSans-Bold", "embedded": True}]
    truth = vector_page_truth(plan, stats, int(fx.options.get("verifyDpi", 300)))
    return Built(data, [truth], {}, True, {"encode": time.perf_counter() - t})


def build_encrypted_pdf(fx: FixtureDef, cache: MasterCache, out_dir: str) -> Built:
    import pikepdf
    from pikepdf import JobBuilder

    plain = build_scan_pdf(fx, cache)
    o = fx.options
    bits, aes = int(o["bits"]), bool(o["aes"])
    src = os.path.join(out_dir, f".{fx.name}.plain.part")
    dst = os.path.join(out_dir, f".{fx.name}.enc.part")
    t = time.perf_counter()
    try:
        write_bytes(src, plain.data)
        job = JobBuilder().input(src).output(dst)
        if bits == 256:
            job = job.encrypt(owner_password=o["owner"], user_password=o["user"], bits=256)
        else:
            job = job.encrypt(owner_password=o["owner"], user_password=o["user"], bits=bits, aes=aes)
        # static_id + static_aes_iv make the 128-bit variants byte-reproducible. qpdf documents both
        # as testing-only options: fine for fixtures, never for real documents.
        job = job.set(static_id=True, static_aes_iv=True)
        if not aes:
            job = job.allow_weak_crypto()
        job.run()
        with open(dst, "rb") as f:
            data = f.read()
    finally:
        for p in (src, dst):
            if os.path.exists(p):
                os.remove(p)
    plain.seconds["encrypt"] = time.perf_counter() - t
    algo = "AES-256 (V5 R6)" if bits == 256 else ("AES-128 (V4 R4)" if aes else "RC4-128 (V2 R3)")
    extra = dict(plain.extra)
    extra["encryption"] = {
        "algorithm": algo,
        "userPassword": o["user"],
        "ownerPassword": o["owner"],
        "opensWithoutPassword": o["user"] == "",
        "writtenBy": f"qpdf {pikepdf.__libqpdf_version__} via pikepdf {pikepdf.__version__}",
    }
    return Built(data, plain.truth_pages, extra, bits != 256, plain.seconds, plain.max_self_err)


def build_image(fx: FixtureDef, cache: MasterCache) -> Built:
    fmt = fx.options["format"]
    meta_dpi = fx.options.get("dpi_metadata")
    sec, truths, worst = {}, [], 0.0
    built = [build_page(p, cache) for p in fx.pages]
    for pb in built:
        _add_seconds(sec, pb.seconds)
        worst = max(worst, pb.check.get("maxErrPx", 0.0))
    t = time.perf_counter()
    if fmt == "png":
        if len(built) != 1:
            raise ValueError("PNG holds one page")
        im = built[0].image
        buf = io.BytesIO()
        kw = {"dpi": (meta_dpi, meta_dpi)} if meta_dpi else {}
        im.save(buf, format="PNG", **kw)
        data = buf.getvalue()
        enc = {"format": "PNG", "compression": "deflate", "bitsPerComponent": 1 if im.mode == "1" else 8}
        if meta_dpi:
            enc["pHYsPixelsPerMetre"] = int(meta_dpi / 0.0254 + 0.5)
    elif fmt == "jpeg":
        if len(built) != 1:
            raise ValueError("JPEG holds one page")
        im = built[0].image
        data = codecs.encode_jpeg(im, fx.pages[0].jpeg_quality, meta_dpi)
        enc = {"format": "JPEG", "compression": "jpeg-baseline", "bitsPerComponent": 8,
               "jpegQuality": fx.pages[0].jpeg_quality}
    elif fmt == "tiff-g4":
        pages = []
        for pb in built:
            pages.append(tiffw.G4Page(pb.image.width, pb.image.height, codecs.encode_g4(pb.image), meta_dpi or pb.dpi))
        data = tiffw.build_g4_tiff(pages)
        enc = {"format": "TIFF", "compression": "ccitt-g4", "bitsPerComponent": 1,
               "photometric": "WhiteIsZero", "strips": 1}
    else:
        raise ValueError(fmt)
    _add_seconds(sec, {"encode": time.perf_counter() - t})
    for i, pb in enumerate(built):
        block = {"widthPx": pb.image.width, "heightPx": pb.image.height}
        block.update(enc)
        block["colorSpace"] = {"1": "gray", "L": "gray", "RGB": "rgb"}[pb.image.mode]
        block["dpi"] = pb.dpi
        block["dpiMetadata"] = meta_dpi
        truths.append(raster_page_truth(i, pb, image_block=block, rotate=0, pdf=False))
    return Built(data, truths, {}, True, sec, worst)


def build_broken(fx: FixtureDef, cache: MasterCache) -> Built:
    what = fx.options["what"]
    if what == "text":
        data = (b"This is not a PDF file.\n"
                b"It is a plain text file that somebody renamed to .pdf.\n"
                b"Pipe Takeoff test fixture: the program must say it cannot open this, and must not crash.\n")
        return Built(data, [], {"broken": {"what": "text", "explanation": "plain ASCII text, no %PDF header"}})
    if what == "truncated":
        src_name = "quick-letter.pdf"
        src_fx = next(f for f in all_fixtures() if f.name == src_name)
        src = build_scan_pdf(src_fx, cache)
        full = src.data
        keep = int(len(full) * float(fx.options["keep_fraction"]))
        a = full.index(b"stream\n") + len(b"stream\n")
        b = full.index(b"\nendstream")
        if not a < keep < b:
            raise AssertionError("the cut does not fall inside the image stream")
        extra = {"broken": {
            "what": "truncated",
            "explanation": "the first keptBytes bytes of sourceFixture; the cut is inside the page image stream, "
                           "so the file has no xref table, no trailer and no %%EOF",
            "sourceFixture": src_name,
            "sourceBytes": len(full),
            "sourceSha256": hashlib.sha256(full).hexdigest(),
            "keptBytes": keep,
            "imageStreamByteRange": [a, b],
        }}
        return Built(full[:keep], [], extra, True, src.seconds)
    raise ValueError(what)


def build_fixture(fx: FixtureDef, cache: MasterCache, out_dir: str) -> Built:
    if fx.kind == "pdf-scan":
        return build_scan_pdf(fx, cache)
    if fx.kind == "pdf-vector":
        return build_vector_pdf(fx)
    if fx.kind == "pdf-encrypted":
        return build_encrypted_pdf(fx, cache, out_dir)
    if fx.kind == "image":
        return build_image(fx, cache)
    if fx.kind == "broken":
        return build_broken(fx, cache)
    raise ValueError(fx.kind)


def truth_document(fx: FixtureDef, built: Built) -> dict:
    doc = {
        "schema": TRUTH_SCHEMA,
        "generatorVersion": GENERATOR_VERSION,
        "name": fx.name,
        "kind": fx.kind,
        "description": fx.description,
        "file": {
            "bytes": len(built.data),
            "sha256": hashlib.sha256(built.data).hexdigest() if built.reproducible else None,
            "reproducible": built.reproducible,
        },
        "conventions": CONVENTIONS,
    }
    doc.update(built.extra)
    doc["pageCount"] = len(built.truth_pages) if fx.kind != "broken" else None
    doc["pages"] = built.truth_pages
    return doc


def generate(fixtures: list[FixtureDef], out_dir: str, echo=print) -> dict:
    """Generate the given fixtures into out_dir. Returns the run log."""
    os.makedirs(out_dir, exist_ok=True)
    codecs.SCRATCH_DIR = out_dir          # temporary files stay next to the output, not in the system temp dir
    cache = MasterCache()
    log = {"generatorVersion": GENERATOR_VERSION, "fixtures": [], "skipped": {}}
    t_all = time.perf_counter()
    for fx in fixtures:
        t = time.perf_counter()
        path = os.path.join(out_dir, fx.name)
        truth_path = path + ".truth.json"
        try:
            built = build_fixture(fx, cache, out_dir)
        except FixtureSkipped as e:
            for p in (path, truth_path):
                if os.path.exists(p):
                    os.remove(p)
            log["skipped"][fx.name] = str(e)
            echo(f"SKIP  {fx.name:30s} {e}")
            continue
        write_bytes(path, built.data)
        write_json(truth_path, truth_document(fx, built))
        dt = time.perf_counter() - t
        n_pts = sum(len(p.get("points", [])) for p in built.truth_pages)
        log["fixtures"].append({
            "name": fx.name, "seconds": round(dt, 3), "bytes": len(built.data), "pages": len(built.truth_pages),
            "points": n_pts, "stageSeconds": {k: round(v, 3) for k, v in built.seconds.items()},
            "selfCheckMaxErrPx": round(built.max_self_err, 3),
        })
        echo(f"wrote {fx.name:30s} {len(built.data):>11,d} bytes  {dt:7.2f} s  pages={len(built.truth_pages):<2d} "
             f"points={n_pts:<4d} self-check max {built.max_self_err:.3f} px")
    cache.clear()
    log["totalSeconds"] = round(time.perf_counter() - t_all, 3)
    return log


# ---------------------------------------------------------------------------
# manifest
# ---------------------------------------------------------------------------

def _page_summary(p: dict) -> dict:
    s = {"index": p["index"]}
    for k in ("pageLabel", "blank", "sheetNumber", "sheetName", "displayedSizePt", "rotate"):
        if k in p:
            s[k] = p[k]
    im = p.get("image")
    if im:
        s["imagePx"] = [im["widthPx"], im["heightPx"]]
        for k in ("filter", "format", "compression", "colorSpace", "bitsPerComponent", "dpi", "dpiMetadata"):
            if k in im:
                s[k] = im[k]
    for k in ("statedScaleText", "printReduction", "trueFeetPerInch", "contentRotationDegClockwise",
              "skewDegClockwise"):
        if k in p:
            s[k] = p[k]
    s["points"] = len(p.get("points", []))
    s["distances"] = len(p.get("distances", []))
    s["runs"] = len(p.get("runs", []))
    return s


def write_manifest(out_dir: str, skipped: dict[str, str] | None = None) -> dict:
    """Rebuild manifest.json from the catalogue and the truth files on disk, so
    a partial run (--quick, --only) leaves a manifest that is still complete."""
    skipped = skipped or {}
    entries = []
    for fx in all_fixtures():
        path = os.path.join(out_dir, fx.name)
        truth_path = path + ".truth.json"
        e = {"name": fx.name, "kind": fx.kind, "quick": fx.quick, "description": fx.description}
        if os.path.exists(path) and os.path.exists(truth_path):
            with open(truth_path, encoding="utf-8") as f:
                t = json.load(f)
            e.update(present=True, truthFile=os.path.basename(truth_path), generatorVersion=t["generatorVersion"],
                     bytes=t["file"]["bytes"], sha256=t["file"]["sha256"], reproducible=t["file"]["reproducible"],
                     pageCount=t["pageCount"])
            for k in ("pdfVersion", "encryption", "broken"):
                if k in t:
                    e[k] = t[k]
            e["pages"] = [_page_summary(p) for p in t["pages"]]
        else:
            reason = skipped.get(fx.name)
            e.update(present=False, reason=("skipped: " + reason) if reason else
                     "not generated yet (run generate.py without --quick / --only)")
        entries.append(e)
    manifest = {
        "schema": MANIFEST_SCHEMA,
        "generatorVersion": GENERATOR_VERSION,
        "truthSchema": TRUTH_SCHEMA,
        "tools": tool_versions(),
        "conventions": CONVENTIONS,
        "fixtureCount": len(entries),
        "presentCount": sum(1 for e in entries if e["present"]),
        "fixtures": entries,
    }
    write_json(os.path.join(out_dir, MANIFEST_NAME), manifest)
    return manifest
