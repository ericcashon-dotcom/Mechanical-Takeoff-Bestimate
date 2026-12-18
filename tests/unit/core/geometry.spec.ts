// Black-box tests of src/core/geometry.ts, written from the contract only
// (docs/core-notes.md "geometry.ts" and the TSDoc of each function).
//
// Screen convention throughout: x to the right, y DOWN. "Clockwise" means
// clockwise as seen on screen. So east is 0 degrees, south (down the screen)
// is 90, west is 180, north (up the screen) is 270, and a right turn is
// positive. Every expected value is worked out by hand in the comments.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  bearingDeg,
  boundsOf,
  closestPointOnSegment,
  distance,
  polylineLength,
  rotatePoint90,
  turnDeg,
  unrotatePoint90,
} from '../../../src/core/index';
import type { Point, Rotation, Size } from '../../../src/core/index';
import { deepFreeze, expectClose, expectCoreError, expectNoNegativeZero, expectPointClose } from './helpers';

const RUNS = { seed: 20261217, numRuns: 500 };
const ROTS: readonly Rotation[] = [0, 90, 180, 270];
const pt = (x: number, y: number): Point => ({ x, y });

// The eight compass directions on a y-down screen, clockwise from east, with their bearings.
const COMPASS: readonly { readonly name: string; readonly dx: number; readonly dy: number; readonly deg: number }[] = [
  { name: 'east (right)', dx: 1, dy: 0, deg: 0 },
  { name: 'south-east (down-right)', dx: 1, dy: 1, deg: 45 },
  { name: 'south (down the screen)', dx: 0, dy: 1, deg: 90 },
  { name: 'south-west (down-left)', dx: -1, dy: 1, deg: 135 },
  { name: 'west (left)', dx: -1, dy: 0, deg: 180 },
  { name: 'north-west (up-left)', dx: -1, dy: -1, deg: 225 },
  { name: 'north (up the screen)', dx: 0, dy: -1, deg: 270 },
  { name: 'north-east (up-right)', dx: 1, dy: -1, deg: 315 },
];

// ---------------------------------------------------------------------------
// distance
// ---------------------------------------------------------------------------

