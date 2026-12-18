/**
 * Plane geometry on points: distances, directions, segment math, bounds and
 * quarter-turn rotation.
 *
 * Coordinates follow the screen convention used everywhere in the program:
 * x to the right, **y down**. "Clockwise" always means clockwise as seen on
 * screen.
 *
 * Shared rules (see `errors.ts`): every coordinate and size must be a finite
 * number, otherwise `NON_FINITE` (checked first); a result that would overflow
 * to `±Infinity` is also `NON_FINITE`; no function returns `-0`; arguments are
 * never modified and results are new objects.
 */

import { finiteResult, isFiniteNumber, isRotation, plusZero, requireFinitePoint } from './checks';
import { CoreError } from './errors';
import type { Point, Rotation } from './model';

/**
 * A width and a height. Used both for a sheet's unrotated raster size (sheet
 * pixels) and for a viewport (CSS pixels); each function says which it means.
 */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** An axis-aligned box given by its extreme coordinates; `minX <= maxX` and `minY <= maxY`. */
export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** The result of {@link closestPointOnSegment}. */
export interface ClosestPoint {
  /** The point of the segment nearest to `p`. */
  readonly point: Point;
  /** Where `point` lies along the segment: 0 at `a`, 1 at `b`. Always in `[0, 1]`. */
  readonly t: number;
  /** The distance from `p` to `point`. */
  readonly distance: number;
}

/**
 * The straight-line distance between two points:
 * `Math.hypot(b.x - a.x, b.y - a.y)`.
 *
 * Symmetric, never negative, 0 exactly when the points are equal. For a
 * horizontal or vertical pair the result is exactly `|dx|` or `|dy|`.
 *
 * @throws CoreError `NON_FINITE` — a coordinate is not finite, or the distance
 *   overflows.
 *
 * @example
 * ```ts
 * distance({ x: 0, y: 0 }, { x: 3, y: 4 });       // 5
 * distance({ x: 100, y: 100 }, { x: 400, y: 500 }); // 500
 * distance({ x: 2.5, y: 7 }, { x: 10.25, y: 7 });  // 7.75
 * distance({ x: 1, y: 1 }, { x: 1, y: 1 });        // 0
 * ```
 */
export function distance(a: Point, b: Point): number {
  requireFinitePoint(a, 'distance: a');
  requireFinitePoint(b, 'distance: b');
  return finiteResult(Math.hypot(b.x - a.x, b.y - a.y), 'distance: the distance');
}

/**
 * The length of the path through `points`: the sum of
 * `distance(points[i], points[i + 1])`, added in index order starting from 0.
 *
 * Fewer than two points give 0 (their coordinates are still checked).
 *
 * @throws CoreError `NON_FINITE` — a coordinate is not finite, or the sum
 *   overflows.
 *
 * @example
 * ```ts
 * polylineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 10 }]); // 11
 * polylineLength([{ x: 5, y: 5 }]); // 0
 * polylineLength([]);               // 0
 * ```
 */
export function polylineLength(points: readonly Point[]): number {
  // Every coordinate is checked, also when there are too few points to measure anything.
  for (const point of points) requireFinitePoint(point, 'polylineLength: a point');

  let total = 0;
  let previous: Point | null = null;
  for (const point of points) {
    if (previous !== null) total += distance(previous, point);
    previous = point;
  }
  return finiteResult(total, 'polylineLength: the length');
}

