import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { serializeProjectFile } from '../../../src/core/index';
import type { ProjectFile } from '../../../src/core/index';
import { sweepUnreferenced } from '../../../src/main/sweep';
import type { SweepOptions } from '../../../src/main/sweep';
import { libraryRig, pdfBytes, PNG_BYTES, scratchFolder } from './rig';
import type { LibraryRig } from './rig';

/**
 * The clean-up when a project opens (src/main/sweep.ts): files in sources\ and thumbs\ that
 * no project file, backup or rescue copy names, older than a minute, go; everything else
 * stays. Against real folders.
 */
const SCRATCH = scratchFolder('sweep');
afterAll(() => nodeFs.rm(SCRATCH, { recursive: true, force: true }));

const KEPT_SOURCE = 'Skeptsource1';
const KEPT_SHEET = 'Skeptsheet01';
const ORPHAN_SOURCE = 'Sorphansrc01';
const ORPHAN_SHEET = 'Sorphansht01';
const OLD = Date.now() / 1000 - 3600;

async function write(file: string, bytes: Buffer | string, old = true): Promise<void> {
  await nodeFs.mkdir(path.dirname(file), { recursive: true });
  await nodeFs.writeFile(file, bytes);
  if (old) await nodeFs.utimes(file, OLD, OLD);
}

/** A project whose project.json names one source and one sheet, plus orphans of both. */
async function setUp(): Promise<{ r: LibraryRig; folder: string; rescueDir: string; options: (extra?: Partial<SweepOptions>) => SweepOptions; removedFiles: string[] }> {
  const r = await libraryRig(SCRATCH);
  const { folder } = await r.project('Job');
  const file = JSON.parse(await nodeFs.readFile(path.join(folder, 'project.json'), 'utf8')) as ProjectFile;
  const doc = {
    ...file.doc,
    sources: { [KEPT_SOURCE]: { id: KEPT_SOURCE, kind: 'pdf', file: `${KEPT_SOURCE}.pdf`, originalName: 'a.pdf', byteLength: 100, sha256: 'ab'.repeat(32), pageCount: 1, importedAt: '2026-12-18T10:00:00.000Z' } },
  };
  // The sheet is named in the text; the loose "id appears anywhere" rule is what is relied on.
  await write(path.join(folder, 'project.json'), `${serializeProjectFile({ ...file, doc: doc as ProjectFile['doc'] })}\n${KEPT_SHEET}`);
  await write(path.join(folder, 'sources', `${KEPT_SOURCE}.pdf`), pdfBytes(100));
  await write(path.join(folder, 'sources', `${ORPHAN_SOURCE}.pdf`), pdfBytes(5000));
  await write(path.join(folder, 'thumbs', `${KEPT_SHEET}.png`), PNG_BYTES);
  await write(path.join(folder, 'thumbs', `${ORPHAN_SHEET}.png`), PNG_BYTES);
  const rescueDir = path.join(r.base, 'rescue');
  await nodeFs.mkdir(rescueDir, { recursive: true });
  const removedFiles: string[] = [];
  const options = (extra: Partial<SweepOptions> = {}): SweepOptions => ({
    libraryDir: r.root,
    folderPath: folder,
    folderName: 'Job',
    guard: r.guard,
    log: r.log,
    rescueDir,
    maxReferenceBytes: 64 * 1024 * 1024,
    protectedNames: { sources: [], thumbs: [] },
    importRunning: () => false,
    remove: async (f) => {
      removedFiles.push(f);
      await nodeFs.unlink(f);
    },
    ...extra,
  });
  return { r, folder, rescueDir, options, removedFiles };
}

const list = async (dir: string): Promise<string[]> => (await nodeFs.readdir(dir)).sort();

