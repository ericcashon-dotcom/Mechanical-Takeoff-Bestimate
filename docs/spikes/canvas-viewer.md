# Spike: canvas viewer (tile pyramid + takeoff geometry + input)

Status: finished, 2026-12-18. Folder: `spikes/canvas-viewer/`. Not product code.

This spike was started by an earlier agent and stopped part-way. I re-used its viewer, tile tool,
Playwright helpers and three result files (geometry count / stroke style / precision), re-ran the
precision test, and wrote and ran everything else (B1, B2, B3-labels, B3-hairline, B4, B5, B6, B7b, B7c).
Where a result comes from the earlier run it says so.

Every claim is marked **VERIFIED** (run here, command and output given) or **UNVERIFIED**
(belief, reading, extrapolation).

## 0. Bottom line

1. **A layered Canvas 2D renderer works**, but on this machine only with two changes on top of
   "layers + dirty flags": (a) when zoomed out, draw geometry strokes **exactly 1 device px wide**
   (Skia's hairline path), and (b) while the view is moving, **move the last geometry raster with a
   CSS transform** and redraw it for real at most every 150 ms and once motion stops. With both, pan / zoom /
   rubber band at fit-to-window with 5,000 polylines (19,853 segments) run at the 60 Hz cap: median 16.7 ms,
   p95 16.8 ms, worst 16.8 ms (in-page driver), worst 16.8 ms for real CDP mouse drag. Without them,
   layered alone gives median 83 ms, worst 100 ms. **VERIFIED** (B1).
2. Layers matter most for the **rubber band**: single canvas 83 ms per frame at fit versus 16.7 ms layered. **VERIFIED.**
3. **Use ImageBitmap + `close()`**, never `HTMLImageElement`, for tiles: with images, renderer memory
   went to about 785 MB whatever the cache budget (64 / 256 / 2048 MB); with ImageBitmap it followed the
   budget (337 MB at 64 MB budget). **VERIFIED** (B2).
4. **Crisp tiles at 125 / 150 % need the backing store sized from `devicePixelContentBoxSize`** and tile
   edges snapped to device pixels. Sizing from `round(cssSize × devicePixelRatio)` was off by one row at 150 %.
   **VERIFIED** with a real (not emulated) device scale factor. Trap found: Playwright's emulated
   `deviceScaleFactor` does not reach `devicePixelContentBoxSize`, so tests must launch Chromium with
   `--force-device-scale-factor`.
5. **Numeric precision is not a risk.** Round trip screen→sheet→screen worst 4e-11 CSS px over 800,000 cases,
   coordinates to 20,000, zoom 2 %–1,600 %, all four rotations. **VERIFIED** (B7).
6. Absolute timings are pessimistic: this container has **no GPU**; Chromium's 2D canvas status here is
   `unavailable_software` and compositing is `disabled_software` (SwiftShader). On a Windows laptop with GPU
   raster the absolute numbers will be much better (UNVERIFIED). Read the numbers for relative cost and for
   what scales badly.

## 1. Environment and versions (VERIFIED)

| Item | Value | How seen |
|---|---|---|
| Browser | Chromium 158.0.8127.88, Playwright 1.63.0 (`playwright-core/types/types.d.ts` read for `mouse.wheel`, `screenshot({scale})`, `deviceScaleFactor`), `channel: 'chromium'` (new headless, full Chromium build in `/opt/pw-browsers/chromium-1243`) | `tmp/probe1.cjs`, `bench/lib.cjs` |
| GPU features | `2d_canvas: unavailable_software`, `gpu_compositing: disabled_software`, `rasterization: disabled_software`, renderer flag `--num-raster-threads=2`, GL = SwiftShader | `node tmp/probe3.cjs` (CDP `SystemInfo.getInfo`) |
| rAF cadence | median 16.7 ms idle; `--disable-frame-rate-limit` does not change it in headless | `node tmp/probe1.cjs` |
| Node | v22.23.5 | `node --version` |
| Python tile tool | own venv `spikes/canvas-viewer/.venv`: PyMuPDF 1.28.2, numpy 2.5.3, Pillow 13.0.0 | `.venv/bin/pip list` |
| Machine | 4 cores, load average 0.6–0.9 at start of B1 (other agents active) | `uptime` |

Frame intervals are measured with requestAnimationFrame timestamps, so they are quantised to multiples
of 16.7 ms: 16.7 = every vsync, 33.3 = every other vsync, and so on. "js" is the time spent inside my frame
function; on a software canvas most raster cost lands later in the same task (it shows up as long tasks and
longer rAF intervals, not in "js"). Long Animation Frame entries are supported but were never reported in
these runs, so I report `longtask` entries instead (UNVERIFIED why LoAF stays silent).

## 2. What was built

- `tools/make_tiles.py` (earlier agent; I added `--noise`): rasterises `fixtures/generated/plan-arch-e-g4.pdf`
  (ARCH E, 48 × 36 in, CCITT G4) with PyMuPDF at exactly 300 DPI (matrix 300/72, because PyMuPDF 1.28.2 only
  takes whole-number `dpi=`), 14,400 × 10,800 px, 512 px PNG tiles, level 0 full size, each level half the one
  below (levels 0–5, 868 tiles). Downsampling filters: `box`, `min`, `pmean`.
  ```
  .venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf --dpi 300 --out tmp/tiles/e-box --filter box
  -> 14400 x 10800, 868 tiles, 1,399,675 bytes, raster 0.43 s, tiles 1.49 s; level 0 = 29 x 22 tiles
  .venv/bin/python tools/make_tiles.py ... --out tmp/tiles/e-noisy --filter box --noise 10
  -> 142,845,679 bytes (level 0: 113 MB, about 178 KB a tile); JPEG q85 variant e-noisy-jpg: 50 MB
  ```
  The G4 sheet is bilevel and almost all white, so its PNG tiles are about 1.4 KB each and decode unrealistically
  fast. `e-noisy` adds grey paper texture (Gaussian sigma 10 around paper 235 / ink 30) so decode cost looks like a
  real greyscale scan. All level-0 `e-box` tiles hold only 0 and 255 (VERIFIED with numpy).
- `web/viewer.js` + `web/index.html` + `web/geom.js`: viewport (pan, zoom about the cursor, 90° rotation),
  tile loading (fetch → `createImageBitmap`, or `<img>`), LRU of decoded tiles under a byte budget (4 bytes/px),
  `AbortController` cancellation when a tile stops being wanted, fallback to any cached coarser ancestor (and
  finer cached children), the coarsest level pinned so the sheet is never blank, 5,000 seeded polylines
  (19,853 segments, 12 colours × 3 dash styles, a label each), uniform-grid culling, style batching, a dashed
  rubber band with a feet-and-inches readout (demo scale only), and all input handling. Every design choice is a
  URL parameter so one bench can switch one thing at a time. Added in this session: `lwz` (hairline below a zoom),
  `defer` (CSS-transform the geometry layer during motion), `wheelPassive` and `pdPrevent` (deliberately wrong
  variants for the input test), coalesced-event counters, and two bug fixes found by the benches (section 9).
- `bench/serve.cjs`: tiny static HTTP server with optional per-tile latency and abort counting.
- `bench/*.cjs`: one Playwright script per measurement (below). `tools/analyse_*.py`: image analysis.

Run everything from `spikes/canvas-viewer/`. All benches were run one at a time.

## 3. B1 — one canvas redrawn fully vs layered canvases with dirty flags

`node bench/b1-layers.cjs` → `results/b1-layers.json`, log `tmp/b1.log`. Viewport 1600 × 900 CSS, DPR 1,
5,000 polylines, line width 2 CSS px, labels shown at zoom ≥ 0.25, culling and style batching on.
In-page driver: the view changes once per rAF (pan 6 px/frame, zoom ×1.03/frame, or the rubber-band end moves);
3 runs × 60 frames per cell. CDP driver: real `page.mouse.move` / middle-button drag / `page.mouse.wheel`,
3 runs × 90 events.

Frame interval, ms, median / p95 / worst (in-page driver, all 3 runs pooled). **VERIFIED.**

| Variant | Zoom | Rubber band | Pan | Wheel zoom |
|---|---|---|---|---|
| single canvas | fit (0.079) | 83.3 / 99.9 / 100.1 | 66.7 / 83.4 / 100.1 | 83.3 / 100.1 / 116.6 |
| layered | fit | **16.7 / 16.7 / 16.8** | 83.3 / 100 / 100.1 | 83.3 / 100 / 100.1 |
| layered + hairline below zoom 0.25 | fit | 16.7 / 16.8 / 16.8 | 16.7 / 33.4 / 33.5 | 33.3 / 33.4 / 50.1 |
| layered + defer 150 ms | fit | 16.7 / 16.7 / 66.7 | 16.7 / 83.3 / 100 | 16.7 / 100 / 116.8 |
| layered + hairline + defer | fit | 16.7 / 16.7 / 16.8 | **16.7 / 16.8 / 16.8** | **16.7 / 16.7 / 16.8** |
| single canvas | 0.3 | 49.9 / 50.1 / 66.7 | 33.4 / 50.1 / 66.7 | 33.3 / 49.9 / 50.1 |
| layered | 0.3 | 16.7 / 16.7 / 16.8 | 50 / 50.1 / 66.6 | 33.3 / 50 / 50.1 |
| layered + hairline + defer | 0.3 | 16.7 / 16.7 / 16.8 | 16.7 / 50 / 50.1 | 16.7 / 33.4 / 50.1 |
| any variant | 1.0 | 16.7 / ≤16.8 / ≤16.8 | 16.7 / ≤16.8 / ≤33.4 | 16.7 / ≤33.3 / ≤33.4 |

(At 0.3 the hairline rule is not active, so "hairline" variants there show the cost of 2 px strokes plus labels.)

CDP-input runs agree: at fit, mouse moves with the rubber band: single 83.3 / 100 / 116.7, layered
16.7 / 16.7 / 16.8; middle-button drag: single 66.6 / 83.4 / 100.1, layered 66.7 / 83.4 / 100,
layered + hairline 16.7 / 33.3 / 33.4, layered + hairline + defer 16.7 / 16.8 / 16.8. CDP wheel runs show a
16.7 median for every variant because CDP wheel events arrive slower than frames; their p95 / worst
(50 / 100–133 ms without the tricks, 16.8 / 50 ms with both) is the useful figure. **VERIFIED.**

Reading:
- The JS time of a full redraw is 2–3 ms; the rest of the 66–100 ms is software rasterising wide, dashed strokes.
  Anything that redraws all visible geometry every frame is bounded by stroke raster cost (see B3).
- Layering alone fixes the rubber band (only the overlay is redrawn) but not pan / zoom (the geometry layer
  moves, so it is dirty every frame).
- "Defer" alone leaves a periodic spike (p95 83–100 ms) each time the real redraw lands; with hairlines that
  redraw is cheap enough to hide. Defer must have a visible cost: during motion the geometry is a stretched /
  shifted bitmap and lines just scrolled into view appear up to 150 ms late. I did not capture or judge this
  visually (UNVERIFIED how noticeable it is).

## 4. B2 — ImageBitmap vs HTMLImageElement, decode cost, memory, cancellation

`node bench/b2-tiles.cjs decode|noisy|memory|cancel` → `results/b2-tiles-*.json`, logs `tmp/b2-*.log`.

**Decode and load** (cold load of the 12 level-0 tiles around the centre at 100 %, 3 page loads each). **VERIFIED.**

| Tiles | Path | Decode median (ms, per tile) | Load median, fetch→usable (ms) | Cold load, 12 tiles (ms) |
|---|---|---|---|---|
| clean G4 PNG (~1.4 KB) | createImageBitmap(blob) | 2.2–2.6 | 14–22 | 40–53 |
| noisy PNG (~178 KB) | createImageBitmap(blob) | 5.9–9.0 (p95 ≤ 13.8) | 18–19 | 52–69 |
| noisy PNG | createImageBitmap, `premultiplyAlpha:'none', colorSpaceConversion:'none'` | 6.7–10 (p95 ≤ 24.8) | 24–27 | 64–78 |
| noisy PNG | `<img>` + `img.decode()` | n/a | 22–29 | 78–90 |
| noisy PNG | `<img>` onload only | n/a | 20–26 | 52–72 |
| noisy JPEG q85 (~68 KB) | createImageBitmap(blob) | 4.4–8.5 | 16–26 | 62–70 |

The option set `premultiplyAlpha:'none', colorSpaceConversion:'none'` was no faster (slightly slower); the
defaults are fine for opaque greyscale tiles. **VERIFIED.**

**Panning into unloaded tiles** (100 %, 25 CSS px per frame, 120 frames): every path, both formats, median
16.7, worst 16.8 ms, zero long tasks, zero blank tiles (after the boot fix in section 9). Steady-state tile draw
JS time 0.2 ms for 12–24 tiles. So on this machine decode does **not** cause jank by either path.
**VERIFIED.** Whether `<img>` decode-on-first-draw janks with GPU raster on Windows: UNVERIFIED.

**Memory as tiles accumulate and are evicted** (100 % zoom, serpentine tour of 30 positions over the whole
sheet, waiting for tiles at each; renderer process RSS read from `/proc` via CDP process list). **VERIFIED.**

| Path | Cache budget | Cache at end (MB, our accounting) | Tiles evicted | Renderer RSS before → after (MB) |
|---|---|---|---|---|
| ImageBitmap + `close()` | 64 | 63.3 | 283 | 270 → **337** |
| ImageBitmap + `close()` | 256 | 255.5 | 81 | 270 → 532 |
| ImageBitmap + `close()` | 2048 (no eviction) | 333 | 0 | 270 → 609 |
| `<img>`, `src=''` on evict | 64 | 63.3 | 283 | 280 → **785** |
| `<img>`, `src=''` on evict | 256 | 255.5 | 81 | 279 → 786 |
| `<img>`, `src=''` on evict | 2048 | 333 | 0 | 280 → 786 |

With ImageBitmap the renderer grew by about the cache size (decoded tiles cost 4 bytes/px even for greyscale
PNG: 333 MB cache → +339 MB RSS). With `<img>` Chromium keeps decoded images in its own image cache regardless
of what the app evicts: the budget had no effect. The GPU process stayed at about 133 MB in all runs (software
compositing). Revisiting the first position after the tour: worst frame 16.8 ms in all six runs (no re-decode
jank seen). One run per cell (memory, not timing).

**Cancellation** (40 ms artificial latency per tile, 6 concurrent, a CDP wheel sweep in and out then a
middle-drag pan, 3 runs each). **VERIFIED.**

| | Requests | Aborted by client | Completed but no longer wanted ("wasted") | Blank tiles drawn |
|---|---|---|---|---|
| cancel on | 82–89 | 9–13 | 0 | 0 |
| cancel off | 78–81 | 0 | 10–12 | 0 |

Small effect here because a fetch is cheap. In the product a tile request means a pdf.js render (hundreds of ms,
see `docs/spikes/pdf-raster.md`), so cancelling queued render jobs matters far more than cancelling fetches
(UNVERIFIED extrapolation). The fallback (pinned coarsest level + any cached ancestor) kept the sheet from ever
showing a blank tile during motion.

## 5. B3 — geometry cost vs object count, culling, batching, line width, labels

`node bench/b3-geometry.cjs count|style|labels|hairline` → `results/b3-geometry-*.json`. Geometry layer
redrawn every frame, view fixed, 3 runs × 40 frames. `count` and `style` are the earlier agent's runs with
the same script (I did not re-run them; they agree with my B1 numbers: 5,000 at fit, 2 px, 50–83 ms both times).
`labels` and `hairline` are mine.

Frame interval median / p95 / worst, ms, 2 CSS px strokes, dashes on, labels off (earlier agent's run):

| Polylines | Culling | Batched by style | fit (0.079) | 0.3 | 1.0 |
|---|---|---|---|---|---|
| 500 | any | any | 16.7 / 16.7–16.8 / 16.8 | 16.7 | 16.7 |
| 5,000 | off | off | 50.1 / 66.7 / 66.8 | 33.3 / 33.4 / 33.4 | 16.7 |
| 5,000 | off | on | 66.6 / 66.7 / 66.8 | 50 / 50.1 / 50.1 | **83.3 / 83.4 / 100** |
| 5,000 | on | off | 50 / 50.1 / 66.7 | 16.7 / 33.4 / 33.4 | 16.7 |
| 5,000 | on | on | 66.6 / 66.7 / 66.8 | 33.3 / 33.4 / 33.4 | 16.7 |
| 20,000 | off | off | 233 / 233 / 250 | – | – |
| 20,000 | off | on | 300 / 317 / 317 | 200 | **367** |
| 20,000 | on | off | 200 / 200 / 200 | 66.7 / 83.4 / 83.5 | 33.3 |
| 20,000 | on | on | 300 / 317 / 317 | 117 | 33.3 |

Same with every stroke exactly 1 device px (`lwz=99`, culling on, my run, **VERIFIED**):

| Polylines | Batched | fit | 0.3 | 1.0 |
|---|---|---|---|---|
| 500 | off / on | 16.7 / 16.7 | 16.7 / 16.7 | 16.7 / 16.7 |
| 5,000 | off | 33.3 / 33.4 / 50.1 | 16.7 | 16.7 |
| 5,000 | on | **16.7 / 16.8 / 33.4** | 16.7 | 16.7 |
| 20,000 | off | 100 / 116.6 / 116.7 | 33.3 / 49.9 / 50 | 16.7 |
| 20,000 | on | **50 / 66.7 / 66.8** | 16.8 / 33.4 / 33.4 | 16.7 |

Forced-raster micro-benchmark (`node bench/b3b-stroke.cjs`, earlier agent's run, draw + 1-px `getImageData`,
median of 7, ms): 5,000 polylines at fit, solid: 1 px 11.6 (batched 6.6), 1.25 px 34.9, 2 px 38.2 (batched 42.7);
dashed 2 px 61.9. 20,000 at fit: 1 px batched 26.7, 2 px batched 236.6. Without the readback the JS part is
2.7 ms for both 1 px and 2 px: the difference is all raster.

What this shows:
- **Line width is the biggest single lever in software raster.** A stroke wider than 1 device px costs 3–5× a
  1 px stroke (Skia's hairline path). Even 1.25 px pays the full price. At DPR 1.5, "1 CSS px" is 1.5 device px,
  so the cheap path needs `lineWidth = 1` in device units, not CSS units.
- **Batching by style helps hairlines (×1.7–2) and hurts wide strokes (up to ×1.9 slower at 20,000)**; one huge
  wide path is slower to stroke than many small ones. Batch only hairlines, or batch in chunks (UNVERIFIED best
  chunk size).
- **Culling is mandatory**; and a big batched path that is mostly off-screen is very expensive
  (5,000 batched without culling at 100 %: 83 ms vs 16.7 ms culled).
- Dashes cost about 1.5× solid.
- Transforming vertices in JS vs `ctx.setTransform` + sheet coordinates: 66.6 vs 50 ms at fit (earlier run,
  `geomInJS=0` slower). Keep transforming in JS (also better precision, B7b).

Labels (5,000 polylines, 2 px strokes, my run, **VERIFIED**):

| Label mode | fit: frame med / p95 / worst, js | 0.3 | 1.0 |
|---|---|---|---|
| `fillText` every frame | 99.9 / 100.1 / 116.7, js 12.8 | 33.4 / 50 / 66.7 | 16.7 / 16.8 / 16.8 |
| cached ImageBitmap per label | 100 / 116.7 / 200, **js 96.9** | 33.4 / 50 / 50.1 | 16.7 / 16.7 / 33.4 |
| hidden below zoom 0.25 | 83.3 / 83.4 / 100, js 2.5 | 33.4 / 50 / 66.7 | 16.7 / 16.8 / 33.3 |

Caching each label as a small ImageBitmap is **worse** than `fillText` (about 19 µs per `drawImage` of a tiny
bitmap versus about 2 µs per `fillText`, plus a one-off creation cost). Text at fit is unreadable anyway; hide
labels below a zoom where the text would be smaller than about 6 px.

## 6. B4 — fractional device pixel ratios

`node bench/b4-dpr.cjs` (real scale factor: Chromium launched with `--force-device-scale-factor=D`,
`--window-size=1600,900`, `viewport: null`), then `.venv/bin/python tools/analyse_dpr.py` →
`results/b4-dpr.json`, crops in `results/crops/dpr*.png` and `results/crops/compare-dpr.png`.
The canvas host sits under a 37 CSS px "toolbar", so its device height is fractional (972.75 at 125 %,
1164.5 at 150 %). The sheet is shown at exactly 1 sheet px = 1 device px over the title block; the analysis
compares a 640 × 400 device-px window of the screenshot with the level-0 source pixels (bilevel, so any grey
pixel is resampling blur), masking out the coloured geometry.

Backing-store policies: `none` = canvas size in CSS px; `round` = `round(cssSize × devicePixelRatio)`;
`exact` = `ResizeObserver` `devicePixelContentBoxSize`. `snap` = tile edges rounded to device pixels.

| DPR | Policy | Backing store | True device size | Pixels identical to source | Grey (blurred) pixels |
|---|---|---|---|---|---|
| 1 | any, snap | 1600 × 776 | 1600 × 776 | 100 % | 0 % |
| 1 | exact, **no snap** | 1600 × 776 | | 98.7 % | 1.3 % |
| 1.25 | none | 1602 × 778 | 2003 × 972.75 | n/a (scaled ×1.25 by compositor) | 1.3 % |
| 1.25 | round | 2003 × 973 | | 100 % | 0 % |
| 1.25 | exact | 2003 × 973 | | 100 % | 0 % |
| 1.25 | exact, no snap | 2003 × 973 | | 98.7 % | 1.3 % |
| 1.5 | none | 1600 × 776 | 2400 × 1164.5 | n/a | 1.4 % |
| 1.5 | **round** | 2400 × **1165** | | 99.5 % (best offset −1 row) | 0.5 % |
| 1.5 | **exact** | 2400 × **1164** | | 99.86 % | 0.14 % |
| 1.5 | exact, no snap | 2400 × 1164 | | 98.7 % | 1.3 % |
| 2 | none | 1600 × 776 | 3200 × 1552 | n/a | 1.7 % |
| 2 | round / exact | 3200 × 1552 | | 100 % | 0 % |

**VERIFIED.** `round` and `exact` disagree at 150 % (1165 vs 1164 rows): the compositor then rescales the
canvas by one row and blurs it. `devicePixelContentBoxSize` is the size that matched. The remaining 0.14 % at
150 % is unexplained (probably the canvas starting at a half device pixel, 37 × 1.5 = 55.5; UNVERIFIED).

Cost of a full redraw scales with device pixels (400 polylines, 1 CSS px lines, labels on, frame median at fit):
DPR 1: 16.7 ms; 1.25: 16.7; 1.5: 33.2–33.4; 2: 50 ms. **VERIFIED.**

Trap found: with Playwright's **emulated** `deviceScaleFactor` (no launch flag), `devicePixelRatio` reports
1.25/1.5/2 but `devicePixelContentBoxSize` returns the CSS size (1600 × 863 at every DPR; `tmp/dbg-dpcb.cjs`),
so the "exact" policy silently fell back to a CSS-sized, blurry canvas. **VERIFIED.** Results from that
emulated run are kept as `results/b4-dpr-emulated.json` and `results/crops/emu-*.png` for the record. Whether
real Windows at 125 / 150 % behaves like `--force-device-scale-factor` here: UNVERIFIED (needs a run on Windows).

## 7. B5 — image smoothing

Cost: `node bench/b5b-smooth-cost.cjs` (`web/smooth-cost.html`): a 1600 × 900 canvas covered by noisy 512 px
tile bitmaps drawn at scale s, then a 1-px `getImageData` to force the raster; 3 page loads × 9 runs.
Quality: `node bench/b5-smooth.cjs` then `.venv/bin/python tools/analyse_smooth.py`
→ `results/b5-smooth-quality.json`, crops `results/crops/smooth-*.png`.

Raster cost, ms, median (min) of the three page loads. **VERIFIED.**

| Tile scale | Tiles | off | low | medium | high |
|---|---|---|---|---|---|
| 16 (1,600 %) | 4 | 1.0 (0.8) | 4.7 (4.4) | 6.3 (5.9) | 12.5 (12.1) |
| 4 (400 %) | 4 | 0.9 (0.8) | 4.7 (3.6) | 6.1 (4.6) | 12.4 (9.2) |
| 1.0 | 15 | 1.1 | 1.1 | 1.1 | 1.0 |
| 0.75 | 24 | 1.6 | 5.7 | 7.3 | 7.6 |
| 0.51 | 40 | 2.4 | 6.8 | 14.9 | 15.4 |
| 0.25 (pyramid not used) | 126 | 2.5 | 6.9 | 13.9 | 14.1 |
| 0.125 (pyramid not used) | 416 | 4.8 | 10.7 | 15.0 | 15.1 |

In the viewer itself, tile-layer frames stayed at 16.7 ms for every setting at 400 %, 1,600 %, fit, 3 % and 2 %,
because only about 12 tiles are drawn (`results/b5-smooth-perf.json`). Smoothing is cheap in absolute terms here.

**Magnified past 100 %**: smoothing off shows the scan's real pixels as hard squares (an estimator can see
exactly where an edge is); `low`/`high` blur them (`results/crops/smooth-in.png`). Off is also the cheapest.
Recommendation: off when one sheet pixel covers ≥ 2 device pixels, `low` otherwise. (Judgement, not measured
preference.)

**Zoomed far out — do thin scan lines stay visible?** Measured against an ideal area-average of the full-size
scan. "Ink where present" = median darkness (0–255) of device pixels whose footprint on the scan holds any ink.

| Zoom | Pyramid filter / smoothing | Mean darkness (ideal) | Ink where present (ideal) | Pixels darker than 200 (ideal) |
|---|---|---|---|---|
| fit 0.070 | box / low | 4.11 (3.95) | 20 (31) | 2.5 % (2.4 %) |
| fit | box / medium or high | 4.02 | 23 | 2.4 % |
| fit | box / low, **one level finer** | 3.68 | **0** | 2.1 % |
| fit | box / high, one level finer | 3.83 | 20 | 2.2 % |
| fit | pmean / low | 5.60 | 36 | 3.5 % |
| fit | min / low | 9.37 | 80 | 4.8 % |
| 0.03 | box / low | 4.03 (4.00) | 12 (15) | 1.0 % (2.1 %) |
| 0.03 | pmean / low | 7.04 | 23 | 5.0 % |
| 0.03 | min / low | 26.97 | 160 | 15.1 % |
| 0.02 | box / low | 3.89 (3.74) | 10 (15) | 1.9 % (0.7 %) |
| 0.02 | pmean / low | 6.78 | 19 | 4.5 % |
| 0.02 | min / low | 26.56 | 144 | 14.5 % |

**VERIFIED.** Reading:
- A box-filtered pyramid is faithful (mean darkness within 0.2 of ideal) but a 1 px line at fit is physically
  only about 8–12 % grey; that is the truth of the scan, not a bug.
- `min` keeps every line black but makes the sheet 2–7× too dark and fattens everything (misleading density,
  hides gaps). `pmean` (power mean, exponent 0.5) darkens thin lines modestly (36 vs 31 ideal at fit). If thin
  lines must stand out zoomed out, `pmean` is the defensible choice; `box` is the faithful one.
- **Trap: drawing a finer level with `low` (bilinear) smoothing at scale < 0.5 drops thin lines entirely**
  (median ink 0 where ink exists). Keep the drawn scale of a tile in (0.5, 1] by choosing
  `level = floor(log2(1 / deviceZoom))`, or use `medium`/`high` if a finer level must be drawn.
- With `low`, 1 px lines in a level drawn at scale 0.5–1 vary between dark and faint depending on sub-pixel
  phase (`results/crops/smooth-out-fit.png`, the `min` panel shows dark rows above a tile row boundary and grey
  below). `medium`/`high` reduce this; cost about 2× `low` (table above).

## 8. B6 — input handling

`node bench/b6-input.cjs` → `results/b6-input.json`. Pass/fail facts, headless Chromium on Linux. **VERIFIED**
unless marked.

| Check | Result |
|---|---|
| Plain wheel over the canvas, non-passive listener + `preventDefault()` | sheet zooms (0.0739 → 0.0636), page scroll stays 0 |
| Same with a passive listener (the common mistake) | sheet zooms **and the page scrolls 200 px** |
| Ctrl + wheel (what Windows mice with Ctrl, and precision-touchpad pinch, deliver as `wheel` with `ctrlKey`) | `ctrlKey` true seen, sheet zooms, `visualViewport.scale` 1, `devicePixelRatio` unchanged |
| Synthesised touchpad pinch (`Input.synthesizePinchGesture`, scale 2) with `preventDefault` | arrives as 29–31 `wheel` events with `ctrlKey` and small fractional deltaY (−0.4 to −0.9); sheet zooms; visual viewport stays 1 |
| Same pinch with a passive listener | **the whole page pinch-zooms (`visualViewport.scale` 2.0)** |
| Middle-button drag | pans by exactly the mouse delta (error 1.3e-13 CSS px); rubber band not started |
| `pointerdown.preventDefault()` for the middle button | **suppresses the compatibility `mousedown`** (0 seen), so a `mousedown` handler meant to cancel middle-click autoscroll never runs. Fixed in the viewer: cancel autoscroll in `mousedown` (and `auxclick`), do not `preventDefault` the middle-button `pointerdown` |
| Pointer capture on, drag from canvas into the toolbar and release there | moves outside received (2), `pointerup` received, pan distance exact |
| Pointer capture off | moves outside lost, **`pointerup` lost: the pan stays stuck on**; pan 3,032 instead of 3,789 sheet px |
| Space held + left drag | pans exactly 100 CSS px, no rubber band, key auto-repeat events seen (2) and ignored, page not scrolled |
| Window blur while Space is held | pan mode cleared; next left drag starts the rubber band |
| Main thread busy 80 ms per frame, 61 mouse moves sent | 1 `pointermove` delivered carrying 61 coalesced samples (`getCoalescedEvents()`); rubber band ended exactly at the last mouse position |

UNVERIFIED (cannot happen on Linux headless): Windows middle-click **autoscroll** itself (only the
`mousedown.preventDefault()` call is verified); Windows browser-zoom on Ctrl + wheel (headless has no browser
zoom UI; in Electron, also disable it with `webContents.setVisualZoomLevelLimits(1, 1)` and by not wiring the
default zoom menu accelerators: UNVERIFIED); real precision-touchpad gesture deltas; high-resolution wheel
deltas (`deltaMode` 0 with small values) from Windows mice. Use `pointerrawupdate` only if the rubber band
ever needs sub-frame latency; coalesced events already give every sample.

## 9. B7 — numeric precision and rotation registration

`node bench/b7-precision.cjs` (re-run by me, identical to the earlier result) tests both this spike's transform
and the repo's `src/core/view.ts` (transpiled on the fly with the repo's TypeScript), 200,000 random cases per
rotation, sheet coordinates 0–20,000, zoom 0.02–16 (2 %–1,600 %), viewport 1920 × 1080 and a fractional
1536.8 × 864.8. **VERIFIED**:

| Test | Worst error (both implementations, all four rotations) |
|---|---|
| screen → sheet → screen | 3.97e-11 CSS px |
| sheet → screen → sheet | 8.1e-12 sheet px (6.0e-11 CSS px) |
| zoom about cursor keeps the point under the cursor | 6.6e-11 CSS px |
| 100,000 random zoom/pan steps, then their inverses | 2.7e-10 CSS px drift |

Far below one pixel. At DPR 2 multiply by 2; still negligible.

`node bench/b7b-f32.cjs` (`web/f32.html`): where the software canvas actually puts a 1 px line, measured
ink-centre minus exact position, device px. Vertices transformed in JS doubles: −0.012 to +0.0004 at any
coordinate (this is the measurement's own baseline). Sheet coordinates + `ctx.setTransform`: up to
**+0.027 px at 20,000 and zoom 16**, +0.027 at 100,000. Vertices stored as Float32 then transformed: +0.011 at
20,000, −0.020 at 100,000 (zoom 16). All harmless, but the clean option is: store doubles, transform in JS,
hand the canvas device-space coordinates. **VERIFIED.**

`node bench/b7c-rotation.cjs` + `.venv/bin/python tools/analyse_rotation.py`: the same view at rotations
90/180/270 rotated back with numpy and compared with rotation 0 (square 800 px viewport; zoom 1, 0.375, 4;
tiles + 5,000 polylines). Best alignment offset 0,0 in all 9 cases; pixels differing by more than 40 levels:
0–0.8 % (anti-aliasing of rotated strokes and tile edge rounding). Tiles and geometry stay registered under
rotation. **VERIFIED.**

## 10. Bugs and failures found on the way

1. **Cancellation cancelled the never-blank fallback** (VERIFIED, fixed). A resize-triggered frame during boot
   computed the wanted list, did not contain the pinned coarsest tile, and aborted its in-flight load. In 1 of 2
   debug runs the pinned tile was missing after boot and 46 tiles drew blank (`tmp/dbg-blank.cjs`). Fix: pinned
   tiles are always wanted and never cancelled; after the fix 3 of 3 runs had the tile and the noisy-pan bench
   drew 0 blank tiles. B1 and B3 ran before the fix; their scenarios start after boot and use the cached levels,
   so I do not expect a material effect (UNVERIFIED).
2. **Emulated device scale factor is not a real one** for `devicePixelContentBoxSize` (section 6).
3. **`pointerdown.preventDefault()` swallows `mousedown`** (section 8).
4. `<img>` path: setting `src = ''` on eviction raises an unhandled `error` event rejection (`[pageerror] Event`
   in the logs) and does not free memory (section 4).
5. Not done: pdf.js as the tile source (that is the pdf-raster spike); a real scanned sheet; a run on Windows or
   with a GPU; Electron instead of Chromium headless; a 4K monitor size (cost scales with device pixels, B4);
   geometry cached as sheet-space raster tiles (an alternative to "defer"; not tried).

## 11. Recommended renderer design

Layers (three stacked `<canvas>` elements, each `alpha:false` except the top two):
1. **Tiles** — redrawn when the view changes or a tile arrives. Choose
   `level = clamp(floor(log2(1 / (zoom × devicePixelScale))), 0, maxLevel)` so tiles are drawn at scale (0.5, 1];
   snap each tile's device-space corners with `Math.round` (shared corners give no seams); smoothing off when one
   sheet pixel ≥ 2 device pixels, else `low`. Draw any cached ancestor (then any cached children) under missing
   tiles; pin the coarsest level (one tile for ARCH E) for the life of the sheet.
2. **Committed geometry** — redrawn on document change, zoom/pan settle, or at most every ~150 ms during motion;
   between redraws, move the last raster with a CSS `transform` (`matrix(...)` from old view to new, same rotation
   only; rotation forces a redraw). Cull with a uniform grid (512 sheet px cells) over polyline bounding boxes,
   transform vertices in JS doubles to device space, and:
   - below a zoom threshold (about 0.25–0.35 CSS px per sheet px; tune on a real sheet) stroke at
     `lineWidth = 1` device px and batch all polylines of one style into one path;
   - above it, stroke at the chosen CSS width × scale, one path per polyline or small chunks (do not build one
     huge wide path);
   - labels with plain `fillText`, only for culled-visible items, hidden below the zoom where text < ~6 px;
     no per-label bitmap cache.
3. **Interaction overlay** — rubber band, length / angle readout, hover, snapping marker; redrawn on every
   pointer move (cheap: 16.7 ms frames even when the layers below are slow). Use the last coalesced sample.

Scheduling: one `requestAnimationFrame` loop with per-layer dirty flags; input handlers only mutate state and
mark layers dirty; never draw inside an input handler.

Caches and budgets:
- Decoded tiles as `ImageBitmap` from `createImageBitmap(blob)` (default options), LRU by bytes
  (`w × h × 4`), `close()` on eviction, never evict tiles drawn in the current frame or pinned. Budget about
  256 MB (a 4K screen at 150 % needs ~40 level-0 tiles = 40 MB per screenful; 256 MB holds ~6 screens).
  Measured here: renderer RSS ≈ 270 MB + cache.
- Tile requests: visible tiles nearest the centre first, then a one-tile ring; at most ~6 in flight; cancel
  requests (and, in the product, queued pdf.js render jobs) that leave the wanted set — except the pinned level.

Device pixel ratio: size every canvas backing store from `ResizeObserver` with
`{ box: 'device-pixel-content-box' }` and `devicePixelContentBoxSize`; keep separate x and y scale factors
(`backing / cssSize`); fall back to `round(css × dpr)` only if the entry lacks that field; re-run on
`matchMedia('(resolution: Xdppx)')` change (window moved to another monitor). Test with
`--force-device-scale-factor`, never with emulated scale factors.

Input: `wheel` with `{ passive: false }` and `preventDefault()` always; Ctrl + wheel = pinch: zoom with a larger
gain (deltas are small and fractional); plain wheel = zoom about the cursor (spec: "Pan and zoom with mouse wheel
and middle-drag"); clamp per-event zoom; normalise `deltaMode` 1/2. Middle-drag pans: `setPointerCapture` on
`pointerdown`, cancel autoscroll in `mousedown` and `auxclick` for button 1, do **not** cancel the middle-button
`pointerdown`. Space + left drag pans (ignore key repeat, clear on window `blur`). `contextmenu` prevented on the
canvas. `pointercancel` ends any gesture. `touch-action: none` on the canvas host. In Electron also lock visual
zoom (UNVERIFIED API behaviour; check in the Electron toolchain spike).

Coordinates: store geometry in level-0 sheet pixels as doubles; view = `{ zoom, rotation ∈ {0,90,180,270},
cx, cy }` exactly as `src/core/view.ts` does (its transforms passed every precision test).

## 12. Traps (short list)

1. Strokes wider than 1 device px are 3–5× slower in software raster; 1.25 px costs as much as 2 px.
2. One giant batched path of wide strokes is slower than many small ones; an un-culled batched path that is
   mostly off-screen is very slow.
3. Caching labels as tiny bitmaps is ~8× slower than `fillText`.
4. `<img>` tiles ignore your memory budget (Chromium's decoded-image cache keeps them).
5. A cancel-on-view-change loop can cancel the very fallback that keeps the sheet from going blank.
6. `round(css × dpr)` can be one device pixel off at 150 %: blur. Use `devicePixelContentBoxSize`.
7. Emulated `deviceScaleFactor` in Playwright does not exercise `devicePixelContentBoxSize`.
8. Un-snapped tile edges blur 1.3 % of the sheet even at DPR 1.
9. Drawing a level at scale < 0.5 with `low` smoothing drops thin lines; keep scale in (0.5, 1].
10. `min`-filtered pyramids look "visible" but are 2–7× too dark zoomed out.
11. A passive wheel listener lets the page scroll and lets touchpad pinch zoom the whole UI.
12. `preventDefault` on `pointerdown` swallows `mousedown`; without pointer capture a pan sticks on when released
    outside the canvas.
13. `ctx.setTransform` with large sheet coordinates is slightly less exact than doing the transform in JS
    (0.03 px at 20,000 × 16); harmless, but transform in JS anyway.
14. The rAF interval is the honest frame metric; the JS time of a frame hides software raster cost.

## 13. Reproduce

```
cd spikes/canvas-viewer
.venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf --dpi 300 --out tmp/tiles/e-box --filter box
.venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf --dpi 300 --out tmp/tiles/e-min --filter min
.venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf --dpi 300 --out tmp/tiles/e-pmean --filter pmean
.venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf --dpi 300 --out tmp/tiles/e-noisy --filter box --noise 10
.venv/bin/python tools/make_tiles.py --src ../../fixtures/generated/plan-arch-e-g4.pdf --dpi 300 --out tmp/tiles/e-noisy-jpg --filter box --noise 10 --format jpeg
node bench/smoke.cjs
node bench/b1-layers.cjs                       # ~20 min
node bench/b2-tiles.cjs decode; node bench/b2-tiles.cjs noisy; node bench/b2-tiles.cjs memory; node bench/b2-tiles.cjs cancel
node bench/b3-geometry.cjs count|style|labels|hairline; node bench/b3b-stroke.cjs
node bench/b4-dpr.cjs && .venv/bin/python tools/analyse_dpr.py     # 'node bench/b4-dpr.cjs emulated' for the emulation trap
node bench/b5-smooth.cjs && .venv/bin/python tools/analyse_smooth.py; node bench/b5b-smooth-cost.cjs
node bench/b6-input.cjs
node bench/b7-precision.cjs; node bench/b7b-f32.cjs; node bench/b7c-rotation.cjs && .venv/bin/python tools/analyse_rotation.py
```
The `tiles` symlink in the spike folder points at `tmp/tiles` (git-ignored). The virtualenv is in
`spikes/canvas-viewer/.venv` (git-ignored). No processes were left running (`ps` showed no chrome or node
bench processes at the end).
