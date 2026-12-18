/**
 * White-box tests for `view.ts`: every example of the contract, the order of
 * the argument checks, and the properties that make a click land where the
 * drawing is seen (round trips, fixed points, agreement with `geometry.ts`
 * about what "clockwise" means).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import { boundsOf, rotatePoint90 } from './geometry';
import type { Size } from './geometry';
import type { Point, Rotation } from './model';
import {
  MAX_ZOOM,
  clampView,
  fitView,
  panBy,
  rotateBy,
  screenToSheet,
  sheetToScreen,
  visibleSheetBounds,
  zoomAt,
  zoomLimits,
} from './view';
import type { View, ZoomLimits } from './view';

/** The code of the CoreError `action` throws; fails when it does not throw one. */
function thrownCode(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (error instanceof CoreError) return error.code;
    throw error;
  }
  throw new Error('expected a CoreError, but nothing was thrown');
}

/** Whether any number in `value` (at any depth) is `-0`. */
function containsNegativeZero(value: unknown): boolean {
  if (typeof value === 'number') return Object.is(value, -0);
  if (typeof value === 'object' && value !== null) return Object.values(value).some(containsNegativeZero);
  return false;
}

const NON_FINITE_VALUES = [NaN, Infinity, -Infinity] as const;
const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];

const viewport: Size = { width: 800, height: 600 };
const view: View = { zoom: 0.5, rotation: 0, cx: 1000, cy: 500 };
const limits: ZoomLimits = { min: 0.05, max: 16 };

// Arbitraries: plain objects, in the ranges the app works in.
const rotationArb = fc.constantFrom(...ROTATIONS);
const sheetCoordinate = fc.double({ min: -20000, max: 40000, noNaN: true });
const sheetPoint = fc.tuple(sheetCoordinate, sheetCoordinate).map(([x, y]): Point => ({ x, y }));
const screenCoordinate = fc.double({ min: -4000, max: 8000, noNaN: true });
const screenPoint = fc.tuple(screenCoordinate, screenCoordinate).map(([x, y]): Point => ({ x, y }));
const viewArb = fc
  .tuple(fc.double({ min: 0.01, max: 16, noNaN: true }), rotationArb, sheetCoordinate, sheetCoordinate)
  .map(([zoom, rotation, cx, cy]): View => ({ zoom, rotation, cx, cy }));
const viewportArb = fc
  .tuple(fc.integer({ min: 0, max: 4000 }), fc.integer({ min: 0, max: 3000 }))
  .map(([width, height]): Size => ({ width, height }));

/** Every way of making one number of a view, a viewport or a point non-finite. */
function withBadNumber(bad: number): Array<{ view: View; viewport: Size; p: Point }> {
  const p = { x: 10, y: 20 };
  return [
    { view: { ...view, zoom: bad }, viewport, p },
    { view: { ...view, cx: bad }, viewport, p },
    { view: { ...view, cy: bad }, viewport, p },
    { view, viewport: { width: bad, height: 600 }, p },
    { view, viewport: { width: 800, height: bad }, p },
    { view, viewport, p: { x: bad, y: 20 } },
    { view, viewport, p: { x: 10, y: bad } },
  ];
}

