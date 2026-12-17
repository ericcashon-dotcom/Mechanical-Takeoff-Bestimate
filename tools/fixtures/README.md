# Test fixtures: synthetic scanned drawings with exact ground truth

Every accuracy test of Pipe Takeoff measures something on a drawing and
compares it with a number that is known to be right. This folder makes those
drawings and those numbers.

`generate.py` draws mechanical/plumbing floor plans from a model in real-world
feet, pushes them through a simulated print-and-scan (half-size print, skew,
sideways scan, speckle, blur, 1-bit threshold), stores them in the file formats
an estimator actually receives, and writes next to each file a `truth.json`
that says where every marked point is and how long every dimension and pipe run
really is. `verify.py` then re-opens every file with renderers the generator
never used and checks the truth against the pixels.

**A fixture is trusted only after `verify.py` has passed it.** A wrong truth
file is worse than no test: it sends someone off to "fix" correct code.

Nothing here ships with the product and nothing here is run by the user.

## Quick start

```sh
# once
python3.13 -m venv tools/fixtures/.venv
tools/fixtures/.venv/bin/pip install -r tools/fixtures/requirements.txt
apt-get install -y jbig2 poppler-utils qpdf libtiff-tools imagemagick   # see "External tools"

# every time
tools/fixtures/.venv/bin/python tools/fixtures/generate.py              # all 31 fixtures, about 55 s
tools/fixtures/.venv/bin/python tools/fixtures/verify.py --require-all  # about 45 s; exit code 0 = all passed
```

Other useful forms:

| Command | What it does |
|---|---|
| `generate.py --quick` | Only the small fixtures (15 files, about 1 s). |
| `generate.py --only NAME` | Only that fixture; repeat the option for several. |
| `generate.py --list` | List every fixture with its description. |
| `generate.py --selftest` | Only the library-convention self-test (it also runs before every generation). |
| `generate.py --out DIR` | Write somewhere other than `fixtures/generated/`. |
| `verify.py --quick` / `--only NAME` | Verify a subset (about 2.5 s for `--quick`). |
| `verify.py -v` | Also print the per-page measurements. |
| `verify.py --require-all` | Also fail when a fixture in the manifest has not been generated. Use this in CI. |
| `verify.py --mutation-test` | Corrupt a truth file in memory in 16 ways, and the pixels in one, and demand that each is rejected. Run it after changing `verify.py`. |
| `verify.py --no-poppler` | MuPDF only; needs no external tools (about 15 s). |
| `verify.py --splash` | Also measure poppler's Splash renderer (`pdftoppm`). Informational, see "Renderers disagree". |
| `verify.py --json FILE` | Also write every result as JSON. |
| `check_pdfjs.py --pdfjs DIR` | Optional: measure every PDF fixture as pdf.js draws it (about 25 s). See "Checking under pdf.js". |

`generate.py` refuses to run if the installed packages are not exactly the ones
in `requirements.txt` (`--allow-unpinned` overrides it, at the price of
different bytes).

## What is written

Everything goes to `fixtures/generated/`, which is git-ignored: the files are
rebuilt, not committed.

| File | Content |
|---|---|
| `NAME` | The fixture (`plan-arch-d-g4.pdf`, `plan.png`, ...). |
| `NAME.truth.json` | Its ground truth. Schema `pipe-takeoff.fixture-truth/1`. |
| `manifest.json` | Every fixture in the catalogue with its properties, whether it is present, size and sha256. Always lists all fixtures, also after `--quick` or `--only`. Schema `pipe-takeoff.fixture-manifest/1`. |
| `generation-log.json` | Seconds per fixture for the last run. The only file with machine-dependent content. |

## The fixtures

All "scan" PDFs hold exactly one image per page that covers the page; the
MediaBox is image pixels x 72 / DPI, so one image pixel is exactly 1/DPI inch.

