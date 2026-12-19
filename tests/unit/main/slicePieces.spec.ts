import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRealPathGuard, ensureFolderInside, ensureProjectSubfolder } from '../../../src/main/pathGuard';
import { STALE_TEMP_AGE_MS, dotTempName, isDotTempName, removeStaleDotTempFiles } from '../../../src/main/tempFiles';
import { ADDABLE_SOURCE_KINDS, SNIFF_BYTES, sameBytes, sniffSourceType } from '../../../src/shared/sourceType';
import { checkCloseAnswer, checkCloseRequestId, checkSourceFileName } from '../../../src/shared/validate';
import { JPEG_BYTES, PNG_BYTES, TIFF_BE_BYTES, TIFF_LE_BYTES, dirLinkType, scratchFolder } from './rig';

/** The small parts the bare slice added to main and to the shared rules. */
const TMP = scratchFolder('pieces');
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

let counter = 0;
async function scratch(): Promise<string> {
  const dir = path.join(TMP, `d-${String(++counter)}`);
  await nodeFs.mkdir(dir, { recursive: true });
  return dir;
}

describe('ensureFolderInside: folders are made one checked step at a time', () => {
  it('makes the missing folders and answers with the folder and its real path', async () => {
    const root = await scratch();
    const result = await ensureFolderInside(createRealPathGuard(), root, ['a', 'b', 'c']);
    expect(result).toEqual({ ok: true, realFolder: await nodeFs.realpath(path.join(root, 'a', 'b', 'c')), folder: path.join(root, 'a', 'b', 'c') });
    // Again, when they are all there.
    await expect(ensureFolderInside(createRealPathGuard(), root, ['a', 'b', 'c'])).resolves.toMatchObject({ ok: true });
  });

  it('never makes one of the first `existing` folders', async () => {
    const root = await scratch();
    const result = await ensureFolderInside(createRealPathGuard(), root, ['Deleted job', 'sources'], { existing: 1 });
    expect(result.ok).toBe(false);
    expect(await nodeFs.readdir(root)).toEqual([]);
  });

  it('refuses a device name, a dot segment or a separator in any step before anything is made', async () => {
    for (const segments of [['CON', 'x'], ['a', 'nul.txt'], ['a', '..'], ['..', 'a'], ['a/b'], ['a\\b'], ['a', 'COM1 '], ['a', 'b.'], ['a', ''], ['C:'], []]) {
      const root = await scratch();
      const result = await ensureFolderInside(createRealPathGuard(), root, segments);
      expect(result.ok, JSON.stringify(segments)).toBe(false);
      const made = await nodeFs.readdir(root, { recursive: true });
      // At most the good steps before the bad one were made, and nothing outside the root.
      expect(made.every((name) => name === 'a'), JSON.stringify(segments)).toBe(true);
    }
  });

  it('finds a link that leads outside before it makes anything behind it', async () => {
    const root = await scratch();
    const elsewhere = await scratch();
    await nodeFs.symlink(elsewhere, path.join(root, 'a'), dirLinkType);
    const result = await ensureFolderInside(createRealPathGuard(), root, ['a', 'b', 'c']);
    expect(result).toMatchObject({ ok: false, reason: 'resolves outside root' });
    expect(await nodeFs.readdir(elsewhere)).toEqual([]);
  });

  it('a file where a folder should be is refused', async () => {
    const root = await scratch();
    await nodeFs.writeFile(path.join(root, 'a'), 'a file');
    const result = await ensureFolderInside(createRealPathGuard(), root, ['a', 'b']);
    expect(result.ok).toBe(false);
    expect(await nodeFs.readFile(path.join(root, 'a'), 'utf8')).toBe('a file');
  });
});

describe('ensureProjectSubfolder: a folder of a project stays inside that project', () => {
  it('makes <library>/<project>/<name> when the project folder is there', async () => {
    const root = await scratch();
    await nodeFs.mkdir(path.join(root, 'Job'));
    const result = await ensureProjectSubfolder(createRealPathGuard(), root, 'Job', 'sources');
    expect(result).toMatchObject({ ok: true, folder: path.join(root, 'Job', 'sources') });
    expect((await nodeFs.stat(path.join(root, 'Job', 'sources'))).isDirectory()).toBe(true);
    await expect(ensureProjectSubfolder(createRealPathGuard(), root, 'No such job', 'sources')).resolves.toMatchObject({ ok: false });
    expect(await nodeFs.readdir(root)).toEqual(['Job']);
  });

  it('refuses a link into another project, although that is inside the library', async () => {
    const root = await scratch();
    await nodeFs.mkdir(path.join(root, 'Job'));
    await nodeFs.mkdir(path.join(root, 'Other job', 'sources'), { recursive: true });
    await nodeFs.symlink(path.join(root, 'Other job', 'sources'), path.join(root, 'Job', 'sources'), dirLinkType);
    await expect(ensureProjectSubfolder(createRealPathGuard(), root, 'Job', 'sources')).resolves.toMatchObject({ ok: false, reason: 'resolves outside its project folder' });
  });
});

