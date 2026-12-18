# Spike: PDF and image rasterizing for the tile pipeline

Date: 2026-12-17. Machine: the Linux build container (4 cores, 15 GB, no GPU; canvas is
software-only, see `results/q00-probe.json`). Everything below ran in **Chromium 158.0.8127.88**
(Playwright's `chromium` channel, `--headless=new`, `--no-sandbox`) loading pages from a tiny
local HTTP server. **Nothing here ran on Windows, in Electron, or on a GPU.**

Spike folder: `spikes/pdf-raster/` (scripts in `exp/`, shared code in `lib/` and `web/`, raw
results in `results/*.json`, image crops in `results/crops/`). Generated test inputs live in the
git-ignored `spikes/pdf-raster/tmp/gen/`.

Versions used (read from the installed packages, not from memory):

| Package | Version | Role |
|---|---|---|
| pdfjs-dist | 6.5.438 (= npm `latest` on 2026-12-17) | PDF parse + render |
| utif2 | 4.1.0 | TIFF decode (CCITT G4) |
| @hyzyla/pdfium | 3.0.1 | Brief comparison only (Q11) |
| Chromium (Playwright) | 158.0.8127.88 | Browser engine |
| Node | 22.23.5 | Test driver |

This spike was resumed from an earlier, interrupted agent. Its harness (`lib/`, `web/`) and its
Q3 results (`q03-regions-w1.json`, `q03b-scales-rotation.json`) were read, the code checked, and
reused; everything else below was measured in this session. Every timing row is at least 3 runs
in a **fresh browser per run**; "a/b" means **min/median**. Memory is Linux RSS from `/proc`,
sampled every 50 ms: "renderer" = the renderer process that holds the page and all its workers,
"total" = the whole browser process tree (an idle browser is already ~650-760 MB total here).
JS-heap numbers are not available inside workers (`performance.memory` is undefined there,
VERIFIED in `q00-probe.json`), so renderer RSS is the memory figure throughout.

Labels: **VERIFIED** = ran here, command and output given. **UNVERIFIED** = belief, reading of
source code, or extrapolation.

---

## 0. Bottom line

1. **pdf.js 6.5.438 is good enough to be the rasterizer**, on condition that it runs **entirely
   inside a dedicated Web Worker on OffscreenCanvas** and renders **4096 px blocks** that are cut
   into 512 px tiles. On every fixture encoding, a 36x24 in or 48x36 in page is fully tiled at
   300 DPI in 0.5-2.9 s after the first decode (VERIFIED, Q2), the main thread shows no long
   tasks while that happens (VERIFIED, Q4), and every truth mark lands within **0.66 px** in the
   stored, decoded tiles (VERIFIED, Q3).
2. It has **four quiet failure modes** the app must guard against itself, because pdf.js only
   logs a console warning: a missing `wasm/` folder makes **G4, JBIG2 and JPX pages render
   blank**; a canvas over 268,435,456 px renders **transparent**; images over about 268 MP are
   **silently down-sampled** inside pdf.js; `maxImageSize` **silently removes** an image. All
   four were reproduced (Q1, Q5).
3. Rendering one tile per pdf.js call is a trap: pdf.js re-draws the whole page image or the whole
   operator list on every call, so JPEG pages cost ~41 ms and vector pages ~120 ms **per tile**
   (13.7 s and 39.6 s per page). Rendering 4096 px blocks brings that to 1.2 s and 1.25 s
   (VERIFIED).

---

## 1. Q1 - set-up, asset folders, and what breaks without them

### How pdf.js 6.5.438 is set up (read from `types/src/display/api.d.ts` and `build/pdf.mjs`)

- `build/pdf.mjs` (API) + `build/pdf.worker.mjs` (parser/decoder worker). **New in 6.x:**
  `build/pdf.renderer.mjs`, a "renderer worker" enabled by `GlobalWorkerOptions.rendererSrc`;
  the canvas drawing then happens in that worker and frames come back as ImageBitmaps
  (`RendererWorker`, `WorkerRenderTask.drawFrame`). It is disabled when `canvasContext` is passed
  instead of `canvas`, when `ownerDocument` is not the page's document, or when there is no
  `document.fonts`, so it cannot be used from inside our own worker.
- `getDocument()` options that exist and matter: `wasmUrl`, `useWasm` (default true),
  `cMapUrl`/`cMapPacked`, `standardFontDataUrl`, `useSystemFonts` (default true on the web),
  `iccUrl`, `maxImageSize` (default -1), `canvasMaxAreaInBytes` (default -1 = "guess"),
  `isOffscreenCanvasSupported`, `isImageDecoderSupported`, `enableHWA` (default false),
  `disableRange`/`disableStream`/`disableAutoFetch`, `range` (custom `PDFDataRangeTransport`),
  `rangeChunkSize` (default 65536), `stopAtErrors`, `CanvasFactory`, `FilterFactory`,
  `ownerDocument`, `disableWorkerRendering`, `password`.
- `render()` takes `{ canvas, viewport, transform, background, intent, recordOperations,
  operationsFilter, partialFrames, ... }`. `canvasContext` is the legacy form.
- Asset folders in the package: `cmaps/` (169 files, 1.7 MB), `standard_fonts/` (820 KB),
  `wasm/` (1.4 MB: `jbig2.wasm`, `openjpeg.wasm`, `qcms_bg.wasm`, `quickjs-eval.*`, and
  `jbig2_nowasm_fallback.js`, `openjpeg_nowasm_fallback.js`), `iccs/` (24 KB,
  `CGATS001Compat-v2-micro.icc`).

### Withholding test (VERIFIED)

Command: `node exp/q01-assets.cjs w1` and `node exp/q01-assets.cjs main` (results
`results/q01-assets-{w1,main}.json`). The server answers 404 for a withheld folder; each render is
compared pixel by pixel with the all-assets render. Fixtures: vector-cad (non-embedded Helvetica +
embedded TrueType), plan-jbig2, plan-jpx, plan-arch-d-jpeg, plan-arch-d-g4, plus a hand-made
`tmp/gen/asset-probe.pdf` (`exp/make-asset-probe-pdf.cjs`: DeviceCMYK image, non-embedded CID font
through the `UniJIS-UCS2-H` CMap, Helvetica, UserUnit 2, page label "AP-7"). Results were the same
on the main thread and in the worker.

| Withheld | What was requested | Result |
|---|---|---|
| nothing | `pdf.worker.mjs`, `wasm/jbig2.wasm`, `wasm/openjpeg.wasm`, `wasm/qcms_bg.wasm`, `iccs/CGATS001Compat-v2-micro.icc`, `cmaps/UniJIS-UCS2-H.bcmap`, `cmaps/Adobe-Japan1-UCS2.bcmap` | reference |
| `wasm/` | the three .wasm files and both `*_nowasm_fallback.js` -> 404 | **G4, JBIG2 and JPX pages render completely blank** (0 dark pixels), **no exception**, only console warnings ("JBig2 failed to initialize", "OpenJPEG failed to initialize"). The G4 page also goes blank, so CCITT decoding evidently depends on the wasm module in this version (inference: only `jbig2.wasm`, `openjpeg.wasm` and `qcms_bg.wasm` were requested). CMYK colours shift by up to 20/255. JPEG, Flate and vector pages are unaffected. |
| only the `.wasm` binaries (fallback .js present) | fallback JS used | pixel-identical output, but JBIG2 first render 953 -> 1756 ms and JPX 1106 -> 6472 ms |
| `useWasm: false` | fallback JS used | same as above (identical pixels, JPX ~6x slower) |
| `cmaps/` | `UniJIS-UCS2-H.bcmap` -> 404 | the CID-font text line is missing (25,203 px differ); everything else identical; warning only |
| `standard_fonts/` | nothing (never requested with default `useSystemFonts: true`) | no difference on this Linux box: non-embedded Helvetica is drawn with a **system** font |
| `standard_fonts/` with `useSystemFonts: false` | `LiberationSans-Regular.ttf`, `-Bold.ttf` | with the files present, Helvetica is drawn from the bundled Liberation fonts (7,127 px differ from the system-font render); with them withheld the output fell back to the same pixels as the system-font render |
| `iccs/` | `CGATS001Compat-v2-micro.icc` -> 404 | "CMYK fallback: DeviceCMYK", CMYK colours off by up to 20/255 |
| all URL options omitted | pdf.js asks for `nulljbig2.wasm` etc. relative to the build folder | same as withholding everything: **G4/JBIG2/JPX blank, silently** |
| `pdf.worker.mjs` (main-thread set-up) | 404 | `getDocument` rejects: `Error: Setting up fake worker failed: "Failed to fetch dynamically imported module ..."` |
| `pdf.worker.mjs` (our worker set-up) | 404 | **hangs forever**: no error reaches the caller (60 s harness timeout). The app must put a timeout on open. |

**Must ship (offline):** `build/pdf.mjs`, `build/pdf.worker.mjs`, all of `wasm/` (binaries *and*
the two fallback .js files), `cmaps/`, `standard_fonts/`, `iccs/`. `build/pdf.renderer.mjs`,
`build/pdf.sandbox.mjs`, `legacy/`, `web/`, `image_decoders/` are not needed by the recommended
design (UNVERIFIED that nothing else references them at run time; nothing else was requested in
any run).

Recommendation: pass all four URL options explicitly, set `useSystemFonts: false` so text looks
the same on every machine (UNVERIFIED on Windows), and run a **start-up self-test** that renders a
tiny bundled G4 + JBIG2 + JPX canary page and checks it is not blank.

---

## 2. Q2 - per-encoding timings and memory (VERIFIED)

Command: `node exp/q02-timings.cjs 3` (results `results/q02-timings-w1-b4096.json`, log
`q02-timings-w1.log`). Set-up: pdf.js display layer in our own worker (`w1`), pdf.js parse worker
nested inside it, 300 DPI level 0, tiles 512 px rendered in 4096 px blocks, PNG encoded via
`OffscreenCanvas.convertToBlob`. Order per run: open -> 256 px thumbnail -> 2048 px overview ->
2048x2048 region at 300 DPI (first, then repeat) -> whole level 0 tiled -> close -> reopen ->
2048 region "cold" (no thumbnail first).

| Fixture | Level 0 @300 | open ms | thumb 256 ms (includes first decode) | overview 2048 ms | region 2048 cold ms | region repeat ms | tile whole page ms | tiles | PNG MB | peak renderer MB | peak total MB |
|---|---|---|---|---|---|---|---|---|---|---|---|
| arch D G4 (36x24, 300 dpi) | 10900x7351 | 60/61 | 695/712 | 187/192 | 489/494 | 5/6 | 504/528 | 330 | 2.5 | 1084/1123 | 1732/1770 |
| arch D JPEG (200 dpi) | 10962x7445 | 62/64 | 344/345 | 99/99 | 264/264 | 46/48 | 1135/1154 | 330 | 24.1 | 810/811 | 1462/1463 |
| JBIG2 (300 dpi) | 10863x7294 | 60/61 | 991/1026 | 186/188 | 787/793 | 5/5 | 493/507 | 330 | 2.4 | 1196/1196 | 1843/1844 |
| JPX (200 dpi) | 10875x7314 | 62/62 | 1156/1166 | 61/67 | 1027/1096 | 6/6 | 904/911 | 330 | 23.0 | 738/755 | 1388/1405 |
| Flate RGB (150 dpi) | 10800x7200 | 60/62 | 266/266 | 41/41 | 207/210 | 5/6 | 519/525 | 330 | 2.7 | 434/435 | 1083/1083 |
| vector CAD (181,924 path ops) | 10800x7200 | 60/62 | 555/556 | 222/265 | 515/522 | 143/156 | 1446/1538 | 330 | 3.6 | 759/790 | 1410/1442 |
| arch E G4 (48x36, 300 dpi) | 14400x10800 | 58/60 | 1315/1357 | 324/326 | 934/965 | 6/6 | 950/978 | 638 | 4.5 | 2047/2063 | 2693/2712 |
| arch E JPEG 400 dpi (276 MP) | 14400x10800 | 66/67 | 2716/2772 | 297/313 | 2488/2499 | 80/84 | 2842/2844 | 638 | 56.7 | 1444/1464 | 2091/2112 |

Observations (VERIFIED from the same data):
- The first render of a scanned page costs one full decode of the page image (0.27-2.7 s); after
  that pdf.js keeps the decoded image and region renders of a bilevel page cost ~5 ms.
  Image-dominated pages: the cost of a later region render is a constant per render call
  (JPEG ~45-90 ms), not proportional to the region size.
- **Peak memory comes from the first decode, not from tiling**: renderer peak during the thumbnail
  step was 2,139 MB for the 48x36 G4 page versus 835 MB during tiling. After `doc.destroy()` the
  browser returned to within ~40 MB of baseline for most fixtures.
- Per-tile versus block rendering (`node exp/x-explore.cjs w1 <fixture> 300 '{}' blocks`, 1 run each,
  plus `q03-regions-w1.json`): per-tile renders tiled the JPEG page in 13.7 s and the vector page in
  39.6 s; 2048 px blocks 1.8 s and 3.9 s; **4096 px blocks 1.2 s and 1.25 s**; 8192 px blocks were
  slower again on the G4 page (599 vs 519 ms) and use more memory.

## 3. Q3 - region rendering, alignment, /Rotate

### The correct call (VERIFIED identical results both ways)

```js
const viewport = page.getViewport({ scale });             // scale = device px per PDF point; /Rotate and UserUnit applied by pdf.js
await page.render({ canvas, viewport,                     // canvas is w x h (OffscreenCanvas)
                    transform: [1, 0, 0, 1, -x, -y] }).promise;
// equivalent: page.getViewport({ scale, offsetX: -x, offsetY: -y }) and no transform
```

Level size = `Math.round(viewport.width) x Math.round(viewport.height)`. **Pin this rounding and
store level-0 width and height on the sheet**: PDFium rounds the same page to 7350 rows where
pdf.js gives 7351 (VERIFIED, Q11).

### Alignment against ground truth

Earlier agent (re-read and kept): `node exp/q03-regions.cjs w1`, `node exp/q03b-scales-rotation.cjs`.
- Tiles assembled from per-tile renders are **bit-identical** to a whole-page render when the render
  scale is the image's native resolution or an integer ratio of it (G4, JBIG2, Flate, sideways,
  rotate-flag, half-size, arch E G4: 0 differing pixels of 80-155 M). At non-integer ratios
  (200 dpi JPEG/JPX drawn at 300 dpi, ratio 1.5) tiles differ from the whole render in 3-4 % of
  pixels, by up to 145-179 grey levels, because the image filtering depends on the destination
  clip; the marks still land within 0.55 px.
