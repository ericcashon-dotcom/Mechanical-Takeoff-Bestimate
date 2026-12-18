/**
 * White-box tests for `scale.ts`: every example of the contract, the
 * thresholds, the order of the checks, and the tie rule of the paper-scale
 * table.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import type { Calibration, Sheet } from './model';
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
} from './scale';
import { formatFeetInches } from './units';
import { MAX_ZOOM } from './view';

/** The real inches one paper inch stands for at a standard scale of `feet` feet to the paper inch (exact). */
function realInchesOf(feet: number): number {
  return 12 / (1 / feet);
}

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

const NON_FINITE_VALUES = [NaN, Infinity, -Infinity] as const;

/** The calibration of the contract's examples: 500 px for 100 ft. */
const cal: Calibration = {
  a: { x: 100, y: 100 },
  b: { x: 400, y: 500 },
  aZoom: 2,
  bZoom: 2,
  distanceFt: 100,
  enteredText: "100'",
  calibratedAt: '2026-12-17T20:55:45.000Z',
};

/** A sheet with the given calibration; the other fields do not matter to this module. */
function sheetWith(calibration: Calibration | null): Sheet {
  return {
    id: 'Sheet0000001',
    name: 'M-101',
    source: { sourceId: 'Source000001', pageIndex: 0 },
    raster: {
      widthPx: 14400,
      heightPx: 10800,
      pxPerInch: 300,
      pxPerPoint: null,
      orientationTag: null,
      orientationApplied: false,
      pdfPage: null,
    },
    rotation: 0,
    calibration,
    nextRunNumber: 1,
  };
}

describe('constants', () => {
  it('has the documented thresholds', () => {
    expect(MIN_CALIBRATION_BASELINE_PX).toBe(1);
    expect(SHORT_BASELINE_PX).toBe(200);
    expect(CLICK_AIM_ERROR_CSS_PX).toBe(1);
    expect(CALIBRATION_ERROR_WARN_PCT).toBe(0.25);
    expect(STANDARD_SCALE_TOLERANCE_PCT).toBe(2);
  });

  it('lists the architectural scales first, each family from largest to smallest', () => {
    expect(STANDARD_PAPER_SCALES.map((scale) => scale.label)).toStrictEqual([
      `3" = 1'-0"`,
      `1-1/2" = 1'-0"`,
      `1" = 1'-0"`,
      `3/4" = 1'-0"`,
      `1/2" = 1'-0"`,
      `3/8" = 1'-0"`,
      `1/4" = 1'-0"`,
      `3/16" = 1'-0"`,
      `1/8" = 1'-0"`,
      `3/32" = 1'-0"`,
      `1/16" = 1'-0"`,
      `1/32" = 1'-0"`,
      `1" = 10'`,
      `1" = 20'`,
      `1" = 30'`,
      `1" = 40'`,
      `1" = 50'`,
      `1" = 60'`,
      `1" = 100'`,
    ]);
    const architectural = STANDARD_PAPER_SCALES.filter((scale) => scale.kind === 'architectural');
    const engineering = STANDARD_PAPER_SCALES.filter((scale) => scale.kind === 'engineering');
    expect(architectural).toHaveLength(12);
    expect(engineering).toHaveLength(7);
    expect(STANDARD_PAPER_SCALES.slice(0, 12)).toStrictEqual(architectural);
    for (const family of [architectural, engineering]) {
      const values = family.map((scale) => scale.inchesPerFoot);
      expect(values).toStrictEqual([...values].sort((x, y) => y - x));
    }
    expect(architectural.map((scale) => scale.inchesPerFoot)).toStrictEqual([3, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.1875, 0.125, 0.09375, 0.0625, 0.03125]);
    expect(engineering.map((scale) => scale.inchesPerFoot)).toStrictEqual([1 / 10, 1 / 20, 1 / 30, 1 / 40, 1 / 50, 1 / 60, 1 / 100]);
  });
});