| Name | What it is | Use it for |
|---|---|---|
| `quick-letter.pdf` | 11 x 8.5 in, `1/4" = 1'-0"`, 28 x 14 ft building, 150 DPI, 1-bit CCITT G4, no skew | The bulk of automated tests: small and fast. |
| `quick-letter-skew.pdf` | The same, skewed +1.0 degree, light speckle | Skew must not change lengths. |
| `plan-arch-d-g4.pdf` | ARCH D 36 x 24 in, `1/8" = 1'-0"`, 200 x 120 ft building, 300 DPI G4, skew +0.8 degree, light speckle | The typical real sheet. |
| `plan-arch-d-jpeg.pdf` | The same sheet, 8-bit grey JPEG quality 75, 200 DPI, skew -1.3 degree, slight blur | Lossy grey scans. |
| `plan-half-size.pdf` | The ARCH D sheet printed half-size on 18 x 12 in. The title block still says `1/8" = 1'-0"`; the true scale is `1/16" = 1'-0"` | The stated scale is a lie; only calibrating on a dimension gives right lengths. |
| `plan-sideways.pdf` | The ARCH D sheet scanned sideways: content turned 90 degrees clockwise, page 24 x 36 in portrait, no `/Rotate` | Rotating the view must keep geometry registered. |
| `plan-rotate-flag.pdf` | The image stored upright, page dictionary has `/Rotate 90`: a correct viewer shows it exactly like `plan-sideways.pdf` | `/Rotate` handling. Same truth fractions as `plan-sideways.pdf`. |
| `set-12-sheets.pdf` | 12 different sheets, `/PageLabels` = sheet numbers (`P-101` ... `FP-101`), ARCH D and ARCH E1 (42 x 30 in), four different scales, three skewed pages, page 7 portrait (sideways scan), page 8 a sideways scan turned upright by `/Rotate 270`, G4 | Multi-page import, page labels, mixed sizes. |
| `plan-arch-e-g4.pdf` | ARCH E 48 x 36 in, 300 DPI = 14400 x 10800 px, G4, 280 x 192 ft building | Stress size. |
| `plan-arch-e-400dpi-jpeg.pdf` | ARCH E at 400 DPI = 19200 x 14400 px (276 megapixels), grey JPEG | Extreme on purpose: memory and tiling. Beware: drawn onto ONE canvas at full resolution, Chromium leaves the canvas blank and reports no error (measured, see "Checking under pdf.js"). |
| `plan-jbig2.pdf` | ARCH D, 300 DPI, JBIG2 (lossless generic region, no globals), skew +0.5 degree | JBIG2 decoding. |
| `plan-jpx.pdf` | ARCH D, 200 DPI, grey JPEG 2000 (lossy 25:1), skew -0.6 degree, PDF 1.5 | JPX decoding. |
| `plan-flate-rgb.pdf` | ARCH D, 150 DPI, RGB with red and blue markups, Flate | Colour scans. |
| `vector-cad.pdf` | A true vector PDF (reportlab): the ARCH D plan as paths plus a 1 ft ceiling grid, diffusers and wall hatch (90,870 line-to operators); Helvetica not embedded, Bitstream Vera embedded as TrueType | Vector rendering load, fonts, text. |
| `plan.png` | ARCH D, 1-bit PNG, 300 DPI in `pHYs` | Image import with resolution. |
| `plan.jpg` | ARCH D, grey JPEG quality 80, JFIF density 200 DPI, skew -0.7 degree | |
| `plan-g4.tif` | ARCH D, single-page TIFF, G4, 300 DPI tags, skew +1.2 degree, light speckle | |
| `set-3-pages.tif` | Multi-page G4 TIFF at 200 DPI: upright, skewed -0.8 degree, sideways (portrait) | Multi-page TIFF. |
| `plan-no-dpi.png` | The letter sheet as 8-bit grey PNG with no resolution metadata | Import when the file states no resolution. |
| `quick-letter.png`, `.jpg`, `-g4.tif` | Small image fixtures (extras) | Fast image tests. |
| `mixed-orientation.pdf` | Six letter pages mixing sideways and upside-down scans with `/Rotate` 0, 90, 180 and 270: some pages end up sideways or upside down, some are turned upright again by `/Rotate` | Orientation matrix. |
| `blank-page.pdf` | Page 1 has no content stream at all, page 2 is an all-white scan, page 3 is the letter sheet | Blank pages must not break import. |
| `encrypted-owner.pdf` | Owner password only (AES-128): opens without prompting | Expected to import normally. |
| `encrypted-user.pdf` | User password `test` (AES-128): unreadable without it | Expected to be reported as password-protected. |
| `encrypted-owner-rc4.pdf`, `encrypted-owner-aes256.pdf`, `encrypted-user-aes256.pdf` | The same with RC4-128 and AES-256 (extras). The AES-256 pair is not byte-reproducible | Other encryption revisions. |
| `truncated.pdf` | The first 55 % of `quick-letter.pdf`: cut inside the image stream, no xref, no `%%EOF` | Expected to be reported as damaged. Beware: MuPDF "repairs" it into one blank page without raising an error; pdf.js 6.5.438 refuses it (`InvalidPDFException`). |
| `not-a-pdf.pdf` | A text file renamed to `.pdf` | Expected to be reported as not a PDF. |

