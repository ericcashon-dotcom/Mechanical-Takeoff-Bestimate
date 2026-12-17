// Black-box tests of src/core/scale.ts, written from the contract only
// (docs/core-notes.md "scale.ts", clarifications C32 to C34, and the TSDoc).
//
// Feet per pixel is the one number that converts everything on a sheet, so
// every expectation here is a literal worked out by hand or arithmetic written
// out in the test. Where a boundary depends on floating-point rounding, the
// test first evaluates the documented formula itself and asserts which side of
// the boundary the input is on (a "guard"), so the expectation is not a guess.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MIN_CALIBRATION_BASELINE_PX,
  SHORT_BASELINE_PX,
  STANDARD_PAPER_SCALES,
  STANDARD_SCALE_TOLERANCE_PCT,
  calibrationBaselineWarning,
  describePaperScale,
  feetPerPixel,
  sheetFeetPerPixel,
} from '../../../src/core/index';
import type { Calibration, PaperScaleKind, Sheet } from '../../../src/core/index';
import { ID, T_CALIBRATED, baseDoc, deepFreeze, expectClose, expectCoreError, expectNoNegativeZero } from './helpers';

const RUNS = { seed: 20261217, numRuns: 500 };
const APPROX = '\u2248'; // the "almost equal" sign that starts every description

/** A calibration between two points with a stated distance; the other fields are valid filler. */
function cal(ax: number, ay: number, bx: number, by: number, distanceFt: number): Calibration {
  return { a: { x: ax, y: ay }, b: { x: bx, y: by }, distanceFt, enteredText: 'typed', calibratedAt: T_CALIBRATED };
}

