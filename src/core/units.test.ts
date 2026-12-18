/**
 * White-box tests for `units.ts`: every example of the contract, plus the
 * edges of this implementation (the tokenizer, the shape recogniser, the
 * integer split of the feet-and-inches formatter and the decimal-digit
 * rounding of the decimal formatter).
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import {
  INCH_PRECISIONS,
  MAX_FORMAT_FEET,
  MAX_PARSED_FEET,
  PARSE_ERROR_MESSAGES,
  formatDecimalFeet,
  formatFeetInches,
  parseFeetInches,
} from './units';
import type { ParseErrorCode } from './units';

/** The feet of an accepted text; fails the test with the refusal when the text is refused. */
function feetOf(text: string): number {
  const result = parseFeetInches(text);
  if (!result.ok) throw new Error(`"${text}" was refused: ${result.code}`);
  return result.feet;
}

/** The code of a refused text; `'(accepted)'` when the text is accepted. */
function codeOf(text: string): ParseErrorCode | '(accepted)' {
  const result = parseFeetInches(text);
  return result.ok ? '(accepted)' : result.code;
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

describe('parseFeetInches: accepted examples of the contract', () => {
  const cases: ReadonlyArray<readonly [text: string, feet: number, normalized?: string]> = [
    ['40', 40, `40'-0"`],
    ['40.5', 40.5, `40'-6"`],
    ['.5', 0.5],
    ["1,250'", 1250, `1250'-0"`],
    ['40 FT.', 40],
    ['6"', 0.5],
    ['150"', 12.5],
    ['6.5"', 0.5416666666666666, `0'-6 1/2"`],
    ['6 1/2"', 0.5416666666666666],
    ['1/2"', 0.041666666666666664, `0'-0 1/2"`],
    [`40' 6"`, 40.5],
    [`40'-6"`, 40.5],
    ["40'6", 40.5],
    ['40 6', 40.5],
    ['40-6', 40.5],
    ["40'6''", 40.5],
    ['40\u2019 6\u201D', 40.5],
    ['40ft6in', 40.5],
    [`40' 6 1/2"`, 40.541666666666664, `40'-6 1/2"`],
    ['40 6 1/2', 40.541666666666664],
    ['40-6-1/2', 40.541666666666664],
    [`40' 6\u00BD"`, 40.541666666666664],
    [`40' 1/2"`, 40.041666666666664, `40'-0 1/2"`],
    [`40' 11.99"`, 40.99916666666667, `41'-0"`],
    ['100,000', 100000],
  ];

  for (const [text, feet, normalized] of cases) {
    it(`${JSON.stringify(text)} is ${feet} ft`, () => {
      const result = parseFeetInches(text);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.feet).toBe(feet);
      expect(result.normalized).toBe(formatFeetInches(feet, { precision: 1 / 16 }));
      if (normalized !== undefined) expect(result.normalized).toBe(normalized);
    });
  }

  it('returns exactly ok, feet and normalized', () => {
    expect(parseFeetInches('40')).toStrictEqual({ ok: true, feet: 40, normalized: `40'-0"` });
  });
});

describe('parseFeetInches: refused examples of the contract', () => {
  const cases: ReadonlyArray<readonly [text: string, code: ParseErrorCode]> = [
    ['', 'EMPTY'],
    ['   ', 'EMPTY'],
    ['abc', 'NOT_A_LENGTH'],
    ['1,25', 'NOT_A_LENGTH'],
    ['40.', 'NOT_A_LENGTH'],
    ['40 6 3', 'NOT_A_LENGTH'],
    ["1/2'", 'NOT_A_LENGTH'],
    ['-abc', 'NOT_A_LENGTH'],
    ['-5', 'NEGATIVE'],
    ['-0', 'NEGATIVE'],
    ['-40 1/2', 'NEGATIVE'],
    ['40 1/2', 'AMBIGUOUS'],
    ['1/2', 'AMBIGUOUS'],
    ["40' 1/2", 'AMBIGUOUS'],
    ['40 1/2"', 'AMBIGUOUS'],
    ['40\u00BD', 'AMBIGUOUS'],
    ['6 1/0"', 'BAD_FRACTION'],
    ['6 5/4"', 'BAD_FRACTION'],
    [`40' 11 16/16"`, 'BAD_FRACTION'],
    [`40.5' 6"`, 'MIXED_DECIMAL_FEET'],
    [`40' 12"`, 'INCHES_OUT_OF_RANGE'],
    ['40 12', 'INCHES_OUT_OF_RANGE'],
    ['0', 'ZERO'],
    [`0' 0"`, 'ZERO'],
    ['100000.01', 'TOO_LARGE'],
    [`100,000' 1"`, 'TOO_LARGE'],
    // from the rules and the shape table
    ['6" 40\'', 'NOT_A_LENGTH'],
    ['40.5 1/2', 'NOT_A_LENGTH'],
    ['1,250"', 'NOT_A_LENGTH'],
    ['40 feets', 'NOT_A_LENGTH'],
    ['+40', 'NOT_A_LENGTH'],
    ['1e3', 'NOT_A_LENGTH'],
    ['40-1/2', 'AMBIGUOUS'],
    ['2/2"', 'BAD_FRACTION'],
    ['1/0"', 'BAD_FRACTION'],
    [`40.0' 6"`, 'MIXED_DECIMAL_FEET'],
    ['0"', 'ZERO'],
    ['0/2"', 'ZERO'],
    ['40 5/4"', 'AMBIGUOUS'],
  ];

  for (const [text, code] of cases) {
    it(`${JSON.stringify(text)} is ${code}`, () => {
      expect(parseFeetInches(text)).toStrictEqual({ ok: false, code, message: PARSE_ERROR_MESSAGES[code] });
    });
  }
});

