# Direction — provisional decisions, and what the spikes must verify

Status: **provisional**. This file states where the build is heading so the
technical spikes test the right things. It is replaced by `docs/ARCHITECTURE.md`
once the spikes have reported. Anything marked **[VERIFY]** is a belief, not a
fact, until a spike has measured it on this machine.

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
      images, singly or in batches; add more later; rename, reorder, delete
      (with a confirm stating how many items go with it).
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
- A12 A Windows installer is produced and the installed app starts.

Angle snapping, fittings, materials, the catalog, the tally by material, and
export are **Phase 2+** and are not built now.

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