// The standard scales as the contract lists them (docs/core-notes.md "scale.ts"): the twelve
// architectural scales from largest to smallest, then the seven engineering scales. Each row also
// states the feet one paper inch stands for, as a fraction num/den, for building calibrations.
interface Row {
  readonly label: string;
  readonly kind: PaperScaleKind;
  readonly inchesPerFoot: number;
  /** Feet per paper inch = num / den. */
  readonly num: number;
  readonly den: number;
}
const EXPECTED_SCALES: readonly Row[] = [
  { label: `3" = 1'-0"`, kind: 'architectural', inchesPerFoot: 3, num: 1, den: 3 },
  { label: `1-1/2" = 1'-0"`, kind: 'architectural', inchesPerFoot: 1.5, num: 2, den: 3 },
  { label: `1" = 1'-0"`, kind: 'architectural', inchesPerFoot: 1, num: 1, den: 1 },
  { label: `3/4" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.75, num: 4, den: 3 },
  { label: `1/2" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.5, num: 2, den: 1 },
  { label: `3/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.375, num: 8, den: 3 },
  { label: `1/4" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.25, num: 4, den: 1 },
  { label: `3/16" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.1875, num: 16, den: 3 },
  { label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125, num: 8, den: 1 },
  { label: `3/32" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.09375, num: 32, den: 3 },
  { label: `1/16" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.0625, num: 16, den: 1 },
  { label: `1/32" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.03125, num: 32, den: 1 },
  { label: `1" = 10'`, kind: 'engineering', inchesPerFoot: 1 / 10, num: 10, den: 1 },
  { label: `1" = 20'`, kind: 'engineering', inchesPerFoot: 1 / 20, num: 20, den: 1 },
  { label: `1" = 30'`, kind: 'engineering', inchesPerFoot: 1 / 30, num: 30, den: 1 },
  { label: `1" = 40'`, kind: 'engineering', inchesPerFoot: 1 / 40, num: 40, den: 1 },
  { label: `1" = 50'`, kind: 'engineering', inchesPerFoot: 1 / 50, num: 50, den: 1 },
  { label: `1" = 60'`, kind: 'engineering', inchesPerFoot: 1 / 60, num: 60, den: 1 },
  { label: `1" = 100'`, kind: 'engineering', inchesPerFoot: 1 / 100, num: 100, den: 1 },
];

/** The documented selection of the nearest standard scale, written out independently over the table above. */
function nearestByTheBook(inchesPerFoot: number): Row {
  let best: Row | undefined;
  let bestRel = Infinity;
  for (const s of EXPECTED_SCALES) {
    const rel = Math.abs(inchesPerFoot - s.inchesPerFoot) / s.inchesPerFoot;
    if (rel < bestRel) {
      // strictly smaller only: on a tie the earlier entry stays
      best = s;
      bestRel = rel;
    }
  }
  if (best === undefined) throw new Error('test bug: empty table');
  return best;
}

// ---------------------------------------------------------------------------
// Constants and the table
// ---------------------------------------------------------------------------

describe('scale constants', () => {
  it('have the documented values', () => {
    expect(MIN_CALIBRATION_BASELINE_PX).toBe(1);
    expect(SHORT_BASELINE_PX).toBe(200);
    expect(STANDARD_SCALE_TOLERANCE_PCT).toBe(2);
  });
});

describe('STANDARD_PAPER_SCALES', () => {
  it('lists twelve architectural scales, then seven engineering scales', () => {
    expect(STANDARD_PAPER_SCALES).toHaveLength(19);
    expect(STANDARD_PAPER_SCALES.map((s) => s.kind)).toEqual([
      ...Array.from({ length: 12 }, () => 'architectural'),
      ...Array.from({ length: 7 }, () => 'engineering'),
    ]);
  });

  it('has the documented scales with exact inches per foot, each family from largest to smallest', () => {
    expect(STANDARD_PAPER_SCALES.map((s) => s.inchesPerFoot)).toEqual([
      3,
      1.5,
      1,
      0.75,
      0.5,
      0.375,
      0.25,
      0.1875,
      0.125,
      0.09375,
      0.0625,
      0.03125,
      1 / 10,
      1 / 20,
      1 / 30,
      1 / 40,
      1 / 50,
      1 / 60,
      1 / 100,
    ]);
  });

  it('writes the labels the way the contract shows them', () => {
    // The three labels the contract spells out:
    expect(STANDARD_PAPER_SCALES[8]?.label).toBe(`1/8" = 1'-0"`);
    expect(STANDARD_PAPER_SCALES[1]?.label).toBe(`1-1/2" = 1'-0"`);
    expect(STANDARD_PAPER_SCALES[13]?.label).toBe(`1" = 20'`);
    // The other sixteen follow the same two patterns.
    expect(STANDARD_PAPER_SCALES.map((s) => s.label)).toEqual(EXPECTED_SCALES.map((s) => s.label));
  });

  it('has exactly the three documented properties on every entry', () => {
    for (const s of STANDARD_PAPER_SCALES) {
      expect(Object.keys(s).sort()).toEqual(['inchesPerFoot', 'kind', 'label']);
    }
  });
});

// ---------------------------------------------------------------------------
// feetPerPixel
// ---------------------------------------------------------------------------

describe('feetPerPixel', () => {
  it('is the stated distance divided by the pixel distance between the points', () => {
    // 300-400-500 triangle: 100 ft over 500 px.
    expect(feetPerPixel(cal(100, 100, 400, 500, 100))).toBe(0.2);
    // 100 ft over 400 px along x.
    expect(feetPerPixel(cal(0, 0, 400, 0, 100))).toBe(0.25);
    // 40 ft over 1500 px down the sheet.
    expect(feetPerPixel(cal(700, 100, 700, 1600, 40))).toBe(40 / 1500);
    // 40 ft 6 in over 1518.75 px.
    expect(feetPerPixel(cal(0, 0, 1518.75, 0, 40.5))).toBe(40.5 / 1518.75);
    expectClose(feetPerPixel(cal(0, 0, 1518.75, 0, 40.5)), 0.02666666666666667);
    // One pixel is one foot.
    expect(feetPerPixel(cal(10, 20, 10, 30, 10))).toBe(1);
  });

  it('does not depend on which point is a and which is b, or on where the baseline lies', () => {
    expect(feetPerPixel(cal(400, 500, 100, 100, 100))).toBe(0.2);
    expect(feetPerPixel(cal(-100, -100, -400, -500, 100))).toBe(0.2);
    expect(feetPerPixel(cal(10100, 9100, 10400, 9500, 100))).toBe(0.2);
    // any direction: 500 px = 300 across and 400 up the screen
    expect(feetPerPixel(cal(0, 400, 300, 0, 100))).toBe(0.2);
  });

  it('reads only a, b and distanceFt', () => {
    const bare = { a: { x: 100, y: 100 }, b: { x: 400, y: 500 }, distanceFt: 100 };
    expect(feetPerPixel(bare as never)).toBe(0.2);
    const odd = { ...bare, enteredText: '', calibratedAt: 'not a timestamp' };
    expect(feetPerPixel(odd as never)).toBe(0.2);
  });

  it('allows a baseline of exactly 1 px and refuses anything shorter', () => {
    expect(feetPerPixel(cal(10, 10, 11, 10, 0.25))).toBe(0.25);
    expect(feetPerPixel(cal(10, 10, 10, 9, 3))).toBe(3);
    // 10.999999999999998 is the double just below 11: the baseline is 1 px less 1.8e-15.
    expect(10.999999999999998 - 10).toBeLessThan(1);
    expectCoreError(() => feetPerPixel(cal(10, 10, 10.999999999999998, 10, 0.25)), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => feetPerPixel(cal(100, 100, 100.5, 100, 100)), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => feetPerPixel(cal(100, 100, 100.6, 100.6, 100)), 'DEGENERATE_CALIBRATION'); // 0.85 px
    expectCoreError(() => feetPerPixel(cal(100, 100, 100, 100, 100)), 'DEGENERATE_CALIBRATION'); // same point
  });

  it('refuses a distance that is not greater than zero', () => {
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, 0)), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, -0)), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, -100)), 'DEGENERATE_CALIBRATION');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, -1e-300)), 'DEGENERATE_CALIBRATION');
  });

  it('refuses a scale so small that it rounds to zero', () => {
    // The smallest positive double divided by 1000 is 0 in floating point.
    expect(5e-324 / 1000).toBe(0);
    expectCoreError(() => feetPerPixel(cal(0, 0, 1000, 0, 5e-324)), 'DEGENERATE_CALIBRATION');
    // ... while a tiny scale that is still a number is fine.
    expect(feetPerPixel(cal(0, 0, 1000, 0, 1e-300))).toBe(1e-300 / 1000);
  });

  it('throws NON_FINITE for a coordinate or a distance that is not finite, before the other checks', () => {
    expectCoreError(() => feetPerPixel(cal(NaN, 100, 400, 500, 100)), 'NON_FINITE');
    expectCoreError(() => feetPerPixel(cal(100, Infinity, 400, 500, 100)), 'NON_FINITE');
    expectCoreError(() => feetPerPixel(cal(100, 100, -Infinity, 500, 100)), 'NON_FINITE');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, NaN, 100)), 'NON_FINITE');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, NaN)), 'NON_FINITE');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, Infinity)), 'NON_FINITE');
    // not finite AND degenerate: finite is checked first
    expectCoreError(() => feetPerPixel(cal(100, 100, 100.5, 100, NaN)), 'NON_FINITE');
    expectCoreError(() => feetPerPixel(cal(100, 100, 400, 500, -Infinity)), 'NON_FINITE');
  });

  it('throws NON_FINITE when the distance between the points overflows', () => {
    expectCoreError(() => feetPerPixel(cal(-1e308, 0, 1e308, 0, 100)), 'NON_FINITE');
  });

  it('does not modify the calibration', () => {
    const frozen = deepFreeze(cal(100, 100, 400, 500, 100));
    expect(feetPerPixel(frozen)).toBe(0.2);
  });

  it('is always a finite number above zero (property)', () => {
    const coord = fc.integer({ min: -20000, max: 20000 });
    fc.assert(
      fc.property(coord, coord, coord, coord, fc.double({ min: 0.001, max: 100000, noNaN: true }), (ax, ay, bx, by, ft) => {
        fc.pre(ax !== bx || ay !== by); // integer points that differ are at least 1 px apart
        const fpp = feetPerPixel(cal(ax, ay, bx, by, ft));
        expect(Number.isFinite(fpp)).toBe(true);
        expect(fpp).toBeGreaterThan(0);
        // the stated distance comes back when the baseline is measured with the result
        expectClose(fpp * Math.hypot(bx - ax, by - ay), ft, 1e-12);
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// sheetFeetPerPixel
// ---------------------------------------------------------------------------

describe('sheetFeetPerPixel', () => {
  it('is null for a sheet that is not calibrated', () => {
    const sheet = baseDoc().sheets[ID.sht3] as Sheet;
    expect(sheet.calibration).toBeNull();
    expect(sheetFeetPerPixel(sheet)).toBeNull();
  });

  it('is the feet per pixel of the calibration otherwise', () => {
    const doc = baseDoc();
    expect(sheetFeetPerPixel(doc.sheets[ID.sht1] as Sheet)).toBe(0.2); // 100 ft over 500 px
    expect(sheetFeetPerPixel(doc.sheets[ID.sht2] as Sheet)).toBe(0.25); // 100 ft over 400 px
  });

  it('does not depend on the rotation of the sheet', () => {
    const doc = baseDoc();
    const sheet = doc.sheets[ID.sht1];
    if (sheet === undefined) throw new Error('fixture');
    for (const rotation of [0, 90, 180, 270] as const) {
      sheet.rotation = rotation;
      expect(sheetFeetPerPixel(sheet)).toBe(0.2);
    }
  });

  it('throws as feetPerPixel does for a calibration that breaks the rules', () => {
    const doc = baseDoc();
    const sheet = doc.sheets[ID.sht1];
    if (sheet === undefined || sheet.calibration === null) throw new Error('fixture');
    sheet.calibration.distanceFt = 0;
    expectCoreError(() => sheetFeetPerPixel(sheet), 'DEGENERATE_CALIBRATION');
    sheet.calibration.distanceFt = NaN;
    expectCoreError(() => sheetFeetPerPixel(sheet), 'NON_FINITE');
    sheet.calibration.distanceFt = 100;
    sheet.calibration.b = { x: 100.5, y: 100 };
    expectCoreError(() => sheetFeetPerPixel(sheet), 'DEGENERATE_CALIBRATION');
  });

  it('does not modify the sheet', () => {
    const sheet = deepFreeze(baseDoc().sheets[ID.sht1] as Sheet);
    expect(sheetFeetPerPixel(sheet)).toBe(0.2);
  });
});

// ---------------------------------------------------------------------------
// describePaperScale
// ---------------------------------------------------------------------------

describe('describePaperScale', () => {
  it('matches the documented example in full', () => {
    // 8 ft per paper inch at 300 px per inch: (8 / 300) * 300 is exactly 8, and 1 / 8 is 0.125.
    expect((8 / 300) * 300).toBe(8);
    expect(describePaperScale(8 / 300, 300)).toStrictEqual({
      inchesPerFoot: 0.125,
      nearest: { label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 },
      deviationPct: 0,
      isStandard: true,
      text: `${APPROX} 1/8" = 1'-0"`,
    });
  });

  it('matches the other documented examples', () => {
    expect(describePaperScale(20 / 200, 200).text).toBe(`${APPROX} 1" = 20'`);

    const nearly = describePaperScale((1 / 37.5) * 1.015, 300); // 1.5 % off 1/8"
    expectClose(nearly.deviationPct, -1.477832512315258, 1e-9);
    expect(nearly.isStandard).toBe(true);
    expect(nearly.text).toBe(`${APPROX} 1/8" = 1'-0"`);
    expect(nearly.nearest).toStrictEqual({ label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 });

    const odd = describePaperScale(9.31 / 300, 300);
    expectClose(odd.inchesPerFoot, 0.10741138560687433);
    expect(odd.nearest).toStrictEqual({ label: `1" = 10'`, kind: 'engineering', inchesPerFoot: 0.1 });
    expectClose(odd.deviationPct, 7.411385606874321, 1e-9);
    expect(odd.isStandard).toBe(false);
    expect(odd.text).toBe(`${APPROX} 1" = 9.31 ft (not a standard scale)`);
  });

  it('starts the text with U+2248 and one space', () => {
    const text = describePaperScale(8 / 300, 300).text;
    expect(text.codePointAt(0)).toBe(0x2248);
    expect(text.slice(1, 2)).toBe(' ');
    expect(text.slice(2)).toBe(`1/8" = 1'-0"`);
  });

  describe('recognises every standard scale from an exact calibration', () => {
    // A 300 px-per-inch raster. The calibration baseline is 3000 px = 10 paper inches, and the user
    // types the distance those 10 inches stand for at the given scale: 10 * num / den feet.
    for (const s of EXPECTED_SCALES) {
      it(s.label, () => {
        const distanceFt = (10 * s.num) / s.den;
        const fpp = feetPerPixel(cal(1000, 2000, 4000, 2000, distanceFt));
        expectClose(fpp, distanceFt / 3000);
        const d = describePaperScale(fpp, 300);
        expect(d.nearest).toStrictEqual({ label: s.label, kind: s.kind, inchesPerFoot: s.inchesPerFoot });
        expect(d.isStandard).toBe(true);
        expect(d.text).toBe(`${APPROX} ${s.label}`);
        expectClose(d.inchesPerFoot, s.inchesPerFoot);
        expect(Math.abs(d.deviationPct)).toBeLessThan(1e-9);
        expectNoNegativeZero(d);
      });
    }
  });

  it('gives the same name at any scan resolution', () => {
    // 1/4" = 1'-0" is 4 ft per paper inch: 4 ft over 200 px at 200 ppi, over 150 px at 150 ppi, and so on.
    for (const ppi of [72, 96, 150, 200, 300, 400, 600, 1200]) {
      const d = describePaperScale(4 / ppi, ppi);
      expect(d.text, `${ppi} ppi`).toBe(`${APPROX} 1/4" = 1'-0"`);
      expectClose(d.inchesPerFoot, 0.25);
    }
    // 1" = 40' at 400 ppi: 40 ft over 400 px, i.e. 0.1 ft per pixel.
    expect(describePaperScale(0.1, 400).text).toBe(`${APPROX} 1" = 40'`);
  });

  it('names a half-size print by the scale it now has: 1/8" printed at 50 % is 1/16"', () => {
    // Full size, 1/8" = 1'-0": a 40 ft dimension is 5 paper inches, 1500 px at 300 ppi.
    const full = describePaperScale(feetPerPixel(cal(0, 0, 1500, 0, 40)), 300);
    expect(full.text).toBe(`${APPROX} 1/8" = 1'-0"`);
    // The same sheet printed at half size and scanned at 300 ppi: the dimension is 2.5 in, 750 px.
    const fpp = feetPerPixel(cal(0, 0, 750, 0, 40));
    expect(fpp * 300).toBe(16); // 16 ft per paper inch
    const half = describePaperScale(fpp, 300);
    expect(half).toStrictEqual({
      inchesPerFoot: 0.0625,
      nearest: { label: `1/16" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.0625 },
      deviationPct: 0,
      isStandard: true,
      text: `${APPROX} 1/16" = 1'-0"`,
    });
    // And 1/4" at half size is 1/8".
    expect(describePaperScale(8 / 300, 300).text).toBe(`${APPROX} 1/8" = 1'-0"`);
    // 1" = 20' at half size is 1" = 40'.
    expect(describePaperScale(40 / 300, 300).text).toBe(`${APPROX} 1" = 40'`);
  });

  describe('the 2 percent boundary', () => {
    // deviationPct = (inchesPerFoot - 0.125) / 0.125 * 100 for scales near 1/8" = 1'-0".
    const deviationFrom = (feetPerPx: number, ppi: number, standard: number): number =>
      ((1 / (feetPerPx * ppi) - standard) / standard) * 100;

    it('is standard just inside +2 % and not standard just outside', () => {
      // Two neighbouring doubles for feet per pixel; the documented formula puts them on either side of 2.
      const inside = 0.026143790849673207;
      const outside = 0.026143790849673203;
      expect(deviationFrom(inside, 300, 0.125)).toBeLessThanOrEqual(2);
      expect(deviationFrom(inside, 300, 0.125)).toBeGreaterThan(1.99999999);
      expect(deviationFrom(outside, 300, 0.125)).toBeGreaterThan(2);
      expect(deviationFrom(outside, 300, 0.125)).toBeLessThan(2.00000001);

      const a = describePaperScale(inside, 300);
      expect(a.isStandard).toBe(true);
      expect(a.text).toBe(`${APPROX} 1/8" = 1'-0"`);
      expectClose(a.deviationPct, 2, 1e-9);

      const b = describePaperScale(outside, 300);
      expect(b.isStandard).toBe(false);
      expect(b.nearest.label).toBe(`1/8" = 1'-0"`);
      expectClose(b.deviationPct, 2, 1e-9);
      // 8 / 1.02 = 7.843... ft per paper inch
      expect(b.text).toBe(`${APPROX} 1" = 7.84 ft (not a standard scale)`);
    });

    it('is standard just inside -2 % and not standard just outside', () => {
      const inside = 0.02721088435374149;
      const outside = 0.027210884353741496;
      expect(deviationFrom(inside, 300, 0.125)).toBeGreaterThanOrEqual(-2);
      expect(deviationFrom(inside, 300, 0.125)).toBeLessThan(-1.99999999);
      expect(deviationFrom(outside, 300, 0.125)).toBeLessThan(-2);
      expect(deviationFrom(outside, 300, 0.125)).toBeGreaterThan(-2.00000001);

      const a = describePaperScale(inside, 300);
      expect(a.isStandard).toBe(true);
      expect(a.text).toBe(`${APPROX} 1/8" = 1'-0"`);
      expectClose(a.deviationPct, -2, 1e-9);

      const b = describePaperScale(outside, 300);
      expect(b.isStandard).toBe(false);
      expect(b.nearest.label).toBe(`1/8" = 1'-0"`);
      expectClose(b.deviationPct, -2, 1e-9);
      // 8 / 0.98 = 8.163... ft per paper inch
      expect(b.text).toBe(`${APPROX} 1" = 8.16 ft (not a standard scale)`);
    });

    it('measures the 2 % against the standard scale, not against the measured one', () => {
      // 7.85 ft per inch: inches per foot 0.127389, +1.91 % of 0.125: standard.
      const p191 = describePaperScale(7.85 / 300, 300);
      expectClose(p191.deviationPct, ((1 / 7.85 - 0.125) / 0.125) * 100, 1e-9);
      expect(p191.deviationPct).toBeGreaterThan(1.9);
      expect(p191.isStandard).toBe(true);
      // 7.84 ft per inch: +2.04 %: not standard (it would be 2.0 % if measured against the actual scale).
      const p204 = describePaperScale(7.84 / 300, 300);
      expect(p204.deviationPct).toBeGreaterThan(2.04);
      expect(p204.deviationPct).toBeLessThan(2.05);
      expect(p204.isStandard).toBe(false);
      expect(p204.text).toBe(`${APPROX} 1" = 7.84 ft (not a standard scale)`);
      // 8.16 ft per inch: -1.96 %: standard (it would be -2.0 % if measured against the actual scale).
      const m196 = describePaperScale(8.16 / 300, 300);
      expect(m196.deviationPct).toBeLessThan(-1.96);
      expect(m196.deviationPct).toBeGreaterThan(-1.97);
      expect(m196.isStandard).toBe(true);
      expect(m196.text).toBe(`${APPROX} 1/8" = 1'-0"`);
      // 8.17 ft per inch: -2.08 %: not standard.
      const m208 = describePaperScale(8.17 / 300, 300);
      expect(m208.deviationPct).toBeLessThan(-2.08);
      expect(m208.isStandard).toBe(false);
      expect(m208.text).toBe(`${APPROX} 1" = 8.17 ft (not a standard scale)`);
    });

    it('applies the same 2 % to an engineering scale', () => {
      // 1" = 20' at 200 ppi. 19.7 ft per inch is +1.52 %, 19.5 is +2.56 %, 20.3 is -1.48 %, 20.5 is -2.44 %.
      expect(describePaperScale(19.7 / 200, 200).text).toBe(`${APPROX} 1" = 20'`);
      expect(describePaperScale(19.5 / 200, 200).text).toBe(`${APPROX} 1" = 19.50 ft (not a standard scale)`);
      expect(describePaperScale(20.3 / 200, 200).text).toBe(`${APPROX} 1" = 20'`);
      expect(describePaperScale(20.5 / 200, 200).text).toBe(`${APPROX} 1" = 20.50 ft (not a standard scale)`);
    });
  });

  describe('the sign of the deviation', () => {
    it('is positive when the measured scale is larger than the standard one', () => {
      // Fewer feet per inch = a larger drawing. 7.9 ft per inch against 8.
      const larger = describePaperScale(7.9 / 300, 300);
      expect(larger.nearest.label).toBe(`1/8" = 1'-0"`);
      expect(larger.deviationPct).toBeGreaterThan(0);
      expectClose(larger.deviationPct, ((1 / 7.9 - 0.125) / 0.125) * 100, 1e-9); // +1.27
      const smaller = describePaperScale(8.1 / 300, 300);
      expect(smaller.deviationPct).toBeLessThan(0);
      expectClose(smaller.deviationPct, ((1 / 8.1 - 0.125) / 0.125) * 100, 1e-9); // -1.23
    });
  });

  describe('a scale that is not standard', () => {
    it('is written as feet per paper inch to two decimals', () => {
      // 12 ft per inch: inches per foot 0.08333; 3/32" (0.09375) is 11.1 % away, 1" = 10' is 16.7 % away.
      const twelve = describePaperScale(12, 1);
      expect(twelve.nearest).toStrictEqual({ label: `3/32" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.09375 });
      expect(twelve.isStandard).toBe(false);
      expectClose(twelve.deviationPct, -11.111111111111116, 1e-9);
      expect(twelve.text).toBe(`${APPROX} 1" = 12.00 ft (not a standard scale)`);
      expectClose(twelve.inchesPerFoot, 1 / 12);
    });

    it('rounds the feet the way formatDecimalFeet does (halves away from zero on the decimal numeral)', () => {
      // 1.255 ft per inch: the double is just under 1.255 (toFixed(2) would say 1.25), the text says 1.26.
      // inches per foot 0.7968: 3/4" is 6.2 % away, 1" is 20 % away.
      const d = describePaperScale(1.255, 1);
      expect(d.nearest.label).toBe(`3/4" = 1'-0"`);
      expect(d.isStandard).toBe(false);
      expectClose(d.deviationPct, 6.241699867197884, 1e-9);
      expect(d.text).toBe(`${APPROX} 1" = 1.26 ft (not a standard scale)`);
    });

    it('handles very large and very small drawings', () => {
      // 0.0003 ft per paper inch: larger than full size by far. Nearest is the largest standard scale.
      const huge = describePaperScale(0.000001, 300);
      expect(huge.nearest.label).toBe(`3" = 1'-0"`);
      expect(huge.isStandard).toBe(false);
      expect(huge.deviationPct).toBeGreaterThan(100);
      expect(huge.text).toBe(`${APPROX} 1" = 0.00 ft (not a standard scale)`);
      // 5000 ft per paper inch: a site plan far beyond 1" = 100'.
      const tiny = describePaperScale(5000 / 300, 300);
      expect(tiny.nearest.label).toBe(`1" = 100'`);
      expect(tiny.isStandard).toBe(false);
      expectClose(tiny.deviationPct, -98, 1e-9); // (1/5000 - 1/100) / (1/100) * 100
      expect(tiny.text).toBe(`${APPROX} 1" = 5000.00 ft (not a standard scale)`);
    });

    it('can be written up to 1e12 ft per paper inch, and not above', () => {
      const d = describePaperScale(1e12, 1);
      expect(d.nearest.label).toBe(`1" = 100'`);
      expect(d.text).toBe(`${APPROX} 1" = 1000000000000.00 ft (not a standard scale)`);
      expectCoreError(() => describePaperScale(1e13, 1), 'INVALID_ARGUMENT');
      expectCoreError(() => describePaperScale(1e12 + 1, 1), 'INVALID_ARGUMENT');
    });
  });

  describe('nearest scale and ties', () => {
    it('picks by relative difference', () => {
      // Half-way in inches per foot between 1/4" (0.25) and 3/16" (0.1875) is 0.21875. That is 12.5 % from
      // 0.25 but 16.7 % from 0.1875, so 1/4" is the nearest; absolute difference would call it a tie.
      const mid = describePaperScale(1 / 0.21875, 1);
      expectClose(mid.inchesPerFoot, 0.21875);
      expect(mid.nearest.label).toBe(`1/4" = 1'-0"`);
      expectClose(mid.deviationPct, -12.5, 1e-9);
      // 0.21 inches per foot: 16 % from 0.25, 12 % from 0.1875: now 3/16" is nearer.
      const lower = describePaperScale(1 / 0.21, 1);
      expect(lower.nearest.label).toBe(`3/16" = 1'-0"`);
      expectClose(lower.deviationPct, 12, 1e-9);
    });

    it('gives an exact tie to the entry that comes first in the table', () => {
      // 0.5 ft per paper inch is 2 inches per foot: exactly one third away from both 3" and 1-1/2".
      // |2 - 3| / 3 and |2 - 1.5| / 1.5 are the same double, so this is a true tie; 3" comes first.
      expect(Math.abs(2 - 3) / 3).toBe(Math.abs(2 - 1.5) / 1.5);
      for (const [feetPerPx, ppi] of [
        [0.5, 1],
        [0.25, 2],
        [0.0025, 200],
      ] as const) {
        expect(1 / (feetPerPx * ppi)).toBe(2);
        const d = describePaperScale(feetPerPx, ppi);
        expect(d.inchesPerFoot).toBe(2);
        expect(d.nearest).toStrictEqual({ label: `3" = 1'-0"`, kind: 'architectural', inchesPerFoot: 3 });
        expectClose(d.deviationPct, -100 / 3, 1e-9);
        expect(d.isStandard).toBe(false);
        expect(d.text).toBe(`${APPROX} 1" = 0.50 ft (not a standard scale)`);
      }
    });

    it('chooses between an architectural and an engineering neighbour by the smaller relative difference', () => {
      // Around 9 ft per paper inch (1/9 = 0.111 inches per foot) 1/8" and 1" = 10' are about equally far.
      // 8.99 ft: 11.01 % from 1/8", 11.23 % from 1" = 10'.
      const a = describePaperScale(8.99, 1);
      expect(a.nearest.label).toBe(`1/8" = 1'-0"`);
      expect(a.deviationPct).toBeLessThan(0);
      // 9.01 ft: 11.21 % from 1/8", 10.99 % from 1" = 10'.
      const b = describePaperScale(9.01, 1);
      expect(b.nearest.label).toBe(`1" = 10'`);
      expect(b.deviationPct).toBeGreaterThan(0);
      // Exactly 9 ft: in exact arithmetic both are 1/9 away. In doubles, evaluated as documented, the
      // engineering scale is nearer by a hair, so this is not a tie and 1" = 10' is the answer.
      const ipf = 1 / 9;
      const relArch = Math.abs(ipf - 0.125) / 0.125;
      const relEng = Math.abs(ipf - 0.1) / 0.1;
      expect(relEng).toBeLessThan(relArch);
      const c = describePaperScale(9, 1);
      expect(c.nearest.label).toBe(`1" = 10'`);
      expect(c.text).toBe(`${APPROX} 1" = 9.00 ft (not a standard scale)`);
    });
  });

  describe('refuses', () => {
    it('an argument that is not finite: NON_FINITE', () => {
      expectCoreError(() => describePaperScale(NaN, 300), 'NON_FINITE');
      expectCoreError(() => describePaperScale(0.02, NaN), 'NON_FINITE');
      expectCoreError(() => describePaperScale(Infinity, 300), 'NON_FINITE');
      expectCoreError(() => describePaperScale(0.02, -Infinity), 'NON_FINITE');
      // finite is checked before "greater than 0"
      expectCoreError(() => describePaperScale(NaN, -1), 'NON_FINITE');
      expectCoreError(() => describePaperScale(-1, NaN), 'NON_FINITE');
    });

    it('an argument that is not greater than zero: INVALID_ARGUMENT', () => {
      expectCoreError(() => describePaperScale(0, 300), 'INVALID_ARGUMENT');
      expectCoreError(() => describePaperScale(-0.02, 300), 'INVALID_ARGUMENT');
      expectCoreError(() => describePaperScale(0.02, 0), 'INVALID_ARGUMENT');
      expectCoreError(() => describePaperScale(0.02, -300), 'INVALID_ARGUMENT');
    });

    it('a product that overflows or rounds to zero: NON_FINITE', () => {
      expect(1e200 * 1e200).toBe(Infinity);
      expectCoreError(() => describePaperScale(1e200, 1e200), 'NON_FINITE');
      expect(1e-200 * 1e-200).toBe(0);
      expectCoreError(() => describePaperScale(1e-200, 1e-200), 'NON_FINITE');
    });
  });

  it('returns a new object each time', () => {
    const first = describePaperScale(8 / 300, 300);
    const second = describePaperScale(8 / 300, 300);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
  });

  it('agrees with the documented formula for any calibration (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.0005, max: 2, noNaN: true }),
        fc.constantFrom(72, 96, 100, 150, 200, 300, 400, 600),
        (feetPerPx, ppi) => {
          const feetPerPaperInch = feetPerPx * ppi;
          const inchesPerFoot = 1 / feetPerPaperInch;
          const want = nearestByTheBook(inchesPerFoot);
          const deviation = ((inchesPerFoot - want.inchesPerFoot) / want.inchesPerFoot) * 100;
          // Leave out inputs within a hair of a decision boundary; they are tested by hand above.
          fc.pre(Math.abs(Math.abs(deviation) - 2) > 1e-6);
          const hundredths = feetPerPaperInch * 100;
          fc.pre(Math.abs(hundredths - Math.floor(hundredths) - 0.5) > 1e-6);

          const d = describePaperScale(feetPerPx, ppi);
          expect(Object.keys(d).sort()).toEqual(['deviationPct', 'inchesPerFoot', 'isStandard', 'nearest', 'text']);
          expect(d.inchesPerFoot).toBe(inchesPerFoot);
          expect(d.nearest).toStrictEqual({ label: want.label, kind: want.kind, inchesPerFoot: want.inchesPerFoot });
          expectClose(d.deviationPct, deviation, 1e-9, 1e-12);
          expect(d.isStandard).toBe(Math.abs(deviation) <= 2);
          if (Math.abs(deviation) <= 2) {
            expect(d.text).toBe(`${APPROX} ${want.label}`);
          } else {
            // Away from a rounding boundary, two decimals are two decimals however they are rounded.
            expect(d.text).toBe(`${APPROX} 1" = ${feetPerPaperInch.toFixed(2)} ft (not a standard scale)`);
          }
          expectNoNegativeZero(d);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// calibrationBaselineWarning
// ---------------------------------------------------------------------------

describe('calibrationBaselineWarning', () => {
  it('warns below 200 px and not at 200 px or above', () => {
    expect(calibrationBaselineWarning(cal(0, 0, 199.9, 0, 10))).toBe(true);
    expect(calibrationBaselineWarning(cal(0, 0, 200, 0, 10))).toBe(false);
    expect(calibrationBaselineWarning(cal(0, 0, 120, 160, 10))).toBe(false); // 3-4-5 times 40: exactly 200 px
    expect(calibrationBaselineWarning(cal(0, 0, 200.1, 0, 10))).toBe(false);
    expect(calibrationBaselineWarning(cal(0, 0, 3000, 0, 10))).toBe(false);
    expect(calibrationBaselineWarning(cal(0, 0, 50, 0, 10))).toBe(true);
  });

  it('draws the line exactly at 200 px: the doubles on either side', () => {
    // 199.99999999999997 and 200.00000000000003 are the neighbours of 200.
    expect(199.99999999999997).toBeLessThan(200);
    expect(200.00000000000003).toBeGreaterThan(200);
    expect(calibrationBaselineWarning(cal(0, 0, 199.99999999999997, 0, 10))).toBe(true);
    expect(calibrationBaselineWarning(cal(0, 0, 0, 200.00000000000003, 10))).toBe(false);
    // vertical, reversed and offset baselines of exactly 200 px
    expect(calibrationBaselineWarning(cal(500, 700, 500, 500, 10))).toBe(false);
    expect(calibrationBaselineWarning(cal(-100, 0, 100, 0, 10))).toBe(false);
    expect(calibrationBaselineWarning(cal(-100, 0, 99, 0, 10))).toBe(true);
  });

  it('measures the straight-line distance, not the larger of dx and dy', () => {
    // dx = dy = 150: 212 px on the diagonal: no warning.
    expect(calibrationBaselineWarning(cal(0, 0, 150, 150, 10))).toBe(false);
    // dx = dy = 141: 199.4 px: warning.
    expect(calibrationBaselineWarning(cal(0, 0, 141, 141, 10))).toBe(true);
    // dx = 199, dy = 21: 200.1 px: no warning although both are under 200.
    expect(calibrationBaselineWarning(cal(0, 0, 199, 21, 10))).toBe(false);
  });

  it('simply warns for a degenerate baseline', () => {
    expect(calibrationBaselineWarning(cal(100, 100, 100, 100, 10))).toBe(true);
    expect(calibrationBaselineWarning(cal(100, 100, 100.5, 100, 10))).toBe(true);
  });

  it('reads only a and b', () => {
    expect(calibrationBaselineWarning(cal(0, 0, 150, 0, NaN))).toBe(true);
    expect(calibrationBaselineWarning(cal(0, 0, 250, 0, -5))).toBe(false);
    expect(calibrationBaselineWarning({ a: { x: 0, y: 0 }, b: { x: 250, y: 0 } } as never)).toBe(false);
  });

  it('does not depend on the stated distance', () => {
    expect(calibrationBaselineWarning(cal(0, 0, 150, 0, 100000))).toBe(true);
    expect(calibrationBaselineWarning(cal(0, 0, 250, 0, 0.001))).toBe(false);
  });

  it('throws NON_FINITE for a coordinate that is not finite', () => {
    expectCoreError(() => calibrationBaselineWarning(cal(NaN, 0, 250, 0, 10)), 'NON_FINITE');
    expectCoreError(() => calibrationBaselineWarning(cal(0, Infinity, 250, 0, 10)), 'NON_FINITE');
    expectCoreError(() => calibrationBaselineWarning(cal(0, 0, -Infinity, 0, 10)), 'NON_FINITE');
    expectCoreError(() => calibrationBaselineWarning(cal(0, 0, 250, NaN, 10)), 'NON_FINITE');
  });

  it('does not modify the calibration', () => {
    const frozen = deepFreeze(cal(0, 0, 150, 0, 10));
    expect(calibrationBaselineWarning(frozen)).toBe(true);
  });
});