- Fixture-agent check reproduced: whole-canvas pdf.js marks match `docs/spikes/fixtures.md`
  (e.g. arch D G4 worst 0.437 px), which validates the JavaScript port of the mark finder
  (`lib/marks.cjs`).

This session, the **recommended pipeline** end to end (4096 blocks -> 512 tiles -> WebP lossless
-> decode -> reassemble -> find marks): `node exp/q03c-blocks-marks.cjs` (`results/q03c-blocks-marks.json`):

| Fixture | Level 0 | marks found | worst px | rms | mean bias (x, y) px |
|---|---|---|---|---|---|
| arch D G4 | 10900x7351 | 84/84 | 0.437 | 0.229 | -0.011, 0.003 |
| arch D JPEG (200 dpi, x1.5) | 10962x7445 | 84/84 | 0.403 | 0.273 | **-0.214**, -0.010 |
| JBIG2 | 10863x7294 | 84/84 | 0.423 | 0.235 | -0.003, -0.025 |
| JPX (200 dpi, x1.5) | 10875x7314 | 84/84 | 0.531 | 0.375 | **-0.233, 0.259** |
| Flate RGB (150 dpi, x2) | 10800x7200 | 84/84 | 0.124 | 0.067 | -0.015, 0.008 |
| vector CAD | 10800x7200 | 84/84 | 0.008 | 0.002 | 0, 0 |
| sideways | 7200x10800 | 84/84 | 0.401 | 0.132 | -0.003, -0.021 |
| rotate-flag (/Rotate 90) | 7200x10800 | 84/84 | 0.401 | 0.132 | -0.003, -0.021 |
| half-size | 5400x3600 | 84/84 | 0.299 | 0.170 | 0.039, -0.020 |
| arch E G4 | 14400x10800 | 98/98 | 0.486 | 0.137 | -0.041, 0.004 |
| arch E JPEG 400 dpi (x0.75) | 14400x10800 | 98/98 | 0.607 | 0.416 | **-0.195, 0.326** |
| quick-letter skew | 3346x2608 | 49/49 | 0.663 | 0.406 | 0.041, -0.077 |

