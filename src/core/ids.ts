/**
 * Identifiers: 12 random characters from `[0-9A-Za-z]`.
 *
 * Randomness is the one thing in the core that is not a pure function of its
 * arguments, so it is injected: tests pass their own `random` function and get
 * fully predictable ids. Only when no function is passed does the generator
 * use the platform's `crypto.getRandomValues`.
 */

import { describeValue } from './checks';
import { CoreError } from './errors';
import type { Id } from './model';

/** The number of characters in an id. */
export const ID_LENGTH = 12;

/**
 * The 62 characters an id is made of, in the order used to pick them:
 * digits, then upper-case letters, then lower-case letters (ASCII order).
 * Index 0 is `'0'`, 9 is `'9'`, 10 is `'A'`, 35 is `'Z'`, 36 is `'a'`,
 * 61 is `'z'`.
 */
export const ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * A source of random numbers: each call returns a number `r` with
 * `0 <= r < 1`, like `Math.random`.
 */
export type RandomSource = () => number;

/** A function that returns a new id on every call. */
export type IdGenerator = () => Id;

/** The form of an id: exactly {@link ID_LENGTH} characters of {@link ID_ALPHABET}. */
const ID_FORM = new RegExp(`^[0-9A-Za-z]{${ID_LENGTH}}$`);

/**
 * Random bytes of this value or more are discarded by the default generator.
 * It is the largest multiple of 62 that a byte can reach: 248 = 4 x 62, so
 * the bytes 0..247 fall on each of the 62 characters exactly four times and
 * no character is favoured.
 */
const UNBIASED_BYTE_LIMIT = 256 - (256 % ID_ALPHABET.length);

/**
 * The part of the platform's `crypto` object that the default generator
 * uses. Declared here because the core is compiled without DOM or Node
 * typings.
 */
interface CryptoRandomSource {
  getRandomValues(bytes: Uint8Array): Uint8Array;
}

/**
 * The platform's cryptographic random source, or `null` if there is none.
 * This is the only place in `src/core` that touches a global.
 */
function platformRandomSource(): CryptoRandomSource | null {
  const candidate = (globalThis as { readonly crypto?: unknown }).crypto;
  if (typeof candidate !== 'object' || candidate === null) return null;
  if (typeof (candidate as { readonly getRandomValues?: unknown }).getRandomValues !== 'function') return null;
  return candidate as CryptoRandomSource;
}

/**
 * Whether `value` is a well-formed id: a string of exactly {@link ID_LENGTH}
 * characters, each from {@link ID_ALPHABET}; that is, a string matching
 * `^[0-9A-Za-z]{12}$`. Never throws.
 *
 * It says nothing about whether the id is in use in a document.
 *
 * @example
 * ```ts
 * isValidId('Ab3xK9mQ2pLw');  // true
 * isValidId('000000000000');  // true
 * isValidId('Ab3xK9mQ2pL');   // false (11 characters)
 * isValidId('Ab3xK9mQ2pLw7'); // false (13 characters)
 * isValidId('Ab3xK9mQ2pL_');  // false ('_' is not allowed)
 * isValidId('__proto__');     // false
 * isValidId(123456789012);    // false (not a string)
 * ```
 */
export function isValidId(value: unknown): value is Id {
  return typeof value === 'string' && ID_FORM.test(value);
}

