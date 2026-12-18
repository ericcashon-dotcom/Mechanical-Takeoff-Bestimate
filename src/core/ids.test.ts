/**
 * White-box tests for `ids.ts`: the form of an id, the injected random
 * source (exactly 12 calls, the index formula, refusal of values outside
 * [0, 1)), and the default generator over `crypto.getRandomValues`
 * (rejection of the bytes 248..255, NO_RANDOM_SOURCE when there is no crypto).
 */

import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CoreError } from './errors';
import { ID_ALPHABET, ID_LENGTH, createIdGenerator, isValidId } from './ids';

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

describe('constants', () => {
  it('has 12 characters per id and the alphabet 0-9A-Za-z in ASCII order', () => {
    expect(ID_LENGTH).toBe(12);
    expect(ID_ALPHABET).toBe('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
    expect(ID_ALPHABET).toHaveLength(62);
    expect([...ID_ALPHABET].sort().join('')).toBe(ID_ALPHABET);
  });
});

describe('isValidId', () => {
  it.each([
    ['Ab3xK9mQ2pLw', true],
    ['000000000000', true],
    ['zzzzzzzzzzzz', true],
    ['Ab3xK9mQ2pL', false],
    ['Ab3xK9mQ2pLw7', false],
    ['Ab3xK9mQ2pL_', false],
    ['Ab3xK9mQ2pL-', false],
    ['Ab3xK9mQ2pL ', false],
    [' Ab3xK9mQ2pL', false],
    ['Ab3xK9mQ2pLé', false],
    ['', false],
    ['__proto__', false],
    ['Ab3xK9mQ2pLw\n', false],
  ])('%j -> %s', (value, expected) => {
    expect(isValidId(value)).toBe(expected);
  });

  it('is false for anything that is not a string, and never throws', () => {
    for (const value of [123456789012, null, undefined, {}, ['Ab3xK9mQ2pLw'], true, Symbol('x')]) {
      expect(isValidId(value)).toBe(false);
    }
  });
});

describe('createIdGenerator with an injected random source', () => {
  it('gives the documented examples', () => {
    expect(createIdGenerator(() => 0)()).toBe('000000000000');
    expect(createIdGenerator(() => 0.5)()).toBe('VVVVVVVVVVVV');
    expect(createIdGenerator(() => 0.999)()).toBe('zzzzzzzzzzzz');
    const seq = [0, 10 / 62, 36 / 62, 61 / 62, 0.25, 0.75, 1 / 62, 9.5 / 62, 35.999 / 62, 0.5, 0.1, 0.9];
    let i = 0;
    expect(createIdGenerator(() => seq[i++ % seq.length]!)()).toBe('0AazFk19ZV6t');
  });

  it('maps the largest double below 1 to the last character', () => {
    expect(createIdGenerator(() => 1 - 2 ** -53)()).toBe('zzzzzzzzzzzz');
  });

  it('does not call random when the generator is made, and calls it exactly 12 times per id', () => {
    const random = vi.fn(() => 0.25);
    const makeId = createIdGenerator(random);
    expect(random).toHaveBeenCalledTimes(0);
    makeId();
    expect(random).toHaveBeenCalledTimes(12);
    makeId();
    expect(random).toHaveBeenCalledTimes(24);
  });

  it('builds character i from the i-th value, left to right', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 61 }), { minLength: 12, maxLength: 12 }), (indices) => {
        let call = 0;
        // (index + 0.5) / 62 lies inside the index's slot of [0, 1).
        const id = createIdGenerator(() => (indices[call++]! + 0.5) / 62)();
        expect(id).toBe(indices.map((index) => ID_ALPHABET[index]).join(''));
        expect(isValidId(id)).toBe(true);
      }),
    );
  });

  it.each([1, -0.000001, -1, 1.5, NaN, Infinity, -Infinity])('refuses %d with INVALID_RANDOM', (value) => {
    expect(thrownCode(createIdGenerator(() => value))).toBe('INVALID_RANDOM');
  });

  it('refuses values that are not numbers with INVALID_RANDOM', () => {
    for (const value of ['0.5', null, undefined, {}]) {
      expect(thrownCode(createIdGenerator(() => value as unknown as number))).toBe('INVALID_RANDOM');
    }
  });

  it('accepts -0 as 0', () => {
    expect(createIdGenerator(() => -0)()).toBe('000000000000');
  });

  it('refuses a bad value that comes after good ones, without returning an id', () => {
    let call = 0;
    const makeId = createIdGenerator(() => (call++ === 7 ? 1 : 0.5));
    expect(thrownCode(makeId)).toBe('INVALID_RANDOM');
  });
});

describe('createIdGenerator without an argument', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('makes well-formed ids that differ from one another', () => {
    const makeId = createIdGenerator();
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const id = makeId();
      expect(isValidId(id)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(1000);
  });

  it('treats undefined as "no argument"', () => {
    expect(isValidId(createIdGenerator(undefined)())).toBe(true);
  });

  it('discards bytes of 248 and more and uses byte % 62 for the others', () => {
    // First batch: 8 bytes that must be discarded, then 0..7. Second batch: 61, 62, 123, 247, then more.
    const batches = [
      [248, 249, 250, 251, 252, 253, 254, 255, 0, 1, 2, 3, 4, 5, 6, 7],
      [61, 62, 123, 247, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9],
    ];
    let batch = 0;
    vi.stubGlobal('crypto', {
      getRandomValues(bytes: Uint8Array): Uint8Array {
        const values = batches[batch++] ?? [];
        bytes.set(values.slice(0, bytes.length));
        return bytes;
      },
    });
    const id = createIdGenerator()();
    // 0..7 -> '01234567'; 61 -> 'z'; 62 -> '0'; 123 -> 'z' (123 % 62 = 61); 247 -> 'z' (247 % 62 = 61)
    expect(id).toBe('01234567z0zz');
    expect(batch).toBe(2);
  });

  it('throws NO_RANDOM_SOURCE when it is made, if there is no crypto', () => {
    vi.stubGlobal('crypto', undefined);
    expect(thrownCode(() => createIdGenerator())).toBe('NO_RANDOM_SOURCE');
  });

  it('throws NO_RANDOM_SOURCE if crypto has no getRandomValues', () => {
    vi.stubGlobal('crypto', {});
    expect(thrownCode(() => createIdGenerator())).toBe('NO_RANDOM_SOURCE');
  });

  it('does not need crypto when a random function is injected', () => {
    vi.stubGlobal('crypto', undefined);
    expect(createIdGenerator(() => 0)()).toBe('000000000000');
  });
});
