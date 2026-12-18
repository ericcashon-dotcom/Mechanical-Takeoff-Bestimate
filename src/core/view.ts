/**
 * The view transform: how a sheet is placed on screen, and the reverse.
 *
 * A view is `{ zoom, rotation, cx, cy }`: `zoom` is CSS pixels per sheet
 * pixel, `rotation` turns the sheet clockwise on screen, and `(cx, cy)` is the
 * sheet point shown at the centre of the viewport. With a viewport of CSS
 * size `(W, H)`:
 *
 * ```
 * screen = R(rotation) · (sheet − (cx, cy)) · zoom + (W/2, H/2)
 * sheet  = R(−rotation) · (screen − (W/2, H/2)) / zoom + (cx, cy)
 *
 * R(0)   = [ 1  0;  0  1]      (x, y) → ( x,  y)
 * R(90)  = [ 0 −1;  1  0]      (x, y) → (−y,  x)      clockwise on a y-down screen
 * R(180) = [−1  0;  0 −1]      (x, y) → (−x, −y)
 * R(270) = [ 0  1; −1  0]      (x, y) → ( y, −x)
 * ```
 *
 * The four matrices are exact; no trigonometric function is used anywhere in
 * this module. What is seen must be where a click lands, so the two
 * directions are inverses of each other.
 *
 * ## What every function checks
 *
 * - A **view**: `zoom`, `cx`, `cy` finite, else `NON_FINITE`; `zoom > 0`,
 *   else `INVALID_ARGUMENT`; `rotation` one of 0, 90, 180, 270, else
 *   `INVALID_ROTATION`.
 * - A **viewport** (CSS pixels): `width` and `height` finite, else
 *   `NON_FINITE`; both at least 0, else `INVALID_SIZE`. A collapsed (zero
 *   size) viewport is allowed everywhere.
 * - A **sheet size** (unrotated, sheet pixels): `width` and `height` finite,
 *   else `NON_FINITE`; both greater than 0, else `INVALID_SIZE`.
 * - Points and other numbers: finite, else `NON_FINITE`.
 *
 * `NON_FINITE` is checked first, and is also thrown when a result would
 * overflow. No result contains `-0`: a view whose rotation is `-0` is a valid
 * view at rotation 0 (`-0 === 0`), and the result carries `0`. Results are
 * new objects; arguments are never modified.
 */

import { finiteResult, isFiniteNumber, isRotation, plusZero, requireFinite, requireFinitePoint } from './checks';
import { CoreError } from './errors';
import { boundsOf } from './geometry';
import type { Bounds, Size } from './geometry';
import type { Point, Rotation } from './model';

/** The largest zoom: 16 CSS pixels per sheet pixel. */
export const MAX_ZOOM = 16;

/** How a sheet is placed in the viewport. */
export interface View {
  /** CSS pixels per sheet pixel. Greater than 0. */
  readonly zoom: number;
  /** How far the sheet is turned, clockwise as seen on screen. */
  readonly rotation: Rotation;
  /** x of the sheet point shown at the centre of the viewport (unrotated sheet pixels). */
  readonly cx: number;
  /** y of the sheet point shown at the centre of the viewport (unrotated sheet pixels). */
  readonly cy: number;
}

/** The smallest and largest zoom allowed; `0 < min <= max`. */
export interface ZoomLimits {
  readonly min: number;
  readonly max: number;
}

// ---------------------------------------------------------------------------
// Argument checks ("What every function checks" above)
//
// Each function first calls the requireFinite... checks for all of its
// arguments, and only then the requireValid... ones: NON_FINITE comes before
// every other code. `functionName` is used in error messages only.
// ---------------------------------------------------------------------------

/** `NON_FINITE` unless the view's `zoom`, `cx` and `cy` are finite numbers. */
function requireFiniteView(view: View, functionName: string): void {
  if (!isFiniteNumber(view.zoom) || !isFiniteNumber(view.cx) || !isFiniteNumber(view.cy)) {
    throw new CoreError('NON_FINITE', `${functionName}: the view's zoom, cx and cy must be finite numbers`);
  }
}

