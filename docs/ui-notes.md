# UI brief — Phase 1

Companion to `ARCHITECTURE.md` sections 10 and 11. The user is an estimator,
not a software person, working fast on a Windows desktop with a mouse (wheel +
middle button) and usually a large monitor. The program should feel like a
calm, sturdy desktop tool: nothing decorative, nothing that moves unless they
moved it, every state visible at a glance.

Words on screen follow the spec's vocabulary: project, sheet, scale,
calibrate, run, segment. No development terms ("Phase 1", "tile", "raster")
anywhere in the interface. One vocabulary for scale: the state is always
"Scale" or "No scale"; the action is always "Calibrate".

This brief describes Phase 1 as a whole. What the bare slice contains is the
list in `PLAN.md` stage 1b, and nothing else goes in. A piece marked "bare
slice" below is in the slice, and a piece marked "later in Phase 1" is not.
A piece with no mark belongs to Phase 1 as a whole and is in the slice only
if the `PLAN.md` list names it. What is left out of Phase 1 on purpose is
listed in "Not in Phase 1" near the end.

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

The bare slice has the list, **New project** and click to open. The menu,
the greyed cards and the footer are later in Phase 1. In the slice the list
is ordered by when each project was last saved, newest first; the order by
last opened comes later in Phase 1 (`ARCHITECTURE.md` section 11).

- Header: app name; primary button **New project**.
- Project cards in a grid, most recently opened first (the spec's "recently
  opened projects on the start screen"). Each card is a large button:
  thumbnail of the first sheet (placeholder icon if none), project name, job
  number, "Opened 3 days ago", sheet count. Click opens straight into the
  drawing on the sheet it was left on. The thumbnail is shown turned the way
  the sheet is rotated (later in Phase 1, with Rotate).
- Right-click or the ⋯ button: Open, Show in folder. (Rename from Home,
  Duplicate and Archive come in Phase 2; there is no Delete on Home, so
  nothing on Home moves or deletes a project folder.)
- A project that cannot be opened stays on the list as a greyed card with one
  sentence, in the words of `ARCHITECTURE.md` section 7 (Opening): "This
  project was saved by Pipe Takeoff 1.4.0. This is 1.2.0. Install that
  version or newer to open it." or "This project cannot be opened:
  <problem>. Nothing has been deleted.", and Show in folder. Home shows two
  states only, "opens" and "cannot open: <reason>", worked out from
  `project.json` alone. A greyed card can still be clicked, and its menu
  still has Open: the program then tries the previous save, so a project
  whose previous save is good opens. A project that opens from its previous
  save says so in a notice when it is opened, not on its card. (Later in Phase 1. In the bare slice a project
  whose file is not in order is refused with a plain message and nothing on
  disk is changed.)
- Saving: there is no Save button. Every change is saved within seconds,
  Ctrl+S saves at once, and the top bar always shows the save state. This is
  the spec's "Save". Opening a project is clicking its card (the spec's
  "Open").
- Footer: "Projects are stored in <path>" with **Open folder**. If the folder
  cannot be reached, the list area shows that message with **Retry** instead
  of the empty state (later in Phase 1). Marking a projects folder that is
  inside OneDrive waits on the owner; until they say where their files live,
  no such label is shown.
- Empty state (never a blank window): one sentence on what to do —
  "Create a project, then add your drawing PDFs" — and the same New project
  button, large.

**New project dialog**: Name (required), Job number (optional). Create opens
the workspace with a large drop zone in the canvas area: "Drop PDF or image
files here" plus **Add files…**. (Bare slice: **Add files…** only, and PDF
files only; the drop wording and image files are later in Phase 1.)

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
- "← Projects" returns to Home once the save has finished; if it cannot
  finish, it asks first. (The question is later in Phase 1; the bare slice
  flushes the save before it leaves.)
- Project name (click to rename). The name is edited in place; Enter applies
  it and Esc leaves it as it was. It is an ordinary change to the project
  (the `updateProjectInfo` command): undoable and saved like any other.
  Renaming changes the name shown, never the folder on disk. (Renaming is
  later in Phase 1; the bare slice only shows the name.) The Project info
  dialog (taken off by, notes) is not in Phase 1.