describe('sheetToScreen', () => {
  it('gives the documented examples', () => {
    expect(sheetToScreen(view, viewport, { x: 1000, y: 500 })).toStrictEqual({ x: 400, y: 300 });
    expect(sheetToScreen(view, viewport, { x: 1100, y: 520 })).toStrictEqual({ x: 450, y: 310 });
    expect(sheetToScreen({ ...view, rotation: 90 }, viewport, { x: 1100, y: 520 })).toStrictEqual({ x: 390, y: 350 });
    expect(sheetToScreen({ ...view, rotation: 180 }, viewport, { x: 1100, y: 520 })).toStrictEqual({ x: 350, y: 290 });
    expect(sheetToScreen({ ...view, rotation: 270 }, viewport, { x: 1100, y: 520 })).toStrictEqual({ x: 410, y: 250 });
  });

  it('shows the view centre at the centre of the viewport, at every rotation', () => {
    for (const rotation of ROTATIONS) {
      expect(sheetToScreen({ ...view, rotation }, viewport, { x: 1000, y: 500 })).toStrictEqual({ x: 400, y: 300 });
    }
  });

  it('turns the sheet clockwise on screen', () => {
    // a point to the right of the centre on the sheet ...
    const right = { x: view.cx + 100, y: view.cy };
    expect(sheetToScreen({ ...view, rotation: 0 }, viewport, right)).toStrictEqual({ x: 450, y: 300 }); // right
    expect(sheetToScreen({ ...view, rotation: 90 }, viewport, right)).toStrictEqual({ x: 400, y: 350 }); // below
    expect(sheetToScreen({ ...view, rotation: 180 }, viewport, right)).toStrictEqual({ x: 350, y: 300 }); // left
    expect(sheetToScreen({ ...view, rotation: 270 }, viewport, right)).toStrictEqual({ x: 400, y: 250 }); // above
  });

  it('agrees with rotatePoint90 about where a point of the turned sheet is', () => {
    // At zoom 1, centred on the sheet, in a viewport the size of the turned
    // sheet, screen coordinates are the pixel grid of the turned sheet.
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20000 }),
        fc.integer({ min: 1, max: 20000 }),
        fc.integer({ min: -5000, max: 25000 }),
        fc.integer({ min: -5000, max: 25000 }),
        rotationArb,
        (width, height, x, y, rotation) => {
          const sheet = { width, height };
          const sideways = rotation === 90 || rotation === 270;
          const turnedSheet = sideways ? { width: height, height: width } : sheet;
          const centred: View = { zoom: 1, rotation, cx: width / 2, cy: height / 2 };
          expect(sheetToScreen(centred, turnedSheet, { x, y })).toStrictEqual(rotatePoint90({ x, y }, rotation, sheet));
        },
      ),
    );
  });

  it('throws NON_FINITE first, for any number that is not finite', () => {
    for (const bad of NON_FINITE_VALUES) {
      for (const args of withBadNumber(bad)) {
        expect(thrownCode(() => sheetToScreen(args.view, args.viewport, args.p))).toBe('NON_FINITE');
      }
      // before the other checks
      expect(thrownCode(() => sheetToScreen({ ...view, zoom: -1 }, viewport, { x: bad, y: 0 }))).toBe('NON_FINITE');
      expect(thrownCode(() => sheetToScreen({ ...view, rotation: 45 as never }, { width: bad, height: 1 }, { x: 0, y: 0 }))).toBe('NON_FINITE');
      expect(thrownCode(() => sheetToScreen({ ...view, cx: bad }, { width: -1, height: 1 }, { x: 0, y: 0 }))).toBe('NON_FINITE');
    }
  });

  it('checks the view and the viewport', () => {
    const p = { x: 0, y: 0 };
    for (const zoom of [0, -0, -1]) {
      expect(thrownCode(() => sheetToScreen({ ...view, zoom }, viewport, p))).toBe('INVALID_ARGUMENT');
    }
    for (const rotation of [45, -90, 360, 1, '90', null, undefined]) {
      expect(thrownCode(() => sheetToScreen({ ...view, rotation: rotation as never }, viewport, p))).toBe('INVALID_ROTATION');
    }
    expect(thrownCode(() => sheetToScreen(view, { width: -1, height: 600 }, p))).toBe('INVALID_SIZE');
    expect(thrownCode(() => sheetToScreen(view, { width: 800, height: -0.001 }, p))).toBe('INVALID_SIZE');
    // a collapsed viewport is allowed
    expect(sheetToScreen(view, { width: 0, height: 0 }, { x: 1100, y: 520 })).toStrictEqual({ x: 50, y: 10 });
  });

  it('throws NON_FINITE when the result overflows', () => {
    expect(thrownCode(() => sheetToScreen({ ...view, zoom: 16 }, viewport, { x: 1.7e308, y: 0 }))).toBe('NON_FINITE');
    expect(thrownCode(() => sheetToScreen({ ...view, cx: -1.5e308 }, viewport, { x: 1.5e308, y: 0 }))).toBe('NON_FINITE');
  });

  it('never returns -0 and returns a new object', () => {
    const collapsed = { width: 0, height: 0 };
    for (const rotation of ROTATIONS) {
      const p = { x: view.cx, y: view.cy };
      const result = sheetToScreen({ ...view, rotation }, collapsed, p);
      expect(result).toStrictEqual({ x: 0, y: 0 });
      expect(containsNegativeZero(result)).toBe(false);
      expect(result).not.toBe(p);
      expect(containsNegativeZero(sheetToScreen({ zoom: 1, rotation, cx: -0, cy: -0 }, { width: -0, height: -0 }, { x: -0, y: -0 }))).toBe(false);
    }
  });
});

