# Build plan — Phase 1

How Phase 1 ("The canvas") gets built. Product scope is `SPEC.md`; design is
`ARCHITECTURE.md`. This file is the order of work and who owns which folder.

## Stage 0 — Evidence (finished)

Four technical spikes and, in parallel, the pure measurement core
(`src/core`) built contract-first with an independent black-box test suite,
three adversarial review lenses and a mutation check.

- The spikes are finished. Their reports are `docs/spikes/fixtures.md`,
  `docs/spikes/electron-toolchain.md`, `docs/spikes/pdf-raster.md` and
  `docs/spikes/canvas-viewer.md`. All four ran on the Linux build machine.
- The architecture was then written, reviewed by six adversarial review
  lenses (79 findings) and locked on 2026-12-18. Every finding was decided.
  The decisions are written into `ARCHITECTURE.md` and `ui-notes.md`; the
  changes they make to the core, which are not yet coded, are listed in
  `core-notes.md`, last section.
- The first Windows CI run happened (run 1-1). On a Windows runner the UI
  tests against the unpackaged app passed (30 tests: 28 passed, 2 skipped;
  one of the skipped is the positive control of the no-network test, so
  network silence is not shown on Windows yet), packaging passed, and the
  silent install and uninstall passed. A path-guard unit test and one
  packaged-app smoke test failed, and those two failures are not yet
  diagnosed. The installed copy was not started. Nothing has been run on the
  owner's PC. `ARCHITECTURE.md` section 15 has the detail.

## Stage 1 — Walking skeleton (one engineer at a time)

A thin but real end-to-end slice before anything is deepened, so integration
is proven first and every later step can run the actual app.

1a. Tooling and shell: final version pins; Electron main / preload / React
    renderer; strict CSP; `Platform` interface with both backends stubbed to
    the minimum; shared UI primitives (button, dialog, notice, context menu);
    end-to-end harness that launches either backend hermetically; a test hook;
    scripts `typecheck`, `lint`, `test`, `e2e:browser`, `e2e:electron`,
    `verify`, `dist:win`. Build output folder and ports overridable by
    environment so two engineers can run tests at once.
    **Gate before 1b: the pinned Electron.** Both spikes, raster and viewer,
    ran on Chromium 158 only; the pinned Electron 45.8.1 carries
    Chromium 156. Before 1b starts, the 1a shell re-runs their checks inside
    the pinned Electron, on the Linux build machine: of
    `docs/spikes/pdf-raster.md`, tile registration [PR Q3], the worker
    set-up off the UI thread [PR Q4] and the decode checks, plus the
    orientation-tag probe of `ARCHITECTURE.md` 8.1; of
    `docs/spikes/canvas-viewer.md`, the device-pixel, input and transform
    checks [CV B4, B6, B7]; the two input facts of `ARCHITECTURE.md` 9.11
    (unrounded pointer coordinates, click count from `mousedown.detail`);
    and the shell's start-up self-checks with the `ptk:` scheme in the
    policy (section 15). Until this run has passed, every result in
    `ARCHITECTURE.md` 8.1 and 9.1 that came from Chromium 158 stays
    UNVERIFIED on the shipped version. A result this run does not repeat
    ([PR Q1, Q2, Q5 to Q9], [CV B1, B2, B3, B5]) keeps the mark
    "Chromium 158 only" after the gate; that mark stays until a Stage 3
    suite has shown the same thing inside the pinned Electron. The
    orientation-tag probe and the two input facts are written anew as tests
    for this gate, because their scratch scripts are not in the repository.
    The outcome is written into 8.1, 9.1 and section 15, saying that it ran
    on the Linux build machine.