All within the 1 px requirement. Note the **systematic 0.2-0.33 px shift** whenever the image is
resampled by a non-integer ratio; at ratio 1 (or 2) there is none. That is one reason for the base
DPI rule in section 12.

/Rotate (VERIFIED, earlier agent, `q03b-scales-rotation.json`): `plan-rotate-flag.pdf` (/Rotate 90)
rendered at 300 DPI is **pixel-identical** to `plan-sideways.pdf` (77.76 M pixels, 0 differ).
All 6 pages of `mixed-orientation.pdf` (/Rotate 0, 90, 180, 270) and all 12 pages of
`set-12-sheets.pdf` measured through tiles: every mark found, worst 0.707 px. pdf.js applies
/Rotate inside `getViewport`, so level 0 is the page "as a correct viewer displays it", which
matches ARCHITECTURE.md section 8.

## 4. Q4 - off the UI thread (VERIFIED)

**Yes**: the whole pdf.js display layer runs inside a dedicated module worker in Chromium 158,
rendering onto OffscreenCanvas, for scanned pages and for the vector page with non-embedded and
embedded fonts. Needed in that worker (all in `web/raster-core.mjs`): a URL object for `url`
(string URLs are resolved against `window.location`), `useWorkerFetch: true`,
`ownerDocument: self` (gives pdf.js `self.fonts` for FontFace loading), a `CanvasFactory` built on
OffscreenCanvas, a `FilterFactory` that returns `'none'` (no SVG filters without a DOM), and the
pdf.js parse worker created by us as a nested module worker and passed as
`new PDFWorker({ port })`.