describe('screenToSheet', () => {
  it('gives the documented examples', () => {
    expect(screenToSheet(view, viewport, { x: 400, y: 300 })).toStrictEqual({ x: 1000, y: 500 });
    expect(screenToSheet(view, viewport, { x: 450, y: 310 })).toStrictEqual({ x: 1100, y: 520 });
    expect(screenToSheet({ ...view, rotation: 90 }, viewport, { x: 450, y: 310 })).toStrictEqual({ x: 1020, y: 400 });
    expect(screenToSheet({ ...view, rotation: 180 }, viewport, { x: 450, y: 310 })).toStrictEqual({ x: 900, y: 480 });
    expect(screenToSheet({ ...view, rotation: 270 }, viewport, { x: 450, y: 310 })).toStrictEqual({ x: 980, y: 600 });
  });

  it('round-trips the documented examples exactly, both ways, at every rotation', () => {
    for (const rotation of ROTATIONS) {
      const turned = { ...view, rotation };
      for (const p of [{ x: 1000, y: 500 }, { x: 1100, y: 520 }, { x: 0, y: 0 }, { x: 14400, y: 10800 }]) {
        expect(screenToSheet(turned, viewport, sheetToScreen(turned, viewport, p))).toStrictEqual(p);
      }
      for (const p of [{ x: 400, y: 300 }, { x: 450, y: 310 }, { x: 0, y: 0 }, { x: 800, y: 600 }]) {
        expect(sheetToScreen(turned, viewport, screenToSheet(turned, viewport, p))).toStrictEqual(p);
      }
    }
  });

  it('is the inverse of sheetToScreen, to rounding', () => {
    fc.assert(
      fc.property(viewArb, viewportArb, sheetPoint, (v, vp, p) => {
        const back = screenToSheet(v, vp, sheetToScreen(v, vp, p));
        // one part in 10^9 of the largest magnitude involved, in sheet pixels
        const slack = 1e-9 * Math.max(1, Math.abs(p.x), Math.abs(p.y), Math.abs(v.cx), Math.abs(v.cy), vp.width / v.zoom, vp.height / v.zoom);
        expect(Math.abs(back.x - p.x)).toBeLessThanOrEqual(slack);
        expect(Math.abs(back.y - p.y)).toBeLessThanOrEqual(slack);
      }),
      { numRuns: 3000 },
    );
    fc.assert(
      fc.property(viewArb, viewportArb, screenPoint, (v, vp, p) => {
        const back = sheetToScreen(v, vp, screenToSheet(v, vp, p));
        const slack = 1e-9 * Math.max(1, Math.abs(p.x), Math.abs(p.y), vp.width, vp.height, (Math.abs(v.cx) + Math.abs(v.cy)) * v.zoom);
        expect(Math.abs(back.x - p.x)).toBeLessThanOrEqual(slack);
        expect(Math.abs(back.y - p.y)).toBeLessThanOrEqual(slack);
      }),
      { numRuns: 3000 },
    );
  });

  it('is exact for power-of-two zooms and pixel values', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8, 16),
        rotationArb,
        fc.integer({ min: -20000, max: 40000 }),
        fc.integer({ min: -20000, max: 40000 }),
        fc.integer({ min: 0, max: 40000 }),
        fc.integer({ min: 0, max: 40000 }),
        (zoom, rotation, x, y, cx, cy) => {
          const v: View = { zoom, rotation, cx, cy };
          expect(screenToSheet(v, viewport, sheetToScreen(v, viewport, { x, y }))).toStrictEqual({ x, y });
        },
      ),
    );
  });

  it('throws NON_FINITE first, then checks the view and the viewport', () => {
    for (const bad of NON_FINITE_VALUES) {
      for (const args of withBadNumber(bad)) {
        expect(thrownCode(() => screenToSheet(args.view, args.viewport, args.p))).toBe('NON_FINITE');
      }
      expect(thrownCode(() => screenToSheet({ ...view, zoom: 0 }, viewport, { x: bad, y: 0 }))).toBe('NON_FINITE');
    }
    const p = { x: 0, y: 0 };
    expect(thrownCode(() => screenToSheet({ ...view, zoom: 0 }, viewport, p))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => screenToSheet({ ...view, zoom: -2 }, viewport, p))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => screenToSheet({ ...view, rotation: 30 as never }, viewport, p))).toBe('INVALID_ROTATION');
    expect(thrownCode(() => screenToSheet(view, { width: 800, height: -1 }, p))).toBe('INVALID_SIZE');
    expect(screenToSheet(view, { width: 0, height: 0 }, { x: 50, y: 10 })).toStrictEqual({ x: 1100, y: 520 });
  });

  it('throws NON_FINITE when the result overflows', () => {
    expect(thrownCode(() => screenToSheet({ ...view, zoom: 1e-300 }, viewport, { x: 1e10, y: 0 }))).toBe('NON_FINITE');
    expect(thrownCode(() => screenToSheet({ ...view, cx: 1.7e308, zoom: 1e-290 }, viewport, { x: 1e20, y: 0 }))).toBe('NON_FINITE');
  });

  it('never returns -0', () => {
    for (const rotation of ROTATIONS) {
      const result = screenToSheet({ zoom: 2, rotation, cx: 0, cy: 0 }, viewport, { x: 400, y: 300 });
      expect(result).toStrictEqual({ x: 0, y: 0 });
      expect(containsNegativeZero(result)).toBe(false);
    }
  });
});

