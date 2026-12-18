/**
 * White-box tests for `geometry.ts`: every example of the contract, the
 * overflow and negative-zero edges, and the properties the rest of the core
 * leans on (quarter-turn round trips, ranges of the angles).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import {
  bearingDeg,
  boundsOf,
  closestPointOnSegment,
  distance,
  polylineLength,
  rotatePoint90,
  turnDeg,
  unrotatePoint90,
} from './geometry';
import type { Size } from './geometry';
import type { Point, Rotation } from './model';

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
const HUGE = 1.5e308; // finite, but the difference of two of these with opposite signs is not

// Plain objects (fc.record would also produce objects without a prototype, which toStrictEqual tells apart).
const coordinate = fc.double({ min: -1e6, max: 1e6, noNaN: true });
const point = fc.tuple(coordinate, coordinate).map(([x, y]): Point => ({ x, y }));
const pixel = fc.integer({ min: -100000, max: 100000 });
const pixelPoint = fc.tuple(pixel, pixel).map(([x, y]): Point => ({ x, y }));

describe('distance', () => {
  it('gives the documented examples', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(distance({ x: 100, y: 100 }, { x: 400, y: 500 })).toBe(500);
    expect(distance({ x: 2.5, y: 7 }, { x: 10.25, y: 7 })).toBe(7.75);
    expect(distance({ x: 1, y: 1 }, { x: 1, y: 1 })).toBe(0);
  });

  it('is exactly |dx| or |dy| for horizontal and vertical pairs', () => {
    expect(distance({ x: 0.1, y: 3 }, { x: 0.7, y: 3 })).toBe(Math.abs(0.7 - 0.1));
    expect(distance({ x: 5, y: 0.3 }, { x: 5, y: -0.9 })).toBe(Math.abs(-0.9 - 0.3));
  });

  it('is symmetric and never negative', () => {
    fc.assert(
      fc.property(point, point, (a, b) => {
        const d = distance(a, b);
        expect(d).toBe(distance(b, a));
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d === 0).toBe(a.x === b.x && a.y === b.y);
        expect(d).toBe(Math.hypot(b.x - a.x, b.y - a.y));
      }),
    );
  });

  it('throws NON_FINITE for a coordinate that is not finite', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => distance({ x: bad, y: 0 }, { x: 1, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => distance({ x: 0, y: bad }, { x: 1, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => distance({ x: 0, y: 0 }, { x: bad, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => distance({ x: 0, y: 0 }, { x: 1, y: bad }))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => distance({ x: '1' as never, y: 0 }, { x: 1, y: 1 }))).toBe('NON_FINITE');
    expect(thrownCode(() => distance({ x: 0 } as never, { x: 1, y: 1 }))).toBe('NON_FINITE');
  });

  it('throws NON_FINITE when the distance overflows', () => {
    expect(thrownCode(() => distance({ x: -HUGE, y: 0 }, { x: HUGE, y: 0 }))).toBe('NON_FINITE');
    expect(thrownCode(() => distance({ x: 0, y: 0 }, { x: HUGE, y: HUGE }))).toBe('NON_FINITE');
    // large but representable: Math.hypot does not overflow in between
    expect(distance({ x: 0, y: 0 }, { x: 1e200, y: 1e200 })).toBeCloseTo(Math.SQRT2 * 1e200, -190);
  });

  it('does not modify its arguments', () => {
    const a = Object.freeze({ x: 1, y: 2 });
    const b = Object.freeze({ x: 4, y: 6 });
    expect(distance(a, b)).toBe(5);
  });
});

describe('polylineLength', () => {
  it('gives the documented examples', () => {
    expect(polylineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 3, y: 10 }])).toBe(11);
    expect(polylineLength([{ x: 5, y: 5 }])).toBe(0);
    expect(polylineLength([])).toBe(0);
  });

  it('adds the segment distances in index order', () => {
    fc.assert(
      fc.property(fc.array(point, { maxLength: 12 }), (points) => {
        let expected = 0;
        for (let i = 0; i + 1 < points.length; i++) {
          expected += distance(points[i] as Point, points[i + 1] as Point);
        }
        expect(polylineLength(points)).toBe(expected);
      }),
    );
  });

  it('checks the coordinates even when there is nothing to measure', () => {
    expect(thrownCode(() => polylineLength([{ x: NaN, y: 0 }]))).toBe('NON_FINITE');
    expect(thrownCode(() => polylineLength([{ x: 0, y: Infinity }]))).toBe('NON_FINITE');
    expect(thrownCode(() => polylineLength([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: -Infinity }]))).toBe('NON_FINITE');
  });

  it('throws NON_FINITE when a segment or the sum overflows', () => {
    expect(thrownCode(() => polylineLength([{ x: -HUGE, y: 0 }, { x: HUGE, y: 0 }]))).toBe('NON_FINITE');
    const there = { x: 1e308, y: 0 };
    const back = { x: 0, y: 0 };
    // each segment is representable, the sum is not
    expect(thrownCode(() => polylineLength([back, there, back, there]))).toBe('NON_FINITE');
  });

  it('does not modify its argument', () => {
    const points = Object.freeze([Object.freeze({ x: 0, y: 0 }), Object.freeze({ x: 3, y: 4 })]);
    expect(polylineLength(points)).toBe(5);
  });
});

describe('bearingDeg', () => {
  it('gives the documented examples', () => {
    const origin = { x: 0, y: 0 };
    expect(bearingDeg(origin, { x: 1, y: 0 })).toBe(0);
    expect(bearingDeg(origin, { x: 1, y: 1 })).toBe(45);
    expect(bearingDeg(origin, { x: 0, y: 1 })).toBe(90);
    expect(bearingDeg(origin, { x: -1, y: 0 })).toBe(180);
    expect(bearingDeg(origin, { x: 0, y: -1 })).toBe(270);
    expect(bearingDeg(origin, { x: 1, y: -1 })).toBe(315);
    expect(bearingDeg(origin, { x: 3, y: 4 })).toBe(53.13010235415598);
    expect(bearingDeg(origin, { x: 1, y: -1e-20 })).toBe(0);
    expect(thrownCode(() => bearingDeg({ x: 2, y: 2 }, { x: 2, y: 2 }))).toBe('ZERO_LENGTH');
  });

  it('gives the eight compass directions exactly, from any start and at any length', () => {
    const steps: ReadonlyArray<readonly [dx: number, dy: number, degrees: number]> = [
      [1, 0, 0],
      [1, 1, 45],
      [0, 1, 90],
      [-1, 1, 135],
      [-1, 0, 180],
      [-1, -1, 225],
      [0, -1, 270],
      [1, -1, 315],
    ];
    for (const [dx, dy, degrees] of steps) {
      for (const length of [1, 7, 1024, 0.5]) {
        expect(bearingDeg({ x: 300, y: -200 }, { x: 300 + dx * length, y: -200 + dy * length })).toBe(degrees);
      }
    }
  });

  it('carries ordinary rounding elsewhere', () => {
    expect(bearingDeg({ x: 0, y: 0 }, { x: Math.sqrt(3), y: 1 })).toBe(30.000000000000004);
  });

  it('returns +0, never -0, for due east', () => {
    expect(Object.is(bearingDeg({ x: 0, y: 0 }, { x: 1, y: -0 }), 0)).toBe(true);
    expect(Object.is(bearingDeg({ x: 0, y: 0 }, { x: 1, y: 0 }), 0)).toBe(true);
    expect(Object.is(bearingDeg({ x: 5, y: -0 }, { x: 6, y: -0 }), 0)).toBe(true);
    expect(Object.is(Math.atan2(-0, 1), -0)).toBe(true); // the reason the guard is there
  });

  it('turns a tiny negative angle into 0, not 360', () => {
    expect(bearingDeg({ x: 0, y: 0 }, { x: 1, y: -1e-20 })).toBe(0);
    expect(bearingDeg({ x: 0, y: 0 }, { x: 1e10, y: -1e-10 })).toBe(0);
    // while a small but representable one stays just under 360
    const almost = bearingDeg({ x: 0, y: 0 }, { x: 1, y: -1e-10 });
    expect(almost).toBeLessThan(360);
    expect(almost).toBeGreaterThan(359.99999);
  });

  it('is always in [0, 360)', () => {
    fc.assert(
      fc.property(point, point, (a, b) => {
        fc.pre(a.x !== b.x || a.y !== b.y);
        const degrees = bearingDeg(a, b);
        expect(degrees).toBeGreaterThanOrEqual(0);
        expect(degrees).toBeLessThan(360);
        expect(Object.is(degrees, -0)).toBe(false);
      }),
    );
  });

  it('points the opposite way when the points are swapped', () => {
    fc.assert(
      fc.property(pixelPoint, pixelPoint, (a, b) => {
        fc.pre(a.x !== b.x || a.y !== b.y);
        const there = bearingDeg(a, b);
        const back = bearingDeg(b, a);
        expect(Math.abs(Math.abs(there - back) - 180)).toBeLessThan(1e-9);
      }),
    );
  });

  it('throws ZERO_LENGTH for equal points, also when one zero is negative', () => {
    expect(thrownCode(() => bearingDeg({ x: 0, y: 0 }, { x: -0, y: -0 }))).toBe('ZERO_LENGTH');
    expect(thrownCode(() => bearingDeg({ x: 1e-300, y: 5 }, { x: 1e-300, y: 5 }))).toBe('ZERO_LENGTH');
    // different by the smallest amount is still a direction
    expect(bearingDeg({ x: 0, y: 0 }, { x: Number.MIN_VALUE, y: 0 })).toBe(0);
  });

  it('throws NON_FINITE for a coordinate that is not finite, before ZERO_LENGTH', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => bearingDeg({ x: bad, y: 0 }, { x: 1, y: 1 }))).toBe('NON_FINITE');
      expect(thrownCode(() => bearingDeg({ x: 0, y: 0 }, { x: 1, y: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => bearingDeg({ x: bad, y: 0 }, { x: bad, y: 0 }))).toBe('NON_FINITE');
    }
  });
});

describe('turnDeg', () => {
  it('gives the documented examples', () => {
    expect(turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 })).toBe(0);
    expect(turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 })).toBe(90);
    expect(turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: -5 })).toBe(-90);
    expect(turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 5 })).toBe(45);
    expect(turnDeg({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 })).toBe(180);
    expect(turnDeg({ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(180);
    expect(thrownCode(() => turnDeg({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 }))).toBe('ZERO_LENGTH');
  });

  it('gives exact turns between compass directions, whatever the first direction', () => {
    // unit steps in bearing order: east, south-east, south, ...
    const steps: ReadonlyArray<readonly [number, number]> = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1],
    ];
    steps.forEach(([dx1, dy1], first) => {
      steps.forEach(([dx2, dy2], second) => {
        const a = { x: 50, y: 50 };
        const b = { x: a.x + dx1 * 8, y: a.y + dy1 * 8 };
        const c = { x: b.x + dx2 * 8, y: b.y + dy2 * 8 };
        let expected = (second - first) * 45;
        if (expected > 180) expected -= 360;
        else if (expected <= -180) expected += 360;
        expect(turnDeg(a, b, c)).toBe(expected);
      });
    });
  });

  it('gives exactly 180 for a reversal along a compass direction, and never -180', () => {
    for (const [dx, dy] of [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const) {
      const a = { x: 20, y: 30 };
      const b = { x: 20 + dx * 16, y: 30 + dy * 16 };
      expect(turnDeg(a, b, a)).toBe(180);
    }
  });

  it('gives exactly 180 for a reversal in every other direction too (C108)', () => {
    // With the difference of two bearings these three were 180, -179.99999999999997 and
    // 179.99999999999994: the contract said "exactly 180 (never -180)" and the formula could not
    // keep it. The turn is now worked out from the two direction vectors.
    expect(turnDeg({ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 0, y: 0 })).toBe(180);
    expect(turnDeg({ x: 0, y: 0 }, { x: -3, y: 4 }, { x: 0, y: 0 })).toBe(180);
    expect(turnDeg({ x: 0, y: 0 }, { x: 1, y: 100 }, { x: 0, y: 0 })).toBe(180);
    fc.assert(
      fc.property(pixelPoint, pixelPoint, (a, b) => {
        fc.pre(a.x !== b.x || a.y !== b.y);
        expect(turnDeg(a, b, a)).toBe(180);
      }),
    );
    fc.assert(
      fc.property(point, point, (a, b) => {
        fc.pre(a.x !== b.x || a.y !== b.y);
        expect(turnDeg(a, b, a)).toBe(180);
      }),
    );
  });

  it('gives 180, not -180, for a left turn so close to a reversal that it rounds to one', () => {
    // v = (-1, -1e-17): the cross product is -1e-17, and atan2(-1e-17, -1) rounds to -pi
    expect(turnDeg({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: -1e-17 })).toBe(180);
    // a reversal whose cross product is -0 before it is made +0: u = (-1, 0), v = (1, 0)
    expect(turnDeg({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })).toBe(180);
    expect(turnDeg({ x: 0, y: 1 }, { x: 0, y: 0 }, { x: 0, y: 1 })).toBe(180);
  });

  it('is always in (-180, 180], is the documented formula bit for bit, and agrees with the two bearings', () => {
    /** The formula of the TSDoc, written out a second time. */
    const documented = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): number => {
      const pow2 = (x: number, y: number): number =>
        2 ** Math.min(1023, Math.max(-1022, Math.floor(Math.log2(Math.max(Math.abs(x), Math.abs(y))))));
      const su = pow2(b.x - a.x, b.y - a.y);
      const sv = pow2(c.x - b.x, c.y - b.y);
      const ux = (b.x - a.x) / su;
      const uy = (b.y - a.y) / su;
      const vx = (c.x - b.x) / sv;
      const vy = (c.y - b.y) / sv;
      let cross = ux * vy - uy * vx;
      if (cross === 0) cross = 0;
      let d = (Math.atan2(cross, ux * vx + uy * vy) * 180) / Math.PI;
      if (d <= -180) d = 180;
      return d === 0 ? 0 : d;
    };
    fc.assert(
      fc.property(point, point, point, (a, b, c) => {
        fc.pre((a.x !== b.x || a.y !== b.y) && (b.x !== c.x || b.y !== c.y));
        const turn = turnDeg(a, b, c);
        expect(turn).toBeGreaterThan(-180);
        expect(turn).toBeLessThanOrEqual(180);
        expect(Object.is(turn, -0)).toBe(false);
        expect(turn).toBe(documented(a, b, c));
        const difference = bearingDeg(b, c) - bearingDeg(a, b);
        const off = Math.abs(turn - difference) % 360;
        expect(Math.min(off, 360 - off)).toBeLessThan(1e-9);
      }),
    );
  });

  it('scales each leg by an exact power of two: whole-pixel points in a line give exactly 0, at any size', () => {
    // 2 ** n is an exact power of two for every exponent the scaling can use (the division is then exact)
    const bits = new DataView(new ArrayBuffer(8));
    for (let n = -1022; n <= 1023; n++) {
      bits.setFloat64(0, 2 ** n);
      expect(bits.getUint32(4)).toBe(0);
      expect(bits.getUint32(0)).toBe(((n + 1023) << 20) >>> 0);
    }
    expect(Object.is(turnDeg({ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 9, y: 12 }), 0)).toBe(true);
    expect(Object.is(turnDeg({ x: 0, y: 0 }, { x: 3e15, y: 4e15 }, { x: 9e15, y: 12e15 }), 0)).toBe(true);
    expect(Object.is(turnDeg({ x: 7, y: 7 }, { x: 7 + 1 / 1024, y: 7 + 3 / 1024 }, { x: 7 + 5 / 1024, y: 7 + 15 / 1024 }), 0)).toBe(true);
    fc.assert(
      fc.property(pixelPoint, fc.integer({ min: -400, max: 400 }), fc.integer({ min: -400, max: 400 }), fc.integer({ min: 1, max: 30 }), (a, dx, dy, n) => {
        fc.pre(dx !== 0 || dy !== 0);
        const whole = { x: Math.round(a.x), y: Math.round(a.y) };
        const b = { x: whole.x + dx, y: whole.y + dy };
        const c = { x: b.x + n * dx, y: b.y + n * dy };
        expect(Object.is(turnDeg(whole, b, c), 0)).toBe(true);
      }),
    );
  });

  it('copes with the longest and the shortest legs there are', () => {
    const max = Number.MAX_VALUE;
    const tiny = Number.MIN_VALUE; // 5e-324
    expect(turnDeg({ x: 0, y: 0 }, { x: max, y: 0 }, { x: max, y: max })).toBe(90);
    expect(turnDeg({ x: 0, y: 0 }, { x: max, y: 0 }, { x: 0, y: 0 })).toBe(180);
    // heading down-right (bearing 45), then straight up the screen (270): 225, that is 135 to the left
    expect(turnDeg({ x: 0, y: 0 }, { x: max, y: max }, { x: max, y: 0 })).toBe(-135);
    expect(turnDeg({ x: 0, y: 0 }, { x: tiny, y: 0 }, { x: tiny, y: -tiny })).toBe(-90);
    expect(turnDeg({ x: 0, y: 0 }, { x: tiny, y: tiny }, { x: 0, y: 0 })).toBe(180);
    expect(turnDeg({ x: 0, y: 0 }, { x: tiny, y: 0 }, { x: max, y: 0 })).toBe(0);
    expect(turnDeg({ x: 0, y: 0 }, { x: max, y: 0 }, { x: max, y: tiny })).toBe(90);
  });

  it('throws NON_FINITE when a leg overflows, as bearingDeg and distance do', () => {
    const a = { x: -1e308, y: -1e308 };
    const b = { x: 1e308, y: 1.7e308 };
    expect(thrownCode(() => distance(a, b))).toBe('NON_FINITE');
    expect(thrownCode(() => bearingDeg(a, b))).toBe('NON_FINITE');
    expect(thrownCode(() => turnDeg(a, b, { x: 1e308, y: -1.7e308 }))).toBe('NON_FINITE');
    // only the second leg overflows
    expect(thrownCode(() => turnDeg({ x: 1e308, y: 0 }, { x: 1.2e308, y: 0 }, { x: -1.2e308, y: 0 }))).toBe('NON_FINITE');
    // only the first
    expect(thrownCode(() => turnDeg({ x: -1.2e308, y: 0 }, { x: 1.2e308, y: 0 }, { x: 1.2e308, y: 5 }))).toBe('NON_FINITE');
    // x fine, y overflows
    expect(thrownCode(() => bearingDeg({ x: 0, y: -1.2e308 }, { x: 1, y: 1.2e308 }))).toBe('NON_FINITE');
    expect(thrownCode(() => bearingDeg({ x: -1.2e308, y: 0 }, { x: 1.2e308, y: 1 }))).toBe('NON_FINITE');
  });

  it('is positive for a turn to the right on screen (y down)', () => {
    // heading south (down the screen), then west: a right turn for the traveller
    expect(turnDeg({ x: 0, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 10 })).toBe(90);
    // heading north, then west: a left turn
    expect(turnDeg({ x: 0, y: 0 }, { x: 0, y: -10 }, { x: -10, y: -10 })).toBe(-90);
  });

  it('throws ZERO_LENGTH when either direction is missing', () => {
    expect(thrownCode(() => turnDeg({ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 2 }))).toBe('ZERO_LENGTH');
    expect(thrownCode(() => turnDeg({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 1 }))).toBe('ZERO_LENGTH');
    expect(thrownCode(() => turnDeg({ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 1 }))).toBe('ZERO_LENGTH');
  });

  it('throws NON_FINITE for any bad coordinate, before ZERO_LENGTH', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => turnDeg({ x: bad, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }))).toBe('NON_FINITE');
      expect(thrownCode(() => turnDeg({ x: 0, y: 0 }, { x: 1, y: bad }, { x: 2, y: 0 }))).toBe('NON_FINITE');
      expect(thrownCode(() => turnDeg({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: bad, y: 0 }))).toBe('NON_FINITE');
      // a equals b, and c is bad: the bad coordinate is reported
      expect(thrownCode(() => turnDeg({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: bad }))).toBe('NON_FINITE');
    }
  });
});

