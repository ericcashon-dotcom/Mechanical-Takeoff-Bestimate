// Black-box tests of src/core/names.ts, written from the contract only
// (docs/core-notes.md "names.ts", clarification C82 and, from the second
// reconciliation, C104 and C106, and the TSDoc of isWindowsDeviceName and
// projectFolderName).
//
// Every expected name below is worked out by hand from the six documented
// steps; none is obtained by calling the function under test.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PROJECT_FOLDER_NAME_MAX_CHARS, isWindowsDeviceName, projectFolderName } from '../../../src/core/index';
import { deepFreeze, expectCoreError } from './helpers';

const RUNS = { seed: 20261218, numRuns: 1000 };

const SUP1 = '\u00B9'; // ¹
const SUP2 = '\u00B2'; // ²
const SUP3 = '\u00B3'; // ³
const SUP4 = '\u2074'; // ⁴ : not one of the three that count as digits
const NBSP = '\u00A0';
const GRIN = '\u{1F600}'; // one character on screen, two UTF-16 code units

/** The characters step 1 replaces, and every control character (Unicode category Cc). */
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001F\u007F-\u009F]/;
/** A surrogate that is not half of a pair. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** "Ignoring case" as the contract defines it: the lower-case forms are equal, or the upper-case forms are. */
const sameIgnoringCase = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase() || a.toUpperCase() === b.toUpperCase();

/** Everything the contract promises about a result, whatever the input. */
function expectValidFolderName(result: string, taken: readonly string[], context: string): void {
  expect(typeof result, context).toBe('string');
  expect(result.length, context).toBeGreaterThan(0);
  expect(result.length, context).toBeLessThanOrEqual(40);
  expect(FORBIDDEN.test(result), `${context}: ${JSON.stringify(result)} holds a forbidden character`).toBe(false);
  // C106: no half of a surrogate pair without its other half, whatever the input held
  expect(LONE_SURROGATE.test(result), `${context}: ${JSON.stringify(result)} holds an unpaired surrogate`).toBe(false);
  expect(/^[. ]|[. ]$/.test(result), `${context}: ${JSON.stringify(result)} starts or ends with a dot or a space`).toBe(false);
  expect(isWindowsDeviceName(result), `${context}: ${JSON.stringify(result)} is a device name`).toBe(false);
  expect(sameIgnoringCase(result, 'Archive'), `${context}: ${JSON.stringify(result)} is the reserved name`).toBe(false);
  for (const name of taken) {
    expect(sameIgnoringCase(result, name), `${context}: ${JSON.stringify(result)} equals the taken ${JSON.stringify(name)}`).toBe(false);
  }
}

// ---------------------------------------------------------------------------
// isWindowsDeviceName
// ---------------------------------------------------------------------------