/**
 * The direction of travel from `a` to `b`, in degrees, measured **clockwise
 * on screen from +x (east)**, in `[0, 360)`.
 *
 * East (right) is 0, south (down the screen) is 90, west is 180, north (up the
 * screen) is 270.
 *
 * Evaluated exactly as:
 *
 * ```
 * dx = b.x - a.x;  dy = b.y - a.y          // NON_FINITE if one of them overflows
 * deg = Math.atan2(dy, dx) * 180 / Math.PI
 * if (deg < 0)    deg += 360
 * if (deg >= 360) deg = 0      // a tiny negative angle can round up to 360
 * ```
 *
 * The eight compass directions come out exact (0, 45, 90, ... 315); other
 * directions carry ordinary rounding (the direction of (√3, 1) is
 * 30.000000000000004), so compare with a tolerance. Due east is `0`, never
 * `-0` (`Math.atan2(-0, 1)` is `-0`; a zero result is returned as `+0`).
 *
 * @throws CoreError `NON_FINITE` — a coordinate is not finite; or the points
 *   are so far apart that `b.x - a.x` or `b.y - a.y` overflows (`distance`
 *   throws for the same pair): `atan2` of an infinite difference would be a
 *   finite but wrong direction.
 * @throws CoreError `ZERO_LENGTH` — `a` equals `b` (`a.x === b.x` and
 *   `a.y === b.y`): there is no direction.
 *
 * @example
 * ```ts
 * bearingDeg({ x: 0, y: 0 }, { x: 1, y: 0 });   // 0    east
 * bearingDeg({ x: 0, y: 0 }, { x: 1, y: 1 });   // 45   down-right
 * bearingDeg({ x: 0, y: 0 }, { x: 0, y: 1 });   // 90   south (down the screen)
 * bearingDeg({ x: 0, y: 0 }, { x: -1, y: 0 });  // 180  west
 * bearingDeg({ x: 0, y: 0 }, { x: 0, y: -1 });  // 270  north (up the screen)
 * bearingDeg({ x: 0, y: 0 }, { x: 1, y: -1 });  // 315
 * bearingDeg({ x: 0, y: 0 }, { x: 3, y: 4 });   // 53.13010235415598
 * bearingDeg({ x: 0, y: 0 }, { x: 1, y: -1e-20 }); // 0 (not 360)
 * bearingDeg({ x: 2, y: 2 }, { x: 2, y: 2 });   // throws CoreError ZERO_LENGTH
 * ```
 */
export function bearingDeg(a: Point, b: Point): number {
  requireFinitePoint(a, 'bearingDeg: a');
  requireFinitePoint(b, 'bearingDeg: b');
  if (a.x === b.x && a.y === b.y) {
    throw new CoreError('ZERO_LENGTH', 'bearingDeg: the two points are the same, so there is no direction');
  }
  const dx = finiteResult(b.x - a.x, 'bearingDeg: b.x - a.x');
  const dy = finiteResult(b.y - a.y, 'bearingDeg: b.y - a.y');
  let degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (degrees < 0) degrees += 360;
  if (degrees >= 360) degrees = 0; // a tiny negative angle can round up to 360
  return plusZero(degrees);
}