- Save state, always visible: `✓ Saved`, `Saving…`, or a red `Not saved —
  <short cause>` (e.g. "disk full", "file in use by another program,
  retrying") that stays until a save succeeds; clicking it shows the full
  reason, where the rescue copy is, and Try again. (The bare slice already
  shows the red `Not saved — <short cause>`. Retrying on a timer, the rescue
  copy and Try again are later in Phase 1.)
- Tools as one segmented control, each with icon + label + shortcut in the
  tooltip. Draw is visibly disabled on an uncalibrated sheet and its tooltip
  says why: "Calibrate this sheet first (C)". Pressing `D` on an uncalibrated
  sheet shows the same message in the status bar and flashes the scale chip.
  (Bare slice: Calibrate and Draw, with Draw disabled until the sheet has a
  scale. Select, Pan and Measure are later in Phase 1.)
- Keys: the tool letters and Delete, Backspace, F, R, + and − do nothing
  while the cursor is in a text box or a dialog is open. In a text box,
  Ctrl+Z undoes typing, not drawing. (Bare slice.)
- Rotate (90° clockwise; Shift = counter-clockwise), Fit, zoom − / % / +.
  (These buttons are later in Phase 1; the bare slice zooms with the wheel.)
- Undo / Redo with the action name in the tooltip ("Undo Draw run"). (The
  buttons are later in Phase 1.)
- Scale chip, right-aligned. When calibrated: `Scale ≈ 1/8" = 1'-0"`,
  followed by the muted detail when there is one (`1.9 % off`; the detail is
  optional and is dropped if Phase 1 runs long), or `Scale set (paper scale
  unknown)` when the file gives no reliable paper size. Tooltip: what was
  typed and when ("Calibrated from 40' 6" on 17 Dec 2026") and where the
  paper scale comes from ("at this PDF's page size" or "from the 300 dpi
  stated in the image file"). When not calibrated: an amber `No scale`.
  Click: starts the Calibrate tool. (Bare slice: the chip reads `Scale set`
  on a calibrated sheet and the amber `No scale` on one that is not, and a
  click starts the Calibrate tool. The scale name `≈ 1/8" = 1'-0"`, the
  detail, the tooltip and the "paper scale unknown" wording are later in
  Phase 1, with the paper-scale check.)

**Sheet rail (left)**
- "Sheets (12)" and **+ Add** (opens the file picker; several files can be
  picked at once). Dropping files anywhere on the window also imports them.
  A dropped folder is not opened; the import results say "Select the files
  inside the folder and add those." (Later in Phase 1; the bare slice adds
  its PDF from the empty workspace.)
- One item per sheet: thumbnail, name, and a state mark — green tick when
  calibrated, amber "No scale" when not — plus the run count when it has any.
  Current sheet highlighted with the accent colour. The thumbnail is shown
  turned by the sheet's rotation (a quarter-turn of the stored image; the
  stored file is never rewritten; later in Phase 1, with Rotate). (Bare
  slice: thumbnail, name, the scale mark and click to switch; a PDF of
  several pages gives one item per page. The run count is later in
  Phase 1.)
- Rename: double-click the name or F2. Right-click: Rename, Rotate, Delete….
  (Later in Phase 1, like the Delete confirm below.)
- Delete confirms and states what goes with it: "Delete P-102? 6 runs
  (212 ft) drawn on it will be deleted too. Ctrl+Z brings them back."
- While a newly imported sheet has no thumbnail yet it shows a neutral
  placeholder with the sheet name — never an empty box. (Bare slice.)
- While drawings are being added: a line at the top of the rail, "Adding Bid
  Set.pdf: page 23 of 60" (plus "file 2 of 5" when several), a thin progress
  bar and **Stop**. The status bar shows the same words. A file's sheets
  appear when that file is finished. Stop keeps the sheets of files already
  added and adds nothing from the unfinished file. Going back to Projects or
  closing the window meanwhile asks first: "Adding drawings is not finished
  (12 of 40 files added). Stop now? Sheets already added are kept." (The bare
  slice shows only the progress line; Stop, progress over several files and
  the question are later in Phase 1.)

**Canvas**
- Wheel zooms about the cursor; middle-drag and Space+drag pan; these work in
  every tool.
- Cursor: crosshair in Calibrate, Draw and Measure; arrow in Select; hand in
  Pan (closed hand while dragging).
- A small readout next to the cursor while drawing/measuring/calibrating:
  length in feet-and-inches and the angle, e.g. `24'-6"  90°`. While drawing
  a run the angle is the turn off the previous segment (0° is straight on);
  for a first segment, and for Measure and Calibrate, it is the angle from
  the horizontal of the sheet as it is shown (`ARCHITECTURE.md` section 10,
  Draw run step 2).
- When a sheet is still sharpening, it is shown at the best quality available
  and the status bar says so. It is never blank and never blocks clicking.
