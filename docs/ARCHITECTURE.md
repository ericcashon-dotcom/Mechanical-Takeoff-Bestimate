# Pipe Takeoff — architecture

Status: **DRAFT — sections 8 and 9 wait on spike results** (`docs/spikes/`).
The product spec is `docs/SPEC.md` and wins over this file. This file says how
the spec is built; it is written for whoever maintains the program next, which
will usually be a Claude Code session with no memory of this one.

Scope of what is built today: **Phase 1, "The canvas"** (acceptance list in
section 17). The design is judged against the whole spec (section 16).

---

## 1. Decisions at a glance

| # | Decision | Why |
|---|---|---|
| D1 | Electron + TypeScript; React for chrome; custom Canvas 2D engine | Cross-built and UI-tested from Linux; ships its own Chromium, so tested engine = shipped engine. See `DIRECTION.md`. |
| D2 | Geometry is the only stored truth; lengths/counts are derived by pure functions | Spec, "How the data is stored". A stored count drifts. |
| D3 | Sheet coordinates = unrotated level-0 raster pixels, recorded per sheet | One number (feet per pixel) converts everything; recalibration never touches geometry. |
| D4 | Rotation is a view transform (0/90/180/270), never baked in | Rotating cannot disturb calibration or geometry; exact integer matrices. |
| D5 | Tile pyramid (512 px), rendered per sheet on first open in 4096 px blocks; cache outside the project folder, keyed by a render recipe | Smooth pan/zoom on 150+ megapixel sheets; project folder stays small and sync-friendly. Section 8. |
| D6 | One immutable document + command log with undo/redo from day one | Undo is "not optional" in the spec; retrofitting it is the expensive way. |
| D7 | Always saved: debounced atomic writes + rolling backups | "Reopens exactly as left"; a crash loses seconds, not a takeoff. |
| D8 | `Platform` interface with Electron (ships) and Browser (tests/preview) backends | Same engine code under fast automated tests and in the real app. |
| D9 | Every vertex has a stable id | Later per-vertex facts (fitting overrides, connections, flags) must survive edits. |
| D10 | No network, ever | Local tool; nothing to leak, nothing to break on bid day. |
| D11 | pdf.js 6.5.438 in one dedicated Web Worker on OffscreenCanvas; level 0 = displayed page × one recorded factor (images: stored pixels, orientation tag never applied, recorded); size, page box and content re-checked on every re-render, and the engine hides the takeoff on a mismatch | UI thread stays free; the sheet's pixel grid cannot drift unnoticed beyond what the checks resolve (8.5). Section 8. |
| D12 | Canvas 2D engine: three layers, geometry drawn by a pure function, 1 device px strokes when zoomed out, geometry raster moved by CSS transform while the view moves | Measured fast enough without a GPU; the same draw function can later draw printable markup. Section 9. |

---

## 2. Process model

