/**
 * Tests for names.ts (contract clause C82): the folder name of a project and
 * the one test for a Windows device name.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { CoreError } from './errors';
import { PROJECT_FOLDER_NAME_MAX_CHARS, isWindowsDeviceName, projectFolderName } from './names';

/** The code of the CoreError `run` throws, or a marker when it throws something else or nothing. */
function thrownCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof CoreError ? error.code : `not a CoreError: ${String(error)}`;
  }
  return 'did not throw';
}

/** The characters step 1 replaces: the nine Windows forbids, and every control character. */
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001F\u007F-\u009F]/u;

/** Whether two names are the same folder to a file system that ignores case. */
function sameIgnoringCase(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase() || a.toUpperCase() === b.toUpperCase();
}

describe('PROJECT_FOLDER_NAME_MAX_CHARS', () => {
  it('is 40', () => {
    expect(PROJECT_FOLDER_NAME_MAX_CHARS).toBe(40);
  });
});

describe('isWindowsDeviceName', () => {
  it.each([
    'CON',
    'PRN',
    'AUX',
    'NUL',
    'COM0',
    'COM1',
    'COM9',
    'LPT0',
    'LPT1',
    'LPT9',
    'LPT\u00B9',
    'LPT\u00B2',
    'LPT\u00B3',
    'COM\u00B9',
    'COM\u00B2',
    'COM\u00B3',
    'con',
    'nul',
    'Aux',
    'pRn',
    'com7',
    'lpt\u00B2',
    'NUL .txt',
    'con.backup',
    'aux.tar.gz',
    'NUL.',
    'NUL..',
    'NUL ',
    'NUL   ',
    'NUL. .',
    'NUL .',
    'CON.',
    'COM0.txt',
    'LPT\u00B9.log',
    'prn. anything at all',
  ])('%j is a device name', (name) => {
    expect(isWindowsDeviceName(name)).toBe(true);
  });

  it.each([
    'CONSOLE',
    'COM10',
    'COM',
    'LPT',
    'LPT10',
    'COM\u2074', // superscript four is not one of the three
    'COM\u2070', // nor is superscript zero
    'COM\u0661', // nor an Arabic-Indic digit
    '_AUX',
    ' CON',
    '.CON',
    'my.con',
    'a.NUL',
    'CON-1',
    'CON 1',
    'CON\t',
    'CON\u00A0', // only U+0020 is a "space" here
    'NULL',
    'AUXILIARY',
    'PRN1',
    'CO N',
    'North Wing',
    'Project',
    'Archive',
    '',
    '.',
    '...',
    ' ',
  ])('%j is not a device name', (name) => {
    expect(isWindowsDeviceName(name)).toBe(false);
  });

  it('never throws: a value that is not a string is not a device name', () => {
    for (const value of [undefined, null, 0, 1, true, {}, [], ['CON'], Symbol('CON'), () => 'CON']) {
      expect(isWindowsDeviceName(value as unknown as string)).toBe(false);
    }
  });

  it('only the part before the first dot counts, whatever follows it', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('CON', 'prn', 'Aux', 'NUL', 'COM0', 'com9', 'LPT5', 'lpt\u00B3'),
        fc.constantFrom('', ' ', '   '),
        fc.string(),
        (device, spaces, rest) => {
          expect(isWindowsDeviceName(`${device}${spaces}.${rest}`)).toBe(true);
          expect(isWindowsDeviceName(`${device}${spaces}`)).toBe(true);
        },
      ),
    );
  });

  it('a name with a letter or digit added to a device name is not one', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('CON', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT1'),
        fc.stringMatching(/^[A-Za-z0-9_-]{1,6}$/),
        (device, extra) => {
          expect(isWindowsDeviceName(`${device}${extra}`)).toBe(false);
          expect(isWindowsDeviceName(`${extra}${device}`)).toBe(false);
        },
      ),
    );
  });
});