describe('the clean-up when a project opens', () => {
  it('removes the files nothing names, keeps the ones project.json names, and logs each removal', async () => {
    const { r, folder, options } = await setUp();
    const result = await sweepUnreferenced(options());
    expect(result).toEqual({ removed: [`sources/${ORPHAN_SOURCE}.pdf`, `thumbs/${ORPHAN_SHEET}.png`] });
    expect(await list(path.join(folder, 'sources'))).toEqual([`${KEPT_SOURCE}.pdf`]);
    expect(await list(path.join(folder, 'thumbs'))).toEqual([`${KEPT_SHEET}.png`]);
    expect(r.lines.filter((l) => l.includes('clean-up of "Job": removed'))).toEqual([
      `info clean-up of "Job": removed sources/${ORPHAN_SOURCE}.pdf (5000 bytes), which no project file, backup or rescue copy names`,
      `info clean-up of "Job": removed thumbs/${ORPHAN_SHEET}.png (16 bytes), which no project file, backup or rescue copy names`,
    ]);
  });

  it('keeps what .bak, a set-aside or conflict file, a backup or a rescue copy of this project names', async () => {
    for (const where of ['project.json.bak', 'project.unreadable-20261218T100000Z.json', 'project.conflict-20261218T100000Z.json', 'backups/project-20261218T100000Z-opened.json', 'rescue']) {
      const { folder, rescueDir, options } = await setUp();
      const text = `{"anything": "${ORPHAN_SOURCE}.pdf ${ORPHAN_SHEET}"}`;
      if (where === 'rescue') await write(path.join(rescueDir, 'Job-20261218T100000Z.json'), text);
      else await write(path.join(folder, where), text);
      const result = await sweepUnreferenced(options());
      expect(result.removed, where).toEqual([]);
    }
  });

  it('a rescue copy of ANOTHER project does not protect anything here', async () => {
    const { rescueDir, options } = await setUp();
    await write(path.join(rescueDir, 'Other-20261218T100000Z.json'), `${ORPHAN_SOURCE} ${ORPHAN_SHEET}`);
    expect((await sweepUnreferenced(options())).removed).toHaveLength(2);
  });

  it('leaves files younger than a minute, files of this run that no save has named, and names that are not the program\'s', async () => {
    const { folder, options } = await setUp();
    await write(path.join(folder, 'sources', 'Snewcopy0001.pdf'), pdfBytes(10), false);
    await write(path.join(folder, 'sources', 'my notes.pdf'), 'x');
    await write(path.join(folder, 'sources', 'Sbadext00001.exe'), 'x');
    await write(path.join(folder, 'sources', '.Sorphansrc01-1-abc.tmp'), 'x');
    await write(path.join(folder, 'thumbs', 'readme.txt'), 'x');
    await nodeFs.mkdir(path.join(folder, 'sources', 'Sfolder00001.pdf'));
    const result = await sweepUnreferenced(options({ protectedNames: { sources: [`${ORPHAN_SOURCE}.pdf`], thumbs: [`${ORPHAN_SHEET}.png`] } }));
    expect(result.removed).toEqual([]);
    expect(await list(path.join(folder, 'sources'))).toEqual(['.Sorphansrc01-1-abc.tmp', 'Sbadext00001.exe', 'Sfolder00001.pdf', `${KEPT_SOURCE}.pdf`, 'Snewcopy0001.pdf', 'my notes.pdf', `${ORPHAN_SOURCE}.pdf`].sort());
  });

  it('does nothing while an import is running, and stops when one starts in the middle', async () => {
    const { folder, r, options } = await setUp();
    expect(await sweepUnreferenced(options({ importRunning: () => true }))).toEqual({ removed: [], stopped: 'drawings are being added' });
    let calls = 0;
    // Running from the second question on: the first removal is allowed, then it stops.
    const result = await sweepUnreferenced(options({ importRunning: () => ++calls > 2 }));
    expect(result).toEqual({ removed: [`sources/${ORPHAN_SOURCE}.pdf`], stopped: 'drawings are being added' });
    expect(await list(path.join(folder, 'thumbs'))).toEqual([`${KEPT_SHEET}.png`, `${ORPHAN_SHEET}.png`].sort());
    expect(r.lines).toContain('info clean-up of "Job" stopped: drawings are being added');
  });

  it('removes nothing when a reference file cannot be read or is larger than the program reads', async () => {
    const { folder, options } = await setUp();
    await write(path.join(folder, 'project.json.bak'), 'x'.repeat(2000));
    expect(await sweepUnreferenced(options({ maxReferenceBytes: 1000 }))).toMatchObject({ removed: [], stopped: expect.stringMatching(/is larger than the program reads$/) as unknown });
    await nodeFs.rm(path.join(folder, 'project.json.bak'));
    await nodeFs.mkdir(path.join(folder, 'backups'), { recursive: true });
    await nodeFs.writeFile(path.join(folder, 'backups', 'x.json'), '{}');
    await nodeFs.chmod(path.join(folder, 'backups', 'x.json'), 0o000);
    // Root can read anything (the build container): only checked where permissions bite.
    const canRead = await nodeFs
      .readFile(path.join(folder, 'backups', 'x.json'))
      .then(() => true)
      .catch(() => false);
    if (!canRead) expect(await sweepUnreferenced(options())).toMatchObject({ removed: [], stopped: expect.stringMatching(/could not be read/) as unknown });
    await nodeFs.chmod(path.join(folder, 'backups', 'x.json'), 0o644);
  });

  it('a file that cannot be removed stays, and the rest goes on', async () => {
    const { r, folder, options } = await setUp();
    const result = await sweepUnreferenced(
      options({
        remove: (f) => (f.endsWith('.pdf') ? Promise.reject(Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' })) : nodeFs.unlink(f)),
      }),
    );
    expect(result.removed).toEqual([`thumbs/${ORPHAN_SHEET}.png`]);
    expect(await list(path.join(folder, 'sources'))).toContain(`${ORPHAN_SOURCE}.pdf`);
    expect(r.lines.some((l) => l.startsWith(`warn clean-up of "Job": sources/${ORPHAN_SOURCE}.pdf was left in place`))).toBe(true);
  });

  it('never follows a link out of the project, and never touches a folder that leads elsewhere', async () => {
    const { r, folder, options } = await setUp();
    const outside = path.join(r.base, 'outside');
    await write(path.join(outside, `${ORPHAN_SHEET}.png`), PNG_BYTES);
    await nodeFs.rm(path.join(folder, 'thumbs'), { recursive: true });
    await nodeFs.symlink(outside, path.join(folder, 'thumbs'), process.platform === 'win32' ? 'junction' : 'dir');
    await nodeFs.symlink(path.join(outside, `${ORPHAN_SHEET}.png`), path.join(folder, 'sources', 'Slinked00001.pdf'));
    const result = await sweepUnreferenced(options());
    expect(result.removed).toEqual([`sources/${ORPHAN_SOURCE}.pdf`]);
    expect(await list(outside)).toEqual([`${ORPHAN_SHEET}.png`]);
  });
});