describe('zoomAt', () => {
  it('gives the documented examples', () => {
    expect(zoomAt(view, viewport, { x: 600, y: 200 }, 2, limits)).toStrictEqual({ zoom: 1, rotation: 0, cx: 1200, cy: 400 });
    expect(zoomAt({ ...view, rotation: 90 }, viewport, { x: 600, y: 200 }, 2, limits)).toStrictEqual({ zoom: 1, rotation: 90, cx: 900, cy: 300 });
    expect(zoomAt(view, viewport, { x: 600, y: 200 }, 100, limits)).toStrictEqual({ zoom: 16, rotation: 0, cx: 1387.5, cy: 306.25 });
    expect(zoomAt(view, viewport, { x: 600, y: 200 }, 1, limits)).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 1000, cy: 500 });
    // the sheet point under the cursor, before and after
    expect(screenToSheet(view, viewport, { x: 600, y: 200 })).toStrictEqual({ x: 1400, y: 300 });
    expect(screenToSheet(zoomAt(view, viewport, { x: 600, y: 200 }, 2, limits), viewport, { x: 600, y: 200 })).toStrictEqual({ x: 1400, y: 300 });
    expect(screenToSheet({ ...view, rotation: 90 }, viewport, { x: 600, y: 200 })).toStrictEqual({ x: 800, y: 100 });
  });

  it('keeps the sheet point under the cursor fixed, also when clamped', () => {
    fc.assert(
      fc.property(
        viewArb,
        viewportArb,
        screenPoint,
        fc.double({ min: 0.01, max: 100, noNaN: true }),
        (v, vp, cursor, factor) => {
          const result = zoomAt(v, vp, cursor, factor, limits);
          expect(result.zoom).toBe(Math.min(Math.max(v.zoom * factor, limits.min), limits.max));
          expect(result.rotation).toBe(v.rotation);
          const before = screenToSheet(v, vp, cursor);
          const after = screenToSheet(result, vp, cursor);
          const slack = 1e-8 * Math.max(1, Math.abs(before.x), Math.abs(before.y), Math.abs(v.cx), Math.abs(v.cy));
          expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(slack);
          expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(slack);
        },
      ),
      { numRuns: 3000 },
    );
  });

  it('returns an equal view, as a new object, when the zoom does not change', () => {
    const same = zoomAt(view, viewport, { x: 123, y: 456 }, 1, limits);
    expect(same).toStrictEqual(view);
    expect(same).not.toBe(view);
    // at a limit already: zooming further changes nothing, whatever the cursor
    const atMax: View = { zoom: 16, rotation: 270, cx: 12.3, cy: 45.6 };
    expect(zoomAt(atMax, viewport, { x: 1, y: 2 }, 3, limits)).toStrictEqual(atMax);
    const atMin: View = { zoom: 0.05, rotation: 180, cx: 12.3, cy: 45.6 };
    expect(zoomAt(atMin, viewport, { x: 1, y: 2 }, 0.5, limits)).toStrictEqual(atMin);
    expect(containsNegativeZero(zoomAt({ zoom: 1, rotation: 0, cx: -0, cy: -0 }, viewport, { x: 1, y: 2 }, 1, limits))).toBe(false);
  });

  it('clamps to the limits and brings an outside view inside them', () => {
    expect(zoomAt(view, viewport, { x: 400, y: 300 }, 1e-6, limits).zoom).toBe(0.05);
    expect(zoomAt(view, viewport, { x: 400, y: 300 }, 1e6, limits).zoom).toBe(16);
    expect(zoomAt({ ...view, zoom: 100 }, viewport, { x: 400, y: 300 }, 1, limits).zoom).toBe(16);
    expect(zoomAt({ ...view, zoom: 0.001 }, viewport, { x: 400, y: 300 }, 1, limits).zoom).toBe(0.05);
    expect(zoomAt(view, viewport, { x: 400, y: 300 }, 2, { min: 0.75, max: 0.75 }).zoom).toBe(0.75);
    // zooming about the centre of the viewport leaves the centre where it is
    expect(zoomAt(view, viewport, { x: 400, y: 300 }, 2, limits)).toStrictEqual({ ...view, zoom: 1 });
    // a factor so large that zoom * factor overflows is still just "the maximum"
    expect(zoomAt({ ...view, zoom: 1e300 }, viewport, { x: 400, y: 300 }, 1e300, limits).zoom).toBe(16);
    expect(zoomAt({ ...view, zoom: 1e-300 }, viewport, { x: 400, y: 300 }, 1e-300, limits).zoom).toBe(0.05);
  });

  it('throws NON_FINITE first, for any number that is not finite', () => {
    const cursor = { x: 600, y: 200 };
    for (const bad of NON_FINITE_VALUES) {
      for (const args of withBadNumber(bad)) {
        expect(thrownCode(() => zoomAt(args.view, args.viewport, args.p, 2, limits))).toBe('NON_FINITE');
      }
      expect(thrownCode(() => zoomAt(view, viewport, cursor, bad, limits))).toBe('NON_FINITE');
      expect(thrownCode(() => zoomAt(view, viewport, cursor, 2, { min: bad, max: 16 }))).toBe('NON_FINITE');
      expect(thrownCode(() => zoomAt(view, viewport, cursor, 2, { min: 0.05, max: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => zoomAt(view, viewport, cursor, -1, { min: 0.05, max: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => zoomAt({ ...view, zoom: 0 }, viewport, cursor, bad, limits))).toBe('NON_FINITE');
    }
  });

  it('throws INVALID_ARGUMENT for a bad zoom, factor or limits', () => {
    const cursor = { x: 600, y: 200 };
    expect(thrownCode(() => zoomAt({ ...view, zoom: 0 }, viewport, cursor, 2, limits))).toBe('INVALID_ARGUMENT');
    for (const factor of [0, -0, -2]) {
      expect(thrownCode(() => zoomAt(view, viewport, cursor, factor, limits))).toBe('INVALID_ARGUMENT');
    }
    for (const bad of [{ min: 0, max: 16 }, { min: -1, max: 16 }, { min: 2, max: 1 }, { min: 0, max: 0 }]) {
      expect(thrownCode(() => zoomAt(view, viewport, cursor, 2, bad))).toBe('INVALID_ARGUMENT');
    }
    expect(thrownCode(() => zoomAt({ ...view, rotation: 45 as never }, viewport, cursor, 2, limits))).toBe('INVALID_ROTATION');
    expect(thrownCode(() => zoomAt(view, { width: -1, height: 1 }, cursor, 2, limits))).toBe('INVALID_SIZE');
  });
});

describe('panBy', () => {
  it('gives the documented examples', () => {
    expect(panBy(view, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 940, cy: 520 });
    expect(panBy({ ...view, rotation: 90 }, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 90, cx: 1020, cy: 560 });
    expect(panBy({ ...view, rotation: 180 }, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 180, cx: 1060, cy: 480 });
    expect(panBy({ ...view, rotation: 270 }, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 270, cx: 980, cy: 440 });
  });

  it('moves every sheet point on screen by exactly the pointer movement', () => {
    fc.assert(
      fc.property(
        viewArb,
        viewportArb,
        sheetPoint,
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        (v, vp, p, dx, dy) => {
          const before = sheetToScreen(v, vp, p);
          const after = sheetToScreen(panBy(v, dx, dy), vp, p);
          const slack = 1e-9 * Math.max(1, Math.abs(before.x), Math.abs(before.y), Math.abs(dx), Math.abs(dy), (Math.abs(v.cx) + Math.abs(v.cy)) * v.zoom);
          expect(Math.abs(after.x - before.x - dx)).toBeLessThanOrEqual(slack);
          expect(Math.abs(after.y - before.y - dy)).toBeLessThanOrEqual(slack);
        },
      ),
      { numRuns: 3000 },
    );
  });

  it('keeps zoom and rotation, and returns an equal new view for no movement', () => {
    for (const rotation of ROTATIONS) {
      const turned = { ...view, rotation };
      const result = panBy(turned, 0, 0);
      expect(result).toStrictEqual(turned);
      expect(result).not.toBe(turned);
      expect(containsNegativeZero(panBy({ zoom: 1, rotation, cx: 0, cy: 0 }, 0, -0))).toBe(false);
      expect(containsNegativeZero(panBy({ zoom: 1, rotation, cx: -0, cy: -0 }, -0, 0))).toBe(false);
    }
  });

  it('throws NON_FINITE first, then checks the view', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => panBy({ ...view, zoom: bad }, 1, 1))).toBe('NON_FINITE');
      expect(thrownCode(() => panBy({ ...view, cx: bad }, 1, 1))).toBe('NON_FINITE');
      expect(thrownCode(() => panBy({ ...view, cy: bad }, 1, 1))).toBe('NON_FINITE');
      expect(thrownCode(() => panBy(view, bad, 1))).toBe('NON_FINITE');
      expect(thrownCode(() => panBy(view, 1, bad))).toBe('NON_FINITE');
      expect(thrownCode(() => panBy({ ...view, zoom: 0 }, bad, 1))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => panBy({ ...view, zoom: 0 }, 1, 1))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => panBy({ ...view, rotation: 91 as never }, 1, 1))).toBe('INVALID_ROTATION');
    expect(thrownCode(() => panBy({ ...view, zoom: 1e-300 }, 1e10, 0))).toBe('NON_FINITE'); // the result overflows
  });
});

