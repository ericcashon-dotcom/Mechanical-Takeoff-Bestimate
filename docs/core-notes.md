# `src/core` — precise semantics

Companion to `ARCHITECTURE.md` sections 4–6 and 10. This file pins down the
behaviour of the pure domain core exactly enough that an implementation and an
independently written test suite must agree. Where this file and
`ARCHITECTURE.md` disagree, stop and report it; do not pick one silently.

`core` is pure TypeScript: no DOM, no Node APIs, no React, no I/O, no clock and
no randomness except through injected functions. Runtime dependency allowed:
`immer`. Nothing else.

**State of this file (2026-12-18).** Everything down to clause C79 describes
the core as it is coded and tested today, except the few passages marked
**[lock]**. Those, and the last section, "Decided at the architecture lock
(2026-12-18), not yet coded", describe changes the design review decided and
the code does not have yet. The last section lists every such change, with
when it must be in and the tests that prove it.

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
- A bare number is **feet**: `40` → 40, `40.5` → 40.5, `.5` → 0.5.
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
  **relative** difference; ties go to architectural. `deviationPct` is signed,
  `(actual − standard) / standard × 100`. `isStandard` when
  `|deviationPct| ≤ 2`. `text` is `≈ 1/8" = 1'-0"` when standard, else
  `≈ 1" = 9.31 ft (not a standard scale)` (feet per paper inch, 2 decimals).
  Labels: architectural `1/8" = 1'-0"`, `1-1/2" = 1'-0"`; engineering
  `1" = 20'`.
- `calibrationPrecision(cal: Calibration): { estimatedErrorPct: number; warning: 'zoomed-out' | 'short-baseline' | null }`
  **[lock: bare slice, C89; it replaces `calibrationBaselineWarning(cal)`,
  which is what the code has today: true when the baseline is shorter than
  200 sheet pixels]**. With `baselinePx = Math.hypot(b.x - a.x, b.y - a.y)`:
  `estimatedErrorPct = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / aZoom + 1 / bZoom) / baselinePx`.
  `warning` is `'zoomed-out'` when `estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT`
  (strictly greater), else `'short-baseline'` when
  `baselinePx < SHORT_BASELINE_PX`, else `null`. Constants:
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

**[lock]** Section 4 of `ARCHITECTURE.md` now also shows the stored fields
decided at the lock (`Source.sha256`, `Calibration.aZoom` and `bZoom`, three
more `SheetRaster` fields, `Sheet.nextRunNumber`, `Run.number`). The code
does not have them yet: C80, C83, C84 and C85 in the last section.

## `commands.ts` and `store.ts`

A command is `{ type, label, apply(draft: Draft<ProjectDoc>): void }` built by
a factory per command type. Factories validate against nothing; `apply`
validates against the draft and throws `CoreError` leaving the document
untouched.

| Factory | Effect | Throws |
|---|---|---|
| `importSheets({ sources, sheets })` | adds sources and sheets, appends to `sheetOrder` in the given order | duplicate ids; sheet referencing unknown source; page index out of range; non-positive raster size |
| `renameSheet(sheetId, name)` | trims; | unknown sheet; empty name |
| `reorderSheets(order)` | replaces `sheetOrder` | not a permutation of the current order |
| `deleteSheets(sheetIds)` | removes sheets, their runs (from `runs` and `runOrder`); sources stay | unknown sheet |
| `rotateSheet(sheetId, quarterTurns)` | adds ±90° steps, normalised | unknown sheet; non-integer turns |
| `setCalibration(sheetId, calibration)` | sets or replaces the sheet's calibration (there is no command to clear one) | unknown sheet; degenerate calibration; points outside the sheet rectangle by more than 1 px |
| `createRun({ id, sheetId, vertices })` | adds run, appends to `runOrder` | unknown sheet; **sheet not calibrated** (`SHEET_NOT_CALIBRATED`); fewer than 2 vertices; duplicate ids; non-finite coordinates; consecutive vertices closer than 1e-6 px |
| `appendVertex(runId, vertex)` | appends | unknown run; duplicate vertex id; zero-length segment |
| `removeLastVertex(runId)` | removes the last vertex; a run left with fewer than 2 vertices is deleted | unknown run |
| `deleteRuns(runIds)` | removes | unknown run |
| `updateProjectInfo(patch)` | shallow-merges into `info` (trimmed strings) | empty name |

