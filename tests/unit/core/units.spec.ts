// Black-box tests of src/core/units.ts, written from the contract only
// (docs/core-notes.md "units.ts" and clarifications C17 to C26, and the TSDoc
// of parseFeetInches, formatFeetInches and formatDecimalFeet).
//
// Every expected value below is a literal worked out by hand, or arithmetic
// written out here. The parsed value of a length is documented as
// `F + (I + n / d) / 12`, evaluated in exactly that form; `v()` writes that
// formula down once so each row can state F, I, n and d as read off the text.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  INCH_PRECISIONS,
  MAX_FORMAT_FEET,
  MAX_PARSED_FEET,
  PARSE_ERROR_MESSAGES,
  formatDecimalFeet,
  formatFeetInches,
  parseFeetInches,
} from '../../../src/core/index';
import type { ParseErrorCode } from '../../../src/core/index';
import { expectCoreError } from './helpers';

/** The documented value of a typed length: feet F, inches I, fraction n/d (each 0 when absent). */
const v = (F: number, I = 0, n = 0, d = 1): number => F + (I + n / d) / 12;

interface OkCase {
  readonly text: string;
  readonly feet: number;
  /** formatFeetInches(feet, { precision: 1/16 }), worked out by hand. */
  readonly normalized: string;
}
interface BadCase {
  readonly text: string;
  readonly code: ParseErrorCode;
}

const ok = (text: string, feet: number, normalized: string): OkCase => ({ text, feet, normalized });
const bad = (code: ParseErrorCode, ...texts: string[]): BadCase[] => texts.map((text) => ({ text, code }));

// Characters written as escapes so the code points are unmistakable.
const RSQUO = '\u2019'; // ’ right single quotation mark
const LSQUO = '\u2018'; // ‘ left single quotation mark
const PRIME = '\u2032'; // ′ prime
const RDQUO = '\u201D'; // ” right double quotation mark
const LDQUO = '\u201C'; // “ left double quotation mark
const DPRIME = '\u2033'; // ″ double prime
const NBSP = '\u00A0'; // no-break space
const HALF = '\u00BD'; // ½
const QUARTER = '\u00BC'; // ¼
const THREE_QUARTERS = '\u00BE'; // ¾
const EIGHTH = '\u215B'; // ⅛
const THREE_EIGHTHS = '\u215C'; // ⅜
const FIVE_EIGHTHS = '\u215D'; // ⅝
const SEVEN_EIGHTHS = '\u215E'; // ⅞

// ---------------------------------------------------------------------------
// parseFeetInches: accepted texts
// ---------------------------------------------------------------------------