```
┌────────────────────────── Electron main process (Node) ──────────────────────────┐
│ app lifecycle · single-instance lock · window · IPC handlers · ptk:// protocol   │
│ project library · atomic project IO · source copies · tile cache IO · settings   │
│ log file                                                                         │
└───────────────▲──────────────────────────────────────────────▲───────────────────┘
                │ contextBridge (typed, minimal)               │ ptk:// (read-only GET, Range)
┌───────────────┴──────────────── Renderer (Chromium) ─────────┴───────────────────┐
│ React UI (screens, panels, dialogs)                                              │
│ Document store (immutable doc, commands, undo/redo) ── autosave ──► Platform     │
│ Canvas engine (viewport, tile layer, geometry layer, overlay, tools)             │
│ Raster service ──► raster worker(s): pdf.js / image / TIFF → tiles               │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict
  CSP, no remote content, navigation and new windows blocked.
- The renderer never touches the filesystem directly. Everything goes through
  `Platform` (section 12).
- One window. A second launch focuses the first (single-instance lock).

---

## 3. Repository layout

```
docs/                 SPEC.md, ARCHITECTURE.md, spikes/*.md
src/
  core/               Pure TypeScript. No DOM, no Node, no React. Fully unit-tested.
    model.ts          Document types (section 4)
    units.ts          Feet-and-inches parsing and formatting
    geometry.ts       Points, distances, angles, segment math
    scale.ts          Calibration → feet per pixel; paper-scale naming
    view.ts           View transform (sheet ⇄ screen) incl. rotation
    tiles.ts          Pyramid math: levels, tile ranges, keys
    commands.ts       Every document mutation, as named commands
    store.ts          Document store with undo/redo
    projectFile.ts    Serialize / validate / migrate project.json
    derive.ts         Derived quantities (Phase 1: lengths; later: fittings, tally)
  platform/
    types.ts          The Platform interface (section 12)
    electron.ts       Backend over window.ptkNative + ptk://
    browser.ts        Backend over memory / IndexedDB / <input type=file>
  raster/             Source → tiles (section 8). api.ts (RasterService), service.ts and
                      import.ts on the main thread; worker/ runs in one dedicated Web Worker,
                      with parseWorker.ts as the entry of pdf.js's nested parse worker
                      (warning capture) and tiffBlock.ts, warnings.ts.
  engine/             Canvas engine (section 9; api.ts, drawGeometry) and tools (section 10)
  ui/                 React components (section 11)
  main/               Electron main process
  preload/            contextBridge API
  shared/             Types shared by main, preload and renderer (IPC contract)
tests/
  unit/               Vitest, colocated *.test.ts also allowed under src/core
  e2e/                Playwright: same specs run against browser and Electron
tools/fixtures/       Synthetic scanned-sheet generator with ground truth
build/                Icons, electron-builder config, installer resources
```

Dependency rule: `core` imports nothing from other folders. `engine`, `raster`,
`ui` import `core` and `platform/types`. Only `platform/electron.ts` knows
about `window.ptkNative`. `main` and `preload` import only `shared` and `core`
(for project-file validation).

---

## 4. Document model

All geometry is in **sheet pixels**: the unrotated level-0 raster of that
sheet, origin top-left, x right, y down, 64-bit floats.

```ts
type Id = string;                    // 12 chars, URL-safe, random; unique within a project

interface Point { x: number; y: number }          // sheet pixels

interface ProjectDoc {               // the undoable document
  id: Id;
  info: { name: string; jobNumber: string; takeoffBy: string; notes: string; createdAt: string };
  sources: Record<Id, Source>;
  sheets: Record<Id, Sheet>;
  sheetOrder: Id[];
  runs: Record<Id, Run>;
  runOrder: Id[];                    // creation order; also draw order
}

interface Source {
  id: Id;
  kind: 'pdf' | 'image' | 'tiff';
  file: string;                      // file name inside the project's sources/ folder
  originalName: string;
  byteLength: number;
  pageCount: number;
  importedAt: string;
}

interface Sheet {
  id: Id;
  name: string;                      // defaults to PDF page label or file name; editable
  source: { sourceId: Id; pageIndex: number };
  raster: {
    widthPx: number;                 // level-0 size; integers; fixed for the life of the sheet
    heightPx: number;
    pxPerInch: number | null;        // paper resolution of level 0; null if unknown (image without metadata)
    pxPerPoint: number | null;       // PDF only: exact render scale used for level 0
  };
  rotation: 0 | 90 | 180 | 270;      // clockwise, display only
  calibration: Calibration | null;
}

interface Calibration {              // the user's inputs; feet-per-pixel is DERIVED from these
  a: Point;
  b: Point;
  distanceFt: number;                // parsed value of what was typed
  enteredText: string;               // exactly what was typed, for audit
  calibratedAt: string;
}

interface Run {
  id: Id;
  sheetId: Id;
  vertices: Vertex[];                // >= 2
  props: null;                       // Phase 2: system, material, schedule, size, joining method
}

interface Vertex { id: Id; x: number; y: number }
```

Not in the document (never stored): segment lengths, run lengths, totals,
feet-per-pixel, the paper scale name. They come from `core/derive.ts` and
`core/scale.ts`.

Not undoable, but saved alongside the document: which sheet is open, each
sheet's zoom and position, panel states (section 6, `view`).

---

## 5. Coordinates, scale and units — the math

**Feet per pixel** for a sheet: `distanceFt / hypot(b.x - a.x, b.y - a.y)`.
`null` when uncalibrated. Computed, never stored.

**Segment length (ft)** = pixel distance × feet per pixel. **Run length** = sum
of its segment lengths in unrounded feet. Rounding happens only when a number
is turned into text. Totals are summed unrounded, then rounded once.

**View transform** (`core/view.ts`). A view is `{ zoom, rotation, cx, cy }`
with `zoom` in CSS pixels per sheet pixel and `(cx, cy)` the sheet point at the
centre of the viewport of CSS size `(W, H)`:

```
screen = R(rotation) · (sheet − c) · zoom + (W/2, H/2)
sheet  = R(−rotation) · (screen − (W/2, H/2)) / zoom + c
```

`R` for 0/90/180/270 is one of four exact integer matrices (no trigonometry).
Zooming about the cursor keeps the sheet point under the cursor fixed.

**Paper scale check.** When `pxPerInch` is known, paper inches per real foot =
`1 / (feetPerPx × pxPerInch)`. It is matched to the nearest standard
architectural (3", 1-1/2", 1", 3/4", 1/2", 3/8", 1/4", 3/16", 1/8", 3/32",
1/16", 1/32" = 1'-0") or engineering (1" = 10', 20', 30', 40', 50', 60', 100')
scale and shown as e.g. `≈ 1/8" = 1'-0"` when within 2 %, otherwise as
`≈ 1" = 9.31 ft (not a standard scale)`. It is a sanity display only and never
feeds a calculation.

**Feet-and-inches input** (`core/units.ts`). One text field, parsed to decimal
feet, and echoed back before it is accepted. Accepted forms:

| Typed | Means |
|---|---|
| `40` · `40'` · `40 ft` · `40.5` · `40.5'` | feet (a bare number is feet) |
| `6"` · `6 in` · `6.5"` · `6 1/2"` | inches |
| `40' 6"` · `40'-6"` · `40'6` · `40 6` · `40-6` | feet and inches |
| `40' 6 1/2"` · `40'-6 1/2"` · `40 6 1/2` · `40-6-1/2` | feet, inches, fraction |

Typographic quotes (’ ′ ” ″) are normalised. Rejected with a reason: empty,
zero or negative, inches ≥ 12 when feet are given, fraction denominators that
are zero, anything left unparsed. The dialog shows the parse live as
`= 40'-6 1/2"  (40.542 ft)` so a misread is visible before it is applied.

**Output.** Canvas labels and the heads-up readout use feet-and-inches rounded
to the nearest inch (`12'-6"`), carrying correctly (`11'-11.6"` → `12'-0"`).
Lists show feet-and-inches plus decimal feet to two places.

---

## 6. Document store, commands, undo

- The document is an immutable `ProjectDoc`. Every change is a **command**
  (`core/commands.ts`): a named pure mutation applied through Immer with
  patches. There is no other way to change the document.
- Undo/redo stacks hold `{ label, patches, inversePatches }`. Unlimited within
  a session; cleared when the project closes. Every document change is
  undoable, including import, rename, reorder, delete, rotate and calibrate —
  one rule, no exceptions, so inverse patches always apply cleanly.
- Deleting a sheet removes its runs in the same command. The copied source
  file stays on disk (undo must be able to bring the sheet back); unreferenced
  sources are swept when a project is opened.
- Phase 1 commands: `importSheets`, `renameSheet`, `reorderSheets`,
  `deleteSheets`, `rotateSheet`, `setCalibration`, `createRun`,
  `appendVertex`, `removeLastVertex`, `deleteRuns`, `updateProjectInfo`.
- Commands validate their inputs and throw on impossible requests (unknown
  ids, a run on an uncalibrated sheet, non-finite coordinates). The
  "uncalibrated sheet cannot be drawn on" guardrail is enforced here as well
  as in the UI.
- Session/view state (current sheet, per-sheet view, active tool, selection,
  dialogs) lives in a separate store and is not undoable.

**Project file** (`core/projectFile.ts`):

```ts
interface ProjectFile {
  format: 'pipe-takeoff-project';
  schemaVersion: 1;
  appVersion: string;
  savedAt: string;
  doc: ProjectDoc;
  view: { currentSheetId: Id | null; sheets: Record<Id, { zoom: number; cx: number; cy: number }> };
}
```

Readable, indented JSON. Loading validates structure and values (finite
numbers, ids resolve, at least two vertices per run) and migrates older
`schemaVersion`s step by step. A file from a **newer** version is refused with
a clear message rather than opened and damaged.

**Saving.** Any document change schedules a save (about 1 s after the last
change, at most 5 s after the first). Saves also fire on sheet change, on
window blur and before close; `Ctrl+S` flushes immediately. The UI shows the
save state at all times; a failed save shows a persistent red banner and keeps
retrying — work is never dropped silently.

---

## 7. Files on disk (Electron)

```
<Documents>\Pipe Takeoff\Projects\<Project name>\
    project.json            the project file
    project.json.bak        the previous good save
    sources\                imported PDFs and images, copied in
    thumbs\                 small sheet thumbnails (for the home screen and sheet rail)
    backups\                timestamped copies of project.json (rolling)
<LocalAppData>\Pipe Takeoff\TileCache\<projectId>\<sheetId>\...     rebuildable cache
<AppData>\Pipe Takeoff\     settings.json, logs\
```

- **Atomic save**: write `project.json.tmp` in the same folder, flush to disk,
  rename the current file to `.bak`, rename the temp file into place; retry
  renames on `EPERM`/`EBUSY`/`EACCES` with backoff (OneDrive and antivirus
  hold handles). On open, if `project.json` is missing or invalid, fall back
  to `.bak` and say so.
- **Backups**: when a save lands and the newest backup is older than 10
  minutes, copy the just-replaced version into `backups\`; keep the newest 40.
- **The tile cache is disposable.** Deleting it costs time, never data: tiles
  are re-rendered from `sources\` at the scale recorded on the sheet.
- Every root above can be overridden by environment variables
  (`PTK_LIBRARY_DIR`, `PTK_CACHE_DIR`, `PTK_USERDATA_DIR`) so tests are
  hermetic.
- The home screen lists the sub-folders of `Projects\` that contain a valid
  project file. The disk is the source of truth; there is no separate index to
  drift.

---

## 8. Import and rasterizing

Final for Phase 1. Written from the spike reports; references in brackets name
the evidence: **[PR Qn]** `docs/spikes/pdf-raster.md` question n, **[CV Bn]**
`docs/spikes/canvas-viewer.md` bench n, **[FX n]** `docs/spikes/fixtures.md`
section n, **[ET n]** `docs/spikes/electron-toolchain.md` section n. Every
measured number comes from one of those. A number marked *chosen* is a design
setting, not a measurement; it may be tuned without changing this design.

### 8.1 What is verified and what is not

**VERIFIED** — on the Linux build container (4 cores, 15 GB, **no GPU**,
software canvas), headless **Chromium 158**, pdf.js 6.5.438, utif2 4.1.0,
synthetic fixtures only:

- The whole pdf.js display layer runs inside our own dedicated module worker on
  OffscreenCanvas. While a 48x36 in sheet was tiled the UI thread had no long
  task (one of 65-74 ms in the first of three runs per fixture), against
  longest tasks of 300-373 ms with pdf.js on the main thread and up to 727 ms
  with pdf.js's own renderer worker [PR Q4].
- Tiles rendered in 4096 px blocks, cut into 512 px tiles, encoded, decoded and
  reassembled put every truth mark within 0.66 px on all 12 fixtures
  (84/84 or 98/98 marks) [PR Q3]. `/Rotate` pages match pre-rotated pages
  pixel for pixel [PR Q3].
- Whole 36x24 in or 48x36 in page tiled at 300 DPI in 0.5-2.9 s after the first
  decode; the first decode costs 0.27-2.7 s [PR Q2].
- The four quiet failure modes in 8.11 (rows Q1-Q4) were all reproduced [PR Q1, Q5].
- Error behaviour of encrypted, truncated, empty, not-a-PDF and blank files
  [PR Q7].
- PNG, JPEG and G4 TIFF (also multi-page) decode and tile with every truth mark
  found [PR Q10].
- The app's CSP (`script-src 'self' 'wasm-unsafe-eval'`, workers from the app
  only) runs module workers and WebAssembly in a worker, and blocks `eval` and
  `new Function` in workers — in Electron, from `app://renderer` [ET 3]. The
  `ptk://` stream handler serves correct byte ranges of a 300 MB file [ET 5].
- **Chromium applies the EXIF orientation tag whatever `imageOrientation`
  says** (found in the design review and re-run for this section with its
  probe scripts, `tmp/review89/t.cjs` and `t2.cjs` — git-ignored scratch; the
  E2 test in 8.11 replaces them — Chromium 158, main thread and worker). A 300x100 JPEG with tag 6 decodes as 100x300
  with `imageOrientation` unset, `'none'`, `'from-image'` and `'flipY'`; one
  with tag 3 decodes as 300x100 with its ink moved from left to right (a
  silent 180° turn); the same bytes with the tag rewritten to 1 decode in
  stored order. Hence the tag rewrite in 8.4.
- pdfjs-dist 6.5.438's image down-sampling rules, read in
  `build/pdf.worker.mjs` (`ImageResizer`, about lines 3403-3465): reduced
  when a side exceeds `MAX_DIM` or the area exceeds `MAX_AREA`; colour JPX
  above 2^30 / (4 x components) pixels (89.5 MP for 3 components); with
  `canvasMaxAreaInBytes: -1` `MAX_AREA` is found by probing canvas sizes on
  the machine, while a non-negative value sets it without probing. Hence the
  pinned option in 8.10 and the detector in 8.11 Q3.
- utif2 4.1.0 (`UTIF.js`, read): an unknown compression only logs "Unknown
  compression" and leaves the page zero-filled; `toRGBA8` returns all-zero
  RGBA for photometric values it does not handle; Deflate needs `pako`
  (declared `^1.0.11`). Hence the allow-list in 8.4.

**UNVERIFIED** — believed, not run:

- **Nothing ran on Windows, in Electron with pdf.js, or on a GPU.** Electron
  45.8.1 ships Chromium 156 (section 15); the raster spike used Chromium 158.
- **The PDF pipeline and the viewer were never combined.** The viewer spike drew
  PNG tiles made by PyMuPDF; the raster spike never drew on screen. The first
  build step that joins them must re-run the registration check of [PR Q3]
  through the app's own tiles and engine ([FX 12] item 5).
- pdf.js has never run under the app's CSP, from `app://`, reading a source
  through `ptk://` with `Range` from inside a worker. `FontFace` loading inside
  the worker under that CSP is untested.
- The native-resolution rule (8.4 step 2) was reasoned from [PR Q3]
  (bit-identical tiles at ratio 1); the detection code ran only as a probe
  [PR Q3, `q03b`], never inside the pipeline.
- That rewriting the orientation tag to 1 in the in-memory bytes (8.4) gives
  stored order in Chromium 156 and for PNG `eXIf` (only JPEG was tried).
- Capturing pdf.js warnings from the nested parse worker (8.10) — designed
  from reading pdf.js, never run.
- Tiling an image above 200 MP end to end (decode alone was measured
  [PR Q5]); a per-block TIFF conversion from utif2's raw buffer.
- Memory released by `page.cleanup()` between pages of one document (only
  `doc.destroy()` was measured [PR Q2]).
- Parallel raster workers; the cost of `ptk://` range reads from a worker;
  Windows disk and antivirus cost per tile file [ET 6].
- Soft masks, transfer functions and knockout groups are not applied in the
  worker (no SVG filters without a DOM) [PR Q4]; no fixture uses them; real
  CAD plots might.
- No real scan and no real CAD plot has been through any of this.

### 8.2 Components and where they run

| Component | Runs in | Job |
|---|---|---|
| Import controller `raster/import.ts` | renderer, main thread | Takes picked or dropped files, copies them through `Platform`, asks the worker to probe each, builds one `importSheets` command per file, reports per-file results. |
| Raster service `raster/service.ts` (implements `raster/api.ts`) | renderer, main thread | Owns the raster worker, the job queue, timeouts and worker restarts; reads and writes the tile cache through `Platform.tiles`; turns tile bytes into `ImageBitmap`s for the engine. Never calls pdf.js. |
| Raster worker `raster/worker/*.ts` | **one** dedicated module Web Worker | pdf.js display layer (`pdf.mjs`), PNG/JPEG decode (`createImageBitmap`), TIFF decode (utif2), level-0 rule, block rendering, halving, checks, tile encoding (`OffscreenCanvas.convertToBlob`). |
| pdf.js parse worker (`pdf.worker.mjs`) | module worker nested in the raster worker, created by us and passed as `new PDFWorker({ port })` [PR Q4]; its entry script is our bootstrap `raster/worker/parseWorker.ts`, which installs the warning capture (8.10) and then imports `pdf.worker.mjs` | PDF parsing and image decoding. |
| Tile store | Electron main process, behind `Platform.tiles` | Files under the cache root, manifest validation, size limit. Tiles are read back through `ptk://` (stream handler, 1.3-2.8 ms per 60 KB tile on Linux [ET 5]); written over IPC (0.17-0.5 ms per file, no fsync, Linux [ET 6]). |
| Source reader | Electron main process (`ptk://`) | Serves the copied source with byte ranges to the worker. |

The worker holds **at most one open document** and runs **one job at a time**.
Two heavy decodes in parallel are not allowed until measured on a Windows PC
with 8-16 GB [PR 12].

**Scheduling** (one queue in the raster service): the render job of the
sheet on screen comes first. If an import is running when a sheet is opened
(or the open sheet's job is resumed), the import is paused **between pages**,
its document closed (`doc.destroy()`), the render job runs, and the import
reopens its file and continues at the next page. Each switch costs a fresh
open and first decode (0.27-2.7 s [PR Q2]); that is accepted so that a sheet
opened during a 2-3 minute import sharpens within seconds. A render job for a
sheet that is no longer on screen is paused (8.7).

### 8.3 Data flow, file to pixels on screen

1. **Import** (8.9): the file is copied into `sources\`; the worker opens the
   copy, fixes each page's level-0 size (8.4), renders the page's *overview
   level* and *thumbnail level* (8.6), and runs the checks of 8.11. One
   `importSheets` command adds the file's sheets. Overview tiles go to the
   tile cache marked *provisional*; the thumbnail image goes to the project's
   `thumbs\`.
2. **Open a sheet**: the engine asks the raster service for a
   `SheetRasterHandle` (8.14). The service reads the tile-set manifest (8.8).
   If the set is complete, every tile comes from disk. If not, a *render job*
   for the sheet is queued (8.7): the worker reopens the source, repeats the
   reproducibility check (8.5), renders level 0 in 4096 px blocks nearest the
   view first, derives levels 1-3 inside each block and levels 4..max at the
   end by halving, encodes 512 px tiles, posts the bytes back; the service
   writes them and tells the engine which tile keys changed. Then the document
   is closed and the decoder released.
3. **Draw**: the engine (section 9) asks for tiles by `TileCoord`; the service
   reads bytes from the cache (`Platform.tiles.read`), decodes with
   `createImageBitmap(blob)` (default options [CV B2]) and hands back the
   bitmap. The engine owns decoded bitmaps from then on (LRU, `close()` on
   eviction, section 9.6).
4. **Never blank**: before any tile exists the engine draws the thumbnail level
   from the project folder; once the overview exists, the overview levels; then
   real tiles as they arrive.

### 8.4 Level 0 — the exact rule

Sheet coordinates are pixels of the sheet's unrotated level-0 raster (D3).
Level 0 is fixed at import and recorded in `Sheet.raster`; it is never changed
afterwards.

**PDF pages.** Level 0 is the page as a correct viewer displays it — `/Rotate`
and `UserUnit` applied, as `page.getViewport` does [PR Q3, Q7] — scaled by
**one** factor `s` in both axes:

```
vp       = page.getViewport({ scale: s })        // one viewport unit at scale 1 = 1/72 in of paper, UserUnit applied
widthPx  = Math.round(vp.width)                  // rounding pinned; PDFium rounds the same page differently [PR Q3, Q11]
heightPx = Math.round(vp.height)
pxPerPoint = s                                    // recorded exactly as a double
pxPerInch  = 72 * s
```

Level-0 pixel `(i, j)` is what `page.render({ canvas, viewport: vp, transform:
[1, 0, 0, 1, -x, -y] })` puts at canvas pixel `(i - x, j - y)` [PR Q3]. Nothing
is fitted per axis, cropped, straightened or resampled afterwards. `s` is
chosen once, at import:

1. Let `vp1 = page.getViewport({ scale: 1 })`.
2. **Native resolution** if the page is one scanned image that covers the page:
   the operator list (tracking `save`/`restore`/`transform` for the CTM, as
   `q03b` does) paints exactly one image, of `iw x ih` pixels in displayed
   orientation, whose transformed unit square **equals the page box**: taken
   into `vp1` space, each of its four edges lies within `0.5 / s` viewport
   units (half an image pixel) of the matching edge of the page box. An image
   that overhangs or falls short of the page box does not qualify: its pixel
   pitch is not `iw / vp1.width`. Let `s = iw / vp1.width`. Use it only if
   **all** hold: `Math.round(vp1.width * s) === iw` and `Math.round(vp1.height
   * s) === ih` (the image's own pixels are square on the page; otherwise
   there is no one factor that reproduces them), `72 * s <= 400`, and
   `iw * ih <= 200,000,000`. This is the only case
   with no resampling at all: tiles are bit-identical to a whole-page render and
   the 0.2-0.33 px bias of non-integer ratios disappears [PR Q3].
3. Otherwise **300 DPI**: `s = 300 / 72`.
4. **Large-page cap**: if `widthPx * heightPx > 200,000,000` with that `s`,
   lower `s` to `d / 72` with `d` the largest whole number of DPI for which
   the product is at most 200,000,000. Only the one factor changes. If even
   `d = 1` does not fit, the page is refused (*too large*). Why 200 MP: canvases
   above 268,435,456 px draw nothing and report nothing [PR Q5]; staying well
   below keeps every derived canvas away from that limit, and the whole-sheet
   level-3 canvas (8.7) small [PR 12]. The cap does **not** protect against
   pdf.js down-sampling a page's images: that depends on each image's own
   pixel count, not on level 0 (the 276 MP image of the 400 DPI fixture is
   still down-sampled at a 155 MP level 0), and is detected separately
   (8.11 Q3). A 48x36 in page at 300 DPI is 155.5 MP and passes [PR Q2].

**Images (PNG, JPEG, one TIFF page).** Level 0 is the image's own pixels in
**stored order**, never resampled: `widthPx`, `heightPx` = the stored width
and height,
`pxPerPoint = null`, `pxPerInch` = the header resolution (PNG pHYs, JFIF
density with units, EXIF 282/283/296, TIFF 282/283/296 [PR Q10]) or `null` when
absent. It is kept exactly as read (299.9994 for a "300 dpi" PNG) and only
rounded for display [PR Q10]; it never feeds a measurement (D3, 8.11 Q13).

- **Orientation tags are never applied** (EXIF orientation 0x0112, TIFF tag
  274). Applying one would make the pixel grid depend on a decoder's
  behaviour, and a 180° turn or a mirror does not change the size, so the
  reproducibility check could not catch a decoder that starts or stops
  applying it. Chromium applies the EXIF tag even with `imageOrientation:
  'none'` (8.1), so the option is not relied on. Instead, before decoding,
  the worker **neutralises the tag in its in-memory copy** (the file in
  `sources\` is never changed): JPEG — in every APP1 `Exif` segment before
  SOS, the IFD0 0x0112 value is overwritten in place with 1 (same length, so
  nothing else moves); PNG — the `eXIf` chunk is dropped from the copy (no CRC
  to fix; the image data does not depend on it). utif2 does not apply TIFF
  tag 274; it is only read. The value found first is kept. A sideways photo is
  turned with the view rotation (D4). Test E2 (8.11) checks stored size **and
  ink position** for tags 3 and 6.
- **Recording** (the accepted constraint "state and record"): `SheetRaster`
  gets two fields, see "Model change" below: `orientationTag` (the value
  found, `null` when absent or for PDF pages) and `orientationApplied`
  (always `false` in this design). The import result shows a note when the
  tag is present and not 1.
- **Pixels not square**: an image is **refused** when any header that states
  a horizontal and a vertical resolution or density — PNG `pHYs` (unit 1
  **or unit 0**, where it is an aspect ratio), JFIF density (units 1, 2 **or
  0**, where it is an aspect ratio), EXIF 282/283, TIFF 282/283 — has an X:Y
  ratio that differs from 1 by more than 0.1 % (*chosen*; ignores rounding
  such as 299.9994 vs 300, catches any real anisotropy). Taken as their own
  pixels, every length off the calibration axis would be wrong.
- **TIFF allow-list** (utif2 fails quietly on the rest, 8.1): before decoding,
  tags 259 (compression) must be one of 1, 2, 3, 4, 5, 7, 8, 32773; 262
  (photometric) one of 0, 1, 2, 3; 258 (bits per sample) one of 1, 8 per
  sample (16-bit and others refused). Anything else is refused as
  *unsupported* with the reason ("This TIFF uses a compression Pipe Takeoff
  cannot read (code 34712). Save it as PDF, PNG or a standard TIFF.").
  `pako` (needed for Deflate) is pinned to an exact version and recorded in
  the renderer string of the recipe (8.8).
- **Size limit for images**: PNG and JPEG up to **300 MP**, TIFF up to 300 MP
  and a raw decoded buffer within the memory budget of 8.13 (*chosen*;
  `createImageBitmap` decodes 256-276 MP PNGs whole in about 0.65 s at
  1.5 GB peak [PR Q5], and blocks are sub-rectangle draws, so no canvas above
  4096 x 4096 is needed). This covers a 48x36 in sheet scanned at 400 dpi
  (276 MP). **Gate**: the limit stays 200 MP until the 276 MP PNG fixture
  (`q05b`) and a 276 MP G4 TIFF have been tiled end to end through the app's
  pipeline with every truth mark found (8.12). Above the limit the image is
  refused (*too large*) with the size and the advice to re-save it at a lower
  resolution or as a PDF. An image is never reduced to fit: that would be a
  resampling whose pixels depend on Chromium's resampler.

**Model change** (to be made in section 4, `core/model.ts` rule V4 and the
project-file validator while `schemaVersion` is 1; this section depends on
it):

```ts
interface SheetRaster {
  // ...widthPx, heightPx, pxPerInch, pxPerPoint as today
  orientationTag: number | null;       // image: EXIF/TIFF orientation value found, null if none; PDF: null
  orientationApplied: false;           // V4: must be false (no recipe applies a tag)
  pdfPage: {                           // PDF: as read at import (8.5); image: null
    view: [number, number, number, number];   // page.view (CropBox ∩ MediaBox), PDF units
    rotate: 0 | 90 | 180 | 270;               // page.rotate
    userUnit: number;                         // page.userUnit
  } | null;
}
```

The TSDoc of `pxPerPoint` should say it is the `scale` passed to
`getViewport`, which includes `UserUnit`: pixels per 1/72 in of paper, not per
default user-space unit when `UserUnit` ≠ 1.

**Never from metadata.** Header DPI, `pxPerInch`, a title block or a page size
never set the scale. Calibration by the user is the only source [FX 12 item 7].

### 8.5 The reproducibility check

`widthPx x heightPx` must come out the same every time tiles are made again:
cache deleted, a new program version (new pdf.js, new decoders), another
computer.

- **When**: every time the worker opens a source to render anything for an
  existing sheet (overview, blocks), **before any tile is written**.
- **What**, in this order:
  1. The source file's size against `Source.byteLength` → `source-changed`.
  2. **Size**: PDF: `Math.round` of `page.getViewport({ scale: pxPerPoint })`'s
     width and height with the recorded `pxPerPoint`; image: the stored width
     and height. Compared with the recorded `widthPx`, `heightPx` →
     `size-mismatch`.
  3. **Page box** (PDF): `page.view`, `page.rotate`, `page.userUnit` against
     the recorded `pdfPage` (exact equality; they are numbers read from the
     same file) → `content-mismatch`. Catches a different CropBox/MediaBox
     origin or rotation that happens to keep the size.
  4. **Content**: the worker renders the overview level and halves it to the
     thumbnail level exactly as at import (8.6; same code path, 41-324 ms
     [PR Q2]) and compares that image with the stored thumbnail, which is
     written once at import and never replaced, so it is the reference. It
     fails when the ink centroid (pixels darker than 200, weighted by
     darkness) moves more than 0.25 thumbnail px in either axis, or the mean
     absolute grey difference exceeds 8/255 (both *chosen*; to be set from the
     fixture matrix so that every fixture passes against itself under a
     different renderer version and fails for a 180° turn, a mirror and a
     shift of a quarter thumbnail pixel) → `content-mismatch`. A blank page
     (no ink) skips the centroid test. This catches flips, mirrors, wrong page
     boxes and shifts down to about `2^kt / 4` level-0 px (for a 48x36 in
     sheet at 300 DPI, `kt` = 6: 16 px); a smaller shift of the picture with
     the size unchanged is **not** detectable this way and is bounded only by
     the registration suite of 8.12, which every pdf.js, utif2 or Electron
     upgrade must pass.
- **On mismatch**: the tiles are rendered at the size that came out, into a tile
  set whose recipe (8.8) carries that size, so the picture can still be seen.
  The sheet's `SheetRasterHandle.status` is `size-mismatch`,
  `content-mismatch` or `source-changed`, with what was compared. The
  **engine itself** then shows the sheet **without its takeoff** (geometry
  not drawn, `hitTest` returns `[]`, no tool events, section 9.14); the UI
  cannot turn that off. In that state fit, zoom limits and placement use the
  pyramid the tiles were made at, and the stored thumbnail is not drawn (it
  belongs to the recorded picture); the new overview is the stand-in. The
  workspace says why, for example: "This drawing now comes out at
  10901 x 7351 pixels; the takeoff on it was drawn at 10900 x 7351. To keep
  lines from landing in the wrong place, the takeoff on this sheet is hidden
  and cannot be changed. Nothing has been lost." (For `content-mismatch`:
  "This drawing now comes out differently from when the takeoff was drawn on
  it ...", same ending.) The sheet record is never rewritten to the new size.
- A tile set already in the cache with a matching recipe is used without
  reopening the source, so no check runs and none is needed: those tiles are
  the ones the takeoff was drawn on.

### 8.6 The tile pyramid

Exactly the pyramid of `core/tiles.ts`: level `k` is `ceil(W/2^k) x
ceil(H/2^k)`; 512 px tiles counted from the top-left, edge tiles cropped, not
padded; `maxLevel` is the first level that fits in one tile; tile key
`level/col_row` (`tileKey`). Placement and level choice are section 9.6.

- **Level 0** comes from the renderer (8.7). **Levels 1 and up are made by
  halving the level below** — `drawImage` at exactly 0.5 onto a white canvas
  of size `ceil(w/2) x ceil(h/2)`. On scans halving is as faithful as
  re-rendering and about 10x cheaper; on vector pages re-rendering turns dense
  hairlines into a dark mesh while halving keeps them light grey as a reduced
  plot looks [PR Q9]. Smoothing quality high or low gave identical results
  [PR Q9]. A `min` (darkest-wins) filter is not used: it makes the sheet 2-7x
  too dark zoomed out [CV B5]. The last column or row of an odd-sized level
  half-covers white; that is the hang-over pixel `tiles.ts` describes.
- **Overview level** `ko`: the smallest level whose width and height are both at
  most 2048. For a PDF page rendered at import **directly by pdf.js** at scale
  `s / 2^ko` into
  a canvas of exactly that level's size (same placement rule as level 0, so it
  is in register with it), then halved up to `maxLevel`; for an image, made
  by halving the decoded image block by block. These tiles are
  written with `provisional: true` and replaced by the full render. Cost of a
  2048 px overview: 41-324 ms after the first decode [PR Q2].
- **Thumbnail level** `kt`: the smallest `k` for which `ceil(W/2^k)` and
  `ceil(H/2^k)` are both at most 256, made by halving the overview. It may lie
  **above** `maxLevel` (a level `PyramidInfo` does not list), so its placement
  is defined here and not through `tileRectLevel`: an image of exactly
  `ceil(W/2^kt) x ceil(H/2^kt)` px, origin at sheet (0, 0), one image pixel =
  `2^kt` sheet px (its last column/row hangs over the sheet edge exactly as a
  pyramid level's does). `core/tiles.ts` gets `levelSize(widthPx, heightPx, k)`
  for any integer `k >= 0` (to be added; `requireLevel` rejects `k > maxLevel`
  today). Stored in the project's `thumbs\<sheetId>.png`, **written once at
  import and never replaced**: it is both the never-blank stand-in, drawn **in
  register** even when the tile cache is empty, and the reference of the
  content check (8.5).

### 8.7 Rendering a sheet

A render job covers one sheet.

1. Open the source (8.10); run the reproducibility check (8.5), which also
   re-renders the overview (provisional tiles of the new set).
2. Split level 0 into **blocks of 4096 x 4096** px aligned to multiples of 4096
   (edge blocks cropped). One pdf.js `render` call per block, never one per tile:
   per-tile rendering tiled the JPEG page in 13.7 s and the vector page in
   39.6 s, 4096 blocks in 1.2 s and 1.25 s; 8192 blocks were slower again and
   use more memory [PR Q2]. For PNG/JPEG a block is a `drawImage` of the
   sub-rectangle of the decoded `ImageBitmap`. For TIFF the page is decoded
   once with utif2 into its **raw** buffer (1 bit per pixel for G4: 25 MB at
   200 MP) and each block is converted to RGBA on its own (`raster/worker/
   tiffBlock.ts`, for the photometric values of the allow-list in 8.4) and
   put into the block canvas; a whole-page RGBA copy (`toRGBA8`) is never
   made.
3. Each block canvas is filled white (`render({ background: 'white' })` or a
   `fillRect` for images), then checked (8.11 Q2, Q5, Q11).
4. Inside the block, halve to levels 1, 2, 3 (4096 / 2^3 = 512, so blocks stay
   aligned to tiles up to level 3). Cut each level into its tiles, encode, post
   the bytes with their keys (transferred `ArrayBuffer`s).
5. Keep the block's level-3 image in a whole-sheet level-3 canvas (at most
   300 MP / 64 = 4.7 MP). After the last block, halve it to levels
   4..maxLevel and write those tiles. The stored thumbnail is not touched
   (8.6).
6. Write the manifest after each block (tiles first, then the manifest that
   lists them), mark the set complete at the end, then `doc.destroy()`.

**Order**: blocks nearest the engine's current view first, then the rest by
distance; `prioritize()` (8.14) reorders the remaining blocks when the view
moves. A job for a sheet that is no longer open is paused after its current
block (its finished blocks stay valid) and resumed when the sheet is opened
again. Progress ("Sharpening 43 %") is finished blocks / all blocks.

**Tile format**, recorded in the manifest [PR Q8]:
- **WebP lossless** (`convertToBlob({ type: 'image/webp', quality: 1 })`, exact:
  0 differing pixels) when the page is vector-only, or every image it paints is
  an image mask or 1 bit per component, or the image file is 1-bit:
  1.4-2.1 KB and 2.6-4.6 ms per tile.
- **JPEG quality 0.9** otherwise (continuous-tone scans): 1.3 ms and about
  21 KB per tile, worst error 13/255, no edge moved [PR Q8]. WebP lossless on
  such pages cost 17.5-40 ms per tile (15.3 s against 2.8 s for the 276 MP
  page) [PR Q8].
- Where pdf.js does not tell the worker an image's bit depth, the page counts as
  continuous tone (UNVERIFIED how reliably pdf.js 6.5 exposes it). The only cost
  of a wrong guess is file size or grey fringes, never a moved line.

### 8.8 The tile cache

**Location**: `<cacheRoot>\<projectId>\<sheetId>\<recipeId>\` with `cacheRoot`
= `<LocalAppData>\Pipe Takeoff\TileCache` (section 7; `PTK_CACHE_DIR`
overrides). Inside: `manifest.json` and `<level>\<col>_<row>.webp|.jpg`.

**Recipe and key.** `recipeId` = the first 16 hex digits of the SHA-256 of the
canonical JSON of the recipe:

```ts
interface TileRecipe {
  rasterVersion: number;          // app constant RASTER_VERSION; bumped on ANY change to rendering code or options
  renderer: string;               // e.g. 'pdfjs-dist@6.5.438', 'image@1', 'utif2@4.1.0+pako@<pinned>'
  chromium: number;               // major of process.versions.chrome: decoders, canvas resampling and encoders are Chromium's
  source: { file: string; byteLength: number; pageIndex: number };
  widthPx: number; heightPx: number;      // the size the tiles were made at (recorded, or the mismatching one, 8.5)
  pxPerPoint: number | null;
  tileSize: 512;
  format: 'webp-lossless' | 'jpeg-0.9';
}
```

The format is decided while rendering, so the recipe that names the folder
leaves `format` out and the manifest records it.

**Manifest** (`TileManifest`): the recipe, `format`, `complete: boolean`,
`blocksDone: number[]`, `provisionalLevels: number[]`, `notes` (8.11),
`createdAt`, `lastUsedAt`. A tile file is trusted only if the manifest lists
its block (or its level as finished); a file without that is ignored and
rewritten. A manifest that does not parse or validate makes the whole set
invalid: it is deleted and rebuilt.

**Invalidation** is by recipe only: anything that could change a pixel changes
the recipe, hence the folder. A new program version with a new pdf.js or a
bumped `RASTER_VERSION` or a new Electron (new Chromium major) therefore
re-renders, which also re-runs the reproducibility check (8.5) on this
computer instead of letting drift show up first on another one. When a new set for a sheet is complete, the sheet's
other recipe folders are deleted. A tile that fails to decode is deleted and
its block re-rendered.

**Size limit**: 2 GB for the whole cache (*chosen*; a setting). Measured
sizes for scale: a 48x36 in G4 sheet is 4.5 MB as PNG and smaller as WebP
lossless; the 276 MP JPEG sheet 56.7 MB as PNG [PR Q2], about 21 KB per tile as
JPEG 0.9 [PR Q8]. The main process enforces it at start-up and whenever a set
completes: whole sets are deleted, least recently used first (`lastUsedAt`),
never a set that is open. The main process knows which sets are open because
the raster service tells it: `tiles.retain(set)` when a `SheetRasterHandle`
(or a render or import job) starts using a set, `tiles.release(set)` when it
stops; retains are counted and all dropped when the window's renderer goes
away. (Section 12's `tiles` gains these two calls.) Deleting costs time,
never data (section 7).

**Platform types** (`platform/types.ts`, used by section 12's `tiles`):

```ts
interface TileSetKey { projectId: Id; sheetId: Id; recipeId: string }
interface TileKey { set: TileSetKey; name: string }   // `${tileKey(l, c, r)}.webp|.jpg`, or 'manifest.json'
type TileIndex = TileManifest | null                   // index(): the validated manifest, null if none
```

Two projects with the same id (a copy made in Explorer) share a cache folder.
That is harmless: identical recipes mean identical pixels, and different ones
use different folders.

### 8.9 Import

**What can be imported.** Type is decided from the first bytes, not the
extension: `%PDF-` within the first 1024 bytes → PDF; PNG signature; JPEG
`FF D8 FF`; TIFF `II*\0` or `MM\0*`. Anything else is *unsupported*. A folder
imports the supported files directly inside it (not sub-folders), in natural
name order. Batches are processed one file at a time in the order given.

**Per file:**

1. **Copy** into `sources\` (`Platform.sources.add`) under a unique bare file
   name. Everything after this works on the copy, so what was checked is what
   is kept. If anything below fails, the copy is deleted (and the open-time
   sweep catches leftovers).
2. **Open** (8.10) with a 60 s timeout (the spike's example value; a missing
   worker script otherwise hangs forever [PR Q1]).
3. **Enumerate pages**: PDF page count, `getPageLabels()`, per page `view`,
   `rotate`, `userUnit`, `getViewport({ scale: 1 })` [PR Q7]; TIFF: one page
   per IFD [PR Q10]; PNG/JPEG: one page.
4. **Per page**: operator list analysis (native image, image sizes for 8.11 Q3,
   bit depth for 8.7); the level-0 rule (8.4); render the overview level and
   thumbnail (8.6); checks (8.11). Ids for the source and sheets are made here
   so overview tiles can be written under the right sheet id. `page.cleanup()`
   after each page.
5. **Add**: one `importSheets` command **per file** (one undo step named
   "Import <file name>"), so a long bid set shows its sheets as each file
   finishes and one bad file sinks nothing. Sheet name: the PDF page label when
   present and not empty, else the file name without extension, with
   " p. N" added for files of more than one page.

Time: open 58-66 ms; the first decode dominates: 0.27-2.7 s per page [PR Q2].
A 100-sheet set of 48x36 in G4 scans is about 2-3 minutes in one worker
(UNVERIFIED extrapolation [PR 12]).

**Per-file results** (shown as a list when the batch ends; also in the log):

| Outcome | Cause, as detected | Message (plain words) |
|---|---|---|
| imported | — | "12 sheets added." plus any notes (below). |
| password | `PasswordException` code 1 [PR Q7] | "This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy." |
| damaged | `InvalidPDFException` (truncated, not a PDF, empty) [PR Q7]; image decode error | "This file is damaged or is not a PDF, so it could not be added." |
| unsupported | first bytes match no supported type; TIFF outside the allow-list (8.4) | "Pipe Takeoff can only add PDF, PNG, JPEG and TIFF files." / for TIFF the code that is not supported and "Save it as PDF, PNG or a standard TIFF." |
| too large | image above the image limit of 8.4 (200 MP until its gate passes, then 300 MP) or a TIFF whose raw buffer exceeds the budget of 8.13 (checked from the header before decoding); PDF page that does not fit 200 MP even at 1 DPI | "This drawing is too large to add (W x H pixels). Save it at a lower resolution or as a PDF and add that." |
| pixels not square | an image header's X:Y resolution or density ratio differs from 1 by more than 0.1 % (8.4) | "This image's pixels are not square, so lengths would be wrong in one direction. Re-scan or re-save it with equal horizontal and vertical resolution." |
| not responding | open or a page exceeded 60 s; the worker is terminated and started again | "The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff." |
| program damaged | start-up self-test failed (8.11 Q1); `importFiles` waits for `selfTest()` before touching a PDF | "Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it." |
| could not copy | file system error copying into the project | the operating system's reason, and the file name |

Owner-password PDFs open silently and import normally; nothing is said
[PR Q7]. **User-password PDFs are refused in Phase 1**, which differs from the
spike's suggestion to ask for the password: tiles must be re-renderable at any
time (8.5), which would mean asking again on every cache rebuild or storing a
secret in a JSON file.

**Notes on imported sheets** (shown in the result and as a marker on the
sheet's thumbnail): *Blank page?* (overview has no pixel darker than 200
[PR Q7, Q9 metric]); *Shown at reduced resolution* (the cap in 8.4 lowered the
DPI: "shown at 212 DPI"); *Reduced sharpness* (8.11 Q3); *Image orientation
not applied* (tag present and not 1); *Part of this page could not be drawn*
(8.11 Q11: a decoder warning during the overview render; the sheet is still
added, since the estimator may need the rest of it, and the note stays on the
sheet).

### 8.10 pdf.js set-up, bundled assets, no network, no scripts

Pinned **pdfjs-dist 6.5.438** and **utif2 4.1.0** (exact versions, like every
pin in section 15).

`getDocument` options [PR 12]: `wasmUrl`, `cMapUrl` (+ `cMapPacked: true`),
`standardFontDataUrl`, `iccUrl`, each a `URL` object (string URLs resolve
against `window.location`, which a worker lacks [PR Q4]) pointing at
`app://renderer/pdfjs/{wasm,cmaps,standard_fonts,iccs}/`; `useSystemFonts:
false` (same text on every machine; UNVERIFIED on Windows); `useWorkerFetch:
true`; `ownerDocument: self`; a `CanvasFactory` on OffscreenCanvas with
`willReadFrequently: true`; a `FilterFactory` that returns `'none'`; the nested
parse worker as `worker: new PDFWorker({ port })`; `range`: a
`PDFDataRangeTransport` subclass whose `requestDataRange(begin, end)` does
`fetch(ptkUrl, { headers: { Range } })`, with `disableStream: true,
disableAutoFetch: true` (9.1 MiB read to render page 63 of a 300 MB PDF,
against 216-298 MiB with the defaults [PR Q6]). With the browser backend
(tests) the source arrives as bytes and goes in as `data`. `maxImageSize`
stays at its default (8.11 Q4). **`canvasMaxAreaInBytes: 4 * 268435456`**:
with the default `-1` pdf.js finds its image-area limit by probing canvas
sizes on the machine, so where images get down-sampled could differ between
computers; a non-negative value sets `MAX_AREA` (268,435,456 px) without
probing (8.1). `verbosity: 1` (warnings, the default, stated explicitly
because 8.11 Q11 depends on it). A unit test asserts the whole options
object.

**Warning capture** (8.11 Q11). pdf.js reports decoder trouble only as
`console.log('Warning: ...')` in whichever worker hit it [PR Q1]. Both workers
start with a few lines that run **before** pdf.js is imported: the raster
worker's entry module, and `raster/worker/parseWorker.ts`, the entry script of
the nested parse worker, which then imports `pdf.worker.mjs` dynamically. Each
wraps `console.log` and `console.warn`, passes everything through to the log,
and forwards lines starting with `Warning:` to the raster worker (the parse
worker posts `{ ptkWarning: text }` on its own port; pdf.js's message handler
ignores messages without its source and target names). The raster worker
runs one page or block at a time, so a warning belongs to the page or block
being rendered. UNVERIFIED (designed from reading pdf.js); the withholding
tests of 8.12 prove it.

**Shipped files** (copied into the build, served from `app://renderer`):
`build/pdf.mjs` (bundled into the raster worker), `build/pdf.worker.mjs` (its
own file, imported by `parseWorker.ts`), `wasm/` (`jbig2.wasm`, `openjpeg.wasm`,
`qcms_bg.wasm` **and** the two `*_nowasm_fallback.js`), `cmaps/`,
`standard_fonts/`, `iccs/` [PR Q1]. Not shipped: `pdf.sandbox.mjs`,
`pdf.renderer.mjs`, `wasm/quickjs-eval.*`, `web/`, `legacy/`,
`image_decoders/` — nothing requested them in any spike run (UNVERIFIED that
nothing ever does; the packaged-build test in 8.12 is the gate).

**Asset manifest**: the build writes `pdfjs/assets.json` listing path, size
and SHA-256 of every shipped pdf.js file (`wasm/`, `cmaps/`,
`standard_fonts/`, `iccs/`, `pdf.worker.mjs`) and of the raster worker bundle
and `parseWorker` script. The start-up self-test (8.11 Q1) checks it.

**No network** (rule 4): every URL above is `app://` or `ptk://`; the CSP has
no remote origin and needs `ptk:` in `connect-src` and `img-src` (section 15
policy, which [ET 3] lists with the spike's scheme names). **No script
evaluation from PDFs**: only the display layer is used (no annotation layer,
no scripting, no XFA forms); `quickjs-eval` is not shipped; the CSP blocks
`eval` and `new Function` in workers [ET 3]. Annotation appearance streams
(stamps, redlines) are drawn as a viewer would, by pdf.js's default.

**utif2** is a classic script that sets `self.UTIF`; the spike loaded it by
fetching and evaluating its text [PR Q10], which the app's CSP forbids. It is
bundled into the worker as a module import instead (UNVERIFIED that it bundles
without changes).

### 8.11 Quiet failure modes and how each is detected

None of these throws by itself; each has its own detector. "Q" rows are
failures of decoders and renderers (Q1-Q10 from the raster spike, Q11-Q12
from the design review), "E" rows of encoding and file handling.

| # | Failure (evidence) | Detector | Shown as |
|---|---|---|---|
| Q1 | Shipped pdf.js asset missing or damaged: `wasm/` missing makes G4, JBIG2 and JPX pages render **blank**; missing CMaps drop text; missing standard fonts or ICC profiles fall back **silently** (system font; CMYK off by up to 20/255), all with console warnings only [PR Q1]. | **Start-up self-test** in the worker, in the background after the home screen appears. (a) **Asset check**, deterministic: fetch every file of `pdfjs/assets.json` (8.10) through `app://` and compare size and SHA-256 — this is what covers fonts, CMaps and ICC, whose loss hardly changes dark pixels. (b) **Canary render**: a bundled canary PDF (a G4, a JBIG2 and a JPX image) must put ink in each known box: at least 25 % of the dark-pixel count recorded at build time (presence, not equality, because anti-aliasing and raster backends differ between machines and GPUs); and no warning may be captured (Q11). `importFiles` and every PDF render wait for the result. Runs in the packaged-build test, also in the Windows CI job once that exists (section 15). | PDF import and PDF rendering blocked; banner "Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it." Image files still work. |
| Q2 | Canvas over 268,435,456 px: **transparent**, no error [PR Q5, FX 9.1]. | Every canvas the raster code makes goes through one helper that throws when its area exceeds 4096 x 4096 or a side exceeds 32,767 [PR Q5] (blocks, overview and the level-3 sheet canvas all fit); after every block render the block is read back (`getImageData`) and must be **fully opaque** (min alpha 255). | Block failure: the job stops, the sheet shows "This drawing could not be drawn at full sharpness" and keeps its overview. |
| Q3 | A page image **silently down-sampled** by pdf.js [PR Q5]; the rules are in 8.1. | Operator list, per painted image, the same rules as pdf.js with the pinned limits (8.10): any side above 32,767, or `w * h > 268,435,456`, or a JPX image with `w * h > 2^30 / (4 * components)` (89.5 MP for colour). A unit test runs the rule against pdf.js's own `ImageResizer` decisions on the fixtures, so an upgrade that changes the rules fails it. | Note "This scan is very large; it is shown at reduced sharpness. Measurements are not affected." |
| Q4 | `maxImageSize` **removes** an image silently [PR Q5]. | Never set; unit test on the options object. | — |
| Q5 | A **block** render comes out blank where the overview, rendered separately, has content (a block-only failure: memory, canvas, a decoder failing at one size only). It does **not** catch a decoder failure common to the block and the overview (they share the decoder); Q11 covers that. | **Ink check**: for each block, the overview level's pixels inside the block's footprint are counted darker than 200; if any are, the block must have at least one pixel darker than 200. Halved levels are made from checked blocks. | As Q2. |
| Q6 | Parse worker script missing: `getDocument` **hangs forever** [PR Q1]. | Timeout on every worker request: 60 s for open and per page or block (*chosen*, from the spike's example). On timeout the worker is terminated and recreated. | "not responding" (8.9). |
| Q7 | Blank page in the PDF (0 dark pixels, no error) [PR Q7]. | Overview has no pixel darker than 200. | Note "Blank page?" on the thumbnail. |
| Q8 | Drift between program versions: size [PR Q3, Q11], page box, or a picture moved, flipped or mirrored at the same size (one renderer drew a W px image across W+1 px [FX 9.2]; orientation, 8.1). | Reproducibility check (8.5): size, page box, content against the stored thumbnail. Shifts below about `2^kt / 4` level-0 px are only caught by the registration suite (8.12) on upgrade. | Sheet shown without takeoff, with the reason (engine-enforced, 9.14). |
| Q9 | Source file in `sources\` replaced or damaged after import. | Byte length vs `Source.byteLength` (8.5); open errors. | "The drawing file for this sheet has changed" (takeoff hidden) or "...is missing from the project folder" (section 13: runs still draw). |
| Q10 | Truncated PDF accepted as a blank page (MuPDF does this; pdf.js 6.5.438 raises) [FX 9.5, 12 item 6]. | Import tests assert `InvalidPDFException` / `PasswordException` on the fixtures, so a pdf.js upgrade that starts "repairing" is noticed. | — |
| Q11 | An image **fails to decode** inside pdf.js (a JBIG2, CCITT or JPX strip of a scan, a decoder that failed to initialise, a CMap or font that failed to load): that part is left white, warning only [PR Q1]. A real scanner PDF split into strips would lose one band, and the ink check (Q5) cannot see it because the overview loses the same band. | Warning capture (8.10). Any captured warning matching the decoder-failure list (`raster/worker/warnings.ts`: "failed to initialize", "Unable to decode", "JBIG2", "JPX", "CCITT", "Unable to load", "fetchStandardFontData", "CMap", "ICC" — kept in one file; a test asserts each withholding case of [PR Q1] matches) marks the page or block. Other warnings are only logged. | The block's tiles are still written (the rest of it is valid; rendering again gives the same result), and the sheet gets a **persistent** note, shown as a banner whenever it is open and on its thumbnail: "Part of this drawing could not be decoded and is shown blank. Pipes in that part may be missing from the drawing as shown." with the warning in the details. |
| Q12 | utif2 decodes an unsupported TIFF as a zero-filled or white page, log only (8.1). | Allow-list of compression, photometric and bits per sample, checked before decoding (8.4). | "unsupported" with the code (8.9). |
| E1 | Torn or corrupt tile file in the cache. | Manifest lists finished blocks only after their tiles; `createImageBitmap` failure deletes the tile and re-renders its block. | Briefly the coarser stand-in. |
| E2 | Orientation tag applied by a decoder after all — Chromium does, even with `imageOrientation: 'none'` (8.1). | Tag neutralised in the in-memory copy before decoding (8.4). **Import test** with fixtures to be added: JPEG (APP1 Exif), PNG (`eXIf`) and TIFF (tag 274), each with tag 3 and tag 6, ink in a known corner: each must import at its stored width and height **with the ink in the stored corner**, and record the tag found. | — |

### 8.12 Tests specific to this section

- Fixture matrix of section 14 through the **app's own** pipeline: marks found
  through tiles at every level, worst error within 1 px, as in [PR Q3]; the
  276 MP fixture `plan-arch-e-400dpi-jpeg.pdf` is the regression test for Q2,
  Q3 and the cap [FX 12 item 4].
- Recorded `widthPx x heightPx` of every fixture page is a stored expectation;
  a pdf.js upgrade that changes one fails the build.
- Packaged build: a canary render with a request log; any 404 or any request
  outside `app://` and `ptk://` fails (catches missing assets, Q1, Q6, rule 4).
- Withholding tests: start the app with `wasm/`, then one CMap, one standard
  font, one ICC profile removed or altered; the self-test must fail loudly
  each time (asset check), and with `wasm/` removed the canary must too.
- **Mismatch path**: add 1 to a sheet's `widthPx` in `project.json`, delete
  its tile set, open it: the takeoff is not drawn, `hitTest` returns `[]`,
  tools get no events, the message of 8.5 shows, and the UI cannot show the
  takeoff. The same with `pdfPage.view` altered, and with the stored thumbnail
  replaced by its 180° turn (`content-mismatch`); and a fixture re-rendered
  unchanged must pass the content check.
- **Ink check**: a test hook blanks one block after rendering; the job must
  stop with the Q2/Q5 message and the overview stay.
- **Warning capture**: a fixture PDF with one JBIG2 strip whose data is
  damaged must import with the Q11 note; every fixture of the matrix must
  import with none (no false alarms).
- **Registration of provisional overview tiles**, measured through the app's
  own tiles and engine against the truth marks (overview level within 1
  overview px), as for final tiles.
- **Orientation fixtures** of E2.
- **TIFF**: LZW, Deflate (through the pinned `pako`), JPEG-in-TIFF and
  PackBits fixtures with truth marks; one TIFF per refused compression and
  photometric value, each refused with its code.
- **Image limit gate** (8.4): the 276 MP PNG `q05b` and a 276 MP G4 TIFF tiled
  end to end with every truth mark found and peak RSS recorded; until this
  passes the limit is 200 MP.
- **CSP on every `app://` response**: the packaged-build test checks the
  `Content-Security-Policy` header on every response, including
  the raster worker script, `parseWorker` and `pdf.worker.mjs`, and runs the
  `eval` / `new Function` probe inside the **nested** parse worker as well
  ([ET 3] checked a first-level worker only).

### 8.13 Memory and time budgets

- Raster worker transient peak during a page's first decode: up to about
  2.1 GB for a 48x36 in G4 page at 300 DPI, 1.2 GB JBIG2, 0.8-1.5 GB JPEG pages
  (renderer process RSS) [PR Q2]. Budget 2.5 GB, released after each sheet
  (`doc.destroy()` returned within about 40 MB of baseline [PR Q2]).
- TIFF: the spike decoded to whole-page RGBA (an 81 MP G4 TIFF: about 1 s,
  650 MB transient [PR Q10]); scaled up, a 200 MP page would need about
  2.4 GB (raw + RGBA + ImageBitmap copy) in the process that also runs the UI.
  So the app keeps only utif2's raw buffer and converts per 4096² block
  (64 MB RGBA at a time, 8.7). Before decoding, `width * height * bitsPerPixel
  / 8` (from the header) must be at most 1.2 GB (*chosen*, inside the 2.5 GB
  worker budget), else *too large*. UNVERIFIED: utif2 may hold its own
  intermediate buffers while decoding; the gate in 8.12 measures peak RSS.
- PNG/JPEG: the decoded `ImageBitmap` is 4 bytes per pixel, 1.1 GB at 276 MP;
  decoding peaked at 1.5 GB [PR Q5]. It is released (`close()`) at the end of
  the job.
- The worker shares the renderer process with the engine (whose RSS is about
  270 MB plus its tile cache [CV B2]). Whether 8 GB Windows PCs cope:
  UNVERIFIED.

### 8.14 Interface: `src/raster/api.ts`

```ts
export function createRasterService(platform: Platform, options?: { workerUrl?: URL; timeoutMs?: number }): RasterService;

export interface RasterService {
  /** Start-up asset check and canary (8.11 Q1). Resolves once; later calls return the same result. */
  selfTest(): Promise<SelfTestResult>;              // { ok: true } | { ok: false; reason: string }
  /** Probe already-copied files and build their import commands (8.9). One result per file, in order.
   *  Waits for selfTest() before any PDF work; PDFs get 'program-damaged' if it failed. */
  importFiles(project: ProjectHandle, files: readonly ImportInput[], ids: IdGenerator,
              onProgress: (p: ImportProgress) => void, signal?: AbortSignal): Promise<FileImportResult[]>;
  /** Raster access for one sheet while it is open. */
  openSheet(project: ProjectHandle, projectId: Id, sheet: Sheet, source: Source): SheetRasterHandle;
}