Vertices may lie anywhere (a run may be drawn past the sheet edge); only
calibration points are range-checked.

`createDocStore(initialDoc)`:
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
  throws `SHEET_NOT_CALIBRATED` when the sheet has no calibration.
  **[lock: bare slice, C90]**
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
  at least 2 entries`).
- Validation is hand-written (no schema library): every field's type; finite
  numbers; rotation in the allowed set; ids resolve (sheet → source, run →
  sheet, order arrays match maps exactly); raster sizes positive integers;
  calibration non-degenerate; no runs on an uncalibrated sheet. Unknown
  properties anywhere are **rejected** (`INVALID`, naming the path): a field
  this version does not understand must never be dropped silently on the next
  save. New fields always come with a schema version bump.
- `CURRENT_SCHEMA_VERSION = 1`. `migrations` is an ordered list; version 1
  needs none, but the mechanism exists and is tested with a synthetic v0.

## Clarifications

Added with the `src/core` API skeleton; nothing above this heading was
edited then (the passages marked **[lock]** were added on 2026-12-18). Each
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
  closed list of 28 strings (`CORE_ERROR_CODES` in `errors.ts`, which has the
  table of what each means and who throws it; **[lock]** 29 once C87 adds
  `INVALID_DOCUMENT`). Tests identify an error by its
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
  `MAX_FORMAT_FEET` (1e12), `ID_LENGTH` (12). **[lock]** More constants come
  with C82, C89 and C92.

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
  `40.`), grouped in threes (`1,250`, `1,250.5`) and fraction (`1/2`). No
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
- **C28. `turnDeg`** is `bearingDeg(b, c) - bearingDeg(a, b)` brought into
  (−180, 180]. It throws `ZERO_LENGTH` when `a` equals `b` or `b` equals `c`:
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
  family. `isStandard` is `|deviationPct| <= 2`, inclusive. The non-standard
  text is `'≈ 1" = ' + formatDecimalFeet(feetPerPx * pxPerInch, 2) + ' (not a
  standard scale)'`. Both arguments must be greater than 0
  (`INVALID_ARGUMENT`). A sheet whose `pxPerInch` is `null` has no paper scale
  to describe; the function is not called for it. **[lock: later in
  Phase 1]** It is called only with the `pxPerInch` that `paperScaleBasis`
  returns (C92).
- **C34. `calibrationBaselineWarning`** is `distance < 200`; exactly 200 px
  gives `false`. **[lock: bare slice]** This function is removed and
  `calibrationPrecision` takes its place (the `scale.ts` bullet above and
  C89). The 200 px rule lives on as its second reason to warn:
  `baselinePx < SHORT_BASELINE_PX`, so exactly 200 px still gives no
  `'short-baseline'`.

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
  timestamps (C48); bare file names (C49).
- **C48. Timestamps** are `string` in the types and must be in the one
  canonical form `YYYY-MM-DDTHH:mm:ss.sssZ`, which is what
  `Date.prototype.toISOString()` produces, and must name a real date
  (`isIsoTimestamp` in `model.ts`). Anything else is `INVALID_TIMESTAMP` in a
  command and `INVALID` in a file.