- A sheet whose source file is not found shows a centred message naming the
  file. One whose file exists but cannot be read says so, with the reason
  and the OneDrive hint (`ARCHITECTURE.md` section 13); it is never called
  missing. Runs still draw in both cases. (Later in Phase 1.)

**Lengths panel (right)** (later in Phase 1)
- Toggle: This sheet | Whole project.
- This sheet: one row per run — "Run 3" (the run's stored number: it never
  changes and is never reused on that sheet, so deleting Run 2 leaves Run 3
  as Run 3; stored ids are never shown), segment count, length as `42'-6"`
  (feet and inches only; decimal feet are never shown). Clicking a row highlights the run on the canvas, whatever
  tool is active, and the highlight stays until another row is clicked, the
  same row is clicked again or the sheet changes; it does not change the
  selection or the tool. Hovering a row highlights its run only while the
  pointer is on the row. (How long a click's highlight stays is the default
  assumed; no review decision gives it.)
  Footer: total length and run count. Under the total, a muted line: "Rows
  are rounded to the inch; the total is the exact sum."
- Whole project: one group per sheet with its subtotal, then the project
  total. Sheets with runs but no scale cannot exist (the Draw tool is
  disabled), so every row has a length.
- A sheet whose takeoff is hidden because its drawing changed
  (`ARCHITECTURE.md` 8.5) keeps its rows and stays in every total. Its
  subtotal and the project total are marked: "includes 6 runs on P-102 that
  are not shown because the drawing changed". Nothing is dropped and nothing
  is counted silently.
- Empty: "Nothing drawn on this sheet yet."

**Status bar**
- Left: one plain sentence for what the active tool expects next, e.g.
  Calibrate: "Click one end of a long dimension you can read (one running
  straight across or straight up and down is best)" → "Click the other end" ;
  Draw: "Click to start a run" → "Click to add a segment · double-click or
  Enter to finish · Esc to stop".
- Cursor position in feet and inches from the sheet's top-left once calibrated.
- Zoom percent. Sharpening progress for the open sheet when in progress.

## Dialogs and notices

- **Calibrate distance**: opens after the second click, near the line without
  covering it. Field label "Real distance between the two points"; placeholder
  `e.g. 40' 6"  or  40-6`  (a decimal such as `40.5` is also accepted, as
  decimal feet); below it the live reading
  `= 40'-6"` (feet and inches only: the owner decided on 2026-12-18 that
  decimal feet are never shown; a typed `40.5` reads back as `= 40'-6"`,
  `ARCHITECTURE.md` section 5) or the reason it cannot be read. The live reading is
  in larger type than the input. In order below it:
  - When `parseHint` gives a hint, a muted line (`cal-parse-hint`): "Read as
    10'-1 5/16". If you meant 10 ft 11 in, type 10-11." Enter still
    applies what the live reading shows. (Later in Phase 1.)
  - A muted line: "This scale applies to everything on this sheet. For an
    enlarged plan drawn at another scale, add the page again as its own sheet
    and calibrate that sheet."
  - If the sheet has runs: "14 runs on this sheet total 612'-4" now. With
    this scale they total 598'-10" (−2.2 %)." (Bare slice.)
  - If `calibrationPrecision` warns, an amber note. Zoomed out: "Zoom in
    closer on each end: at this zoom a one-pixel slip at each end can change
    every length by about 0.9 %." (`cal-zoom-warning`; the estimate is filled
    in, one decimal). Short baseline: "Short baseline — small click errors
    are magnified. A longer dimension gives a better scale."
    (`cal-short-baseline`). Neither blocks. (Bare slice.)

  Buttons: **Set scale** (default, Enter) and Cancel (Esc).
- After setting the scale, a notice: "Scale set: ≈ 1/8" = 1'-0" at this
  file's page size (1.9 % off). If the sheet says a different scale, the set
  may have been printed at another size, which is fine because your
  calibration is what counts, or the dimension or a click may be wrong. Check
  it: measure another dimension you know that runs the other way from the one
  you used." The deviation part is omitted when there is no detail. Without a
  reliable paper size: "Scale set. This file does not give a reliable paper
  size, so the scale cannot be named. Check it: measure another dimension you
  know that runs the other way from the one you used." The closing sentence
  is fixed text; it is not worked out from the direction of the calibration
  line. The notice has an Undo link, stays until closed or until the next
  click on the sheet (not the six-second fade), and the Measure tool becomes
  active. (Bare slice: there is no Measure tool and no paper-scale check
  yet, so the notice text and the tool that becomes active are as `PLAN.md`
  stage 1b says; the Undo link and how long the notice stays are as here.
  The wording above is later in Phase 1, with the paper-scale check and
  Measure.)