describe('closestPointOnSegment', () => {
  it('gives the documented examples', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };
    expect(closestPointOnSegment({ x: 5, y: 3 }, a, b)).toStrictEqual({ point: { x: 5, y: 0 }, t: 0.5, distance: 3 });
    expect(closestPointOnSegment({ x: -4, y: 3 }, a, b)).toStrictEqual({ point: { x: 0, y: 0 }, t: 0, distance: 5 });
    expect(closestPointOnSegment({ x: 13, y: 4 }, a, b)).toStrictEqual({ point: { x: 10, y: 0 }, t: 1, distance: 5 });
    expect(closestPointOnSegment({ x: 0, y: 5 }, a, { x: 10, y: 10 })).toStrictEqual({
      point: { x: 2.5, y: 2.5 },
      t: 0.25,
      distance: 3.5355339059327378,
    });
    expect(closestPointOnSegment({ x: 3, y: 4 }, { x: 7, y: 7 }, { x: 7, y: 7 })).toStrictEqual({
      point: { x: 7, y: 7 },
      t: 0,
      distance: 5,
    });
  });

  it('returns exactly a or b when clamped, as a new object', () => {
    const a = { x: 0.1, y: 0.7 };
    const b = { x: 9.3, y: 2.9 };
    const before = closestPointOnSegment({ x: -50, y: -3 }, a, b);
    expect(before.t).toBe(0);
    expect(before.point).toStrictEqual(a);
    expect(before.point).not.toBe(a);
    const beyond = closestPointOnSegment({ x: 50, y: 30 }, a, b);
    expect(beyond.t).toBe(1);
    expect(beyond.point).toStrictEqual(b);
    expect(beyond.point).not.toBe(b);
    // exactly at the ends
    expect(closestPointOnSegment(a, a, b)).toStrictEqual({ point: a, t: 0, distance: 0 });
    expect(closestPointOnSegment(b, a, b)).toStrictEqual({ point: b, t: 1, distance: 0 });
  });

  it('treats a segment whose squared length is 0 as degenerate, also by underflow', () => {
    const a = { x: 7, y: 7 };
    const degenerate = closestPointOnSegment({ x: 3, y: 4 }, a, { x: 7, y: 7 });
    expect(degenerate.point).not.toBe(a);
    const tiny = closestPointOnSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 1e-200, y: 1e-200 });
    expect(tiny).toStrictEqual({ point: { x: 0, y: 0 }, t: 0, distance: 5 });
  });

  it('throws NON_FINITE for a bad coordinate or an overflowing intermediate value', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 10, y: 0 };
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => closestPointOnSegment({ x: bad, y: 0 }, a, b))).toBe('NON_FINITE');
      expect(thrownCode(() => closestPointOnSegment({ x: 1, y: 1 }, { x: 0, y: bad }, b))).toBe('NON_FINITE');
      expect(thrownCode(() => closestPointOnSegment({ x: 1, y: 1 }, a, { x: bad, y: 0 }))).toBe('NON_FINITE');
    }
    // the squared length overflows
    expect(thrownCode(() => closestPointOnSegment({ x: 0, y: 0 }, { x: -1e200, y: 0 }, { x: 1e200, y: 0 }))).toBe('NON_FINITE');
    // the projection overflows although the segment itself is fine: must not pass for "beyond the end"
    expect(thrownCode(() => closestPointOnSegment({ x: 1e308, y: 0 }, { x: 0, y: 0 }, { x: 1e10, y: 0 }))).toBe('NON_FINITE');
    expect(thrownCode(() => closestPointOnSegment({ x: -1e308, y: 0 }, { x: 0, y: 0 }, { x: 1e10, y: 0 }))).toBe('NON_FINITE');
  });

  it('finds a point of the segment that is no farther than either end', () => {
    fc.assert(
      fc.property(point, point, point, (p, a, b) => {
        const result = closestPointOnSegment(p, a, b);
        expect(result.t).toBeGreaterThanOrEqual(0);
        expect(result.t).toBeLessThanOrEqual(1);
        expect(result.distance).toBe(distance(p, result.point));
        const slack = 1e-6;
        expect(result.distance).toBeLessThanOrEqual(distance(p, a) + slack);
        expect(result.distance).toBeLessThanOrEqual(distance(p, b) + slack);
        // inside the box of the segment
        expect(result.point.x).toBeGreaterThanOrEqual(Math.min(a.x, b.x) - slack);
        expect(result.point.x).toBeLessThanOrEqual(Math.max(a.x, b.x) + slack);
        expect(result.point.y).toBeGreaterThanOrEqual(Math.min(a.y, b.y) - slack);
        expect(result.point.y).toBeLessThanOrEqual(Math.max(a.y, b.y) + slack);
        expect(containsNegativeZero(result)).toBe(false);
      }),
      { numRuns: 2000 },
    );
  });

  it('is perpendicular to the segment when the nearest point is inside it', () => {
    fc.assert(
      fc.property(pixelPoint, pixelPoint, pixelPoint, (p, a, b) => {
        const result = closestPointOnSegment(p, a, b);
        fc.pre(result.t > 0 && result.t < 1);
        const dot = (p.x - result.point.x) * (b.x - a.x) + (p.y - result.point.y) * (b.y - a.y);
        const scale = distance(a, b) * (distance(p, a) + 1);
        expect(Math.abs(dot)).toBeLessThanOrEqual(1e-9 * scale);
      }),
    );
  });

  it('never returns -0 and does not modify its arguments', () => {
    const a = Object.freeze({ x: -0, y: -0 });
    const b = Object.freeze({ x: 10, y: -0 });
    const p = Object.freeze({ x: -0, y: -0 });
    expect(containsNegativeZero(closestPointOnSegment(p, a, b))).toBe(false);
    expect(containsNegativeZero(closestPointOnSegment({ x: -5, y: 0 }, a, b))).toBe(false);
    expect(containsNegativeZero(closestPointOnSegment({ x: 50, y: 0 }, b, a))).toBe(false);
    expect(containsNegativeZero(closestPointOnSegment(p, a, a))).toBe(false);
  });
});