describe('parseFeetInches: tidying (step 1)', () => {
  it('turns each typographic mark into the plain one', () => {
    expect(feetOf('40\u2018')).toBe(40); // ‘
    expect(feetOf('40\u2019')).toBe(40); // ’
    expect(feetOf('40\u2032')).toBe(40); // ′
    expect(feetOf('6\u201C')).toBe(0.5); // “
    expect(feetOf('6\u201D')).toBe(0.5); // ”
    expect(feetOf('6\u2033')).toBe(0.5); // ″
    expect(feetOf('40\u2032 6\u2033')).toBe(40.5);
  });

  it('pairs apostrophes from the left into inch marks', () => {
    expect(feetOf("6''")).toBe(0.5);
    expect(feetOf("40''")).toBe(40 / 12);
    expect(feetOf("40'6''")).toBe(40.5);
    expect(feetOf('40\u2019 6\u2019\u2019')).toBe(40.5); // two typographic apostrophes are an inch mark too
    // three apostrophes are an inch mark followed by a feet mark: nothing follows an inch mark
    expect(codeOf("6'''")).toBe('NOT_A_LENGTH');
    // four are two inch marks
    expect(codeOf("6''''")).toBe('NOT_A_LENGTH');
  });

  it('reads each fraction character as its fraction, set off by spaces', () => {
    expect(feetOf('\u00BD"')).toBe(1 / 2 / 12); // ½
    expect(feetOf('\u00BC"')).toBe(1 / 4 / 12); // ¼
    expect(feetOf('\u00BE"')).toBe(3 / 4 / 12); // ¾
    expect(feetOf('\u215B"')).toBe(1 / 8 / 12); // ⅛
    expect(feetOf('\u215C"')).toBe(3 / 8 / 12); // ⅜
    expect(feetOf('\u215D"')).toBe(5 / 8 / 12); // ⅝
    expect(feetOf('\u215E"')).toBe(7 / 8 / 12); // ⅞
    expect(feetOf('6\u00BD"')).toBe((6 + 1 / 2) / 12);
    expect(feetOf('6\u00BD in')).toBe((6 + 1 / 2) / 12);
    expect(feetOf("40'6\u00BE\"")).toBe(40 + (6 + 3 / 4) / 12);
    expect(codeOf('40\u00BD')).toBe('AMBIGUOUS'); // 40 1/2
    expect(codeOf('\u00BD')).toBe('AMBIGUOUS'); // 1/2
    expect(codeOf('12\u00BD"')).toBe('AMBIGUOUS'); // 12 1/2"
    // other fraction characters are not accepted
    expect(codeOf('\u2153"')).toBe('NOT_A_LENGTH'); // ⅓
  });

  it('collapses and trims every kind of white space', () => {
    expect(feetOf('  40   6  ')).toBe(40.5);
    expect(feetOf('\t40\t6\n')).toBe(40.5);
    expect(feetOf('40\u00A0ft')).toBe(40); // no-break space
    expect(feetOf('40\u2009ft\u20036\u3000in')).toBe(40.5); // thin, em and ideographic spaces
    expect(feetOf('\uFEFF40')).toBe(40); // a byte-order mark is white space to \s
    expect(codeOf(' \t\n\u00A0 ')).toBe('EMPTY');
  });

  it('lower-cases ASCII letters only', () => {
    expect(feetOf('40 FT 6 IN')).toBe(40.5);
    expect(feetOf('40 Feet 6 Inches')).toBe(40.5);
    expect(feetOf('1 Foot')).toBe(1);
    expect(feetOf('6 INCH')).toBe(0.5);
    expect(codeOf('40 \u0130N')).toBe('NOT_A_LENGTH'); // İN: a dotted capital I is not an ASCII letter
    expect(codeOf('40 \u212AT')).toBe('NOT_A_LENGTH'); // Kelvin sign
  });
});

describe('parseFeetInches: the leading minus (step 2)', () => {
  it('reports NEGATIVE only for something that is otherwise a length', () => {
    expect(codeOf('-5')).toBe('NEGATIVE');
    expect(codeOf('- 5')).toBe('NEGATIVE');
    expect(codeOf("-40' 6\"")).toBe('NEGATIVE');
    expect(codeOf('-0')).toBe('NEGATIVE');
    expect(codeOf('-1/2')).toBe('NEGATIVE'); // before AMBIGUOUS
    expect(codeOf('-6 5/4"')).toBe('NEGATIVE'); // before BAD_FRACTION
    expect(codeOf('-100000.01')).toBe('NEGATIVE'); // before TOO_LARGE
    expect(codeOf('-')).toBe('NOT_A_LENGTH');
    expect(codeOf('--5')).toBe('NOT_A_LENGTH');
    expect(codeOf('-abc')).toBe('NOT_A_LENGTH');
    expect(codeOf('- - 5')).toBe('NOT_A_LENGTH');
  });

  it('accepts only the ASCII hyphen as minus or separator', () => {
    expect(codeOf('\u22125')).toBe('NOT_A_LENGTH'); // − minus sign
    expect(codeOf('40\u20136')).toBe('NOT_A_LENGTH'); // – en dash
    expect(codeOf('40\u20146')).toBe('NOT_A_LENGTH'); // — em dash
  });
});

describe('parseFeetInches: numbers (step 3)', () => {
  it('reads whole, decimal, grouped and grouped decimal numbers', () => {
    expect(feetOf('007')).toBe(7);
    expect(feetOf('0.5')).toBe(0.5);
    expect(feetOf('.25')).toBe(0.25);
    expect(feetOf('40.50')).toBe(40.5);
    expect(feetOf('1,250')).toBe(1250);
    expect(feetOf('12,000')).toBe(12000);
    expect(feetOf('1,250.5')).toBe(1250.5);
    expect(feetOf('1,250.75 ft')).toBe(1250.75);
    expect(feetOf("1,250' 6\"")).toBe(1250.5);
  });

  it('a grouped number does not start with 0: a decimal comma is never read as thousands (C111)', () => {
    // "0,500" is half a foot with a decimal comma; read as a grouped number it was 500 ft
    for (const text of ['0,500', '0,250', '00,500', '000,006', '0,000', '0,500.5', '001,250', '01,250', '0,001,250']) {
      expect(codeOf(text), text).toBe('NOT_A_LENGTH');
      expect(codeOf(`${text}'`), text).toBe('NOT_A_LENGTH');
      expect(codeOf(`${text} 6`), text).toBe('NOT_A_LENGTH');
    }
    // the first group may be one, two or three digits, the first of them 1 to 9
    expect(feetOf('1,000')).toBe(1000);
    expect(feetOf('10,000')).toBe(10000);
    expect(feetOf('100,000')).toBe(100000);
    expect(feetOf('9,099')).toBe(9099);
    // an ungrouped number keeps its leading zeros
    expect(feetOf('0500')).toBe(500);
    expect(feetOf('007')).toBe(7);
  });

  it('refuses malformed numbers', () => {
    for (const text of [
      '40.',
      '.',
      '1.2.3',
      '1,25',
      '1,2500',
      ',250',
      '1,,250',
      '1250,000',
      '1,250,',
      '1,250.',
      '1,250.5.5',
      '1/2/3',
      '/2',
      '1/',
      '1.5/2',
      '1/2.5',
      '1,000/2',
      '1e3',
      '0x10',
      '+40',
      '40,5',
    ]) {
      expect(codeOf(text), text).toBe('NOT_A_LENGTH');
    }
  });

  it('allows thousands separators in the feet number only', () => {
    expect(codeOf('1,250"')).toBe('NOT_A_LENGTH');
    expect(codeOf('1,250 in')).toBe('NOT_A_LENGTH');
    expect(codeOf("40' 1,250\"")).toBe('NOT_A_LENGTH');
    expect(codeOf('40 1,250')).toBe('NOT_A_LENGTH');
    expect(codeOf('1,250 1/2"')).toBe('NOT_A_LENGTH');
    expect(codeOf('40 1,250 1/2')).toBe('NOT_A_LENGTH');
  });

  it('converts each number as Number() does', () => {
    // a number too long for a double becomes TOO_LARGE, one too small becomes ZERO
    expect(codeOf(`1${'0'.repeat(400)}`)).toBe('TOO_LARGE');
    expect(codeOf(`${'9'.repeat(400)}"`)).toBe('TOO_LARGE');
    expect(codeOf(`0.${'0'.repeat(400)}1`)).toBe('ZERO');
    expect(codeOf(`0.${'0'.repeat(400)}1"`)).toBe('ZERO');
    // long but ordinary numerals are read to the nearest double
    expect(feetOf('40.50000000000000000000000000000000001')).toBe(40.5);
    expect(feetOf(`${'0'.repeat(50)}40`)).toBe(40);
    // an absurd fraction is still judged on its values
    expect(codeOf(`${'9'.repeat(400)}/2"`)).toBe('BAD_FRACTION');
    expect(codeOf(`${'9'.repeat(400)}/${'9'.repeat(400)}"`)).toBe('BAD_FRACTION');
    expect(codeOf(`1/${'9'.repeat(400)}"`)).toBe('ZERO'); // 1/Infinity is 0
    expect(feetOf(`6 1/${'9'.repeat(400)}"`)).toBe(0.5);
  });
});

