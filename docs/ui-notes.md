# UI brief — Phase 1

Companion to `ARCHITECTURE.md` sections 10 and 11. The user is an estimator,
not a software person, working fast on a Windows desktop with a mouse (wheel +
middle button) and usually a large monitor. The program should feel like a
calm, sturdy desktop tool: nothing decorative, nothing that moves unless he
moved it, every state visible at a glance.

Words on screen follow the spec's vocabulary: project, sheet, scale,
calibrate, run, segment. No development terms ("Phase 1", "tile", "raster")
anywhere in the interface.

## Look

- Font: `"Segoe UI Variable", "Segoe UI", system-ui, sans-serif`, 13 px base.
  Numbers that the user compares (lengths, totals) use tabular figures.
- Chrome: background `#f3f4f6`, panels `#ffffff`, borders `#d9dce1`, text
  `#1f2328`, muted text `#656d76`, accent `#2563eb`, danger `#c62828`,
  warning text `#92400e` on `#fff7e6`.
- Canvas surround: `#3a3f47`; the sheet sits on it with a soft shadow.
- Takeoff colours (must read on black-and-white linework):
  runs `#e11d8f` (2.5 px solid; preview dashed 6-4), selected run adds a
  5 px `#2563eb` halo; calibration line `#f59e0b`; measure line `#0d9488`.
- Length labels on the canvas: 12 px semibold dark text in a white pill with
  a 1 px border in the line's colour, centred on the segment, hidden when the
  segment is shorter on screen than the label.
- Buttons are 28 px tall, icons 16 px (inline SVG, bundled). Every icon
  button has a text tooltip that includes its shortcut key.
- No animation beyond a 120 ms fade on toasts and dialogs.

## Home screen

- Header: app name; primary button **New project**; search box (filters by
  name and job number as you type); sort: last opened / name / job number.
- Project cards in a grid, each a large button: thumbnail of the first sheet
  (placeholder icon if none), project name, job number, "Opened 3 days ago",
  sheet count. Click opens straight into the drawing on the sheet it was left
  on. Right-click or the ⋯ button: Open, Rename, Duplicate, Show in folder,
  Delete… (confirm; goes to the Recycle Bin).
- Footer: "Projects are stored in <path>" with **Open folder**.
- Empty state (never a blank window): one sentence on what to do —
  "Create a project, then add your drawing PDFs" — and the same New project
  button, large.

**New project dialog**: Name (required), Job number (optional). Create opens
the workspace with a large drop zone in the canvas area: "Drop PDF or image
files here" plus **Add files…** and **Add folder…**.

## Workspace

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ← Projects │ Project name │ ✓ Saved │ [Select][Pan][Calibrate][Draw][Measure] │
│            │              │         │ ⟳ Rotate  Fit  − 62% +  ↶ ↷  │ Scale ≈ … │
├───────────┬──────────────────────────────────────────────────┬───────────────┤
│ Sheets    │                                                  │ Lengths       │
│ + Add     │                                                  │ This sheet |  │
│ ┌───────┐ │                    canvas                        │ Whole project │
│ │ thumb │ │                                                  │ Run 1  42'-6" │
│ └───────┘ │                                                  │ Run 2  18'-0" │
│ P-101  ✓  │                                                  │ …             │
│ ┌───────┐ │                                                  │               │
│ │ thumb │ │                                                  │ Total 612'-4" │
│ └───────┘ │                                                  │ 14 runs       │
│ P-102  !  │                                                  │               │
├───────────┴──────────────────────────────────────────────────┴───────────────┤
│ hint for the active tool            │ x 41'-3"  y 12'-8" │ 62% │ Sharpening 43%│
└──────────────────────────────────────────────────────────────────────────────┘
```

**Top bar**
- "← Projects" returns to Home (the project is already saved).
- Project name; clicking it opens Project info (name, job number, taken off
  by, notes).
- Save state, always visible: `✓ Saved`, `Saving…`, or a red `Not saved —
  retrying` that stays until a save succeeds.
- Tools as one segmented control, each with icon + label + shortcut in the
  tooltip. Draw is visibly disabled on an uncalibrated sheet and its tooltip
  says why: "Calibrate this sheet first (C)". Pressing `D` on an uncalibrated
  sheet shows the same message in the status bar and flashes the scale chip.
- Rotate (90° clockwise; Shift = counter-clockwise), Fit, zoom − / % / +.
- Undo / Redo with the action name in the tooltip ("Undo Draw run").
- Scale chip, right-aligned: `Scale ≈ 1/8" = 1'-0"` when calibrated (click to
  recalibrate), or an amber `Not calibrated` (click starts the Calibrate
  tool).

**Sheet rail (left)**
- "Sheets (12)" and **+ Add** (Files…, Folder…). Dropping files anywhere on
  the window also imports them.
- One item per sheet: thumbnail, name, and a state mark — green tick when
  calibrated, amber "No scale" when not — plus the run count when it has any.
  Current sheet highlighted with the accent colour.
- Rename: double-click the name or F2. Reorder: drag. Select several with
  Ctrl/Shift-click. Right-click: Rename, Rotate, Delete….
- Delete confirms and states what goes with it: "Delete 2 sheets? 14 runs
  (612 ft) drawn on them will be deleted too. Ctrl+Z brings them back."
- While a newly imported sheet has no thumbnail yet it shows a neutral
  placeholder with the sheet name — never an empty box.

**Canvas**
- Wheel zooms about the cursor; middle-drag and Space+drag pan; these work in
  every tool.
- Cursor: crosshair in Calibrate, Draw and Measure; arrow in Select; hand in
  Pan (closed hand while dragging).
- A small readout next to the cursor while drawing/measuring/calibrating:
  length in feet-and-inches and the angle, e.g. `24'-6"  90°`.
