# Spike report: the test-fixture generator (`tools/fixtures/`)

- Date: 2026-12-17.
- Where it ran: the Linux build container (Ubuntu 24.04.5 LTS, kernel 6.18.44, 4 CPUs, 15 GB RAM, no GPU, as root). **Nothing in this report was run on Windows.**
- Code: `tools/fixtures/` (kept in the product repository). Output: `fixtures/generated/` (git-ignored, rebuilt on demand).
- Scratch evidence: `tmp/fx/` (git-ignored; it does not survive the container, which is why the outputs that matter are pasted into this report).
- Nothing was committed. Nothing outside `tools/fixtures/`, `fixtures/generated/`, `docs/spikes/fixtures.md` and the git-ignored `tmp/` was written, except the system packages listed in section 13.

How to read the marks: **[VERIFIED]** means I ran it here during this spike and saw the result; the command and the key output are given next to the claim or in the pasted output it points to. **[UNVERIFIED]** means belief, reading or extrapolation. Command output in this report was pasted from saved files by a script (`tmp/fx/make_report.py`), not retyped. `PY` stands for `tools/fixtures/.venv/bin/python`, and commands are run from the repository root.

## 1. Verdict

The generator works, and the checker says the ground truth is right. I trust the truth files as far as the checks in section 7 reach, and no further; section 11 lists what they do not reach.

| | |
|---|---|
| Fixtures written | 31: the 25 the task names, plus 6 extras |
| Fixtures that pass `verify.py` | **31 of 31** (15,779 checks, 0 failed, 0 absent) |
| Truth points measured against pixels | 3,290, each in two or three independent decodes |
| Worst mark-centre error | 0.791 px, limit 1.5 px (`set-3-pages.tif`, 200 DPI 1-bit) |
| Worst mean error of a whole page | 0.058 px, my limit 0.40 px |
| Worst distance recomputed from truth points and true scale | 0.0000039 %, limit 0.02 % |
| Drawn lines measured against their truth end points | 2,713 of 2,780, worst offset 0.431 px, my limit 1.0 px |
| Same truth under pdf.js 6.5.438 (the renderer the app plans to use) | 2,610 points on 39 PDF pages, worst 0.486 px |
| Mutation test of the checker | 16 corrupted truth files and 1 corrupted image rejected, both controls accepted |
| Generate all 31 | min 52.0 s, median 53.9 s (8 runs) |
| Verify all 31 | min 43.9 s, median 44.0 s (3 runs) |
| Quick set (15 small fixtures) | generate 0.8 to 0.9 s, verify 2.1 to 2.3 s (3 runs each) |
| Byte-for-byte reproducible | 61 of 64 output files; the exceptions are the two AES-256 PDFs and the timing log |
| Total size of the fixtures | 16,977,269 bytes |
| Manifest | `/home/user/pipe-takeoff/fixtures/generated/manifest.json` |

What I can stand behind:

1. Every truth coordinate was computed from the model through the exact transform that was applied to the pixels; none was found by looking at pixels. Independent decoders (MuPDF, poppler's cairo backend, ImageMagick, and pdf.js) then find the marks where the truth says they are. **[VERIFIED]** sections 6 and 7.
2. The checker is not a rubber stamp: it rejects every deliberate corruption I tried, including a half-pixel convention slip, a 0.3 % scale error, a 0.15 degree rotation, two swapped points, and a drawing that moved 2 px relative to its marks. **[VERIFIED]** section 7.4.
3. The same code and the same pinned wheels give the same bytes. **[VERIFIED]** section 5.3.

What I cannot stand behind, bluntly:

1. **Windows.** Not run there. **[UNVERIFIED]**
2. **The app's own drawing path.** `check_pdfjs.py` shows that pdf.js draws these pages onto one canvas where the truth says; the app will draw tiles at several zoom levels inside Electron, and that has not been measured by anybody. **[UNVERIFIED]**
3. **Real scans.** These sheets are geometrically perfect apart from skew: no paper curl, no stretch that differs between the two axes, no curved feed. A product that passes here has not yet met a real sheet. **[UNVERIFIED]**
4. **The words on the raster sheets.** The dimension text in the scans is drawn from the same strings as the truth labels, but no program read it back (there is no OCR here). I looked at two sheets by eye. The vector PDF's text is read back by two programs, and a third check found every one of its 16 dimension labels at the middle of its own dimension (section 7.7).
5. **A single wrong point smaller than about 0.7 px** in a 1-bit fixture cannot be seen by the mark check, because the 1-bit threshold itself moves a thin mark by up to 0.79 px. See section 11 for the exact detection limits.

Five things found on the way that matter outside this spike (details in section 9):

1. In headless Chromium 158, pdf.js drawing the 19200 x 14400 px page onto one canvas **fails silently**: `page.render()` resolves, no error, no console message, and the canvas is transparent black. **[VERIFIED]**
2. Renderers do not agree where a scanned image's pixels go. MuPDF and poppler-cairo produce identical pixels on 35 of 36 scanned pages and pdf.js gives the same mark measurements to three decimals; poppler's Splash (`pdftoppm`, the tool the task named) stretches the image by about one pixel. **[VERIFIED]**
3. MuPDF "repairs" the truncated PDF into one blank page without raising an error; pdf.js refuses it. A blank sheet is the worse behaviour for an estimator. **[VERIFIED]**
4. Resolution metadata is not exact and not reliable: a PNG cannot say 300 DPI exactly (it says 299.9994), and for a file with no metadata MuPDF assumes 96 DPI. **[VERIFIED]**
5. PyMuPDF 2.x now pulls in a machine-learning stack (onnxruntime and others). I pinned 1.28.2. **[VERIFIED]**

## 2. What was built

| File | Lines | What it is |
|---|---:|---|
| `tools/fixtures/generate.py` | 123 | Command line: `--quick`, `--only NAME` (repeatable), `--out DIR`, `--list`, `--selftest`, `--allow-unpinned`. Refuses to run unless the installed packages are exactly the pinned ones. |
| `tools/fixtures/verify.py` | 1,495 | The independent checker. Imports nothing from the generator. `--quick`, `--only`, `--require-all`, `--mutation-test`, `--no-poppler`, `--splash`, `--json FILE`, `-v`, `--dir`. |
| `tools/fixtures/check_pdfjs.py` + `check_pdfjs_render.cjs` | 204 + 130 | Optional third check: the same truth under pdf.js in headless Chromium. Needs Node, Playwright and an installed `pdfjs-dist`; nothing else here does. |
| `tools/fixtures/fixturegen/plan.py` | 756 | The drawing: model in feet, display list in paper inches, truth points, distances, runs. |
| `tools/fixtures/fixturegen/raster.py`, `draw.py`, `geom.py` | 299, 153, 164 | Rasteriser (Pillow at 4x supersampling for linework, exact area coverage for the marks), display-list items, affine maths. |
| `tools/fixtures/fixturegen/scan.py` | 220 | The simulated print-and-scan; returns the exact affine it applied. |
| `tools/fixtures/fixturegen/codecs.py`, `pdfw.py`, `tiffw.py`, `vector.py` | 132, 156, 66, 128 | Encoders (G4, JBIG2, JPEG, JPEG 2000, Flate), a hand-written PDF writer and TIFF writer, the reportlab vector PDF. |
| `tools/fixtures/fixturegen/build.py`, `catalog.py` | 735, 214 | Builds each fixture and its truth file; the list of 31 fixtures. |
| `tools/fixtures/fixturegen/selftest.py`, `markcheck.py` | 137, 89 | Library-convention self-test (runs before every generation); the generator's own mark measurement. |
| `tools/fixtures/requirements.txt` | | Exact pins, including transitive ones. |
| `tools/fixtures/README.md` | 396 | How to run it, what every fixture is for, the coordinate conventions, every truth-file field, how to use a fixture in a test, what `verify.py` checks, known limits. |

**[VERIFIED]** line counts: `wc -l` (pasted in section 3). `pyflakes 4.1.0` reported nothing for any Python file; `node --check` accepted the `.cjs` file.

Output, all in `fixtures/generated/`: 31 fixture files, 31 `NAME.truth.json` files, `manifest.json` (every fixture with its properties, size and sha256; it always lists all 31, also after `--quick` or `--only`) and `generation-log.json` (seconds per fixture; the only file whose content depends on the machine).

### 2.1 The task's requirements, one by one

| Asked for | Delivered | Evidence |
|---|---|---|
| Python 3.13, venv at `tools/fixtures/.venv`, pinned `requirements.txt` | Yes. A second venv built from `requirements.txt` alone had the same `pip freeze` and produced the same bytes | section 3, section 5.3 |
| Deterministic, `--quick`, `--only NAME` | Yes | sections 5.3 and 7.6 |
| One `NAME.truth.json` per fixture plus `manifest.json` | Yes: 31 + 1 | `ls fixtures/generated` |
| `README.md` | Yes | `tools/fixtures/README.md` |
| Plan from a model in real-world feet: building with rooms, column grid with bubbles, dimension strings with exact tick end points (overall width, overall depth, a bay, a room, one about 6 ft, one over 100 ft) each with feet-and-inches text, at least four runs (straight, 90-degree turns, 45-degree turns, long with many segments), notes, title block with scale, sheet number and sheet name | Yes. Large sheets have six runs. `verify.py` asserts the dimension roles, the 5 to 7 ft one, the over-100 ft one on full-size sheets, and the four run types. The letter sheet has no dimension over 100 ft: its building is 28 x 14 ft, as the task allowed | section 7.2; by eye: section 7.7 |
| A small unambiguous mark on every truth point | Yes: tick marks at dimension ends, crosshairs at run vertices, each alone in a white disc | section 6.2 |
| Thin lines 2 to 4 px at 300 DPI | 3 px at 300 DPI (pipe runs 5, walls 7, exterior walls 11); 2 px on the 150 DPI letter sheet | `fixturegen/plan.py` lines 37 to 61: `pen_thin = 0.0100` in, letter style 0.0133 in |
| Scan pipeline: print reduction, skew 0.5 to 1.5 degrees with expanded canvas and white fill, sideways 90/270, speckle, blur, 1-bit threshold, encoding | Yes, all of them, each used by at least one fixture | section 4 |
| Truth per page: displayed size in points after `/Rotate`, image size and filter, stated scale text, true scale, every point as fraction + points + image pixels, every distance, every run with per-segment feet | Yes | excerpt in section 6.1 |
| The 25 named fixtures | All 25, with exactly those names. JBIG2 included: the `jbig2` package's encoder works | section 5.1 |
| `verify.py` with an independent renderer: page count, displayed size, filter, every point within 1.5 px of its mark at native resolution, every distance within 0.02 % | Yes, with MuPDF and with poppler. **One deviation:** the second renderer is poppler's cairo backend (`pdftocairo`), not `pdftoppm`. `pdftoppm` is measured too (`--splash`) and every point is within 1.5 px under it as well (worst 1.355 px), but it is not used as a gate, because it shifts every mark by about half a pixel and I did not want a renderer quirk to hide inside the tolerance | sections 7 and 9.2 |
| Generation time and size per fixture, tool versions, surprises | Yes | sections 5.2, 3, 9 |

## 3. Exact versions

**[VERIFIED]** collected by one command block (saved as `tmp/fx/versions.txt`): `PY -VV`, `pip freeze`, `cat requirements.txt`, each tool's own version switch, `dpkg-query -W`, `node --version`, `wc -l`.

```text
== python
Python 3.13.18 (main, Oct 26 2026, 14:08:19) [Clang 23.1.3 ]
== pip freeze (tools/fixtures/.venv)
charset-normalizer==3.5.3
lxml==6.2.1
numpy==2.5.3
packaging==26.4
pikepdf==10.18.4
pillow==13.0.0
pymupdf==1.28.2
reportlab==5.0.1
== requirements.txt
# Pinned environment for tools/fixtures (Python 3.13). Exact versions on purpose:
# the fixtures are only byte-for-byte reproducible with exactly these wheels.
#
#   python3.13 -m venv tools/fixtures/.venv
#   tools/fixtures/.venv/bin/pip install -r tools/fixtures/requirements.txt
#
# generate.py refuses to run when the installed versions differ from this file.

# --- the generator ---
numpy==2.5.3
pillow==13.0.0
reportlab==5.0.1
pikepdf==10.18.4

# --- verify.py only: the independent renderer (MuPDF). ---
# PyMuPDF is AGPL / commercial dual-licensed. It is a development-time checker
# here and must never be imported by, or shipped with, the product.
# Do not move to PyMuPDF 2.x without looking first: 2.2 pulled in a large
# machine-learning dependency stack (onnxruntime and friends) when tried here.
pymupdf==1.28.2

# --- transitive dependencies, pinned so a rebuild gets the same wheels ---
charset-normalizer==3.5.3   # reportlab
lxml==6.2.1                 # pikepdf
packaging==26.4             # pikepdf
== system tools
pdftocairo version 24.02.0
pdftocairo version 24.02.0
qpdf version 11.9.0
LIBTIFF, Version 4.5.1
Version: ImageMagick 6.9.12-98 Q16 x86_64 18038 https://legacy.imagemagick.org
jbig2enc 0.28
imagemagick 8:6.9.12.98+dfsg1-5.2build2
jbig2 0.29-2.1build1
liblept5 1.82.0-3build4
libopenjp2-tools 2.5.0-2ubuntu0.6
libtiff-tools 4.5.1+git230720-4ubuntu2.7
poppler-utils 24.02.0-1ubuntu9.11
qpdf 11.9.0-1.1ubuntu0.1
== node / playwright
v22.23.5
playwright 1.63.0
== os
Ubuntu 24.04.5 LTS
6.18.44-fc-v2771
4
15 GB RAM
== source size
   123 tools/fixtures/generate.py
  1495 tools/fixtures/verify.py
   204 tools/fixtures/check_pdfjs.py
   130 tools/fixtures/check_pdfjs_render.cjs
    13 tools/fixtures/fixturegen/__init__.py
   735 tools/fixtures/fixturegen/build.py
   214 tools/fixtures/fixturegen/catalog.py
   132 tools/fixtures/fixturegen/codecs.py
   153 tools/fixtures/fixturegen/draw.py
   164 tools/fixtures/fixturegen/geom.py
    89 tools/fixtures/fixturegen/markcheck.py
   156 tools/fixtures/fixturegen/pdfw.py
   756 tools/fixtures/fixturegen/plan.py
   299 tools/fixtures/fixturegen/raster.py
   220 tools/fixtures/fixturegen/scan.py
   137 tools/fixtures/fixturegen/selftest.py
    66 tools/fixtures/fixturegen/tiffw.py
   128 tools/fixtures/fixturegen/vector.py
   396 tools/fixtures/README.md
  5610 total
```

Libraries inside the wheels, as recorded in `manifest.json` under `tools` **[VERIFIED]** `PY -c "import json; print(json.load(open('fixtures/generated/manifest.json'))['tools'])"`:
Pillow 13.0.0 with FreeType 2.14.3, libtiff 4.7.2, libjpeg-turbo 3.2.0, OpenJPEG 2.5.4 and zlib-ng 2.3.3; pikepdf 10.18.4 with libqpdf 12.4.2; Python's own zlib 1.3.

Other versions:

- PyMuPDF 1.28.2 is MuPDF 1.28.2 with its decoders built in. **[VERIFIED]** `ldd libmupdf.so.28.2` lists only libc, libm, libstdc++, libgcc and libpthread; `strings` finds `jbig2dec error: %s (segment %u)` and `openjpeg error: %.*s` inside it.
- pdf.js: `pdfjs-dist` 6.5.438 (build 0a4153349), Chromium 158.0.8127.88 (the preinstalled Playwright 1.63.0 browser, headless), Node 22.23.5. **[VERIFIED]** printed by `check_pdfjs.py`, section 7.5. `pdfjs-dist` was installed into the scratch folder `tmp/fx/pdfjs/` only (`npm install --save-exact pdfjs-dist`; lockfile kept there); it is not a dependency of anything in the repository.
- `jbig2 -V` prints `jbig2enc 0.28` although the Ubuntu package is `jbig2 0.29-2.1build1`. **[VERIFIED]** above. The manifest records what the program says about itself.

Not relying on memory of library behaviour:

- For Pillow, nothing the truth depends on is taken from documentation or memory: `generate.py --selftest` measures it on every run (which way a rotation turns, where the centre of rotation is, what `reduce` does to a centroid, whether `rectangle` includes its end pixel, what the threshold does at grey 128, whether a G4 strip survives my TIFF container). Output in section 7.4. Two real traps of exactly this kind turned up during the spike (sections 9.3 and 9.4); each now has its own self-test line.
- For pdf.js I read `node_modules/pdfjs-dist/types/src/display/api.d.ts` of the installed version before writing the helper. It still caught me once: I called `doc.destroy()` from memory and got `TypeError: doc.destroy is not a function`; in 6.5.438 `destroy()` belongs to the loading task. **[VERIFIED]** first run of the helper; fixed by reading the type file.

## 4. What the generator does

`fixturegen/plan.py` builds a floor plan from a model in feet. Lengths that matter are exact fractions, so `25'-0"` is 25. The model becomes a display list in paper inches at the nominal scale; `raster.py` draws it at the scan resolution; `scan.py` then applies, in this order and each optional: print reduction, skew (rotation about the centre, canvas expanded, white fill), sideways quarter turns, paper and ink tone, speckle, blur, paper noise, threshold to 1 bit. `scan.py` returns the exact affine it applied. A truth coordinate is the model coordinate pushed through that affine and then through the page geometry:

    model feet -> paper inches -> pixels at scan DPI -> reduced -> skewed -> turned
               -> stored image pixels -> page points (x 72 / DPI) -> /Rotate -> displayed points -> fractions

The MediaBox is always image pixels x 72 / DPI exactly, so one image pixel is exactly 1/DPI inch and the true scale is `stated feet per inch / print reduction`.

Conventions, used everywhere and repeated inside every truth file: origin top-left, x to the right, y down; pixel coordinates are continuous (pixel column i covers [i, i+1), so the centre of the top-left pixel is (0.5, 0.5)); `xFrac, yFrac` are fractions of the displayed page; angles are clockwise-positive. In the product's terms (`docs/ARCHITECTURE.md` section 4), sheet pixels for a PDF page are `xFrac x level-0 width, yFrac x level-0 height`, and for an image file they are `xPx, yPx` as they stand. **[UNVERIFIED]** that this matches the product: no product code reads these files yet.

The 31 fixtures (full descriptions are in the README and in `generate.py --list`):

| Group | Fixtures |
|---|---|
| Small and fast (the `--quick` set, 15 files) | `quick-letter.pdf`, `quick-letter-skew.pdf`, `quick-letter.png`, `quick-letter.jpg`, `quick-letter-g4.tif`, `plan-no-dpi.png`, `mixed-orientation.pdf`, `blank-page.pdf`, `encrypted-owner.pdf`, `encrypted-user.pdf`, `encrypted-owner-rc4.pdf`, `encrypted-owner-aes256.pdf`, `encrypted-user-aes256.pdf`, `truncated.pdf`, `not-a-pdf.pdf` |
| ARCH D sheet, 36 x 24 in, `1/8" = 1'-0"`, 200 x 120 ft building | `plan-arch-d-g4.pdf`, `plan-arch-d-jpeg.pdf`, `plan-half-size.pdf`, `plan-sideways.pdf`, `plan-rotate-flag.pdf`, `plan-jbig2.pdf`, `plan-jpx.pdf`, `plan-flate-rgb.pdf`, `vector-cad.pdf`, `plan.png`, `plan.jpg`, `plan-g4.tif` |
| Sets | `set-12-sheets.pdf` (12 different sheets, page labels, ARCH D and ARCH E1, four scales, three skewed pages, one portrait page, one page turned upright by `/Rotate 270`), `set-3-pages.tif` |
| Stress | `plan-arch-e-g4.pdf` (14400 x 10800 px), `plan-arch-e-400dpi-jpeg.pdf` (19200 x 14400 px, 276 megapixels) |

The six extras beyond the task's list: `quick-letter.png`, `quick-letter.jpg`, `quick-letter-g4.tif` (fast image-import tests) and `encrypted-owner-rc4.pdf`, `encrypted-owner-aes256.pdf`, `encrypted-user-aes256.pdf` (the other encryption revisions a real file may use).

## 5. Generation

### 5.1 The final run

**[VERIFIED]** `time PY tools/fixtures/generate.py` (run 8 of 9; this is the run whose files are in `fixtures/generated/` now and whose files were verified in section 7):

```text
fixture generator 1.0.0: self-test passed (12 checks); generating 31 of 31 fixtures into /home/user/pipe-takeoff/fixtures/generated
wrote quick-letter.pdf                    10,692 bytes     0.09 s  pages=1  points=49   self-check max 0.354 px
wrote quick-letter-skew.pdf               12,286 bytes     0.04 s  pages=1  points=49   self-check max 0.332 px
wrote plan-arch-d-g4.pdf                  83,680 bytes     2.41 s  pages=1  points=84   self-check max 0.437 px
wrote plan-arch-d-jpeg.pdf             1,469,840 bytes     2.19 s  pages=1  points=84   self-check max 0.054 px
wrote plan-half-size.pdf                  31,850 bytes     0.09 s  pages=1  points=84   self-check max 0.299 px
wrote plan-sideways.pdf                   62,142 bytes     0.34 s  pages=1  points=84   self-check max 0.401 px
wrote plan-rotate-flag.pdf                58,289 bytes     0.26 s  pages=1  points=84   self-check max 0.401 px
wrote set-12-sheets.pdf                  790,552 bytes    20.25 s  pages=12 points=972  self-check max 0.472 px
wrote plan-arch-e-g4.pdf                  85,859 bytes     2.22 s  pages=1  points=98   self-check max 0.486 px
wrote plan-arch-e-400dpi-jpeg.pdf      9,379,112 bytes    13.39 s  pages=1  points=98   self-check max 0.061 px
wrote plan-jbig2.pdf                      31,566 bytes     2.07 s  pages=1  points=84   self-check max 0.423 px
wrote plan-jpx.pdf                     1,414,965 bytes     4.18 s  pages=1  points=84   self-check max 0.038 px
wrote plan-flate-rgb.pdf                 444,977 bytes     1.20 s  pages=1  points=84   self-check max 0.062 px
wrote vector-cad.pdf                     396,448 bytes     0.49 s  pages=1  points=84   self-check max 0.000 px
wrote plan.png                           104,608 bytes     0.25 s  pages=1  points=84   self-check max 0.401 px
wrote plan.jpg                         1,971,910 bytes     1.49 s  pages=1  points=84   self-check max 0.054 px
wrote plan-g4.tif                         87,568 bytes     0.97 s  pages=1  points=84   self-check max 0.454 px
wrote set-3-pages.tif                    127,954 bytes     1.91 s  pages=3  points=232  self-check max 0.791 px
wrote plan-no-dpi.png                     56,882 bytes     0.09 s  pages=1  points=49   self-check max 0.006 px
wrote quick-letter.png                    15,274 bytes     0.02 s  pages=1  points=49   self-check max 0.354 px
wrote quick-letter.jpg                   191,311 bytes     0.09 s  pages=1  points=49   self-check max 0.033 px
wrote quick-letter-g4.tif                  9,864 bytes     0.01 s  pages=1  points=49   self-check max 0.354 px
wrote mixed-orientation.pdf               64,943 bytes     0.43 s  pages=6  points=294  self-check max 0.354 px
wrote blank-page.pdf                      11,599 bytes     0.02 s  pages=3  points=49   self-check max 0.354 px
wrote encrypted-owner.pdf                 11,339 bytes     0.03 s  pages=1  points=49   self-check max 0.354 px
wrote encrypted-user.pdf                  11,339 bytes     0.01 s  pages=1  points=49   self-check max 0.354 px
wrote encrypted-owner-rc4.pdf             11,062 bytes     0.01 s  pages=1  points=49   self-check max 0.354 px
wrote encrypted-owner-aes256.pdf          11,671 bytes     0.02 s  pages=1  points=49   self-check max 0.354 px
wrote encrypted-user-aes256.pdf           11,639 bytes     0.02 s  pages=1  points=49   self-check max 0.354 px
wrote truncated.pdf                        5,880 bytes     0.01 s  pages=0  points=0    self-check max 0.000 px
wrote not-a-pdf.pdf                          168 bytes     0.00 s  pages=0  points=0    self-check max 0.000 px
done in 54.6 s: 31 written, 0 skipped; manifest lists 31 of 31 fixtures as present
manifest: /home/user/pipe-takeoff/fixtures/generated/manifest.json
next: tools/fixtures/.venv/bin/python tools/fixtures/verify.py

real	0m54.890s
user	0m43.949s
sys	0m11.148s
```

### 5.2 Time and size per fixture

**[VERIFIED]** Generation seconds are from `generation-log.json` of eight complete runs (`tmp/fx/det/run1..8.log.json`), verification seconds from three complete `verify.py --require-all --json` runs; the table was computed by `tmp/fx/timings2.py`, not by hand. Other agents were using the machine during all of them.

```text
| Fixture | Bytes | Pages | Truth points | Generate s (min / median of 8) | Verify s (min / median of 3) | Worst mark error px | Drawn lines measured, worst offset px |
|---|---:|---:|---:|---:|---:|---:|---:|
| `quick-letter.pdf` | 10,692 | 1 | 49 | 0.08 / 0.09 | 0.1 / 0.1 | 0.354 | 38 of 40, 0.250 |
| `quick-letter-skew.pdf` | 12,286 | 1 | 49 | 0.04 / 0.04 | 0.1 / 0.1 | 0.332 | 38 of 40, 0.365 |
| `plan-arch-d-g4.pdf` | 83,680 | 1 | 84 | 1.98 / 2.31 | 1.3 / 1.3 | 0.437 | 71 of 72, 0.349 |
| `plan-arch-d-jpeg.pdf` | 1,469,840 | 1 | 84 | 2.02 / 2.14 | 0.7 / 0.7 | 0.090 | 71 of 72, 0.081 |
| `plan-half-size.pdf` | 31,850 | 1 | 84 | 0.09 / 0.10 | 0.4 / 0.4 | 0.299 | 67 of 72, 0.250 |
| `plan-sideways.pdf` | 62,142 | 1 | 84 | 0.32 / 0.34 | 1.2 / 1.2 | 0.401 | 71 of 72, 0.290 |
| `plan-rotate-flag.pdf` | 58,289 | 1 | 84 | 0.25 / 0.26 | 1.9 / 2.0 | 0.401 | 71 of 72, 0.290 |
| `set-12-sheets.pdf` | 790,552 | 12 | 972 | 18.39 / 20.27 | 16.8 / 16.8 | 0.472 | 821 of 828, 0.431 |
| `plan-arch-e-g4.pdf` | 85,859 | 1 | 98 | 1.78 / 2.26 | 2.3 / 2.3 | 0.486 | 86 of 86, 0.250 |
| `plan-arch-e-400dpi-jpeg.pdf` | 9,379,112 | 1 | 98 | 12.69 / 12.90 | 4.7 / 4.8 | 0.084 | 85 of 86, 0.100 |
| `plan-jbig2.pdf` | 31,566 | 1 | 84 | 1.93 / 2.04 | 1.9 / 1.9 | 0.423 | 71 of 72, 0.408 |
| `plan-jpx.pdf` | 1,414,965 | 1 | 84 | 3.87 / 4.10 | 2.4 / 2.5 | 0.046 | 71 of 72, 0.083 |
| `plan-flate-rgb.pdf` | 444,977 | 1 | 84 | 0.85 / 1.15 | 0.8 / 0.8 | 0.062 | 67 of 72, 0.082 |
| `vector-cad.pdf` | 396,448 | 1 | 84 | 0.48 / 0.49 | 1.2 / 1.3 | 0.076 | 69 of 72, 0.042 |
| `plan.png` | 104,608 | 1 | 84 | 0.23 / 0.24 | 1.3 / 1.4 | 0.401 | 71 of 72, 0.290 |
| `plan.jpg` | 1,971,910 | 1 | 84 | 1.37 / 1.47 | 0.7 / 0.7 | 0.070 | 71 of 72, 0.084 |
| `plan-g4.tif` | 87,568 | 1 | 84 | 0.94 / 0.98 | 1.6 / 1.6 | 0.454 | 71 of 72, 0.262 |
| `set-3-pages.tif` | 127,954 | 3 | 232 | 1.77 / 1.91 | 2.2 / 2.2 | 0.791 | 195 of 196, 0.260 |
| `plan-no-dpi.png` | 56,882 | 1 | 49 | 0.08 / 0.09 | 0.1 / 0.1 | 0.006 | 38 of 40, 0.125 |
| `quick-letter.png` | 15,274 | 1 | 49 | 0.01 / 0.02 | 0.1 / 0.1 | 0.354 | 38 of 40, 0.250 |
| `quick-letter.jpg` | 191,311 | 1 | 49 | 0.09 / 0.09 | 0.1 / 0.1 | 0.065 | 38 of 40, 0.137 |
| `quick-letter-g4.tif` | 9,864 | 1 | 49 | 0.01 / 0.01 | 0.1 / 0.1 | 0.354 | 38 of 40, 0.250 |
| `mixed-orientation.pdf` | 64,943 | 6 | 294 | 0.42 / 0.46 | 0.6 / 0.6 | 0.354 | 228 of 240, 0.250 |
| `blank-page.pdf` | 11,599 | 3 | 49 | 0.02 / 0.02 | 0.1 / 0.2 | 0.354 | 38 of 40, 0.250 |
| `encrypted-owner.pdf` | 11,339 | 1 | 49 | 0.03 / 0.04 | 0.1 / 0.1 | 0.354 | 38 of 40, 0.250 |
| `encrypted-user.pdf` | 11,339 | 1 | 49 | 0.01 / 0.01 | 0.1 / 0.1 | 0.354 | 38 of 40, 0.250 |
| `encrypted-owner-rc4.pdf` | 11,062 | 1 | 49 | 0.01 / 0.01 | 0.1 / 0.1 | 0.354 | 38 of 40, 0.250 |
| `encrypted-owner-aes256.pdf` | 11,671 | 1 | 49 | 0.02 / 0.02 | 0.2 / 0.2 | 0.354 | 38 of 40, 0.250 |
| `encrypted-user-aes256.pdf` | 11,639 | 1 | 49 | 0.02 / 0.02 | 0.2 / 0.2 | 0.354 | 38 of 40, 0.250 |
| `truncated.pdf` | 5,880 | 0 | 0 | 0.01 / 0.01 | 0.0 / 0.0 | n/a | n/a |
| `not-a-pdf.pdf` | 168 | 0 | 0 | 0.00 / 0.00 | 0.0 / 0.0 | n/a | n/a |
| **all 31** | 16,977,269 | | 3,290 measured | 52.0 / 53.9 | 43.9 / 44.0 (sum of rows) | 0.791 | 2,713, 0.431 |
```

(The block above is a Markdown table shown as text so that it is exactly what the script wrote.)

- Total for all 31: 55.1, 53.8, 54.6, 52.0, 53.7, 53.9, 52.5, 54.6 s, so **min 52.0 s, median 53.9 s**. Two more complete runs made later for other purposes took 51.7 s (the tool's own figure) and 54.1 s (wall time). **[VERIFIED]**
- Where the time goes, min / median of the same eight runs **[VERIFIED]** (`tmp/fx/ev-aggregate.txt`):

```text
stage seconds, min / median of 8 runs (render | scan | selfcheck | encode):
  plan-arch-d-g4.pdf             render 0.97 / 1.30 | scan 0.80 / 0.82 | selfcheck 0.02 / 0.02 | encode 0.16 / 0.18
  plan-arch-d-jpeg.pdf           render 0.51 / 0.55 | scan 1.43 / 1.53 | selfcheck 0.02 / 0.02 | encode 0.04 / 0.04
  set-12-sheets.pdf              render 13.03 / 14.59 | scan 3.34 / 3.49 | selfcheck 0.18 / 0.18 | encode 1.78 / 1.95
  plan-arch-e-400dpi-jpeg.pdf    render 3.94 / 4.02 | scan 8.18 / 8.45 | selfcheck 0.03 / 0.03 | encode 0.32 / 0.34
  plan-jbig2.pdf                 render 0.80 / 0.89 | scan 0.67 / 0.68 | selfcheck 0.02 / 0.02 | encode 0.43 / 0.44
  plan-jpx.pdf                   render 0.34 / 0.36 | scan 1.30 / 1.42 | selfcheck 0.01 / 0.02 | encode 2.19 / 2.30
  plan-flate-rgb.pdf             render 0.64 / 0.91 | scan 0.00 / 0.00 | selfcheck 0.01 / 0.01 | encode 0.19 / 0.22
  vector-cad.pdf                 encode 0.39 / 0.39
```

  Drawing the twelve sheets of `set-12-sheets.pdf` is 27 % of the whole run; the 276-megapixel page is 24 %, most of it the scan simulation (skew and noise on a 276-megapixel array). Neither matters for day-to-day tests, which use the quick set.
- Peak memory, one measurement each (`tmp/fx/peak.py`, a `resource.getrusage` wrapper; an earlier measurement of the same six commands gave 1,529 / 2,127 / 875 / 1,127 / 114 / 126 MB) **[VERIFIED]**:

```text
generate all:            wall 54.1 s, user 43.1 s, sys 11.2 s, peak RSS of the largest process 1508 MB, exit 0
verify all:              wall 44.1 s, user 32.3 s, sys 13.9 s, peak RSS of the largest process 2127 MB, exit 0
verify all --no-poppler: wall 14.5 s, user 11.1 s, sys 3.8 s, peak RSS of the largest process 875 MB, exit 0
generate E-400 alone:    wall 11.9 s, user 10.9 s, sys 1.3 s, peak RSS of the largest process 1123 MB, exit 0
generate --quick:        wall 1.2 s, user 1.4 s, sys 0.1 s, peak RSS of the largest process 112 MB, exit 0
verify --quick:          wall 2.4 s, user 2.5 s, sys 0.3 s, peak RSS of the largest process 127 MB, exit 0
```

  The 2.1 GB peak of `verify.py` is the 276-megapixel page going through `pdftocairo` and back in as an uncompressed TIFF.

### 5.3 Determinism

**[VERIFIED]** Nine complete generations were made, five of them into fresh directories; one of those used a second virtualenv built from `requirements.txt` alone (its `pip freeze` was identical to the first). The generator code was final from run 7 on. `sha256sum` of all 64 output files of every run was kept (`tmp/fx/det/run1..9.sha256`) and compared by script:

```text
files per run: {1: 64, 2: 64, 3: 64, 4: 64, 5: 64, 6: 64, 7: 64, 8: 64, 9: 64}
59 of 64 files have the same sha256 in all 9 runs
  encrypted-owner-aes256.pdf         runs 1: 0a482b7993; runs 2: 47d6e1797a; runs 3: c9066db452; runs 4: 45f055c3e5; runs 5: 4dcef7076f; runs 6: 2923be675a; runs 7: 99442cde63; runs 8: a6051df9e7; runs 9: 597d9bf7ac
  encrypted-user-aes256.pdf          runs 1: d337c47cdc; runs 2: 4a86584c70; runs 3: 8d553586de; runs 4: f19e2ddc2e; runs 5: ef6f0ba128; runs 6: 41e74c3d6a; runs 7: f943345004; runs 8: 3a566fe965; runs 9: da312dec06
  generation-log.json                runs 1: 1ca811e715; runs 2: bd9a2eb49d; runs 3: d7e4a08a39; runs 4: be3e7a3ba6; runs 5: b2aa87b583; runs 6: 77faec82b0; runs 7: e8d4ea5301; runs 8: 4d4d84c260; runs 9: 3d6f139fff
  manifest.json                      runs 1,2,3: 5aa8eae0bf; runs 4,5,6,7,8,9: 494a374d11
  vector-cad.pdf.truth.json          runs 1,2,3,4,5,6: 7b8f695962; runs 7,8,9: be22381615
```

Reading that output:

- 59 files never changed. All 29 fixture files other than the two AES-256 PDFs are among them, so **every fixture's pixels were identical in all nine runs**.
- The two AES-256 PDFs differ on every run, as does the timing log. That is expected and recorded: their truth files say `"reproducible": false` and carry no sha256.
- `manifest.json` changed once (between runs 3 and 4) and `vector-cad.pdf.truth.json` changed once (between runs 6 and 7). Both were deliberate code changes of mine during the spike (more tool versions recorded in the manifest; a note removed from the vector truth, section 9.9). With unchanged code, 61 of 64 files are byte-identical from run to run.
- `--quick` and `--only` write the same bytes as the full run: three `--quick` runs into fresh directories each produced 30 files (15 fixtures, 15 truth files) of which 28 were identical to the full run's and 2 differed: the two AES-256 PDFs. Output in section 7.6.

How it is achieved: no timestamps and no random IDs in the hand-written PDF and TIFF containers; `numpy`'s PCG64 with fixed seeds for scan noise; `random.Random(variant * 7919 + 17)` for the differences between sheets; reportlab with `invariant=1`; fonts taken from the Bitstream Vera files inside the reportlab wheel, not from the system; qpdf's `static_id` and `static_aes_iv` options for the 128-bit encrypted files.

**[UNVERIFIED]** Same bytes on another machine, another CPU, another operating system, or with other builds of the same wheel versions. The bytes depend on FreeType (text), libtiff, libjpeg-turbo, OpenJPEG, zlib and the `jbig2` program. The truth does not depend on reproducing bytes: whatever bytes come out, `verify.py` checks them.

## 6. What a truth file looks like

### 6.1 Excerpt

**[VERIFIED]** cut from the real `fixtures/generated/plan-rotate-flag.pdf.truth.json` by the report script (lists shortened where marked):

```json
{
 "schema": "pipe-takeoff.fixture-truth/1",
 "name": "plan-rotate-flag.pdf",
 "kind": "pdf-scan",
 "file": {
  "bytes": 58289,
  "sha256": "df38a27461fe683455a821f24beea9bcf30d9fafe6958c020fa4e667d6f2b625",
  "reproducible": true
 },
 "pageCount": 1,
 "pages": [
  {
   "index": 0,
   "mediaBoxPt": [2592.0, 1728.0],
   "rotate": 90,
   "displayedSizePt": [1728.0, 2592.0],
   "image": {
    "widthPx": 10800,
    "heightPx": 7200,
    "filter": "CCITTFaxDecode",
    "colorSpace": "DeviceGray",
    "bitsPerComponent": 1,
    "dpi": 300,
    "streamBytes": 57217
   },
   "sheetNumber": "P-101",
   "sheetName": "PLUMBING PLAN - LEVEL 1",
   "statedScaleText": "1/8\" = 1'-0\"",
   "statedFeetPerInch": 8.0,
   "printReduction": 1.0,
   "trueFeetPerInch": 8.0,
   "trueFeetPerPt": 0.111111111111,
   "trueFeetPerPx": 0.026666666667,
   "scanDpi": 300,
   "contentRotationDegClockwise": 90,
   "skewDegClockwise": 0.0,
   "feetToImagePx": [37.5, 0.0, 1125.0, 0.0, 37.5, 1275.0],
   "feetToDisplayedPt": [0.0, -9.0, 1422.0, 9.0, 0.0, 270.0],
   "markClearRadiusPx": 22.5,
   "points": [
    {
     "name": "TOP1.0",
     "kind": "tick",
     "xFt": 0.0,
     "yFt": -7.6,
     "xFrac": 0.8625,
     "yFrac": 0.104166666667,
     "xPt": 1490.4,
     "yPt": 270.0,
     "xPx": 1125.0,
     "yPx": 990.0
    },
    {
     "name": "TOP1.1",
     "kind": "tick",
     "xFt": 25.0,
     "yFt": -7.6,
     "xFrac": 0.8625,
     "yFrac": 0.190972222222,
     "xPt": 1490.4,
     "yPt": 495.0,
     "xPx": 2062.5,
     "yPx": 990.0
    },
    "... 82 more"
   ],
   "distances": [
    {
     "name": "bay-x-1",
     "role": "bay",
     "a": "TOP1.0",
     "b": "TOP1.1",
     "feet": 25.0,
     "label": "25'-0\""
    },
    {
     "name": "overall-width",
     "role": "overall-width",
     "a": "TOP2.0",
     "b": "TOP2.1",
     "feet": 200.0,
     "label": "200'-0\""
    },
    "... 17 more"
   ],
   "runs": [
    {
     "name": "RUN-3",
     "description": "45-degree turns",
     "label": "3\" SAN",
     "points": ["R3.1", "R3.2", "R3.3", "R3.4", "R3.5", "R3.6", "R3.7", "R3.8"],
     "totalFeet": 85.441125497,
     "segmentFeet": [15.5, 11.313708499, 16.0, 14.142135624, 12.0, 8.485281374, 8.0]
    },
    "... 5 more"
   ]
  }
 ]
}
```

This is the fixture whose image is stored upright (10800 x 7200) while the page carries `/Rotate 90`: `xPx, yPx` are in the stored image, `xFrac, yFrac, xPt, yPt` are on the page as displayed (7200 x 10800 at 300 DPI). The README documents every field.

### 6.2 The marks

Every truth point sits alone in a white disc (radius 0.075 in on the large sheets, which is 22.5 px at 300 DPI; 0.09 in on the letter sheet, 13.5 px at 150 DPI). Inside the disc only strokes that are point-symmetric about the truth point are drawn: for a dimension tick the dimension line, the line it crosses and a 45-degree slash; for a run vertex a small plus sign. Marks are stamped after everything else, no two discs may touch, and speckle is kept out of the discs. Because the mark is point-symmetric, its ink centroid is the truth point, whatever the stroke widths; that is what makes it measurable to a fraction of a pixel.

To measure a mark (`find_mark_centre` in `verify.py`, about 45 lines with its comment, portable to the product's tests): take the ink-weighted centroid inside a disc of radius (clear radius - 2.5 px) around the current estimate, move the estimate there, repeat until it stops moving. The fixed point is the centre of symmetry wherever the search started, so a truth coordinate that is 2 px off is reported as 2 px off, not absorbed.

## 7. Verification

### 7.1 Design

`verify.py` shares no code with the generator. **[VERIFIED]** `grep -n fixturegen tools/fixtures/verify.py` finds one line, a comment; its imports are the standard library, numpy and pymupdf. The generator never imports pymupdf (`grep -rn pymupdf tools/fixtures/generate.py tools/fixtures/fixturegen/` finds nothing).

What decodes the files in the checker, and what encoded them:

| Encoding | Written by | Read back by |
|---|---|---|
| CCITT G4 | libtiff 4.7.2 inside Pillow (payload), my own PDF and TIFF containers | MuPDF's own fax decoder; poppler; pdf.js. For TIFF files the second decoder is ImageMagick, which uses the system libtiff 4.5.1: same family as the encoder, so there the independent one is MuPDF |
| JBIG2 | `jbig2enc` | MuPDF (jbig2dec); poppler; pdf.js (a WebAssembly build of PDFium's decoder, and its non-wasm fallback) |
| JPEG | libjpeg-turbo inside Pillow | MuPDF; poppler; ImageMagick; pdf.js |
| JPEG 2000 | OpenJPEG 2.5.4 inside Pillow | MuPDF (OpenJPEG built in); poppler (`libopenjp2.so.7`); pdf.js (OpenJPEG as WebAssembly). **All of the OpenJPEG family**, so the independence is weaker here: a mistake shared by all OpenJPEG builds would not be seen |
| Flate | Python's zlib | MuPDF; poppler; pdf.js |
| Vector | reportlab | MuPDF; poppler-cairo; pdf.js |
| PNG, JPEG, TIFF headers | Pillow and my TIFF writer | my own header parsers in `verify.py`; MuPDF; ImageMagick |

**[VERIFIED]** for the library facts: `ldd /usr/bin/pdftocairo` lists `libopenjp2.so.7`, `libjpeg.so.8`, `libtiff.so.6`, `libpng16.so.16`, `libcairo.so.2`, `libpoppler.so.134`; `convert -list format` says `TIFF ... (LIBTIFF, Version 4.5.1)`; MuPDF's built-in decoders as in section 3; pdf.js's `wasm/LICENSE_JBIG2` starts "Copyright 2014 The PDFium Authors" and `wasm/LICENSE_OPENJPEG` is the OpenJPEG licence.

A note on the poppler programs in this container: `pdftocairo` and `pdftoppm` on the PATH are small launchers in `/usr/local/bin` that start the real programs in `/usr/bin` with a preloaded library capping PNG compression. `verify.py` asks for uncompressed TIFF and PGM, and the launcher's output is byte-identical to the real program's. **[VERIFIED]** `tmp/fx/ev-wrapper.txt`:

```text
command -v pdftocairo -> /usr/local/bin/pdftocairo (16568 bytes, not owned by any package: dpkg-query: no path found matching pattern /usr/local/bin/pdftocairo)
real program: /usr/bin/pdftocairo (178656 bytes, poppler-utils: /usr/bin/pdftocairo)
strings in the launcher: 1 x LD_PRELOAD, preload library /usr/local/lib/poppler-png-level-cap.so
pdftocairo quick-letter.pdf: launcher output and /usr/bin output byte-identical (2105862 bytes)
pdftocairo plan-flate-rgb.pdf: launcher output and /usr/bin output byte-identical (19461798 bytes)
pdftocairo vector-cad.pdf: launcher output and /usr/bin output byte-identical (19461798 bytes)
pdftocairo plan-jpx.pdf: launcher output and /usr/bin output byte-identical (19908906 bytes)
pdftoppm quick-letter.pdf: launcher 5471b84e40ceb8fd, /usr/bin 5471b84e40ceb8fd
pdftoppm plan-rotate-flag.pdf: launcher 531ae415d2fad535, /usr/bin 531ae415d2fad535
```

### 7.2 What is checked, and against what limit

| Check | Limit | Whose limit |
|---|---|---|
| Every truth point: the mark's centre in the MuPDF render of the displayed page at native DPI, in the raw embedded image, and in the poppler-cairo render (image files: MuPDF and ImageMagick) | 1.5 px | the task |
| Every distance and every run segment recomputed from point, pixel, fraction and feet coordinates and the true scale | 0.02 % | the task |
| Page count, displayed size, MediaBox, `/Rotate`, page labels, filter, colour space, bit depth, pixel size, effective resolution | exact (0.01 pt) | the task |
| Mean error of all marks on a page (a half-pixel convention slip moves every mark the same way and stays far below 1.5 px) | 0.40 px | mine |
| Best-fit scale and rotation from truth to measured marks, expressed as movement of the outermost mark | 0.50 px | mine |
| Every drawn run segment and dimension line lies on the straight line between its two truth points (the lines and the marks come from two different rasterisers) | 1.0 px | mine |
| Every dimension label parsed as feet and inches equals its feet; run totals equal the sum of their segments | exact | mine |
| Distances between MEASURED mark centres against the labels | 3 px | mine |
| The affines in the truth map each point's feet to its coordinates (catches swapped names) and are rotation plus uniform scale at the true scale | 1e-4 px | mine |
| A separate hand-written table (`SPEC` in `verify.py`, 22 rows) of what each fixture is supposed to be: sheet size, DPI, filter, stated and true scale, skew, turn, `/Rotate` | exact | mine |
| Required content: overall, bay, room and short (5 to 7 ft) dimensions, one over 100 ft on full-size sheets, at least four runs including a straight one and a long one | | the task |
| `vector-cad.pdf`: fonts embedded or not as stated, segment count, and every text the truth says is on the sheet can be extracted by MuPDF and by `pdftotext` | | mine |
| Image files: PNG `pHYs`, JFIF density, TIFF tags, read by my own parsers | exact | mine |
| Encrypted files open or refuse as stated (MuPDF, qpdf); broken files are not opened cleanly by anybody | | mine |
| File size and sha256 equal the truth file and the manifest | exact | mine |

No limit was relaxed at any time to make something pass. Two things did fail during the spike; in both cases the cause was found and fixed and the limit stayed (sections 9.8 and 9.9).

### 7.3 Output of the final verification

**[VERIFIED]** `time PY tools/fixtures/verify.py --require-all --json tmp/fx/verify-final-3.json`, third of three runs with the final code on the final files. The three runs reported 43.9, 44.7 and 44.0 s (**min 43.9, median 44.0**) and were otherwise identical: 31 passed, 0 failed, 0 absent each time.

```text
verify.py: fixtures in /home/user/pipe-takeoff/fixtures/generated
renderers: PyMuPDF 1.28.2: Python bindings for the MuPDF 1.28.2 library. | pdftocairo version 24.02.0
tolerances: mark centre 1.5 px, mean bias 0.4 px, best-fit 0.5 px, drawn lines 1.0 px, distances 0.02 %
PASS   quick-letter.pdf                 278 checks    0.1 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   quick-letter-skew.pdf            278 checks    0.1 s  49 marks; MuPDF max 0.33 px; embedded max 0.33 px; cairo max 0.33 px; 38 drawn lines max 0.36 px; 172 distance checks, worst 2.9e-06 %
PASS   plan-arch-d-g4.pdf               423 checks    1.3 s  84 marks; MuPDF max 0.44 px; embedded max 0.44 px; cairo max 0.44 px; 71 drawn lines max 0.35 px; 300 distance checks, worst 3.1e-06 %; measured long dims within 0.0114 %
PASS   plan-arch-d-jpeg.pdf             423 checks    0.7 s  84 marks; MuPDF max 0.09 px; embedded max 0.09 px; cairo max 0.09 px; 71 drawn lines max 0.08 px; 300 distance checks, worst 3.2e-06 %; measured long dims within 0.0009 %
PASS   plan-half-size.pdf               423 checks    0.4 s  84 marks; MuPDF max 0.30 px; embedded max 0.30 px; cairo max 0.30 px; 67 drawn lines max 0.25 px; 300 distance checks, worst 1.7e-06 %; measured long dims within 0.0024 %
PASS   plan-sideways.pdf                423 checks    1.2 s  84 marks; MuPDF max 0.40 px; embedded max 0.40 px; cairo max 0.40 px; 71 drawn lines max 0.29 px; 300 distance checks, worst 4.8e-07 %; measured long dims within 0.0000 %
PASS   plan-rotate-flag.pdf             423 checks    2.0 s  84 marks; MuPDF max 0.40 px; embedded max 0.40 px; cairo max 0.40 px; 71 drawn lines max 0.29 px; 300 distance checks, worst 4.8e-07 %; measured long dims within 0.0000 %
PASS   set-12-sheets.pdf               4739 checks   16.9 s  972 marks; MuPDF max 0.47 px; embedded max 0.47 px; cairo max 0.47 px; 821 drawn lines max 0.43 px; 3456 distance checks, worst 3.9e-06 %; measured long dims within 0.0111 %
PASS   plan-arch-e-g4.pdf               488 checks    2.3 s  98 marks; MuPDF max 0.49 px; embedded max 0.49 px; cairo max 0.49 px; 86 drawn lines max 0.25 px; 356 distance checks, worst 4.8e-07 %; measured long dims within 0.0007 %
PASS   plan-arch-e-400dpi-jpeg.pdf      488 checks    4.7 s  98 marks; MuPDF max 0.08 px; embedded max 0.08 px; cairo max 0.08 px; 85 drawn lines max 0.10 px; 356 distance checks, worst 4.8e-07 %; measured long dims within 0.0035 %
PASS   plan-jbig2.pdf                   417 checks    1.9 s  84 marks; MuPDF max 0.42 px; embedded max 0.42 px; cairo max 0.42 px; 71 drawn lines max 0.41 px; 300 distance checks, worst 3.4e-06 %; measured long dims within 0.0059 %
PASS   plan-jpx.pdf                     417 checks    2.5 s  84 marks; MuPDF max 0.05 px; embedded max 0.05 px; cairo max 0.05 px; 71 drawn lines max 0.08 px; 300 distance checks, worst 2.1e-06 %; measured long dims within 0.0006 %
PASS   plan-flate-rgb.pdf               424 checks    0.8 s  84 marks; MuPDF max 0.06 px; embedded max 0.06 px; cairo max 0.06 px; 67 drawn lines max 0.08 px; 300 distance checks, worst 4.9e-07 %; measured long dims within 0.0005 %
PASS   vector-cad.pdf                   331 checks    1.3 s  84 marks; MuPDF max 0.08 px; cairo max 0.03 px; 69 drawn lines max 0.04 px; 225 distance checks, worst 4.8e-07 %; measured long dims within 0.0003 %
PASS   plan.png                         314 checks    1.4 s  84 marks; MuPDF max 0.40 px; ImageMagick max 0.40 px; 71 drawn lines max 0.29 px; 225 distance checks, worst 1.8e-07 %; measured long dims within 0.0000 %
PASS   plan.jpg                         313 checks    0.7 s  84 marks; MuPDF max 0.07 px; ImageMagick max 0.07 px; 71 drawn lines max 0.08 px; 225 distance checks, worst 1.0e-06 %; measured long dims within 0.0011 %
PASS   plan-g4.tif                      314 checks    1.6 s  84 marks; MuPDF max 0.45 px; ImageMagick max 0.45 px; 71 drawn lines max 0.26 px; 225 distance checks, worst 9.7e-07 %; measured long dims within 0.0045 %
PASS   set-3-pages.tif                  856 checks    2.2 s  232 marks; MuPDF max 0.79 px; ImageMagick max 0.79 px; 195 drawn lines max 0.26 px; 615 distance checks, worst 1.6e-06 %; measured long dims within 0.0070 %
PASS   plan-no-dpi.png                  195 checks    0.1 s  49 marks; MuPDF max 0.01 px; ImageMagick max 0.01 px; 38 drawn lines max 0.13 px; 129 distance checks, worst 2.8e-08 %
PASS   quick-letter.png                 194 checks    0.1 s  49 marks; MuPDF max 0.35 px; ImageMagick max 0.35 px; 38 drawn lines max 0.25 px; 129 distance checks, worst 2.8e-08 %
PASS   quick-letter.jpg                 194 checks    0.1 s  49 marks; MuPDF max 0.06 px; ImageMagick max 0.06 px; 38 drawn lines max 0.14 px; 129 distance checks, worst 1.9e-06 %
PASS   quick-letter-g4.tif              197 checks    0.1 s  49 marks; MuPDF max 0.35 px; ImageMagick max 0.35 px; 38 drawn lines max 0.25 px; 129 distance checks, worst 2.8e-08 %
PASS   mixed-orientation.pdf           1547 checks    0.6 s  294 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 228 drawn lines max 0.25 px; 1032 distance checks, worst 2.8e-08 %
PASS   blank-page.pdf                   299 checks    0.2 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   encrypted-owner.pdf              274 checks    0.1 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   encrypted-user.pdf               277 checks    0.1 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   encrypted-owner-rc4.pdf          269 checks    0.1 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   encrypted-owner-aes256.pdf       269 checks    0.2 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   encrypted-user-aes256.pdf        272 checks    0.2 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
PASS   truncated.pdf                     12 checks    0.0 s
PASS   not-a-pdf.pdf                      8 checks    0.0 s
RESULT: 31 of 31 fixtures passed, 0 failed, 0 absent; 15779 checks; 3290 truth points measured; worst mark error 0.791 px (limit 1.5); 2713 drawn lines measured, worst offset 0.431 px (limit 1.0); 44.0 s

real	0m44.238s
user	0m32.257s
sys	0m14.083s
```

Worst cases over all fixtures, computed from the JSON of that run **[VERIFIED]** (`tmp/fx/ev-aggregate.txt`):

```text
verify totals per run: passed [31, 31, 31] failed [0, 0, 0] absent [[], [], []]
worst recomputed-distance relative error: 3.93e-06 % set-12-sheets.pdf
worst measured long-dimension relative error: 0.0114 % plan-arch-d-g4.pdf
worst measured run-total relative error: 0.0969 % set-12-sheets.pdf
worst measured distance error px: 0.511 plan-arch-d-g4.pdf
worst best-fit scale ppm: 110.2 quick-letter-skew.pdf ; worst best-fit rotation deg: 0.0027 mixed-orientation.pdf
  mupdf: worst max mark error 0.791 px (set-3-pages.tif); worst |mean bias| 0.058 px (set-12-sheets.pdf)
  embedded: worst max mark error 0.486 px (plan-arch-e-g4.pdf); worst |mean bias| 0.058 px (set-12-sheets.pdf)
  poppler: worst max mark error 0.486 px (plan-arch-e-g4.pdf); worst |mean bias| 0.058 px (set-12-sheets.pdf)
  second: worst max mark error 0.791 px (set-3-pages.tif); worst |mean bias| 0.024 px (quick-letter.png)
```

How to read those: the "recomputed-distance" line is the truth checking itself (pure arithmetic; the 0.0000039 % is rounding of the published decimals). The "measured" lines are different in kind: there the lengths are re-measured from the pixels by finding mark centres, so they show how well a length can be recovered from a 1-bit scan by a perfect clicker, not an error in the truth. A long dimension comes back within 0.011 %; the total of a short run with many vertices within 0.097 %, because every vertex contributes up to half a pixel of threshold noise.

With `-v` the checker prints every measurement per page. First two fixtures as an example **[VERIFIED]** (`tmp/fx/verify-final-verbose.txt`, 235 lines):

```text
PASS   quick-letter.pdf                 278 checks    0.1 s  49 marks; MuPDF max 0.35 px; embedded max 0.35 px; cairo max 0.35 px; 38 drawn lines max 0.25 px; 172 distance checks, worst 2.8e-08 %
         . page 1: MuPDF displayed page @ 150 DPI 1650x1275: 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm rot -0.0027 deg
         . page 1 MuPDF displayed page: 38 of 40 drawn lines measured between their truth points: max offset 0.250 px (RUN-4 R4.15-R4.16), rms 0.136, mean -0.033
         . page 1: embedded image 1650x1275 (CCITTFaxDecode): max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm rot -0.0027 deg
         . page 1: poppler (cairo) displayed page 1650x1275: max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm rot -0.0027 deg; pixel-identical to the MuPDF render: yes
PASS   quick-letter-skew.pdf            278 checks    0.1 s  49 marks; MuPDF max 0.33 px; embedded max 0.33 px; cairo max 0.33 px; 38 drawn lines max 0.36 px; 172 distance checks, worst 2.9e-06 %
         . page 1: MuPDF displayed page @ 150 DPI 1673x1304: 49 marks, max 0.332 px, rms 0.205, bias (+0.023, -0.039), fit scale -110 ppm rot -0.0017 deg
         . page 1 MuPDF displayed page: 38 of 40 drawn lines measured between their truth points: max offset 0.365 px (RUN-4 R4.19-R4.20), rms 0.151, mean -0.008
         . page 1: embedded image 1673x1304 (CCITTFaxDecode): max 0.332 px, rms 0.205, bias (+0.023, -0.039), fit scale -110 ppm rot -0.0017 deg
         . page 1: poppler (cairo) displayed page 1673x1304: max 0.332 px, rms 0.205, bias (+0.023, -0.039), fit scale -110 ppm rot -0.0017 deg; pixel-identical to the MuPDF render: yes
```

The line "pixel-identical to the MuPDF render" says yes for 35 of the 36 scanned PDF pages that carry marks: MuPDF and poppler-cairo produce exactly the same pixels for every 1-bit, JPEG and JPEG 2000 page at native resolution. The one exception is `plan-flate-rgb.pdf`, where both renders had to be turned from colour into grey (marks still agree to 0.06 px). **[VERIFIED]** `grep -o "pixel-identical to the MuPDF render: [a-z]*" tmp/fx/verify-final-verbose.txt | sort | uniq -c` gives 35 yes, 1 no.

### 7.4 Does the checker catch anything? The mutation test

A checker that passes everything is worthless, so `verify.py --mutation-test` corrupts the truth of `quick-letter-skew.pdf` in memory in 16 ways and demands that each is rejected; it also moves the drawing 2 px relative to the marks in a copy of the pixels (truth and marks still agree) and demands that the drawn-line check rejects that.

**[VERIFIED]** `PY tools/fixtures/verify.py --mutation-test`:

```text
mutation test on quick-letter-skew.pdf: the real truth must pass; every corrupted copy must be rejected
  ok  unmodified truth (control): accepted
  ok  all points shifted +2.0 px in x: rejected by 7 pixel check(s) and 0 other check(s)
        e.g. page 1 MuPDF displayed page: every mark centre within 1.5 px of its truth coordinate: 49 of 49 points are further away, worst R4.6 at 2.296 px; [('TOP1.0', 1.776), ('TOP1
  ok  all points shifted +0.5 px in x and y (half-pixel convention slip): rejected by 3 pixel check(s) and 0 other check(s)
        e.g. page 1 MuPDF displayed page: mean error within 0.4 px (no systematic shift): mean error is (-0.477, -0.539) px
  ok  all points scaled 0.3 % about the page centre: rejected by 9 pixel check(s) and 2 other check(s)
        e.g. page 1 MuPDF displayed page: every mark centre within 1.5 px of its truth coordinate: 14 of 49 points are further away, worst LEFT2.0 at 2.259 px; [('TOP1.0', 2.155), ('T
  ok  all points rotated 0.15 degree about the page centre (wrong skew): rejected by 7 pixel check(s) and 0 other check(s)
        e.g. page 1 MuPDF displayed page: every mark centre within 1.5 px of its truth coordinate: 9 of 49 points are further away, worst TOP2.1 at 1.888 px; [('TOP1.0', 1.612), ('TOP
  ok  all points rotated 1.0 degree (skew ignored altogether): rejected by 14 pixel check(s) and 0 other check(s)
        e.g. page 1 MuPDF displayed page: every truth point has a mark within reach: no mark found for 26 of 49 points, e.g. ['TOP1.0', 'TOP1.1', 'TOP1.2', 'TOP1.3', 'TOP1.4']
  ok  all points mirrored left-right: rejected by 10 pixel check(s) and 1 other check(s)
        e.g. page 1 MuPDF displayed page: every truth point has a mark within reach: no mark found for 41 of 49 points, e.g. ['TOP1.0', 'TOP1.1', 'TOP1.3', 'TOP1.4', 'TOP2.0']
  ok  all points turned 180 degrees (wrong quarter turn): rejected by 10 pixel check(s) and 0 other check(s)
        e.g. page 1 MuPDF displayed page: every truth point has a mark within reach: no mark found for 43 of 49 points, e.g. ['TOP1.0', 'TOP1.1', 'TOP1.2', 'TOP1.3', 'TOP1.4']
  ok  one point shifted 2.0 px: rejected by 3 pixel check(s) and 2 other check(s)
        e.g. page 1 MuPDF displayed page: every mark centre within 1.5 px of its truth coordinate: 1 of 49 points are further away, worst LEFT1.0 at 1.916 px; [('LEFT1.0', 1.916)]
  ok  coordinates of two points swapped (both still on a mark): rejected by 0 pixel check(s) and 14 other check(s)
        e.g. page 1: feetToDisplayedPt maps each point's feet to its xPt,yPt (names not swapped): ['R2.4', 'R4.2']
  ok  true scale wrong by 0.05 %: rejected by 0 pixel check(s) and 132 other check(s)
        e.g. page 1: specification says 4.0 true feet per inch: got 4.002, expected 4.0 +/- 1e-09
  ok  true scale off by a factor of 2 (half-size print not declared): rejected by 13 pixel check(s) and 132 other check(s)
        e.g. measured mark-to-mark distance bay-x-1 agrees with its label: measured 13.9912 ft, label says 7.0000 ft
  ok  one distance wrong by 0.03 %: rejected by 0 pixel check(s) and 5 other check(s)
        e.g. page 1: distance bay-x-1 recomputed from pt coordinates and the true scale: got 7.000000 ft, truth says 7.002100 ft (0.0300 % off, limit 0.02 %)
  ok  one run segment wrong by 0.1 %: rejected by 0 pixel check(s) and 5 other check(s)
        e.g. page 1: RUN-4 segment 5 recomputed from pt coordinates and the true scale: got 2.500000 ft, truth says 2.502500 ft (0.0999 % off, limit 0.02 %)
  ok  a dimension label that does not match its feet: rejected by 1 pixel check(s) and 1 other check(s)
        e.g. measured mark-to-mark distance short-room agrees with its label: measured 6.0009 ft, label says 6.0833 ft
  ok  page declared 1 px wider than it is: rejected by 0 pixel check(s) and 36 other check(s)
        e.g. page 1: displayed width (pt): got 803.0399780273438, expected 803.52 +/- 0.01
  ok  wrong filter declared: rejected by 0 pixel check(s) and 3 other check(s)
        e.g. page 1: image filter: file has CCITTFaxDecode, truth says DCTDecode
  ok  pixels unmodified (control for the linework check): mark checks pass, linework check passes (max line offset 0.365 px, 38 of 40 lines measured)
  ok  pixels: the drawing moved 2 px relative to the marks; truth and marks still agree: mark checks pass, linework check REJECTS it (max line offset 2.084 px, 36 of 40 lines measured)
        e.g. page 1: every drawn line within 1.0 px of the straight line between its truth points: 32 of 36 are further off, worst dimension bay-y-1 at 2.084 px; [('RUN-1 R1.1-R1.2',
mutation test PASSED: every corruption was caught and the real truth was accepted
```

The generator's own self-test, which runs before every generation and can be run alone, **[VERIFIED]** `PY tools/fixtures/generate.py --selftest`:

```text
ok  skew +1.0 deg, blob centroid error px: 0.0075 (limit 0.03)
ok  skew -1.3 deg, blob centroid error px: 0.0090 (limit 0.03)
ok  skew +0.5 deg, blob centroid error px: 0.0083 (limit 0.03)
ok  quarter turn x1, blob centroid error px: 0.0000 (limit 0.02)
ok  quarter turn x2, blob centroid error px: 0.0000 (limit 0.02)
ok  quarter turn x3, blob centroid error px: 0.0000 (limit 0.02)
ok  reduce(2), blob centroid error px: 0.0127 (limit 0.03)
ok  GaussianBlur(0.7), blob centroid error px: 0.0024 (limit 0.02)
ok  ImageDraw.rectangle fills inclusive pixel index ranges
ok  mark stamper + measurement, centre error px: 0.0129 (limit 0.02)
ok  threshold: grey >= 128 becomes paper (1), below becomes ink (0)
ok  CCITT G4 payload in the hand-written TIFF container round-trips, ink stays ink
self-test passed (12 checks)
```

Each line plants a blob or a mark at a known place, pushes it through the library call the generator uses, and measures where it came out. The skew figure (0.0075 to 0.0090 px) is the accuracy of the rotation transform itself; the 1-bit threshold afterwards is what costs up to 0.79 px on a thin mark.

### 7.5 The same truth under pdf.js

The app plans to draw PDFs with pdf.js (`docs/DIRECTION.md`), so I checked the truth under it as well. `check_pdfjs.py` draws every PDF page onto one canvas at scale DPI / 72 in headless Chromium and measures every mark with `verify.py`'s mark finder and limits.

**[VERIFIED]** `time PY tools/fixtures/check_pdfjs.py --pdfjs tmp/fx/pdfjs/node_modules/pdfjs-dist`. Five runs took 24.2, 25.1, 25.0, 24.3 and 24.2 s wall (**min 24.2, median 24.3**), all passed. Output of the last one:

```text
check_pdfjs.py: pdf.js 6.5.438 (build 0a4153349) in Chromium 158.0.8127.88; WebAssembly decoders on; fixtures in /home/user/pipe-takeoff/fixtures/generated
limits (from verify.py): mark centre 1.5 px, mean bias 0.4 px
ok   quick-letter.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   quick-letter-skew.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1673x1304 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.332 px, rms 0.205, bias (+0.023, -0.039), fit scale -110 ppm
ok   plan-arch-d-g4.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 10900x7351 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.437 px, rms 0.229, bias (-0.011, +0.003), fit scale +6 ppm
ok   plan-arch-d-jpeg.pdf: 1 page(s)
       page 1: DCTDecode, 7308x4963 px @ 200 DPI, /Rotate 0; found 84 of 84 marks, max 0.090 px, rms 0.038, bias (+0.002, +0.002), fit scale -2 ppm
ok   plan-half-size.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 5400x3600 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.299 px, rms 0.170, bias (+0.039, -0.020), fit scale -4 ppm
ok   plan-sideways.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 7200x10800 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.401 px, rms 0.132, bias (-0.003, -0.021), fit scale -1 ppm
ok   plan-rotate-flag.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 7200x10800 px @ 300 DPI, /Rotate 90; found 84 of 84 marks, max 0.401 px, rms 0.132, bias (-0.003, -0.021), fit scale -1 ppm
ok   set-12-sheets.pdf: 12 page(s)
       page 1: CCITTFaxDecode, 10800x7200 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.401 px, rms 0.148, bias (-0.006, -0.043), fit scale -2 ppm
       page 2: CCITTFaxDecode, 10875x7313 px @ 300 DPI, /Rotate 0; found 76 of 76 marks, max 0.403 px, rms 0.216, bias (-0.011, -0.013), fit scale -1 ppm
       page 3: CCITTFaxDecode, 10800x7200 px @ 300 DPI, /Rotate 0; found 72 of 72 marks, max 0.389 px, rms 0.116, bias (+0.008, +0.006), fit scale +9 ppm
       page 4: CCITTFaxDecode, 10800x7200 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.472 px, rms 0.274, bias (-0.005, +0.056), fit scale +14 ppm
       page 5: CCITTFaxDecode, 12600x9000 px @ 300 DPI, /Rotate 0; found 74 of 74 marks, max 0.438 px, rms 0.236, bias (+0.012, -0.024), fit scale -10 ppm
       page 6: CCITTFaxDecode, 12600x9000 px @ 300 DPI, /Rotate 0; found 85 of 85 marks, max 0.401 px, rms 0.124, bias (-0.016, -0.022), fit scale +6 ppm
       page 7: CCITTFaxDecode, 7200x10800 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.401 px, rms 0.163, bias (+0.039, +0.003), fit scale +8 ppm
       page 8: CCITTFaxDecode, 10800x7200 px @ 300 DPI, /Rotate 270; found 76 of 76 marks, max 0.389 px, rms 0.163, bias (+0.032, +0.033), fit scale +8 ppm
       page 9: CCITTFaxDecode, 12740x9197 px @ 300 DPI, /Rotate 0; found 87 of 87 marks, max 0.345 px, rms 0.203, bias (+0.008, -0.007), fit scale +4 ppm
       page 10: CCITTFaxDecode, 10800x7200 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.438 px, rms 0.245, bias (-0.058, +0.007), fit scale +9 ppm
       page 11: CCITTFaxDecode, 10800x7200 px @ 300 DPI, /Rotate 0; found 82 of 82 marks, max 0.401 px, rms 0.098, bias (+0.007, +0.003), fit scale -1 ppm
       page 12: CCITTFaxDecode, 10949x7425 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.454 px, rms 0.186, bias (-0.011, +0.028), fit scale +1 ppm
ok   plan-arch-e-g4.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 14400x10800 px @ 300 DPI, /Rotate 0; found 98 of 98 marks, max 0.486 px, rms 0.137, bias (-0.041, +0.004), fit scale -1 ppm
ok   plan-arch-e-400dpi-jpeg.pdf: 1 page(s)
       page 1: DCTDecode, 9600x7200 px @ 200 DPI (HALF native resolution), /Rotate 0; found 98 of 98 marks, max 0.035 px, rms 0.015, bias (+0.001, -0.001), fit scale -0 ppm
ok   plan-jbig2.pdf: 1 page(s)
       page 1: JBIG2Decode, 10863x7294 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.423 px, rms 0.235, bias (-0.003, -0.025), fit scale -3 ppm
ok   plan-jpx.pdf: 1 page(s)
       page 1: JPXDecode, 7250x4876 px @ 200 DPI, /Rotate 0; found 84 of 84 marks, max 0.046 px, rms 0.021, bias (-0.000, -0.001), fit scale -1 ppm
ok   plan-flate-rgb.pdf: 1 page(s)
       page 1: FlateDecode, 5400x3600 px @ 150 DPI, /Rotate 0; found 84 of 84 marks, max 0.062 px, rms 0.034, bias (-0.008, +0.004), fit scale +0 ppm
ok   vector-cad.pdf: 1 page(s)
       page 1: vector, 10800x7200 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.099 px, rms 0.014, bias (-0.002, +0.002), fit scale -0 ppm
ok   mixed-orientation.pdf: 6 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
       page 2: CCITTFaxDecode, 1275x1650 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.024, -0.014), fit scale +23 ppm
       page 3: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 270; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
       page 4: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 180; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (+0.014, -0.024), fit scale +23 ppm
       page 5: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 180; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
       page 6: CCITTFaxDecode, 1275x1650 px @ 150 DPI, /Rotate 90; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.024, -0.014), fit scale +23 ppm
ok   blank-page.pdf: 3 page(s)
       page 1: no content, 3300x2550 px @ 300 DPI, /Rotate 0; blank page, non-white share 0.00000
       page 2: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; blank page, non-white share 0.00000
       page 3: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   encrypted-owner.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   encrypted-user.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   encrypted-user.pdf: without the password: PasswordException: No password given
ok   encrypted-owner-rc4.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   encrypted-owner-aes256.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   encrypted-user-aes256.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1650x1275 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 0.354 px, rms 0.201, bias (-0.014, +0.024), fit scale +23 ppm
ok   encrypted-user-aes256.pdf: without the password: PasswordException: No password given
info truncated.pdf: deliberately broken file: InvalidPDFException: Invalid PDF structure.
info not-a-pdf.pdf: deliberately broken file: InvalidPDFException: Invalid PDF structure.
pdf.js files the page asked for: build/pdf.mjs, build/pdf.worker.mjs, wasm/jbig2.wasm, wasm/openjpeg.wasm
browser console: 2 warning/error message(s), e.g. ['warning: Warning: Indexing all PDF objects', 'warning: Warning: Indexing all PDF objects']
RESULT: PASSED: 2610 truth points on 39 pages measured under pdf.js; worst mark error 0.486 px (limit 1.5); 0 problem(s)

real	0m24.150s
user	0m2.169s
sys	0m0.733s
```

What that shows, and what it does not:

- 2,610 truth points on 39 pages, worst 0.486 px, no point missing, in every encoding (G4, JBIG2, JPEG, JPEG 2000, Flate RGB, vector), with `/Rotate` 0, 90, 180 and 270, and through all three encryption revisions. **[VERIFIED]** above.
- On 34 of the 37 pages with marks, pdf.js gives the same page size, mark count, maximum, rms and mean error as MuPDF to all three printed decimals. The three that differ are the Flate RGB page (rms 0.034 against 0.035), the vector page (max 0.099 against 0.076 px: two different vector rasterisers), and the 276-megapixel page, which was drawn at half resolution. **[VERIFIED]** compared by script from the two saved outputs.
- The check is able to fail: with every point of one truth file moved 2 px, and with another truth file written as if `/Rotate` did not exist, it reports failure. **[VERIFIED]** `tmp/fx/check-pdfjs-mutation.txt`:

```text
FAIL quick-letter-skew.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 1673x1304 px @ 150 DPI, /Rotate 0; found 49 of 49 marks, max 2.296 px, rms 1.988, bias (-1.977, -0.039), fit scale -110 ppm
FAIL plan-rotate-flag.pdf: 1 page(s)
       page 1: CCITTFaxDecode, 7200x10800 px @ 300 DPI, /Rotate 90; found 1 of 84 marks, max 1.496 px, rms 1.496, bias (-1.496, -0.000), fit scale +0 ppm
pdf.js files the page asked for: build/pdf.mjs, build/pdf.worker.mjs, wasm/jbig2.wasm
PROBLEM: quick-letter-skew.pdf page 1: 49 marks further than 1.5 px from the truth, e.g. [('TOP1.0', 1.776), ('TOP1.1', 1.941), ('TOP1.2', 1.77), ('TOP1.3', 2.08)]
PROBLEM: quick-letter-skew.pdf page 1: mean error (-1.977, -0.039) px exceeds 0.4
PROBLEM: plan-rotate-flag.pdf page 1: no mark found for 83 of 84 points, e.g. ['TOP1.0', 'TOP1.1', 'TOP1.2', 'TOP1.3']
PROBLEM: plan-rotate-flag.pdf page 1: mean error (-1.496, -0.000) px exceeds 0.4
RESULT: FAILED: 50 truth points on 2 pages measured under pdf.js; worst mark error 2.296 px (limit 1.5); 4 problem(s)
```

- pdf.js fetched only `build/pdf.mjs`, `build/pdf.worker.mjs`, `wasm/jbig2.wasm` and `wasm/openjpeg.wasm` for all 23 PDF fixtures. No CMap, no ICC profile and no standard-font file was requested, not even for `vector-cad.pdf` with its non-embedded Helvetica. **[VERIFIED]** the "pdf.js files the page asked for" line above. So that page's Helvetica text was drawn with a font Chromium found on this machine; which one, and what Windows would use, is **[UNVERIFIED]**.
- With `--no-wasm` (pdf.js option `useWasm: false`) it fetched `wasm/jbig2_nowasm_fallback.js` and `wasm/openjpeg_nowasm_fallback.js` instead, and the JBIG2 and JPEG 2000 pages came out with the same figures. **[VERIFIED]** `tmp/fx/check-pdfjs-nowasm.txt`:

```text
check_pdfjs.py: pdf.js 6.5.438 (build 0a4153349) in Chromium 158.0.8127.88; WebAssembly decoders off; fixtures in /home/user/pipe-takeoff/fixtures/generated
limits (from verify.py): mark centre 1.5 px, mean bias 0.4 px
ok   plan-jbig2.pdf: 1 page(s)
       page 1: JBIG2Decode, 10863x7294 px @ 300 DPI, /Rotate 0; found 84 of 84 marks, max 0.423 px, rms 0.235, bias (-0.003, -0.025), fit scale -3 ppm
ok   plan-jpx.pdf: 1 page(s)
       page 1: JPXDecode, 7250x4876 px @ 200 DPI, /Rotate 0; found 84 of 84 marks, max 0.046 px, rms 0.021, bias (-0.000, -0.001), fit scale -1 ppm
pdf.js files the page asked for: build/pdf.mjs, build/pdf.worker.mjs, wasm/jbig2_nowasm_fallback.js, wasm/openjpeg_nowasm_fallback.js
RESULT: PASSED: 168 truth points on 2 pages measured under pdf.js; worst mark error 0.423 px (limit 1.5); 0 problem(s)
```

- **It does not measure the app.** One canvas, one scale, headless Chromium on Linux without a GPU. The app's tile pipeline, other zoom levels, Electron and Windows are all **[UNVERIFIED]**.

### 7.6 Subsets, missing tools, wrong Python

**[VERIFIED]** one command block, saved as `tmp/fx/ev-modes.txt`:

```text
== generate --quick, 3 runs (fresh scratch directory each time)
done in 0.8 s: 15 written, 0 skipped; manifest lists 15 of 31 fixtures as present
   wall 1.109 s
done in 0.9 s: 15 written, 0 skipped; manifest lists 15 of 31 fixtures as present
   wall 1.124 s
done in 0.9 s: 15 written, 0 skipped; manifest lists 15 of 31 fixtures as present
   wall 1.173 s
== quick files identical to the full run's files?
   run 1: 30 files compared (15 fixtures + 15 truth files), 2 differ
   run 2: 30 files compared (15 fixtures + 15 truth files), 2 differ
   run 3: 30 files compared (15 fixtures + 15 truth files), 2 differ
== verify --quick, 3 runs
RESULT: 15 of 15 fixtures passed, 0 failed, 0 absent; 4563 checks; 882 truth points measured; worst mark error 0.354 px (limit 1.5); 684 drawn lines measured, worst offset 0.365 px (limit 1.0); 2.2 s
   wall 2.450 s
RESULT: 15 of 15 fixtures passed, 0 failed, 0 absent; 4563 checks; 882 truth points measured; worst mark error 0.354 px (limit 1.5); 684 drawn lines measured, worst offset 0.365 px (limit 1.0); 2.3 s
   wall 2.530 s
RESULT: 15 of 15 fixtures passed, 0 failed, 0 absent; 4563 checks; 882 truth points measured; worst mark error 0.354 px (limit 1.5); 684 drawn lines measured, worst offset 0.365 px (limit 1.0); 2.1 s
   wall 2.314 s
== a directory holding only the quick set
ABSENT set-3-pages.tif                not generated yet (run generate.py without --quick / --only)
RESULT: 15 of 15 fixtures passed, 0 failed, 16 absent; 4563 checks; 882 truth points measured; worst mark error 0.354 px (limit 1.5); 684 drawn lines measured, worst offset 0.365 px (limit 1.0); 2.1 s
   exit code without --require-all: 0
RESULT: 15 of 15 fixtures passed, 0 failed, 16 absent; 4563 checks; 882 truth points measured; worst mark error 0.354 px (limit 1.5); 684 drawn lines measured, worst offset 0.365 px (limit 1.0); 2.0 s
   exit code with --require-all: 1
== the jbig2 program missing (PATH emptied)
SKIP  plan-jbig2.pdf                 the 'jbig2' encoder (jbig2enc) is not installed (apt-get install jbig2)
done in 1.7 s: 0 written, 1 skipped; manifest lists 0 of 31 fixtures as present
manifest: tmp/fx/nojb/manifest.json
next: tools/fixtures/.venv/bin/python tools/fixtures/verify.py
   exit code: 0
   manifest entry: {'name': 'plan-jbig2.pdf', 'present': False, 'reason': "skipped: the 'jbig2' encoder (jbig2enc) is not installed (apt-get install jbig2)"}
== verify with no external tools at all (PATH emptied)
RESULT: 31 of 31 fixtures passed, 0 failed, 0 absent; 15401 checks; 3290 truth points measured; worst mark error 0.791 px (limit 1.5); 2713 drawn lines measured, worst offset 0.431 px (limit 1.0); 13.6 s
   exit code: 0
error: poppler-utils (pdftocairo, pdfimages, pdfinfo) not found; install it or pass --no-poppler
   exit code without --no-poppler: 2
== the system Python instead of the pinned venv
This Python is not the pinned fixture environment:
  pillow: requirements.txt pins 13.0.0, this Python has 13.0.0.post1
  pikepdf: requirements.txt pins 10.18.4, this Python has no such package
  pymupdf: requirements.txt pins 1.28.2, this Python has no such package
  charset-normalizer: requirements.txt pins 3.5.3, this Python has 3.5.1
  lxml: requirements.txt pins 6.2.1, this Python has 6.1.3
   exit code: 2
differs: encrypted-owner-aes256.pdf
differs: encrypted-user-aes256.pdf
```

So: the quick set generates in about 1.1 s of wall time and verifies in about 2.4 s; a directory holding only part of the fixtures passes unless `--require-all` is given (use `--require-all` in CI); without the `jbig2` program that one fixture is skipped and recorded as absent with the reason; `verify.py --no-poppler` needs no external program at all and still measures every mark with MuPDF (15,401 of the 15,779 checks); the system Python is refused because its packages are not the pinned ones.

### 7.7 Looked at by eye

**[VERIFIED]** I rendered `quick-letter.pdf` (whole page, 110 DPI), `plan-arch-d-jpeg.pdf` (whole page, 42 DPI) and two 340 x 340 px crops of `plan-arch-d-g4.pdf` at native resolution with MuPDF and looked at them. The letter sheet shows grid bubbles A to E and 1 to 3, the dimension strings `28'-0"`, four times `7'-0"`, `14'-0"`, `6'-0"` and `11'-6"`, three rooms with doors and labels, four runs with numbered crosshair vertices and labels, four general notes, and a title block with `1/4" = 1'-0"`, `P-001` and `PLUMBING PLAN - QUICK`. The ARCH D sheet shows grid A to I and 1 to 5, a corridor with doors, rooms 101 to 114, six labelled runs, six notes, and a title block on the right with `1/8" = 1'-0"`, `P-101`, `PLUMBING PLAN LEVEL 1`; it is visibly skewed on an enlarged white canvas. The crops show a tick mark (dimension line, crossing grid line, slash) and a run-vertex crosshair, each alone in its white disc, with speckle outside.

One cosmetic defect seen: on the letter sheet the overall dimension text `28'-0"` sits on top of grid line C, which runs through it. Readable, but a real drafter would move it. It does not affect any truth value (tests take the label from the truth file).

A program also compared the text between the raster and the vector version of the same sheet: `plan.png` against a MuPDF render of `vector-cad.pdf`, text span by text span. **[VERIFIED]** `PY tmp/fx/textcompare.py`:

```text
BitstreamVeraSans-Bold         6 spans: ink overlap (IoU) min 0.77, median 0.95; spans with no raster ink: 0
BitstreamVeraSans-Roman        9 spans: ink overlap (IoU) min 0.66, median 0.72; spans with no raster ink: 0
Helvetica                    113 spans: ink overlap (IoU) min 0.11, median 0.26; spans with no raster ink: 0
Helvetica-Bold                22 spans: ink overlap (IoU) min 0.22, median 0.69; spans with no raster ink: 0
```

The Vera text (title block, drawn with the same font in both) overlaps well; the Helvetica spans of the vector file (drawn in Vera in the raster) all have raster ink at the same place. That shows each text is where it should be; it does not prove what each raster text says.

A second program checked that the words in `vector-cad.pdf` are attached to the right things, reading the text back with MuPDF: every labelled dimension has a text of its own that equals its truth label and sits at the middle of that dimension, and every run has exactly one text carrying its name, next to that run, reading the truth label. **[VERIFIED]** `PY tmp/fx/labelpos.py` (25 lines of output, saved as `tmp/fx/ev-labelpos.txt`; the lines for the other bays are the same as the first):

```text
bay-x-1             25'-0"    3.12 in long; nearest equal text   6.7 pt (0.094 in) from its midpoint; next equal text   225.1 pt away
overall-width      200'-0"   25.00 in long; nearest equal text   6.7 pt (0.094 in) from its midpoint; next equal text     inf pt away
bay-y-1             30'-0"    3.75 in long; nearest equal text   6.7 pt (0.094 in) from its midpoint; next equal text   270.1 pt away
overall-depth      120'-0"   15.00 in long; nearest equal text   6.7 pt (0.094 in) from its midpoint; next equal text     inf pt away
room-width          24'-0"    3.00 in long; nearest equal text   6.7 pt (0.094 in) from its midpoint; next equal text     inf pt away
corridor-width       6'-0"    0.75 in long; nearest equal text   6.7 pt (0.094 in) from its midpoint; next equal text     inf pt away
16 labelled dimensions, each with its own text; farthest label is 6.7 pt (0.094 in) from the midpoint of its dimension
RUN-1: label text ['RUN-1  2" CW'] is 23.7 pt from the nearest vertex of that run; truth label '2" CW'
RUN-5: label text ['RUN-5  2-1/2" CHWR'] is 36.0 pt from the nearest vertex of that run; truth label '2-1/2" CHWR'
6 of 6 runs have exactly one text containing their name, and it reads exactly 'NAME  LABEL' with the truth label
distances in the truth file: 19; with a label: 16; with label null (check distances, no text to look for): ['diag-grid', 'diag-run1-run4', 'diag-overall']
```

This is the vector sheet only. The raster sheets are drawn from the same list of lines and texts, and the comparison above shows the raster ink of `plan.png` lying where the vector text lies, but no program has read a raster label.

## 8. Encodings: sizes and times

Same pixels, different encodings. **[VERIFIED]** `PY tmp/fx/encodings.py` (three repetitions each; "a / b" is min / median):

```text
1-bit page from plan-arch-d-g4.pdf: 10900 x 7351 px at 300 DPI, mode 1, raw packed 10,019,413 bytes
  CCITT G4 (libtiff via Pillow)           82,615 bytes    0.825 % of raw   encode s   0.16 /   0.17   MuPDF decode s   0.05 /   0.05
  JBIG2 generic (jbig2enc)                42,933 bytes    0.428 % of raw   encode s   0.44 /   0.44   MuPDF decode s   0.27 /   0.27
  Flate, 1 bit per pixel (zlib 6)        202,472 bytes    2.021 % of raw   encode s   0.04 /   0.04   MuPDF decode s   0.04 /   0.04
  PNG file, 1 bit (Pillow / zlib-ng)     170,900 bytes    1.706 % of raw   encode s   0.19 /   0.19   MuPDF decode s       n/a
1-bit page from plan-sideways.pdf: 7200 x 10800 px at 300 DPI, mode 1, raw packed 9,720,000 bytes
  CCITT G4 (libtiff via Pillow)           61,084 bytes    0.628 % of raw   encode s   0.12 /   0.12   MuPDF decode s   0.03 /   0.03
  JBIG2 generic (jbig2enc)                25,857 bytes    0.266 % of raw   encode s   0.42 /   0.42   MuPDF decode s   0.26 /   0.26
  Flate, 1 bit per pixel (zlib 6)        150,268 bytes    1.546 % of raw   encode s   0.04 /   0.04   MuPDF decode s   0.02 /   0.04
  PNG file, 1 bit (Pillow / zlib-ng)     126,110 bytes    1.297 % of raw   encode s   0.18 /   0.18   MuPDF decode s       n/a
8-bit grey page from plan-arch-d-jpeg.pdf: 7308 x 4963 px at 200 DPI, mode L, raw 36,269,604 bytes
  JPEG quality 75 (libjpeg-turbo)      1,468,836 bytes    4.050 % of raw   encode s   0.05 /   0.05   MuPDF decode s   0.06 /   0.07
  JPEG quality 90 (libjpeg-turbo)      4,094,333 bytes   11.289 % of raw   encode s   0.06 /   0.06   MuPDF decode s   0.13 /   0.13
  JPEG 2000 lossy 25:1 (OpenJPEG)      1,450,636 bytes    4.000 % of raw   encode s   2.63 /   2.64   MuPDF decode s   0.57 /   0.57
  Flate, 8 bit (zlib 6)               17,570,446 bytes   48.444 % of raw   encode s   3.82 /   3.82   MuPDF decode s   0.18 /   0.19
```

Decoding and drawing the fixtures, three repetitions with a freshly opened document each time. **[VERIFIED]** `PY tmp/fx/render_times.py ...` (min / median):

```text
fixture                               pixels          filter | MuPDF page render s (min/med) | MuPDF image decode s (min/med) | pdftocairo s (min/med)
quick-letter.pdf                   1650x1275  CCITTFaxDecode |                 0.00 /   0.00 |                  0.00 /   0.00 |   0.03 /   0.03
plan-arch-d-g4.pdf                10900x7351  CCITTFaxDecode |                 0.15 /   0.16 |                  0.05 /   0.06 |   0.79 /   0.80
plan-jbig2.pdf                    10863x7294     JBIG2Decode |                 0.38 /   0.39 |                  0.28 /   0.29 |   1.23 /   1.23
plan-arch-d-jpeg.pdf               7308x4963       DCTDecode |                 0.12 /   0.12 |                  0.07 /   0.07 |   0.38 /   0.39
plan-jpx.pdf                       7250x4876       JPXDecode |                 0.66 /   0.66 |                  0.60 /   0.62 |   0.93 /   0.96
plan-flate-rgb.pdf                 5400x3600     FlateDecode |                 0.13 /   0.13 |                  0.07 /   0.07 |   0.34 /   0.35
plan-arch-e-g4.pdf               14400x10800  CCITTFaxDecode |                 0.29 /   0.30 |                  0.10 /   0.10 |   1.32 /   1.42
plan-arch-e-400dpi-jpeg.pdf      19200x14400       DCTDecode |                 0.87 /   0.88 |                  0.51 /   0.52 |   2.48 /   2.53
vector-cad.pdf                    10800x7200        (vector) |                 0.17 /   0.17 |                      n/a       |   0.67 /   0.68
```

These are MuPDF and poppler numbers, given only to show the relative cost of the encodings; they say nothing about pdf.js speed, which is another spike's subject.

Observations:

- A 300 DPI 1-bit ARCH D scan is 61 to 83 KB in G4 and 26 to 43 KB in JBIG2: under 1 % of the raw bitmap. File size is not the problem with scanned drawings; the decoded pixel count is (80 megapixels for ARCH D at 300 DPI, 155 for ARCH E, 276 at 400 DPI).
- Skew plus light speckle cost G4 about 35 % in size (61,084 to 82,615 bytes for nearly the same drawing).
- JBIG2 is about half the size of G4 and five to nine times slower to decode in MuPDF (0.26 to 0.27 s against 0.03 to 0.05 s). JPEG 2000 is the slowest by far: 0.57 s to decode 36 megapixels against 0.06 s for a JPEG of the same size in bytes.
- Flate on an 8-bit grey scan with paper noise only reaches 48 % of raw: 17.6 MB for one ARCH D page at 200 DPI. `plan-flate-rgb.pdf` is small (445 KB, 0.8 % of raw) only because its paper is perfectly flat white. A real colour scan stored with Flate will be nearer the first figure. **[UNVERIFIED]** for real scans; I have none.

## 9. What failed, and what surprised me

### 9.1 A 276-megapixel canvas fails silently in Chromium

**[VERIFIED]** `PY tools/fixtures/check_pdfjs.py --pdfjs tmp/fx/pdfjs/node_modules/pdfjs-dist --only plan-arch-e-400dpi-jpeg.pdf --max-canvas-mp 1000` (forces the 19200 x 14400 page onto one canvas at full resolution):

```text
check_pdfjs.py: pdf.js 6.5.438 (build 0a4153349) in Chromium 158.0.8127.88; WebAssembly decoders on; fixtures in /home/user/pipe-takeoff/fixtures/generated
limits (from verify.py): mark centre 1.5 px, mean bias 0.4 px
FAIL plan-arch-e-400dpi-jpeg.pdf: 1 page(s)
       page 1: DCTDecode, 19200x14400 px @ 400 DPI, /Rotate 0; found 0 of 98 marks, max 0.000 px, rms 0.000, bias (+0.000, +0.000), fit scale +0 ppm
pdf.js files the page asked for: build/pdf.mjs, build/pdf.worker.mjs
PROBLEM: plan-arch-e-400dpi-jpeg.pdf page 1: the 19200x14400 canvas was not drawn (it reads back transparent); lower --max-canvas-mp
PROBLEM: plan-arch-e-400dpi-jpeg.pdf page 1: no mark found for 98 of 98 points, e.g. ['TOP1.0', 'TOP1.1', 'TOP1.2', 'TOP1.3']
RESULT: FAILED: 0 truth points on 1 pages measured under pdf.js; worst mark error 0.000 px (limit 1.5); 2 problem(s)
```

`page.render()` resolved without an exception, the browser console stayed empty, `canvas.width` and `canvas.height` still read 19200 and 14400, and every pixel read back was transparent black. The same helper on three canvas sizes **[VERIFIED]** (`node tools/fixtures/check_pdfjs_render.cjs ...` with a hand-written job file, `tmp/fx/ev-canvas-limit.txt`):

```text
pdf.js 6.5.438 (build 0a4153349) | Chromium 158.0.8127.88 | console messages: []
plan-arch-e-400dpi-jpeg.pdf    canvas 19200x14400 = 276.5 MP: render error None, smallest alpha on the sample lattice 0, non-white share 1.0000, grey values in two 81x81 windows: min 0 max 0
plan-arch-e-400dpi-jpeg.pdf    canvas 9600x7200 = 69.1 MP: render error None, smallest alpha on the sample lattice 255, non-white share 0.0121, grey values in two 81x81 windows: min 240 max 248
plan-arch-e-g4.pdf             canvas 14400x10800 = 155.5 MP: render error None, smallest alpha on the sample lattice 255, non-white share 0.0188, grey values in two 81x81 windows: min 0 max 255
```

So 69 and 155 megapixels draw, 276 does not, and nothing tells the caller. Where exactly the limit lies I did not measure. At half resolution the 276-megapixel page registers perfectly (98 marks, worst 0.035 px, section 7.5). `check_pdfjs.py` looks at the alpha channel to tell a drawn canvas from an undrawn one. **[UNVERIFIED]** whether Electron on Windows with a GPU behaves the same.

### 9.2 Renderers disagree about where an image's pixels go

**[VERIFIED]** `PY tools/fixtures/verify.py --require-all --splash -v` (72.7 s, one run), summarised by script over all 37 PDF pages that carry marks:

```text
pages measured under pdftoppm (Splash): 37
worst mark error: 1.355 px (plan-sideways.pdf page 1); pages over 1.5 px: 0; pages over 1.0 px: 28
worst mean bias: (+0.544, +0.417) px (set-12-sheets.pdf page 7); pages with |bias| over 0.40 px: 29
fitted stretch over the width, px: min -1.51, max 1.11; over the height: min -1.51, max 1.27
pages with a stretch between 0.8 and 1.2 px in both directions: 28; with a NEGATIVE stretch: 6 (plan-rotate-flag.pdf p1, set-12-sheets.pdf p8, mixed-orientation.pdf p3, mixed-orientation.pdf p4, mixed-orientation.pdf p5, mixed-orientation.pdf p6)
   other: plan-arch-d-jpeg.pdf page 1 7308x4963: stretch +0.99, -0.02; max 0.838; bias (+0.419, +0.002)
   other: set-12-sheets.pdf page 4 10800x7200: stretch +1.05, +1.27; max 1.191; bias (+0.420, +0.461)
   other: vector-cad.pdf page 1 10800x7200: stretch +0.04, +0.36; max 0.702; bias (+0.101, +0.325)
```

Poppler's Splash backend (`pdftoppm`) draws a W-pixel image across about W + 1 device pixels (W - 1 on pages with `/Rotate`), so marks drift by up to a pixel towards one corner and the mean error is about half a pixel. All points are still within the task's 1.5 px (worst 1.355 px), but 29 of 37 pages break my 0.40 px mean-error limit. MuPDF, poppler-cairo and pdf.js do not do this: MuPDF and poppler-cairo produce identical pixels on 35 of the 36 scanned pages (section 7.3), and pdf.js gives the same mark figures as MuPDF to three decimals on every 1-bit, JPEG and JPEG 2000 page (section 7.5). I therefore gate on MuPDF and poppler-cairo and report Splash for information. The fixture is not what is wrong here: three renderers out of four put the pixels where the PDF says.

Consequence for the product's tests: a registration tolerance tighter than about 1 px of native resolution is only meaningful after the app's own drawing path has been measured with these fixtures.

### 9.3 `ImageChops.invert` on a 1-bit image returned all white

G4 wants black-is-1 data, so the first version inverted the 1-bit page with `ImageChops.invert`. Every G4 page then came out solid black in every reader I tried (seen at the time; the cause is reproduced below). **[VERIFIED]** `PY tmp/fx/g4pol2.py` (Pillow 13.0.0): a 64 x 48 mode "1" image with a black rectangle, counted as (black, white) pixels before and after `ImageChops.invert`:

```text
bi (black, white): (189, 2883)
inv mode 1 (black, white): (0, 3072)
```

The inverse of an image with 189 black pixels came back with none. The generator now inverts through mode "L" with a lookup table, and the self-test has a G4 round trip ("ink stays ink").

### 9.4 Bicubic resampling moves things by 0.09 px

**[VERIFIED]** `PY tmp/fx/bicubic.py`: a linear ramp shifted by a known fraction of a pixel with `Image.transform`:

```text
Pillow 13.0.0
shift 0.00 px: value error at x=20 (ramp slope 4/px)  NEAREST +0.0000 (= +0.0000 px)  BILINEAR +0.0000 (= +0.0000 px)  BICUBIC +0.0000 (= +0.0000 px)
shift 0.25 px: value error at x=20 (ramp slope 4/px)  NEAREST -1.0000 (= -0.2500 px)  BILINEAR +0.0000 (= +0.0000 px)  BICUBIC +0.3750 (= +0.0938 px)
shift 0.50 px: value error at x=20 (ramp slope 4/px)  NEAREST +2.0000 (= +0.5000 px)  BILINEAR +0.0000 (= +0.0000 px)  BICUBIC +0.0000 (= +0.0000 px)
shift 0.75 px: value error at x=20 (ramp slope 4/px)  NEAREST +1.0000 (= +0.2500 px)  BILINEAR +0.0000 (= +0.0000 px)  BICUBIC -0.3750 (= -0.0938 px)
```

A linear ramp must come out exact under any correct interpolation. Bilinear does; Pillow 13.0.0's bicubic is off by the equivalent of 0.094 px at quarter-pixel phases. Small, but it is a systematic error in the thing every test measures, so the skew uses bilinear, and the self-test bounds the skew error (0.009 px measured).

### 9.5 MuPDF turns a truncated PDF into a blank page; so much for "it opened"

**[VERIFIED]** one command block, saved as `tmp/fx/ev-edge.txt`:

```text
== MuPDF (PyMuPDF 1.28.2) on the broken and encrypted files
truncated.pdf                opened: pages 1, is_repaired True, needs_pass False, encryption None, page 1 612 x 792 pt, darkest pixel at 72 DPI 255
not-a-pdf.pdf                FileDataError: Failed to open file 'fixtures/generated/not-a-pdf.pdf' as type pdf.
encrypted-owner.pdf          opened: pages 1, is_repaired False, needs_pass False, encryption Standard V4 R4 128-bit AES, page 1 792 x 612 pt, darkest pixel at 72 DPI 0
encrypted-user.pdf           opened: pages 1, is_repaired False, needs_pass True, encryption Standard V4 R4 128-bit AES, page 1 792 x 612 pt, darkest pixel at 72 DPI 0; authenticate('wrong') -> 0; authenticate('test') -> 2
encrypted-owner-rc4.pdf      opened: pages 1, is_repaired False, needs_pass False, encryption Standard V2 R3 128-bit RC4, page 1 792 x 612 pt, darkest pixel at 72 DPI 0
encrypted-owner-aes256.pdf   opened: pages 1, is_repaired False, needs_pass False, encryption Standard V5 R6 256-bit AES, page 1 792 x 612 pt, darkest pixel at 72 DPI 0
encrypted-user-aes256.pdf    opened: pages 1, is_repaired False, needs_pass True, encryption Standard V5 R6 256-bit AES, page 1 792 x 612 pt, darkest pixel at 72 DPI 0; authenticate('wrong') -> 0; authenticate('test') -> 2
plan.png                     MuPDF page 2592 x 1728 pt; image None x None px, xres None, yres None
plan-no-dpi.png              MuPDF page 1237.5 x 956.25 pt; image None x None px, xres None, yres None
plan.jpg                     MuPDF page 2613.24 x 1759.68 pt; image None x None px, xres None, yres None
plan-g4.tif                  MuPDF page 2627.76 x 1782 pt; image None x None px, xres None, yres None
== exit codes
truncated.pdf: pdfinfo exit 1, qpdf --check exit 2
not-a-pdf.pdf: pdfinfo exit 1, qpdf --check exit 2
quick-letter.pdf: pdfinfo exit 0, qpdf --check exit 0
encrypted-user.pdf: qpdf --requires-password exit 0; qpdf --show-encryption exit 0, stderr:
encrypted-owner.pdf: qpdf --requires-password exit 3; qpdf --show-encryption exit 0, stderr:
quick-letter.pdf: qpdf --requires-password exit 2; qpdf --show-encryption exit 0, stderr:
Incorrect password supplied
R = 4
P = -1028
== PNG pHYs
plan.png: pHYs 11811 x 11811 px per metre (unit 1) = 299.9994 DPI
quick-letter.png: pHYs 5906 x 5906 px per metre (unit 1) = 150.0124 DPI
plan-no-dpi.png: no pHYs chunk
== pdfimages -list
   1     0 image   10900  7351  gray    1   1  ccitt  no         3  0   300   300 80.7K 0.8%
   1     0 image   10863  7294  gray    1   1  jbig2  no         3  0   300   300 29.9K 0.3%
   1     0 image    7250  4876  gray    1   8  jpx    no         3  0   200   200 1381K 4.0%
   1     0 image    7308  4963  gray    1   8  jpeg   no         3  0   200   200 1434K 4.0%
   1     0 image    5400  3600  rgb     3   8  image  no         3  0   150   150  434K 0.8%
== pdffonts vector-cad.pdf
name                                 type              encoding         emb sub uni object ID
------------------------------------ ----------------- ---------------- --- --- --- ---------
Helvetica                            Type 1            WinAnsi          no  no  no       2  0
AAAAAA+BitstreamVeraSans-Roman       TrueType          WinAnsi          yes yes yes      8  0
AAAAAA+BitstreamVeraSans-Bold        TrueType          WinAnsi          yes yes yes     12  0
Helvetica-Bold                       Type 1            WinAnsi          no  no  no       3  0
== pdfinfo set-12-sheets.pdf | grep -E 'Pages|Page size|PDF version|Encrypted|Producer|CreationDate'
Producer:        pipe-takeoff fixture generator
Pages:           12
Encrypted:       no
Page size:       2592 x 1728 pts
PDF version:     1.4
(annotation: a Producer line, and no CreationDate or ModDate line)
== pdftocairo to stdout
TIFF: 8 bytes; PNG: 28030 bytes
```

Reading it:

- `truncated.pdf` (the first 5,880 of 10,692 bytes; cut inside the image stream): MuPDF opens it, says `is_repaired`, and returns one blank 612 x 792 pt page. `pdfinfo` exits 1, `qpdf --check` exits 2, and pdf.js raises `InvalidPDFException` (section 7.5). A program built on "did it open?" would show the estimator an empty sheet.
- `qpdf --show-encryption` exits 0 and prints "Incorrect password supplied" for a file it cannot open. `verify.py` uses `qpdf --requires-password` instead (exit 0 = password needed, 3 = encrypted but opens, 2 = not encrypted).
- A PNG stores resolution as whole pixels per metre, so 300 DPI is written as 11811 px/m = 299.9994 DPI and 150 DPI as 5906 px/m = 150.0124 DPI. MuPDF sizes `plan.png` as exactly 2592 x 1728 pt (it treats that as 300); for `plan-no-dpi.png` it assumes 96 DPI (1650 px become 1237.5 pt). Scale must never be derived from image resolution metadata.
- `pdftocairo -tiff` writing to standard output produces 8 bytes, not an image (PNG to standard output is fine). `verify.py` writes to a temporary file inside the fixture directory.
- The generator's PDFs carry a Producer string and no dates, which is one of the things that makes them reproducible.

### 9.6 AES-256 encryption cannot be made reproducible; 128-bit only with test switches

**[VERIFIED]** `PY tmp/fx/enc2.py` encrypts the same tiny PDF twice per algorithm with pikepdf 10.18.4 (`JobBuilder` with `static_id=True, static_aes_iv=True`) and compares sha256:

```text
aes256 ['33784bd71bdb', '8be9e803ce70'] DIFFERENT
aes128 ['349636bb7920', '349636bb7920'] identical
rc4-128 ['81aef61b7489', '81aef61b7489'] identical
```

The task's two encrypted fixtures are AES-128 and reproducible. The AES-256 extras are not, and say so in their truth files. The static switches are qpdf's test options and must never be used on a real document.

### 9.7 PyMuPDF 2.x is a different kind of dependency

**[VERIFIED]** `pip install --dry-run pymupdf` in a fresh Python 3.13 venv, last line:

```text
Would install PyYAML-6.0.5 flatbuffers-26.12.11 networkx-3.7 numpy-2.5.5 onnxruntime-1.32.0 packaging-26.4 protobuf-7.37.0 psutil-7.2.2 pymupdf-2.2 pymupdf4llm-2.2 pymupdf_layout-2.2 tabulate-0.10.0
```

The unpinned package is now 2.2 and brings onnxruntime, protobuf, networkx and a layout model. `requirements.txt` pins `pymupdf==1.28.2`, which has no dependencies. PyMuPDF is AGPL or commercial; here it is a development-time checker only and must not be imported by or shipped with the product.

### 9.8 My drawn-line check failed once; the check was wrong, not the fixture

When I added the drawn-line check, `vector-cad.pdf` failed it. **[VERIFIED]** the saved output of that run, `tmp/fx/verify-run2.txt`:

```text
         FAILED page 1 MuPDF render: every drawn line within 1.0 px of the straight line between its truth points: 1 of 70 are further off, worst RUN-5 R5.3-R5.4 at 1.086 px; [('RUN-5 R5.3-R5.4', 1.086)]
RESULT: 30 of 31 fixtures passed, 1 failed, 0 absent; 15653 checks; 3290 truth points measured; worst mark error 0.791 px (limit 1.5); 2714 drawn lines measured, worst offset 1.086 px (limit 1.0); 43.5 s
```

A 1.086 px offset against a 1.0 px limit. I did not raise the limit. A profile across that segment showed two strokes: the pipe line where it should be, and a grey ceiling-grid line 6.5 px beside it (the run is at y = 21.83 ft, a grid line at 22 ft), which pulled the centroid. The check now uses a measuring station only when exactly one stroke crosses it with paper on both sides. After that, 69 of 72 lines of that page are measured and the worst is 0.042 px. Limit unchanged.

### 9.9 The text read-back found a real error in a truth file

When I added the check that every text the vector truth claims is on the sheet can be extracted from the PDF, it failed: the truth's `notes` contained "VECTOR EXTRAS: 89456 ADDITIONAL LINE SEGMENTS", a line that existed only in the generator's data and was never drawn. Harmless in practice, but it was a truth file stating something false about its sheet, found by an independent read-back and by nothing else. Fixed in the generator (the count now lives in `vector.extraLineSegments`). **[VERIFIED]** at the time; visible today as the single change of `vector-cad.pdf.truth.json` between runs 6 and 7 in section 5.3. The failing output itself was not kept.

### 9.10 Smaller things

- **Pillow's own G4 TIFFs are awkward.** **[VERIFIED]** `PY tmp/fx/tiffstrips.py` on a 7200 x 10800 1-bit page, three repetitions:

```text
image (7200, 10800) 1
default tags                                              73,944 bytes, strips  150, photometric 1, save s min 0.12 / median 0.12, re-read by Pillow equals the source: True
RowsPerStrip = height (tag 278)                           64,818 bytes, strips    1, photometric 1, save s min 0.12 / median 0.12, re-read by Pillow equals the source: True
Photometric WhiteIsZero (tag 262 = 0) + RowsPerStrip      61,206 bytes, strips    1, photometric 0, save s min 4.51 / median 4.51, re-read by Pillow equals the source: True
```

  By default the page is cut into 150 strips, and asking Pillow for the WhiteIsZero photometric that G4 readers expect makes saving 37 times slower (4.5 s against 0.12 s). The generator takes the single G4 strip from a one-strip Pillow TIFF and puts it into its own PDF or TIFF container.
- **The first mark stamper was not good enough.** Drawing the marks with Pillow at 4x supersampling put their measured centre 0.14 to 0.18 px from the truth; the stamper now computes exact area coverage and is at 0.013 px (self-test, section 7.4). **[VERIFIED]** at the time; the old stamper no longer exists, so the 0.14 to 0.18 figure cannot be reproduced now.
- **Some sheet variants did not build** ("building too shallow" for the corridor) until the corridor was tied to grid lines. **[VERIFIED]** now: `PY tmp/fx/allplans.py` builds all 27 distinct sheets used by the 31 fixtures, 0 fail (`tmp/fx/ev-allplans.txt`).
- **The manifest named its libraries misleadingly**: Pillow reports "libjpeg 6.2" and "zlib 1.3" where the wheel really contains libjpeg-turbo 3.2.0 and zlib-ng 2.3.3. The manifest now records both.
- **The system Python would have generated with different libraries** (Pillow 13.0.0.post1) without complaint. `generate.py` now compares every installed version with `requirements.txt` first (output in section 7.6).
- **`jbig2enc` wrote its temporary file into `/tmp`**, against the repository rule; it now uses a folder inside the output directory. `plan-jbig2.pdf` stayed byte-identical.
- **`verify.py --no-poppler` crashed on the broken fixtures when poppler was absent** (an unguarded `pdfinfo` call). Fixed; verified with an empty PATH (section 7.6).
- `/usr/bin/time` does not exist in this container; timings use bash's `time` and `resource.getrusage`.

## 10. How the truth is kept right

The measures, in the order in which they catch things:

1. **Truth is computed, never detected.** Every coordinate is the model coordinate pushed through the affine the scan code returned. No truth value comes from looking at pixels.
2. **The transform is asserted before writing.** `build.py` refuses to write a file unless the feet-to-pixel transform is a pure rotation plus uniform scale at the true scale, every distance recomputed from the coordinates about to be published equals the model distance to 1 part in 10^9, and every mark, measured in the pixels about to be encoded, is within 1.0 px of its truth.
3. **Library conventions are measured, not assumed** (`--selftest`, every run).
4. **Independent decoders measure every mark** in the finished file: MuPDF and poppler-cairo for PDFs, MuPDF and ImageMagick for images, the raw embedded image as well as the displayed page (which separates "the image is right" from "the page geometry is right").
5. **Averages catch what the per-point limit hides.** A half-pixel convention slip is 0.5 px on every point, far below 1.5 px; the mean-error limit of 0.40 px catches it. Likewise the best-fit scale and rotation.
6. **Two rasterisers are checked against each other.** Marks and ordinary lines are drawn by different code; the drawn-line check measures 2,713 lines against the truth points at their ends.
7. **The arithmetic is cross-checked four ways** (points, pixels, fractions, feet), and labels are parsed back from text to feet.
8. **What a fixture is supposed to be is written down twice**: in the generator's catalogue and, separately and by hand, in `verify.py`'s `SPEC` table.
9. **The checker is itself tested** (`--mutation-test`).
10. **A third renderer, the one the app will use**, agrees (`check_pdfjs.py`).

## 11. Limits, and what is not verified

Detection limits of the checks **[VERIFIED]** by the mutation test where a figure is given there, otherwise derived from the measured noise:

- A single wrong truth point is certain to be caught by the mark check only above about 2.3 px in 1-bit fixtures (the 1.5 px limit plus up to 0.79 px of threshold noise) and about 1.6 px in grey ones. Below about 0.7 px it cannot be caught by the mark check at all. The drawn-line check narrows that for run vertices and dimension ends (1.0 px limit, measured noise up to 0.43 px). A 2 px error in one point is caught (mutation test).
- Errors common to all points of a page are caught much earlier: 0.5 px of shift (mutation test), 0.3 % of scale and 0.15 degree of rotation on the letter page (mutation test). On the letter page a scale error below about 0.07 % (0.5 px over 700 px) is invisible to the pixel checks.
- The task's 1.5 px limit is loose compared with what was measured (0.79 px worst, 0.09 px on grey pages). I kept it as given and added the tighter averaged checks instead of tightening it on my own authority.

Not verified at all **[UNVERIFIED]**:

1. Anything on Windows: generating, verifying, or the bytes produced there.
2. The fixtures in the app: no product code reads them yet. In particular that `xFrac x level-0 width` is the app's sheet-pixel convention.
3. pdf.js beyond one canvas at one scale in headless Chromium on Linux (section 7.5).
4. Real-scan defects: curl, different horizontal and vertical scale, uneven feed. Not simulated.
5. What the text in the raster fixtures says (not read back by a program).
6. The descriptive `scan` fields in the truth (speckle density, blur radius, tones, JPEG quality): they are what the generator was asked to do; only the geometry is checked from the pixels.
7. JPEG 2000 against a decoder that is not OpenJPEG.
8. Reproducible bytes on another machine or with other wheel builds.
9. Whether the 1-bit fixtures resemble what the estimator's real scanner produces (threshold, speckle size, line weight after scanning). I have no real scan to compare with.
10. Speckle never falls inside a mark's white disc. Real dirt does. A test that finds marks in these fixtures has an easier job than on paper.

## 12. Recommendations

1. **Adopt `tools/fixtures/` as the test infrastructure as it stands, and make `generate.py`, `verify.py --require-all` and `verify.py --mutation-test` a gate before any accuracy test is believed.** 31 of 31 fixtures pass 15,779 checks; the whole gate costs about 100 s (54 s + 44 s + 2.4 s; the mutation test took 2.3, 2.4 and 2.4 s in three runs).
2. **Use the quick set for tests that run on every change and the full set before a checkpoint.** Quick: 15 fixtures, 1.1 s to generate, 2.4 s to verify, about 127 MB peak. Full: 54 s, 44 s, 2.1 GB peak.
3. **In accuracy tests, feed the truth coordinates in directly (`xFrac x level-0 size`); do not find marks in screenshots for length tests.** The truth is self-consistent to 0.0000039 %, so the fixture adds nothing to the planned "0.1 % + 0.5 in" budget; whatever error such a test shows is the product's. Mark-finding is for registration tests only, where 1-bit pages limit it to about 0.8 px per mark.
4. **Never put a whole large page on one canvas, and make the raster path check that what it drew is not empty.** The 276-megapixel page on one canvas gave a transparent canvas with no error in Chromium 158 (section 9.1); 155 megapixels worked. `plan-arch-e-400dpi-jpeg.pdf` is the regression fixture for this.
5. **Port `check_pdfjs.py`'s idea into the app's own test suite against the tile pipeline before trusting any registration tolerance under 1 px.** One renderer out of four tested here (Splash) is off by a pixel; pdf.js on a single canvas is not, and the tile path is unmeasured.
6. **Treat "opened without error" as insufficient.** MuPDF returns a blank page for `truncated.pdf`; pdf.js 6.5.438 raises `InvalidPDFException` for it and `PasswordException` for `encrypted-user.pdf`. The import tests should assert those two outcomes with these fixtures, so that a pdf.js upgrade that starts "repairing" is noticed.
7. **Never derive scale from resolution metadata; calibration on a dimension is the only source.** PNG cannot state 300 DPI exactly (299.9994), a file with none gets 96 from MuPDF, and `plan-half-size.pdf` shows a title block that is wrong by a factor of two.
8. **Keep PyMuPDF at 1.28.2, development-only, never in the product.** 2.2 drags in onnxruntime and ten other packages, and the licence is AGPL.
9. **Generate and verify the fixtures on Linux and hand the folder to Windows test jobs with the manifest's sha256 values, rather than generating on Windows.** 61 of 64 files are byte-identical here; nothing was run on Windows, and `plan-jbig2.pdf` needs the `jbig2` program, which I only know as an Ubuntu package.
10. **Get one real scanned sheet with known dimensions from the user and add it as a hand-measured fixture.** Everything here is synthetic and geometrically perfect apart from skew; the spec's phase gate asks for a real sheet anyway.

## 13. Things I changed outside my folders, and housekeeping

- System packages. I ran `apt-get update` and one install command. **[VERIFIED]** the first entry of `/var/log/apt/history.log` (the later entries in that file, for wine and x11-utils, are not mine):

```text
Start-Date: 2026-12-17  20:19:20
Commandline: apt-get install -y --no-install-recommends jbig2 libtiff-tools libopenjp2-tools qpdf
Install: jbig2:amd64 (0.29-2.1build1), libopenjp2-tools:amd64 (2.5.0-2ubuntu0.6), libqpdf29t64:amd64 (11.9.0-1.1ubuntu0.1, automatic), qpdf:amd64 (11.9.0-1.1ubuntu0.1), liblept5:amd64 (1.82.0-3build4, automatic), libtiff-tools:amd64 (4.5.1+git230720-4ubuntu2.7), minisat:amd64 (1:2.2.1-8build1, automatic), libjbig2enc0t64:amd64 (0.29-2.1build1, automatic), link-grammar-dictionaries-en:amd64 (5.12.3~dfsg-1build3, automatic)
Upgrade: libtiff6:amd64 (4.5.1+git230720-4ubuntu2.5, 4.5.1+git230720-4ubuntu2.7), libopenjp2-7:amd64 (2.5.0-2ubuntu0.5, 2.5.0-2ubuntu0.6)
```

  So besides the four packages I asked for (`jbig2`, `libtiff-tools`, `libopenjp2-tools`, `qpdf`), apt installed five dependencies (`libjbig2enc0t64`, `liblept5`, `libqpdf29t64`, `minisat`, `link-grammar-dictionaries-en`) and **upgraded two shared libraries that other programs on this machine use: `libtiff6` (ubuntu2.5 to ubuntu2.7) and `libopenjp2-7` (ubuntu0.5 to ubuntu0.6)**. `poppler-utils` and `imagemagick` were already installed. `libopenjp2-tools` turned out not to be needed by anything here.
- `pdfjs-dist` 6.5.438 was installed into `tmp/fx/pdfjs/node_modules` for section 7.5 and removed again; `package.json` and `package-lock.json` are still in `tmp/fx/pdfjs/`. To repeat section 7.5: `cd tmp/fx/pdfjs && npm ci`, then the command given there.
- No file of another agent was touched; no commit was made; `CLAUDE.md`, `docs/SPEC.md` and `docs/DIRECTION.md` were not modified.
- No background process was started at any point. The pdf.js helper starts a local HTTP server and a browser inside its own process and closes both before it exits.

## 14. Reproducing this report

```sh
python3.13 -m venv tools/fixtures/.venv
tools/fixtures/.venv/bin/pip install -r tools/fixtures/requirements.txt
apt-get update && apt-get install -y jbig2 poppler-utils qpdf libtiff-tools imagemagick

PY=tools/fixtures/.venv/bin/python
$PY tools/fixtures/generate.py --selftest          # section 7.4, second block
$PY tools/fixtures/generate.py                     # section 5.1
$PY tools/fixtures/verify.py --require-all         # section 7.3
$PY tools/fixtures/verify.py --require-all -v      # per-page measurements
$PY tools/fixtures/verify.py --mutation-test       # section 7.4
$PY tools/fixtures/verify.py --require-all --splash -v   # section 9.2
$PY tools/fixtures/check_pdfjs.py --pdfjs DIR      # section 7.5; DIR = an installed pdfjs-dist
```

Saved outputs quoted in this report, all under the git-ignored `tmp/fx/`: `final-generate.txt`, `final-selftest.txt`, `final-mutation.txt`, `verify-final-1..3.txt` and `.json`, `verify-final-verbose.txt`, `verify-run2.txt`, `check-pdfjs-final.txt`, `check-pdfjs-nowasm.txt`, `check-pdfjs-e400-native.txt`, `check-pdfjs-mutation.txt`, `timings.md`, `det/run1..9.sha256`, `det/run1..8.log.json`, `versions.txt`, and the `ev-*.txt` files (`aggregate`, `allplans`, `apt`, `bicubic`, `canvas-limit`, `determinism`, `edge`, `encdet`, `encodings`, `invert`, `labelpos`, `modes`, `peak`, `pymupdf2`, `render-times`, `splash-all`, `splash-summary`, `textcompare`, `tiffstrips`, `wrapper`), with the scripts that produced them.