/** `NON_FINITE` unless the width and the height of `size` are finite numbers. */
function requireFiniteSize(size: Size, functionName: string): void {
  if (!isFiniteNumber(size.width) || !isFiniteNumber(size.height)) {
    throw new CoreError('NON_FINITE', `${functionName}: a width and a height must be finite numbers`);
  }
}

/**
 * The rotation as a result carries it: a `-0` (which is a valid rotation 0,
 * because `-0 === 0`) becomes `0`, so no result contains `-0`.
 */
function rotationOut(rotation: Rotation): Rotation {
  return rotation === 0 ? 0 : rotation;
}

/** `INVALID_ROTATION` unless `rotation` is 0, 90, 180 or 270. */
function requireValidRotation(rotation: unknown, functionName: string): void {
  if (!isRotation(rotation)) {
    throw new CoreError('INVALID_ROTATION', `${functionName}: the rotation must be 0, 90, 180 or 270`);
  }
}

/** `INVALID_ARGUMENT` unless the view's zoom is greater than 0; `INVALID_ROTATION` unless its rotation is one of the four. */
function requireValidView(view: View, functionName: string): void {
  if (!(view.zoom > 0)) {
    throw new CoreError('INVALID_ARGUMENT', `${functionName}: the view's zoom must be greater than 0`);
  }
  requireValidRotation(view.rotation, functionName);
}

/** `INVALID_SIZE` unless the viewport's width and height are at least 0. */
function requireValidViewport(viewport: Size, functionName: string): void {
  if (!(viewport.width >= 0) || !(viewport.height >= 0)) {
    throw new CoreError('INVALID_SIZE', `${functionName}: the viewport's width and height must be at least 0`);
  }
}

/** `INVALID_SIZE` unless the sheet's width and height are greater than 0. */
function requireValidSheetSize(sheetSize: Size, functionName: string): void {
  if (!(sheetSize.width > 0) || !(sheetSize.height > 0)) {
    throw new CoreError('INVALID_SIZE', `${functionName}: the sheet's width and height must be greater than 0`);
  }
}

/**
 * A new point from two computed coordinates: `NON_FINITE` if one overflowed, and never `-0`.
 * (This runs for every vertex drawn, so the message is only built when it is needed.)
 */
function computedPoint(x: number, y: number, functionName: string): Point {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new CoreError('NON_FINITE', `${functionName}: the result is too large to be represented`);
  }
  return { x: plusZero(x), y: plusZero(y) };
}

/**
 * Where a sheet point appears on screen.
 *
 * Evaluated exactly as:
 *
 * ```
 * dx = p.x - view.cx;  dy = p.y - view.cy
 * (rx, ry) = ( dx,  dy)   rotation 0
 *          = (-dy,  dx)   rotation 90
 *          = (-dx, -dy)   rotation 180
 *          = ( dy, -dx)   rotation 270
 * screen = (rx * view.zoom + viewport.width / 2, ry * view.zoom + viewport.height / 2)
 * ```
 *
 * @param view - The view.
 * @param viewport - The viewport size in CSS pixels.
 * @param p - A point in unrotated sheet pixels (it may lie outside the sheet).
 * @returns The point in CSS pixels relative to the viewport's top-left.
 * @throws CoreError `NON_FINITE`, `INVALID_ARGUMENT`, `INVALID_ROTATION`,
 *   `INVALID_SIZE` — see "What every function checks" at the top of this file.
 *
 * @example
 * ```ts
 * const viewport = { width: 800, height: 600 };
 * const view = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 } as const;
 * sheetToScreen(view, viewport, { x: 1000, y: 500 });  // { x: 400, y: 300 }  the centre, at any rotation
 * sheetToScreen(view, viewport, { x: 1100, y: 520 });  // { x: 450, y: 310 }
 * sheetToScreen({ ...view, rotation: 90 }, viewport, { x: 1100, y: 520 });  // { x: 390, y: 350 }
 * sheetToScreen({ ...view, rotation: 180 }, viewport, { x: 1100, y: 520 }); // { x: 350, y: 290 }
 * sheetToScreen({ ...view, rotation: 270 }, viewport, { x: 1100, y: 520 }); // { x: 410, y: 250 }
 * ```
 */
