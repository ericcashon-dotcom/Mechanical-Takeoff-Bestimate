import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Refused } from '../../../src/main/errors';
import { createHandleTable } from '../../../src/main/handles';
import { createThumbStore, toArrayBuffer } from '../../../src/main/thumbs';
import type { ThumbStore } from '../../../src/main/thumbs';
import type { ProjectHandle } from '../../../src/shared/ipc';
import { REFUSAL_NOT_OPEN, REFUSAL_THUMB_EXISTS, REFUSAL_THUMB_NOT_DISCARDABLE, REFUSAL_UNKNOWN_HANDLE } from '../../../src/shared/refusals';
import { PNG_BYTES, dirLinkType, libraryRig, rejection, scratchFolder, snapshot } from './rig';
import type { LibraryRig } from './rig';

/**
 * A sheet's thumbnail in its project folder (docs/ARCHITECTURE.md 8.6 and section 12):
 * written once and never replaced, because it is the reference of the content check.
 */
const TMP = scratchFolder('thumbs');
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

const ID = 'abcdefghjkmn';
const ID2 = 'Zyxwvu987654';
const bytesOf = (...values: number[]): ArrayBuffer => toArrayBuffer(Buffer.from(values));
const png = (extra: number): ArrayBuffer => toArrayBuffer(Buffer.concat([PNG_BYTES, Buffer.from([extra])]));

async function rig(): Promise<LibraryRig & { thumbs: ThumbStore }> {
  const base = await libraryRig(TMP);
  const thumbs = createThumbStore({ libraryDir: base.root, handles: base.handles, guard: base.guard, log: base.log, queue: base.queue, retry: { sleep: () => Promise.resolve() } });
  return { ...base, thumbs };
}

describe('thumbs.write and thumbs.read', () => {
  it('writes thumbs/<sheetId>.png and reads the same bytes back', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await expect(r.thumbs.read(handle, ID)).resolves.toBeNull(); // not even a thumbs folder yet
    await r.thumbs.write(handle, ID, png(1));
    expect(await nodeFs.readdir(path.join(folder, 'thumbs'))).toEqual([`${ID}.png`]);
    const back = await r.thumbs.read(handle, ID);
    expect(back).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(back!)).toEqual(new Uint8Array(png(1)));
    await expect(r.thumbs.read(handle, ID2)).resolves.toBeNull();
  });

  it('a second write for the same sheet is refused and logged, and the stored thumbnail is untouched', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await r.thumbs.write(handle, ID, png(1));
    const before = await snapshot(folder);
    r.lines.length = 0;
    await expect(r.thumbs.write(handle, ID, png(2))).rejects.toThrow(new Refused(REFUSAL_THUMB_EXISTS));
    await expect(r.thumbs.write(handle, ID, png(1))).rejects.toThrow(new Refused(REFUSAL_THUMB_EXISTS)); // the same bytes too
    expect(await snapshot(folder)).toEqual(before);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toBe(`warn thumbs.write refused for "Job": sheet ${ID} already has a thumbnail; a stored thumbnail is never replaced`);
    // Another sheet is written as usual.
    await r.thumbs.write(handle, ID2, png(3));
    expect((await nodeFs.readdir(path.join(folder, 'thumbs'))).sort()).toEqual([`${ID2}.png`, `${ID}.png`].sort());
  });

  it('two writes for one sheet at the same moment: one is kept, the other refused', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const results = await Promise.allSettled([r.thumbs.write(handle, ID, png(1)), r.thumbs.write(handle, ID, png(2))]);
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await nodeFs.readdir(path.join(folder, 'thumbs'))).toEqual([`${ID}.png`]);
    expect(new Uint8Array((await r.thumbs.read(handle, ID))!)).toEqual(new Uint8Array(png(1)));
  });
});

describe('thumbs.discard (an import that stopped or failed, 8.9)', () => {
  it('deletes a thumbnail this run wrote whose sheet no save has named; refuses any other, and one a save has named', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await r.thumbs.write(handle, ID, png(1));
    await r.thumbs.write(handle, ID2, png(2));
    expect(r.thumbs.discardable(folder)).toEqual([`${ID}.png`, `${ID2}.png`].sort());
    // A save that names the sheet of ID2 (whether or not it then succeeds) takes it off the list.
    r.thumbs.saveReceived(handle, { doc: { sheets: { [ID2]: {} } } });
    await expect(r.thumbs.discard(handle, ID2)).rejects.toThrow(new Refused(REFUSAL_THUMB_NOT_DISCARDABLE));
    await r.thumbs.discard(handle, ID);
    expect(await nodeFs.readdir(path.join(folder, 'thumbs'))).toEqual([`${ID2}.png`]);
    expect(r.lines).toContain(`info thumbnail of sheet ${ID} discarded from "Job"`);
    // Once only; a thumbnail that was there before this run is never on the list.
    await expect(r.thumbs.discard(handle, ID)).rejects.toThrow(new Refused(REFUSAL_THUMB_NOT_DISCARDABLE));
    await expect(r.thumbs.discard(handle, '../../x')).rejects.toThrow(Refused);
    expect(r.thumbs.busy(folder)).toBe(false);
  });
});

