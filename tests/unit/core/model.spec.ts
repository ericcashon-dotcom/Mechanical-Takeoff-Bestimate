// Black-box tests of the run-time part of src/core/model.ts (constants and
// isIsoTimestamp), written from the contract only. The validity rules V1 to
// V10 are exercised through the commands and the project file, in
// commands.spec.ts and projectFile.spec.ts.

import { describe, expect, it } from 'vitest';
import {
  CALIBRATION_EDGE_SLACK_PX,
  MIN_SEGMENT_LENGTH_PX,
  ROTATIONS,
  SOURCE_KINDS,
  isIsoTimestamp,
} from '../../../src/core/index';

describe('model constants', () => {
  it('have the documented values', () => {
    expect(ROTATIONS).toEqual([0, 90, 180, 270]);
    expect(SOURCE_KINDS).toEqual(['pdf', 'image', 'tiff']);
    expect(MIN_SEGMENT_LENGTH_PX).toBe(1e-6);
    expect(CALIBRATION_EDGE_SLACK_PX).toBe(1);
  });
});

describe('isIsoTimestamp', () => {
  describe('accepts the one canonical form', () => {
    const accepted = [
      '2026-12-17T20:55:45.000Z',
      '2024-02-29T12:00:00.000Z', // leap day
      '2000-02-29T00:00:00.000Z', // 2000 was a leap year
      '1970-01-01T00:00:00.000Z',
      '1969-12-31T23:59:59.999Z',
      '2026-12-17T00:00:00.000Z',
      '2026-12-17T23:59:59.999Z',
      '2026-01-31T12:34:56.789Z',
      '2026-04-30T00:00:00.001Z',
      '0000-01-01T00:00:00.000Z', // the first year the form can write
      '0001-01-01T00:00:00.000Z',
      '9999-12-31T23:59:59.999Z', // the last
    ];
    for (const text of accepted) {
      it(text, () => {
        expect(isIsoTimestamp(text)).toBe(true);
      });
    }
  });

  describe('refuses anything else', () => {
    const refused: readonly (readonly [string, string])[] = [
      ['2026-12-17T20:55:45Z', 'no milliseconds'],
      ['2026-12-17T20:55:45.0Z', 'one millisecond digit'],
      ['2026-12-17T20:55:45.00Z', 'two millisecond digits'],
      ['2026-12-17T20:55:45.0000Z', 'four millisecond digits'],
      ['2026-12-17T20:55:45,000Z', 'a decimal comma'],
      ['2026-02-30T00:00:00.000Z', 'no such day'],
      ['2026-02-29T00:00:00.000Z', '2026 is not a leap year'],
      ['2023-02-29T00:00:00.000Z', '2023 is not a leap year'],
      ['1900-02-29T00:00:00.000Z', '1900 was not a leap year'],
      ['2026-04-31T00:00:00.000Z', 'April has 30 days'],
      ['2026-06-31T00:00:00.000Z', 'June has 30 days'],
      ['2026-12-32T00:00:00.000Z', 'day 32'],
      ['2026-12-00T00:00:00.000Z', 'day 0'],
      ['2026-13-01T00:00:00.000Z', 'month 13'],
      ['2026-00-10T00:00:00.000Z', 'month 0'],
      ['2026-12-17T24:00:00.000Z', 'hour 24'],
      ['2026-12-17T25:00:00.000Z', 'hour 25'],
      ['2026-12-17T20:60:00.000Z', 'minute 60'],
      ['2026-12-17T20:55:60.000Z', 'second 60'],
      ['2026-12-17T20:55:45.000+00:00', 'an offset instead of Z'],
      ['2026-12-17T20:55:45.000-05:00', 'an offset'],
      ['2026-12-17T20:55:45.000', 'no zone'],
      ['2026-12-17T20:55:45.000z', 'lower-case z'],
      ['2026-12-17t20:55:45.000Z', 'lower-case t'],
      ['2026-12-17 20:55:45.000Z', 'a space instead of T'],
      ['2026-12-17T20:55:45.000 Z', 'a space before Z'],
      [' 2026-12-17T20:55:45.000Z', 'a leading space'],
      ['2026-12-17T20:55:45.000Z ', 'a trailing space'],
      ['2026-12-17T20:55:45.000Z\n', 'a trailing line break'],
      ['\n2026-12-17T20:55:45.000Z', 'a leading line break'],
      ['2026-12-17T20:55:45.000ZZ', 'two Zs'],
      ['2026-12-17', 'a date only'],
      ['20:55:45.000Z', 'a time only'],
      ['2026-12-17T20:55Z', 'no seconds'],
      ['20261217T205545.000Z', 'the basic format'],
      ['2026-1-17T20:55:45.000Z', 'a one-digit month'],
      ['2026-12-7T20:55:45.000Z', 'a one-digit day'],
      ['2026-12-17T2:55:45.000Z', 'a one-digit hour'],
      ['26-12-17T20:55:45.000Z', 'a two-digit year'],
      ['+002026-12-17T20:55:45.000Z', 'an expanded year'],
      ['-000001-01-01T00:00:00.000Z', 'a negative year'],
      ['12026-12-17T20:55:45.000Z', 'a five-digit year'],
      ['Dec 17, 2026', 'not ISO at all'],
      ['Thu, 17 Dec 2026 20:55:45 GMT', 'an HTTP date'],
      ['1797540945000', 'a number of milliseconds as text'],
      ['', 'empty'],
      ['now', 'a word'],
      ['\uFF12\uFF10\uFF12\uFF16-12-17T20:55:45.000Z', 'full-width digits'],
      ['\u0662\u0660\u0662\u0666-12-17T20:55:45.000Z', 'Arabic-Indic digits'],
      ['2026-12-17T20:55:45.000Z\u0000', 'a trailing NUL'],
    ];
    for (const [text, why] of refused) {
      it(`${JSON.stringify(text)} (${why})`, () => {
        expect(isIsoTimestamp(text)).toBe(false);
      });
    }
  });

  it('refuses everything that is not a string, without throwing', () => {
    const hostile = {
      toString(): string {
        throw new Error('toString was called');
      },
      valueOf(): number {
        throw new Error('valueOf was called');
      },
    };
    const values: readonly unknown[] = [
      1797540945000,
      0,
      NaN,
      null,
      undefined,
      true,
      new Date(0),
      ['2026-12-17T20:55:45.000Z'],
      { value: '2026-12-17T20:55:45.000Z' },
      { toString: () => '2026-12-17T20:55:45.000Z' },
      hostile,
      Symbol('2026-12-17T20:55:45.000Z'),
      () => '2026-12-17T20:55:45.000Z',
      10n,
    ];
    for (const value of values) {
      expect(isIsoTimestamp(value)).toBe(false);
    }
  });

  it('agrees with what Date.prototype.toISOString produces', () => {
    for (const ms of [0, 1, 999, 86399999, 1797540945000, 951782400000, -1, 253402300799999, -62167219200000]) {
      expect(isIsoTimestamp(new Date(ms).toISOString()), String(ms)).toBe(true);
    }
    // just outside the four-digit years: toISOString switches to the expanded form
    expect(isIsoTimestamp(new Date(253402300800000).toISOString())).toBe(false);
    expect(isIsoTimestamp(new Date(-62167219200001).toISOString())).toBe(false);
  });
});