export function sheetToScreen(view: View, viewport: Size, p: Point): Point {
  requireFiniteView(view, 'sheetToScreen');
  requireFiniteSize(viewport, 'sheetToScreen');
  requireFinitePoint(p, 'sheetToScreen: p');
  requireValidView(view, 'sheetToScreen');
  requireValidViewport(viewport, 'sheetToScreen');

  const dx = p.x - view.cx;
  const dy = p.y - view.cy;
  let rx: number;
  let ry: number;
  switch (view.rotation) {
    case 0:
      rx = dx;
      ry = dy;
      break;
    case 90:
      rx = -dy;
      ry = dx;
      break;
    case 180:
      rx = -dx;
      ry = -dy;
      break;
    case 270:
      rx = dy;
      ry = -dx;
      break;
  }
  return computedPoint(rx * view.zoom + viewport.width / 2, ry * view.zoom + viewport.height / 2, 'sheetToScreen');
}

/**
 * Which sheet point is under a screen position: the inverse of
 * {@link sheetToScreen}.
 *
 * Evaluated exactly as:
 *
 * ```
 * sx = (p.x - viewport.width / 2) / view.zoom
 * sy = (p.y - viewport.height / 2) / view.zoom
 * (rx, ry) = ( sx,  sy)   rotation 0
 *          = ( sy, -sx)   rotation 90
 *          = (-sx, -sy)   rotation 180
 *          = (-sy,  sx)   rotation 270
 * sheet = (rx + view.cx, ry + view.cy)
 * ```
 *
 * `screenToSheet(view, viewport, sheetToScreen(view, viewport, p))` gives `p`
 * back, and the other way round, exactly up to floating-point rounding (test
 * with a tolerance; round trips of the examples below are exact).
 *
 * @param view - The view.
 * @param viewport - The viewport size in CSS pixels.
 * @param p - A point in CSS pixels relative to the viewport's top-left (it may lie outside the viewport).
 * @returns The point in unrotated sheet pixels.
 * @throws CoreError `NON_FINITE`, `INVALID_ARGUMENT`, `INVALID_ROTATION`,
 *   `INVALID_SIZE` — see "What every function checks" at the top of this file.
 *
 * @example
 * ```ts
 * const viewport = { width: 800, height: 600 };
 * const view = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 } as const;
 * screenToSheet(view, viewport, { x: 400, y: 300 });  // { x: 1000, y: 500 }
 * screenToSheet(view, viewport, { x: 450, y: 310 });  // { x: 1100, y: 520 }
 * screenToSheet({ ...view, rotation: 90 }, viewport, { x: 450, y: 310 });  // { x: 1020, y: 400 }
 * screenToSheet({ ...view, rotation: 180 }, viewport, { x: 450, y: 310 }); // { x: 900, y: 480 }
 * screenToSheet({ ...view, rotation: 270 }, viewport, { x: 450, y: 310 }); // { x: 980, y: 600 }
 * ```
 */
export function screenToSheet(view: View, viewport: Size, p: Point): Point {
  requireFiniteView(view, 'screenToSheet');
  requireFiniteSize(viewport, 'screenToSheet');
  requireFinitePoint(p, 'screenToSheet: p');
  requireValidView(view, 'screenToSheet');
  requireValidViewport(viewport, 'screenToSheet');

  const sx = (p.x - viewport.width / 2) / view.zoom;
  const sy = (p.y - viewport.height / 2) / view.zoom;
  let rx: number;
  let ry: number;
  switch (view.rotation) {
    case 0:
      rx = sx;
      ry = sy;
      break;
    case 90:
      rx = sy;
      ry = -sx;
      break;
    case 180:
      rx = -sx;
      ry = -sy;
      break;
    case 270:
      rx = -sy;
      ry = sx;
      break;
  }
  return computedPoint(rx + view.cx, ry + view.cy, 'screenToSheet');
}