describe('parseFeetInches: marks (step 3)', () => {
  it('knows the feet and inch words, each with an optional space before it', () => {
    for (const mark of ["'", 'ft', 'ft.', 'feet', 'foot']) {
      expect(feetOf(`40${mark}`), mark).toBe(40);
      expect(feetOf(`40 ${mark}`), mark).toBe(40);
    }
    for (const mark of ['"', 'in', 'in.', 'inch', 'inches']) {
      expect(feetOf(`6${mark}`), mark).toBe(0.5);
      expect(feetOf(`6 ${mark}`), mark).toBe(0.5);
    }
    expect(feetOf('40 ft 6 in')).toBe(40.5);
    expect(feetOf("40 ' 6 \"")).toBe(40.5);
    expect(feetOf('40 feet 6 inches')).toBe(40.5);
  });

  it('gives a dot directly after ft or in to the word', () => {
    expect(feetOf('40ft.6in.')).toBe(40.5);
    expect(feetOf('40ft.6')).toBe(40.5); // not 40 ft and .6 in
    expect(feetOf('40 ft. 6 in.')).toBe(40.5);
    expect(feetOf("40'.6")).toBe(40 + 0.6 / 12); // after an apostrophe the dot starts a number
    expect(feetOf('40ft..6')).toBe(40 + 0.6 / 12); // the first dot is the word's, the second the number's
    expect(feetOf('40ft .6')).toBe(40 + 0.6 / 12);
    expect(codeOf('40 feet.')).toBe('NOT_A_LENGTH'); // only ft and in take a dot
    expect(codeOf('6 inch.')).toBe('NOT_A_LENGTH');
    expect(codeOf('6in.5')).toBe('NOT_A_LENGTH'); // 6 in, then a stray 5
  });

  it('refuses every other word and character', () => {
    for (const text of ['40 feets', '40 f', '40 fts', '6 ins', '40 m', '40 ftin', 'ft', '"', "'", '40 ft ft', '40_6', '40;6', '40\u00B0', '(40)', '40#']) {
      expect(codeOf(text), text).toBe('NOT_A_LENGTH');
    }
  });

  it('allows one space, not more than a mark, between a number and its mark', () => {
    expect(codeOf("40 - '")).toBe('NOT_A_LENGTH');
    expect(codeOf("40-'")).toBe('NOT_A_LENGTH');
    expect(codeOf('6-"')).toBe('NOT_A_LENGTH');
  });
});

describe('parseFeetInches: shapes (step 4)', () => {
  it('shape 1: a number, with or without a feet mark, is feet', () => {
    expect(feetOf('40')).toBe(40);
    expect(feetOf("40.5'")).toBe(40.5);
    expect(feetOf('.5 ft')).toBe(0.5);
    expect(feetOf('1,250 feet')).toBe(1250);
  });

  it('shape 2: an ungrouped number with an inch mark is inches, also 12 or more', () => {
    expect(feetOf('6"')).toBe(0.5);
    expect(feetOf('6.5 in')).toBe(6.5 / 12);
    expect(feetOf('.5"')).toBe(0.5 / 12);
    expect(feetOf('12"')).toBe(1);
    expect(feetOf('150"')).toBe(12.5);
  });

  it('shape 3: a fraction with an inch mark', () => {
    expect(feetOf('1/2"')).toBe(1 / 2 / 12);
    expect(feetOf('15/16 in')).toBe(15 / 16 / 12);
    expect(feetOf('3/7"')).toBe(3 / 7 / 12); // any proper fraction, not only sixteenths
  });

  it('shape 4: whole inches and a fraction, only below twelve', () => {
    expect(feetOf('6 1/2"')).toBe(6.5 / 12);
    expect(feetOf('6-1/2"')).toBe(6.5 / 12);
    expect(feetOf('6 - 1/2 in')).toBe(6.5 / 12);
    expect(feetOf('0 1/2"')).toBe(0.5 / 12);
    expect(feetOf('11 1/2"')).toBe(11.5 / 12);
    expect(feetOf('011 1/2"')).toBe(11.5 / 12);
    expect(codeOf('12 1/2"')).toBe('AMBIGUOUS');
    expect(codeOf('40-1/2"')).toBe('AMBIGUOUS');
    expect(codeOf('6.5 1/2"')).toBe('NOT_A_LENGTH'); // the inches must be whole
  });

  it('shape 5: feet and inches, with every separator', () => {
    for (const text of [
      `40' 6"`,
      `40'-6"`,
      `40' - 6"`,
      `40' -6"`,
      `40'- 6"`,
      `40'6"`,
      "40'6",
      "40' 6",
      '40 6',
      '40-6',
      '40 - 6',
      '40 -6',
      '40- 6',
      '40 6"',
      '40-6"',
      '40 6 in',
      '40 ft 6 in',
      '40ft6',
      '40 ft - 6 in',
    ]) {
      expect(feetOf(text), text).toBe(40.5);
    }
    expect(feetOf(`40' 6.5"`)).toBe(40 + 6.5 / 12);
    expect(feetOf("40' .5")).toBe(40 + 0.5 / 12);
    expect(feetOf(`0' 6"`)).toBe(0.5);
    expect(feetOf(`40' 0"`)).toBe(40);
  });

  it('shape 6: feet, whole inches and a fraction', () => {
    for (const text of [
      `40' 6 1/2"`,
      `40'-6 1/2"`,
      `40'-6-1/2"`,
      `40'6 1/2"`,
      "40' 6 1/2",
      '40 6 1/2',
      '40-6-1/2',
      '40 6-1/2',
      '40-6 1/2',
      '40 6 1/2"',
      '40 ft 6 1/2 in',
      '40 - 6 - 1/2',
    ]) {
      expect(feetOf(text), text).toBe(40 + (6 + 1 / 2) / 12);
    }
    expect(feetOf(`40' 0 1/2"`)).toBe(40 + (0 + 1 / 2) / 12);
    expect(codeOf(`40' 6.5 1/2"`)).toBe('NOT_A_LENGTH'); // the inches before a fraction must be whole
    expect(codeOf("1/2 6 1/2")).toBe('NOT_A_LENGTH');
  });

  it('shape 7: feet and a fraction of an inch need both marks', () => {
    expect(feetOf(`40' 1/2"`)).toBe(40 + (0 + 1 / 2) / 12);
    expect(feetOf(`40'1/2"`)).toBe(40 + (0 + 1 / 2) / 12);
    expect(feetOf(`40'-1/2"`)).toBe(40 + (0 + 1 / 2) / 12);
    expect(feetOf('40 ft 1/2 in')).toBe(40 + (0 + 1 / 2) / 12);
    expect(feetOf(`1,250' 3/4"`)).toBe(1250 + (0 + 3 / 4) / 12);
    expect(codeOf("40' 1/2")).toBe('AMBIGUOUS');
    expect(codeOf("40'1/2")).toBe('AMBIGUOUS');
    expect(codeOf("40.5' 1/2")).toBe('AMBIGUOUS'); // row A takes any feet number
  });

  it('row A: the ambiguous shapes', () => {
    for (const text of ['1/2', '40 1/2', '40-1/2', '40 - 1/2', "40' 1/2", '40 1/2"', '12 1/2 in', '5/4', '40 1/0', '0 1/2']) {
      expect(codeOf(text), text).toBe('AMBIGUOUS');
    }
  });

  it('refuses everything that is none of the shapes', () => {
    for (const text of [
      '40 6 3',
      '40 6 1/2 3',
      '40 6 1/2 1/2',
      '6" 40\'',
      '40" 6"',
      "40' 6'",
      "40'\"",
      "40' \"",
      '40"\'',
      "1/2'",
      "40 1/2'",
      "40' 6\" 1/2",
      "40' 6\" 1/2\"",
      '40.5 1/2',
      '1/2 1/2',
      '1/2 6',
      '1/2 1/2"',
      "40'-",
      '40-',
      '40 -',
      '40--6',
      '40 - - 6',
      "'40",
      '"6',
      "40 6' 1/2",
      "6\"40",
    ]) {
      expect(codeOf(text), text).toBe('NOT_A_LENGTH');
    }
  });
});