Command: `node exp/q04-offthread.cjs 3` (`results/q04-offthread.json`). Same work in three set-ups:
`main` = pdf.js on the page's main thread (parsing in pdf.js's worker); `renderer` = the same plus
pdf.js 6.5's built-in renderer worker (`isWorkerRendering` reported `true`); `w1` = everything in
our worker. Work: open, thumbnail, overview, whole page tiled at 300 DPI. Main-thread monitor:
Long Tasks API, rAF gaps, 10 ms timer lag. Idle baseline (3 runs, nothing happening): 0 long tasks,
rAF gap max 16.9-18.1 ms.

| Fixture / set-up | total ms | tiling ms | longest task ms | long-task total ms | worst rAF gap ms | frames > 50 ms | peak total MB |
|---|---|---|---|---|---|---|---|
| arch E G4 / main | 12474/12533 | 10689/10709 | 373/375 | 742/748 | 374/376 | 2/2 | 2694/2733 |
| arch E G4 / renderer | 13871/14007 | 10991/11008 | 727/754 | 754/763 | 730/755 | 2/2 | 3058/3143 |
| arch E G4 / **w1** | **2683/2698** | **943/967** | **0/0** | 0/0 | 17/18 | 0/0 | 2691/2752 |
| arch E JPEG 400 / main | 14864/14873 | 11680/11708 | 300/310 | 1685/1707 | 301/310 | 14/14 | 1761/1803 |
| arch E JPEG 400 / renderer | 15008/15198 | 12011/12059 | 0/0 | 0/0 | 42/46 | 0/0 | 1802/1813 |
| arch E JPEG 400 / **w1** | **5866/5882** | **2715/2865** | **0/0** | 0/0 | 24/40 | 0/0 | 1754/1765 |
| vector / main | 7523/7728 | 6636/6672 | 0/57 | 0/57 | 52/63 | 1/2 | 1430/1431 |
| vector / renderer | 7952/7962 | 6722/6723 | 50/66 | 50/66 | 70/72 | 2/3 | 1536/1583 |
| vector / **w1** | **2418/2548** | **1427/1569** | **0/0** | 0/0 | 19/20 | 0/0 | 1378/1380 |

The first `w1` run of each fixture had one 65-74 ms long task (the max over 3 runs, shown as 0 in
min/median); the other two runs had none. Output is the same picture in all three set-ups: the
2048 px overview and a 2048 px region of the title-block corner (text from both fonts) were
compared byte for byte against `main`: **0 pixels differ** in every case.

Why is tiling 4-11x slower on the main thread here? UNVERIFIED: canvases created on the main
thread are GPU-backed by default, and "GPU" in this container is SwiftShader (software Vulkan); a
real Windows GPU may narrow the gap. The responsiveness result does not depend on that: in `w1`
the UI thread does nothing but receive finished tiles.

pdf.js's built-in renderer worker is **not** the answer: it still decodes/handles frames on the
main thread (727-763 ms long task on the G4 page) and cannot be used from our own worker.

Limitation (UNVERIFIED in effect): with the null `FilterFactory`, PDF transfer functions,
luminosity soft masks and knockout groups are not applied in the worker. None of the fixtures uses
them; a real CAD-plotted set might.

## 5. Q5 - limits and the 276 MP page

Command: `node exp/q05-limits.cjs` (`results/q05-limits.json`), `node exp/q05b-image-decode-cap.cjs`.

Canvas caps (VERIFIED, identical in worker and on main): an OffscreenCanvas works up to
**268,435,456 px area** (16384x16384, 32767x8192, 23170x11585 all fine) and 32767 px per side.
At 16384x16385, 19200x14400, 20000x14000, 24000x12000 `getContext('2d')` still succeeds but
**drawing does nothing and pixels read back transparent (0,0,0,0), with no error**.

The 276 MP fixture (19200x14400 JPEG, 400 dpi) with default options:
- whole page on one canvas at 400 DPI: returns after 2 ms, **100 % transparent**, no error
  (the fixture agent saw the same in the main thread).
- whole page on one canvas at 300 DPI (14400x10800 = 155.5 MP): fine, 541 ms.
- tiles at native 400 DPI (one render call per tile, the slow method): 1102 tiles, 81.6 s,
  all 98 marks found, worst 0.078 px.
- **pdf.js down-samples the image** (strong evidence, not a direct read of the decoded size):
  with `canvasMaxAreaInBytes = 4*300e6` (forces "no resize") the 400 DPI tiles are 119.8 MB and
  a 2048 px region has 1.31 % mid-grey pixels; with defaults the tiles are 63.0 MB and 1.60 %
  mid-grey; with `canvasMaxAreaInBytes = 4*64e6` 24.2 MB and 2.55 %. Reading `ImageResizer` in
  `pdf.worker.mjs` (UNVERIFIED arithmetic): an image above the guessed canvas maximum (~268 MP) is
  reduced by a factor of about 2.3, i.e. this sheet is really decoded at ~174 dpi. **No warning is
  logged.** Marks stay accurate (geometry is preserved), the picture is just softer.
- Forcing full resolution (`canvasMaxAreaInBytes = 4*300e6`) is not viable: tiling took **357 s**
  and **3.4 GB** renderer RSS.
