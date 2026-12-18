/**
 * Feet-and-inches: reading what the user types, and turning feet into text.
 *
 * Lengths are carried as unrounded decimal feet everywhere in the program.
 * Rounding happens only here, in the two formatters, at the moment a number
 * becomes text.
 *
 * A misread distance puts wrong footage on a bid, so {@link parseFeetInches}
 * accepts only what has one obvious reading and refuses everything else with a
 * reason. The calibrate dialog echoes the parsed value back before it is used.
 */

import { requireFinite } from './checks';
import { CoreError } from './errors';

/** Why {@link parseFeetInches} could not read a text. See the function for when each applies. */
export type ParseErrorCode =
  | 'EMPTY'
  | 'NOT_A_LENGTH'
  | 'NEGATIVE'
  | 'ZERO'
  | 'INCHES_OUT_OF_RANGE'
  | 'BAD_FRACTION'
  | 'MIXED_DECIMAL_FEET'
  | 'AMBIGUOUS'
  | 'TOO_LARGE';

/**
 * The sentence shown to the user for each {@link ParseErrorCode}. The
 * `message` of a failed {@link ParseResult} is exactly the entry for its
 * `code`.
 */
export const PARSE_ERROR_MESSAGES: Readonly<Record<ParseErrorCode, string>> = {
  EMPTY: 'Type a distance, for example 40\' 6" or 40.5.',
  NOT_A_LENGTH: 'That is not a distance this program can read. Try 40\' 6", 40-6 or 40.5.',
  NEGATIVE: 'A distance cannot be negative.',
  ZERO: 'The distance must be more than zero.',
  INCHES_OUT_OF_RANGE: 'Inches must be less than 12 when feet are given.',
  BAD_FRACTION: 'That fraction is not valid. Use one like 1/2 or 3/8.',
  MIXED_DECIMAL_FEET: 'Use decimal feet or feet and inches, not both: 40.5 or 40\' 6".',
  AMBIGUOUS: 'That can be read two ways. Add the marks: 40\' 1/2" or 40.5".',
  TOO_LARGE: 'That distance is too large. The limit is 100,000 feet.',
};

/** The largest distance {@link parseFeetInches} accepts, in feet. Larger values give `TOO_LARGE`. */
export const MAX_PARSED_FEET = 100_000;

/**
 * The largest magnitude, in feet, the two formatters accept. Up to here all
 * of their arithmetic is exact (1e12 ft × 12 × 16 is far below 2^53). It is
 * about twice the distance from the Earth to the Sun; no drawing gets there.
 */
export const MAX_FORMAT_FEET = 1e12;

/** The inch precisions {@link formatFeetInches} accepts: 1, 1/2, 1/4, 1/8 and 1/16 inch. */
export const INCH_PRECISIONS = [1, 0.5, 0.25, 0.125, 0.0625] as const;

/** The result of {@link parseFeetInches}. */
export type ParseResult =
  | {
      readonly ok: true;
      /** The distance in decimal feet, unrounded. Always finite, greater than 0 and at most 100,000. */
      readonly feet: number;
      /** The distance written back in standard form: `formatFeetInches(feet, { precision: 1 / 16 })`. */
      readonly normalized: string;
    }
  | {
      readonly ok: false;
      readonly code: ParseErrorCode;
      /** Exactly `PARSE_ERROR_MESSAGES[code]`. */
      readonly message: string;
    };

/** Options of {@link formatFeetInches}. A property that is `undefined` counts as absent. */
export interface FormatFeetInchesOptions {
  /**
   * The rounding step in inches: one of 1, 1/2, 1/4, 1/8, 1/16
   * ({@link INCH_PRECISIONS}). Default 1.
   */
  readonly precision?: number;
  /**
   * Whether a value under one foot still shows its feet (`0'-6"`). With
   * `false` it prints as `6"`. Default `true`.
   */
  readonly zeroFeet?: boolean;
}

// ---------------------------------------------------------------------------
// parseFeetInches, step 1: tidying
// ---------------------------------------------------------------------------

/** Step 1a. The typographic apostrophes and primes that stand for the feet mark: ‘ ’ ′. */
const TYPOGRAPHIC_FEET_MARKS = /[\u2018\u2019\u2032]/g;

/** Step 1a. The typographic quotes and double primes that stand for the inch mark: “ ” ″. */
const TYPOGRAPHIC_INCH_MARKS = /[\u201C\u201D\u2033]/g;

/** Step 1c. The fraction characters that are accepted, and the fraction each one stands for. */
const FRACTION_CHARACTERS: ReadonlyArray<readonly [character: string, fraction: string]> = [
  ['\u00BD', '1/2'], // ½
  ['\u00BC', '1/4'], // ¼
  ['\u00BE', '3/4'], // ¾
  ['\u215B', '1/8'], // ⅛
  ['\u215C', '3/8'], // ⅜
  ['\u215D', '5/8'], // ⅝
  ['\u215E', '7/8'], // ⅞
];