describe('feetPerPixel', () => {
  it('gives the documented examples', () => {
    expect(feetPerPixel(cal)).toBe(0.2);
    expect(thrownCode(() => feetPerPixel({ ...cal, distanceFt: 0 }))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => feetPerPixel({ ...cal, b: { x: 100.5, y: 100 } }))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => feetPerPixel({ ...cal, distanceFt: NaN }))).toBe('NON_FINITE');
  });

  it('is distanceFt / Math.hypot(dx, dy), always finite and greater than 0', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -30000, max: 30000, noNaN: true }),
        fc.double({ min: -30000, max: 30000, noNaN: true }),
        fc.double({ min: -30000, max: 30000, noNaN: true }),
        fc.double({ min: -30000, max: 30000, noNaN: true }),
        fc.double({ min: 0.001, max: 100000, noNaN: true }),
        (ax, ay, bx, by, distanceFt) => {
          fc.pre(Math.hypot(bx - ax, by - ay) >= 1);
          const result = feetPerPixel({ ...cal, a: { x: ax, y: ay }, b: { x: bx, y: by }, distanceFt });
          expect(result).toBe(distanceFt / Math.hypot(bx - ax, by - ay));
          expect(Number.isFinite(result)).toBe(true);
          expect(result).toBeGreaterThan(0);
        },
      ),
    );
  });

  it('allows points exactly 1 px apart and refuses anything closer', () => {
    expect(feetPerPixel({ ...cal, a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, distanceFt: 3 })).toBe(3);
    expect(feetPerPixel({ ...cal, a: { x: 0, y: 0 }, b: { x: 0.6, y: 0.8 }, distanceFt: 3 })).toBe(3 / Math.hypot(0.6, 0.8));
    expect(thrownCode(() => feetPerPixel({ ...cal, a: { x: 0, y: 0 }, b: { x: 0.9999999999999999, y: 0 } }))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => feetPerPixel({ ...cal, a: { x: 5, y: 5 }, b: { x: 5, y: 5 } }))).toBe('DEGENERATE_CALIBRATION');
  });

  it('needs a distance greater than 0', () => {
    for (const distanceFt of [0, -0, -1, -1e-300, -100]) {
      expect(thrownCode(() => feetPerPixel({ ...cal, distanceFt }))).toBe('DEGENERATE_CALIBRATION');
    }
    expect(feetPerPixel({ ...cal, distanceFt: 1e-300 })).toBe(1e-300 / 500);
  });

  it('refuses a scale that rounds to 0', () => {
    expect(thrownCode(() => feetPerPixel({ ...cal, distanceFt: Number.MIN_VALUE }))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => feetPerPixel({ ...cal, a: { x: 0, y: 0 }, b: { x: 2, y: 0 }, distanceFt: Number.MIN_VALUE }))).toBe('DEGENERATE_CALIBRATION');
    // exactly 1 px apart the smallest distance survives the division
    expect(feetPerPixel({ ...cal, a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, distanceFt: Number.MIN_VALUE })).toBe(Number.MIN_VALUE);
  });

  it('throws NON_FINITE first: for a bad number, and when the distance between the points overflows', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => feetPerPixel({ ...cal, distanceFt: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => feetPerPixel({ ...cal, a: { x: bad, y: 0 } }))).toBe('NON_FINITE');
      expect(thrownCode(() => feetPerPixel({ ...cal, a: { x: 0, y: bad } }))).toBe('NON_FINITE');
      expect(thrownCode(() => feetPerPixel({ ...cal, b: { x: bad, y: 0 } }))).toBe('NON_FINITE');
      expect(thrownCode(() => feetPerPixel({ ...cal, b: { x: 0, y: bad } }))).toBe('NON_FINITE');
      // also when the calibration is degenerate in other ways
      expect(thrownCode(() => feetPerPixel({ ...cal, distanceFt: 0, b: { x: bad, y: 0 } }))).toBe('NON_FINITE');
      expect(thrownCode(() => feetPerPixel({ ...cal, a: cal.b, distanceFt: bad }))).toBe('NON_FINITE');
    }
    const far = { ...cal, a: { x: -1.5e308, y: 0 }, b: { x: 1.5e308, y: 0 } };
    expect(thrownCode(() => feetPerPixel(far))).toBe('NON_FINITE');
    expect(thrownCode(() => feetPerPixel({ ...far, distanceFt: 0 }))).toBe('NON_FINITE');
  });

  it('reads only a, b and distanceFt', () => {
    const bare = { a: { x: 0, y: 0 }, b: { x: 30, y: 40 }, distanceFt: 10 } as Calibration;
    expect(feetPerPixel(bare)).toBe(0.2);
    const odd = { ...bare, enteredText: 42, calibratedAt: null } as unknown as Calibration;
    expect(feetPerPixel(odd)).toBe(0.2);
    const frozen = Object.freeze({ ...cal, a: Object.freeze({ ...cal.a }), b: Object.freeze({ ...cal.b }) });
    expect(feetPerPixel(frozen)).toBe(0.2);
  });

  it('gives the same result whatever the zooms are (C83): they never feed a length', () => {
    const expected = feetPerPixel(cal);
    for (const zoom of [0.03125, 0.125, 1, 2, 16, 1e-300, 1e300, 0, -1, NaN, Infinity, undefined, 'x']) {
      const other = { ...cal, aZoom: zoom, bZoom: zoom } as Calibration;
      expect(feetPerPixel(other)).toBe(expected);
      expect(sheetFeetPerPixel(sheetWith(other))).toBe(expected);
    }
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 20000, noNaN: true }),
        fc.double({ min: 1e-3, max: 1e5, noNaN: true }),
        fc.double({ min: 1e-6, max: 64, noNaN: true }),
        fc.double({ min: 1e-6, max: 64, noNaN: true }),
        (px, feet, aZoom, bZoom) => {
          const base = { ...cal, a: { x: 0, y: 0 }, b: { x: px, y: 0 }, distanceFt: feet };
          expect(feetPerPixel({ ...base, aZoom, bZoom })).toBe(feetPerPixel({ ...base, aZoom: 1, bZoom: 1 }));
        },
      ),
    );
  });
});