## Coordinate conventions

Read this before using a single number from a truth file.

* **Origin top-left, x to the right, y DOWN**, everywhere: on the displayed
  page, in the stored image and in model feet.
* **Displayed page** = the page as a correct viewer shows it, after applying
  `/Rotate`. `displayedSizePt` is its size in PDF points (1/72 in).
* **`xFrac`, `yFrac`** = position as a fraction of the displayed page width and
  height (for image files: of the image width and height). This is the
  renderer-independent form: multiply by whatever size you rendered the page at.
* **`xPt`, `yPt`** = PDF points on the displayed page, top-left origin, y down.
  Not PDF user space (which is bottom-left, y up, before `/Rotate`).
* **`xPx`, `yPx`** = pixel coordinates in the STORED image, before any
  `/Rotate`. They are **continuous**: pixel (column i, row j) covers
  [i, i+1) x [j, j+1), so the centre of the top-left pixel is (0.5, 0.5). A
  truth point at `xPx = 330.0` lies on the boundary between pixel columns 329
  and 330. Getting this half pixel wrong is the classic bug; `verify.py` has a
  dedicated check for it.
* **Affines** are six numbers `[a, b, c, d, e, f]` meaning
  `x' = a*x + b*y + c`, `y' = d*x + e*y + f`.
* **Feet**: origin at grid corner A/1, x east (right on the upright sheet), y
  south (down).
* **Angles**: degrees, positive = clockwise as seen on screen.
* **`trueFeetPerInch`** = real feet per inch of the page as scanned
  = `statedFeetPerInch / printReduction`.

In the product's terms (ARCHITECTURE section 4): for a PDF page, sheet pixels
are `xFrac * level0Width, yFrac * level0Height`; for an image file they are
`xPx, yPx` directly.

## Truth file reference

Top level:

| Field | Meaning |
|---|---|
| `schema`, `generatorVersion` | `pipe-takeoff.fixture-truth/1`, version of the generator that wrote it. |
| `name`, `kind`, `description` | File name; `pdf-scan`, `pdf-vector`, `pdf-encrypted`, `image` or `broken`. |
| `file.bytes`, `file.sha256`, `file.reproducible` | Size and checksum of the fixture. `sha256` is `null` for the two AES-256 files, which differ on every run. |
| `conventions` | The conventions above, repeated in every file. |
| `pdfVersion` | PDF header version (scan PDFs). |
| `encryption` | Encrypted PDFs only: `algorithm`, `userPassword`, `ownerPassword`, `opensWithoutPassword`. |
| `broken` | Broken files only: what is wrong with it. `pageCount` is `null` and `pages` is empty. |
| `pageCount`, `pages` | One entry per page. |

Per page:

| Field | Meaning |
|---|---|
| `index` | 0-based page index. |
| `pageLabel` | PDF page label, or `null`. |
| `blank` | `null` for a normal sheet, `"empty"` (no content stream) or `"white"` (all-white scan). Blank pages have no points. |
| `mediaBoxPt`, `rotate`, `displayedSizePt` | MediaBox size, `/Rotate`, and the size a viewer displays. PDFs only. |
| `image` | The page image. PDFs: `widthPx`, `heightPx`, `filter` (`CCITTFaxDecode`, `DCTDecode`, `JBIG2Decode`, `JPXDecode`, `FlateDecode`), `colorSpace`, `bitsPerComponent`, `dpi`, `streamBytes`, `jpegQuality`. Image files: `widthPx`, `heightPx`, `format`, `compression`, `bitsPerComponent`, `colorSpace`, `dpi` (what it was scanned at), `dpiMetadata` (what the file says; `null` if nothing), and format details (`pHYsPixelsPerMetre`, `photometric`, `strips`, `jpegQuality`). |
| `vector` | `vector-cad.pdf` only: segment and text counts and the fonts. `image` is `null`. |
| `sheetNumber`, `sheetName`, `paperSizeIn`, `buildingFeet` | What the title block says; the full-size upright sheet in inches; the building in feet. |
| `statedScaleText`, `statedFeetPerInch` | The scale printed in the title block, e.g. `1/8" = 1'-0"` = 8 ft per inch. |
| `printReduction`, `trueFeetPerInch` | 0.5 for a half-size print; the scale that is actually true on this page. |
| `trueFeetPerPt`, `trueFeetPerPx` | The same, per PDF point and per stored image pixel. |
| `scanDpi` | Resolution of the stored image. |
| `contentRotationDegClockwise` | How the sheet appears turned on the displayed page: 0 = upright. Sideways scan and `/Rotate` combined. |
| `skewDegClockwise` | The small skew angle of the scan. |
| `scan` | The simulated scan settings (`dpi`, `printReduction`, `skewDegClockwise`, `sidewaysDegClockwise`, `specklePerMegapixel`, `blurRadiusPx`, `paperNoiseSigma`, `paperTone`, `inkTone`, `bilevel`, `seed`). Descriptive: only the geometry is verified from the pixels. |
| `feetToImagePx`, `feetToDisplayedPt` | Affines from model feet to stored pixels and to displayed points. Always a rotation plus uniform scale. |
| `markClearRadiusPx`, `markClearRadiusPt` | Radius of the white disc around every truth mark. |
| `verifyDpi` | `vector-cad.pdf` only: the resolution `verify.py` renders it at. |
| `generatorSelfCheck` | The largest mark error the generator itself measured before encoding. Information only. |
| `points` | Every truth point: `name`, `kind` (`tick` or `cross`), `xFt`, `yFt`, `xFrac`, `yFrac`, `xPt`, `yPt` (PDFs), `xPx`, `yPx` (not for the vector PDF). |
| `distances` | Every named distance: `name`, `role`, `a`, `b` (point names), `feet`, `label` (the text drawn on the sheet, or `null`). Roles: `overall-width`, `overall-depth`, `bay`, `room`, `short` (about 6 ft), `check` (a diagonal between two truth points with nothing drawn; good for testing lengths that are not axis-aligned). |
| `runs` | Every pipe run: `name`, `description`, `label`, `points` (ordered names), `totalFeet`, `segmentFeet`. |
| `notes` | Exactly the note lines drawn on the sheet. |

Point names: `TOP1.i` and `TOP2.i` are the ticks of the bay and overall
dimension strings above the plan, `LEFT1.i` and `LEFT2.i` those on the left,
`ROOM.i`, `CORR.i`, `INT.i` the interior dimension strings, `Rk.i` vertex i of
`RUN-k`.

The large sheets have six runs: straight (1 segment), 90-degree turns,
45-degree turns, a long run with many segments (16 to 36), 22.5-degree turns,
and short segments. The letter sheet has the first four (its long run has 19
segments).

## Using a fixture in a test

1. Read `NAME.truth.json`. Pick the page.
2. Turn truth points into the coordinates your code uses:
   `x = xFrac * renderedWidth`, `y = yFrac * renderedHeight`.
3. Calibrate: choose a labelled distance (`role` `overall-width` is the longest),
   click its two points `a` and `b`, type its `label`.
4. Measure: for every other distance, and for every run (click its points in
   order), compare the length the product reports with `feet` / `totalFeet`.

Things to know when choosing a tolerance:

* The truth numbers themselves are exact: every distance recomputed from the
  published coordinates matches its feet to better than 0.00001 %.