describe('boundsOf', () => {
  it('gives the documented examples', () => {
    expect(boundsOf([{ x: 3, y: -2 }, { x: -1, y: 7 }, { x: 4, y: 0 }])).toStrictEqual({ minX: -1, minY: -2, maxX: 4, maxY: 7 });
    expect(boundsOf([{ x: 5, y: 6 }])).toStrictEqual({ minX: 5, minY: 6, maxX: 5, maxY: 6 });
    expect(thrownCode(() => boundsOf([]))).toBe('EMPTY_INPUT');
  });

  it('contains every point and touches one on each side', () => {
    fc.assert(
      fc.property(fc.array(point, { minLength: 1, maxLength: 20 }), (points) => {
        const bounds = boundsOf(points);
        expect(bounds.minX).toBe(Math.min(...points.map((p) => p.x)) + 0); // + 0 turns a -0 into +0
        expect(bounds.maxX).toBe(Math.max(...points.map((p) => p.x)) + 0);
        expect(bounds.minY).toBe(Math.min(...points.map((p) => p.y)) + 0);
        expect(bounds.maxY).toBe(Math.max(...points.map((p) => p.y)) + 0);
        expect(containsNegativeZero(bounds)).toBe(false);
      }),
    );
  });

  it('throws NON_FINITE for a bad coordinate anywhere in the list', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => boundsOf([{ x: bad, y: 0 }]))).toBe('NON_FINITE');
      expect(thrownCode(() => boundsOf([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: bad }]))).toBe('NON_FINITE');
    }
  });

  it('never returns -0 and does not modify its argument', () => {
    const points = Object.freeze([Object.freeze({ x: -0, y: -0 })]);
    expect(containsNegativeZero(boundsOf(points))).toBe(false);
    expect(boundsOf(points)).toStrictEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  });
});