describe('rotateBy', () => {
  it('gives the documented examples', () => {
    expect(rotateBy(view, 1).rotation).toBe(90);
    expect(rotateBy(view, -1).rotation).toBe(270);
    expect(rotateBy({ ...view, rotation: 270 }, 1).rotation).toBe(0);
    expect(rotateBy({ ...view, rotation: 90 }, 6).rotation).toBe(270);
    expect(rotateBy(view, 0)).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 1000, cy: 500 });
    expect(thrownCode(() => rotateBy(view, 0.5))).toBe('NON_INTEGER_TURNS');
  });

  it('adds quarter turns for every integer, keeping zoom and centre', () => {
    fc.assert(
      fc.property(rotationArb, fc.integer({ min: -1000, max: 1000 }), (rotation, turns) => {
        const result = rotateBy({ ...view, rotation }, turns);
        // counted the slow way: one clockwise quarter turn at a time
        let expected: number = rotation;
        const steps = ((turns % 4) + 4) % 4;
        for (let i = 0; i < steps; i++) expected = expected === 270 ? 0 : expected + 90;
        expect(result).toStrictEqual({ zoom: 0.5, rotation: expected, cx: 1000, cy: 500 });
        expect(Object.is(result.rotation, -0)).toBe(false);
      }),
    );
    expect(rotateBy(view, 4)).toStrictEqual(view);
    expect(rotateBy(view, -4)).toStrictEqual(view);
    expect(rotateBy(view, -0)).toStrictEqual(view);
    expect(rotateBy(view, 4_000_000_001).rotation).toBe(90);
    expect(rotateBy(view, -4_000_000_001).rotation).toBe(270);
    expect(rotateBy(view, 2 ** 53).rotation).toBe(0);
    expect(rotateBy(view, 1e300).rotation).toBe(0); // an integer, and a multiple of 4
    expect(rotateBy(view, 0)).not.toBe(view);
  });

  it('leaves the sheet point at the centre of the viewport where it is', () => {
    for (const turns of [-3, -2, -1, 0, 1, 2, 3]) {
      const turned = rotateBy(view, turns);
      expect(sheetToScreen(turned, viewport, { x: view.cx, y: view.cy })).toStrictEqual({ x: 400, y: 300 });
    }
  });

  it('throws NON_INTEGER_TURNS for anything that is not an integer', () => {
    for (const turns of [0.5, -1.5, 1e-9, NaN, Infinity, -Infinity, '1', null, undefined, true]) {
      expect(thrownCode(() => rotateBy(view, turns as never)), String(turns)).toBe('NON_INTEGER_TURNS');
    }
  });

  it('checks the view', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => rotateBy({ ...view, zoom: bad }, 1))).toBe('NON_FINITE');
      expect(thrownCode(() => rotateBy({ ...view, cx: bad }, 1))).toBe('NON_FINITE');
      expect(thrownCode(() => rotateBy({ ...view, cy: bad }, 0.5))).toBe('NON_FINITE'); // before NON_INTEGER_TURNS
    }
    expect(thrownCode(() => rotateBy({ ...view, zoom: 0 }, 1))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => rotateBy({ ...view, rotation: 45 as never }, 1))).toBe('INVALID_ROTATION');
  });
});