- `maxImageSize: 100e6`: the image is **removed**, the page renders blank, only a console warning
  "Image exceeded maximum allowed size and was removed." Do not set it.
- `enableHWA`: not measured (no GPU here). `isOffscreenCanvasSupported`/`isImageDecoderSupported`:
  left at the default (true); all numbers in this report use them.

Image files are different (VERIFIED, `q05b`): `createImageBitmap` decodes a 276 MP and a 256 MP
1-bit PNG at full size in 665/623 ms (renderer peak 1.5 GB) and sub-rectangles can be drawn from
the ImageBitmap; the canvas cap does not apply to ImageBitmaps. A cropped `createImageBitmap(blob,
sx, sy, sw, sh)` costs the same as a full decode (693 ms): there is no partial decode.

## 6. Q6 - a ~300 MB PDF (VERIFIED)

Built with qpdf from 32 distinct copies of the 276 MP JPEG page and 32 of the arch D G4 page
(identical inputs are de-duplicated by qpdf, so copies were needed): `tmp/gen/big.pdf`,
302,778,966 bytes, 64 pages, not linearized. Opened page 63 (a 276 MP JPEG page near the end) in
the raster worker and rendered a 1024 px overview. Command: `node exp/q06-large-file.cjs 3 63`
(`results/q06-large-file-p63.json`).

| Method | page object ms | first render ms | MiB read by first render | MiB read 3 s later | peak renderer MB | peak total MB |
|---|---|---|---|---|---|---|
| URL, Range supported, defaults | 76/84 | 2760/2817 | 215.6 | 297.8 (keeps fetching) | 1164/1193 | 1815/1844 |
| URL + `disableStream` + `disableAutoFetch` | 69/74 | 2620/2724 | **9.9** | 9.9 | 1120/1129 | 1770/1775 |
| URL, server ignores Range | 692/699 | 3317/3325 | 288.8 | 288.8 | 1460/1587 | 2110/2235 |
| whole file as ArrayBuffer (`data`) | 659/668 | 3219/3239 | 288.8 | 288.8 | 1361/1364 | 2008/2014 |
| custom `PDFDataRangeTransport` (5 range calls) | 68/68 | 2767/2781 | **9.1** | 9.1 | 1158/1161 | 1806/1811 |

On a local disk the time difference is small (the render is dominated by decoding the 276 MP
image); the difference is **memory and I/O**: the whole-file methods hold the whole file and cost
~200-450 MB more at peak, and the default range mode quietly reads the whole file in the
background. The custom transport works in 6.5.438 (subclass `PDFDataRangeTransport`, implement
`requestDataRange(begin, end)`, answer with `onDataRange(begin, chunk)`, pass the first 64 KiB as
`initialData`). In Electron the transport's reads would go through IPC to the main process
(UNVERIFIED: IPC overhead not measured).

## 7. Q7 - metadata and errors (VERIFIED)

Command: `node exp/q07-metadata-errors.cjs` (`results/q07-metadata-errors.json`), in the worker.

| Input | Result |
|---|---|
| `encrypted-user.pdf`, no password | rejects `PasswordException`, `code 1`, message "No password given" (`instanceof pdfjs.PasswordException` true) |
| same, wrong password | `PasswordException`, `code 2`, "Incorrect Password" |
| same, password `test` (also AES-256 variant) | opens, renders normally |
| `encrypted-owner*.pdf` (AES-128, RC4, AES-256) | **opens silently**, renders normally; `getMetadata().info.EncryptFilterName = "Standard"` tells the app it was encrypted |
| `truncated.pdf` | rejects `InvalidPDFException` "Invalid PDF structure." (unlike MuPDF, which shows a blank page) |
| `not-a-pdf.pdf` | rejects `InvalidPDFException` "Invalid PDF structure." |
| empty file (0 bytes) | rejects `InvalidPDFException` "The PDF file is empty, i.e. its size is zero bytes." |
| missing file (404) | rejects `ResponseException`, `status 404` |
| `blank-page.pdf` | opens; 3 pages labelled BLANK-1, BLANK-2, P-001; pages 1 and 2 render with **0 dark pixels** (no error) |

Metadata: `doc.getPageLabels()` returned the fixture labels exactly (`set-12-sheets.pdf`:
P-101 ... FP-101; `asset-probe.pdf`: "AP-7" from a prefix + start-number label). Page size:
`page.view` (MediaBox/CropBox in points), `page.rotate`, `page.userUnit`;
`page.getViewport({ scale: 1 })` already applies /Rotate **and UserUnit** (asset-probe: view
612x500, UserUnit 2 -> viewport 1224x1000 pt = 17 x 13.89 in). Every /Rotate value 0/90/180/270
in `mixed-orientation.pdf` and `set-12-sheets.pdf` matched the truth files.

## 8. Q8 - tile encoding (VERIFIED)

Command: `node exp/q08-encoding.cjs` (`results/q08-encoding.json`): 24 interior 512 px tiles with
3-20 % ink per fixture, encoded with `OffscreenCanvas.convertToBlob` in the worker, decoded with
`createImageBitmap`, compared with the exact rendered pixels. 3 runs; encode times are the median
tile, median over runs.

| Source | Format | encode ms/tile | decode ms | bytes/tile (median) | max error /255 | mean ink lightening |
|---|---|---|---|---|---|---|
| 1-bit G4 scan | PNG | 1.0 | 1.4 | 8,595 | 0 | 0 |
| | **WebP lossless** (`quality: 1`) | 2.6 | 0.9 | **1,418** | **0** | 0 |
| | WebP q0.9 | 12.0 | 1.2 | 2,960 | 10 | 0.31 |
| | JPEG q0.9 | 1.2 | 1.4 | 10,266 | 17 | 0.43 |
| | JPEG q0.8 | 1.0 | 1.3 | 9,055 | 32 | 0.91 |
| grey JPEG scan | PNG | 2.6 | 2.3 | 89,289 | 0 | 0 |
| | WebP lossless | 17.5 | 1.9 | 40,338 | 0 | 0 |
| | WebP q0.9 | 17.8 | 1.8 | 9,702 | 12 | 0.03 |
| | **JPEG q0.9** | 1.3 | 1.6 | 20,769 | 13 | -0.01 |
| vector CAD | PNG | 1.2 | 1.5 | 14,073 | 0 | 0 |
| | **WebP lossless** | 4.6 | 1.3 | **2,052** | **0** | 0 |
| | JPEG q0.9 | 1.3 | 1.5 | 31,183 | 18 | 0.37 |

