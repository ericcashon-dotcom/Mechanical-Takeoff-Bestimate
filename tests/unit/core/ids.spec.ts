// Black-box tests of src/core/ids.ts, written from the contract only
// (docs/core-notes.md "ids.ts" and the TSDoc).

import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ID_ALPHABET, ID_LENGTH, createIdGenerator, isValidId } from '../../../src/core/index';
import { expectCoreError } from './helpers';

const RUNS = { seed: 20261217, numRuns: 500 };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('id constants', () => {
  it('ID_LENGTH is 12', () => {
    expect(ID_LENGTH).toBe(12);
  });

  it('ID_ALPHABET is the digits, the upper-case letters, then the lower-case letters', () => {
    expect(ID_ALPHABET).toBe('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
    expect(ID_ALPHABET).toHaveLength(62);
    expect(new Set(ID_ALPHABET).size).toBe(62);
    expect(ID_ALPHABET[0]).toBe('0');
    expect(ID_ALPHABET[9]).toBe('9');
    expect(ID_ALPHABET[10]).toBe('A');
    expect(ID_ALPHABET[35]).toBe('Z');
    expect(ID_ALPHABET[36]).toBe('a');
    expect(ID_ALPHABET[61]).toBe('z');
    // ASCII order
    expect([...ID_ALPHABET].sort().join('')).toBe(ID_ALPHABET);
  });
});

describe('isValidId', () => {
  it('accepts exactly 12 characters of [0-9A-Za-z]', () => {
    for (const id of ['Ab3xK9mQ2pLw', '000000000000', 'zzzzzzzzzzzz', 'ZZZZZZZZZZZZ', '0AazFk19ZV6t', 'aaaaaaaaaaaA']) {
      expect(isValidId(id), id).toBe(true);
    }
  });

  it('refuses any other string', () => {
    const refused = [
      'Ab3xK9mQ2pL', // 11
      'Ab3xK9mQ2pLw7', // 13
      '',
      'Ab3xK9mQ2pL_',
      'Ab3xK9mQ2pL-',
      'Ab3xK9mQ2pL ',
      ' b3xK9mQ2pLw',
      'Ab3xK9 Q2pLw',
      'Ab3xK9mQ2pL\n', // 12 characters, the last a line break
      'Ab3xK9mQ2pLw\n', // a valid id followed by a line break
      '\nAb3xK9mQ2pLw',
      'Ab3xK9mQ2pL\u00E9', // é
      'Ab3xK9mQ2pL\uFF10', // a full-width zero
      'Ab3xK9mQ2p\uD83D\uDE00', // an emoji: two UTF-16 units
      'Ab3xK9mQ2pL.',
      'Ab3xK9mQ2pL/',
      'Ab3xK9mQ2pL\\',
      'Ab3xK9mQ2pL\u0000',
      '__proto__',
      '__proto__123',
      'constructor',
      'constructor1'.slice(0, 11) + '_',
      'toString',
      'hasOwnProperty',
      '0123456789AB CDEF',
      '123456789012.',
      '-12345678901',
      '1.2345678901',
    ];
    for (const id of refused) {
      expect(isValidId(id), JSON.stringify(id)).toBe(false);
    }
  });

  it('refuses everything that is not a string, without throwing', () => {
    const hostile = {
      toString(): string {
        throw new Error('toString was called');
      },
    };
    const values: readonly unknown[] = [
      123456789012,
      0,
      NaN,
      null,
      undefined,
      true,
      ['A', 'b', '3', 'x', 'K', '9', 'm', 'Q', '2', 'p', 'L', 'w'],
      ['Ab3xK9mQ2pLw'],
      { id: 'Ab3xK9mQ2pLw' },
      { toString: () => 'Ab3xK9mQ2pLw' },
      { length: 12 },
      hostile,
      Symbol('Ab3xK9mQ2pLw'),
      () => 'Ab3xK9mQ2pLw',
      123456789012n,
    ];
    for (const value of values) {
      expect(isValidId(value)).toBe(false);
    }
  });

  it('accepts exactly the strings of 12 alphabet characters (property)', () => {
    const alphabetChar = fc.constantFrom(...ID_ALPHABET.split(''));
    fc.assert(
      fc.property(fc.array(alphabetChar, { minLength: 0, maxLength: 20 }), (chars) => {
        expect(isValidId(chars.join(''))).toBe(chars.length === 12);
      }),
      RUNS,
    );
    fc.assert(
      fc.property(fc.string({ minLength: 12, maxLength: 12 }), (text) => {
        expect(isValidId(text)).toBe(/^[0-9A-Za-z]{12}$/.test(text));
      }),
      RUNS,
    );
    // one bad character anywhere spoils a good id
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 11 }),
        fc.constantFrom('_', '-', ' ', '.', '/', '\n', '\u00E9', '$', '+', '='),
        (at, bad) => {
          const id = 'Ab3xK9mQ2pLw';
          expect(isValidId(id.slice(0, at) + bad + id.slice(at + 1))).toBe(false);
        },
      ),
      RUNS,
    );
  });
});