export interface ImportInput { picked: PickedFile; stored: { file: string; byteLength: number } }

export type FileImportResult =
  | { outcome: 'imported'; originalName: string; command: ImportSheetsArgs; notes: SheetNote[] }
  | { outcome: 'password' | 'damaged' | 'unsupported' | 'too-large' | 'pixels-not-square'
             | 'not-responding' | 'program-damaged' | 'could-not-copy' | 'failed';
      originalName: string; message: string; detail?: string };

export type SheetNote =
  | { kind: 'blank-page' } | { kind: 'lowered-resolution'; dpi: number }
  | { kind: 'reduced-sharpness' } | { kind: 'orientation-not-applied'; tag: number }
  | { kind: 'decode-warning'; warning: string };                       // 8.11 Q11

export interface SheetRasterHandle {
  readonly sheetId: Id;
  /** The pyramid of the RECORDED size; after a mismatch status, of the size the tiles were made at
   *  (it can change once, when the check of 8.5 runs; announced through onChange). */
  pyramid(): PyramidInfo;
  status(): RasterStatus;
  /** Decoded tile from cache, or null if not rendered yet. Never waits for rendering. Abortable. */
  getTile(coord: TileCoord, signal: AbortSignal): Promise<ImageBitmap | null>;
  /** The thumbnail level kt (never-blank stand-in, 8.6), from the project folder: ceil(W/2^kt) x ceil(H/2^kt),
   *  origin 0, 2^kt sheet px per image px; kt may exceed maxLevel. null while a mismatch status holds. */
  getThumbnail(): Promise<{ level: number; bitmap: ImageBitmap } | null>;
  /** Persistent notes of this sheet (8.11 Q3, Q11), from the manifest. */
  notes(): readonly SheetNote[];
  /** Which tiles exist and whether they are provisional, from the manifest. */
  has(coord: TileCoord): 'final' | 'provisional' | 'missing';
  /** Render the blocks under these sheet bounds next. */
  prioritize(sheetBounds: Bounds): void;
  /** Called with changed tile keys and with status changes. Returns an unsubscribe function. */
  onChange(cb: (change: { tiles?: readonly TileCoord[]; status?: RasterStatus }) => void): () => void;
  close(): void;                                       // pauses the render job; frees nothing the engine owns
}