- `image/webp` with `quality: 1` is **truly lossless** in this Chromium (0 differing pixels).
- WebP lossless on photographic grey scans is slow: 17.5 ms/tile here and ~40 ms/tile on `plan.jpg`
  (Q10); the 48x36 400 dpi JPEG page took 15.3 s to tile as WebP lossless versus 2.8 s as PNG
  (`q03c` vs `q02`).
- Thin lines (crops, 96 px at 4x, in `results/crops/`, e.g. `plan-arch-d-g4__original.png`,
  `plan-arch-d-g4__webp_lossless_q_1_.png`, `plan-arch-d-g4__jpeg_q0.8.png`,
  `plan-arch-d-g4__webp_q0.8.png`): lossy formats add grey fringes next to the 1-bit strokes but
  no line disappears or moves; no tile in any lossy format had a pixel off by more than 39.
- `HTMLCanvasElement.toBlob` versus `OffscreenCanvas.convertToBlob` on the main thread: same bytes,
  same time (PNG 0.7-1.9 ms, WebP 9-17 ms). In the worker only `convertToBlob` exists; it is what
  the design uses.

## 9. Q9 - upper pyramid levels (VERIFIED)

Command: `node exp/q09-pyramid.cjs` (`results/q09-pyramid.json`, crops `results/crops/pyr_*`).
A 4096x4096 window at 300 DPI; levels 1-4 (50, 25, 12.5, 6.25 %) built by rendering again with
pdf.js ("direct"), by `drawImage` halving (smoothing high or low: identical results), or by a 2x2
minimum ("darkest wins"). Metric: of the level pixels whose level-0 block contains ink, the share
still visibly dark (< 200).

| Fixture | Method | ms for levels 1-4 of the window | visible at 12.5 % | visible at 6.25 % |
|---|---|---|---|---|
| vector CAD | direct | 775-819 | 0.986 | 0.998 |
| | halving | 31-77 | 0.262 | 0.091 |
| | 2x2 min | 37-39 | 1.0 | 1.0 |
| G4 scan | direct | 763-789 | 0.677 | 0.285 |
| | halving | 30-79 | 0.711 | 0.362 |
| JPEG scan | direct | 392-436 | 0.754 | 0.450 |
| | halving | 30-75 | 0.783 | 0.433 |

Read with the crops: on scans, halving is as good as re-rendering and 10x cheaper. On the vector
page, pdf.js re-rendering keeps every hairline at least 1 device pixel wide, so a dense ceiling
grid turns into a dark mesh (`pyr_vector-cad__direct_L3.png`); halving keeps the drawing's
proportions with thin lines as light grey (`pyr_vector-cad__halveHi_L3.png`), which is what a
plotted drawing looks like when reduced. Thin lines in these drawings stay visible at 12.5 % as
light-grey lines with both methods (crops; G4 visible-share 0.71 with halving). An isolated
2 px line was not tested on its own: by arithmetic (UNVERIFIED) it covers a quarter of a 12.5 %
pixel and halving leaves it at about grey 190-200 on white, faint but present; the 2x2-minimum blackens everything including scan speckle
(`pyr_plan-arch-d-g4__halveMin_L3.png`) and is not recommended. Recommendation: build levels 1+
by halving the level below.

## 10. Q10 - images: PNG, JPEG, TIFF (VERIFIED)

Command: `node exp/q10-images.cjs` (`results/q10-images.json`), in the worker. PNG/JPEG decoded by
`createImageBitmap(blob)`; TIFF by utif2 4.1.0 (`UTIF.decode`, `UTIF.decodeImage`,
`UTIF.toRGBA8`, loaded by fetching `UTIF.js` and evaluating it, because it is a classic script that
sets `self.UTIF`); tiles 512 px, WebP lossless. Resolution read from header bytes by
`web/image-dpi.mjs` (PNG pHYs; JFIF APP0 density with units; EXIF APP1 tags 282/283/296; TIFF tags
282/283/296).

| File | Size px | header DPI (source) | decode ms | marks (vs truth) | tiles ms | renderer peak MB |
|---|---|---|---|---|---|---|
| plan.png (1-bit) | 10800x7200 | 299.9994 (pHYs 11811 px/m) | 190-201 | 84/84, max 0.401 | 688-719 | 437 |
| plan-no-dpi.png | 1650x1275 | none ("PNG without pHYs") | 7-8 | 49/49, max 0.006 | 46 | 145 |
| plan.jpg (grey) | 7259x4888 | 200 (JFIF) | 118-123 | 84/84, max 0.07 | **5972-6122** | 282 |
| quick-letter.jpg | 1670x1301 | 150 (JFIF) | 9-10 | 49/49, max 0.065 | 369-374 | 146 |
| plan-g4.tif | 10949x7425 | 300 (TIFF tags) | 447-458 + toRGBA8 319-322 + bitmap 267 | 84/84, max 0.454 | 719-734 | 788 |
| set-3-pages.tif (3 pages) | 7200x4800, 7267x4901, 4800x7200 | 200 (TIFF tags) | 171-205 per page + 129-218 toRGBA8 | 84/84 0.331; 76/76 0.791; 72/72 0.44 | 295-340 per page | 797-822 |
| quick-letter-g4.tif | 1650x1275 | 150 | 23-27 | 49/49, max 0.354 | 24-25 | 145 |
| tmp/gen/exif-only.jpg | 600x400 | 250 (EXIF; JFIF has units 0) | 2 | - | 5 | 124 |