1b. Vertical slice (the "bare slice"): create a project → import one PDF →
    see it on the canvas with pan/zoom → calibrate (click two points, type
    the distance, see it read back, Set scale) → draw a run (click, click,
    ...; double-click, Enter or Esc ends it) → see the length of each
    segment (the live readout while drawing and the label on the committed
    segment) → close → reopen. One smoke test passes on both backends. What
    the slice contains is listed below; nothing else goes in.
    Tools in the slice: Calibrate and Draw run. Draw is disabled, with its
    message, until the sheet has a scale (the command enforces it as well).
    After Set scale the slice shows the notice "Scale set. Check it: draw a
    line along another dimension you know and read its length.", the scale
    chip reads `Scale set` (the amber `No scale` before), and Draw becomes
    the active tool; this is the spec's reference length. Naming the paper
    scale and the switch to Measure come later in Phase 1, with the
    paper-scale check and the Measure tool. Recalibrating a sheet that has
    runs shows the totals before and after in the dialog
    (`calibrationImpact`, already in the core); that spec guardrail is in
    the slice. No review decision gives the slice's notice, chip text or
    tool after Set scale; these are the default assumed.
    Wheel zoom, middle-drag and Space-drag pan are in the slice. Measure,
    Select with Delete, the Pan tool button, rotate, the Lengths panel and
    the paper-scale check are later in Phase 1. Saving and reopening is
    ahead of the spec's Phase 2; the reason is in the header of
    `ARCHITECTURE.md`. No review decision says how the smoke test reads a
    length while the Lengths panel, whose rows carry the unrounded value, is
    still to come; the default assumed is a read-only value on the test hook
    (`window.__ptk`), not a new control on screen. The label of a committed
    segment is drawn only at a zoom of `HAIRLINE_BELOW_ZOOM` or more
    (`ARCHITECTURE.md` 9.7), so the smoke test zooms in before it looks for
    a label, and the hand-over note tells the owner to zoom in on a line to
    read its length. The slice shows no total for a run of several
    segments; that comes with the Lengths panel.

**Core pass before the slice.** The core and file-format changes decided at
the architecture lock are coded and tested in `src/core` before 1b starts
(they can be done beside 1a): the slice already writes project files, and no
project file has been released, so the format changes go in while
`schemaVersion` is still 1. The exact list, wording and tests are in
`core-notes.md`, last section, under "Core pass before the slice": the new
stored fields of `ARCHITECTURE.md` section 4 (`Source.sha256`,
`Calibration.aZoom` / `bZoom`, the three `SheetRaster` fields,
`Sheet.nextRunNumber` and `Run.number`), source file names
`<sourceId>.<ext>`, `core/names.ts`, `levelSize` in `core/tiles.ts`, the core
part of the store's check (`validateProjectDoc`), and the TSDoc corrections.
The two core functions the slice itself needs, `calibrationPrecision` and
`distanceFt`, are in the same list under "Bare slice".

**What the bare slice contains.** First, the decisions marked for the slice:

- **Save and reopen** (ahead of the spec's Phase 2; reason in
  `ARCHITECTURE.md`, header). The slice writes and reopens `project.json`,
  so three small pieces are in it: (1) the tested atomic save sequence
  (`ARCHITECTURE.md` section 7); (2) saves never overlap: one save in flight
  and one waiting, the newest document replaces the waiting one, and
  `markSaved` gets the revision actually written; (3) a strict open: any
  result other than `ok` is refused with a plain message, there is no
  fallback to `.bak`, and nothing on disk is changed, so the slice can never
  write over a file it refused. Set-aside and fallback on open, the Home
  states, backup retention, the second-writer guard and rescue copies are
  later in Phase 1.
- **No path ever comes from the page.** Projects are named by an opaque
  `ProjectHandle` and files to import by an opaque `PickedFile` token, both
  issued by main; the preload exposes named functions only. Main names the
  type of an imported file from its first bytes; the page never passes an
  extension. Every id, tile name and file name the page passes that becomes
  part of a path is checked by main before the file system is touched
  (`ARCHITECTURE.md` section 12 rule 8); that is in the slice. Drops, Show
  in folder (`reveal`) and the size caps on tile and thumbnail writes are
  later in Phase 1, with the features that use them. Phase 1 has no call
  that moves or deletes a project folder; `remove` comes in Phase 2
  (`ARCHITECTURE.md` section 16).
- **Tiles and thumbnails on disk.** The slice writes and reads tiles, the
  tile manifest and the thumbnail through `Platform.tiles` and
  `Platform.thumbs`, every write through the path guard. The size, page-box
  and content checks made whenever tiles are rendered (`ARCHITECTURE.md` 8.5
  steps 2 to 4), the engine hiding the takeoff on a mismatch (9.14) and the
  start-up self-test (8.11 Q1) are in the slice, because the slice renders
  tiles whenever a set is unfinished or deleted and is tried on real
  sheets; the mismatch-path test (without its two hash cases) and the
  `wasm/` withholding test of 8.12 are slice tests. The cache's size limit
  with `retain` / `release`, deleting old recipe folders and the source
  identity check (all of 8.5 step 1: byte length and hash) are later in
  Phase 1 (`ARCHITECTURE.md` 8.8, "What is built when"; that split is the
  default assumed there).
- **Path guard.** Every write by main checks the real path of its target
  folder against the real path of its root. A path segment that is a Windows
  device name is refused, also when spaces or dots follow the name, using the
  one device-name test of `core/names.ts`. The path-guard unit tests build
  their expected paths for the platform they run on. Whether that accounts
  for the path-guard failure of CI run 1-1 is known only when the tests have
  run again on the Windows runner.