describe('createIdGenerator with an injected random source', () => {
  it('matches the documented examples', () => {
    expect(createIdGenerator(() => 0)()).toBe('000000000000');
    expect(createIdGenerator(() => 0.5)()).toBe('VVVVVVVVVVVV'); // floor(0.5 * 62) = 31 -> 'V'
    expect(createIdGenerator(() => 0.999)()).toBe('zzzzzzzzzzzz'); // floor(61.9) = 61 -> 'z'
    const seq = [0, 10 / 62, 36 / 62, 61 / 62, 0.25, 0.75, 1 / 62, 9.5 / 62, 35.999 / 62, 0.5, 0.1, 0.9];
    let i = 0;
    const scripted = createIdGenerator(() => seq[i++ % seq.length] ?? 0);
    // indices 0, 10, 36, 61, 15, 46, 1, 9, 35, 31, 6, 55
    expect(scripted()).toBe('0AazFk19ZV6t');
  });

  it('picks character floor(r * 62) of the alphabet for each value r', () => {
    // The middle of each of the 62 equal slices of [0, 1) picks that slice's character.
    for (let k = 0; k < 62; k += 1) {
      const r = (k + 0.5) / 62;
      expect(Math.floor(r * 62)).toBe(k);
      const id = createIdGenerator(() => r)();
      expect(id, `r = ${r}`).toBe((ID_ALPHABET[k] ?? '?').repeat(12));
    }
  });

  it('handles the ends of the range: 0, -0 and the largest double below 1', () => {
    expect(createIdGenerator(() => -0)()).toBe('000000000000');
    const justBelowOne = 1 - 2 ** -53;
    expect(justBelowOne).toBeLessThan(1);
    expect(Math.floor(justBelowOne * 62)).toBe(61);
    expect(createIdGenerator(() => justBelowOne)()).toBe('zzzzzzzzzzzz');
    // the smallest positive double is still slice 0
    expect(createIdGenerator(() => 5e-324)()).toBe('000000000000');
    // just below the first slice boundary and exactly on it
    expect(Math.floor((1 / 62) * 62)).toBe(1);
    expect(createIdGenerator(() => 1 / 62)()).toBe('111111111111');
    expect(createIdGenerator(() => 0.016)()).toBe('000000000000'); // 0.992 -> 0
  });

  it('calls random exactly 12 times per id, in order, and not at all when the generator is made', () => {
    let calls = 0;
    const makeId = createIdGenerator(() => {
      calls += 1;
      return 0.5;
    });
    expect(calls).toBe(0);
    makeId();
    expect(calls).toBe(12);
    makeId();
    expect(calls).toBe(24);
    makeId();
    expect(calls).toBe(36);
  });

  it('builds ids left to right from the sequence, one id after the other', () => {
    // 24 values: the first id spells the first twelve alphabet characters, the second the next twelve.
    let n = 0;
    const makeId = createIdGenerator(() => {
      const r = (n + 0.5) / 62;
      n += 1;
      return r;
    });
    expect(makeId()).toBe('0123456789AB');
    expect(makeId()).toBe('CDEFGHIJKLMN');
    expect(makeId()).toBe('OPQRSTUVWXYZ');
    expect(makeId()).toBe('abcdefghijkl');
    expect(makeId()).toBe('mnopqrstuvwx');
    expect(n).toBe(60);
  });

  it('gives the same ids for the same sequence (it is a pure function of the sequence)', () => {
    const make = (): (() => string) => {
      let state = 12345;
      // a small deterministic generator written out here: values in [0, 1)
      return createIdGenerator(() => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
      });
    };
    const a = make();
    const b = make();
    const idsA = [a(), a(), a(), a()];
    const idsB = [b(), b(), b(), b()];
    expect(idsA).toEqual(idsB);
    expect(new Set(idsA).size).toBe(4);
    for (const id of idsA) expect(isValidId(id)).toBe(true);
  });

  it('does not throw when made, even with a source that is no good', () => {
    expect(() => createIdGenerator(() => NaN)).not.toThrow();
    expect(() => createIdGenerator(() => 7)).not.toThrow();
  });

  it('throws INVALID_RANDOM when the source returns a value outside [0, 1)', () => {
    for (const bad of [1, 1.0000000000000002, 1.5, 62, -0.1, -1e-300, NaN, Infinity, -Infinity, '0.5', null, undefined, {}]) {
      expectCoreError(() => createIdGenerator(() => bad as never)(), 'INVALID_RANDOM');
    }
  });

  it('throws INVALID_RANDOM when a bad value comes in the middle of an id', () => {
    for (const badAt of [0, 1, 6, 11]) {
      let n = 0;
      const makeId = createIdGenerator(() => {
        const r = n === badAt ? 1 : 0.5;
        n += 1;
        return r;
      });
      expectCoreError(() => makeId(), 'INVALID_RANDOM');
    }
  });

  it('works where there is no platform crypto at all', () => {
    vi.stubGlobal('crypto', undefined);
    expect(createIdGenerator(() => 0.25)()).toBe('FFFFFFFFFFFF'); // floor(15.5) = 15 -> 'F'
  });

  it('always returns a well-formed id (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }), { minLength: 12, maxLength: 12 }),
        (values) => {
          let i = 0;
          const id = createIdGenerator(() => values[i++] ?? 0)();
          expect(i).toBe(12);
          expect(isValidId(id)).toBe(true);
          // each character is the one its value selects
          const expected = values.map((r) => ID_ALPHABET[Math.floor(r * 62)]).join('');
          expect(id).toBe(expected);
        },
      ),
      RUNS,
    );
  });
});