- utif2 decodes CCITT G4 (compression 4, WhiteIsZero) correctly and multi-page TIFF works; all
  truth marks found. It is pure JavaScript and allocates RGBA (4 bytes/px), so a 81 MP G4 TIFF
  costs ~1 s and ~650 MB transient in the worker.
- PNG pHYs gives 299.9994 for "300 dpi" (11811 px/m): **round to the nearest 0.1 dpi or snap to a
  common value only for display**; the stored calibration comes from the user, never from this.
- `plan-no-dpi.png` has no resolution: the app must not invent one; sheets from images are in
  their own pixels anyway (ARCHITECTURE D3), DPI is only needed to show paper size.

## 11. Q11 - alternative renderer (brief; pdf.js showed no blocking problem)

Command: `node exp/q11-pdfium.cjs` (`results/q11-pdfium.json`) - **in Node 22, not in Chromium**.
@hyzyla/pdfium 3.0.1 (MIT wrapper; PDFium is BSD-style; licenses in its THIRD_PARTY_NOTICES.md).
Its wrapper exposes **whole-page render only** (`page.render({ scale, width, height, colorSpace })`,
no clip/region), so it was timed rendering the whole page at 300 DPI in 1-byte grey:

| Fixture | PDFium whole page ms (3 runs) | pdf.js whole page in worker (Q2/q03, after decode) |
|---|---|---|
| arch D G4 | 595 / 360 / 352 | 123 ms (decode ~500-700 ms first time) |
| arch D JPEG | 835 / 796 / 799 | 249 ms |
| JBIG2 | 828 / 801 / 769 | 113 ms |
| JPX | 1510 / 1388 / 1412 | 114 ms |
| vector CAD | 288 / 276 / 276 | 527 ms |
| arch E JPEG 400 dpi | 2721 / 2552 / 2563 | 541 ms |

Same order of speed; PDFium is faster on the vector page, pdf.js on cached images. Not a reason to
switch. PDFium would avoid pdf.js's silent 268 MP down-sampling (UNVERIFIED) but needs a
region-capable wrapper. MuPDF (AGPL) was not tested.

---

## 12. Recommended design

**Where rendering runs.** One dedicated module Web Worker, the *raster worker*, hosts the whole
pdf.js display layer (`build/pdf.mjs`) and creates pdf.js's parse worker (`build/pdf.worker.mjs`)
as a nested module worker passed in with `new PDFWorker({ port })`. It renders onto OffscreenCanvas
with a CanvasFactory that asks for `willReadFrequently: true`, encodes tiles with
`convertToBlob`, and posts finished bytes to the app, which writes them to the tile cache. TIFF
decoding (utif2) and PNG/JPEG decoding (`createImageBitmap`) run in the same worker. The UI thread
never calls pdf.js rendering. Every request to the worker has a **timeout** (a missing worker script
hangs forever otherwise).

**getDocument options:** `wasmUrl`, `cMapUrl` (+`cMapPacked: true`), `standardFontDataUrl`,
`iccUrl` all pointing at bundled folders; `useSystemFonts: false`; `useWorkerFetch: true`;
`ownerDocument: self`; custom `CanvasFactory` and `FilterFactory`; `range:` a
`PDFDataRangeTransport` that reads the file through IPC, with `disableStream: true,
disableAutoFetch: true`; leave `maxImageSize` and `canvasMaxAreaInBytes` at their defaults.

**Base resolution (level 0) rule.** Record on the sheet: `baseScale` (device px per PDF point),
`level0Width`, `level0Height` (computed once with `Math.round(viewport.width/height)`).
1. Page that is a single scanned image covering the page (detect with `getOperatorList`: one
   `paintImageXObject` whose CTM fills the page): `baseScale = imagePixels / pagePoints`, i.e.
   **level 0 = the scan's own pixels**, when the native resolution is at most 400 dpi and the image
   is at most 200 MP. This is the only case with zero resampling: tiles bit-identical to a
   whole-page render, no 0.2-0.33 px bias (Q3).
2. Otherwise (vector or mixed pages, or native resolution above 400 dpi): **300 DPI**.
3. Then cap: if `level0Width x level0Height` exceeds **200 MP**, lower the DPI to the largest whole
   number that fits. A 48x36 in page at 300 DPI is 155.5 MP and passes; the 276 MP 400 dpi scan
   becomes 300 DPI by rule 1/2. Why 200 MP: the canvas cap is 268 MP and pdf.js down-samples images
   above ~268 MP; staying well below keeps the overview/thumbnail canvases and the decoder away from
   both silent failures.
4. Images (PNG/JPEG/TIFF): level 0 = the image's pixels (ImageBitmap has no 268 MP cap, Q5).
   Images above 200 MP: UNVERIFIED path; refuse with a clear message until tested on a real file.

**Tile size and rendering.** 512 px tiles, rendered from pdf.js in **4096 px blocks** (8x8 tiles per
render call), visible block first. Never one pdf.js call per tile (Q2: 10-30x slower on JPEG and
vector pages).

**Tile format.** WebP lossless (`quality: 1`) for bilevel scans (G4, JBIG2, 1-bit images) and
vector pages: exact, 1.4-2.1 KB/tile, 2.6-4.6 ms. For continuous-tone pages (JPEG, JPX, colour,
grey) use **JPEG q0.9** (1.3 ms, ~21 KB/tile, max error 13/255, no edge moves) or PNG if exactness
is preferred (2.6 ms, ~89 KB/tile). Decide per sheet from the source image type; record the format
in the cache index.