- **After undo or redo**: one notice format, "Undid <action> on <sheet name>"
  or "Redid <action> on <sheet name>", for example "Undid Draw run on P-102".
  <action> is the command's label, the same words as in the Undo tooltip.
  When several sheets were touched, the sheet named is the first of them in
  sheet order. When no sheet was involved, or none of the sheets it touched
  exists any more, the notice is "Undid <action>". It is shown whenever the
  change was not on the sheet that was open, including when the view switched
  to that sheet (`ARCHITECTURE.md` section 6, "Keeping the session in step").
  (Later in Phase 1.)
- **Import results**: shown when something did not import, or was added with
  a remark or a note (`ARCHITECTURE.md` 8.9, Notes on imported sheets); one
  line per file with the reason in plain words
  (password-protected, damaged, not a drawing file). Further lines:
  - A dropped folder: "Select the files inside the folder and add those."
  - A dropped file on a network location: "This file is on a network
    location. Use Add files… to add it."
  - A file that is already in the project is added again, with a remark:
    "This file was already in the project (sheets M-101 to M-104). Its pages
    were added again as new sheets. Undo if that was a mistake." Each file is
    its own undo step, so Ctrl+Z removes it. The workspace adds this remark,
    because it holds the document; the import itself only reports the file's
    result (`ARCHITECTURE.md` 8.9).
  - Any other error: "This file could not be added: <message>." with Copy
    details.

  A batch in which every file was added with no remark and no note shows
  only the notice "12 sheets added."

  (Drops and the already-added remark are later in Phase 1. The bare slice
  has no results list: a file that is not added shows its message in a
  notice, `PLAN.md` stage 1b.)
- Unexpected error: "Something went wrong" with the message, **Copy
  details**, and where the log file is. The app keeps running if it can.
- Notices appear bottom-centre and fade after about six seconds unless they
  carry an error or say otherwise above.

## Not in Phase 1

Left out of Phase 1 on purpose. Each can be added later without changing
project files:

- Home: search and sort, Duplicate (which the design reads as the spec's
  Save As; what Save As is for waits on the owner), Rename from Home, Archive,
  Delete, Open from another folder (see Home screen). Their rules are in
  `ARCHITECTURE.md` section 16.
- Sheet rail: drag to reorder, selecting several sheets, adding a whole
  folder, a larger preview on hover, and choosing pages at import.
- The Project info dialog.
- Drawing the stored calibration line while the Calibrate tool is active on a
  calibrated sheet: deferred until the owner asks for it.
- A command to bring back a backup: in Phase 1 this is a by-hand step
  explained in the install note.

The test ids `home-search` and `add-folder` are reserved for these; they are
not on screen in Phase 1.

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
`lengths-row` (+ `data-run-id`, `data-run-number`, `data-length-ft`),
`lengths-total` (+ `data-total-ft`), `status-hint`, `status-cursor`,
`status-raster`, `cal-dialog`, `cal-distance-input`, `cal-parse-echo`,
`cal-parse-hint`, `cal-impact`, `cal-zoom-warning`, `cal-short-baseline`,
`cal-apply`, `cal-cancel`, `confirm-dialog`, `confirm-ok`, `confirm-cancel`,
`notice`, `import-results`, `import-progress`, `import-stop`, `error-dialog`.

`project-name` is the project name in the top bar, which is also the control
that renames the project in place. `home-search` and `add-folder` are
reserved (see "Not in Phase 1").

Added at the architecture lock for the Home pieces that are later in Phase 1
(no review decision named them; they are named here so that the tests of
those pieces have something stable to use): `project-card` also carries
`data-status` (`opens` or `cannot-open`); `project-menu`,
`project-menu-open`, `project-menu-show-in-folder`; `home-library-path`,
`home-open-folder`, `home-retry`. `lengths-hidden-note` is the mark on a
total that includes runs of a sheet whose takeoff is hidden.

Added in Stage 1a (the shell) for pieces the list above did not name:
`boot` (the "Starting Pipe Takeoff…" line of the page before the program has
started) and `boot-failed`; `app`; `home-loading`, `home-empty`,
`home-empty-new-project`, `home-projects`, `home-list-failed`;
`new-project-dialog`, `new-project-cancel`; `top-bar`, `status-bar`;
`notice-host`, `notice-close`, and `notice` carries `data-kind` (`info` or
`error`); in the error dialog `error-message`, `error-details`,
`error-log-location`, `error-copy-details`, `error-copy-result`,
`error-close`; `error-screen` and `error-screen-back` (what an error boundary
shows in place of a region that failed). Ids that start with `controls-`
belong to the test screen of the shared controls (`src/ui/dev`), which only
the test hook can show.