* **Renderers disagree about where an image pixel is drawn, by up to 1 px.**
  MuPDF and poppler's cairo backend draw these pages pixel-for-pixel as stored.
  Poppler's Splash backend (`pdftoppm`) draws a W-pixel image across W + 1
  device pixels, so marks drift up to 1 px towards the far corner. pdf.js
  6.5.438 in Chromium 158, drawing a whole page onto one canvas at scale
  DPI / 72, puts every mark where MuPDF and cairo put it (`check_pdfjs.py`,
  same error figures to three decimals on the 1-bit pages). That says nothing
  yet about the app's own tile pipeline, which draws regions at other scales:
  measure that with these fixtures before anybody trusts a tolerance tighter
  than about 1 px of native resolution. The fixture is not the thing that is
  wrong when a renderer disagrees.
* In 1-bit fixtures the threshold moves the visible centre of a thin mark by up
  to about half a pixel per axis (largest measured: 0.79 px in
  `set-3-pages.tif`, 200 DPI). Grey and colour fixtures are within 0.1 px.
* Speckle is never placed inside a mark's white disc, so marks stay measurable.
  Real scans are not that polite.
* `plan-half-size.pdf`: a test that types the title-block scale must get
  lengths that are half the truth; a test that calibrates on a dimension must
  get them right.

To find a mark in a screenshot or render (registration tests): every mark sits
in a white disc of radius `markClearRadius...` and is point-symmetric about the
truth point. Take the ink-weighted centroid inside a disc of radius
(clear radius - 2.5 px) around your estimate, move the estimate there, repeat
until it stops moving. `find_mark_centre` in `verify.py` is short and can be
ported as it stands.

## How the drawing is made

* `fixturegen/plan.py` builds a display list in paper inches from a model in
  feet: exterior walls on the outer grid lines, a corridor, rooms with doors
  and labels, a column grid with bubbles, dimension strings, pipe runs, notes
  and a title block. Lengths that matter are `Fraction`s, so `25'-0"` is 25.
* Every truth point gets a mark: a white disc, then strokes that are
  point-symmetric about the point and clipped to the disc. A **tick** is the
  dimension line, the grid or wall line it crosses, and a 45-degree slash. A
  **cross** is a small plus sign at a run vertex. Marks are stamped last, so
  nothing is drawn over them, and no two discs may touch.
* `fixturegen/raster.py` rasterises ordinary linework with Pillow at 4x
  supersampling. Marks are stamped separately with exact area coverage for the
  horizontal and vertical strokes, because the mark is what tests measure.
  Line weights at 300 DPI: thin 3 px, pipe runs 5 px, walls 7 px, exterior
  walls 11 px.
* `fixturegen/scan.py` applies, in this order, each optional: print reduction
  (box average by an integer factor), skew (rotation about the centre, canvas
  expanded, white fill, bilinear), sideways quarter turns (exact pixel
  permutation), paper and ink tone, speckle, blur, paper noise, threshold to
  1 bit. It returns the exact affine it applied; truth coordinates are the
  model coordinates pushed through that affine. Nothing is located by looking
  at pixels.
* `fixturegen/pdfw.py` and `tiffw.py` are small hand-written PDF and TIFF
  writers, so the containers hold no dates, no random IDs and exactly one
  image per page. `vector.py` uses reportlab for the vector PDF.
  `build.py` encrypts with qpdf (through pikepdf).

Before writing any file, `build.py` asserts that the feet-to-pixel transform is
a pure rotation plus uniform scale at the true scale, that every distance
recomputed from the coordinates it is about to publish equals the model
distance to 1 part in 10^9, and that every mark, measured in the pixels about
to be encoded, is within 1.0 px of its truth coordinate.

## What verify.py checks

It imports nothing from `fixturegen`. Decoders: MuPDF (through PyMuPDF),
poppler (`pdftocairo`, `pdfimages`, `pdfinfo`, `pdftotext`), qpdf, libtiff's
`tiffinfo`, ImageMagick, and its own PNG, JPEG and TIFF header parsers.