describe('parseFeetInches: value checks (step 5) and the value (step 6)', () => {
  it('BAD_FRACTION: a zero denominator, or a numerator not below the denominator', () => {
    for (const text of ['1/0"', '0/0"', '2/2"', '5/4"', '6 16/16"', `40' 6 3/2"`, `40' 5/4"`, '40 6 1/0']) {
      expect(codeOf(text), text).toBe('BAD_FRACTION');
    }
    expect(feetOf('15/16"')).toBe(15 / 16 / 12);
  });

  it('MIXED_DECIMAL_FEET: a decimal point in the feet number when inches follow', () => {
    for (const text of [`40.5' 6"`, `40.0' 6"`, '40.5 6', '40.5-6', `.5' 6"`, `1,250.5' 6"`, `40.5' 6 1/2"`, `40.5' 1/2"`, '40.5 6 1/2']) {
      expect(codeOf(text), text).toBe('MIXED_DECIMAL_FEET');
    }
    expect(feetOf("40.5'")).toBe(40.5); // decimal feet alone are fine
    expect(feetOf(`40' 6.5"`)).toBe(40 + 6.5 / 12); // and so are decimal inches
  });

  it('INCHES_OUT_OF_RANGE: inches of 12 or more when feet are given', () => {
    for (const text of [`40' 12"`, '40 12', `40' 12.5"`, `0' 12"`, `40' 150"`, `40' 12 1/2"`, '40 99 1/2']) {
      expect(codeOf(text), text).toBe('INCHES_OUT_OF_RANGE');
    }
    expect(feetOf(`40' 11 15/16"`)).toBe(40 + (11 + 15 / 16) / 12);
    expect(feetOf(`40' 11.999"`)).toBe(40 + 11.999 / 12);
    // a numeral that Number() reads as exactly 12 is 12
    expect(codeOf(`40' 11.99999999999999999999"`)).toBe('INCHES_OUT_OF_RANGE');
  });

  it('applies the checks in the documented order', () => {
    expect(codeOf('-40 1/2')).toBe('NEGATIVE'); // NEGATIVE before AMBIGUOUS
    expect(codeOf('40 5/4"')).toBe('AMBIGUOUS'); // AMBIGUOUS before BAD_FRACTION
    expect(codeOf(`40.5' 6 5/4"`)).toBe('BAD_FRACTION'); // BAD_FRACTION before MIXED_DECIMAL_FEET
    expect(codeOf(`40.5' 12"`)).toBe('MIXED_DECIMAL_FEET'); // MIXED_DECIMAL_FEET before INCHES_OUT_OF_RANGE
    expect(codeOf(`100,001' 12"`)).toBe('INCHES_OUT_OF_RANGE'); // INCHES_OUT_OF_RANGE before TOO_LARGE
    expect(codeOf(`0.0' 0"`)).toBe('MIXED_DECIMAL_FEET'); // MIXED_DECIMAL_FEET before ZERO
  });

  it('ZERO: any value of 0', () => {
    for (const text of ['0', '0.0', '.0', '000', "0'", '0 ft', '0"', '0.0 in', `0' 0"`, '0 0', '0/2"', '0 0/2"', `0' 0 0/2"`]) {
      expect(codeOf(text), text).toBe('ZERO');
    }
  });

  it('TOO_LARGE: only above 100,000 ft', () => {
    expect(MAX_PARSED_FEET).toBe(100000);
    expect(feetOf('100000')).toBe(100000);
    expect(feetOf("100,000'")).toBe(100000);
    expect(feetOf(`100,000' 0"`)).toBe(100000);
    expect(feetOf('1200000"')).toBe(100000);
    expect(feetOf(`99,999' 11 15/16"`)).toBe(99999 + (11 + 15 / 16) / 12);
    expect(codeOf('100000.00001')).toBe('TOO_LARGE');
    expect(codeOf('100,001')).toBe('TOO_LARGE');
    expect(codeOf('1200001"')).toBe('TOO_LARGE');
    expect(codeOf(`100,000' 1/16"`)).toBe('TOO_LARGE');
  });

  it('evaluates F + (I + n / d) / 12 in exactly that form', () => {
    expect(feetOf(`7' 3 5/8"`)).toBe(7 + (3 + 5 / 8) / 12);
    expect(feetOf(`123' 10 7/16"`)).toBe(123 + (10 + 7 / 16) / 12);
    expect(feetOf('5 3/8"')).toBe(0 + (5 + 3 / 8) / 12);
    expect(feetOf('7/16"')).toBe(0 + (0 + 7 / 16) / 12);
    expect(feetOf('0.1')).toBe(0.1);
    expect(feetOf(`3' 0.1"`)).toBe(3 + (0.1 + 0) / 12);
  });
});

describe('parseFeetInches: totality', () => {
  it('throws INVALID_ARGUMENT for anything that is not a string', () => {
    for (const value of [undefined, null, 40, 40.5, true, {}, [], ['40'], Symbol('40')]) {
      expect(thrownCode(() => parseFeetInches(value as never))).toBe('INVALID_ARGUMENT');
    }
  });

  it('never throws for a string, and gives a well-formed result', () => {
    const check = (text: string): void => {
      const result = parseFeetInches(text);
      if (result.ok) {
        expect(Object.keys(result)).toStrictEqual(['ok', 'feet', 'normalized']);
        expect(Number.isFinite(result.feet)).toBe(true);
        expect(result.feet).toBeGreaterThan(0);
        expect(result.feet).toBeLessThanOrEqual(MAX_PARSED_FEET);
        expect(result.normalized).toBe(formatFeetInches(result.feet, { precision: 1 / 16 }));
      } else {
        expect(Object.keys(result)).toStrictEqual(['ok', 'code', 'message']);
        expect(result.message).toBe(PARSE_ERROR_MESSAGES[result.code]);
      }
      expect(parseFeetInches(text)).toStrictEqual(result); // the same text always gives the same result
    };

    // any text at all
    fc.assert(fc.property(fc.string(), check), { numRuns: 2000 });
    // texts made of the characters that matter to the parser, which reach far more of the grammar
    const piece = fc.constantFrom(
      ...['0', '1', '2', '5', '6', '9', '11', '12', '40', '.', ',', '/', "'", '"', ' ', '-', 'ft', 'ft.', 'in', 'in.', 'feet', 'inch'],
      ...['\u00BD', '\u2019', '\u201D', 'x', '1/2', '5/4', '1,250', '100,000'],
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 9 }), (pieces) => check(pieces.join(''))),
      { numRuns: 20000 },
    );
  });

  it('reads back what the formatter writes, to the sixteenth of an inch', () => {
    // every multiple of 1/16 in is written exactly by the formatter and read back exactly by the parser
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_PARSED_FEET * 192 }), (sixteenths) => {
        const text = formatFeetInches(sixteenths / 192, { precision: 1 / 16 });
        const result = parseFeetInches(text);
        expect(result.ok, text).toBe(true);
        if (!result.ok) return;
        expect(result.normalized).toBe(text);
        expect(Math.abs(result.feet - sixteenths / 192)).toBeLessThanOrEqual(1e-9);
        expect(Math.round(result.feet * 192)).toBe(sixteenths);
      }),
      { numRuns: 5000 },
    );
  });
});