export type RasterStatus =
  | { kind: 'ready' }
  | { kind: 'rendering'; blocksDone: number; blocksTotal: number }
  | { kind: 'size-mismatch'; recorded: Size; actual: Size }
  | { kind: 'content-mismatch'; what: 'page-box' | 'content'; detail: string }
  | { kind: 'source-changed'; recordedBytes: number; actualBytes: number }
  | { kind: 'source-missing'; file: string }
  | { kind: 'program-damaged' }
  | { kind: 'failed'; message: string; detail?: string };

/** The statuses on which the engine hides the takeoff by itself (9.14). */
export function hidesTakeoff(status: RasterStatus): boolean;   // size-mismatch, content-mismatch, source-changed
```

`ImportSheetsArgs`, `Sheet`, `Source`, `Id` come from `core`; `PyramidInfo`,
`TileCoord` from `core/tiles.ts`; `Bounds`, `Size` from `core/geometry.ts`;
`Platform`, `ProjectHandle`, `PickedFile` from `platform/types.ts`. Worker
messages are private to `raster/` (`raster/worker/protocol.ts`).

### 8.15 Later phases, and what is left open

- **Printable markup (open decision 9)**: the block renderer is one internal
  function `renderRegion(source, pageIndex, pxPerPoint, rect) → canvas`; a
  print path calls it per page piece at print resolution, with the same
  4096 px canvas limit, and draws geometry over it with `drawGeometry`
  (section 9.7). Nothing in Phase 1 has to change for that.
- **More sheets or bigger sets**: a second raster worker can be added behind
  the same queue once memory is measured on Windows [PR Q14].
- **Asking for a PDF password** can be added later if the password is kept out
  of the project file (for example, decrypting the copy once on import).
- **Images above 300 MP** stay refused. Reducing one to fit would need a
  recorded reduction factor and a resampler whose pixels do not depend on
  Chromium; not designed.
- **Applying orientation tags** would be a new recipe and a model value
  `orientationApplied: true`, never a change to existing sheets.
- **Depends on changes outside this section**: the `SheetRaster` fields of
  8.4 (section 4, `core/model.ts`, V4), `levelSize` in `core/tiles.ts` (8.6),
  `tiles.retain` / `tiles.release` in section 12 (8.8).

---

## 9. Canvas engine

Final for Phase 1. Evidence as in section 8 (**[CV Bn]** mainly). The
viewer spike ran in headless Chromium 158 on Linux with a **software** canvas
(`2d_canvas: unavailable_software`, SwiftShader) [CV 1]; its frame times are
pessimistic and are read for relative cost and for what scales badly.

### 9.1 What is verified and what is not

**VERIFIED** (Linux, Chromium 158, no GPU, 1600 x 900 CSS viewport, ARCH E G4
sheet 14,400 x 10,800 with PyMuPDF-made tiles, 5,000 seeded polylines =
19,853 segments):
- Layered canvases + 1 device px strokes when zoomed out + CSS-transforming the
  geometry raster while moving: pan, wheel zoom and rubber band at fit ran at
  median 16.7 / p95 16.8 / worst 16.8 ms; the same with real CDP mouse input
  [CV B1].
- `ImageBitmap` + `close()` keeps memory at budget (renderer 270 → 337 MB at a
  64 MB budget); `<img>` ignored the budget (→ 785 MB at any budget) [CV B2].
- Panning into unloaded tiles: no long task, no blank tile (after the fix in
  [CV 10] item 1) [CV B2].
- Backing store from `devicePixelContentBoxSize` + snapped tile edges: 100 % of
  pixels identical to the source at DPR 1, 1.25, 2; 99.86 % at 1.5 (with a real
  `--force-device-scale-factor`) [CV B4].
- Transform precision: screen → sheet → screen worst 4e-11 CSS px over
  800,000 cases, zoom 2 %-1,600 %, all rotations, using `core/view.ts` itself
  [CV B7]; tiles and geometry stay registered under rotation [CV B7].
- Input facts in [CV B6] (wheel, pinch, middle drag, capture, Space, blur,
  coalesced events).

**UNVERIFIED**:
- **Nothing on Windows, on a GPU, or in Electron.** Windows middle-click
  autoscroll, Windows precision-touchpad deltas, high-resolution wheel deltas,
  real 125 %/150 % display scaling, and Electron's zoom lock are untested
  [CV B6, B4].
- **The viewer never drew pdf.js tiles** (section 8.1).
- How the 150 ms geometry lag while moving looks to a person [CV B1].
- 4K monitors (cost grows with device pixels [CV B4]); the tile budget of 9.6
  at 4K is arithmetic, not measured.
- 1 device px lines in `#e11d8f` were not judged for visibility on a real scan.