describe('rotatePoint90 and unrotatePoint90', () => {
  const size: Size = { width: 400, height: 300 };

  it('gives the documented examples', () => {
    expect(rotatePoint90({ x: 10, y: 20 }, 0, size)).toStrictEqual({ x: 10, y: 20 });
    expect(rotatePoint90({ x: 10, y: 20 }, 90, size)).toStrictEqual({ x: 280, y: 10 });
    expect(rotatePoint90({ x: 10, y: 20 }, 180, size)).toStrictEqual({ x: 390, y: 280 });
    expect(rotatePoint90({ x: 10, y: 20 }, 270, size)).toStrictEqual({ x: 20, y: 390 });
    expect(rotatePoint90({ x: 0, y: 0 }, 90, size)).toStrictEqual({ x: 300, y: 0 });
    expect(thrownCode(() => rotatePoint90({ x: 0, y: 0 }, 45 as never, size))).toBe('INVALID_ROTATION');

    expect(unrotatePoint90({ x: 280, y: 10 }, 90, size)).toStrictEqual({ x: 10, y: 20 });
    expect(unrotatePoint90({ x: 390, y: 280 }, 180, size)).toStrictEqual({ x: 10, y: 20 });
    expect(unrotatePoint90({ x: 20, y: 390 }, 270, size)).toStrictEqual({ x: 10, y: 20 });
    expect(unrotatePoint90({ x: 10, y: 20 }, 90, size)).toStrictEqual({ x: 20, y: 290 });
  });

  it('sends the corners of the sheet to the corners of the turned sheet, clockwise', () => {
    const topLeft = { x: 0, y: 0 };
    const topRight = { x: 400, y: 0 };
    const bottomRight = { x: 400, y: 300 };
    const bottomLeft = { x: 0, y: 300 };
    // turned by 90 the sheet is 300 wide and 400 high: each corner moves one place clockwise
    expect(rotatePoint90(topLeft, 90, size)).toStrictEqual({ x: 300, y: 0 }); // now top-right
    expect(rotatePoint90(topRight, 90, size)).toStrictEqual({ x: 300, y: 400 }); // now bottom-right
    expect(rotatePoint90(bottomRight, 90, size)).toStrictEqual({ x: 0, y: 400 }); // now bottom-left
    expect(rotatePoint90(bottomLeft, 90, size)).toStrictEqual({ x: 0, y: 0 }); // now top-left
    // turned by 270 (one place counter-clockwise)
    expect(rotatePoint90(topLeft, 270, size)).toStrictEqual({ x: 0, y: 400 }); // now bottom-left
    expect(rotatePoint90(topRight, 270, size)).toStrictEqual({ x: 0, y: 0 }); // now top-left
    // turned by 180 (opposite corner)
    expect(rotatePoint90(topLeft, 180, size)).toStrictEqual({ x: 400, y: 300 });
    expect(rotatePoint90(bottomLeft, 180, size)).toStrictEqual({ x: 400, y: 0 });
  });

  it('round-trips exactly for integer and quarter-pixel values', () => {
    const quarter = fc.integer({ min: -400000, max: 400000 }).map((n) => n / 4);
    fc.assert(
      fc.property(
        fc.tuple(quarter, quarter).map(([x, y]): Point => ({ x, y })),
        fc.constantFrom(...ROTATIONS),
        fc.tuple(fc.integer({ min: 0, max: 100000 }), fc.integer({ min: 0, max: 100000 })).map(([width, height]): Size => ({ width, height })),
        (p, rotation, sheet) => {
          const turned = rotatePoint90(p, rotation, sheet);
          expect(unrotatePoint90(turned, rotation, sheet)).toStrictEqual(p);
          const back = unrotatePoint90(p, rotation, sheet);
          expect(rotatePoint90(back, rotation, sheet)).toStrictEqual(p);
          expect(containsNegativeZero(turned)).toBe(false);
          expect(containsNegativeZero(back)).toBe(false);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('round-trips to rounding for arbitrary values', () => {
    fc.assert(
      fc.property(point, fc.constantFrom(...ROTATIONS), (p, rotation) => {
        const sheet = { width: 1234.56, height: 789.01 };
        const back = unrotatePoint90(rotatePoint90(p, rotation, sheet), rotation, sheet);
        expect(Math.abs(back.x - p.x)).toBeLessThanOrEqual(1e-9);
        expect(Math.abs(back.y - p.y)).toBeLessThanOrEqual(1e-9);
      }),
    );
  });

  it('composes: a quarter turn of the quarter-turned sheet is a half turn', () => {
    fc.assert(
      fc.property(pixelPoint, (p) => {
        const turnedSize = { width: size.height, height: size.width }; // the sheet after 90 or 270
        const once = rotatePoint90(p, 90, size);
        expect(rotatePoint90(once, 90, turnedSize)).toStrictEqual(rotatePoint90(p, 180, size));
        expect(rotatePoint90(once, 180, turnedSize)).toStrictEqual(rotatePoint90(p, 270, size));
        expect(rotatePoint90(once, 270, turnedSize)).toStrictEqual(rotatePoint90(p, 0, size));
        expect(rotatePoint90(rotatePoint90(p, 180, size), 180, size)).toStrictEqual(p);
      }),
    );
  });

  it('keeps points inside the sheet inside the turned sheet', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 300 }), fc.constantFrom(...ROTATIONS), (x, y, rotation) => {
        const turned = rotatePoint90({ x, y }, rotation, size);
        const sideways = rotation === 90 || rotation === 270;
        expect(turned.x).toBeGreaterThanOrEqual(0);
        expect(turned.y).toBeGreaterThanOrEqual(0);
        expect(turned.x).toBeLessThanOrEqual(sideways ? 300 : 400);
        expect(turned.y).toBeLessThanOrEqual(sideways ? 400 : 300);
      }),
    );
  });

  it('throws INVALID_ROTATION for anything but the four rotations', () => {
    for (const rotation of [45, -90, 360, 1, 90.5, NaN, Infinity, '90', null, undefined]) {
      expect(thrownCode(() => rotatePoint90({ x: 1, y: 2 }, rotation as never, size)), String(rotation)).toBe('INVALID_ROTATION');
      expect(thrownCode(() => unrotatePoint90({ x: 1, y: 2 }, rotation as never, size)), String(rotation)).toBe('INVALID_ROTATION');
    }
  });

  it('throws INVALID_SIZE for a negative size and allows zero', () => {
    for (const bad of [{ width: -1, height: 300 }, { width: 400, height: -0.5 }]) {
      for (const rotation of ROTATIONS) {
        expect(thrownCode(() => rotatePoint90({ x: 1, y: 2 }, rotation, bad))).toBe('INVALID_SIZE');
        expect(thrownCode(() => unrotatePoint90({ x: 1, y: 2 }, rotation, bad))).toBe('INVALID_SIZE');
      }
    }
    expect(rotatePoint90({ x: 0, y: 0 }, 180, { width: 0, height: 0 })).toStrictEqual({ x: 0, y: 0 });
    expect(unrotatePoint90({ x: 3, y: 4 }, 90, { width: 0, height: 0 })).toStrictEqual({ x: 4, y: -3 });
  });

  it('throws NON_FINITE first, for a bad coordinate or size', () => {
    for (const bad of NON_FINITE_VALUES) {
      for (const fn of [rotatePoint90, unrotatePoint90]) {
        expect(thrownCode(() => fn({ x: bad, y: 0 }, 90, size))).toBe('NON_FINITE');
        expect(thrownCode(() => fn({ x: 0, y: bad }, 90, size))).toBe('NON_FINITE');
        expect(thrownCode(() => fn({ x: 0, y: 0 }, 90, { width: bad, height: 300 }))).toBe('NON_FINITE');
        expect(thrownCode(() => fn({ x: 0, y: 0 }, 90, { width: 400, height: bad }))).toBe('NON_FINITE');
        // before the rotation and the size are looked at
        expect(thrownCode(() => fn({ x: bad, y: 0 }, 45 as never, size))).toBe('NON_FINITE');
        expect(thrownCode(() => fn({ x: bad, y: 0 }, 90, { width: -1, height: 300 }))).toBe('NON_FINITE');
      }
    }
  });

  it('throws NON_FINITE when the result overflows', () => {
    const wide = { width: HUGE, height: HUGE };
    expect(thrownCode(() => rotatePoint90({ x: -HUGE, y: 0 }, 180, wide))).toBe('NON_FINITE');
    expect(thrownCode(() => rotatePoint90({ x: 0, y: -HUGE }, 90, wide))).toBe('NON_FINITE');
    expect(thrownCode(() => unrotatePoint90({ x: -HUGE, y: 0 }, 90, wide))).toBe('NON_FINITE');
    expect(thrownCode(() => unrotatePoint90({ x: 0, y: -HUGE }, 270, wide))).toBe('NON_FINITE');
  });

  it('accepts points and sizes that are objects without a prototype', () => {
    const p: Point = Object.assign(Object.create(null) as object, { x: 10, y: 20 });
    const bare: Size = Object.assign(Object.create(null) as object, { width: 400, height: 300 });
    expect(rotatePoint90(p, 90, bare)).toStrictEqual({ x: 280, y: 10 });
    expect(distance(p, p)).toBe(0);
    expect(boundsOf([p])).toStrictEqual({ minX: 10, minY: 20, maxX: 10, maxY: 20 });
  });

  it('never returns -0 and returns a new object', () => {
    const p = Object.freeze({ x: -0, y: -0 });
    for (const rotation of ROTATIONS) {
      const turned = rotatePoint90(p, rotation, { width: 0, height: 0 });
      expect(containsNegativeZero(turned)).toBe(false);
      expect(turned).not.toBe(p);
      const back = unrotatePoint90(p, rotation, { width: 0, height: 0 });
      expect(containsNegativeZero(back)).toBe(false);
      expect(back).not.toBe(p);
    }
  });
});