// ---------------------------------------------------------------------------
// Owner decision OD1 (2026-12-18, final): a typed decimal is decimal feet and
// is shown back in feet and inches. The parser was not changed for it; these
// tests hold it where it is. The two wordings withdrawn the same day (the
// digits after the point read as inches, and every decimal point refused)
// must never come back.
// ---------------------------------------------------------------------------

describe('parseFeetInches: a typed decimal is decimal feet, shown back in feet and inches (OD1)', () => {
  it('reads the examples of the decision', () => {
    expect(parseFeetInches('10.5')).toStrictEqual({ ok: true, feet: 10.5, normalized: `10'-6"` });
    expect(parseFeetInches('125.50')).toStrictEqual({ ok: true, feet: 125.5, normalized: `125'-6"` });
    expect(parseFeetInches("125.50'")).toStrictEqual({ ok: true, feet: 125.5, normalized: `125'-6"` });
    // 0.11 ft is 1.32 in, which is 21.12 sixteenths: 21 sixteenths, 1 5/16 in
    expect(parseFeetInches('10.11')).toStrictEqual({ ok: true, feet: 10.11, normalized: `10'-1 5/16"` });
  });

  it('never reads the digits after the point as inches', () => {
    expect(feetOf('10.11')).toBe(10.11);
    expect(feetOf('10.11')).not.toBe(10 + 11 / 12);
    expect(feetOf('40.5')).toBe(40.5);
    expect(feetOf('40.5')).not.toBe(40 + 5 / 12);
    expect(feetOf('10.06')).toBe(10.06);
    expect(feetOf('10.06')).not.toBe(10.5);
    // the same length typed the owner's way and as a decimal
    for (const text of ['10-6', `10' 6"`, '10 6', '126"', '10.5', '10.50', "10.5'", '10.5 ft']) {
      expect(parseFeetInches(text), text).toStrictEqual({ ok: true, feet: 10.5, normalized: `10'-6"` });
    }
  });

  it('refuses nothing for having a decimal point, and has no code for it', () => {
    for (const text of ['10.12', '40.99', '40.125', '40.0625', '10.0', '.25', '0.5', '1,250.75', '99999.9999']) {
      expect(codeOf(text), text).toBe('(accepted)');
    }
    expect(Object.keys(PARSE_ERROR_MESSAGES)).toStrictEqual([
      'EMPTY',
      'NOT_A_LENGTH',
      'NEGATIVE',
      'ZERO',
      'INCHES_OUT_OF_RANGE',
      'BAD_FRACTION',
      'MIXED_DECIMAL_FEET',
      'AMBIGUOUS',
      'TOO_LARGE',
    ]);
    // decimal feet followed by inches is still the one refusal that mentions a decimal
    expect(codeOf(`10.5' 6"`)).toBe('MIXED_DECIMAL_FEET');
    expect(codeOf('10.5 6')).toBe('MIXED_DECIMAL_FEET');
  });

  it('reads every decimal of up to 4 places as exactly that many feet, and shows it without a decimal point (C99)', () => {
    // whole feet 0 to 100,000 and up to four digits after the point; above 0 and at most 100,000 ft
    const typed = fc
      .tuple(
        fc.oneof(fc.integer({ min: 0, max: 100000 }), fc.integer({ min: 0, max: 12 }), fc.constantFrom(0, 999, 1000, 99999, 100000)),
        fc.array(fc.constantFrom(...'0123456789'), { minLength: 1, maxLength: 4 }).map((digits) => digits.join('')),
        fc.constantFrom('', "'", ' ft', 'ft', ' feet'),
        fc.boolean(),
        fc.boolean(),
      )
      .map(([whole, decimals, mark, grouped, leadingZero]) => {
        const wholeText = grouped ? whole.toLocaleString('en-US') : String(whole);
        const numberText = whole === 0 && !leadingZero ? `.${decimals}` : `${wholeText}.${decimals}`;
        return { text: numberText + mark, value: Number(`${whole}.${decimals}`) };
      });
    fc.assert(
      fc.property(typed, ({ text, value }) => {
        const result = parseFeetInches(text);
        if (value === 0) {
          expect(result, text).toMatchObject({ ok: false, code: 'ZERO' });
          return;
        }
        if (value > MAX_PARSED_FEET) {
          expect(result, text).toMatchObject({ ok: false, code: 'TOO_LARGE' });
          return;
        }
        expect(result.ok, text).toBe(true);
        if (!result.ok) return;
        expect(result.feet, text).toBe(value); // exactly Number(text), commas and mark removed
        expect(result.normalized, text).not.toContain('.');
        expect(result.normalized, text).not.toContain('ft');
        expect(result.normalized, text).toBe(formatFeetInches(value, { precision: 1 / 16 }));
      }),
      { numRuns: 20000 },
    );
  });
});

// ---------------------------------------------------------------------------
// C107: two readings that follow from the rules and stay as they are
// ---------------------------------------------------------------------------

describe('parseFeetInches: a space before the point, and a comma (C107)', () => {
  it('"10 .5" is two numbers, 10 ft and 0.5 in; the read-back shows it', () => {
    // C20 accepts `.5` as a number and two bare numbers are feet and inches, as `40'.6` is 40 ft 0.6 in (C21)
    expect(parseFeetInches('10 .5')).toStrictEqual({ ok: true, feet: 10 + 0.5 / 12, normalized: `10'-0 1/2"` });
    expect(parseFeetInches("10'.5")).toStrictEqual({ ok: true, feet: 10 + 0.5 / 12, normalized: `10'-0 1/2"` });
    expect(feetOf('10 .5')).not.toBe(10.5);
    // the other slips of the space bar around a point are not lengths at all
    for (const text of ['10. 5', '10 . 5', '10..5', '10.5.']) expect(codeOf(text), text).toBe('NOT_A_LENGTH');
    // and a decimal first number with a second number after it is refused, not guessed
    expect(codeOf('.5 6')).toBe('MIXED_DECIMAL_FEET');
  });

  it('"10,500" is ten thousand five hundred feet: a comma only ever groups thousands', () => {
    expect(parseFeetInches('10,500')).toStrictEqual({ ok: true, feet: 10500, normalized: `10500'-0"` });
    expect(parseFeetInches('10,500.5')).toStrictEqual({ ok: true, feet: 10500.5, normalized: `10500'-6"` });
    // a comma is never a decimal point
    for (const text of ['10,5', '10,50', '10,5000', '1,0.5', ',5', '10,']) expect(codeOf(text), text).toBe('NOT_A_LENGTH');
  });
});