describe('fitView', () => {
  it('gives the documented examples', () => {
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 0)).toStrictEqual({ zoom: 0.8, rotation: 0, cx: 500, cy: 250 });
    expect(fitView({ width: 1000, height: 500 }, viewport, 90, 0)).toStrictEqual({ zoom: 0.6, rotation: 90, cx: 500, cy: 250 });
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 50)).toStrictEqual({ zoom: 0.7, rotation: 0, cx: 500, cy: 250 });
    expect(fitView({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 0, 20).zoom).toBe(0.07962962962962963);
    expect(fitView({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 90, 20).zoom).toBe(0.059722222222222225);
    expect(fitView({ width: 10, height: 10 }, viewport, 0, 0).zoom).toBe(16);
    expect(fitView({ width: 1000, height: 500 }, { width: 0, height: 0 }, 0, 20).zoom).toBe(0.001);
  });

  it('shows the whole sheet inside the padded viewport, touching it in one direction', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 40000 }),
        fc.integer({ min: 100, max: 40000 }),
        fc.integer({ min: 200, max: 4000 }),
        fc.integer({ min: 200, max: 3000 }),
        rotationArb,
        fc.integer({ min: 0, max: 60 }),
        (width, height, viewportWidth, viewportHeight, rotation, padding) => {
          const sheet = { width, height };
          const vp = { width: viewportWidth, height: viewportHeight };
          const fitted = fitView(sheet, vp, rotation, padding);
          expect(fitted.rotation).toBe(rotation);
          expect(fitted.cx).toBe(width / 2);
          expect(fitted.cy).toBe(height / 2);
          fc.pre(fitted.zoom < MAX_ZOOM); // a sheet so small that the cap applies is covered below

          const corners = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: 0, y: height }, { x: width, y: height }];
          const onScreen = boundsOf(corners.map((corner) => sheetToScreen(fitted, vp, corner)));
          const slack = 1e-6;
          expect(onScreen.minX).toBeGreaterThanOrEqual(padding - slack);
          expect(onScreen.minY).toBeGreaterThanOrEqual(padding - slack);
          expect(onScreen.maxX).toBeLessThanOrEqual(viewportWidth - padding + slack);
          expect(onScreen.maxY).toBeLessThanOrEqual(viewportHeight - padding + slack);
          // centred: equal margins on opposite sides
          expect(Math.abs(onScreen.minX - (viewportWidth - onScreen.maxX))).toBeLessThanOrEqual(slack);
          expect(Math.abs(onScreen.minY - (viewportHeight - onScreen.maxY))).toBeLessThanOrEqual(slack);
          // as large as possible: it reaches the padding in at least one direction
          const gapX = onScreen.minX - padding;
          const gapY = onScreen.minY - padding;
          expect(Math.min(gapX, gapY)).toBeLessThanOrEqual(slack);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('caps the zoom at MAX_ZOOM and never gives a zoom of 0 or less', () => {
    expect(MAX_ZOOM).toBe(16);
    expect(fitView({ width: 1, height: 1 }, viewport, 0, 0).zoom).toBe(16);
    expect(fitView({ width: 50, height: 37.5 }, viewport, 0, 0).zoom).toBe(16); // exactly 16 without the cap
    expect(fitView({ width: 51, height: 37.5 }, viewport, 0, 0).zoom).toBe(800 / 51);
    // an oversized padding leaves a 1 x 1 area
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 400).zoom).toBe(0.001);
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 1e9).zoom).toBe(0.001);
    expect(fitView({ width: 1000, height: 500 }, viewport, 90, 1e9).zoom).toBe(0.001);
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 1.7e308).zoom).toBe(0.001); // 2 * padding overflows inside
    expect(fitView({ width: 1e300, height: 1e300 }, { width: 0, height: 0 }, 0, 0).zoom).toBe(1e-300);
    expect(fitView({ width: 1.7e308, height: 1 }, { width: 0, height: 0 }, 0, 0).zoom).toBeGreaterThan(0);
  });

  it('swaps the sheet sides on screen at 90 and 270', () => {
    const sheet = { width: 1000, height: 500 };
    expect(fitView(sheet, viewport, 0, 0).zoom).toBe(Math.min(800 / 1000, 600 / 500));
    expect(fitView(sheet, viewport, 180, 0).zoom).toBe(Math.min(800 / 1000, 600 / 500));
    expect(fitView(sheet, viewport, 90, 0).zoom).toBe(Math.min(800 / 500, 600 / 1000));
    expect(fitView(sheet, viewport, 270, 0).zoom).toBe(Math.min(800 / 500, 600 / 1000));
  });

  it('throws NON_FINITE first, then checks sizes, rotation and padding', () => {
    const sheet = { width: 1000, height: 500 };
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => fitView({ width: bad, height: 500 }, viewport, 0, 0))).toBe('NON_FINITE');
      expect(thrownCode(() => fitView({ width: 1000, height: bad }, viewport, 0, 0))).toBe('NON_FINITE');
      expect(thrownCode(() => fitView(sheet, { width: bad, height: 600 }, 0, 0))).toBe('NON_FINITE');
      expect(thrownCode(() => fitView(sheet, { width: 800, height: bad }, 0, 0))).toBe('NON_FINITE');
      expect(thrownCode(() => fitView(sheet, viewport, 0, bad))).toBe('NON_FINITE');
      expect(thrownCode(() => fitView({ width: 0, height: 500 }, viewport, 45 as never, bad))).toBe('NON_FINITE');
    }
    for (const bad of [{ width: 0, height: 500 }, { width: 1000, height: 0 }, { width: -1, height: 500 }, { width: 1000, height: -1 }]) {
      expect(thrownCode(() => fitView(bad, viewport, 0, 0))).toBe('INVALID_SIZE');
    }
    expect(thrownCode(() => fitView(sheet, { width: -1, height: 600 }, 0, 0))).toBe('INVALID_SIZE');
    expect(thrownCode(() => fitView(sheet, { width: 800, height: -1 }, 0, 0))).toBe('INVALID_SIZE');
    for (const rotation of [45, 360, -90, NaN, '0', null]) {
      expect(thrownCode(() => fitView(sheet, viewport, rotation as never, 0))).toBe('INVALID_ROTATION');
    }
    expect(thrownCode(() => fitView(sheet, viewport, 0, -1))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => fitView(sheet, viewport, 0, -1e-9))).toBe('INVALID_ARGUMENT');
    expect(fitView(sheet, viewport, 0, -0).zoom).toBe(0.8);
  });
});