const ACCEPTED: readonly OkCase[] = [
  // --- shape 1: a number, optionally with a feet mark, is feet
  ok('40', v(40), `40'-0"`),
  ok('40.5', v(40.5), `40'-6"`),
  ok('.5', v(0.5), `0'-6"`),
  ok('0.5', v(0.5), `0'-6"`),
  ok('00.5', v(0.5), `0'-6"`),
  ok('007', v(7), `7'-0"`),
  ok('1', v(1), `1'-0"`),
  ok(`40'`, v(40), `40'-0"`),
  ok('40 ft', v(40), `40'-0"`),
  ok('40ft', v(40), `40'-0"`),
  ok('40 ft.', v(40), `40'-0"`),
  ok('40ft.', v(40), `40'-0"`),
  ok('40 feet', v(40), `40'-0"`),
  ok('40 foot', v(40), `40'-0"`),
  ok('40 FT', v(40), `40'-0"`),
  ok('40 FT.', v(40), `40'-0"`),
  ok('40 Feet', v(40), `40'-0"`),
  ok(`40 '`, v(40), `40'-0"`), // a mark may be separated from its number by one space
  ok(`40.5'`, v(40.5), `40'-6"`),
  ok('40.5 ft', v(40.5), `40'-6"`),
  ok(`12.375'`, v(12.375), `12'-4 1/2"`), // 0.375 ft = 4.5 in
  ok('3.14159', v(3.14159), `3'-1 11/16"`), // 603.19 sixteenths -> 603 = 3 ft + 27/16 in
  ok('1,250', v(1250), `1250'-0"`),
  ok(`1,250'`, v(1250), `1250'-0"`),
  ok('1,250.5', v(1250.5), `1250'-6"`),
  ok('1,250 ft', v(1250), `1250'-0"`),
  ok('12,000', v(12000), `12000'-0"`),
  ok('100,000', v(100000), `100000'-0"`), // exactly the limit is accepted
  ok('100000', v(100000), `100000'-0"`),
  ok('100,000.0', v(100000), `100000'-0"`),
  ok('99999.99', v(99999.99), `99999'-11 7/8"`), // 11.88 in = 190.08 sixteenths -> 190 = 11 14/16
  ok('0.0001', v(0.0001), `0'-0"`), // far below 1/32 in: greater than zero, but shows as zero
  ok('  40  ', v(40), `40'-0"`),
  ok('\t40\n', v(40), `40'-0"`),
  ok(`40${NBSP}ft`, v(40), `40'-0"`),
  ok(`40${RSQUO}`, v(40), `40'-0"`),
  ok(`40${LSQUO}`, v(40), `40'-0"`),
  ok(`40${PRIME}`, v(40), `40'-0"`),

  // --- shape 2: a number with an inch mark is inches, 12 or more allowed
  ok('6"', v(0, 6), `0'-6"`),
  ok('6 in', v(0, 6), `0'-6"`),
  ok('6in', v(0, 6), `0'-6"`),
  ok('6 in.', v(0, 6), `0'-6"`),
  ok('6in.', v(0, 6), `0'-6"`),
  ok('6 inch', v(0, 6), `0'-6"`),
  ok('6 inches', v(0, 6), `0'-6"`),
  ok('6 IN', v(0, 6), `0'-6"`),
  ok('6 Inches', v(0, 6), `0'-6"`),
  ok('6 "', v(0, 6), `0'-6"`),
  ok('6.5"', v(0, 6.5), `0'-6 1/2"`),
  ok('6.5in.', v(0, 6.5), `0'-6 1/2"`),
  ok('.5"', v(0, 0.5), `0'-0 1/2"`),
  ok('0.5 in', v(0, 0.5), `0'-0 1/2"`),
  ok('0.01"', v(0, 0.01), `0'-0"`),
  ok('1"', v(0, 1), `0'-1"`),
  ok('12"', v(0, 12), `1'-0"`),
  ok('13.5"', v(0, 13.5), `1'-1 1/2"`),
  ok('52"', v(0, 52), `4'-4"`),
  ok('144"', v(0, 144), `12'-0"`),
  ok('150"', v(0, 150), `12'-6"`),
  ok('1000 in', v(0, 1000), `83'-4"`),
  ok('1200000"', v(0, 1200000), `100000'-0"`), // exactly 100,000 ft, written in inches
  ok(`6''`, v(0, 6), `0'-6"`), // two apostrophes are an inch mark
  ok(`40''`, v(0, 40), `3'-4"`), // ... so this is 40 inches, not 40 feet
  ok(`6${RDQUO}`, v(0, 6), `0'-6"`),
  ok(`6${LDQUO}`, v(0, 6), `0'-6"`),
  ok(`6${DPRIME}`, v(0, 6), `0'-6"`),
  ok(`6${RSQUO}${RSQUO}`, v(0, 6), `0'-6"`), // typographic marks are normalised first, then paired
  ok(`6${PRIME}${PRIME}`, v(0, 6), `0'-6"`),

  // --- shape 3: a fraction with an inch mark
  ok('1/2"', v(0, 0, 1, 2), `0'-0 1/2"`),
  ok('1/2 in', v(0, 0, 1, 2), `0'-0 1/2"`),
  ok('1/2 "', v(0, 0, 1, 2), `0'-0 1/2"`),
  ok('3/4"', v(0, 0, 3, 4), `0'-0 3/4"`),
  ok('15/16"', v(0, 0, 15, 16), `0'-0 15/16"`),
  ok('1/16 in', v(0, 0, 1, 16), `0'-0 1/16"`),
  ok('2/4"', v(0, 0, 2, 4), `0'-0 1/2"`), // an unreduced fraction is fine
  ok('1/3"', v(0, 0, 1, 3), `0'-0 5/16"`), // 5.33 sixteenths -> 5
  ok('1/64"', v(0, 0, 1, 64), `0'-0"`), // a quarter of a sixteenth -> 0
  ok('33/64"', v(0, 0, 33, 64), `0'-0 1/2"`), // 8.25 sixteenths -> 8
  ok(`${HALF}"`, v(0, 0, 1, 2), `0'-0 1/2"`),
  ok(`${QUARTER}"`, v(0, 0, 1, 4), `0'-0 1/4"`),
  ok(`${THREE_QUARTERS}"`, v(0, 0, 3, 4), `0'-0 3/4"`),
  ok(`${EIGHTH}"`, v(0, 0, 1, 8), `0'-0 1/8"`),
  ok(`${THREE_EIGHTHS}"`, v(0, 0, 3, 8), `0'-0 3/8"`),
  ok(`${FIVE_EIGHTHS}"`, v(0, 0, 5, 8), `0'-0 5/8"`),
  ok(`${SEVEN_EIGHTHS}"`, v(0, 0, 7, 8), `0'-0 7/8"`),

  // --- shape 4: whole inches below 12, a fraction and an inch mark
  ok('6 1/2"', v(0, 6, 1, 2), `0'-6 1/2"`),
  ok('6-1/2"', v(0, 6, 1, 2), `0'-6 1/2"`),
  ok('6 - 1/2"', v(0, 6, 1, 2), `0'-6 1/2"`),
  ok('6 1/2 in', v(0, 6, 1, 2), `0'-6 1/2"`),
  ok('6 1/2 inches', v(0, 6, 1, 2), `0'-6 1/2"`),
  ok(`6${HALF}"`, v(0, 6, 1, 2), `0'-6 1/2"`),
  ok(`6 ${HALF}"`, v(0, 6, 1, 2), `0'-6 1/2"`),
  ok('6 2/4"', v(0, 6, 2, 4), `0'-6 1/2"`),
  ok('6 1/3"', v(0, 6, 1, 3), `0'-6 5/16"`), // 101.33 sixteenths -> 101 = 6 5/16
  ok(`3${THREE_QUARTERS}"`, v(0, 3, 3, 4), `0'-3 3/4"`),
  ok('0 1/2"', v(0, 0, 1, 2), `0'-0 1/2"`),
  ok('11 1/2"', v(0, 11, 1, 2), `0'-11 1/2"`), // 11 is the largest whole number read as inches here
  ok(`11${HALF}"`, v(0, 11, 1, 2), `0'-11 1/2"`),
  ok('11 15/16"', v(0, 11, 15, 16), `0'-11 15/16"`),

  // --- shape 5: feet and inches
  ok(`40' 6"`, v(40, 6), `40'-6"`),
  ok(`40'-6"`, v(40, 6), `40'-6"`),
  ok(`40'6"`, v(40, 6), `40'-6"`),
  ok(`40'6`, v(40, 6), `40'-6"`),
  ok('40 6', v(40, 6), `40'-6"`),
  ok('40-6', v(40, 6), `40'-6"`),
  ok('40 6"', v(40, 6), `40'-6"`), // after two numbers an inch mark needs no feet mark
  ok('40 6 in', v(40, 6), `40'-6"`),
  ok('40 ft 6 in', v(40, 6), `40'-6"`),
  ok('40 ft 6', v(40, 6), `40'-6"`),
  ok('40ft6in', v(40, 6), `40'-6"`),
  ok('40ft 6in', v(40, 6), `40'-6"`),
  ok('40ft.6in.', v(40, 6), `40'-6"`), // "ft." and "in." take their dot
  ok('40ft.6', v(40, 6), `40'-6"`),
  ok(`40'.6`, v(40, 0.6), `40'-0 5/8"`), // ... but after ' the dot starts the number: 0.6 in = 9.6 sixteenths -> 10
  ok('40 ft. 6 in.', v(40, 6), `40'-6"`),
  ok('40 feet 6 inches', v(40, 6), `40'-6"`),
  ok('40feet6inches', v(40, 6), `40'-6"`),
  ok('40 foot 6 inch', v(40, 6), `40'-6"`),
  ok('40 FT 6 IN', v(40, 6), `40'-6"`),
  ok(`40'6''`, v(40, 6), `40'-6"`),
  ok(`40' 6''`, v(40, 6), `40'-6"`),
  ok(`40${RSQUO} 6${RDQUO}`, v(40, 6), `40'-6"`),
  ok(`40${RSQUO}6${RSQUO}${RSQUO}`, v(40, 6), `40'-6"`),
  ok(`40${PRIME} 6${DPRIME}`, v(40, 6), `40'-6"`),
  ok(`40${PRIME}-6${DPRIME}`, v(40, 6), `40'-6"`),
  ok(`40' - 6"`, v(40, 6), `40'-6"`),
  ok('40 - 6', v(40, 6), `40'-6"`),
  ok('40- 6', v(40, 6), `40'-6"`),
  ok('40 -6', v(40, 6), `40'-6"`),
  ok(`40 ' 6 "`, v(40, 6), `40'-6"`),
  ok(`40 '6`, v(40, 6), `40'-6"`),
  ok(`40'\t6"`, v(40, 6), `40'-6"`),
  ok(`40'\n6"`, v(40, 6), `40'-6"`),
  ok(`40'-6"\n`, v(40, 6), `40'-6"`),
  ok(`  40'   6"  `, v(40, 6), `40'-6"`),
  ok(`40${NBSP}ft${NBSP}6${NBSP}in`, v(40, 6), `40'-6"`),
  ok(`040' 06"`, v(40, 6), `40'-6"`),
  ok(`12'6"`, v(12, 6), `12'-6"`),
  ok(`3' 4"`, v(3, 4), `3'-4"`),
  ok(`40' 11"`, v(40, 11), `40'-11"`),
  ok(`40' 0"`, v(40, 0), `40'-0"`),
  ok(`10'-0"`, v(10, 0), `10'-0"`),
  ok('10 0', v(10, 0), `10'-0"`),
  ok(`0' 6"`, v(0, 6), `0'-6"`),
  ok('0-6', v(0, 6), `0'-6"`),
  ok('0 6', v(0, 6), `0'-6"`),
  ok(`40' 6.5"`, v(40, 6.5), `40'-6 1/2"`),
  ok('40 6.5', v(40, 6.5), `40'-6 1/2"`),
  ok(`40' .5"`, v(40, 0.5), `40'-0 1/2"`),
  ok(`40' 11.99"`, v(40, 11.99), `41'-0"`), // 191.84 sixteenths -> 192: carries into the feet
  ok(`40' 11.999"`, v(40, 11.999), `41'-0"`), // just under 12 inches is still in range
  ok(`1,250' 6"`, v(1250, 6), `1250'-6"`),
  ok('1,250 6', v(1250, 6), `1250'-6"`),
  ok(`100000' 0"`, v(100000, 0), `100000'-0"`),
  ok(`100,000' 0"`, v(100000, 0), `100000'-0"`),

  // --- shape 6: feet, whole inches and a fraction
  ok(`40' 6 1/2"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40'-6 1/2"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40'6 1/2"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40'6-1/2"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40'-6-1/2"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40' 6 1/2`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40 6 1/2', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40-6-1/2', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40 - 6 - 1/2', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40-6 1/2', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40 6-1/2', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40 6 1/2"', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40 6 1/2 in', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40 ft 6 1/2 in', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok('40ft 6 1/2in', v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40' 6${HALF}"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40'-6${HALF}"`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40${PRIME} 6 ${HALF}${DPRIME}`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40${RSQUO}-6 1/2${RDQUO}`, v(40, 6, 1, 2), `40'-6 1/2"`),
  ok(`40' 6 1/3"`, v(40, 6, 1, 3), `40'-6 5/16"`),
  ok(`40' 0 1/2"`, v(40, 0, 1, 2), `40'-0 1/2"`),
  ok(`40' 11 15/16"`, v(40, 11, 15, 16), `40'-11 15/16"`),
  ok(`12' 6 3/4"`, v(12, 6, 3, 4), `12'-6 3/4"`),
  ok(`12'-0 1/2"`, v(12, 0, 1, 2), `12'-0 1/2"`),
  ok(`0'-0 1/2"`, v(0, 0, 1, 2), `0'-0 1/2"`),
  ok('1,250-6-1/2', v(1250, 6, 1, 2), `1250'-6 1/2"`),

  // --- shape 7: feet and a fraction of an inch; both marks are needed
  ok(`40' 1/2"`, v(40, 0, 1, 2), `40'-0 1/2"`),
  ok(`40'1/2"`, v(40, 0, 1, 2), `40'-0 1/2"`),
  ok(`40'-1/2"`, v(40, 0, 1, 2), `40'-0 1/2"`),
  ok(`40'${HALF}"`, v(40, 0, 1, 2), `40'-0 1/2"`),
  ok('40 ft 1/2 in', v(40, 0, 1, 2), `40'-0 1/2"`),
  ok(`40' 3/4 in`, v(40, 0, 3, 4), `40'-0 3/4"`),
  ok(`0' 1/2"`, v(0, 0, 1, 2), `0'-0 1/2"`),
];

// ---------------------------------------------------------------------------
// parseFeetInches: refused texts
// ---------------------------------------------------------------------------

const REFUSED: readonly BadCase[] = [
  // Nothing left after tidying (white space is whatever \s matches).
  ...bad('EMPTY', '', '   ', '\t\n', '\r\n', NBSP, '\u2003', '\uFEFF'),

  // Not one of the shapes, or a character or word the grammar does not have.
  ...bad(
    'NOT_A_LENGTH',
    'abc',
    'forty',
    '1,25', // groups must be three digits
    '1,2500',
    ',250',
    '1,,250',
    '1250,',
    '12,50',
    '40,5', // a decimal comma is not a thousands separator
    // C111: a grouped number does not start with 0. "0,500" is half a foot written with a decimal
    // comma, never 500 ft; nobody groups a number under 1,000.
    '0,500',
    '0,250',
    '0,125',
    '00,500',
    '000,006',
    '0,000', // not ZERO either: the text is not a number of the grammar at all
    '01,250',
    '012,500',
    '0,001,250',
    '0,500.5',
    `0,500'`,
    '0,500 ft',
    '0,500 6',
    `0,500' 6"`,
    '0,500-6-1/2',
    '-0,500',
    '1.250,5',
    '40.', // a decimal needs digits after the point
    '.',
    '40..5',
    '4.0.5',
    '6.in',
    '40 . 5',
    '40 ,5',
    '40 6 3', // three numbers need the third to be a fraction
    '1 2 3 4',
    `6" 40'`, // inches before feet
    `40' 6" 3`,
    `40'6"7`,
    `40' 6'`,
    `40 6'`,
    '40" 6"',
    `40" 6'`,
    `40' 6" 1/2`, // the inch mark goes after the fraction
    `1/2'`, // fractional feet: no rule accepts them
    // ... also when a fraction of an inch follows: a fraction can never be the feet number (C19, C118)
    `1/2' 1/2"`,
    `1/2'-1/2"`,
    '1/2 ft 1/2 in',
    `3/4' 1/2`,
    `1/2' 6"`,
    `1/2' 6 1/2"`,
    '1/2 ft 6',
    `40 1/2'`,
    '1/2 ft',
    '40 6 1/2 ft',
    '40.5 1/2', // a decimal cannot be followed by a fraction
    '40.5 1/2"',
    '6.5 1/2"',
    `40' 6.5 1/2"`,
    '1,250 1/2', // a grouped number is not a whole number W of the shape table
    '1/2 1/2"',
    '1/2 6"',
    '40 1/2 6',
    '40 6 1/2 3',
    '1,250"', // thousands separators in the feet number only
    `40' 1,250"`,
    '40 1,250',
    '40 feets',
    '6 ins',
    '6 inchs',
    '40 f',
    '40 m',
    '40 yd',
    '40 cm',
    '40 ft ft',
    '40 in ft',
    '40ft6in3',
    `40'-6" TYP`,
    '+40', // no sign
    '1e3', // no exponent
    '0x10',
    'Infinity',
    'NaN',
    '-abc', // shape is checked before the minus
    '-',
    '--5',
    '-1,25',
    '40-',
    `40'-`,
    '40--6',
    '40\u20136', // en dash: only the ASCII hyphen is a hyphen
    '40\u20146', // em dash
    '\u22125', // minus sign U+2212
    '"',
    `'`,
    'ft',
    'in',
    `'40`,
    '"6',
    `40'''`, // '' pairs from the left: 40"'
    '1/2/3',
    '/2',
    '1/',
    '1//2',
    '40 6/',
    '40\u200B', // zero-width space is not white space
    '\uFF14\uFF10', // full-width digits
    '40\u02B9', // modifier letter prime
    '40\u00B4', // acute accent
    '40`',
    '1\u20442"', // fraction slash
    `40${RSQUO} 6${RDQUO}.`, // a sentence's full stop pasted along
    `(40'-6")`,
    '\u224840', // ≈40
    '40\u00B0', // 40°
    '#40',
    '$40',
    '=40',
    '40!',
    '40:6',
    '40;6',
    '40_6',
    '40\\6',
  ),

  // A leading minus, whatever follows, as long as the shape is a length.
  ...bad(
    'NEGATIVE',
    '-5',
    '-0', // before ZERO
    '- 5',
    '-40.5',
    `-40' 6"`,
    '-6"',
    '-1/2"',
    '-40 1/2', // before AMBIGUOUS
    '-1/2',
    '-6 5/4"', // before BAD_FRACTION
    `-40.5' 6"`, // before MIXED_DECIMAL_FEET
    `-40' 12"`, // before INCHES_OUT_OF_RANGE
    '-100001', // before TOO_LARGE
    `-3'-4"`, // what formatFeetInches prints for a negative length
  ),

  // Two readings a factor of twelve apart: refused rather than guessed.
  ...bad(
    'AMBIGUOUS',
    '40 1/2',
    '40-1/2',
    '1/2',
    '15/16',
    '6 1/2', // no inch mark, so even 6 1/2 is not read as inches
    '6-1/2',
    '0 1/2',
    `40' 1/2`, // feet mark but no inch mark
    `40'1/2`,
    '40 ft 1/2',
    '40 1/2"', // 40.5 in or 40 ft 1/2 in
    '12 1/2"', // 12 is the smallest whole number refused here
    '12-1/2"',
    '100 1/2 in',
    `40${HALF}`,
    HALF,
    `12${HALF}"`,
    `40 ${HALF}"`,
    '40 5/4"', // before BAD_FRACTION
    '5/4',
    '1/0',
    `40' 5/4`,
  ),

  // Denominator 0, or numerator not below the denominator.
  ...bad(
    'BAD_FRACTION',
    '1/0"',
    '5/4"',
    '2/2"',
    '0/0"',
    '6 1/0"',
    '6 5/4"',
    '6 2/2"',
    `40' 5/4"`,
    `40' 6 1/0"`,
    `40' 11 16/16"`,
    '40 6 3/2',
    '40 6 0/0',
    `40.5' 6 5/4"`, // before MIXED_DECIMAL_FEET
    `40' 12 5/4"`, // before INCHES_OUT_OF_RANGE
  ),

  // A feet number with a decimal point, followed by inches.
  ...bad(
    'MIXED_DECIMAL_FEET',
    `40.5' 6"`,
    `40.0' 6"`,
    '40.5 6',
    '40.5-6',
    '40.5 ft 6 in',
    `.5' 6"`,
    `1,250.5' 6"`,
    `40.5' 6 1/2"`,
    '40.5 6 1/2',
    `40.5' 1/2"`,
    `40.5' 12"`, // before INCHES_OUT_OF_RANGE
    `0.0' 0"`, // before ZERO
  ),

  // Feet given, and inches (fraction included) of 12 or more.
  ...bad(
    'INCHES_OUT_OF_RANGE',
    `40' 12"`,
    `40'12`,
    '40 12',
    '40-12',
    '40 ft 12 in',
    `40' 12.0"`,
    `40' 12.5"`,
    `40' 100"`,
    `40' 12 1/2"`,
    '40 12 1/2',
    `0' 12"`,
    `6' 40`, // "6 feet 40 inches"
    `100,001' 12"`, // before TOO_LARGE
  ),

  // A length of zero.
  ...bad(
    'ZERO',
    '0',
    '00',
    '0.0',
    '.0',
    `0'`,
    '0 ft',
    '0"',
    '0 in',
    `0' 0"`,
    '0-0',
    '0 0',
    '0 0 0/2',
    '0/2"',
    '0/5 in',
    '0 0/2"',
    `0' 0/2"`,
    `0.${'0'.repeat(400)}1`, // too small for a double: reads as 0
  ),

  // More than 100,000 ft.
  ...bad(
    'TOO_LARGE',
    '100000.01',
    '100001',
    '100,001',
    '1,000,000',
    '12,000,000',
    `100,000' 1"`,
    `100000' 0.001"`,
    `100000' 0 1/2"`,
    `100,000' 1/2"`,
    '1200001"',
    '1200000.5 in',
    '100000.00000000001', // one part in 10^16 over the limit still reads as a double above 100000
    '9'.repeat(400), // too long for a double: reads as infinity
  ),
];

describe('parseFeetInches', () => {
  describe('the tables themselves', () => {
    it('cover at least 150 cases, each text once', () => {
      const texts = [...ACCEPTED.map((c) => c.text), ...REFUSED.map((c) => c.text)];
      expect(texts.length).toBeGreaterThanOrEqual(150);
      expect(new Set(texts).size).toBe(texts.length);
    });

    it('cover every rejection code', () => {
      const codes = new Set(REFUSED.map((c) => c.code));
      expect([...codes].sort()).toEqual(
        [
          'AMBIGUOUS',
          'BAD_FRACTION',
          'EMPTY',
          'INCHES_OUT_OF_RANGE',
          'MIXED_DECIMAL_FEET',
          'NEGATIVE',
          'NOT_A_LENGTH',
          'TOO_LARGE',
          'ZERO',
        ].sort(),
      );
    });
  });

  describe('accepts', () => {
    for (const c of ACCEPTED) {
      it(`${JSON.stringify(c.text)} as ${c.normalized}`, () => {
        const result = parseFeetInches(c.text);
        expect(result).toStrictEqual({ ok: true, feet: c.feet, normalized: c.normalized });
      });
    }
  });

  describe('refuses', () => {
    for (const c of REFUSED) {
      const title = c.text.length > 60 ? `${c.text.slice(0, 20)}... (${c.text.length} characters)` : c.text;
      it(`${JSON.stringify(title)} as ${c.code}`, () => {
        const result = parseFeetInches(c.text);
        expect(result).toStrictEqual({ ok: false, code: c.code, message: PARSE_ERROR_MESSAGES[c.code] });
      });
    }
  });

  describe('worked values', () => {
    it('reads the documented examples to the last bit', () => {
      // Literals from the TSDoc; v() above must agree with them.
      const cases: readonly (readonly [string, number])[] = [
        ['6.5"', 0.5416666666666666],
        ['1/2"', 0.041666666666666664],
        [`40' 6 1/2"`, 40.541666666666664],
        [`40' 1/2"`, 40.041666666666664],
        [`40' 11.99"`, 40.99916666666667],
        ['150"', 12.5],
        [`40' 6"`, 40.5],
      ];
      for (const [text, feet] of cases) {
        const result = parseFeetInches(text);
        expect(result.ok, text).toBe(true);
        if (result.ok) expect(result.feet, text).toBe(feet);
      }
    });

    it('reads each number as the nearest double of its decimal text', () => {
      // 100000 + 1e-12 is closer to 100000 than to the next double above it, so this is exactly the limit.
      expect(Number('100000.000000000001')).toBe(100000);
      expect(parseFeetInches('100000.000000000001')).toStrictEqual({
        ok: true,
        feet: 100000,
        normalized: `100000'-0"`,
      });

      // A subnormal number is tiny but not zero.
      const tinyText = `0.${'0'.repeat(320)}1`;
      const tiny = Number(tinyText);
      expect(tiny).toBeGreaterThan(0);
      expect(parseFeetInches(tinyText)).toStrictEqual({ ok: true, feet: tiny, normalized: `0'-0"` });
    });

    it('accepts exactly 100,000 ft and nothing above it', () => {
      expect(MAX_PARSED_FEET).toBe(100000);
      for (const text of ['100000', '100,000', `100000'`, '100000 ft', '1200000"', `100000' 0"`, `99999' 12"`]) {
        const result = parseFeetInches(text);
        if (text === `99999' 12"`) {
          // 99999 ft 12 in would be the limit too, but 12 inches after feet is out of range.
          expect(result).toMatchObject({ ok: false, code: 'INCHES_OUT_OF_RANGE' });
        } else {
          expect(result, text).toMatchObject({ ok: true, feet: 100000 });
        }
      }
      // The smallest steps above the limit that the three notations can express.
      expect(parseFeetInches(`100000' 0.0001"`)).toMatchObject({ ok: false, code: 'TOO_LARGE' });
      expect(parseFeetInches('100000.0001')).toMatchObject({ ok: false, code: 'TOO_LARGE' });
      expect(parseFeetInches('1200000.01"')).toMatchObject({ ok: false, code: 'TOO_LARGE' });
    });

    it('treats 11.999 inches after feet as in range and 12 as out of range', () => {
      const under = parseFeetInches(`7' 11.999"`);
      expect(under).toMatchObject({ ok: true, feet: 7 + (11.999 + 0) / 12 });
      expect(parseFeetInches(`7' 12"`)).toMatchObject({ ok: false, code: 'INCHES_OUT_OF_RANGE' });
      expect(parseFeetInches(`7' 11 15/16"`)).toMatchObject({ ok: true, feet: 7 + (11 + 15 / 16) / 12 });
      // The same twelve inches without feet is simply one foot.
      expect(parseFeetInches('12"')).toMatchObject({ ok: true, feet: 1 });
      expect(parseFeetInches('96"')).toMatchObject({ ok: true, feet: 8 });
    });

    it('reads what formatFeetInches prints (fixed samples)', () => {
      // Outputs of the formatter as the contract documents them, typed back in.
      const samples: readonly (readonly [string, number])[] = [
        [`12'-6"`, 12.5],
        [`12'-0"`, 12],
        [`0'-6"`, 0.5],
        [`12'-6 1/2"`, 12 + (6 + 1 / 2) / 12],
        [`12'-0 1/2"`, 12 + (0 + 1 / 2) / 12],
        [`1250'-0"`, 1250],
        ['6"', 0.5],
        ['6 1/2"', (6 + 1 / 2) / 12],
        ['1/2"', (0 + 1 / 2) / 12],
        ['12.50 ft', 12.5],
      ];
      for (const [text, feet] of samples) {
        expect(parseFeetInches(text), text).toMatchObject({ ok: true, feet });
      }
    });
  });

  // Owner decision OD1 (2026-12-18, final wording): a typed decimal is decimal feet and is shown back in feet and
  // inches. It is never read as "feet.inches", and a decimal point is never refused for being a decimal point.
  describe('a typed decimal is decimal feet, shown back in feet and inches (OD1)', () => {
    it('reads the owner decision\'s own examples', () => {
      expect(parseFeetInches('10.5')).toStrictEqual({ ok: true, feet: 10.5, normalized: `10'-6"` });
      expect(parseFeetInches('125.50')).toStrictEqual({ ok: true, feet: 125.5, normalized: `125'-6"` });
      expect(parseFeetInches(`125.50'`)).toStrictEqual({ ok: true, feet: 125.5, normalized: `125'-6"` });
      // 10.11 ft: 0.11 ft = 1.32 in = 21.12 sixteenths -> 21 = 1 5/16 in
      expect(parseFeetInches('10.11')).toStrictEqual({ ok: true, feet: 10.11, normalized: `10'-1 5/16"` });
    });

    it('never reads the digits after the point as inches', () => {
      // Each text, the decimal feet it is, and the feet-and-inches value it must NOT be.
      const cases: readonly (readonly [string, number, number, string])[] = [
        ['10.11', 10.11, 10 + 11 / 12, `10'-1 5/16"`],
        ['40.5', 40.5, 40 + 5 / 12, `40'-6"`],
        ['40.05', 40.05, 40 + 5 / 12, `40'-0 5/8"`], // 0.6 in = 9.6 sixteenths -> 10
        ['10.10', 10.1, 10 + 10 / 12, `10'-1 3/16"`], // 1.2 in = 19.2 sixteenths -> 19
        ['10.6', 10.6, 10.5, `10'-7 3/16"`], // 7.2 in = 115.2 sixteenths -> 115 = 7 3/16
        ['10.06', 10.06, 10.5, `10'-0 3/4"`], // 0.72 in = 11.52 sixteenths -> 12
        ['1,250.6', 1250.6, 1250.5, `1250'-7 3/16"`],
        ['0.3', 0.3, 0.25, `0'-3 5/8"`], // 3.6 in = 57.6 sixteenths -> 58 = 3 10/16
      ];
      for (const [text, feet, notFeet, normalized] of cases) {
        const result = parseFeetInches(text);
        expect(result, text).toStrictEqual({ ok: true, feet, normalized });
        if (result.ok) expect(result.feet, text).not.toBe(notFeet);
      }
    });

    it('accepts digits after the point that would be out of range as inches, and any number of them', () => {
      // "Refusing every decimal point" and "feet.inches" are both withdrawn: none of these is refused.
      expect(parseFeetInches('10.12')).toStrictEqual({ ok: true, feet: 10.12, normalized: `10'-1 7/16"` }); // 23.04 -> 23
      expect(parseFeetInches('40.50')).toStrictEqual({ ok: true, feet: 40.5, normalized: `40'-6"` });
      expect(parseFeetInches('40.99')).toStrictEqual({ ok: true, feet: 40.99, normalized: `40'-11 7/8"` }); // 190.08 -> 190
      expect(parseFeetInches('40.125')).toStrictEqual({ ok: true, feet: 40.125, normalized: `40'-1 1/2"` });
      expect(parseFeetInches('40.0625')).toStrictEqual({ ok: true, feet: 40.0625, normalized: `40'-0 3/4"` });
      expect(parseFeetInches('10.0')).toStrictEqual({ ok: true, feet: 10, normalized: `10'-0"` });
      expect(parseFeetInches('40.5 ft')).toStrictEqual({ ok: true, feet: 40.5, normalized: `40'-6"` });
      expect(parseFeetInches('.25')).toStrictEqual({ ok: true, feet: 0.25, normalized: `0'-3"` });
    });

    it('has no DECIMAL_FEET code: decimal feet followed by inches are still MIXED_DECIMAL_FEET', () => {
      expect(Object.keys(PARSE_ERROR_MESSAGES)).not.toContain('DECIMAL_FEET');
      expect(Object.keys(PARSE_ERROR_MESSAGES)).toContain('MIXED_DECIMAL_FEET');
      for (const text of [`10.5' 6"`, '10.5 6', '10.5-6', `125.50' 3"`, `10.11' 1/2"`]) {
        expect(parseFeetInches(text), text).toMatchObject({ ok: false, code: 'MIXED_DECIMAL_FEET' });
      }
    });

    it('reads any decimal typed with up to four decimals as exactly that many feet (property)', () => {
      const digit = fc.constantFrom(...'0123456789'.split(''));
      const decimals = fc.array(digit, { minLength: 1, maxLength: 4 }).map((d) => d.join(''));
      const whole = fc.oneof(
        fc.integer({ min: 0, max: 99999 }),
        fc.integer({ min: 0, max: 120 }),
        fc.constantFrom(0, 1, 9, 10, 11, 12, 99, 999, 99999),
      );
      const mark = fc.constantFrom('', '', '', `'`, ' ft', 'ft', ' feet', ` '`, ' FT.');
      const grouped = (n: number): string => {
        const text = String(n);
        return text.length > 3 ? `${text.slice(0, -3)},${text.slice(-3)}` : text;
      };
      let accepted = 0;
      fc.assert(
        fc.property(whole, decimals, mark, fc.boolean(), fc.boolean(), (F, digits, feetMark, group, dropZero) => {
          const wholeText = F === 0 && dropZero ? '' : group ? grouped(F) : String(F);
          const text = `${wholeText}.${digits}${feetMark}`;
          // The value a person means by the decimal numeral: the nearest double of it.
          const x = Number(`${F}.${digits}`);
          const result = parseFeetInches(text);
          if (x === 0) {
            expect(result, text).toMatchObject({ ok: false, code: 'ZERO' });
            return;
          }
          expect(result.ok, text).toBe(true);
          if (!result.ok) return;
          accepted += 1;
          expect(result.feet, text).toBe(x);
          expect(result.normalized, text).toBe(formatFeetInches(x, { precision: 1 / 16 }));
          // shown back in feet and inches: no decimal point and no "ft"
          expect(result.normalized, text).not.toContain('.');
          expect(result.normalized.toLowerCase(), text).not.toContain('ft');
          expect(result.normalized, text).toMatch(/^\d+'-(\d|1[01])( \d{1,2}\/(2|4|8|16))?"$/);
          // never feet.inches: one or two digits after the point that could be an inch count are still a decimal
          const asInches = Number(digits);
          if (digits.length <= 2 && asInches >= 1 && asInches <= 11) {
            expect(result.feet, text).not.toBe(F + asInches / 12);
          }
        }),
        { seed: 20261218, numRuns: 2000 },
      );
      expect(accepted).toBeGreaterThan(1500);
    });

    it('reads the forms the owner types and the decimal as one and the same length', () => {
      // OD1 (a): 10-6, 10' 6" and 10 6 are how the owner works; 10.5 is the same ten and a half feet.
      const tenSix = [`10-6`, `10' 6"`, `10 6`, `10'-6"`, `10'6"`, `10'6`, `10 ft 6 in`, `126"`, `10.5`, `10.5'`, `10.50`, `10.500 ft`];
      for (const text of tenSix) {
        expect(parseFeetInches(text), text).toStrictEqual({ ok: true, feet: 10.5, normalized: `10'-6"` });
      }
      // 125'-6", the other example of the decision, typed both ways
      for (const text of [`125-6`, `125' 6"`, `125 6`, `125.5`, `125.50'`, `1506"`]) {
        expect(parseFeetInches(text), text).toStrictEqual({ ok: true, feet: 125.5, normalized: `125'-6"` });
      }
      // The decimal that looks like the feet-and-inches form is another length: 10.6 ft is 10 ft 7 3/16 in, and
      // 10.11 ft is an inch and five sixteenths past 10 ft, almost ten inches short of 10 ft 11 in.
      expect(parseFeetInches('10-6')).not.toStrictEqual(parseFeetInches('10.6'));
      const decimal = parseFeetInches('10.11');
      const feetInches = parseFeetInches('10-11');
      expect(feetInches).toStrictEqual({ ok: true, feet: 10 + (11 + 0) / 12, normalized: `10'-11"` });
      expect(decimal).toStrictEqual({ ok: true, feet: 10.11, normalized: `10'-1 5/16"` });
      if (decimal.ok && feetInches.ok) expect((feetInches.feet - decimal.feet) * 12).toBeCloseTo(9.68, 9); // inches apart
    });

    it('reads every decimal of up to four places as exactly that many feet, shown in sixteenths worked out in whole numbers (exhaustive)', () => {
      // Ground truth without floating point. A length typed as F.dddd is `units` ten-thousandths of a foot (or
      // tenths, hundredths, thousandths). In sixteenths of an inch that is units * 192 / 10^places, rounded to the
      // nearest whole number. No such decimal lies exactly half-way between two sixteenths (units * 384 has at least
      // seven factors of 2, an odd multiple of 10^places has at most four), and the nearest any comes to half-way
      // is 0.0008 of a sixteenth, far more than the rounding error of a double at these sizes. So the whole-number
      // result below is what C25 must print, whichever way a tie would go.
      const shown = (units: bigint, places: number): string => {
        const scale = 10n ** BigInt(places);
        const sixteenths = (units * 384n + scale) / (2n * scale); // round to nearest, in whole numbers
        const feet = sixteenths / 192n;
        const rest = sixteenths % 192n;
        const inches = rest / 16n;
        let num = rest % 16n;
        let den = 16n;
        while (num !== 0n && num % 2n === 0n) {
          num /= 2n;
          den /= 2n;
        }
        return num === 0n ? `${feet}'-${inches}"` : `${feet}'-${inches} ${num}/${den}"`;
      };
      // the tool itself, on values worked by hand
      expect(shown(105n, 1)).toBe(`10'-6"`);
      expect(shown(1011n, 2)).toBe(`10'-1 5/16"`); // 10.11 ft: 21.12 sixteenths past 10 ft
      expect(shown(12550n, 2)).toBe(`125'-6"`);
      expect(shown(999999999n, 4)).toBe(`100000'-0"`); // 99999.9999 ft is 0.02 sixteenths short of 100,000 ft

      // [the whole feet, how they are typed]
      const wholes: readonly (readonly [number, string])[] = [
        [0, '0'],
        [0, ''],
        [1, '1'],
        [9, '9'],
        [10, '10'],
        [11, '11'],
        [12, '12'],
        [125, '125'],
        [1250, '1,250'],
        [99999, '99999'],
        [99999, '99,999'],
      ];
      const wrong: string[] = [];
      let read = 0;
      for (const [F, wholeText] of wholes) {
        for (let places = 1; places <= 4; places += 1) {
          const count = 10 ** places;
          for (let d = 0; d < count; d += 1) {
            const digits = String(d).padStart(places, '0');
            const text = `${wholeText}.${digits}`;
            const x = Number(`${F}.${digits}`); // the nearest double of the decimal numeral
            const result = parseFeetInches(text);
            if (F === 0 && d === 0) {
              if (result.ok || result.code !== 'ZERO') wrong.push(`${text}: expected ZERO, got ${JSON.stringify(result)}`);
              continue;
            }
            read += 1;
            const normalized = shown(BigInt(F) * BigInt(count) + BigInt(d), places);
            if (!result.ok || result.feet !== x || result.normalized !== normalized) {
              wrong.push(`${text}: expected ${x} ft shown as ${normalized}, got ${JSON.stringify(result)}`);
            }
          }
        }
      }
      expect(wrong.slice(0, 10)).toEqual([]);
      expect(wrong).toHaveLength(0);
      expect(read).toBe(11 * 11110 - 2 * 4); // every decimal but the zeros
    });
  });

  // C107: two readings that follow from C20 and C21 and stay as they are. They matter more now that a typed
  // decimal is expected (OD1): each is a slip away from a decimal, and each is read as the rules say, not guessed.
  describe('a space before the point, and a comma (C107)', () => {
    it('reads "10 .5" as 10 ft and half an inch: two numbers, the second a decimal number of inches', () => {
      // 10 + 0.5 / 12 ft; half an inch is 8 sixteenths: 10'-0 1/2"
      expect(parseFeetInches('10 .5')).toStrictEqual({ ok: true, feet: 10 + 0.5 / 12, normalized: `10'-0 1/2"` });
      expect(parseFeetInches(`10'.5`)).toStrictEqual({ ok: true, feet: 10 + 0.5 / 12, normalized: `10'-0 1/2"` });
      expect(parseFeetInches('10 .5"')).toStrictEqual({ ok: true, feet: 10 + 0.5 / 12, normalized: `10'-0 1/2"` });
      // it is not the ten and a half feet of "10.5", and the read-back differs by five and a half inches
      expect(parseFeetInches('10.5')).toStrictEqual({ ok: true, feet: 10.5, normalized: `10'-6"` });
      // a point with a space after it, or two points, is no number at all (C20: not `40.`)
      for (const text of ['10. 5', '10 . 5', '10..5', '10.5.']) {
        expect(parseFeetInches(text), text).toMatchObject({ ok: false, code: 'NOT_A_LENGTH' });
      }
      // a decimal first, then a second number: decimal feet with inches, refused (C23)
      expect(parseFeetInches('.5 6')).toMatchObject({ ok: false, code: 'MIXED_DECIMAL_FEET' });
    });

    it('never reads a decimal comma as a thousands separator: "0,500" is refused, not 500 ft (C111)', () => {
      // The costly reading: a calibration distance typed the continental way, half a foot as "0,500",
      // taken as 500 ft, makes every length on the sheet 1,000 times too long.
      for (const text of ['0,500', '0,125', '0,250', '00,500', '000,006', '0,001', '0,999', '0,500.0', '0,000']) {
        const result = parseFeetInches(text);
        expect(result, text).toMatchObject({ ok: false, code: 'NOT_A_LENGTH' });
        expect(result, text).not.toHaveProperty('feet');
      }
      // every three-digit tail after "0," (or "00," or "000,"), with and without a feet mark
      for (let tail = 0; tail <= 999; tail++) {
        const digits = String(tail).padStart(3, '0');
        for (const head of ['0', '00', '000']) {
          for (const mark of ['', `'`, ' ft']) {
            const text = `${head},${digits}${mark}`;
            expect(parseFeetInches(text), text).toMatchObject({ ok: false, code: 'NOT_A_LENGTH' });
          }
        }
      }
      // the first group of a grouped number is 1 to 999, written without a leading zero
      for (const text of ['01,250', '001,250', '012,500', '0,001,250', '00,012,500']) {
        expect(parseFeetInches(text), text).toMatchObject({ ok: false, code: 'NOT_A_LENGTH' });
      }
      // what stays: real thousands, and a leading zero on a number that is not grouped
      expect(parseFeetInches('1,000')).toStrictEqual({ ok: true, feet: 1000, normalized: `1000'-0"` });
      expect(parseFeetInches('1,001.5')).toStrictEqual({ ok: true, feet: 1001.5, normalized: `1001'-6"` });
      expect(parseFeetInches('10,000')).toStrictEqual({ ok: true, feet: 10000, normalized: `10000'-0"` });
      expect(parseFeetInches('100,000')).toStrictEqual({ ok: true, feet: 100000, normalized: `100000'-0"` });
      expect(parseFeetInches('0500')).toStrictEqual({ ok: true, feet: 500, normalized: `500'-0"` });
      expect(parseFeetInches('0.500')).toStrictEqual({ ok: true, feet: 0.5, normalized: `0'-6"` });
    });

    it('reads "10,500" as 10,500 ft: a comma groups thousands and is never a decimal point', () => {
      expect(parseFeetInches('10,500')).toStrictEqual({ ok: true, feet: 10500, normalized: `10500'-0"` });
      expect(parseFeetInches(`10,500'`)).toStrictEqual({ ok: true, feet: 10500, normalized: `10500'-0"` });
      expect(parseFeetInches('10,500.25')).toStrictEqual({ ok: true, feet: 10500.25, normalized: `10500'-3"` });
      // anything else with a comma is not a length: a decimal comma is not guessed at
      for (const text of ['10,5', '10,50', '10,5000', ',5', '10,', '1,0.5', '10,500,5']) {
        expect(parseFeetInches(text), text).toMatchObject({ ok: false, code: 'NOT_A_LENGTH' });
      }
    });
  });

  describe('result and messages', () => {
    it('has a fixed, non-empty sentence for each of the nine codes', () => {
      const codes: readonly ParseErrorCode[] = [
        'EMPTY',
        'NOT_A_LENGTH',
        'NEGATIVE',
        'ZERO',
        'INCHES_OUT_OF_RANGE',
        'BAD_FRACTION',
        'MIXED_DECIMAL_FEET',
        'AMBIGUOUS',
        'TOO_LARGE',
      ];
      expect(Object.keys(PARSE_ERROR_MESSAGES).sort()).toEqual([...codes].sort());
      for (const code of codes) {
        expect(typeof PARSE_ERROR_MESSAGES[code], code).toBe('string');
        expect(PARSE_ERROR_MESSAGES[code].trim().length, code).toBeGreaterThan(0);
      }
    });

    it('gives the same result for the same text every time, as a new object', () => {
      for (const text of [`40' 6 1/2"`, '40 1/2', '']) {
        const first = parseFeetInches(text);
        const second = parseFeetInches(text);
        expect(second).toStrictEqual(first);
        expect(second).not.toBe(first);
      }
    });

    it('throws INVALID_ARGUMENT for something that is not a string', () => {
      expectCoreError(() => parseFeetInches(40 as never), 'INVALID_ARGUMENT');
      expectCoreError(() => parseFeetInches(null as never), 'INVALID_ARGUMENT');
      expectCoreError(() => parseFeetInches(undefined as never), 'INVALID_ARGUMENT');
      expectCoreError(() => parseFeetInches(['40'] as never), 'INVALID_ARGUMENT');
    });
  });

  describe('properties', () => {
    const RUNS = { seed: 20261217, numRuns: 500 };

    // Pieces an estimator's typing or a paste out of a PDF is made of.
    const pieces = fc.constantFrom(
      ...'0123456789'.split(''),
      '40',
      '6',
      '12',
      '1/2',
      '3/4',
      '5/4',
      '1,250',
      '.5',
      '0',
      `'`,
      '"',
      `''`,
      ' ',
      '  ',
      '-',
      '.',
      ',',
      '/',
      'ft',
      'ft.',
      'feet',
      'foot',
      'in',
      'in.',
      'inch',
      'inches',
      'FT',
      'IN',
      'x',
      RSQUO,
      RDQUO,
      PRIME,
      DPRIME,
      HALF,
      QUARTER,
      NBSP,
      '\t',
      '\u2013',
    );
    const typed = fc.array(pieces, { minLength: 0, maxLength: 8 }).map((parts) => parts.join(''));

    function expectWellFormed(text: string): void {
      const result = parseFeetInches(text);
      if (result.ok) {
        expect(Object.keys(result).sort()).toEqual(['feet', 'normalized', 'ok']);
        expect(Number.isFinite(result.feet)).toBe(true);
        expect(result.feet).toBeGreaterThan(0);
        expect(result.feet).toBeLessThanOrEqual(100000);
        // feet'-inches" or feet'-inches n/d", inches 0 to 11, sixteenths reduced
        expect(result.normalized).toMatch(/^\d+'-(\d|1[01])( (1\/2|[13]\/4|[1357]\/8|(1|3|5|7|9|11|13|15)\/16))?"$/);
      } else {
        expect(Object.keys(result).sort()).toEqual(['code', 'message', 'ok']);
        expect(Object.keys(PARSE_ERROR_MESSAGES)).toContain(result.code);
        expect(result.message).toBe(PARSE_ERROR_MESSAGES[result.code]);
      }
    }

    it('never throws for a string and always returns a well-formed result', () => {
      fc.assert(
        fc.property(typed, (text) => {
          expectWellFormed(text);
        }),
        RUNS,
      );
      fc.assert(
        fc.property(fc.string(), (text) => {
          expectWellFormed(text);
        }),
        RUNS,
      );
    });

    it('ignores white space around the text, letter case and typographic quotes', () => {
      fc.assert(
        fc.property(typed, (text) => {
          const plain = parseFeetInches(text);
          expect(parseFeetInches(`  ${text}\n`)).toStrictEqual(plain);
          expect(parseFeetInches(text.toUpperCase())).toStrictEqual(plain);
          expect(parseFeetInches(text.replaceAll(`'`, RSQUO).replaceAll('"', RDQUO))).toStrictEqual(plain);
          expect(parseFeetInches(text.replaceAll(`'`, PRIME).replaceAll('"', DPRIME))).toStrictEqual(plain);
          expect(parseFeetInches(text.replaceAll(' ', NBSP))).toStrictEqual(plain);
        }),
        RUNS,
      );
    });

    it('reads feet, inches and sixteenths typed in every separator style to the same value', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 99999 }),
          fc.integer({ min: 0, max: 11 }),
          fc.integer({ min: 1, max: 15 }),
          (F, I, n) => {
            const expected = F + (I + n / 16) / 12;
            for (const text of [
              `${F}' ${I} ${n}/16"`,
              `${F}'-${I} ${n}/16"`,
              `${F}'${I}-${n}/16"`,
              `${F} ${I} ${n}/16`,
              `${F}-${I}-${n}/16`,
              `${F} ft ${I} ${n}/16 in`,
              `${F}FT ${I} ${n}/16IN`,
              `${F}${PRIME} ${I} ${n}/16${DPRIME}`,
            ]) {
              const result = parseFeetInches(text);
              expect(result, text).toMatchObject({ ok: true, feet: expected });
            }
          },
        ),
        RUNS,
      );
    });

    it('parse(formatFeetInches(x)) recovers x to within half the precision', () => {
      fc.assert(
        fc.property(
          // From 0.05 ft (0.6 in, which still shows as 1 in at the coarsest precision) up to the parser's limit.
          fc.double({ min: 0.05, max: 100000, noNaN: true }),
          fc.constantFrom(1, 1 / 2, 1 / 4, 1 / 8, 1 / 16),
          fc.boolean(),
          (x, precision, zeroFeet) => {
            const text = formatFeetInches(x, { precision, zeroFeet });
            const back = parseFeetInches(text);
            expect(back.ok, `${x} was printed as ${text}`).toBe(true);
            if (!back.ok) return;
            const halfStepFt = precision / 2 / 12;
            // 1e-9 ft of slack for floating-point rounding, far below any precision step.
            expect(Math.abs(back.feet - x)).toBeLessThanOrEqual(halfStepFt + 1e-9);
            // The parsed value sits on the 1/16 in grid, so its standard form is the 1/16 text again.
            if (precision === 1 / 16) {
              expect(back.normalized).toBe(formatFeetInches(x, { precision }));
            }
          },
        ),
        RUNS,
      );
    });

    it('parse(formatDecimalFeet(x)) recovers x to within half a unit of the last place', () => {
      fc.assert(
        fc.property(
          fc.double({ min: 0.01, max: 100000, noNaN: true }),
          fc.integer({ min: 2, max: 6 }),
          (x, places) => {
            const text = formatDecimalFeet(x, places);
            const back = parseFeetInches(text);
            expect(back.ok, `${x} was printed as ${text}`).toBe(true);
            if (!back.ok) return;
            expect(Math.abs(back.feet - x)).toBeLessThanOrEqual(0.5 * 10 ** -places + 1e-9);
          },
        ),
        RUNS,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// formatFeetInches
// ---------------------------------------------------------------------------

describe('formatFeetInches', () => {
  it('exports the five precisions and the size limit', () => {
    expect(INCH_PRECISIONS).toEqual([1, 0.5, 0.25, 0.125, 0.0625]);
    expect(MAX_FORMAT_FEET).toBe(1e12);
  });

  describe('to the nearest inch (the default)', () => {
    const cases: readonly (readonly [number, string])[] = [
      [12.5, `12'-6"`],
      [12, `12'-0"`],
      [0.5, `0'-6"`],
      [0, `0'-0"`],
      [1 / 12, `0'-1"`],
      [1250, `1250'-0"`], // no thousands separators
      [100000, `100000'-0"`],
      [123456789.5, `123456789'-6"`],
      [11.99, `12'-0"`], // 143.88 in -> 144 in: the carry goes into the feet
      [0.9999999, `1'-0"`],
      [5.999999999, `6'-0"`],
      [0.04, `0'-0"`], // 0.48 in
      [0.0417, `0'-1"`], // 0.5004 in
      [3.3333333, `3'-4"`],
    ];
    for (const [feet, text] of cases) {
      it(`${feet} ft is ${text}`, () => {
        expect(formatFeetInches(feet)).toBe(text);
        expect(formatFeetInches(feet, {})).toBe(text);
        expect(formatFeetInches(feet, { precision: 1 })).toBe(text);
        expect(formatFeetInches(feet, { precision: undefined, zeroFeet: undefined })).toBe(text);
      });
    }

    it('rounds half an inch away from zero', () => {
      // 6.5 in exactly: (6.5 / 12) * 12 is 6.5 again in floating point.
      expect((6.5 / 12) * 12).toBe(6.5);
      expect(formatFeetInches(6.5 / 12)).toBe(`0'-7"`);
      expect(formatFeetInches(-6.5 / 12)).toBe(`-0'-7"`);
      // 2.5 in and 3.5 in both go up (no banker's rounding): 0.2083... ft and 0.2916... ft.
      expect((2.5 / 12) * 12).toBe(2.5);
      expect(formatFeetInches(2.5 / 12)).toBe(`0'-3"`);
      expect((3.5 / 12) * 12).toBe(3.5);
      expect(formatFeetInches(3.5 / 12)).toBe(`0'-4"`);
    });
  });

  describe('carries at every precision', () => {
    it('11 ft 11.6 in at 1 in is 12 ft, 11 ft 11.4 in is not', () => {
      expect(formatFeetInches(11 + 11.6 / 12)).toBe(`12'-0"`);
      expect(formatFeetInches(11 + 11.4 / 12)).toBe(`11'-11"`);
    });

    it('11 ft 11 31/32 in at 1/16 in is 12 ft', () => {
      const feet = 11 + (11 + 31 / 32) / 12;
      // Exactly half a sixteenth below 12 ft: 2303.5 sixteenths, which rounds away from zero to 2304.
      expect((feet * 12) / (1 / 16)).toBe(2303.5);
      expect(formatFeetInches(feet, { precision: 1 / 16 })).toBe(`12'-0"`);
      expect(formatFeetInches(-feet, { precision: 1 / 16 })).toBe(`-12'-0"`);
      // A hair less stays below.
      expect(formatFeetInches(11 + (11 + 30.9 / 32) / 12, { precision: 1 / 16 })).toBe(`11'-11 15/16"`);
      expect(formatFeetInches(11 + (11 + 15 / 16) / 12, { precision: 1 / 16 })).toBe(`11'-11 15/16"`);
    });

    // For each precision p: 0.4 p below 12 ft rounds up into the feet, 0.6 p below does not.
    const rows: readonly (readonly [number, string, string])[] = [
      [1, `12'-0"`, `11'-11"`],
      [1 / 2, `12'-0"`, `11'-11 1/2"`],
      [1 / 4, `12'-0"`, `11'-11 3/4"`],
      [1 / 8, `12'-0"`, `11'-11 7/8"`],
      [1 / 16, `12'-0"`, `11'-11 15/16"`],
    ];
    for (const [precision, carried, notCarried] of rows) {
      it(`just under 12 ft at precision ${precision} in`, () => {
        expect(formatFeetInches(11 + (12 - 0.4 * precision) / 12, { precision })).toBe(carried);
        expect(formatFeetInches(11 + (12 - 0.6 * precision) / 12, { precision })).toBe(notCarried);
        // The same just under one foot, with and without the feet shown.
        expect(formatFeetInches((12 - 0.4 * precision) / 12, { precision })).toBe(`1'-0"`);
        expect(formatFeetInches((12 - 0.4 * precision) / 12, { precision, zeroFeet: false })).toBe(`1'-0"`);
        // And a carry inside the inches only: 0.4 p below 7 in is 7 in.
        expect(formatFeetInches(3 + (7 - 0.4 * precision) / 12, { precision })).toBe(`3'-7"`);
      });
    }

    it('carries through a long run of nines', () => {
      expect(formatFeetInches(999.9999999, { precision: 1 / 16 })).toBe(`1000'-0"`);
      expect(formatFeetInches(99999.99999)).toBe(`100000'-0"`);
    });
  });

  describe('fractions', () => {
    it('writes every sixteenth in lowest terms', () => {
      const reduced = [
        '',
        ' 1/16',
        ' 1/8',
        ' 3/16',
        ' 1/4',
        ' 5/16',
        ' 3/8',
        ' 7/16',
        ' 1/2',
        ' 9/16',
        ' 5/8',
        ' 11/16',
        ' 3/4',
        ' 13/16',
        ' 7/8',
        ' 15/16',
      ];
      for (let k = 0; k < 16; k += 1) {
        const feet = 5 + (7 + k / 16) / 12;
        expect(formatFeetInches(feet, { precision: 1 / 16 }), `${k}/16`).toBe(`5'-7${reduced[k]}"`);
      }
    });

    it('writes eighths, quarters and halves in lowest terms', () => {
      const eighths = ['', ' 1/8', ' 1/4', ' 3/8', ' 1/2', ' 5/8', ' 3/4', ' 7/8'];
      for (let k = 0; k < 8; k += 1) {
        expect(formatFeetInches(5 + (7 + k / 8) / 12, { precision: 1 / 8 }), `${k}/8`).toBe(`5'-7${eighths[k]}"`);
      }
      const quarters = ['', ' 1/4', ' 1/2', ' 3/4'];
      for (let k = 0; k < 4; k += 1) {
        expect(formatFeetInches(5 + (7 + k / 4) / 12, { precision: 1 / 4 }), `${k}/4`).toBe(`5'-7${quarters[k]}"`);
      }
      expect(formatFeetInches(5 + 7 / 12, { precision: 1 / 2 })).toBe(`5'-7"`);
      expect(formatFeetInches(5 + 7.5 / 12, { precision: 1 / 2 })).toBe(`5'-7 1/2"`);
    });

    it('always writes the whole inches when the feet are shown', () => {
      expect(formatFeetInches(12 + 0.5 / 12, { precision: 1 / 2 })).toBe(`12'-0 1/2"`);
      expect(formatFeetInches(0.5 / 12, { precision: 1 / 2 })).toBe(`0'-0 1/2"`);
      expect(formatFeetInches((1 / 16) / 12, { precision: 1 / 16 })).toBe(`0'-0 1/16"`);
    });

    it('rounds to the step asked for, not finer', () => {
      // 12.375 in to the nearest quarter inch is 12.5 in (halves go away from zero), i.e. 1 ft 0 1/2 in.
      expect(formatFeetInches(12.375 / 12, { precision: 1 / 4 })).toBe(`1'-0 1/2"`);
      // 40.33 ft = 7743.36 sixteenths -> 7743 = 40 ft 3 15/16 in.
      expect(formatFeetInches(40.33, { precision: 1 / 16 })).toBe(`40'-3 15/16"`);
      expect(formatFeetInches(40.33, { precision: 1 / 8 })).toBe(`40'-4"`); // 3871.68 eighths -> 3872
      expect(formatFeetInches(40.33, { precision: 1 / 4 })).toBe(`40'-4"`); // 1935.84 quarters -> 1936
      expect(formatFeetInches(40.33, { precision: 1 / 2 })).toBe(`40'-4"`); // 967.92 halves -> 968
      expect(formatFeetInches(40.33)).toBe(`40'-4"`); // 483.96 in -> 484
      expect(formatFeetInches(40.541666666666664, { precision: 1 / 16 })).toBe(`40'-6 1/2"`);
      expect(formatFeetInches(12.541666666666666, { precision: 1 / 2 })).toBe(`12'-6 1/2"`);
    });

    it('rounds an exact half step away from zero', () => {
      // 1535/128 ft is exactly 143 29/32 in: half-way between 143 14/16 and 143 15/16.
      const feet = 1535 / 128;
      expect((feet * 12) / (1 / 16)).toBe(2302.5);
      expect(formatFeetInches(feet, { precision: 1 / 16 })).toBe(`11'-11 15/16"`);
      expect(formatFeetInches(-feet, { precision: 1 / 16 })).toBe(`-11'-11 15/16"`);
      // 3.0625 in to the nearest eighth: half-way between 3 and 3 1/8 -> 3 1/8. 3.0625 in = 49/192 ft... use 49/16 in.
      const quarterFt = 49 / 16 / 12; // 3.0625 in
      expect((quarterFt * 12) / (1 / 8)).toBe(24.5);
      expect(formatFeetInches(quarterFt, { precision: 1 / 8 })).toBe(`0'-3 1/8"`);
    });
  });

  describe('zeroFeet: false', () => {
    it('leaves the feet out under one foot', () => {
      expect(formatFeetInches(0.5, { zeroFeet: false })).toBe('6"');
      expect(formatFeetInches(6.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe('6 1/2"');
      expect(formatFeetInches(0.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe('1/2"');
      expect(formatFeetInches((11 + 15 / 16) / 12, { precision: 1 / 16, zeroFeet: false })).toBe('11 15/16"');
      expect(formatFeetInches(0, { zeroFeet: false })).toBe('0"');
      expect(formatFeetInches(0.001, { zeroFeet: false })).toBe('0"');
    });

    it('is decided after rounding', () => {
      expect(formatFeetInches(11.99 / 12, { zeroFeet: false })).toBe(`1'-0"`);
      expect(formatFeetInches(11.4 / 12, { zeroFeet: false })).toBe('11"');
    });

    it('shows the feet from one foot up', () => {
      expect(formatFeetInches(1, { zeroFeet: false })).toBe(`1'-0"`);
      expect(formatFeetInches(12.5, { zeroFeet: false })).toBe(`12'-6"`);
      expect(formatFeetInches(12 + 0.5 / 12, { precision: 1 / 2, zeroFeet: false })).toBe(`12'-0 1/2"`);
    });

    it('with true (or absent) keeps the feet', () => {
      expect(formatFeetInches(0.5, { zeroFeet: true })).toBe(`0'-6"`);
      expect(formatFeetInches(0.5, { zeroFeet: undefined })).toBe(`0'-6"`);
    });
  });

  describe('negative values', () => {
    it('get one leading minus for the whole', () => {
      expect(formatFeetInches(-3.3333333)).toBe(`-3'-4"`);
      expect(formatFeetInches(-12.5)).toBe(`-12'-6"`);
      expect(formatFeetInches(-0.5)).toBe(`-0'-6"`);
      expect(formatFeetInches(-0.5, { zeroFeet: false })).toBe('-6"');
      expect(formatFeetInches(-(0.5 / 12), { precision: 1 / 2, zeroFeet: false })).toBe('-1/2"');
      expect(formatFeetInches(-(12 + 6.5 / 12), { precision: 1 / 2 })).toBe(`-12'-6 1/2"`);
      expect(formatFeetInches(-11.99)).toBe(`-12'-0"`);
    });

    it('never print a minus on a value that rounds to zero', () => {
      for (const feet of [-0, -1e-300, -1e-12, -1e-6, -0.001, -0.04]) {
        expect(formatFeetInches(feet), String(feet)).toBe(`0'-0"`);
        expect(formatFeetInches(feet, { zeroFeet: false }), String(feet)).toBe('0"');
      }
      // -0.002 ft is -0.384 sixteenths: zero at every precision.
      for (const precision of [1, 1 / 2, 1 / 4, 1 / 8, 1 / 16]) {
        expect(formatFeetInches(-0.002, { precision })).toBe(`0'-0"`);
      }
      // ... and the first value that does not round to zero has its minus.
      expect(formatFeetInches(-0.0417)).toBe(`-0'-1"`);
    });
  });

  describe('refuses', () => {
    it('a value that is not finite: NON_FINITE', () => {
      expectCoreError(() => formatFeetInches(NaN), 'NON_FINITE');
      expectCoreError(() => formatFeetInches(Infinity), 'NON_FINITE');
      expectCoreError(() => formatFeetInches(-Infinity), 'NON_FINITE');
      // finite is checked before everything else
      expectCoreError(() => formatFeetInches(NaN, { precision: 1 / 3 }), 'NON_FINITE');
    });

    it('a precision that is not one of the five: INVALID_ARGUMENT', () => {
      for (const precision of [1 / 3, 0, 2, -1, 0.3, 1 / 32, 0.1, NaN, Infinity]) {
        expectCoreError(() => formatFeetInches(1, { precision }), 'INVALID_ARGUMENT');
      }
      expectCoreError(() => formatFeetInches(1, { precision: '1' as never }), 'INVALID_ARGUMENT');
    });

    it('a zeroFeet that is not a boolean: INVALID_ARGUMENT', () => {
      expectCoreError(() => formatFeetInches(1, { zeroFeet: 'yes' as never }), 'INVALID_ARGUMENT');
      expectCoreError(() => formatFeetInches(1, { zeroFeet: 0 as never }), 'INVALID_ARGUMENT');
    });

    it('a magnitude above 1e12 ft: INVALID_ARGUMENT', () => {
      expect(formatFeetInches(1e12)).toBe(`1000000000000'-0"`);
      expect(formatFeetInches(-1e12)).toBe(`-1000000000000'-0"`);
      expectCoreError(() => formatFeetInches(1e12 + 1), 'INVALID_ARGUMENT');
      expectCoreError(() => formatFeetInches(-1e12 - 1), 'INVALID_ARGUMENT');
      expectCoreError(() => formatFeetInches(Number.MAX_VALUE), 'INVALID_ARGUMENT');
    });
  });

  describe('properties', () => {
    const RUNS = { seed: 20261217, numRuns: 500 };

    it('prints inches 0 to 11, a reduced fraction, and a value within half a step of the input', () => {
      fc.assert(
        fc.property(
          fc.double({ min: -1e6, max: 1e6, noNaN: true }),
          fc.constantFrom(1, 1 / 2, 1 / 4, 1 / 8, 1 / 16),
          (feet, precision) => {
            const text = formatFeetInches(feet, { precision });
            const m = /^(-?)(\d+)'-(\d+)(?: (\d+)\/(\d+))?"$/.exec(text);
            expect(m, text).not.toBeNull();
            if (m === null) return;
            const sign = m[1] === '-' ? -1 : 1;
            const ft = Number(m[2]);
            const inches = Number(m[3]);
            const num = m[4] === undefined ? 0 : Number(m[4]);
            const den = m[5] === undefined ? 1 : Number(m[5]);
            expect(inches).toBeLessThan(12);
            if (m[4] !== undefined) {
              expect(num).toBeGreaterThan(0);
              expect(num).toBeLessThan(den);
              expect(num % 2).toBe(1); // lowest terms: the denominator is a power of two
              expect([2, 4, 8, 16]).toContain(den);
              expect(1 / den).toBeGreaterThanOrEqual(precision);
            }
            const printed = sign * (ft + (inches + num / den) / 12);
            expect(Math.abs(printed - feet)).toBeLessThanOrEqual(precision / 2 / 12 + 1e-9);
            if (ft === 0 && inches === 0 && num === 0) expect(m[1]).toBe('');
          },
        ),
        RUNS,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// formatDecimalFeet
// ---------------------------------------------------------------------------

describe('formatDecimalFeet', () => {
  describe('two places (the default)', () => {
    const cases: readonly (readonly [number, string])[] = [
      [12.5, '12.50 ft'],
      [0, '0.00 ft'],
      [7, '7.00 ft'],
      [1250, '1250.00 ft'],
      [2.675, '2.68 ft'], // the binary value is just under 2.675; toFixed(2) would say 2.67
      [1.005, '1.01 ft'],
      [0.125, '0.13 ft'],
      [0.015, '0.02 ft'],
      [0.045, '0.05 ft'],
      [1.045, '1.05 ft'],
      [8.345, '8.35 ft'],
      [1.255, '1.26 ft'],
      [0.005, '0.01 ft'],
      [0.004999, '0.00 ft'],
      [0.994, '0.99 ft'],
      [0.995, '1.00 ft'], // the carry reaches the units
      [9.995, '10.00 ft'],
      [9.999, '10.00 ft'],
      [99.995, '100.00 ft'],
      [999.995, '1000.00 ft'],
      [1e-7, '0.00 ft'], // String(1e-7) is '1e-7'; written out it is 0.0000001
      [40.541666666666664, '40.54 ft'],
      [123456789012.345, '123456789012.35 ft'],
      [1e12, '1000000000000.00 ft'],
    ];
    for (const [feet, text] of cases) {
      it(`${feet} is ${text}`, () => {
        expect(formatDecimalFeet(feet)).toBe(text);
        expect(formatDecimalFeet(feet, 2)).toBe(text);
        expect(formatDecimalFeet(feet, undefined)).toBe(text);
      });
    }
  });

  describe('other numbers of places', () => {
    const cases: readonly (readonly [number, number, string])[] = [
      [12.5, 0, '13 ft'], // no decimal point with 0 places
      [0.5, 0, '1 ft'],
      [1.5, 0, '2 ft'],
      [2.5, 0, '3 ft'], // half away from zero, not half to even
      [0.49, 0, '0 ft'],
      [7, 0, '7 ft'],
      [12.5, 1, '12.5 ft'],
      [0.30000000000000004, 1, '0.3 ft'],
      [0.25, 1, '0.3 ft'],
      [0.35, 1, '0.4 ft'],
      [40.541666666666664, 3, '40.542 ft'],
      [99.9999, 3, '100.000 ft'],
      [0.1, 20, '0.10000000000000000000 ft'], // the shortest numeral "0.1", padded; not the binary expansion
      [0.30000000000000004, 17, '0.30000000000000004 ft'],
      [0.30000000000000004, 16, '0.3000000000000000 ft'],
      [1e-7, 8, '0.00000010 ft'],
      [1e-7, 7, '0.0000001 ft'],
      [1e-7, 6, '0.000000 ft'],
      [1.5e-7, 7, '0.0000002 ft'],
      [5e-7, 6, '0.000001 ft'],
      [4.9e-7, 6, '0.000000 ft'],
      [1.2345e-10, 12, '0.000000000123 ft'],
      [1.2345e-10, 13, '0.0000000001235 ft'],
      [123456.789, 0, '123457 ft'],
      [123456.789, 1, '123456.8 ft'],
      [123456.789, 4, '123456.7890 ft'],
    ];
    for (const [feet, places, text] of cases) {
      it(`${feet} to ${places} places is ${text}`, () => {
        expect(formatDecimalFeet(feet, places)).toBe(text);
      });
    }
  });

  describe('negative values', () => {
    it('get a leading minus', () => {
      expect(formatDecimalFeet(-12.5)).toBe('-12.50 ft');
      expect(formatDecimalFeet(-2.675)).toBe('-2.68 ft');
      expect(formatDecimalFeet(-9.995)).toBe('-10.00 ft');
      expect(formatDecimalFeet(-0.005)).toBe('-0.01 ft');
      expect(formatDecimalFeet(-2.5, 0)).toBe('-3 ft');
      expect(formatDecimalFeet(-0.5, 0)).toBe('-1 ft');
      expect(formatDecimalFeet(-1e12)).toBe('-1000000000000.00 ft');
    });

    it('never print "-0.00"', () => {
      for (const feet of [-0, -1e-300, -1e-9, -0.001, -0.004, -0.0049999]) {
        expect(formatDecimalFeet(feet), String(feet)).toBe('0.00 ft');
      }
      expect(formatDecimalFeet(-0.49, 0)).toBe('0 ft');
      expect(formatDecimalFeet(-0.04, 1)).toBe('0.0 ft');
      expect(formatDecimalFeet(-4.9e-7, 6)).toBe('0.000000 ft');
    });
  });

  describe('refuses', () => {
    it('a value that is not finite: NON_FINITE', () => {
      expectCoreError(() => formatDecimalFeet(NaN), 'NON_FINITE');
      expectCoreError(() => formatDecimalFeet(Infinity), 'NON_FINITE');
      expectCoreError(() => formatDecimalFeet(-Infinity), 'NON_FINITE');
      expectCoreError(() => formatDecimalFeet(NaN, 2.5), 'NON_FINITE');
    });

    it('places that are not an integer from 0 to 20: INVALID_ARGUMENT', () => {
      for (const places of [2.5, -1, 21, NaN, Infinity, 100]) {
        expectCoreError(() => formatDecimalFeet(1, places), 'INVALID_ARGUMENT');
      }
      expectCoreError(() => formatDecimalFeet(1, '2' as never), 'INVALID_ARGUMENT');
      expect(formatDecimalFeet(1, 20)).toBe('1.00000000000000000000 ft');
    });

    it('a magnitude above 1e12 ft: INVALID_ARGUMENT', () => {
      expectCoreError(() => formatDecimalFeet(1e12 + 1), 'INVALID_ARGUMENT');
      expectCoreError(() => formatDecimalFeet(-1e12 - 1), 'INVALID_ARGUMENT');
      expectCoreError(() => formatDecimalFeet(1e300), 'INVALID_ARGUMENT');
    });
  });

  describe('properties', () => {
    const RUNS = { seed: 20261217, numRuns: 500 };

    it('prints the asked number of places and a value within half a unit of the last place', () => {
      fc.assert(
        fc.property(
          fc.double({ min: -1e9, max: 1e9, noNaN: true }),
          fc.integer({ min: 0, max: 6 }),
          (feet, places) => {
            const text = formatDecimalFeet(feet, places);
            const pattern = places === 0 ? /^-?\d+ ft$/ : new RegExp(`^-?\\d+\\.\\d{${places}} ft$`);
            expect(text).toMatch(pattern);
            const printed = Number(text.slice(0, -3));
            // Half a unit of the last place, plus the spacing of doubles at this magnitude.
            const slack = Math.abs(feet) * 4 * Number.EPSILON + 1e-12;
            expect(Math.abs(printed - feet)).toBeLessThanOrEqual(0.5 * 10 ** -places + slack);
            if (printed === 0) expect(text.startsWith('-')).toBe(false);
          },
        ),
        RUNS,
      );
    });

    it('agrees with exact decimal rounding of numbers that have few decimals', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: -99999999, max: 99999999 }), // thousandths of a foot
          (thousandths) => {
            // The number whose shortest numeral is thousandths / 1000, e.g. 2675 -> 2.675.
            const negative = thousandths < 0;
            const abs = Math.abs(thousandths);
            const feet = Number(`${negative ? '-' : ''}${Math.floor(abs / 1000)}.${String(abs % 1000).padStart(3, '0')}`);
            // Round the integer count of thousandths to hundredths, halves away from zero, in exact integer arithmetic.
            const hundredths = Math.floor((abs + 5) / 10);
            const whole = Math.floor(hundredths / 100);
            const frac = String(hundredths % 100).padStart(2, '0');
            const sign = negative && hundredths !== 0 ? '-' : '';
            expect(formatDecimalFeet(feet, 2)).toBe(`${sign}${whole}.${frac} ft`);
          },
        ),
        RUNS,
      );
    });
  });
});