describe('createIdGenerator without an argument (the platform source)', () => {
  it('returns well-formed ids that differ', () => {
    const makeId = createIdGenerator();
    const ids = Array.from({ length: 200 }, () => makeId());
    for (const id of ids) {
      expect(typeof id).toBe('string');
      expect(id).toHaveLength(12);
      expect(isValidId(id)).toBe(true);
    }
    expect(new Set(ids).size).toBe(200);
    // 2400 random characters: far more than one distinct character
    expect(new Set(ids.join('')).size).toBeGreaterThan(30);
  });

  it('treats an explicit undefined like no argument', () => {
    const id = createIdGenerator(undefined)();
    expect(isValidId(id)).toBe(true);
  });

  it('maps each random byte below 248 to ID_ALPHABET[byte % 62]', () => {
    // A scripted platform source: bytes are handed out in order, whatever array is asked for.
    const stream = [0, 61, 62, 123, 124, 185, 186, 247, 10, 36, 100, 200];
    let at = 0;
    vi.stubGlobal('crypto', {
      getRandomValues<T extends { length: number; [index: number]: number }>(array: T): T {
        for (let i = 0; i < array.length; i += 1) {
          array[i] = stream[at % stream.length] ?? 0;
          at += 1;
        }
        return array;
      },
    });
    // 0 -> '0', 61 -> 'z', 62 -> 0 -> '0', 123 -> 61 -> 'z', 124 -> '0', 185 -> 'z', 186 -> '0', 247 -> 'z',
    // 10 -> 'A', 36 -> 'a', 100 -> 38 -> 'c', 200 -> 14 -> 'E'
    expect(createIdGenerator()()).toBe('0z0z0z0zAacE');
  });

  it('discards every byte of 248 or more instead of using it', () => {
    // Every second byte is one of 248..255; the others are 5. Whatever order the bytes are used in,
    // the id can only be made of '5'. (Not discarding would bring in 248 % 62 = 0, 250 % 62 = 2, 255 % 62 = 7.)
    const stream = [255, 5, 250, 5, 248, 5, 253, 5];
    let at = 0;
    vi.stubGlobal('crypto', {
      getRandomValues<T extends { length: number; [index: number]: number }>(array: T): T {
        for (let i = 0; i < array.length; i += 1) {
          array[i] = stream[at % stream.length] ?? 0;
          at += 1;
        }
        return array;
      },
    });
    const makeId = createIdGenerator();
    expect(makeId()).toBe('555555555555');
    expect(makeId()).toBe('555555555555');
  });

  it('throws NO_RANDOM_SOURCE at once when there is no crypto', () => {
    vi.stubGlobal('crypto', undefined);
    expectCoreError(() => createIdGenerator(), 'NO_RANDOM_SOURCE');
    expectCoreError(() => createIdGenerator(undefined), 'NO_RANDOM_SOURCE');
  });

  it('throws NO_RANDOM_SOURCE at once when crypto has no getRandomValues', () => {
    vi.stubGlobal('crypto', {});
    expectCoreError(() => createIdGenerator(), 'NO_RANDOM_SOURCE');
  });
});