describe('zoomLimits', () => {
  it('gives the documented examples', () => {
    expect(zoomLimits({ width: 1000, height: 500 }, viewport, 0)).toStrictEqual({ min: 0.4, max: 16 });
    expect(zoomLimits({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 0)).toStrictEqual({ min: 0.041666666666666664, max: 16 });
    expect(zoomLimits({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 90)).toStrictEqual({ min: 0.03125, max: 16 });
  });

  it('is half the unpadded fit zoom and MAX_ZOOM, with 0 < min <= max always', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 1e6, noNaN: true }),
        fc.double({ min: 0.001, max: 1e6, noNaN: true }),
        viewportArb,
        rotationArb,
        (width, height, vp, rotation) => {
          const result = zoomLimits({ width, height }, vp, rotation);
          expect(result).toStrictEqual({ min: fitView({ width, height }, vp, rotation, 0).zoom / 2, max: MAX_ZOOM });
          expect(result.min).toBeGreaterThan(0);
          expect(result.min).toBeLessThanOrEqual(result.max);
        },
      ),
    );
    expect(zoomLimits({ width: 1, height: 1 }, viewport, 0)).toStrictEqual({ min: 8, max: 16 });
  });

  it('checks its arguments like fitView', () => {
    const sheet = { width: 1000, height: 500 };
    expect(thrownCode(() => zoomLimits({ width: NaN, height: 500 }, viewport, 0))).toBe('NON_FINITE');
    expect(thrownCode(() => zoomLimits(sheet, { width: 800, height: Infinity }, 0))).toBe('NON_FINITE');
    expect(thrownCode(() => zoomLimits({ width: 0, height: 500 }, viewport, 0))).toBe('INVALID_SIZE');
    expect(thrownCode(() => zoomLimits(sheet, { width: -1, height: 600 }, 0))).toBe('INVALID_SIZE');
    expect(thrownCode(() => zoomLimits(sheet, viewport, 45 as never))).toBe('INVALID_ROTATION');
  });
});

describe('clampView', () => {
  const sheet: Size = { width: 1000, height: 500 };

  it('gives the documented examples', () => {
    expect(clampView({ zoom: 1, rotation: 0, cx: -50, cy: 300 }, viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 0, cx: 0, cy: 300 });
    expect(clampView({ zoom: 1, rotation: 90, cx: 1200, cy: 700 }, viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 90, cx: 1000, cy: 500 });
    expect(clampView({ zoom: 1, rotation: 0, cx: 400, cy: 100 }, viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 0, cx: 400, cy: 100 });
  });

  it('clamps the centre onto the sheet, whatever the viewport and the rotation', () => {
    fc.assert(
      fc.property(viewArb, viewportArb, (v, vp) => {
        const result = clampView(v, vp, sheet);
        expect(result).toStrictEqual({
          zoom: v.zoom,
          rotation: v.rotation,
          cx: Math.min(Math.max(v.cx, 0), 1000) + 0,
          cy: Math.min(Math.max(v.cy, 0), 500) + 0,
        });
        expect(clampView(result, vp, sheet)).toStrictEqual(result); // doing it twice changes nothing more
        expect(clampView(v, { width: 1, height: 1 }, sheet)).toStrictEqual(result); // the viewport does not matter
        expect(containsNegativeZero(result)).toBe(false);
      }),
    );
  });

  it('allows the centre on the very edge, returns a new object and never -0', () => {
    const onEdge: View = { zoom: 2, rotation: 180, cx: 1000, cy: 0 };
    const result = clampView(onEdge, viewport, sheet);
    expect(result).toStrictEqual(onEdge);
    expect(result).not.toBe(onEdge);
    expect(containsNegativeZero(clampView({ zoom: 1, rotation: 0, cx: -0, cy: -5 }, viewport, sheet))).toBe(false);
  });

  it('throws NON_FINITE first, then checks every argument, the viewport included', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => clampView({ ...view, zoom: bad }, viewport, sheet))).toBe('NON_FINITE');
      expect(thrownCode(() => clampView({ ...view, cx: bad }, viewport, sheet))).toBe('NON_FINITE');
      expect(thrownCode(() => clampView({ ...view, cy: bad }, viewport, sheet))).toBe('NON_FINITE');
      expect(thrownCode(() => clampView(view, { width: bad, height: 600 }, sheet))).toBe('NON_FINITE');
      expect(thrownCode(() => clampView(view, viewport, { width: 1000, height: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => clampView({ ...view, zoom: 0 }, { width: -1, height: 600 }, { width: bad, height: 500 }))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => clampView({ ...view, zoom: 0 }, viewport, sheet))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => clampView({ ...view, rotation: 45 as never }, viewport, sheet))).toBe('INVALID_ROTATION');
    expect(thrownCode(() => clampView(view, { width: -1, height: 600 }, sheet))).toBe('INVALID_SIZE');
    expect(thrownCode(() => clampView(view, viewport, { width: 0, height: 500 }))).toBe('INVALID_SIZE');
    expect(thrownCode(() => clampView(view, viewport, { width: 1000, height: -1 }))).toBe('INVALID_SIZE');
  });
});

