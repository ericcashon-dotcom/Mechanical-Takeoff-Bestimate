/**
 * Names on disk: the folder name of a project, and the one test for a
 * Windows device name.
 *
 * A name on disk never comes straight from what the user types. The folder
 * of a new project gets its name from {@link projectFolderName}, once, when
 * the project is created; the program never renames a project folder
 * afterwards (renaming a project changes `info.name` only).
 *
 * {@link isWindowsDeviceName} is the only device-name test in the program:
 * `projectFolderName` uses it, and so does the path guard of the main
 * process, so the two cannot disagree about which names are dangerous.
 *
 * Pure text functions: nothing here touches a file system. They work the
 * same on every platform, because a project folder made on one machine may
 * be opened on another.
 */

import { describeValue, everyEntry } from './checks';
import { CoreError } from './errors';

/**
 * The longest folder name {@link projectFolderName} returns, in characters
 * (UTF-16 code units, the unit of the Windows path limit). Provisional: an
 * engineering choice the owner has not confirmed; it keeps paths well under
 * 260 characters, also under a long synchronised-folder path.
 */
export const PROJECT_FOLDER_NAME_MAX_CHARS = 40;

/** The folder name kept for archived projects (Phase 2). No project folder may have it, in any case. */
const RESERVED_FOLDER_NAME = 'Archive';

/** The folder name of a project whose own name leaves nothing usable. */
const FALLBACK_FOLDER_NAME = 'Project';

/**
 * The characters Windows does not allow in a file name — `< > : " / \ | ? *`
 * — every control character (Unicode category Cc: U+0000 to U+001F and
 * U+007F to U+009F; a tab and a line break are control characters), and every
 * unpaired surrogate (C106).
 *
 * With the `u` flag a well-formed surrogate pair is read as one character,
 * which is not of category Cs; only a surrogate without its partner is. Such
 * a half character has no UTF-8 form: a layer that writes the name as UTF-8
 * puts U+FFFD in its place, and the folder on disk would then have another
 * name than the one this module returned.
 */
const FORBIDDEN_CHARACTER = /[<>:"/\\|?*\p{Cc}\p{Cs}]/gu;

/** A run of white space: whatever `\s` matches. */
const WHITE_SPACE_RUN = /\s+/gu;

/** Dots and spaces (U+0020) at the start of a name. */
const LEADING_DOTS_AND_SPACES = /^[. ]+/;

/** Dots and spaces (U+0020) at the end of a name. Windows drops them, so two names that differ only there collide. */
const TRAILING_DOTS_AND_SPACES = /[. ]+$/;

/**
 * The Windows device names: `CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9` and
 * `LPT0` to `LPT9`, where the superscript digits `¹ ² ³` (U+00B9, U+00B2,
 * U+00B3) count as digits. Letters in either case.
 */
const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|COM[0-9\u00B9\u00B2\u00B3]|LPT[0-9\u00B9\u00B2\u00B3])$/i;

/**
 * Whether `name` is a Windows device name — a file or folder name that
 * Windows may hand to a device instead of the disk.
 *
 * The test: take the part of `name` before its first dot (all of it when
 * there is no dot), remove trailing spaces (U+0020) and dots from that part,
 * and compare what is left, ignoring case, with `CON`, `PRN`, `AUX`, `NUL`,
 * `COM0`-`COM9` and `LPT0`-`LPT9`, where the superscript digits `¹ ² ³`
 * count as digits.
 *
 * The test is deliberately wider than what any one Windows version does:
 * `NUL .txt` is a device name here whether or not Windows would open the
 * device. `name` is one path segment, not a path.
 *
 * Never throws. A value that is not a string is not a device name (`false`).
 *
 * @example
 * ```ts
 * isWindowsDeviceName('CON');          // true
 * isWindowsDeviceName('nul');          // true   (case is ignored)
 * isWindowsDeviceName('NUL .txt');     // true   ('NUL ' before the dot, trailing space removed)
 * isWindowsDeviceName('con.backup');   // true
 * isWindowsDeviceName('COM0');         // true
 * isWindowsDeviceName('LPT¹');         // true   (superscript one)
 * isWindowsDeviceName('aux.tar.gz');   // true   (only the part before the FIRST dot counts)
 * isWindowsDeviceName('CONSOLE');      // false
 * isWindowsDeviceName('COM10');        // false
 * isWindowsDeviceName('_AUX');         // false
 * isWindowsDeviceName(' CON');         // false  (a leading space is part of the name)
 * isWindowsDeviceName('my.con');       // false
 * isWindowsDeviceName('');             // false
 * ```
 */
export function isWindowsDeviceName(name: string): boolean {
  if (typeof name !== 'string') return false;
  const firstDot = name.indexOf('.');
  const beforeFirstDot = firstDot === -1 ? name : name.slice(0, firstDot);
  return DEVICE_NAME.test(beforeFirstDot.replace(TRAILING_DOTS_AND_SPACES, ''));
}