describe('distance', () => {
  it('measures the documented examples', () => {
    expect(distance(pt(0, 0), pt(3, 4))).toBe(5);
    expect(distance(pt(100, 100), pt(400, 500))).toBe(500); // 300-400-500 triangle
    expect(distance(pt(2.5, 7), pt(10.25, 7))).toBe(7.75);
    expect(distance(pt(1, 1), pt(1, 1))).toBe(0);
  });

  it('is exactly |dx| or |dy| for a horizontal or vertical pair', () => {
    expect(distance(pt(-3, 2), pt(9, 2))).toBe(12);
    expect(distance(pt(9, 2), pt(-3, 2))).toBe(12);
    expect(distance(pt(4, -1.5), pt(4, 6.25))).toBe(7.75);
    expect(distance(pt(0.1, 5), pt(0.7, 5))).toBe(Math.abs(0.7 - 0.1));
    expect(distance(pt(14400, 0), pt(0, 0))).toBe(14400);
  });

  it('is symmetric and works in every quadrant', () => {
    // 5-12-13 and 8-15-17 triangles, with negative coordinates.
    expect(distance(pt(-2, -3), pt(3, 9))).toBe(13);
    expect(distance(pt(3, 9), pt(-2, -3))).toBe(13);
    expect(distance(pt(10, -5), pt(-5, 3))).toBe(17);
    expect(distance(pt(-5, 3), pt(10, -5))).toBe(17);
  });

  it('is +0 for equal points, also when a coordinate is a negative zero', () => {
    expect(Object.is(distance(pt(7, 7), pt(7, 7)), 0)).toBe(true);
    expect(Object.is(distance(pt(-0, -0), pt(0, 0)), 0)).toBe(true);
    expect(Object.is(distance(pt(0, 0), pt(-0, -0)), 0)).toBe(true);
  });

  it('does not overflow or underflow where the true distance is representable', () => {
    // sqrt(dx*dx + dy*dy) would overflow to Infinity or underflow to 0 here; Math.hypot does neither.
    expectClose(distance(pt(0, 0), pt(3e200, 4e200)), 5e200);
    expectClose(distance(pt(0, 0), pt(3e-200, 4e-200)), 5e-200);
  });

  it('throws NON_FINITE for a coordinate that is not finite', () => {
    expectCoreError(() => distance(pt(NaN, 0), pt(1, 1)), 'NON_FINITE');
    expectCoreError(() => distance(pt(0, Infinity), pt(1, 1)), 'NON_FINITE');
    expectCoreError(() => distance(pt(0, 0), pt(-Infinity, 1)), 'NON_FINITE');
    expectCoreError(() => distance(pt(0, 0), pt(1, NaN)), 'NON_FINITE');
    // not a number at all
    expectCoreError(() => distance(pt('3' as never, 0), pt(1, 1)), 'NON_FINITE');
  });

  it('throws NON_FINITE when the distance overflows', () => {
    // 1.5e308 * sqrt(2) is about 2.12e308, above the largest double (about 1.8e308).
    expectCoreError(() => distance(pt(0, 0), pt(1.5e308, 1.5e308)), 'NON_FINITE');
    // the difference itself overflows
    expectCoreError(() => distance(pt(-1e308, 0), pt(1e308, 0)), 'NON_FINITE');
  });

  it('does not modify its arguments', () => {
    const a = deepFreeze({ x: 1, y: 2 });
    const b = deepFreeze({ x: 4, y: 6 });
    expect(distance(a, b)).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// polylineLength
// ---------------------------------------------------------------------------

describe('polylineLength', () => {
  it('adds the segment lengths', () => {
    expect(polylineLength([pt(0, 0), pt(3, 4), pt(3, 10)])).toBe(11); // 5 + 6
    expect(polylineLength([pt(0, 0), pt(300, 400), pt(300, 1000)])).toBe(1100); // 500 + 600
    expect(polylineLength([pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10), pt(0, 0)])).toBe(40); // a closed square
    expect(polylineLength([pt(0, 0), pt(10, 0), pt(0, 0)])).toBe(20); // out and back counts twice
  });

  it('is 0 for fewer than two points', () => {
    expect(Object.is(polylineLength([]), 0)).toBe(true);
    expect(Object.is(polylineLength([pt(5, 5)]), 0)).toBe(true);
  });

  it('is 0 for coincident points', () => {
    expect(Object.is(polylineLength([pt(5, 5), pt(5, 5), pt(5, 5)]), 0)).toBe(true);
  });

  it('adds in index order, starting from the first segment', () => {
    // Segment lengths 1e16, 1, 1 (each exact: horizontal or vertical pairs).
    // In order: (1e16 + 1) + 1. 1e16 + 1 is not a double and rounds back to 1e16, twice: 1e16.
    // The other way round: (1 + 1) + 1e16 = 10000000000000002, which is a double.
    const forward = [pt(0, 0), pt(1e16, 0), pt(1e16, 1), pt(1e16, 2)];
    expect(1e16 + 1 + 1).toBe(1e16);
    expect(1 + 1 + 1e16).toBe(10000000000000002);
    expect(polylineLength(forward)).toBe(1e16);
    expect(polylineLength([...forward].reverse())).toBe(10000000000000002);
  });

  it('checks the coordinates even when there is nothing to add', () => {
    expectCoreError(() => polylineLength([pt(NaN, 0)]), 'NON_FINITE');
    expectCoreError(() => polylineLength([pt(0, Infinity)]), 'NON_FINITE');
  });

  it('throws NON_FINITE for a coordinate that is not finite, wherever it is', () => {
    expectCoreError(() => polylineLength([pt(0, 0), pt(1, 1), pt(NaN, 2)]), 'NON_FINITE');
    expectCoreError(() => polylineLength([pt(-Infinity, 0), pt(1, 1)]), 'NON_FINITE');
  });

  it('throws NON_FINITE when the sum overflows', () => {
    // two segments of 1.5e308 each
    expectCoreError(() => polylineLength([pt(0, 0), pt(1.5e308, 0), pt(0, 0)]), 'NON_FINITE');
  });

  it('does not modify its argument', () => {
    const points = deepFreeze([pt(0, 0), pt(3, 4), pt(3, 10)]);
    expect(polylineLength(points)).toBe(11);
  });
});

// ---------------------------------------------------------------------------
// bearingDeg
// ---------------------------------------------------------------------------

describe('bearingDeg', () => {
  describe('the eight compass directions are exact, clockwise on screen from east', () => {
    for (const c of COMPASS) {
      it(`${c.name} is ${c.deg}`, () => {
        // from the origin, one step
        expect(bearingDeg(pt(0, 0), pt(c.dx, c.dy))).toBe(c.deg);
        // from another start, a longer step: direction is what matters, not position or length
        expect(bearingDeg(pt(100, 200), pt(100 + 37 * c.dx, 200 + 37 * c.dy))).toBe(c.deg);
        expect(bearingDeg(pt(-8.5, 4.25), pt(-8.5 + 2.5 * c.dx, 4.25 + 2.5 * c.dy))).toBe(c.deg);
      });
    }
  });

  it('reads a drawing the way it looks on screen', () => {
    // A pipe drawn from the left edge to the right edge of the screen runs east.
    expect(bearingDeg(pt(10, 300), pt(900, 300))).toBe(0);
    // Drawn from the top of the screen downwards (y grows): south, 90.
    expect(bearingDeg(pt(300, 10), pt(300, 900))).toBe(90);
    // Drawn from the bottom of the screen upwards (y shrinks): north, 270.
    expect(bearingDeg(pt(300, 900), pt(300, 10))).toBe(270);
    // Reversing the direction of travel changes the bearing by 180.
    expect(bearingDeg(pt(900, 300), pt(10, 300))).toBe(180);
  });

  it('gives other directions to ordinary rounding', () => {
    // atan2(4, 3) in degrees
    expectClose(bearingDeg(pt(0, 0), pt(3, 4)), 53.13010235415598);
    // the complementary direction: atan2(3, 4)
    expectClose(bearingDeg(pt(0, 0), pt(4, 3)), 36.86989764584402);
    expectClose(bearingDeg(pt(0, 0), pt(Math.sqrt(3), 1)), 30);
    expectClose(bearingDeg(pt(0, 0), pt(1, Math.sqrt(3))), 60);
    // up-left at 60 degrees above the horizontal: 180 + 60 = 240
    expectClose(bearingDeg(pt(0, 0), pt(-1, -Math.sqrt(3))), 240);
    // slightly above due east: just under 360, not negative
    expectClose(bearingDeg(pt(0, 0), pt(1, -1e-13)), 360 - 1e-13 * (180 / Math.PI));
  });

  it('is always in [0, 360): a tiny negative angle becomes 0, not 360', () => {
    // atan2(-1e-20, 1) is -1e-20 rad; adding 360 degrees rounds to exactly 360, which is replaced by 0.
    expect(-1e-20 * (180 / Math.PI) + 360).toBe(360);
    const b = bearingDeg(pt(0, 0), pt(1, -1e-20));
    expect(Object.is(b, 0)).toBe(true);
  });

  it('returns +0 for due east, never -0', () => {
    // b.y - a.y is -0 here, and Math.atan2(-0, 1) is -0.
    expect(Object.is(-0 - 0, -0)).toBe(true);
    expect(Object.is(bearingDeg(pt(0, 0), pt(1, -0)), 0)).toBe(true);
    expect(Object.is(bearingDeg(pt(0, 5), pt(1, 5)), 0)).toBe(true);
    expect(Object.is(bearingDeg(pt(-3, -0), pt(8, -0)), 0)).toBe(true);
  });

  it('has a direction for the smallest possible step', () => {
    expect(bearingDeg(pt(0, 0), pt(5e-324, 0))).toBe(0);
    expect(bearingDeg(pt(0, 0), pt(0, 5e-324))).toBe(90);
  });

  it('throws ZERO_LENGTH when the two points are equal', () => {
    expectCoreError(() => bearingDeg(pt(2, 2), pt(2, 2)), 'ZERO_LENGTH');
    expectCoreError(() => bearingDeg(pt(0, 0), pt(0, 0)), 'ZERO_LENGTH');
    expectCoreError(() => bearingDeg(pt(-7.5, 1e9), pt(-7.5, 1e9)), 'ZERO_LENGTH');
    // 0 === -0: still the same point
    expectCoreError(() => bearingDeg(pt(0, 0), pt(-0, -0)), 'ZERO_LENGTH');
  });

  it('throws NON_FINITE for a coordinate that is not finite, before anything else', () => {
    expectCoreError(() => bearingDeg(pt(NaN, 0), pt(1, 1)), 'NON_FINITE');
    expectCoreError(() => bearingDeg(pt(0, 0), pt(1, Infinity)), 'NON_FINITE');
    expectCoreError(() => bearingDeg(pt(0, -Infinity), pt(1, 1)), 'NON_FINITE');
    // equal points, but not finite: finite is checked first
    expectCoreError(() => bearingDeg(pt(Infinity, 0), pt(Infinity, 0)), 'NON_FINITE');
  });

  it('stays in [0, 360) and never returns -0 (property)', () => {
    const coord = fc.double({ min: -1e6, max: 1e6, noNaN: true });
    fc.assert(
      fc.property(coord, coord, coord, coord, (ax, ay, bx, by) => {
        fc.pre(ax !== bx || ay !== by);
        const deg = bearingDeg(pt(ax, ay), pt(bx, by));
        expect(deg).toBeGreaterThanOrEqual(0);
        expect(deg).toBeLessThan(360);
        expect(Object.is(deg, -0)).toBe(false);
        // The bearing agrees with which half of the screen the step goes into.
        const dy = by - ay;
        if (dy > 0) expect(deg).toBeLessThanOrEqual(180); // downwards: 0..180
        if (dy < 0) expect(deg === 0 || deg >= 180).toBe(true); // upwards: 180..360 (or the 360 -> 0 wrap)
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// turnDeg
// ---------------------------------------------------------------------------

describe('turnDeg', () => {
  it('matches the documented examples (travelling east first)', () => {
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(20, 0))).toBe(0); // straight on
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(10, 5))).toBe(90); // down the screen = right turn
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(10, -5))).toBe(-90); // up the screen = left turn
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(15, 5))).toBe(45);
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(0, 0))).toBe(180); // back the way it came
    expect(turnDeg(pt(10, 0), pt(0, 0), pt(10, 0))).toBe(180); // west then east: 180, not -180
  });

  it('calls a right turn positive from every heading (worked by hand on a y-down screen)', () => {
    // Heading south (down the screen): the right hand points to screen-left, i.e. west.
    // Bearings 90 then 180: +90.
    expect(turnDeg(pt(0, 0), pt(0, 10), pt(-5, 10))).toBe(90);
    // Heading south, then east (screen-right): bearings 90 then 0: -90, a left turn.
    expect(turnDeg(pt(0, 0), pt(0, 10), pt(5, 10))).toBe(-90);
    // Heading north (up the screen): the right hand points to screen-right, i.e. east.
    // Bearings 270 then 0: -270, brought into range: +90.
    expect(turnDeg(pt(0, 0), pt(0, -10), pt(5, -10))).toBe(90);
    // Heading north, then west: bearings 270 then 180: -90.
    expect(turnDeg(pt(0, 0), pt(0, -10), pt(-5, -10))).toBe(-90);
    // Heading west: the right hand points up the screen (north). Bearings 180 then 270: +90.
    expect(turnDeg(pt(10, 0), pt(0, 0), pt(0, -5))).toBe(90);
    // Heading west, then south: bearings 180 then 90: -90.
    expect(turnDeg(pt(10, 0), pt(0, 0), pt(0, 5))).toBe(-90);
    // Heading east, then north: bearings 0 then 270: 270, brought into range: -90.
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(10, -5))).toBe(-90);
  });

  it('wraps through 360 correctly', () => {
    // Heading up-right (315), then down-right (45): 45 - 315 = -270 -> +90 (clockwise on screen: right).
    expect(turnDeg(pt(0, 0), pt(10, -10), pt(20, 0))).toBe(90);
    // Heading down-right (45), then up-right (315): 270 -> -90.
    expect(turnDeg(pt(0, 0), pt(10, 10), pt(20, 0))).toBe(-90);
    // Sharp turns: east, then back and down (135) is a 135 right; back and up (225) is a 135 left.
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(5, 5))).toBe(135);
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(5, -5))).toBe(-135);
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(15, -5))).toBe(-45);
  });

  describe('every pair of compass headings gives an exact turn in (-180, 180]', () => {
    for (let i = 0; i < COMPASS.length; i += 1) {
      const from = COMPASS[i];
      if (from === undefined) continue;
      it(`starting ${from.name}`, () => {
        for (let j = 0; j < COMPASS.length; j += 1) {
          const to = COMPASS[j];
          if (to === undefined) continue;
          // j - i eighths of a turn clockwise, brought into (-180, 180] by hand:
          let expected = (j - i) * 45;
          if (expected > 180) expected -= 360;
          else if (expected <= -180) expected += 360;
          const a = pt(10, 20);
          const b = pt(a.x + 7 * from.dx, a.y + 7 * from.dy);
          const c = pt(b.x + 3 * to.dx, b.y + 3 * to.dy);
          const turn = turnDeg(a, b, c);
          expect(Object.is(turn, expected), `${from.name} then ${to.name}: got ${turn}, expected ${expected}`).toBe(true);
        }
      });
    }
  });

  it('is exactly 180 for a full reversal from every compass heading, never -180', () => {
    for (const c of COMPASS) {
      const a = pt(50, 50);
      const b = pt(50 + 9 * c.dx, 50 + 9 * c.dy);
      expect(turnDeg(a, b, a), c.name).toBe(180);
      // reversing to a point beyond the start is still a reversal
      expect(turnDeg(a, b, pt(50 - 4 * c.dx, 50 - 4 * c.dy)), c.name).toBe(180);
    }
  });

  it('changes sign when the path is walked backwards, except for straight on and reversal', () => {
    // Walking c -> b -> a turns the other way at b.
    expect(turnDeg(pt(10, 5), pt(10, 0), pt(0, 0))).toBe(-90); // the documented +90 example backwards
    expect(turnDeg(pt(15, 5), pt(10, 0), pt(0, 0))).toBe(-45);
    expect(turnDeg(pt(5, 5), pt(10, 0), pt(0, 0))).toBe(-135);
    expect(Object.is(turnDeg(pt(20, 0), pt(10, 0), pt(0, 0)), 0)).toBe(true); // straight stays +0
    expect(turnDeg(pt(0, 0), pt(10, 0), pt(0, 0))).toBe(180); // a reversal backwards is a reversal
  });

  it('changes sign when the picture is mirrored top to bottom', () => {
    // Mirroring swaps left and right. (0,0) -> (4,3) -> (1,7) turns right by 90 (the second leg (-3,4)
    // is the first leg (4,3) turned clockwise on screen); its mirror image turns left by 90.
    expectClose(turnDeg(pt(0, 0), pt(4, 3), pt(1, 7)), 90);
    expectClose(turnDeg(pt(0, 0), pt(4, -3), pt(1, -7)), -90);
    // (0,0) -> (4,3) -> (7,-1): the second leg (3,-4) is the first turned anticlockwise: left.
    expectClose(turnDeg(pt(0, 0), pt(4, 3), pt(7, -1)), -90);
    expectClose(turnDeg(pt(0, 0), pt(4, -3), pt(7, 1)), 90);
  });

  it('gives a small turn for a slight bend, right or left', () => {
    // East, then east with a 1-in-100 drift down the screen: atan(0.01) in degrees to the right.
    const slight = Math.atan(0.01) * (180 / Math.PI);
    expectClose(turnDeg(pt(0, 0), pt(100, 0), pt(200, 1)), slight);
    expectClose(turnDeg(pt(0, 0), pt(100, 0), pt(200, -1)), -slight);
  });

  it('does not depend on the lengths of the two legs', () => {
    expect(turnDeg(pt(0, 0), pt(0.001, 0), pt(0.001, 5000))).toBe(90);
    expect(turnDeg(pt(-5000, 0), pt(0, 0), pt(0, 0.001))).toBe(90);
  });

  it('throws ZERO_LENGTH when either leg has no direction', () => {
    expectCoreError(() => turnDeg(pt(0, 0), pt(0, 0), pt(1, 1)), 'ZERO_LENGTH'); // a equals b
    expectCoreError(() => turnDeg(pt(0, 0), pt(1, 1), pt(1, 1)), 'ZERO_LENGTH'); // b equals c
    expectCoreError(() => turnDeg(pt(3, 3), pt(3, 3), pt(3, 3)), 'ZERO_LENGTH');
  });

  it('throws NON_FINITE for a coordinate that is not finite, before anything else', () => {
    expectCoreError(() => turnDeg(pt(NaN, 0), pt(1, 0), pt(2, 0)), 'NON_FINITE');
    expectCoreError(() => turnDeg(pt(0, 0), pt(1, Infinity), pt(2, 0)), 'NON_FINITE');
    expectCoreError(() => turnDeg(pt(0, 0), pt(1, 0), pt(-Infinity, 0)), 'NON_FINITE');
    // a equals b as well, but the non-finite coordinate of c is reported
    expectCoreError(() => turnDeg(pt(0, 0), pt(0, 0), pt(NaN, 1)), 'NON_FINITE');
  });

  it('stays in (-180, 180] and never returns -0 (property)', () => {
    const coord = fc.integer({ min: -1000, max: 1000 });
    fc.assert(
      fc.property(coord, coord, coord, coord, coord, coord, (ax, ay, bx, by, cx, cy) => {
        fc.pre((ax !== bx || ay !== by) && (bx !== cx || by !== cy));
        const turn = turnDeg(pt(ax, ay), pt(bx, by), pt(cx, cy));
        expect(turn).toBeGreaterThan(-180);
        expect(turn).toBeLessThanOrEqual(180);
        expect(Object.is(turn, -0)).toBe(false);
        // The sign agrees with the cross product of the two legs: on a y-down screen a positive
        // cross product (ux * vy - uy * vx) is a clockwise, i.e. right, turn. Integer arithmetic: exact.
        const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
        const dot = (bx - ax) * (cx - bx) + (by - ay) * (cy - by);
        if (cross > 0) expect(turn).toBeGreaterThan(0);
        if (cross < 0) expect(turn).toBeLessThan(0);
        if (cross === 0 && dot < 0) expect(turn).toBe(180);
        if (cross === 0 && dot > 0) expect(Object.is(turn, 0)).toBe(true); // exactly straight on (C108)
      }),
      RUNS,
    );
  });

  // -------------------------------------------------------------------------
  // C108: the turn is worked out from the two direction vectors
  // -------------------------------------------------------------------------

  /** The documented formula of turnDeg (C108), written out a second time. */
  function referenceTurn(a: Point, b: Point, c: Point): number {
    const powerOfTwoNear = (x: number, y: number): number => {
      const m = Math.max(Math.abs(x), Math.abs(y));
      return 2 ** Math.min(1023, Math.max(-1022, Math.floor(Math.log2(m))));
    };
    let ux = b.x - a.x;
    let uy = b.y - a.y;
    let vx = c.x - b.x;
    let vy = c.y - b.y;
    const su = powerOfTwoNear(ux, uy);
    const sv = powerOfTwoNear(vx, vy);
    ux /= su;
    uy /= su;
    vx /= sv;
    vy /= sv;
    let cross = ux * vy - uy * vx;
    if (cross === 0) cross = 0; // a zero cross product counts as +0
    const dot = ux * vx + uy * vy;
    let d = (Math.atan2(cross, dot) * 180) / Math.PI;
    if (d <= -180) d = 180;
    return d === 0 ? 0 : d;
  }

  it('is exactly 180 for a full reversal in any direction, never a hair less and never negative', () => {
    // The two cases of the review: with the difference of two bearings these gave -179.99999999999997
    // (a reversal read as an extreme left turn) and 179.99999999999997.
    expect(turnDeg(pt(6037, 4629), pt(11804, 1865), pt(6037, 4629))).toBe(180);
    expect(turnDeg(pt(9784, 7270), pt(2487, 9538), pt(9784, 7270))).toBe(180);
    expect(turnDeg(pt(0, 0), pt(-3, 4), pt(0, 0))).toBe(180);
    expect(turnDeg(pt(0, 0), pt(1, 100), pt(0, 0))).toBe(180);
    expect(turnDeg(pt(0.1, 0.2), pt(0.3, 0.7), pt(0.1, 0.2))).toBe(180);
  });

  it('is exactly 180 for every whole-pixel reversal on a 14400 x 10800 sheet (200,000 pairs)', () => {
    let state = 12345;
    const next = (): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return state / 0x7fffffff;
    };
    let tried = 0;
    let not180 = 0;
    for (let i = 0; i < 200000; i += 1) {
      const a = pt(Math.round(next() * 14400), Math.round(next() * 10800));
      const b = pt(Math.round(next() * 14400), Math.round(next() * 10800));
      if (a.x === b.x && a.y === b.y) continue;
      tried += 1;
      if (turnDeg(a, b, a) !== 180) not180 += 1;
    }
    expect(tried).toBeGreaterThan(199000);
    expect(not180).toBe(0);
  });

  it('is exactly 180 for a reversal between any two points, whole pixels or not (property)', () => {
    const coord = fc.double({ min: -20000, max: 20000, noNaN: true });
    fc.assert(
      fc.property(coord, coord, coord, coord, (ax, ay, bx, by) => {
        fc.pre(ax !== bx || ay !== by);
        expect(turnDeg(pt(ax, ay), pt(bx, by), pt(ax, ay))).toBe(180);
      }),
      RUNS,
    );
  });

  it('is exactly 0 for whole-pixel points in a straight line, whatever the direction and the two lengths', () => {
    expect(Object.is(turnDeg(pt(0, 0), pt(3, 4), pt(9, 12)), 0)).toBe(true);
    expect(Object.is(turnDeg(pt(6037, 4629), pt(6037 + 5767, 4629 - 2764), pt(6037 + 3 * 5767, 4629 - 3 * 2764)), 0)).toBe(true);
    expect(Object.is(turnDeg(pt(100, 100), pt(93, 117), pt(100 - 7 * 40, 100 + 17 * 40)), 0)).toBe(true);
    const step = fc.integer({ min: -3000, max: 3000 });
    const times = fc.integer({ min: 1, max: 50 });
    fc.assert(
      fc.property(step, step, times, times, (dx, dy, m, n) => {
        fc.pre(dx !== 0 || dy !== 0);
        const a = pt(5000, 5000);
        const b = pt(a.x + m * dx, a.y + m * dy);
        const c = pt(b.x + n * dx, b.y + n * dy);
        expect(Object.is(turnDeg(a, b, c), 0)).toBe(true);
        // and straight back along the same line is a reversal
        expect(turnDeg(a, b, pt(b.x - n * dx, b.y - n * dy))).toBe(180);
      }),
      RUNS,
    );
  });

  it('gives a turn just short of a reversal the right sign', () => {
    // Out 10,000 px to the east and back, ending one pixel off the start. Heading east, a turn to
    // the right goes through south (down the screen) towards west. A return leg that points west
    // and one pixel down, bearing 180 - atan(1/10000), is a right turn just short of a reversal;
    // one that points west and one pixel up is the same turn to the left.
    const right = turnDeg(pt(0, 0), pt(10000, 0), pt(0, 1));
    const left = turnDeg(pt(0, 0), pt(10000, 0), pt(0, -1));
    expect(right).toBeGreaterThan(179.99);
    expect(right).toBeLessThan(180);
    expect(left).toBeLessThan(-179.99);
    expect(left).toBeGreaterThan(-180);
    expectClose(right, 180 - Math.atan(1 / 10000) * (180 / Math.PI));
    expectClose(left, -right);
  });

  it('is the documented formula, bit for bit, and agrees with the difference of the two bearings (property)', () => {
    const coord = fc.double({ min: -20000, max: 20000, noNaN: true });
    fc.assert(
      fc.property(coord, coord, coord, coord, coord, coord, (ax, ay, bx, by, cx, cy) => {
        fc.pre((ax !== bx || ay !== by) && (bx !== cx || by !== cy));
        const a = pt(ax, ay);
        const b = pt(bx, by);
        const c = pt(cx, cy);
        const turn = turnDeg(a, b, c);
        expect(Object.is(turn, referenceTurn(a, b, c))).toBe(true);
        expect(turn).toBeGreaterThan(-180);
        expect(turn).toBeLessThanOrEqual(180);
        // the same angle as bearing(b -> c) - bearing(a -> b), up to whole turns and rounding
        const difference = bearingDeg(b, c) - bearingDeg(a, b);
        const off = Math.abs(turn - difference) % 360;
        expect(Math.min(off, 360 - off)).toBeLessThan(1e-9);
      }),
      RUNS,
    );
  });

  it('does not depend on how long the legs are, from the smallest numbers there are to the largest', () => {
    // u = (3, 4) scaled, then v = (-4, 3) scaled: v is u turned clockwise on screen, a right turn of 90.
    for (const [su, sv] of [
      [1, 1],
      [1e-300, 1e300],
      [1e300, 1e-300],
      [1e150, 1e150],
      [1e-160, 1e-160],
      [2 ** -1074, 2 ** -1074],
      [1e305, 1e305],
    ] as const) {
      const b = pt(3 * su, 4 * su);
      const c = pt(b.x - 4 * sv, b.y + 3 * sv);
      // when sv is far below su, c rounds to b: skip what cannot be represented
      if (c.x === b.x && c.y === b.y) continue;
      const vx = c.x - b.x;
      const vy = c.y - b.y;
      const expected = (Math.atan2(vy, vx) - Math.atan2(4, 3)) * (180 / Math.PI);
      expectClose(turnDeg(pt(0, 0), b, c), expected, 1e-9);
    }
    expectClose(turnDeg(pt(0, 0), pt(3e300, 4e300), pt(3e300 - 4e300, 4e300 + 3e300)), 90, 1e-12);
    expectClose(turnDeg(pt(0, 0), pt(3e-300, 4e-300), pt(3e-300 - 4e-300, 4e-300 + 3e-300)), 90, 1e-12);
    expect(turnDeg(pt(0, 0), pt(5e-324, 0), pt(5e-324, 5e-324))).toBe(90);
    expect(turnDeg(pt(0, 0), pt(1e300, 0), pt(1e300, -1e300))).toBe(-90);
    expect(turnDeg(pt(0, 0), pt(1e300, 1e300), pt(0, 0))).toBe(180);
  });

  it('throws NON_FINITE when a leg is too long to be represented, instead of a wrong turn (C8)', () => {
    // b - a overflows although every coordinate is finite
    const a = pt(-1e308, -1e308);
    const b = pt(1e308, 1.7e308);
    expectCoreError(() => turnDeg(a, b, pt(1e308, -1.7e308)), 'NON_FINITE');
    expectCoreError(() => turnDeg(pt(1.7e308, 0), pt(-1.7e308, 0), pt(0, 0)), 'NON_FINITE');
  });
});