/**
 * The signed turn at `b` when travelling `a` → `b` → `c`, in degrees, in
 * `(-180, 180]`.
 *
 * 0 means straight on. Positive is a turn to the **right as seen on screen**
 * (clockwise); negative is a turn to the left. A full reversal is exactly 180
 * (never -180, and never a hair to either side of it).
 *
 * The turn is worked out from the two direction vectors, not from two
 * bearings (a difference of two rounded bearings lands a hair on either side
 * of 180 for a reversal, and the sign then flips). Evaluated exactly as:
 *
 * ```
 * u = (b.x - a.x, b.y - a.y);  v = (c.x - b.x, c.y - b.y)   // NON_FINITE if a difference overflows
 * u = u / pow2(u);  v = v / pow2(v)                         // see below; changes no direction
 * cross = u.x * v.y - u.y * v.x                             // a zero cross product counts as +0
 * dot   = u.x * v.x + u.y * v.y
 * d = Math.atan2(cross, dot) * 180 / Math.PI
 * if (d <= -180) d = 180       // a left turn that rounds to a full reversal
 * ```
 *
 * `pow2(w)` is the power of two
 * `2 ** clamp(Math.floor(Math.log2(Math.max(|w.x|, |w.y|))), -1022, 1023)`.
 * Dividing by a power of two is exact, so it changes neither direction; it
 * only keeps the two products from overflowing or vanishing for very long
 * or very short legs. The turn therefore depends on the two directions
 * alone, not on how long the legs are.
 *
 * What is exact:
 * - a full reversal (`c` back on the line through `a` and `b`, behind `b`;
 *   in particular `c` equal to `a`) is exactly 180 whenever the cross
 *   product is exactly 0 — always for `turnDeg(a, b, a)`, and always for
 *   whole-pixel points;
 * - straight on is exactly 0 under the same condition (whole-pixel points in
 *   a line give exactly 0);
 * - turns between compass directions are exact (±45, ±90, ±135, 180).
 *
 * Other turns carry ordinary rounding; compare them with a tolerance. The
 * sign is always that of the cross product: a turn just short of a reversal
 * keeps its side.
 *
 * @throws CoreError `NON_FINITE` — a coordinate is not finite; or two
 *   consecutive points are so far apart that their difference overflows.
 * @throws CoreError `ZERO_LENGTH` — `a` equals `b`, or `b` equals `c`: one of
 *   the two directions does not exist.
 *
 * @example
 * ```ts
 * // travelling east, then:
 * turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 });  // 0    straight on
 * turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 });  // 90   down the screen = right turn
 * turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: -5 }); // -90  up the screen = left turn
 * turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 5 });  // 45
 * turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 });   // 180  back the way it came
 * // travelling west, then back east: also 180, not -180
 * turnDeg({ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 });  // 180
 * // out and straight back in any direction: exactly 180
 * turnDeg({ x: 6037, y: 4629 }, { x: 11804, y: 1865 }, { x: 6037, y: 4629 }); // 180
 * // three whole-pixel points in a line: exactly 0
 * turnDeg({ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 9, y: 12 });   // 0
 * turnDeg({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 });    // throws CoreError ZERO_LENGTH
 * ```
 */
export function turnDeg(a: Point, b: Point, c: Point): number {
  // All three points are checked before anything else, so that a bad
  // coordinate is NON_FINITE even when two of the points coincide.
  requireFinitePoint(a, 'turnDeg: a');
  requireFinitePoint(b, 'turnDeg: b');
  requireFinitePoint(c, 'turnDeg: c');
  if ((a.x === b.x && a.y === b.y) || (b.x === c.x && b.y === c.y)) {
    throw new CoreError('ZERO_LENGTH', 'turnDeg: two consecutive points are the same, so there is no direction');
  }
  // The two legs. Two different finite numbers never have a difference of 0,
  // so neither vector is (0, 0) here.
  let ux = finiteResult(b.x - a.x, 'turnDeg: b.x - a.x');
  let uy = finiteResult(b.y - a.y, 'turnDeg: b.y - a.y');
  let vx = finiteResult(c.x - b.x, 'turnDeg: c.x - b.x');
  let vy = finiteResult(c.y - b.y, 'turnDeg: c.y - b.y');
  // Each leg is brought near length 1 by an exact division, so that the
  // products below neither overflow nor vanish.
  const uScale = powerOfTwoNear(ux, uy);
  const vScale = powerOfTwoNear(vx, vy);
  ux /= uScale;
  uy /= uScale;
  vx /= vScale;
  vy /= vScale;

  // plusZero: atan2(-0, negative) is -180 degrees, and a reversal is +180.
  const cross = plusZero(ux * vy - uy * vx);
  const dot = ux * vx + uy * vy;
  let degrees = (Math.atan2(cross, dot) * 180) / Math.PI;
  if (degrees <= -180) degrees = 180; // a left turn so close to a reversal that it rounds to one
  return plusZero(degrees);
}