/**
 * Zooms about a screen position (the cursor): the zoom is multiplied by
 * `factor`, clamped to the limits, and the sheet point under `screenPoint`
 * stays under it — also when the zoom was clamped.
 *
 * Evaluated exactly as:
 *
 * ```
 * newZoom = Math.min(Math.max(view.zoom * factor, limits.min), limits.max)
 * if (newZoom === view.zoom)  ->  a view equal to `view` (cx and cy exactly unchanged)
 * s  = screenToSheet(view, viewport, screenPoint)
 * k  = view.zoom / newZoom
 * cx = s.x + (view.cx - s.x) * k
 * cy = s.y + (view.cy - s.y) * k
 * result = { zoom: newZoom, rotation: view.rotation, cx, cy }
 * ```
 *
 * The resulting `zoom` is exact. The fixed-point property —
 * `screenToSheet(result, viewport, screenPoint)` equals `s` — holds to
 * floating-point rounding; test it with a tolerance.
 *
 * A view whose zoom is already outside the limits is brought inside them.
 *
 * @param view - The current view.
 * @param viewport - The viewport size in CSS pixels.
 * @param screenPoint - The position to zoom about, in CSS pixels.
 * @param factor - Multiplier for the zoom; finite and greater than 0 (2 zooms in, 0.5 zooms out).
 * @param limits - The allowed zoom range; finite, with `0 < min <= max`.
 * @throws CoreError `NON_FINITE`, `INVALID_ROTATION`, `INVALID_SIZE` — see the
 *   top of this file.
 * @throws CoreError `INVALID_ARGUMENT` — `view.zoom` or `factor` is not
 *   greater than 0, or `limits` does not satisfy `0 < min <= max`.
 *
 * @example
 * ```ts
 * const viewport = { width: 800, height: 600 };
 * const view = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 } as const;
 * const limits = { min: 0.05, max: 16 };
 * // the sheet point under the cursor at (600, 200) is (1400, 300), before and after:
 * zoomAt(view, viewport, { x: 600, y: 200 }, 2, limits);
 * // { zoom: 1, rotation: 0, cx: 1200, cy: 400 }
 * zoomAt({ ...view, rotation: 90 }, viewport, { x: 600, y: 200 }, 2, limits);
 * // { zoom: 1, rotation: 90, cx: 900, cy: 300 }      (sheet point under the cursor: (800, 100))
 * zoomAt(view, viewport, { x: 600, y: 200 }, 100, limits);
 * // { zoom: 16, rotation: 0, cx: 1387.5, cy: 306.25 }  clamped to max, cursor point still fixed
 * zoomAt(view, viewport, { x: 600, y: 200 }, 1, limits);
 * // { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 }      nothing changes
 * ```
 */
export function zoomAt(view: View, viewport: Size, screenPoint: Point, factor: number, limits: ZoomLimits): View {
  requireFiniteView(view, 'zoomAt');
  requireFiniteSize(viewport, 'zoomAt');
  requireFinitePoint(screenPoint, 'zoomAt: screenPoint');
  requireFinite(factor, 'zoomAt: factor');
  requireFinite(limits.min, 'zoomAt: limits.min');
  requireFinite(limits.max, 'zoomAt: limits.max');
  requireValidView(view, 'zoomAt');
  requireValidViewport(viewport, 'zoomAt');
  if (!(factor > 0)) {
    throw new CoreError('INVALID_ARGUMENT', 'zoomAt: factor must be greater than 0');
  }
  if (!(limits.min > 0) || !(limits.min <= limits.max)) {
    throw new CoreError('INVALID_ARGUMENT', 'zoomAt: the limits must satisfy 0 < min <= max');
  }

  const newZoom = Math.min(Math.max(view.zoom * factor, limits.min), limits.max);
  if (newZoom === view.zoom) {
    return { zoom: view.zoom, rotation: rotationOut(view.rotation), cx: plusZero(view.cx), cy: plusZero(view.cy) };
  }
  const s = screenToSheet(view, viewport, screenPoint); // the sheet point under the cursor; it stays there
  const k = view.zoom / newZoom;
  return {
    zoom: newZoom,
    rotation: rotationOut(view.rotation),
    cx: finiteResult(s.x + (view.cx - s.x) * k, 'zoomAt: cx'),
    cy: finiteResult(s.y + (view.cy - s.y) * k, 'zoomAt: cy'),
  };
}