- **C49. `Source.file` is a bare file name**: not empty, no `/` or `\`, not
  `.` or `..`. A project file must not be able to point outside the project's
  `sources` folder. **[lock: core pass before the slice]** Replaced by the
  tighter rule of C81: `file` is exactly `<id>.<ext>`.
- **C50. Ids.** The alphabet order is `0-9A-Za-z`. With an injected `random`,
  each id takes exactly 12 calls and character `i` is
  `ID_ALPHABET[Math.floor(r * 62)]` for the `i`-th value; a value outside
  `[0, 1)` throws `INVALID_RANDOM`. Without it, `crypto.getRandomValues` is
  used, discarding bytes of 248 or more so that no character is favoured; when
  it is missing, `createIdGenerator()` itself throws `NO_RANDOM_SOURCE`.
  `isValidId` checks the form only.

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
  command or to one already in the document.
- **C55. `reorderSheets`** throws `NOT_A_PERMUTATION` for anything that is not
  exactly the current ids, each once, including a value of the wrong type.
- **C56. `deleteSheets` / `deleteRuns`** treat their list as a set (an id
  listed twice is deleted once). One unknown id (`UNKNOWN_SHEET`,
  `UNKNOWN_RUN`) and nothing is deleted.
- **C57. `rotateSheet`** throws `NON_INTEGER_TURNS` for anything that is not
  an integer.
- **C58. `setCalibration`** copies the five fields (**[lock: core pass before
  the slice, C83]** the seven fields: `a`, `b`, `aZoom`, `bZoom`,
  `distanceFt`, `enteredText`, `calibratedAt`). It throws
  `DEGENERATE_CALIBRATION` exactly when `feetPerPixel` would. The bounds test
  is `-1 <= x <= widthPx + 1` and `-1 <= y <= heightPx + 1` for both points
  (exactly 1 px outside is allowed), else `CALIBRATION_OUT_OF_BOUNDS`.
  `enteredText` must be a string and `calibratedAt` canonical.
- **C59. `createRun` / `appendVertex`** use the same minimum segment length:
  `Math.hypot(dx, dy) < 1e-6` between consecutive vertices throws
  `ZERO_LENGTH_SEGMENT` ("zero-length segment" for `appendVertex` above means
  this threshold). Vertices that are not consecutive may coincide. Codes:
  `INVALID_ID`, `DUPLICATE_ID` (C3), `UNKNOWN_SHEET`, `SHEET_NOT_CALIBRATED`,
  `TOO_FEW_VERTICES`, `NON_FINITE`, `UNKNOWN_RUN`.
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
  nothing. A listener may read the store and call `markSaved`.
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
  always. `createDocStore` freezes the initial document in place and trusts
  it: it does not validate.

### `derive.ts`

- **C68. The order of summation is fixed**, so that an implementation and a
  test agree to the last bit: each segment's pixel length times feet per
  pixel, summed in vertex order, is a run; runs summed in `runOrder` order are
  a sheet; sheet totals summed in `sheetOrder` order are the project. (Not:
  pixels summed first and converted once.) **[lock: bare slice, C90]**
  Segment `i` of a run is `distanceFt(sheet, v[i], v[i+1])`, bit for bit.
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
  `NON_FINITE`) instead of yielding a number.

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
  `format`); a `schemaVersion` that is not an integer of at least 0 is
  `INVALID`; one greater than the current version is `NEWER_VERSION`, without
  looking at anything else in the file; migrate step by step (a missing step,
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
- **C78. Ids in `view` need not resolve.** The view block is not part of the
  undoable document and may mention a sheet that has been deleted (its view is
  kept in case the deletion is undone). `currentSheetId` must be `null` or a
  well-formed id; the keys of `view.sheets` must be well-formed ids, each with
  finite `zoom > 0`, `cx` and `cy` and nothing else. Readers ignore entries
  for sheets that do not exist.
- **C79. The file that is returned** is made of plain objects and arrays with
  exactly the listed properties, and is not frozen. `parseProjectFile` throws
  only when its argument is not a string (`INVALID_ARGUMENT`).

## Decided at the architecture lock (2026-12-18), not yet coded

The design review of the architecture decided the changes below. **None of
them is in `src/core` yet.** This section is the work list for the next build
session: what changes in the core contract or in the project file, when it
must be in, and the tests that prove it. Where an entry and the text above
differ, the entry is the decision and the text above is what the code does
today. When an entry has been coded and its tests pass, move its wording into
the sections above, remove the matching **[lock]** mark, and delete the
entry. If an entry disagrees with `ARCHITECTURE.md`, stop and report it, as
for the rest of this file.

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

- **C80. `Source.sha256`.** `model.ts`: `Source` gains
  `readonly sha256: string`, the SHA-256 of the file's bytes, computed while
  the file is copied in. Rule V3 adds: `sha256` is a string of exactly 64
  characters from `[0-9a-f]`; a violation has the path
  `doc.sources.<id>.sha256`. `projectFile.ts`: the canonical order of a
  source (C75) becomes `id, kind, file, originalName, byteLength, sha256,
  pageCount, importedAt`. `commands.ts`: `importSheets` reads and checks the
  property (`INVALID_ARGUMENT`); its TSDoc "a copy of its seven properties"
  becomes eight.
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
- **C81. Source file names.** Rule V3 is tightened: `file` is exactly
  `<id>.<ext>`, where `<id>` is the source's own id and `<ext>` is the
  lower-case `pdf` for kind `pdf`, `png` or `jpg` for kind `image`, and `tif`
  for kind `tiff`. `isBareFileName` is replaced by
  `isSourceFileName(file, id, kind)`, and the TSDoc of `Source.file` no
  longer claims more than the check does. `importSheets` enforces the same
  rule (`INVALID_ARGUMENT`). C49 is replaced by this rule.
  Tests: `D:x.pdf`, `a.pdf:evil`, `CON`, `x.pdf.`, another source's id with
  the right extension, and the wrong extension for the kind are each
  `INVALID` with path `doc.sources.<id>.file`; `<id>.pdf`, `<id>.png`,
  `<id>.jpg` and `<id>.tif` are accepted for their kinds only;
  `importSheets` refuses each bad name.
- **C82. `names.ts` (new module): project folder names and the one
  device-name test.**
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
    character becomes `-`; (2) runs of white space become one space;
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
- **C83. `Calibration.aZoom` and `bZoom`.** `model.ts`: `Calibration` gains
  `readonly aZoom: number` and `readonly bZoom: number`, the view zoom (CSS
  pixels per sheet pixel) when `a` and when `b` was clicked. They record how
  closely each end was clicked and never feed a length: `feetPerPixel` and
  `calibrationImpact` still read only `a`, `b` and `distanceFt`. Rule V5
  adds: both are finite and greater than 0. `projectFile.ts` validates them
  (paths `doc.sheets.<id>.calibration.aZoom` and `.bZoom`) and writes a
  calibration in the order `a, b, aZoom, bZoom, distanceFt, enteredText,
  calibratedAt`. `commands.ts`: `setCalibration` copies the seven fields
  (C58) and throws for a zoom that is not finite (`NON_FINITE`) or not
  greater than 0 (`INVALID_ARGUMENT`); two calibrations that differ only in
  a zoom are different, so setting the second is a change (C53).
  Tests: the validator and `setCalibration` refuse `aZoom` or `bZoom` equal
  to 0, negative, `NaN` or `Infinity`; a project file round trip keeps both
  zooms; `feetPerPixel` gives the same result whatever the zooms are.
- **C84. `SheetRaster`: orientation tag and PDF page record**
  (`ARCHITECTURE.md` sections 4 and 8.4). `SheetRaster` gains, after
  `pxPerPoint`:
  - `readonly orientationTag: number | null` — image: the EXIF/TIFF
    orientation value found in the header; recorded, never applied; `null`
    if none, and for PDF pages.
  - `readonly orientationApplied: false` — always `false`: no render recipe
    applies a tag.
  - `readonly pdfPage: { view: [number, number, number, number]; rotate: 0 | 90 | 180 | 270; userUnit: number } | null`
    — PDF: `page.view`, `page.rotate` and `page.userUnit` as read at import;
    image: `null`.

  Rule V4 adds: `orientationTag` is `null` or an integer from 0 to 65535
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
  orientationApplied, pdfPage`.
  The TSDoc of `SheetRaster.pxPerPoint` becomes: "PDF only: the `scale`
  passed to `page.getViewport` for level 0, which includes `UserUnit` and
  `/Rotate`. That is pixels per 1/72 in of paper as displayed, not per
  default user-space unit when `UserUnit` ≠ 1; `pxPerInch = 72 × pxPerPoint`.
  Otherwise `null`." (As `ARCHITECTURE.md` 8.4 already says.)
  Tests: a file is `INVALID`, with the path of the offending value, for
  `orientationApplied: true`, a missing field, a fractional or negative
  `orientationTag`, a `view` of three numbers or with `NaN`, `rotate` 45,
  `userUnit` 0, `pdfPage` set while `pxPerPoint` is `null` and the reverse;
  a round trip keeps an image raster (tag 6, `pdfPage` null) and a PDF
  raster (`userUnit` 2, `rotate` 90) unchanged; `importSheets` refuses the
  same bad rasters.