describe('isWindowsDeviceName', () => {
  it('matches the documented examples', () => {
    for (const name of ['CON', 'nul', 'NUL .txt', 'con.backup', 'COM0', `LPT${SUP1}`, 'aux.tar.gz']) {
      expect(isWindowsDeviceName(name), name).toBe(true);
    }
    for (const name of ['CONSOLE', 'COM10', '_AUX', ' CON', 'my.con', '']) {
      expect(isWindowsDeviceName(name), name).toBe(false);
    }
  });

  it('knows every device name: CON, PRN, AUX, NUL, COM0 to COM9, LPT0 to LPT9 and the superscript digits', () => {
    const names = ['CON', 'PRN', 'AUX', 'NUL'];
    for (const port of ['COM', 'LPT']) {
      for (const digit of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', SUP1, SUP2, SUP3]) names.push(port + digit);
    }
    expect(names).toHaveLength(30);
    for (const name of names) {
      expect(isWindowsDeviceName(name), name).toBe(true);
      expect(isWindowsDeviceName(name.toLowerCase()), name.toLowerCase()).toBe(true);
      // mixed case
      const mixed = name.charAt(0).toLowerCase() + name.slice(1);
      expect(isWindowsDeviceName(mixed), mixed).toBe(true);
      // with an extension, with several, with trailing dots and spaces
      for (const tail of ['.txt', '.tar.gz', '.', '..', ' ', '   ', ' .', '. ', ' . . ', ' .txt', '  .backup', '.a b c', '. .txt']) {
        expect(isWindowsDeviceName(name + tail), JSON.stringify(name + tail)).toBe(true);
      }
    }
  });

  it('looks only at the part before the first dot', () => {
    expect(isWindowsDeviceName('aux.tar.gz')).toBe(true);
    expect(isWindowsDeviceName('nul.con.prn')).toBe(true);
    expect(isWindowsDeviceName('my.con')).toBe(false);
    expect(isWindowsDeviceName('a.nul')).toBe(false);
    expect(isWindowsDeviceName('.con')).toBe(false); // nothing before the first dot
    expect(isWindowsDeviceName('..con')).toBe(false);
    expect(isWindowsDeviceName('.')).toBe(false);
    expect(isWindowsDeviceName('...')).toBe(false);
    expect(isWindowsDeviceName('x.CON.')).toBe(false);
  });

  it('is not fooled by names that only look like a device name', () => {
    const notDevices = [
      'CONSOLE',
      'CON1',
      'CONN',
      'CO',
      'C',
      'COM',
      'LPT',
      'COM10',
      'COM00',
      'LPT10',
      'COMA',
      'COM-1',
      'COM 1',
      'LPT 1',
      `COM${SUP4}`, // superscript four is not one of the three
      `LPT${SUP1}${SUP2}`,
      'COM1x',
      'NULL',
      'NUL1',
      'AUX1',
      'PRN0',
      'PRINTER',
      '_AUX',
      '_CON',
      '-CON',
      ' CON', // a leading space is part of the name
      '  NUL.txt',
      'CON-',
      'CON_',
      'CON(2)',
      'CON (2)',
      'C ON',
      'C.ON',
      'CON\t', // a tab is not a space (U+0020)
      'CON\n',
      `CON${NBSP}`,
      'CON\u3000',
      'CON\u0000',
      '\uFF23\uFF2F\uFF2E', // full-width CON
      'C\u041EN', // Cyrillic O
      'Archive',
      'Project',
      'Boiler Room',
    ];
    for (const name of notDevices) {
      expect(isWindowsDeviceName(name), JSON.stringify(name)).toBe(false);
    }
  });

  it('never throws, and a value that is not a string is not a device name', () => {
    const hostile = {
      toString(): string {
        throw new Error('must not be called');
      },
      valueOf(): string {
        throw new Error('must not be called');
      },
    };
    const values: readonly unknown[] = [undefined, null, 0, 1, NaN, true, false, {}, [], ['CON'], hostile, Symbol('CON'), () => 'CON', 10n];
    for (const value of values) {
      expect(isWindowsDeviceName(value as never)).toBe(false);
    }
  });

  it('gives a boolean for any string, and agrees with the documented test (property)', () => {
    const DEVICES = new Set(['CON', 'PRN', 'AUX', 'NUL']);
    for (const port of ['COM', 'LPT']) {
      for (const digit of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', SUP1, SUP2, SUP3]) DEVICES.add(port + digit);
    }
    // The documented test, written out a second time. Upper-casing leaves the superscript digits alone.
    const reference = (name: string): boolean => {
      const dot = name.indexOf('.');
      let stem = dot === -1 ? name : name.slice(0, dot);
      while (stem.endsWith(' ') || stem.endsWith('.')) stem = stem.slice(0, -1);
      return DEVICES.has(stem.toUpperCase());
    };
    const piece = fc.constantFrom('CON', 'con', 'PRN', 'aux', 'NUL', 'COM', 'LPT', 'com', 'lpt', '0', '1', '9', '10', SUP1, SUP2, SUP3, SUP4, '.', ' ', '_', 'x', '\t', NBSP, '.txt', 'A', GRIN);
    const built = fc.array(piece, { maxLength: 6 }).map((parts) => parts.join(''));
    let devices = 0;
    fc.assert(
      fc.property(fc.oneof(built, fc.string({ unit: 'binary', maxLength: 12 })), (name) => {
        const result = isWindowsDeviceName(name);
        expect(typeof result).toBe('boolean');
        expect(result, JSON.stringify(name)).toBe(reference(name));
        if (result) devices += 1;
      }),
      { seed: 20261218, numRuns: 3000 },
    );
    expect(devices).toBeGreaterThan(40); // the generator does reach device names
  });
});

// ---------------------------------------------------------------------------
// projectFolderName
// ---------------------------------------------------------------------------

describe('projectFolderName', () => {
  it('exports the cap: 40 characters', () => {
    expect(PROJECT_FOLDER_NAME_MAX_CHARS).toBe(40);
  });

  it('matches the contract table', () => {
    expect(projectFolderName('North Wing Bid 2/14', [])).toBe('North Wing Bid 2-14');
    expect(projectFolderName('Boiler Room Rev.', [])).toBe('Boiler Room Rev');
    expect(projectFolderName('AUX', [])).toBe('_AUX');
    expect(projectFolderName('con.backup', [])).toBe('_con.backup');
    expect(projectFolderName('NUL .txt', [])).toBe('_NUL .txt');
    expect(projectFolderName('COM0', [])).toBe('_COM0');
    expect(projectFolderName('   ', [])).toBe('Project');
    expect(projectFolderName('Archive', [])).toBe('Archive (2)');
    expect(projectFolderName('Annex', ['annex'])).toBe('Annex (2)');
    expect(projectFolderName('Annex', ['ANNEX', 'Annex (2)'])).toBe('Annex (3)');
    expect(projectFolderName('A'.repeat(60), [])).toBe('A'.repeat(40));
    expect(projectFolderName('A'.repeat(60), ['a'.repeat(40)])).toBe(`${'A'.repeat(36)} (2)`);
  });

  it('leaves an ordinary name alone', () => {
    for (const name of [
      'Boiler Room',
      'M-101',
      'Job 24-117 Mechanical',
      'a',
      'Z',
      '7',
      'Level 2 (east)',
      'R&D #4 + annex, phase 1',
      "Owner's copy",
      'Caf\u00E9 M\u00FCnchen',
      '\u6771\u4EAC\u30D7\u30E9\u30F3\u30C8',
      `${GRIN} Plant`,
      'rev.2 final',
      'a.b.c',
      '_',
      '-',
      'x'.repeat(40), // exactly at the cap
    ]) {
      expect(projectFolderName(name, []), name).toBe(name);
    }
  });

  describe('step 1: forbidden and control characters become a hyphen', () => {
    it('replaces each of < > : " / \\ | ? *', () => {
      expect(projectFolderName('a<b>c:d"e/f\\g|h?i*j', [])).toBe('a-b-c-d-e-f-g-h-i-j');
      expect(projectFolderName('Bid 2/14', [])).toBe('Bid 2-14');
      expect(projectFolderName('C:\\Jobs\\North', [])).toBe('C--Jobs-North');
      expect(projectFolderName('..\\..\\Windows', [])).toBe('-..-Windows'); // leading dots go in step 3, the rest stays one segment
      expect(projectFolderName('../../etc/passwd', [])).toBe('-..-etc-passwd');
      expect(projectFolderName('what?', [])).toBe('what-');
      expect(projectFolderName('***', [])).toBe('---');
      expect(projectFolderName('/', [])).toBe('-');
      expect(projectFolderName('a//b', [])).toBe('a--b'); // each one, not each run
    });

    it('replaces every control character, also tab and line breaks, before white space is looked at', () => {
      expect(projectFolderName('a\tb', [])).toBe('a-b');
      expect(projectFolderName('a\nb', [])).toBe('a-b');
      expect(projectFolderName('a\r\nb', [])).toBe('a--b');
      expect(projectFolderName('a\u0000b', [])).toBe('a-b');
      expect(projectFolderName('a\u001Fb', [])).toBe('a-b');
      expect(projectFolderName('a\u007Fb', [])).toBe('a-b');
      expect(projectFolderName('a\u0080b', [])).toBe('a-b');
      expect(projectFolderName('a\u0085b', [])).toBe('a-b');
      expect(projectFolderName('a\u009Fb', [])).toBe('a-b');
      expect(projectFolderName('\t', [])).toBe('-');
      expect(projectFolderName(' \t ', [])).toBe('-'); // the tab is a hyphen by the time the spaces are trimmed
      expect(projectFolderName('line one\nline two', [])).toBe('line one-line two');
      // every one of the 65 control characters
      for (let code = 0; code <= 0x9f; code += 1) {
        if (code >= 0x20 && code <= 0x7e) continue;
        expect(projectFolderName(`a${String.fromCharCode(code)}b`, []), `U+${code.toString(16)}`).toBe('a-b');
      }
      // the neighbours of the two ranges are not control characters
      expect(projectFolderName('a\u007Eb', [])).toBe('a~b');
      expect(projectFolderName('a\u00A1b', [])).toBe('a\u00A1b');
    });

    it('replaces an unpaired surrogate, and keeps a whole pair (C106)', () => {
      // GRIN is U+1F600: the pair D83D DE00. Either half alone is not a character.
      expect(projectFolderName('a\uD83Db', [])).toBe('a-b');
      expect(projectFolderName('a\uDE00b', [])).toBe('a-b');
      expect(projectFolderName('a\uD800b', [])).toBe('a-b'); // the first high half
      expect(projectFolderName('a\uDBFFb', [])).toBe('a-b'); // the last high half
      expect(projectFolderName('a\uDC00b', [])).toBe('a-b'); // the first low half
      expect(projectFolderName('a\uDFFFb', [])).toBe('a-b'); // the last low half
      expect(projectFolderName('Bid \uD83D', [])).toBe('Bid -'); // at the end
      expect(projectFolderName('\uDE00 Bid', [])).toBe('- Bid'); // at the start
      expect(projectFolderName('\uDE00\uD83D', [])).toBe('--'); // low then high is two halves, not a pair
      expect(projectFolderName(`\uD83D${GRIN}`, [])).toBe(`-${GRIN}`); // only the half without a partner
      expect(projectFolderName(`${GRIN}\uDE00`, [])).toBe(`${GRIN}-`);
      expect(projectFolderName(`Riser ${GRIN} 3`, [])).toBe(`Riser ${GRIN} 3`);
      expect(projectFolderName(GRIN.repeat(3), [])).toBe(GRIN.repeat(3));
      // the neighbours of the surrogate range are ordinary characters
      expect(projectFolderName('a\uD7FFb', [])).toBe('a\uD7FFb');
      expect(projectFolderName('a\uE000b', [])).toBe('a\uE000b');
      // a name of halves only is hyphens, not Project
      expect(projectFolderName('\uD800\uD800', [])).toBe('--');
      // the result of a replaced name collides like any other
      expect(projectFolderName('a\uD800b', ['A-B'])).toBe('a-b (2)');
    });

    it('keeps invisible characters that are neither control characters nor white space (C106)', () => {
      expect(projectFolderName('x\u200By', [])).toBe('x\u200By'); // zero width space, category Cf
      expect(projectFolderName('x\u202Ey', [])).toBe('x\u202Ey'); // right-to-left override, category Cf
      expect(projectFolderName('x\u00ADy', [])).toBe('x\u00ADy'); // soft hyphen, category Cf
    });
  });

  describe('step 2: runs of white space become one space', () => {
    it('collapses spaces and the other white space that is not a control character', () => {
      expect(projectFolderName('a  b', [])).toBe('a b');
      expect(projectFolderName('a          b   c', [])).toBe('a b c');
      expect(projectFolderName(`a${NBSP}b`, [])).toBe('a b');
      expect(projectFolderName(`a ${NBSP} \u2003 b`, [])).toBe('a b');
      expect(projectFolderName('a\u2028b', [])).toBe('a b'); // line separator: white space, not category Cc
      expect(projectFolderName('a\u2029b', [])).toBe('a b');
      expect(projectFolderName('a\u3000b', [])).toBe('a b'); // ideographic space
      expect(projectFolderName('a\uFEFFb', [])).toBe('a b');
      expect(projectFolderName('a\u200Bb', [])).toBe('a\u200Bb'); // a zero-width space is not white space
    });
  });

  describe('step 3: leading and trailing dots and spaces go, and nothing left is "Project"', () => {
    it('trims dots and spaces at both ends, in any mixture', () => {
      expect(projectFolderName('  name  ', [])).toBe('name');
      expect(projectFolderName('..name..', [])).toBe('name');
      expect(projectFolderName(' . name . ', [])).toBe('name');
      expect(projectFolderName('. . .name. . .', [])).toBe('name');
      expect(projectFolderName('.gitignore', [])).toBe('gitignore');
      expect(projectFolderName('name.', [])).toBe('name');
      expect(projectFolderName('name...', [])).toBe('name');
      expect(projectFolderName(`${NBSP}name${NBSP}`, [])).toBe('name');
      expect(projectFolderName('a . b', [])).toBe('a . b'); // inside the name they stay
      expect(projectFolderName('name/', [])).toBe('name-'); // a hyphen is neither
    });

    it('turns a name with nothing left into Project', () => {
      for (const name of ['', ' ', '   ', '.', '..', '...', ' . ', '. . .', ` ${NBSP} `, '\u2003', '\uFEFF', '. \u3000 .']) {
        expect(projectFolderName(name, []), JSON.stringify(name)).toBe('Project');
      }
      expect(projectFolderName('', ['project'])).toBe('Project (2)');
      expect(projectFolderName('...', ['PROJECT', 'Project (2)'])).toBe('Project (3)');
    });
  });

  describe('step 4: a device name gets an underscore in front', () => {
    it('for every device name, in any case, with or without an extension', () => {
      expect(projectFolderName('CON', [])).toBe('_CON');
      expect(projectFolderName('con', [])).toBe('_con');
      expect(projectFolderName('Prn', [])).toBe('_Prn');
      expect(projectFolderName('nul', [])).toBe('_nul');
      expect(projectFolderName('COM1', [])).toBe('_COM1');
      expect(projectFolderName('lpt9', [])).toBe('_lpt9');
      expect(projectFolderName(`LPT${SUP1}`, [])).toBe(`_LPT${SUP1}`);
      expect(projectFolderName(`com${SUP3}`, [])).toBe(`_com${SUP3}`);
      expect(projectFolderName('aux.tar.gz', [])).toBe('_aux.tar.gz');
      expect(projectFolderName('COM1.txt', [])).toBe('_COM1.txt');
    });

    it('after the earlier steps have tidied the name', () => {
      expect(projectFolderName(' NUL ', [])).toBe('_NUL');
      expect(projectFolderName('Con.', [])).toBe('_Con');
      expect(projectFolderName('..AUX..', [])).toBe('_AUX');
      expect(projectFolderName('NUL   .txt', [])).toBe('_NUL .txt'); // the run of spaces collapses, still a device name
      expect(projectFolderName(`NUL${NBSP}.txt`, [])).toBe('_NUL .txt'); // the no-break space becomes a space in step 2
    });

    it('and only for a device name', () => {
      expect(projectFolderName('CONSOLE', [])).toBe('CONSOLE');
      expect(projectFolderName('COM10', [])).toBe('COM10');
      expect(projectFolderName('my.con', [])).toBe('my.con');
      expect(projectFolderName('_AUX', [])).toBe('_AUX');
      expect(projectFolderName('CON:', [])).toBe('CON-'); // the colon became a hyphen first
      expect(projectFolderName('CON/x', [])).toBe('CON-x');
      expect(projectFolderName('NUL\t.txt', [])).toBe('NUL-.txt'); // the tab became a hyphen first
      expect(projectFolderName(`COM${SUP4}`, [])).toBe(`COM${SUP4}`);
    });
  });

  describe('step 5: the cap', () => {
    it('keeps 40 characters and cuts the 41st', () => {
      expect(projectFolderName('x'.repeat(39), [])).toBe('x'.repeat(39));
      expect(projectFolderName('x'.repeat(40), [])).toBe('x'.repeat(40));
      expect(projectFolderName('x'.repeat(41), [])).toBe('x'.repeat(40));
      expect(projectFolderName(`${'x'.repeat(40)}yz`, [])).toBe('x'.repeat(40));
      expect(projectFolderName('North Wing Mechanical Piping Takeoff Revision 3 Final', [])).toBe('North Wing Mechanical Piping Takeoff Rev');
    });

    it('removes dots and spaces the cut leaves at the end', () => {
      expect(projectFolderName(`${'A'.repeat(39)} ${'B'.repeat(10)}`, [])).toBe('A'.repeat(39));
      expect(projectFolderName(`${'A'.repeat(39)}.${'B'.repeat(10)}`, [])).toBe('A'.repeat(39));
      expect(projectFolderName(`${'A'.repeat(38)}. ${'B'.repeat(10)}`, [])).toBe('A'.repeat(38));
      expect(projectFolderName(`${'A'.repeat(36)} . .${'B'.repeat(10)}`, [])).toBe('A'.repeat(36));
      // a 60-character name (the contract's own test): at most 40, no trailing dot or space
      const sixty = `${'Mechanical Room Piping '.repeat(2)}Level 12 East.`; // 23 + 23 + 14
      expect(sixty).toHaveLength(60);
      expect(projectFolderName(sixty, [])).toBe('Mechanical Room Piping Mechanical Room P');
      const cutAtSpace = `${'B'.repeat(20)} ${'C'.repeat(18)} ${'D'.repeat(20)}`; // the 40th character is a space
      expect(cutAtSpace).toHaveLength(60);
      expect(projectFolderName(cutAtSpace, [])).toBe(`${'B'.repeat(20)} ${'C'.repeat(18)}`);
    });

    it('counts the underscore of step 4 and the characters step 3 removed correctly', () => {
      // the trim comes before the cut: the leading dots do not use up the cap
      expect(projectFolderName(`....${'x'.repeat(45)}`, [])).toBe('x'.repeat(40));
      // the underscore is put in front before the cut: 1 + 39 characters remain
      expect(projectFolderName(`con.${'x'.repeat(50)}`, [])).toBe(`_con.${'x'.repeat(35)}`);
    });

    it('never splits a surrogate pair: it cuts one unit earlier', () => {
      // 39 units, then a pair: the pair would straddle the cut
      expect(projectFolderName(`${'A'.repeat(39)}${GRIN}BBB`, [])).toBe('A'.repeat(39));
      // 38 units, then a pair: it just fits
      expect(projectFolderName(`${'A'.repeat(38)}${GRIN}BBB`, [])).toBe(`${'A'.repeat(38)}${GRIN}`);
      // forty pairs: twenty fit
      expect(projectFolderName(GRIN.repeat(40), [])).toBe(GRIN.repeat(20));
      // an odd offset: 1 + 19 pairs is 39 units, the twentieth pair does not fit
      expect(projectFolderName(`x${GRIN.repeat(40)}`, [])).toBe(`x${GRIN.repeat(19)}`);
    });

    it('copes with a very long name', () => {
      expect(projectFolderName('x'.repeat(1_000_000), [])).toBe('x'.repeat(40));
      expect(projectFolderName(' '.repeat(100_000), [])).toBe('Project');
      expect(projectFolderName(`${'. '.repeat(50_000)}end`, [])).toBe('end');
      expect(projectFolderName('/'.repeat(100_000), [])).toBe('-'.repeat(40));
    });
  });

  describe('step 6: unique against the taken names and Archive, ignoring case', () => {
    it('adds (2), then (3), and so on until the name is free', () => {
      expect(projectFolderName('Annex', [])).toBe('Annex');
      expect(projectFolderName('Annex', ['Annex'])).toBe('Annex (2)');
      expect(projectFolderName('Annex', ['annex', 'ANNEX (2)'])).toBe('Annex (3)');
      expect(projectFolderName('Annex', ['Annex', 'Annex (3)'])).toBe('Annex (2)'); // the first free number, not one after the highest
      expect(projectFolderName('Annex', ['Annex (2)'])).toBe('Annex'); // the plain name is free
      const many = ['Annex'];
      for (let n = 2; n <= 10; n += 1) many.push(`annex (${n})`);
      expect(projectFolderName('Annex', many)).toBe('Annex (11)');
      const lots = ['Job'];
      for (let n = 2; n <= 1500; n += 1) lots.push(`Job (${n})`);
      expect(projectFolderName('Job', lots)).toBe('Job (1501)');
    });

    it('ignores entries that are not the same name, and the order and case of the list', () => {
      expect(projectFolderName('Annex', ['Annex 2', 'Anne', 'Annexe', ' Annex', 'Annex.', 'xAnnex', ''])).toBe('Annex');
      expect(projectFolderName('Annex', ['Annex (2)', 'zzz', 'aNNEX'])).toBe('Annex (3)');
      expect(projectFolderName('Annex', ['Annex', 'Annex', 'annex', 'ANNEX'])).toBe('Annex (2)');
    });

    it('compares the tidied name, not the typed one', () => {
      expect(projectFolderName('  Annex. ', ['annex'])).toBe('Annex (2)');
      expect(projectFolderName('Bid 2/14', ['bid 2-14'])).toBe('Bid 2-14 (2)');
      expect(projectFolderName('AUX', ['_aux'])).toBe('_AUX (2)');
      expect(projectFolderName('aux', ['AUX'])).toBe('_aux'); // the taken AUX is not the name this project gets
    });

    it('always reserves Archive, in any case', () => {
      expect(projectFolderName('archive', [])).toBe('archive (2)');
      expect(projectFolderName('ARCHIVE', [])).toBe('ARCHIVE (2)');
      expect(projectFolderName(' Archive. ', [])).toBe('Archive (2)');
      expect(projectFolderName('Archive', ['Archive (2)', 'ARCHIVE (3)'])).toBe('Archive (4)');
      expect(projectFolderName('Archive', ['Archive'])).toBe('Archive (2)');
      expect(projectFolderName('Archives', [])).toBe('Archives');
      expect(projectFolderName('Archive 2', [])).toBe('Archive 2');
    });

    it('treats two names as the same when their lower-case forms or their upper-case forms are equal', () => {
      // 'straße'.toUpperCase() is 'STRASSE': equal in upper case only
      expect('stra\u00DFe'.toUpperCase()).toBe('STRASSE');
      expect('stra\u00DFe'.toLowerCase()).not.toBe('STRASSE'.toLowerCase());
      expect(projectFolderName('Stra\u00DFe', ['STRASSE'])).toBe('Stra\u00DFe (2)');
      expect(projectFolderName('STRASSE', ['stra\u00DFe'])).toBe('STRASSE (2)');
      // the Kelvin sign lower-cases to k: equal in lower case only
      expect('\u212A'.toLowerCase()).toBe('k');
      expect('\u212A'.toUpperCase()).not.toBe('K');
      expect(projectFolderName('\u212Aelvin', ['kelvin'])).toBe('\u212Aelvin (2)');
      expect(projectFolderName('kelvin', ['\u212Aelvin'])).toBe('kelvin (2)');
      // plain accents
      expect(projectFolderName('CAF\u00C9', ['caf\u00E9'])).toBe('CAF\u00C9 (2)');
      // different letters stay different
      expect(projectFolderName('Cafe', ['caf\u00E9'])).toBe('Cafe');
    });

    it('shortens the name so that the suffix fits the cap', () => {
      const forty = 'A'.repeat(40);
      expect(projectFolderName(forty, [forty])).toBe(`${'A'.repeat(36)} (2)`);
      expect(projectFolderName(forty, [forty, `${'a'.repeat(36)} (2)`])).toBe(`${'A'.repeat(36)} (3)`);
      // a two-digit number needs one more character
      const taken = [forty];
      for (let n = 2; n <= 9; n += 1) taken.push(`${'A'.repeat(36)} (${n})`);
      expect(projectFolderName(forty, taken)).toBe(`${'A'.repeat(35)} (10)`);
      // a name that leaves room is not shortened
      expect(projectFolderName('A'.repeat(36), ['a'.repeat(36)])).toBe(`${'A'.repeat(36)} (2)`);
      expect(projectFolderName('A'.repeat(37), ['a'.repeat(37)])).toBe(`${'A'.repeat(36)} (2)`);
      expect(projectFolderName('A'.repeat(30), ['a'.repeat(30)])).toBe(`${'A'.repeat(30)} (2)`);
    });

    it('removes dots and spaces the shortening leaves at the end, before the suffix', () => {
      // 35 A, a space, 4 B: 40 characters. Shortened to 36 it would end in the space.
      const name = `${'A'.repeat(35)} BBBB`;
      expect(projectFolderName(name, [])).toBe(name);
      expect(projectFolderName(name, [name.toLowerCase()])).toBe(`${'A'.repeat(35)} (2)`);
      const dotted = `${'A'.repeat(34)}. .BBB`;
      expect(dotted).toHaveLength(40);
      expect(projectFolderName(dotted, [dotted])).toBe(`${'A'.repeat(34)} (2)`);
      // the contract's own test: a 60-character name, "also after a suffix"
      const sixty = `${'B'.repeat(20)} ${'C'.repeat(14)} ${'D'.repeat(24)}`; // cut to 40: B x 20, space, C x 14, space, D x 4
      expect(sixty).toHaveLength(60);
      const cut = `${'B'.repeat(20)} ${'C'.repeat(14)} DDDD`;
      expect(projectFolderName(sixty, [])).toBe(cut);
      expect(projectFolderName(sixty, [cut])).toBe(`${'B'.repeat(20)} ${'C'.repeat(14)} (2)`);
    });

    it('does not split a surrogate pair when it shortens', () => {
      // 35 A, a pair, 3 B: 40 units. Shortened to 36 the cut would fall inside the pair.
      const name = `${'A'.repeat(35)}${GRIN}BBB`;
      expect(name).toHaveLength(40);
      expect(projectFolderName(name, [name])).toBe(`${'A'.repeat(35)} (2)`);
      const fits = `${'A'.repeat(34)}${GRIN}BBBB`;
      expect(projectFolderName(fits, [fits])).toBe(`${'A'.repeat(34)}${GRIN} (2)`);
    });

    it('asked again with each result added to taken, gives a new name every time', () => {
      for (const name of ['Annex', 'Archive', 'AUX', '', 'A'.repeat(60), `${'A'.repeat(39)}${GRIN}`, 'Bid 2/14.', `${'A'.repeat(35)} . .x`]) {
        const taken: string[] = [];
        for (let i = 0; i < 120; i += 1) {
          const result = projectFolderName(name, taken);
          expectValidFolderName(result, taken, `${JSON.stringify(name)} round ${i}`);
          expect(LONE_SURROGATE.test(result)).toBe(false);
          taken.push(i % 2 === 0 ? result.toUpperCase() : result.toLowerCase());
        }
        expect(new Set(taken.map((t) => t.toLowerCase())).size).toBe(120);
      }
    });
  });

  describe('refuses', () => {
    it('a name that is not a string: INVALID_ARGUMENT', () => {
      const values: readonly unknown[] = [undefined, null, 0, 42, NaN, true, {}, [], ['Annex'], Symbol('x'), () => 'x', new Date(0)];
      for (const value of values) {
        expectCoreError(() => projectFolderName(value as never, []), 'INVALID_ARGUMENT');
      }
    });

    it('a taken list that is not an array of strings: INVALID_ARGUMENT', () => {
      const lists: readonly unknown[] = [
        undefined,
        null,
        'Annex',
        '',
        0,
        {},
        { length: 0 },
        { 0: 'Annex', length: 1 },
        new Set(['Annex']),
        [1],
        [null],
        [undefined],
        ['Annex', 2],
        [2, 'Annex'],
        ['a', 'b', {}],
        [['Annex']],
        [Symbol('x')],
      ];
      for (const list of lists) {
        expectCoreError(() => projectFolderName('Annex', list as never), 'INVALID_ARGUMENT');
        // also when the name would not collide anyway
        expectCoreError(() => projectFolderName('Something else', list as never), 'INVALID_ARGUMENT');
      }
      expectCoreError(() => (projectFolderName as (name: string) => string)('Annex'), 'INVALID_ARGUMENT');
    });

    it('a taken list with a hole in it: INVALID_ARGUMENT, never a TypeError (C104)', () => {
      // A hole is an entry whose value is undefined, and undefined is not a string.
      const holed = ['annex', 'boiler', 'chiller'];
      delete holed[1];
      expect(holed).toHaveLength(3);
      const padded = ['annex'];
      padded.length = 2;
      for (const list of [holed, padded, new Array<string>(1), new Array<string>(5)]) {
        expectCoreError(() => projectFolderName('Annex', list), 'INVALID_ARGUMENT');
        expectCoreError(() => projectFolderName('Something else', list), 'INVALID_ARGUMENT');
      }
    });
  });

  it('is pure: the same arguments give the same name, and taken is read, not changed', () => {
    const taken = deepFreeze(['annex', 'Annex (2)', 'zzz']);
    const first = projectFolderName('Annex', taken);
    expect(first).toBe('Annex (3)');
    expect(projectFolderName('Annex', taken)).toBe(first);
    expect(taken).toStrictEqual(['annex', 'Annex (2)', 'zzz']);
    const writable = ['annex'];
    projectFolderName('Annex', writable);
    expect(writable).toStrictEqual(['annex']);
  });

  describe('properties', () => {
    // Text an estimator might type, a path someone might paste, and whatever else a string can hold.
    const fragment = fc.constantFrom(
      'North Wing',
      'Bid',
      'Archive',
      'archive',
      'CON',
      'nul',
      'COM1',
      `LPT${SUP2}`,
      'aux.txt',
      '.',
      '..',
      ' ',
      '   ',
      '/',
      '\\',
      ':',
      '*',
      '?',
      '"',
      '<',
      '>',
      '|',
      '\t',
      '\n',
      '\u0000',
      '\u0085',
      NBSP,
      '\u2028',
      GRIN,
      '\uD83D', // half of GRIN, alone (C106)
      '\uDE00', // the other half, alone
      '\u00DF',
      '\u0130',
      '(2)',
      ' (2)',
      '_',
      '-',
      'A'.repeat(17),
      'x'.repeat(39),
    );
    const typed = fc.array(fragment, { maxLength: 8 }).map((parts) => parts.join(''));
    const anyName = fc.oneof(
      typed,
      fc.string({ unit: 'binary', maxLength: 60 }),
      fc.string({ unit: 'grapheme', maxLength: 60 }),
      fc.string({ maxLength: 80 }),
    );

    it('the result is always a safe folder name (never empty, at most 40, no forbidden character, no dot or space at either end, not a device name, not taken, not Archive)', () => {
      fc.assert(
        fc.property(anyName, fc.array(anyName, { maxLength: 6 }), (name, taken) => {
          const result = projectFolderName(name, taken);
          expectValidFolderName(result, taken, JSON.stringify(name));
          expect(projectFolderName(name, taken)).toBe(result); // pure
        }),
        RUNS,
      );
    });

    it('the result is free even when the list holds exactly the names it would have chosen', () => {
      fc.assert(
        fc.property(anyName, fc.integer({ min: 1, max: 14 }), fc.boolean(), (name, rounds, upper) => {
          const taken: string[] = [];
          for (let i = 0; i < rounds; i += 1) {
            const result = projectFolderName(name, taken);
            expectValidFolderName(result, taken, `${JSON.stringify(name)} round ${i}`);
            taken.push(upper ? result.toUpperCase() : result.toLowerCase());
          }
        }),
        RUNS,
      );
    });

    it('a cut never leaves half a surrogate pair behind', () => {
      const wellFormed = fc.oneof(typed, fc.string({ unit: 'grapheme', maxLength: 60 }), fc.string({ unit: 'binary', maxLength: 60 }));
      fc.assert(
        fc.property(wellFormed, fc.boolean(), (name, collide) => {
          fc.pre(!LONE_SURROGATE.test(name));
          const plain = projectFolderName(name, []);
          expect(LONE_SURROGATE.test(plain), JSON.stringify(plain)).toBe(false);
          if (collide) {
            const second = projectFolderName(name, [plain]);
            expect(LONE_SURROGATE.test(second), JSON.stringify(second)).toBe(false);
            expectValidFolderName(second, [plain], JSON.stringify(name));
          }
        }),
        RUNS,
      );
    });

    it('a name that is already a safe folder name comes back unchanged', () => {
      const word = fc.stringMatching(/^[A-Za-z0-9_#&+,()-]{1,8}$/);
      const safe = fc.array(word, { minLength: 1, maxLength: 5 }).map((words) => words.join(' '));
      fc.assert(
        fc.property(safe, fc.array(safe, { maxLength: 4 }), (name, others) => {
          fc.pre(name.length <= 40);
          fc.pre(!isWindowsDeviceName(name));
          fc.pre(!sameIgnoringCase(name, 'Archive'));
          const taken = others.filter((other) => !sameIgnoringCase(other, name));
          expect(projectFolderName(name, taken)).toBe(name);
        }),
        RUNS,
      );
    });

    it('a name that is taken gets the first free number, whatever the case of the list', () => {
      const word = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,11}$/);
      fc.assert(
        fc.property(word, fc.integer({ min: 0, max: 30 }), fc.boolean(), (name, used, upper) => {
          fc.pre(!isWindowsDeviceName(name));
          fc.pre(name.toLowerCase() !== 'archive');
          const recase = (text: string): string => (upper ? text.toUpperCase() : text.toLowerCase());
          const taken = [recase(name)];
          for (let n = 2; n <= used + 1; n += 1) taken.push(recase(`${name} (${n})`));
          expect(projectFolderName(name, taken)).toBe(`${name} (${used + 2})`);
        }),
        RUNS,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Core review (2026-12-18): the cut at the ends of both surrogate ranges (C82, C106, C118)
// ---------------------------------------------------------------------------

describe('projectFolderName: the cut never splits a pair, at the ends of both surrogate ranges (C82, C106)', () => {
  // A high surrogate is D800 to DBFF, a low one DC00 to DFFF. The four corners:
  const corners: ReadonlyArray<readonly [string, string]> = [
    ['U+10000 (D800 DC00)', '\uD800\uDC00'],
    ['U+103FF (D800 DFFF)', '\uD800\uDFFF'],
    ['U+10FC00 (DBFF DC00)', '\uDBFF\uDC00'],
    ['U+10FFFF (DBFF DFFF)', '\uDBFF\uDFFF'],
  ];
  const wellFormed = (text: string): boolean => {
    for (let i = 0; i < text.length; i += 1) {
      const unit = text.charCodeAt(i);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = text.charCodeAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
        i += 1;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        return false;
      }
    }
    return true;
  };

  it.each(corners)('%s straddling the cap is dropped whole (step 5)', (_name, pair) => {
    // 39 units, then the pair on units 40 and 41: the cut at 40 would keep half of it
    const lead = 'a'.repeat(PROJECT_FOLDER_NAME_MAX_CHARS - 1);
    const result = projectFolderName(`${lead}${pair}tail`, []);
    expect(result).toBe(lead);
    expect(wellFormed(result)).toBe(true);
  });

  it.each(corners)('%s just inside the cap is kept whole (step 5)', (_name, pair) => {
    const lead = 'a'.repeat(PROJECT_FOLDER_NAME_MAX_CHARS - 2);
    const result = projectFolderName(`${lead}${pair}tail`, []);
    expect(result).toBe(`${lead}${pair}`);
    expect(result).toHaveLength(PROJECT_FOLDER_NAME_MAX_CHARS);
    expect(wellFormed(result)).toBe(true);
  });

  it.each(corners)('%s straddling the shortened cap is dropped whole (step 6, with a suffix)', (_name, pair) => {
    // 35 units, the pair, 3 more: exactly 40 units, so step 5 does not cut. " (2)" needs 4 units,
    // so the name is cut at 36: in the middle of the pair.
    const lead = 'a'.repeat(PROJECT_FOLDER_NAME_MAX_CHARS - 5);
    const name = `${lead}${pair}bcd`;
    expect(name).toHaveLength(PROJECT_FOLDER_NAME_MAX_CHARS);
    const result = projectFolderName(name, [name]);
    expect(result).toBe(`${lead} (2)`);
    expect(wellFormed(result)).toBe(true);
  });

  it.each(corners)('%s just inside the shortened cap is kept whole (step 6, with a suffix)', (_name, pair) => {
    const lead = 'a'.repeat(PROJECT_FOLDER_NAME_MAX_CHARS - 6); // 34 units, the pair is units 35 and 36
    const name = `${lead}${pair}bcde`;
    expect(name).toHaveLength(PROJECT_FOLDER_NAME_MAX_CHARS);
    const result = projectFolderName(name, [name]);
    expect(result).toBe(`${lead}${pair} (2)`);
    expect(wellFormed(result)).toBe(true);
  });
});