describe('sheetFeetPerPixel', () => {
  it('is null for an uncalibrated sheet and feetPerPixel of the calibration otherwise', () => {
    expect(sheetFeetPerPixel(sheetWith(null))).toBeNull();
    expect(sheetFeetPerPixel(sheetWith(cal))).toBe(0.2);
  });

  it('reports a calibration that breaks the document rules', () => {
    expect(thrownCode(() => sheetFeetPerPixel(sheetWith({ ...cal, distanceFt: 0 })))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => sheetFeetPerPixel(sheetWith({ ...cal, b: cal.a })))).toBe('DEGENERATE_CALIBRATION');
    expect(thrownCode(() => sheetFeetPerPixel(sheetWith({ ...cal, a: { x: NaN, y: 0 } })))).toBe('NON_FINITE');
  });
});

describe('describePaperScale', () => {
  it('gives the documented examples', () => {
    expect(describePaperScale(8 / 300, 300)).toStrictEqual({
      inchesPerFoot: 0.125,
      nearest: { label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 },
      deviationPct: 0,
      isStandard: true,
      text: `\u2248 1/8" = 1'-0"`,
    });

    expect(describePaperScale(20 / 200, 200).text).toBe(`\u2248 1" = 20'`);

    const nearly = describePaperScale((1 / 37.5) * 1.015, 300);
    expect(nearly.deviationPct).toBeCloseTo(-1.4778, 4);
    expect(nearly.isStandard).toBe(true);
    expect(nearly.text).toBe(`\u2248 1/8" = 1'-0"`);

    const odd = describePaperScale(9.31 / 300, 300);
    expect(odd.inchesPerFoot).toBeCloseTo(0.107411, 6);
    expect(odd.nearest).toStrictEqual({ label: `1" = 10'`, kind: 'engineering', inchesPerFoot: 0.1 });
    expect(odd.deviationPct).toBeCloseTo(7.4114, 4);
    expect(odd.isStandard).toBe(false);
    expect(odd.text).toBe(`\u2248 1" = 9'-4" (not a standard scale)`); // 9.31 ft = 111.72 in, to the nearest inch 112 in

    expect(thrownCode(() => describePaperScale(0, 300))).toBe('INVALID_ARGUMENT');
  });

  it('recognises every standard scale at common resolutions', () => {
    for (const standard of STANDARD_PAPER_SCALES) {
      for (const pxPerInch of [72, 150, 200, 300, 400, 600]) {
        const feetPerPx = 1 / standard.inchesPerFoot / pxPerInch;
        const result = describePaperScale(feetPerPx, pxPerInch);
        expect(result.nearest).toStrictEqual(standard);
        expect(result.nearest).not.toBe(standard); // a copy, not the table's own entry
        expect(Math.abs(result.deviationPct)).toBeLessThan(1e-9);
        expect(result.isStandard).toBe(true);
        expect(result.text).toBe(`\u2248 ${standard.label}`);
        expect(result.inchesPerFoot).toBe(1 / (feetPerPx * pxPerInch));
      }
    }
  });

  it('evaluates the documented formulas exactly', () => {
    fc.assert(
      fc.property(fc.double({ min: 1e-4, max: 10, noNaN: true }), fc.constantFrom(72, 96, 150, 200, 300, 400, 600), (feetPerPx, pxPerInch) => {
        const result = describePaperScale(feetPerPx, pxPerInch);
        const feetPerPaperInch = feetPerPx * pxPerInch;
        const inchesPerFoot = 1 / feetPerPaperInch;
        expect(result.inchesPerFoot).toBe(inchesPerFoot);

        // the nearest entry, found the slow way: smallest difference in real inches per paper inch,
        // the earliest on a tie
        const differences = STANDARD_PAPER_SCALES.map((s) => Math.abs(12 / s.inchesPerFoot - feetPerPaperInch * 12));
        const nearest = STANDARD_PAPER_SCALES[differences.indexOf(Math.min(...differences))];
        expect(result.nearest).toStrictEqual(nearest);

        const deviationPct = ((inchesPerFoot - result.nearest.inchesPerFoot) / result.nearest.inchesPerFoot) * 100;
        expect(result.deviationPct).toBe(deviationPct === 0 ? 0 : deviationPct);
        expect(result.isStandard).toBe(Math.abs(deviationPct) <= 2);
        const toTheInch = formatFeetInches(feetPerPaperInch, { precision: 1 });
        const standardItself = formatFeetInches(1 / result.nearest.inchesPerFoot, { precision: 1 });
        const shown =
          toTheInch === standardItself ? formatFeetInches(feetPerPaperInch, { precision: 1 / 16 }) : toTheInch;
        expect(result.text).toBe(
          result.isStandard ? `\u2248 ${result.nearest.label}` : `\u2248 1" = ${shown} (not a standard scale)`,
        );
        if (!result.isStandard) {
          // OD2: a scale is never named in decimal feet
          expect(result.text).not.toContain('.');
          expect(result.text).not.toContain('ft');
          expect(result.text).toMatch(/^\u2248 1" = \d+'-\d{1,2}( \d{1,2}\/(2|4|8|16))?" \(not a standard scale\)$/);
          // and never reads like the standard scale it is not
          expect(shown).not.toBe(standardItself);
        }
        expect(Object.keys(result)).toStrictEqual(['inchesPerFoot', 'nearest', 'deviationPct', 'isStandard', 'text']);
      }),
      { numRuns: 3000 },
    );
  });

  it('has a signed deviation: positive when the measured scale is larger', () => {
    const larger = describePaperScale(1 / 0.13 / 300, 300); // 0.13 in per ft, a little more than 1/8"
    expect(larger.nearest.label).toBe(`1/8" = 1'-0"`);
    expect(larger.deviationPct).toBeCloseTo(4, 9);
    expect(larger.isStandard).toBe(false);
    const smaller = describePaperScale(1 / 0.12 / 300, 300);
    expect(smaller.nearest.label).toBe(`1/8" = 1'-0"`);
    expect(smaller.deviationPct).toBeCloseTo(-4, 9);
  });

  it('counts a scale as standard up to 2 percent off, on either side', () => {
    const at = (percentOff: number) => describePaperScale(1 / (0.25 * (1 + percentOff / 100)), 1);
    expect(at(1.9999).isStandard).toBe(true);
    expect(at(-1.9999).isStandard).toBe(true);
    expect(at(2.0001).isStandard).toBe(false);
    expect(at(-2.0001).isStandard).toBe(false);
    expect(at(1.9999).text).toBe(`\u2248 1/4" = 1'-0"`);
    // 1 / (0.25 * 1.020001) = 3.92156... ft = 47.058... in, to the nearest inch 47 in
    expect(at(2.0001).text).toBe(`\u2248 1" = 3'-11" (not a standard scale)`);
  });

  it('keeps the earlier table entry on an exact tie', () => {
    // in real inches per paper inch every entry is a whole number, so half way is exactly half way
    const realInches = (label: string): number => {
      const entry = STANDARD_PAPER_SCALES.find((s) => s.label === label);
      if (entry === undefined) throw new Error(`no standard scale ${label}`);
      return 12 / entry.inchesPerFoot;
    };
    for (const s of STANDARD_PAPER_SCALES) expect(Number.isInteger(12 / s.inchesPerFoot)).toBe(true);
    // 6 in to the paper inch: half way between 3" (4 in) and 1-1/2" (8 in)
    const first = describePaperScale(0.5, 1);
    expect(Math.abs(realInches(`3" = 1'-0"`) - 6)).toBe(Math.abs(realInches(`1-1/2" = 1'-0"`) - 6));
    expect(first.inchesPerFoot).toBe(2);
    expect(first.nearest.label).toBe(`3" = 1'-0"`);
    // 1" = 25' is equally far from 1" = 20' and 1" = 30'
    expect(describePaperScale(25, 1).nearest.label).toBe(`1" = 20'`);
    // 1" = 45' is equally far from 1" = 40' and 1" = 50'
    expect(describePaperScale(45, 1).nearest.label).toBe(`1" = 40'`);
  });

  it('gives a true tie between the two families to the architectural scale, whatever the rounding (C109)', () => {
    // 9 ft is half way between 1/8" (8 ft) and 1" = 10'. As a relative difference of the reciprocals
    // the two sides differ in the last bit and engineering used to win.
    expect(Math.abs(1 / 9 - 0.125) / 0.125).not.toBe(Math.abs(1 / 9 - 0.1) / 0.1);
    expect(Math.abs(realInchesOf(8) - 9 * 12)).toBe(Math.abs(realInchesOf(10) - 9 * 12));
    const nine = describePaperScale(9, 1);
    expect(nine.nearest).toStrictEqual({ label: `1/8" = 1'-0"`, kind: 'architectural', inchesPerFoot: 0.125 });
    expect(nine.isStandard).toBe(false);
    expect(nine.text).toBe(`\u2248 1" = 9'-0" (not a standard scale)`);
    expect(describePaperScale(18, 1).nearest.label).toBe(`1/16" = 1'-0"`); // 16 ft and 20 ft
    expect(describePaperScale(36, 1).nearest.label).toBe(`1/32" = 1'-0"`); // 32 ft and 40 ft
    // the same through a raster resolution: 9 ft per paper inch at 300 px per inch
    expect(describePaperScale(0.03, 300).nearest.label).toBe(`1/8" = 1'-0"`);
    // and a hair to either side is no tie
    expect(describePaperScale(9.000000000000002, 1).nearest.label).toBe(`1" = 10'`);
    expect(describePaperScale(8.999999999999998, 1).nearest.label).toBe(`1/8" = 1'-0"`);
  });

  it('writes a non-standard scale to 1/16 inch exactly when the nearest inch is the standard scale itself (C109)', () => {
    // 4 % off 1" = 1'-0": 11.538 in to the paper inch, "1'-0"" to the nearest inch
    const offOne = describePaperScale(1 / 1.04, 1);
    expect(offOne.nearest.label).toBe(`1" = 1'-0"`);
    expect(offOne.isStandard).toBe(false);
    expect(formatFeetInches(1 / 1.04, { precision: 1 })).toBe(`1'-0"`);
    expect(offOne.text).toBe(`\u2248 1" = 0'-11 9/16" (not a standard scale)`);
    // 14 % off 3" = 1'-0": 3.509 in, "0'-4"" to the nearest inch
    expect(describePaperScale(1 / (3 * 1.14), 1).text).toBe(`\u2248 1" = 0'-3 1/2" (not a standard scale)`);
    // on the other side too: 3 % under 1/2" = 1'-0" is 24.74 in, "2'-1"" to the inch: that is not the
    // standard's own "2'-0"", so the nearest inch stays
    expect(describePaperScale(2 / 0.97, 1).text).toBe(`\u2248 1" = 2'-1" (not a standard scale)`);
    // 2.1 % under 1" = 1'-0": 12.257 in, "1'-0"" to the inch, so 1/16: 12 1/4
    expect(describePaperScale(1 / 0.979, 1).text).toBe(`\u2248 1" = 1'-0 1/4" (not a standard scale)`);
    // never for a small scale: one inch is under 2 % of 5 ft and more
    expect(describePaperScale(10.21, 1).text).toBe(`\u2248 1" = 10'-3" (not a standard scale)`);
    // the guard of what can be written still comes first
    expect(thrownCode(() => describePaperScale(1e9, 1001))).toBe('INVALID_ARGUMENT');
  });

  it('prefers the nearer of an architectural and an engineering scale by relative difference', () => {
    // between 1/8" (0.125) and 1" = 10' (0.1): 0.11 is 12 % under the first and 10 % over the second
    expect(describePaperScale(1 / 0.11, 1).nearest.label).toBe(`1" = 10'`);
    // 0.113 is 9.6 % under 1/8" and 13 % over 1" = 10'
    expect(describePaperScale(1 / 0.113, 1).nearest.label).toBe(`1/8" = 1'-0"`);
  });

  it('writes the non-standard text in feet and inches per paper inch, to the nearest inch (OD2)', () => {
    expect(describePaperScale(7 / 300, 300).text).toBe(`\u2248 1" = 7'-0" (not a standard scale)`);
    // 8.345 ft = 100.14 in: 100 in
    expect(describePaperScale(8.345, 1).text).toBe(`\u2248 1" = 8'-4" (not a standard scale)`);
    expect(describePaperScale(8.345, 1).text).toBe(
      `\u2248 1" = ${formatFeetInches(8.345, { precision: 1 })} (not a standard scale)`,
    );
    expect(describePaperScale(1234.5, 1).text).toBe(`\u2248 1" = 1234'-6" (not a standard scale)`);
    // half an inch rounds away from zero (C25): 6.5 in is 7 in, 114.5 in is 115 in
    expect(describePaperScale(6.5 / 12, 1).text).toBe(`\u2248 1" = 0'-7" (not a standard scale)`);
    expect(describePaperScale(114.5 / 12, 1).text).toBe(`\u2248 1" = 9'-7" (not a standard scale)`);
    // just under half an inch rounds down: 114.25 in is 114 in
    expect(describePaperScale(114.25 / 12, 1).text).toBe(`\u2248 1" = 9'-6" (not a standard scale)`);
    // the inches carry into the feet: 12.99 ft = 155.88 in is 156 in = 13'-0", never 12'-12"
    expect(describePaperScale(12.99, 1).text).toBe(`\u2248 1" = 13'-0" (not a standard scale)`);
  });

  it('decides standard or not on the unrounded scale, not on the text rounded to an inch', () => {
    // 1" = 8'-2 1/2": 2.5 % off 1/8" = 1'-0" (1" = 8'), so not standard, although to the inch it reads 8'-3"
    const off = describePaperScale(98.5 / 12, 1);
    expect(off.nearest.label).toBe(`1/8" = 1'-0"`);
    expect(off.isStandard).toBe(false);
    expect(off.text).toBe(`\u2248 1" = 8'-3" (not a standard scale)`);
    // 1" = 8'-1": 1.03 % off, standard, and named by the standard scale
    expect(describePaperScale(97 / 12, 1).text).toBe(`\u2248 1/8" = 1'-0"`);
  });

  it('throws NON_FINITE first for an argument that is not finite', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => describePaperScale(bad, 300))).toBe('NON_FINITE');
      expect(thrownCode(() => describePaperScale(0.03, bad))).toBe('NON_FINITE');
      expect(thrownCode(() => describePaperScale(0, bad))).toBe('NON_FINITE'); // before INVALID_ARGUMENT
      expect(thrownCode(() => describePaperScale(bad, -1))).toBe('NON_FINITE');
    }
  });

  it('throws INVALID_ARGUMENT for an argument that is not greater than 0', () => {
    for (const bad of [0, -0, -1, -0.03]) {
      expect(thrownCode(() => describePaperScale(bad, 300))).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => describePaperScale(0.03, bad))).toBe('INVALID_ARGUMENT');
    }
  });

  it('throws NON_FINITE when feetPerPx * pxPerInch overflows or rounds to 0', () => {
    expect(thrownCode(() => describePaperScale(1e200, 1e200))).toBe('NON_FINITE');
    expect(thrownCode(() => describePaperScale(1e-200, 1e-200))).toBe('NON_FINITE');
    // a product so small that its reciprocal overflows
    expect(thrownCode(() => describePaperScale(1e-160, 1e-160))).toBe('NON_FINITE');
  });

  it('throws INVALID_ARGUMENT when a non-standard scale is too small to be written', () => {
    expect(thrownCode(() => describePaperScale(1e10, 1000))).toBe('INVALID_ARGUMENT'); // 1" = 1e13 ft
    expect(describePaperScale(1e9, 1000).text).toBe(`\u2248 1" = 1000000000000'-0" (not a standard scale)`); // 1e12 ft: the limit
  });
});