describe('bearingDeg: a direction too long to be represented (C8, C108)', () => {
  it('throws NON_FINITE when b - a overflows, where distance does too', () => {
    const a = pt(-1e308, -1e308);
    const b = pt(1e308, 1.7e308);
    expectCoreError(() => distance(a, b), 'NON_FINITE');
    expectCoreError(() => bearingDeg(a, b), 'NON_FINITE');
    expectCoreError(() => bearingDeg(pt(-1.7e308, 0), pt(1.7e308, 5)), 'NON_FINITE');
    expectCoreError(() => bearingDeg(pt(0, 1.7e308), pt(0, -1.7e308)), 'NON_FINITE');
  });

  it('still gives the direction of very long and very short legs that can be represented', () => {
    // the same direction as the overflowing pair above, scaled down: atan2(2.7, 2) in degrees
    expectClose(bearingDeg(pt(-1e200, -1e200), pt(1e200, 1.7e200)), 53.47114463301484, 1e-12);
    expect(bearingDeg(pt(-8e307, 0), pt(8e307, 0))).toBe(0);
    expect(bearingDeg(pt(0, 8e307), pt(0, -8e307))).toBe(270);
    expect(bearingDeg(pt(0, 0), pt(1.7e308, 1.7e308))).toBe(45);
  });
});

