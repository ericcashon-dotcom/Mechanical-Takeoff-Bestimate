import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Refused } from '../../../src/main/errors';
import { createRealPathGuard } from '../../../src/main/pathGuard';
import { isDotTempName } from '../../../src/main/tempFiles';
import { toArrayBuffer } from '../../../src/main/thumbs';
import { createTileStore } from '../../../src/main/tileStore';
import type { TileStore } from '../../../src/main/tileStore';
import type { TileKey, TileManifest, TileSetKey } from '../../../src/shared/ipc';
import { MAX_MANIFEST_BYTES, checkTileManifest } from '../../../src/shared/validate';
import { dirLinkType, memoryLog, rejection, scratchFolder, snapshot } from './rig';

/**
 * The tile cache on disk (docs/ARCHITECTURE.md 8.8), as the bare slice has it: tiles and
 * the manifest written and read by key, every key checked before the file system is
 * touched, every write behind the path guard.
 */
const TMP = scratchFolder('tiles');
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

const PROJECT = 'abcdefghjkmn';
const SHEET = 'Zyxwvu987654';
const SET: TileSetKey = { projectId: PROJECT, sheetId: SHEET, recipeId: '0123456789abcdef' };
const OTHER_SET: TileSetKey = { ...SET, recipeId: 'fedcba9876543210' };
const tile = (name: string, set: TileSetKey = SET): TileKey => ({ set, name });
const bytes = (...values: number[]): ArrayBuffer => toArrayBuffer(Buffer.from(values));
const text = (value: string): ArrayBuffer => toArrayBuffer(Buffer.from(value, 'utf8'));

const MANIFEST: TileManifest = {
  recipe: { rasterVersion: 1, renderer: 'pdfjs-6.5.438', chromium: 156, source: { file: `${PROJECT}.pdf`, byteLength: 12345, pageIndex: 0 }, widthPx: 14400, heightPx: 10800, pxPerPoint: 200 / 72, tileSize: 512 },
  format: 'webp-lossless',
  complete: false,
  blocksDone: [0, 1, 5],
  provisionalLevels: [0],
  notes: [],
  createdAt: '2026-12-18T10:00:00.000Z',
  lastUsedAt: '2026-12-18T10:00:00.000Z',
};
const manifestBytes = (manifest: unknown = MANIFEST): ArrayBuffer => text(JSON.stringify(manifest));

let counter = 0;
async function rig(options: { openRefusesLinks?: boolean } = {}): Promise<{ base: string; cacheDir: string; tiles: TileStore; lines: string[]; setDir: string }> {
  const base = path.join(TMP, `cache-${String(++counter)}`);
  await nodeFs.mkdir(base, { recursive: true });
  const cacheDir = path.join(base, 'TileCache');
  const lines: string[] = [];
  const tiles = createTileStore({ cacheDir, guard: createRealPathGuard(), log: memoryLog(lines), retry: { sleep: () => Promise.resolve() }, ...options });
  return { base, cacheDir, tiles, lines, setDir: path.join(cacheDir, PROJECT, SHEET, SET.recipeId) };
}