describe('formatFeetInches: examples of the contract', () => {
  it('formats the documented values', () => {
    expect(formatFeetInches(12.5)).toBe(`12'-6"`);
    expect(formatFeetInches(12)).toBe(`12'-0"`);
    expect(formatFeetInches(0.5)).toBe(`0'-6"`);
    expect(formatFeetInches(11.99)).toBe(`12'-0"`);
    expect(formatFeetInches(6.5 / 12)).toBe(`0'-7"`);
    expect(formatFeetInches(-3.3333333)).toBe(`-3'-4"`);
    expect(formatFeetInches(-0.001)).toBe(`0'-0"`);
    expect(formatFeetInches(0)).toBe(`0'-0"`);
    expect(formatFeetInches(1250)).toBe(`1250'-0"`);
    expect(formatFeetInches(12.541666666666666, { precision: 1 / 2 })).toBe(`12'-6 1/2"`);
    expect(formatFeetInches(40.541666666666664, { precision: 1 / 16 })).toBe(`40'-6 1/2"`);
    expect(formatFeetInches(40.33, { precision: 1 / 16 })).toBe(`40'-3 15/16"`);
    expect(formatFeetInches(12.375 / 12, { precision: 1 / 4 })).toBe(`1'-0 1/2"`);
    expect(formatFeetInches(0.5 / 12, { precision: 1 / 2 })).toBe(`0'-0 1/2"`);
    expect(formatFeetInches(0.5, { zeroFeet: false })).toBe(`6"`);
    expect(formatFeetInches(6.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe(`6 1/2"`);
    expect(formatFeetInches(0.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe(`1/2"`);
    expect(formatFeetInches(0, { zeroFeet: false })).toBe(`0"`);
    expect(formatFeetInches(11.99 / 12, { zeroFeet: false })).toBe(`1'-0"`);
    expect(formatFeetInches(-0.5, { zeroFeet: false })).toBe(`-6"`);
    expect(thrownCode(() => formatFeetInches(1, { precision: 1 / 3 }))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => formatFeetInches(NaN))).toBe('NON_FINITE');
  });
});

describe('formatFeetInches: rounding and carries', () => {
  it('carries a rounded-up inch into the feet, at every precision', () => {
    expect(formatFeetInches(11.999999 / 12)).toBe(`1'-0"`);
    expect(formatFeetInches(9.999999)).toBe(`10'-0"`);
    expect(formatFeetInches(99.999)).toBe(`100'-0"`);
    for (const precision of INCH_PRECISIONS) {
      // just under a foot by less than half a step: rounds up to the foot, never to 11 16/16 or 12 inches
      const justUnder = (12 - precision / 4) / 12;
      expect(formatFeetInches(justUnder, { precision }), String(precision)).toBe(`1'-0"`);
      expect(formatFeetInches(41 - precision / 4 / 12, { precision }), String(precision)).toBe(`41'-0"`);
      expect(formatFeetInches(justUnder, { precision, zeroFeet: false }), String(precision)).toBe(`1'-0"`);
    }
  });

  it('rounds halves away from zero, on either side of zero', () => {
    expect(formatFeetInches(0.5 / 12)).toBe(`0'-1"`);
    expect(formatFeetInches(-0.5 / 12)).toBe(`-0'-1"`);
    expect(formatFeetInches(1.5 / 12)).toBe(`0'-2"`);
    expect(formatFeetInches(2.5 / 12)).toBe(`0'-3"`);
    expect(formatFeetInches(-2.5 / 12)).toBe(`-0'-3"`);
    expect(formatFeetInches(0.25 / 12, { precision: 1 / 2 })).toBe(`0'-0 1/2"`);
    expect(formatFeetInches(0.03125 / 12, { precision: 1 / 16 })).toBe(`0'-0 1/16"`);
    expect(formatFeetInches(0.49 / 12)).toBe(`0'-0"`);
    expect(formatFeetInches(-0.49 / 12)).toBe(`0'-0"`);
  });

  it('writes every sixteenth in lowest terms', () => {
    const expected = ['', ' 1/16', ' 1/8', ' 3/16', ' 1/4', ' 5/16', ' 3/8', ' 7/16', ' 1/2', ' 9/16', ' 5/8', ' 11/16', ' 3/4', ' 13/16', ' 7/8', ' 15/16'];
    expected.forEach((fraction, sixteenths) => {
      const feet = (3 * 192 + 5 * 16 + sixteenths) / 192; // 3 ft 5 in and so many sixteenths
      expect(formatFeetInches(feet, { precision: 1 / 16 })).toBe(`3'-5${fraction}"`);
    });
    expect(formatFeetInches(3 / 8 / 12, { precision: 1 / 8 })).toBe(`0'-0 3/8"`);
    expect(formatFeetInches(6 / 8 / 12, { precision: 1 / 8 })).toBe(`0'-0 3/4"`);
    expect(formatFeetInches(2 / 4 / 12, { precision: 1 / 4 })).toBe(`0'-0 1/2"`);
  });

  it('drops the feet only when asked and only when the rounded value is under a foot', () => {
    expect(formatFeetInches(0.5, { zeroFeet: true })).toBe(`0'-6"`);
    expect(formatFeetInches(0.5, { zeroFeet: false })).toBe(`6"`);
    expect(formatFeetInches(1.5, { zeroFeet: false })).toBe(`1'-6"`);
    expect(formatFeetInches(1, { zeroFeet: false })).toBe(`1'-0"`);
    expect(formatFeetInches(11 / 12, { zeroFeet: false })).toBe(`11"`);
    expect(formatFeetInches(11.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe(`11 1/2"`);
    expect(formatFeetInches(1 / 16 / 12, { precision: 1 / 16, zeroFeet: false })).toBe(`1/16"`);
    expect(formatFeetInches(-1 / 16 / 12, { precision: 1 / 16, zeroFeet: false })).toBe(`-1/16"`);
    expect(formatFeetInches(-6.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe(`-6 1/2"`);
    expect(formatFeetInches(-0.001, { zeroFeet: false })).toBe(`0"`);
    expect(formatFeetInches(-0, { zeroFeet: false })).toBe(`0"`);
  });

  it('puts one minus sign in front of a negative value, and none on zero', () => {
    expect(formatFeetInches(-12.5)).toBe(`-12'-6"`);
    expect(formatFeetInches(-0.5)).toBe(`-0'-6"`);
    expect(formatFeetInches(-40.541666666666664, { precision: 1 / 16 })).toBe(`-40'-6 1/2"`);
    expect(formatFeetInches(-0)).toBe(`0'-0"`);
    expect(formatFeetInches(-1e-9)).toBe(`0'-0"`);
  });

  it('writes large values in plain digits, up to the limit', () => {
    expect(formatFeetInches(100000)).toBe(`100000'-0"`);
    expect(formatFeetInches(1234567.5)).toBe(`1234567'-6"`);
    expect(formatFeetInches(MAX_FORMAT_FEET)).toBe(`1000000000000'-0"`);
    expect(formatFeetInches(-MAX_FORMAT_FEET, { precision: 1 / 16 })).toBe(`-1000000000000'-0"`);
    expect(formatFeetInches(999999999999.5, { precision: 1 / 16 })).toBe(`999999999999'-6"`);
  });
});

describe('formatFeetInches: arguments', () => {
  it('treats undefined options as absent', () => {
    expect(formatFeetInches(12.5, undefined)).toBe(`12'-6"`);
    expect(formatFeetInches(12.5, {})).toBe(`12'-6"`);
    expect(formatFeetInches(12.5, { precision: undefined, zeroFeet: undefined })).toBe(`12'-6"`);
  });

  it('accepts exactly the five precisions', () => {
    expect(INCH_PRECISIONS).toStrictEqual([1, 0.5, 0.25, 0.125, 0.0625]);
    for (const precision of INCH_PRECISIONS) {
      expect(() => formatFeetInches(1, { precision })).not.toThrow();
    }
    for (const precision of [0, -1, 2, 1 / 3, 1 / 32, 0.1, NaN, Infinity, null, '1', true]) {
      expect(thrownCode(() => formatFeetInches(1, { precision: precision as never })), String(precision)).toBe('INVALID_ARGUMENT');
    }
  });

  it('needs a boolean zeroFeet when one is given', () => {
    for (const zeroFeet of [null, 0, 1, 'false', {}]) {
      expect(thrownCode(() => formatFeetInches(1, { zeroFeet: zeroFeet as never }))).toBe('INVALID_ARGUMENT');
    }
  });

  it('refuses values beyond the limit, and non-finite values before anything else', () => {
    expect(thrownCode(() => formatFeetInches(MAX_FORMAT_FEET * 1.0000001))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => formatFeetInches(-1e13))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => formatFeetInches(1e300))).toBe('INVALID_ARGUMENT');
    for (const feet of [NaN, Infinity, -Infinity]) {
      expect(thrownCode(() => formatFeetInches(feet))).toBe('NON_FINITE');
      expect(thrownCode(() => formatFeetInches(feet, { precision: 1 / 3 }))).toBe('NON_FINITE');
      expect(thrownCode(() => formatFeetInches(feet, { zeroFeet: 'no' as never }))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => formatFeetInches('12' as never))).toBe('NON_FINITE');
    expect(thrownCode(() => formatFeetInches(undefined as never))).toBe('NON_FINITE');
  });
});

describe('formatFeetInches: properties', () => {
  const FORM = /^(-?)(\d+)'-(\d+)(?: (\d+)\/(\d+))?"$/;

  it('always writes a well-formed text within half a step of the value', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.constantFrom(...INCH_PRECISIONS),
        (feet, precision) => {
          const text = formatFeetInches(feet, { precision });
          const match = FORM.exec(text);
          expect(match, text).not.toBeNull();
          if (match === null) return;
          const sign = match[1] === '-' ? -1 : 1;
          const wholeFeet = Number(match[2]);
          const inches = Number(match[3]);
          const numerator = match[4] === undefined ? 0 : Number(match[4]);
          const denominator = match[5] === undefined ? 1 : Number(match[5]);

          expect(match[2]).toBe(String(wholeFeet)); // no leading zeros
          expect(inches).toBeLessThan(12);
          if (match[4] !== undefined) {
            expect(numerator % 2).toBe(1); // lowest terms: the denominator is a power of two
            expect(numerator).toBeLessThan(denominator);
            expect(denominator).toBeLessThanOrEqual(1 / precision);
            expect(Number.isInteger(Math.log2(denominator))).toBe(true);
          }
          const writtenInches = sign * (wholeFeet * 12 + inches + numerator / denominator);
          expect(Number.isInteger(writtenInches / precision)).toBe(true); // a multiple of the precision
          expect(Math.abs(writtenInches - feet * 12)).toBeLessThanOrEqual(precision / 2 + 1e-6);
          if (writtenInches === 0) expect(match[1]).toBe(''); // no minus on zero
        },
      ),
      { numRuns: 5000 },
    );
  });

  it('agrees with zeroFeet: true once the feet part is put back', () => {
    fc.assert(
      fc.property(fc.double({ min: -3, max: 3, noNaN: true }), fc.constantFrom(...INCH_PRECISIONS), (feet, precision) => {
        const withFeet = formatFeetInches(feet, { precision });
        const short = formatFeetInches(feet, { precision, zeroFeet: false });
        const match = /^(-?)0'-(.*)$/.exec(withFeet);
        if (match === null) {
          expect(short).toBe(withFeet); // a foot or more: the same text
        } else {
          const rest = match[2] ?? '';
          // under a foot: the same text without 0'- and without a "0 " before a fraction
          expect(short).toBe(match[1] + (rest.startsWith('0 ') ? rest.slice(2) : rest));
        }
      }),
      { numRuns: 3000 },
    );
  });
});

describe('formatDecimalFeet: examples of the contract', () => {
  it('formats the documented values', () => {
    expect(formatDecimalFeet(12.5)).toBe('12.50 ft');
    expect(formatDecimalFeet(2.675)).toBe('2.68 ft');
    expect(formatDecimalFeet(1.005)).toBe('1.01 ft');
    expect(formatDecimalFeet(0.125)).toBe('0.13 ft');
    expect(formatDecimalFeet(9.995)).toBe('10.00 ft');
    expect(formatDecimalFeet(999.995)).toBe('1000.00 ft');
    expect(formatDecimalFeet(1250)).toBe('1250.00 ft');
    expect(formatDecimalFeet(0)).toBe('0.00 ft');
    expect(formatDecimalFeet(-0.004)).toBe('0.00 ft');
    expect(formatDecimalFeet(-0.005)).toBe('-0.01 ft');
    expect(formatDecimalFeet(1e-7)).toBe('0.00 ft');
    expect(formatDecimalFeet(40.541666666666664, 3)).toBe('40.542 ft');
    expect(formatDecimalFeet(0.30000000000000004, 1)).toBe('0.3 ft');
    expect(formatDecimalFeet(12.5, 0)).toBe('13 ft');
    expect(formatDecimalFeet(-2.5, 0)).toBe('-3 ft');
    expect(formatDecimalFeet(1e-7, 8)).toBe('0.00000010 ft');
    expect(thrownCode(() => formatDecimalFeet(1, 2.5))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => formatDecimalFeet(Infinity))).toBe('NON_FINITE');
  });
});

describe('formatDecimalFeet: rounding on the decimal digits', () => {
  it('rounds halves away from zero where toFixed would not', () => {
    // each of these is a double slightly below the decimal half, so toFixed rounds it down
    expect((2.675).toFixed(2)).toBe('2.67');
    expect(formatDecimalFeet(2.675)).toBe('2.68 ft');
    expect(formatDecimalFeet(-2.675)).toBe('-2.68 ft');
    expect(formatDecimalFeet(1.005)).toBe('1.01 ft');
    expect(formatDecimalFeet(8.345)).toBe('8.35 ft');
    expect(formatDecimalFeet(1.45, 1)).toBe('1.5 ft');
    expect(formatDecimalFeet(0.615)).toBe('0.62 ft');
    expect(formatDecimalFeet(10.235)).toBe('10.24 ft');
    expect(formatDecimalFeet(0.5, 0)).toBe('1 ft');
    expect(formatDecimalFeet(1.5, 0)).toBe('2 ft');
    expect(formatDecimalFeet(2.5, 0)).toBe('3 ft'); // not banker's rounding
    expect(formatDecimalFeet(0.4999, 0)).toBe('0 ft');
    expect(formatDecimalFeet(0.4999999999999999, 0)).toBe('0 ft');
    expect(formatDecimalFeet(12.344999)).toBe('12.34 ft'); // only the first dropped digit decides
    expect(formatDecimalFeet(12.3449999999, 3)).toBe('12.345 ft');
  });

  it('carries through nines', () => {
    expect(formatDecimalFeet(0.995)).toBe('1.00 ft');
    expect(formatDecimalFeet(0.999)).toBe('1.00 ft');
    expect(formatDecimalFeet(99.995)).toBe('100.00 ft');
    expect(formatDecimalFeet(9.5, 0)).toBe('10 ft');
    expect(formatDecimalFeet(99.99, 1)).toBe('100.0 ft');
    expect(formatDecimalFeet(-9.995)).toBe('-10.00 ft');
    expect(formatDecimalFeet(0.09, 1)).toBe('0.1 ft');
    expect(formatDecimalFeet(0.99999999, 4)).toBe('1.0000 ft');
    expect(formatDecimalFeet(1999999.9999, 3)).toBe('2000000.000 ft');
  });

  it('writes numbers that String() shows with an exponent out in full', () => {
    expect(String(1e-7)).toBe('1e-7');
    expect(formatDecimalFeet(1e-7, 7)).toBe('0.0000001 ft');
    expect(formatDecimalFeet(1.5e-7, 7)).toBe('0.0000002 ft');
    expect(formatDecimalFeet(1.5e-7, 8)).toBe('0.00000015 ft');
    expect(formatDecimalFeet(1.25e-10, 12)).toBe('0.000000000125 ft');
    expect(formatDecimalFeet(1.25e-10, 11)).toBe('0.00000000013 ft');
    expect(formatDecimalFeet(-4e-9, 9)).toBe('-0.000000004 ft');
    expect(formatDecimalFeet(-4e-9, 8)).toBe('0.00000000 ft');
    expect(formatDecimalFeet(5e-9, 8)).toBe('0.00000001 ft');
    expect(formatDecimalFeet(5e-324, 20)).toBe('0.00000000000000000000 ft');
    expect(formatDecimalFeet(9.5e-21, 20)).toBe('0.00000000000000000001 ft');
  });

  it('pads with zeros and never prints a minus on zero', () => {
    expect(formatDecimalFeet(3)).toBe('3.00 ft');
    expect(formatDecimalFeet(3, 0)).toBe('3 ft');
    expect(formatDecimalFeet(3.1, 5)).toBe('3.10000 ft');
    expect(formatDecimalFeet(0.1, 20)).toBe('0.10000000000000000000 ft');
    expect(formatDecimalFeet(-0)).toBe('0.00 ft');
    expect(formatDecimalFeet(-0, 0)).toBe('0 ft');
    expect(formatDecimalFeet(-0.4, 0)).toBe('0 ft');
    expect(formatDecimalFeet(-0.5, 0)).toBe('-1 ft');
    expect(formatDecimalFeet(-0.0049999)).toBe('0.00 ft');
    expect(formatDecimalFeet(-1e-300)).toBe('0.00 ft');
  });

  it('writes large values in plain digits, up to the limit', () => {
    expect(formatDecimalFeet(123456789.125)).toBe('123456789.13 ft');
    expect(formatDecimalFeet(MAX_FORMAT_FEET)).toBe('1000000000000.00 ft');
    expect(formatDecimalFeet(-MAX_FORMAT_FEET, 0)).toBe('-1000000000000 ft');
    expect(formatDecimalFeet(999999999999.995)).toBe('1000000000000.00 ft');
  });
});

describe('formatDecimalFeet: arguments', () => {
  it('uses two places by default, also for undefined', () => {
    expect(formatDecimalFeet(1)).toBe('1.00 ft');
    expect(formatDecimalFeet(1, undefined)).toBe('1.00 ft');
  });

  it('needs places to be an integer from 0 to 20', () => {
    expect(formatDecimalFeet(1, 0)).toBe('1 ft');
    expect(formatDecimalFeet(1, -0)).toBe('1 ft');
    expect(formatDecimalFeet(1, 20)).toBe('1.00000000000000000000 ft');
    for (const places of [-1, 21, 2.5, NaN, Infinity, null, '2', true]) {
      expect(thrownCode(() => formatDecimalFeet(1, places as never)), String(places)).toBe('INVALID_ARGUMENT');
    }
  });

  it('refuses values beyond the limit, and non-finite values before anything else', () => {
    expect(thrownCode(() => formatDecimalFeet(MAX_FORMAT_FEET * 1.0000001))).toBe('INVALID_ARGUMENT');
    expect(thrownCode(() => formatDecimalFeet(-1e21))).toBe('INVALID_ARGUMENT');
    for (const feet of [NaN, Infinity, -Infinity]) {
      expect(thrownCode(() => formatDecimalFeet(feet))).toBe('NON_FINITE');
      expect(thrownCode(() => formatDecimalFeet(feet, 2.5))).toBe('NON_FINITE');
    }
    expect(thrownCode(() => formatDecimalFeet('1' as never))).toBe('NON_FINITE');
  });
});

describe('formatDecimalFeet: properties', () => {
  /**
   * An independent statement of the rule, in exact integer arithmetic: the
   * digits `String()` shows, scaled to 400 decimal places, rounded half up.
   * Returns the digits before and after the decimal point.
   */
  function oracle(magnitude: number, places: number): { integer: string; fraction: string } {
    const SCALE = 400;
    const [mantissa = '', exponentText = '0'] = String(magnitude).split('e');
    const [whole = '', decimals = ''] = mantissa.split('.');
    const exponent = Number(exponentText);
    // value = (whole + decimals) × 10^(exponent − decimals.length); as an integer count of 10^-SCALE
    const scaled = BigInt(whole + decimals) * 10n ** BigInt(SCALE + exponent - decimals.length);
    const unit = 10n ** BigInt(SCALE - places);
    const rounded = (scaled + unit / 2n) / unit; // half up: the value is not negative
    const digits = rounded.toString().padStart(places + 1, '0');
    return { integer: digits.slice(0, digits.length - places), fraction: digits.slice(digits.length - places) };
  }

  it('agrees with exact decimal arithmetic', () => {
    const magnitudes = fc.oneof(
      fc.double({ min: 0, max: 1e6, noNaN: true }),
      fc.double({ min: 0, max: 1, noNaN: true }),
      fc.double({ min: 0, max: 1e-6, noNaN: true }),
      fc.double({ min: 0, max: MAX_FORMAT_FEET, noNaN: true }),
      // decimal halves, where binary rounding and decimal rounding part ways
      fc.tuple(fc.integer({ min: 0, max: 999999 }), fc.integer({ min: 0, max: 6 })).map(([n, shift]) => Number(`${n}5e-${shift + 1}`)),
    );
    fc.assert(
      fc.property(magnitudes, fc.integer({ min: 0, max: 20 }), fc.boolean(), (magnitude, places, negative) => {
        const expected = oracle(magnitude, places);
        const isZero = /^0*$/.test(expected.integer + expected.fraction);
        const text = formatDecimalFeet(negative ? -magnitude : magnitude, places);
        const number = places === 0 ? expected.integer : `${expected.integer}.${expected.fraction}`;
        expect(text).toBe(`${negative && !isZero ? '-' : ''}${number} ft`);
      }),
      { numRuns: 10000 },
    );
  });

  it('always writes a well-formed text within half a unit of the last place', () => {
    fc.assert(
      fc.property(fc.double({ min: -1e9, max: 1e9, noNaN: true }), fc.integer({ min: 0, max: 6 }), (feet, places) => {
        const text = formatDecimalFeet(feet, places);
        const form = places === 0 ? /^-?(0|[1-9]\d*) ft$/ : new RegExp(`^-?(0|[1-9]\\d*)\\.\\d{${places}} ft$`);
        expect(text).toMatch(form);
        const written = Number(text.slice(0, -3));
        expect(Object.is(written, -0)).toBe(false); // never "-0", "-0.00" ...
        expect(Math.abs(written - feet)).toBeLessThanOrEqual(0.5 * 10 ** -places * (1 + 1e-9) + Math.abs(feet) * 1e-15);
      }),
      { numRuns: 5000 },
    );
  });
});
