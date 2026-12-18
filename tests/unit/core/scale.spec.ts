// Black-box tests of src/core/scale.ts, written from the contract only
// (docs/core-notes.md "scale.ts", clarifications C32 to C34, C83, C89 and C97,
// the owner decision OD2 at the top of that file, and the TSDoc).
//
// OD2 (2026-12-18): scales are imperial. A scale that is not a standard one is
// named in feet and inches per paper inch, to the nearest inch
// (`≈ 1" = 9'-4" (not a standard scale)`), never in decimal feet, as a ratio
// or in metric units. C33 and C97 give the exact text.
//
// Feet per pixel is the one number that converts everything on a sheet, so
// every expectation here is a literal worked out by hand or arithmetic written
// out in the test. Where a boundary depends on floating-point rounding, the
// test first evaluates the documented formula itself and asserts which side of
// the boundary the input is on (a "guard"), so the expectation is not a guess.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_ERROR_WARN_PCT,
  CLICK_AIM_ERROR_CSS_PX,
  MIN_CALIBRATION_BASELINE_PX,
  SHORT_BASELINE_PX,
  STANDARD_PAPER_SCALES,
  STANDARD_SCALE_TOLERANCE_PCT,
  calibrationPrecision,
  describePaperScale,
  feetPerPixel,
  sheetFeetPerPixel,
} from '../../../src/core/index';
import type { Calibration, PaperScaleKind, Sheet } from '../../../src/core/index';
import { formatFeetInches } from '../../../src/core/index';
import { ID, T_CALIBRATED, baseDoc, deepFreeze, expectClose, expectCoreError, expectNoNegativeZero } from './helpers';

const RUNS = { seed: 20261217, numRuns: 500 };
const APPROX = '\u2248'; // the "almost equal" sign that starts every description

/** A calibration between two points with a stated distance; the other fields are valid filler. */
function cal(ax: number, ay: number, bx: number, by: number, distanceFt: number, aZoom = 1, bZoom = 1): Calibration {
  return { a: { x: ax, y: ay }, b: { x: bx, y: by }, aZoom, bZoom, distanceFt, enteredText: 'typed', calibratedAt: T_CALIBRATED };
}

/**
 * Feet per paper inch written the way OD2 names a non-standard scale: feet and
 * inches to the nearest inch. Written out here independently; callers keep
 * away from an exact half inch, where the direction of rounding would matter.
 */