- **C85. Run numbers.** `model.ts`: `Sheet` gains
  `readonly nextRunNumber: number` and `Run` gains
  `readonly number: number` (after `sheetId`). Rule V4 adds: `nextRunNumber`
  is a positive safe integer. Rule V7 adds: each run's `number` is a
  positive safe integer less than its sheet's `nextRunNumber`, and no two
  runs on one sheet share a number. `commands.ts`: `createRun` sets
  `run.number = sheet.nextRunNumber` and increments `nextRunNumber` in the
  same command; its argument type is unchanged, so numbers are never passed
  in by the caller. `importSheets` sets `nextRunNumber` to 1 (`NewSheet` has
  no such field). Deleting runs never lowers the counter, and neither does
  a `removeLastVertex` that deletes its run; undo restores run and counter
  together. `projectFile.ts` reads and writes both fields in interface
  order. The number is what the user sees ("Run 3"); stored ids are never
  shown. The Lengths panel that shows it is later in Phase 1; the fields are
  in now because they are stored.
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
- **C86. `levelSize` in `tiles.ts`** (`ARCHITECTURE.md` 8.6 relies on it for
  the thumbnail level, which may lie above `maxLevel`).
  `levelSize(widthPx: number, heightPx: number, k: number): Size` returns
  `{ width: ceil(widthPx / 2^k), height: ceil(heightPx / 2^k) }` for **any**
  integer `k >= 0`, also above `maxLevel` (the existing level functions
  refuse `k > maxLevel`, C42). A width or height that is not a positive safe
  integer throws `INVALID_RASTER_SIZE`; a `k` that is not a non-negative
  integer throws `INVALID_ARGUMENT`. (The return shape and the codes are
  chosen here to match C42; 8.6 gives the signature.)
  Tests: for every level of `pyramidInfo` the result equals that level's
  `width` and `height`; `k = 0` is the raster size; above `maxLevel` each
  step is `ceil` of half the one below; a large `k` gives 1 × 1; the bad
  inputs throw.