describe('tiles.write and tiles.read', () => {
  it('writes <cache>/<projectId>/<sheetId>/<recipeId>/<level>/<col>_<row>.<ext> and reads the same bytes back', async () => {
    const r = await rig();
    await expect(r.tiles.read(tile('0/0_0.webp'))).resolves.toBeNull(); // no cache folder at all yet
    await r.tiles.write(tile('0/0_0.webp'), bytes(1, 2, 3));
    await r.tiles.write(tile('3/12_7.jpg'), bytes(9));
    await r.tiles.write(tile('0/0_0.webp', OTHER_SET), bytes(4));
    expect(await nodeFs.readFile(path.join(r.setDir, '0', '0_0.webp'))).toEqual(Buffer.from([1, 2, 3]));
    expect(await nodeFs.readFile(path.join(r.setDir, '3', '12_7.jpg'))).toEqual(Buffer.from([9]));
    const back = await r.tiles.read(tile('0/0_0.webp'));
    expect(back).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(back!)).toEqual(new Uint8Array([1, 2, 3]));
    expect(new Uint8Array((await r.tiles.read(tile('0/0_0.webp', OTHER_SET)))!)).toEqual(new Uint8Array([4]));
    await expect(r.tiles.read(tile('0/1_0.webp'))).resolves.toBeNull();
    await expect(r.tiles.read(tile('9/0_0.webp'))).resolves.toBeNull();
  });

  it('a tile that is rendered again replaces the one that was there, also with fewer bytes', async () => {
    const r = await rig();
    await r.tiles.write(tile('0/0_0.webp'), bytes(1, 2, 3, 4, 5));
    await r.tiles.write(tile('0/0_0.webp'), bytes(7));
    expect(new Uint8Array((await r.tiles.read(tile('0/0_0.webp')))!)).toEqual(new Uint8Array([7]));
  });

  it('goes on when the cache folder was deleted while the program runs', async () => {
    const r = await rig();
    await r.tiles.write(tile('0/0_0.webp'), bytes(1));
    await nodeFs.rm(r.cacheDir, { recursive: true, force: true });
    await expect(r.tiles.read(tile('0/0_0.webp'))).resolves.toBeNull();
    await r.tiles.write(tile('0/0_0.webp'), bytes(2));
    await r.tiles.write(tile('manifest.json'), manifestBytes());
    expect(new Uint8Array((await r.tiles.read(tile('0/0_0.webp')))!)).toEqual(new Uint8Array([2]));
    await expect(r.tiles.index(SET)).resolves.toEqual(MANIFEST);
  });
});