| Check | Limit |
|---|---|
| Every truth point: the mark's centre, measured in the MuPDF render of the displayed page at native DPI, in the raw embedded image, and in the poppler (cairo) render | `TOL_MARK_PX` = **1.5 px** |
| Mean error of all marks on a page (a half-pixel convention slip moves every mark the same way) | `TOL_BIAS_PX` = 0.40 px |
| Best-fit scale and rotation from truth to measured marks, expressed as movement of the outermost mark | `TOL_FIT_PX` = 0.50 px |
| Every drawn pipe-run segment and dimension line lies on the straight line between its two truth points. The lines are drawn by a different rasteriser than the marks, so this catches the two disagreeing | `TOL_LINE_PX` = 1.0 px |
| Every distance and run segment recomputed from pt, px, fraction and feet coordinates and the true scale | `TOL_DISTANCE_REL` = **0.02 %** |
| Every dimension label, parsed as feet and inches, equals its feet; run totals equal the sum of their segments | exact |
| Distances between MEASURED mark centres against the labels | 3 px |
| Page count, displayed size, MediaBox, `/Rotate`, page labels, filter, colour space, bit depth, pixel size, effective resolution | exact (`TOL_PAGE_PT` = 0.01 pt) |
| The affines map each point's feet to its coordinates (names not swapped) and are rotation plus uniform scale at the true scale | 1e-4 px |
| An independent table (`SPEC` in `verify.py`) of what each fixture is supposed to be: sheet size, DPI, filter, stated and true scale, skew, turn, `/Rotate` | exact |
| The required content: overall, bay, room and short (about 6 ft) dimensions, a dimension over 100 ft on full-size sheets, at least four runs including a straight one and a long one | |
| `vector-cad.pdf`: fonts embedded or not as stated, tens of thousands of segments, and every text the truth says is on the sheet can be extracted (MuPDF and `pdftotext`) | |
| Image files: PNG `pHYs`, JFIF density, TIFF tags, read by own parsers | exact |
| Encrypted files open or refuse as stated; broken files are not opened cleanly by anybody | |
| File size and sha256 equal the truth file and the manifest | exact |

The two bold limits come from the task that defined these fixtures. The others
were added on top; each is tighter than what it guards and each has a case in
`--mutation-test` that proves it fires.

**If a check fails, fix the generator. Never relax a limit to make it pass.**
If the check itself measured the wrong thing, fix what it measures and leave
the limit alone.

## Checking under pdf.js (optional)

`verify.py` proves the truth against MuPDF and poppler. The app is planned to
draw PDFs with pdf.js, so `check_pdfjs.py` asks the remaining question: do the
truth points land on their marks when pdf.js draws the page?

```sh
tools/fixtures/.venv/bin/python tools/fixtures/check_pdfjs.py --pdfjs path/to/node_modules/pdfjs-dist
```

Without `--pdfjs` it uses `node_modules/pdfjs-dist` at the top of the
repository, so that it tests the copy of pdf.js the app ships. It needs Node
and Playwright (with its Chromium) as well; none of that is needed by
`generate.py` or `verify.py`, which is why this is a separate program.
`check_pdfjs_render.cjs` is its helper: it serves pdf.js and the fixtures to a
headless Chromium page from a server on 127.0.0.1 that lives only for the run,
draws each page onto one canvas at scale DPI / 72 and hands back the pixels
around each truth point. Nothing is fetched from the network.

It checks, with `verify.py`'s mark finder and `verify.py`'s limits: page count,
page size and `/Rotate` as pdf.js reports them; that the canvas was really
drawn; every mark within 1.5 px and the mean error within 0.4 px; blank pages
blank; a user-password file opens with the password and refuses without. The
two deliberately broken files are reported, not judged. Exit code 0 = passed,
1 = a check failed, 2 = could not run.

Pages above `--max-canvas-mp` (default 200 megapixels) are drawn at half
resolution and marked as such. That is deliberate: with `--max-canvas-mp 1000`
the 19200 x 14400 page is drawn at full size, `page.render()` resolves without
any error, and the canvas reads back transparent black with no mark on it. The
check reports that as a failure.

