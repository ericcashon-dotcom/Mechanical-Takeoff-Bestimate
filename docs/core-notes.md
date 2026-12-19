# `src/core` — precise semantics

Companion to `ARCHITECTURE.md` sections 4–6 and 10. This file pins down the
behaviour of the pure domain core exactly enough that an implementation and an
independently written test suite must agree. Where this file and
`ARCHITECTURE.md` disagree, stop and report it; do not pick one silently.

`core` is pure TypeScript: no DOM, no Node APIs, no React, no I/O, no clock and
no randomness except through injected functions. Runtime dependency allowed:
`immer`. Nothing else.

**State of this file (2026-12-18, after the core pass, its two
reconciliations and the core review).** Clauses C1 to C90 and C97 to C118,
and the owner decision
OD1 and OD2 just below, describe the core as it is coded and tested today,
with one exception: the few passages still marked **[lock]**. They, and the
entries C91 to C96 and "Phase 2" in the last section, "Decided at the
architecture lock (2026-12-18), not yet coded", describe changes the design
review decided and the code does not have yet. The last section lists every
such change, with when it must be in and the tests that prove it. The owner
decision was written into this file on 2026-12-18 while the core pass was
being coded. `parseFeetInches` already did what OD1 asks (a typed decimal is
decimal feet) and was not changed; `describePaperScale` writes its
non-standard text in feet and inches since the reconciliation of the same
day (OD2, C97). The entries C80 to C90 of
the last section are coded: their text now stands in the sections above,
under their numbers, and the last section keeps one line for each. Places
where the core pass had to settle something a decision left open are marked
**[assumed 2026-12-18, reported]**; the reconciliation let them stand (C98).
The second reconciliation (C103 to C107) settled what the independent suite
found open once it was complete; C103 held one decision to make **before
the bare slice is handed over**; it was made at the join of the slice
(2026-12-19, written under C103).
The core review (C108 to C118) is what three adversarial reviews of the
finished core changed: where one of its clauses replaces older wording, the
older clause says so and points to it. C114 holds a second decision that is
better made **before the version-1 file format is in anyone's hands**.

**Owner decision (2026-12-18): feet and inches, imperial scales.** The owner
has decided two things, and they override any older wording in this file, in
`ARCHITECTURE.md` and in the tests:

- **OD1. Lengths are shown in feet and inches, never in decimal feet.**
  (a) *Typing.* The owner works in feet and inches (`10-6`, `10' 6"`,
  `10 6`). A typed decimal is **also accepted, as decimal feet**, and is
  shown back in feet and inches: `10.5` is 10'-6", `125.50'` is 125'-6",
  `10.11` is 10'-1 5/16". This is the FINAL answer (2026-12-18) and it is
  what `parseFeetInches` has always done, so **the parser does not change**:
  a bare number is feet, `MIXED_DECIMAL_FEET` stays as it is, and there is
  no `DECIMAL_FEET` code. Two wordings written into this file earlier the
  same day are WITHDRAWN and must not be coded or tested: reading `10.11`
  as 10 ft 11 in ("feet.inches"), and refusing every decimal point. A
  decimal is never read as feet.inches.
  (b) *Showing.* Every length the program shows is in feet and inches
  (`formatFeetInches`). Decimal feet are never shown on screen: not in the
  calibrate read-back, the labels, the lists, the totals, the status bar or
  a scale name. `formatDecimalFeet` stays in the core for a later export
  only (whether the export wants it waits on the owner); nothing on screen
  calls it.
  (c) `parseHint` (C93) is unchanged and keeps `DECIMAL_MAY_BE_INCHES`: when
  `10.11` is typed, the hint offers `10-11`. Any sentence built from it
  shows lengths in feet and inches.
- **OD2. Scales are imperial.** A scale is named the architectural way
  (`1/8" = 1'-0"`) or the engineering way (`1" = 20'`). A scale that is not
  a standard one is named in feet and inches per paper inch, to the nearest
  inch: `≈ 1" = 9'-4" (not a standard scale)`. There are no metric scales,
  no ratio scales (1:96) and no metric units anywhere the user can see.

These are in the **core pass before the slice**, and the core part is coded
(2026-12-18). What changed in the code is
small: (1) the non-standard text of `describePaperScale` (OD2, C97); (2) nothing
on screen calls `formatDecimalFeet` (a rule for the code outside the core;
inside the core nothing calls it any more). Tests: `parseFeetInches('10.5')` is
exactly 10.5 with `normalized` `10'-6"`; `'125.50'` and `"125.50'"` are
125.5 with `normalized` `125'-6"`; `'10.11'` is 10.11 (never 10 + 11/12);
a property test that for every finite decimal feet value `x` typed with up
to 4 decimals, the parsed feet equal `Number(text)` and `normalized`
contains no decimal point and no `ft`; that the `describePaperScale` text
of a non-standard scale contains no decimal point and no `ft`.

## Conventions

- Sheet coordinates: pixels of the sheet's unrotated level-0 raster, origin
  top-left, x right, y down, float64.
- Screen coordinates: CSS pixels relative to the viewport's top-left.
- Angles are in degrees. Rotation of a sheet is clockwise **as seen on
  screen** (y down), one of 0, 90, 180, 270.
- All functions are total over their documented domain and throw a typed
  `CoreError` (with a stable `code`) outside it. Non-finite numbers (`NaN`,
  `±Infinity`) are never accepted and never returned.
- Lengths in feet are carried unrounded. Rounding happens only in formatters.

## `units.ts`

`parseFeetInches(text: string): ParseResult`
- Result: `{ ok: true, feet: number, normalized: string }` or
  `{ ok: false, code: ParseErrorCode, message: string }`. `normalized` is
  `formatFeetInches(feet, { precision: 1/16 })`.
- Whitespace is trimmed and collapsed. Typographic marks are normalised first:
  `’ ′ ‘` → `'`, `” ″ “` → `"`, `''` (two apostrophes) → `"`.
  Unicode fraction characters (½ ¼ ¾ ⅛ ⅜ ⅝ ⅞) are accepted as fractions.
- A bare number is **feet**: `40` → 40, `40.5` → 40.5, `.5` → 0.5 (decimal
  feet are accepted when typed and shown back in feet and inches; OD1).
- Feet markers: `'`, `ft`, `ft.`, `feet`, `foot` (case-insensitive).
  Inch markers: `"`, `in`, `in.`, `inch`, `inches`.
- Feet and inches may be separated by a space, a hyphen, or nothing after the
  feet marker: `40' 6"`, `40'-6"`, `40'6"`, `40'6`, `40 6`, `40-6`.
- Inches may be decimal (`6.5"`) or whole-plus-fraction with a space or hyphen
  (`6 1/2"`, `6-1/2"`), or a fraction alone (`1/2"`).
- Three bare numbers mean feet, inches, fraction: `40 6 1/2`, `40-6-1/2`.
  Two tokens where the second is a fraction mean feet-and-fraction-of-an-inch
  ONLY when an inch marker is present (`40' 1/2"`); `40 1/2` with no marks is
  rejected as ambiguous (`AMBIGUOUS`).
- Inches alone need a marker: `6"`, `6 in`, `150"` (= 12.5 ft). Inches alone
  may be 12 or more.
- When feet are given, inches (including the fraction) must be < 12:
  `40' 12"` → error `INCHES_OUT_OF_RANGE`.
- Decimal feet combined with inches is rejected (`40.5' 6"` → `MIXED_DECIMAL_FEET`).
- Errors: `EMPTY`, `NOT_A_LENGTH` (anything unparsed), `NEGATIVE`, `ZERO`
  (calibration distances must be > 0; the parser reports ZERO, callers that
  allow zero do not exist yet), `INCHES_OUT_OF_RANGE`, `BAD_FRACTION`
  (zero denominator, or numerator ≥ denominator), `MIXED_DECIMAL_FEET`,
  `AMBIGUOUS`, `TOO_LARGE` (> 100,000 ft).
- Thousands separators are accepted in the feet part only when well-formed:
  `1,250'` → 1250. `1,25` → `NOT_A_LENGTH`.

`parseHint(text: string): ParseHint | null` **[lock: later in Phase 1, C93]**
- A hint for the calibrate box when a bare number that was read as feet could
  have been meant as inches. It never changes what `parseFeetInches` returns
  and never blocks. The rules and examples are in C93.

`formatFeetInches(feet: number, opts?: { precision?: number; zeroFeet?: boolean }): string`
- `precision` is in inches and must be one of 1, 1/2, 1/4, 1/8, 1/16
  (default 1). The value is rounded to the nearest multiple of `precision`
  (half away from zero) **in inches**, then split, so carries are correct:
  11.99 ft at precision 1 → `12'-0"`.
- Form: `12'-6"`, `12'-6 1/2"`, `0'-6"`, `12'-0"`. Fractions are reduced
  (`2/4` → `1/2`). Negative values get a leading `-` applied to the whole
  (`-3'-4"`). With `zeroFeet: false`, values under one foot print as `6"` /
  `6 1/2"`; default `true`.
- Throws on non-finite input.

`formatDecimalFeet(feet: number, places = 2): string` → `"12.50 ft"`; rounds
half away from zero on the decimal representation (so 2.675 → `2.68`, not the
binary-float `2.67`); never prints `-0.00`.

## `geometry.ts`

- `distance(a, b)`: Euclidean, via `Math.hypot`.
- `polylineLength(points)`: sum of segment distances; 0 for fewer than 2.
- `bearingDeg(a, b)`: direction of travel from a to b measured **clockwise on
  screen from +x (east)**, in [0, 360). East = 0, south (down the screen) = 90,
  west = 180, north = 270. Throws `ZERO_LENGTH` if a equals b.
- `turnDeg(a, b, c)`: signed deflection at b when travelling a→b→c, in
  (−180, 180]; 0 = straight on, positive = turn to the right as seen on screen
  (clockwise), negative = left. 180 = full reversal.
- `closestPointOnSegment(p, a, b)`: `{ point, t, distance }` with t clamped to
  [0, 1]; a degenerate segment returns a with t = 0.
- `boundsOf(points)`: `{ minX, minY, maxX, maxY }`; throws on empty.
- `rotatePoint90(p, rotation, size)`: maps a sheet point to the coordinates it
  has in the sheet as displayed after rotating the sheet clockwise by
  `rotation`, where `size = { width, height }` is the unrotated sheet size.
  0: (x, y). 90: (height − y, x). 180: (width − x, height − y).
  270: (y, width − x). `unrotatePoint90` is its exact inverse.

## `scale.ts`

- `feetPerPixel(cal: Calibration): number` = `cal.distanceFt / distance(cal.a, cal.b)`.
  Throws `DEGENERATE_CALIBRATION` if the points are closer than 1 pixel or
  `distanceFt` is not > 0.
- `sheetFeetPerPixel(sheet): number | null` — null when uncalibrated.
- `describePaperScale(feetPerPx, pxPerInch)`: returns
  `{ inchesPerFoot, nearest: { label, kind, inchesPerFoot }, deviationPct, isStandard, text }`.
  `inchesPerFoot = 1 / (feetPerPx * pxPerInch)`. Standard scales —
  architectural: 3, 1-1/2, 1, 3/4, 1/2, 3/8, 1/4, 3/16, 1/8, 3/32, 1/16, 1/32
  inches = 1'-0"; engineering: 1" = 10', 20', 30', 40', 50', 60', 100'
  (inchesPerFoot = 1/10 … 1/100). "Nearest" is by smallest absolute
  **relative** difference; ties go to architectural (also a tie between the
  two families, which the arithmetic used to hand to engineering: C109).
  `deviationPct` is signed,
  `(actual − standard) / standard × 100`. `isStandard` when
  `|deviationPct| ≤ 2`. `text` is `≈ 1/8" = 1'-0"` when standard, else
  `≈ 1" = 9'-4" (not a standard scale)` (feet per paper inch as feet and
  inches to the nearest inch; OD2; to the nearest 1/16 inch in the one case
  where the nearest inch would read like the standard scale itself: C109).
  Labels: architectural `1/8" = 1'-0"`, `1-1/2" = 1'-0"`; engineering
  `1" = 20'`.
- `calibrationPrecision(cal: Calibration): { estimatedErrorPct: number; warning: 'zoomed-out' | 'short-baseline' | null }`
  (C89; it replaced `calibrationBaselineWarning(cal)`, which was true when
  the baseline was shorter than 200 sheet pixels). With
  `baselinePx = Math.hypot(b.x - a.x, b.y - a.y)`:
  `estimatedErrorPct = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / aZoom + 1 / bZoom) / baselinePx`.
  `warning` is `'zoomed-out'` when `estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT`
  (strictly greater), else `'short-baseline'` when
  `baselinePx < SHORT_BASELINE_PX`, else `null`; except that a baseline so
  short that no zoom could bring the estimate to the line is
  `'short-baseline'` first (C110). Constants:
  `CLICK_AIM_ERROR_CSS_PX = 1` (the assumed aim error per click, provisional),
  `CALIBRATION_ERROR_WARN_PCT = 0.25` (provisional), `SHORT_BASELINE_PX = 200`
  (unchanged). The zooms never feed a length.

## `view.ts`

`View = { zoom, rotation, cx, cy }`; `Size = { width, height }` (CSS px).

```
screen = R(rotation) · (sheet − (cx, cy)) · zoom + (W/2, H/2)
R(0)   = [ 1  0;  0  1]      (x, y) → ( x,  y)
R(90)  = [ 0 −1;  1  0]      (x, y) → (−y,  x)      clockwise on a y-down screen
R(180) = [−1  0;  0 −1]      (x, y) → (−x, −y)
R(270) = [ 0  1; −1  0]      (x, y) → ( y, −x)
```

- `sheetToScreen(view, viewport, p)` and `screenToSheet(view, viewport, p)`
  are exact inverses (to floating-point rounding); no trigonometric functions.
- `zoomAt(view, viewport, screenPoint, factor, limits)`: multiplies zoom by
  `factor`, clamps to `[limits.min, limits.max]`, and keeps the sheet point
  under `screenPoint` fixed (also when clamped).
- `panBy(view, dxScreen, dyScreen)`: moves the content with the pointer: the
  sheet point that was under the pointer stays under it.
- `rotateBy(view, deltaQuarterTurns)`: adds 90° steps (±), normalised to
  0/90/180/270; `(cx, cy)` and zoom are unchanged (the sheet point at the
  centre of the viewport stays there).
- `fitView(sheetSize, viewport, rotation, paddingPx)`: the whole sheet
  visible and centred with `paddingPx` clear on every side, honouring
  rotation (width/height swap at 90/270).
- `zoomLimits(sheetSize, viewport, rotation)`: `min` = half the fit zoom;
  `max` = 16 (16 CSS px per sheet px).
- `clampView(view, viewport, sheetSize)`: adjusts `(cx, cy)` so the viewport
  centre never leaves the sheet rectangle (the sheet can be pushed mostly off
  screen but never lost).
- `visibleSheetBounds(view, viewport)`: axis-aligned bounds, in sheet
  coordinates, of the viewport rectangle (correct for every rotation).

## `tiles.ts`

`tileSize` is a parameter (default 512). Level 0 is full resolution. Level k
has size `ceil(w / 2^k) × ceil(h / 2^k)`. `maxLevel` is the smallest k whose
level fits in one tile (both dimensions ≤ tileSize). Tiles at the right and
bottom edges are cropped to the level size, not padded.

- `pyramidInfo(widthPx, heightPx, tileSize)`: `{ maxLevel, levels: [{ level, width, height, cols, rows }] }`.
- `levelSize(widthPx, heightPx, k)`: `{ width, height }` of level `k`, for
  any integer `k >= 0`, also above `maxLevel` (C86).
