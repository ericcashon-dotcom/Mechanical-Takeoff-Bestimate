# Pipe Takeoff — architecture

Status: **LOCKED for the whole spec as of 2026-12-18.** Phase 1 is designed
in detail; later phases have their place reserved in section 16. The design
was reviewed by six adversarial review lenses and every finding was decided.
**Nothing in it has been run on the owner's PC**; section 15 lists what is and
is not verified, and where each verified thing ran. Later changes are made by
editing this file in the same commit as the code that needs them.

The product spec is `docs/SPEC.md` and wins over this file. This file says how
the spec is built; it is written for whoever maintains the program next, which
will usually be a Claude Code session with no memory of this one.

Scope of what is built today: **Phase 1, "The canvas"** (acceptance list in
section 17). The design is judged against the whole spec (section 16).

**Built in Phase 1 ahead of the spec's build order.** The spec's Phase 1 is
"load a scanned sheet, pan, zoom, calibrate the scale, draw a line, see its
length". Phase 1 as designed here builds more than that sentence, and the
spec's build order puts some of it in a later phase. Each such item is named
here with its reason and is kept to the least that Phase 1 needs:

1. **Saving a project and reopening it, with the Home list that opens it**
   (spec Phase 2: "project save and reopen"). Reason: the spec asks that each
   phase lands as a program the owner can click and try, and acceptance A12
   and A13 need a calibrated real sheet to survive closing the program; a
   canvas that forgets its calibration cannot be judged on a real sheet. Only
   saving, reopening, New and the list are pulled forward. Project management
   (rename from Home, archive, delete, duplicate, search and sort) stays in
   Phase 2 (16.1).
2. **Runs of several segments** (spec Phase 2: "multi-segment runs").
   `createRun` / `appendVertex` is the same code for one segment and for
   many, and a written dimension is often checked along a bent run. No
   snapping and no fittings.
3. **Select, with Delete of a whole run** (spec Phase 4: "select ... delete").
   It is the only way to remove a wrong run once the session's undo history
   is gone. No move, no vertex edit, no bulk change.
4. **Undo and redo** (spec Phase 4): the store carries them from the start,
   because retrofitting them is the expensive way (D6).
5. **The Lengths list with a sheet total and a project total** (spec Phase 2
   has the running tally). It is how "see its length" is read and how the
   tests read unrounded lengths. No grouping by system, material or size.
6. **The Measure tool.** The spec's calibration guardrail asks for a
   reference length after calibrating; Measure gives one without creating an
   item.