describe('thumbs: what is refused (section 12, rules 2 and 8)', () => {
  it('a sheet id that is not in the id form is refused before the file system is touched, for reads and writes', async () => {
    const r = await rig();
    const { handle } = await r.project('Job');
    await r.project('Other job');
    const before = await snapshot(r.base);
    for (const id of ['..', '../../Other job/thumbs/x', '..\\x', `${ID}.png`, `${ID}/x`, 'CON', 'nul', 'COM1', `${ID}a`, ID.slice(1), '', null, undefined, 5, {}]) {
      expect(await rejection(r.thumbs.write(handle, id as string, png(1))), `write ${JSON.stringify(id)}`).toEqual(new Refused('the sheet id is not a well-formed id'));
      expect(await rejection(r.thumbs.read(handle, id as string)), `read ${JSON.stringify(id)}`).toEqual(new Refused('the sheet id is not a well-formed id'));
    }
    expect(await snapshot(r.base)).toEqual(before);
  });

  it('an unknown, forged or stale handle is refused', async () => {
    const r = await rig();
    const { folder } = await r.project('Job');
    const stale = createHandleTable().issue('Job', folder).handle;
    const before = await snapshot(r.base);
    for (const handle of [`ph_${'0'.repeat(32)}`, stale, folder, '../Job', '', null, 7]) {
      expect(await rejection(r.thumbs.write(handle as ProjectHandle, ID, png(1))), String(handle)).toEqual(new Refused(REFUSAL_UNKNOWN_HANDLE));
      expect(await rejection(r.thumbs.read(handle as ProjectHandle, ID)), String(handle)).toEqual(new Refused(REFUSAL_UNKNOWN_HANDLE));
    }
    expect(await snapshot(r.base)).toEqual(before);
  });

  it('a project that was not opened in this run is not written to', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const entry = r.handles.resolve(handle);
    if (entry === null) throw new Error('no entry');
    entry.open = false; // what a refused load leaves behind
    await expect(r.thumbs.write(handle, ID, png(1))).rejects.toThrow(new Refused(REFUSAL_NOT_OPEN));
    expect(await nodeFs.readdir(folder)).toEqual(['project.json']);
  });

  it('a thumbs folder that is a link leading outside is refused: nothing is written behind it and nothing is read through it', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const elsewhere = path.join(r.base, 'Elsewhere');
    await nodeFs.mkdir(elsewhere);
    await nodeFs.writeFile(path.join(elsewhere, `${ID2}.png`), 'a file of someone else');
    await nodeFs.symlink(elsewhere, path.join(folder, 'thumbs'), dirLinkType);
    await expect(r.thumbs.write(handle, ID, png(1))).rejects.toThrow(new Refused('the project’s thumbs folder is not inside your projects folder'));
    expect(await nodeFs.readdir(elsewhere)).toEqual([`${ID2}.png`]);
    await expect(r.thumbs.read(handle, ID2)).rejects.toThrow(new Refused('the thumbnail is not inside the project folder'));
  });

  it('a thumbs folder that is a link into another project is refused too', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const other = await r.project('Other job');
    await nodeFs.mkdir(path.join(other.folder, 'thumbs'));
    await nodeFs.symlink(path.join(other.folder, 'thumbs'), path.join(folder, 'thumbs'), dirLinkType);
    await expect(r.thumbs.write(handle, ID, png(1))).rejects.toBeInstanceOf(Refused);
    expect(await nodeFs.readdir(path.join(other.folder, 'thumbs'))).toEqual([]);
  });

  // File links need a privilege on Windows; the folder cases above run there too.
  it.skipIf(process.platform === 'win32')('a thumbnail that is itself a link leading outside is not read', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const secret = path.join(r.base, 'secret.txt');
    await nodeFs.writeFile(secret, 'not a thumbnail');
    await nodeFs.mkdir(path.join(folder, 'thumbs'));
    await nodeFs.symlink(secret, path.join(folder, 'thumbs', `${ID}.png`), 'file');
    await expect(r.thumbs.read(handle, ID)).rejects.toThrow(new Refused('the thumbnail is not inside the project folder'));
    // And it counts as "there": it is not written over.
    await expect(r.thumbs.write(handle, ID, png(1))).rejects.toThrow(new Refused(REFUSAL_THUMB_EXISTS));
    expect(await nodeFs.readFile(secret, 'utf8')).toBe('not a thumbnail');
  });

  it('hands back an ArrayBuffer of exactly the bytes', () => {
    const pooled = Buffer.from([1, 2, 3, 4]).subarray(1, 3);
    const out = toArrayBuffer(pooled);
    expect(out.byteLength).toBe(2);
    expect(new Uint8Array(out)).toEqual(new Uint8Array(bytesOf(2, 3)));
  });
});