/**
 * Pans by a pointer movement of `(dxScreen, dyScreen)` CSS pixels: the content
 * moves with the pointer, so the sheet point that was under the pointer is
 * still under it. Every sheet point's screen position shifts by exactly
 * `(dxScreen, dyScreen)`.
 *
 * Evaluated exactly as:
 *
 * ```
 * ux = dxScreen / view.zoom;  uy = dyScreen / view.zoom
 * (rx, ry) = ( ux,  uy)   rotation 0
 *          = ( uy, -ux)   rotation 90
 *          = (-ux, -uy)   rotation 180
 *          = (-uy,  ux)   rotation 270
 * result = { zoom: view.zoom, rotation: view.rotation, cx: view.cx - rx, cy: view.cy - ry }
 * ```
 *
 * @param view - The current view.
 * @param dxScreen - Pointer movement to the right, in CSS pixels.
 * @param dyScreen - Pointer movement downwards, in CSS pixels.
 * @throws CoreError `NON_FINITE`, `INVALID_ARGUMENT`, `INVALID_ROTATION` — see
 *   the top of this file.
 *
 * @example
 * ```ts
 * const view = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 } as const;
 * panBy(view, 30, -10);                       // { zoom: 0.5, rotation: 0,   cx: 940,  cy: 520 }
 * panBy({ ...view, rotation: 90 }, 30, -10);  // { zoom: 0.5, rotation: 90,  cx: 1020, cy: 560 }
 * panBy({ ...view, rotation: 180 }, 30, -10); // { zoom: 0.5, rotation: 180, cx: 1060, cy: 480 }
 * panBy({ ...view, rotation: 270 }, 30, -10); // { zoom: 0.5, rotation: 270, cx: 980,  cy: 440 }
 * ```
 */
export function panBy(view: View, dxScreen: number, dyScreen: number): View {
  requireFiniteView(view, 'panBy');
  requireFinite(dxScreen, 'panBy: dxScreen');
  requireFinite(dyScreen, 'panBy: dyScreen');
  requireValidView(view, 'panBy');

  const ux = dxScreen / view.zoom;
  const uy = dyScreen / view.zoom;
  let rx: number;
  let ry: number;
  switch (view.rotation) {
    case 0:
      rx = ux;
      ry = uy;
      break;
    case 90:
      rx = uy;
      ry = -ux;
      break;
    case 180:
      rx = -ux;
      ry = -uy;
      break;
    case 270:
      rx = -uy;
      ry = ux;
      break;
  }
  return {
    zoom: view.zoom,
    rotation: rotationOut(view.rotation),
    cx: finiteResult(view.cx - rx, 'panBy: cx'),
    cy: finiteResult(view.cy - ry, 'panBy: cy'),
  };
}