function feetAndInches(feetPerPaperInch: number): string {
  const inches = Math.round(feetPerPaperInch * 12);
  return `${Math.floor(inches / 12)}'-${inches % 12}"`;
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

/**
 * The documented selection of the nearest standard scale (C109), written out independently over the
 * table above: the comparison is made in real inches per paper inch, where the standard scales are
 * whole numbers (4, 8, 12 ... 384; 120 ... 1200), and on a tie the earlier entry stays.
 */
function nearestByTheBook(feetPerPaperInch: number): Row {
  const realInches = feetPerPaperInch * 12;
  let best: Row | undefined;
  let bestDifference = Infinity;
  for (const s of EXPECTED_SCALES) {
    const difference = Math.abs((12 * s.num) / s.den - realInches);
    if (difference < bestDifference) {
      // strictly smaller only: on a tie the earlier entry stays
      best = s;
      bestDifference = difference;
    }
  }
  if (best === undefined) throw new Error('test bug: empty table');
  return best;
}

/**
 * The documented text of a scale that is not standard (C109): feet and inches per paper inch to the
 * nearest inch, unless that reads exactly like the nearest standard scale's own value; then to the
 * nearest sixteenth of an inch.
 */
function nonStandardTextByTheBook(feetPerPaperInch: number, nearest: { readonly inchesPerFoot: number }): string {
  const toTheInch = formatFeetInches(feetPerPaperInch, { precision: 1 });
  const standardItself = formatFeetInches(1 / nearest.inchesPerFoot, { precision: 1 });
  const shown = toTheInch === standardItself ? formatFeetInches(feetPerPaperInch, { precision: 1 / 16 }) : toTheInch;
  return `${APPROX} 1" = ${shown} (not a standard scale)`;
}

/** What a non-standard text looks like: feet, inches, and a fraction of an inch only in the case of C109. */
const NON_STANDARD_TEXT = /^\u2248 1" = \d+'-(\d|1[01])( (1|3|5|7|9|11|13|15)\/(2|4|8|16))?" \(not a standard scale\)$/;

// ---------------------------------------------------------------------------
// Constants and the table
// ---------------------------------------------------------------------------

describe('scale constants', () => {
  it('have the documented values', () => {
    expect(MIN_CALIBRATION_BASELINE_PX).toBe(1);
    expect(SHORT_BASELINE_PX).toBe(200);
    expect(STANDARD_SCALE_TOLERANCE_PCT).toBe(2);
    expect(CLICK_AIM_ERROR_CSS_PX).toBe(1); // C89, provisional
    expect(CALIBRATION_ERROR_WARN_PCT).toBe(0.25); // C89, provisional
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

  it('gives the same result whatever the zooms are: they never feed a length (C83)', () => {
    const zooms = [0.125, 0.5, 1, 2, 16, 1e-9, 1e9, 5e-324, 1.7976931348623157e308];
    for (const aZoom of zooms) {
      for (const bZoom of zooms) {
        expect(feetPerPixel(cal(100, 100, 400, 500, 100, aZoom, bZoom))).toBe(0.2);
        expect(feetPerPixel(cal(0, 0, 1518.75, 0, 40.5, aZoom, bZoom))).toBe(40.5 / 1518.75);
      }
    }
    // ... also zooms that rule V5 would refuse: this function does not read them at all
    for (const zoom of [0, -1, NaN, Infinity, undefined, 'x']) {
      expect(feetPerPixel({ ...cal(100, 100, 400, 500, 100), aZoom: zoom, bZoom: zoom } as never)).toBe(0.2);
    }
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
    // OD2: 9.31 ft is 111.72 in, 112 in to the nearest inch: 9 ft 4 in (the owner decision's own example)
    expect(odd.text).toBe(`${APPROX} 1" = 9'-4" (not a standard scale)`);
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
      // 8 / 1.02 = 7.843... ft per paper inch = 94.12 in: 7 ft 10 in
      expect(b.text).toBe(`${APPROX} 1" = 7'-10" (not a standard scale)`);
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
      // 8 / 0.98 = 8.163... ft per paper inch = 97.96 in: 8 ft 2 in
      expect(b.text).toBe(`${APPROX} 1" = 8'-2" (not a standard scale)`);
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
      expect(p204.text).toBe(`${APPROX} 1" = 7'-10" (not a standard scale)`); // 94.08 in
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
      expect(m208.text).toBe(`${APPROX} 1" = 8'-2" (not a standard scale)`); // 98.04 in
    });

    it('applies the same 2 % to an engineering scale', () => {
      // 1" = 20' at 200 ppi. 19.7 ft per inch is +1.52 %, 19.5 is +2.56 %, 20.3 is -1.48 %, 20.5 is -2.44 %.
      expect(describePaperScale(19.7 / 200, 200).text).toBe(`${APPROX} 1" = 20'`);
      expect(describePaperScale(19.5 / 200, 200).text).toBe(`${APPROX} 1" = 19'-6" (not a standard scale)`);
      expect(describePaperScale(20.3 / 200, 200).text).toBe(`${APPROX} 1" = 20'`);
      expect(describePaperScale(20.5 / 200, 200).text).toBe(`${APPROX} 1" = 20'-6" (not a standard scale)`);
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
    it('is written as feet and inches per paper inch, to the nearest inch (OD2)', () => {
      // 12 ft per inch: inches per foot 0.08333; 3/32" (0.09375) is 11.1 % away, 1" = 10' is 16.7 % away.
      const twelve = describePaperScale(12, 1);
      expect(twelve.nearest).toStrictEqual({ label: `3/32" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.09375 });
      expect(twelve.isStandard).toBe(false);
      expectClose(twelve.deviationPct, -11.111111111111116, 1e-9);
      expect(twelve.text).toBe(`${APPROX} 1" = 12'-0" (not a standard scale)`);
      expectClose(twelve.inchesPerFoot, 1 / 12);
    });

    it('is the text formatFeetInches gives at a precision of 1 inch, between the documented words', () => {
      // C33: '≈ 1" = ' + formatFeetInches(feetPerPx * pxPerInch, { precision: 1 }) + ' (not a standard scale)'
      for (const [feetPerPx, ppi] of [
        [9.31 / 300, 300],
        [12, 1],
        [0.45 / 96, 96],
        [137.4 / 150, 150],
      ] as const) {
        const d = describePaperScale(feetPerPx, ppi);
        expect(d.isStandard).toBe(false);
        expect(d.text).toBe(`${APPROX} 1" = ${formatFeetInches(feetPerPx * ppi, { precision: 1 })} (not a standard scale)`);
      }
    });

    it('never shows decimal feet: no decimal point and no "ft" in the text (OD2)', () => {
      for (const feetPerPaperInch of [9.31, 7.84, 8.17, 19.5, 20.5, 12, 1.255, 0.0003, 5000, 0.5, 9, 33.333, 0.125, 250.75, 1e9 + 0.5]) {
        const d = describePaperScale(feetPerPaperInch, 1);
        expect(d.isStandard, String(feetPerPaperInch)).toBe(false);
        expect(d.text, d.text).not.toContain('.');
        expect(d.text.toLowerCase(), d.text).not.toContain('ft');
        expect(d.text, d.text).toMatch(/^\u2248 1" = \d+'-(\d|1[01])" \(not a standard scale\)$/);
      }
    });

    it('rounds to the nearest inch, a half inch away from zero, and carries into the feet', () => {
      // 1.255 ft per inch is 15.06 in: 1 ft 3 in.
      // inches per foot 0.7968: 3/4" is 6.2 % away, 1" is 20 % away.
      const d = describePaperScale(1.255, 1);
      expect(d.nearest.label).toBe(`3/4" = 1'-0"`);
      expect(d.isStandard).toBe(false);
      expectClose(d.deviationPct, 6.241699867197884, 1e-9);
      expect(d.text).toBe(`${APPROX} 1" = 1'-3" (not a standard scale)`);
      // exactly 6.5 in per paper inch: (6.5 / 12) * 12 is 6.5 again in floating point, and a half goes up (C25).
      // 1.846 inches per foot is 23 % from 1-1/2" and 38 % from 3": not standard.
      expect((6.5 / 12) * 12).toBe(6.5);
      const half = describePaperScale(6.5 / 12, 1);
      expect(half.isStandard).toBe(false);
      expect(half.text).toBe(`${APPROX} 1" = 0'-7" (not a standard scale)`);
      // 11.99 ft is 143.88 in, 144 in to the nearest inch: the carry goes into the feet (the contract's own example for
      // formatFeetInches). 0.0834 inches per foot is 11 % from 3/32": not standard.
      const carry = describePaperScale(11.99, 1);
      expect(carry.isStandard).toBe(false);
      expect(carry.text).toBe(`${APPROX} 1" = 12'-0" (not a standard scale)`);
      // 9 ft 5.4 in and 9 ft 5.6 in fall on either side of the half inch
      expect(describePaperScale(9 + 5.4 / 12, 1).text).toBe(`${APPROX} 1" = 9'-5" (not a standard scale)`);
      expect(describePaperScale(9 + 5.6 / 12, 1).text).toBe(`${APPROX} 1" = 9'-6" (not a standard scale)`);
    });

    it('handles very large and very small drawings', () => {
      // 0.0003 ft per paper inch: larger than full size by far. Nearest is the largest standard scale.
      const huge = describePaperScale(0.000001, 300);
      expect(huge.nearest.label).toBe(`3" = 1'-0"`);
      expect(huge.isStandard).toBe(false);
      expect(huge.deviationPct).toBeGreaterThan(100);
      expect(huge.text).toBe(`${APPROX} 1" = 0'-0" (not a standard scale)`); // 0.0036 in
      // 5000 ft per paper inch: a site plan far beyond 1" = 100'.
      const tiny = describePaperScale(5000 / 300, 300);
      expect(tiny.nearest.label).toBe(`1" = 100'`);
      expect(tiny.isStandard).toBe(false);
      expectClose(tiny.deviationPct, -98, 1e-9); // (1/5000 - 1/100) / (1/100) * 100
      expect(tiny.text).toBe(`${APPROX} 1" = 5000'-0" (not a standard scale)`);
    });

    it('can be written up to 1e12 ft per paper inch, and not above', () => {
      const d = describePaperScale(1e12, 1);
      expect(d.nearest.label).toBe(`1" = 100'`);
      expect(d.text).toBe(`${APPROX} 1" = 1000000000000'-0" (not a standard scale)`);
      expectCoreError(() => describePaperScale(1e13, 1), 'INVALID_ARGUMENT');
      expectCoreError(() => describePaperScale(1e12 + 1, 1), 'INVALID_ARGUMENT');
    });

    // C97 (the reconciliation of 2026-12-18) spells the OD2 text out. Its own examples, worked by hand:
    it('carries 12.99 ft per paper inch into the feet: 13 ft 0 in, never 12 ft 12 in (C97)', () => {
      // 12.99 ft is 155.88 in, 156 in to the nearest inch: 13 ft exactly.
      // 0.077 inches per foot is 18 % from 3/32" and 23 % from 1/16" and from 1" = 10': not standard.
      const d = describePaperScale(12.99, 1);
      expect(d.isStandard).toBe(false);
      expect(d.nearest.label).toBe(`3/32" = 1'-0"`);
      expect(d.text).toBe(`${APPROX} 1" = 13'-0" (not a standard scale)`);
      expect(d.text).not.toContain(`12'-12"`);
      // the same scale on a 300 px-per-inch scan
      expect(describePaperScale(12.99 / 300, 300).text).toBe(`${APPROX} 1" = 13'-0" (not a standard scale)`);
    });

    it('rounds only the text: a scale about 2.5 % off 1/8" reads 8 ft 3 in while the numbers stay unrounded (C97)', () => {
      // 98.5 in per paper inch is exactly half-way between 8'-2" and 8'-3", and a half goes away from zero (C25).
      // 12 / 98.5 = 0.12183 inches per foot: 2.538 % under 0.125, so 1/8" is the nearest and it is not standard.
      expect((98.5 / 12) * 12).toBe(98.5); // the guard: the product formatFeetInches rounds is exactly 98.5
      const half = describePaperScale(98.5 / 12, 1);
      expect(half.text).toBe(`${APPROX} 1" = 8'-3" (not a standard scale)`);
      expect(half.isStandard).toBe(false);
      expect(half.nearest).toStrictEqual({ label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 });
      expectClose(half.deviationPct, -2.5380710659898478, 1e-9); // (12 / 98.5 - 0.125) / 0.125 * 100
      expectClose(half.inchesPerFoot, 12 / 98.5);
      // the numbers are those of 8 ft 2.5 in, not of the 8 ft 3 in the text shows
      expect(Math.abs(half.inchesPerFoot - 12 / 99)).toBeGreaterThan(5e-4);
      expect(Math.abs(half.deviationPct - ((12 / 99 - 0.125) / 0.125) * 100)).toBeGreaterThan(0.4);

      // 98.6 in on a 300 px-per-inch scan: clear of the half inch, the same 8'-3", 2.637 % under.
      const d = describePaperScale(98.6 / 12 / 300, 300);
      expect(d.text).toBe(`${APPROX} 1" = 8'-3" (not a standard scale)`);
      expectClose(d.deviationPct, -2.636916835699797, 1e-9);
      expectClose(d.inchesPerFoot, 12 / 98.6);
      // and 98.4 in reads 8'-2"
      expect(describePaperScale(98.4 / 12 / 300, 300).text).toBe(`${APPROX} 1" = 8'-2" (not a standard scale)`);
    });

    it('reads 0 ft 0 in below half an inch per paper inch, and 0 ft 1 in from half an inch on (C97)', () => {
      // A drawing more than 24 times life size: the formula is not bent for it, the words are the warning.
      expect((0.5 / 12) * 12).toBe(0.5);
      expect((0.4 / 12) * 12).toBe(0.4);
      const under = describePaperScale(0.4 / 12, 1);
      expect(under.isStandard).toBe(false);
      expect(under.text).toBe(`${APPROX} 1" = 0'-0" (not a standard scale)`);
      expectClose(under.inchesPerFoot, 30); // unrounded: 12 / 0.4
      const at = describePaperScale(0.5 / 12, 1);
      expect(at.isStandard).toBe(false);
      expect(at.text).toBe(`${APPROX} 1" = 0'-1" (not a standard scale)`);
      expect(at.inchesPerFoot).toBe(24);
      expect(describePaperScale(0.49 / 12, 1).text).toBe(`${APPROX} 1" = 0'-0" (not a standard scale)`);
      expect(describePaperScale(0.51 / 12, 1).text).toBe(`${APPROX} 1" = 0'-1" (not a standard scale)`);
    });

    it('names the scale of any calibration by the documented formula, in feet and inches only (property, C97)', () => {
      const labels = new Set(EXPECTED_SCALES.map((s) => s.label));
      const coord = fc.double({ min: 0, max: 14400, noNaN: true });
      let notStandard = 0;
      fc.assert(
        fc.property(
          coord,
          coord,
          coord,
          coord,
          fc.double({ min: 0.01, max: 100000, noNaN: true }),
          fc.constantFrom(72, 96, 150, 200, 300, 400, 600),
          (ax, ay, bx, by, distanceFt, ppi) => {
            const baselinePx = Math.hypot(bx - ax, by - ay);
            fc.pre(baselinePx >= 1);
            // feet per pixel by the documented quotient, and the function under test agrees with it
            const feetPerPx = distanceFt / baselinePx;
            expect(feetPerPixel(cal(ax, ay, bx, by, distanceFt))).toBe(feetPerPx);
            const d = describePaperScale(feetPerPx, ppi);
            if (d.isStandard) {
              expect(labels.has(d.nearest.label)).toBe(true);
              expect(d.text).toBe(`${APPROX} ${d.nearest.label}`);
              expect(Math.abs(d.deviationPct)).toBeLessThanOrEqual(2);
            } else {
              notStandard += 1;
              // C33 / C97 / C109: the whole text, character for character
              expect(d.text).toBe(nonStandardTextByTheBook(feetPerPx * ppi, d.nearest));
              expect(d.text).toMatch(NON_STANDARD_TEXT);
              expect(Math.abs(d.deviationPct)).toBeGreaterThan(2);
            }
            // OD2: never decimal feet, never a ratio, never metric
            expect(d.text).not.toContain('.');
            expect(d.text.toLowerCase()).not.toContain('ft');
            expect(d.text).not.toMatch(/mm|cm|\bm\b|1:\d/i);
          },
        ),
        RUNS,
      );
      expect(notStandard).toBeGreaterThan(100); // the property is not vacuous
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
      // In real inches per paper inch it is 6, and the two scales are 4 and 8: 2 away each, a true
      // tie; 3" comes first.
      expect(Math.abs(4 - 0.5 * 12)).toBe(Math.abs(8 - 0.5 * 12));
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
        expect(d.text).toBe(`${APPROX} 1" = 0'-6" (not a standard scale)`);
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
      // Exactly 9 ft: both are exactly 1/9 away, a tie, and ties go to architectural (C109). (Compared
      // as relative differences in doubles the engineering scale came out nearer by a hair, which is
      // why the comparison is made in real inches per paper inch: 108 is 12 from 96 and 12 from 120.)
      const c = describePaperScale(9, 1);
      expect(c.nearest).toStrictEqual({ label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 });
      expectClose(c.deviationPct, -100 / 9, 1e-12);
      expect(c.isStandard).toBe(false);
      expect(c.text).toBe(`${APPROX} 1" = 9'-0" (not a standard scale)`);
    });

    it('gives a true tie between an architectural and an engineering scale to the architectural one (C109)', () => {
      // 1" = 9' is 1/9 from 1/8" = 1'-0" and from 1" = 10'; 1" = 18' likewise from 1/16" and 1" = 20';
      // 1" = 36' from 1/32" and 1" = 40'.
      const TIES: readonly (readonly [number, string])[] = [
        [9, `1/8" = 1'-0"`],
        [18, `1/16" = 1'-0"`],
        [36, `1/32" = 1'-0"`],
      ];
      for (const [feet, label] of TIES) {
        // as a calibration: so many feet over 300 px on a 300 px-per-inch sheet, and other resolutions
        for (const ppi of [1, 72, 96, 100, 150, 200, 300, 400, 600]) {
          const feetPerPx = feetPerPixel(cal(0, 0, ppi, 0, feet));
          if (feetPerPx * ppi !== feet) continue; // the product must be the exact tie for this to be one
          const d = describePaperScale(feetPerPx, ppi);
          expect(d.nearest.label, `${feet} ft at ${ppi} px/in`).toBe(label);
          expect(d.nearest.kind).toBe('architectural');
          expect(d.deviationPct).toBeLessThan(0);
          expectClose(d.deviationPct, -100 / 9, 1e-12);
          expect(d.isStandard).toBe(false);
        }
        expect(describePaperScale(feetPerPixel(cal(0, 0, 300, 0, feet)), 300).nearest.label).toBe(label);
        // a hair to either side is not a tie
        expect(describePaperScale(feet * (1 - 1e-9), 1).nearest.kind).toBe('architectural');
        expect(describePaperScale(feet * (1 + 1e-9), 1).nearest.kind).toBe('engineering');
      }
    });

    it('gives a true tie inside a family to the larger scale, the earlier entry (C33, C109)', () => {
      // 20 real inches per paper inch is 4 from 3/4" (16) and 4 from 1/2" (24); 15 ft per paper inch
      // (180 in) would tie 1" = 10' and 1" = 20' but 1/16" (192 in) is nearer than both.
      expect((20 / 12) * 12).toBe(20);
      expect(describePaperScale(20 / 12, 1).nearest.label).toBe(`3/4" = 1'-0"`);
      expect((40 / 12) * 12).toBe(40);
      expect(describePaperScale(40 / 12, 1).nearest.label).toBe(`3/8" = 1'-0"`); // 32 and 48
      expect(describePaperScale(15, 1).nearest.label).toBe(`1/16" = 1'-0"`);
      // between two engineering scales with no architectural one nearer: 1" = 80' (960 in) is 240 from
      // 1" = 60' (720) and 240 from 1" = 100' (1200): 1" = 60' is the earlier entry
      expect(describePaperScale(80, 1).nearest.label).toBe(`1" = 60'`);
      expect(describePaperScale(45, 1).nearest.label).toBe(`1" = 40'`); // 540: 60 from 480 and 60 from 600
    });
  });

  describe('a scale that is not standard never reads like the standard scale it is near (C109)', () => {
    /** A scale `pct` percent smaller (in inches per foot) than the standard one, on a 300 px-per-inch sheet. */
    const offBy = (inchesPerFoot: number, pct: number): ReturnType<typeof describePaperScale> =>
      describePaperScale(1 / (inchesPerFoot * (1 + pct / 100)) / 300, 300);

    it('writes the sixteenth of an inch when the nearest inch would be the standard scale\'s own value', () => {
      // 4 % off 1" = 1'-0": 12 / 1.04 = 11.538 in per paper inch. To the nearest inch that is 1'-0",
      // the very value of the scale it is NOT; to the sixteenth it is 11 9/16 (11.5625).
      const four = offBy(1, 4);
      expect(four.isStandard).toBe(false);
      expect(four.nearest.label).toBe(`1" = 1'-0"`);
      expect(four.text).toBe(`${APPROX} 1" = 0'-11 9/16" (not a standard scale)`);
      // 14 % off 3" = 1'-0": 4 / 1.14 = 3.509 in: 3 1/2
      const fourteen = offBy(3, 14);
      expect(fourteen.isStandard).toBe(false);
      expect(fourteen.text).toBe(`${APPROX} 1" = 0'-3 1/2" (not a standard scale)`);
      // 6 % off 1-1/2" (8 in): 7.547 in: 7 9/16.  3 % off 3/4" (16 in): 15.534: 1'-3 9/16".
      // 2.1 % off 1/2" (24 in): 23.506: 1'-11 1/2".
      expect(offBy(1.5, 6).text).toBe(`${APPROX} 1" = 0'-7 9/16" (not a standard scale)`);
      expect(offBy(0.75, 3).text).toBe(`${APPROX} 1" = 1'-3 9/16" (not a standard scale)`);
      expect(offBy(0.5, 2.1).text).toBe(`${APPROX} 1" = 1'-11 1/2" (not a standard scale)`);
      // on the other side: 4 % larger than 1" = 1'-0" in feet per paper inch is 12.48 in: 1'-0 1/2"
      const over = describePaperScale(1.04 / 300, 300);
      expect(over.isStandard).toBe(false);
      expect(over.text).toBe(`${APPROX} 1" = 1'-0 1/2" (not a standard scale)`);
    });

    it('keeps the nearest inch everywhere else, also one inch away from a standard value', () => {
      // 11.4 in per paper inch: 5.3 % off 1" = 1'-0", reads 0'-11": not the standard's own 1'-0"
      expect(describePaperScale(11.4 / 12, 1).text).toBe(`${APPROX} 1" = 0'-11" (not a standard scale)`);
      expect(describePaperScale(12.6 / 12, 1).text).toBe(`${APPROX} 1" = 1'-1" (not a standard scale)`);
      // far from every standard value
      expect(describePaperScale(9.31, 1).text).toBe(`${APPROX} 1" = 9'-4" (not a standard scale)`);
      // 1/8" = 1'-0" is 96 in: half an inch is 0.52 %, well inside the 2 % that counts as standard, so
      // a non-standard scale near it never rounds to 8'-0"
      expect(describePaperScale(8.17, 1).text).toBe(`${APPROX} 1" = 8'-2" (not a standard scale)`);
    });

    it('for no calibration at all is the text the one the nearest standard scale itself would get (property)', () => {
      let sixteenths = 0;
      const check = (feetPerPaperInch: number): void => {
        const d = describePaperScale(feetPerPaperInch, 1);
        if (d.isStandard) return;
        const own = `${APPROX} 1" = ${formatFeetInches(1 / d.nearest.inchesPerFoot, { precision: 1 })} (not a standard scale)`;
        expect(d.text, String(feetPerPaperInch)).not.toBe(own);
        expect(d.text).toBe(nonStandardTextByTheBook(feetPerPaperInch, d.nearest));
        expect(d.text).toMatch(NON_STANDARD_TEXT);
        expect(d.text).not.toContain('.');
        expect(d.text.toLowerCase()).not.toContain('ft');
        if (/\//.test(d.text.slice(0, d.text.indexOf('(')).replace('1" =', ''))) sixteenths += 1;
      };
      // a sweep through the five windows the review measured, in steps of 0.01 %, both sides
      for (const row of EXPECTED_SCALES) {
        const standardFeet = row.num / row.den;
        for (let step = -1500; step <= 1500; step += 1) check(standardFeet * (1 + step / 10000));
      }
      expect(sixteenths).toBeGreaterThan(500);
      fc.assert(
        fc.property(fc.double({ min: 0.05, max: 150, noNaN: true }), (feetPerPaperInch) => {
          check(feetPerPaperInch);
        }),
        RUNS,
      );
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
          const want = nearestByTheBook(feetPerPaperInch);
          const deviation = ((inchesPerFoot - want.inchesPerFoot) / want.inchesPerFoot) * 100;
          // Leave out inputs within a hair of a decision boundary; they are tested by hand above.
          fc.pre(Math.abs(Math.abs(deviation) - 2) > 1e-6);
          const paperInches = feetPerPaperInch * 12;
          fc.pre(Math.abs(paperInches - Math.floor(paperInches) - 0.5) > 1e-6);

          const d = describePaperScale(feetPerPx, ppi);
          expect(Object.keys(d).sort()).toEqual(['deviationPct', 'inchesPerFoot', 'isStandard', 'nearest', 'text']);
          expect(d.inchesPerFoot).toBe(inchesPerFoot);
          expect(d.nearest).toStrictEqual({ label: want.label, kind: want.kind, inchesPerFoot: want.inchesPerFoot });
          expectClose(d.deviationPct, deviation, 1e-9, 1e-12);
          expect(d.isStandard).toBe(Math.abs(deviation) <= 2);
          if (Math.abs(deviation) <= 2) {
            expect(d.text).toBe(`${APPROX} ${want.label}`);
          } else {
            // Away from a half inch, the nearest inch is the nearest inch however it is rounded (OD2);
            // where that would read like the standard scale itself, the text has a fraction (C109).
            const toTheInch = `${APPROX} 1" = ${feetAndInches(feetPerPaperInch)} (not a standard scale)`;
            const standardItself = `${APPROX} 1" = ${feetAndInches(want.num / want.den)} (not a standard scale)`;
            if (toTheInch === standardItself) expect(d.text).toBe(nonStandardTextByTheBook(feetPerPaperInch, want));
            else expect(d.text).toBe(toTheInch);
          }
          // imperial names only: no decimal point, no "ft", no ratio and no metric unit (OD2)
          expect(d.text).not.toContain('.');
          expect(d.text).not.toMatch(/ft|mm|cm|\bm\b|1:\d/i);
          expectNoNegativeZero(d);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// calibrationPrecision (C89; it replaced calibrationBaselineWarning, C34)
// ---------------------------------------------------------------------------

describe('calibrationPrecision', () => {
  /** A horizontal baseline of `px` pixels with both ends clicked at `zoom`. */
  const at = (zoom: number, px: number): Calibration => cal(0, 0, px, 0, 10, zoom, zoom);

  describe('the documented cases', () => {
    it('zoom 0.125 at both ends, 1,875 px: about 0.853 % and zoomed-out', () => {
      // 100 * 1 * (8 + 8) / 1875 = 1600 / 1875 = 0.85333...
      const p = calibrationPrecision(at(0.125, 1875));
      expect(p).toStrictEqual({ estimatedErrorPct: 0.8533333333333334, warning: 'zoomed-out' });
      expectClose(p.estimatedErrorPct, 1600 / 1875);
    });

    it('zoom 1 at both ends, 1,875 px: 0.107 % and no warning', () => {
      // 100 * (1 + 1) / 1875 = 0.10666...
      expect(calibrationPrecision(at(1, 1875))).toStrictEqual({ estimatedErrorPct: 0.10666666666666667, warning: null });
    });

    it('zoom 16 at both ends, 150 px: 0.083 % and short-baseline', () => {
      // 100 * (1/16 + 1/16) / 150 = 12.5 / 150 = 0.08333...
      expect(calibrationPrecision(at(16, 150))).toStrictEqual({ estimatedErrorPct: 0.08333333333333333, warning: 'short-baseline' });
    });

    it('exactly 0.25 % (zoom 1 at both ends, 800 px) gives no zoomed-out', () => {
      // 100 * 2 / 800 is exactly 0.25, and the comparison is strict
      expect(calibrationPrecision(at(1, 800))).toStrictEqual({ estimatedErrorPct: 0.25, warning: null });
    });

    it('exactly 200 px gives no short-baseline', () => {
      // 100 * (1/16 + 1/16) / 200 = 0.0625
      expect(calibrationPrecision(at(16, 200))).toStrictEqual({ estimatedErrorPct: 0.0625, warning: null });
    });
  });

  describe('the 0.25 % line', () => {
    it('is drawn exactly there: the baselines one double either side of 800 px at zoom 1', () => {
      // 799.9999999999999 and 800.0000000000001 are the neighbours of 800; the formula puts them on either side.
      const shorter = 799.9999999999999;
      const longer = 800.0000000000001;
      expect((100 * 1 * (1 / 1 + 1 / 1)) / shorter).toBeGreaterThan(0.25);
      expect((100 * 1 * (1 / 1 + 1 / 1)) / longer).toBeLessThan(0.25);
      expect(calibrationPrecision(at(1, shorter)).warning).toBe('zoomed-out');
      expect(calibrationPrecision(at(1, 800)).warning).toBeNull();
      expect(calibrationPrecision(at(1, longer)).warning).toBeNull();
    });

    it('adds the two ends: each end counts with its own zoom', () => {
      // 100 * (1/0.25 + 1/4) / 1700 = 425 / 1700 = 0.25 exactly: no warning; one pixel shorter: warning
      expect((100 * 1 * (1 / 0.25 + 1 / 4)) / 1700).toBe(0.25);
      expect(calibrationPrecision(cal(0, 0, 1700, 0, 10, 0.25, 4))).toStrictEqual({ estimatedErrorPct: 0.25, warning: null });
      expect(calibrationPrecision(cal(0, 0, 1700, 0, 10, 4, 0.25))).toStrictEqual({ estimatedErrorPct: 0.25, warning: null });
      expect(calibrationPrecision(cal(0, 0, 1699, 0, 10, 0.25, 4)).warning).toBe('zoomed-out');
      // one end zoomed far out spoils a calibration whose other end was clicked at 1600 %
      // 100 * (1/0.125 + 1/16) / 1875 = 806.25 / 1875 = 0.43
      const lopsided = calibrationPrecision(cal(0, 0, 1875, 0, 10, 0.125, 16));
      expectClose(lopsided.estimatedErrorPct, 806.25 / 1875);
      expect(lopsided.warning).toBe('zoomed-out');
      // both ends at 400 % on the same baseline: 100 * 0.5 / 1875 = 0.0267 %: fine
      const close = calibrationPrecision(at(4, 1875));
      expectClose(close.estimatedErrorPct, 50 / 1875);
      expect(close.warning).toBeNull();
    });

    it('halves when both zooms double, and when the baseline doubles', () => {
      const base = calibrationPrecision(at(0.5, 1000)).estimatedErrorPct; // 100 * 4 / 1000 = 0.4
      expect(base).toBe(0.4);
      expect(calibrationPrecision(at(1, 1000)).estimatedErrorPct).toBe(0.2);
      expect(calibrationPrecision(at(0.5, 2000)).estimatedErrorPct).toBe(0.2);
    });
  });

  describe('the 200 px line', () => {
    // At zoom 16 the estimate stays under 0.25 % down to 50 px (12.5 / 50), so these cases are about the baseline only.
    it('warns below 200 px and not at 200 px or above', () => {
      expect(calibrationPrecision(at(16, 199.9)).warning).toBe('short-baseline');
      expect(calibrationPrecision(at(16, 200)).warning).toBeNull();
      expect(calibrationPrecision(at(16, 200.1)).warning).toBeNull();
      expect(calibrationPrecision(at(16, 3000)).warning).toBeNull();
      expect(calibrationPrecision(at(16, 51)).warning).toBe('short-baseline');
    });

    it('is drawn exactly at 200 px: the doubles on either side', () => {
      expect(199.99999999999997).toBeLessThan(200);
      expect(200.00000000000003).toBeGreaterThan(200);
      expect(calibrationPrecision(at(16, 199.99999999999997)).warning).toBe('short-baseline');
      expect(calibrationPrecision(cal(0, 0, 0, 200.00000000000003, 10, 16, 16)).warning).toBeNull();
      // vertical, reversed and offset baselines of exactly 200 px
      expect(calibrationPrecision(cal(500, 700, 500, 500, 10, 16, 16)).warning).toBeNull();
      expect(calibrationPrecision(cal(-100, 0, 100, 0, 10, 16, 16)).warning).toBeNull();
      expect(calibrationPrecision(cal(-100, 0, 99, 0, 10, 16, 16)).warning).toBe('short-baseline');
      expect(calibrationPrecision(cal(0, 0, 120, 160, 10, 16, 16)).warning).toBeNull(); // 3-4-5 times 40: exactly 200 px
    });

    it('measures the straight-line distance, not the larger of dx and dy', () => {
      // dx = dy = 150: 212 px on the diagonal: no warning.
      expect(calibrationPrecision(cal(0, 0, 150, 150, 10, 16, 16)).warning).toBeNull();
      // dx = dy = 141: 199.4 px: warning.
      expect(calibrationPrecision(cal(0, 0, 141, 141, 10, 16, 16)).warning).toBe('short-baseline');
      // dx = 199, dy = 21: 200.1 px: no warning although both are under 200.
      expect(calibrationPrecision(cal(0, 0, 199, 21, 10, 16, 16)).warning).toBeNull();
      // and the estimate uses the same distance: (0,0)-(1125,1500) is 1875 px
      expect(calibrationPrecision(cal(0, 0, 1125, 1500, 10, 1, 1)).estimatedErrorPct).toBe(0.10666666666666667);
      expect(calibrationPrecision(cal(2000, 3000, 875, 1500, 10, 1, 1)).estimatedErrorPct).toBe(0.10666666666666667);
    });
  });

  it('zoomed-out wins when both reasons apply and zooming in can still cure it', () => {
    // 100 px at zoom 1: 2 % (above 0.25 %) and under 200 px. At the largest zoom (16) the same
    // baseline would be at 100 * (1/16 + 1/16) / 100 = 0.125 %: zooming in is advice that works.
    expect(calibrationPrecision(at(1, 100))).toStrictEqual({ estimatedErrorPct: 2, warning: 'zoomed-out' });
    expect(calibrationPrecision(at(0.125, 150)).warning).toBe('zoomed-out');
    expect(calibrationPrecision(at(8, 60)).warning).toBe('zoomed-out'); // 0.4167 %; at zoom 16 it is 0.2083 %
  });

  describe('a baseline too short for any zoom gets the short-baseline note (C110)', () => {
    // Under 50 px the estimate is above 0.25 % even with both ends clicked at the largest zoom, 16:
    // 100 * (1/16 + 1/16) / px = 12.5 / px. "Zoom in closer" cannot be followed there; "use a longer
    // dimension" can.
    it('40 px and 49 px at zoom 16: the estimate is above the line and the note is short-baseline', () => {
      expect(calibrationPrecision(at(16, 40))).toStrictEqual({ estimatedErrorPct: 0.3125, warning: 'short-baseline' });
      const p = calibrationPrecision(at(16, 49));
      expectClose(p.estimatedErrorPct, 12.5 / 49);
      expect(p.estimatedErrorPct).toBeGreaterThan(0.25);
      expect(p.warning).toBe('short-baseline');
    });

    it('also when the ends were clicked zoomed out: zooming in would help, but never enough', () => {
      expect(calibrationPrecision(at(0.5, 40))).toStrictEqual({ estimatedErrorPct: 10, warning: 'short-baseline' });
      expect(calibrationPrecision(at(1, 49.9)).warning).toBe('short-baseline');
      expect(calibrationPrecision(cal(0, 0, 30, 0, 10, 0.25, 16)).warning).toBe('short-baseline');
      // exactly 1 px is still a calibration (C32): 100 * (1/16 + 1/16) / 1 = 12.5 %
      expect(calibrationPrecision(at(16, 1))).toStrictEqual({ estimatedErrorPct: 12.5, warning: 'short-baseline' });
    });

    it('the line is drawn where the largest zoom just reaches 0.25 %: exactly 50 px', () => {
      // at 50 px both ends at zoom 16 give exactly 0.25 %, which is not above the line: curable
      expect((100 * 1 * (1 / 16 + 1 / 16)) / 50).toBe(0.25);
      expect(calibrationPrecision(at(16, 50))).toStrictEqual({ estimatedErrorPct: 0.25, warning: 'short-baseline' });
      expect(calibrationPrecision(at(1, 50))).toStrictEqual({ estimatedErrorPct: 4, warning: 'zoomed-out' });
      expect(calibrationPrecision(at(1, 50.00000000000001)).warning).toBe('zoomed-out');
      expect(calibrationPrecision(at(1, 49.99999999999999)).warning).toBe('short-baseline');
      expect(calibrationPrecision(at(1, 51)).warning).toBe('zoomed-out');
    });

    it('does not reach baselines of 200 px or more, whatever the zoom', () => {
      expect(calibrationPrecision(at(0.01, 200)).warning).toBe('zoomed-out');
      expect(calibrationPrecision(at(0.125, 1875)).warning).toBe('zoomed-out');
    });
  });

  it('reads only a, b, aZoom and bZoom: the stated distance does not enter', () => {
    const bare = { a: { x: 0, y: 0 }, b: { x: 1875, y: 0 }, aZoom: 1, bZoom: 1 };
    expect(calibrationPrecision(bare as never)).toStrictEqual({ estimatedErrorPct: 0.10666666666666667, warning: null });
    for (const distanceFt of [0.001, 100000, 0, -5, NaN, Infinity]) {
      expect(calibrationPrecision(cal(0, 0, 1875, 0, distanceFt, 1, 1))).toStrictEqual({
        estimatedErrorPct: 0.10666666666666667,
        warning: null,
      });
    }
    expect(calibrationPrecision({ ...at(1, 1875), enteredText: 7, calibratedAt: 'never' } as never).warning).toBeNull();
  });

  describe('refuses', () => {
    it('a coordinate or a zoom that is not finite: NON_FINITE, before the other checks', () => {
      expectCoreError(() => calibrationPrecision(cal(NaN, 0, 250, 0, 10)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, Infinity, 250, 0, 10)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, -Infinity, 0, 10)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, 250, NaN, 10)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, 250, 0, 10, NaN, 1)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, 250, 0, 10, 1, Infinity)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, 250, 0, 10, -Infinity, 1)), 'NON_FINITE');
      // not finite AND a zoom of zero, or a degenerate baseline: finite is checked first (C8)
      expectCoreError(() => calibrationPrecision(cal(NaN, 0, 250, 0, 10, 0, 1)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, 0.5, 0, 10, NaN, 1)), 'NON_FINITE');
      expectCoreError(() => calibrationPrecision(cal(0, 0, 250, 0, 10, 0, NaN)), 'NON_FINITE');
    });

    it('a zoom that is not greater than 0: INVALID_ARGUMENT', () => {
      for (const zoom of [0, -0, -1, -0.125, -5e-324]) {
        expectCoreError(() => calibrationPrecision(cal(0, 0, 1875, 0, 10, zoom, 1)), 'INVALID_ARGUMENT');
        expectCoreError(() => calibrationPrecision(cal(0, 0, 1875, 0, 10, 1, zoom)), 'INVALID_ARGUMENT');
      }
    });

    it('a baseline under 1 px: DEGENERATE_CALIBRATION, as feetPerPixel does; exactly 1 px is allowed', () => {
      expectCoreError(() => calibrationPrecision(cal(100, 100, 100, 100, 10)), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => calibrationPrecision(cal(100, 100, 100.5, 100, 10)), 'DEGENERATE_CALIBRATION');
      expectCoreError(() => calibrationPrecision(cal(100, 100, 100.6, 100.6, 10)), 'DEGENERATE_CALIBRATION'); // 0.85 px
      expect(10.999999999999998 - 10).toBeLessThan(1);
      expectCoreError(() => calibrationPrecision(cal(10, 10, 10.999999999999998, 10, 10)), 'DEGENERATE_CALIBRATION');
      expect(calibrationPrecision(cal(10, 10, 11, 10, 10)).estimatedErrorPct).toBe(200);
      expect(calibrationPrecision(cal(10, 10, 10, 9, 10)).estimatedErrorPct).toBe(200);
    });

    it('a baseline or an estimate that overflows: NON_FINITE', () => {
      expectCoreError(() => calibrationPrecision(cal(-1e308, 0, 1e308, 0, 10)), 'NON_FINITE');
      // 1 / 5e-324 is Infinity: an estimate that cannot be a number
      expect(1 / 5e-324).toBe(Infinity);
      expectCoreError(() => calibrationPrecision(cal(0, 0, 1875, 0, 10, 5e-324, 1)), 'NON_FINITE');
    });
  });

  it('returns a new object with exactly the two documented properties, and does not modify the calibration', () => {
    const frozen = deepFreeze(at(0.125, 1875));
    const first = calibrationPrecision(frozen);
    const second = calibrationPrecision(frozen);
    expect(Object.keys(first).sort()).toEqual(['estimatedErrorPct', 'warning']);
    expect(second).toStrictEqual(first);
    expect(second).not.toBe(first);
  });

  it('agrees with the documented formula for any calibration (property)', () => {
    const coord = fc.integer({ min: -20000, max: 20000 });
    const zoom = fc.oneof(fc.constantFrom(0.0625, 0.125, 0.25, 0.5, 1, 2, 4, 8, 16), fc.double({ min: 0.01, max: 16, noNaN: true }));
    fc.assert(
      fc.property(coord, coord, coord, coord, zoom, zoom, (ax, ay, bx, by, aZoom, bZoom) => {
        fc.pre(ax !== bx || ay !== by); // integer points that differ are at least 1 px apart
        const baselinePx = Math.hypot(bx - ax, by - ay);
        const estimatedErrorPct = (100 * 1 * (1 / aZoom + 1 / bZoom)) / baselinePx;
        // C110: under 200 px, when even the largest zoom (16) at both ends would leave the estimate
        // above 0.25 %, the note is short-baseline; otherwise as C89.
        const hopeless = baselinePx < 200 && (100 * 1 * (1 / 16 + 1 / 16)) / baselinePx > 0.25;
        const warning = hopeless
          ? 'short-baseline'
          : estimatedErrorPct > 0.25
            ? 'zoomed-out'
            : baselinePx < 200
              ? 'short-baseline'
              : null;
        const p = calibrationPrecision(cal(ax, ay, bx, by, 10, aZoom, bZoom));
        // "evaluated exactly as": the same double, not merely a close one
        expect(p).toStrictEqual({ estimatedErrorPct, warning });
        expect(p.estimatedErrorPct).toBeGreaterThan(0);
        expectNoNegativeZero(p);
        // the two ends are interchangeable: swapping a with b (and their zooms) changes nothing
        expectClose(calibrationPrecision(cal(bx, by, ax, ay, 10, bZoom, aZoom)).estimatedErrorPct, estimatedErrorPct);
        // and the scale itself never moves with the zooms
        expect(feetPerPixel(cal(ax, ay, bx, by, 10, aZoom, bZoom))).toBe(feetPerPixel(cal(ax, ay, bx, by, 10, 1, 1)));
      }),
      RUNS,
    );
  });
});