- **Names on disk.** A name on disk never comes straight from what the user
  types. The project's folder name is made by `projectFolderName`
  (`core/names.ts`) when the project is created. The imported file is copied
  under a temp name, hashed (SHA-256) while it is copied, flushed and renamed
  to `<sourceId>.<ext>` in `sources\` before `importSheets` is dispatched.
  The already-in-the-project remark is later in Phase 1.
- **Calibration precision.** The view zoom at each of the two calibration
  clicks is recorded; `calibrationPrecision` gives the non-blocking "zoom in
  closer" and "short baseline" notes; pointer positions are taken unrounded
  from the pointer event.
- **Double-click.** The second press of a double-click never adds a point: a
  press whose click count is 2 or more ends the run in progress, or drops a
  start point that has no segment yet. The click count comes from the press's
  `mousedown`.
- **Keys.** The tool letters and the other drawing keys do nothing while the
  cursor is in a text box or a dialog is open. The program has no application
  menu, so reload, close-window, developer-tools and page-zoom keys do not
  exist.

Second, small pieces of decisions whose main part is later in Phase 1. They
are in the slice because the code they sit in is written there:

- Home with the list, **New project** and click to open. In the slice Home
  lists the folders that contain `project.json`, ordered by each project
  file's `savedAt`, newest first; ordering by last opened comes with
  `settings.json`, later in Phase 1. The default projects folder is created
  when it is missing. Show in folder, the greyed cards and the footer are
  later.
- A failed save shows the persistent red `Not saved` state with its cause,
  and the save is flushed before the window closes. Retrying on a timer, the
  rescue copy, Try again and the question on close are later.
- When the window's page crashes or runs out of memory, main logs it and
  reloads the window to Home with a notice; a second launch with no window
  open creates one. The hang dialog and the crash marker are later.
- The import progress line ("Adding Bid Set.pdf: page 23 of 60"). Stop and
  progress over several files are later.
- The sheet rail in its plainest form: one item per sheet (thumbnail or
  placeholder, name, the scale mark) and click to switch. A PDF of several
  pages adds every page as a sheet (`ARCHITECTURE.md` 8.9), so the slice
  has several sheets as soon as such a file is added. A switch goes through
  the normal sheet-switch path (the active tool's `cancel()`, that sheet's
  saved view); if an undo removes the sheet on screen, a neighbouring sheet
  becomes current; and a `currentSheetId` that does not resolve on load
  falls back to the first sheet (`ARCHITECTURE.md` section 6, "Keeping the
  session in step", steps 1 and 5 and the load fallback of step 4).
  **+ Add** on the rail, the run count, rename, rotate, delete and the undo
  notice are later; until then an undo in the slice can change a sheet that
  is not on screen. No review decision covers this item; it is the default
  assumed.
- PDF files only. The empty workspace shows **Add files…** only, main's Add
  files dialog offers PDF files, and in the slice `sources.add` refuses a
  PNG, JPEG or TIFF as `'unsupported'` before it copies, with the message
  "This version can only add PDF files." Image and TIFF import
  (`ARCHITECTURE.md` 8.4, 8.9) is later in Phase 1. A file that is not
  added shows its message from the table of 8.9 in a notice; the results
  list, like drops, is later. No review decision covers this item either;
  it is the default assumed.
- Every pixel-to-feet conversion outside the core goes through `distanceFt`.
- Main's session lock-down with the request allow-list `app:`, `ptk:`,
  `blob:`, `data:` (`devtools:` only under the test switch); blocked requests
  are logged.
- The test overrides of the storage folders are honoured only when the
  program runs unpackaged or was started with the test switch.
- Chromium's own data goes under LocalAppData.
- pdf.js runs with `isEvalSupported: false` and XFA off.
- Tests: the smoke test on both backends, the fractional-click test, and the
  tests the slice decisions above name. The registration runs under display
  scale factors 1.25 and 1.5 and the UserUnit and CropBox-offset fixtures do
  not hold the slice back (Stage 3 and 4).

**The slice is shown to the owner before Stage 2 starts.** It goes with the
one-page install note of Stage 5, without the sentence about projects being
kept until the install-over test has passed. On the owner's PC the hand-over
covers items 1 to 3 of the Windows checklist (`ARCHITECTURE.md`
section 15): install, start and add a real drawing, calibrate it and draw a
run, save, end the program from Task Manager and reopen with the scale and
the run as left. If the owner has scanned sheets to hand,
acceptance A13 is tried informally on them (by drawing a run along a written
dimension and reading its length); the formal run and the gate are in
Stage 5. The install route must be known by then (Stage 5).

The slice is the first release of the project file. From this hand-over on,
`schemaVersion` 1 is frozen: a later change to a stored field needs a schema
bump and a migration (`ARCHITECTURE.md` section 4). The slice's golden file
(Stage 5, Golden files) is committed before the slice is handed over.

**Status of 1b (2026-12-19, Linux build machine only).** The two tracks are
joined: the raster service and the canvas run in the program on both
backends. `tests/e2e/slice.spec.ts` drives the slice with real mouse and
keyboard on a six-page fixture PDF (import with thumbnails, pan and zoom,
Calibrate with a typed feet-and-inches distance, runs ended by double-click
and Enter, one stopped with Esc, every length label read from the screen
against the ground truth, sheet switch, reopen; on Electron also a restart
and a SIGKILL right after a save). `tests/e2e/registration.spec.ts` shows the
drawing within 1 device pixel of the pointer at scale factors 1, 1.25 and
1.5 in the program. The golden file is `tests/golden/v1/project.json`
(test: `tests/unit/core/golden.spec.ts`). `npm run verify`, `npm run
test:canvas` and `npm run gate` pass on the build machine at commit time.

**On Windows (2026-12-19).** The Windows workflow passed every step at commit
f4c978e (type-check, lint, unit tests, end-to-end tests against the program
and against the packaged program, installer and zip). It does not generate the
fixtures, so the slice and registration specs are skipped there. One launch of
the packaged program without the test switch timed out after 60 s in an
earlier run (b64e278) and did not recur in the next two; cause unknown.

**First try on the owner's PC (2026-12-19, as the owner reported it).** The
installer from that run installed and started. A 35-page PDF of a real job
loaded as sheets; Calibrate on a 38-inch dimension worked; a check line read
correctly at 4 ft; closing and reopening kept everything. Not tried yet: ending
the program from Task Manager and reopening, installing over an earlier
version, and acceptance A13 on scanned (not CAD) sheets. The owner noticed
that runs cannot yet be given a size or a system; that is Phase 2 of the spec.

**Fixes after the first try: the screens and tools (2026-12-19, Linux build
machine only, branch `wip/p1-work`).** Built from three reviews of what an
estimator would hit: undo and redo that go to the sheet the change was on,
with a notice and Undo/Redo buttons in the top bar (core C91); "+ Add" on the
sheet rail; Space over the drawing always pans, and a press while Space is
held never adds a point (the trap: a clicked rail item or tool button kept
the keyboard, so Space pressed it); the Lengths panel (This sheet / Whole
project, a row per run, totals, a row click goes to the run); Measure (M),
which becomes the tool after Set scale; Select (V) with Delete; and small
fixes (the last tool comes back, Backspace takes back a segment, a distance
that reads back as 0'-0" is refused, the calibration request carries its
sheet, Ctrl+S, the import words in the status bar, a file named .pdf that is
not a PDF is told so). Tests: unit tests per item and
`tests/e2e/tools.spec.ts` on both backends. Not tried on Windows.

## Stage 2 — Two tracks in parallel (disjoint folders)

| Track | Steps | Owns |
|---|---|---|
| Data | D1 main process and platform backends in full (library, atomic save, backups, sources, tile cache, settings, log, close flow) → D2 Home screen (list, New, open, Show in folder), project lifecycle, sheet rail (import with progress and Stop, rename, rotate, delete) → D3 persistence tests | `src/main`, `src/preload`, `src/shared`, `src/platform`, `src/ui/home`, `src/ui/rail` |
| Canvas | C1 raster pipeline (PDF / image / TIFF → lazy tiles, off the UI thread) → C2 canvas engine (viewport, tile layer, geometry, overlay) → C3 tools and workspace UI (toolbar with the project name renamed in place, calibrate dialog, lengths panel, status bar) → C4 ground-truth tests | `src/raster`, `src/engine`, `src/ui/workspace` |

Shared files (`package.json`, build config, `src/ui/App.tsx`, `src/ui/common`)
are edited sparingly, re-read before every edit, never overwritten whole.

## Stage 3 — Integration

Wire the tracks; full end-to-end suite on both backends across the fixture
matrix (skewed, sideways, half-size, rotate-flag, JPEG, multi-page, TIFF, the
large stress sheets); registration checks at several zooms and rotations,
and under real display scale factors 1.25 and 1.5; the UserUnit and
CropBox-offset fixtures with truth (these two additions belong to the
ground-truth suites of Stage 3 and 4, not to the slice); performance run;
packaged-build smoke test. The ground-truth, registration, behaviour and
persistence suites also run in the Windows CI job against the packaged app,
the unit suites run on that runner, and the smoke suite runs there against
the installed copy (`ARCHITECTURE.md` section 14 item 7 and
section 17).

The fixture generator (`tools/fixtures`) gains these before this stage; none
of them exists yet: the page with `UserUnit` 2, the page whose CropBox is
offset, the PDF with one damaged JBIG2 strip, the images with orientation
tags 3 and 6 (JPEG, PNG, TIFF), and the TIFF variants of `ARCHITECTURE.md`
8.12.

## Stage 4 — Adversarial review and fix loop

Independent reviewers, one lens each: measurement correctness end to end;
data safety; raster correctness, memory and races; spec and UI-brief
conformance (walking the acceptance list as the user, with screenshots);
Electron security and packaging; maintainability. Every verified finding gets
a failing test first, then the fix. Repeat until a round finds nothing new.

## Stage 5 — Package and hand over

Windows installer and zip; start-up check; screenshots; source archive; and
the items below.

- **Install route.** Unsigned per-user, installed per-machine by whoever
  looks after the PC, or signed: this waits on the owner; until they answer,
  the build assumes the unsigned per-user installer. The answer is needed
  before the bare slice is handed over, because the slice is the first thing
  the owner installs.
- **Install note.** A one-page plain-words "Installing and updating Pipe
  Takeoff": which file to run (the installer, or the zip if the installer is
  blocked); what to click at the "Windows protected your PC" /
  unknown-publisher warning; that a new version is installed by running its
  installer over the old one; how to uninstall (Windows Settings, Apps);
  where projects and their backups are; where the log file is; and how to
  get an earlier version of a project back by hand:
  close Pipe Takeoff; in the project's folder, move `project.json` somewhere
  safe; copy the chosen file from `backups\` into the project folder and
  rename it `project.json`; open the project. The sentence that projects are
  kept when a new version is installed (they live in the projects folder, not
  the program folder) is written only after the install-over test has passed
  on the Windows runner. In the same way, the sentence that uninstalling
  leaves projects, settings and logs where they are is written only after
  the Windows CI install check has shown it (`ARCHITECTURE.md` section 15,
  Uninstall). The note also says: lines drawn in this version will
  open in later versions with their lengths, but they carry no material, size
  or system until a later version lets you set them. The note goes with the
  first build the owner receives, the bare slice included (the restore steps
  from the first build that writes backups).
- **Golden files.** With the bare-slice build, before the slice is handed
  over (Stage 1), take off one synthetic fixture and commit its
  `project.json` with its expected lengths to `tests/golden/v1/`: the slice
  is the first release of the project file. With the packaged Phase 1 build,
  add the other synthetic fixtures (at least one rotated sheet, one
  recalibrated sheet and one multi-page PDF) in the same way. Sources are
  not needed and are not committed. A permanent test opens these files with
  every later version.
- **A13 on real sheets, and the gate.** A13 is run with the installed Phase 1
  build on the owner's PC, on at least three of their own scanned sheets, by
  the owner or with them. If the owner also provides scans for the build
  machine, those runs are reported separately and do not replace the run on
  their PC. The sheets and the results note stay outside the repository. No
  Phase 2 work starts, the design of `Run.props` and the catalog included,
  until the owner has accepted the A13 results: this is the spec's rule that
  no phase starts until the one before works on a real sheet.
- **Windows checklist.** Run the Windows checklist of `ARCHITECTURE.md`
  section 15; items marked PC are done with the owner on their computer, and
  the hand-over list says which items ran where.
- **One explicit list of what was and was not verified.** Each item says
  where it ran: the Linux build machine, a Windows CI runner, or the owner's
  PC. The list is made of:
  - the "What these suites prove, and what they do not" list of
    `ARCHITECTURE.md` section 14, and the A13 results;
  - the results of the Windows checklist, item by item;
  - the atomic save, which is listed as not verified, until each case has
    been run, for: Defender real-time protection on, a OneDrive-synced
    folder, a Windows 10/11 PC, and a power cut. The Windows CI job makes
    one attempt to turn Defender
    real-time protection on and remove the exclusions; its runner-info step
    records whether that worked. The save kill test and the first-open
    timing of the largest fixture both run under it. If Defender cannot be
    turned on there, both go to the owner-PC items of the checklist. The
    outcome is recorded either way.