/**
 * A power of two near the larger of `|x|` and `|y|`, which must not both be
 * 0: `2 ** e` with `e = Math.floor(Math.log2(max))` kept within the
 * exponents of normal numbers, -1022 to 1023. Dividing a vector by it is
 * exact and brings its larger component near 1.
 */
function powerOfTwoNear(x: number, y: number): number {
  const largest = Math.max(Math.abs(x), Math.abs(y));
  const exponent = Math.min(1023, Math.max(-1022, Math.floor(Math.log2(largest))));
  return 2 ** exponent;
}

/**
 * The point of the segment `a`–`b` nearest to `p`.
 *
 * Evaluated exactly as:
 *
 * ```
 * dx = b.x - a.x;  dy = b.y - a.y
 * len2 = dx * dx + dy * dy
 * if (len2 === 0)  ->  { point: a, t: 0, distance: distance(p, a) }     // degenerate segment
 * t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, then clamped to [0, 1]
 * point = a                               when t is 0
 *       = b                               when t is 1
 *       = (a.x + t * dx, a.y + t * dy)    otherwise
 * distance = distance(p, point)
 * ```
 *
 * So at the ends the returned point has exactly the coordinates of `a` or
 * `b` (copied, not computed), and a degenerate segment (`a` equal to `b`, or
 * so short that `len2` is 0) returns `a` with `t = 0`. `point` is always a
 * new object.
 *
 * @throws CoreError `NON_FINITE` — a coordinate is not finite, or an
 *   intermediate value overflows.
 *
 * @example
 * ```ts
 * closestPointOnSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 });
 * // { point: { x: 5, y: 0 }, t: 0.5, distance: 3 }
 * closestPointOnSegment({ x: -4, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 });
 * // { point: { x: 0, y: 0 }, t: 0, distance: 5 }      before the start: clamped to a
 * closestPointOnSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 });
 * // { point: { x: 10, y: 0 }, t: 1, distance: 5 }     past the end: clamped to b
 * closestPointOnSegment({ x: 0, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 10 });
 * // { point: { x: 2.5, y: 2.5 }, t: 0.25, distance: 3.5355339059327378 }
 * closestPointOnSegment({ x: 3, y: 4 }, { x: 7, y: 7 }, { x: 7, y: 7 });
 * // { point: { x: 7, y: 7 }, t: 0, distance: 5 }      degenerate segment
 * ```
 */
export function closestPointOnSegment(p: Point, a: Point, b: Point): ClosestPoint {
  requireFinitePoint(p, 'closestPointOnSegment: p');
  requireFinitePoint(a, 'closestPointOnSegment: a');
  requireFinitePoint(b, 'closestPointOnSegment: b');

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!Number.isFinite(len2)) {
    throw new CoreError('NON_FINITE', 'closestPointOnSegment: the segment is too long (the calculation overflowed)');
  }
  if (len2 === 0) {
    // A degenerate segment: every point of it is a.
    return { point: { x: plusZero(a.x), y: plusZero(a.y) }, t: 0, distance: distance(p, a) };
  }

  const unclamped = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  if (!Number.isFinite(unclamped)) {
    // Checked before clamping: an overflow must not pass for "beyond the end".
    throw new CoreError('NON_FINITE', 'closestPointOnSegment: the calculation overflowed');
  }

  let t: number;
  let point: Point;
  if (unclamped <= 0) {
    t = 0;
    point = { x: plusZero(a.x), y: plusZero(a.y) }; // exactly a: copied, not computed
  } else if (unclamped >= 1) {
    t = 1;
    point = { x: plusZero(b.x), y: plusZero(b.y) }; // exactly b: copied, not computed
  } else {
    t = unclamped;
    point = {
      x: finiteResult(a.x + t * dx, 'closestPointOnSegment: point.x'),
      y: finiteResult(a.y + t * dy, 'closestPointOnSegment: point.y'),
    };
  }
  return { point, t, distance: distance(p, point) };
}