- When a sheet is still sharpening, it is shown at the best quality available
  and the status bar says so. It is never blank and never blocks clicking.
- A sheet whose source file is missing shows a centred message naming the
  file; its runs still draw.

**Lengths panel (right)**
- Toggle: This sheet | Whole project.
- This sheet: one row per run — "Run 3", segment count, length as
  `42'-6"` and `42.50 ft`. Hover highlights the run on the canvas; click
  selects it. Footer: total length and run count.
- Whole project: one group per sheet with its subtotal, then the project
  total. Sheets with runs but no scale cannot exist (the Draw tool is
  disabled), so every row has a length.
- Empty: "Nothing drawn on this sheet yet."

**Status bar**
- Left: one plain sentence for what the active tool expects next, e.g.
  Calibrate: "Click one end of a dimension you can read" → "Click the other
  end" ; Draw: "Click to start a run" → "Click to add a segment ·
  double-click or Enter to finish · Esc to stop".
- Cursor position in feet from the sheet's top-left once calibrated.
- Zoom percent. Sharpening progress for the open sheet when in progress.

## Dialogs and notices

- **Calibrate distance**: opens after the second click, near the line without
  covering it. Field label "Real distance between the two points"; placeholder
  `e.g. 40' 6"  or  40-6  or  40.5`; below it the live reading
  `= 40'-6"  (40.50 ft)` or the reason it cannot be read. If the sheet has
  runs: "14 runs on this sheet total 612'-4" now. With this scale they total
  598'-10" (−2.2 %)." If the two points are close together: an amber note
  "Short baseline — small click errors are magnified. A longer dimension
  gives a better scale." Buttons: **Set scale** (default, Enter) and Cancel
  (Esc).
- After setting the scale: a notice "Scale set: ≈ 1/8" = 1'-0". Check it:
  measure another dimension you know." with an Undo link; the Measure tool
  becomes active.
- **Import results**: shown only if something did not import; one line per
  file with the reason in plain words (password-protected, damaged, not a
  drawing file).
- Unexpected error: "Something went wrong" with the message, **Copy
  details**, and where the log file is. The app keeps running if it can.
- Notices appear bottom-centre and fade after about six seconds unless they
  carry an error.

## Test ids

Stable `data-testid` attributes (tests depend on these; do not rename):

`home-screen`, `home-new-project`, `home-search`, `project-card`
(+ `data-project-name`), `new-project-name`, `new-project-job`,
`new-project-create`, `workspace`, `back-to-projects`, `project-name`,
`save-status`, `tool-select`, `tool-pan`, `tool-calibrate`, `tool-draw`,
`tool-measure`, `btn-rotate`, `btn-fit`, `btn-zoom-in`, `btn-zoom-out`,
`zoom-percent`, `btn-undo`, `btn-redo`, `scale-chip`, `sheet-rail`,
`sheet-item` (+ `data-sheet-id`, `data-sheet-name`, `data-calibrated`),
`add-sheets`, `add-files`, `add-folder`, `drop-zone`, `canvas-host`,
`lengths-panel`, `lengths-scope-sheet`, `lengths-scope-project`,
`lengths-row` (+ `data-run-id`, `data-length-ft`), `lengths-total`
(+ `data-total-ft`), `status-hint`, `status-cursor`, `status-raster`,
`cal-dialog`, `cal-distance-input`, `cal-parse-echo`, `cal-impact`,
`cal-short-baseline`, `cal-apply`, `cal-cancel`, `confirm-dialog`,
`confirm-ok`, `confirm-cancel`, `notice`, `import-results`, `error-dialog`.

Numeric `data-*` attributes carry the **unrounded** value so tests can check
accuracy without parsing display text.