/**
 * Makes an id generator.
 *
 * ### With an injected `random` (tests)
 *
 * Each call of the returned generator calls `random()` exactly
 * {@link ID_LENGTH} (12) times, in order, and builds the id left to right:
 * character `i` is `ID_ALPHABET[Math.floor(r * 62)]` for the `i`-th value `r`.
 * Nothing else consumes random values, so the ids are a pure function of the
 * sequence `random` returns.
 *
 * If a value returned by `random` is not a number with `0 <= r < 1` (this
 * includes `NaN`, `1`, negative numbers and non-numbers), the generator throws
 * `INVALID_RANDOM` and returns no id.
 *
 * `createIdGenerator(random)` itself does not call `random` and does not
 * throw.
 *
 * ### Without an argument (the app)
 *
 * The generator draws from `globalThis.crypto.getRandomValues` (present in
 * browsers, workers, Electron and Node 22). Each character is chosen uniformly
 * from the 62: draw random bytes, discard every byte that is 248 or more, and
 * use `ID_ALPHABET[byte % 62]` for the others (248 = 4 × 62, so there is no
 * bias). If `globalThis.crypto` or its `getRandomValues` does not exist,
 * `createIdGenerator()` throws `NO_RANDOM_SOURCE` immediately — when the
 * generator is created, not when the first id is asked for.
 *
 * Implementation note: the core is compiled without DOM or Node typings, so
 * `crypto` has to be reached through a structural cast of `globalThis`. This
 * default is the only place in `src/core` that touches a global.
 *
 * ### Uniqueness
 *
 * The generator does not know which ids a document already uses. With
 * 62^12 (about 3.2 × 10^21) possible ids a clash is not a practical concern,
 * and commands reject a duplicate id with `DUPLICATE_ID` should it ever
 * happen.
 *
 * @param random - Optional injected random source. `undefined` means "use the
 *   platform's cryptographic source".
 * @returns A generator; every id it returns satisfies {@link isValidId}.
 * @throws CoreError `NO_RANDOM_SOURCE` — no `random` given and no
 *   `crypto.getRandomValues` available.
 * @throws CoreError `INVALID_RANDOM` — thrown by the returned generator when
 *   `random` returns a value outside `[0, 1)`.
 *
 * @example
 * ```ts
 * createIdGenerator(() => 0)();     // '000000000000'
 * createIdGenerator(() => 0.5)();   // 'VVVVVVVVVVVV'  (Math.floor(0.5 * 62) = 31 -> 'V')
 * createIdGenerator(() => 0.999)(); // 'zzzzzzzzzzzz'  (index 61)
 *
 * // A scripted sequence: indices 0,10,36,61,15,46,1,9,35,31,6,55
 * const seq = [0, 10 / 62, 36 / 62, 61 / 62, 0.25, 0.75, 1 / 62, 9.5 / 62, 35.999 / 62, 0.5, 0.1, 0.9];
 * let i = 0;
 * createIdGenerator(() => seq[i++ % seq.length]!)(); // '0AazFk19ZV6t'
 *
 * createIdGenerator(() => 1)();     // throws CoreError INVALID_RANDOM
 * const makeId = createIdGenerator(); // the app: cryptographically random ids
 * ```
 */
export function createIdGenerator(random?: RandomSource): IdGenerator {
  if (random !== undefined) {
    return () => {
      let id = '';
      for (let i = 0; i < ID_LENGTH; i++) {
        const r = random();
        if (typeof r !== 'number' || !(r >= 0 && r < 1)) {
          throw new CoreError(
            'INVALID_RANDOM',
            `the injected random function must return a number r with 0 <= r < 1, got ${describeValue(r)}`,
          );
        }
        id += ID_ALPHABET.charAt(Math.floor(r * ID_ALPHABET.length));
      }
      return id;
    };
  }

  const source = platformRandomSource();
  if (source === null) {
    throw new CoreError('NO_RANDOM_SOURCE', 'crypto.getRandomValues is not available and no random function was given');
  }
  return () => {
    let id = '';
    // About 3 % of the bytes are discarded, so one batch of 16 is nearly
    // always enough for 12 characters; the loop draws again when it is not.
    const bytes = new Uint8Array(16);
    while (id.length < ID_LENGTH) {
      source.getRandomValues(bytes);
      for (const byte of bytes) {
        if (byte < UNBIASED_BYTE_LIMIT && id.length < ID_LENGTH) {
          id += ID_ALPHABET.charAt(byte % ID_ALPHABET.length);
        }
      }
    }
    return id;
  };
}