describe('calibrationPrecision', () => {
  /** A calibration over `px` pixels along the x axis, clicked at `aZoom` and `bZoom`. */
  function clicked(px: number, aZoom: number, bZoom = aZoom): Calibration {
    return { ...cal, a: { x: 0, y: 0 }, b: { x: px, y: 0 }, aZoom, bZoom };
  }

  it('zoom 0.125 at both ends over 1,875 px: about 0.853 %, zoomed-out', () => {
    const result = calibrationPrecision(clicked(1875, 0.125));
    expect(result.estimatedErrorPct).toBe((100 * 1 * (1 / 0.125 + 1 / 0.125)) / 1875);
    expect(result.estimatedErrorPct).toBeCloseTo(0.8533, 4);
    expect(result.warning).toBe('zoomed-out');
  });

  it('zoom 1 at both ends over 1,875 px: 0.107 %, no warning', () => {
    const result = calibrationPrecision(clicked(1875, 1));
    expect(result.estimatedErrorPct).toBe(200 / 1875);
    expect(result.estimatedErrorPct).toBeCloseTo(0.1067, 4);
    expect(result.warning).toBeNull();
  });

  it('zoom 16 at both ends over 150 px: 0.083 %, short-baseline', () => {
    const result = calibrationPrecision(clicked(150, 16));
    expect(result.estimatedErrorPct).toBe((100 * (1 / 16 + 1 / 16)) / 150);
    expect(result.estimatedErrorPct).toBeCloseTo(0.0833, 4);
    expect(result.warning).toBe('short-baseline');
  });

  it('exactly 0.25 % (zoom 1 at both ends, 800 px) gives no zoomed-out; just above does', () => {
    const exact = calibrationPrecision(clicked(800, 1));
    expect(exact.estimatedErrorPct).toBe(0.25);
    expect(exact.warning).toBeNull();
    const above = calibrationPrecision(clicked(799.9999, 1));
    expect(above.estimatedErrorPct).toBeGreaterThan(0.25);
    expect(above.warning).toBe('zoomed-out');
    expect(calibrationPrecision(clicked(800.0001, 1)).warning).toBeNull();
  });

  it('exactly 200 px gives no short-baseline; just under does', () => {
    expect(calibrationPrecision(clicked(200, 16))).toEqual({ estimatedErrorPct: 0.0625, warning: null });
    // 120-160-200: exactly 200 px on the diagonal
    expect(calibrationPrecision({ ...cal, a: { x: 10, y: 20 }, b: { x: 130, y: 180 }, aZoom: 16, bZoom: 16 }).warning).toBeNull();
    expect(calibrationPrecision(clicked(199.99999999999997, 16)).warning).toBe('short-baseline');
    expect(calibrationPrecision(clicked(199.9, 16)).warning).toBe('short-baseline');
  });

  it('zoomed-out wins when both reasons apply and the largest zoom would cure it', () => {
    // 150 px at zoom 1: 1.33 % and a short baseline; at zoom 16 it would be 0.083 %
    expect(calibrationPrecision(clicked(150, 1)).warning).toBe('zoomed-out');
    // exactly 50 px: the largest zoom gives exactly 0.25 %, which is not above the line
    expect(calibrationPrecision(clicked(50, 1))).toEqual({ estimatedErrorPct: 4, warning: 'zoomed-out' });
    expect(calibrationPrecision(clicked(50, 16))).toEqual({ estimatedErrorPct: 0.25, warning: 'short-baseline' });
  });

  it('short-baseline wins when no zoom could bring the estimate to the line', () => {
    // under 50 px even zoom 16 at both ends leaves more than 0.25 %: 12.5 / px
    expect(MAX_ZOOM).toBe(16);
    expect(calibrationPrecision(clicked(40, 16))).toEqual({ estimatedErrorPct: 0.3125, warning: 'short-baseline' });
    expect(calibrationPrecision(clicked(40, 1))).toEqual({ estimatedErrorPct: 5, warning: 'short-baseline' });
    expect(calibrationPrecision(clicked(49.99999999999999, 0.5)).warning).toBe('short-baseline');
    expect(calibrationPrecision(clicked(50.00000000000001, 0.5)).warning).toBe('zoomed-out');
    // the estimate itself is the same number as before: only the name of the warning changed
    expect(calibrationPrecision(clicked(40, 2, 8)).estimatedErrorPct).toBe((100 * (1 / 2 + 1 / 8)) / 40);
    // the rule is tied to the short baseline: a long baseline is never 'short-baseline'
    expect(calibrationPrecision(clicked(200, 0.001)).warning).toBe('zoomed-out');
  });

  it('adds the two ends: each click counts with its own zoom', () => {
    const result = calibrationPrecision(clicked(1000, 0.5, 4));
    expect(result.estimatedErrorPct).toBe((100 * (1 / 0.5 + 1 / 4)) / 1000); // 0.225
    expect(result.warning).toBeNull();
    // the same two zooms the other way round give the same estimate
    expect(calibrationPrecision(clicked(1000, 4, 0.5)).estimatedErrorPct).toBe(result.estimatedErrorPct);
    // one end clicked from far out is enough for the warning
    expect(calibrationPrecision(clicked(1000, 0.25, 16)).warning).toBe('zoomed-out');
  });

  it('uses the baseline in sheet pixels, in any direction', () => {
    const diagonal = calibrationPrecision({ ...cal, a: { x: 100, y: 100 }, b: { x: 400, y: 500 }, aZoom: 1, bZoom: 1 });
    expect(diagonal.estimatedErrorPct).toBe(200 / 500);
    const reversed = calibrationPrecision({ ...cal, a: { x: 400, y: 500 }, b: { x: 100, y: 100 }, aZoom: 1, bZoom: 1 });
    expect(reversed.estimatedErrorPct).toBe(200 / 500);
  });

  it('reads only a, b, aZoom and bZoom, and changes nothing', () => {
    const bare = { a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, aZoom: 1, bZoom: 1 } as Calibration;
    expect(calibrationPrecision(bare)).toEqual({ estimatedErrorPct: 0.2, warning: null });
    const odd = { ...bare, distanceFt: NaN, enteredText: 42, calibratedAt: null } as unknown as Calibration;
    expect(calibrationPrecision(odd)).toEqual({ estimatedErrorPct: 0.2, warning: null });
    const frozen = Object.freeze({ ...cal, a: Object.freeze({ ...cal.a }), b: Object.freeze({ ...cal.b }) });
    expect(calibrationPrecision(frozen)).toEqual({ estimatedErrorPct: (100 * (1 / 2 + 1 / 2)) / 500, warning: null });
  });

  it('throws NON_FINITE for a non-finite coordinate or zoom, before every other check', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => calibrationPrecision({ ...cal, a: { x: bad, y: 0 } }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationPrecision({ ...cal, a: { x: 0, y: bad } }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationPrecision({ ...cal, b: { x: bad, y: 0 } }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationPrecision({ ...cal, b: { x: 0, y: bad } }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationPrecision({ ...cal, aZoom: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationPrecision({ ...cal, bZoom: bad }))).toBe('NON_FINITE');
      // also when the calibration is degenerate or has a zoom of 0
      expect(thrownCode(() => calibrationPrecision({ ...cal, a: cal.b, bZoom: bad }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationPrecision({ ...cal, aZoom: 0, b: { x: bad, y: 0 } }))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => calibrationPrecision({ ...cal, aZoom: undefined } as unknown as Calibration))).toBe('NON_FINITE');
    // a baseline too long for a double
    expect(thrownCode(() => calibrationPrecision({ ...cal, a: { x: -1.5e308, y: 0 }, b: { x: 1.5e308, y: 0 } }))).toBe('NON_FINITE');
    // an estimate too large for a double
    expect(thrownCode(() => calibrationPrecision(clicked(1, Number.MIN_VALUE)))).toBe('NON_FINITE');
  });

  it('throws INVALID_ARGUMENT for a zoom that is not greater than 0', () => {
    for (const zoom of [0, -0, -1, -1e-9]) {
      expect(thrownCode(() => calibrationPrecision({ ...cal, aZoom: zoom }))).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => calibrationPrecision({ ...cal, bZoom: zoom }))).toBe('INVALID_ARGUMENT');
    }
  });

  it('throws DEGENERATE_CALIBRATION for a baseline under 1 px, as feetPerPixel does, and allows exactly 1 px', () => {
    for (const b of [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.9999999999999999, y: 0 }, { x: 0.6, y: 0.6 }]) {
      const degenerate = { ...cal, a: { x: 0, y: 0 }, b };
      expect(thrownCode(() => calibrationPrecision(degenerate))).toBe('DEGENERATE_CALIBRATION');
      expect(thrownCode(() => feetPerPixel(degenerate))).toBe('DEGENERATE_CALIBRATION');
    }
    expect(calibrationPrecision(clicked(1, 16))).toEqual({ estimatedErrorPct: 12.5, warning: 'short-baseline' });
  });

  it('never returns a non-finite or negative estimate, and warns exactly by the documented rule', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 1e6, noNaN: true }),
        fc.double({ min: 1e-3, max: 64, noNaN: true }),
        fc.double({ min: 1e-3, max: 64, noNaN: true }),
        (px, aZoom, bZoom) => {
          const { estimatedErrorPct, warning } = calibrationPrecision(clicked(px, aZoom, bZoom));
          expect(Number.isFinite(estimatedErrorPct)).toBe(true);
          expect(estimatedErrorPct).toBeGreaterThan(0);
          const bestPossiblePct = (100 * CLICK_AIM_ERROR_CSS_PX * (1 / MAX_ZOOM + 1 / MAX_ZOOM)) / px;
          const expected =
            px < SHORT_BASELINE_PX && bestPossiblePct > CALIBRATION_ERROR_WARN_PCT
              ? 'short-baseline'
              : estimatedErrorPct > CALIBRATION_ERROR_WARN_PCT
                ? 'zoomed-out'
                : px < SHORT_BASELINE_PX
                  ? 'short-baseline'
                  : null;
          expect(warning).toBe(expected);
        },
      ),
    );
  });
});