/**
 * Makes the folder name of a new project from the project's name.
 *
 * The steps, in this order:
 *
 * 1. Each of `< > : " / \ | ? *` and every control character (Unicode
 *    category Cc, which includes tab and line breaks) becomes `-`. So does
 *    an unpaired surrogate (half of a character outside the basic plane,
 *    without its other half; C106).
 * 2. Every run of white space (`\s+`) becomes one space (U+0020).
 * 3. Leading and trailing dots and spaces are removed. An empty result
 *    becomes `Project`.
 * 4. If the result is a device name ({@link isWindowsDeviceName}), a `_` is
 *    put in front.
 * 5. The name is cut to {@link PROJECT_FOLDER_NAME_MAX_CHARS} characters and
 *    trailing dots and spaces are removed again.
 * 6. The name is made unique, ignoring case, against every entry of `taken`
 *    and the reserved name `Archive`: if it is taken, ` (2)` is added, then
 *    ` (3)`, and so on, until the result is free. Before a suffix is added
 *    the name is shortened, and trailing dots and spaces are removed once
 *    more, so that the name with its suffix stays within the cap.
 *
 * What the result always is, whatever the input:
 *
 * - not empty, and at most `PROJECT_FOLDER_NAME_MAX_CHARS` characters long;
 * - free of the characters of step 1, and well-formed UTF-16 (no unpaired
 *   surrogate), so it is the same name in every encoding;
 * - not ending in a dot or a space, and not starting with one;
 * - not a device name;
 * - not equal, ignoring case, to any entry of `taken`, nor to `Archive`.
 *
 * "Characters" are UTF-16 code units, the unit Windows counts paths in. A
 * cut never splits a surrogate pair (it then cuts one unit earlier), so the
 * result can be one unit shorter than the cap allows.
 *
 * "Ignoring case" errs on the side of a collision: two names are taken to be
 * the same when their `toLowerCase()` forms are equal **or** their
 * `toUpperCase()` forms are. Finding one collision too many only adds a
 * suffix; missing one would put two projects in one folder.
 *
 * Pure: the same arguments always give the same name. `taken` is read, not
 * changed. The caller lists the names already in the library root (in any
 * case, and including folders that are not projects) and creates the folder;
 * if that fails because the name exists after all, it asks again with the
 * name added to `taken`.
 *
 * @param name - The project's name as the user typed it. Any string.
 * @param taken - The names already in use where the folder will be made.
 * @throws CoreError `INVALID_ARGUMENT` — `name` is not a string, or `taken`
 *   is not an array of strings.
 *
 * @example
 * ```ts
 * projectFolderName('North Wing Bid 2/14', []);   // 'North Wing Bid 2-14'
 * projectFolderName('Boiler Room Rev.', []);      // 'Boiler Room Rev'
 * projectFolderName('AUX', []);                   // '_AUX'
 * projectFolderName('con.backup', []);            // '_con.backup'
 * projectFolderName('NUL .txt', []);              // '_NUL .txt'
 * projectFolderName('COM0', []);                  // '_COM0'
 * projectFolderName('   ', []);                   // 'Project'
 * projectFolderName('Archive', []);               // 'Archive (2)'
 * projectFolderName('Annex', ['annex']);          // 'Annex (2)'
 * projectFolderName('Annex', ['ANNEX', 'Annex (2)']);   // 'Annex (3)'
 * projectFolderName('A'.repeat(60), []);          // 40 times 'A'
 * projectFolderName('A'.repeat(60), ['a'.repeat(40)]);  // 36 times 'A', then ' (2)'
 * projectFolderName('Bid \uD83D', []);            // 'Bid -'  (an unpaired surrogate becomes '-')
 * ```
 */
export function projectFolderName(name: string, taken: readonly string[]): string {
  if (typeof name !== 'string') {
    throw new CoreError('INVALID_ARGUMENT', `projectFolderName: name must be a string, got ${describeValue(name)}`);
  }
  const takenNames: unknown = taken;
  if (!Array.isArray(takenNames) || !everyEntry(takenNames, (entry): entry is string => typeof entry === 'string')) {
    throw new CoreError('INVALID_ARGUMENT', 'projectFolderName: taken must be an array of strings');
  }

  // 1. to 3.
  let folderName = name
    .replace(FORBIDDEN_CHARACTER, '-')
    .replace(WHITE_SPACE_RUN, ' ')
    .replace(LEADING_DOTS_AND_SPACES, '')
    .replace(TRAILING_DOTS_AND_SPACES, '');
  if (folderName === '') folderName = FALLBACK_FOLDER_NAME;
  // 4.
  if (isWindowsDeviceName(folderName)) folderName = `_${folderName}`;
  // 5.
  folderName = cutTo(folderName, PROJECT_FOLDER_NAME_MAX_CHARS);

  // 6. Both forms of every taken name: see "ignoring case" above.
  const takenLower = new Set<string>([RESERVED_FOLDER_NAME.toLowerCase()]);
  const takenUpper = new Set<string>([RESERVED_FOLDER_NAME.toUpperCase()]);
  for (const entry of takenNames) {
    takenLower.add(entry.toLowerCase());
    takenUpper.add(entry.toUpperCase());
  }
  const isTaken = (candidate: string): boolean =>
    takenLower.has(candidate.toLowerCase()) || takenUpper.has(candidate.toUpperCase());

  if (!isTaken(folderName)) return folderName;
  // Every number gives a different candidate, and only finitely many names
  // are taken, so the loop ends: at the latest after `taken.length + 1` tries.
  for (let number = 2; ; number++) {
    const suffix = ` (${number})`;
    const candidate = cutTo(folderName, PROJECT_FOLDER_NAME_MAX_CHARS - suffix.length) + suffix;
    if (!isTaken(candidate)) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * `text` cut to at most `maxLength` UTF-16 code units, then without trailing
 * dots and spaces. A surrogate pair is never split: when the cut would fall
 * inside one, the whole pair goes.
 */
function cutTo(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text.replace(TRAILING_DOTS_AND_SPACES, '');
  let end = Math.max(maxLength, 0);
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) end -= 1;
  return text.slice(0, end).replace(TRAILING_DOTS_AND_SPACES, '');
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}