// ---------------------------------------------------------------------------
// closestPointOnSegment
// ---------------------------------------------------------------------------

describe('closestPointOnSegment', () => {
  it('matches the documented examples', () => {
    expect(closestPointOnSegment(pt(5, 3), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 5, y: 0 },
      t: 0.5,
      distance: 3,
    });
    expect(closestPointOnSegment(pt(-4, 3), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 0, y: 0 },
      t: 0,
      distance: 5,
    });
    expect(closestPointOnSegment(pt(13, 4), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 10, y: 0 },
      t: 1,
      distance: 5,
    });
    expect(closestPointOnSegment(pt(3, 4), pt(7, 7), pt(7, 7))).toStrictEqual({
      point: { x: 7, y: 7 },
      t: 0,
      distance: 5,
    });
  });

  it('projects onto the inside of a slanted segment', () => {
    // a (0,0), b (10,10), p (0,5): t = (0*10 + 5*10) / 200 = 0.25; point (2.5, 2.5); distance 2.5 * sqrt(2).
    const r1 = closestPointOnSegment(pt(0, 5), pt(0, 0), pt(10, 10));
    expect(r1.t).toBe(0.25);
    expect(r1.point).toStrictEqual({ x: 2.5, y: 2.5 });
    expectClose(r1.distance, 3.5355339059327378);
    // a (1,1), b (9,5), p (2,7): dx 8, dy 4, len2 80; t = (1*8 + 6*4) / 80 = 0.4;
    // point (1 + 3.2, 1 + 1.6) = (4.2, 2.6); distance hypot(2.2, 4.4) = sqrt(24.2).
    const r2 = closestPointOnSegment(pt(2, 7), pt(1, 1), pt(9, 5));
    expectClose(r2.t, 0.4);
    expectPointClose(r2.point, { x: 4.2, y: 2.6 });
    expectClose(r2.distance, Math.sqrt(24.2));
  });

  it('gives distance 0 for a point on the segment', () => {
    expect(closestPointOnSegment(pt(5, 0), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 5, y: 0 },
      t: 0.5,
      distance: 0,
    });
    expect(closestPointOnSegment(pt(3, 4), pt(0, 0), pt(6, 8))).toStrictEqual({
      point: { x: 3, y: 4 },
      t: 0.5,
      distance: 0,
    });
  });

  it('measures across the segment, not along it', () => {
    // Vertical segment from (4,0) down to (4,8); p is 3 to the left at the level of y = 6: t = 6/8.
    expect(closestPointOnSegment(pt(1, 6), pt(4, 0), pt(4, 8))).toStrictEqual({
      point: { x: 4, y: 6 },
      t: 0.75,
      distance: 3,
    });
    // The same segment given the other way round: the point is the same, t counts from the other end.
    expect(closestPointOnSegment(pt(1, 6), pt(4, 8), pt(4, 0))).toStrictEqual({
      point: { x: 4, y: 6 },
      t: 0.25,
      distance: 3,
    });
  });

  it('clamps to the ends: before a gives a, past b gives b, each with its exact coordinates', () => {
    // Here a + 1 * (b - a) is NOT b in floating point, in either coordinate, so a computed end would be off.
    const a = pt(0.3, 0.2);
    const b = pt(0.9, 0.9);
    expect(a.x + 1 * (b.x - a.x)).not.toBe(b.x);
    expect(a.y + 1 * (b.y - a.y)).not.toBe(b.y);

    const past = closestPointOnSegment(pt(5, 5), a, b);
    expect(past.t).toBe(1);
    expect(past.point).toStrictEqual({ x: 0.9, y: 0.9 });
    expectClose(past.distance, Math.hypot(5 - 0.9, 5 - 0.9));

    const before = closestPointOnSegment(pt(-5, -5), a, b);
    expect(before.t).toBe(0);
    expect(before.point).toStrictEqual({ x: 0.3, y: 0.2 });
    expectClose(before.distance, Math.hypot(-5 - 0.3, -5 - 0.2));
  });

  it('returns the end itself when the foot of the perpendicular is exactly an end', () => {
    expect(closestPointOnSegment(pt(0, 3), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 0, y: 0 },
      t: 0,
      distance: 3,
    });
    expect(closestPointOnSegment(pt(10, -3), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 10, y: 0 },
      t: 1,
      distance: 3,
    });
    // p is an end
    expect(closestPointOnSegment(pt(10, 0), pt(0, 0), pt(10, 0))).toStrictEqual({
      point: { x: 10, y: 0 },
      t: 1,
      distance: 0,
    });
  });

  it('keeps t within [0, 1] however far away the point is', () => {
    const far = closestPointOnSegment(pt(1e9, 1e9), pt(0, 0), pt(10, 0));
    expect(far.t).toBe(1);
    expect(far.point).toStrictEqual({ x: 10, y: 0 });
    const farBack = closestPointOnSegment(pt(-1e9, 1e9), pt(0, 0), pt(10, 0));
    expect(farBack.t).toBe(0);
    expect(farBack.point).toStrictEqual({ x: 0, y: 0 });
  });

  it('treats a degenerate segment as the point a', () => {
    expect(closestPointOnSegment(pt(7, 7), pt(7, 7), pt(7, 7))).toStrictEqual({
      point: { x: 7, y: 7 },
      t: 0,
      distance: 0,
    });
    // So short that dx * dx underflows to 0: still "a", not b and not a division by zero.
    expect(1e-200 * 1e-200).toBe(0);
    expect(closestPointOnSegment(pt(3, 4), pt(0, 0), pt(1e-200, 0))).toStrictEqual({
      point: { x: 0, y: 0 },
      t: 0,
      distance: 5,
    });
  });

  it('returns a new point object, not one of its arguments', () => {
    const p = deepFreeze(pt(-4, 3));
    const a = deepFreeze(pt(0, 0));
    const b = deepFreeze(pt(10, 0));
    const atA = closestPointOnSegment(p, a, b);
    expect(atA.point).not.toBe(a);
    expect(atA.point).toStrictEqual({ x: 0, y: 0 });
    const atB = closestPointOnSegment(pt(40, 3), a, b);
    expect(atB.point).not.toBe(b);
    const degenerate = closestPointOnSegment(p, a, a);
    expect(degenerate.point).not.toBe(a);
    const onP = closestPointOnSegment(pt(5, 0), a, b);
    expect(onP.point).toStrictEqual({ x: 5, y: 0 });
  });

  it('never returns -0', () => {
    // b.y is -0, so dy is -0 and the unclamped t works out to -0 here.
    const r = closestPointOnSegment(pt(0, 3), pt(0, 0), pt(-10, -0));
    expect(Object.is(r.t, 0)).toBe(true);
    expectNoNegativeZero(r);
    // t below zero is clamped to +0
    const before = closestPointOnSegment(pt(-4, 3), pt(0, 0), pt(10, 0));
    expect(Object.is(before.t, 0)).toBe(true);
    expectNoNegativeZero(before);
    // an end that carries a negative zero comes back as a plain zero (convention: no -0 in any result)
    const end = closestPointOnSegment(pt(-4, 3), pt(-0, -0), pt(10, 0));
    expectNoNegativeZero(end);
    expect(end.point).toStrictEqual({ x: 0, y: 0 });
  });

  it('throws NON_FINITE for a coordinate that is not finite', () => {
    expectCoreError(() => closestPointOnSegment(pt(NaN, 0), pt(0, 0), pt(1, 1)), 'NON_FINITE');
    expectCoreError(() => closestPointOnSegment(pt(0, 0), pt(0, Infinity), pt(1, 1)), 'NON_FINITE');
    expectCoreError(() => closestPointOnSegment(pt(0, 0), pt(0, 0), pt(-Infinity, 1)), 'NON_FINITE');
  });

  it('throws NON_FINITE when an intermediate value overflows', () => {
    // dx * dx = 1e400 overflows
    expectCoreError(() => closestPointOnSegment(pt(0, 5), pt(0, 0), pt(1e200, 0)), 'NON_FINITE');
  });

  it('finds the nearest point of the segment (property, against a brute-force scan)', () => {
    const coord = fc.integer({ min: -200, max: 200 });
    fc.assert(
      fc.property(coord, coord, coord, coord, coord, coord, (px, py, ax, ay, bx, by) => {
        const p = pt(px, py);
        const a = pt(ax, ay);
        const b = pt(bx, by);
        const r = closestPointOnSegment(p, a, b);
        expect(r.t).toBeGreaterThanOrEqual(0);
        expect(r.t).toBeLessThanOrEqual(1);
        expectNoNegativeZero(r);
        // the reported distance is the distance to the reported point
        expectClose(r.distance, Math.hypot(px - r.point.x, py - r.point.y), 1e-9, 1e-9);
        // the reported point is where t says it is
        expectPointClose(r.point, { x: ax + r.t * (bx - ax), y: ay + r.t * (by - ay) }, 1e-9, 1e-9);
        // and no sampled point of the segment is nearer
        for (let k = 0; k <= 64; k += 1) {
          const s = k / 64;
          const d = Math.hypot(px - (ax + s * (bx - ax)), py - (ay + s * (by - ay)));
          expect(r.distance).toBeLessThanOrEqual(d + 1e-9);
        }
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// boundsOf
// ---------------------------------------------------------------------------

describe('boundsOf', () => {
  it('matches the documented examples', () => {
    expect(boundsOf([pt(3, -2), pt(-1, 7), pt(4, 0)])).toStrictEqual({ minX: -1, minY: -2, maxX: 4, maxY: 7 });
    expect(boundsOf([pt(5, 6)])).toStrictEqual({ minX: 5, minY: 6, maxX: 5, maxY: 6 });
  });

  it('takes each extreme from whichever point has it', () => {
    // minX from the 3rd point, minY from the 1st, maxX from the 2nd, maxY from the 4th
    expect(boundsOf([pt(0, -50), pt(900, 10), pt(-300, 20), pt(5, 700)])).toStrictEqual({
      minX: -300,
      minY: -50,
      maxX: 900,
      maxY: 700,
    });
    // repeated points change nothing
    expect(boundsOf([pt(2, 2), pt(2, 2), pt(2, 2)])).toStrictEqual({ minX: 2, minY: 2, maxX: 2, maxY: 2 });
    // all negative
    expect(boundsOf([pt(-5, -9), pt(-7, -1)])).toStrictEqual({ minX: -7, minY: -9, maxX: -5, maxY: -1 });
    // fractions are kept exactly
    expect(boundsOf([pt(0.1, 0.25), pt(0.30000000000000004, -0.5)])).toStrictEqual({
      minX: 0.1,
      minY: -0.5,
      maxX: 0.30000000000000004,
      maxY: 0.25,
    });
  });

  it('does not depend on the order of the points', () => {
    const points = [pt(3, -2), pt(-1, 7), pt(4, 0), pt(0, 0)];
    const expected = { minX: -1, minY: -2, maxX: 4, maxY: 7 };
    expect(boundsOf(points)).toStrictEqual(expected);
    expect(boundsOf([...points].reverse())).toStrictEqual(expected);
  });

  it('never returns -0', () => {
    const b = boundsOf([pt(-0, -0)]);
    expectNoNegativeZero(b);
    expect(b).toStrictEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
    expectNoNegativeZero(boundsOf([pt(0, 0), pt(-0, -0)]));
    expectNoNegativeZero(boundsOf([pt(-0, -0), pt(0, 0)]));
  });

  it('throws EMPTY_INPUT for no points', () => {
    expectCoreError(() => boundsOf([]), 'EMPTY_INPUT');
  });

  it('throws NON_FINITE for a coordinate that is not finite', () => {
    expectCoreError(() => boundsOf([pt(NaN, 0)]), 'NON_FINITE');
    expectCoreError(() => boundsOf([pt(0, 0), pt(1, Infinity)]), 'NON_FINITE');
    expectCoreError(() => boundsOf([pt(0, 0), pt(-Infinity, 1), pt(2, 2)]), 'NON_FINITE');
  });

  it('returns a new object and leaves the points alone', () => {
    const points = deepFreeze([pt(3, -2), pt(-1, 7)]);
    const first = boundsOf(points);
    const second = boundsOf(points);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
  });
});

// ---------------------------------------------------------------------------
// rotatePoint90 / unrotatePoint90
// ---------------------------------------------------------------------------

describe('rotatePoint90', () => {
  const size: Size = { width: 400, height: 300 }; // a landscape sheet: turned by 90 or 270 it is 300 wide, 400 high

  it('matches the documented examples', () => {
    expect(rotatePoint90(pt(10, 20), 0, size)).toStrictEqual({ x: 10, y: 20 });
    expect(rotatePoint90(pt(10, 20), 90, size)).toStrictEqual({ x: 280, y: 10 });
    expect(rotatePoint90(pt(10, 20), 180, size)).toStrictEqual({ x: 390, y: 280 });
    expect(rotatePoint90(pt(10, 20), 270, size)).toStrictEqual({ x: 20, y: 390 });
    expect(rotatePoint90(pt(0, 0), 90, size)).toStrictEqual({ x: 300, y: 0 });
  });

  it('moves the corners of a non-square sheet the way a clockwise turn does', () => {
    const TL = pt(0, 0);
    const TR = pt(400, 0);
    const BR = pt(400, 300);
    const BL = pt(0, 300);

    // 90 clockwise: the turned sheet is 300 x 400. Top-left goes to the top-right, top-right to the
    // bottom-right, bottom-right to the bottom-left, bottom-left to the top-left.
    expect(rotatePoint90(TL, 90, size)).toStrictEqual({ x: 300, y: 0 });
    expect(rotatePoint90(TR, 90, size)).toStrictEqual({ x: 300, y: 400 });
    expect(rotatePoint90(BR, 90, size)).toStrictEqual({ x: 0, y: 400 });
    expect(rotatePoint90(BL, 90, size)).toStrictEqual({ x: 0, y: 0 });

    // 180: the sheet keeps its 400 x 300 shape and every corner goes to the opposite one.
    expect(rotatePoint90(TL, 180, size)).toStrictEqual({ x: 400, y: 300 });
    expect(rotatePoint90(TR, 180, size)).toStrictEqual({ x: 0, y: 300 });
    expect(rotatePoint90(BR, 180, size)).toStrictEqual({ x: 0, y: 0 });
    expect(rotatePoint90(BL, 180, size)).toStrictEqual({ x: 400, y: 0 });

    // 270 clockwise (a quarter turn anticlockwise): 300 x 400 again. Top-left goes to the bottom-left,
    // top-right to the top-left, bottom-right to the top-right, bottom-left to the bottom-right.
    expect(rotatePoint90(TL, 270, size)).toStrictEqual({ x: 0, y: 400 });
    expect(rotatePoint90(TR, 270, size)).toStrictEqual({ x: 0, y: 0 });
    expect(rotatePoint90(BR, 270, size)).toStrictEqual({ x: 300, y: 0 });
    expect(rotatePoint90(BL, 270, size)).toStrictEqual({ x: 300, y: 400 });

    // 0: nothing moves.
    for (const corner of [TL, TR, BR, BL]) {
      expect(rotatePoint90(corner, 0, size)).toStrictEqual({ x: corner.x, y: corner.y });
    }
  });

  it('keeps the centre of the sheet at the centre of the turned sheet', () => {
    const centre = pt(200, 150);
    expect(rotatePoint90(centre, 0, size)).toStrictEqual({ x: 200, y: 150 });
    expect(rotatePoint90(centre, 90, size)).toStrictEqual({ x: 150, y: 200 });
    expect(rotatePoint90(centre, 180, size)).toStrictEqual({ x: 200, y: 150 });
    expect(rotatePoint90(centre, 270, size)).toStrictEqual({ x: 150, y: 200 });
  });

  it('works on a full-size sheet (14400 x 10800)', () => {
    const big: Size = { width: 14400, height: 10800 };
    const p = pt(100, 250);
    expect(rotatePoint90(p, 0, big)).toStrictEqual({ x: 100, y: 250 });
    expect(rotatePoint90(p, 90, big)).toStrictEqual({ x: 10550, y: 100 }); // (10800 - 250, 100)
    expect(rotatePoint90(p, 180, big)).toStrictEqual({ x: 14300, y: 10550 }); // (14400 - 100, 10800 - 250)
    expect(rotatePoint90(p, 270, big)).toStrictEqual({ x: 250, y: 14300 }); // (250, 14400 - 100)
  });

  it('maps points outside the sheet by the same formulas', () => {
    const outside = pt(-10, 500);
    expect(rotatePoint90(outside, 90, size)).toStrictEqual({ x: -200, y: -10 }); // (300 - 500, -10)
    expect(rotatePoint90(outside, 180, size)).toStrictEqual({ x: 410, y: -200 });
    expect(rotatePoint90(outside, 270, size)).toStrictEqual({ x: 500, y: 410 });
  });

  it('keeps fractional pixel positions exactly', () => {
    expect(rotatePoint90(pt(10.5, 20.25), 90, size)).toStrictEqual({ x: 279.75, y: 10.5 });
    expect(rotatePoint90(pt(10.5, 20.25), 180, size)).toStrictEqual({ x: 389.5, y: 279.75 });
    expect(rotatePoint90(pt(10.5, 20.25), 270, size)).toStrictEqual({ x: 20.25, y: 389.5 });
  });

  it('turns a direction clockwise by the rotation', () => {
    // An arrow pointing east on the sheet points south after a 90 turn, west after 180, north after 270.
    const tail = pt(100, 100);
    const head = pt(150, 100);
    const expectedBearing: Record<Rotation, number> = { 0: 0, 90: 90, 180: 180, 270: 270 };
    for (const r of ROTS) {
      const t = rotatePoint90(tail, r, size);
      const h = rotatePoint90(head, r, size);
      const dx = h.x - t.x;
      const dy = h.y - t.y;
      const want = expectedBearing[r];
      // Read the direction off the differences by hand: east (50,0), south (0,50), west (-50,0), north (0,-50).
      const wantDx = want === 0 ? 50 : want === 180 ? -50 : 0;
      const wantDy = want === 90 ? 50 : want === 270 ? -50 : 0;
      expect({ dx, dy }, `rotation ${r}`).toStrictEqual({ dx: wantDx, dy: wantDy });
    }
  });

  it('two quarter turns make a half turn, four make none (sizes swap after each quarter turn)', () => {
    const turned: Size = { width: 300, height: 400 }; // the sheet after one quarter turn
    const p = pt(37, 91);
    const once = rotatePoint90(p, 90, size);
    const twice = rotatePoint90(once, 90, turned);
    expect(twice).toStrictEqual(rotatePoint90(p, 180, size));
    expect(twice).toStrictEqual({ x: 363, y: 209 });
    const thrice = rotatePoint90(twice, 90, size);
    expect(thrice).toStrictEqual(rotatePoint90(p, 270, size));
    expect(thrice).toStrictEqual({ x: 91, y: 363 });
    const four = rotatePoint90(thrice, 90, turned);
    expect(four).toStrictEqual({ x: 37, y: 91 });
  });

  it('allows a sheet of zero size and never returns -0', () => {
    const empty: Size = { width: 0, height: 0 };
    for (const r of ROTS) {
      const q = rotatePoint90(pt(0, 0), r, empty);
      expect(q).toStrictEqual({ x: 0, y: 0 });
      expectNoNegativeZero(q);
      // a negative zero going in does not come out
      expectNoNegativeZero(rotatePoint90(pt(-0, -0), r, size));
      expectNoNegativeZero(rotatePoint90(pt(-0, -0), r, empty));
    }
    expect(rotatePoint90(pt(-0, -0), 0, size)).toStrictEqual({ x: 0, y: 0 });
    // a point on the far edge maps to coordinate 0
    expect(rotatePoint90(pt(400, 300), 180, size)).toStrictEqual({ x: 0, y: 0 });
  });

  it('throws INVALID_ROTATION for anything but 0, 90, 180, 270', () => {
    for (const r of [45, 360, -90, 1, 89.999, 270.5, NaN, Infinity, '90', null, undefined]) {
      expectCoreError(() => rotatePoint90(pt(0, 0), r as never, size), 'INVALID_ROTATION');
    }
  });

  it('throws INVALID_SIZE for a negative width or height', () => {
    expectCoreError(() => rotatePoint90(pt(0, 0), 90, { width: -1, height: 300 }), 'INVALID_SIZE');
    expectCoreError(() => rotatePoint90(pt(0, 0), 90, { width: 400, height: -0.5 }), 'INVALID_SIZE');
    expectCoreError(() => rotatePoint90(pt(0, 0), 0, { width: -400, height: 300 }), 'INVALID_SIZE');
  });

  it('throws NON_FINITE for a coordinate or size that is not finite, before the other checks', () => {
    expectCoreError(() => rotatePoint90(pt(NaN, 0), 90, size), 'NON_FINITE');
    expectCoreError(() => rotatePoint90(pt(0, Infinity), 90, size), 'NON_FINITE');
    expectCoreError(() => rotatePoint90(pt(0, 0), 90, { width: NaN, height: 300 }), 'NON_FINITE');
    expectCoreError(() => rotatePoint90(pt(0, 0), 90, { width: 400, height: -Infinity }), 'NON_FINITE');
    // finite first: also a bad rotation, also a negative size
    expectCoreError(() => rotatePoint90(pt(NaN, 0), 45 as never, size), 'NON_FINITE');
    expectCoreError(() => rotatePoint90(pt(0, NaN), 90, { width: -1, height: 300 }), 'NON_FINITE');
  });

  it('throws NON_FINITE when the result overflows', () => {
    expectCoreError(() => rotatePoint90(pt(-1e308, 0), 180, { width: 1e308, height: 1 }), 'NON_FINITE');
  });

  it('returns a new object and does not modify its arguments', () => {
    const p = deepFreeze(pt(10, 20));
    const s = deepFreeze({ width: 400, height: 300 });
    for (const r of ROTS) {
      const q = rotatePoint90(p, r, s);
      expect(q).not.toBe(p);
    }
    expect(p).toStrictEqual({ x: 10, y: 20 });
  });
});

describe('unrotatePoint90', () => {
  const size: Size = { width: 400, height: 300 };

  it('matches the documented examples', () => {
    expect(unrotatePoint90(pt(280, 10), 90, size)).toStrictEqual({ x: 10, y: 20 });
    expect(unrotatePoint90(pt(390, 280), 180, size)).toStrictEqual({ x: 10, y: 20 });
    expect(unrotatePoint90(pt(20, 390), 270, size)).toStrictEqual({ x: 10, y: 20 });
    expect(unrotatePoint90(pt(10, 20), 90, size)).toStrictEqual({ x: 20, y: 290 });
    expect(unrotatePoint90(pt(10, 20), 0, size)).toStrictEqual({ x: 10, y: 20 });
  });

  it('takes the corners of the turned sheet back to the corners of the sheet', () => {
    // After a 90 turn the turned sheet is 300 x 400; its top-left corner shows the sheet's bottom-left.
    expect(unrotatePoint90(pt(0, 0), 90, size)).toStrictEqual({ x: 0, y: 300 });
    expect(unrotatePoint90(pt(300, 0), 90, size)).toStrictEqual({ x: 0, y: 0 });
    expect(unrotatePoint90(pt(300, 400), 90, size)).toStrictEqual({ x: 400, y: 0 });
    expect(unrotatePoint90(pt(0, 400), 90, size)).toStrictEqual({ x: 400, y: 300 });
    // After a 180 turn the top-left of what is shown is the sheet's bottom-right.
    expect(unrotatePoint90(pt(0, 0), 180, size)).toStrictEqual({ x: 400, y: 300 });
    expect(unrotatePoint90(pt(400, 300), 180, size)).toStrictEqual({ x: 0, y: 0 });
    // After a 270 turn the top-left of what is shown is the sheet's top-right.
    expect(unrotatePoint90(pt(0, 0), 270, size)).toStrictEqual({ x: 400, y: 0 });
    expect(unrotatePoint90(pt(300, 0), 270, size)).toStrictEqual({ x: 400, y: 300 });
    expect(unrotatePoint90(pt(300, 400), 270, size)).toStrictEqual({ x: 0, y: 300 });
    expect(unrotatePoint90(pt(0, 400), 270, size)).toStrictEqual({ x: 0, y: 0 });
  });

  it('undoes rotatePoint90 exactly for whole and half pixels, for all four rotations', () => {
    const points = [pt(0, 0), pt(400, 300), pt(10, 20), pt(399, 1), pt(123.5, 77.25), pt(-40, 900), pt(200, 150)];
    for (const r of ROTS) {
      for (const p of points) {
        const there = rotatePoint90(p, r, size);
        expect(unrotatePoint90(there, r, size), `rotation ${r}, point (${p.x}, ${p.y})`).toStrictEqual({
          x: p.x,
          y: p.y,
        });
        // and the other way round: rotate undoes unrotate
        const back = unrotatePoint90(p, r, size);
        expect(rotatePoint90(back, r, size), `rotation ${r}, point (${p.x}, ${p.y})`).toStrictEqual({
          x: p.x,
          y: p.y,
        });
      }
    }
  });

  it('unrotating by a quarter turn is rotating by three (on the turned sheet)', () => {
    // The sheet turned by 90 is 300 x 400. Turning that by a further 270 brings the original back.
    const turned: Size = { width: 300, height: 400 };
    const p = pt(37, 91);
    const shown = rotatePoint90(p, 90, size); // (300 - 91, 37) = (209, 37)
    expect(shown).toStrictEqual({ x: 209, y: 37 });
    expect(rotatePoint90(shown, 270, turned)).toStrictEqual({ x: 37, y: 91 });
    expect(unrotatePoint90(shown, 90, size)).toStrictEqual({ x: 37, y: 91 });
  });

  it('never returns -0', () => {
    for (const r of ROTS) {
      expectNoNegativeZero(unrotatePoint90(pt(-0, -0), r, size));
      expectNoNegativeZero(unrotatePoint90(pt(0, 0), r, { width: 0, height: 0 }));
    }
    expect(unrotatePoint90(pt(-0, -0), 0, size)).toStrictEqual({ x: 0, y: 0 });
    expect(unrotatePoint90(pt(300, 400), 90, size)).toStrictEqual({ x: 400, y: 0 });
  });

  it('throws INVALID_ROTATION for anything but 0, 90, 180, 270', () => {
    for (const r of [45, 360, -90, 1, NaN, Infinity, '90', null, undefined]) {
      expectCoreError(() => unrotatePoint90(pt(0, 0), r as never, size), 'INVALID_ROTATION');
    }
  });

  it('throws INVALID_SIZE for a negative width or height', () => {
    expectCoreError(() => unrotatePoint90(pt(0, 0), 90, { width: -1, height: 300 }), 'INVALID_SIZE');
    expectCoreError(() => unrotatePoint90(pt(0, 0), 270, { width: 400, height: -1 }), 'INVALID_SIZE');
  });

  it('throws NON_FINITE for a coordinate or size that is not finite, before the other checks', () => {
    expectCoreError(() => unrotatePoint90(pt(NaN, 0), 90, size), 'NON_FINITE');
    expectCoreError(() => unrotatePoint90(pt(0, -Infinity), 90, size), 'NON_FINITE');
    expectCoreError(() => unrotatePoint90(pt(0, 0), 90, { width: 400, height: NaN }), 'NON_FINITE');
    expectCoreError(() => unrotatePoint90(pt(NaN, 0), 45 as never, size), 'NON_FINITE');
  });

  it('throws NON_FINITE when the result overflows', () => {
    expectCoreError(() => unrotatePoint90(pt(-1e308, 0), 180, { width: 1e308, height: 1 }), 'NON_FINITE');
  });

  describe('properties', () => {
    const rotation = fc.constantFrom<Rotation>(0, 90, 180, 270);
    const dim = fc.integer({ min: 0, max: 30000 });
    const coord = fc.integer({ min: -40000, max: 40000 });

    it('unrotate(rotate(p)) is p exactly for integer pixels, and rotate(unrotate(q)) is q', () => {
      fc.assert(
        fc.property(coord, coord, rotation, dim, dim, (x, y, r, width, height) => {
          const s: Size = { width, height };
          const there = rotatePoint90(pt(x, y), r, s);
          expectNoNegativeZero(there);
          expect(unrotatePoint90(there, r, s)).toStrictEqual({ x, y });
          const back = unrotatePoint90(pt(x, y), r, s);
          expectNoNegativeZero(back);
          expect(rotatePoint90(back, r, s)).toStrictEqual({ x, y });
        }),
        RUNS,
      );
    });

    it('a point inside the sheet stays inside the turned sheet', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 30000 }),
          fc.integer({ min: 1, max: 30000 }),
          fc.double({ min: 0, max: 1, noNaN: true }),
          fc.double({ min: 0, max: 1, noNaN: true }),
          rotation,
          (width, height, u, v, r) => {
            const q = rotatePoint90(pt(u * width, v * height), r, { width, height });
            const turnedWidth = r === 90 || r === 270 ? height : width;
            const turnedHeight = r === 90 || r === 270 ? width : height;
            expect(q.x).toBeGreaterThanOrEqual(0);
            expect(q.x).toBeLessThanOrEqual(turnedWidth);
            expect(q.y).toBeGreaterThanOrEqual(0);
            expect(q.y).toBeLessThanOrEqual(turnedHeight);
          },
        ),
        RUNS,
      );
    });

    it('rotation preserves distances between integer points', () => {
      fc.assert(
        fc.property(coord, coord, coord, coord, rotation, dim, dim, (x1, y1, x2, y2, r, width, height) => {
          const s: Size = { width, height };
          const p = rotatePoint90(pt(x1, y1), r, s);
          const q = rotatePoint90(pt(x2, y2), r, s);
          // |dx| and |dy| are kept or swapped; the squared distance in integers is unchanged.
          const before = (x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1);
          const after = (q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y);
          expect(after).toBe(before);
        }),
        RUNS,
      );
    });
  });
});