/** Step 1 of {@link parseFeetInches}: the text with marks, fractions, white space and letter case tidied. */
function tidy(text: string): string {
  // a. typographic marks become plain ones
  let tidied = text.replace(TYPOGRAPHIC_FEET_MARKS, "'").replace(TYPOGRAPHIC_INCH_MARKS, '"');
  // b. two apostrophes are an inch mark; replaceAll pairs them from the left
  tidied = tidied.replaceAll("''", '"');
  // c. a fraction character becomes its fraction, set off by spaces
  for (const [character, fraction] of FRACTION_CHARACTERS) {
    tidied = tidied.replaceAll(character, ` ${fraction} `);
  }
  // d. every stretch of white space becomes one space; none at the ends
  tidied = tidied.replace(/\s+/g, ' ').trim();
  // e. ASCII letters become lower case (other letters are left alone and are refused later)
  return tidied.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

// ---------------------------------------------------------------------------
// parseFeetInches, step 3: tokens
// ---------------------------------------------------------------------------

/** The forms a number can have (rule 3 of {@link parseFeetInches}). */
type NumberForm = 'whole' | 'decimal' | 'grouped' | 'groupedDecimal' | 'fraction';

/** A number as typed: its form and its characters. */
interface NumberToken {
  readonly kind: 'number';
  readonly form: NumberForm;
  readonly text: string;
}

type Token =
  | NumberToken
  | { readonly kind: 'feetMark' }
  | { readonly kind: 'inchMark' }
  | { readonly kind: 'space' }
  | { readonly kind: 'hyphen' };

/** The number forms, each with the pattern a whole stretch of number characters must match. Tried in this order. */
const NUMBER_FORMS: ReadonlyArray<readonly [form: NumberForm, pattern: RegExp]> = [
  ['whole', /^[0-9]+$/], // 40, 007
  ['decimal', /^[0-9]*\.[0-9]+$/], // 40.5, .5 (but not "40.")
  // The first group does not start with 0: "0,500" is a decimal comma (half a foot), not 500 ft.
  ['grouped', /^[1-9][0-9]{0,2}(,[0-9]{3})+$/], // 1,250 and 12,000,000 (but not 1,25, 1,2500 or 0,250)
  ['groupedDecimal', /^[1-9][0-9]{0,2}(,[0-9]{3})+\.[0-9]+$/], // 1,250.5
  ['fraction', /^[0-9]+\/[0-9]+$/], // 1/2, 15/16
];

/** The words that are a feet mark. `ft.` is `ft` followed by its dot, which the tokenizer takes with the word. */
const FEET_WORDS: readonly string[] = ['ft', 'feet', 'foot'];

/** The words that are an inch mark. `in.` is `in` followed by its dot, which the tokenizer takes with the word. */
const INCH_WORDS: readonly string[] = ['in', 'inch', 'inches'];

/** The words after which a dot belongs to the word: `ft.` and `in.`. */
const WORDS_THAT_TAKE_A_DOT: readonly string[] = ['ft', 'in'];

/** Whether `character` can be part of a number: a digit, `.`, `,` or `/`. */
function isNumberCharacter(character: string): boolean {
  return (character >= '0' && character <= '9') || character === '.' || character === ',' || character === '/';
}

/** Whether `character` is a lower-case ASCII letter (the text has been lower-cased by then). */
function isLetter(character: string): boolean {
  return character >= 'a' && character <= 'z';
}

/** The index just past the stretch of characters that starts at `start` and satisfies `test`. */
function endOfStretch(text: string, start: number, test: (character: string) => boolean): number {
  let end = start;
  while (end < text.length && test(text.charAt(end))) end += 1;
  return end;
}

/**
 * Step 3 of {@link parseFeetInches}: splits tidied text into tokens, left to
 * right, always taking the longest token possible.
 *
 * @returns The tokens, or `null` when some part of the text is not a token
 *   (an unknown character, an unknown word, or a malformed number).
 */
function tokenize(text: string): Token[] | null {
  const tokens: Token[] = [];
  let position = 0;
  while (position < text.length) {
    const character = text.charAt(position);

    if (character === ' ') {
      tokens.push({ kind: 'space' });
      position += 1;
    } else if (character === '-') {
      tokens.push({ kind: 'hyphen' });
      position += 1;
    } else if (character === "'") {
      tokens.push({ kind: 'feetMark' });
      position += 1;
    } else if (character === '"') {
      tokens.push({ kind: 'inchMark' });
      position += 1;
    } else if (isNumberCharacter(character)) {
      const end = endOfStretch(text, position, isNumberCharacter);
      const stretch = text.slice(position, end);
      const match = NUMBER_FORMS.find(([, pattern]) => pattern.test(stretch));
      if (match === undefined) return null; // e.g. "40.", "1,25", "1/2/3", "."
      tokens.push({ kind: 'number', form: match[0], text: stretch });
      position = end;
    } else if (isLetter(character)) {
      let end = endOfStretch(text, position, isLetter);
      const word = text.slice(position, end);
      if (WORDS_THAT_TAKE_A_DOT.includes(word) && text.charAt(end) === '.') end += 1; // "ft." and "in."
      if (FEET_WORDS.includes(word)) tokens.push({ kind: 'feetMark' });
      else if (INCH_WORDS.includes(word)) tokens.push({ kind: 'inchMark' });
      else return null; // any other word
      position = end;
    } else {
      return null; // any other character
    }
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// parseFeetInches, step 4: the shape
// ---------------------------------------------------------------------------

/** What a recognised text says: which typed number is the feet, which the inches, which the fraction. */
interface Reading {
  /** The feet number, or `null` when no feet are given. */
  readonly feet: NumberToken | null;
  /** The inch number (whole or decimal), or `null`. */
  readonly inches: NumberToken | null;
  /** The fraction of an inch, or `null`. */
  readonly fraction: NumberToken | null;
}

/** `N` in the shape table: any number that is not a fraction. */
function isPlainNumber(token: NumberToken): boolean {
  return token.form !== 'fraction';
}

/** `W` in the shape table: a whole number. */
function isWholeNumber(token: NumberToken): boolean {
  return token.form === 'whole';
}

/** `D` in the shape table: a whole or decimal number without thousands separators. */
function isUngroupedNumber(token: NumberToken): boolean {
  return token.form === 'whole' || token.form === 'decimal';
}

/** `F` in the shape table: a fraction. */
function isFractionNumber(token: NumberToken): boolean {
  return token.form === 'fraction';
}

/** The value of a number that is not a fraction: its text without thousands separators, read as a decimal numeral. */
function valueOfPlainNumber(token: NumberToken): number {
  return Number(token.text.replaceAll(',', ''));
}

/**
 * Step 4 of {@link parseFeetInches}: recognises the shape of a token list.
 *
 * Every accepted text has the outline
 *
 * ```
 * number [feet mark] [ [separator] number [ separator number ] ] [inch mark]
 * ```
 *
 * where a mark may be separated from its number by one space and a separator
 * is one space, or one hyphen with an optional space on either side. The
 * outline is read first; the table in the documentation of
 * `parseFeetInches` is then applied to what was found.
 *
 * @returns The reading; `'AMBIGUOUS'` for the shapes of row A; `null` for
 *   anything that is not one of the shapes.
 */
function recogniseShape(tokens: readonly Token[]): Reading | 'AMBIGUOUS' | null {
  let position = 0;

  const kindAt = (offset: number): Token['kind'] | undefined => tokens[position + offset]?.kind;

  const takeNumber = (): NumberToken | null => {
    const token = tokens[position];
    if (token === undefined || token.kind !== 'number') return null;
    position += 1;
    return token;
  };

  // A mark may be separated from its number by one space: `40'` and `40 '`, `6"` and `6 "`.
  const takeMark = (mark: 'feetMark' | 'inchMark'): boolean => {
    if (kindAt(0) === mark) {
      position += 1;
      return true;
    }
    if (kindAt(0) === 'space' && kindAt(1) === mark) {
      position += 2;
      return true;
    }
    return false;
  };

  // A separator: one space, or one hyphen with an optional space on either side.
  const takeSeparator = (): boolean => {
    const start = position;
    if (kindAt(0) === 'space') position += 1;
    if (kindAt(0) === 'hyphen') {
      position += 1;
      if (kindAt(0) === 'space') position += 1;
    }
    return position > start;
  };

  const atEnd = (): boolean => position === tokens.length;

  // ---- read the outline ----
  const first = takeNumber();
  if (first === null) return null;
  const hasFeetMark = takeMark('feetMark');

  let second: NumberToken | null = null;
  let third: NumberToken | null = null;
  let hasInchMark = takeMark('inchMark');

  if (!hasInchMark && !atEnd()) {
    takeSeparator(); // may be absent after a feet mark: 40'6
    second = takeNumber();
    if (second === null) return null;
    hasInchMark = takeMark('inchMark');

    if (!hasInchMark && !atEnd()) {
      if (!takeSeparator()) return null;
      third = takeNumber();
      if (third === null) return null;
      hasInchMark = takeMark('inchMark');
    }
  }
  if (!atEnd()) return null; // something follows the inch mark or the last number

  // ---- one number ----
  if (second === null) {
    if (hasFeetMark && hasInchMark) return null; // 40'"
    if (hasInchMark) {
      if (isUngroupedNumber(first)) return { feet: null, inches: first, fraction: null }; // shape 2: 6", 6.5", 150"
      if (isFractionNumber(first)) return { feet: null, inches: null, fraction: first }; // shape 3: 1/2"
      return null; // 1,250"  (thousands separators are for feet only)
    }
    if (isPlainNumber(first)) return { feet: first, inches: null, fraction: null }; // shape 1: 40, 40', 1,250 ft
    return hasFeetMark ? null : 'AMBIGUOUS'; // 1/2' is not a length; 1/2 alone is row A
  }

  // ---- two numbers ----
  if (third === null) {
    if (isUngroupedNumber(second)) {
      // shape 5: 40' 6", 40'-6", 40'6, 40 6, 40-6, 40 6"
      return isPlainNumber(first) ? { feet: first, inches: second, fraction: null } : null;
    }
    if (isFractionNumber(second)) {
      if (hasFeetMark) {
        if (!isPlainNumber(first)) return null;
        // shape 7 needs both marks: 40' 1/2". Without the inch mark (40' 1/2) it is row A.
        return hasInchMark ? { feet: first, inches: null, fraction: second } : 'AMBIGUOUS';
      }
      if (!isWholeNumber(first)) return null; // 40.5 1/2, 1,250 1/2"
      if (!hasInchMark) return 'AMBIGUOUS'; // row A: 40 1/2 — forty and a half feet, or forty feet and half an inch?
      // shape 4, 6 1/2", only below twelve; 40 1/2" is row A (40.5 in, or 40 ft 1/2 in?)
      return valueOfPlainNumber(first) < 12 ? { feet: null, inches: first, fraction: second } : 'AMBIGUOUS';
    }
    return null; // the second number has thousands separators
  }

  // ---- three numbers ----
  // shape 6: 40' 6 1/2", 40'-6 1/2", 40 6 1/2, 40-6-1/2
  if (isPlainNumber(first) && isWholeNumber(second) && isFractionNumber(third)) {
    return { feet: first, inches: second, fraction: third };
  }
  return null; // 40 6 3, 1/2 6 1/2, 40 6.5 1/2 ...
}

/** A failed {@link ParseResult} for `code`, with its sentence. */
function refuse(code: ParseErrorCode): ParseResult {
  return { ok: false, code, message: PARSE_ERROR_MESSAGES[code] };
}

/**
 * Reads a typed distance and returns it in decimal feet.
 *
 * Never throws for a string: the result is either a length or a
 * {@link ParseErrorCode} with its sentence from {@link PARSE_ERROR_MESSAGES}.
 * The same text always gives the same result. (Called from untyped code with
 * something that is not a string, it throws `CoreError` `INVALID_ARGUMENT`.)
 *
 * ## The rules, in the order they are applied
 *
 * **1. Tidy the text.**
 * - a. Typographic marks become plain ones: `’` (U+2019), `‘` (U+2018) and
 *   `′` (U+2032) become `'`; `”` (U+201D), `“` (U+201C) and `″` (U+2033)
 *   become `"`.
 * - b. Each pair of apostrophes `''` becomes `"`, pairing from the left.
 * - c. The fraction characters ½ ¼ ¾ ⅛ ⅜ ⅝ ⅞ become ` 1/2 `, ` 1/4 `,
 *   ` 3/4 `, ` 1/8 `, ` 3/8 `, ` 5/8 `, ` 7/8 ` — with a space on each side,
 *   so `6½"` reads as `6 1/2"`.
 * - d. Every stretch of white space (anything JavaScript's `\s` matches: space,
 *   tab, line break, no-break space ...) becomes one space, and white space at
 *   the start and end is removed.
 * - e. ASCII letters become lower case.
 *
 * If nothing is left the result is `EMPTY`.
 *
 * **2. A leading minus.** If the text starts with `-`, that is noted and the
 * `-` is removed together with one space after it, if there is one.
 *
 * **3. Split into tokens**, left to right, always taking the longest token
 * possible. If the text cannot be split completely, the result is
 * `NOT_A_LENGTH`.
 *
 * - A *number*: a maximal stretch of the characters `0`–`9`, `.`, `,`, `/`.
 *   It must have one of these forms, otherwise `NOT_A_LENGTH`:
 *   - whole `[0-9]+` — `40`, `007`
 *   - decimal `[0-9]+\.[0-9]+` or `\.[0-9]+` — `40.5`, `.5` (but not `40.`)
 *   - grouped `[1-9][0-9]{0,2}(,[0-9]{3})+` — `1,250`, `12,000,000` (but not
 *     `1,25` or `1,2500`). The first group is 1 to 999 without a leading
 *     zero, so `0,500`, `00,500` and `01,250` are not numbers: `0,500` is
 *     how half a foot is written with a decimal comma, and it must not be
 *     read as 500 ft
 *   - grouped decimal `[1-9][0-9]{0,2}(,[0-9]{3})+\.[0-9]+` — `1,250.5`
 *   - fraction `[0-9]+/[0-9]+` — `1/2`, `15/16`
 * - A *feet mark*: `'`, or one of the words `ft`, `ft.`, `feet`, `foot`.
 * - An *inch mark*: `"`, or one of the words `in`, `in.`, `inch`, `inches`.
 *   A word is a maximal stretch of letters; a `.` directly after `ft` or `in`
 *   belongs to the word (so `40ft.6in.` is 40 ft 6 in). Any other word gives
 *   `NOT_A_LENGTH`.
 * - A *space* (one), and a *hyphen* `-`.
 *
 * Any other character gives `NOT_A_LENGTH`.
 *
 * **4. Recognise the shape.** Below, `N` is any number that is not a fraction,
 * `W` a whole number, `D` a whole or decimal number (not grouped), `F` a
 * fraction; `'` is a feet mark and `"` an inch mark, each of which may be
 * separated from its number by one space (`40 ft`, `6 "`); `·` is a
 * separator: one space, or one hyphen with an optional space on either side;
 * `[ ]` means optional.
 *
 * | # | Shape | Meaning | Examples |
 * |---|---|---|---|
 * | 1 | `N [']` | feet (a bare number is feet) | `40`, `40.5`, `.5`, `1,250`, `40'`, `40 ft`, `40.5'` |
 * | 2 | `D "` | inches; may be 12 or more | `6"`, `6 in`, `6.5"`, `150"` |
 * | 3 | `F "` | a fraction of an inch | `1/2"` |
 * | 4 | `W · F "` | inches and a fraction — only when `W` is less than 12 | `6 1/2"`, `6-1/2"` |
 * | 5 | `N ['] [·] D ["]` | feet and inches | `40' 6"`, `40'-6"`, `40'6"`, `40'6`, `40 6`, `40-6`, `40 6"`, `40 ft 6 in` |
 * | 6 | `N ['] [·] W · F ["]` | feet, inches and a fraction | `40' 6 1/2"`, `40'-6 1/2"`, `40 6 1/2`, `40-6-1/2` |
 * | 7 | `N ' [·] F "` | feet and a fraction of an inch (both marks needed) | `40' 1/2"` |
 * | A | `F`, or `W · F`, or `N ' [·] F`, or shape 4 with `W` of 12 or more | **ambiguous** | `1/2`, `40 1/2`, `40-1/2`, `40' 1/2`, `40 1/2"` |
 *
 * In shapes 5 and 6 the separator between the feet and the inches can only be
 * left out when the feet mark is there (`40'6`). Thousands separators are
 * possible in the feet number only. Anything that is none of these shapes is
 * `NOT_A_LENGTH` — for example `40 6 3`, `6" 40'`, `1/2'`, `40.5 1/2`,
 * `1,250"`, `40 feets`, `+40`, `1e3`.
 *
 * Why row A is refused: `40 1/2` could be 40½ feet or 40 feet ½ inch, and
 * `40 1/2"` could be 40½ inches or 40 feet ½ inch — readings that differ
 * twelvefold. `6 1/2"` is accepted because six and a half inches is the only
 * natural reading.
 *
 * **5. Check the value.** The first of these that applies is the result:
 *
 * 1. `NEGATIVE` — there was a leading minus (even for `-0`).
 * 2. `AMBIGUOUS` — the shape is in row A.
 * 3. `BAD_FRACTION` — the fraction's denominator is 0, or its numerator is
 *    greater than or equal to its denominator (`1/0`, `5/4`, `2/2`).
 * 4. `MIXED_DECIMAL_FEET` — shapes 5 to 7 with a feet number written with a
 *    decimal point (`40.5' 6"`, also `40.0' 6"`).
 * 5. `INCHES_OUT_OF_RANGE` — shapes 5 to 7 with inches (including the
 *    fraction) of 12 or more (`40' 12"`, `40 12`).
 * 6. `ZERO` — the value is 0 (`0`, `0"`, `0' 0"`, `0/2"`).
 * 7. `TOO_LARGE` — the value is greater than {@link MAX_PARSED_FEET}
 *    (100,000 ft; exactly 100,000 is accepted).
 *
 * **6. The value** is `feet = F + (I + n / d) / 12`, evaluated in exactly this
 * form, where `F` is the feet number, `I` the inch number and `n/d` the
 * fraction, each 0 when absent. Each number is converted from its decimal
 * text to the nearest double, as `Number(text)` does once any commas are
 * removed (so a number too long for a double becomes `TOO_LARGE`, and one too
 * small becomes `ZERO`).
 *
 * @param text - What the user typed.
 * @returns `{ ok: true, feet, normalized }` or `{ ok: false, code, message }`.
 * @throws CoreError `INVALID_ARGUMENT` — `text` is not a string.
 *
 * @example Accepted
 * ```ts
 * parseFeetInches('40');          // { ok: true, feet: 40,   normalized: `40'-0"` }
 * parseFeetInches('40.5');        // { ok: true, feet: 40.5, normalized: `40'-6"` }
 * parseFeetInches('.5');          // feet 0.5
 * parseFeetInches("1,250'");      // feet 1250, normalized `1250'-0"`
 * parseFeetInches('40 FT.');      // feet 40
 * parseFeetInches('6"');          // feet 0.5
 * parseFeetInches('150"');        // feet 12.5
 * parseFeetInches('6.5"');        // feet 0.5416666666666666, normalized `0'-6 1/2"`
 * parseFeetInches('6 1/2"');      // feet 0.5416666666666666
 * parseFeetInches('1/2"');        // feet 0.041666666666666664, normalized `0'-0 1/2"`
 * parseFeetInches(`40' 6"`);      // feet 40.5
 * parseFeetInches(`40'-6"`);      // feet 40.5
 * parseFeetInches("40'6");        // feet 40.5
 * parseFeetInches('40 6');        // feet 40.5
 * parseFeetInches('40-6');        // feet 40.5
 * parseFeetInches("40'6''");      // feet 40.5  ('' is ")
 * parseFeetInches('40’ 6”');      // feet 40.5  (typographic marks)
 * parseFeetInches('40ft6in');     // feet 40.5
 * parseFeetInches(`40' 6 1/2"`);  // feet 40.541666666666664, normalized `40'-6 1/2"`
 * parseFeetInches('40 6 1/2');    // feet 40.541666666666664
 * parseFeetInches('40-6-1/2');    // feet 40.541666666666664
 * parseFeetInches(`40' 6½"`);     // feet 40.541666666666664
 * parseFeetInches(`40' 1/2"`);    // feet 40.041666666666664, normalized `40'-0 1/2"`
 * parseFeetInches(`40' 11.99"`);  // feet 40.99916666666667, normalized `41'-0"`
 * parseFeetInches('100,000');     // feet 100000
 * ```
 *
 * @example Refused
 * ```ts
 * parseFeetInches('');            // EMPTY
 * parseFeetInches('   ');         // EMPTY
 * parseFeetInches('abc');         // NOT_A_LENGTH
 * parseFeetInches('1,25');        // NOT_A_LENGTH
 * parseFeetInches('40.');         // NOT_A_LENGTH
 * parseFeetInches('40 6 3');      // NOT_A_LENGTH
 * parseFeetInches("1/2'");        // NOT_A_LENGTH
 * parseFeetInches('-abc');        // NOT_A_LENGTH
 * parseFeetInches('-5');          // NEGATIVE
 * parseFeetInches('-0');          // NEGATIVE
 * parseFeetInches('-40 1/2');     // NEGATIVE (checked before AMBIGUOUS)
 * parseFeetInches('40 1/2');      // AMBIGUOUS
 * parseFeetInches('1/2');         // AMBIGUOUS
 * parseFeetInches("40' 1/2");     // AMBIGUOUS
 * parseFeetInches('40 1/2"');     // AMBIGUOUS
 * parseFeetInches('40½');         // AMBIGUOUS
 * parseFeetInches('6 1/0"');      // BAD_FRACTION
 * parseFeetInches('6 5/4"');      // BAD_FRACTION
 * parseFeetInches(`40' 11 16/16"`); // BAD_FRACTION
 * parseFeetInches(`40.5' 6"`);    // MIXED_DECIMAL_FEET
 * parseFeetInches(`40' 12"`);     // INCHES_OUT_OF_RANGE
 * parseFeetInches('40 12');       // INCHES_OUT_OF_RANGE
 * parseFeetInches('0');           // ZERO
 * parseFeetInches(`0' 0"`);       // ZERO
 * parseFeetInches('100000.01');   // TOO_LARGE
 * parseFeetInches(`100,000' 1"`); // TOO_LARGE
 * ```
 */
export function parseFeetInches(text: string): ParseResult {
  if (typeof text !== 'string') {
    throw new CoreError('INVALID_ARGUMENT', 'parseFeetInches: the text must be a string');
  }

  // 1. Tidy the text.
  const tidied = tidy(text);
  if (tidied === '') return refuse('EMPTY');

  // 2. A leading minus is noted and removed, with one space after it if there is one.
  const hasMinus = tidied.startsWith('-');
  const body = !hasMinus ? tidied : tidied.slice(tidied.startsWith('- ') ? 2 : 1);

  // 3. Split into tokens.
  const tokens = tokenize(body);
  if (tokens === null) return refuse('NOT_A_LENGTH');

  // 4. Recognise the shape.
  const shape = recogniseShape(tokens);
  if (shape === null) return refuse('NOT_A_LENGTH');

  // 5. Check the value; the first rule that applies is the result.
  if (hasMinus) return refuse('NEGATIVE');
  if (shape === 'AMBIGUOUS') return refuse('AMBIGUOUS');

  let fractionValue = 0;
  if (shape.fraction !== null) {
    const [numeratorText, denominatorText] = shape.fraction.text.split('/');
    const numerator = Number(numeratorText);
    const denominator = Number(denominatorText);
    if (denominator === 0 || numerator >= denominator) return refuse('BAD_FRACTION');
    fractionValue = numerator / denominator;
  }

  // Shapes 5 to 7: feet together with inches, a fraction of an inch, or both.
  const feetWithInches = shape.feet !== null && (shape.inches !== null || shape.fraction !== null);
  if (feetWithInches && shape.feet !== null && shape.feet.text.includes('.')) return refuse('MIXED_DECIMAL_FEET');

  const feetNumber = shape.feet === null ? 0 : valueOfPlainNumber(shape.feet);
  const inchNumber = shape.inches === null ? 0 : valueOfPlainNumber(shape.inches);
  if (feetWithInches && inchNumber + fractionValue >= 12) return refuse('INCHES_OUT_OF_RANGE');

  // 6. The value: F + (I + n / d) / 12, each part 0 when absent.
  const feet = feetNumber + (inchNumber + fractionValue) / 12;
  if (feet === 0) return refuse('ZERO');
  if (feet > MAX_PARSED_FEET) return refuse('TOO_LARGE');

  return { ok: true, feet, normalized: formatFeetInches(feet, { precision: 1 / 16 }) };
}

/**
 * Writes a length in feet as feet-and-inches text, e.g. `12'-6"`.
 *
 * ## Rounding
 *
 * The value is rounded, in inches, to the nearest multiple of `precision`,
 * halves away from zero, and only then split into feet and inches — so a
 * carry is always right (11.99 ft at the nearest inch is `12'-0"`, never
 * `11'-12"`). Exactly:
 *
 * ```
 * n = Math.round(Math.abs(feet) * 12 / precision)    // whole number of precision steps
 * stepsPerFoot = 12 / precision                      // 12, 24, 48, 96 or 192
 * ft     = Math.floor(n / stepsPerFoot)
 * rest   = n - ft * stepsPerFoot                     // steps left over, 0 .. stepsPerFoot - 1
 * inches = Math.floor(rest * precision)              // whole inches, 0 .. 11
 * num    = rest - inches / precision                 // remaining steps, 0 .. 1/precision - 1
 * den    = 1 / precision
 * ```
 *
 * and `num/den` is then reduced to lowest terms (`2/4` becomes `1/2`).
 *
 * ## Form
 *
 * - `ft'-inches"` when there is no fraction: `12'-6"`, `12'-0"`, `0'-6"`.
 * - `ft'-inches num/den"` with a fraction; the whole inches are written even
 *   when 0: `12'-6 1/2"`, `12'-0 1/2"`.
 * - With `zeroFeet: false`, when the rounded value is under one foot
 *   (`ft === 0`), the feet part is left out: `6"`, `6 1/2"`, `1/2"` (no `0 `
 *   before the fraction), and `0"` for zero. A value that rounds up to a foot
 *   prints with its feet (`1'-0"`).
 * - A negative value gets one leading `-` for the whole: `-3'-4"`, `-6"`. A
 *   value that rounds to zero prints without a sign (`0'-0"`, never `-0'-0"`).
 * - Feet are plain digits with no thousands separators: `1250'-0"`.
 *
 * @param feet - The length in feet. Finite, with `|feet| <= MAX_FORMAT_FEET`.
 * @param opts - See {@link FormatFeetInchesOptions}. Defaults: precision 1,
 *   zeroFeet true.
 * @returns The text.
 * @throws CoreError `NON_FINITE` — `feet` is not a finite number.
 * @throws CoreError `INVALID_ARGUMENT` — `|feet|` is above
 *   {@link MAX_FORMAT_FEET}, `precision` is not one of
 *   {@link INCH_PRECISIONS}, or `zeroFeet` is given and is not a boolean.
 *
 * @example
 * ```ts
 * formatFeetInches(12.5);                                  // `12'-6"`
 * formatFeetInches(12);                                    // `12'-0"`
 * formatFeetInches(0.5);                                   // `0'-6"`
 * formatFeetInches(11.99);                                 // `12'-0"`   (carry)
 * formatFeetInches(6.5 / 12);                              // `0'-7"`    (half an inch rounds away from zero)
 * formatFeetInches(-3.3333333);                            // `-3'-4"`
 * formatFeetInches(-0.001);                                // `0'-0"`    (no minus on zero)
 * formatFeetInches(0);                                     // `0'-0"`
 * formatFeetInches(1250);                                  // `1250'-0"`
 * formatFeetInches(12.541666666666666, { precision: 1 / 2 });  // `12'-6 1/2"`
 * formatFeetInches(40.541666666666664, { precision: 1 / 16 }); // `40'-6 1/2"`
 * formatFeetInches(40.33, { precision: 1 / 16 });          // `40'-3 15/16"`
 * formatFeetInches(12.375 / 12, { precision: 1 / 4 });     // `1'-0 1/2"` (12.375 in -> 12.5 in; 2/4 reduced)
 * formatFeetInches(0.5 / 12, { precision: 1 / 2 });        // `0'-0 1/2"`
 * formatFeetInches(0.5, { zeroFeet: false });              // `6"`
 * formatFeetInches(6.5 / 12, { precision: 1 / 2, zeroFeet: false }); // `6 1/2"`
 * formatFeetInches(0.5 / 12, { precision: 1 / 2, zeroFeet: false }); // `1/2"`
 * formatFeetInches(0, { zeroFeet: false });                // `0"`
 * formatFeetInches(11.99 / 12, { zeroFeet: false });       // `1'-0"`
 * formatFeetInches(-0.5, { zeroFeet: false });             // `-6"`
 * formatFeetInches(1, { precision: 1 / 3 });               // throws CoreError INVALID_ARGUMENT
 * formatFeetInches(NaN);                                   // throws CoreError NON_FINITE
 * ```
 */
export function formatFeetInches(feet: number, opts?: FormatFeetInchesOptions): string {
  requireFinite(feet, 'formatFeetInches: feet');
  // An option that is undefined counts as absent (null does not: it is a wrong value).
  const precision = opts?.precision === undefined ? 1 : opts.precision;
  const zeroFeet = opts?.zeroFeet === undefined ? true : opts.zeroFeet;
  if (!(INCH_PRECISIONS as readonly unknown[]).includes(precision)) {
    throw new CoreError('INVALID_ARGUMENT', 'formatFeetInches: precision must be 1, 1/2, 1/4, 1/8 or 1/16 of an inch');
  }
  if (typeof zeroFeet !== 'boolean') {
    throw new CoreError('INVALID_ARGUMENT', 'formatFeetInches: zeroFeet must be true or false');
  }
  if (Math.abs(feet) > MAX_FORMAT_FEET) {
    throw new CoreError('INVALID_ARGUMENT', `formatFeetInches: ${feet} ft is beyond the limit of ${MAX_FORMAT_FEET} ft`);
  }

  // Round once, to a whole number of precision steps; everything after this
  // line is exact integer arithmetic, so a carry cannot go wrong.
  const steps = Math.round((Math.abs(feet) * 12) / precision);
  const stepsPerInch = 1 / precision; // 1, 2, 4, 8 or 16
  const stepsPerFoot = 12 / precision; // 12, 24, 48, 96 or 192

  const wholeFeet = Math.floor(steps / stepsPerFoot);
  const stepsLeft = steps - wholeFeet * stepsPerFoot; // 0 .. stepsPerFoot - 1
  const wholeInches = Math.floor(stepsLeft * precision); // 0 .. 11
  let numerator = stepsLeft - wholeInches * stepsPerInch; // 0 .. stepsPerInch - 1
  let denominator = stepsPerInch;
  // Reduce to lowest terms. The denominator is a power of two, so halving while the numerator is even is enough.
  while (numerator > 0 && numerator % 2 === 0) {
    numerator /= 2;
    denominator /= 2;
  }

  const sign = feet < 0 && steps > 0 ? '-' : '';
  const fraction = numerator > 0 ? `${numerator}/${denominator}` : '';

  if (zeroFeet || wholeFeet > 0) {
    // 12'-6"   12'-6 1/2"   12'-0 1/2"   0'-6"
    return `${sign}${wholeFeet}'-${wholeInches}${fraction === '' ? '' : ` ${fraction}`}"`;
  }
  // Under one foot, without the feet: 6"   6 1/2"   1/2"   0"
  if (fraction === '') return `${sign}${wholeInches}"`;
  return wholeInches > 0 ? `${sign}${wholeInches} ${fraction}"` : `${sign}${fraction}"`;
}

/** A non-negative decimal numeral split at its decimal point; both parts are digits only. */
interface DecimalDigits {
  /** The digits before the decimal point; at least one. */
  readonly integer: string;
  /** The digits after the decimal point; possibly none. */
  readonly fraction: string;
}

/**
 * The shortest decimal numeral that reads back as `value`, written out in
 * full: the digits `String(value)` shows, with an exponent such as `1e-7` or
 * `1.5e+21` expanded into plain digits (`0.0000001`).
 *
 * @param value - A finite number that is not negative.
 */
function shortestDecimalDigits(value: number): DecimalDigits {
  // String(value) is "123.45", "123", or mantissa "e" exponent ("1.5e-7", "1e+21").
  const [mantissa = '', exponentText] = String(value).split('e');
  const exponent = exponentText === undefined ? 0 : Number(exponentText);
  const [mantissaInteger = '', mantissaFraction = ''] = mantissa.split('.');

  let digits = mantissaInteger + mantissaFraction;
  let pointIndex = mantissaInteger.length + exponent; // the decimal point sits before digits[pointIndex]
  if (pointIndex < 1) {
    // 1.5e-7: zeros are needed in front, one of them before the point
    digits = '0'.repeat(1 - pointIndex) + digits;
    pointIndex = 1;
  }
  if (pointIndex > digits.length) {
    // 1.5e+21: zeros are needed behind
    digits = digits + '0'.repeat(pointIndex - digits.length);
  }
  return { integer: digits.slice(0, pointIndex), fraction: digits.slice(pointIndex) };
}

/** Adds one to a non-negative whole number written as decimal digits: `'129'` gives `'130'`, `'999'` gives `'1000'`. */
function addOneToDigits(digits: string): string {
  // The nines at the end all become zeros, and the digit just before them goes up by one.
  let lastNonNine = digits.length - 1;
  while (lastNonNine >= 0 && digits.charAt(lastNonNine) === '9') lastNonNine -= 1;
  const zeros = '0'.repeat(digits.length - 1 - lastNonNine);
  if (lastNonNine < 0) return `1${zeros}`; // nothing but nines: 999 + 1 = 1000
  const raisedDigit = String(Number(digits.charAt(lastNonNine)) + 1);
  return digits.slice(0, lastNonNine) + raisedDigit + zeros;
}

/**
 * Writes a length in feet as decimal feet, e.g. `"12.50 ft"`.
 *
 * **Not for the screen** (owner decision OD1 in `docs/core-notes.md`): every
 * length the program shows is in feet and inches, through
 * {@link formatFeetInches}. Nothing on screen calls this function, and
 * nothing else in the core does; it is kept for a later export only.
 *
 * ## Rounding
 *
 * The number is rounded on its **decimal** digits, halves away from zero, so
 * 2.675 gives `2.68` (not `2.67`, which is what rounding the binary value —
 * `toFixed` — gives). Exactly: take the shortest decimal numeral that reads
 * back as `Math.abs(feet)` — the digits `String(Math.abs(feet))` shows,
 * written out in full without an exponent (`1e-7` is `0.0000001`). Keep
 * `places` digits after the decimal point, padding with zeros if there are
 * fewer; if the first digit dropped is 5 or more, add one unit in the last
 * kept place (carrying as needed).
 *
 * ## Form
 *
 * `digits[.digits] ft`: at least one digit before the point, exactly `places`
 * after it, no decimal point when `places` is 0, no thousands separators,
 * then one space and `ft`. A negative value gets a leading `-` unless it
 * rounds to zero: the function never prints `-0.00 ft`.
 *
 * @param feet - The length in feet. Finite, with `|feet| <= MAX_FORMAT_FEET`.
 * @param places - Digits after the decimal point: an integer from 0 to 20.
 *   Default 2 (also when `undefined` is passed).
 * @returns The text.
 * @throws CoreError `NON_FINITE` — `feet` is not a finite number.
 * @throws CoreError `INVALID_ARGUMENT` — `|feet|` is above
 *   {@link MAX_FORMAT_FEET}, or `places` is not an integer from 0 to 20.
 *
 * @example
 * ```ts
 * formatDecimalFeet(12.5);                  // '12.50 ft'
 * formatDecimalFeet(2.675);                 // '2.68 ft'   (toFixed(2) would say 2.67)
 * formatDecimalFeet(1.005);                 // '1.01 ft'
 * formatDecimalFeet(0.125);                 // '0.13 ft'
 * formatDecimalFeet(9.995);                 // '10.00 ft'
 * formatDecimalFeet(999.995);               // '1000.00 ft'
 * formatDecimalFeet(1250);                  // '1250.00 ft'
 * formatDecimalFeet(0);                     // '0.00 ft'
 * formatDecimalFeet(-0.004);                // '0.00 ft'   (never '-0.00 ft')
 * formatDecimalFeet(-0.005);                // '-0.01 ft'
 * formatDecimalFeet(1e-7);                  // '0.00 ft'
 * formatDecimalFeet(40.541666666666664, 3); // '40.542 ft'
 * formatDecimalFeet(0.30000000000000004, 1); // '0.3 ft'
 * formatDecimalFeet(12.5, 0);               // '13 ft'
 * formatDecimalFeet(-2.5, 0);               // '-3 ft'
 * formatDecimalFeet(1e-7, 8);               // '0.00000010 ft'
 * formatDecimalFeet(1, 2.5);                // throws CoreError INVALID_ARGUMENT
 * formatDecimalFeet(Infinity);              // throws CoreError NON_FINITE
 * ```
 */
export function formatDecimalFeet(feet: number, places = 2): string {
  requireFinite(feet, 'formatDecimalFeet: feet');
  if (!Number.isInteger(places) || places < 0 || places > 20) {
    throw new CoreError('INVALID_ARGUMENT', 'formatDecimalFeet: places must be an integer from 0 to 20');
  }
  if (Math.abs(feet) > MAX_FORMAT_FEET) {
    throw new CoreError('INVALID_ARGUMENT', `formatDecimalFeet: ${feet} ft is beyond the limit of ${MAX_FORMAT_FEET} ft`);
  }

  // The decimal digits of |feet|, as short as they can be and still read back as the same number.
  const digits = shortestDecimalDigits(Math.abs(feet));

  // Keep `places` digits after the point (padded with zeros), as one whole number of units in the last place.
  const kept = digits.fraction.slice(0, places).padEnd(places, '0');
  const firstDropped = digits.fraction.charAt(places); // '' when nothing is dropped
  let units = digits.integer + kept;
  if (firstDropped >= '5') units = addOneToDigits(units); // half away from zero; '' compares below '5'

  const integerPart = units.slice(0, units.length - places);
  const fractionPart = units.slice(units.length - places);
  const isZero = /^0*$/.test(units);
  const sign = feet < 0 && !isZero ? '-' : '';
  return `${sign}${integerPart}${places > 0 ? `.${fractionPart}` : ''} ft`;
}
