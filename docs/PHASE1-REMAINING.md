# What is left to finish Phase 1

Written 2026-12-19 from three independent reviews of the bare slice
(measurement, data safety, fit with the spec) after the owner's first try on
their PC. S = small, M = medium, L = large. "Owner" = needs the owner.
Items marked **[in progress]** are being built in the two fix tracks
(`wip/p1-work`: screens and tools; `wip/p1-safe`: saving safety).

## Found by the reviews (fix first)

- [in progress] Undo/redo follows its sheet, with "Undid … on <sheet>" and
  buttons (C91). Today Ctrl+Z can silently change a sheet not on screen.
- [in progress] "+ Add" on the sheet rail: no way to add files once a project
  has sheets.
- [in progress] Space+drag after clicking a rail item drops a stray Calibrate
  or Draw point.
- [in progress] Lengths panel with run, sheet and project totals (today
  lengths show only when zoomed in, and no totals).
- [in progress] Measure tool (M); the "check it" line should not become a run.
- [in progress] Select (V) and Delete a run.
- [in progress] Small: tool restored on a calibrated sheet; Backspace while
  drawing; refuse a distance that reads 0'-0"; calibration request carries its
  sheet; Ctrl+S; import progress in the status bar; wording for a .pdf that is
  not a PDF.
- [in progress] Save failures: retry, rescue copy, "Try again / Close anyway /
  Stay" on close and on leaving.
- [in progress] Close gate survives a blocked navigation; imports stopped by
  closing leave no stray files; save refuses a file too large to reopen;
  starting while the old copy closes opens a window; flush on log-off and
  shut-down; window opens maximised; the Windows CI launch flake.
- Owner question: a bare `38` reads as 38 ft. Does the owner type `38"` for an
  inch dimension? A warning for bare numbers that look like inches can be
  added (C93 today only covers 1 to 11).

## The rest of Phase 1 (from the design and the plan)

1. Core: C92 paper-scale basis, C93 parse hint, C94, C95, C96; validate on
   every command. S each.
2. Workspace: rename sheets and the project; delete a sheet with its confirm;
   rail right-click menu and run counts (M). Rotate 90° as a view (M). Pan
   tool, Fit, 100 %, zoom buttons (S). Status bar cursor position in feet and
   inches (S). Paper-scale check on the chip and notices (M). Calibrate dialog
   placement beside the line and its missing lines (S). Import: Stop, results
   list, "already in the project", notes on sheets (M). **Image and TIFF
   import (L).** Drop files on the window (M; first to cut if Phase 1 runs
   long). Missing-source placeholders (S).
3. Data safety: settings.json and "last opened" on Home (S); Home thumbnails,
   unreadable cards, footer with the projects folder (S–M); full opening rule
   with the .bak fallback (M); backups with pruning (M); "someone else changed
   the file" guard (M); hangs, crash loop, lost GPU context (M).
4. Tile cache: 2 GB limit, retain/release, old recipe folders, source identity
   check (M).
5. Tests: fixture additions (UserUnit, CropBox, damaged JBIG2, orientation
   tags, TIFF) (M); ground-truth suite over all fixtures, rotations,
   recalibration, reopen, cache rebuild (L); registration at all rotations and
   display scales (M); behaviour and persistence suites (M); performance suite
   (M).
6. Windows CI: generate the test sheets on the runner and run the accuracy and
   end-to-end suites against the packaged program (M); install-over and
   uninstall tests (M); network check and Windows path cases (S).
7. Hand-over, mostly with the owner: install note (S); on the owner's PC:
   end the program from Task Manager and reopen, install over an earlier
   version, display scaling; a large scan judged smooth; **A13 on at least
   three of the owner's scanned sheets**; the owner questions marked "End of
   Phase 1". The owner's acceptance is the gate to Phase 2.

Flag for the owner: the design moved drag-to-reorder sheets, deleting several
sheets at once, and adding a whole folder of images out of Phase 1 by its own
default. The spec lists them in the drawing library without a phase. Confirm.

## Measured on the build machine (Linux, indicative only)

Import about 0.45–0.75 s per page; first visit to a sheet 2–4 s to sharp
(a blurred picture shows at once); revisit 0.2 s; reopen of a 36-sheet project
0.85 s. Renderer memory after importing 35 scanned pages about 730 MB (not
measured with forced garbage collection; matters on an 8 GB PC).
