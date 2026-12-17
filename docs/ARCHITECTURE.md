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
| D5 | Lazy tile pyramid (512 px), cache outside the project folder | Smooth pan/zoom on 150+ megapixel sheets; project folder stays small and sync-friendly. |
| D6 | One immutable document + command log with undo/redo from day one | Undo is "not optional" in the spec; retrofitting it is the expensive way. |
| D7 | Always saved: debounced atomic writes + rolling backups | "Reopens exactly as left"; a crash loses seconds, not a takeoff. |
| D8 | `Platform` interface with Electron (ships) and Browser (tests/preview) backends | Same engine code under fast automated tests and in the real app. |
| D9 | Every vertex has a stable id | Later per-vertex facts (fitting overrides, connections, flags) must survive edits. |
| D10 | No network, ever | Local tool; nothing to leak, nothing to break on bid day. |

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
  raster/             Source → tiles (section 8). Runs in Web Worker(s).
  engine/             Canvas engine (section 9) and tools (section 10)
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

## 8. Import and rasterizing  *(waits on spikes: pdf-raster)*

To be finalised from `docs/spikes/pdf-raster.md`. Intended shape:

- Import copies each chosen file into `sources\`, reads page count / sizes /
  labels, and adds one sheet per page in a single undoable command. One bad
  file does not sink a batch; the user gets a per-file result.
- Level 0 of a PDF page = the page as a correct viewer displays it (PDF
  `/Rotate` applied) at a base scale recorded on the sheet. Level 0 of an
  image = its own pixels.
- On import: thumbnail + low-resolution overview only. On first open of a
  sheet: its tiles are rendered visible-first, then the rest, then the decoder
  is released. Later opens read tiles from the cache.
- Rendering runs off the UI thread.

---

## 9. Canvas engine  *(details wait on spikes: canvas-viewer)*

Intended shape:

- Three stacked canvases sized to device pixels: **tiles** (opaque),
  **geometry** (committed runs and labels), **overlay** (the active tool's
  preview, cursor readout). Each redraws only when its own inputs change, on
  `requestAnimationFrame`.
- Tile level for a view = the coarsest level that still has at least one
  level pixel per device pixel (a level is never drawn enlarged, except level
  0 when zoomed in past 100 %). While a tile loads, the best coarser tile already in
  memory is drawn in its place; the sheet is never blank. Tile edges are
  snapped to device pixels so no seams show.
- Decoded tiles live in an LRU cache under a fixed memory budget.
- Geometry is transformed to screen space in JavaScript and stroked with
  constant on-screen widths; runs outside the viewport are culled.
- Hit-testing is geometric (distance to segment in screen pixels).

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