/**
 * Turns the view by quarter turns: positive is clockwise, negative
 * counter-clockwise. `zoom`, `cx` and `cy` are unchanged, so the sheet point
 * at the centre of the viewport stays there.
 *
 * Evaluated exactly as:
 *
 * ```
 * k = ((deltaQuarterTurns % 4) + 4) % 4            // 0, 1, 2 or 3 clockwise quarter turns
 * rotation = (view.rotation + 90 * k) % 360
 * ```
 *
 * @param view - The current view.
 * @param deltaQuarterTurns - A whole number of 90° steps; any integer.
 * @throws CoreError `NON_FINITE`, `INVALID_ARGUMENT`, `INVALID_ROTATION` — for
 *   `view`, see the top of this file.
 * @throws CoreError `NON_INTEGER_TURNS` — `deltaQuarterTurns` is not an
 *   integer (`Number.isInteger` is false; this includes `NaN` and `±Infinity`).
 *
 * @example
 * ```ts
 * const view = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 } as const;
 * rotateBy(view, 1).rotation;                       // 90
 * rotateBy(view, -1).rotation;                      // 270
 * rotateBy({ ...view, rotation: 270 }, 1).rotation; // 0
 * rotateBy({ ...view, rotation: 90 }, 6).rotation;  // 270
 * rotateBy(view, 0);                                // { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 }
 * rotateBy(view, 0.5);                              // throws CoreError NON_INTEGER_TURNS
 * ```
 */
export function rotateBy(view: View, deltaQuarterTurns: number): View {
  requireFiniteView(view, 'rotateBy');
  requireValidView(view, 'rotateBy');
  if (!Number.isInteger(deltaQuarterTurns)) {
    throw new CoreError('NON_INTEGER_TURNS', 'rotateBy: the number of quarter turns must be an integer');
  }

  const k = ((deltaQuarterTurns % 4) + 4) % 4; // 0, 1, 2 or 3 clockwise quarter turns
  const rotation = (view.rotation + 90 * k) % 360;
  if (!isRotation(rotation)) {
    // Cannot happen: a valid rotation plus whole quarter turns, modulo 360, is one of the four.
    throw new CoreError('INVALID_ROTATION', 'rotateBy: the resulting rotation is not 0, 90, 180 or 270');
  }
  return { zoom: view.zoom, rotation, cx: plusZero(view.cx), cy: plusZero(view.cy) };
}

/**
 * The view that shows the whole sheet, centred, with `paddingPx` CSS pixels
 * clear on every side, for a sheet turned by `rotation` (its width and height
 * swap on screen at 90 and 270).
 *
 * Evaluated exactly as:
 *
 * ```
 * (sw, sh) = (sheetSize.width, sheetSize.height)   rotation 0 or 180
 *          = (sheetSize.height, sheetSize.width)   rotation 90 or 270
 * availW = Math.max(viewport.width  - 2 * paddingPx, 1)
 * availH = Math.max(viewport.height - 2 * paddingPx, 1)
 * zoom   = Math.min(availW / sw, availH / sh, MAX_ZOOM)
 * result = { zoom, rotation, cx: sheetSize.width / 2, cy: sheetSize.height / 2 }
 * ```
 *
 * Two safeguards make the result a usable view for every input:
 * - the area fitted into is never taken smaller than 1 × 1 CSS pixel, so a
 *   collapsed viewport or an oversized padding still gives a (tiny) positive
 *   zoom instead of zero or a negative one;
 * - the zoom never exceeds {@link MAX_ZOOM}, so a very small sheet is not
 *   blown up past the zoom limit (and `zoomLimits().min <= max` always).
 *
 * @param sheetSize - The unrotated sheet size in sheet pixels; both greater than 0.
 * @param viewport - The viewport size in CSS pixels; both at least 0.
 * @param rotation - 0, 90, 180 or 270.
 * @param paddingPx - Clear margin on every side, in CSS pixels; finite, at least 0.
 * @throws CoreError `NON_FINITE`, `INVALID_SIZE`, `INVALID_ROTATION` — see the
 *   top of this file.
 * @throws CoreError `INVALID_ARGUMENT` — `paddingPx` is negative.
 *
 * @example
 * ```ts
 * const viewport = { width: 800, height: 600 };
 * fitView({ width: 1000, height: 500 }, viewport, 0, 0);   // { zoom: 0.8, rotation: 0,  cx: 500, cy: 250 }
 * fitView({ width: 1000, height: 500 }, viewport, 90, 0);  // { zoom: 0.6, rotation: 90, cx: 500, cy: 250 }
 * fitView({ width: 1000, height: 500 }, viewport, 0, 50);  // { zoom: 0.7, rotation: 0,  cx: 500, cy: 250 }
 * fitView({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 0, 20).zoom;  // 0.07962962962962963
 * fitView({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 90, 20).zoom; // 0.059722222222222225
 * fitView({ width: 10, height: 10 }, viewport, 0, 0).zoom;                      // 16     (capped at MAX_ZOOM)
 * fitView({ width: 1000, height: 500 }, { width: 0, height: 0 }, 0, 20).zoom;   // 0.001  (1 px / 1000 px)
 * ```
 */
