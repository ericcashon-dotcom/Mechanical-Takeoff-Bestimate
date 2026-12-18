/**
 * White-box tests for `model.ts`: the constants of the validity rules and
 * `isIsoTimestamp`, the one canonical timestamp form (C48).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CALIBRATION_EDGE_SLACK_PX, MIN_SEGMENT_LENGTH_PX, ROTATIONS, SOURCE_KINDS, isIsoTimestamp } from './model';

describe('constants', () => {
  it('has the documented values', () => {
    expect(ROTATIONS).toEqual([0, 90, 180, 270]);
    expect(SOURCE_KINDS).toEqual(['pdf', 'image', 'tiff']);
    expect(MIN_SEGMENT_LENGTH_PX).toBe(1e-6);
    expect(CALIBRATION_EDGE_SLACK_PX).toBe(1);
  });
});

describe('isIsoTimestamp', () => {
  it.each([
    ['2026-12-17T20:55:45.000Z', true],
    ['2024-02-29T12:00:00.000Z', true],
    ['2000-02-29T00:00:00.000Z', true],
    ['0000-01-01T00:00:00.000Z', true],
    ['9999-12-31T23:59:59.999Z', true],
    ['1970-01-01T00:00:00.000Z', true],
    ['2026-12-17T20:55:45Z', false], // no milliseconds
    ['2026-12-17T20:55:45.00Z', false],
    ['2026-12-17T20:55:45.0000Z', false],
    ['2026-02-30T00:00:00.000Z', false], // no such day
    ['2026-02-29T00:00:00.000Z', false], // not a leap year
    ['1900-02-29T00:00:00.000Z', false], // not a leap year
    ['2026-13-01T00:00:00.000Z', false],
    ['2026-00-01T00:00:00.000Z', false],
    ['2026-01-00T00:00:00.000Z', false],
    ['2026-12-17T24:00:00.000Z', false], // hour 24
    ['2026-12-17T23:60:00.000Z', false],
    ['2026-12-17T23:59:60.000Z', false], // no leap seconds
    ['2026-12-17T20:55:45.000+00:00', false],
    ['2026-12-17T20:55:45.000z', false],
    ['2026-12-17t20:55:45.000Z', false],
    ['2026-12-17 20:55:45.000Z', false],
    [' 2026-12-17T20:55:45.000Z', false],
    ['2026-12-17T20:55:45.000Z ', false],
    ['+002026-12-17T20:55:45.000Z', false],
    ['2026-12-17T20:55:45.000Z\n', false],
    ['２026-12-17T20:55:45.000Z', false], // a full-width digit
    ['Dec 17, 2026', false],
    ['', false],
  ])('%j -> %s', (value, expected) => {
    expect(isIsoTimestamp(value)).toBe(expected);
  });

  it('is false for anything that is not a string', () => {
    for (const value of [1797540945000, null, undefined, {}, new Date(0), ['2026-12-17T20:55:45.000Z']]) {
      expect(isIsoTimestamp(value)).toBe(false);
    }
  });

  it('accepts exactly what toISOString produces for years 0000 to 9999', () => {
    // Date.UTC maps the years 0..99 to 1900..1999, so the start of year 0000 is read from its text.
    const min = Date.parse('0000-01-01T00:00:00.000Z');
    const max = Date.parse('9999-12-31T23:59:59.999Z');
    fc.assert(
      fc.property(fc.integer({ min, max }), (milliseconds) => {
        const text = new Date(milliseconds).toISOString();
        expect(isIsoTimestamp(text)).toBe(true);
      }),
    );
  });
});