7. **Several sheets per project, multi-page PDFs, rename and delete of
   sheets** (the spec's drawing library, which has no phase of its own).
   Scanned sets arrive as one multi-page PDF, and A13 needs at least three
   sheets.
8. **Dropping files on the window** is not in the spec. It is a convenience,
   later in Phase 1, and it is the first thing cut if Phase 1 runs long.

These reasons are the design's own. If one is not accepted, that item moves
to its spec phase in section 16; the document model of section 4 is the same
either way.

Where a rule is not built all at once, the text says when it is built:
**core pass before the slice** (core and file-format changes that must be in
before the bare slice is built), **bare slice** (the thin end-to-end build of
`docs/PLAN.md` stage 1b, shown to the owner first), **later in Phase 1**, or a
later phase by number. A rule with no such mark belongs to Phase 1 as a whole.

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
| D7 | Always saved: debounced atomic writes that never overlap, plus backups kept by age; a project file the program refused is set aside, never written over | "Reopens exactly as left"; a crash loses seconds, not a takeoff. Sections 6 and 7. |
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
- The renderer never touches the filesystem directly and never sends a
  file-system path to the main process. Everything goes through `Platform`, by
  handles and tokens that main issues (section 12 rules). A project is named
  by an opaque handle that main maps to a folder it found or chose itself; a
  file to import is named by an opaque token for a file that main's own dialog
  picked or, later in Phase 1, for a dropped file that main checked. The types
  and the no-path rule are in the bare slice.
- One window. A second launch focuses the first (single-instance lock), or
  creates a window when none exists (section 13).

---

## 3. Repository layout

```
docs/                 SPEC.md, ARCHITECTURE.md, PLAN.md, DIRECTION.md, ui-notes.md, core-notes.md, spikes/*.md
src/
  core/               Pure TypeScript. No DOM, no Node, no React. Fully unit-tested.
    index.ts          The public API; other folders import the core only through it
    errors.ts         CoreError and its codes
    ids.ts            Id form and the id generator
    checks.ts         Internal checks shared by commands and the project-file reader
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
    names.ts          Project folder names (Windows naming rules)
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
(for project-file validation and folder names).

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
  file: string;                      // file name inside the project's sources\ folder: <sourceId>.<ext> (section 7)
  originalName: string;
  byteLength: number;
  sha256: string;                    // SHA-256 of the file's bytes, 64 lowercase hex digits; computed while copying in
  pageCount: number;
  importedAt: string;
}

interface Sheet {
  id: Id;
  name: string;                      // defaults to PDF page label or file name; editable
  source: { sourceId: Id; pageIndex: number };
  raster: SheetRaster;
  rotation: 0 | 90 | 180 | 270;      // clockwise, display only
  calibration: Calibration | null;
  nextRunNumber: number;             // next run number on this sheet; starts at 1; never goes down
}

interface SheetRaster {              // level 0, fixed at import (8.4)
  widthPx: number;                   // level-0 size; integers; fixed for the life of the sheet
  heightPx: number;
  pxPerInch: number | null;          // paper resolution of level 0 as the file states it; null if unknown
                                     // (image without metadata); never feeds a length
  pxPerPoint: number | null;         // PDF only: the scale passed to page.getViewport for level 0, which
                                     // includes UserUnit and /Rotate: pixels per 1/72 in of paper as
                                     // displayed, not per default user-space unit; pxPerInch = 72 x pxPerPoint
  orientationTag: number | null;     // image: the EXIF/TIFF orientation value found in the header;
                                     // recorded, never applied; null if none, and for PDF pages
  orientationApplied: false;         // always false: no render recipe applies a tag (8.4)
  pdfPage: {                         // PDF: as read at import, re-checked on every re-render (8.5); image: null
    view: [number, number, number, number];   // page.view, PDF units
    rotate: 0 | 90 | 180 | 270;               // page.rotate
    userUnit: number;                         // page.userUnit
  } | null;
}

interface Calibration {              // the user's inputs; feet-per-pixel is DERIVED from these
  a: Point;
  b: Point;
  aZoom: number;                     // view zoom (CSS px per sheet px) when a was clicked; a precision record, never feeds a length
  bZoom: number;                     // the same for b
  distanceFt: number;                // parsed value of what was typed
  enteredText: string;               // exactly what was typed, for audit
  calibratedAt: string;
}

interface Run {
  id: Id;
  sheetId: Id;
  number: number;                    // shown as "Run 12"; unique on its sheet; assigned by createRun; never reused
  vertices: Vertex[];                // >= 2
  props: null;                       // Phase 2: system, material, schedule, size, joining method
}

interface Vertex { id: Id; x: number; y: number }
```

Stored ids are never shown to the user; a run is named by its sheet and
number.

Not in the document (never stored): segment lengths, run lengths, totals,
feet-per-pixel, the paper scale name. They come from `core/derive.ts` and
`core/scale.ts`.

The spec lists the scale (feet per pixel) among what a Sheet holds, and says
the program "stores feet-per-pixel". It is not stored here: it is
`distanceFt / distance(a, b)` of the stored calibration, so the spec's own
rule (nothing derived is stored) is kept and the two can never disagree.
Someone reading `project.json` by hand works the scale out from those three
values.

Not undoable, but saved alongside the document: which sheet is open and each
sheet's zoom and position (section 6, `view`). Panel states are not saved in
Phase 1.

**Fields added by the design review** (all while `schemaVersion` is 1 and no
project file has been released, so none needs a migration). They go in with
the **core pass before the slice**, because the bare slice already writes
project files:

- `Source.sha256`, and the rule that `Source.file` is exactly
  `<sourceId>.<ext>` (section 7, Folder names). Later in Phase 1 the hash is
  checked when a source is rendered again (8.5) and is used to warn about a
  file that is imported twice (8.9); the warning never blocks the import.
- `Calibration.aZoom` and `bZoom`: two numbers that say how closely each end
  was clicked. They feed the precision note of the Calibrate tool (section 10)
  and nothing else; no length reads them.
- `SheetRaster.orientationTag`, `orientationApplied` and `pdfPage`: what 8.4
  records at import and 8.5 checks. An orientation tag is recorded and never
  applied.
- `Sheet.nextRunNumber` and `Run.number`. `createRun` gives the run the
  sheet's next number and raises the counter in the same command; deleting a
  run never lowers it, and undo restores run and counter together, so "Run 3"
  stays "Run 3" when Run 2 is deleted. The numbers are shown later in Phase 1
  (the Lengths panel); the fields go in now so that no project the owner
  keeps is without them.

**Version 1 is frozen from the bare slice on.** The bare slice is the first
release of the project file: the owner is asked to add a real drawing to it
and keeps what they make. From the day the slice is handed to the owner,
`schemaVersion` 1 is frozen: any change to a stored field needs a schema bump
and a migration (section 6), also when it is made later in Phase 1. The
golden file of section 14 item 8 holds this.

`Run.props` is `null` in version 1 and rule V7 (`model.ts`) requires that.
Phase 2 gives it a shape and widens V7, with a schema bump (16.2).

---

## 5. Coordinates, scale and units — the math

**Feet per pixel** for a sheet: `distanceFt / hypot(b.x - a.x, b.y - a.y)`.
`null` when uncalibrated. Computed, never stored.

**Segment length (ft)** = pixel distance × feet per pixel. **Run length** = sum
of its segment lengths in unrounded feet. Rounding happens only when a number
is turned into text. Totals are summed unrounded, then rounded once. A
segment length is computed by `distanceFt(sheet, a, b)` in `core/derive.ts`.
The Measure tool, the live preview, the labels and run lengths all use it, and
no module outside `core` multiplies by feet per pixel. One scale per sheet is
the Phase 1 rule; this one function is the place a scale that differs by
direction would land if the owner ever needs one (section 16).

**View transform** (`core/view.ts`). A view is `{ zoom, rotation, cx, cy }`
with `zoom` in CSS pixels per sheet pixel and `(cx, cy)` the sheet point at the
centre of the viewport of CSS size `(W, H)`:

```
screen = R(rotation) · (sheet − c) · zoom + (W/2, H/2)
sheet  = R(−rotation) · (screen − (W/2, H/2)) / zoom + c
```

`R` for 0/90/180/270 is one of four exact integer matrices (no trigonometry).
Zooming about the cursor keeps the sheet point under the cursor fixed.

**Paper scale check** (later in Phase 1). The paper resolution used is
`paperScaleBasis(sheet.raster)` (`core/scale.ts`), worked out from the raster
alone (`pxPerPoint` not null means a PDF page):

```ts
paperScaleBasis(raster: SheetRaster):
  | { pxPerInch: number; from: 'pdf-page' | 'image-header' }
  | { reason: 'no-resolution' | 'implausible-page-size' }
```

There is a basis when `pxPerInch` is known and the paper size it implies
(`widthPx / pxPerInch` by `heightPx / pxPerInch` inches) is at most
`MAX_PLAUSIBLE_PAPER_IN` (60 in; a provisional engineering bound, not a rule
about drawings) both ways. Otherwise there is none: image headers often state
a default such as 72 or 96 dpi, and some scanner PDFs have a page size of
pixels/72. The stored `pxPerInch` is never changed by this.

With a basis, paper inches per real foot = `1 / (feetPerPx × pxPerInch)`. It
is matched to the nearest standard architectural (3", 1-1/2", 1", 3/4", 1/2",
3/8", 1/4", 3/16", 1/8", 3/32", 1/16", 1/32" = 1'-0") or engineering (1" =
10', 20', 30', 40', 50', 60', 100') scale. It is shown as `≈ 1/8" = 1'-0"`
when within 2 %, with a muted detail such as `1.9 % off` when more than
`DEVIATION_SHOWN_ABOVE_PCT` (0.5 %, provisional) off; the muted detail is
optional and is dropped if Phase 1 runs long. Otherwise it is shown as
`≈ 1" = 9'-4" (not a standard scale)` (feet and inches to the nearest inch;
scale names are imperial only, owner decision OD2: no metric and no ratio
scales). The check says where its resolution
came from (`from`): the PDF's page size, or the resolution stated in the image
file.

Without a basis the check says the paper scale is unknown (the scale readout
reads "Scale set (paper scale unknown)") and asks for a check dimension.
Either way, the notice after a calibration asks the user to measure another
dimension they know that runs the other way from the one they used. That text
is fixed; it is not worked out from the direction of the line.

The check describes the scale at the file's page size, not the scale printed
on the drawing: a set printed at half size shows half the printed scale, and
that is fine. It is a sanity display only and never feeds a calculation. The
user interface uses one vocabulary: the action is "Calibrate", the state is
"Scale" or "No scale".

**Feet-and-inches input** (`core/units.ts`). **Owner decision, 2026-12-18:
lengths are shown in feet and inches, never in decimal feet, and scales are
imperial.** The owner types feet and inches; a typed decimal is also
accepted, as decimal feet. One text field, echoed back in feet and inches
before it is accepted. (Inside the program a length is one number of feet;
that number is never shown.) Accepted forms:

| Typed | Means |
|---|---|
| `40` · `40'` · `40 ft` | feet (a bare number is feet) |
| `10.5` · `125.50'` · `40.5 ft` | decimal feet, shown back as feet and inches (10'-6", 125'-6", 40'-6"); never read as feet.inches |
| `6"` · `6 in` · `6.5"` · `6 1/2"` | inches |
| `40' 6"` · `40'-6"` · `40'6` · `40 6` · `40-6` | feet and inches |
| `40' 6 1/2"` · `40'-6 1/2"` · `40 6 1/2` · `40-6-1/2` | feet, inches, fraction |

Typographic quotes (’ ′ ” ″) are normalised. Rejected with a reason: empty,
zero or negative, inches ≥ 12 when feet are given, fraction denominators that
are zero, anything left unparsed, and decimal feet mixed with inches
(`40.5' 6"`). The dialog shows the parse live in feet and inches only, as
`= 40'-6 1/2"`, larger than the input, so a misread is visible before it is
applied; the read-back is in the bare slice. A bare number is always read
as feet, and a decimal as decimal feet (`10.5` is 10'-6"; it is never read
as 10 ft 5 in). When a bare number with no mark could have been meant as
inches (`10.11`, where the digits after the point are 1 to 11, or a whole
number from 1 to 11), `parseHint` (`core/units.ts`) gives a muted,
non-blocking line under the live reading, for example "Read as 10'-1 5/16".
If you meant 10 ft 11 in, type 10-11." or "Read as 6'-0". If you meant 6
inches, type 6"." No second Enter is needed. (The hint is later in
Phase 1.) The exact rules are in `core-notes.md`, owner decision OD1.

**Output.** Canvas labels and the heads-up readout use feet-and-inches rounded
to the nearest inch (`12'-6"`), carrying correctly (`11'-11.6"` → `12'-0"`).
Lists and totals show feet-and-inches. Decimal feet are never shown on
screen (owner decision OD1).

---

## 6. Document store, commands, undo

- The document is an immutable `ProjectDoc`. Every change is a **command**
  (`core/commands.ts`): a named pure mutation applied through Immer with
  patches. There is no other way to change the document.
- Undo/redo stacks hold `{ label, patches, inversePatches }`, plus the ids of
  the sheets the entry changed (see "Keeping the session in step" below).
  Unlimited within a session; cleared when the project closes. Every document change is
  undoable, including import, rename, reorder, delete, rotate and calibrate —
  one rule, no exceptions, so inverse patches always apply cleanly.
- Deleting a sheet removes its runs in the same command. The copied source
  file stays on disk, and so does its entry in `doc.sources`: undo, `.bak`,
  every backup and any set-aside file may still need it. Phase 1 never deletes
  a source file automatically and never changes the document outside a
  command. There is no open-time sweep of unreferenced sources. Any later
  clean-up must keep every file that `project.json`, `.bak`, a backup or a
  set-aside file refers to, must never run after a fallback, a newer-version
  refusal or a conflict, must use the Recycle Bin, and must never edit the
  document.
- Phase 1 commands: `importSheets`, `renameSheet`, `reorderSheets`,
  `deleteSheets`, `rotateSheet`, `setCalibration`, `createRun`,
  `appendVertex`, `removeLastVertex`, `deleteRuns`, `updateProjectInfo`.
  `updateProjectInfo` is also how a project is renamed: the name in the
  workspace top bar is edited in place (section 11), so a rename is undoable
  and saved like any other change. `reorderSheets` stays in the core with its
  tests, but no Phase 1 screen uses it: dragging sheets to reorder comes
  after Phase 1 (16.1).
- Commands validate their inputs and throw on impossible requests (unknown
  ids, a run on an uncalibrated sheet, non-finite coordinates). The
  "uncalibrated sheet cannot be drawn on" guardrail is enforced here as well
  as in the UI.
- After every command, the store checks the resulting document against the
  one definition of a valid document (`validateProjectDoc`, rules V1-V10 in
  `model.ts`) before committing it. A result that fails is refused like any
  other command error (`INVALID_DOCUMENT`, logged with the command type and
  the first problem): a faulty command costs one refused action, never a
  project that can no longer be saved. Undo and redo are not re-checked,
  because they return to documents that were checked. Catalog keys are never
  a validity rule (section 16). Cost of a whole-document check, measured with
  a stand-in on the Linux build machine and provisional (not measured on
  Windows): about 1 ms at 500 runs and 6-12 ms at 5,000 runs. If a later
  phase measures it above one frame at real project sizes, narrow the check
  to the objects that changed; never switch it off. (Later in Phase 1; the
  core part goes in with the core pass before the slice.)
- Session/view state (current sheet, per-sheet view, active tool, selection,
  dialogs) lives in a separate store and is not undoable.
- **Keeping the session in step** (steps 1 and 5 and the load fallback of
  step 4 are in the bare slice, which has several sheets as soon as a PDF
  has several pages; the rest is later in Phase 1, and until then an undo in
  the slice can change a sheet that is not on screen; this split is the
  default assumed in `docs/PLAN.md` 1b). Undo and redo never change a sheet
  out of sight. The store reports,
  for the next undo and the next redo, the label and the sheets that entry
  changed (`undoTarget`, `redoTarget` in `core/store.ts`; the sheets are
  worked out from the patches, so no command has to name them). After every
  dispatch, undo and redo, the session store reconciles itself with the
  document, in this order:
  1. If the current sheet no longer exists, the current sheet becomes the one
     now at its old position in `sheetOrder`, else the one before it, else
     none (the empty-project drop zone).
  2. After an undo or redo whose entry touched sheets that still exist, when
     the current sheet is not one of them, the first of them in sheet order
     becomes current. This covers sheets that come back (undo of a delete,
     redo of an import).
  3. Selection and highlight drop ids that no longer exist.
  4. Per-sheet views of removed sheets are kept for the session and may be
     saved (core-notes C78), so a sheet that comes back opens where it was.
     On load, a `currentSheetId` that does not resolve falls back to the first
     sheet in `sheetOrder`.
  5. Every change of current sheet goes through the normal sheet-switch path:
     the active tool's `cancel()` is called and that sheet's saved view is
     restored.

  When an undo or redo touched a sheet other than the one that was current,
  or changed which sheet is current, a notice says so. There is one format:
  "Undid <command label> on <sheet name>" (and "Redid ..."), for example
  "Undid Draw run on P-102". When the entry touched several sheets, the sheet
  named is the first of them in sheet order. When no sheet was involved, or
  no touched sheet exists any more, it is "Undid <command label>", for
  example "Undid Add sheets". The label is the command's fixed label
  (core-notes C51); it never carries a file name or a count.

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
a clear message rather than opened and damaged. It never falls back to `.bak`
(section 7, Opening). The validator walks only the known schema and does not
descend into unknown properties, so nesting cannot grow its stack; the main
process also caps the file's size before reading it (section 7, Opening).

A load that ran a migration is saved at once, after the original has been
copied into `backups\` (section 7, Upgrading), so an upgraded file never waits
on disk for the first edit. Migration steps stay `migrate(file)`. If a later
step must make ids, it gains a second `context` argument carrying `makeId`,
which is an additive change. (The rule is written now; the code comes with the
first real migration: Phase 2, or sooner if a stored field changes after the
bare-slice hand-over, section 4.)

Before each save the view block is tidied (`tidyFileView`, core). An entry
that would break rule F5 is dropped, so that sheet opens fitted to the window,
and the drop is logged. The view can therefore never stop the takeoff from
being saved. Reading stays strict. (Later in Phase 1.) Remembered tool
settings (the size or choice used last time, Phases 2-5) are kept in
`settings.json`, not in the project file, unless the owner asks for them per
project.

**Saving.** Any document change schedules a save (about 1 s after the last
change, at most 5 s after the first). Saves also fire on sheet change, on
window blur and before close; `Ctrl+S` flushes immediately.

Saves of one project never overlap (bare slice). Every trigger (debounce,
sheet change, blur, close, Ctrl+S) goes through one autosave controller. It
has at most one save in flight and at most one waiting, and a new request
replaces the waiting one, so the newest document wins. The main process also
queues writes per project folder, so no second caller can interleave. When a
save resolves, the store is marked saved at the revision that save wrote. If
the revision has moved on, the next save starts at once. The save state shows
Saved only when the file on disk holds the current revision.

The UI shows the save state at all times; a failed save shows a persistent red
banner that names the cause in plain words, and work is never dropped
silently. The rest of this paragraph is later in Phase 1. `EPERM`, `EBUSY` and
`EACCES` (sharing violations from OneDrive, antivirus or the indexer, but
sometimes real denials) are retried inside the atomic save and then every
`SAVE_RETRY_INTERVAL_S` = 5 s (provisional) while the banner shows the cause.
`ENOSPC`, `EROFS`, `ENAMETOOLONG`, any other error and `INVALID_PROJECT_FILE`
(a program bug) are not retried on a timer; they are tried again on the next
change, on Ctrl+S or on the banner's Try again. A save that finds the file
changed by someone else is not retried at all (section 7, Someone else changed
the file). After every failed save the main process writes this session's file
to `<AppData>\Pipe Takeoff\rescue\<folder name>-<session start UTC>.json` with
the atomic save; for `INVALID_PROJECT_FILE` the document is written as plain
JSON without validation. The banner and the log name that path. The program
never deletes rescue files.

Leaving the project (← Projects), closing the window or quitting flushes the
save and waits for it, at most `SAVE_ON_CLOSE_TIMEOUT_S` = 10 s (provisional).
If the file on disk is not at the current revision afterwards, the user is
asked: "Your latest changes to <name> are not saved in the project (<cause>).
A copy is kept at <rescue path>." [Try again] [Close anyway] [Stay]. (The
question is later in Phase 1; the bare slice flushes the save before it
closes.)

---

## 7. Files on disk (Electron)

```
<library root>\<folder name>\      library root: default <Documents>\Pipe Takeoff\Projects (Library root below); folder name: Folder names below
    project.json                   the project file
    project.json.bak               the previous good save
    project.unreadable-<UTC>.json  a project.json the program refused, set aside before anything was saved; never touched again
    project.conflict-<UTC>.json    this session's work when project.json was changed by someone else; never touched again
    sources\                       imported files, named <sourceId>.<ext> (pdf, png, jpg, tif)
    thumbs\                        small sheet thumbnails (for the home screen and sheet rail)
    backups\                       timestamped copies of project.json, kept by age (Backups below)
<LocalAppData>\Pipe Takeoff\TileCache\<projectId>\<sheetId>\...     rebuildable cache
<LocalAppData>\Pipe Takeoff\Chromium\      Chromium's own caches (app.setPath("sessionData") before ready)
<AppData>\Pipe Takeoff\            settings.json, session.json (crash-loop guard, section 13; later in Phase 1), logs\,
                                   rescue\ (copies of unsaved work after a failed save; never deleted by the program)
```

Every `<UTC>` in a file name the program makes is the UTC time written as
`YYYYMMDDTHHmmssZ`, for example `20261218T064512Z`.

**Files the program makes in a project folder.** There is one list, and every
rule below (what Home lists, what is never read as a project, what is never
deleted) refers to it: `project.json`, `project.json.bak`,
`project.unreadable-*.json`, `project.conflict-*.json`, and the save's temp
files, whose names start with `.project.json.` and end with `.tmp`
(`.project.json.new-…` for the new text, `.project.json.bak-…` for the copy
that becomes `.bak`). Any other `project*.json` in the folder is not the
program's.

What is built when: the bare slice has the atomic save, the strict form of
Opening, Create with its folder names, the rule that writes stay inside their
root, the test overrides and Chromium's data folder. Every other rule in this
section is later in Phase 1 unless it names another placement.

- **Atomic save** (bare slice). This is the sequence that was tested;
  section 15 says where it ran and what the kill tests did not cover. The
  implementation is `spikes/electron-toolchain/src/main/atomicSave.ts`, moved
  to `src/main`.
  (1) Write the new text to a uniquely named temp file in the project folder
  (`.project.json.new-<pid>-<random>.tmp`, opened with `wx`) and fsync it.
  (2) If `project.json` exists, copy it to `project.json.bak` through its own
  uniquely named temp file: copy, fsync, rename over `.bak`.
  (3) Rename the new temp file over `project.json`. This is an atomic replace
  on NTFS and POSIX, so `project.json` exists at every instant.
  (4) On POSIX, fsync the folder.
  Copies, renames and deletes are retried on `EPERM`/`EBUSY`/`EACCES` with
  exponential backoff (25 ms doubling to 1 s, 8 retries per operation),
  because OneDrive, antivirus and the search indexer hold handles. Temp files
  older than 60 s are deleted when the project opens, and only once Opening
  has decided that the project will open: nothing is written or deleted in
  the folder of a refused project. The same holds for the temp copies in
  `sources\` (8.9 step 1), whose names start with `.` and end with `.tmp`
  (`.<sourceId>-<pid>-<random>.tmp`). Writes to one project never overlap
  (section 6, Saving).
- **Opening** is decided on `parseProjectFile`'s result, never on `JSON.parse`
  alone.

  *Bare slice: the strict form.* A `project.json` that reads `ok` opens.
  Anything else is refused with a plain message that names the problem, and
  nothing in the folder is written. There is no fallback to `.bak` in the
  slice, so the slice can never write over a file it refused, and a file from
  a newer version can never open as an older one.

  *Later in Phase 1: the full rule.*
  (1) `project.json` reads `ok`: open it.
  (2) A read that fails with `EPERM`/`EBUSY`/`EACCES` is retried like the
  atomic save. If it still fails, the project does not open ("The project file
  is in use by another program: <reason>. Try again."). It is never treated as
  unreadable.
  (3) `NEWER_VERSION`: do not open and never fall back to `.bak`. Say: "This
  project was saved by Pipe Takeoff <appVersion from the file>. This is <own
  version>. Install that version or newer to open it." Nothing in the folder
  is written.
  (4) Missing, `NOT_JSON`, `NOT_A_PROJECT`, `INVALID` or too large: read
  `project.json.bak`. Too large means above `MAX_PROJECT_FILE_BYTES` (64 MB, a
  named constant, provisional until a large real project has been measured):
  main checks the size of `project.json`, and of `.bak`, before reading
  either, and a file over the cap counts like `NOT_JSON`. If `.bak` reads
  `ok`, first rename the refused `project.json` (if present) to
  `project.unreadable-<UTC>.json`, retrying like the atomic save. If that
  rename fails, do not open, and say why. Then write the recovered content as
  `project.json` at once with the atomic save; its backup step finds no
  current file and leaves `.bak` alone. Then open with the notice "The project
  file could not be read (<problem>). The previous save, from <time>, was
  opened instead. The unreadable file was kept as <name>." If `.bak` is
  `NEWER_VERSION`, go to (3). Otherwise do not open: "This project cannot be
  opened: <problem>. Nothing has been deleted.", with Show in folder.
  (5) The program never opens, overwrites, rotates or deletes a
  `project.unreadable-*.json`.
  (6) A file in the project folder whose name starts with `project` and ends
  with `.json` (ignoring case) but is not on the list of files the program
  makes may be a copy left by a sync client or by another computer. It is
  never opened, listed or deleted. A notice that names such files when the
  project opens waits on the owner (where their jobs are kept); until they
  answer, the design assumes no notice.
- **Upgrading** (the rule is written now; the code comes with the first real
  migration: Phase 2, or sooner if a stored field changes after the
  bare-slice hand-over, section 4). When `parseProjectFile` returns `migratedFrom`, the
  original bytes of `project.json` are copied to
  `backups\project-<UTC>-before-upgrade-v<N>.json` (N = `migratedFrom`) before
  anything is written. That copy is never pruned. Then the upgraded file is
  saved at once, and the user is told once: "This project was upgraded for
  this version of Pipe Takeoff. The original is kept in its backups folder."
- **Someone else changed the file** (later in Phase 1). After a load and after
  each of its own writes, the main process records `project.json`'s size,
  modification time and SHA-256. Before each save it compares size and time.
  If either differs and the file's bytes do not hash to the recorded value, it
  does not replace the file. Instead it writes this session's project file
  (validated) to `project.conflict-<UTC>.json` with the atomic save, stops
  autosave for the session and shows a persistent banner: "This project was
  changed outside Pipe Takeoff while it was open (another computer, OneDrive,
  or another program). Your work from this session is kept in <file>. Close
  the project; nothing has been overwritten." The program never opens, rotates
  or deletes conflict files. The same check catches a hand edit made while the
  project is open. A lock file for a job that is open on two computers is not
  built (section 16).
- **Backups** (later in Phase 1) are named
  `backups\project-<UTC>-<reason>.json`. `opened`: before the first save of a
  session replaces `project.json`, the file as opened is copied in, however
  recent the newest backup is. `interval`: when a save lands and the newest
  backup is older than `BACKUP_INTERVAL_MIN` = 10 minutes, the just-replaced
  version is copied in. `before-upgrade-v<N>`: see Upgrading; never pruned.
  After each new backup, pruning applies to `opened` and `interval` copies
  only. Every copy younger than `BACKUP_KEEP_ALL_HOURS` = 2 is kept. Of older
  ones, the newest in each clock hour is kept for `BACKUP_KEEP_HOURLY_HOURS` =
  48, and the newest in each local calendar day for `BACKUP_KEEP_DAILY_DAYS` =
  60. The rest are deleted. All four values are provisional engineering
  choices, not measurements; how far back backups should reach waits on the
  owner, and these values are assumed until they answer. Pruning is a pure,
  unit-tested function of the file names and the current time. Files in
  `backups\` that do not match the pattern are left alone. Restoring is by
  hand in Phase 1, with the program closed; the install notes explain it. A
  Restore command is later work (section 16).
- **The tile cache is disposable.** Deleting it costs time, never data: tiles
  are re-rendered from `sources\` at the scale recorded on the sheet.
- **Test overrides** (bare slice, where the roots are computed). For hermetic
  tests, `PTK_LIBRARY_DIR` and `PTK_CACHE_DIR` override the library and cache
  roots, but only when the program runs unpackaged (`!app.isPackaged`) or was
  started with the test switch `--ptk-test`; otherwise they are ignored and a
  log line says so. There is no `PTK_USERDATA_DIR`: tests use Chromium's
  `--user-data-dir`, which is the only thing that moves userData and, with it,
  the single-instance lock.
- **Home listing.** The home screen lists every direct sub-folder of the
  library root, except the reserved `Archive` and names starting with `.`,
  that contains `project.json`, `project.json.bak`, a
  `project.unreadable-*.json` or a non-empty `backups\`. Each listed project
  is in one of two states, worked out from `project.json` alone (listing does
  not parse `.bak` or the backups): **opens** (`project.json` reads `ok`), or
  **cannot open: <reason>**, with the problem in plain words. For a file from
  a newer version the reason is the wording of Opening step (3), with the
  `appVersion` stored in the file. A folder that has only backups says "The
  project file is missing; earlier copies are in its backups folder". A
  project in the second state is still listed, greyed, with Show in folder, so
  a project the program cannot read never looks deleted. Trying to open it
  runs the Opening rule above, so a project whose previous save is good still
  opens, and the fallback notice is shown then. A `project*.json` that is not
  on the list of files the program makes is never read as a project. A folder
  with none of the listed files is not shown, and the program never deletes or
  reuses it. The disk is the source of truth; there is no separate index to
  drift. In the bare slice Home lists the folders that contain
  `project.json`, and one that does not read `ok` is refused when it is opened
  (Opening, strict form).
- **Library root.** On first run (no `settings.json`, or no `libraryRoot` in
  it) the default `<Documents>\Pipe Takeoff\Projects` is created and recorded
  in `settings.json`. After first run the program never creates the root. If
  it is missing or cannot be read, Home says "Your projects folder cannot be
  reached: <path> (<reason>)." with Retry, and lists nothing. `PTK_LIBRARY_DIR`
  still overrides it for tests. Choosing another folder is later work
  (section 16); it waits on the owner (where their jobs are kept), and until
  they answer the design assumes this one default folder. Until this bullet is
  built, the bare slice creates the default folder when it is missing.
- **`settings.json`** is `{ settingsVersion: 1, libraryRoot, lastOpened }`,
  written with the atomic save. Unknown keys are kept when it is rewritten.
  `lastOpened` is a map from project folder path to UTC time, written when a
  project opens; the project file is not touched for this. The map is read and
  written only inside the main process, because the page never holds a path
  (section 2). Entries for folders that no longer exist are dropped when Home
  lists. A `settings.json` that cannot be read or is damaged is set aside as
  `settings.unreadable-<UTC>.json` and defaults are used, with a log line, so
  settings never stop the program from starting.
- **Write probe.** At start-up (library root) and when a project opens (its
  folder), create and delete a uniquely named temp file. On failure, before
  any work, Home or the workspace shows "Pipe Takeoff cannot save in <folder>:
  <OS reason>." For access-denied errors it adds: "If Windows showed
  'Unauthorized changes blocked', allow Pipe Takeoff in Windows Security,
  Ransomware protection." UNVERIFIED: the codes Windows gives for this have
  not been observed, so the raw code is logged. The probe of a project folder
  runs only once Opening has decided that the project will open, so the folder
  of a refused project is never written to.
- **Folder names** are made once, at creation, by
  `projectFolderName(name, taken)` (`core/names.ts`) from the project name;
  a name on disk never comes straight from what the user types. Each of
  `< > : " / \ | ? *` and every control character becomes `-`. Runs of white
  space become one space. Leading and trailing dots and spaces are removed; an
  empty result becomes `Project`. If the name is a Windows device name, a `_`
  is put in front. The name is cut to `PROJECT_FOLDER_NAME_MAX_CHARS` = 40
  (provisional; keeps paths well under 260 characters even under a long
  OneDrive path) and trimmed again. It is then made unique, ignoring case,
  against every name already in the library root plus the reserved `Archive`
  (kept for Phase 2, section 16), by adding ` (2)`, ` (3)`, ... within the
  cap. The program never renames a project folder: renaming a project changes
  `info.name` only (section 6), so a folder may keep an older name. Source
  files are named `<sourceId>.<ext>` and rule V3 accepts only that (section
  4). The function and rule V3 go in with the core pass before the slice; the
  library uses the function from the first build that creates a folder.
- **Device names: one test** (core pass before the slice; the path guard
  uses it from the bare slice). `core/names.ts` exports the one test for a
  Windows device name, `isWindowsDeviceName` (core-notes C82), and both
  `projectFolderName` and the path guard use it.
  It takes the part of a name before the first dot, removes trailing spaces
  and dots, and compares, ignoring case, with CON, PRN, AUX, NUL, COM0-COM9
  and LPT0-LPT9, where the superscript digits ¹ ² ³ count as digits. So
  `NUL .txt` is a device name whether or not Windows would open the device. A
  property test holds the two users together: every name `projectFolderName`
  returns passes the path guard.
- **Create** (bare slice). Make the folder with a non-recursive `mkdir`; if the name
  exists, take the next unique name. Write `project.json` with the atomic save
  as the folder's first file, and create `sources\`, `thumbs\` and `backups\`
  when first needed. A crash in between leaves at most an empty folder, which
  is never listed, deleted or reused, and whose name counts as taken.
- **Writes stay inside their root** (bare slice). Every write by main (project
  file, backups, sources, thumbnails, tiles) resolves the real path of its
  target folder (`fs.realpath`, cached per folder for the session) and refuses
  the write unless it lies inside the real path of its root, the library
  folder or the cache folder. A junction or link inside a project folder
  therefore cannot redirect a write. The path guard also refuses any path
  segment that is a device name by the test above. Phase 3 adds one more
  root, the job-defaults folder beside the projects folder (16.3); no other
  root exists.
- **Log files** are capped: `LOG_MAX_BYTES` = 5 MB per file, `LOG_FILES_KEPT`
  = 3 (named constants, provisional).

---

## 8. Import and rasterizing

Final for Phase 1. Written from the spike reports; references in brackets name
the evidence: **[PR Qn]** `docs/spikes/pdf-raster.md` question n, **[CV Bn]**
`docs/spikes/canvas-viewer.md` bench n, **[FX n]** `docs/spikes/fixtures.md`
section n, **[ET n]** `docs/spikes/electron-toolchain.md` section n. Every
measured number comes from one of those, except four results of the design
review, each named where it is used: the orientation-tag probe (8.1),
fractional pointer coordinates and the click count (9.11), and the timing of
the document check (section 6). They ran on the Linux build machine (the
three browser results in headless Chromium 158) from scratch scripts that are
not in the repository. They are marked VERIFIED where they are used, with
where they ran. A reader of the repository cannot repeat them, so each is
proved again by the test that replaces it (test E2 of 8.11, the
fractional-click and double-click tests of 9.13, the benchmark of core-notes
C87) and is not relied on for the pinned Electron before that test has run.
Three of the four, the orientation-tag probe and the two input facts, have
since been written as tests of the Stage 1a gate (`tests/gate/`) and have
run inside the pinned Electron on the Linux build machine (8.1, 9.1); the
tests named above still follow, through the app's own code.
A number marked *chosen* is a design
setting, not a measurement; it may be tuned without changing this design.

### 8.1 What is verified and what is not

**The Stage 1a gate has run.** On 2026-12-18 the checks that `docs/PLAN.md`
Stage 1a names ran inside the pinned **Electron 45.8.1 (Chromium
156.0.8078.157)** on the Linux build machine (4 cores, 15 GB, **no GPU**,
software canvas, a virtual display): `npm run gate`, 13 tests in
`tests/gate/`, **13 passed**. The gate's pages were loaded from
`app://renderer` into the shell's own window, under the shell's policy and
preload script, and read their drawings over `ptk://`. pdf.js 6.5.438, utif2
4.1.0 and pako 1.0.11 came from the app's own lockfile. Synthetic fixtures
only. It did not run on Windows, on a GPU, or in a packaged build.
`docs/dev-notes.md` ("The Stage 1a gate") says how the run is put together;
the numbers it measured are below and in 9.1 and section 15.

Two marks are used from here on, in this section and in 9.1:

- **[gate]**: repeated by that run inside the pinned Electron, with the
  values it measured there.
- **Chromium 158 only**: a spike result the gate did not repeat. That is
  every result cited as [PR Q1, Q2, Q5 to Q9] or [CV B1, B2, B3, B5],
  wherever this document cites one. Such a result is UNVERIFIED on the
  shipped version until a Stage 3 suite has shown the same thing inside the
  pinned Electron (8.12).

**VERIFIED inside the pinned Electron** (the gate, as described above):

- **[gate] [PR Q4]** The whole pdf.js display layer runs inside our own
  dedicated module worker on OffscreenCanvas, with pdf.js's parse worker
  nested inside it. Three sheets (two 48x36 in scans and a 36x24 in vector
  sheet) were each opened and tiled at 300 DPI three times while the page
  watched its own thread. With pdf.js in our worker the UI thread had **no
  long task in two runs of three, and one of 87-94 ms in the first run** of
  each sheet (the spike on Chromium 158: one of 65-74 ms in the first run).
  With pdf.js on the main thread the longest task was 297-406 ms on the scans
  and 51-178 ms on the vector sheet (the spike: 300-373 ms). The worker's
  picture equals the main-thread picture (overview and one full-resolution
  corner: 0 pixels differ, all three sheets). The first-run task grows with
  the load on the machine: the same check, run alone earlier that day at a
  load average near 10, measured 111-185 ms. What that task is has not been
  looked into. The spike's third set-up, pdf.js's own renderer worker (up to
  727 ms), was not repeated: Chromium 158 only.
- **[gate] [PR Q3]** Tiles rendered in 4096 px blocks, cut into 512 px tiles,
  encoded as lossless WebP, decoded and reassembled put every truth mark
  within **0.663 px** on all 12 fixtures (84/84, 98/98 or 49/49 marks, no
  warning). Each fixture's worst error equals the spike's to three decimals.
  Tiles rendered one at a time equal a whole-page render exactly at the
  scan's own resolution and at half of it (0 pixels differ: G4 at 300 and
  150 DPI, JPEG at 200 and 100 DPI, JPEG 2000 at 200 DPI). At other ratios
  pixel values differ (G4 at 200 DPI: 571 pixels, by at most 16 levels; JPEG
  and JPEG 2000 at 300 DPI: 2,820,919 and 3,586,153 pixels; the vector sheet
  at 300 DPI: 13,629 pixels) while every mark stays within 0.664 px. Those
  are the spike's counts. The `/Rotate 90` page equals the pre-rotated page
  (0 of 77,760,000 pixels differ), and all 18 pages of
  `mixed-orientation.pdf` and `set-12-sheets.pdf` register through tiles
  (worst 0.707 px).
- **[gate]** The decode checks: one page each of CCITT G4, JBIG2, JPEG 2000,
  JPEG, Flate and vector content rendered with ink and without a warning,
  through the WebAssembly decoders. Main served `wasm/jbig2.wasm` and
  `wasm/openjpeg.wasm` (pdf.js 6.5.438 decodes G4 with `jbig2.wasm` too); no
  JavaScript fallback was requested and no request failed.
- **[gate] [PR Q10]** PNG, JPEG and G4 TIFF (also multi-page) decode and
  tile: 9 pages of 7 files, every truth mark found, worst **0.791 px**, in
  the decoded picture and again through lossless WebP tiles. Every value
  equals the spike's. utif2 ran bundled into the worker as a module import,
  unchanged (8.10). pako is bundled with it, but no fixture is
  Deflate-compressed, so pako itself has not run.
- **[gate]** pdf.js runs under the app's policy, from `app://renderer`,
  reading its source through `ptk://` with `Range` from inside the worker:
  page 7 of the 12-page set (790,552 bytes) was rendered from 659,480 bytes
  in 10 ranged reads, every answer a 206. `FontFace` works in the worker
  under the policy: 4 fonts were registered and loaded for the vector sheet.
  The worker reported no policy violation in the set-up and image checks.
- **[gate]** `eval` and `new Function` both throw `EvalError` in the page, in
  the raster worker and in the nested parse worker; the policy, with `ptk:`
  in it, passed all 24 start-up self-checks (section 15 lists them).
- **[gate]** Warnings of the nested parse worker reach the raster worker
  (8.10): with the decoder folder withheld, the G4 page came out blank and 4
  warnings were captured, the first `Warning: #getWasmInstance: Error:
  Failed to fetch file "app://renderer/pdfjs/wasm-withheld/jbig2.wasm" with
  "Not Found".`
- **[gate]** **Chromium applies the EXIF orientation tag whatever
  `imageOrientation` says**: in Chromium 156 as in 158, on the main thread
  and in a worker, for a JPEG and for a PNG with an `eXIf` chunk. A 300x100
  picture with tag 6 decodes as 100x300 with `imageOrientation` unset,
  `'none'`, `'from-image'` and `'flipY'`; one with tag 3 decodes as 300x100
  with its ink moved from left to right (a silent 180° turn); the same JPEG
  bytes with the tag rewritten to 1 decode in stored order, and so does a
  PNG whose `eXIf` says 1. Hence the tag rewrite in 8.4. The test is
  `tests/gate/orientation.spec.ts`; it replaces the design review's scratch
  scripts. It rewrites the tag itself: the app's own rewriting code does not
  exist yet and is tested by E2 of 8.11.

**What the gate found that this document did not expect**

- **pdf.js takes its four asset folders as text.** 8.10 said `wasmUrl`,
  `cMapUrl`, `standardFontDataUrl` and `iccUrl` are each a `URL` object.
  pdfjs-dist 6.5.438 treats a folder that is not a string as not given
  (`getFactoryUrlProp` in `build/pdf.mjs`), without an error. The gate ran
  that case: the G4 page came out blank, with the warning `Failed to fetch
  file "nulljbig2.wasm"`. Only `url`, the address of the document, takes a
  `URL` object [PR Q4]. 8.10 is corrected.
- **`isEvalSupported` is not an option of pdfjs-dist 6.5.438**, and
  `build/pdf.mjs` and `build/pdf.worker.mjs` contain neither `eval(` nor
  `new Function` (read; 8.10 has a note). The policy is what blocks both.
- **No fixture needs colour management.** `wasm/qcms_bg.wasm` and `iccs/`
  were never requested in the gate, so that decoder has not run inside the
  pinned Electron. The colour-management result of [PR Q1] is Chromium 158
  only, like the rest of [PR Q1]. `cmaps/` was not requested either.

**VERIFIED on Chromium 158 only** (the raster spike: the Linux build
container, headless Chromium 158; not repeated by the gate):

- Whole 36x24 in or 48x36 in page tiled at 300 DPI in 0.5-2.9 s after the first
  decode; the first decode costs 0.27-2.7 s [PR Q2].
- The four quiet failure modes in 8.11 (rows Q1-Q4) were all reproduced
  [PR Q1, Q5]. (The gate reproduced one case of Q1, the withheld decoder
  folder above, as a control of its own decode check; that does not replace
  [PR Q1].)
- Error behaviour of encrypted, truncated, empty, not-a-PDF and blank files
  [PR Q7].
- Every result cited elsewhere as [PR Q6], [PR Q8] or [PR Q9].

**VERIFIED, and not a matter of the Chromium version**:

- The app's CSP (`script-src 'self' 'wasm-unsafe-eval'`, workers from the app
  only) runs module workers and WebAssembly in a worker, and blocks `eval` in
  the page and `new Function` in a worker — in Electron 45.8.1, from
  `app://renderer`, with the spike's two scheme names where `ptk:` now stands
  [ET 3]. The stream handler (the spike's scheme `ptfile://`, where `ptk://`
  now stands) serves correct byte ranges of a 300 MB file [ET 5]. Both were
  repeated by the gate under the name `ptk:` (section 15), the ranges on
  small files only.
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