export function fitView(sheetSize: Size, viewport: Size, rotation: Rotation, paddingPx: number): View {
  requireFiniteSize(sheetSize, 'fitView');
  requireFiniteSize(viewport, 'fitView');
  requireFinite(paddingPx, 'fitView: paddingPx');
  requireValidSheetSize(sheetSize, 'fitView');
  requireValidViewport(viewport, 'fitView');
  requireValidRotation(rotation, 'fitView');
  if (paddingPx < 0) {
    throw new CoreError('INVALID_ARGUMENT', 'fitView: paddingPx must be at least 0');
  }

  // On screen, a sheet turned by 90 or 270 has its width and height swapped.
  const isSideways = rotation === 90 || rotation === 270;
  const sw = isSideways ? sheetSize.height : sheetSize.width;
  const sh = isSideways ? sheetSize.width : sheetSize.height;
  const availW = Math.max(viewport.width - 2 * paddingPx, 1);
  const availH = Math.max(viewport.height - 2 * paddingPx, 1);
  const zoom = Math.min(availW / sw, availH / sh, MAX_ZOOM);
  return {
    zoom: finiteResult(zoom, 'fitView: zoom'),
    rotation: rotationOut(rotation),
    cx: finiteResult(sheetSize.width / 2, 'fitView: cx'),
    cy: finiteResult(sheetSize.height / 2, 'fitView: cy'),
  };
}

/**
 * The zoom range for a sheet in a viewport:
 * `min` is half the fit zoom without padding —
 * `fitView(sheetSize, viewport, rotation, 0).zoom / 2` — and `max` is
 * {@link MAX_ZOOM} (16 CSS pixels per sheet pixel). `min <= max` always.
 *
 * @param sheetSize - The unrotated sheet size in sheet pixels; both greater than 0.
 * @param viewport - The viewport size in CSS pixels; both at least 0.
 * @param rotation - 0, 90, 180 or 270.
 * @throws CoreError `NON_FINITE`, `INVALID_SIZE`, `INVALID_ROTATION` — see the
 *   top of this file.
 *
 * @example
 * ```ts
 * zoomLimits({ width: 1000, height: 500 }, { width: 800, height: 600 }, 0);
 * // { min: 0.4, max: 16 }
 * zoomLimits({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 0);
 * // { min: 0.041666666666666664, max: 16 }
 * zoomLimits({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 90);
 * // { min: 0.03125, max: 16 }
 * ```
 */
export function zoomLimits(sheetSize: Size, viewport: Size, rotation: Rotation): ZoomLimits {
  // fitView makes all the argument checks.
  return { min: fitView(sheetSize, viewport, rotation, 0).zoom / 2, max: MAX_ZOOM };
}

