# Direction — provisional decisions, and what the spikes must verify

Status: **superseded by `docs/ARCHITECTURE.md`** (locked 2026-12-18). This
file stated where the build was heading so the technical spikes tested the
right things. The spikes have reported (`docs/spikes/`: `fixtures.md`,
`electron-toolchain.md`, `pdf-raster.md`, `canvas-viewer.md`), and what they
measured is in the reports and in `ARCHITECTURE.md`, which wins wherever the
two differ. This file is kept for the reasons behind the platform choice and
for the Phase 1 acceptance list below, which `ARCHITECTURE.md` section 17
repeats with how each item is proven. A **[VERIFY]** mark below is the
question as it was asked before the spikes; read the answer in the reports,
not here.

The product spec is `docs/SPEC.md`. Read it first. It wins over this file.

## The job right now

Phase 1 of the spec, "The canvas": load a scanned sheet, pan, zoom, calibrate
the scale, draw a line, see its length. No materials, no catalog, no export.
The purpose of Phase 1 is to prove that a run drawn on a real scanned sheet
measures the right length. The spec's rule is that no later phase starts until
the one before it works on a real sheet, so later-phase features are **out of
scope** — but the architecture must not block them (see "Forward
compatibility").

## Platform (the spec leaves this to us)

Target: Windows 10/11 x64, launched from a desktop icon, no browser, no
command line, no login, local files only.

Provisional choice: **Electron + TypeScript**, React for the chrome, a custom
Canvas 2D engine for the drawing surface, **pdf.js** to rasterize PDFs,
electron-builder for a per-user Windows installer.

Why not Python/Qt (the spec mentions Python is on the owner's machine):
- The build machine is a Linux cloud container. An Electron app can be
  cross-built for Windows and driven by automated tests here. A Python
  desktop executable cannot be built for Windows from Linux in any supported
  way. **[VERIFY: Electron cross-build + automated UI tests work here]**
- Electron ships its own Chromium, so what is tested here is the same engine
  that runs on the owner's machine. A quiet rendering or measuring difference
  between "tested" and "shipped" is exactly the bug the spec warns about.
- Big-image pan/zoom and PDF rendering are what a browser engine is built for.
- The owner never touches the code either way; they get an installer.
Costs accepted: ~100 MB installer, higher memory use than a native app,
unsigned installer triggers a Windows SmartScreen prompt on first run.

The renderer is written against a small `Platform` interface with two
backends:
- **Electron** (the real product): real files on disk through IPC.
- **Browser** (development, automated tests, instant preview): in-memory /
  IndexedDB storage, files picked through `<input type=file>`.
The same UI and engine code runs on both. The Electron backend is the one that
ships; the browser backend must never grow features the Electron one lacks.

## Design positions

1. **Geometry is the source of truth; nothing derived is stored.** Lengths are
   computed from vertices and the sheet's calibration every time. (Spec, "How
   the data is stored".) This rule has no exceptions.

2. **Sheet coordinates.** Every sheet has a fixed, recorded pixel grid — the
   level-0 raster. For a PDF page that grid is the page rasterized at a fixed
   base resolution recorded on the sheet (provisionally 300 DPI, capped for
   very large pages **[VERIFY cap]**). For an image it is the image's own
   pixels. All geometry is stored in these unrotated sheet pixels. Scale is a
   single number per sheet: feet per sheet pixel.

3. **Rotation is a view transform**, never baked into stored coordinates or
   into the raster. Rotating a sheet 90° cannot disturb calibration or
   geometry.

4. **Tile pyramid, built lazily.** Large scans are displayed through a tile
   pyramid (512 px tiles, level 0 = full resolution, each level half the one
   below). On import only a thumbnail and a low-resolution overview are
   rendered; high-resolution tiles are rendered on demand, visible tiles
   first, then the rest of the open sheet in the background. The viewer always
   shows the best tiles it has, never a blank sheet. **[VERIFY: pdf.js region
   rendering speed and memory on 36x48 in scans at 300 DPI; whether rendering
   can run off the UI thread]**

5. **Project folder is small and portable; tiles are a cache elsewhere.**
   - Project folder (default under `Documents\Pipe Takeoff\Projects\<name>`):
     `project.json` (readable JSON, schema-versioned), `sources/` (the
     imported PDFs and images, copied in), `thumbs/`, `backups/`.
   - Tile cache under `%LOCALAPPDATA%\Pipe Takeoff\TileCache\...` — never
     synced, safe to delete, rebuilt from `sources/` at the recorded base
     resolution, so coordinates stay valid.
   - `project.json` is written atomically (temp file, flush, rename, keep the
     previous good copy) with retries, because OneDrive and antivirus hold
     file handles on Windows.

6. **Always saved.** Every change is written shortly after it is made
   (debounced), on sheet change and on close. "Save" flushes now. Rolling
   timestamped backups cover mistakes that outlive the session's undo history.

7. **One document store, all mutations as commands, undo/redo from day one.**
   Undo is listed in Phase 4, but retrofitting it is the expensive way; the
   store carries it from the start. View state (zoom, current tool) is not
   part of undo history.

8. **Tools are small state machines** behind one interface (pointer down /
   move / up, key, draw overlay, cancel). Pan and zoom work in the middle of
   any tool — calibrating across a 100 ft dimension means clicking one end,
   panning, clicking the other.

9. **Guardrails from the spec are requirements, not polish**: an uncalibrated
   sheet cannot be drawn on; recalibration shows what changes before it is
   applied; the typed distance is echoed back parsed before it is accepted.

## Phase 1 acceptance (what "done" means)

- A1  Starts into a home screen listing projects (never a blank window).
- A2  Create a project; import a multi-page PDF (every page a sheet) and
      images, singly or several at once; add more later; rename and delete
      sheets (with a confirm stating how many items go with it). Reordering
      sheets comes after Phase 1.
- A3  Pan and zoom stay smooth on a 36x48 in sheet scanned at 300 DPI; no
      blank flashes; memory stays bounded.
- A4  Rotate a sheet in 90° steps; geometry stays registered to the image.
- A5  Calibrate: two clicks and a typed feet-and-inches distance; stored per
      sheet; resulting paper scale shown as a check; recalibration reports
      the change first; undoable.
- A6  The draw tool is disabled on an uncalibrated sheet, with a message.
- A7  Draw a run as a chain of segments: dashed preview with live length and
      angle, click commits (solid), double-click / Enter / Esc ends.
- A8  Measure tool: reports a distance without creating an item.
- A9  Accuracy: on synthetic scanned sheets with known geometry (skewed,
      sideways, reduced-size prints), measured lengths match ground truth
      within click precision — also after rotation, recalibration, and
      save → close → reopen.
- A10 A project reopens exactly as left; the project file is readable JSON;
      a crash mid-save cannot destroy it.
- A11 Undo / redo (Ctrl+Z / Ctrl+Y) covers every change to the document.
- A12 A Windows installer is produced. On a Windows CI runner it installs,
      and the installed program starts and passes the packaged smoke tests.
      On the owner's own PC it installs without an administrator, and they
      can add one of their real drawings, calibrate, draw a run, end the
      program from Task Manager and reopen it as left. What was checked on
      the runner and what only on the owner's PC are reported separately.
- A13 Real sheets: on at least three of the owner's own scanned sheets (from
      different sources where they have them), each calibrated on a long
      written dimension, at least two other written dimensions running across
      the sheet and two running up and down measure within the owner's
      tolerance. On each sheet at least one dimension across and one up and
      down are taken by drawing a run along them with the Draw tool and
      reading the run's length in the Lengths panel; at least one of those
      runs has more than one segment and follows a chain of written
      dimensions whose sum is known. The others may be taken with the
      Measure tool. The note records which tool gave each value. A13 is run
      with the installed Windows build on the owner's PC. The tolerance
      waits on the owner; until they give one the
      design assumes 0.25 % or 1 inch, whichever is larger (provisional).
      Measure between the dimension's own marks on the sheet; a miss is first
      checked against the drawing itself, since not every drawing is drawn
      exactly to its written dimensions. The sheet, dimension, written value,
      measured value and difference are recorded in a note kept with the
      sheets outside the repository (never committed), and the owner accepts
      the results before Phase 2 starts.

Angle snapping, fittings, materials, the catalog, the tally by material, and
export are **Phase 2+** and are not built now. Where this list goes beyond
the spec's Phase 1 sentence (saving and reopening, runs of several segments,
several sheets, the Measure tool, Select with Delete, undo, the Lengths
list), the header of `ARCHITECTURE.md` names each item and says why it is
built in Phase 1.

## Forward compatibility (must not be blocked)

The architecture is judged against the whole spec, not just Phase 1:
runs gain system/material/schedule/size/joining method; vertices gain
connections to other runs (tees); placed items (valves, risers, hangers);
assemblies with per-instance overrides; derived fittings recalculated on every
edit; selection, drag editing, bulk property change; area copy/paste across
sheets; per-system colour/line style/visibility; running tally grouped by
system → material → size; Excel export; catalog as a versioned data file;
job-default templates.

## What the spikes must answer

- **Fixtures**: a deterministic generator of synthetic "scanned drawing"
  files with exact ground truth, used by every later accuracy test.
- **Electron toolchain**: does build + launch + automated UI test + Windows
  cross-packaging work on this machine, with exactly which versions/config?
- **PDF rasterizing**: is pdf.js good enough on large scans in every common
  encoding, off the UI thread, with bounded memory? Numbers, not opinions.
- **Canvas viewer**: what renderer design keeps pan/zoom smooth with a tile
  pyramid plus several thousand drawn segments, including on fractional
  Windows display scaling?
