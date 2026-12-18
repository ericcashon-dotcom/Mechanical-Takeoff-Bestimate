import { describe, expect, it } from 'vitest';
import { tileKey } from '../../../src/core/index';
import {
  MAX_JOB_NUMBER_CHARS,
  MAX_LOG_MESSAGE_CHARS,
  MAX_PROJECT_NAME_CHARS,
  checkBytes,
  checkDroppedPaths,
  checkId,
  checkLogLevel,
  checkLogMessage,
  checkNewProjectRequest,
  checkPickKind,
  checkPickedFile,
  checkProjectHandle,
  checkSourceFileName,
  checkTileKey,
  checkTileName,
  checkTileSetKey,
  isPlainObject,
} from '../../../src/shared/validate';

/**
 * The run-time checks of everything the page sends to main (docs/ARCHITECTURE.md section
 * 12, rules 2, 5 and 8). Each validator is given good values, and a list of the ways a
 * taken-over page would try to slip a path or a wrong type past it.
 */
const ID = 'abcdefghjkmn';
const ID2 = 'ABCDEFGHJKMN';
const HEX32 = '0123456789abcdef0123456789abcdef';
const SET = { projectId: ID, sheetId: ID2, recipeId: '0123456789abcdef' };

/** Values of the wrong type altogether; every validator must refuse each of them without throwing. */
const WRONG_TYPES: unknown[] = [undefined, null, 0, 1, NaN, true, '', [], {}, () => 'x', Symbol('s'), new Date(0), new Map(), Object.create({ token: 'x' })];

describe('isPlainObject', () => {
  it('accepts object literals and null-prototype objects only', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    for (const value of [null, undefined, [], 'x', 1, new Date(), new Map(), Object.create({ a: 1 }), new (class A {})()]) expect(isPlainObject(value)).toBe(false);
  });
});

describe('checkProjectHandle', () => {
  it('accepts the form main issues', () => {
    expect(checkProjectHandle(`ph_${HEX32}`)).toEqual({ ok: true, value: `ph_${HEX32}` });
  });
  it.each([
    ['upper-case hex', `ph_${HEX32.toUpperCase()}`],
    ['too short', `ph_${HEX32.slice(1)}`],
    ['too long', `ph_${HEX32}0`],
    ['wrong prefix', `pf_${HEX32}`],
    ['no prefix', HEX32],
    ['a path', '/home/user/Documents/Pipe Takeoff/Projects/Job'],
    ['a Windows path', 'C:\\Users\\x\\Documents\\Pipe Takeoff\\Projects\\Job'],
    ['a traversal', '../../Job'],
    ['a handle with a path behind it', `ph_${HEX32}/../x`],
    ['a handle with a newline behind it', `ph_${HEX32}\n`],
    ['a folder name', 'Job 1'],
  ])('refuses %s', (_what, value) => {
    expect(checkProjectHandle(value).ok).toBe(false);
  });
  it('refuses every wrong type without throwing', () => {
    for (const value of WRONG_TYPES) expect(checkProjectHandle(value).ok).toBe(false);
  });
});

describe('checkId', () => {
  it('accepts a well-formed id and names what was wrong otherwise', () => {
    expect(checkId(ID, 'the sheet id')).toEqual({ ok: true, value: ID });
    expect(checkId('../../etc', 'the sheet id')).toEqual({ ok: false, reason: 'the sheet id is not a well-formed id' });
    for (const bad of ['', 'short', `${ID}x`, 'abcdefghjkm/', 'abcdefghjkm.', 'abcdefghjkm_', 'abcdefghjk m', 'CON', ...WRONG_TYPES]) expect(checkId(bad, 'x').ok).toBe(false);
  });
});