/**
 * Keeps the sheet from being lost: moves `(cx, cy)` just enough that the
 * sheet point at the centre of the viewport lies on the sheet. The sheet can
 * be pushed mostly off screen, but never entirely.
 *
 * Evaluated exactly as:
 *
 * ```
 * cx = Math.min(Math.max(view.cx, 0), sheetSize.width)
 * cy = Math.min(Math.max(view.cy, 0), sheetSize.height)
 * result = { zoom: view.zoom, rotation: view.rotation, cx, cy }
 * ```
 *
 * `(cx, cy)` is by definition the sheet point at the viewport's centre, so
 * the result does not depend on the viewport's size or on the rotation; the
 * viewport is still checked like any other argument.
 *
 * @param view - The view to correct.
 * @param viewport - The viewport size in CSS pixels; both at least 0.
 * @param sheetSize - The unrotated sheet size in sheet pixels; both greater than 0.
 * @throws CoreError `NON_FINITE`, `INVALID_ARGUMENT`, `INVALID_ROTATION`,
 *   `INVALID_SIZE` — see the top of this file.
 *
 * @example
 * ```ts
 * const viewport = { width: 800, height: 600 };
 * const sheet = { width: 1000, height: 500 };
 * clampView({ zoom: 1, rotation: 0, cx: -50, cy: 300 }, viewport, sheet);   // { zoom: 1, rotation: 0, cx: 0, cy: 300 }
 * clampView({ zoom: 1, rotation: 90, cx: 1200, cy: 700 }, viewport, sheet); // { zoom: 1, rotation: 90, cx: 1000, cy: 500 }
 * clampView({ zoom: 1, rotation: 0, cx: 400, cy: 100 }, viewport, sheet);   // { zoom: 1, rotation: 0, cx: 400, cy: 100 }
 * ```
 */
export function clampView(view: View, viewport: Size, sheetSize: Size): View {
  requireFiniteView(view, 'clampView');
  requireFiniteSize(viewport, 'clampView');
  requireFiniteSize(sheetSize, 'clampView');
  requireValidView(view, 'clampView');
  requireValidViewport(viewport, 'clampView');
  requireValidSheetSize(sheetSize, 'clampView');

  return {
    zoom: view.zoom,
    rotation: rotationOut(view.rotation),
    cx: plusZero(Math.min(Math.max(view.cx, 0), sheetSize.width)),
    cy: plusZero(Math.min(Math.max(view.cy, 0), sheetSize.height)),
  };
}

/**
 * The part of the sheet plane that the viewport shows: the axis-aligned
 * bounds, in unrotated sheet pixels, of the viewport rectangle. Correct for
 * every rotation.
 *
 * Defined as the bounds of the four viewport corners taken to sheet
 * coordinates: `boundsOf` (from `geometry.ts`) of `screenToSheet(view,
 * viewport, c)` for `c` in `(0, 0)`, `(W, 0)`, `(0, H)`, `(W, H)`. That is
 * `cx ± W / (2·zoom)` by `cy ± H / (2·zoom)` at rotation 0 and 180, with the
 * two half-extents swapped at 90 and 270.
 *
 * The bounds are not clipped to the sheet: they may extend past its edges.
 *
 * @param view - The view.
 * @param viewport - The viewport size in CSS pixels; both at least 0.
 * @throws CoreError `NON_FINITE`, `INVALID_ARGUMENT`, `INVALID_ROTATION`,
 *   `INVALID_SIZE` — see the top of this file.
 *
 * @example
 * ```ts
 * const viewport = { width: 800, height: 600 };
 * const view = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 } as const;
 * visibleSheetBounds(view, viewport);
 * // { minX: 200, minY: -100, maxX: 1800, maxY: 1100 }     (1600 × 1200 sheet pixels)
 * visibleSheetBounds({ ...view, rotation: 90 }, viewport);
 * // { minX: 400, minY: -300, maxX: 1600, maxY: 1300 }     (1200 × 1600: swapped)
 * visibleSheetBounds({ ...view, rotation: 180 }, viewport);
 * // { minX: 200, minY: -100, maxX: 1800, maxY: 1100 }
 * ```
 */
export function visibleSheetBounds(view: View, viewport: Size): Bounds {
  // screenToSheet makes all the argument checks, on the first corner.
  return boundsOf([
    screenToSheet(view, viewport, { x: 0, y: 0 }),
    screenToSheet(view, viewport, { x: viewport.width, y: 0 }),
    screenToSheet(view, viewport, { x: 0, y: viewport.height }),
    screenToSheet(view, viewport, { x: viewport.width, y: viewport.height }),
  ]);
}