- **C87. The store checks every result** (`ARCHITECTURE.md` section 6 puts
  the core part here; the app passes the check later in Phase 1).
  - `projectFile.ts` exports
    `validateProjectDoc(doc: unknown): { ok: true } | { ok: false; path: string; problem: string }`:
    exactly the document part (V1-V10) of what `parseProjectFile` and
    `serializeProjectFile` already check, with C77 paths.
  - `errors.ts` gains the code `INVALID_DOCUMENT` (the closed list of C7
    grows from 28 to 29).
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
    nothing is checked. C67 still holds for the initial
    document: `createDocStore` does not validate it.
  - `commands.ts`, header, rule 3 becomes: "A valid document stays valid.
    Applied to a valid document, a command either throws or produces a
    valid document. Commands are written to keep it so, and the store
    enforces it: a result that fails `validateProjectDoc` is refused with
    `INVALID_DOCUMENT` and never reaches the saved file." Rule 2 is
    unchanged.
  - `model.ts`, header, "Valid document", after V10, add: "Later phases.
    References between objects of the document become V-rules in the phase
    that adds them, and the store's check (store.ts) enforces them on every
    command. A catalog key is never a V-rule: a key the catalog does not
    know is kept and reported, never a reason to refuse a document."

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
- **C88. TSDoc wording only (no behaviour changes, no core tests).**
  Outside the core (persistence, later in Phase 1), for the first item:
  delete a sheet, close, reopen twice; the source file is still in
  `sources\` and its `doc.sources` entry is unchanged; a backup taken before
  the deletion, restored by hand, shows the sheet with its drawing and no
  missing-source placeholder.
  - `model.ts`, `ProjectDoc.sources`: replace "(they are swept when a
    project is opened)" with "(after its sheets were deleted; it stays, with
    its file, so undo and older backups can still use it)". Phase 1 never
    deletes a source file by itself and never removes a `doc.sources` entry
    outside a command.
  - `model.ts`, TSDoc of `interface Vertex`, append: "Phase 2 adds an
    optional connection on a run's first or last vertex that names another
    run's vertex by id (architecture section 16). Code outside the core
    refers to vertices and segments by id, never by array position."
  - `store.ts`, `DocStore.dispatch` TSDoc, paragraph "Coalescing", append:
    "A merged entry holds the patches of every dispatch in the chain, so its
    size grows with the chain. Coalescing is meant for short bursts
    (repeated rotate clicks, a burst of nudges), not for one dispatch per
    mouse move."

### Bare slice

- **C89. `calibrationPrecision` replaces `calibrationBaselineWarning`**
  (`scale.ts`; needs C83). Remove
  `calibrationBaselineWarning(cal): boolean`. Add
  `calibrationPrecision(cal: Calibration): { estimatedErrorPct: number; warning: 'zoomed-out' | 'short-baseline' | null }`
  with `baselinePx = Math.hypot(b.x - a.x, b.y - a.y)` and
  `estimatedErrorPct = 100 * CLICK_AIM_ERROR_CSS_PX * (1 / aZoom + 1 / bZoom) / baselinePx`.
  `warning` is `'zoomed-out'` when
  `estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT` (strictly greater), else
  `'short-baseline'` when `baselinePx < SHORT_BASELINE_PX`, else `null`.
  New exported constants: `CLICK_AIM_ERROR_CSS_PX = 1` (assumed aim error
  per click, provisional) and `CALIBRATION_ERROR_WARN_PCT = 0.25`
  (provisional); `SHORT_BASELINE_PX = 200` stays. Neither warning blocks.
  The argument is a calibration as rule V5 defines it; as in the other math
  modules a non-finite number throws `NON_FINITE` first (C8), and a baseline
  under 1 px throws `DEGENERATE_CALIBRATION`, as `feetPerPixel` does (C32),
  so the function never divides by zero. (These two error cases are not in
  the decision; they follow the module's existing rules.) It may be coded
  in the core pass together with C83.
  Tests: zoom 0.125 at both ends with a 1,875 px baseline gives about
  0.853 % and `'zoomed-out'`; zoom 1 at both ends, 1,875 px gives 0.107 %
  and `null`; zoom 16 at both ends, 150 px gives 0.083 % and
  `'short-baseline'`; exactly 0.25 % (zoom 1 at both ends, 800 px) gives no
  `'zoomed-out'`; exactly 200 px gives no `'short-baseline'`. Outside the
  core (end-to-end): calibrating the 48x36 in fixture's long dimension at
  fit zoom shows `cal-zoom-warning`, and at 400 % zoom on each end shows
  none; a click at a fractional CSS position stores a vertex equal to
  `screenToSheet` of the unrounded position.
- **C90. `distanceFt` in `derive.ts`.**
  `distanceFt(sheet: Sheet, a: Point, b: Point): number`, evaluated exactly
  as `distance(a, b) * feetPerPixel(sheet.calibration)`. It throws
  `SHEET_NOT_CALIBRATED` when `sheet.calibration` is `null`, and
  `NON_FINITE` / `DEGENERATE_CALIBRATION` as `feetPerPixel` does. Element
  `i` of `segmentLengthsFt` equals `distanceFt(sheet, v[i], v[i+1])` bit for
  bit (C68 is otherwise unchanged). Every conversion from pixels to feet
  outside the core goes through this function: the Measure tool, the live
  preview, the labels. It is the one place a scale that differs by
  direction would land if the owner ever needs one.
  Tests: `distanceFt` equals `segmentLengthsFt` element by element on
  random runs, compared bitwise; it throws `SHEET_NOT_CALIBRATED` on an
  uncalibrated sheet and `NON_FINITE` on a non-finite point. Optional and
  cheap: a step in the verify script that fails if `src/engine` or `src/ui`
  imports `feetPerPixel` or `sheetFeetPerPixel`.

### Later in Phase 1

- **C91. History targets** (`store.ts`). New exported type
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
  `parseFeetInches` is unchanged, and a bare number is still feet.
  Examples (the unit-test table): `10.11` → DECIMAL, 10 + 11/12, `10-11`.
  `40.5` → DECIMAL, 40 + 5/12, `40-5`. `10.06` → DECIMAL, 10 + 6/12,
  `10-6`. `.5` → DECIMAL, 5/12, `5"`. `40.25`, `40.12` and `40.125` →
  `null`. `6` → WHOLE, 0.5, `6"`. `12`, `40` and `0.0` → `null`. `40'`,
  `40-6`, `6"`, `40 ft` and an unparseable string → `null`.
  Outside the core (end-to-end, later in Phase 1): typing `10.11` shows
  `cal-parse-hint`, and Enter applies 10.11 ft.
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
- `parseFeetInches` is unchanged: a bare number is feet (C93 only adds a
  hint).
- One scale per sheet. There is no calibration in two directions; C90 is
  the place it would land.
- Lengths are summed unrounded (C68). The Lengths panel only adds a line of
  text about rounding.
- The source-changed check on re-render needs nothing from the core beyond
  C80.