describe('temp files of a copy', () => {
  it('are named .<id>-<pid>-<random>.tmp, which no stored source or thumbnail is ever called', () => {
    expect(dotTempName('abcdefghjkmn', () => '0123456789ab')).toBe(`.abcdefghjkmn-${String(process.pid)}-0123456789ab.tmp`);
    expect(dotTempName('abcdefghjkmn')).toMatch(/^\.abcdefghjkmn-\d+-[0-9a-f]{12}\.tmp$/);
    expect(dotTempName('abcdefghjkmn')).not.toBe(dotTempName('abcdefghjkmn'));
    expect(isDotTempName(dotTempName('abcdefghjkmn'))).toBe(true);
    for (const name of ['abcdefghjkmn.pdf', 'abcdefghjkmn.png', 'notes.tmp', '.tmp', '.hidden', 'project.json', '']) expect(isDotTempName(name), name).toBe(false);
    // And the check of a stored file's name refuses a temp name.
    expect(checkSourceFileName(dotTempName('abcdefghjkmn')).ok).toBe(false);
  });

  it('only those older than 60 s are removed; other files, folders and a missing folder are left alone', async () => {
    const dir = await scratch();
    const at = Date.now();
    const age = async (name: string, ms: number): Promise<void> => {
      const when = new Date(at - ms);
      await nodeFs.utimes(path.join(dir, name), when, when);
    };
    await nodeFs.writeFile(path.join(dir, '.a-1-aa.tmp'), 'old');
    await nodeFs.writeFile(path.join(dir, '.b-1-bb.tmp'), 'young');
    await nodeFs.writeFile(path.join(dir, 'abcdefghjkmn.pdf'), 'a stored source');
    await nodeFs.mkdir(path.join(dir, '.c-1-cc.tmp'));
    await age('.a-1-aa.tmp', STALE_TEMP_AGE_MS + 1000);
    await age('.b-1-bb.tmp', STALE_TEMP_AGE_MS - 5000);
    await age('abcdefghjkmn.pdf', 10 * STALE_TEMP_AGE_MS);
    await age('.c-1-cc.tmp', 10 * STALE_TEMP_AGE_MS);
    expect(STALE_TEMP_AGE_MS).toBe(60_000);
    await expect(removeStaleDotTempFiles(dir, STALE_TEMP_AGE_MS, () => at)).resolves.toEqual(['.a-1-aa.tmp']);
    expect((await nodeFs.readdir(dir)).sort()).toEqual(['.b-1-bb.tmp', '.c-1-cc.tmp', 'abcdefghjkmn.pdf']);
    await expect(removeStaleDotTempFiles(path.join(dir, 'missing'))).resolves.toEqual([]);
  });
});

describe('the type of a file, from its first bytes (8.9)', () => {
  const pdf = Buffer.from('%PDF-1.7\n');
  const pad = (n: number): Buffer => Buffer.alloc(n, 0x0a);

  it('names PDF, PNG, JPEG and TIFF, and nothing else', () => {
    expect(sniffSourceType(pdf)).toEqual({ kind: 'pdf', ext: 'pdf' });
    expect(sniffSourceType(PNG_BYTES)).toEqual({ kind: 'image', ext: 'png' });
    expect(sniffSourceType(JPEG_BYTES)).toEqual({ kind: 'image', ext: 'jpg' });
    expect(sniffSourceType(TIFF_LE_BYTES)).toEqual({ kind: 'tiff', ext: 'tif' });
    expect(sniffSourceType(TIFF_BE_BYTES)).toEqual({ kind: 'tiff', ext: 'tif' });
    for (const other of [new Uint8Array(0), Buffer.from('%PDF'), Buffer.from('%pdf-1.7'), Buffer.from('PK\u0003\u0004'), Buffer.from('MZ'), Buffer.from('GIF89a'), Buffer.from('BM'), Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from([0xff, 0xd8]), Buffer.from('II*'), Buffer.from('MM*\u0000')]) {
      expect(sniffSourceType(other), other.toString('latin1')).toBeNull();
    }
  });

  it('%PDF- counts anywhere in the first 1024 bytes, when it is whole inside them', () => {
    expect(SNIFF_BYTES).toBe(1024);
    expect(sniffSourceType(Buffer.concat([pad(1019), pdf]))).toEqual({ kind: 'pdf', ext: 'pdf' });
    expect(sniffSourceType(Buffer.concat([pad(1020), pdf]))).toBeNull();
    expect(sniffSourceType(Buffer.concat([pad(1024), pdf]))).toBeNull();
    expect(sniffSourceType(Buffer.concat([pad(5000), pdf]))).toBeNull();
  });

  it('an image signature at the very start wins over %PDF- further in', () => {
    expect(sniffSourceType(Buffer.concat([PNG_BYTES, pdf]))).toEqual({ kind: 'image', ext: 'png' });
    expect(sniffSourceType(Buffer.concat([JPEG_BYTES, pdf]))).toEqual({ kind: 'image', ext: 'jpg' });
    // A signature that is not at the start is not a signature.
    expect(sniffSourceType(Buffer.concat([pad(1), PNG_BYTES, pdf]))).toEqual({ kind: 'pdf', ext: 'pdf' });
  });

  it('the bare slice adds PDF files only', () => {
    expect(ADDABLE_SOURCE_KINDS).toEqual(['pdf']);
  });

  it('sameBytes compares length and content', () => {
    expect(sameBytes(Buffer.from([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(sameBytes(Buffer.from([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(sameBytes(Buffer.from([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
    expect(sameBytes(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });
});

describe('the answer to a close request', () => {
  it('is a positive whole id and close or stay', () => {
    expect(checkCloseRequestId(1)).toEqual({ ok: true, value: 1 });
    for (const bad of [0, -1, 1.5, '1', null, undefined, Number.NaN, Infinity, 2 ** 53, {}]) expect(checkCloseRequestId(bad).ok, JSON.stringify(bad)).toBe(false);
    expect(checkCloseAnswer('close')).toEqual({ ok: true, value: 'close' });
    expect(checkCloseAnswer('stay')).toEqual({ ok: true, value: 'stay' });
    for (const bad of ['Close', 'STAY', '', 'cancel', null, undefined, true, 1, ['close']]) expect(checkCloseAnswer(bad).ok, String(bad)).toBe(false);
  });
});