- `tileRectLevel(info, level, col, row)`: rectangle in level pixels.
- `tileRectSheet(info, level, col, row)`: rectangle in sheet pixels
  (`× 2^level`, clipped to the sheet).
- `chooseLevel(zoom, devicePixelRatio, maxLevel)`: the **coarsest** level
  that still provides at least one level pixel per device pixel (so a level is
  always drawn at a scale in (0.5, 1], never enlarged, except level 0 when
  zoomed in past 100 %):
  `clamp(floor(log2(1 / (zoom × dpr)) + 1e-9), 0, maxLevel)`.
  Examples (dpr 1): zoom 4 → 0; 1 → 0; 0.6 → 0; 0.5 → 1; 0.3 → 1; 0.25 → 2;
  0.1 → 3. With dpr 2: zoom 0.5 → 0; 0.25 → 1.
- `visibleTiles(info, level, sheetBounds, marginTiles)`: the tiles of `level`
  intersecting `sheetBounds` (expanded by `marginTiles`), clipped to the
  level, ordered nearest-to-centre first. Deterministic order (ties by row,
  then col).
- `tileKey(level, col, row)` → `"L/col_row"`, e.g. `"2/3_1"`; `parseTileKey`
  is its inverse and rejects malformed input.
- `ancestorTile(level, col, row, upLevels)`: the tile `upLevels` coarser that
  covers this one, plus the sub-rectangle of it (in that tile's pixels) that
  corresponds — used to draw a coarse stand-in while the fine tile loads.

## `model.ts`, `ids.ts`

Types exactly as in `ARCHITECTURE.md` section 4. `createIdGenerator(random?)`
returns a function producing 12-character ids from `[0-9A-Za-z]`; `random` is
an injected `() => number` in [0, 1) for tests; the default uses
`crypto.getRandomValues` (available in browsers, workers and Node 22).

The stored fields decided at the architecture lock, which section 4 of
`ARCHITECTURE.md` shows, are in the types and in the rules: `Source.sha256`
(C80), `Calibration.aZoom` and `bZoom` (C83), the `SheetRaster` fields
`orientationTag`, `orientationApplied` and `pdfPage` (C84),
`Sheet.nextRunNumber` and `Run.number` (C85).

## `commands.ts` and `store.ts`

A command is `{ type, label, apply(draft: Draft<ProjectDoc>): void }` built by
a factory per command type. Factories validate against nothing; `apply`
validates against the draft and throws `CoreError` leaving the document
untouched.

| Factory | Effect | Throws |
|---|---|---|
| `importSheets({ sources, sheets })` | adds sources and sheets, appends to `sheetOrder` in the given order; a sheet starts with `nextRunNumber` 1 (C85) | duplicate ids; sheet referencing unknown source; page index out of range; non-positive raster size; a bad `sha256`, file name or raster field (C80, C81, C84) |
| `renameSheet(sheetId, name)` | trims; | unknown sheet; empty name |
| `reorderSheets(order)` | replaces `sheetOrder` | not a permutation of the current order |
| `deleteSheets(sheetIds)` | removes sheets, their runs (from `runs` and `runOrder`); sources stay | unknown sheet |
| `rotateSheet(sheetId, quarterTurns)` | adds ±90° steps, normalised | unknown sheet; non-integer turns |
| `setCalibration(sheetId, calibration)` | sets or replaces the sheet's calibration (there is no command to clear one) | unknown sheet; degenerate calibration; points outside the sheet rectangle by more than 1 px; a zoom that is not finite or not above 0 (C83) |
| `createRun({ id, sheetId, vertices })` | adds run, numbered from its sheet's counter (C85), appends to `runOrder` | unknown sheet; **sheet not calibrated** (`SHEET_NOT_CALIBRATED`); fewer than 2 vertices; duplicate ids; non-finite coordinates; consecutive vertices closer than 1e-6 px |
| `appendVertex(runId, vertex)` | appends | unknown run; duplicate vertex id; zero-length segment |
| `removeLastVertex(runId)` | removes the last vertex; a run left with fewer than 2 vertices is deleted | unknown run |
| `deleteRuns(runIds)` | removes | unknown run |
| `updateProjectInfo(patch)` | shallow-merges into `info` (trimmed strings) | empty name |

Vertices may lie anywhere (a run may be drawn past the sheet edge); only
calibration points are range-checked.

`createDocStore(initialDoc, options?)`:
- `options.validate` (C87): when given, it is run on every document a
  dispatch produces, before commit; a result that fails is refused with
  `INVALID_DOCUMENT` and nothing changes. Without it the rules of a valid
  document are not checked. (That a change can be undone exactly is checked
  on every store, with or without the option: C115.)
- `getState()`, `subscribe(listener)` (listener called after every change,
  including undo/redo; returns unsubscribe).
- `dispatch(command, opts?: { coalesceKey?: string })`: applies atomically with
  Immer `produceWithPatches`; if `apply` throws, state and history are
  unchanged and the error propagates. A command that changes nothing (no
  patches) adds no history entry and does not notify. With `coalesceKey`, a
  dispatch immediately following an entry with the same key merges into that
  entry (one undo step).
- `undo()` / `redo()` return whether anything happened; `canUndo`, `canRedo`,
  `undoLabel`, `redoLabel`. A new dispatch clears the redo stack. Unlimited
  depth.
- `revision`: integer, +1 on every state change (dispatch, undo, redo).
  `markSaved(revision)` / `isDirty` for the autosave layer.
- Structural sharing: unchanged branches keep identity (so selectors can
  memoise). State is frozen in development.
- Invariant for tests: after any sequence of valid dispatches, undoing all of
  them yields a document deep-equal to the initial one, and redoing all of
  them yields one deep-equal to the final one.

## `derive.ts`

- `runLengthPx(run)`, `runLengthFt(doc, runId)` (throws if the sheet is not
  calibrated), `segmentLengthsFt(doc, runId)`.
- `distanceFt(sheet, a, b)` = `distance(a, b) * feetPerPixel(sheet.calibration)`;
  throws `SHEET_NOT_CALIBRATED` when the sheet has no calibration (C90).
- `sheetTotalFt(doc, sheetId)` → `{ runCount, segmentCount, totalFt }`
  (`totalFt` null when uncalibrated and the sheet has runs; 0 runs → 0).
- `projectTotalFt(doc)` → `{ runCount, totalFt, uncalibratedSheetsWithRuns }`.
- `calibrationImpact(doc, sheetId, newCalibration)` →
  `{ runCount, beforeFt, afterFt, changePct }` (`beforeFt`/`changePct` null
  when the sheet was uncalibrated).

## `projectFile.ts`

- `newProjectDoc(info, makeId, nowIso)`.
- `serializeProjectFile(file: ProjectFile): string` — JSON, 2-space indent,
  trailing newline, deterministic (same input → same bytes).
- `parseProjectFile(text): { ok: true, file, migratedFrom?: number } | { ok: false, code, message }`
  with codes `NOT_JSON`, `NOT_A_PROJECT` (wrong/missing `format`),
  `NEWER_VERSION` (schemaVersion greater than supported), `INVALID`
  (message names the first offending path, e.g. `doc.runs.Ab3…: vertices needs
  at least 2 entries`). A text in which an object has one property twice is
  `INVALID` too (C117).
- `validateProjectDoc(doc)`: `{ ok: true }` or `{ ok: false, path, problem }`;
  the document part of the same validation, for the store's check (C87).
- Validation is hand-written (no schema library): every field's type; finite
  numbers; rotation in the allowed set; ids resolve (sheet → source, run →
  sheet, order arrays match maps exactly); raster sizes positive integers;
  calibration non-degenerate; no runs on an uncalibrated sheet. Unknown
  properties anywhere are **rejected** (`INVALID`, naming the path): a field
  this version does not understand must never be dropped silently on the next
  save. New fields always come with a schema version bump.
- `CURRENT_SCHEMA_VERSION = 1`. `migrations` is an ordered list; version 1
  needs none, but the mechanism exists and is tested with a synthetic v0.

## `names.ts`

- `isWindowsDeviceName(name)`: the one test for a Windows device name in the
  program.
- `projectFolderName(name, taken)`: the folder name of a new project, made
  from the project's name; pure. `PROJECT_FOLDER_NAME_MAX_CHARS` is 40.
- The rules are in C82.

## Clarifications

Added with the `src/core` API skeleton; nothing above this heading was
edited then (the passages marked **[lock]** were added on 2026-12-18; the
core pass of the same day removed the marks of what it coded and added the
lines that name C80 to C90, and the `names.ts` section). Each
item settles something the sections above leave open, say in two
ways, or say differently from `ARCHITECTURE.md`. The reading taken is always
the one that is safest for measurement: refuse rather than guess, and never
let two layers disagree about what is valid. The TSDoc in `src/core/*.ts`
restates every item next to the function it concerns, with examples. Where
that TSDoc and this section are more detailed than the sections above, they
are the contract.

### Differences from `ARCHITECTURE.md` (reported, as the introduction asks)

- **C1. File layout.** Besides the files named above, `src/core` has
  `ids.ts`, `errors.ts` (`CoreError` and its codes), `index.ts` (the public
  API; other folders import the core only through it) and `checks.ts`
  (internal checks shared by `commands.ts` and `projectFile.ts`; `index.ts`
  exports nothing from it). `ARCHITECTURE.md` section 3 lists all four since
  the architecture lock, so this is no longer a difference.
- **C2. Read-only types.** The types are those of section 4 with every
  property declared `readonly`, deeply. The document is immutable and
  deep-frozen, so the types say what is true at run time; a command receives a
  writable Immer `Draft<ProjectDoc>`.
- **C3. Ids are unique across the whole document.** Section 4 says an id is
  "unique within a project"; the command table above only says "duplicate
  ids". Taken literally and strictly: no two things in a document share an id.
  The document's own id, the source ids, the sheet ids, the run ids and all
  vertex ids are different from one another, across kinds too (rule V8 in
  `model.ts`). A command throws `DUPLICATE_ID` for an id that is in use
  anywhere in the document, or that it is given twice; a file that breaks the
  rule is `INVALID`.
- **C4. Saved view state.** The `ProjectFile.view` interface in section 6
  has only `currentSheetId` and `sheets`, and this file rejects unknown
  properties. Panel states are therefore not in the project file at schema
  version 1; putting them there later needs a schema version bump. (Section
  4 used to say the saved view includes "panel states"; since the
  architecture lock it says they are not saved in Phase 1, so this is no
  longer a difference.)
- **C5. Three signatures differ from the ones above**, because the function
  cannot do its job otherwise:
  - `pyramidInfo` also returns the tile size: `{ tileSize, maxLevel, levels }`.
  - `ancestorTile(info, level, col, row, upLevels)` takes `info`: the
    sub-rectangle for a cropped edge tile needs the level sizes.
  - `parseProjectFile(text, options?)` takes an optional `{ migrations }`, so
    that the mechanism can be tested with a synthetic version 0, as required
    above, without touching the real (empty) list.
- **C6. `Size` and `Bounds` live in `geometry.ts`**, which needs them for
  `rotatePoint90` and `boundsOf`; `view.ts` and `tiles.ts` use them. A `Size`
  is not only CSS pixels: it is also the unrotated sheet size in sheet pixels.
  Each function says which it means.

### All modules

- **C7. Errors.** One class, `CoreError extends Error`, with a `code` from a
  closed list of 29 strings (`CORE_ERROR_CODES` in `errors.ts`, which has the
  table of what each means and who throws it; there were 28 until C87 added
  `INVALID_DOCUMENT`, the last in the list). Tests identify an error by its
  `code`; the wording of `message` is free. `parseFeetInches` and
  `parseProjectFile` report bad user data by returning a result with their own
  small code unions instead of throwing.
- **C8. Non-finite numbers.** A real-valued input that is not a finite number
  throws `NON_FINITE`. In the math modules (`units`, `geometry`, `scale`,
  `view`, `tiles`) that check comes before every other check the function
  makes. A result that would overflow also throws `NON_FINITE`. Integers,
  indices and enumerations have their own codes (`INVALID_ROTATION`,
  `NON_INTEGER_TURNS`, `TILE_OUT_OF_RANGE` ...), which also cover `NaN` and
  `±Infinity` for those parameters.
- **C9. No negative zero.** No function returns `-0` and no command stores it;
  a `-0` input counts as `0`. The file writer writes `0` and the file reader
  returns `0`. A `-0` is never a reason to refuse anything.
- **C10. Inputs are neither modified nor kept.** Results are new objects.
  Commands store fresh copies of exactly the documented fields; storing a
  caller's object would freeze it, because the store deep-freezes the
  document.
- **C11. Types.** `units`, `geometry`, `scale`, `view`, `tiles` and `derive`
  assume their arguments have the declared types, except where a code is named
  for a wrong type. `commands`, `store` and `projectFile` check types as well.
- **C12. Error precedence.** Apart from `NON_FINITE` first in the math modules
  (C8) and the orders given for `parseFeetInches` (C18) and `parseProjectFile`
  (C74), the code thrown when an input breaks several rules at once is not
  specified. Tests break one rule per case.
- **C13. Floating point.** The TSDoc gives each formula in the exact form in
  which it is evaluated. Results documented as exact may be compared with
  `===`; everything else with a tolerance (a relative 1e-12 is ample).
- **C14. Options.** An optional property whose value is `undefined` is the
  same as an absent one.
- **C15. Lookups by id use own properties only** (`Object.hasOwn`):
  `'toString'` and `'__proto__'` are unknown ids, not hits on the prototype.
- **C16. Every threshold is an exported constant**: `MIN_SEGMENT_LENGTH_PX`
  (1e-6), `CALIBRATION_EDGE_SLACK_PX` (1), `MIN_CALIBRATION_BASELINE_PX` (1),
  `SHORT_BASELINE_PX` (200), `STANDARD_SCALE_TOLERANCE_PCT` (2), `MAX_ZOOM`
  (16), `DEFAULT_TILE_SIZE` (512), `MAX_PARSED_FEET` (100,000),
  `MAX_FORMAT_FEET` (1e12), `ID_LENGTH` (12), `PROJECT_FOLDER_NAME_MAX_CHARS`
  (40, provisional; C82), `CLICK_AIM_ERROR_CSS_PX` (1, provisional; C89),
  `CALIBRATION_ERROR_WARN_PCT` (0.25, provisional; C89). **[lock]** More
  constants come with C92.
- **C88. TSDoc wording only (no behaviour changes, no core tests).** The
  three wordings below are in the TSDoc since 2026-12-18.
  Outside the core (persistence, later in Phase 1), for the first item:
  delete a sheet, close, reopen twice; the source file is still in
  `sources\` and its `doc.sources` entry is unchanged; a backup taken before
  the deletion, restored by hand, shows the sheet with its drawing and no
  missing-source placeholder.
  - `model.ts`, `ProjectDoc.sources`: "(after its sheets were deleted; it
    stays, with its file, so undo and older backups can still use it)"
    replaced "(they are swept when a project is opened)". Phase 1 never
    deletes a source file by itself and never removes a `doc.sources` entry
    outside a command.
  - `model.ts`, TSDoc of `interface Vertex`, at its end: "Phase 2 adds an
    optional connection on a run's first or last vertex that names another
    run's vertex by id (architecture section 16). Code outside the core
    refers to vertices and segments by id, never by array position."
  - `store.ts`, `DocStore.dispatch` TSDoc, paragraph "Coalescing", at its
    end:
    "A merged entry holds the patches of every dispatch in the chain, so its
    size grows with the chain. Coalescing is meant for short bursts
    (repeated rotate clicks, a burst of nudges), not for one dispatch per
    mouse move."

### `units.ts`

- **C17. `6 1/2"` against "two tokens where the second is a fraction".** The
  two rules above contradict each other for a whole number, a fraction and an
  inch mark with no feet mark. Resolution: it is inches and a fraction when
  the whole number is below 12 (`6 1/2"` is 6.5 in, as the example above and
  the table in `ARCHITECTURE.md` section 5 say), and `AMBIGUOUS` when it is 12
  or more (`40 1/2"` could be 40.5 in or 40 ft ½ in, twelve times apart). Feet
  and a fraction of an inch needs both marks: `40' 1/2"`.
- **C18. Order of checks.** Tidy the text, then `EMPTY`; then tokens and shape
  (`NOT_A_LENGTH`); then the first that applies of `NEGATIVE`, `AMBIGUOUS`,
  `BAD_FRACTION`, `MIXED_DECIMAL_FEET`, `INCHES_OUT_OF_RANGE`, `ZERO`,
  `TOO_LARGE`. So `-abc` is `NOT_A_LENGTH`, `-0` and `-40 1/2` are `NEGATIVE`,
  and `40 5/4"` is `AMBIGUOUS`.
- **C19. Also refused as `AMBIGUOUS`:** a fraction alone with no mark (`1/2`:
  half a foot or half an inch?) and a feet mark plus a fraction with no inch
  mark (`40' 1/2`). Fractional feet (`1/2'`, `40 1/2'`) are `NOT_A_LENGTH`: no
  rule above accepts them.
- **C20. Numbers.** Whole (`40`, `007`), decimal (`40.5`, `.5`, but not
  `40.`),
  grouped in threes (`1,250`, `1,250.5`) and fraction (`1/2`). The first
  group of a grouped number is 1 to 999 without a leading zero, so `0,500`
  is not a number (C111). No
  sign, no exponent. A grouped number is allowed as the feet number only
  (`1,250"` is `NOT_A_LENGTH`). Each number is read as `Number(text)` reads it
  once the commas are removed.
- **C21. Marks.** A mark may be separated from its number by one space
  (`40 ft`, `6 "`). `ft.` and `in.` take their dot (longest match), so
  `40ft.6in.` is 40 ft 6 in and so is `40ft.6`, while `40'.6` is 40 ft 0.6 in.
  Any other word is `NOT_A_LENGTH`. After two numbers an inch mark needs no
  feet mark: `40 6"` is 40 ft 6 in.
- **C22. Tidying.** `''` pairs from the left. A Unicode fraction character
  becomes its fraction with a space on each side, so `6½"` is `6 1/2"` and
  `40½` is `40 1/2` (`AMBIGUOUS`). White space is whatever `\s` matches. Only
  the ASCII `-` is a hyphen or minus; other dashes are `NOT_A_LENGTH`.
- **C23. Value rules.** `MIXED_DECIMAL_FEET` whenever the feet number has a
  decimal point and inches follow (also `40.0' 6"`). `INCHES_OUT_OF_RANGE`
  when feet are given and the inches, fraction included, are 12 or more.
  `ZERO` for any value of 0. `TOO_LARGE` only above 100,000 ft (exactly
  100,000 is accepted). The value is `F + (I + n/d) / 12`, evaluated in that
  form.
- **C24. Messages.** The `message` of a failed parse is exactly
  `PARSE_ERROR_MESSAGES[code]`, a fixed English sentence per code in
  `units.ts`.
- **C25. `formatFeetInches`.** Rounding is
  `n = Math.round(Math.abs(feet) * 12 / precision)` precision steps, then an
  integer split. With a fraction the whole inches are always written when the
  feet are shown (`12'-0 1/2"`). `zeroFeet: false` is decided after rounding
  (11.99 in gives `1'-0"`) and prints `6"`, `6 1/2"`, `1/2"`, `0"`. One leading
  `-` for a negative value, none when it rounds to zero. No thousands
  separators. A `precision` that is not one of the five values, or
  `|feet| > 1e12`, throws `INVALID_ARGUMENT`.
- **C26. `formatDecimalFeet`.** Rounds half away from zero on the shortest
  decimal numeral that reads back as the number (the digits `String(x)`
  shows). `places` must be an integer from 0 to 20 (`INVALID_ARGUMENT`); with
  0 no decimal point is printed (`13 ft`). No minus sign on a value that
  rounds to zero. Same 1e12 limit.

### `geometry.ts`

- **C27. `bearingDeg`** is `Math.atan2(dy, dx) * 180 / Math.PI`, plus 360 when
  negative, and 0 when that reaches 360; never `-0`. Two points are equal when
  both coordinates are `===`.
- **C28. `turnDeg`** is the angle from the direction a→b to the direction
  b→c, in (−180, 180]. It was coded as `bearingDeg(b, c) - bearingDeg(a, b)`
  brought into that range until the core review; C108 has the form it is
  evaluated in now, and why. It throws `ZERO_LENGTH` when `a` equals `b` or
  `b` equals `c`:
  the text above does not say, and a turn between fewer than two directions
  has no value.
- **C29. `closestPointOnSegment`.** When `t` is clamped, the returned point
  has exactly the coordinates of `a` or `b`. A segment whose squared length is
  0 (also by underflow) is degenerate.
- **C30. `boundsOf`** throws `EMPTY_INPUT` for an empty list.
  **`polylineLength`** checks the coordinates even when there are fewer than
  two points.
- **C31. `rotatePoint90` / `unrotatePoint90`.** `size` is the unrotated sheet
  size in both. Another rotation throws `INVALID_ROTATION`, a negative size
  `INVALID_SIZE` (zero is allowed). "Exact inverse" holds exactly whenever the
  subtractions are exact (integers and ordinary pixel values); otherwise to
  floating-point rounding.

### `scale.ts`

- **C32. `feetPerPixel`.** Exactly 1 px apart is allowed (`distance < 1`
  throws). A quotient so small that it rounds to 0 is also
  `DEGENERATE_CALIBRATION`: a scale of 0 would turn every length into 0. Only
  `a`, `b` and `distanceFt` are read.
- **C33. `describePaperScale`.** "Relative difference" is relative to the
  standard scale, `|actual − standard| / standard`, the same quantity as
  `|deviationPct|`. `STANDARD_PAPER_SCALES` lists the architectural scales
  first, each family from largest to smallest; on a tie the earlier entry
  wins, which is "ties go to architectural" and also settles a tie inside a
  family. The comparison is made in a form in which a tie is a tie (C109).
  `isStandard` is `|deviationPct| <= 2`, inclusive. The non-standard
  text is `'≈ 1" = ' + formatFeetInches(feetPerPx * pxPerInch, { precision: 1 }) + ' (not a
  standard scale)'` (OD2; it was decimal feet before 2026-12-18; C97 has the
  details, C109 the one case that is written to 1/16 inch). Both arguments
  must be greater than 0
  (`INVALID_ARGUMENT`). A sheet whose `pxPerInch` is `null` has no paper scale
  to describe; the function is not called for it. **[lock: later in
  Phase 1]** It is called only with the `pxPerInch` that `paperScaleBasis`
  returns (C92).
- **C34. `calibrationBaselineWarning`** was `distance < 200`; exactly 200 px
  gave `false`. The function is removed and `calibrationPrecision` has taken
  its place (the `scale.ts` bullet above and C89). The 200 px rule lives on
  as its second reason to warn: `baselinePx < SHORT_BASELINE_PX`, so exactly
  200 px still gives no `'short-baseline'`.
- **C89. `calibrationPrecision`** (needs C83) replaced
  `calibrationBaselineWarning(cal): boolean`, which is removed.
  `calibrationPrecision(cal: Calibration): { estimatedErrorPct: number; warning: 'zoomed-out' | 'short-baseline' | null }`
  with `baselinePx = Math.hypot(b.x - a.x, b.y - a.y)` and
  `estimatedErrorPct = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / aZoom + 1 / bZoom) / baselinePx`.
  `warning` is `'zoomed-out'` when
  `estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT` (strictly greater), else
  `'short-baseline'` when `baselinePx < SHORT_BASELINE_PX`, else `null`.
  (C110 puts one case in front of these: a baseline under
  `SHORT_BASELINE_PX` for which even `MAX_ZOOM` at both ends leaves the
  estimate above the line is `'short-baseline'`.)
  Exported constants: `CLICK_AIM_ERROR_CSS_PX = 1` (assumed aim error
  per click, provisional) and `CALIBRATION_ERROR_WARN_PCT = 0.25`
  (provisional); `SHORT_BASELINE_PX = 200` as before. Neither warning blocks.
  The argument is a calibration as rule V5 defines it; as in the other math
  modules a non-finite number throws `NON_FINITE` first (C8), and a baseline
  under 1 px throws `DEGENERATE_CALIBRATION`, as `feetPerPixel` does (C32),
  so the function never divides by zero. (These two error cases are not in
  the decision; they follow the module's existing rules.) The result type
  is exported as `CalibrationPrecision`.
  **[assumed 2026-12-18, reported]** Only `a`, `b`, `aZoom` and `bZoom` are read: `distanceFt`,
  `enteredText` and `calibratedAt` are neither used nor checked (the
  estimate does not depend on the stated distance). A zoom that is finite
  but not greater than 0 throws `INVALID_ARGUMENT`, as in C35 and C83; a
  result or baseline that overflows throws `NON_FINITE` (C8). None of the
  three is in the decision.
  Tests: zoom 0.125 at both ends with a 1,875 px baseline gives about
  0.853 % and `'zoomed-out'`; zoom 1 at both ends, 1,875 px gives 0.107 %
  and `null`; zoom 16 at both ends, 150 px gives 0.083 % and
  `'short-baseline'`; exactly 0.25 % (zoom 1 at both ends, 800 px) gives no
  `'zoomed-out'`; exactly 200 px gives no `'short-baseline'`. Outside the
  core (end-to-end): calibrating the 48x36 in fixture's long dimension at
  fit zoom shows `cal-zoom-warning`, and at 400 % zoom on each end shows
  none; a click at a fractional CSS position stores a vertex equal to
  `screenToSheet` of the unrounded position.

### `view.ts`

- **C35. What is checked.** View: `zoom > 0` (`INVALID_ARGUMENT`), rotation
  (`INVALID_ROTATION`). Viewport: width and height at least 0
  (`INVALID_SIZE`); a collapsed viewport is allowed. Sheet size: both greater
  than 0 (`INVALID_SIZE`).
- **C36. `zoomAt`.** `factor > 0` and `0 < limits.min <= limits.max`, else
  `INVALID_ARGUMENT`. When the clamped zoom equals the current one, the view
  comes back unchanged in value. Otherwise the new centre is
  `s + (c − s) · zoom / newZoom`, with `s` the sheet point under the cursor.
- **C37. `rotateBy`** throws `NON_INTEGER_TURNS` for anything that is not an
  integer; every integer is accepted.
- **C38. `fitView`.** The centre is the centre of the sheet. The area fitted
  into is `max(viewport − 2 · padding, 1)` in each direction, so a collapsed
  viewport or an oversized padding still gives a positive zoom; and the zoom
  is capped at `MAX_ZOOM`, so a tiny sheet is not blown up past the limit.
  `paddingPx` must be at least 0 (`INVALID_ARGUMENT`).
- **C39. `zoomLimits`.** "The fit zoom" is `fitView` with padding 0; `min` is
  half of it. Because the fit zoom is capped at 16, `min <= max` always.
- **C40. `clampView`** clamps `cx` to `[0, width]` and `cy` to `[0, height]`
  of the unrotated sheet. `(cx, cy)` is by definition the sheet point at the
  centre of the viewport, so neither the viewport size nor the rotation enters
  the result (both are still validated).
- **C41. `visibleSheetBounds`** is `boundsOf` the four viewport corners taken
  through `screenToSheet`. It is not clipped to the sheet.

### `tiles.ts`

- **C42. Validation.** `pyramidInfo`: a width or height that is not a positive
  safe integer throws `INVALID_RASTER_SIZE`; a tile size that is not one
  throws `INVALID_ARGUMENT`. A level, column or row that does not exist throws
  `TILE_OUT_OF_RANGE`. `chooseLevel` needs `zoom` and `devicePixelRatio`
  greater than 0 and `maxLevel` an integer of at least 0, else
  `INVALID_ARGUMENT`.
- **C43. `tileRectSheet` is for visibility, not for placement.** It is clipped
  to the sheet, so for an edge tile it can be up to one level pixel smaller
  than the area the tile's image really covers. A tile image is drawn from
  `tileRectLevel × 2^level`; stretching it into `tileRectSheet` would shift
  everything on that tile.
- **C44. `visibleTiles`.** A tile is a half-open square in level pixels, the
  bounds a closed rectangle. Columns run from `floor(minX / s / T) − m` to
  `floor(maxX / s / T) + m`, rows likewise, clipped to the level (`s = 2^level`,
  `T` the tile size, `m` the margin). "Nearest to centre" is the squared
  distance, in level pixels, from the tile's nominal centre
  `((col + 0.5) · T, (row + 0.5) · T)` to the centre of the bounds; ties by
  row, then column. Bounds with `min > max`, or a margin that is not a
  non-negative integer, throw `INVALID_ARGUMENT`.
- **C45. Tile keys.** `tileKey` needs non-negative safe integers
  (`INVALID_ARGUMENT`). `parseTileKey` accepts only the canonical text,
  `^(0|[1-9][0-9]*)/(0|[1-9][0-9]*)_(0|[1-9][0-9]*)$` with safe integers, and
  throws `INVALID_TILE_KEY` for anything else.
- **C46. `ancestorTile`.** The ancestor is
  `{ level + upLevels, floor(col / 2^upLevels), floor(row / 2^upLevels) }`.
  The sub-rectangle is the requested tile's level rectangle divided by
  `2^upLevels`, relative to the ancestor tile's origin; it is cropped like the
  requested tile and can be fractional. `upLevels` 0 is allowed;
  `level + upLevels > maxLevel` throws `TILE_OUT_OF_RANGE`.
- **C86. `levelSize`** (`ARCHITECTURE.md` 8.6 relies on it for the
  thumbnail level, which may lie above `maxLevel`).
  `levelSize(widthPx: number, heightPx: number, k: number): Size` returns
  `{ width: ceil(widthPx / 2^k), height: ceil(heightPx / 2^k) }` for **any**
  integer `k >= 0`, also above `maxLevel` (the other level functions refuse
  `k > maxLevel`, C42). A width or height that is not a positive safe integer
  throws `INVALID_RASTER_SIZE`; a `k` that is not a non-negative integer
  throws `INVALID_ARGUMENT`. (The return shape and the codes were chosen in
  this clause to match C42; 8.6 gives the signature.) However large `k` is,
  neither side is ever below 1; a `k` of `-0` is 0 (C9).
  Tests: for every level of `pyramidInfo` the result equals that level's
  `width` and `height`; `k = 0` is the raster size; above `maxLevel` each
  step is `ceil` of half the one below; a large `k` gives 1 × 1; the bad
  inputs throw.

### `model.ts`, `ids.ts`

- **C47. One definition of a valid document** (rules V1 to V10 at the top of
  `model.ts`) binds both sides: commands keep a valid document valid,
  `parseProjectFile` accepts only valid documents and `serializeProjectFile`
  writes only valid ones. What a command refuses cannot come in through a
  file, and what a command produces can always be reopened. This makes file
  validation stricter than the list in the `projectFile.ts` section above. It
  adds: ids well formed and stored under their own key; unique ids (C3);
  project and sheet names not blank; `Source.kind`, `byteLength` (a
  non-negative safe integer) and `pageCount` (a positive safe integer);
  `pageIndex` within its source's pages; `pxPerInch` and `pxPerPoint` null or
  greater than 0; calibration points within 1 px of the sheet rectangle;
  consecutive vertices at least 1e-6 px apart; `props` null; canonical
  timestamps (C48); source file names (C81, which replaced C49); and the
  stored fields of the architecture lock: `sha256` (C80), the calibration
  zooms (C83), the raster's orientation tag and PDF page record (C84) and
  the run numbers (C85). Since C87 the same definition has a third user:
  the store's check, through `validateProjectDoc`.
- **C48. Timestamps** are `string` in the types and must be in the one
  canonical form `YYYY-MM-DDTHH:mm:ss.sssZ`, which is what
  `Date.prototype.toISOString()` produces, and must name a real date
  (`isIsoTimestamp` in `model.ts`). Anything else is `INVALID_TIMESTAMP` in a
  command and `INVALID` in a file.
- **C49. `Source.file`.** Replaced by the tighter rule of C81: `file` is
  exactly `<id>.<ext>`. (Until 2026-12-18 the rule was "a bare file name":
  not empty, no `/` or `\`, not `.` or `..`.) The reason is the same: a
  project file must not be able to point outside the project's `sources`
  folder.
- **C50. Ids.** The alphabet order is `0-9A-Za-z`. With an injected `random`,
  each id takes exactly 12 calls and character `i` is
  `ID_ALPHABET[Math.floor(r * 62)]` for the `i`-th value; a value outside
  `[0, 1)` throws `INVALID_RANDOM`. Without it, `crypto.getRandomValues` is
  used, discarding bytes of 248 or more so that no character is favoured; when
  it is missing, `createIdGenerator()` itself throws `NO_RANDOM_SOURCE`.
  `isValidId` checks the form only.
- **C80. `Source.sha256`.** `Source` has `readonly sha256: string`, the
  SHA-256 of the file's bytes, computed while the file is copied in. Rule V3:
  `sha256` is a string of exactly 64 characters from `[0-9a-f]`; a violation
  has the path `doc.sources.<id>.sha256`. The canonical order of a source
  (C75) is `id, kind, file, originalName, byteLength, sha256, pageCount,
  importedAt`. `importSheets` reads and checks the property
  (`INVALID_ARGUMENT`) and stores a copy of the source's eight properties.
  Tests: V3 accepts 64 lower-case hex digits and refuses 63 or 65
  characters, upper case, a non-hex character and a missing property
  (`INVALID`, path `doc.sources.<id>.sha256`); a serialize and parse round
  trip keeps the property in its canonical place; `importSheets` refuses a
  bad value with `INVALID_ARGUMENT`.
  Outside the core, for orientation only (`ARCHITECTURE.md` 8.5, 8.9 and
  section 12): `sources.add` returns the hash; a file whose hash matches a
  source that still has sheets is **imported again as new sheets, with a
  remark** — it is never refused; and the hash is compared when a source is
  rendered again. None of that needs more from the core than this field.
  Outside the core (platform, bare slice): `sources.add` returns the known
  SHA-256 of a fixture; a kill during the copy leaves only a temp file and
  never a partial `<sourceId>.<ext>`; an open that finds the temp file older
  than 60 s removes it (the test sets the file's time back), and a younger
  one is left alone (`ARCHITECTURE.md` 8.9 step 1).
- **C81. Source file names.** Rule V3: `file` is exactly `<id>.<ext>`, where
  `<id>` is the source's own id and `<ext>` is the lower-case `pdf` for kind
  `pdf`, `png` or `jpg` for kind `image`, and `tif` for kind `tiff`. The check
  is `isSourceFileName(file, id, kind)`, which replaced `isBareFileName`, and
  the TSDoc of `Source.file` claims no more than the check does.
  `importSheets` enforces the same rule (`INVALID_ARGUMENT`). This rule
  replaced C49. **[assumed 2026-12-18, reported]** `isSourceFileName`, and `isSha256Hex` for C80,
  are in the internal `checks.ts`, which `index.ts` does not export (C1);
  the decision names the function, not where it lives.
  Tests: `D:x.pdf`, `a.pdf:evil`, `CON`, `x.pdf.`, another source's id with
  the right extension, and the wrong extension for the kind are each
  `INVALID` with path `doc.sources.<id>.file`; `<id>.pdf`, `<id>.png`,
  `<id>.jpg` and `<id>.tif` are accepted for their kinds only;
  `importSheets` refuses each bad name.
- **C83. `Calibration.aZoom` and `bZoom`.** `Calibration` has
  `readonly aZoom: number` and `readonly bZoom: number`, the view zoom (CSS
  pixels per sheet pixel) when `a` and when `b` was clicked. They record how
  closely each end was clicked and never feed a length: `feetPerPixel` and
  `calibrationImpact` read only `a`, `b` and `distanceFt`. Rule V5: both are
  finite and greater than 0. `projectFile.ts` validates them (paths
  `doc.sheets.<id>.calibration.aZoom` and `.bZoom`) and writes a calibration
  in the order `a, b, aZoom, bZoom, distanceFt, enteredText, calibratedAt`.
  `setCalibration` copies the seven fields (C58) and throws for a zoom that
  is not finite (`NON_FINITE`) or not greater than 0 (`INVALID_ARGUMENT`);
  two calibrations that differ only in a zoom are different, so setting the
  second is a change (C53).
  Tests: the validator and `setCalibration` refuse `aZoom` or `bZoom` equal
  to 0, negative, `NaN` or `Infinity`; a project file round trip keeps both
  zooms; `feetPerPixel` gives the same result whatever the zooms are.
- **C84. `SheetRaster`: orientation tag and PDF page record**
  (`ARCHITECTURE.md` sections 4 and 8.4). `SheetRaster` has, after
  `pxPerPoint`:
  - `readonly orientationTag: number | null` — image: the EXIF/TIFF
    orientation value found in the header; recorded, never applied; `null`
    if none, and for PDF pages.
  - `readonly orientationApplied: false` — always `false`: no render recipe
    applies a tag.
  - `readonly pdfPage: { view: [number, number, number, number]; rotate: 0 | 90 | 180 | 270; userUnit: number } | null`
    — PDF: `page.view`, `page.rotate` and `page.userUnit` as read at import;
    image: `null`.

  Rule V4: `orientationTag` is `null` or an integer from 0 to 65535
  (what was found is recorded, also when it is not one of 1 to 8);
  `orientationApplied` is exactly `false`; `pdfPage` is `null` or an object
  with exactly those three properties, `view` an array of four finite
  numbers, `rotate` one of 0, 90, 180, 270 and `userUnit` finite and greater
  than 0; `pdfPage` is `null` exactly when `pxPerPoint` is `null`; and
  `orientationTag` is `null` when `pdfPage` is not. (`ARCHITECTURE.md` 8.4,
  "Value rules for the new fields", states the same ranges and ties.)
  `importSheets` validates the same
  (`NewSheet.raster` carries the new fields). The writer's order for a
  raster is `widthPx, heightPx, pxPerInch, pxPerPoint, orientationTag,
  orientationApplied, pdfPage`, and for a `pdfPage` `view, rotate, userUnit`.
  The TSDoc of `SheetRaster.pxPerPoint` reads: "PDF only: the `scale`
  passed to `page.getViewport` for level 0, which includes `UserUnit` and
  `/Rotate`. That is pixels per 1/72 in of paper as displayed, not per
  default user-space unit when `UserUnit` ≠ 1; `pxPerInch = 72 × pxPerPoint`.
  Otherwise `null`." (As `ARCHITECTURE.md` 8.4 says.)
  **[assumed 2026-12-18, reported]** Three things the decision leaves open:
  (1) The type of `pdfPage` has a name, `PdfPageRecord` (exported), and
  `view` is a read-only tuple of four numbers (C2).
  (2) Codes of `importSheets`: a raster field of the wrong type or outside
  its values, and a broken tie, is `INVALID_ARGUMENT`; a number in
  `pdfPage.view` or `userUnit` that is `NaN` or infinite is `NON_FINITE`,
  as for `pxPerInch` (C8, C54).
  (3) Paths in a file: a `view` that does not have four entries is reported
  at `...raster.pdfPage.view`, an entry that is not a finite number at
  `...raster.pdfPage.view.<index>` (a hole is such an entry, C104). The
  three ties relate two values each
  (`pdfPage` and `pxPerPoint`, both ways; `orientationTag` and `pdfPage`);
  each is reported at `doc.sheets.<id>.raster.pdfPage`, the later of the two
  places in the walk (C77). These three are all the ties of rule V4 (C103).
  Tests: a file is `INVALID`, with the path of the offending value, for
  `orientationApplied: true`, a missing field, a fractional or negative
  `orientationTag`, a `view` of three numbers or with `NaN`, `rotate` 45,
  `userUnit` 0, `pdfPage` set while `pxPerPoint` is `null` and the reverse;
  a round trip keeps an image raster (tag 6, `pdfPage` null) and a PDF
  raster (`userUnit` 2, `rotate` 90) unchanged; `importSheets` refuses the
  same bad rasters.
- **C85. Run numbers.** `Sheet` has `readonly nextRunNumber: number` (its
  last property) and `Run` has `readonly number: number` (after `sheetId`).
  Rule V4: `nextRunNumber` is a positive safe integer. Rule V7: each run's
  `number` is a positive safe integer less than its sheet's `nextRunNumber`,
  and no two runs on one sheet share a number. `createRun` sets
  `run.number = sheet.nextRunNumber` and increments `nextRunNumber` in the
  same command; its argument type has no number, so numbers are never passed
  in by the caller. `importSheets` sets `nextRunNumber` to 1 (`NewSheet` has
  no such field). Deleting runs never lowers the counter, and neither does
  a `removeLastVertex` that deletes its run; undo restores run and counter
  together. `projectFile.ts` reads and writes both fields in interface
  order. The number is what the user sees ("Run 3"); stored ids are never
  shown. The Lengths panel that shows it is later in Phase 1; the fields are
  in now because they are stored.
  **[assumed 2026-12-18, reported]** Paths in a file: a number at or above the counter, and a
  number that an earlier run of the same sheet has (earlier in the walk, so
  the later run is the one reported), are both at `doc.runs.<id>.number`. A
  `createRun` on a sheet whose counter cannot go up within the safe integers
  (`nextRunNumber` is `Number.MAX_SAFE_INTEGER`) throws `INVALID_ARGUMENT`
  and changes nothing; the decision does not name this case.
  Tests: `createRun` three times on a sheet gives 1, 2, 3; deleting run 2
  leaves run 3 numbered 3, and the next run gets 4; undoing a `createRun`
  restores both the run set and `nextRunNumber`, and redo gives the same
  number again; two sheets each start at 1; a `removeLastVertex` that
  deletes a one-segment run does not lower the counter. `parseProjectFile`
  refuses two runs of one sheet with the same number, a number at or above
  `nextRunNumber`, and a missing or non-integer `number` or
  `nextRunNumber`.
  Outside the core (behaviour, later in Phase 1): the Lengths row shows
  "Run N" and `data-run-number`, and both are unchanged for the other runs
  after a run is deleted.

### `commands.ts`

- **C51. Shape.** `Command.type` is a `string`, so that tests and later phases
  can define commands of their own; the built-in values are `COMMAND_TYPES`.
  `label` is fixed per type (`COMMAND_LABELS`): Add sheets, Rename sheet,
  Reorder sheets, Delete sheets, Rotate sheet, Set scale, Draw run, Draw
  segment, Remove last segment, Delete runs, Edit project info. It is what
  follows "Undo" in the interface.
- **C52. Factories never throw** and read no document. Everything is checked
  by `apply`, before its first mutation. The arguments are read when `apply`
  runs.
- **C53. No change, no trace.** When the requested state is already there,
  `apply` assigns nothing, because Immer reports a new but equal array or
  object as a change. The cases are listed per command: empty lists, the same
  name, the same order, quarter turns that are a multiple of 4, an identical
  calibration, an info patch that changes nothing.
- **C54. `importSheets` takes sheets without `rotation` and `calibration`**
  (`NewSheet`). A sheet always enters unrotated and uncalibrated, so a
  calibration can only come from `setCalibration` and its checks. Sheet names
  are trimmed and must not be empty (`EMPTY_NAME`). Every stored field is
  validated (C47): `INVALID_ID`, `DUPLICATE_ID`, `UNKNOWN_SOURCE`,
  `PAGE_INDEX_OUT_OF_RANGE`, `INVALID_RASTER_SIZE`, `INVALID_TIMESTAMP`,
  `NON_FINITE`, `INVALID_ARGUMENT`. A sheet may refer to a source of the same
  command or to one already in the document. Since the architecture lock a
  source comes with its `sha256` (C80) and a file name of the form C81
  requires, `NewSheet.raster` carries all seven raster fields (C84), and a
  sheet enters with `nextRunNumber` 1 (C85).
- **C55. `reorderSheets`** throws `NOT_A_PERMUTATION` for anything that is not
  exactly the current ids, each once, including a value of the wrong type.
- **C56. `deleteSheets` / `deleteRuns`** treat their list as a set (an id
  listed twice is deleted once). One unknown id (`UNKNOWN_SHEET`,
  `UNKNOWN_RUN`) and nothing is deleted.
- **C57. `rotateSheet`** throws `NON_INTEGER_TURNS` for anything that is not
  an integer.
- **C58. `setCalibration`** copies the seven fields: `a`, `b`, `aZoom`,
  `bZoom`, `distanceFt`, `enteredText`, `calibratedAt` (five until C83 added
  the zooms). It throws
  `DEGENERATE_CALIBRATION` exactly when `feetPerPixel` would. The bounds test
  is `-1 <= x <= widthPx + 1` and `-1 <= y <= heightPx + 1` for both points
  (exactly 1 px outside is allowed), else `CALIBRATION_OUT_OF_BOUNDS`.
  `enteredText` must be a string and `calibratedAt` canonical. A zoom that
  is not finite throws `NON_FINITE`, one that is not greater than 0
  `INVALID_ARGUMENT` (C83).
- **C59. `createRun` / `appendVertex`** use the same minimum segment length:
  `Math.hypot(dx, dy) < 1e-6` between consecutive vertices throws
  `ZERO_LENGTH_SEGMENT` ("zero-length segment" for `appendVertex` above means
  this threshold). Vertices that are not consecutive may coincide. Codes:
  `INVALID_ID`, `DUPLICATE_ID` (C3), `UNKNOWN_SHEET`, `SHEET_NOT_CALIBRATED`,
  `TOO_FEW_VERTICES`, `NON_FINITE`, `UNKNOWN_RUN`. `createRun` also gives the
  run its number (C85).
- **C60. `updateProjectInfo`** accepts `name`, `jobNumber`, `takeoffBy` and
  `notes` only. Any other property, including `createdAt` (which never
  changes), throws `INVALID_ARGUMENT` instead of being dropped silently. All
  four are trimmed at both ends; only `name` must not be empty.

### `store.ts`

- **C61. `dispatch` returns a boolean**: `true` when the document changed,
  `false` for a command that changed nothing. `canUndo`, `canRedo`,
  `undoLabel`, `redoLabel` (`string | null`), `revision` and `isDirty` are
  live read-only properties.
- **C62. Listeners** are called synchronously once the store is fully updated,
  in subscription order, from the list as it was at the moment of the change.
  If one throws, the rest are still called and the first error is then
  rethrown; the change stays.
- **C63. No re-entry.** `dispatch`, `undo` or `redo` called from inside a
  command's `apply` or from a listener throws `REENTRANT_DISPATCH` and changes
  nothing. A listener may read the store and call `markSaved`. The store's
  `validate` check (C87) runs inside its dispatch and is held to the same
  rule (C105).
- **C64. Coalescing.** A dispatch merges into the top history entry only when
  it carries a non-empty `coalesceKey` and the store's most recent change was
  a dispatch with the same key. An undo, a redo, or a dispatch without that
  key ends the chain; a dispatch that changed nothing or threw does not. The
  merged entry keeps the first label. `revision` still goes up by 1 for each
  merged dispatch.
- **C65. A dispatch that changes nothing** keeps the history, the redo stack
  and the revision, and notifies nobody.
- **C66. Saving.** `revision` starts at 0 and never goes down. `markSaved(r)`
  needs an integer `0 <= r <= revision` (`INVALID_ARGUMENT`) and is not a
  change. `isDirty` is "revision differs from the last marked revision":
  revisions are compared, not documents. A new store counts as saved at
  revision 0, so whoever creates a project writes its first file.
- **C67. Always frozen.** The text above says "frozen in development". The
  core cannot tell development from production (it has no access to the
  environment) and Immer freezes by default, so the state is deep-frozen
  always (Immer's own freezing stops at an object that is already frozen;
  the store does not: C116). `createDocStore` freezes the initial document
  in place and trusts
  it: it does not validate, also when it is given a `validate` option (C87).
- **C87. The store checks every result** (`ARCHITECTURE.md` section 6 puts
  the core part here; the app passes the check later in Phase 1).
  - `projectFile.ts` exports
    `validateProjectDoc(doc: unknown): { ok: true } | { ok: false; path: string; problem: string }`:
    exactly the document part (V1-V10) of what `parseProjectFile` and
    `serializeProjectFile` check, done by the same code, with C77 paths.
  - `errors.ts` has the code `INVALID_DOCUMENT` (the closed list of C7 has
    29 codes).
  - `store.ts`:
    `createDocStore(initialDoc, options?: { validate?: (doc: ProjectDoc) => { ok: true } | { ok: false; path: string; problem: string } })`.
    Store check: `validate` runs on every document a dispatch produces,
    before commit, merged (coalesced) dispatches included. On failure
    nothing changes, as for a command that throws (document, history, redo
    stack and revision unchanged, no listener called), and `dispatch` throws
    `INVALID_DOCUMENT` with the message
    `<command type>: <path>: <problem>`. Undo and redo are not checked.
    From later in Phase 1 on, the app always passes `validateProjectDoc`;
    the bare slice creates its store without the option, and
    `serializeProjectFile` (C73) still refuses an invalid document at save.
    Without the option (the bare slice, and core unit tests of the store)
    the rules of a valid document are not checked; the exact-undo check of
    C115 runs all the same. C67 still holds for the initial
    document: `createDocStore` does not validate it.
  - `commands.ts`, header, rule 3 reads: "A valid document stays valid.
    Applied to a valid document, a command either throws or produces a
    valid document. Commands are written to keep it so, and the store
    enforces it: a result that fails `validateProjectDoc` is refused with
    `INVALID_DOCUMENT` and never reaches the saved file." Rule 2 is
    unchanged.
  - `model.ts`, header, "Valid document", has after V10: "Later phases.
    References between objects of the document become V-rules in the phase
    that adds them, and the store's check (store.ts) enforces them on every
    command. A catalog key is never a V-rule: a key the catalog does not
    know is kept and reported, never a reason to refuse a document."
  - **[assumed 2026-12-18, reported]** What the decision leaves open: the verdict type has a
    name, `DocValidationResult` (in `model.ts`, so that `store.ts` does not
    import `projectFile.ts`), and the options type is `DocStoreOptions`;
    both are exported. The paths of `validateProjectDoc` start with `doc`,
    as in a file, and a value that is not an object at all has the path
    `doc`. A dispatch that changes nothing (C65) is not checked, because it
    produces no document. An answer of `validate` that is not an object with
    `ok` exactly `true` refuses the dispatch, also when it is malformed. A
    `validate` that throws: its error passes unchanged and nothing changes.
    A refused dispatch does not end a coalescing chain (as a dispatch that
    threw, C64). Options that are not an object, or a `validate` that is
    not a function, throw `INVALID_ARGUMENT` when the store is made.

  Tests: a test-defined command (`Command.type` is a plain string) that
  writes an invalid document — a run left with one vertex, a vertex id used
  twice — is refused with `INVALID_DOCUMENT`; document, history, redo stack
  and revision are unchanged and no listener is called. `validateProjectDoc`
  agrees with `parseProjectFile` on the document part for every existing
  invalid-file case. Property test with fast-check (installed, 4.11.1):
  random sequences of the eleven Phase 1 commands, with good and bad
  arguments, on a store with the check; after every dispatch, undo and redo
  `validateProjectDoc` passes and `serializeProjectFile` does not throw, and
  undoing everything gives a document deep-equal to the initial one. A
  recorded benchmark (not a gate) of one dispatch with the check at 5,000
  runs of 6 vertices.
  The property test is in `commands.test.ts`, the store tests and the
  benchmark in `store.test.ts`. Benchmark as recorded on 2026-12-18 (build
  container: Linux, 4 CPUs, Node 22; median of 15 dispatches of one
  `appendVertex`, three runs of the test): about 6 to 7 ms without the
  check, about 27 to 28 ms with it; `validateProjectDoc` alone about 20 ms.
  Not measured on Windows. (Since C115 and C116 every dispatch also replays
  its patches and freezes what it changed; C115 has the numbers after
  that.)

### `derive.ts`

- **C68. The order of summation is fixed**, so that an implementation and a
  test agree to the last bit: each segment's pixel length times feet per
  pixel, summed in vertex order, is a run; runs summed in `runOrder` order are
  a sheet; sheet totals summed in `sheetOrder` order are the project. (Not:
  pixels summed first and converted once.) Segment `i` of a run is
  `distanceFt(sheet, v[i], v[i+1])`, bit for bit (C90).
- **C69. `projectTotalFt`.** `runCount` counts all runs. `totalFt` covers the
  calibrated sheets. `uncalibratedSheetsWithRuns` is the list of sheet ids, in
  `sheetOrder` order, whose runs could not be included; it is empty for every
  document the commands can produce.
- **C70. `calibrationImpact`.** `afterFt` is what `sheetTotalFt` will return
  once the new calibration is set. `changePct` is
  `(newFpp − oldFpp) / oldFpp × 100`, the percentage by which every length on
  the sheet changes; it is defined even when the sheet has no runs. Only `a`,
  `b` and `distanceFt` are read, and the sheet bounds are not checked here
  (`setCalibration` does that).
- **C71. A broken document is reported, not measured.** The derive functions
  do not re-validate, but a missing run, sheet or calibration, a degenerate
  calibration or a non-finite coordinate throws (`UNKNOWN_RUN`,
  `UNKNOWN_SHEET`, `SHEET_NOT_CALIBRATED`, `DEGENERATE_CALIBRATION`,
  `NON_FINITE`) instead of yielding a number. So does a run list that is not
  exactly the runs, each once (`UNKNOWN_RUN`, C113).
- **C90. `distanceFt`.**
  `distanceFt(sheet: Sheet, a: Point, b: Point): number`, evaluated exactly
  as `distance(a, b) * feetPerPixel(sheet.calibration)`. It throws
  `SHEET_NOT_CALIBRATED` when `sheet.calibration` is `null`, and
  `NON_FINITE` / `DEGENERATE_CALIBRATION` as `feetPerPixel` does. Element
  `i` of `segmentLengthsFt` equals `distanceFt(sheet, v[i], v[i+1])` bit for
  bit (C68 is otherwise unchanged; both go through one private function).
  Every conversion from pixels to feet outside the core goes through this
  function: the Measure tool, the live preview, the labels. It is the one
  place a scale that differs by direction would land if the owner ever needs
  one.
  Tests: `distanceFt` equals `segmentLengthsFt` element by element on
  random runs, compared bitwise; it throws `SHEET_NOT_CALIBRATED` on an
  uncalibrated sheet and `NON_FINITE` on a non-finite point. Optional and
  cheap: a step in the verify script that fails if `src/engine` or `src/ui`
  imports `feetPerPixel` or `sheetFeetPerPixel`.
  The optional verify-script step is not written: it lies outside the core
  folders and belongs to whoever builds `src/engine` and `src/ui`.

### `projectFile.ts`

- **C72. `newProjectDoc(info, makeId, nowIso)`.** `info` is
  `{ name, jobNumber?, takeoffBy?, notes? }`: strings, trimmed, `''` when
  absent. `nowIso` is a canonical timestamp string, not a function. `makeId`
  is called exactly once. Codes: `EMPTY_NAME`, `INVALID_TIMESTAMP`,
  `INVALID_ID`, `INVALID_ARGUMENT`.
- **C73. `serializeProjectFile` validates first** and throws
  `INVALID_PROJECT_FILE` for a file that `parseProjectFile` would not accept.
  Writing something that cannot be read back only postpones the failure to the
  day the project is reopened.
- **C74. The steps of `parseProjectFile`**, in order: skip one leading
  byte-order mark; `NOT_JSON`; `NOT_A_PROJECT` (not an object, or the wrong
  `format`); a `schemaVersion` that is not an integer of at least 0, or that
  the top-level object has twice (C117), is
  `INVALID`; one greater than the current version is `NEWER_VERSION`, without
  looking at anything else in the file; a property that any object of the
  text has twice is `INVALID` (C117); migrate step by step (a missing step,
  a step that throws, or a wrong resulting version is `INVALID`, path
  `schemaVersion`); validate everything; success. `migratedFrom` is present
  only when a migration ran. **[lock: later in Phase 1]** The
  `NEWER_VERSION` result also carries the file's `appVersion` when that is a
  string (C95).
- **C75. Deterministic means canonical key order.** Plain `JSON.stringify`
  follows insertion order, and that changes when undo brings a deleted entry
  back. The writer therefore orders every object: fields in the order of
  their interface, `sources` and `view.sheets` by ascending id, `sheets` in
  `sheetOrder` order, `runs` in `runOrder` order. Files that are deep-equal
  give identical text.
- **C76. Migrations** are `{ fromVersion, migrate(file) }`, each going up
  exactly one version. Validation runs once, after the last step.
- **C77. Paths in `INVALID` messages.** The message is `<path>: <problem>`.
  The path is property names, map keys and array indices joined by dots, down
  to the offending value: `doc.runs.Ab3xK9mQ2pLw.vertices: needs at least 2
  entries`. (The example above puts `vertices` into the problem text; the path
  now always leads to the value itself.) `projectFile.ts` has the table of
  which path each problem gets, and the order in which a file is walked. Tests
  check the path and the `: `; the wording after it is free.
  `validateProjectDoc` (C87) gives the same path and problem as two
  properties, and the store joins them the same way.
- **C78. Ids in `view` need not resolve.** The view block is not part of the
  undoable document and may mention a sheet that has been deleted (its view is
  kept in case the deletion is undone). `currentSheetId` must be `null` or a
  well-formed id; the keys of `view.sheets` must be well-formed ids, each with
  finite `zoom > 0`, `cx` and `cy` and nothing else. Readers ignore entries
  for sheets that do not exist.
- **C79. The file that is returned** is made of plain objects and arrays with
  exactly the listed properties, and is not frozen. `parseProjectFile` throws
  only when its argument is not a string (`INVALID_ARGUMENT`).

### `names.ts`

- **C82. Project folder names and the one device-name test.**
  - `isWindowsDeviceName(name: string): boolean` (`ARCHITECTURE.md`
    section 7 gives the rule and uses this name). It takes the
    part of `name` before the first dot, removes trailing spaces and dots,
    and compares it, ignoring case, with `CON`, `PRN`, `AUX`, `NUL`,
    `COM0`-`COM9` and `LPT0`-`LPT9`, where the superscript digits `¹ ² ³`
    count as digits. So `NUL .txt`, `con.backup`, `COM0` and `LPT¹` are
    device names; `CONSOLE` and `COM10` are not. This is the only
    device-name test in the program: `projectFolderName` uses it and so does
    the path guard in the main process.
  - `projectFolderName(name: string, taken: readonly string[]): string`,
    pure. Steps, in order: (1) each of `< > : " / \ | ? *` and every control
    character becomes `-`, and so does an unpaired surrogate (C106);
    (2) runs of white space become one space;
    (3) leading and trailing dots and spaces are removed, and an empty
    result becomes `Project`; (4) if the result is a device name by the test
    above, a `_` is put in front; (5) the name is cut to
    `PROJECT_FOLDER_NAME_MAX_CHARS` and trailing dots and spaces are removed
    again; (6) it is made unique, ignoring case, against every entry of
    `taken` and the reserved name `Archive`, by adding ` (2)`, ` (3)`, ...,
    first shortening the name, and removing trailing dots and spaces once
    more, so that the result with its suffix stays within the cap. It throws
    `INVALID_ARGUMENT` when `name` is not a string or `taken` is not an
    array of strings.
  - `PROJECT_FOLDER_NAME_MAX_CHARS = 40` (provisional; it keeps paths well
    under 260 characters).
  - Tests, as a table: `North Wing Bid 2/14` gives `North Wing Bid 2-14`;
    `Boiler Room Rev.` gives `Boiler Room Rev`; `AUX` gives `_AUX`;
    `con.backup` gives `_con.backup`; `NUL .txt` gives `_NUL .txt`; `COM0`
    gives `_COM0`; three spaces give `Project`; `Archive` gives
    `Archive (2)`; `Annex` with taken `['annex']` gives `Annex (2)`; a
    60-character name is cut to at most 40 with no trailing dot or space,
    also after a suffix. Property tests: the result never holds a forbidden
    character, never ends in a dot or a space, is never longer than 40, is
    never equal, ignoring case, to a taken name, and
    `isWindowsDeviceName(result)` is always false. One more property test
    belongs with the path guard (main process): every name
    `projectFolderName` returns passes the path guard.
  - Outside the core (platform, bare slice): creating a project named
    `Bid 2/14` makes exactly one direct sub-folder of the library root, and
    Home lists it.
  - **[assumed 2026-12-18, reported]** What the decision leaves open, as coded:
    `isWindowsDeviceName` never throws, and a value that is not a string is
    not a device name. A "space" is U+0020. A "control character" is Unicode
    category Cc (U+0000 to U+001F and U+007F to U+009F), so a tab or a line
    break becomes `-` in step 1, before step 2 looks at white space; "white
    space" is whatever `\s` matches (C22). The cap counts UTF-16 code units,
    the unit Windows counts paths in, and a cut never splits a surrogate
    pair (it cuts one unit earlier). "Ignoring case" errs towards a
    collision: two names are the same when their `toLowerCase()` forms are
    equal or their `toUpperCase()` forms are. The result also never starts
    with a dot or a space and is never empty.

### Reconciliation of the core pass (2026-12-18)

Added when the implementation and the independent suite were brought
together after the core pass. Each item settles something both sides had to
read for themselves; none changes a rule above.

- **C97. `describePaperScale`: the non-standard text in feet and inches
  (OD2), in detail.** The text is exactly
  `'≈ 1" = ' + formatFeetInches(feetPerPx * pxPerInch, { precision: 1 }) + ' (not a standard scale)'`
  (C33), except where that would read exactly like the nearest standard
  scale's own value; there, and only there, the precision is `1 / 16`
  (C109). So the rounding is that of C25: to the nearest inch, half an inch
  away from zero, with the carry into the feet (`12.99` ft per paper inch
  reads `13'-0"`, never `12'-12"`), feet always written (`0'-7"`), no
  thousands separators. Only the text is rounded: `inchesPerFoot`,
  `nearest`, `deviationPct` and `isStandard` are worked out on the unrounded
  numbers, so a scale can read `≈ 1" = 8'-3" (not a standard scale)` while
  being only a little over 2.5 % off `1/8" = 1'-0"` (`8'-3"` begins at
  98.5 in per paper inch, which is 96 / 98.5 − 1 = −2.538 %; at exactly
  −2.5 % the scale is 98.46 in per paper inch and reads `8'-2"`. The
  sentence said "2.5 % off" until the second reconciliation; no behaviour
  changed). A scale of less than half a real inch per
  paper inch reads `≈ 1" = 0'-0" (not a standard scale)`: the formula is
  not bent for it (such a "scale" is a drawing enlarged more than twice
  life size, or a mistyped calibration, and the words "not a standard scale"
  are the warning). The limit is unchanged: a non-standard scale above
  `MAX_FORMAT_FEET` (1e12) feet per paper inch throws `INVALID_ARGUMENT`.
  The text of a non-standard scale never holds a decimal point or `ft`.
  Nothing in the core calls `formatDecimalFeet` any more; its TSDoc says it
  is not for the screen (OD1 b).
  Tests: 9.31 ft per paper inch reads `9'-4"`; 6.5 in reads `0'-7"`;
  1e12 ft reads `1000000000000'-0"`; the property test over random
  calibrations compares the whole text with the formula above and checks
  for no decimal point and no `ft`.
- **C98. The readings marked [assumed 2026-12-18, reported] stand.** In
  C81 (where `isSourceFileName` lives), C82, C84, C85, C87 and C89, and the
  `-0` sentence of C86, the core pass settled what a decision left open.
  The independent suite was written from those sentences and passes, and
  `ARCHITECTURE.md` (sections 4 to 8 and 10) and `SPEC.md` say nothing
  different. They are contract like the rest of this file until the owner
  or a review changes one; the mark stays so that it can be found.
  `isSourceFileName` and `isSha256Hex` stay internal (C1): the layers
  outside the core build a source file name as `<id>.<ext>` themselves and
  `validateProjectDoc` is their check.
- **C99. The domain of OD1's property test.** "Every finite decimal feet
  value typed with up to 4 decimals" means a value above 0 and at most
  100,000 ft (0 is `ZERO` and more is `TOO_LARGE`, C23), typed bare or with
  a feet mark, with or without thousands separators (C20). For each, the
  parsed feet are exactly `Number(text)` with the commas and the mark
  removed, and `normalized` holds no decimal point and no `ft`.
- **C100. "Not an object", and a property that is `undefined`**
  (`projectFile.ts`, all three users of the one definition). Where the
  document or the file needs an object, an array is not one: it is refused
  at the value's own path, as step 3 of C74 does for the file itself. A
  property that is present with the value `undefined` is present (C14 is
  about options, not about documents): a known one is refused at its own
  path, because `undefined` is not a value of its type, and an unknown one
  is refused at its own path like any other unknown property. No JSON text
  can carry such a property, so this concerns `validateProjectDoc` and
  `serializeProjectFile` only.
- **C101. `createDocStore(doc, null)`** throws `INVALID_ARGUMENT`, and so
  does `{ validate: null }`: only `undefined` counts as absent (C14, C87).
  C105 has the whole rule for options objects.
- **C102. What is left open on purpose** (C12 applied to C87 and C77).
  When a document breaks several rules, the problem reported is the first
  one the walk of `projectFile.ts` meets; beyond that order, which of
  several problems is named is not specified, and tests break one rule per
  case (an order list with both a missing and a repeated entry is such a
  case). `validateProjectDoc` is for plain data, which is all the store and
  the reader ever hand it; what it does with a Proxy or with a property
  whose getter throws is not specified.

### Second reconciliation (2026-12-18)

Added when the independent suite was complete (it now covers `derive.ts`,
`projectFile.ts` and `names.ts` too) and its open questions were settled.
C103, C105 and C107 write down what the code already did; C104 and C106
changed code, and say where.

- **C103. What rule V4 does not tie together.** The ties of rule V4 are the
  three of C84 and no others: `pdfPage` is `null` exactly when `pxPerPoint`
  is `null`, and `orientationTag` is `null` when `pdfPage` is not. That is
  the list `ARCHITECTURE.md` 8.4 gives ("Value rules for the new fields"),
  and section 5 defines a PDF page, for the core, from the raster alone
  ("`pxPerPoint` not null means a PDF page"). So at version 1:
  - **the raster is not tied to the `kind` of its source.** A sheet of a
    `pdf` source with an image-shaped raster (`pxPerPoint` and `pdfPage`
    `null`), and a sheet of an `image` or `tiff` source with a PDF-shaped
    one, are valid: `importSheets` stores them, `validateProjectDoc` passes
    them, and they are written and read back;
  - **`pxPerInch` is not tied to `pxPerPoint`.** A PDF-shaped raster whose
    `pxPerInch` is not `72 × pxPerPoint`, or is `null`, is valid.

  The TSDoc of `SheetRaster.pxPerPoint` ("PDF only", "`pxPerInch = 72 ×
  pxPerPoint`", C84) says what the import of 8.4 writes; rule V4 does not
  check it, and the header of `model.ts` now says so. No length is at stake:
  none of these fields feeds one (`ARCHITECTURE.md` 8.4, "Never from
  metadata"), and a raster that does not fit its file is what the size step
  of the reproducibility check (8.5, step 2) is there to find before a tile
  is written. A wrong pair would at worst give a wrong paper-scale name
  (C92), which is a display.
  **Open, reported, and to be decided before the bare slice is handed
  over:** whether version 1 should have either tie. This pass added none,
  because neither `ARCHITECTURE.md` nor a decision states one and both test
  suites already build documents without them. The timing matters because
  version 1 freezes at the hand-over (section 4): a tie added later is a
  stricter stored-field rule and needs a schema bump and a migration, while
  a tie added now and regretted later can be dropped without one. If a tie
  is wanted it is one comparison in `checks.ts`, `kind === 'pdf'` exactly
  when `pxPerPoint` is not `null`, and `pxPerInch === 72 * pxPerPoint`
  compared exactly (8.4 fixes that form, and a JSON round trip keeps a
  double); the tests named here then turn round, and the rasters of the
  fixtures that put a PDF raster on a TIFF or an image source need the
  right kind.
  Tests: a PDF source with an image-shaped raster, an image and a TIFF
  source with a PDF-shaped raster, and a PDF raster with `pxPerInch` 150 or
  `null` against `pxPerPoint` 300/72, are each accepted by `importSheets`
  (also on a store with the check), by `validateProjectDoc` and by a
  serialize and parse round trip.
  **Decided 2026-12-19, at the join of the bare slice, before version 1
  froze; this replaces the two bullets above and the open paragraph.** Both
  ties are in version 1:
  - a sheet's raster is tied to the `kind` of its source: `pxPerPoint` is
    not `null` exactly when the source is a `pdf` (so a PDF page has
    `pdfPage` and no orientation tag, by the ties above, and a sheet of an
    `image` or `tiff` source has neither);
  - on a PDF page `pxPerInch` is exactly `72 × pxPerPoint`, compared with
    `===` (so it is never `null` there). On an image or TIFF sheet
    `pxPerInch` stays free: a number, or `null` when the file said nothing.
  Why, from the code: the only writer of a raster is the import, and it
  writes exactly this. `src/raster/level0.ts` makes `pxPerInch: 72 * s`
  from the `pxPerPoint` `s` it renders at, and `src/raster/import.ts`
  stores both from the same page, with `kind: 'pdf'` on the source; the
  image and TIFF paths (later in Phase 1) have no page in points to give.
  `src/raster/service.ts` already refuses to render a sheet whose
  `pxPerPoint` or `pdfPage` is null ("this version draws PDF pages only"),
  so a PDF source with an image-shaped raster was a document the program
  could store but never show. A tie added now can be dropped later without
  a schema bump; one added after files of version 1 exist could not.
  Where: the sheet checks of `importSheets` (`commands.ts`, so a store
  never holds a document the save would refuse) and `validateProjectDoc`
  (`projectFile.ts`, reported at `doc.sheets.<id>.raster.pxPerPoint` for
  the kind tie and at `.pxPerInch` for the resolution tie; the store's
  own field checks run first, so a malformed field is still reported as
  before). Error code `INVALID_ARGUMENT`; no new code.
  Tests turned round: `commands.test.ts` and `commands.spec.ts` ("ties the
  raster to the kind of its source, and pxPerInch to 72 x pxPerPoint"),
  `projectFile.test.ts` ("the ties of a raster to its source (C103)"),
  `projectFile.spec.ts` (the same, plus the limits case now pairs
  `pxPerPoint` 5e-324 with `pxPerInch` 72 × 5e-324). Test documents that
  put an image raster on a PDF source were given the right kind
  (`derive.spec.ts` uses a TIFF source; the reference model of
  `docModel.ts` picks a raster of the source's kind).
- **C104. A hole in an array is an entry whose value is `undefined`.** An
  array can have a length and still lack an entry (`delete list[1]`,
  `new Array(4)`, `list.length = 3`). No JSON text carries a hole, but a
  document or an argument built in the program can. Every array the core
  checks is read by index, so a hole is never skipped, and it is refused
  exactly as an entry that is `undefined` would be:
  - `validateProjectDoc` and `serializeProjectFile` report it at the entry,
    `<array path>.<index>`: `doc.sheets.<id>.raster.pdfPage.view.2`,
    `doc.runs.<id>.vertices.1`, `doc.sheetOrder.3`, `doc.runOrder.0`. The
    number of entries is still looked at first where it is fixed: a `view`
    whose length is not 4 is reported at `...view` (C84).
  - Commands throw the code they have for an entry of the wrong type in
    that place: `importSheets` `INVALID_ARGUMENT` (a hole in `sources`, in
    `sheets` or in a `pdfPage.view`), `createRun` `INVALID_ARGUMENT` (a hole
    in `vertices`; a list of two holes is two long, so it is not
    `TOO_FEW_VERTICES`), `reorderSheets` `NOT_A_PERMUTATION` (C55),
    `deleteSheets` `UNKNOWN_SHEET` and `deleteRuns` `UNKNOWN_RUN` (an entry
    that is no id of theirs, of whatever type, is an unknown id; C56).
    Nothing changes.
  - Lists that are arguments of other functions follow the same rule:
    a `taken` list with a hole is not an array of strings
    (`projectFolderName`, `INVALID_ARGUMENT`, C82), and an
    `options.migrations` with a hole is not a list of migrations
    (`parseProjectFile`, `INVALID_ARGUMENT`, C5, C79).

  What changed in the code: `pdfPage.view` was read with `Array.prototype
  .map`, which skips a hole; the hole was then refused by a line written
  "for the type checker", in the file at `...view` instead of at the entry.
  It is read by index now. The `taken` list and the migrations list were
  checked with `every`, which also skips a hole, and the function then
  failed with a `TypeError` on the missing entry, against C82 and C79; both
  use one index loop now (`everyEntry` in `checks.ts`, internal).
  An array that carries a named property beside its entries (`view.extra =
  1`) is not plain data: the property is neither read nor written, and what
  the check says about it is not specified (C102). No file can hold one, so
  nothing a file could keep is dropped.
  Tests: a hole at each index of a `view`, of a `vertices` list and of each
  order list is refused by `validateProjectDoc` and by
  `serializeProjectFile` at `<array path>.<index>`, with the same path and
  problem from both; four holes are reported at index 0; a `view` of four
  numbers and a hole beyond them is reported at `...view`. Each command
  refuses a hole with the code named above and changes nothing.
  `projectFolderName` with a hole in `taken`, and `parseProjectFile` with a
  hole in `options.migrations` (also for a version-0 text, for which a step
  is looked up), throw `INVALID_ARGUMENT`.
- **C105. Options objects, and the store's check as part of its
  dispatch.** `createDocStore(doc, options?)`, `dispatch(command, opts?)`
  and `parseProjectFile(text, options?)` treat their options alike:
  `undefined` is "no options" (C14); anything else must be an object that
  is not an array, so `null`, a primitive, a function and an array throw
  `INVALID_ARGUMENT`; a listed property is read as an ordinary property and
  checked (C101); **any other property is not read**. An options object is
  not stored, so nothing can be lost by ignoring a property, unlike in a
  document (C47) or an info patch (C60). What the functions do with an
  object of another class (a `Map`, a class instance) follows from that
  and is not otherwise specified.
  The `validate` callback of C87 runs inside the dispatch it checks:
  `dispatch`, `undo` or `redo` called from it throws `REENTRANT_DISPATCH`
  and changes nothing (C63). If it lets that error out, the dispatch is
  refused with it, as for any error it throws (C87). It may read the store,
  and sees the state from before the dispatch.
  Tests: an array as options is refused by all three functions; an unknown
  property is ignored (a store given `{ check: ... }` checks nothing, one
  given `validate` and more still checks; an unknown dispatch option is not
  a coalesce key); `dispatch`, `undo` and `redo` from inside `validate`
  throw `REENTRANT_DISPATCH` and the outer dispatch still goes through.
- **C106. `projectFolderName`: unpaired surrogates, and invisible
  characters** (C82). A project name is a JavaScript string and can hold
  half of a character outside the basic plane without its other half (a
  high surrogate not followed by a low one, or a low one not preceded by a
  high one; pasted text that was cut in the wrong place has them). Such a
  half has no UTF-8 form. A layer that writes the name as UTF-8 puts U+FFFD
  in its place, and the folder on disk then has another name than the one
  this function returned: the name is no longer "made once" by the function
  (`ARCHITECTURE.md` section 7), and the next name is compared with a list
  read from disk that does not hold what was asked for. So **step 1 also
  turns every unpaired surrogate into `-`**; a whole pair is one character
  and is kept, and the cut of step 5 never splits one (C82). The result of
  `projectFolderName` is therefore always well-formed UTF-16, whatever the
  name and the taken list hold. This is a change of the code
  (`\p{Cs}` joined the forbidden class of step 1), made at the second
  reconciliation. `ARCHITECTURE.md` section 7 names the nine characters and
  the control characters only; it does not speak of this case, so this is
  an addition to report, not a contradiction. (Observed on the build
  container, Linux and Node 22: `mkdir` of a name with a lone `\uD800`
  creates a folder whose name holds U+FFFD. Not observed on Windows.)
  Invisible characters that are neither control characters (category Cc)
  nor white space to `\s` are **kept**: a zero width space (U+200B), a
  right-to-left override (U+202E), a soft hyphen (U+00AD). They are legal
  in a Windows file name, and the library is the owner's own folder, not a
  place where a look-alike name fools anyone. Two folder names can
  therefore look the same on screen; Home shows the project's name, not the
  folder's.
  Tests: a lone high or low surrogate at the start, in the middle and at
  the end, the two halves in the wrong order, and each end of the two
  surrogate ranges, give `-`; a whole pair is kept, also next to a lone
  half; U+D7FF and U+E000 are ordinary characters; the three invisible
  characters above are kept. Property tests: the result never holds an
  unpaired surrogate for any name and any taken list, and is the same
  string after a trip through UTF-8.
- **C107. Two readings in `units.ts` that stay as they are.** The owner
  decision leaves the parser unchanged (OD1), and these follow from its
  rules; they are written down because a typed decimal is now expected and
  each is one slip away from one.
  - `10 .5` (a space before the point) is two numbers, so it is 10 ft and
    0.5 in, read back as `10'-0 1/2"`: `.5` is a number (C20), and a number
    after the feet is inches, as in the `40'.6` of C21. It is not 10.5 ft.
    The read-back is what shows the slip (`ARCHITECTURE.md` section 5: "so
    a misread is visible before it is applied"). The other slips around a
    point are not lengths at all: `10. 5`, `10 . 5`, `10..5` and `10.5.`
    are `NOT_A_LENGTH`, and `.5 6` is `MIXED_DECIMAL_FEET`.
  - `10,500` is 10,500 ft: a comma only ever groups thousands (C20). A
    comma is never a decimal point: `10,5`, `10,50`, `10,5000` and `,5` are
    `NOT_A_LENGTH`. So is `0,500` since the core review (C111): it was read
    as 500 ft, and that one is not a reading that can stay.

  Whether the calibrate box should say more about `10 .5` than its
  read-back does is a question for `parseHint` (C93, later in Phase 1) and
  the owner; nothing is decided here and the parser is not touched.
  Tests: the texts above, with the exact feet and `normalized`.

### Core review (2026-12-18)

Three adversarial reviews of the finished core (measurement, document and
file, and mutation testing of the two test suites) produced 18 findings.
Each was reproduced first. A real one got a failing test in the real suites
and then a fix; a surviving mutant got the missing test and no change of
code. Where a clause below replaces older wording, the older clause now
points here. Every number in this section was measured in the build
container (Linux, Node 22); nothing here was run on Windows.

- **C108. `turnDeg` and `bearingDeg`: exact at a reversal, and no answer
  from an overflow.** `turnDeg(a, b, c)` is evaluated exactly as:

  ```
  (ux, uy) = (b.x - a.x, b.y - a.y)        (vx, vy) = (c.x - b.x, c.y - b.y)
  each vector is divided by 2 ** clamp(floor(log2(max(|x|, |y|))), -1022, 1023)
  cross = ux * vy - uy * vx                dot = ux * vx + uy * vy
  degrees = Math.atan2(cross, dot) * 180 / Math.PI;  -180 becomes 180;  never -0
  ```

  It replaces the difference of two bearings (C28). Each bearing is rounded
  on its own, so for a run that doubles straight back their difference came
  out as 179.99999999999994 or as −179.99999999999997 (a left turn) instead
  of 180: for 119,959 of the 319,200 whole-pixel legs (1..399, −400..399)
  tried with the old formula. With the cross and dot products of the two directions, whole-pixel
  coordinates give an exact `cross` and `dot`: a reversal is exactly 180,
  straight on is exactly 0, and the sign of a turn is the sign of `cross`.
  Dividing by a power of two changes no bit of a direction; it only keeps the
  products from overflowing or vanishing for very long or very short legs.
  The result agrees with the old formula to within 1e-9 degrees everywhere
  else. `bearingDeg` and `turnDeg` now throw `NON_FINITE` when a difference
  of coordinates overflows (C8): `bearingDeg((-1e308, -1e308), (1e308, 1.7e308))`
  returned 45 for a direction of 53.47 degrees, because both differences had
  become `Infinity`.
  Tests: reversals on 200,000 whole-pixel pairs are exactly 180; collinear
  whole pixels exactly 0; the documented form bit for bit; legs of
  `Number.MAX_VALUE` and `Number.MIN_VALUE`; the overflow cases
  (`geometry.spec.ts`, `geometry.test.ts`).

- **C109. `describePaperScale`: a tie is a tie, and a non-standard text
  never reads like the standard scale.** Two changes.
  - *Nearest.* The nearest entry is the one with the smallest
    `Math.abs(12 / s.inchesPerFoot - feetPerPaperInch * 12)`: the difference
    in real inches per paper inch. It is the same order as C33's relative
    difference (`|actual − standard| / standard` equals
    `|1/standard − feetPerPaperInch| / feetPerPaperInch`, and the divisor is
    the same for every entry), but `12 / s.inchesPerFoot` is an exact whole
    number for all 19 entries, so a scale half way between two entries is a
    tie in the arithmetic as well. As a relative difference of reciprocals,
    9 ft to the paper inch was 0.11111111111111116 from `1/8"` and
    0.111111111111111 from `1" = 10'`, and the engineering scale won a tie
    that C33 gives to the architectural one. Now 9, 18 and 36 ft to the
    paper inch are `1/8"`, `1/16"` and `1/32" = 1'-0"`.
  - *Text.* A scale more than 2 % off a large standard scale can round to
    that scale's own whole inches: 4 % off `1" = 1'-0"` is 11.54 in to the
    paper inch and read `≈ 1" = 1'-0" (not a standard scale)`. The text is
    now: `toTheInch = formatFeetInches(feetPerPaperInch, { precision: 1 })`;
    `standardItself = formatFeetInches(1 / nearest.inchesPerFoot, { precision: 1 })`;
    when the two are equal the value is written with `{ precision: 1 / 16 }`
    instead (`≈ 1" = 0'-11 9/16" (not a standard scale)`), otherwise
    `toTheInch` as before. This only happens for the scales of `1/2"` and
    larger (half an inch is more than 2 % of the value only below 25 in to
    the paper inch), and 2 % of the smallest value among them (4 in, for
    `3" = 1'-0"`) is still more than 1/32 in, so the finer text can never
    equal the standard's either. OD2 and
    `ARCHITECTURE.md` section 5 say "to the nearest inch"; this is the one
    place where the core does not, because the words would otherwise
    contradict themselves. Still feet and inches only, never decimal feet.
  Tests: the ties, the six texts of the review and a sweep over every
  standard scale from 2 % to 15 % off (`scale.spec.ts`, `scale.test.ts`).

- **C110. `calibrationPrecision`: the warning names the cure that works.**
  With `bestPossiblePct = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / MAX_ZOOM + 1 / MAX_ZOOM) / baselinePx`:

  ```
  warning = 'short-baseline'  when baselinePx < SHORT_BASELINE_PX
                              and bestPossiblePct > CALIBRATION_ERROR_WARN_PCT
          = 'zoomed-out'      otherwise, when estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT
          = 'short-baseline'  otherwise, when baselinePx < SHORT_BASELINE_PX
          = null              otherwise
  ```

  C89 said `'zoomed-out'` wins whenever both reasons apply. The note for
  `'zoomed-out'` tells the user to zoom in closer on each end
  (`ARCHITECTURE.md` section 10). A 40 px baseline clicked at zoom 16, the
  largest there is, has an estimate of 0.3125 %: the user was told to zoom
  in and could not. Under 50 px (with the constants as they are) no zoom
  reaches 0.25 %, and the warning is `'short-baseline'`: use a longer
  dimension. From 50 px up `'zoomed-out'` still wins, because zooming in is
  the cheaper cure. `estimatedErrorPct` is unchanged in every case.
  `scale.ts` now imports `MAX_ZOOM` from `view.ts` (no cycle: `view.ts`
  imports neither). `ARCHITECTURE.md` does not say which reason wins; this
  is the core's reading.
  Tests: 40 px and 49 px at zoom 16; exactly 50 px; the property against the
  rule above (`scale.spec.ts`, `scale.test.ts`).

- **C111. A grouped number does not start with 0.** The grouped forms are
  `[1-9][0-9]{0,2}(,[0-9]{3})+` and the same followed by `\.[0-9]+`.
  `0,500` matched the old form `[0-9]{1,3}(,[0-9]{3})+` and was read as
  500 ft. Nobody groups a number under 1,000; `0,500` is half a foot written
  with a decimal comma, and as a calibration distance it made every length
  on the sheet 1,000 times too long without a word. `0,500`, `0,125`,
  `00,500`, `000,006`, `0,000` (not `ZERO` either) and `01,250` are
  `NOT_A_LENGTH`. A number that is not grouped keeps its leading zeros
  (`007`, `0500`), and `1,000`, `10,000`, `100,000` read as before. The
  owner decision says the parser was not changed for OD1; this is the one
  change since, it only refuses, and it is reported as a contract question.
  `1,500` stays 1,500 ft: a comma followed by exactly three digits after a
  first group of 1 to 999 is thousands, as C107 says.
  Tests: every `0,ddd`, `00,ddd` and `000,ddd` with and without a feet mark
  (`units.spec.ts`), and the forms in `units.test.ts`.

- **C112. A rotation of `-0`.** `-0 === 0`, so a view or a `fitView`
  argument with rotation `-0` is valid and means 0 (C9: a `-0` input counts
  as 0). `zoomAt`, `panBy`, `fitView` and `clampView` copied it into their
  result, against "no result contains `-0`". They return `0` now.
  `rotateBy` already did.
  Tests: `view.spec.ts` ("a rotation of -0 ..."), `view.test.ts`.

- **C113. A run list that is not the runs is reported.** `sheetTotalFt`,
  `projectTotalFt` and `calibrationImpact` throw `UNKNOWN_RUN` unless
  `doc.runOrder` is exactly the keys of `doc.runs`, each once (rule V9). A
  run named twice was measured twice (450 ft for a sheet of 230 ft); a run
  the list left out was missing from every total (10 ft). Both are broken
  documents, and C71 and the header of `derive.ts` promise that a broken
  document is never given a number. The whole list is checked, also when
  the total of a sheet is asked for that the bad entry is not on.
  `segmentLengthsFt`, `runLengthFt` and `distanceFt` read one run and its
  sheet and are unchanged. The black-box suite had one assertion that
  expected the 10 ft (quoting "the sheet's runs are the entries of
  `doc.runOrder` whose run has this `sheetId`"); it now expects
  `UNKNOWN_RUN`.
  Tests: `derive.spec.ts` ("a run list that does not match the runs ..."),
  `derive.test.ts`.

- **C114. A valid document can hold a length too large to total or to
  write. Not changed; a decision is wanted.** "Vertices may lie anywhere"
  (V7), and a calibration distance has no upper limit in V5. So a valid
  document can hold a run whose length overflows (`sheetTotalFt` and
  `projectTotalFt` throw `NON_FINITE`, C8 and C71) or whose total is above
  `MAX_FORMAT_FEET` (the total is a correct number and `formatFeetInches`
  throws `INVALID_ARGUMENT`). Neither is a wrong figure: both are reported,
  as the contract says. What follows for the shell: a total and its text
  can throw for a valid document, and the tally must show "too large to
  show" instead of failing. No click can produce such a run (a click lands
  within a few sheet widths of the sheet), only a damaged or hand-made
  file. The alternative is a bound in V7 (and on `distanceFt` in V5): it
  would make every total finite, but it could not make every total writable
  without also limiting how many runs a project has, and it needs a number
  nobody has chosen. A bound can only be added safely before files of
  version 1 exist outside the build, because afterwards it would refuse
  files that were valid. This is left to the owner's side or the next
  review.
  Tests: the two cases are pinned as they are (`derive.spec.ts`, "a valid
  document whose lengths are beyond a number or beyond the formatters").

- **C115. The store proves that a change can be undone exactly.** After
  the recipe of a command has run, and before the `validate` option is
  asked, `dispatch` replays the patches it is about to keep: the inverse
  patches applied to the new document must give the old one, and the
  patches applied to the old document the new one, value for value. If
  either does not, the dispatch is refused with `INVALID_DOCUMENT`
  (message `<command type>: doc: the change cannot be undone exactly ...`)
  and nothing changes, as for any refused dispatch. This runs on every
  store, with or without `validate`.
  Why: Immer 11.2.14 loses a patch when a recipe changes an object of the
  draft and also puts that same object into an object or array the recipe
  builds. Undo then brought back a document that was not the one before
  the command (a sheet total of 20 ft came back as 10 ft or as 40 ft in the
  review's cases), and nothing reported it. No command of Phase 1 does
  this (rule 4 of `commands.ts`: a command stores copies), so nothing that
  works today is refused; the check is for the commands of later phases,
  where one slip would make undo lie. Sharing that Immer handles exactly
  (an unchanged draft object placed a second time; a changed object used
  again in the same list) is still accepted. No error code was added: the
  closed list of C7 stays at 29, and `INVALID_DOCUMENT` now also covers
  "could not be undone exactly", with the path `doc`.
  Cost, recorded and not a gate, at 5,000 runs of 6 vertices, one
  `appendVertex`, median of 15, three runs of the benchmark in
  `store.test.ts`: 11 to 13 ms without `validate` (6 to 7 ms before), 30 to
  36 ms with it (27 to 28 ms before). A dispatch that only changes project
  notes went from 0.004 ms to 0.009 ms. `ARCHITECTURE.md` gives a dispatch
  no time budget; if one is set, the replay is the first thing to look at
  (it is two `applyPatches` and two comparisons of about 1 ms each at that
  size).
  Tests: three commands that share a changed object are refused on stores
  with and without `validate`, the document, history and revision
  unchanged; commands that store copies are accepted; a property over
  random sequences of sharing and copying commands in which every accepted
  dispatch undoes and redoes exactly (`store.spec.ts`, `store.test.ts`).

- **C116. Frozen all the way down, also below an object that was already
  frozen.** Immer's freezing stops at an object that is already frozen. A
  command that stored an object frozen only at its top (an
  `Object.freeze({ a: {...} })` from the caller) left the inner object
  writable inside the committed document: a later write to it changed the
  document without a patch, an undo step or a listener. The store now
  freezes everything a dispatch, undo or redo put into the document, by
  walking the new document next to the previous one and skipping only what
  is the same object as before (that part is frozen already). C67 holds
  without the exception.
  Tests: `store.spec.ts` ("deeply frozen, whatever a command stores"),
  `store.test.ts`.

- **C117. A file with one property twice is refused.** `JSON.parse` keeps
  the last of two equal property names and reports nothing. A text with two
  calibration distances opened with the second; with two runs of one id,
  with the second; with two `doc` objects, as the second document; and a
  text that said `schemaVersion` 2 and then 1 opened as version 1. The
  writer never writes such a text, so one that has it was damaged or edited
  by hand, and which reading is meant cannot be told. `parseProjectFile`
  now scans the text it has parsed:
  - `schemaVersion` twice in the top-level object is `INVALID` with the
    path `schemaVersion`, before the version is looked at (also when both
    say a newer version).
  - A newer version is still `NEWER_VERSION` and nothing else is looked at
    (C74): a duplicate further in does not change that answer.
  - Otherwise the first property, in the order of the text, whose name its
    object already has is `INVALID` with its C77 path
    (`doc.sheets.<id>.calibration.distanceFt`, `doc.runs.<id>`, `doc`,
    `doc.runs.<id>.vertices.0.x`), before any migration step runs.
  - Names are compared as the strings they stand for (`"x"` and `"\u0078"`
    are one name). `format` is judged as `JSON.parse` read it (the last
    one), so a text whose last `format` is wrong is `NOT_A_PROJECT`.
  The scan keeps its own stack and reads the text once. Cost, recorded and
  not a gate: a 4.1 MB file of 5,000 runs opens in about 50 ms instead of
  about 33 ms.
  Tests: `projectFile.spec.ts` ("a file in which a property is written
  twice is refused": the review's cases, every property line of the
  fixture written a second time, and a property over random files),
  `projectFile.test.ts`.

- **C118. Tests the mutation review found missing.** Nineteen changes to
  the code that no test of the black-box suite noticed. No code was changed
  for them; each has a test now, and each mutant was applied to a private
  copy of the current code and seen to fail the black-box suite.
  - Totals at the size of a real takeoff (D23, D27 to D30, G18): 600 runs
    on each of three sheets and one run of 3,000 segments, at 8 px per
    foot so that every expected total is an exact whole number
    (`derive.spec.ts`).
  - A coalesced chain of several hundred dispatches is one undo step that
    takes everything back and one redo step (ST36, ST37, ST39, ST40;
    `store.spec.ts`).
  - The reader returns `0` for a `-0` in `pageIndex`, `byteLength` and
    `pdfPage.rotate` (P51, P52, P66; `projectFile.spec.ts`).
  - `projectFolderName` cuts beside a surrogate pair at the four corners of
    the surrogate ranges, in step 5 and in step 6 (N20, N25, N26;
    `names.spec.ts`).
  - A negative `schemaVersion` is `INVALID` before any migration step is
    looked up, also when a caller's step claims that version (P34;
    `projectFile.spec.ts`).
  - A fraction is never the feet number, also when a fraction of an inch
    follows: `1/2' 1/2"`, `1/2'-1/2"`, `1/2 ft 1/2 in`, `3/4' 1/2` are
    `NOT_A_LENGTH` (U43; `units.spec.ts`).
  - `zoomAt` evaluates `s + (c - s) * (zoom / newZoom)` bit for bit, as its
    TSDoc gives it (V23; `view.spec.ts`).

## Decided at the architecture lock (2026-12-18), not yet coded

The design review of the architecture decided the changes below. The first
two groups (C80 to C90) **are coded** (2026-12-18): their wording has moved
into the sections above, under the same clause numbers, and each has one
line here as a record. C91 is coded too (2026-12-19, see its entry).
**Nothing else of the other groups (C92 to C96, Phase 2) is in `src/core`
yet.** For those, this section is the work list for the
next build session: what changes in the core contract or in the project
file, when it must be in, and the tests that prove it. Where an entry and
the text above differ, the entry is the decision and the text above is what
the code does today. When an entry has been coded and its tests pass, move
its wording into the sections above, remove the matching **[lock]** mark,
and leave one line for the entry here. If an entry disagrees with
`ARCHITECTURE.md`, stop and report it, as for the rest of this file. (The
owner decision OD1 and OD2 at the top of this file is a later decision and
is not one of these entries; its core part is coded, C97.)

Rules for all entries:

- **The file format stays at `CURRENT_SCHEMA_VERSION = 1`.** No project file
  has been released, so new stored fields are added to version 1 with no
  migration. The validator stays strict (C47): a file without a new field is
  `INVALID`. Every stored-field change is therefore in the first group, so
  that the first build that writes a project file already writes the final
  version-1 shape. The bare slice is the first release of the project file:
  from the day it is handed to the owner, version 1 is frozen, and any later
  change to a stored field needs a schema bump and a migration
  (`ARCHITECTURE.md` section 4).
- Every new export is re-exported from `index.ts` and added to the export
  list in `index.test.ts`. Every new threshold is an exported constant (C16).
- Existing tests and helpers that build a document or a project file by hand
  need the new required fields.
- A constant marked provisional is an engineering choice the owner has not
  confirmed. It is never a reason to loosen a test.
- "When" is one of: **core pass before the slice**, **bare slice**, **later
  in Phase 1**, **Phase 2** (the placements `ARCHITECTURE.md` uses).

### Core pass before the slice

Coded and tested in `src/core` before the bare slice is built.

- **C80. `Source.sha256`.** Coded 2026-12-18. Now under `model.ts`, `ids.ts`.
- **C81. Source file names.** Coded 2026-12-18. Now under `model.ts`, `ids.ts`.
- **C82. `names.ts`: project folder names and the one device-name test.**
  Coded 2026-12-18. Now under `names.ts`.
- **C83. `Calibration.aZoom` and `bZoom`.** Coded 2026-12-18. Now under
  `model.ts`, `ids.ts`.
- **C84. `SheetRaster`: orientation tag and PDF page record.** Coded
  2026-12-18. Now under `model.ts`, `ids.ts`.
- **C85. Run numbers.** Coded 2026-12-18. Now under `model.ts`, `ids.ts`.
- **C86. `levelSize` in `tiles.ts`.** Coded 2026-12-18. Now under `tiles.ts`.
- **C87. The store checks every result.** Coded 2026-12-18. Now under
  `store.ts`.
- **C88. TSDoc wording only.** Coded 2026-12-18. Now under "All modules".

### Bare slice

- **C89. `calibrationPrecision` replaces `calibrationBaselineWarning`.**
  Coded 2026-12-18. Now under `scale.ts`.
- **C90. `distanceFt` in `derive.ts`.** Coded 2026-12-18. Now under
  `derive.ts`.

### Later in Phase 1

- **C91. History targets** (`store.ts`). **Coded 2026-12-19** as written
  below: `HistoryTarget`, `undoTarget`/`redoTarget` and `sheetsTouchedBy`
  are exported from `index.ts`; the tests are `src/core/history.test.ts`
  (one case per command type, with a guard that fails for a type without a
  case). The workspace side is in `src/app/workspace.ts` (`undoOrRedo`) and
  the end-to-end checks are in `tests/e2e/tools.spec.ts` ((a), with Delete
  and with a drawing change, and (c)); (b) needs a way to delete a sheet,
  which this version does not have on screen, so it is covered by the unit
  tests of the workspace only. The wording stays here rather than moving
  into the `store.ts` section, to keep this pass small.
  New exported type
  `HistoryTarget = { readonly label: string; readonly sheetIds: readonly Id[] }`
  (sheet ids in order of first appearance, no duplicates). `DocStore` gains
  the live read-only properties `undoTarget: HistoryTarget | null` and
  `redoTarget: HistoryTarget | null`; `undoLabel` and `redoLabel` stay and
  equal `target?.label ?? null`. Each history entry records the ids of the
  sheets it changed, worked out once when the entry is pushed or merged
  (merging takes the union). A patch under `sheets/<id>` touches that sheet.
  A patch under `runs/<runId>` touches the run's `sheetId`, read from the
  document after the change, or from the document before it when the run
  was removed. Order lists, `info` and `sources` touch no sheet. A later
  phase that adds a top-level map of drawn objects extends this rule; the
  unit test fails for any command type without a case. A pure helper
  `sheetsTouchedBy(before: ProjectDoc, after: ProjectDoc, patches: readonly Patch[]): Id[]`
  may be exported for tests. `Command`'s shape is unchanged: no command
  names its sheets. What the workspace does with the targets (which sheet
  becomes current, the one notice format) is `ARCHITECTURE.md` section 6,
  "Keeping the session in step".
  Tests, one case per Phase 1 command type: `createRun`, `appendVertex`,
  `removeLastVertex`, `deleteRuns`, `rotateSheet` and `setCalibration`
  touch their sheet; `importSheets` the new sheets; `deleteSheets` the
  deleted sheets; `renameSheet` its sheet; `reorderSheets` and
  `updateProjectInfo` none. A coalesced chain over one sheet gives that
  sheet once. `undoTarget` and `redoTarget` move correctly through
  dispatch, undo and redo.
  Outside the core (end-to-end, both backends, later in Phase 1): (a) draw
  a run on sheet A, switch to B, press Ctrl+Z: A is current, the run is
  gone and the notice names A ("Undid Draw run on A"). (b) Delete the
  current sheet, press Ctrl+Z: the sheet is back and current; press Ctrl+Y:
  the sheet now at its old position, else the one before, is current and
  nothing errors. (c) Undo an import while another sheet is open: the
  imported sheets disappear, the current sheet stays and the notice is
  "Undid Add sheets" (the command's fixed label, never a file name).
- **C92. Paper-scale basis and deviation detail** (`scale.ts`). One function
  and one constant decide whether a paper scale can be named:
  ```ts
  paperScaleBasis(raster: SheetRaster):
    | { pxPerInch: number; from: 'pdf-page' | 'image-header' }
    | { reason: 'no-resolution' | 'implausible-page-size' }
  ```
  It is worked out from the raster alone. `pxPerInch` `null` gives
  `'no-resolution'`. Otherwise, when `widthPx / pxPerInch` or
  `heightPx / pxPerInch` is greater than `MAX_PLAUSIBLE_PAPER_IN`, it gives
  `'implausible-page-size'`. Otherwise it gives the stored `pxPerInch` with
  `from: 'pdf-page'` when `pxPerPoint` is not `null` and `'image-header'`
  when it is. `MAX_PLAUSIBLE_PAPER_IN = 60` (provisional; an engineering
  bound, not a rule about drawings; exactly 60 in is accepted). The stored
  `pxPerInch` is never changed. `describePaperScale` is called only with
  the `pxPerInch` of a basis (this replaces the last sentence of C33).
  `PaperScaleDescription` gains `detail: string | null`:
  `` `${Math.abs(deviationPct).toFixed(1)} % off` `` when `isStandard` and
  `|deviationPct| > DEVIATION_SHOWN_ABOVE_PCT`, else `null` (also `null`
  when not standard). `DEVIATION_SHOWN_ABOVE_PCT = 0.5` (provisional).
  `text` and `STANDARD_SCALE_TOLERANCE_PCT = 2` are unchanged. The `detail`
  part is optional and is dropped if Phase 1 runs long; the basis is not.
  Nothing here feeds a length.
  Tests: basis — `pxPerInch` `null` gives `'no-resolution'`; 14,400 x
  10,800 px at 72 dpi (200 x 150 in) and at 96 dpi give
  `'implausible-page-size'`; the same raster at 300 dpi gives 300 from
  `'image-header'`; a 36 x 48 in PDF page (`pxPerPoint` set) gives
  `'pdf-page'`; a side of exactly 60 in is accepted and 60.01 in is not.
  Detail — `null` at exactly 0.5 % deviation; `0.6 % off` at +0.6 %;
  `1.9 % off` at −1.9 %; `null` for a non-standard result.
  Outside the core (end-to-end, later in Phase 1): on the half-size fixture
  calibrated on a truth dimension the chip shows half the printed scale and
  the notice carries the page-size wording; a generated large PNG whose
  header says 72 dpi shows "Scale set (paper scale unknown)" and no scale
  name; the chip tooltip contains the typed text.
- **C93. `parseHint` in `units.ts`.**
  `parseHint(text: string): ParseHint | null` with
  `ParseHint = { code: 'DECIMAL_MAY_BE_INCHES' | 'WHOLE_MAY_BE_INCHES'; alternativeFeet: number; type: string }`.
  It returns non-null only when `parseFeetInches(text)` is ok and the
  tidied text is one number with no feet or inch marker.
  `DECIMAL_MAY_BE_INCHES`: the number has a decimal point followed by
  exactly 1 or 2 digits whose whole-number value is 1 to 11;
  `alternativeFeet` = whole part + that value / 12; `type` is
  `<whole>-<value>`, or `<value>"` when the whole part is 0.
  `WHOLE_MAY_BE_INCHES`: a whole number from 1 to 11;
  `alternativeFeet = n / 12`; `type` is `<n>"`. `type` is what the user
  could have typed instead; the dialog builds its sentence from it.
  `parseFeetInches` is unchanged, and a bare number is still feet (confirmed
  by owner decision OD1, 2026-12-18).
  Examples (the unit-test table): `10.11` → DECIMAL, 10 + 11/12, `10-11`.
  `40.5` → DECIMAL, 40 + 5/12, `40-5`. `10.06` → DECIMAL, 10 + 6/12,
  `10-6`. `.5` → DECIMAL, 5/12, `5"`. `40.25`, `40.12` and `40.125` →
  `null`. `6` → WHOLE, 0.5, `6"`. `12`, `40` and `0.0` → `null`. `40'`,
  `40-6`, `6"`, `40 ft` and an unparseable string → `null`.
  Outside the core (end-to-end, bare slice): typing `10.5` or `10-6` shows the
  read-back `= 10'-6"`. (Later in Phase 1: typing `10.11` shows
  `cal-parse-hint`, and Enter applies 10.11 ft, read back as
  `= 10'-1 5/16"`.)
- **C94. `tidyFileView` in `projectFile.ts`.**
  `tidyFileView(view: unknown): { view: ProjectFileView; dropped: string[] }`
  returns a view that satisfies rule F5, so the saved view can never block
  a save. `currentSheetId` is kept if it is `null` or a well-formed id, and
  is `null` otherwise. Each `sheets` entry is kept when its key is a
  well-formed id and its value has finite `cx` and `cy` and a finite
  `zoom > 0`; only those three properties are copied. `dropped` lists the
  removed paths (`view.sheets.<key>`, `view.currentSheetId`,
  `view.<unknown>`). It never throws. F5, `parseProjectFile` and
  `serializeProjectFile` are unchanged: reading stays strict. The autosave
  calls it before serializing and logs what was dropped.
  Tests: `NaN` `cx`, `zoom` 0, a negative `zoom`, `Infinity`, an extra
  property, a malformed key, a view that is not an object and an entry that
  is not an object are each tidied into a view that `serializeProjectFile`
  accepts, with the dropped paths listed; a valid view comes back
  deep-equal with `dropped` `[]`.
- **C95. `NEWER_VERSION` names the version that wrote the file.**
  `parseProjectFile`: the `NEWER_VERSION` failure result gains an optional
  `appVersion: string`, present when the file's top-level `appVersion` is a
  string. Nothing else in a newer file is looked at, as now (C74). The
  message names that version. The change is additive. Update the
  `ParseProjectFileResult` TSDoc and C74.
  Tests: `NEWER_VERSION` carries `appVersion` when it is a string and omits
  it when it is a number or missing.
- **C96. Deep nesting never throws (a test; a fix only if the test fails).**
  `parseProjectFile` on a 100,000-deep nested array and on an equally deep
  object returns a refusal (`NOT_JSON`, `NOT_A_PROJECT` or `INVALID`) and
  never throws. This is C79 held to its word: a stack overflow inside
  `JSON.parse` or inside the validator is caught and reported as a refusal.
  Note from the reconciliation (2026-12-18): the independent suite already
  holds C79 at a depth of 200,000 (`projectFile.spec.ts`, "copes with
  hostile sizes and nesting"), and it passes with the code as it is. It
  expects the code C74 gives when `JSON.parse` itself copes with the depth
  (`NOT_A_PROJECT` for a bare nested array or object), which Node 22 does.
  If an engine's `JSON.parse` ever gives up at that depth, this entry allows
  `NOT_JSON` as well, and that test is then widened to the three codes named
  here; the reader is not changed to match the test.

### Phase 2

Nothing in this list is coded in Phase 1, with the one exception its second
item names. It is written now so that Phase 2 does not have to change
Phase 1 rules:

- References between objects (a connection from a run's end vertex to
  another run's vertex, anything attached to pipe) point at vertex ids, and
  become V-rules in the phase that adds them (C87, C88). A catalog key is
  never a V-rule.
- The `migrate` signature (C76) stays as it is until a migration step needs
  ids. The first real migration brings its own test outside the core, the
  pre-upgrade copy. It is coded in Phase 2, or sooner if a stored field has
  to change after the bare-slice hand-over (`ARCHITECTURE.md` section 4).
  The golden-file test is not part of this list: it starts with the bare
  slice (`PLAN.md` Stage 5, Golden files), and every later version opens
  its files.
- Rule V7 requires `Run.props` to be `null` today. Phase 2 gives `props` a
  shape and widens V7, with a schema bump and a migration that keeps `null`
  as "unassigned" (`ARCHITECTURE.md` 16.2).

### Decided and not changing the core

Recorded so that nobody "fixes" these:

- `reorderSheets` and its unit tests stay, although Phase 1 has no control
  on screen that reorders sheets.
- `parseFeetInches` is unchanged: a bare number is feet, and a typed decimal
  is decimal feet (owner decision OD1, 2026-12-18; C93 only adds a hint). It
  is never read as feet.inches. What is shown is always feet and inches.
- One scale per sheet. There is no calibration in two directions; C90 is
  the place it would land.
- Lengths are summed unrounded (C68). The Lengths panel only adds a line of
  text about rounding.
- The source-changed check on re-render needs nothing from the core beyond
  C80.