describe('the manifest', () => {
  it('is written whole, read back by index, and replaced by the next one', async () => {
    const r = await rig();
    await expect(r.tiles.index(SET)).resolves.toBeNull();
    await r.tiles.write(tile('manifest.json'), manifestBytes());
    await expect(r.tiles.index(SET)).resolves.toEqual(MANIFEST);
    const done = { ...MANIFEST, complete: true, blocksDone: [0, 1, 2, 3, 4, 5], provisionalLevels: [], lastUsedAt: '2026-12-18T11:00:00.000Z' };
    await r.tiles.write(tile('manifest.json'), manifestBytes(done));
    await expect(r.tiles.index(SET)).resolves.toEqual(done);
    // No temp file is left beside it, and reading it as a file gives the same bytes.
    expect((await nodeFs.readdir(r.setDir)).filter(isDotTempName)).toEqual([]);
    expect(Buffer.from((await r.tiles.read(tile('manifest.json')))!).toString('utf8')).toBe(JSON.stringify(done));
  });

  it('keeps a property this version does not know', async () => {
    const r = await rig();
    const newer = { ...MANIFEST, somethingNew: { a: 1 } };
    await r.tiles.write(tile('manifest.json'), manifestBytes(newer));
    await expect(r.tiles.index(SET)).resolves.toEqual(newer);
  });

  const wrong: [string, unknown][] = [
    ['not an object', [MANIFEST]],
    ['no recipe', { ...MANIFEST, recipe: undefined }],
    ['a recipe that carries the format', { ...MANIFEST, recipe: { ...MANIFEST.recipe, format: 'webp-lossless' } }],
    ['a rasterVersion of 0', { ...MANIFEST, recipe: { ...MANIFEST.recipe, rasterVersion: 0 } }],
    ['no renderer', { ...MANIFEST, recipe: { ...MANIFEST.recipe, renderer: '' } }],
    ['a chromium version that is text', { ...MANIFEST, recipe: { ...MANIFEST.recipe, chromium: '156' } }],
    ['a source file that is a path', { ...MANIFEST, recipe: { ...MANIFEST.recipe, source: { ...MANIFEST.recipe.source, file: `../${PROJECT}.pdf` } } }],
    ['a source size below 0', { ...MANIFEST, recipe: { ...MANIFEST.recipe, source: { ...MANIFEST.recipe.source, byteLength: -1 } } }],
    ['a page index that is not whole', { ...MANIFEST, recipe: { ...MANIFEST.recipe, source: { ...MANIFEST.recipe.source, pageIndex: 0.5 } } }],
    ['a width of 0', { ...MANIFEST, recipe: { ...MANIFEST.recipe, widthPx: 0 } }],
    ['a height that is not whole', { ...MANIFEST, recipe: { ...MANIFEST.recipe, heightPx: 10800.5 } }],
    ['a pxPerPoint of 0', { ...MANIFEST, recipe: { ...MANIFEST.recipe, pxPerPoint: 0 } }],
    ['a pxPerPoint that is text', { ...MANIFEST, recipe: { ...MANIFEST.recipe, pxPerPoint: '2.78' } }],
    ['another tile size', { ...MANIFEST, recipe: { ...MANIFEST.recipe, tileSize: 256 } }],
    ['an unknown format', { ...MANIFEST, format: 'png' }],
    ['complete that is not true or false', { ...MANIFEST, complete: 'yes' }],
    ['blocks that are not whole numbers', { ...MANIFEST, blocksDone: [0, 1.5] }],
    ['blocks below 0', { ...MANIFEST, blocksDone: [-1] }],
    ['provisional levels that are not a list', { ...MANIFEST, provisionalLevels: 0 }],
    ['a note that is neither a text nor an object with a kind', { ...MANIFEST, notes: [{ dpi: 212 }] }],
    ['a note that is a number', { ...MANIFEST, notes: [7] }],
    ['a note that is too long', { ...MANIFEST, notes: ['x'.repeat(2001)] }],
    ['a note object that is too large', { ...MANIFEST, notes: [{ kind: 'decode-warning', warning: 'x'.repeat(2001) }] }],
    ['more notes than any sheet has', { ...MANIFEST, notes: Array.from({ length: 101 }, () => 'note') }],
    ['a time that is not a UTC timestamp', { ...MANIFEST, createdAt: '18 December 2026' }],
    ['no lastUsedAt', { ...MANIFEST, lastUsedAt: undefined }],
  ];

  it('accepts notes as short texts and as the small objects of 8.14, and hands them back as written', async () => {
    const r = await rig();
    const notes = ['blank-page', { kind: 'lowered-resolution', dpi: 212 }, { kind: 'decode-warning', warning: 'JBIG2 strip 3 could not be decoded' }];
    const manifest = { ...MANIFEST, notes };
    expect(checkTileManifest(manifest).ok).toBe(true);
    await r.tiles.write(tile('manifest.json'), manifestBytes(manifest));
    expect((await r.tiles.index(SET))?.notes).toEqual(notes);
  });

  it('accepts the manifest of an image (pxPerPoint null) and of a JPEG set', () => {
    expect(checkTileManifest({ ...MANIFEST, recipe: { ...MANIFEST.recipe, pxPerPoint: null } }).ok).toBe(true);
    expect(checkTileManifest({ ...MANIFEST, format: 'jpeg-0.9' }).ok).toBe(true);
    expect(checkTileManifest(MANIFEST)).toEqual({ ok: true, value: MANIFEST });
  });

  it.each(wrong)('a manifest with %s is refused when it is written, and nothing is written', async (_what, manifest) => {
    expect(checkTileManifest(manifest).ok).toBe(false);
    const r = await rig();
    await r.tiles.write(tile('manifest.json'), manifestBytes());
    const before = await snapshot(r.cacheDir);
    expect(await rejection(r.tiles.write(tile('manifest.json'), manifestBytes(manifest)))).toBeInstanceOf(Refused);
    expect(await snapshot(r.cacheDir)).toEqual(before);
  });

  it('bytes that are not JSON, not text, or too many are refused when written', async () => {
    const r = await rig();
    await expect(r.tiles.write(tile('manifest.json'), text('{ not json'))).rejects.toThrow(new Refused('the manifest is not JSON'));
    await expect(r.tiles.write(tile('manifest.json'), bytes(0xff, 0xfe, 0x00))).rejects.toThrow(new Refused('the manifest is not text'));
    const huge = { ...MANIFEST, blocksDone: Array.from({ length: 200_000 }, (_, i) => i) };
    expect(JSON.stringify(huge).length).toBeGreaterThan(MAX_MANIFEST_BYTES);
    await expect(r.tiles.write(tile('manifest.json'), manifestBytes(huge))).rejects.toThrow(new Refused('the manifest is too large'));
    await expect(nodeFs.readdir(r.cacheDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    ['is not JSON', '{ "recipe": '],
    ['does not validate', JSON.stringify({ ...MANIFEST, complete: 'yes' })],
    ['is empty', ''],
  ])('a manifest on disk that %s makes the whole set invalid: index answers null and the set is deleted', async (_what, content) => {
    const r = await rig();
    await r.tiles.write(tile('0/0_0.webp'), bytes(1));
    await r.tiles.write(tile('0/0_0.webp', OTHER_SET), bytes(2));
    await nodeFs.writeFile(path.join(r.setDir, 'manifest.json'), content);
    await expect(r.tiles.index(SET)).resolves.toBeNull();
    await expect(nodeFs.stat(r.setDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(r.lines.filter((l) => l.startsWith('warn tile cache: the manifest of'))).toHaveLength(1);
    // Only that set: the sheet's other recipe folder is untouched.
    expect(new Uint8Array((await r.tiles.read(tile('0/0_0.webp', OTHER_SET)))!)).toEqual(new Uint8Array([2]));
    // And the set can be built again from nothing.
    await r.tiles.write(tile('0/0_0.webp'), bytes(3));
    await r.tiles.write(tile('manifest.json'), manifestBytes());
    await expect(r.tiles.index(SET)).resolves.toEqual(MANIFEST);
  });
});

describe('tiles.clear', () => {
  it('deletes one set and nothing else', async () => {
    const r = await rig();
    await r.tiles.write(tile('0/0_0.webp'), bytes(1));
    await r.tiles.write(tile('manifest.json'), manifestBytes());
    await r.tiles.write(tile('0/0_0.webp', OTHER_SET), bytes(2));
    await r.tiles.clear(SET);
    await expect(nodeFs.stat(r.setDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(r.tiles.index(SET)).resolves.toBeNull();
    await expect(r.tiles.read(tile('0/0_0.webp'))).resolves.toBeNull();
    expect(new Uint8Array((await r.tiles.read(tile('0/0_0.webp', OTHER_SET)))!)).toEqual(new Uint8Array([2]));
    // Clearing a set that is not there is not an error; and the set can be written again.
    await r.tiles.clear(SET);
    await r.tiles.write(tile('0/0_0.webp'), bytes(3));
    expect(new Uint8Array((await r.tiles.read(tile('0/0_0.webp')))!)).toEqual(new Uint8Array([3]));
  });
});

describe('tiles: what is refused (section 12, rules 5 and 8)', () => {
  const PATH = 'C:\\Users\\someone\\AppData\\Local\\Pipe Takeoff';
  const badSets: unknown[] = [
    { ...SET, projectId: '..' },
    { ...SET, projectId: '../../Other' },
    { ...SET, sheetId: 'CON' },
    { ...SET, sheetId: `${SHEET}/..` },
    { ...SET, recipeId: '../../../../x' },
    { ...SET, recipeId: '0123456789ABCDEF' },
    { ...SET, recipeId: '0123456789abcde' },
    { ...SET, recipeId: 'nul' },
    { ...SET, extra: 1 },
    { projectId: PROJECT, sheetId: SHEET },
    PATH,
    null,
    undefined,
    [],
  ];
  const badNames: unknown[] = ['../../x.webp', '0/../../x.webp', '..\\x.webp', PATH, '0/0_0.exe', '0/0_0.png', '0/0_0', '00/0_0.webp', '0/00_0.webp', '0/0_0.webp/..', '0/0_0.WEBP', 'Manifest.json', 'manifest.json.bak', '0/CON.webp', '-1/0_0.webp', '0//0_0.webp', '/0/0_0.webp', '', null, 5];

  it('a set key or tile name that is not in the checked form never reaches the file system', async () => {
    const r = await rig();
    await r.tiles.write(tile('0/0_0.webp'), bytes(1));
    const before = await snapshot(r.base);
    for (const set of badSets) {
      const label = JSON.stringify(set) ?? 'undefined';
      expect(await rejection(r.tiles.index(set as TileSetKey)), `index ${label}`).toBeInstanceOf(Refused);
      expect(await rejection(r.tiles.clear(set as TileSetKey)), `clear ${label}`).toBeInstanceOf(Refused);
      expect(await rejection(r.tiles.read({ set: set as TileSetKey, name: '0/0_0.webp' })), `read ${label}`).toBeInstanceOf(Refused);
      expect(await rejection(r.tiles.write({ set: set as TileSetKey, name: '0/0_0.webp' }, bytes(1))), `write ${label}`).toBeInstanceOf(Refused);
    }
    for (const name of badNames) {
      expect(await rejection(r.tiles.read(tile(name as string))), `read ${String(name)}`).toBeInstanceOf(Refused);
      expect(await rejection(r.tiles.write(tile(name as string), bytes(1))), `write ${String(name)}`).toBeInstanceOf(Refused);
    }
    expect(await rejection(r.tiles.read({ ...tile('0/0_0.webp'), more: 1 } as TileKey))).toBeInstanceOf(Refused);
    expect(await snapshot(r.base)).toEqual(before);
  });

  it('a folder of the cache that is a link leading outside is refused: nothing is written behind it, read through it or deleted behind it', async () => {
    const r = await rig();
    const elsewhere = path.join(r.base, 'Elsewhere');
    await nodeFs.mkdir(path.join(elsewhere, SHEET, SET.recipeId, '0'), { recursive: true });
    await nodeFs.writeFile(path.join(elsewhere, SHEET, SET.recipeId, '0', '0_0.webp'), 'a file of someone else');
    await nodeFs.writeFile(path.join(elsewhere, SHEET, SET.recipeId, 'manifest.json'), '{ not a manifest');
    await nodeFs.mkdir(r.cacheDir);
    await nodeFs.symlink(elsewhere, path.join(r.cacheDir, PROJECT), dirLinkType);
    const before = await snapshot(elsewhere);
    expect(await rejection(r.tiles.write(tile('0/0_0.webp'), bytes(1)))).toBeInstanceOf(Refused);
    expect(await rejection(r.tiles.write(tile('1/0_0.webp'), bytes(1)))).toBeInstanceOf(Refused);
    expect(await rejection(r.tiles.write(tile('manifest.json'), manifestBytes()))).toBeInstanceOf(Refused);
    expect(await rejection(r.tiles.read(tile('0/0_0.webp')))).toBeInstanceOf(Refused);
    // index would delete a set with a bad manifest: it must not do so behind the link.
    expect(await rejection(r.tiles.index(SET))).toBeInstanceOf(Refused);
    expect(await rejection(r.tiles.clear(SET))).toBeInstanceOf(Refused);
    expect(await snapshot(elsewhere)).toEqual(before);
    expect(r.lines.some((l) => l.includes('path guard') || l.includes('outside the cache folder'))).toBe(true);
  });

  it('a level folder that is a link leading outside is refused', async () => {
    const r = await rig();
    await r.tiles.write(tile('manifest.json'), manifestBytes());
    const elsewhere = path.join(r.base, 'Elsewhere');
    await nodeFs.mkdir(elsewhere);
    await nodeFs.symlink(elsewhere, path.join(r.setDir, '2'), dirLinkType);
    expect(await rejection(r.tiles.write(tile('2/0_0.webp'), bytes(1)))).toBeInstanceOf(Refused);
    expect(await nodeFs.readdir(elsewhere)).toEqual([]);
    // Clearing the set removes the link, not what it points to.
    await nodeFs.writeFile(path.join(elsewhere, 'keep.txt'), 'kept');
    await r.tiles.clear(SET);
    expect(await nodeFs.readdir(elsewhere)).toEqual(['keep.txt']);
  });

  // Twice: refused by the open itself (O_NOFOLLOW), and the way a system without that flag
  // (Windows) is served, by looking at the name first. File links need a privilege on Windows.
  it.skipIf(process.platform === 'win32').each([true, false])('a tile name that is a link is not written through (the open refuses links: %s)', async (openRefusesLinks) => {
    const r = await rig({ openRefusesLinks });
    await r.tiles.write(tile('0/0_0.webp'), bytes(1));
    const victim = path.join(r.base, 'victim.txt');
    await nodeFs.writeFile(victim, 'do not overwrite');
    await nodeFs.symlink(victim, path.join(r.setDir, '0', '1_0.webp'), 'file');
    await expect(r.tiles.write(tile('0/1_0.webp'), bytes(9, 9, 9))).rejects.toThrow(new Refused('the tile file is a link and is not written through'));
    expect(await nodeFs.readFile(victim, 'utf8')).toBe('do not overwrite');
    // Nor read through.
    expect(await rejection(r.tiles.read(tile('0/1_0.webp')))).toBeInstanceOf(Refused);
  });
});