### 9.2 Components (all in the renderer's main thread)

| Module | Job |
|---|---|
| `engine/engine.ts` | `createEngine`: owns the host element, the three canvases, the frame loop, current sheet and view, and wires the parts below. |
| `engine/viewport.ts` | Device-pixel sizing (9.5), view state, zoom limits (`core/view.ts`). |
| `engine/tileLayer.ts` | Level choice, tile requests, decoded-tile LRU, fallback drawing (9.6). |
| `engine/geometry.ts` | `drawGeometry` — the pure draw function (9.7) — and the per-sheet spatial index. |
| `engine/geometryLayer.ts` | When to call `drawGeometry` on screen; the moving-view technique (9.8). |
| `engine/overlay.ts` | Tool overlay, cursor readout (9.9). |
| `engine/hitTest.ts` | Hit-testing over the spatial index (9.10). |
| `engine/input.ts` | Pointer, wheel and keyboard routing (9.11). |
| `engine/styles.ts` | `StyleLookup` and the Phase 1 constant styles. |

The engine imports `core`, `raster/api.ts` types and nothing from `ui`. React
renders the host `<div>` and talks to the engine only through `engine/api.ts`.

### 9.3 Canvases and layers

Three stacked `<canvas>` elements inside the host, all with the same backing
size (9.5), each drawn in device pixels with an identity transform:

1. **Tiles** (`alpha: false`): the sheet picture on the canvas surround colour.
2. **Geometry** (`alpha: true`): committed runs, halos for selection and
   highlight, length labels.
3. **Overlay** (`alpha: true`): the active tool's preview (rubber band,
   calibration line, measure line), cursor readout, snap and hover markers.

Layers matter most for the rubber band: one canvas redrawn whole cost
83 ms a frame at fit against 16.7 ms layered [CV B1]. The host has
`touch-action: none`; the canvases have `pointer-events: none` and the host
receives input.

### 9.4 Frame loop and redraw rules

One `requestAnimationFrame` loop; input handlers and data callbacks only change
state and set dirty flags; **nothing is drawn inside an input handler**
[CV 11]. Each frame redraws only dirty layers:

| Layer | Dirty when |
|---|---|
| Tiles | view changed; a wanted tile arrived; sheet changed; canvas resized or DPR changed; raster status changed (a mismatch status also replaces the pyramid, re-fits and re-clamps the view) |
| Geometry | the current sheet's runs changed (document identity check); selection, highlight or styles changed; takeoff hidden/shown; resize/DPR; rotation; **view settled** or **150 ms since its last real draw while moving** (9.8) |
| Overlay | pointer moved; tool state changed (tools call `invalidateOverlay()`); view changed |

The view counts as *settled* when it has not changed for 150 ms (*chosen*; the
interval the spike tested for the deferred redraw [CV B1]).

### 9.5 Device pixels

- Backing store size from a `ResizeObserver` on the host with `{ box:
  'device-pixel-content-box' }`, read from `devicePixelContentBoxSize`; separate
  scale factors `sx = backingWidth / cssWidth`, `sy = backingHeight /
  cssHeight`. `round(css × devicePixelRatio)` was one row off at 150 % and
  blurred the canvas [CV B4]; it is only a fallback when the entry lacks the
  field (logged once).
- Re-armed on `matchMedia('(resolution: <dpr>dppx)')` change (window moved to
  another monitor).
- Device coordinates of a sheet point: `sheetToScreen(view, viewport, p)` from
  `core/view.ts`, times `(sx, sy)`. Vertices stay 64-bit doubles and are
  transformed in JavaScript; the canvas only sees device coordinates
  (`ctx.setTransform` with large sheet coordinates was 0.027 px off at 20,000
  and zoom 16, and slower) [CV B3, B7].
- Tests run Chromium/Electron with `--force-device-scale-factor`; Playwright's
  emulated `deviceScaleFactor` does not reach `devicePixelContentBoxSize`
  [CV B4]. The engine reports through the test hook when DPR ≠ 1 but the
  device box equals the CSS box.
- Cost of a full redraw grows with device pixels: frame median at fit 16.7 ms
  at DPR 1 and 1.25, 33 ms at 1.5, 50 ms at 2 (400 polylines, labels on)
  [CV B4].

### 9.6 Tile layer

- **Level**: `chooseLevel(zoom, max(sx, sy), maxLevel)` from `core/tiles.ts`,
  so a level is drawn at a scale in (0.5, 1]. Drawing a finer level below 0.5
  with `low` smoothing drops thin lines entirely [CV B5].
- **Wanted set**: `visibleTiles(pyramid, level, visibleSheetBounds(view,
  viewport), 1)` — visible tiles nearest the centre first, then a one-tile
  ring [CV 11]. At most **6 requests in flight** [CV 11; ET 5 measured 6].
  Requests that leave the wanted set are aborted, **except the pinned tiles**
  (a cancel loop that cancelled the pinned fallback made 46 tiles draw blank
  [CV 10 item 1]). `prioritize(visibleSheetBounds)` is sent to the raster
  handle whenever the view settles.
- **Pinned**: the `maxLevel` tile (one tile) and the thumbnail level are loaded
  first and kept for the life of the sheet; never evicted, never cancelled.
- **Placement**: a tile's image covers `tileRectLevel × 2^level` in sheet
  pixels — never `tileRectSheet` (the registration warning in `tiles.ts`).
  Its corners are taken to device space and **rounded to whole device pixels**
  (shared corners give no seams); un-snapped edges blurred 1.3 % of the sheet
  even at DPR 1 [CV B4]. Rotation is applied as an exact quarter-turn
  (`setTransform` with 0/±1 entries) and rounding happens on the final device
  coordinates; registration under rotation verified [CV B7].
- **Smoothing**: off when one sheet pixel covers 2 or more device pixels (hard
  pixels show where an edge really is), `low` otherwise [CV B5].
- **Fallback, never blank**: for a tile not in memory, draw the nearest cached
  ancestor's sub-rectangle (`ancestorTile`), else cached children, else the
  thumbnail level. Provisional tiles are drawn like final ones and replaced
  when `onChange` reports the final key.
- **Decoded-tile cache**: `ImageBitmap` only, LRU by bytes (`w × h × 4`; decoded
  tiles cost 4 bytes per pixel even for grey PNGs [CV B2]), `close()` on
  eviction; never evict a tile drawn in the current frame or pinned. Budget
  **max(256 MB, 2 × the bytes of the current wanted set)**, recomputed when
  the backing size changes. Why not a flat 256 MB: `chooseLevel` draws a
  level at a scale in (0.5, 1], so a 512 px tile can cover as little as 256
  device px. A 3840 x 2160 backing store then needs 16 x 10 visible tiles plus
  the one-tile ring, 18 x 12 = 216 tiles x 1 MiB = 216 MiB — about 1.2 wanted
  sets in 256 MB, which would thrash or overrun. ([CV 11]'s "about 6 screens"
  assumed tiles at 1:1.) At 1600 x 900 the wanted set is at most 10 x 7 = 70 MiB,
  so the floor governs; at 4K the budget rises to about 432 MB. Measured:
  renderer RSS ≈ 270 MB + cache [CV B2].

### 9.7 Geometry layer — the draw function

The geometry picture is a **pure function** of its inputs, usable on any 2D
context, on screen or off (later: one piece of a printed page at a time):

```ts
export interface GeometryDrawParams {
  doc: ProjectDoc;
  sheetId: Id;
  view: View;                         // core/view.ts; its rotation is the sheet's
  viewport: Size;                     // CSS px on screen; target px for an offscreen piece
  deviceScale: { x: number; y: number }; // device px per viewport px (1, 1 offscreen)
  styles: StyleLookup;
  lineWidth: { kind: 'hairline' } | { kind: 'style'; scale: number }; // see below
  labels: boolean;
  selection: ReadonlySet<Id>;
  highlight: ReadonlySet<Id>;
  index?: SheetGeometryIndex;         // culling grid; built from doc if absent
}
export function drawGeometry(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  p: GeometryDrawParams,
): { runsDrawn: number; segmentsDrawn: number; labelsDrawn: number };
```

It does not clear the canvas, reads no global state and touches no DOM, so it
runs in a worker on an `OffscreenCanvas` too. A printed page is drawn as pieces,
each a `View` whose `viewport` is the piece's pixel size — never one canvas for
a whole large page (a 276 MP canvas draws transparent with no error [FX 9.1]).

- **Culling**: a uniform grid of 512 sheet px cells over each run's segments
  (`SheetGeometryIndex`, rebuilt per run when the run object changes — the
  document is immutable, so identity tells). Only cells meeting
  `visibleSheetBounds(view, viewport)`, widened by the widest stroke, are
  drawn. Culling is mandatory: a batched path mostly off screen cost 83 ms
  against 16.7 ms culled [CV B3].
- **Line width**: on screen the engine passes `hairline` when `zoom < 0.25`
  CSS px per sheet px (*chosen*; the spike's tested value, "about 0.25-0.35,
  tune on a real sheet" [CV 11]) and `{ kind: 'style', scale: max(sx, sy) }`
  otherwise. Hairline means exactly **1 device px**, whatever the style width:
  strokes wider than 1 device px cost 3-5x as much in software raster, and
  1.25 px costs as much as 2 px [CV B3]. A print caller passes its own scale.
- **Batching**: in hairline mode all runs of one style key go into one path
  (×1.7-2 faster); in style mode one path per run — one huge wide path was up
  to ×1.9 slower [CV B3].
- **Order**: halos (highlight, then selection) under the runs; runs in
  `runOrder`; labels last.
- **Styles** come only from `StyleLookup`:

  ```ts
  export interface LineStyle { key: string; color: string; widthCssPx: number; dash: readonly number[] | null }
  export interface LabelStyle { font: string; text: string; fill: string; border: string }
  export interface StyleLookup {
    run(run: Run, doc: ProjectDoc): LineStyle;          // Phase 1: one constant
    halo(kind: 'selected' | 'highlighted'): LineStyle;
    label(run: Run, doc: ProjectDoc): LabelStyle;
  }
  ```
  Phase 1 `constantStyles`: runs `#e11d8f` 2.5 px solid, selected halo 5 px
  `#2563eb` (ui-notes). Phase 4 swaps in a lookup by the run's system; nothing
  else changes.
- **Labels**: segment lengths (`derive`, formatted by `units`), drawn with
  plain `fillText` in a pill, only for visible segments whose on-screen length
  exceeds the label's width (ui-notes), and **not in hairline mode**. Caching
  labels as small bitmaps was about 8x slower than `fillText` [CV B3]. Lengths
  are memoised per run object.
- **Vertex ids in selection/highlight** draw a small square marker at the
  vertex; unknown ids are ignored (later kinds, such as items, are added to the
  same sets).

### 9.8 The moving-view technique

While the view moves (pan, zoom, same rotation), the geometry canvas is **not
redrawn every frame**. Its element gets a CSS `transform` that maps the
picture drawn at view `V0` to the current view `V1`. With both views at the
same rotation `R`, viewport centre `C` (CSS px) and `k = V1.zoom / V0.zoom`:

```
screen1 = k · (screen0 − C) + C + V1.zoom · R · (c0 − c1)        // c = (cx, cy)
CSS:  transform-origin: 0 0;  transform: matrix(k, 0, 0, k, tx, ty)
      with (tx, ty) = (1 − k) · C + V1.zoom · R · (c0 − c1)
```

A real redraw (`drawGeometry`, transform reset) happens at most every 150 ms
while moving and once the view settles; a rotation change or resize redraws at
once. Without this, a real redraw every frame cost 66-100 ms at fit; with it
and hairlines, 16.7 ms [CV B1]. The cost: during motion the committed geometry
is a stretched bitmap, and lines just scrolled into view appear up to 150 ms
late [CV B1]. **Clicks are never affected**: tools always get exact sheet
coordinates from `core/view.ts`, and the overlay (rubber band) is redrawn
exactly every frame. The tile layer is redrawn every frame while moving
(12-24 tiles, 0.2 ms of script [CV B2]).

### 9.9 Overlay

Redrawn on every pointer move from the **last coalesced sample**
(`getCoalescedEvents()`: with the main thread busy, one event carried all 61
samples and the rubber band ended exactly at the last position [CV B6]).
The active tool draws through `drawOverlay(ctx: OverlayContext)`:

```ts
export interface OverlayContext {
  ctx: CanvasRenderingContext2D;
  toDevice(sheet: Point): Point;     // exact, via core/view.ts and (sx, sy)
  deviceScale: { x: number; y: number };
  view: View; viewport: Size;
  styles: StyleLookup;
}
```

### 9.10 Hit-testing, selection and highlight

- **Selection** and **highlight** are sets of ids of any kind (run, vertex;
  later item), held in the session store and pushed to the engine with
  `setSelection` / `setHighlight`. The geometry layer draws them **whatever
  tool is active** (a Lengths-panel click highlights runs while Draw is on).
- `hitTest(screen, { tolerancePx })` uses the spatial index, measures distance
  to each candidate segment **in CSS pixels on screen** (`closestPointOnSegment`
  in sheet space, distances scaled by zoom), and returns every hit within
  tolerance, nearest first, later runs (drawn on top) first on ties:

  ```ts
  export interface RunHit {
    kind: 'run';
    runId: Id;
    segmentStartVertexId: Id;   // vertices[i].id for segment i
    t: number;                  // 0..1 along segment i from that vertex
    point: Point;               // the closest point, sheet px
    distancePx: number;         // CSS px
    nearestVertexId: Id;        // the run's vertex nearest the pointer
    nearestVertexDistancePx: number;
  }
  export type Hit = RunHit;     // later: | ItemHit
  ```
  Tolerance is the caller's (*chosen* in the tool; none is fixed by the
  ui-notes). With the takeoff hidden (8.5, 9.14) `hitTest` returns `[]`.

