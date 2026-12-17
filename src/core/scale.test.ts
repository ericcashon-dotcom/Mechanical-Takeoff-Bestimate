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
  MIN_CALIBRATION_BASELINE_PX,
  SHORT_BASELINE_PX,
  STANDARD_PAPER_SCALES,
  STANDARD_SCALE_TOLERANCE_PCT,
  calibrationBaselineWarning,
  describePaperScale,
  feetPerPixel,
  sheetFeetPerPixel,
} from './scale';
import { formatDecimalFeet } from './units';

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
    raster: { widthPx: 14400, heightPx: 10800, pxPerInch: 300, pxPerPoint: null },
    rotation: 0,
    calibration,
  };
}

describe('constants', () => {
  it('has the documented thresholds', () => {
    expect(MIN_CALIBRATION_BASELINE_PX).toBe(1);
    expect(SHORT_BASELINE_PX).toBe(200);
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
    expect(odd.text).toBe(`\u2248 1" = 9.31 ft (not a standard scale)`);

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

        // the nearest entry, found the slow way: smallest relative difference, the earliest on a tie
        const differences = STANDARD_PAPER_SCALES.map((s) => Math.abs(inchesPerFoot - s.inchesPerFoot) / s.inchesPerFoot);
        const nearest = STANDARD_PAPER_SCALES[differences.indexOf(Math.min(...differences))];
        expect(result.nearest).toStrictEqual(nearest);

        const deviationPct = ((inchesPerFoot - result.nearest.inchesPerFoot) / result.nearest.inchesPerFoot) * 100;
        expect(result.deviationPct).toBe(deviationPct === 0 ? 0 : deviationPct);
        expect(result.isStandard).toBe(Math.abs(deviationPct) <= 2);
        expect(result.text).toBe(
          result.isStandard
            ? `\u2248 ${result.nearest.label}`
            : `\u2248 1" = ${formatDecimalFeet(feetPerPaperInch, 2)} (not a standard scale)`,
        );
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
    expect(at(2.0001).text).toBe(`\u2248 1" = 3.92 ft (not a standard scale)`);
  });

  it('keeps the earlier table entry on an exact tie', () => {
    // 2 in per ft is exactly one third away from both 3" and 1-1/2" (relative to each)
    const first = describePaperScale(0.5, 1);
    expect(Math.abs(2 - 3) / 3).toBe(Math.abs(2 - 1.5) / 1.5);
    expect(first.inchesPerFoot).toBe(2);
    expect(first.nearest.label).toBe(`3" = 1'-0"`);
    // 1" = 25' is equally far from 1" = 20' and 1" = 30'
    const second = describePaperScale(25, 1);
    expect(Math.abs(second.inchesPerFoot - 1 / 20) / (1 / 20)).toBe(Math.abs(second.inchesPerFoot - 1 / 30) / (1 / 30));
    expect(second.nearest.label).toBe(`1" = 20'`);
    // 1" = 45' is equally far from 1" = 40' and 1" = 50'
    const third = describePaperScale(45, 1);
    expect(Math.abs(third.inchesPerFoot - 1 / 40) / (1 / 40)).toBe(Math.abs(third.inchesPerFoot - 1 / 50) / (1 / 50));
    expect(third.nearest.label).toBe(`1" = 40'`);
  });

  it('prefers the nearer of an architectural and an engineering scale by relative difference', () => {
    // between 1/8" (0.125) and 1" = 10' (0.1): 0.11 is 12 % under the first and 10 % over the second
    expect(describePaperScale(1 / 0.11, 1).nearest.label).toBe(`1" = 10'`);
    // 0.113 is 9.6 % under 1/8" and 13 % over 1" = 10'
    expect(describePaperScale(1 / 0.113, 1).nearest.label).toBe(`1/8" = 1'-0"`);
  });

  it('writes the non-standard text with two decimals of feet per paper inch', () => {
    expect(describePaperScale(7 / 300, 300).text).toBe(`\u2248 1" = 7.00 ft (not a standard scale)`);
    // rounded on the decimal digits, like formatDecimalFeet: 8.345 is 8.35, where toFixed(2) says 8.35 or 8.34 by accident of binary
    expect(describePaperScale(8.345, 1).text).toBe(`\u2248 1" = 8.35 ft (not a standard scale)`);
    expect(describePaperScale(8.345, 1).text).toBe(`\u2248 1" = ${formatDecimalFeet(8.345, 2)} (not a standard scale)`);
    expect(describePaperScale(1234.5, 1).text).toBe(`\u2248 1" = 1234.50 ft (not a standard scale)`);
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
    expect(describePaperScale(1e9, 1000).text).toBe(`\u2248 1" = 1000000000000.00 ft (not a standard scale)`); // 1e12 ft: the limit
  });
});

describe('calibrationBaselineWarning', () => {
  it('gives the documented examples', () => {
    expect(calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 199.9, y: 0 } })).toBe(true);
    expect(calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 200, y: 0 } })).toBe(false);
    expect(calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 120, y: 160 } })).toBe(false);
  });

  it('is true for any baseline under 200 px, also a degenerate one', () => {
    expect(calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 199.99999999999997, y: 0 } })).toBe(true);
    expect(calibrationBaselineWarning({ ...cal, a: { x: 7, y: 7 }, b: { x: 7, y: 7 } })).toBe(true);
    expect(calibrationBaselineWarning({ ...cal, a: { x: 0, y: 0 }, b: { x: 0.5, y: 0 } })).toBe(true);
    expect(calibrationBaselineWarning(cal)).toBe(false); // 500 px
  });

  it('reads only a and b', () => {
    const bare = { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Calibration;
    expect(calibrationBaselineWarning(bare)).toBe(true);
    expect(calibrationBaselineWarning({ ...cal, distanceFt: NaN })).toBe(false);
  });

  it('throws NON_FINITE for a bad coordinate, and answers for every finite one', () => {
    for (const bad of NON_FINITE_VALUES) {
      expect(thrownCode(() => calibrationBaselineWarning({ ...cal, a: { x: bad, y: 0 } }))).toBe('NON_FINITE');
      expect(thrownCode(() => calibrationBaselineWarning({ ...cal, b: { x: 0, y: bad } }))).toBe('NON_FINITE');
    }
    // a baseline too long for a double is certainly not short
    expect(calibrationBaselineWarning({ ...cal, a: { x: -1.5e308, y: 0 }, b: { x: 1.5e308, y: 0 } })).toBe(false);
  });
});