/**
 * The smallest axis-aligned box containing all `points`:
 * `minX`/`maxX` are the least and greatest `x`, `minY`/`maxY` likewise for
 * `y`. A single point gives a box of zero size.
 *
 * @throws CoreError `EMPTY_INPUT` — `points` is empty.
 * @throws CoreError `NON_FINITE` — a coordinate is not finite.
 *
 * @example
 * ```ts
 * boundsOf([{ x: 3, y: -2 }, { x: -1, y: 7 }, { x: 4, y: 0 }]);
 * // { minX: -1, minY: -2, maxX: 4, maxY: 7 }
 * boundsOf([{ x: 5, y: 6 }]); // { minX: 5, minY: 6, maxX: 5, maxY: 6 }
 * boundsOf([]);               // throws CoreError EMPTY_INPUT
 * ```
 */
export function boundsOf(points: readonly Point[]): Bounds {
  for (const point of points) requireFinitePoint(point, 'boundsOf: a point');

  const first = points[0];
  if (first === undefined) {
    throw new CoreError('EMPTY_INPUT', 'boundsOf: the list of points is empty');
  }
  let minX = first.x;
  let minY = first.y;
  let maxX = first.x;
  let maxY = first.y;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  return { minX: plusZero(minX), minY: plusZero(minY), maxX: plusZero(maxX), maxY: plusZero(maxY) };
}

/**
 * The argument checks shared by {@link rotatePoint90} and
 * {@link unrotatePoint90}, in their documented order: finite numbers first,
 * then the rotation, then the size.
 *
 * @param functionName - The calling function, for the error message only.
 */
function checkQuarterTurnArguments(functionName: string, p: Point, rotation: unknown, size: Size): void {
  if (
    !isFiniteNumber(p.x) ||
    !isFiniteNumber(p.y) ||
    !isFiniteNumber(size.width) ||
    !isFiniteNumber(size.height)
  ) {
    throw new CoreError('NON_FINITE', `${functionName}: the coordinates and the size must be finite numbers`);
  }
  if (!isRotation(rotation)) {
    throw new CoreError('INVALID_ROTATION', `${functionName}: the rotation must be 0, 90, 180 or 270`);
  }
  if (size.width < 0 || size.height < 0) {
    throw new CoreError('INVALID_SIZE', `${functionName}: the sheet size must not be negative`);
  }
}

/**
 * A new point from two computed coordinates: `NON_FINITE` if one overflowed, and never `-0`.
 *
 * @param functionName - The calling function, for the error message only.
 */
function computedPoint(x: number, y: number, functionName: string): Point {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new CoreError('NON_FINITE', `${functionName}: the result is too large to be represented`);
  }
  return { x: plusZero(x), y: plusZero(y) };
}

/**
 * Where a sheet point ends up **in the sheet as displayed** after the sheet
 * is turned clockwise by `rotation`.
 *
 * `p` is in unrotated sheet pixels. The result is in the pixel grid of the
 * turned sheet, whose origin is again its top-left corner and whose size is
 * `width × height` for 0 and 180 but `height × width` for 90 and 270.
 * `size` is always the **unrotated** sheet size.
 *
 * | rotation | result |
 * |---|---|
 * | 0 | `(x, y)` |
 * | 90 | `(height - y, x)` |
 * | 180 | `(width - x, height - y)` |
 * | 270 | `(y, width - x)` |
 *
 * Points outside the sheet are allowed and map by the same formulas.
 *
 * @param p - A point in unrotated sheet pixels.
 * @param rotation - 0, 90, 180 or 270 (clockwise on screen).
 * @param size - The unrotated sheet size; `width` and `height` at least 0.
 * @throws CoreError `NON_FINITE` — a coordinate or size is not finite, or the
 *   result overflows.
 * @throws CoreError `INVALID_ROTATION` — `rotation` is not 0, 90, 180 or 270.
 * @throws CoreError `INVALID_SIZE` — `size.width` or `size.height` is negative.
 *
 * @example
 * ```ts
 * const size = { width: 400, height: 300 };
 * rotatePoint90({ x: 10, y: 20 }, 0, size);   // { x: 10, y: 20 }
 * rotatePoint90({ x: 10, y: 20 }, 90, size);  // { x: 280, y: 10 }
 * rotatePoint90({ x: 10, y: 20 }, 180, size); // { x: 390, y: 280 }
 * rotatePoint90({ x: 10, y: 20 }, 270, size); // { x: 20, y: 390 }
 * // the top-left corner of the sheet goes to the top-right of the turned sheet:
 * rotatePoint90({ x: 0, y: 0 }, 90, size);    // { x: 300, y: 0 }
 * rotatePoint90({ x: 0, y: 0 }, 45 as never, size); // throws CoreError INVALID_ROTATION
 * ```
 */