- **Chromium 158 only.** The gate repeated a named part of the two spikes
  (`docs/PLAN.md` Stage 1a). What it did not repeat, [PR Q1, Q2, Q5 to Q9]
  here and [CV B1, B2, B3, B5] in 9.1, is UNVERIFIED on the pinned version
  until a Stage 3 suite has shown the same thing inside the pinned Electron.
- **Not on Windows, not on a GPU.** Neither the raster pipeline nor the viewer
  has run on Windows or with a graphics card; the gate ran on the Linux build
  machine with a software canvas. The first Windows CI run (section 15)
  exercised the toolchain shell, which contains neither.
- **Not in a packaged build.** The gate ran the unpackaged build. The
  packaged-build tests of 8.12 (request log, policy header on every
  response, withholding) have not run.
- **The app's own pipeline and engine have never run together**, because
  neither exists yet. In the gate the viewer spike's code drew tiles that
  pdf.js had rendered in the gate's worker (9.1, [CV B4, B7]); that is the
  first time pdf.js tiles were drawn on screen, and at scale factors 1, 1.25
  and 2 every screen pixel equalled the level-0 pixel. It was the spike's
  viewer and the gate's worker, not `src/engine` and `src/raster`, and no
  truth mark was measured on screen. The first build step that joins the
  two must re-run the registration check of [PR Q3] through the app's own
  tiles and engine ([FX 12] item 5).