**Eager versus lazy.**
- Import (per page): open (60-80 ms), read page count, labels, sizes, /Rotate, UserUnit; render the
  **2048 px overview directly from pdf.js** and derive the 256 px thumbnail from it with `drawImage`.
  Cost is dominated by the first decode: 0.3-2.8 s per sheet (Q2), so a 100-sheet bid set of
  48x36 G4 scans needs about 2-3 minutes in one worker (UNVERIFIED extrapolation from 1.3-1.4 s per
  sheet). Show per-sheet progress; the user can open any sheet as soon as its overview exists.
- First open of a sheet: render level 0 visible-blocks-first, then the rest (0.5-2.9 s for a whole
  page after decode, Q2); build levels 1..n by **halving** (Q9: 30-80 ms per 4096² window for 4
  levels); then close the document to release the decoder. Later opens read the cache.

**Memory budget.** One document open in the raster worker at a time. Transient peak in the renderer
during the first decode of a page: up to **~2.1 GB** for a 48x36 in G4 page at 300 DPI, 1.2 GB for
JBIG2, 0.8-1.5 GB for JPEG pages (Q2). Budget 2.5 GB for the raster worker, release it after each
sheet, and do **not** run two heavy decodes in parallel until measured on a real Windows machine
with 8-16 GB.

## 13. Failure modes seen, and how to present them

| # | What happened (VERIFIED unless marked) | How the app should present it |
|---|---|---|
| 1 | `wasm/` missing or unreachable: G4/JBIG2/JPX pages render blank, no exception | Start-up self-test on a bundled canary page. If it fails: "Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it." Never show a blank sheet as if it were real. |
| 2 | Canvas over 268 MP: transparent result, no exception | Never create one: base-DPI cap (section 12); assert canvas size < 268 MP in code. |
| 3 | Image over ~268 MP silently down-sampled by pdf.js (strong evidence) | Detect from the operator list (image W x H); show a note on the sheet: "This scan is very large; it is shown at reduced sharpness. Measurements are not affected." |
| 4 | `maxImageSize` removes the image | Do not set the option. |
| 5 | Password-protected PDF: `PasswordException` code 1 / code 2 | Ask: "This PDF is protected by a password. Enter it to import." Wrong password: "That password did not open the file. Try again." |
| 6 | Owner-password PDF opens silently | Import normally. Nothing to say. |
| 7 | Truncated, not-a-PDF or empty file: `InvalidPDFException` | "This file is damaged or is not a PDF, so it could not be imported." Name the file; the rest of the batch continues. |
| 8 | Blank page (no content or all white): renders with 0 dark pixels | Import it, mark the thumbnail "Blank page?" so the user can delete it. |
| 9 | Missing font/CMap data: text drawn wrong or missing, warning only | Prevented by bundling `cmaps/` and `standard_fonts/` (self-test covers it). |
| 10 | Parse worker script missing in the worker set-up: hangs forever | Timeout on open (for example 60 s): "The drawing could not be opened (the program did not respond). Please try again; if it keeps happening, reinstall." |
| 11 | ICC/CMYK data missing: colours shift up to 20/255 | Prevented by bundling `iccs/` and `wasm/`. |
| 12 | Tile render slower than expected on huge pages (276 MP decode 2.5-2.8 s) | Show the overview at once and a status-bar "Sharpening n %"; never a blank sheet. |
| 13 | File moved or deleted after import (404 in the test) | Cannot happen for `sources/` copies in normal use; if it does: "The drawing file for this sheet is missing from the project folder." |
| 14 | Soft masks / transfer functions not applied in the worker (UNVERIFIED; not seen in fixtures) | Test on real CAD-plotted PDFs before release. |

## 14. What was not established

- Nothing ran on **Windows**, in **Electron**, or with a **GPU**. Electron's Chromium version may
  differ from 158; the main-thread slowness in Q4 may be partly this container's software GPU.
- No real scans or real CAD plots: fixtures are synthetic. Soft masks, transfer functions,
  optional content, annotations, many-image pages and JBIG2 with symbol dictionaries from real
  scanners were not exercised.
- Parallel raster workers (throughput and memory with 2-4 workers) not measured.
- The exact decoded size pdf.js uses for the 276 MP image was inferred (tile bytes, grey-level
  statistics, source code), not read directly.
- IPC cost of a range transport in Electron not measured; the test used `fetch` with Range headers.
- `enableHWA: true` not measured.
- Images above 200 MP through `createImageBitmap` are only shown to decode (synthetic PNG), not
  tiled end to end.

## 15. How to re-run

From `spikes/pdf-raster/` (after `npm ci`; fixtures in `fixtures/generated/`):

```
node exp/q00-probe.cjs                    # browser capabilities
node exp/q01-assets.cjs w1                # asset withholding (also: main)
node exp/q02-timings.cjs 3                # per-encoding timings and memory
node exp/q03-regions.cjs w1               # region alignment (earlier agent)
node exp/q03b-scales-rotation.cjs         # scale sweep, /Rotate (earlier agent)
node exp/q03c-blocks-marks.cjs            # recommended pipeline vs truth
node exp/q04-offthread.cjs 3              # main vs renderer worker vs our worker
node exp/q05-limits.cjs                   # canvas caps, 276 MP page, maxImageSize, canvasMaxAreaInBytes
node exp/q05b-image-decode-cap.cjs        # needs tmp/gen/big-*.png (made with Pillow, see report)
node exp/make-asset-probe-pdf.cjs         # writes tmp/gen/asset-probe.pdf (needed by q01, q07)
node exp/q06-large-file.cjs 3 63          # needs tmp/gen/big.pdf (qpdf command in section 6)
node exp/q07-metadata-errors.cjs
node exp/q08-encoding.cjs
node exp/q09-pyramid.cjs
node exp/q10-images.cjs                   # needs tmp/gen/exif-only.jpg, jfif-dpcm.jpg
node exp/q11-pdfium.cjs
```

The big PDF: 32 copies each of `plan-arch-e-400dpi-jpeg.pdf` and `plan-arch-d-g4.pdf` under
distinct file names, then `qpdf --empty --pages <the 64 files> -- tmp/gen/big.pdf`.