describe('checkNewProjectRequest', () => {
  it('accepts a name and a job number, exactly', () => {
    expect(checkNewProjectRequest({ name: 'North Wing', jobNumber: '' })).toEqual({ ok: true, value: { name: 'North Wing', jobNumber: '' } });
    expect(checkNewProjectRequest({ name: '../../evil', jobNumber: 'J/1' }).ok).toBe(true); // a name is not a path; the folder name is made by the core
    expect(checkNewProjectRequest({ name: 'x'.repeat(MAX_PROJECT_NAME_CHARS), jobNumber: 'y'.repeat(MAX_JOB_NUMBER_CHARS) }).ok).toBe(true);
  });
  it.each([
    ['a blank name', { name: '   ', jobNumber: '' }],
    ['an empty name', { name: '', jobNumber: '' }],
    ['a name that is not a string', { name: 7, jobNumber: '' }],
    ['a job number that is not a string', { name: 'x', jobNumber: null }],
    ['a missing job number', { name: 'x' }],
    ['an extra property', { name: 'x', jobNumber: '', folder: '../evil' }],
    ['a name that is too long', { name: 'x'.repeat(MAX_PROJECT_NAME_CHARS + 1), jobNumber: '' }],
    ['a job number that is too long', { name: 'x', jobNumber: 'y'.repeat(MAX_JOB_NUMBER_CHARS + 1) }],
    ['an array', ['x', '']],
    ['a string', 'x'],
  ])('refuses %s', (_what, value) => {
    expect(checkNewProjectRequest(value).ok).toBe(false);
  });
  it('refuses every wrong type without throwing', () => {
    for (const value of WRONG_TYPES) expect(checkNewProjectRequest(value).ok).toBe(false);
  });
});

describe('checkSourceFileName', () => {
  it('accepts <id>.<pdf|png|jpg|tif> and nothing else', () => {
    for (const ext of ['pdf', 'png', 'jpg', 'tif']) expect(checkSourceFileName(`${ID}.${ext}`)).toEqual({ ok: true, value: `${ID}.${ext}` });
    const bad = [
      `${ID}`,
      `${ID}.`,
      `${ID}.exe`,
      `${ID}.PDF`,
      `${ID}.pdf.`,
      `${ID}.pdf `,
      `${ID}.pdf.exe`,
      `${ID}.tiff`,
      `${ID}.jpeg`,
      `sources/${ID}.pdf`,
      `../${ID}.pdf`,
      `..\\${ID}.pdf`,
      `${ID}.pdf:stream`,
      `${ID}.pdf::$DATA`,
      `C:${ID}.pdf`,
      'project.json',
      'CON.pdf',
      `${ID}\u0000.pdf`,
      ` ${ID}.pdf`,
      '.pdf',
      ...WRONG_TYPES,
    ];
    for (const value of bad) expect(checkSourceFileName(value).ok, JSON.stringify(value)).toBe(false);
  });
});

describe('checkTileSetKey and checkTileKey', () => {
  it('accept the exact shapes', () => {
    expect(checkTileSetKey(SET)).toEqual({ ok: true, value: SET });
    expect(checkTileKey({ set: SET, name: 'manifest.json' })).toEqual({ ok: true, value: { set: SET, name: 'manifest.json' } });
    expect(checkTileKey({ set: SET, name: `${tileKey(3, 12, 7)}.webp` }).ok).toBe(true);
  });
  it('refuse ids that are not ids, a recipe id that is not 16 hex digits, and extra or missing properties', () => {
    const bad = [
      { ...SET, projectId: '..' },
      { ...SET, projectId: `${ID}/..` },
      { ...SET, sheetId: 'CON' },
      { ...SET, sheetId: '' },
      { ...SET, recipeId: '0123456789ABCDEF' },
      { ...SET, recipeId: '0123456789abcde' },
      { ...SET, recipeId: '0123456789abcdef0' },
      { ...SET, recipeId: '../../../../../x' },
      { ...SET, recipeId: 12 },
      { ...SET, extra: 1 },
      { projectId: ID, sheetId: ID2 },
      [ID, ID2, '0123456789abcdef'],
      ...WRONG_TYPES,
    ];
    for (const value of bad) expect(checkTileSetKey(value).ok, JSON.stringify(value)).toBe(false);
    for (const value of [{ set: SET }, { name: 'manifest.json' }, { set: SET, name: 'manifest.json', x: 1 }, { set: { ...SET, projectId: '..' }, name: 'manifest.json' }, { set: SET, name: '../x' }, ...WRONG_TYPES]) {
      expect(checkTileKey(value).ok, JSON.stringify(value)).toBe(false);
    }
  });
});