### 9.11 Input

All listeners are on the canvas host. Every check below is from [CV B6]
(Linux, headless) unless marked.

- **Wheel**: listener with `{ passive: false }` and `preventDefault()` always —
  a passive listener let the page scroll 200 px, and let a touchpad pinch zoom
  the whole UI (`visualViewport.scale` 2). Plain wheel zooms about the cursor
  (`zoomAt`, clamped by `zoomLimits`; spec: wheel zooms). **Ctrl + wheel** is
  what touchpad pinch and Ctrl+mouse wheel deliver (29-31 events with
  fractional `deltaY` −0.4 to −0.9 for one pinch): zoom with a larger gain.
  `deltaMode` 1 (lines) and 2 (pages) are normalised to pixels; the zoom
  factor per event is clamped. Gains, line height and clamp are *chosen*
  constants in `engine/input.ts`, to be tuned on Windows hardware (no Windows
  delta was measured).
- **Middle drag** pans by exactly the pointer delta (error 1.3e-13 px):
  `setPointerCapture` on `pointerdown`; **do not** `preventDefault()` the
  middle-button `pointerdown` (it suppresses the compatibility `mousedown`);
  cancel autoscroll with `preventDefault()` in `mousedown` and `auxclick` for
  button 1 (UNVERIFIED on Windows, where the autoscroll actually exists).
- **Pointer capture** for every drag: without it a pan released outside the
  canvas never got its `pointerup` and stayed stuck on. `pointercancel` and
  `lostpointercapture` end any gesture.
- **Space + left drag** pans while Space is held, in any tool: key auto-repeat
  ignored; mode cleared on `keyup` and on window `blur`; ignored while focus is
  in a text field.
- **Tool routing**: navigation gestures (wheel, middle drag, Space drag) never
  reach the tool; everything else is delivered as `ToolPointerEvent`s. The
  tool keeps its state across navigation (between the two calibration clicks,
  mid-run).
- `contextmenu` is prevented on the canvas; the browser's own page zoom is
  locked in Electron with `webContents.setVisualZoomLevelLimits(1, 1)` and no
  zoom menu accelerators (UNVERIFIED API behaviour [CV B6]).

```ts
export interface ToolPointerEvent {
  screen: Point;                      // CSS px from the canvas host's top-left
  sheet: Point;                       // sheet px (unrotated level 0), exact
  button: number;                     // as PointerEvent.button
  buttons: number;
  modifiers: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean };
  clickCount: number;                 // UIEvent.detail
  pointerType: string;
  timeStamp: number;
}
```

### 9.12 Budgets and the performance gate

| Item | Value | Source |
|---|---|---|
| Decoded tiles in memory | max(256 MB, 2 × wanted set), LRU, `close()` on evict (9.6) | [CV 11, B2]; arithmetic in 9.6 |
| Tile reads in flight | 6 | [CV 11; ET 5] |
| Geometry real redraw while moving | at most every 150 ms, and on settle | [CV B1] |
| Hairline below | zoom 0.25 (to tune) | [CV B1, 11] |
| Frame target on the build machine, pan / zoom / rubber band at fit, 5,000 polylines | median 16.7 ms; gate p95 ≤ 33.4 ms (two frames, *chosen* margin over the measured 16.8 ms) | [CV B1] |

The performance suite (section 14 item 6) replays the [CV B1] scenario with
the app's engine and real pdf.js tiles and records frame intervals (the
honest metric: script time hides software raster cost [CV 12 item 14]). It
runs at DPR 1, and again at a real `--force-device-scale-factor=1.5` and at a
3840 x 2160 backing store; those two cases record frame intervals, decoded-tile
bytes and renderer RSS and must not blank a tile or exceed the budget of 9.6
(no frame-time gate for them until measured on Windows hardware: at DPR 1.5
the spike's median was already 33 ms [CV B4]).
Thousands of objects: 20,000 polylines in hairline mode, batched and culled,
ran at 50 ms median at fit and 16.7 ms at zoom 1 [CV B3]; that is the
starting point if the spec's "a few thousand objects" grows, together with an
untried option, caching geometry as sheet-space raster tiles [CV 10 item 5].

### 9.13 Quiet failure modes in the engine

| Failure (evidence) | Guard |
|---|---|
| Passive wheel listener: page scrolls, pinch zooms the UI [CV B6] | Registered once in `input.ts` with `passive: false`; e2e test checks page scroll 0 and `visualViewport.scale` 1 after wheel and pinch. |
| `pointerdown.preventDefault()` on middle button swallows `mousedown` [CV B6] | Never called for button 1; e2e test counts `mousedown`. |
| Pan stuck on after release outside [CV B6] | Pointer capture; e2e drag released over the toolbar. |
| Cancel loop cancels the never-blank fallback [CV 10] | Pinned tiles never cancelled; test hook counts tile positions drawn with no image of any level: must stay 0. |
| `<img>` tiles ignore the memory budget [CV B2] | `ImageBitmap` only. |
| Off-by-one backing store at 150 % [CV B4] | `devicePixelContentBoxSize`; tests with a real scale factor. |
| Un-snapped edges blur [CV B4] | Corner rounding; registration suite. |
| Level drawn below scale 0.5 drops lines [CV B5] | `chooseLevel`. |
| Takeoff drawn over a picture of another size or content (8.5) | The engine hides it on its own from the raster status (9.14); the UI cannot override. Mismatch-path test in 8.12. |
| Decoded tiles thrash at 4K (wanted set near the budget) | Budget from the wanted set (9.6); 4K performance case (9.12). |
| Canvas too large draws nothing [FX 9.1] | Screen canvases are viewport-sized; their sizing code throws above 268,435,456 px or 32,767 px a side [PR Q5] instead of drawing nothing. |

### 9.14 Interface: `src/engine/api.ts`

```ts
export function createEngine(host: HTMLElement, deps: EngineDeps): Engine;

export interface EngineDeps {
  raster: RasterService;            // section 8.14
  styles: StyleLookup;
  hooks?: EngineTestHooks;          // test switch only (section 14)
}

export interface Engine {
  /** Show a sheet (or nothing). The engine opens and closes the raster handle. */
  setSheet(args: { project: ProjectHandle; projectId: Id; doc: ProjectDoc; sheetId: Id; view?: View } | null): void;
  /** New document version (after any command). Redraws only what changed. */
  setDocument(doc: ProjectDoc): void;
  getView(): View;
  setView(view: View): void;        // rotation must equal the sheet's; clamped with clampView
  fit(): void;
  zoomBy(factor: number, at?: Point): void;
  setTool(tool: Tool | null): void; // section 10
  setSelection(ids: ReadonlySet<Id>): void;
  setHighlight(ids: ReadonlySet<Id>): void;
  /** Extra reason to hide the takeoff (geometry layer, hit-testing, tool events); null removes this reason.
   *  It cannot show a takeoff the engine hides by itself (below). */
  setTakeoffHidden(reason: string | null): void;
  /** Why the takeoff is hidden now, or null if shown. */
  takeoffHiddenReason(): string | null;
  hitTest(screen: Point, options: { tolerancePx: number }): Hit[];
  invalidateOverlay(): void;
  on(event: 'view', cb: (view: View) => void): () => void;
  on(event: 'cursor', cb: (sheet: Point | null) => void): () => void;
  on(event: 'raster', cb: (status: RasterStatus) => void): () => void;
  /** Resolves when no tile is loading, no layer is dirty and no render job runs for this sheet (tests). */
  idle(): Promise<void>;
  destroy(): void;
}
```

**The engine hides the takeoff by itself** whenever the open sheet's
`RasterStatus` satisfies `hidesTakeoff` (8.14): `size-mismatch`,
`content-mismatch`, `source-changed`. It then draws no geometry, `hitTest`
returns `[]`, the tool receives no pointer events (navigation still works),
and fit, `clampView` and placement use the handle's `pyramid()` (the size the
tiles were made at). This is not left to the caller: forgetting a call, or
passing `null`, cannot put a takeoff over a picture it was not drawn on. The
`raster` event still reports the status so the UI can show the message
of 8.5.

Also exported: `drawGeometry`, `GeometryDrawParams`, `StyleLookup`,
`LineStyle`, `LabelStyle`, `constantStyles`, `ToolPointerEvent`,
`OverlayContext`, `Hit`, `RunHit`. The `Tool` interface of section 10 uses
`ToolPointerEvent` and `OverlayContext` from here.

### 9.15 Later phases

- **Per-system colours and line styles (4)**: a new `StyleLookup`; style keys
  already drive batching.
- **Thousands of items (2-4)**: items go into the same spatial index and the
  same `Hit` union; hairline batching and culling are the measured levers
  [CV B3].
- **Printable markup**: `drawGeometry` on offscreen pieces with a print line
  width, over `renderRegion` (8.15).
- **Snapping, box select, drag edits**: tools on the same events; modifier keys
  are already on `ToolPointerEvent`; `hitTest` already returns the segment,
  fraction and nearest vertex snapping needs.

---

## 10. Tools

One interface; each tool is a small state machine:

```ts
interface Tool {
  id: ToolId;
  cursor(): string;
  onPointerDown?(e: ToolPointerEvent): void;
  onPointerMove?(e: ToolPointerEvent): void;
  onPointerUp?(e: ToolPointerEvent): void;
  onDoubleClick?(e: ToolPointerEvent): void;
  onKeyDown?(e: KeyboardEvent): boolean;      // true = handled
  drawOverlay?(ctx: OverlayContext): void;
  cancel(): void;                              // Esc, tool switch, sheet switch
}
```

`ToolPointerEvent` carries the position in both screen and sheet coordinates.
Navigation is not a tool concern: wheel zoom, middle-button drag and
Space+drag pan work **during any tool**, including between the two clicks of a
calibration and in the middle of a run.

| Tool | Key | Behaviour |
|---|---|---|
| Select | `V` | Click a run to select it; `Delete` removes it. (Box select, drag-editing: Phase 4.) |
| Pan | `H` | Left-drag pans. |
| Calibrate | `C` | Click point A, click point B, type the real distance. See below. |
| Draw run | `D` | Disabled until the sheet is calibrated. See below. |
| Measure | `M` | Click, click: shows the distance. Creates nothing. |

Other keys: `Ctrl+Z` undo, `Ctrl+Y` / `Ctrl+Shift+Z` redo, `Ctrl+S` save now,
`F` or `Ctrl+0` fit sheet, `Ctrl+1` 100 %, `+` / `−` zoom, `R` rotate sheet 90°
clockwise (`Shift+R` counter-clockwise), `Esc` cancel what is in progress,
`Delete` remove selection.

**Draw run** (spec, "Drawing a run"):
1. First click sets the start point (nothing is stored yet).
2. A dashed preview follows the cursor from the last point, with live length
   (feet-and-inches) and angle next to it.
3. Each further click commits a segment: the first commit is `createRun`, later
   ones are `appendVertex`. The segment turns solid and its footage counts at
   once.
4. Double-click, `Enter` or `Esc` ends the run. The second click of a
   double-click must not add a zero-length segment: a click closer than 2
   screen pixels to the last vertex is ignored.
5. `Ctrl+Z` while drawing undoes the last committed segment and the preview
   re-anchors to the vertex before it. `Backspace` does the same.
6. Angle snapping is Phase 2 and is not present.

**Calibrate** (spec, "Sheets and scale calibration"):
1. Click A, then B (pan/zoom freely in between; a rubber line shows the span).
2. A dialog asks for the real distance, shows the live parse, and — when the
   sheet already has runs — shows what will change: run count, total before,
   total after, percent difference. Apply / Cancel.
3. On apply: `setCalibration` (undoable); a notice shows the resulting paper
   scale check; the Measure tool is selected so a second known dimension can
   be checked straight away.
4. If the two points are closer than 200 sheet pixels, the dialog warns that a
   short baseline magnifies click error and recommends a longer dimension. It
   does not block.

**Measure**: click A, click B → a line with its length; the next click starts a
new measurement; `Esc` clears. On an uncalibrated sheet it reports pixels and
says the sheet is not calibrated.

