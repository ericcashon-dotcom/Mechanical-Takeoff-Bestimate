# `src/core` — precise semantics

Companion to `ARCHITECTURE.md` sections 4–6 and 10. This file pins down the
behaviour of the pure domain core exactly enough that an implementation and an
independently written test suite must agree. Where this file and
`ARCHITECTURE.md` disagree, stop and report it; do not pick one silently.

`core` is pure TypeScript: no DOM, no Node APIs, no React, no I/O, no clock and
no randomness except through injected functions. Runtime dependency allowed:
`immer`. Nothing else.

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
- `calibrationBaselineWarning(cal)`: true when the baseline is shorter than
  200 sheet pixels.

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
edited. Each item settles something the sections above leave open, say in two
ways, or say differently from `ARCHITECTURE.md`. The reading taken is always
the one that is safest for measurement: refuse rather than guess, and never
let two layers disagree about what is valid. The TSDoc in `src/core/*.ts`
restates every item next to the function it concerns, with examples. Where
that TSDoc and this section are more detailed than the sections above, they
are the contract.

### Differences from `ARCHITECTURE.md` (reported, as the introduction asks)

- **C1. File layout.** `ARCHITECTURE.md` section 3 lists ten files in
  `src/core`. There are three more: `ids.ts` (named above), `errors.ts`
  (`CoreError` and its codes) and `index.ts` (the public API; other folders
  import the core only through it). Section 3 should list them.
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
- **C4. Saved view state.** Section 4 says the saved view includes "panel
  states"; the `ProjectFile.view` interface in section 6 has only
  `currentSheetId` and `sheets`, and this file rejects unknown properties. The
  skeleton follows the interface of section 6. Panel states are therefore not
  in the project file at schema version 1; putting them there later needs a
  schema version bump.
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
  table of what each means and who throws it). Tests identify an error by its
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
  `MAX_FORMAT_FEET` (1e12), `ID_LENGTH` (12).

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
  to describe; the function is not called for it.
- **C34. `calibrationBaselineWarning`** is `distance < 200`; exactly 200 px
  gives `false`.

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
  `sources` folder.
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
- **C58. `setCalibration`** copies the five fields. It throws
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
  pixels summed first and converted once.)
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
  only when a migration ran.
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