describe('checkTileName', () => {
  it('accepts manifest.json and the names the core writes, with .webp or .jpg', () => {
    for (const name of ['manifest.json', '0/0_0.webp', '0/0_0.jpg', '12/345_678.webp', `${tileKey(5, 0, 31)}.jpg`]) expect(checkTileName(name)).toEqual({ ok: true, value: name });
  });
  it.each([
    'manifest.json.bak',
    'Manifest.json',
    '../manifest.json',
    '0/0_0.png',
    '0/0_0.webp.exe',
    '0/0_0',
    '00/0_0.webp',
    '0/00_0.webp',
    '0/0_00.webp',
    '0/0_0.webp ',
    ' 0/0_0.webp',
    '-1/0_0.webp',
    '0/-1_0.webp',
    '0/0_0/0_0.webp',
    '0\\0_0.webp',
    '../0/0_0.webp',
    '0/../../x.webp',
    '0/0_0.webp/..',
    '1e2/0_0.webp',
    '0x1/0_0.webp',
    '0/0_0.webp\u0000',
    'C:/0_0.webp',
    'NUL',
    '',
  ])('refuses %j', (name) => {
    expect(checkTileName(name).ok).toBe(false);
  });
  it('refuses every wrong type without throwing', () => {
    for (const value of WRONG_TYPES) expect(checkTileName(value).ok).toBe(false);
  });
});

describe('checkPickedFile', () => {
  const good = { token: `pf_${HEX32}`, name: 'Bid Set.pdf', byteLength: 1234 };
  it('accepts the shape main issues', () => {
    expect(checkPickedFile(good)).toEqual({ ok: true, value: good });
  });
  it('refuses a path in place of a token, wrong sizes and extra properties', () => {
    const bad = [
      { ...good, token: '/home/user/x.pdf' },
      { ...good, token: 'C:\\x.pdf' },
      { ...good, token: `ph_${HEX32}` },
      { ...good, token: 5 },
      { ...good, name: 7 },
      { ...good, name: 'x'.repeat(1025) },
      { ...good, byteLength: -1 },
      { ...good, byteLength: 1.5 },
      { ...good, byteLength: '10' },
      { ...good, byteLength: Number.MAX_SAFE_INTEGER + 2 },
      { ...good, path: '/etc/passwd' },
      { token: good.token, name: good.name },
      ...WRONG_TYPES,
    ];
    for (const value of bad) expect(checkPickedFile(value).ok, JSON.stringify(value)).toBe(false);
  });
});

describe('checkPickKind, checkBytes, checkLogLevel, checkLogMessage, checkDroppedPaths', () => {
  it('checkPickKind accepts the two kinds', () => {
    expect(checkPickKind('files').ok).toBe(true);
    expect(checkPickKind('folder').ok).toBe(true);
    for (const value of ['file', 'FILES', ...WRONG_TYPES]) expect(checkPickKind(value).ok).toBe(false);
  });

  it('checkBytes accepts a real ArrayBuffer up to the cap', () => {
    expect(checkBytes(new ArrayBuffer(10), 10, 'the tile').ok).toBe(true);
    expect(checkBytes(new ArrayBuffer(0), 10, 'the tile').ok).toBe(true);
    expect(checkBytes(new ArrayBuffer(11), 10, 'the tile')).toEqual({ ok: false, reason: 'the tile is larger than 10 bytes' });
    for (const value of [new Uint8Array(4), 'bytes', [1, 2, 3], { byteLength: 4 }, Buffer.from('abcd'), ...WRONG_TYPES]) {
      expect(checkBytes(value, 10, 'the tile').ok, Object.prototype.toString.call(value)).toBe(false);
    }
  });

  it('checkLogLevel accepts the four levels', () => {
    for (const level of ['debug', 'info', 'warn', 'error']) expect(checkLogLevel(level)).toEqual({ ok: true, value: level });
    for (const value of ['fatal', 'ERROR', 'log', ...WRONG_TYPES]) expect(checkLogLevel(value).ok).toBe(false);
  });

  it('checkLogMessage accepts a string and cuts a long one', () => {
    expect(checkLogMessage('hello')).toEqual({ ok: true, value: 'hello' });
    const long = checkLogMessage('x'.repeat(MAX_LOG_MESSAGE_CHARS + 500));
    expect(long.ok && long.value.length).toBe(MAX_LOG_MESSAGE_CHARS + '… (cut)'.length);
    for (const value of WRONG_TYPES.filter((v) => v !== '')) expect(checkLogMessage(value).ok).toBe(false);
  });

  it('checkDroppedPaths accepts a list of strings and returns a copy', () => {
    const list = ['a', 'b'];
    const checked = checkDroppedPaths(list);
    expect(checked).toEqual({ ok: true, value: ['a', 'b'] });
    expect(checked.ok && checked.value).not.toBe(list);
    for (const value of [['a', 1], 'a', { 0: 'a', length: 1 }, ...WRONG_TYPES.filter((v) => !Array.isArray(v))]) expect(checkDroppedPaths(value).ok).toBe(false);
  });
});