describe('projectFolderName', () => {
  describe('the table of the contract', () => {
    it.each([
      ['North Wing Bid 2/14', [], 'North Wing Bid 2-14'],
      ['Boiler Room Rev.', [], 'Boiler Room Rev'],
      ['AUX', [], '_AUX'],
      ['con.backup', [], '_con.backup'],
      ['NUL .txt', [], '_NUL .txt'],
      ['COM0', [], '_COM0'],
      ['   ', [], 'Project'],
      ['Archive', [], 'Archive (2)'],
      ['Annex', ['annex'], 'Annex (2)'],
    ] as const)('%j with taken %j gives %j', (name, taken, expected) => {
      expect(projectFolderName(name, taken)).toBe(expected);
    });

    it('a 60-character name is cut to at most 40 with no trailing dot or space', () => {
      expect(projectFolderName('A'.repeat(60), [])).toBe('A'.repeat(40));
      // the cut falls right after a space: the space goes too
      const spaced = `${'B'.repeat(39)} ${'C'.repeat(20)}`;
      expect(spaced).toHaveLength(60);
      expect(projectFolderName(spaced, [])).toBe('B'.repeat(39));
      // the cut falls after dots
      const dotted = `${'D'.repeat(37)}...${'E'.repeat(20)}`;
      expect(dotted).toHaveLength(60);
      expect(projectFolderName(dotted, [])).toBe('D'.repeat(37));
      const mixed = `${'F'.repeat(36)}. . ${'G'.repeat(20)}`;
      expect(mixed).toHaveLength(60);
      expect(projectFolderName(mixed, [])).toBe('F'.repeat(36));
    });

    it('also after a suffix', () => {
      const taken = ['a'.repeat(40)];
      const result = projectFolderName('A'.repeat(60), taken);
      expect(result).toBe(`${'A'.repeat(36)} (2)`);
      expect(result).toHaveLength(40);

      // the shortened name would end in a space or a dot: it is removed before the suffix
      const spaced = `${'B'.repeat(35)} ${'C'.repeat(24)}`;
      expect(spaced).toHaveLength(60);
      const first = projectFolderName(spaced, []);
      expect(first).toBe(`${'B'.repeat(35)} CCCC`);
      expect(projectFolderName(spaced, [first])).toBe(`${'B'.repeat(35)} (2)`);

      const dotted = `${'D'.repeat(34)}..${'E'.repeat(24)}`;
      const firstDotted = projectFolderName(dotted, []);
      expect(firstDotted).toBe(`${'D'.repeat(34)}..EEEE`);
      expect(projectFolderName(dotted, [firstDotted])).toBe(`${'D'.repeat(34)} (2)`);
    });

    it('a longer suffix shortens the name further', () => {
      const base = 'A'.repeat(40);
      const taken = [base];
      for (let n = 2; n <= 9; n++) taken.push(`${'A'.repeat(36)} (${n})`);
      const result = projectFolderName('A'.repeat(60), taken);
      expect(result).toBe(`${'A'.repeat(35)} (10)`);
      expect(result).toHaveLength(40);
    });
  });

  describe('step 1: forbidden characters become a hyphen', () => {
    it.each([
      ['a<b', 'a-b'],
      ['a>b', 'a-b'],
      ['a:b', 'a-b'],
      ['a"b', 'a-b'],
      ['a/b', 'a-b'],
      ['a\\b', 'a-b'],
      ['a|b', 'a-b'],
      ['a?b', 'a-b'],
      ['a*b', 'a-b'],
      ['a\u0000b', 'a-b'],
      ['a\u001Fb', 'a-b'],
      ['a\u007Fb', 'a-b'],
      ['a\u0085b', 'a-b'],
      ['a\u009Fb', 'a-b'],
      ['Bid 2/14', 'Bid 2-14'],
      ['<>:"/\\|?*', '---------'],
      ['C:\\Users\\x', 'C--Users-x'],
      ['..\\..\\evil', '-..-evil'],
      ['../../evil', '-..-evil'],
      ['a//b', 'a--b'],
    ])('%j gives %j', (name, expected) => {
      expect(projectFolderName(name, [])).toBe(expected);
    });

    it('a tab and a line break are control characters: each becomes a hyphen, before white space is looked at', () => {
      expect(projectFolderName('a\tb', [])).toBe('a-b');
      expect(projectFolderName('a\nb', [])).toBe('a-b');
      expect(projectFolderName('a\r\nb', [])).toBe('a--b');
      expect(projectFolderName('\tname\n', [])).toBe('-name-');
    });

    it('an unpaired surrogate becomes a hyphen; a whole pair is one character and stays (C106)', () => {
      expect(projectFolderName('a\uD800b', [])).toBe('a-b'); // a high half with no low half after it
      expect(projectFolderName('a\uDC00b', [])).toBe('a-b'); // a low half with no high half before it
      expect(projectFolderName('a\uD83D', [])).toBe('a-'); // a high half at the very end
      expect(projectFolderName('\uDEB0a', [])).toBe('-a'); // a low half at the very start
      expect(projectFolderName('\uD800', [])).toBe('-');
      expect(projectFolderName('\uDEB0\uD83D', [])).toBe('--'); // the two halves in the wrong order are two halves
      expect(projectFolderName('\uD83D\uD83D\uDEB0', [])).toBe('-\u{1F6B0}'); // only the half without a partner
      expect(projectFolderName('\uD83D\uDEB0\uDEB0', [])).toBe('\u{1F6B0}-');
      expect(projectFolderName('Riser \u{1F6B0} 3', [])).toBe('Riser \u{1F6B0} 3'); // a whole pair is kept
      expect(projectFolderName('\u{1F6B0}\u{1F6B0}', [])).toBe('\u{1F6B0}\u{1F6B0}');
    });

    it('invisible characters that are not control characters are kept (C106)', () => {
      // format characters (category Cf) are legal in a Windows file name and are not white space to `\s`
      expect(projectFolderName('x\u200By', [])).toBe('x\u200By'); // zero width space
      expect(projectFolderName('x\u202Ey', [])).toBe('x\u202Ey'); // right-to-left override
      expect(projectFolderName('x\u00ADy', [])).toBe('x\u00ADy'); // soft hyphen
    });

    it('leaves other characters alone', () => {
      expect(projectFolderName("Job #12 (rev B) - 50% & more, 'final' + x = y; [a] {b} @ ~ ! $ ^ `", [])).toBe(
        "Job #12 (rev B) - 50% & more, 'final' +",
      );
      expect(projectFolderName('Caf\u00E9 \u00DCber \u6771\u4EAC', [])).toBe('Caf\u00E9 \u00DCber \u6771\u4EAC');
      expect(projectFolderName('a-b_c.d', [])).toBe('a-b_c.d');
    });
  });

  describe('step 2: runs of white space become one space', () => {
    it.each([
      ['a  b', 'a b'],
      ['a     b   c', 'a b c'],
      ['a\u00A0b', 'a b'],
      ['a \u00A0 b', 'a b'],
      ['a\u2003b', 'a b'],
      ['a\u2028b', 'a b'],
      ['a\u3000\u3000b', 'a b'],
      ['a\uFEFFb', 'a b'],
    ])('%j gives %j', (name, expected) => {
      expect(projectFolderName(name, [])).toBe(expected);
    });
  });

  describe('step 3: leading and trailing dots and spaces go; nothing left gives Project', () => {
    it.each([
      ['  name  ', 'name'],
      ['..name..', 'name'],
      [' . .name. . ', 'name'],
      ['.hidden', 'hidden'],
      ['name.', 'name'],
      ['a.b', 'a.b'],
      ['a . b', 'a . b'],
      ['\u00A0name\u00A0', 'name'],
    ])('%j gives %j', (name, expected) => {
      expect(projectFolderName(name, [])).toBe(expected);
    });

    it.each(['', ' ', '   ', '.', '..', '...', ' . . ', '\u00A0', '\u3000 \u2003'])('%j gives Project', (name) => {
      expect(projectFolderName(name, [])).toBe('Project');
    });

    it('Project is made unique like any other name', () => {
      expect(projectFolderName('', ['Project'])).toBe('Project (2)');
      expect(projectFolderName('   ', ['PROJECT', 'project (2)'])).toBe('Project (3)');
    });

    it('a name of forbidden characters only is hyphens, not Project', () => {
      expect(projectFolderName('???', [])).toBe('---');
      expect(projectFolderName('/', [])).toBe('-');
    });
  });

  describe('step 4: a device name gets an underscore in front', () => {
    it.each([
      ['CON', '_CON'],
      ['prn', '_prn'],
      ['Aux', '_Aux'],
      ['NUL', '_NUL'],
      ['COM1', '_COM1'],
      ['lpt9', '_lpt9'],
      ['LPT\u00B9', '_LPT\u00B9'],
      ['COM\u00B3.old', '_COM\u00B3.old'],
      ['nul.tar.gz', '_nul.tar.gz'],
      ['  CON  ', '_CON'],
      ['.CON', '_CON'],
      ['CON.', '_CON'],
      ['NUL   .txt', '_NUL .txt'],
      ['CON\u00A0.txt', '_CON .txt'],
    ])('%j gives %j', (name, expected) => {
      expect(projectFolderName(name, [])).toBe(expected);
      expect(isWindowsDeviceName(projectFolderName(name, []))).toBe(false);
    });

    it.each([
      ['CONSOLE', 'CONSOLE'],
      ['COM10', 'COM10'],
      ['_AUX', '_AUX'],
      ['my.con', 'my.con'],
      ['CON:', 'CON-'],
      ['CON\t', 'CON-'],
    ])('%j is not a device name and gives %j', (name, expected) => {
      expect(projectFolderName(name, [])).toBe(expected);
    });

    it('the prefixed name is made unique too', () => {
      expect(projectFolderName('AUX', ['_aux'])).toBe('_AUX (2)');
      expect(projectFolderName('con.backup', ['_CON.BACKUP', '_con.backup (2)'])).toBe('_con.backup (3)');
    });
  });

  describe('step 5: the cut', () => {
    it('a name of exactly 40 characters is kept, one of 41 loses its last', () => {
      expect(projectFolderName('x'.repeat(40), [])).toBe('x'.repeat(40));
      expect(projectFolderName(`${'x'.repeat(40)}y`, [])).toBe('x'.repeat(40));
    });

    it('the underscore of step 4 counts towards the 40', () => {
      const name = `CON.${'x'.repeat(50)}`;
      const result = projectFolderName(name, []);
      expect(result).toBe(`_CON.${'x'.repeat(35)}`);
      expect(result).toHaveLength(40);
    });

    it('never splits a surrogate pair: it cuts one unit earlier', () => {
      const pair = '\u{1F6B0}'; // one character, two UTF-16 code units
      expect(pair).toHaveLength(2);
      const name = `${'x'.repeat(39)}${pair}${'y'.repeat(10)}`;
      const result = projectFolderName(name, []);
      expect(result).toBe('x'.repeat(39));
      // a pair that fits is kept whole
      const fits = `${'x'.repeat(38)}${pair}${'y'.repeat(10)}`;
      expect(projectFolderName(fits, [])).toBe(`${'x'.repeat(38)}${pair}`);
      expect(projectFolderName(fits, [])).toHaveLength(40);
      // and before a suffix
      const short = `${'x'.repeat(35)}${pair}${'y'.repeat(3)}`;
      expect(short).toHaveLength(40);
      expect(projectFolderName(short, [short])).toBe(`${'x'.repeat(35)} (2)`);
    });
  });

  describe('step 6: unique, ignoring case, against taken and Archive', () => {
    it('counts up to the first free number', () => {
      expect(projectFolderName('Annex', [])).toBe('Annex');
      expect(projectFolderName('Annex', ['Annex'])).toBe('Annex (2)');
      expect(projectFolderName('Annex', ['ANNEX', 'Annex (2)'])).toBe('Annex (3)');
      expect(projectFolderName('Annex', ['annex', 'ANNEX (2)', 'annex (3)', 'Annex (5)'])).toBe('Annex (4)');
      // a free name is used even when numbered ones exist
      expect(projectFolderName('Annex', ['Annex (2)', 'Annex (3)'])).toBe('Annex');
      // the order of taken does not matter, nor do repeats
      expect(projectFolderName('Annex', ['Annex (2)', 'Annex', 'Annex', 'Annex (2)'])).toBe('Annex (3)');
    });

    it('goes past 9 and 99', () => {
      const taken = ['Annex'];
      for (let n = 2; n <= 120; n++) taken.push(`annex (${n})`);
      expect(projectFolderName('Annex', taken)).toBe('Annex (121)');
    });

    it('Archive is reserved in any case, also when taken is empty', () => {
      expect(projectFolderName('Archive', [])).toBe('Archive (2)');
      expect(projectFolderName('archive', [])).toBe('archive (2)');
      expect(projectFolderName('ARCHIVE', [])).toBe('ARCHIVE (2)');
      expect(projectFolderName(' Archive. ', [])).toBe('Archive (2)');
      expect(projectFolderName('Archive', ['Archive (2)'])).toBe('Archive (3)');
      expect(projectFolderName('Archives', [])).toBe('Archives');
      expect(projectFolderName('Archive 2026', [])).toBe('Archive 2026');
    });

    it('compares the name it made, not the name it was given', () => {
      expect(projectFolderName('Bid 2/14', ['Bid 2-14'])).toBe('Bid 2-14 (2)');
      expect(projectFolderName('Bid 2/14', ['Bid 2/14'])).toBe('Bid 2-14');
      expect(projectFolderName('Rev.', ['rev'])).toBe('Rev (2)');
    });

    it('ignores case beyond ASCII, erring towards a collision', () => {
      expect(projectFolderName('Caf\u00E9', ['CAF\u00C9'])).toBe('Caf\u00E9 (2)');
      // lower-case forms differ, upper-case forms are equal
      expect(projectFolderName('stra\u00DFe', ['STRASSE'])).toBe('stra\u00DFe (2)');
      // upper-case forms differ, lower-case forms are equal
      expect(projectFolderName('\u212Aelvin', ['kelvin'])).toBe('\u212Aelvin (2)');
    });

    it('does not change taken', () => {
      const taken = Object.freeze(['Annex', 'annex (2)']);
      expect(projectFolderName('Annex', taken)).toBe('Annex (3)');
      expect(taken).toEqual(['Annex', 'annex (2)']);
    });

    it('is pure: the same arguments give the same name', () => {
      const taken = ['Annex'];
      expect(projectFolderName('Annex', taken)).toBe(projectFolderName('Annex', taken));
    });

    it('asking again with the result added to taken gives the next name', () => {
      const taken: string[] = [];
      const seen: string[] = [];
      for (let i = 0; i < 12; i++) {
        const next = projectFolderName('Boiler Room', taken);
        seen.push(next);
        taken.push(next.toUpperCase());
      }
      expect(seen.slice(0, 3)).toEqual(['Boiler Room', 'Boiler Room (2)', 'Boiler Room (3)']);
      expect(seen[11]).toBe('Boiler Room (12)');
      expect(new Set(seen.map((name) => name.toLowerCase())).size).toBe(12);
    });
  });

  describe('bad arguments', () => {
    it.each([undefined, null, 0, 42, true, {}, [], ['a'], Symbol('a')])(
      'throws INVALID_ARGUMENT for the name %j',
      (name) => {
        expect(thrownCode(() => projectFolderName(name as unknown as string, []))).toBe('INVALID_ARGUMENT');
      },
    );

    it.each([undefined, null, 'Annex', 0, {}, new Set(['a']), { length: 0 }, [1], ['a', null], ['a', undefined], [['a']]])(
      'throws INVALID_ARGUMENT for taken %j',
      (taken) => {
        expect(thrownCode(() => projectFolderName('Annex', taken as unknown as string[]))).toBe('INVALID_ARGUMENT');
      },
    );
  });

  describe('bad arguments: a taken list with a hole in it (C104)', () => {
    // `every` skips a hole, so a check built on it lets the list through and the function then fails with a
    // TypeError on the missing entry. A hole is an entry whose value is undefined: not a string.
    it('throws INVALID_ARGUMENT, never a TypeError', () => {
      const holed = ['a', 'b', 'c'];
      delete holed[1];
      expect(holed).toHaveLength(3);
      expect(thrownCode(() => projectFolderName('Annex', holed))).toBe('INVALID_ARGUMENT');
      const padded = ['a'];
      padded.length = 2;
      expect(thrownCode(() => projectFolderName('Annex', padded))).toBe('INVALID_ARGUMENT');
      expect(thrownCode(() => projectFolderName('Annex', new Array<string>(3)))).toBe('INVALID_ARGUMENT');
    });
  });

  describe('properties', () => {
    /** Names with a good share of forbidden characters, dots, spaces and device names. */
    const nasty = fc.array(
      fc.oneof(
        fc.constantFrom(
          '<', '>', ':', '"', '/', '\\', '|', '?', '*', '.', '..', ' ', '  ', '\t', '\n', '\r', '\u0000', '\u007F',
          '\u0085', '\u00A0', '\u2028', '\u3000', '_', '-', '(', ')', '(2)', ' (2)', 'CON', 'con', 'PRN', 'AUX', 'NUL',
          'COM', 'LPT', '0', '1', '9', '\u00B9', '\u00B2', '\u00B3', 'Archive', 'archive', 'Project', '\u{1F6B0}',
          '\uD83D', '\uDEB0', '\u00DF', '\u0130', '\u212A', 'A', 'a', 'B',
        ),
        fc.string({ unit: 'binary', maxLength: 3 }),
        fc.string({ unit: 'grapheme', maxLength: 8 }),
      ),
      { maxLength: 30 },
    ).map((parts) => parts.join(''));
    const anyName = fc.oneof(nasty, fc.string({ unit: 'binary', maxLength: 80 }), fc.string({ maxLength: 80 }));

    /** Taken names: free text, and names made by the function itself in other cases (the likely collisions). */
    const takenFor = (name: string) =>
      fc.array(
        fc.oneof(
          anyName,
          fc.constantFrom(name, name.toUpperCase(), name.toLowerCase()),
          fc.constant(null).map(() => projectFolderName(name, [])),
          fc.constant(null).map(() => projectFolderName(name, []).toUpperCase()),
          fc.constant(null).map(() => projectFolderName(name, []).toLowerCase()),
          fc.integer({ min: 2, max: 12 }).map((n) => {
            const first = projectFolderName(name, []);
            const suffix = ` (${n})`;
            return `${first.slice(0, PROJECT_FOLDER_NAME_MAX_CHARS - suffix.length).replace(/[. ]+$/, '')}${suffix}`;
          }),
        ),
        { maxLength: 14 },
      );
    const nameAndTaken = anyName.chain((name) => fc.tuple(fc.constant(name), takenFor(name)));

    it('the result never holds a forbidden character', () => {
      fc.assert(
        fc.property(nameAndTaken, ([name, taken]) => {
          expect(FORBIDDEN.test(projectFolderName(name, taken))).toBe(false);
        }),
        { numRuns: 1000 },
      );
    });

    it('never ends in a dot or a space, never starts with one, and is never empty', () => {
      fc.assert(
        fc.property(nameAndTaken, ([name, taken]) => {
          const result = projectFolderName(name, taken);
          expect(result.length).toBeGreaterThan(0);
          expect(/[. ]$/.test(result)).toBe(false);
          expect(/^[. ]/.test(result)).toBe(false);
        }),
        { numRuns: 1000 },
      );
    });

    it('is never longer than 40', () => {
      fc.assert(
        fc.property(nameAndTaken, ([name, taken]) => {
          expect(projectFolderName(name, taken).length).toBeLessThanOrEqual(40);
        }),
        { numRuns: 1000 },
      );
    });

    it('is never equal, ignoring case, to a taken name, nor to Archive', () => {
      fc.assert(
        fc.property(nameAndTaken, ([name, taken]) => {
          const result = projectFolderName(name, taken);
          for (const entry of [...taken, 'Archive']) {
            expect(sameIgnoringCase(result, entry)).toBe(false);
          }
        }),
        { numRuns: 1000 },
      );
    });

    it('isWindowsDeviceName(result) is always false', () => {
      fc.assert(
        fc.property(nameAndTaken, ([name, taken]) => {
          expect(isWindowsDeviceName(projectFolderName(name, taken))).toBe(false);
        }),
        { numRuns: 1000 },
      );
      // device names with everything around them that the steps remove or keep
      fc.assert(
        fc.property(
          fc.constantFrom('CON', 'prn', 'Aux', 'NUL', 'COM0', 'com9', 'LPT5', 'lpt\u00B3'),
          fc.constantFrom('', ' ', '  ', '.', ' .', '. ', '\u00A0', '\u3000'),
          fc.constantFrom('', ' ', '  ', '.', ' .', '..', '.txt', ' .txt', '.a.b', ` ${'x'.repeat(50)}`, `.${'x'.repeat(50)}`),
          fc.boolean(),
          (device, before, after, takeIt) => {
            const name = `${before}${device}${after}`;
            const taken = takeIt ? [projectFolderName(name, [])] : [];
            const result = projectFolderName(name, taken);
            expect(isWindowsDeviceName(result)).toBe(false);
            // 'CON xxx' is an ordinary name: only a name that is a device name by the test gets the underscore
            const tidy = name.replace(/\s+/gu, ' ').replace(/^[. ]+/, '').replace(/[. ]+$/, '');
            expect(result.startsWith('_')).toBe(isWindowsDeviceName(tidy));
          },
        ),
      );
    });

    it('never splits a surrogate pair that the name had whole', () => {
      const wellFormed = fc.string({ unit: 'grapheme', maxLength: 70 });
      fc.assert(
        fc.property(
          wellFormed.chain((name) => fc.tuple(fc.constant(name), takenFor(name))),
          ([name, taken]) => {
            // a well-formed name gives a well-formed result: no surrogate without its partner
            const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
            expect(loneSurrogate.test(name)).toBe(false);
            expect(loneSurrogate.test(projectFolderName(name, taken))).toBe(false);
          },
        ),
        { numRuns: 500 },
      );
    });

    it('the result is always well-formed UTF-16, whatever halves the name and the taken list hold (C106)', () => {
      const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
      fc.assert(
        fc.property(nameAndTaken, ([name, taken]) => {
          const result = projectFolderName(name, taken);
          expect(loneSurrogate.test(result)).toBe(false);
          // so the name is the same after a trip through UTF-8
          expect(new TextDecoder().decode(new TextEncoder().encode(result))).toBe(result);
        }),
        { numRuns: 1000 },
      );
    });

    it('a name that needs no change and is free comes back as it is', () => {
      fc.assert(
        fc.property(fc.stringMatching(/^[A-Za-z0-9_-][A-Za-z0-9_ -]{0,38}$/), (name) => {
          fc.pre(!/ {2}/.test(name) && !name.endsWith(' ') && !name.startsWith(' '));
          fc.pre(!isWindowsDeviceName(name) && name.toLowerCase() !== 'archive');
          expect(projectFolderName(name, [])).toBe(name);
          expect(projectFolderName(name, ['something else'])).toBe(name);
        }),
      );
    });

    it('is idempotent on a free name: the folder name of a folder name is itself', () => {
      fc.assert(
        fc.property(anyName, (name) => {
          const once = projectFolderName(name, []);
          expect(projectFolderName(once, [])).toBe(once);
        }),
        { numRuns: 500 },
      );
    });
  });
});