export function rotatePoint90(p: Point, rotation: Rotation, size: Size): Point {
  checkQuarterTurnArguments('rotatePoint90', p, rotation, size);
  switch (rotation) {
    case 0:
      return computedPoint(p.x, p.y, 'rotatePoint90');
    case 90:
      return computedPoint(size.height - p.y, p.x, 'rotatePoint90');
    case 180:
      return computedPoint(size.width - p.x, size.height - p.y, 'rotatePoint90');
    case 270:
      return computedPoint(p.y, size.width - p.x, 'rotatePoint90');
  }
}

/**
 * The inverse of {@link rotatePoint90}: takes a point in the pixel grid of the
 * turned sheet back to unrotated sheet pixels. `size` is, as there, the
 * **unrotated** sheet size.
 *
 * | rotation | result |
 * |---|---|
 * | 0 | `(x, y)` |
 * | 90 | `(y, height - x)` |
 * | 180 | `(width - x, height - y)` |
 * | 270 | `(width - y, x)` |
 *
 * `unrotatePoint90(rotatePoint90(p, r, size), r, size)` gives `p` back. The
 * round trip is exact whenever the subtractions are exact — always for
 * integer coordinates and sizes (below 2^53), and for ordinary pixel values
 * such as halves and quarters. For other values it is exact only to
 * floating-point rounding, so compare with a tolerance.
 *
 * @param p - A point in the pixel grid of the turned sheet.
 * @param rotation - 0, 90, 180 or 270 (clockwise on screen).
 * @param size - The unrotated sheet size; `width` and `height` at least 0.
 * @throws CoreError `NON_FINITE` — a coordinate or size is not finite, or the
 *   result overflows.
 * @throws CoreError `INVALID_ROTATION` — `rotation` is not 0, 90, 180 or 270.
 * @throws CoreError `INVALID_SIZE` — `size.width` or `size.height` is negative.
 *
 * @example
 * ```ts
 * const size = { width: 400, height: 300 };
 * unrotatePoint90({ x: 280, y: 10 }, 90, size);   // { x: 10, y: 20 }
 * unrotatePoint90({ x: 390, y: 280 }, 180, size); // { x: 10, y: 20 }
 * unrotatePoint90({ x: 20, y: 390 }, 270, size);  // { x: 10, y: 20 }
 * unrotatePoint90({ x: 10, y: 20 }, 90, size);    // { x: 20, y: 290 }
 * ```
 */
export function unrotatePoint90(p: Point, rotation: Rotation, size: Size): Point {
  checkQuarterTurnArguments('unrotatePoint90', p, rotation, size);
  switch (rotation) {
    case 0:
      return computedPoint(p.x, p.y, 'unrotatePoint90');
    case 90:
      return computedPoint(p.y, size.height - p.x, 'unrotatePoint90');
    case 180:
      return computedPoint(size.width - p.x, size.height - p.y, 'unrotatePoint90');
    case 270:
      return computedPoint(size.width - p.y, p.x, 'unrotatePoint90');
  }
}
