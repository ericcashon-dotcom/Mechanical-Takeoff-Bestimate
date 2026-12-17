"""The fixture catalogue: every file the generator can produce, and how.

Add a fixture by adding a FixtureDef here; generate.py, the manifest and
verify.py pick it up from the truth file it writes.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from fractions import Fraction as F

from .plan import STYLE_LARGE, STYLE_SMALL, PlanSpec
from .scan import Scan

LIGHT_SPECKLE = 60.0        # specks per megapixel


@dataclass(frozen=True)
class PageDef:
    plan: PlanSpec | None                 # None only for blank pages
    scan: Scan | None
    codec: str = "g4"                     # g4 | jpeg | jbig2 | jpx | flate
    rotate: int = 0                       # PDF /Rotate
    label: str | None = None              # PDF page label
    rgb: bool = False
    jpeg_quality: int = 75
    blank: str | None = None              # "empty" (no content stream) | "white" (blank white scan)
    blank_size_in: tuple[float, float] = (11.0, 8.5)
    blank_dpi: int = 150


@dataclass(frozen=True)
class FixtureDef:
    name: str                             # file name
    kind: str                             # pdf-scan | pdf-vector | pdf-encrypted | image | broken
    description: str
    pages: tuple[PageDef, ...] = ()
    quick: bool = False
    options: dict = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Sheets
# ---------------------------------------------------------------------------

def letter(number: str = "P-001", name: str = "PLUMBING PLAN - QUICK") -> PlanSpec:
    return PlanSpec(key=f"letter:{number}", kind="small", paper_w=11.0, paper_h=8.5, scale=F(1, 4),
                    sheet_number=number, sheet_name=name, bays_x=(7, 7, 7, 7), bays_y=(7, 7),
                    origin=(2.2, 2.05), style=STYLE_SMALL)


def arch_d(number: str, name: str, variant: int, bays_x=(25,) * 8, bays_y=(30,) * 4, scale=F(1, 8),
           index: int = 1, total: int = 1, **kw) -> PlanSpec:
    w = sum(bays_x) * float(scale)
    origin = (3.75 + (25.0 - w) / 2.0, 4.25)
    return PlanSpec(key=f"D:{number}:{variant}:{scale}:{kw.get('color_markups', False)}:{kw.get('vector_extras', False)}",
                    kind="large", paper_w=36.0, paper_h=24.0, scale=scale, sheet_number=number, sheet_name=name,
                    bays_x=tuple(bays_x), bays_y=tuple(bays_y), origin=origin, variant=variant,
                    sheet_index=index, sheet_total=total, style=STYLE_LARGE, **kw)


def arch_e1(number: str, name: str, variant: int, bays_x=(30,) * 8, bays_y=(30,) * 5, scale=F(1, 8),
            index: int = 1, total: int = 1) -> PlanSpec:
    w = sum(bays_x) * float(scale)
    origin = (4.0 + (30.0 - w) / 2.0, 4.6)
    return PlanSpec(key=f"E1:{number}:{variant}:{scale}", kind="large", paper_w=42.0, paper_h=30.0, scale=scale,
                    sheet_number=number, sheet_name=name, bays_x=tuple(bays_x), bays_y=tuple(bays_y),
                    origin=origin, variant=variant, sheet_index=index, sheet_total=total, style=STYLE_LARGE)


def arch_e(number: str, name: str, variant: int) -> PlanSpec:
    return PlanSpec(key=f"E:{number}:{variant}", kind="large", paper_w=48.0, paper_h=36.0, scale=F(1, 8),
                    sheet_number=number, sheet_name=name, bays_x=(28,) * 10, bays_y=(32,) * 6,
                    origin=(4.4, 5.0), variant=variant, style=STYLE_LARGE)


SHEET_LETTER = letter()
SHEET_D = arch_d("P-101", "PLUMBING PLAN - LEVEL 1", 0)
SHEET_D_COLOR = arch_d("P-101", "PLUMBING PLAN - LEVEL 1", 0, color_markups=True)
SHEET_D_VECTOR = arch_d("P-101", "PLUMBING PLAN - LEVEL 1", 0, vector_extras=True)
SHEET_E = arch_e("P-100", "PLUMBING PLAN - OVERALL", 21)
SHEET_E400 = arch_e("M-100", "PIPING PLAN - OVERALL", 22)


def _set_pages() -> tuple[PageDef, ...]:
    """set-12-sheets.pdf: 12 different sheets, two paper sizes, one portrait page."""
    n = 12
    g4 = dict(codec="g4")
    def S(dpi=300, **kw):
        return Scan(dpi=dpi, bilevel=True, **kw)
    defs = [
        (arch_d("P-101", "PLUMBING PLAN - LEVEL 1", 1, index=1, total=n), S(), 0),
        (arch_d("P-102", "PLUMBING PLAN - LEVEL 2", 2, bays_x=(20,) * 9, bays_y=(24,) * 5, index=2, total=n),
         S(skew_deg=0.6, seed=102), 0),
        (arch_d("P-103", "PLUMBING PLAN - LEVEL 3", 3, bays_x=(30,) * 6, bays_y=(28,) * 4, index=3, total=n), S(), 0),
        (arch_d("P-104", "PLUMBING PLAN - ROOF", 4, bays_x=(20, 25, 30, 25, 30, 25, 20, 25), bays_y=(30, 24, 36, 30),
                scale=F(3, 32), index=4, total=n), S(speckle_per_mp=LIGHT_SPECKLE, seed=104), 0),
        (arch_e1("P-201", "PLUMBING PLAN - AREA A", 5, bays_x=(20,) * 8, bays_y=(28,) * 4, scale=F(3, 16),
                 index=5, total=n), S(), 0),
        (arch_e1("P-202", "PLUMBING PLAN - AREA B", 6, index=6, total=n), S(), 0),
        (arch_d("P-301", "SANITARY PLAN - LEVEL 1", 7, index=7, total=n), S(sideways=90), 0),
        (arch_d("P-302", "SANITARY PLAN - LEVEL 2", 8, bays_x=(20,) * 9, bays_y=(24,) * 5, index=8, total=n),
         S(sideways=90), 270),
        (arch_e1("M-101", "MECHANICAL PIPING - LEVEL 1", 9, bays_x=(24,) * 10, bays_y=(30,) * 5, index=9, total=n),
         S(skew_deg=-0.9, speckle_per_mp=LIGHT_SPECKLE, seed=109), 0),
        (arch_d("M-102", "MECHANICAL PIPING - SITE", 10, scale=F(1, 16), index=10, total=n), S(), 0),
        (arch_d("M-201", "CHILLED WATER PLAN", 11, bays_x=(28,) * 7, bays_y=(40,) * 3, index=11, total=n), S(), 0),
        (arch_d("FP-101", "FIRE PROTECTION PLAN", 12, index=12, total=n), S(skew_deg=1.2, seed=112), 0),
    ]
    return tuple(PageDef(plan=p, scan=s, rotate=r, label=p.sheet_number, **g4) for p, s, r in defs)


def _mixed_orientation() -> tuple[PageDef, ...]:
    s = lambda **kw: Scan(dpi=150, bilevel=True, **kw)
    rows = [
        ("P-001", "UPRIGHT - NO FLAG", s(), 0),
        ("P-002", "SIDEWAYS SCAN - NO FLAG", s(sideways=90), 0),
        ("P-003", "SIDEWAYS SCAN - FLAG 270", s(sideways=90), 270),
        ("P-004", "UPRIGHT - FLAG 180", s(), 180),
        ("P-005", "UPSIDE DOWN - FLAG 180", s(sideways=180), 180),
        ("P-006", "UPRIGHT - FLAG 90", s(), 90),
    ]
    return tuple(PageDef(plan=letter(num, name), scan=sc, rotate=rot, label=num) for num, name, sc, rot in rows)


def all_fixtures() -> list[FixtureDef]:
    q150 = Scan(dpi=150, bilevel=True)
    d300 = Scan(dpi=300, bilevel=True)
    fx: list[FixtureDef] = []
    add = fx.append

    # ---- small and fast -----------------------------------------------------
    add(FixtureDef("quick-letter.pdf", "pdf-scan", "Letter 11x8.5 in landscape, 1/4 in = 1 ft, 150 DPI, 1-bit CCITT G4, no skew.",
                   (PageDef(SHEET_LETTER, q150),), quick=True))
    add(FixtureDef("quick-letter-skew.pdf", "pdf-scan", "The quick-letter sheet skewed +1.0 degree with light speckle.",
                   (PageDef(SHEET_LETTER, replace(q150, skew_deg=1.0, speckle_per_mp=LIGHT_SPECKLE, seed=2)),), quick=True))

    # ---- the ARCH D sheet in every common encoding ----------------------------
    add(FixtureDef("plan-arch-d-g4.pdf", "pdf-scan", "ARCH D 36x24 in, 1/8 in = 1 ft, 300 DPI, CCITT G4, skew +0.8 degree, light speckle.",
                   (PageDef(SHEET_D, replace(d300, skew_deg=0.8, speckle_per_mp=LIGHT_SPECKLE, seed=3)),)))
    add(FixtureDef("plan-arch-d-jpeg.pdf", "pdf-scan", "The ARCH D sheet as 8-bit greyscale JPEG (quality 75) at 200 DPI, skew -1.3 degree, slight blur.",
                   (PageDef(SHEET_D, Scan(dpi=200, skew_deg=-1.3, blur=0.7, paper_noise=2.0, paper_tone=244, ink_tone=30, seed=4),
                            codec="jpeg", jpeg_quality=75),)))
    add(FixtureDef("plan-half-size.pdf", "pdf-scan", "The ARCH D sheet printed half-size on an 18x12 in page: title block says 1/8 in = 1 ft, TRUE scale is 1/16 in = 1 ft. 300 DPI G4.",
                   (PageDef(SHEET_D, replace(d300, reduction=F(1, 2))),)))
    add(FixtureDef("plan-sideways.pdf", "pdf-scan", "The ARCH D sheet scanned sideways (content rotated 90 degrees clockwise); page is 24x36 in portrait, no /Rotate. 300 DPI G4.",
                   (PageDef(SHEET_D, replace(d300, sideways=90)),)))
    add(FixtureDef("plan-rotate-flag.pdf", "pdf-scan", "The ARCH D image stored upright; the page dictionary carries /Rotate 90, so a correct viewer shows it turned 90 degrees clockwise. 300 DPI G4.",
                   (PageDef(SHEET_D, d300, rotate=90),)))
    add(FixtureDef("set-12-sheets.pdf", "pdf-scan", "12 different sheets with /PageLabels = sheet numbers, ARCH D and ARCH E1 pages, one portrait page, one page turned upright by /Rotate 270. 300 DPI G4.",
                   _set_pages()))
    add(FixtureDef("plan-arch-e-g4.pdf", "pdf-scan", "ARCH E 48x36 in at 300 DPI (14400 x 10800 px), CCITT G4. Stress size.",
                   (PageDef(SHEET_E, d300),)))
    add(FixtureDef("plan-arch-e-400dpi-jpeg.pdf", "pdf-scan", "ARCH E 48x36 in at 400 DPI (19200 x 14400 px, 276 megapixels), greyscale JPEG. Extreme on purpose.",
                   (PageDef(SHEET_E400, Scan(dpi=400, blur=0.6, paper_noise=2.0, paper_tone=244, ink_tone=30, seed=5),
                            codec="jpeg", jpeg_quality=75),)))
    add(FixtureDef("plan-jbig2.pdf", "pdf-scan", "The ARCH D sheet at 300 DPI in JBIG2 (lossless generic region, no globals), skew +0.5 degree.",
                   (PageDef(SHEET_D, replace(d300, skew_deg=0.5), codec="jbig2"),)))
    add(FixtureDef("plan-jpx.pdf", "pdf-scan", "The ARCH D sheet at 200 DPI, 8-bit greyscale JPEG 2000 (JPXDecode, lossy 25:1), skew -0.6 degree.",
                   (PageDef(SHEET_D, Scan(dpi=200, skew_deg=-0.6, blur=0.5, paper_noise=1.5, paper_tone=246, ink_tone=26, seed=6),
                            codec="jpx"),)))
    add(FixtureDef("plan-flate-rgb.pdf", "pdf-scan", "The ARCH D sheet at 150 DPI in colour with red and blue markups, Flate-compressed RGB.",
                   (PageDef(SHEET_D_COLOR, Scan(dpi=150), codec="flate", rgb=True),)))
    add(FixtureDef("vector-cad.pdf", "pdf-vector", "True vector PDF (reportlab): the ARCH D plan as paths plus a dense ceiling grid and hatching; Helvetica (not embedded) and an embedded TrueType font.",
                   (PageDef(SHEET_D_VECTOR, None),), options={"verifyDpi": 300}))

    # ---- image files --------------------------------------------------------------
    add(FixtureDef("plan.png", "image", "The ARCH D sheet, 1-bit PNG, 300 DPI in pHYs.",
                   (PageDef(SHEET_D, d300),), options={"format": "png", "dpi_metadata": 300}))
    add(FixtureDef("plan.jpg", "image", "The ARCH D sheet, greyscale JPEG (quality 80), JFIF density 200 DPI, skew -0.7 degree.",
                   (PageDef(SHEET_D, Scan(dpi=200, skew_deg=-0.7, blur=0.6, paper_noise=2.0, paper_tone=244, ink_tone=30, seed=7),
                            jpeg_quality=80),), options={"format": "jpeg", "dpi_metadata": 200}))
    add(FixtureDef("plan-g4.tif", "image", "The ARCH D sheet, single-page TIFF, CCITT G4, 300 DPI resolution tags, skew +1.2 degree, light speckle.",
                   (PageDef(SHEET_D, replace(d300, skew_deg=1.2, speckle_per_mp=LIGHT_SPECKLE, seed=8)),),
                   options={"format": "tiff-g4", "dpi_metadata": 300}))
    add(FixtureDef("set-3-pages.tif", "image", "Multi-page TIFF, CCITT G4, 200 DPI: an upright sheet, a skewed sheet and a sideways (portrait) sheet.",
                   (PageDef(arch_d("P-101", "PLUMBING PLAN - LEVEL 1", 1, index=1, total=3), Scan(dpi=200, bilevel=True)),
                    PageDef(arch_d("P-102", "PLUMBING PLAN - LEVEL 2", 2, bays_x=(20,) * 9, bays_y=(24,) * 5, index=2, total=3),
                            Scan(dpi=200, bilevel=True, skew_deg=-0.8, seed=9)),
                    PageDef(arch_d("P-103", "PLUMBING PLAN - LEVEL 3", 3, bays_x=(30,) * 6, bays_y=(28,) * 4, index=3, total=3),
                            Scan(dpi=200, bilevel=True, sideways=270))),
                   options={"format": "tiff-g4", "dpi_metadata": 200}))
    add(FixtureDef("plan-no-dpi.png", "image", "The quick-letter sheet as an 8-bit greyscale PNG with NO resolution metadata.",
                   (PageDef(SHEET_LETTER, Scan(dpi=150, paper_tone=250, ink_tone=20)),), quick=True,
                   options={"format": "png", "dpi_metadata": None}))
    add(FixtureDef("quick-letter.png", "image", "The quick-letter sheet, 1-bit PNG, 150 DPI in pHYs.",
                   (PageDef(SHEET_LETTER, q150),), quick=True, options={"format": "png", "dpi_metadata": 150}))
    add(FixtureDef("quick-letter.jpg", "image", "The quick-letter sheet, greyscale JPEG (quality 80), JFIF density 150 DPI, skew +0.9 degree.",
                   (PageDef(SHEET_LETTER, Scan(dpi=150, skew_deg=0.9, blur=0.5, paper_noise=2.0, paper_tone=244, ink_tone=30, seed=10),
                            jpeg_quality=80),), quick=True, options={"format": "jpeg", "dpi_metadata": 150}))
    add(FixtureDef("quick-letter-g4.tif", "image", "The quick-letter sheet, single-page G4 TIFF, 150 DPI resolution tags.",
                   (PageDef(SHEET_LETTER, q150),), quick=True, options={"format": "tiff-g4", "dpi_metadata": 150}))

    # ---- edge cases -----------------------------------------------------------------
    add(FixtureDef("mixed-orientation.pdf", "pdf-scan", "Six letter-size pages covering every combination of sideways scans and /Rotate 0/90/180/270.",
                   _mixed_orientation(), quick=True))
    add(FixtureDef("blank-page.pdf", "pdf-scan", "Page 1 has no content stream at all, page 2 is an all-white scan, page 3 is the quick-letter sheet.",
                   (PageDef(None, None, blank="empty", label="BLANK-1"), PageDef(None, None, blank="white", label="BLANK-2"),
                    PageDef(SHEET_LETTER, q150, label="P-001")), quick=True))
    enc_page = (PageDef(SHEET_LETTER, q150),)
    add(FixtureDef("encrypted-owner.pdf", "pdf-encrypted", "quick-letter encrypted with an OWNER password only (AES-128, R4): opens without prompting.",
                   enc_page, quick=True, options={"bits": 128, "aes": True, "user": "", "owner": "owner-secret"}))
    add(FixtureDef("encrypted-user.pdf", "pdf-encrypted", "quick-letter encrypted with USER password 'test' (AES-128, R4): cannot be read without it.",
                   enc_page, quick=True, options={"bits": 128, "aes": True, "user": "test", "owner": "owner-secret"}))
    add(FixtureDef("encrypted-owner-rc4.pdf", "pdf-encrypted", "As encrypted-owner.pdf but legacy RC4-128 (R3).",
                   enc_page, quick=True, options={"bits": 128, "aes": False, "user": "", "owner": "owner-secret"}))
    add(FixtureDef("encrypted-owner-aes256.pdf", "pdf-encrypted", "As encrypted-owner.pdf but AES-256 (R6). NOT byte-reproducible: qpdf draws a random key and salts.",
                   enc_page, quick=True, options={"bits": 256, "aes": True, "user": "", "owner": "owner-secret"}))
    add(FixtureDef("encrypted-user-aes256.pdf", "pdf-encrypted", "As encrypted-user.pdf (user password 'test') but AES-256 (R6). NOT byte-reproducible.",
                   enc_page, quick=True, options={"bits": 256, "aes": True, "user": "test", "owner": "owner-secret"}))
    add(FixtureDef("truncated.pdf", "broken", "quick-letter.pdf cut off mid-file (inside the image stream; no xref, no %%EOF).",
                   enc_page, quick=True, options={"what": "truncated", "keep_fraction": 0.55}))
    add(FixtureDef("not-a-pdf.pdf", "broken", "A plain text file with a .pdf extension.", (), quick=True, options={"what": "text"}))
    return fx