- The pinned `canvasMaxAreaInBytes: 4 * 268435456` (8.10) was the option in
  every render of the gate, the 276 MP fixture included (98/98 marks within
  0.607 px at 300 DPI, the spike's value with the default). The gate did not
  look at whether or where pdf.js down-sampled an image, so the
  down-sampling rules stay as read in the source, and the unit test of
  8.11 Q3 is what checks them.
- The native-resolution rule (8.4 step 2) was reasoned from [PR Q3]
  (bit-identical tiles at ratio 1, repeated by the gate at ratios 1 and
  0.5); the detection code ran only as a probe [PR Q3, `q03b`], never inside
  the pipeline.
- The app's own code that rewrites the orientation tag (8.4): the gate
  showed that rewritten bytes decode in stored order, with bytes its test
  rewrote.
- Warning capture for a damaged strip (8.12): the gate captured the warnings
  of a withheld decoder only.
- Colour management inside the pinned Electron (`qcms_bg.wasm`, `iccs/`),
  and CMaps: no fixture asks for them (above).
- Tiling an image above 200 MP end to end (decode alone was measured
  [PR Q5]); a per-block TIFF conversion from utif2's raw buffer.
- Memory released by `page.cleanup()` between pages of one document (only
  `doc.destroy()` was measured [PR Q2]).
- Parallel raster workers; the cost of `ptk://` range reads from a worker
  (the gate counted the reads, it did not time them); Windows disk and
  antivirus cost per tile file [ET 6].
- Soft masks, transfer functions and knockout groups are not applied in the
  worker (no SVG filters without a DOM) [PR Q4]; no fixture uses them; real
  CAD plots might.
- No real scan and no real CAD plot has been through any of this.

### 8.2 Components and where they run

| Component | Runs in | Job |
|---|---|---|
| Import controller `raster/import.ts` | renderer, main thread | Takes `PickedFile` tokens (from main's Add files dialog, or, later in Phase 1, drops that main has checked; Add folder is later work; section 12). It never holds a file-system path. Copies the files through `Platform`, asks the worker to probe each, builds one `importSheets` command per file, reports progress and per-file results (8.9). |
| Raster service `raster/service.ts` (implements `raster/api.ts`) | renderer, main thread | Owns the raster worker, the job queue, timeouts and worker restarts; reads and writes the tile cache through `Platform.tiles`; turns tile bytes into `ImageBitmap`s for the engine. Never calls pdf.js. |
| Raster worker `raster/worker/*.ts` | **one** dedicated module Web Worker | pdf.js display layer (`pdf.mjs`), PNG/JPEG decode (`createImageBitmap`), TIFF decode (utif2), level-0 rule, block rendering, halving, checks, tile encoding (`OffscreenCanvas.convertToBlob`). |
| pdf.js parse worker (`pdf.worker.mjs`) | module worker nested in the raster worker, created by us and passed as `new PDFWorker({ port })` [PR Q4]; its entry script is our bootstrap `raster/worker/parseWorker.ts`, which installs the warning capture (8.10) and then imports `pdf.worker.mjs` | PDF parsing and image decoding. |
| Tile store | Electron main process, behind `Platform.tiles` | Files under the cache root, manifest validation, size limit. Tiles are read back through `ptk://` (stream handler, tested as the spike's `ptfile://`: 1.3-2.8 ms per 60 KB tile on Linux [ET 5]); written over IPC (0.17-0.5 ms per file, no fsync, Linux [ET 6]). |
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
rounded for display [PR Q10]; it never feeds a measurement (D3, and "Never
from metadata" at the end of this section).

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
  has two fields for this, see "Model fields" below: `orientationTag` (the
  value found, `null` when absent or for PDF pages) and `orientationApplied`
  (always `false` in this design). The import result shows a note when the
  tag is present and not 1.
- **Pixels not square**: an image is **refused** when any header that states
  a horizontal and a vertical resolution or density — PNG `pHYs` (unit 1
  **or unit 0**, where it is an aspect ratio), JFIF density (units 1, 2 **or
  0**, where it is an aspect ratio), EXIF 282/283, TIFF 282/283 — has an X:Y
  ratio that differs from 1 by more than 0.1 % (*chosen*; ignores rounding
  such as 299.9994 vs 300, catches any real anisotropy). Taken as their own
  pixels, every length off the calibration axis would be wrong. The 0.1 % is
  the exported constant `PIXEL_ASPECT_TOLERANCE = 0.001` in `src/raster/`
  (*chosen*, provisional). A header that states only one of the two values
  (an X resolution without a Y, or the reverse) gives no ratio: the image is
  imported with `pxPerInch = null`.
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

**Model fields** (section 4 is authoritative and lists them; they go into
`core/model.ts`, rule V4 and the project-file validator with the core pass
before the slice, while `schemaVersion` is 1; this section depends on them):

```ts
interface SheetRaster {
  // widthPx, heightPx, pxPerInch, pxPerPoint: see section 4
  orientationTag: number | null;       // image: EXIF/TIFF orientation value found, null if none; PDF: null
  orientationApplied: false;           // V4: must be false (no recipe applies a tag)
  pdfPage: {                           // PDF: as read at import (8.5); image: null
    view: [number, number, number, number];   // page.view (CropBox ∩ MediaBox), PDF units
    rotate: 0 | 90 | 180 | 270;               // page.rotate
    userUnit: number;                         // page.userUnit
  } | null;
}
```

`pxPerPoint` is the `scale` passed to `getViewport`, which includes `UserUnit`
and `/Rotate`: pixels per 1/72 in of paper as displayed, not per default
user-space unit when `UserUnit` ≠ 1 (section 4 says the same; the TSDoc in
`core/model.ts` is corrected with the core pass before the slice).

Value rules for the new fields (rule V4; core-notes C84 has the exact
wording and tests): `orientationTag` is `null` or an integer from 0 to 65535
(what was found is recorded, also when it is not one of 1 to 8), and is
`null` for a PDF page; `orientationApplied` is exactly `false`; `pdfPage` is
`null` exactly when `pxPerPoint` is `null`; its `view` is four finite
numbers, `rotate` one of 0, 90, 180, 270 and `userUnit` finite and greater
than 0.

**Never from metadata.** Header DPI, `pxPerInch`, a title block or a page size
never set the scale. Calibration by the user is the only source [FX 12 item 7].

### 8.5 The reproducibility check

`widthPx x heightPx` must come out the same every time tiles are made again:
cache deleted, a new program version (new pdf.js, new decoders), another
computer.

- **When**: every time the worker opens a source to render anything for an
  existing sheet (overview, blocks), **before any tile is written**.
- **What**, in this order:
  1. **Source identity**: the source file's size against `Source.byteLength`,
     then its SHA-256 against `Source.sha256` (section 4). The main process
     computes the hash by streaming the copy in `sources\` when a render job
     opens the source. The worker may start its first decode meanwhile, but
     no tile is written until both match. This never runs when a complete
     cached tile set is used (last bullet of this section). →
     `source-changed`. (This step, both comparisons, comes with the tile
     cache's size limit, later in Phase 1; nothing of it is needed in the
     bare slice. Steps 2 to 4 are in the slice (8.8, "What is built when").
     The call is `Platform.sources.hash`, section 12.)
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
- **Hidden is not dropped** (later in Phase 1, with the Lengths panel). The
  runs of such a sheet stay in the document and in every total; nothing is
  dropped and nothing is counted silently. The Lengths panel still lists
  them, and marks that sheet's subtotal and the project total: "includes N
  runs on <sheet name> that are not shown because the drawing changed". The
  message of the sheet says what can be done, by hand, in Phase 1: for
  `source-changed`, put the original drawing file back in the project's
  `sources\` folder; for a size or content mismatch that appeared after an
  update, install the version that last showed the sheet. That wording is
  provisional. A command that fits a takeoff to a changed picture is not
  designed. Later phases keep the same rule (16.2).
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
  pyramid level's does). `core/tiles.ts` gets
  `levelSize(widthPx, heightPx, k): Size` for any integer `k >= 0` (decided,
  not yet coded: it goes in with the core pass before the slice; its error
  codes are in core-notes C86; `requireLevel` rejects `k > maxLevel` today).
  Stored in the project's `thumbs\<sheetId>.png`, **written once at import
  and never replaced**: it is both the never-blank stand-in, drawn **in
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
  renderer: string;               // e.g. 'pdfjs-dist@6.5.438', 'image@1', 'utif2@4.1.0+pako@1.0.11'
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
computer instead of letting drift show up first on another one. When main
writes a manifest with `complete: true`, main itself deletes that sheet's
other recipe folders, except any that is retained. There is no page call
for it; `tiles.clear` removes one set the raster service found invalid.
(This deletion is later in Phase 1; "What is built when" below.) A tile
that fails to decode is deleted and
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
away. (Section 12's `tiles` has these two calls.) Deleting costs time,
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

**Many small files under antivirus** (leave room; the storage is not changed
now). UNVERIFIED: the speed of writing and reading many small tile files
under real-time antivirus. The first Windows CI run had Defender real-time
protection off. Before Phase 1 is handed over, the first open of the largest
fixture (time to the overview, and to all level-0 tiles written) is timed in
the Windows CI job with real-time protection on and with it off. That job
makes one attempt to turn real-time protection on and records whether it
worked (section 15); if it cannot be turned on there, the timing moves to the
owner-PC checklist of section 15. If the open takes more than
`AV_SLOWDOWN_LIMIT` = 2 times as long with protection on (named constant,
provisional), the tiles of a level are packed into one file behind the same
`Platform.tiles` calls, with no engine or raster change. Nothing changes
before it is measured; the result is recorded here.

**What is built when.** The bare slice shows a PDF with pan and zoom, and the
only drawing path (8.3) reads every tile from the store, so the store is in
the slice in its plainest form. Bare slice: tiles, the manifest and the
thumbnail are written and read through `Platform.tiles` and
`Platform.thumbs` as 8.3 describes, under the cache root and the project's
`thumbs\`, every write through the path guard (section 7) and every key
through the checks of section 12 rule 8. The size, page-box and content
checks of 8.5 (steps 2 to 4) run in the slice whenever tiles are rendered,
the engine hides the takeoff on a mismatch (9.14), and the start-up
self-test (8.11 Q1) runs, because the slice renders tiles whenever a set is
unfinished or deleted and is tried on real sheets; the mismatch-path test
(without its two hash cases) and the `wasm/` withholding test of 8.12 are
slice tests. Later in Phase 1: the size limit with `retain` / `release`,
deleting a sheet's other recipe folders, the source identity check (all of
8.5 step 1: byte length and hash), and the byte caps of section 12 rule 5.
Where another passage says a thing comes "with
the tile cache's size limit", it means this second group. This split is the
reading the bare-slice passages of sections 7 and 12 support; no review
decision states it, so it is the default assumed until the slice is planned
in detail.

### 8.9 Import

**What can be imported.** Type is decided from the first bytes, not the
extension: `%PDF-` within the first 1024 bytes → PDF; PNG signature; JPEG
`FF D8 FF`; TIFF `II*\0` or `MM\0*`. Anything else is *unsupported*. **Main
names the type**: the page holds only a token and cannot read the file, so
`sources.add` reads the first bytes of the picked file, refuses anything else
as *unsupported* before it copies, and names the copy `<sourceId>.<ext>`
itself (section 12; bare slice). The extension is never taken on trust from
the file's name. Batches
are processed one file at a time in the order given. Adding a whole folder
comes after Phase 1 (section 16); its rule is fixed now: a folder imports the
supported files directly inside it (not sub-folders), in natural name order.
In Phase 1 a dropped folder adds nothing and says "Select the files inside
the folder and add those." (section 12). (Bare slice: PDF only. Until image
import is built, later in Phase 1, main refuses the image types as
*unsupported*; `docs/PLAN.md` 1b has the wording, the default assumed.)

**Per file:**

1. **Copy** into `sources\` (`Platform.sources.add`) as `<sourceId>.<ext>`;
   the source id is made before the copy, and main chooses `<ext>` from the
   file's first bytes (above). The file is written under a temp name in
   `sources\` (`.<sourceId>-<pid>-<random>.tmp`, section 7), hashed (SHA-256)
   while copying, fsynced and renamed into place, and on POSIX the folder is
   fsynced, all before `add` returns. `add` returns the file name, the kind,
   the byte length and the hash.
   `importSheets` is dispatched only after that. (Bare slice.) Everything
   after this works on the copy, so what was checked is what is kept. If
   anything below fails, the copy is deleted (`Platform.sources.discard`,
   section 12): it is the copy this import has just made, and no command
   refers to it yet. A copy interrupted by a crash
   is left as a temp file; temp copies older than 60 s are deleted when the
   project next opens (only once Opening has decided that it will open,
   section 7). A complete but unreferenced copy is harmless and
   stays: there is no open-time sweep, and Phase 1 never deletes a source
   file that a project file may refer to (section 6).

   **The same file again** (later in Phase 1). Importing a file that is
   already in the project is allowed. It becomes new sheets with their own
   scales, which is the Phase 1 way to take off an enlarged plan drawn at
   another scale. When the hash equals the `sha256` of a source that still
   has a sheet in this project, the file is imported all the same and the
   workspace adds a remark to that file's line in the results list (table
   below); its `FileImportResult` is `'imported'` as for any other file. The
   remark never blocks
   the import. Each file is its own undo step (step 5), so `Ctrl+Z` removes
   it. The caller of `importFiles` makes the comparison, because it holds the
   document.
2. **Open** (8.10) with a 60 s timeout (the spike's example value; a missing
   worker script otherwise hangs forever [PR Q1]).
3. **Enumerate pages**: PDF page count, `getPageLabels()`, per page `view`,
   `rotate`, `userUnit`, `getViewport({ scale: 1 })` [PR Q7]; TIFF: one page
   per IFD [PR Q10]; PNG/JPEG: one page.
4. **Per page**: operator list analysis (native image, image sizes for 8.11 Q3,
   bit depth for 8.7); the level-0 rule (8.4); render the overview level and
   thumbnail (8.6); checks (8.11). Sheet ids are made here (the source id was
   made before the copy) so overview tiles can be written under the right
   sheet id. `page.cleanup()` after each page.
5. **Add**: one `importSheets` command **per file** (one undo step; its label
   is the command's fixed label, "Add sheets", core-notes C51), so a long bid
   set shows its sheets as each file finishes and one bad file sinks nothing.
   Sheet name: the PDF page label when present and not empty, else the file
   name without extension, with " p. N" added for files of more than one
   page.

**Progress, Stop and leaving.** While a batch runs, the rail and the status
bar show "Adding <file name>: page N of M" (and "file K of L" when there are
several), from `ImportProgress` (8.14). The progress line for one file is in
the bare slice; Stop, progress over several files and the question below are
later in Phase 1. **Stop** (the `AbortSignal`) takes effect when the page
being processed finishes. Files already finished stay added: each was its own
command, is its own undo step and is saved like any other change. The
unfinished file adds nothing, and main deletes its copy in `sources\`
directly. Nothing else is cleaned up on Stop: tiles written for the
unfinished file age out through the cache limit (8.8), its thumbnails stay in
`thumbs\` as small files that no sheet refers to, and a temp copy left by a
crash is deleted at the next open (step 1). Files not yet started are never
copied. The results list ends with "Stopped. Not added: <file> and N files
after it." Choosing ← Projects or closing the window while a batch is still
being added asks: "Adding drawings is not finished (12 of 40 files added).
Stop now? Sheets already added are kept." Stopping then behaves exactly like
Stop. Cancel keeps importing.

Time: open 58-66 ms; the first decode dominates: 0.27-2.7 s per page [PR Q2].
A 100-sheet set of 48x36 in G4 scans is about 2-3 minutes in one worker
(UNVERIFIED extrapolation [PR 12]).

**Per-file results** (always in the log; shown as a list when the batch ends
if any file was not added or carries a remark or a note; a clean batch shows
only the notice "12 sheets added."):

| Outcome | Cause, as detected | Message (plain words) |
|---|---|---|
| imported | — | "12 sheets added." plus any notes (below). |
| imported, with the workspace's already-in-the-project remark (later in Phase 1) | the file's `sha256` equals that of a source that still has sheets in this project (step 1) | "This file was already in the project (sheets M-101 to M-104). Its pages were added again as new sheets. Undo if that was a mistake." |
| password | `PasswordException` code 1 [PR Q7] | "This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy." |
| damaged | `InvalidPDFException` (truncated, not a PDF, empty) [PR Q7]; image decode error; an image header whose width and height cannot be read | "This file is damaged or is not a PDF, so it could not be added." |
| unsupported | first bytes match no supported type (found by main before the copy, `sources.add`); TIFF outside the allow-list (8.4) | "Pipe Takeoff can only add PDF, PNG, JPEG and TIFF files." / for TIFF the code that is not supported and "Save it as PDF, PNG or a standard TIFF." |
| too large | image above the image limit of 8.4 (200 MP until its gate passes, then 300 MP) or a TIFF whose raw buffer exceeds the budget of 8.13; PDF page that does not fit 200 MP even at 1 DPI. Image width and height are read from the header (PNG `IHDR`, JPEG `SOFn`, TIFF `ImageWidth` / `ImageLength`) before any decode or allocation; a header that cannot be read means *damaged*. (With image import, later in Phase 1.) | "This drawing is too large to add (W x H pixels). Save it at a lower resolution or as a PDF and add that." |
| pixels not square | an image header's X:Y resolution or density ratio differs from 1 by more than 0.1 % (8.4) | "This image's pixels are not square, so lengths would be wrong in one direction. Re-scan or re-save it with equal horizontal and vertical resolution." |
| not responding | open or a page exceeded 60 s; the worker is terminated and started again | "The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff." |
| program damaged | start-up self-test failed (8.11 Q1); `importFiles` waits for `selfTest()` before touching a PDF | "Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it." |
| could not copy | file system error copying into the project | the operating system's reason, and the file name |
| failed | any other error while the file was being added (logged with its stack) | "This file could not be added: <message>." with Copy details |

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

Pinned **pdfjs-dist 6.5.438**, **utif2 4.1.0** and **pako 1.0.11** (exact
versions, like every pin in section 15).

`getDocument` options [PR 12]: `wasmUrl`, `cMapUrl` (+ `cMapPacked: true`),
`standardFontDataUrl`, `iccUrl`, each an absolute address **as text**, with
its trailing slash (`new URL('/pdfjs/wasm/', self.location.origin).href`),
pointing at `app://renderer/pdfjs/{wasm,cmaps,standard_fonts,iccs}/`.
(Corrected after the Stage 1a gate, 8.1: this line said "each a `URL`
object". pdf.js 6.5.438 takes a folder that is not a string as not given,
without an error, and the page then renders blank. Only `url`, the address
of a document, takes a `URL` object; a relative string there resolves
against `window.location`, which a worker lacks [PR Q4].) `useSystemFonts:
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
because 8.11 Q11 depends on it). `isEvalSupported: false` (pdf.js then never
compiles font programs with `new Function`, whatever the CSP says) and
`enableXfa: false` (stated explicitly). Both are in the bare slice, where
pdf.js is first configured. A unit test asserts the whole options object,
which covers both. (Found by the Stage 1a gate, 8.1: pdfjs-dist 6.5.438 no
longer has an `isEvalSupported` option and contains no `eval(` or
`new Function(`; its type for the options object does not list the name.
The gate passed it all the same, and pdf.js ignored it.)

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
being rendered. It ran in the Stage 1a gate inside the pinned Electron, for
a withheld decoder folder (8.1); the damaged-strip test of 8.12 has not run.
The gate's set-up adds one step to the above: the parse worker posts
`{ ptkReady: true }` when its dynamic import has finished, and the raster
worker waits for that before it creates `PDFWorker({ port })`, so that
pdf.js's first message cannot arrive before pdf.js listens (reasoned; the
gate did not try it without the step).

**Shipped files** (copied into the build, served from `app://renderer`):
`build/pdf.mjs` (bundled into the raster worker), `build/pdf.worker.mjs` (its
own file, imported by `parseWorker.ts`), `wasm/` (`jbig2.wasm`, `openjpeg.wasm`,
`qcms_bg.wasm` **and** the two `*_nowasm_fallback.js`), `cmaps/`,
`standard_fonts/`, `iccs/` [PR Q1]. Not shipped: `pdf.sandbox.mjs`,
`pdf.renderer.mjs`, `wasm/quickjs-eval.*`, `web/`, `legacy/`,
`image_decoders/` — nothing requested them in any spike run, nor in the
Stage 1a gate, whose build ships exactly this list (`scripts/pdfjs-assets.mjs`,
which also copies pdf.js's `LICENSE`) (UNVERIFIED that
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
`eval` in the page and `new Function` in a worker [ET 3]; the Stage 1a gate
showed `eval` and `new Function` blocked in the page, in the raster worker
and in the nested parse worker, inside the pinned Electron (8.1); the
packaged-build probe of 8.12 repeats it. Annotation appearance streams
(stamps, redlines) are drawn as a viewer would, by pdf.js's default.

**utif2** is a classic script that sets `self.UTIF`; the spike loaded it by
fetching and evaluating its text [PR Q10], which the app's CSP forbids. It is
bundled into the worker as a module import instead (`import * as UTIF from
'utif2'`); the Stage 1a gate did so, without changes to utif2, and decoded
the G4 TIFF fixtures with it inside the pinned Electron (8.1).

### 8.11 Quiet failure modes and how each is detected

None of these throws by itself; each has its own detector. "Q" rows are
failures of decoders and renderers (Q1-Q10 from the raster spike, Q11-Q12
from the design review), "E" rows of encoding and file handling.

| # | Failure (evidence) | Detector | Shown as |
|---|---|---|---|
| Q1 | Shipped pdf.js asset missing or damaged: `wasm/` missing makes G4, JBIG2 and JPX pages render **blank**; missing CMaps drop text; missing standard fonts or ICC profiles fall back **silently** (system font; CMYK off by up to 20/255), all with console warnings only [PR Q1]. | **Start-up self-test** in the worker, in the background after the home screen appears. (a) **Asset check**, deterministic: fetch every file of `pdfjs/assets.json` (8.10) through `app://` and compare size and SHA-256 — this is what covers fonts, CMaps and ICC, whose loss hardly changes dark pixels. (b) **Canary render**: a bundled canary PDF (a G4, a JBIG2 and a JPX image) must put ink in each known box: at least 25 % of the dark-pixel count recorded at build time (presence, not equality, because anti-aliasing and raster backends differ between machines and GPUs); and no warning may be captured (Q11). `importFiles` and every PDF render wait for the result. Runs in the packaged-build test, also in the Windows CI job (section 15) once the raster pipeline is built; it has not run there yet. | PDF import and PDF rendering blocked; banner "Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it." Image files still work. |
| Q2 | Canvas over 268,435,456 px: **transparent**, no error [PR Q5, FX 9.1]. | Every canvas the raster code makes goes through one helper that throws when its area exceeds 4096 x 4096 or a side exceeds 32,767 [PR Q5] (blocks, overview and the level-3 sheet canvas all fit); after every block render the block is read back (`getImageData`) and must be **fully opaque** (min alpha 255). | Block failure: the job stops, the sheet shows "This drawing could not be drawn at full sharpness" and keeps its overview. |
| Q3 | A page image **silently down-sampled** by pdf.js [PR Q5]; the rules are in 8.1. | Operator list, per painted image, the same rules as pdf.js with the pinned limits (8.10): any side above 32,767, or `w * h > 268,435,456`, or a JPX image with `w * h > 2^30 / (4 * components)` (89.5 MP for colour). A unit test runs the rule against pdf.js's own `ImageResizer` decisions on the fixtures, so an upgrade that changes the rules fails it. | Note "This scan is very large; it is shown at reduced sharpness. Measurements are not affected." |
| Q4 | `maxImageSize` **removes** an image silently [PR Q5]. | Never set; unit test on the options object. | — |
| Q5 | A **block** render comes out blank where the overview, rendered separately, has content (a block-only failure: memory, canvas, a decoder failing at one size only). It does **not** catch a decoder failure common to the block and the overview (they share the decoder); Q11 covers that. | **Ink check**: for each block, the overview level's pixels inside the block's footprint are counted darker than 200; if any are, the block must have at least one pixel darker than 200. Halved levels are made from checked blocks. | As Q2. |
| Q6 | Parse worker script missing: `getDocument` **hangs forever** [PR Q1]. | Timeout on every worker request: 60 s for open and per page or block (*chosen*, from the spike's example). On timeout the worker is terminated and recreated. | "not responding" (8.9). |
| Q7 | Blank page in the PDF (0 dark pixels, no error) [PR Q7]. | Overview has no pixel darker than 200. | Note "Blank page?" on the thumbnail. |
| Q8 | Drift between program versions: size [PR Q3, Q11], page box, or a picture moved, flipped or mirrored at the same size (one renderer drew a W px image across W+1 px [FX 9.2]; orientation, 8.1). | Reproducibility check (8.5): size, page box, content against the stored thumbnail. Shifts below about `2^kt / 4` level-0 px are only caught by the registration suite (8.12) on upgrade. | Sheet shown without takeoff, with the reason (engine-enforced, 9.14). |
| Q9 | Source file in `sources\` replaced or damaged after import. | Byte length, then SHA-256, against `Source` (8.5 step 1); open errors, split by code: `ENOENT` is not found, any other error is cannot be read. | "The drawing file for this sheet has changed" (takeoff hidden). Not found: "...is missing from the project folder". Exists but cannot be read: "The drawing file for this sheet could not be read: <OS reason>. ..." and never called missing (section 13). Runs still draw in both of these cases; the split is later in Phase 1. |
| Q10 | Truncated PDF accepted as a blank page (MuPDF does this; pdf.js 6.5.438 raises) [FX 9.5, 12 item 6]. | Import tests assert `InvalidPDFException` / `PasswordException` on the fixtures, so a pdf.js upgrade that starts "repairing" is noticed. | — |
| Q11 | An image **fails to decode** inside pdf.js (a JBIG2, CCITT or JPX strip of a scan, a decoder that failed to initialise, a CMap or font that failed to load): that part is left white, warning only [PR Q1]. A real scanner PDF split into strips would lose one band, and the ink check (Q5) cannot see it because the overview loses the same band. | Warning capture (8.10). Any captured warning matching the decoder-failure list (`raster/worker/warnings.ts`: "failed to initialize", "Unable to decode", "JBIG2", "JPX", "CCITT", "Unable to load", "fetchStandardFontData", "CMap", "ICC" — kept in one file; a test asserts each withholding case of [PR Q1] matches) marks the page or block. Other warnings are only logged. | The block's tiles are still written (the rest of it is valid; rendering again gives the same result), and the sheet gets a **persistent** note, shown as a banner whenever it is open and on its thumbnail: "Part of this drawing could not be decoded and is shown blank. Pipes in that part may be missing from the drawing as shown." with the warning in the details. |
| Q12 | utif2 decodes an unsupported TIFF as a zero-filled or white page, log only (8.1). | Allow-list of compression, photometric and bits per sample, checked before decoding (8.4). | "unsupported" with the code (8.9). |
| E1 | Torn or corrupt tile file in the cache. | Manifest lists finished blocks only after their tiles; `createImageBitmap` failure deletes the tile and re-renders its block. | Briefly the coarser stand-in. |
| E2 | Orientation tag applied by a decoder after all — Chromium does, even with `imageOrientation: 'none'` (8.1). | Tag neutralised in the in-memory copy before decoding (8.4). **Import test** with fixtures to be added: JPEG (APP1 Exif), PNG (`eXIf`) and TIFF (tag 274), each with tag 3 and tag 6, ink in a known corner: each must import at its stored width and height **with the ink in the stored corner**, and record the tag found. | — |

### 8.12 Tests specific to this section

- **On the pinned Electron first** (`docs/PLAN.md` Stage 1a): the Stage 1a
  shell runs the raster and viewer tests inside the pinned Electron
  (Chromium 156). Until that has passed, every result of 8.1 and 9.1 that
  came from Chromium 158 is UNVERIFIED on the shipped version. That run
  repeats a named part of the spike checks (`docs/PLAN.md` 1a lists it). A
  result it does not repeat keeps the mark "Chromium 158 only" until a
  Stage 3 suite has shown the same thing inside the pinned Electron.
  **That run happened on 2026-12-18, on the Linux build machine, and
  passed** (`npm run gate`; outcome in 8.1, 9.1 and section 15).
- Fixture matrix of section 14 through the **app's own** pipeline: marks found
  through tiles at every level, worst error within 1 px, as in [PR Q3]; the
  276 MP fixture `plan-arch-e-400dpi-jpeg.pdf` is the regression test for Q2,
  Q3 and the cap [FX 12 item 4]. The **mark finder** is the test helper that
  locates the centre of each truth mark in an image (the spike's
  `lib/marks.cjs` [PR Q3], moved into the test tools); the registration suite
  of section 14 uses the same helper on screenshots.
- Recorded `widthPx x heightPx` of every fixture page is a stored expectation;
  a pdf.js upgrade that changes one fails the build.
- Packaged build: a canary render with a request log; any 404 or any request
  outside `app://` and `ptk://` fails (catches missing assets, Q1, Q6, rule 4).
- Withholding tests: start the app with `wasm/`, then one CMap, one standard
  font, one ICC profile removed or altered; the self-test must fail loudly
  each time (asset check), and with `wasm/` removed the canary must too.
  (The `wasm/` case is a bare-slice test, 8.8; the others are later in
  Phase 1.)
- **Mismatch path**: add 1 to a sheet's `widthPx` in `project.json`, delete
  its tile set, open it: the takeoff is not drawn, `hitTest` returns `[]`,
  tools get no events, the message of 8.5 shows, and the UI cannot show the
  takeoff. The same with `pdfPage.view` altered, and with the stored thumbnail
  replaced by its 180° turn (`content-mismatch`); and a fixture re-rendered
  unchanged must pass the content check. The same with one byte of the source
  copy in `sources\` changed at the same length and its tile set deleted:
  status `source-changed` (`what: 'sha256'`), takeoff hidden, message shown.
  A sheet whose complete tile set is cached opens without the source being
  hashed. (The two hash cases are later in Phase 1, with the tile cache's
  size limit, 8.8. The rest of this test is a bare-slice test.)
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
- **Pixels not square**: each of these is refused with the 8.9 message: a
  TIFF at 300 x 150 dpi, a PNG whose `pHYs` has unit 0 and ratio 2:1, and a
  JPEG whose JFIF density has units 0 and ratio 2:1. These import: a PNG at
  299.9994 x 300 dpi, and a TIFF with XResolution only (with `pxPerInch =
  null`). The test generates these small images itself.
- **Image size from the header** (later in Phase 1, with image import): PNG,
  JPEG and TIFF files whose headers claim 100,000 x 100,000 pixels are
  refused as *too large* without a decode call (a spy on the decoder).
- **Page placement fixtures with truth** (later in Phase 1: they belong to
  the ground-truth suites of `docs/PLAN.md` Stages 3 and 4 and do not hold
  the bare slice back): a page with `UserUnit` 2 and a page whose CropBox is
  offset inside its MediaBox, each generated with truth marks. Both must
  register within 1 px through the app's tiles. On the UserUnit page the
  scale check shows the true paper scale.
- **The same file twice** (later in Phase 1): importing one PDF twice gives
  two sources and two sheets per page; the results list shows, for the
  second file, the "already in the project" remark of 8.9 and nothing is
  refused; calibrating
  one sheet leaves its twin uncalibrated; undoing the second import removes
  only its sheets.
- **Progress and Stop** (later in Phase 1): a 3-file batch whose second file
  is a multi-page PDF reports `ImportProgress` in order (file start, open
  with `pageCount`, each page). Stop during the second file leaves the first
  file's sheets added as one undo step, adds no sheet from the second, leaves
  no copy of the second file in `sources\`, never copies the third, and the
  results list names the files not added. Choosing ← Projects or closing the
  window during an import shows the question of 8.9, and Stop there behaves
  the same.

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
  /** Import a batch (8.9), one file at a time, in the order given. For each file: make the source id, copy the
   *  file into sources\ (Platform.sources.add, step 1), probe the copy and build its import command. A file is
   *  copied only when its turn comes. onFile gets each file's result as soon as that file ends, so the caller
   *  can dispatch its command then (step 5). Resolves with those same results, in order, when the batch ends.
   *  After Stop (signal) the list holds only the files that ended; the unfinished file and the files not
   *  started have no result. Waits for selfTest() before any PDF work; PDFs get 'program-damaged' if it failed. */
  importFiles(project: ProjectHandle, files: readonly PickedFile[], ids: IdGenerator,
              onProgress: (p: ImportProgress) => void, onFile: (r: FileImportResult) => void,
              signal?: AbortSignal): Promise<FileImportResult[]>;
  /** Raster access for one sheet while it is open. */
  openSheet(project: ProjectHandle, projectId: Id, sheet: Sheet, source: Source): SheetRasterHandle;
}

export interface ImportProgress {
  fileIndex: number;          // 0-based position of the file in this batch
  fileCount: number;
  fileName: string;           // the original name, for display
  page: number;               // 1-based page being processed; 0 while the file is being opened
  pageCount: number | null;   // null until the file is open
}

export type FileImportResult =
  | { outcome: 'imported'; originalName: string; command: ImportSheetsArgs; notes: { sheetId: Id; note: SheetNote }[] }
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
  | { kind: 'source-changed'; what: 'byte-length' | 'sha256'; recordedBytes: number; actualBytes: number }
  | { kind: 'source-missing'; file: string }                        // not found (ENOENT)
  | { kind: 'source-unreadable'; file: string; reason: string }     // exists but cannot be read; never called
                                                                    // missing (section 13); later in Phase 1
  | { kind: 'program-damaged' }
  | { kind: 'failed'; message: string; detail?: string };

/** The statuses on which the engine hides the takeoff by itself (9.14). */
export function hidesTakeoff(status: RasterStatus): boolean;   // size-mismatch, content-mismatch, source-changed
```

Each note of a `FileImportResult` names its sheet by the id that sheet has
in `command`, so the results list can name the sheet and the rail can mark
its thumbnail (8.9).

`ImportSheetsArgs`, `Sheet`, `Source`, `Id` come from `core`; `PyramidInfo`,
`TileCoord` from `core/tiles.ts`; `Bounds`, `Size` from `core/geometry.ts`;
`Platform`, `ProjectHandle`, `PickedFile` from `platform/types.ts`. Worker
messages are private to `raster/` (`raster/worker/protocol.ts`).

`onProgress` is called when a file starts, when it is open, and after each
page. The import controller (`raster/import.ts`, 8.2) is the code behind
`importFiles`. It is handed tokens, never paths, and makes the copy itself,
because the source id is made before the copy and a file that has not started
must not be copied (8.9). What `sources.add` returns (`file`, `kind`,
`byteLength`, `sha256`, section 12) goes into the `Source` of that file's
command; when it refuses a file, that file's result is `'unsupported'` or
`'could-not-copy'`. In
`source-changed`, `what` says which comparison of 8.5 step 1 failed; when it
is `'sha256'` the two byte counts are equal. `ImportProgress` and the
progress line are in the bare slice; `onFile` over several files, Stop and
the `source-changed` status (both comparisons of 8.5 step 1) are later in
Phase 1.

### 8.15 Later phases, and what is left open

- **Printable markup (open decision 9)**: the block renderer is one internal
  function `renderRegion(source, pageIndex, pxPerPoint, rect) → canvas`; a
  print path calls it per page piece at print resolution, with the same
  4096 px canvas limit, and draws geometry over it with `drawGeometry`
  (section 9.7). Nothing in Phase 1 has to change for that.
- **More sheets or bigger sets**: a second raster worker can be added behind
  the same queue once memory is measured on Windows [PR 14].
- **Asking for a PDF password** can be added later if the password is kept out
  of the project file (for example, decrypting the copy once on import).
- **Images above 300 MP** stay refused. Reducing one to fit would need a
  recorded reduction factor and a resampler whose pixels do not depend on
  Chromium; not designed.
- **Applying orientation tags** would be a new recipe and a model value
  `orientationApplied: true`, never a change to existing sheets.
- **Depends on changes outside this section**: the `SheetRaster` fields of
  8.4 and `Source.sha256` (section 4, `core/model.ts`, V3 and V4) and
  `levelSize` in `core/tiles.ts` (8.6), all three with the core pass before
  the slice; `tiles.retain` / `tiles.release` (8.8) and `sources.add` with
  the source id and the hash (8.9) in section 12. The hash check of 8.5
  step 1 uses `sources.hash` (section 12), by which main hashes a stored
  source and returns its size and digest; later in Phase 1.
- **Who names the file type before the copy: main.** The type is decided
  from the first bytes (8.9), and the copy is named `<sourceId>.<ext>` by that
  type. The page holds only a token and cannot read bytes before the copy,
  so `sources.add` takes no extension: main reads the first bytes when it
  copies, refuses anything else as *unsupported*, chooses the extension
  itself and returns the kind (section 12; bare slice). The extension is
  never taken on trust from the file's name.
- **Raster worker in its own process** (leave room). If a large sheet's first
  decode is shown to take the window down on the owner's PC, the raster
  worker moves to its own process (an Electron utility process) behind the
  same `src/raster/api.ts`; nothing outside `src/raster` changes.
- **Turning hardware acceleration off** (leave room). If the owner's PC shows
  a blank or corrupted window, or the log shows repeated GPU crashes, a way
  to turn hardware acceleration off that needs no file editing (for example
  a second Start-menu shortcut "Pipe Takeoff (safe graphics)") is added.
  Neither this nor the item above is built before there is evidence.

---

## 9. Canvas engine

Final for Phase 1. Evidence as in section 8 (**[CV Bn]** mainly). The
viewer spike ran in headless Chromium 158 on Linux with a **software** canvas
(`2d_canvas: unavailable_software`, SwiftShader) [CV 1]; its frame times are
pessimistic and are read for relative cost and for what scales badly.

### 9.1 What is verified and what is not

The marks **[gate]** and **Chromium 158 only** are those of 8.1: the Stage 1a
gate ran on 2026-12-18 inside the pinned Electron 45.8.1 (Chromium
156.0.8078.157), on the Linux build machine, with a software canvas, and all
of its checks passed.

**VERIFIED inside the pinned Electron** (the gate: the viewer spike's own
code, copied to `tests/gate/page/viewer/`, in the shell's window; the ARCH E
G4 sheet, 14,400 x 10,800, drawn from tiles that **pdf.js rendered in the
gate's worker**, where the spike used PyMuPDF-made tiles; 5,000 seeded
polylines where a check draws geometry):

- **[gate] [CV B4]** Backing store from `devicePixelContentBoxSize` + snapped
  tile edges, at a real `--force-device-scale-factor`: 100 % of screen pixels
  identical to level 0 at scale factors 1, 1.25 and 2; **99.8579 %** at 1.5
  (0.1421 % grey pixels, no offset). The spike's analysis reported the 1.5
  value to four decimals, 0.9986, and the gate's test compares at that
  rounding; the unrounded value is the one written here. The two controls
  behave as in the spike: without snapping 98.68-98.69 % at every scale
  factor, and a backing store sized by rounding at 1.5 comes out one device
  pixel off (99.5001 %).
- **[gate] [CV B7]** Transform precision, 800,000 cases, zoom 2 %-1,600 %,
  all rotations, computed inside the pinned Chromium with `core/view.ts`
  itself and with the viewer's formulas (same result): screen → sheet →
  screen worst 3.971e-11 CSS px, sheet → screen → sheet 6.007e-11, zoom
  about the cursor 6.587e-11, 100,000 zoom and pan steps and back 2.414e-10.
  Tiles and geometry stay registered under rotation: in 9 of 9 cases (90°,
  180°, 270° at 37.5 %, 100 % and 400 %) the best alignment is no shift, and
  0 % to 0.796 % of pixels differ by more than 40 levels (the spike: 0 to
  0.8 %).
- **[gate] [CV B6]** The input facts, with pointer input sent through the
  DevTools protocol: a non-passive wheel listener zooms the sheet and the
  page does not scroll (a passive one lets it scroll 200 px); Ctrl+wheel
  reaches the listener and the page zoom stays 1; a touchpad pinch arrives as
  31 Ctrl+wheel events and zooms the sheet; `preventDefault()` on
  `pointerdown` suppresses the compatibility `mousedown`; a middle drag pans
  exactly (error 1.3e-13 CSS px); with pointer capture a drag that leaves the
  canvas keeps its moves and its `pointerup`, and without capture loses
  them; Space+drag pans (100 px for 100 px) through 2 key repeats; a window
  blur ends the Space pan; under load 61 coalesced samples arrive in one
  `pointermove`. **One difference from the spike:** with a *passive* wheel
  listener a pinch did not zoom the page (`visualViewport.scale` stayed 1;
  headless Chromium 158 zoomed to 2.0). The shell does not call
  `setVisualZoomLevelLimits` yet (9.11); why Electron behaved so was not
  looked into. The engine's listener is non-passive either way.
- **[gate]** The two input facts of 9.11, written anew as
  `tests/gate/input-facts.spec.ts`: a press sent at (100.37, 200.61) gives
  `pointerdown.clientX/Y` = 100.37000274658203, 200.61000061035156 and
  `mousedown`, `click` and `offsetX` = 100, 200; on a double-click the
  presses give `pointerdown.detail` 0 and 0, `mousedown.detail` 1 and 2.

**VERIFIED on Chromium 158 only** (the viewer spike: Linux, headless
Chromium 158, no GPU, 1600 x 900 CSS viewport, the same sheet with
PyMuPDF-made tiles, 5,000 seeded polylines = 19,853 segments; not repeated
by the gate):

- Layered canvases + 1 device px strokes when zoomed out + CSS-transforming the
  geometry raster while moving: pan, wheel zoom and rubber band at fit ran at
  median 16.7 / p95 16.8 / worst 16.8 ms; the same with real CDP mouse input
  [CV B1].
- `ImageBitmap` + `close()` keeps memory at budget (renderer 270 → 337 MB at a
  64 MB budget); `<img>` ignored the budget (→ 785 MB at any budget) [CV B2].
- Panning into unloaded tiles: no long task, no blank tile (after the fix in
  [CV 10] item 1) [CV B2].
- Every result cited elsewhere as [CV B3] or [CV B5].

**UNVERIFIED**:
- **Nothing on Windows or on a GPU.** Windows middle-click
  autoscroll, Windows precision-touchpad deltas, high-resolution wheel deltas,
  real 125 %/150 % display scaling, and Electron's zoom lock are untested
  [CV B6, B4]. The gate's scale factors were forced with a switch on a
  virtual display, and its input was synthetic.
- **Chromium 158 only.** [CV B1, B2, B3, B5] have not run on the pinned
  Chromium 156; each is UNVERIFIED on the shipped version until a Stage 3
  suite shows the same thing inside the pinned Electron (8.1, 8.12). No
  frame time has been measured in Electron.
- **`src/engine` has never drawn pdf.js tiles**: it does not exist yet. The
  gate drew pdf.js tiles with the spike's viewer (above); the app's own
  pipeline and engine have never run together (section 8.1).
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
  **Provisional**: the threshold (named constant `HAIRLINE_BELOW_ZOOM = 0.25`
  in `engine/`, marked provisional) and the 1-device-px hairline were chosen
  from software rendering on a machine with no graphics card. At fit zoom a
  large sheet is always in hairline mode, which is the view the estimator
  uses to see what is done. Both are re-decided from frame times measured on
  a Windows PC with a graphics card (the CI runner has none, so in practice
  the owner's PC). If style-mode strokes with a floor of 2 device px stay
  within the 9.12 gate at fit zoom, that becomes the default and hairline
  becomes the fallback when frame times exceed the gate. Tests assert the
  frame budget and that every run is drawn, never the threshold value.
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
- **Positions are unrounded** (bare slice). Every position a tool gets comes
  from a `PointerEvent`: `clientX/Y` minus the host's
  `getBoundingClientRect()`, with no rounding. No position is ever taken from
  a mouse, `click` or `dblclick` event or from `MouseEvent.offsetX`, which
  Chromium gives in whole pixels (VERIFIED in the design review, headless
  Chromium 158, Linux, synthetic input: `pointerdown` `clientX` 100.37, the
  same press's `mousedown` 100; and again by the Stage 1a gate inside the
  pinned Electron, Linux, 9.1). At a zoom of 0.125 one CSS pixel is 8 sheet
  pixels, so rounding could move a click by up to 4 sheet pixels.
- **Primary-button presses** (mouse; bare slice): the tool's pointer-down is
  delivered from the compatibility `mousedown`, for its `detail` (the click
  count), with the position of the `pointerdown` just before it, for its
  unrounded coordinates. No `pointerdown` is ever `preventDefault()`ed, for
  any button, because that suppresses the compatibility mouse events (see the
  middle-drag bullet). `mousedown` may be.
- **Keyboard** (bare slice): the exception to "all listeners are on the
  canvas host". One handler on the window decides where a key acts
  (section 10, "Where keys act") before any key reaches the engine or the
  active tool's `onKeyDown`; tools never listen to the keyboard themselves.
  The Space rule above follows the same focus test.
- `contextmenu` is prevented on the canvas; the browser's own page zoom is
  locked in Electron with `webContents.setVisualZoomLevelLimits(1, 1)`, and
  there is no application menu, so no zoom, reload or close accelerators
  exist (section 15, "How the app is assembled"; UNVERIFIED API behaviour
  [CV B6]).

```ts
export interface ToolPointerEvent {
  /** CSS px from the canvas host's top-left: PointerEvent.clientX/Y minus the host's getBoundingClientRect(),
   *  unrounded. Never taken from mouse, click or dblclick events or MouseEvent.offsetX, which Chromium gives
   *  in whole pixels. */
  screen: Point;
  /** Sheet px (unrotated level 0): screenToSheet of that unrounded `screen`, exact. */
  sheet: Point;
  button: number;                     // as PointerEvent.button
  buttons: number;
  modifiers: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean };
  /** The click count Chromium gives this press: MouseEvent.detail of its compatibility mousedown.
   *  Not PointerEvent.detail, which is always 0. */
  clickCount: number;
  pointerType: string;
  timeStamp: number;
}
```

Why `clickCount` is read from `mousedown`: VERIFIED in the design review
(headless Chromium 158, Linux) and again by the Stage 1a gate inside the
pinned Electron (Linux, 9.1): on the second press of a double-click,
`pointerdown.detail` is 0 and `mousedown.detail` is 2. The double-click
distance and time are therefore Windows' own settings, through Chromium's
click count; how that behaves on Windows is UNVERIFIED until the end-to-end
suite runs on the Windows job. `clickCount` is how a Phase 1 tool learns of a
double-click: a press with `clickCount` 2 or more reaches `onPointerDown`
like any other press (section 10, Draw run step 4), and no position is ever
read from a `dblclick` event.

### 9.12 Budgets and the performance gate

| Item | Value | Source |
|---|---|---|
| Decoded tiles in memory | max(256 MB, 2 × wanted set), LRU, `close()` on evict (9.6) | [CV 11, B2]; arithmetic in 9.6 |
| Tile reads in flight | 6 | [CV 11; ET 5] |
| Geometry real redraw while moving | at most every 150 ms, and on settle | [CV B1] |
| Hairline below | `HAIRLINE_BELOW_ZOOM` = 0.25 (provisional; re-decided on a PC with a graphics card, 9.7) | [CV B1, 11] |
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
| `pointerdown.preventDefault()` on middle button swallows `mousedown` [CV B6] | Never called on a `pointerdown`, for any button (9.11); e2e test counts `mousedown`. |
| Click count read from `PointerEvent.detail` is always 0, so a double-click adds a stub segment (VERIFIED in the design review, Chromium 158 headless, Linux, and by the Stage 1a gate inside the pinned Electron, Linux) | `clickCount` from the press's `mousedown.detail` (9.11); e2e double-click tests (section 14 item 4). Bare slice. |
| Position read from a mouse event is in whole CSS pixels, so every click is rounded (VERIFIED in the design review, Chromium 158 headless, Linux, and by the Stage 1a gate inside the pinned Electron, Linux) | Positions only from `PointerEvent.clientX/Y`, unrounded (9.11); e2e test: a click at a fractional CSS position stores a vertex equal to `screenToSheet` of the unrounded position. Bare slice. |
| Pan stuck on after release outside [CV B6] | Pointer capture; e2e drag released over the toolbar. |
| Cancel loop cancels the never-blank fallback [CV 10] | Pinned tiles never cancelled; test hook counts tile positions drawn with no image of any level: must stay 0. |
| `<img>` tiles ignore the memory budget [CV B2] | `ImageBitmap` only. |
| Off-by-one backing store at 150 % [CV B4] | `devicePixelContentBoxSize`; tests with a real scale factor. |
| Un-snapped edges blur [CV B4] | Corner rounding; registration suite. |
| Level drawn below scale 0.5 drops lines [CV B5] | `chooseLevel`. |
| Takeoff drawn over a picture of another size or content (8.5) | The engine hides it on its own from the raster status (9.14); the UI cannot override. Mismatch-path test in 8.12. |
| Decoded tiles thrash at 4K (wanted set near the budget) | Budget from the wanted set (9.6); 4K performance case (9.12). |
| Canvas too large draws nothing [FX 9.1] | Screen canvases are viewport-sized; their sizing code throws above 268,435,456 px or 32,767 px a side [PR Q5] instead of drawing nothing. |
| Canvas context lost (sleep and resume, graphics driver reset) leaves the sheet blank | `contextlost` / `contextrestored` listeners on every screen canvas; on restore all layers are marked dirty and redrawn; an engine test dispatches both events and checks that a full redraw follows. Later in Phase 1. UNVERIFIED on real hardware: the test uses synthetic events. |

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

`ToolPointerEvent` carries the position in both screen and sheet coordinates
and the modifier keys (the interface in 9.11 is authoritative). Navigation is
not a tool concern: wheel zoom, middle-button drag and Space+drag pan work
**during any tool**, including between the two clicks of a calibration and in
the middle of a run. No Phase 1 tool implements `onDoubleClick`: a tool
learns of a double-click from `clickCount` in `onPointerDown` (9.11). The
hook stays for later tools and, if one uses it, it is given the second
press's `ToolPointerEvent`, so no position comes from a `dblclick` event.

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

**Where keys act** (bare slice). Drawing shortcuts (the tool letters, `F`,
`R`, `+`/`−`, `Delete`, `Backspace`, `Enter`, `Ctrl+Z`, `Ctrl+Y`,
`Ctrl+Shift+Z`, `Ctrl+0`, `Ctrl+1`) act only when no text box has the
keyboard focus and no dialog is open. In a text box, `Ctrl+Z` is the box's
own undo, and `Delete`/`Backspace` edit the text. In a dialog, `Enter` and
`Esc` belong to the dialog. `Ctrl+S` works everywhere. One keyboard handler
on the window applies this rule; tools never listen to the keyboard
themselves (they get keys through `onKeyDown`, after the rule). The letter
keys are a shortcut to the tool buttons, which remain the main way to switch
tools; each button's tooltip names its key. Whether the letter keys stay at
all waits on the owner; until they answer, the design keeps them.

**Draw run** (spec, "Drawing a run"):
1. First click sets the start point (nothing is stored yet).
2. A dashed preview follows the cursor from the last point, with live length
   (feet-and-inches) and angle next to it. The angle shown is the turn off
   the previous segment (`turnDeg`, shown without its sign, 0° to 180°; 0° is
   straight on), which is what the spec's Phase 2 snapping is measured from.
   For the first segment of a run there is no previous segment: the angle is
   the one the segment makes with the horizontal of the sheet as displayed
   (0° to 90°), so the sheet's view rotation is applied before it is worked
   out. The Measure and Calibrate readouts show the angle of their line from
   the horizontal in the same way. Shown to the nearest degree. It is a
   readout only and is never stored.
3. Each further click commits a segment: the first commit is `createRun`, later
   ones are `appendVertex`. The segment turns solid and its footage counts at
   once.
4. Double-click, `Enter` or `Esc` ends the run. The second press of a
   double-click never adds a point. A press whose `clickCount` is 2 or more
   ends the run in progress, or drops a start point that has no segment yet,
   and does nothing else. As a second guard, a single click closer than 2
   screen pixels to the last vertex is ignored. The double-click distance and
   time are Windows' own settings, through Chromium's click count (9.11).
   (Bare slice.)
5. `Ctrl+Z` while drawing undoes the last committed segment and the preview
   re-anchors to the vertex before it. `Backspace` does the same.
6. Angle snapping is Phase 2 and is not present.

**Calibrate** (spec, "Sheets and scale calibration"):
1. Click A, then B (pan/zoom freely in between; a rubber line shows the span).
   The view zoom at each click is kept with the point (`aZoom`, `bZoom`,
   section 4; bare slice). Calibration clicks are accepted while the sheet is
   still sharpening.
2. A dialog asks for the real distance, shows the live parse, and — when the
   sheet already has runs — shows what will change: run count, total before,
   total after, percent difference. The buttons are Set scale / Cancel.
   (Bare slice, the change shown for a sheet with runs included.)
3. On Set scale: `setCalibration` (undoable); a notice shows the resulting
   paper scale check and asks for a second dimension running the other way
   (wording in ui-notes; the sentence is fixed text, not worked out from the
   direction of the line, section 5); the Measure tool is selected so that
   second dimension can be checked straight away. (The paper scale check,
   its page-size wording and the switch to Measure are later in Phase 1. The
   bare slice has no Measure tool: its notice, and the tool selected after
   Set scale, are as `docs/PLAN.md` 1b says, the default assumed.)
4. The dialog shows a precision note from `calibrationPrecision`
   (`core/scale.ts`), worked out from the two points and the zoom at each
   click. `'zoomed-out'` (the estimated click error is above
   `CALIBRATION_ERROR_WARN_PCT` = 0.25 %, provisional): "Zoom in closer on
   each end: at this zoom a one-pixel slip at each end can change every
   length by about 0.9 %." (the estimate filled in, one decimal).
   `'short-baseline'` (the two points are closer than `SHORT_BASELINE_PX` =
   200 sheet pixels): the short-baseline note, which says that a short
   baseline magnifies click error and recommends a longer dimension. Neither
   blocks. (Bare slice.)

What the scale was made from stays visible without new drawing: the scale
readout's tooltip shows what was typed and when (later in Phase 1). Drawing
the stored calibration line on the sheet while the Calibrate tool is active
is not built; it waits until the owner asks for it. The user interface uses
one vocabulary (section 5): the action is "Calibrate", the state is "Scale"
or "No scale".

**Measure**: click A, click B → a line with its length; the next click starts a
new measurement; `Esc` clears. On a sheet with no scale it reports pixels and
says: "No scale on this sheet: calibrate it to measure in feet".

---

## 11. User interface

Two screens.

**Home** (spec, "Home screen"): every project as a large button (name, job
number, last opened, thumbnail of the first sheet), most recently opened
first; New Project; click a card to open it; right-click → Open, Show in
folder; a line showing where projects are stored with an "Open folder"
button. Never blank: with no projects it explains what to do first.

- **Last opened** comes from `settings.json` (section 7); when a project has
  no entry there, the project file's `savedAt` is shown instead.
- **A project that cannot be opened is still listed**, greyed, with one plain
  sentence saying why (saved by a newer version, or the project file cannot
  be read) and Show in folder, so it never looks deleted. Home shows two
  states only, "opens" and "cannot open: <reason>", worked out from
  `project.json` alone (section 7, Home listing). A greyed card can still be
  clicked (and its menu still has Open): that runs the Opening rule of
  section 7, which is the only way the previous save is reached, so a project
  whose previous save is good opens. A project that opens from its previous
  save says so in a notice when it is opened, not on its card.
- **New, Open and Save.** Save is automatic (section 6) and `Ctrl+S` saves at
  once. That, plus New Project and clicking a card to open it, is the spec's
  New / Open / Save.
- **Nothing on the Phase 1 Home moves, renames or deletes a project folder.**
  There is no Delete, Archive, Duplicate or Rename on Home in Phase 1. A
  project is renamed inside the project, in the workspace top bar (below).
  Search and sort, Rename from Home, Archive (in place of Delete), Delete of
  archived projects, Duplicate (which the design reads as the spec's Save As;
  what Save As is for waits on the owner, 16.10) and Open from another
  folder are Phase 2, where the spec puts project management; their rules
  are in section 16.
- **A label for a projects folder inside OneDrive** waits on the owner (where
  their files are kept); until they answer, the design assumes no label.
- **What is built when.** The bare slice has the list, New Project and click
  to open. The right-click menu, the greyed cards and the projects-folder
  line are later in Phase 1. In the bare slice there is no `settings.json`
  yet, so the list is ordered by the project file's `savedAt`, newest first;
  the order by last opened comes with `lastOpened`, later in Phase 1.
- **Thumbnails are shown turned by the sheet's `rotation`**, on Home and in
  the sheet rail: a CSS quarter-turn of the stored image. The file in
  `thumbs\` is never rewritten (8.6). Home gets the first sheet's rotation
  in `ProjectSummary` (section 12). (Later in Phase 1, with rotate.)

**Workspace** — the spec's four regions ("Window layout") and a status bar:

| Region | Phase 1 contents |
|---|---|
| Left rail | Sheet thumbnails and names; current sheet highlighted; add sheets (files, several at once, or dropped on the window); import progress with Stop (8.9); rename; rotate; delete with a confirm stating how many runs go with it. Each sheet shows a "No scale" marker until it is calibrated. Drag to reorder, multi-select and adding a whole folder come after Phase 1 (section 16). |
| Top toolbar | Back to Home ("← Projects"); the project name, edited in place (click to rename; it is the `updateProjectInfo` command, so undoable and saved like any change, section 6; later in Phase 1, the bare slice only shows the name); tools (Select, Pan, Calibrate, Draw, Measure); rotate; fit; undo / redo (tooltip "Undo Draw run"; when the entry changed another sheet, "Undo Draw run (P-102)"; from `undoTarget` / `redoTarget`, section 6; later in Phase 1); scale readout for the current sheet ("Scale" or "No scale", section 10; the scale name comes with the paper-scale check, later in Phase 1, section 5); save state. Material, size, system controls arrive in Phase 2. |
| Centre canvas | The sheet with takeoff drawn over it. Drag-and-drop of files imports them (later in Phase 1; a drop is checked in main, section 12). |
| Right panel | "Lengths": every run on the current sheet with its length, the sheet total, and a toggle to project total. Clicking a row highlights the run until another row is clicked, the same row is clicked again or the sheet changes; hovering a row highlights its run only while the pointer is on it (ui-notes; how long a click's highlight stays is the default assumed). (This list stays: it becomes the spec's per-sheet item list and keeps its test ids. The Phase 2 running tally is a second view in the same panel.) |
| Status bar | Cursor position in feet and inches from the sheet origin once calibrated, zoom %, a one-line hint for the active tool, raster progress ("Sharpening 43 %") and import progress ("Adding <file name>: page N of M", 8.9). |

Not in Phase 1, with no change to stored data: the Project info dialog
(taken off by, notes), the hover preview of a sheet, and the items the rows
above name as later. The full list is in `ui-notes.md`, "Not in Phase 1".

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
    reveal(h?: ProjectHandle): Promise<void>;          // Show in folder; with no handle, the library folder
    location(): Promise<string>;                       // for display only; the page never sends it back
  };
  project: {
    load(h: ProjectHandle): Promise<LoadResult>;
    save(h: ProjectHandle, file: ProjectFile): Promise<SaveResult>;
  };
  sources: {
    pick(kind: 'files' | 'folder'): Promise<PickedFile[]>;  // main's own dialog; Phase 1 uses 'files' only
    fromDrop(files: File[]): Promise<{ accepted: PickedFile[]; refused: { name: string; reason: string }[] }>;
    add(h: ProjectHandle, picked: PickedFile, sourceId: Id): Promise<AddSourceResult>;   // main names the type from the
                                                            // first bytes; writes sources\<sourceId>.<ext> durably before returning
    discard(h: ProjectHandle, file: string): Promise<void>; // deletes a copy that add made in this run of the program and
                                                            // that no save has named since (8.9); any other file is refused
    reader(h: ProjectHandle, file: string): SourceReader;   // URL and/or ranged reads
    hash(h: ProjectHandle, file: string): Promise<{ byteLength: number; sha256: string }>;   // later in Phase 1 (8.5 step 1)
  };
  tiles: {
    index(key: TileSetKey): Promise<TileIndex>;        // which tiles exist
    read(key: TileKey): Promise<Blob | null>;
    write(key: TileKey, bytes: ArrayBuffer): Promise<void>;
    clear(key: TileSetKey): Promise<void>;
    retain(key: TileSetKey): Promise<void>;            // this set is in use: never evicted while retained (8.8)
    release(key: TileSetKey): Promise<void>;
  };
  thumbs: {
    read(h: ProjectHandle, sheetId: Id): Promise<Blob | null>;
    write(h: ProjectHandle, sheetId: Id, bytes: ArrayBuffer): Promise<void>;
  };
  shell: {
    onCloseRequested(cb: () => Promise<'close' | 'stay'>): void;   // the callback flushes the save and may ask
                                                       // (section 6, 8.9); main closes only on 'close'
    startupNotice(): Promise<{ kind: 'window-reopened' } | null>;   // set by main when it reloaded the window after a
                                                       // crash (section 13); read once by Home; bare slice
    log(level: string, msg: string): void;
  };
}

/** Opaque. Issued only by main: library.list and create (duplicate in Phase 2; later, main's own
 *  "Open project folder…" dialog). Valid for this run of the program. Main maps it to a folder it
 *  found or chose itself. */
type ProjectHandle = string & { readonly __brand: 'ProjectHandle' };

/** Opaque token for one file main has accepted: from main's Add files dialog (Add folder later),
 *  or a checked drop. */
interface PickedFile { token: string; name: string; byteLength: number }

/** What sources.add returns. `file` is `<sourceId>.<ext>`; `kind` is what main read in the first bytes (8.9). */
type AddSourceResult =
  | { ok: true; file: string; kind: 'pdf' | 'image' | 'tiff'; byteLength: number; sha256: string }
  | { ok: false; reason: 'unsupported' | 'could-not-copy'; detail: string };   // nothing is left in sources\

type ProjectStatus = 'opens' | 'cannot-open';          // the two Home states (section 7, Home listing)
interface ProjectSummary {
  handle: ProjectHandle; folderName: string; status: ProjectStatus;
  name?: string; jobNumber?: string; sheetCount?: number; firstSheetId?: Id; savedAt?: string;   // when it opens
  firstSheetRotation?: 0 | 90 | 180 | 270;   // so Home can show the thumbnail turned (section 11); later in Phase 1
  lastOpenedAt?: string;   // from settings.json
  problem?: string;        // cannot-open: the reason, in plain words
  writtenBy?: string;      // cannot-open because of a newer version: the appVersion stored in the file
}

type LoadResult =
  | { ok: true; file: ProjectFile; openedFrom: 'project' | 'previous-save'; setAsideAs?: string; problem?: string;
      migratedFrom?: number }
  | { ok: false; status: 'newer-version' | 'unreadable' | 'in-use'; problem: string; writtenBy?: string };

type SaveResult =
  | { ok: true }
  | { ok: false; kind: 'retrying' | 'failed' | 'conflict'; cause: string; rescuePath?: string; conflictPath?: string };
```

`TileSetKey`, `TileKey` and `TileIndex` are defined in 8.8; `SourceReader`
belongs to `platform/types.ts`.

**What the types carry, and when.**

- `ProjectSummary.status` is worked out from `project.json` alone. Whether a
  project will open from its previous save is found only when it is opened,
  and `LoadResult` says so then (`openedFrom`, `setAsideAs`, `problem`).
  `problem` is set with `'previous-save'`: why `project.json` was refused,
  for the notice of section 7 (Opening step 4); the time in that notice is
  the opened file's `savedAt`. In the bare slice `load` is the strict form
  of section 7: it returns `ok: true` with `openedFrom: 'project'`, or
  `ok: false`; `'previous-save'`, `setAsideAs` and `problem` come later in
  Phase 1. `migratedFrom` is carried from the first build, so the caller can
  act on it when the first real migration exists (Phase 2, or sooner if a
  stored field changes after the bare-slice hand-over, section 4).
- `SaveResult`: `'retrying'` is a sharing violation still being retried;
  `'failed'` is a problem that will not fix itself; `'conflict'` is the
  overwrite guard of section 7 (Someone else changed the file). `rescuePath`
  and `conflictPath` are for display. The bare slice returns `ok` or
  `'failed'` with its cause; retrying, the rescue copy and the conflict file
  are later in Phase 1 (section 6, Saving).
- `sources.add` copies the picked file under a temp name, hashes it while
  copying, flushes it and renames it to `sources\<sourceId>.<ext>` before it
  returns (8.9 step 1; bare slice). It takes no extension from the page:
  main reads the first bytes of the picked file, refuses anything that is
  not a supported type as `'unsupported'` before copying, names the copy
  itself and returns the `kind`. The page takes `Source.kind` and
  `Source.file` from the result. The extension is never taken on trust from
  the file's name (8.9, 8.15). The browser backend does the same with the
  bytes it holds.
- There is no `sweepUnreferenced`: Phase 1 never deletes a source file
  automatically (section 6). There is no `rename`, `duplicate` or `remove`
  in `library`: a project is renamed by the `updateProjectInfo` command and
  its folder keeps its name (section 7, Folder names); Duplicate, Archive and
  Delete of archived projects are Phase 2 (section 16).
- `tiles.retain` / `tiles.release` come with the tile cache's size limit,
  later in Phase 1 (8.8, "What is built when"). The other `tiles` and
  `thumbs` calls are in the bare slice.
- `sources.discard` is how the copy of a file that failed after it was
  copied, or of the unfinished file after Stop, is deleted (8.9 step 1 and
  "Progress, Stop and leaving"). Main keeps a list of the copies `add` made
  in this run of the program. A file leaves the list as soon as main
  receives a `project.save` for that project whose `doc.sources` names it,
  whether or not that save then succeeds. `discard` deletes only a file
  still on the list and refuses any other, so it can never delete a source
  that a saved project file refers to (section 6). With the copy, in the
  bare slice.
- `thumbs.write` and `sources.add` never replace a file (bare slice). The
  stored thumbnail is the reference of the content check (8.5, 8.6), so
  `thumbs.write` rejects when `thumbs\<sheetId>.png` exists, and
  `sources.add` answers `'could-not-copy'` when a file
  `sources\<sourceId>.*` exists; both are logged.
- `shell.onCloseRequested`: in the bare slice the callback flushes the save
  and always answers `'close'`. `'stay'` comes later in Phase 1, with the
  question on close (section 6, [Stay]) and the question during an import
  (8.9, Cancel keeps importing).
- `sources.hash` comes later in Phase 1, with the hash check of 8.5 step 1:
  main hashes the stored source by streaming it and returns its size and
  digest.
- `shell.startupNotice` (bare slice) is how the reloaded page learns that
  main reopened the window after a crash, so that Home can show the notice
  of section 13. Main clears it once it has been read.
- Later in Phase 1, with the features that need them, and with their exact
  shapes settled when coded: `library.list` reports an unreachable library
  root (path and reason) instead of a list (section 7, Library root);
  `LoadResult` gains the failure status `'cannot-save'` (section 7, Write
  probe) and, on success, `skipSheetId?: Id` (the crash-loop guard of
  section 13); `shell.sheetOpening(h, sheetId | null)` tells main which
  sheet is being opened, for the same guard.
- Phase 4 adds one call that writes an export through main's own Save dialog
  and one that opens the file main chose (16.5). Neither takes a path from
  the page.

**Rules for the Electron backend** (the page is treated as possibly taken
over by a hostile PDF):

1. No call takes a file-system path from the page. Projects are named by
   `ProjectHandle`, files to import by `PickedFile`, files inside a project
   by the bare names the project file records (resolved through the path
   guard), and tiles by `TileKey`.
2. Main resolves every handle and token from its own table. An unknown,
   forged or stale handle or token is refused and logged, and nothing is read
   or written.
3. Drops: the preload turns each dropped `File` into a path with
   `webUtils.getPathForFile`. Main accepts the path only if it is a
   drive-letter path (`X:\...`) to a regular file, not a folder, link or
   junction, and then issues a `PickedFile`. Paths starting with `\\`
   (network shares, `\\?\`, `\\.\`) are refused before the file system is
   touched, with the reason "This file is on a network location. Use Add
   files… to add it." A dropped folder is refused with the reason "Select
   the files inside the folder and add those." (8.9).
4. `reveal` uses `shell.showItemInFolder`, only on a folder main resolved
   from a handle (with no handle: the library folder). Phase 1 has no call
   that moves or deletes a project folder; when Phase 2 adds one it uses
   `shell.trashItem` under the same rule. `shell.openPath` and
   `shell.openExternal` are never called with anything that came from the
   page. A lint rule bans them in `src/main` except where main built the
   path itself.
5. `tiles.write` and `thumbs.write` check the key: ids in the core id form,
   a `recipeId` of 16 hex digits, and a tile name accepted by the core's
   `parseTileKey` with `.webp` or `.jpg`, or `manifest.json`. They also check
   a byte cap: `MAX_TILE_BYTES` = 4 MB and `MAX_THUMB_BYTES` = 2 MB (named
   constants, provisional).
6. The preload exposes one named function per call above, never a generic
   `invoke` or `send`.
7. Accepted risk: a forged drop can still make main copy a local-drive file
   into a project. It cannot leave the PC (rule 4 of the project: no
   network, section 15).
8. Every part of a call from the page that becomes part of a path is checked
   before the file system is touched, for reads as well as writes (bare
   slice). `sourceId` in `sources.add`, `sheetId` in `thumbs`, and
   `projectId` and `sheetId` in a tile key must be in the core id form
   (`isValidId`). `recipeId` must be 16 hex digits, and a tile name must pass
   the key check of rule 5. Every `file` argument (`reader`, `discard`,
   `hash`) must be a bare `<id>.<ext>` name: `<id>` in the core id form and
   `<ext>` one of `pdf`, `png`, `jpg`, `tif`, the form rule V3 accepts
   (section 4). Anything else is refused and logged; `sources.add` answers
   with the reason `'could-not-copy'`. The path guard alone does not
   do this: it keeps a write inside the library or cache root, not inside
   one project, so an id such as `..\..\Other job\sources\x` would otherwise
   reach another project's folder.

The types and rules 1, 2, 6 and 8 are in the bare slice, because the slice
already picks and loads a sheet and writes its tiles and thumbnail. Rule 3
(drops), rule 4 (`reveal`) and the byte caps of rule 5 are later in Phase 1,
with the features that use them; rule 5's key check is applied from the bare
slice, through rule 8. In the slice every write by main also goes through
the path guard (section 7, Writes stay inside their root). `settings.json`
keys its `lastOpened` map by folder path, but only inside main (section 7).

The Electron backend is the product. The browser backend exists for automated
tests and previews; it stores in memory (optionally IndexedDB) and makes no
promise of permanence. It uses the same handle and token types: its handles
and tokens are keys into its own memory.

---

## 13. Errors and guardrails

- Uncalibrated sheet: Draw tool disabled, with the reason in a tooltip and in
  the status bar; enforced again in the command layer.
- Recalibration with existing runs: the change is shown before it is applied.
- Typed distances are echoed back parsed before they are accepted.
- Imprecise calibrations (clicked zoomed out, or on a short baseline) are
  warned about; the warning does not block (section 10, Calibrate step 4;
  bare slice).
- Imports report per file, in plain words: imported, password-protected,
  damaged, unsupported and the other outcomes in the table of 8.9.
- Source file not found (`ENOENT`) on open: the sheet shows a clear
  placeholder naming the file; geometry and calibration are kept. A source
  file that exists but cannot be read is **not** called missing: "The drawing
  file for this sheet could not be read: <OS reason>. If your projects are in
  OneDrive, check that OneDrive is running and this computer is online, then
  reopen the project." The placeholder is otherwise the same. (Later in
  Phase 1.)
- Save failures are loud and persistent, name their cause, and always leave a
  rescue copy (section 6). (The banner with its cause is in the bare slice;
  the rescue copy is later in Phase 1.)
- Unexpected errors are logged to the log file with a stack and shown with a
  "Copy details" button. Nothing fails silently.
- **The window's page crashes or runs out of memory** (`render-process-gone`;
  bare slice): main logs the reason and exit code, then reloads the window to
  the home screen with the notice "Pipe Takeoff had a problem and reopened
  its window. Everything up to the last save is kept."
- **The window's page stops responding** (`unresponsive`; later in Phase 1):
  main logs it and asks "Wait" or "Reopen window". Reopen does the same
  reload, with the same notice. A test starts a busy loop in the page under
  the test switch.
- **Crash-loop guard** (later in Phase 1, with the item above): main writes
  `<AppData>\Pipe Takeoff\session.json` `{ project, sheet, at }` when a sheet
  starts to open and deletes it when the program closes cleanly. If it is
  still there at start-up or after a crash, the next open of that project
  shows the sheet list without opening that sheet, with the notice "Pipe
  Takeoff closed while showing <sheet name>. Click it to try again." This is
  the only exception to "opens on the sheet it was left on". The file is
  read and written only by main, which holds the folder path; the page never
  sees it (section 12).
- **A second launch** when no window exists creates one; otherwise it focuses
  the existing one (bare slice).
- **A pending save is flushed** on `before-quit` and on Windows
  `query-session-end` and `session-end` (log off, restart, shut down), within
  the limit of section 6. The bare slice already flushes the save before it
  closes (section 6); the two session-end events are later in Phase 1.
  UNVERIFIED: these events have not been observed on Windows; item 8 of the
  Windows checklist (section 15) covers logging off with an edit pending.
- **GPU process crashes** (`child-process-gone`, type GPU) are logged with
  their reason (later in Phase 1). There is no automatic fallback (8.15).
- **A lost canvas context** (sleep and resume, a graphics driver reset) is
  followed by a full redraw (9.13; later in Phase 1).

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
   0.1 % + 0.5 in. Calibration is made at one zoom, pan and rotation, and
   each truth distance is measured at another (a different zoom and pan for
   each of its two clicks), so an error that depends on the view cannot
   cancel out. Clicks are real mouse events at the fractional screen position
   `sheetToScreen(truth)`; item 3 proves separately that this position is on
   the ink. Repeated under each rotation, after recalibration, after save →
   close → reopen, and after the sheet's tile cache is deleted and rebuilt
   (lengths and registration unchanged).
3. **Registration**: the centre of each truth mark is found in screenshots of
   the canvas (the mark finder of 8.12) and must lie within 1 device px of
   `sheetToScreen(truth)`, at several zooms and all rotations, at device
   scale 1 and under a real `--force-device-scale-factor` of 1.25 and 1.5
   (Linux now; Windows only once the Windows job runs it) — what is seen must
   be where a click lands. This catches tile misalignment and transform bugs.
   The runs at 1.25 and 1.5 are later in Phase 1: they belong to the
   ground-truth suites of `docs/PLAN.md` Stages 3 and 4, like the UserUnit
   and CropBox-offset fixtures of 8.12, and do not hold the bare slice back.
   The same screenshots also check the takeoff, which has its own drawing
   path (`drawGeometry`, and the CSS transform of 9.8 while the view moves):
   a run whose vertices are truth marks is in the document, the pixels of the
   run colour are found in the screenshot, and the centre line of the stroke
   must pass within 1 device px of each of those truth-mark centres, at the
   same zooms, all four rotations and the same device scale factors, taken
   once after a pan and a zoom have settled (so the picture came through the
   9.8 transform and its redraw). (Later in Phase 1, with the suite.)
4. **Behaviour**: guardrails, undo/redo of every command, import edge cases
   (password, truncated, not-a-PDF, multi-page, TIFF), delete confirmations;
   calibrating on a long dimension at fit zoom shows the zoom warning
   (section 10, Calibrate step 4); a double-click never adds a segment
   (section 10, Draw run step 4). These two come with the bare slice, where
   the rules they test are built. Also, later in Phase 1: with the cursor
   held at a truth point, the preview readout shows the truth length and the
   angle of section 10 (Draw run step 2), also on a rotated sheet; the
   preview is dashed and the committed segment solid (screenshot); Enter,
   Esc and double-click each end a run and leave the same vertices; adding a
   second file to a project that already has a calibrated sheet with runs
   leaves that sheet's scale, runs and lengths unchanged and puts the new
   sheets after it; renaming a sheet changes its name everywhere it is shown
   and is undone by `Ctrl+Z`.
5. **Persistence** (Electron): exact restore of sheet and view. Bare slice:
   the atomic save survives a kill mid-write; a `project.json` that does not
   read `ok` is refused and nothing in its folder is written (section 7,
   Opening, strict form); overlapping saves: an injected 2 s `EBUSY` on the
   first save's final rename while three more changes arrive never gives two
   writes in flight, the file ends at the newest revision, and Saved shows
   only then; a forged, stale or path-shaped handle or token is refused, in
   unit tests and when sent from the page (section 12); an id, tile name or
   file name from the page that is not in the checked form is refused
   (section 12 rule 8); `sources.discard` on a copy that a save has named is
   refused and the file stays. Later in Phase 1:
   fallback to `.bak`; a refused `project.json` is set aside as
   `project.unreadable-*.json` and never overwritten; `NEWER_VERSION` never
   falls back; a sharing violation on read never sets a file aside; Home
   lists refused projects, greyed, with the reason.
6. **Performance** (indicative on this GPU-less machine): scripted pan/zoom on
   the 48x36 in sheet; frame-time percentiles and memory recorded.
7. **Packaged build**: the same smoke tests run against the packaged app, so
   missing bundled assets (pdf.js worker, wasm decoders, fonts) are caught.
   The packaging job generates the fixtures before its smoke tests. A test
   that needs a fixture checks for it first and fails with "fixture missing:
   run npm run fixtures" rather than an error from the app. Path-guard tests
   build expected paths with `path.resolve` on the running platform, never as
   literal strings (bare slice). In the Windows CI job they also cover (later
   in Phase 1): `C:name`, `\\server\share`, `\\?\`, `\\.\NUL`, `a.pdf:s`,
   `"x."`, `"x "`, `CON`, `con.txt`, `"NUL .txt"`, `COM1`, `%5c`, `%2f`,
   `%00`, `%2e%2e`; a junction made with `mklink /J` inside the root; the
   runner's 8.3 short temp path; a root with non-ASCII characters; and a root
   longer than 260 characters. In the Windows CI job the smoke suite runs a
   second time against the **installed** copy (the executable under
   `%LOCALAPPDATA%\Programs\pipe-takeoff`), between the install and the
   uninstall (later in Phase 1, before A12; it has not run: run 1-1 never
   started the installed copy, section 15).
8. **Golden files** (from the bare-slice hand-over on, because the slice is
   the first release of the project file, section 4): `tests/golden/v<N>/`
   holds `project.json` files written by the packaged program of each
   released schema version, made only from the synthetic fixtures (never a
   real job), each with a JSON of its expected run, sheet and project
   lengths. A permanent test opens every one through the real loader, so
   migrations run, and compares lengths within 1e-9 relative. Each release
   that changes the schema adds its own folder. The first file is made with
   the bare-slice build and committed before the slice is handed over; the
   packaged Phase 1 build adds the rest (`docs/PLAN.md` Stage 5).

The end-to-end suite runs against both backends through one harness. A small
test hook (`window.__ptk`, enabled only by a test switch) exposes the current
view transform, an "idle" signal and, until the Lengths panel exists, the
unrounded length of each run on the open sheet, read-only (`docs/PLAN.md`
1b; the default assumed). Once the Lengths panel is built, the tests read
lengths from its rows and the hook's length value is removed. All
interaction still goes through real mouse and keyboard events.

The bare slice itself is held to a short list: its smoke test on both
backends, the fractional-click test (9.13), the tests marked for the bare
slice above, and the two tests of 8.12 that 8.8 names for the slice (the
mismatch path without its hash cases, and the `wasm/` withholding case). The
other suites grow with the features they test, later in Phase 1.

**What these suites prove, and what they do not.** They prove four things.
The app's own pipeline puts every truth mark within 1 px at every level
(8.12). The screen transform puts each sheet point on its ink (item 3).
Lengths between clicked truth points match truth within tolerance across
rotation, zoom, recalibration, reopen and cache rebuild (item 2). A changed
pixel grid hides the takeoff (8.12, mismatch path). They do not prove four
things. Real-scan defects (a stretch that differs across and along the sheet,
curl, uneven feed): only A13, on the owner's own sheets, does. Human click
precision: handled by the calibration precision warning and the
second-dimension check. Behaviour under Windows display scaling: unknown
until run there. That header DPI or a page size is right: it never feeds a
length. The handover notes repeat this list.

---

## 15. Build and packaging

Everything here was measured in `docs/spikes/electron-toolchain.md` on the
Linux build machine, unless a line says it ran somewhere else. **One Windows
CI run has happened (run 1-1), on the toolchain shell only. Nothing has been
run on the owner's PC.** What that run showed and did not show is at the end
of this section.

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
| fast-check | 4.11.1 | property tests of the core (core-notes C87) |
| @playwright/test | 1.63.0 | the version preinstalled on the build machine |
| immer | 11.2.14 | the core's only runtime library |
| pdfjs-dist | 6.5.438 | PDF rendering in the raster worker (8.10); the version the raster spike ran |
| utif2 | 4.1.0 | TIFF decoding (8.4); bundled into the raster worker as a module import, because the policy below forbids loading it any other way (8.10; it bundled without changes in the Stage 1a gate, 8.1) |
| pako | 1.0.11 | Deflate for utif2, which declares `^1.0.11`; pinned exactly, because it is part of the tile recipe (8.8). 1.0.11 is the version the raster spike's lockfile resolved |

The last three joined the app's own `devDependencies` and lockfile with the
Stage 1a gate, at these pins (the lockfile entries carry the same integrity
values as the raster spike's lockfile). So far only the gate's own build
bundles them; the product build does from Stage 1b.

- Plain Vite for the page plus esbuild for main and preload; not
  electron-vite (48 more packages and two defaults that break a sandboxed
  window, for no measured gain).
- Every npm package is a `devDependency`: the bundlers put what the app needs
  into `dist/`, and electron-builder would otherwise copy `dependencies` into
  the app a second time (260 KB against 8.6 MB of `app.asar`). (Done with the
  Stage 1a shell: the root `package.json` has no `dependencies` block, and
  `immer` is a `devDependency` at its pin.)
- Electron 45 has no install script: `npx install-electron` is its own step
  after `npm ci`.

**How the app is assembled**

- The page is served from `app://renderer` by `protocol.handle`, with the
  Content-Security-Policy as a real response header (and as a `<meta>` tag).
  Never `file://`: a `<meta>` policy does not govern workers there, and
  `file://` stops working once the packaged app is hardened.
- The policy is defined once (`src/shared/csp.ts`), and this is the one place
  the document spells it out:

  ```
  default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self';
  img-src 'self' data: blob: ptk:; font-src 'self'; connect-src 'self' ptk:;
  object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'
  ```

  Scripts and workers come from the app only. `'wasm-unsafe-eval'` is there
  for the PDF decoders' WebAssembly; `eval` and `new Function` stay blocked.
  `ptk:` is in `connect-src` and in `img-src`, as 8.10 requires: the raster
  worker reads sources with ranged `fetch`, tiles are read back the same
  way, and an image element may show a thumbnail. There is no `http:`,
  `https:`, `ws:` or `'unsafe-inline'` anywhere.
  `frame-ancestors` is in the header only; a `<meta>` tag ignores it. The
  spike verified this value in Electron 45.8.1 on Linux with its own two
  scheme names where `ptk:` now stands [ET 3]. **With `ptk:` it is VERIFIED
  in the pinned Electron 45.8.1 (Chromium 156.0.8078.157) on the Linux build
  machine**: the Stage 1a gate ran the start-up self-checks in the shell's
  own window on 2026-12-18 and all 24 passed ("The Stage 1a gate" below).
  Not on Windows, and not in a packaged build.
- Local files (drawing sources, tiles, thumbnails) reach the page through one
  privileged scheme, `ptk://`, served by a streaming `protocol.handle` handler
  behind the path guard: GET and HEAD only, byte ranges supported, every path
  checked against the real path of its root. Small structured data goes over
  IPC. The preload exposes one object, `window.ptkNative`, with one named
  function per `Platform` call (section 12, rule 6).
- Rule 4 (no network) is enforced three ways: no remote origin in the policy;
  every request whose scheme is not `app:`, `ptk:`, `blob:` or `data:` is
  cancelled in the main process and logged (scheme and host only);
  `session.setSpellCheckerLanguages([])` at start-up (without it Chromium's
  spellchecker contacts a Google server). `devtools:` is allowed only under
  the test switch; `file:`, `chrome:` and `about:` are not allowed, and
  adding any scheme needs a test that shows why. (The allow-list and the log
  line are in the bare slice, where main's session lock-down is written.) A
  test that points the app at a recording proxy and expects silence is a
  permanent gate. It has a positive control on every platform: under the
  test switch, main fetches `http://ptk-control.invalid/` through a separate
  in-memory session that is not locked down, and the proxy must record that
  request, otherwise the silence results count as not run. Until the control
  has passed on Windows, rule 4 is not claimed there. Once, on the Windows
  runner, connections are also recorded at the operating-system level
  (`pktmon`) during start-up, one PDF import and 60 s idle, and the result is
  written here. (The control and the `pktmon` run are later in Phase 1,
  before A12.)
- **No application menu** (`Menu.setApplicationMenu(null)` before the window
  is created; bare slice). Electron's default menu carries `Ctrl+R` (reload,
  which would throw away a save still waiting to be written), `Ctrl+W`
  (close), `Ctrl+Shift+I` (developer tools) and the page-zoom keys (`Ctrl+0`
  clashes with "fit sheet"). A packaged-app test sets a marker on the window,
  presses `Ctrl+R`, `Ctrl+Shift+I`, `Ctrl+W` and `Ctrl+=`, and expects the
  marker still there, no developer tools, the window still open and a zoom
  factor of 1. UNVERIFIED on Windows until that test has run on the Windows
  runner.

**The Windows package** (`electron-builder.yml`)

- Targets: a one-click, per-user NSIS installer (no administrator prompt,
  installs under `%LOCALAPPDATA%\Programs\pipe-takeoff`, desktop and Start
  menu shortcuts) and a zip of the same folder for PCs where the installer is
  blocked. About 102 MB and 142 MB; 325 MB unpacked.
- `publish: null` and no updater: nothing in the package can phone home.
  `build/installer.nsh` removes the 100 MB copy of itself that the stock
  installer template leaves behind for an auto-updater.
- English locale only.
- **Uninstall** (later in Phase 1, at packaging). A real uninstall deletes
  `<LocalAppData>\Pipe Takeoff\TileCache` and `<LocalAppData>\Pipe
  Takeoff\Chromium` (`customUnInstall`, skipped when the uninstall is part of
  an update, `${isUpdated}`; UNVERIFIED until the Windows CI install check
  shows it). Settings, logs and the project library are kept. Chromium's own
  data is under LocalAppData from the bare slice on (section 7).
- Fuses burned into the executable: `runAsNode` off,
  `enableNodeOptionsEnvironmentVariable` off, `onlyLoadAppFromAsar` on,
  `grantFileProtocolExtraPrivileges` off. `enableNodeCliInspectArguments`
  stays on because the automated tests attach through it. Decided at
  Stage 5: either ship with `enableNodeCliInspectArguments` off and run the
  final packaged smoke test on the shipped executable through
  `--remote-debugging-port` and `connectOverCDP` (6 of 6 on Linux; no
  main-process stubbing), or keep it on and say so in the hand-over list. The
  executable that was tested and the one shipped are the same file, or the
  difference is listed.
- Identity, fixed for good (changing `appId` later would make a new installer
  not recognise an old installation): package name `pipe-takeoff`, product
  name `Pipe Takeoff`, `appId` `app.pipetakeoff.desktop`.
- **Not code-signed.** On first run Windows shows "Windows protected your PC"
  (SmartScreen); the install note tells the owner to click More info, then
  Run anyway. Smart App Control (Windows 11) blocks unsigned programs with no
  per-program exception (from Microsoft documentation, not tested here), and
  company policy may allow programs only from Program Files; in either case
  neither the installer nor the zip will start. Which case applies waits on
  the owner (how programs get onto their work PC), and the answer is needed
  before the bare slice is handed over, because the slice is the first thing
  they install. Until they answer, the build assumes (a). The answer picks
  one of: (a) this unsigned per-user installer; (b) an assisted per-machine
  installer (`oneClick: false`, `perMachine: true`, `allowElevation: true`)
  installed into Program Files by whoever looks after the PC; (c) code
  signing (cost, eligibility and lead time unverified). The build config
  must stay able to produce (b) by changing those keys only. Nothing in the
  program may assume where it is installed.
- **Install note.** Every build handed to the owner, the bare slice included,
  ships with a one-page plain-words install note: what Windows will show and
  what to click; how a newer version is installed over an older one; how to
  uninstall; where projects, their backups and the log file are; and how to
  bring back an earlier save by hand (section 7, Backups; from the first
  build that writes backups). The sentence that installing a newer version
  over an older one keeps their projects is written only after the
  install-over test has passed on the Windows runner: install build N,
  create a project with one imported sheet, install build N+1 over it,
  start; the project is listed and opens with its sheet. That test has not
  run. The note's full text is planned in `docs/PLAN.md` Stage 5.
- **The window opens maximised on the primary display** every time (spec: "a
  full application window"; later in Phase 1). Its position is not
  remembered in Phase 1. If remembering is added later, the saved position is
  used only when that display still exists (`screen.getAllDisplays()`);
  otherwise the window opens maximised on the primary display. A packaged-app
  test on the Windows runner checks `BrowserWindow.isMaximized()` at start;
  it has not run.
- Building the installer on Linux needs Wine with its 32-bit half for one
  step; a Windows build machine needs none (run 1-1 built both targets on
  the Windows runner without Wine).

**What is and is not verified**

Every line says where it ran: the Linux build machine, the Windows CI
runner, or the owner's PC. Nothing has run on the owner's PC.

- **Verified on the Linux build machine**: clean install, type-check, lint,
  unit tests, build, automated UI tests against the built app, packaging;
  the crash-safe save under forced kills (240 kills, 0 damaged files);
  path-traversal refusals; no network attempts, with a positive control that
  works there; a packaged Linux build with the same fuses passing the UI
  tests; the Windows installer installing and uninstalling cleanly under
  Wine. Electron 45 does not start under Wine, so how the program behaves on
  Windows can only be shown on Windows.
- **The Stage 1a gate (2026-12-18; the Linux build machine, no GPU, a
  virtual display; the unpackaged build inside Electron 45.8.1, Chromium
  156.0.8078.157).** `npm run gate` ran 13 tests and all 13 passed, in
  8.1 minutes. It is not part of `npm run verify`. What it measured for the
  raster pipeline is in 8.1 and for the viewer in 9.1. For this section it
  ran the **start-up self-checks with `ptk:` in the policy**, from a page
  that main loaded from `app://renderer` into the shell's window, **24 of
  24 passed**:
  - the preload bridge is there and frozen; the page has no Node
    (`process`, `require`, `module`, `Buffer`, `global` all undefined); the
    origin is `app://renderer` and a secure context;
  - a module worker starts and imports pdf.js 6.5.438; WebAssembly runs on
    the main thread (`instantiateStreaming`) and inside the worker;
  - `eval` and `new Function` throw `EvalError` in the page, in the worker
    and in the nested parse worker; an inline `<script>` does not run;
  - `fetch` to an `https:` address is refused in the page and in the worker,
    a remote `<img>` does not load, a `file:` address cannot be fetched, a
    worker from a `blob:` address does not start, each with its policy
    violation reported (`connect-src`, `img-src`, `worker-src`);
  - a 2D canvas draws and reads back exact pixels, also at 4096 x 4096;
  - `ptk:` works where the policy names it: `fetch` of a source from the
    page and from inside the worker, whole (200) and by byte range (206,
    `Content-Range: bytes 2-5/10692`), and an image element shows a
    thumbnail;
  - the policy arrives as a response header on both worker scripts and on
    the page, and the page's header equals `src/shared/csp.ts`.

  During the check main saw requests of two schemes only, `app:` and `ptk:`,
  and cancelled none. These checks are test code under `tests/gate/`; the
  program's own start-up self-test (8.11 Q1) is written in the bare slice.
  Not checked by the gate: the packaged build, the proxy silence test with
  `ptk:` traffic, anything on Windows.
- **First Windows run (CI run 1-1, 2026-12-17; GitHub-hosted runner, Windows
  Server 2025 Datacenter 24H2, NTFS; results on the branch `ci-results`).**
  It ran the toolchain shell of the spike, which contains neither the raster
  pipeline nor the viewer (8.1).
  - *Passed on the Windows runner*: `npm ci`, type-check, lint, build and
    fixture generation. The UI tests against the unpackaged app: of 30
    tests, 28 passed and 2 were skipped; the 28 include 10 starts out of 10
    and the out-of-root IPC refusals. The atomic-save kill test: the save of
    section 7 survived 80 forced kills (40 under Node 22.24.0, 40 under
    Electron run as Node) with 0 damaged files, while the plain-write
    control damaged 19 of 40; the test checks that the file parses and is
    one complete generation. electron-builder built the NSIS installer and
    the zip natively, without Wine. The installer installed per-user without
    a prompt, created its shortcuts, left no stored installer copy and
    uninstalled cleanly. The packaged app, started from the build output,
    passed 4 of its 5 smoke tests.
  - *Failed*: 5 of the 36 cases of the path-guard unit test, and one
    packaged-app smoke test. **These two failures are not yet diagnosed.**
    What the logs show so far: the 5 path-guard cases compare results with
    expected paths written in POSIX form, and the smoke test's refusal
    checks passed before it stopped at a read of a fixture file that was not
    there in the packaging job. Read that way, both are faults of the tests
    and not of the program. That is a reading, not a finding, until the
    corrected tests (section 14 item 7) have run on the Windows runner.
  - *Not shown*: network silence on Windows. The positive control is one of
    the 2 skipped tests (it is skipped off Linux) and recorded nothing, so
    the silence result proves nothing there yet. The installed copy was not
    started: the install check installs, looks for the files and shortcuts,
    and uninstalls. Installing over an older version was not tried.
  - *The runner is not the owner's PC*: Server edition, administrator
    account, Defender real-time protection off with `C:\` and `D:\`
    excluded, no OneDrive, no company policy, Hyper-V video at 1024x768 and
    100 % scaling.
- **Not verified anywhere**: Windows 10/11 client editions; Defender
  real-time scanning or any other antivirus; OneDrive or other sync clients;
  network folders; power loss; display scaling above 100 %; a graphics card;
  SmartScreen and Smart App Control; the raster pipeline and the viewer on
  Windows (8.1); everything the Windows checklist below marks PC. Statements
  in this document about those are beliefs until the checklist item that
  covers them has been run.

**Windows checklist** (CI = the GitHub Windows runner; PC = the owner's own
computer). Results are stated separately for the two.

1. Download and install without an administrator; what SmartScreen, Smart
   App Control or antivirus shows [PC].
2. Start; add a real drawing; pan and zoom stay smooth [CI: start and
   fixtures only; PC: real drawing].
3. Calibrate the real drawing and draw a run; save in the real library; end
   the program from Task Manager; reopen as left, with the scale and the run
   [CI: kill test; PC: with their antivirus and, if present, OneDrive].
4. No network: the silence tests with a working positive control [CI].
5. Path-guard and IPC refusal tests [CI].
6. 125 % and 150 % display scaling, and two monitors with different scaling
   if they have them [PC; CI cannot change scaling on the runner,
   UNVERIFIED].
7. Install over a running copy; install a newer version over an older one;
   uninstall and reinstall [CI].
8. Sleep and resume with a sheet open; log off with an edit pending [PC].
9. A large sheet's first open on their amount of RAM, timed [PC].
10. Windows 10, if that is what they have [PC].
11. The ground-truth, registration, behaviour and persistence suites against
    the packaged app, across the fixture matrix, and the unit suites on the
    runner itself [CI].
12. One of their own large scanned sheets: pan and zoom judged smooth by the
    owner, the drawn lines visible at fit zoom, the program's memory read
    from Task Manager before and after (with items 2 and 9, this is the
    owner-PC half of A3, section 17) [PC].

The bare-slice hand-over runs items 1-3 on the owner's PC; Stage 5 runs all
of them, and the hand-over list says which items ran where.

**Defender in the CI job.** The Windows CI job makes one attempt to turn
Defender real-time protection on and remove the `C:\` and `D:\` exclusions
(`Set-MpPreference` / `Remove-MpPreference` as administrator). Its
runner-info step records whether that worked. The atomic-save kill test and
the first-open timing of the largest fixture (8.8) both run under it. If
protection cannot be turned on there, both move to the PC items of the
checklist (items 3 and 9), and antivirus stays a PC-only item. The attempt
has not been made yet.

---

## 16. Forward compatibility — where the rest of the spec lands

This section is the one place that shows that every later-phase feature of
the spec has a home, and that nothing built in Phase 1 blocks it. A row says
where the feature lands and which present rule keeps it possible. It does not
design the feature. The number in brackets is the spec's phase. "After
Phase 1" marks a screen item that Phase 1 left out and that needs no change
to stored data. "Only if" marks something the spec does not ask for. The
later-phase notes of the raster pipeline and of the engine are in 8.15 and
9.15. Every decision that waits on the owner is listed once, in 16.10, with
the default the design assumes until they answer.

### 16.1 Phase 2: projects, Home and the screens Phase 1 left out

The spec puts "project save and reopen" in Phase 2. Phase 1 pulls saving and
reopening forward (the reason is in the header of this file); the rest of
project management lands in Phase 2. The Phase 1 Home has the list, New
Project, click to open and Show in folder, and nothing on it moves, renames
or deletes a project folder (section 11).

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| Home: search and sort (2) | UI over `library.list` | No data change. |
| Rename from Home (2) | Load, `updateProjectInfo`, save through the normal save path | The folder is never renamed by this (section 7). In Phase 1 the name is edited in the workspace top bar (section 11). |
| Archive and bring back (2) | `library.archive(h)`, `library.listArchived()`, `library.unarchive(h)` (not "restore": that word is kept for bringing back an earlier version, 16.7) | Archive moves the folder to `<library root>\Archive\<name>` (made unique with `projectFolderName`; the name `Archive` is already reserved, section 7). Home gets a "Show archived" switch. Archive is the default way to tidy Home (spec). A move that fails because another program holds a file says so and changes nothing. The project's `lastOpened` entry in `settings.json` (section 7) moves with the folder, both ways. |
| Delete (2) | `library.remove(h)` | Offered only for archived projects, after a confirm naming the job; to the Recycle Bin (`shell.trashItem`, section 12 rule 4). If that fails, or the folder has no Recycle Bin (network folders; UNVERIFIED), refuse rather than delete permanently. |
| Duplicate (2); the design reads the spec's Save As as this | `library.duplicate(h, name)` | Copy into `<library root>\.duplicating-<random>\`, skipping `backups\`, with `project.json` last, carrying a new `doc.id`, the new `info.name` and a new `createdAt`. Then rename the staging folder to a name from `projectFolderName`. On any failure, delete the staging folder. Home never lists names starting with `.` (section 7). |
| Open a project kept elsewhere (2, after the owner's answer) | Main's own "Open project folder…" dialog; main issues a handle for any folder it chose through its own dialog (section 12) | No interface change: the page still never holds a path. Whether this is wanted, and what Open and Save As are for, waits on the owner (16.10). |
| Sheet rail: drag to reorder, select several, add a whole folder (after Phase 1) | Rail UI over the existing `reorderSheets` / `deleteSheets` commands and 8.9's folder rule; `sources.pick('folder')` is already in the interface (section 12) | No data change. |
| Sheet rail: larger sheet preview on hover; choosing which pages of a PDF to add (after Phase 1, if the owner's answer about bid sets calls for it) | Rail UI; a page list passed to `importFiles` | No data change. |
| Project info dialog: taken off by, notes (after Phase 1) | `updateProjectInfo` exists | The fields are already in `ProjectDoc.info`. |
| The project screen: sheet list, job defaults, quantity report, project info (2 to 4) | A view in `ui/` over the same document and session stores, reached from the workspace | No new store and no new file. Each part arrives with its phase: job defaults in 16.3, the report in 16.5. |

### 16.2 Phase 2: pipe with properties

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| Toolbar: active material, schedule or type, size, joining method and system, with the choices narrowed by the catalog (2) | Session store + `core/catalog.ts`; the workspace toolbar (section 11) | The active settings are session state, not document. What was used last time is kept in `settings.json` (section 6). Colour and line style follow the system (16.4). |
| Run properties: system, material, schedule, size, joining (2) | `Run.props` | Phase 1 runs carry `null` = unassigned; migration keeps them. A Run has one set of properties. Rule V7 (`model.ts`) requires `null` today and is widened, with a schema bump, when Phase 2 gives `props` a shape. Until then that shape is free, including anything else the catalog needs recorded on a run (the spec's weld process, for one). |
| Runs drawn before properties existed (2 onwards) | Every later consumer: tally, legend, item list, export | They are shown under "No properties yet" with their footage and are never dropped from a total. |
| Sheets whose takeoff is hidden (8.5) (2, 4) | The tally and the export, as the Phase 1 Lengths panel already does (8.5, "Hidden is not dropped") | Their lines stay in the tally and in the export, and both name those sheets in a warning line; the export asks before writing. Never dropped silently, never counted silently. |
| Systems (2) | `ProjectDoc.systems` (records `{ id, name }`) and `systemOrder`; `Run.props.systemId` points at one | System is a reference, so a rename changes one record. Colour, line style and line weight join the records in Phase 4 (16.4). |
| Size or material changed mid-run (2) | Changing any property while drawing ends the Run and starts a new one whose first vertex joins the previous Run's last vertex (16.8) | This is how the spec's "changes size mid-run" is stored; the reducer is derived at the join. Continuing from an endpoint adds to that Run only when the properties match. The case where they differ waits on the owner (16.10). |
| Catalog as a versioned data file (2, 5) | `core/catalog.ts` + bundled JSON; `ProjectDoc.catalogVersion` | Fitting = type + size references, never a size combination. Catalog keys are permanent plain-word keys (not the 12-character document ids) and are never reused. A retired entry stays in the file, marked retired. A rename ships as an old-to-new table applied on open, with a notice. A key the catalog does not know is kept, shown and counted on its own line, never dropped and never invalid (16.9). What a turn, a branch, a size change and each fitting end count as, per material family, is catalog data, not code (spec: "an edit to that file, not a code change"). |
| A catalog the owner edits on their PC (2, decided with the owner) | An editable copy outside the install folder: user data or the library folder | Seeded from the bundled copy on first run, and never overwritten by an install or update. |
| Angle snapping off the previous segment (2) | Draw tool only | Stored geometry stays plain coordinates. The first segment snaps to the page axes, and a modifier key suspends snapping; modifier keys are already on `ToolPointerEvent` (9.11). An unsnapped turn is counted as the nearest standard elbow and flagged in the item list; the flag is derived from the angle, never stored. |
| Snapping a click onto an existing run or endpoint (2) | Draw tool over `hitTest` (9.10) | `hitTest` already returns the segment's start vertex, the fraction along it and the nearest vertex (9.15). |
| Elbows / tees / reducers derived (2) | `core/derive.ts` | Pure function of geometry, props and joins; never stored. The fitting at a point is chosen from the pipe ends that meet there and their sizes, by catalog rules, not from "run size and branch size". A per-instance choice of fitting at a join (also needed by the Phase 5 DWV pick window) is an optional field of the joining vertex; empty means "follow the catalog rule or job default". Whether steel branch connections other than tees, and tees with three sizes, are needed waits on the owner (16.10); it is settled before the Phase 2 steel catalog is written. |
| Branch tees, continuing from an endpoint (2) | Optional `joins: Id` on the first or last vertex of a run, naming a vertex of another run (spec: "an optional connection to another run") | The named vertex is always a real vertex of the other run. Branching mid-segment inserts a vertex into the host in the same command (the host is not split), and a pass-through vertex adds no fitting (a turn within a named, provisional angle tolerance of straight counts as straight). Never store a host run id, a segment number or a distance. Each run keeps its own coordinates; there is no document-level table of shared points. A joined vertex's coordinates equal its target's (a validity rule, 16.9), and any command that moves a vertex moves the vertices joined to it in the same undo step. Vertex order is never reversed: continuing a run from its first vertex prepends (a new `prependVertex` command). Whether a run that ends on another run (drawn toward the main) also counts a tee waits on the owner (16.10); it is settled before Phase 2. The join may sit on either end vertex, so either answer is an addition. |
| Derived quantities (2 onwards) | `core/derive.ts` | `derive` returns one flat list of lines. Each line carries: the catalog key and the attributes its item type declares (sizes as separate values, never preformatted text); the unrounded quantity and its unit; the sheet it is on; the id of the drawn object it came from (run, vertex or item); and how the number was obtained (drawn, typed, or worked out by a rule). The on-screen tally, click-to-highlight, legend footage and every export layout are groupings of this list; none is computed separately. A rule that divides and rounds up (hangers) treats a quotient within a named, provisional tolerance of a whole number as whole. |
| Running tally by system → material → size (2) | `derive` line list → grouping | A second view in the right panel. The Phase 1 Lengths list stays as the per-sheet item list (spec: the panel "toggles to the item list"), with its test ids. Clicking a tally line highlights its objects through the ids on the lines and `setHighlight` (9.10). |

### 16.3 Phase 3: everything that gets counted

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| Valves, risers, placed fittings (3) | `ProjectDoc.items`; place tools on the same `Tool` interface (section 10) | An item is a catalog type key, a map of the attributes that type declares (no fixed pipe size or end connection fields), an optional tag, and a placement (next row). Strainers and suction diffusers are item types like any valve. The tag is where the spec's later valve tagging lands. |
| Where an item sits (3) | The item's placement | Placement is exactly one of: on a segment `{ on: <id of the vertex that starts the segment>, t: 0..1 }`, at a vertex `{ at: <vertex id> }`, or free `{ x, y }`. Never a run id, and never a stored position next to an anchor. Size and end connection are `null` when taken from the line (computed each time) and hold a value only where the user changed them. |
| Run ends; per-corner fitting choices (3, 5) | Fields of the vertex (D9), not separate items | The run-end marks are cap, plug, union, flange pair, connection to equipment and continues on another sheet. An unmarked end counts nothing (spec). |
| Counted items on a sheet with no scale (3) | Rule V7 (`model.ts`) covers runs only | Waits on the owner (open decisions 7 and 8; 16.10). V7 is not extended to items until they answer. |
| Rise or drop without an assembly; riser direction (3) | An item with a typed height; direction is an attribute of the riser type | Footage and two ells are derived, and their lines say the number was typed (16.2, Derived quantities). Direction changes no count. |
| Symbols on the drawing: R, up or down arrow, valve symbols, size labels (3) | `drawGeometry` + `StyleLookup` (9.7); items join the spatial index and the `Hit` union (9.15) | Drawn from the document each time, never stored. |
| Assemblies with per-instance override (3) | `ProjectDoc.defaults.assemblies` + `item.override` | An instance's contents are derived from the project's spec and the instance's size. Only an overridden instance stores its own contents, and it is then frozen (spec, "Derived at calculation time, not stored"). The size and length used last time, which pre-fill the pop-up, are kept in `settings.json` (section 6). |
| Hangers from footage and spacing table (3) | `derive` + `defaults.hangerSpacing` | Table ships empty (never invent domain numbers). Hanger type per material is a job default; "no automatic hangers" is an optional field of a run; a hand-placed hanger is an item. The round-up rule is in 16.2 (Derived quantities). Whether a hanger is an assembly (open decision 5) waits on the owner (16.10). |
| Flange and bolt-and-gasket counting (3); no-hub couplings, hub gaskets and rings per joint (5) | Derive rules read from catalog data | Counted from the fitting ends that meet, never stored (16.2, catalog row). |
| Job defaults: default joining method per material, riser spec, hanger spacing, DWV defaults, system colours (2 to 5, each with the feature it serves) | `ProjectDoc.defaults` and the system records, changed by undoable commands, edited on the project screen (16.1) | A change reaches every instance that is not overridden, because contents are derived, not stored. |
| Job defaults carried forward: hanger table, riser spec, system colours (3, 4) | Named, versioned files in one folder beside the projects folder (section 7, Library root) | Never in `settings.json`. A new project copies them in and records which file and version it took; Phase 5 adds the choice among several. That folder becomes one more root that main may write inside (section 7, Writes stay inside their root). A lock against two people editing one job is added only if open decision 2 says projects are shared. |

### 16.4 Phase 4: editing and display

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| Select / move / vertex edit / bulk change (4) | New tools on the same Tool interface; new commands | Undo already covers them. A drag dispatches once, on release, with the live preview drawn outside the store. Coalescing is for short bursts only (`store.ts`). If a drag must commit as it goes, a merged entry must first be changed to hold only the net change. Deleting a middle segment follows 16.8 rule 2. |
| Shift-click, box select, filtering a selection by system, size or material; properties of the selection in the right panel (4) | Session-store operations over ids (9.10); tools on the same events (9.15) | No document change. |
| Area copy and paste, across sheets (4) | Commands over a selection | Paste maps each point through both sheets' scales and rotations: p' = c' + R(−rotB)·R(rotA)·(p − c)·fppA/fppB, where c and c' are the box corner on each sheet and R are the exact matrices of `view.ts`. Lengths in feet and the on-screen orientation are kept; test all 16 rotation pairs with unequal scales. By default only objects wholly inside the box are copied; with the modifier key, every object the box touches; either way whole runs, never part of one (spec, "Partial items"). Pasting onto an uncalibrated sheet is refused. Every pasted object gets a new id and nothing pasted connects itself (16.8 rule 4). The copy box and the clipboard are session state, not tool state, so they survive a sheet switch. Phase 4 decides whether a pasted run remembers its source sheet so that a later recalibration notice can name the copies. |
| Keyboard: Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+A, arrow-key nudge (4) | The one key handler on the window (section 10, "Where keys act") | A nudge moves one screen pixel, converted the way `panBy` does it, and a burst of nudges is one undo step. Tools may gain an optional key-up handler; that is an addition. |
| Colour / line style / line weight per system (4) | Fields added to the `ProjectDoc.systems` records (undoable, saved, job defaults); geometry layer batches by style (9.15) | Display only; never changes a number. In hairline mode (9.7) every weight draws at 1 device px, so line weights cannot be told apart at fit zoom. Before line weights are built, Phase 4 settles the hairline rule from the frame times 9.7 asks for (a floor per weight, if the gate allows). Colour and dash pattern are kept in hairline mode. |
| Visibility per system (4) | Saved view state (e.g. `view.hiddenSystemIds`, with a schema bump when built); not undoable and not a document change | Never changes a number: the tally, the legend footage and the export always include hidden systems. Hidden things cannot be clicked, boxed or snapped to. The Draw preview keeps a look that no system style can have. |
| Legend: every system with its colour, style and footage (4) | A grouping of the derive line list by system (16.2), with the styles of the system records | Footage includes hidden systems (row above). |

### 16.5 Phase 4: export

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| Excel export: Summary, Detail, Project info (4) | `core/export.ts` + xlsx writer (bundled; no network, D10) | Must be designed against the owner's existing takeoff sheet (below this table). Every layout is a grouping of the derive line list (16.2). Export carries unrounded lengths: cells hold unrounded numbers with a display format, so detail rows add up to summary rows in the spreadsheet. Any rounding per line is decided with the owner in Phase 4. Rows are ordered as 16.9 says. |
| Export wording (4) | Its own versioned data file, separate from the catalog | It maps a catalog item and its attributes to the exact text the owner's takeoff sheet expects. Whether it ships with the program or is loaded from the user's data folder waits on the owner (the source is public; 16.10). A test walks every item the catalog can produce through the wording file and lists those with no wording. What the export fills in and what it leaves alone is settled with the owner (16.10). The Phase 2 catalog leaves room for per-item attributes the wording needs. |
| Drawing reference and grouping per sheet (4) | The sheet each derived line came from; the sheet name | Every derived line keeps the drawing sheet it came from. The drawing reference in the export is the sheet name (or a short sheet number, if the owner's answer calls for one). Sheet names need not be unique in the document, so from Phase 4 the export warns before writing when two exported sheets share a name, and the sheet rail marks duplicates. If the owner's answer needs a grouping per sheet, it is a field added to `Sheet` by migration, and per run only if one sheet can hold several groups. |
| Exporting the whole project, chosen sheets or chosen systems; where the file goes; opening it in Excel (4) | A filter over the line list; one new `Platform` call that writes through main's own Save dialog | The page never sends a path (section 12 rule 1). The dialog starts in the project folder. The file name carries the date and time, so a re-export never overwrites silently. Opening the workbook uses only the path main itself chose (section 12 rule 4). |
| Quantity report on screen (4) | The project screen (16.1) | The same grouping as the export's Summary. |
| The validation step, before the tool is trusted alone (after 4) | No new code | A finished job is reconciled line by line. The Detail layout, stable run numbers (16.9) and click-to-highlight (16.2) are what make that possible. A13 (section 17) is its Phase 1 forerunner. |

The export must be designed against the owner's existing takeoff sheet. The
build has no copy of it yet. What each exported line must carry beyond the
spec, and the item wording, wait on the owner (16.10) and are settled before
Phase 2's properties and catalog are designed. A reference copy, if the owner
provides one, is kept outside the repository (it is public) and is never
described in it.

The spec says of this case that the export format is built backwards from
that sheet "before anything is coded". Phase 1 is coded first all the same,
and this is why that is safe: Phase 1 stores only sheets, calibrations and
bare geometry, `Run.props` is `null`, and nothing in Phase 1 names a
material, a size, an item or an export column, so no answer about the export
can change a file Phase 1 writes. No Phase 2 code is written before it is
settled.

### 16.6 Phase 5: the rest of the catalog

| Spec feature (phase) | Where it lands | Notes |
|---|---|---|
| More materials: PVC and CPVC (pressure and DWV), 304 and 316 stainless, cast iron hub and no-hub, Uponor, PEX (5) | Catalog data + derive rules | Data, not code (16.2, catalog row). The joint counts of these families are in 16.3 (flange row). |
| DWV branch pick window; short-turn or long-sweep turns (5) | The optional per-instance fitting choice on the joining vertex (16.2) and on the corner vertex (16.3); the two DWV job defaults (16.3) | Empty means "follow the job default". The last choice is remembered in `settings.json` (section 6). |
| Job-default templates (5) | The job-defaults folder of 16.3 (Job defaults carried forward) | The same named, versioned files. Phase 5 adds saving a project's defaults under a name and the choice among several when a project is created. |

### 16.7 Outside the five phases

None of these is built before the owner asks for it or evidence calls for
it.

Project files:

| Feature (when) | Where it lands | Notes |
|---|---|---|
| Choose the projects folder (after the owner's answer) | `settings.json` `libraryRoot` + main's own folder picker | Never moves existing projects by itself. Main issues handles for the folders it finds there, as now (section 12). |
| Rename a project's folder too (only if the owner wants it) | Main process, best effort, when the project is closed | Never while the project is open; a failure leaves the old folder name and says nothing is lost. The project's `lastOpened` entry (section 7) moves with the folder. |
| Restore an earlier version (after the owner's answer) | Command on Home or the project screen, over `backups\` | Puts the chosen backup in place through the atomic save after keeping the current file as a backup; names backups by date and time in plain words. Until then restoring is by hand (section 7, Backups). |
| Job open on two computers (only if the owner says they do this) | `project.lock` in the project folder: computer, user, process, time, refreshed every minute | A fresh lock from another computer offers a read-only view; a stale one is taken over. The overwrite guard of section 7 stays either way. When built, `project.lock` joins the list of files the program makes (section 7). |
| Clean-up of unused drawing files (later, only if disk space matters) | Main process | May delete a file in `sources\` only if no `project.json`, `.bak`, `backups\*` or set-aside file references it and all of them were read successfully. Never after a fallback open, a newer-version refusal or a conflict. To the Recycle Bin. Never edits the document. The same clean-up, under the same conditions, is the only thing that may remove a thumbnail in `thumbs\` that no sheet refers to (8.9 leaves those of a stopped import in place). |
| Repair a refused project file (later) | `core/projectFile.ts` gains an optional `problems: { path, problem }[]` on INVALID results; a repair command in the main process | Works only on a `project.unreadable-*` copy (section 7). Drops the smallest whole entities that break a rule, never a calibration without saying so, lists every drop, and writes the result as a new project for the user to check. |

Measuring and scope:

| Feature (when) | Where it lands | Notes |
|---|---|---|
| Different scale across and up and down a sheet (only if real sheets need it) | `Calibration` gains an optional second pair of points and distance; `distanceFt` converts each segment through both | Decided from A13 results and the owner's answer; schema bump. Until then every pixel-to-feet conversion goes through `distanceFt(sheet, a, b)` (section 5). |
| Part of a sheet at another scale; diagrams not to scale (only if the owner needs them) | `distanceFt(sheet, a, b)` looks up an area's own calibration by position | Phase 1: add the page again as its own sheet (8.9). Not to scale: no footage is measured there; how such runs are counted is the owner's call. Schema bump when built. |
| Copy a scale from another sheet (not in the spec; only if the owner asks) | A new command that writes a `Calibration` on the target sheet | Allowed only between sheets with equal `widthPx`/`heightPx` and equal render scale (`pxPerPoint`, or `pxPerInch` for images). The copy records where it came from (an optional, additive field), and the program asks for one check measurement on each sheet. The spec's rule stands: every sheet carries its own scale. |
| Mark a sheet finished (not in the spec; only if the owner asks) | One optional boolean on `Sheet`, set by an undoable command | Additive; shown as a mark in the rail. |
| Insulation (open decision 6; phase not set) | Not designed | Waits on the owner (16.10); the answer is needed before `Run.props` and the toolbar are designed in Phase 2. If it is wanted and normally set per system, it is a default on the System record with optional per-run exceptions, and derive emits insulation lines from pipe lines. Nothing in Phase 1 depends on it. |
| Equipment, fixtures, sleeves, penetrations, core drilling (open decisions 7 and 8) | Items of new catalog types (16.3) | No model change: an item is a type key plus the attributes its type declares. Whether they are counted here waits on the owner (16.10). |
| Printable markup of the takeoff (open decision 9) | `renderRegion` + `drawGeometry` (8.15, 9.15) | Not in the five phases. Nothing in Phase 1 has to change for it. |
| Other estimators using the program (open decision 2) | Job defaults as files beside the projects folder (16.3); where an editable catalog lives (16.2); the lock in the table above | Phase 1 assumes one user on one PC. |

### 16.8 Rules for references (from Phase 2)

Connections, and anything attached to pipe, point at vertex ids. They never
point at run ids, segment numbers or distances, and each position is stored
once.

1. A segment is identified by the id of the vertex that starts it.
2. Deleting a middle segment (Phase 4): the part holding the first vertex
   keeps the run's id and number; the rest becomes a new run with the same
   properties; no vertex id changes.
3. Every command that removes or splits a target states what happens to
   whatever pointed at it (joins, attached items), in the same undo step.
4. Copy and paste give every copied object a new id and cut every reference
   that leaves the copied set (spec: pasted items do not auto-connect).
5. Phase 1 rule, already true of `RunHit` (9.10): code outside `src/core`
   never identifies a vertex or segment by its array position and never keeps
   a vertex object across a store change; it keeps ids.

### 16.9 Validity, order and numbering in later phases

**Validity.** References between objects of the document (a join, an item's
anchor, a run's system) become validity rules in the phase that adds them.
Every command that removes or splits a target says, in the same undo step,
what happens to whatever pointed at it (16.8 rule 3). The store's check
(section 6) refuses a command that would leave a reference dangling. A
catalog key is never a validity rule: a key the current catalog does not know
is kept, shown as an unknown type and counted on its own line. It is never
dropped and is never a reason to refuse opening or saving a file (spec,
"Catalog versioning").

**Order and numbering.** Rows of every export and list are ordered by sheet
order, then run number (section 4), never by map key order. Placed items
(Phase 3) get numbers the same way. Deleting a middle segment (Phase 4)
leaves the first part with the run's number, and the new run takes the
sheet's next number.

### 16.10 Waiting on the owner

One line per open decision that the design cannot settle alone: the topic,
the default the design assumes until they answer, and what the answer blocks.
"Open decision N" is the numbering of the spec's own list.

| Topic | Default assumed until they answer | Blocks |
|---|---|---|
| How programs get onto the owner's work PC (install route) | The unsigned per-user installer (section 15) | Handing over the bare slice |
| Whether a scale is ever set from an inches-only dimension (how lengths are typed is **answered**, 2026-12-18: the owner types feet and inches; a typed decimal is accepted as decimal feet; everything is shown in feet and inches; section 5) | A bare number is feet, with the hint of section 5 | End of Phase 1; best known before the bare slice is handed over, because the slice already reads typed lengths |
| Real scanned sheets to test on, and the tolerance the owner accepts (A13) | 0.25 % or 1 inch, whichever is larger (provisional; `DIRECTION.md`) | End of Phase 1 |
| Where job files are kept, and whether a job is ever open on two computers | One default projects folder on this PC; no OneDrive label, no notice about foreign project files, no lock file (sections 7 and 11) | End of Phase 1 (label, notice); the folder choice and the lock of 16.7 |
| Whether the printed scale is asked for at calibration, and which scale to show for a reduced print | Only the scale worked out from the file's page size is shown (section 5) | End of Phase 1 |
| How bid sets arrive and how much of a set is used | Every page of a file is added; no page chooser, no hover preview (16.1) | Nothing in Phase 1; decides how soon those two come |
| One-letter keys for tools | Kept (section 10) | End of Phase 1 |
| Whether anything left out of the Phase 1 screens is needed to judge lengths | Nothing is; 16.1 stays as it is | End of Phase 1 |
| How far back backups must reach, and whether a Restore command is wanted | The constants of section 7 (Backups); restoring by hand | Phase 2 (the Restore row of 16.7) |
| What Open and Save As are for; archive or delete; whether a folder follows a rename | Save As is Duplicate; Archive, with Delete only for archived projects; the folder keeps its name (16.1, 16.7) | Phase 2 |
| Enlarged plans at another scale and diagrams not to scale; counted items on a sheet with no scale | The page is added again as its own sheet; no footage off a diagram not to scale; V7 covers runs only (16.3, 16.7) | Phase 2 (scale by area); Phase 3 (items) |
| Continuing an old line while the toolbar shows other properties | A new run with the toolbar's properties, joined at that end, as for a change mid-run (16.2) | Phase 2 |
| Whether a branch drawn toward the main and ended on it counts a tee | As the spec reads: a tee only where a run starts on another run | Phase 2 |
| Steel branch connections other than tees; tees with three sizes | A tee by catalog rule; the per-join choice stays empty (16.2) | The Phase 2 steel catalog |
| What each exported line must carry beyond the spec's columns, and how drawings are named in the export (open decision 3) | The export feeds the owner's takeoff sheet; each line keeps its sheet; the reference is the sheet name; no grouping field (16.5) | The design of Phase 2's properties and catalog; Phase 4 |
| A reference copy of the owner's takeoff sheet, and whether its item wording may be public | No copy and no wording in the repository; the wording file is loaded from the user's data folder (16.5) | The Phase 2 catalog; Phase 4 |
| Insulation (open decision 6) | Not in the model (16.7) | The design of `Run.props` and the toolbar, Phase 2 |
| Where an editable catalog lives | The bundled catalog only (16.2) | Phase 2 |
| Hanger spacing numbers (open decision 4) | The table ships empty | Phase 3 |
| Whether a hanger is an assembly (open decision 5) | One count per hanger | Phase 3 |
| Whether the export hands over hanger counts, and how lines are rounded | Hangers are counted per run and rounded up, as the spec says; export cells are unrounded (16.2, 16.5) | Phase 3 (hangers); Phase 4 (rounding) |
| Fixtures, equipment, sleeves and penetrations counted here (open decisions 7 and 8) | Not counted; items are shaped so they can be added (16.7) | Phase 3 |
| Other estimators using the program (open decision 2) | One user on one PC; job defaults as files beside the projects folder (16.3) | Phase 3 (where job defaults live) |
| Printable markup (open decision 9) | Not built; room kept (8.15) | Nothing |
| Copying a scale between sheets; a "finished" mark on a sheet | Neither is built (16.7) | Nothing |
| What this program must do that the owner's present tools do not (open decision 1) | The five phases as the spec has them | Nothing in Phase 1; it may change what later phases build |

---

## 17. Phase 1 acceptance → how each is proven

| | Acceptance | Proven by |
|---|---|---|
| A1 | Starts into a home screen, never blank | E2E smoke, both backends; packaged build |
| A2 | Create project; import PDFs/images singly and several at once; add more later; rename, delete with confirm | E2E behaviour suite |
| A3 | Smooth pan/zoom on a 36x48 in 300 DPI scan; never blank; bounded memory | Performance suite on the build machine (the frame gate of 9.12; no tile position drawn without an image, 9.13; decoded-tile bytes within the budget of 9.6) AND, on the owner's PC with one of their own large scanned sheets, items 2, 9 and 12 of the Windows checklist (section 15): pan and zoom judged smooth by the owner, the drawn lines visible at fit zoom, first open timed, the program's memory read from Task Manager before and after. Results stated separately; A3 is not met on build-machine results alone. |
| A4 | Rotation keeps geometry registered | Registration suite under all four rotations, picture and drawn run both (section 14 item 3) |
| A5 | Calibrate; scale check; recalibration reports change; undoable | Ground-truth + behaviour suites |
| A6 | Draw disabled until calibrated | Behaviour suite; command-layer unit test |
| A7 | Run drawing with live length and angle | Ground-truth suite (lengths) + behaviour suite (preview readout, dashed and solid, the three ways to end a run; section 14 item 4) |
| A8 | Measure creates nothing | Behaviour suite |
| A9 | Lengths match ground truth on skewed, sideways and reduced sheets | Ground-truth suite |
| A10 | Reopens exactly as left; readable JSON; crash-safe | Persistence suite |
| A11 | Undo/redo of every document change | Unit + behaviour suites |
| A12 | Installer produced; installs and starts on a Windows CI runner and on the owner's PC | Windows CI job (packaged smoke suite, also run against the installed copy, section 14 item 7; install/uninstall check) plus the owner-PC items of the section 15 Windows checklist; results stated separately |
| A13 | Runs drawn, and distances measured, on the owner's own scanned sheets match the written dimensions, in both directions | The `DIRECTION.md` A13 procedure, run with the installed Windows build on the owner's PC on their sheets; results note kept outside git; the owner's acceptance, which is the gate for Phase 2 (`docs/PLAN.md` Stage 5). Not in CI: the sheets stay private. |

The wording of each acceptance item is in `DIRECTION.md`; this table only
says how it is proven. A2 no longer includes reordering sheets, which comes
after Phase 1 (section 11).

**On Windows too.** The product is a Windows program. A4 to A11 are met only
when their suites have passed on the Linux build machine and on the Windows
CI runner against the packaged app (Electron backend; the unit suites on the
runner itself, since they do not start the app; item 11 of the Windows
checklist, section 15). The two results are stated separately, as for A12.
None of these suites has run on Windows yet.

**Where A12 stands** (section 15 has the detail). The first Windows CI run
happened (run 1-1). On a Windows runner the UI tests against the unpackaged
app passed (30 tests: 28 passed, 2 skipped), packaging passed, and the silent
install and uninstall passed. A path-guard unit test and one packaged-app
smoke test failed, and those two failures are not yet diagnosed. The
installed copy has not been started on any Windows machine, and nothing has
been run on the owner's PC. A12 is therefore not met on either side yet.