Result on the machine this was written on (pdf.js 6.5.438, Chromium
158.0.8127.88, headless, no GPU): 2,610 truth points on 39 pages, worst mark
error 0.486 px, with and without pdf.js's WebAssembly decoders for JBIG2 and
JPEG 2000.

## Determinism

Same code, same pinned wheels, same Python build: same bytes. No timestamps,
no random IDs; every random choice is seeded (`numpy`'s PCG64 for scan noise,
Python's `random.Random` for the variations between sheets); the fonts are the
Bitstream Vera files inside the reportlab wheel.

* The two AES-256 PDFs differ on every run (qpdf draws a random key); their
  truth says `"reproducible": false`. Everything else is byte-identical.
* The 128-bit encrypted files are reproducible only because qpdf's
  `static_id` and `static_aes_iv` test options are set. Never do that to a
  real document.
* Bytes depend on the libraries inside the wheels (FreeType draws the text;
  libtiff, libjpeg-turbo, OpenJPEG and zlib write the streams) and on the
  `jbig2` program. `manifest.json` records their versions. After changing a
  pin, expect different bytes; the truth stays right as long as `verify.py`
  passes.
* Not checked: another operating system or CPU architecture.

## External tools

| Tool (Ubuntu package) | Needed by | If missing |
|---|---|---|
| `jbig2` (`jbig2`) | `generate.py`, for `plan-jbig2.pdf` | That fixture is skipped and listed as absent. |
| `pdftocairo`, `pdfimages`, `pdfinfo`, `pdftotext` (`poppler-utils`) | `verify.py`, second renderer | `verify.py` stops; `--no-poppler` runs with MuPDF alone. |
| `qpdf` (`qpdf`) | `verify.py`, encrypted and truncated files | Those extra checks are skipped. |
| `tiffinfo` (`libtiff-tools`) | `verify.py`, TIFF files | Skipped. |
| `convert` (`imagemagick`) | `verify.py`, second decoder for image files | Skipped. |
| `node`, Playwright with Chromium, an installed `pdfjs-dist` | `check_pdfjs.py` only | It stops with exit code 2. Nothing else needs them. |

PyMuPDF is AGPL or commercial. It is used by `verify.py` only, as a
development-time checker. Do not import it from product code and do not ship
it.

## Changing things

* A new fixture: add a `FixtureDef` to `fixturegen/catalog.py`. If its name
  should promise something (size, encoding, scale), add a row to `SPEC` in
  `verify.py` too: that table is deliberately written by hand and separately.
* A new sheet layout or mark: `fixturegen/plan.py`. `finish()` refuses marks
  that touch each other or leave the sheet.
* Any change to drawing, scanning or encoding: bump `GENERATOR_VERSION` in
  `fixturegen/__init__.py`, regenerate everything, run `verify.py
  --require-all` and `verify.py --mutation-test`.
* Never use `Image.transform(..., BICUBIC)` for the skew and never use
  `ImageChops.invert` on 1-bit images; `fixturegen/selftest.py` and the
  comments in `scan.py` and `codecs.py` say why.

## Known limits

* A single wrong truth point is certain to be caught by the mark check only
  above about 2.3 px in 1-bit fixtures (the 1.5 px limit plus up to 0.8 px of
  binarisation error) and 1.6 px in grey ones; below about 0.7 px it cannot
  be. The drawn-line check narrows that (1.0 px limit, measured noise up to
  0.43 px). Errors common to all points are caught much earlier: 0.4 px of
  shift, 0.5 px of scale or rotation.
* On the letter page a scale error below about 0.07 % is invisible to the
  pixel checks (0.5 px over 700 px); the arithmetic checks catch it anyway if
  the truth is internally inconsistent.
* Text in raster fixtures is not read back by machine (there is no OCR here).
  The vector fixture's text is.
* The simulated scan has no paper curl, no non-uniform stretch and no
  different horizontal and vertical resolution. Real scanners have all three;
  a sheet that passes here is geometrically perfect apart from skew.
* `check_pdfjs.py` measures pdf.js drawing a whole page onto one canvas in
  headless Chromium on Linux. It does not measure the app: not its tiles, not
  its zoom levels, not Electron, not a GPU.
* Nothing here has been run on Windows.