Added in Stage 1b (the bare slice, data track): `save-status` carries
`data-state` (`saved`, `saving` or `not-saved`); `browser-file-input` is the
file input that plays main's Add files dialog on the browser backend only
(tests and previews; it is never in the program).

Added in Stage 1b (the bare slice, the screens without the canvas):

- `workspace` carries `data-current-sheet` (the id of the sheet on screen;
  empty when there is none) and `data-tool` (`calibrate` or `draw`).
- `canvas-stage` is the empty element inside `canvas-host` that the canvas is
  mounted in. It is there only while the project has a sheet; without one
  `canvas-host` holds `drop-zone` and `add-files`.
- `status-zoom` (+ `data-zoom`, the unrounded zoom) is the zoom percent in the
  status bar, where the bare slice shows it. `zoom-percent` stays reserved
  for the control in the top bar, which is later in Phase 1.
- `tool-calibrate` and `tool-draw` carry `aria-pressed`; a tool that cannot be
  chosen carries `aria-disabled="true"` and is still clickable, so that the
  click can say why.
- `scale-chip` carries `data-calibrated` (`true` or `false`) and `data-flash`
  (a count that goes up each time Draw is refused for want of a scale).
- Inside a `sheet-item`: `sheet-thumb` (the thumbnail image),
  `sheet-placeholder` (what stands in for it) and `sheet-scale-mark`. The
  current item carries `aria-current="true"`.
- Inside a `notice`: `notice-text` (the words) and `notice-action` (the link,
  such as Undo after Set scale). `notice` carries `data-kind` (`info` or
  `error`).
- `cal-parse-echo` carries `data-state` (`empty`, `ok` or `refused`) and, when
  the text can be read, `data-feet` (the unrounded feet). `cal-impact`
  carries `data-run-count`, `data-before-ft` and, when the typed distance can
  be read, `data-after-ft` and `data-change-pct`. `cal-zoom-warning` carries
  `data-estimated-error-pct`.

Numeric `data-*` attributes carry the **unrounded** value so tests can check
accuracy without parsing display text.

Added after the owner's first try (the screens and tools fixes):

- `workspace` `data-tool` is now `select`, `calibrate`, `draw` or `measure`;
  `tool-select` and `tool-measure` are in the tool bar (`tool-pan` stays
  reserved: there is no Pan tool; Space or the middle button pans).
- `btn-undo` and `btn-redo` carry `data-label`, the words of their tooltip
  ("Undo Draw run", "Undo Delete runs (P-102)" when the change is on another
  sheet, "Nothing to undo"); they are `disabled` when there is nothing to do.
- `add-sheets` is "+ Add" on the sheet rail heading, there whenever a project
  is open (disabled while an import runs).
- Inside a `sheet-item`: `sheet-run-count` (+ `data-run-count`) when the
  sheet has runs.
- `status-measure` (+ `data-kind` `length` or `no-scale`, and for a length
  `data-length-ft`, unrounded) is what Measure reads; `status-import` repeats
  the import progress words in the status bar.
- In the Lengths panel: `lengths-panel` carries `data-scope` (`sheet` or
  `project`); the scope buttons carry `aria-pressed`; `lengths-empty` is the
  text when there is nothing drawn; `lengths-group` (+ `data-sheet-id`) holds
  the rows of one sheet, and in the project scope `lengths-subtotal`
  (+ `data-sheet-id`, `data-total-ft`) heads it; `lengths-row` also carries
  `data-sheet-id`, `data-selected` (`true` when the run is selected) and
  `aria-pressed` (true when the row's run is highlighted); inside it
  `lengths-row-length` is the rounded length; `lengths-total` also carries
  `data-run-count`; `lengths-problem` is shown instead of the rows if the
  lengths cannot be worked out.

Added later in Phase 1 for the question before leaving with unsaved changes
(`ARCHITECTURE.md` section 6): `unsaved-dialog`; `unsaved-message` (the
sentence, + `data-leaving`, `window` or `project`, and `data-trying`);
`unsaved-try-again` (the default button), `unsaved-close-anyway`,
`unsaved-stay` (also Esc). The page never holds the rescue copy's path: the
question names the file and says it is in Pipe Takeoff's rescue folder, next
to its log files; the log names the full path.