---

## 11. User interface

Two screens.

**Home** (spec, "Home screen"): every project as a large button (name, job
number, last opened, thumbnail of the first sheet); New Project; search box;
right-click → rename, duplicate, delete (to the Recycle Bin, after a confirm);
a line showing where projects are stored with an "Open folder" button. Never
blank: with no projects it explains what to do first.

**Workspace** — four regions (spec, "Window layout"):

| Region | Phase 1 contents |
|---|---|
| Left rail | Sheet thumbnails and names; current sheet highlighted; add sheets (files / folder); rename; drag to reorder; delete with confirm stating how many runs go with it. Each sheet shows a "not calibrated" marker until it is. |
| Top toolbar | Back to Home; project name; tools (Select, Pan, Calibrate, Draw, Measure); rotate; fit; undo / redo; scale readout for the current sheet; save state. Material, size, system controls arrive in Phase 2. |
| Centre canvas | The sheet with takeoff drawn over it. Drag-and-drop of files imports them. |
| Right panel | "Lengths": every run on the current sheet with its length, the sheet total, and a toggle to project total. Clicking a row highlights the run. (Becomes the running tally in Phase 2.) |
| Status bar | Cursor position in feet from the sheet origin once calibrated, zoom %, a one-line hint for the active tool, raster progress ("Sharpening 43 %"). |

Plain words throughout; no jargon the spec does not use. Errors say what
happened and what to do next. System font, light chrome, neutral dark canvas
surround; takeoff lines in a saturated colour that reads on black-and-white
drawings.

---

## 12. Platform interface

```ts
interface Platform {
  kind: 'electron' | 'browser';
  appVersion: string;
  library: {
    list(): Promise<ProjectSummary[]>;
    create(info: { name: string; jobNumber: string }): Promise<ProjectHandle>;
    rename(h: ProjectHandle, name: string): Promise<ProjectHandle>;
    duplicate(h: ProjectHandle, name: string): Promise<ProjectHandle>;
    remove(h: ProjectHandle): Promise<void>;           // to Recycle Bin
    reveal(h?: ProjectHandle): Promise<void>;          // open folder in Explorer
    location(): Promise<string>;
  };
  project: {
    load(h: ProjectHandle): Promise<LoadResult>;       // { file, recoveredFromBackup }
    save(h: ProjectHandle, file: ProjectFile): Promise<void>;
  };
  sources: {
    pick(kind: 'files' | 'folder'): Promise<PickedFile[]>;
    add(h: ProjectHandle, picked: PickedFile): Promise<{ file: string; byteLength: number }>;
    reader(h: ProjectHandle, file: string): SourceReader;   // URL and/or ranged reads
    sweepUnreferenced(h: ProjectHandle, keep: string[]): Promise<void>;
  };
  tiles: {
    index(key: TileSetKey): Promise<TileIndex>;        // which tiles exist
    read(key: TileKey): Promise<Blob | null>;
    write(key: TileKey, bytes: ArrayBuffer): Promise<void>;
    clear(key: TileSetKey): Promise<void>;
  };
  thumbs: {
    read(h: ProjectHandle, sheetId: Id): Promise<Blob | null>;
    write(h: ProjectHandle, sheetId: Id, bytes: ArrayBuffer): Promise<void>;
  };
  shell: { onCloseRequested(cb: () => Promise<void>): void; log(level: string, msg: string): void };
}
```

The Electron backend is the product. The browser backend exists for automated
tests and previews; it stores in memory (optionally IndexedDB) and makes no
promise of permanence.

---

## 13. Errors and guardrails

- Uncalibrated sheet: Draw tool disabled, with the reason in a tooltip and in
  the status bar; enforced again in the command layer.
- Recalibration with existing runs: the change is shown before it is applied.
- Typed distances are echoed back parsed before they are accepted.
- Short calibration baselines are warned about.
- Imports report per file: imported, password-protected, damaged, unsupported.
- Missing source file on open: the sheet shows a clear placeholder; geometry
  and calibration are kept.
- Save failures are loud and persistent.
- Unexpected errors are logged to the log file with a stack and shown with a
  "Copy details" button. Nothing fails silently.

---

## 14. Testing

1. **Unit** (Vitest): everything in `core/` — units parsing/formatting (table
   driven, including rejects), geometry, view transform round trips under all
   rotations, scale naming, tile math, every command and its undo, project
   file round trip and migration, derive.
2. **Ground-truth end-to-end** (Playwright): for each fixture — import, wait
   for the sheet, calibrate by clicking two truth points of a long dimension,
   then measure the other truth distances and draw the truth runs with real
   mouse events, read the lengths from the UI, compare with truth. Tolerance
   is tight (0.1 % + 0.5 in) so a systematic error cannot hide. Repeated under
   each rotation, after recalibration, and after save → close → reopen.
3. **Registration**: screenshots of the canvas are sampled at the on-screen
   position of truth marks at several zooms and rotations — what is seen must
   be where a click lands. This catches tile misalignment and transform bugs.
4. **Behaviour**: guardrails, undo/redo of every command, import edge cases
   (password, truncated, not-a-PDF, multi-page, TIFF), delete confirmations.
5. **Persistence** (Electron): atomic save survives a kill mid-write; fallback
   to `.bak`; exact restore of sheet and view.
6. **Performance** (indicative on this GPU-less machine): scripted pan/zoom on
   the 48x36 in sheet; frame-time percentiles and memory recorded.
7. **Packaged build**: the same smoke tests run against the packaged app, so
   missing bundled assets (pdf.js worker, wasm decoders, fonts) are caught.

The end-to-end suite runs against both backends through one harness. A small
test hook (`window.__ptk`, enabled only by a test switch) exposes the current
view transform and an "idle" signal; all interaction still goes through real
mouse and keyboard events.

---

## 15. Build and packaging

Everything here was measured in `docs/spikes/electron-toolchain.md` on the
Linux build machine. **Nothing has been run on Windows yet** (see the end of
this section).

**Pins** (exact versions, installed with `npm ci`; the lockfile is kept):

| Package | Version | Note |
|---|---|---|
| electron | 45.8.1 | Chromium 156, Node 24 |
| electron-builder | 26.18.0 | |
| vite / @vitejs/plugin-react | 8.4.4 / 6.3.1 | builds the page |
| esbuild | 0.28.2 | bundles main and preload as CommonJS (`.cjs`) |
| react, react-dom | 19.3.1 | |
| typescript | 6.0.3 | **not 7**: typescript-eslint 8.76.0 refuses TypeScript 7 |
| eslint / typescript-eslint | 10.17.0 / 8.76.0 | type-aware rules on |
| vitest | 5.1.2 | |
| @playwright/test | 1.63.0 | the version preinstalled on the build machine |
| immer | 11.2.14 | the core's only runtime library |

- Plain Vite for the page plus esbuild for main and preload; not
  electron-vite (48 more packages and two defaults that break a sandboxed
  window, for no measured gain).
- Every npm package is a `devDependency`: the bundlers put what the app needs
  into `dist/`, and electron-builder would otherwise copy `dependencies` into
  the app a second time (260 KB against 8.6 MB of `app.asar`).
- Electron 45 has no install script: `npx install-electron` is its own step
  after `npm ci`.

**How the app is assembled**

- The page is served from `app://renderer` by `protocol.handle`, with the
  Content-Security-Policy as a real response header (and as a `<meta>` tag).
  Never `file://`: a `<meta>` policy does not govern workers there, and
  `file://` stops working once the packaged app is hardened.
- The policy is defined once (`src/shared/csp.ts`): `default-src 'none'`,
  scripts and workers from the app only, `'wasm-unsafe-eval'` for the PDF
  decoders' WebAssembly, no `http:`, `https:`, `ws:` or inline code anywhere.
- Local files (drawing sources, tiles, thumbnails) reach the page through one
  privileged scheme, `ptk://`, served by a streaming `protocol.handle` handler
  behind the path guard: GET and HEAD only, byte ranges supported, every path
  checked against the real path of its root. Small structured data goes over
  IPC. The preload exposes one object, `window.ptkNative`.
- Rule 4 (no network) is enforced three ways: no remote origin in the policy;
  every request whose scheme is not on a short allow-list is cancelled in the
  main process; `session.setSpellCheckerLanguages([])` at start-up (without it
  Chromium's spellchecker contacts a Google server). A test that points the
  app at a recording proxy and expects silence is a permanent gate.

**The Windows package** (`electron-builder.yml`)

- Targets: a one-click, per-user NSIS installer (no administrator prompt,
  installs under `%LOCALAPPDATA%\Programs\pipe-takeoff`, desktop and Start
  menu shortcuts) and a zip of the same folder for PCs where the installer is
  blocked. About 102 MB and 142 MB; 325 MB unpacked.
- `publish: null` and no updater: nothing in the package can phone home.
  `build/installer.nsh` removes the 100 MB copy of itself that the stock
  installer template leaves behind for an auto-updater.
- English locale only. User settings survive an uninstall.
- Fuses burned into the executable: `runAsNode` off,
  `enableNodeOptionsEnvironmentVariable` off, `onlyLoadAppFromAsar` on,
  `grantFileProtocolExtraPrivileges` off. `enableNodeCliInspectArguments`
  stays on because the automated tests attach through it.
- Identity, fixed for good (changing `appId` later would make a new installer
  not recognise an old installation): package name `pipe-takeoff`, product
  name `Pipe Takeoff`, `appId` `app.pipetakeoff.desktop`.
- Not code-signed. Windows will show its "unknown publisher" warning; some
  company PCs block unsigned programs outright.
- Building the installer on Linux needs Wine with its 32-bit half for one
  step; a Windows build machine needs none.

**What is and is not verified**

- Verified on Linux: clean install, type-check, lint, unit tests, build,
  automated UI tests against the built app, packaging; the crash-safe save
  under forced kills; path-traversal refusals; no network attempts; a packaged
  Linux build with the same fuses passing the UI tests; the Windows installer
  installing and uninstalling cleanly under Wine.
- **Not verified: the app running on Windows at all.** Electron 45 does not
  start under Wine, so the first real start is on a Windows PC. Until then
  every statement about Windows behaviour (start-up, fuses, file locking by
  antivirus or OneDrive, the installer's own checks, display scaling, GPU
  rendering) is a belief. A Windows build-and-test job (drafted in
  `spikes/electron-toolchain/ci/windows-build.yml`, never run) is the way to
  close that gap.

---

## 16. Forward compatibility — where the rest of the spec lands

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| Run properties: system, material, schedule, size, joining (2) | `Run.props` | Phase 1 runs carry `null` = unassigned; migration keeps them. |
| Catalog as a versioned data file (2, 5) | `core/catalog.ts` + bundled JSON; `ProjectDoc.catalogVersion` | Fitting = type + size references, never a size combination. |
| Angle snapping off the previous segment (2) | Draw tool only | Stored geometry stays plain coordinates. |
| Elbows / tees / reducers derived (2) | `core/derive.ts` | Pure function of geometry + props; never stored. |
| Branch tees, continuing from an endpoint (2) | Vertex connection (by vertex id) | D9 exists for this. Decide in Phase 2 between "vertex references host run" and shared nodes. |
| Running tally by system → material → size (2) | `derive` → grouped selector | The Phase 1 "Lengths" panel is its skeleton. |
| Valves, risers, placed fittings, run ends (3) | `ProjectDoc.items` | Position + optional host run and parameter along it. |
| Assemblies with per-instance override (3) | `ProjectDoc.defaults.assemblies` + `item.override` | Spec stamps a copy; overridden instances are frozen. |
| Hangers from footage and spacing table (3) | `derive` + `defaults.hangerSpacing` | Table ships empty (never invent domain numbers). |
| Select / move / vertex edit / bulk change (4) | New tools on the same Tool interface; new commands | Undo already covers them. |
| Area copy/paste, across sheets (4) | Commands over a selection | Paste between sheets of different scale must convert through feet. |
| Colour / line style / visibility per system (4) | `ProjectDoc.systems`; geometry layer batches by style | |
| Excel export (4) | `core/export.ts` + xlsx writer | Must be designed against the existing takeoff sheet's columns. |
| DWV pick window, more materials (5) | Catalog data + derive rules | |
| Job-default templates (5) | Files in the library folder | |

Things the existing takeoff sheet implies that the spec does not yet say
(raise with the owner before Phase 2): each line there carries **Area / Level** and
**Drawing**; sizes and material wording must match the sheet's catalogue text
exactly; pipe lines carry a **Spec / Rating** such as stick length.

---

## 17. Phase 1 acceptance → how each is proven

| | Acceptance | Proven by |
|---|---|---|
| A1 | Starts into a home screen, never blank | E2E smoke, both backends; packaged build |
| A2 | Create project; import PDFs/images singly and in batches; rename, reorder, delete with confirm | E2E behaviour suite |
| A3 | Smooth pan/zoom on a 36x48 in 300 DPI scan; never blank; bounded memory | Performance suite + registration suite |
| A4 | Rotation keeps geometry registered | Registration suite under all four rotations |
| A5 | Calibrate; scale check; recalibration reports change; undoable | Ground-truth + behaviour suites |
| A6 | Draw disabled until calibrated | Behaviour suite; command-layer unit test |
| A7 | Run drawing with live length and angle | Ground-truth suite |
| A8 | Measure creates nothing | Behaviour suite |
| A9 | Lengths match ground truth on skewed, sideways and reduced sheets | Ground-truth suite |
| A10 | Reopens exactly as left; readable JSON; crash-safe | Persistence suite |
| A11 | Undo/redo of every document change | Unit + behaviour suites |
| A12 | Windows installer produced; installed app starts | Packaging step; Windows run status stated honestly |
