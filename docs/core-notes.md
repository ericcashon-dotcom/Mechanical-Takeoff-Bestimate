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