describe('visibleSheetBounds', () => {
  it('gives the documented examples', () => {
    expect(visibleSheetBounds(view, viewport)).toStrictEqual({ minX: 200, minY: -100, maxX: 1800, maxY: 1100 });
    expect(visibleSheetBounds({ ...view, rotation: 90 }, viewport)).toStrictEqual({ minX: 400, minY: -300, maxX: 1600, maxY: 1300 });
    expect(visibleSheetBounds({ ...view, rotation: 180 }, viewport)).toStrictEqual({ minX: 200, minY: -100, maxX: 1800, maxY: 1100 });
    expect(visibleSheetBounds({ ...view, rotation: 270 }, viewport)).toStrictEqual({ minX: 400, minY: -300, maxX: 1600, maxY: 1300 });
  });

  it('is the bounds of the four viewport corners in sheet coordinates', () => {
    fc.assert(
      fc.property(viewArb, viewportArb, (v, vp) => {
        const corners = [{ x: 0, y: 0 }, { x: vp.width, y: 0 }, { x: 0, y: vp.height }, { x: vp.width, y: vp.height }];
        const expected = boundsOf(corners.map((corner) => screenToSheet(v, vp, corner)));
        const bounds = visibleSheetBounds(v, vp);
        expect(bounds).toStrictEqual(expected);

        // cx ± W / (2 zoom) by cy ± H / (2 zoom), with the half-extents swapped when sideways
        const sideways = v.rotation === 90 || v.rotation === 270;
        const halfX = (sideways ? vp.height : vp.width) / (2 * v.zoom);
        const halfY = (sideways ? vp.width : vp.height) / (2 * v.zoom);
        const slack = 1e-9 * Math.max(1, Math.abs(v.cx), Math.abs(v.cy), halfX, halfY);
        expect(Math.abs(bounds.minX - (v.cx - halfX))).toBeLessThanOrEqual(slack);
        expect(Math.abs(bounds.maxX - (v.cx + halfX))).toBeLessThanOrEqual(slack);
        expect(Math.abs(bounds.minY - (v.cy - halfY))).toBeLessThanOrEqual(slack);
        expect(Math.abs(bounds.maxY - (v.cy + halfY))).toBeLessThanOrEqual(slack);
      }),
      { numRuns: 2000 },
    );
  });

  it('contains every sheet point that is shown inside the viewport', () => {
    fc.assert(
      fc.property(viewArb, fc.integer({ min: 0, max: 800 }), fc.integer({ min: 0, max: 600 }), (v, x, y) => {
        const bounds = visibleSheetBounds(v, viewport);
        const p = screenToSheet(v, viewport, { x, y });
        const slack = 1e-9 * Math.max(1, Math.abs(p.x), Math.abs(p.y));
        expect(p.x).toBeGreaterThanOrEqual(bounds.minX - slack);
        expect(p.x).toBeLessThanOrEqual(bounds.maxX + slack);
        expect(p.y).toBeGreaterThanOrEqual(bounds.minY - slack);
        expect(p.y).toBeLessThanOrEqual(bounds.maxY + slack);
      }),
    );
  });

  it('is a single point for a collapsed viewport, and is not clipped to any sheet', () => {
    expect(visibleSheetBounds(view, { width: 0, height: 0 })).toStrictEqual({ minX: 1000, minY: 500, maxX: 1000, maxY: 500 });
    expect(visibleSheetBounds({ zoom: 0.01, rotation: 0, cx: 0, cy: 0 }, viewport)).toStrictEqual({ minX: -40000, minY: -30000, maxX: 40000, maxY: 30000 });
    expect(containsNegativeZero(visibleSheetBounds({ zoom: 1, rotation: 90, cx: 0, cy: 0 }, { width: 0, height: 0 }))).toBe(false);
  });

  it('throws NON_FINITE first, then checks the view and the viewport', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => visibleSheetBounds({ ...view, zoom: bad }, viewport))).toBe('NON_FINITE');
      expect(thrownCode(() => visibleSheetBounds({ ...view, cx: bad }, viewport))).toBe('NON_FINITE');
      expect(thrownCode(() => visibleSheetBounds(view, { width: bad, height: 600 }))).toBe('NON_FINITE');
      expect(thrownCode(() => visibleSheetBounds({ ...view, zoom: 0 }, { width: 800, height: bad }))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => visibleSheetBounds({ ...view, zoom: 0 }, viewport))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => visibleSheetBounds({ ...view, rotation: 45 as never }, viewport))).toBe('INVALID_ROTATION');
    expect(thrownCode(() => visibleSheetBounds(view, { width: -1, height: 600 }))).toBe('INVALID_SIZE');
    expect(thrownCode(() => visibleSheetBounds({ ...view, zoom: 1e-300 }, { width: 1e10, height: 600 }))).toBe('NON_FINITE'); // overflow
  });
});

describe('a rotation of -0 (C112)', () => {
  const minusZero = -0 as Rotation;
  const sheet: Size = { width: 1000, height: 500 };
  const limits: ZoomLimits = { min: 0.05, max: 16 };
  const turned: View = { zoom: 0.5, rotation: minusZero, cx: 1000, cy: 500 };

  it('is accepted as rotation 0 and leaves every function as 0', () => {
    const results: View[] = [
      zoomAt(turned, viewport, { x: 600, y: 200 }, 2, limits), // the zoom changes
      zoomAt(turned, viewport, { x: 600, y: 200 }, 1, limits), // it does not
      panBy(turned, 30, -10),
      rotateBy(turned, 0),
      rotateBy(turned, 4),
      fitView(sheet, viewport, minusZero, 0),
      clampView(turned, viewport, sheet),
    ];
    for (const [index, result] of results.entries()) {
      expect(Object.is(result.rotation, 0), `result ${index}`).toBe(true);
      expect(containsNegativeZero(result), `result ${index}`).toBe(false);
    }
  });

  it('leaves the other three rotations as they are', () => {
    for (const rotation of [90, 180, 270] as const) {
      const v: View = { ...turned, rotation };
      expect(zoomAt(v, viewport, { x: 600, y: 200 }, 2, limits).rotation).toBe(rotation);
      expect(panBy(v, 30, -10).rotation).toBe(rotation);
      expect(fitView(sheet, viewport, rotation, 0).rotation).toBe(rotation);
      expect(clampView(v, viewport, sheet).rotation).toBe(rotation);
    }
  });
});
