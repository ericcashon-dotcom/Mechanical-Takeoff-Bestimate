"""Write a display list as a true vector PDF with reportlab (vector-cad.pdf).

Every Line becomes its own stroked path, like a CAD export. Text uses
Helvetica (one of the standard 14 fonts: NOT embedded) for "sans" items and
Bitstream Vera (embedded TrueType subset) for "ttf" items.
"""

from __future__ import annotations

import io

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

from .draw import Disc, Line, Poly, Ring, Sheet, Text
from .raster import cap_ratio, font_path

_FONTS = {"sans": "Helvetica", "sansb": "Helvetica-Bold", "ttf": "FixtureVera", "ttfb": "FixtureVera-Bold"}
_HELVETICA_CAP = 0.718      # Helvetica cap height / em (Adobe AFM)


def _register_fonts() -> None:
    if "FixtureVera" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("FixtureVera", font_path(False)))
        pdfmetrics.registerFont(TTFont("FixtureVera-Bold", font_path(True)))


def build_vector_pdf(sheet: Sheet, title: str) -> tuple[bytes, dict]:
    """Returns (pdf bytes, stats)."""
    _register_fonts()
    W, H = sheet.paper_w * 72.0, sheet.paper_h * 72.0
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(W, H), invariant=1, pageCompression=1)
    c.setTitle(title)
    c.setAuthor("pipe-takeoff fixture generator")
    c.setCreator("tools/fixtures/generate.py")
    c.setProducer("pipe-takeoff fixture generator (reportlab)")

    def X(x: float) -> float:
        return x * 72.0

    def Y(y: float) -> float:
        return (sheet.paper_h - y) * 72.0

    state = {"w": None, "cap": None, "stroke": None, "fill": None}

    def stroke_style(w_in: float, color, cap: str) -> None:
        w = round(w_in * 72.0, 4)
        if state["w"] != w:
            c.setLineWidth(w)
            state["w"] = w
        capn = {"butt": 0, "round": 1, "square": 2}[cap]
        if state["cap"] != capn:
            c.setLineCap(capn)
            state["cap"] = capn
        if state["stroke"] != color:
            c.setStrokeColorRGB(color[0] / 255.0, color[1] / 255.0, color[2] / 255.0)
            state["stroke"] = color

    def fill_style(color) -> None:
        if state["fill"] != color:
            c.setFillColorRGB(color[0] / 255.0, color[1] / 255.0, color[2] / 255.0)
            state["fill"] = color

    n_lines = n_text = 0
    for it in sheet.items:
        if isinstance(it, Line):
            stroke_style(it.w, it.color, it.cap)
            c.line(X(it.x0), Y(it.y0), X(it.x1), Y(it.y1))
            n_lines += 1
        elif isinstance(it, Poly):
            fill_style(it.color)
            p = c.beginPath()
            p.moveTo(X(it.pts[0][0]), Y(it.pts[0][1]))
            for x, y in it.pts[1:]:
                p.lineTo(X(x), Y(y))
            p.close()
            c.drawPath(p, stroke=0, fill=1)
        elif isinstance(it, Disc):
            fill_style(it.color)
            c.circle(X(it.cx), Y(it.cy), it.r * 72.0, stroke=0, fill=1)
        elif isinstance(it, Ring):
            stroke_style(it.w, it.color, "butt")
            c.circle(X(it.cx), Y(it.cy), it.r * 72.0, stroke=1, fill=0)
        elif isinstance(it, Text):
            bold = it.font in ("sansb", "ttfb")
            ratio = cap_ratio(bold) if it.font.startswith("ttf") else _HELVETICA_CAP
            size = it.size * 72.0 / ratio
            dv = {"s": 0.0, "m": it.size / 2.0, "t": it.size}[it.va]
            fill_style(it.color)
            c.setFont(_FONTS[it.font], size)
            fn = {"l": c.drawString, "m": c.drawCentredString, "r": c.drawRightString}[it.ha]
            if it.rot == 0:
                fn(X(it.x), Y(it.y + dv), it.s)
            elif it.rot == 90:
                c.saveState()
                c.translate(X(it.x + dv), Y(it.y))
                c.rotate(90)
                fn(0, 0, it.s)
                c.restoreState()
            else:
                raise ValueError("text rotation must be 0 or 90")
            n_text += 1
        else:
            raise TypeError(type(it))

    # Marks last: white disc, then the strokes clipped to the disc.
    for m in sheet.marks:
        cx, cy, r = X(m.x), Y(m.y), m.clear_r * 72.0
        c.saveState()
        c.setFillColorRGB(1, 1, 1)
        c.circle(cx, cy, r, stroke=0, fill=1)
        clip = c.beginPath()
        clip.circle(cx, cy, r)
        c.clipPath(clip, stroke=0, fill=0)
        c.setStrokeColorRGB(m.color[0] / 255.0, m.color[1] / 255.0, m.color[2] / 255.0)
        c.setLineCap(0)
        for st in m.strokes:
            half = min(st.half_len, m.clear_r * 1.5) * 72.0
            c.setLineWidth(st.w * 72.0)
            # display list is y-down; PDF is y-up, so the y component flips
            c.line(cx - st.ux * half, cy + st.uy * half, cx + st.ux * half, cy - st.uy * half)
            n_lines += 1
        c.restoreState()
    c.showPage()
    c.save()
    return buf.getvalue(), {"lineSegments": n_lines, "textItems": n_text, "marks": len(sheet.marks)}
