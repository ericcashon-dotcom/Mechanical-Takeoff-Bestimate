import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { tmpDir } from '../../../scripts/paths.mjs';
import { CURRENT_SCHEMA_VERSION, parseProjectFile, projectFolderName, serializeProjectFile } from '../../../src/core/index';
import type { ProjectDoc, ProjectFile } from '../../../src/core/index';
import type { AtomicFs, AtomicSaveOptions } from '../../../src/main/atomicSave';
import { Refused } from '../../../src/main/errors';
import { createHandleTable } from '../../../src/main/handles';
import { caseClash, createLibrary, saveFailureCause, tooLargeCause } from '../../../src/main/library';
import type { Library } from '../../../src/main/library';
import type { Logger } from '../../../src/main/log';
import { createRealPathGuard, segmentProblem } from '../../../src/main/pathGuard';
import { createRescueWriter, rescueFileName, utcStamp } from '../../../src/main/rescue';
import { createKeyedQueue } from '../../../src/main/saveQueue';
import type { ProjectHandle } from '../../../src/shared/ipc';

/**
 * The project library against real folders (docs/ARCHITECTURE.md section 7): listing,
 * creating, the strict open, and the save that never overlaps itself. Scratch folders go
 * under the checkout's temporary folder.
 */
const TMP = path.join(tmpDir, `unit-library-${String(process.pid)}`);
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

interface Rig {
  readonly root: string;
  readonly library: Library;
  readonly lines: string[];
  /** A second library on the same folder: the next run of the program. */
  nextRun(): Library;
}

let rigCounter = 0;
async function rig(extra: { saveOptions?: AtomicSaveOptions; maxProjectFileBytes?: number; rescue?: boolean } = {}): Promise<Rig> {
  const root = path.join(TMP, `lib-${String(++rigCounter)}`, 'Projects');
  await nodeFs.mkdir(path.dirname(root), { recursive: true });
  const lines: string[] = [];
  const log: Logger = {
    log: (level, source, message) => void lines.push(`${level} ${source} ${message}`),
    debug: (m) => void lines.push(`debug ${m}`),
    info: (m) => void lines.push(`info ${m}`),
    warn: (m) => void lines.push(`warn ${m}`),
    error: (m) => void lines.push(`error ${m}`),
    file: '',
  };
  let tick = 0;
  const { rescue: withRescue, ...options } = extra;
  // The settings folder of this run is the folder above the projects folder.
  const rescue = withRescue === true ? createRescueWriter({ root: path.dirname(root), guard: createRealPathGuard(), log }) : undefined;
  const make = (): Library =>
    createLibrary({
      libraryDir: root,
      appVersion: '0.1.0',
      log,
      guard: createRealPathGuard(),
      handles: createHandleTable(),
      queue: createKeyedQueue(),
      // Each call is one second later than the one before, so "newest first" is decided.
      now: () => new Date(Date.UTC(2026, 11, 18, 10, 0, tick++)),
      ...options,
      ...(rescue !== undefined ? { rescue } : {}),
    });
  return { root, library: make(), lines, nextRun: make };
}

/** Every file below `dir` with its bytes and modification time: what "nothing was written" is checked against. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const dirent of await nodeFs.readdir(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(dirent.parentPath, dirent.name);
    const rel = path.relative(dir, full).split(path.sep).join('/');
    if (dirent.isSymbolicLink()) out[rel] = 'link';
    else if (dirent.isDirectory()) out[`${rel}/`] = 'folder';
    else {
      const stat = await nodeFs.stat(full);
      out[rel] = `${String(stat.mtimeMs)} ${(await nodeFs.readFile(full)).toString('base64')}`;
    }
  }
  return out;
}

async function readProject(root: string, folder: string): Promise<ProjectFile> {
  const parsed = parseProjectFile(await nodeFs.readFile(path.join(root, folder, 'project.json'), 'utf8'));
  if (!parsed.ok) throw new Error(`project.json does not read ok: ${parsed.code}`);
  return parsed.file;
}

function withJobNumber(file: ProjectFile, jobNumber: string): ProjectFile {
  return { ...file, doc: { ...file.doc, info: { ...file.doc.info, jobNumber } } };
}

async function loaded(library: Library, handle: ProjectHandle): Promise<ProjectFile> {
  const result = await library.load(handle);
  if (!result.ok) throw new Error(`load was refused: ${result.problem}`);
  return result.file;
}

/** The value, or a failed test when it is missing. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('a value the test needs is missing');
  return value;
}

const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

describe('library.list', () => {
  it('creates the projects folder when it is missing and lists nothing', async () => {
    const { root, library } = await rig();
    await expect(library.list()).resolves.toEqual([]);
    expect((await nodeFs.stat(root)).isDirectory()).toBe(true);
  });

  it('lists the folders that hold project.json, newest save first, and leaves everything else alone', async () => {
    const { root, library, nextRun } = await rig();
    const first = await library.create({ name: 'Older job', jobNumber: 'J-1' });
    const second = await library.create({ name: 'Newer job', jobNumber: '' });
    await nodeFs.mkdir(path.join(root, 'Empty folder'));
    await nodeFs.mkdir(path.join(root, '.hidden'));
    await nodeFs.writeFile(path.join(root, '.hidden', 'project.json'), 'x');
    await nodeFs.mkdir(path.join(root, 'Archive'));
    await nodeFs.copyFile(path.join(root, 'Older job', 'project.json'), path.join(root, 'Archive', 'project.json'));
    await nodeFs.writeFile(path.join(root, 'notes.txt'), 'a file in the root');
    await nodeFs.mkdir(path.join(root, 'Damaged'));
    await nodeFs.writeFile(path.join(root, 'Damaged', 'project.json'), '{ not json');
    // A link to a folder outside the root is not listed (its project could not be saved).
    const outside = path.join(path.dirname(root), 'outside');
    await nodeFs.mkdir(outside);
    await nodeFs.copyFile(path.join(root, 'Older job', 'project.json'), path.join(outside, 'project.json'));
    await nodeFs.symlink(outside, path.join(root, 'Linked'), dirLinkType);

    const before = await snapshot(root);
    const list = await library.list();
    expect(list.map((p) => [p.folderName, p.status])).toEqual([
      ['Newer job', 'opens'],
      ['Older job', 'opens'],
      ['Damaged', 'cannot-open'],
    ]);
    expect(list[0]).toEqual({ handle: second, folderName: 'Newer job', status: 'opens', name: 'Newer job', jobNumber: '', sheetCount: 0, savedAt: '2026-12-18T10:00:01.000Z' });
    expect(list[1]).toMatchObject({ handle: first, name: 'Older job', jobNumber: 'J-1', savedAt: '2026-12-18T10:00:00.000Z' });
    expect(list[2]).toEqual({ handle: list[2]?.handle, folderName: 'Damaged', status: 'cannot-open', problem: 'the project file is damaged and cannot be read' });
    // Listing writes nothing.
    expect(await snapshot(root)).toEqual(before);
    // The same folder keeps its handle for the run; the next run issues new ones.
    expect((await library.list()).map((p) => p.handle)).toEqual(list.map((p) => p.handle));
    const later = await nextRun().list();
    expect(later.map((p) => p.folderName)).toEqual(['Newer job', 'Older job', 'Damaged']);
    for (const p of later) expect(list.map((q) => q.handle)).not.toContain(p.handle);
    // No summary carries a path.
    expect(JSON.stringify(list)).not.toContain(path.dirname(root));
  });
});

describe('library.create', () => {
  it('makes a folder named by the core, with project.json as its only file', async () => {
    const { root, library, lines } = await rig();
    const handle = await library.create({ name: 'North Wing: Level 2?', jobNumber: 'J-22' });
    expect(handle).toMatch(/^ph_[0-9a-f]{32}$/);
    const expectedFolder = projectFolderName('North Wing: Level 2?', []);
    expect(await nodeFs.readdir(root)).toEqual([expectedFolder]);
    expect(await nodeFs.readdir(path.join(root, expectedFolder))).toEqual(['project.json']);
    const file = await readProject(root, expectedFolder);
    expect(file.doc.info.name).toBe('North Wing: Level 2?');
    expect(file.doc.info.jobNumber).toBe('J-22');
    expect(file.appVersion).toBe('0.1.0');
    expect(file.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(file.doc.sheetOrder).toEqual([]);
    // What is on disk is exactly what the core serializes.
    expect(await nodeFs.readFile(path.join(root, expectedFolder, 'project.json'), 'utf8')).toBe(serializeProjectFile(file));
    expect(lines).toContain(`info project created in folder "${expectedFolder}"`);
  });

  it('gives every project its own folder, also for names Windows cannot use and for the same name at once', async () => {
    const { root, library } = await rig();
    await nodeFs.writeFile(path.join(root.replace(/Projects$/, ''), 'marker'), '');
    await library.list();
    await nodeFs.writeFile(path.join(root, 'Shop'), 'a FILE with the wanted name');
    const names = ['CON', 'nul.txt', '..', '../../escape', 'a/b\\c', 'trailing dot.', '  spaced  ', 'Shop', 'x'.repeat(200)];
    for (const name of names) await library.create({ name, jobNumber: '' });
    // Five at once with one name: none may share a folder with another.
    await Promise.all(Array.from({ length: 5 }, () => library.create({ name: 'Same name', jobNumber: '' })));

    const folders = (await nodeFs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    expect(folders).toHaveLength(names.length + 5);
    expect(new Set(folders.map((f) => f.toLowerCase())).size).toBe(folders.length);
    for (const folder of folders) {
      expect(segmentProblem(folder), folder).toBeNull();
      expect((await readProject(root, folder)).doc.info.name.length).toBeGreaterThan(0);
    }
    // Nothing escaped the root, and the file that had a wanted name is untouched.
    expect((await nodeFs.readdir(path.dirname(root))).sort()).toEqual(['Projects', 'marker']);
    expect(await nodeFs.readFile(path.join(root, 'Shop'), 'utf8')).toBe('a FILE with the wanted name');
    expect((await library.list()).filter((p) => p.name === 'Same name')).toHaveLength(5);
  });

  it('refuses details the core refuses, and makes no folder', async () => {
    const { root, library } = await rig();
    await expect(library.create({ name: '   ', jobNumber: '' })).rejects.toBeInstanceOf(Refused);
    expect(await nodeFs.readdir(root)).toEqual([]);
  });
});

describe('project.load is the strict open', () => {
  const good = async (r: Rig): Promise<string> => {
    await r.library.create({ name: 'Template', jobNumber: '' });
    const text = await nodeFs.readFile(path.join(r.root, 'Template', 'project.json'), 'utf8');
    await nodeFs.rm(path.join(r.root, 'Template'), { recursive: true });
    return text;
  };

  const cases: { name: string; content: (goodText: string) => string | null; status: string; problem: RegExp; maxBytes?: number }[] = [
    { name: 'a file that is not JSON', content: () => '{"format": "pipe-takeoff', status: 'unreadable', problem: /^the project file is damaged and cannot be read$/ },
    { name: 'an empty file', content: () => '', status: 'unreadable', problem: /^the project file is damaged and cannot be read$/ },
    { name: 'JSON that is not a project', content: () => '{"hello":"world"}', status: 'unreadable', problem: /^the file is not a Pipe Takeoff project$/ },
    {
      name: 'a file from a newer version',
      content: (text) => JSON.stringify({ ...(JSON.parse(text) as object), schemaVersion: CURRENT_SCHEMA_VERSION + 1, appVersion: '9.9.9' }),
      status: 'newer-version',
      problem: /^it was saved by a newer version of Pipe Takeoff$/,
    },
    {
      name: 'a project file whose content breaks a rule',
      content: (text) => {
        const file = JSON.parse(text) as { doc: { sheetOrder: unknown } };
        file.doc.sheetOrder = 'not a list';
        return JSON.stringify(file);
      },
      status: 'unreadable',
      problem: /^the project file has a problem \(.+\)$/,
    },
    { name: 'a file above the size cap', content: (text) => text + ' '.repeat(5000), status: 'unreadable', problem: /^the project file is too large to be a Pipe Takeoff project$/, maxBytes: 4096 },
    { name: 'a project file that vanished after it was listed', content: () => null, status: 'unreadable', problem: /^the project file is missing$/ },
  ];

  it.each(cases)('refuses $name, leaves the folder exactly as it was, and never lets it be saved over', async ({ content, status, problem, maxBytes }) => {
    const r = await rig(maxBytes !== undefined ? { maxProjectFileBytes: maxBytes } : {});
    const goodText = await good(r);
    const folder = path.join(r.root, 'Job');
    await nodeFs.mkdir(folder);
    // Listed while it is still fine, so that there is a handle whatever happens next.
    await nodeFs.writeFile(path.join(folder, 'project.json'), goodText);
    const [summary] = await r.library.list();
    const handle = must(summary).handle;

    // A good previous save, a stale temp file and a source file sit beside it: the strict
    // open must not fall back to the first, clean up the second or touch the third.
    const bad = content(goodText);
    if (bad === null) await nodeFs.rm(path.join(folder, 'project.json'));
    else await nodeFs.writeFile(path.join(folder, 'project.json'), bad);
    await nodeFs.writeFile(path.join(folder, 'project.json.bak'), goodText);
    const stale = path.join(folder, '.project.json.new-1-abcdef.tmp');
    await nodeFs.writeFile(stale, 'half a save');
    const old = new Date(Date.now() - 10 * 60_000);
    await nodeFs.utimes(stale, old, old);
    await nodeFs.mkdir(path.join(folder, 'sources'));
    await nodeFs.writeFile(path.join(folder, 'sources', 'abcdefghjkmn.pdf'), '%PDF-1.7');

    const before = await snapshot(r.root);
    const result = await r.library.load(handle);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(status);
    expect(result.problem).toMatch(problem);
    expect(result.problem).not.toContain(r.root);
    expect(await snapshot(r.root)).toEqual(before);

    // Not opened, so not saved over: refused before anything is written.
    const goodFile = parseProjectFile(goodText);
    if (!goodFile.ok) throw new Error('the template must read ok');
    await expect(r.library.save(handle, goodFile.file)).rejects.toBeInstanceOf(Refused);
    expect(await snapshot(r.root)).toEqual(before);
    expect(r.lines.some((line) => line.startsWith('warn open refused for "Job"'))).toBe(true);
  });

  it('opens a good project, reports where it was read from, and only then clears old temp files', async () => {
    const r = await rig();
    await r.library.create({ name: 'Job', jobNumber: 'J-7' });
    const folder = path.join(r.root, 'Job');
    const stale = path.join(folder, '.project.json.new-1-abcdef.tmp');
    const fresh = path.join(folder, '.project.json.new-2-abcdef.tmp');
    await nodeFs.writeFile(stale, 'x');
    await nodeFs.writeFile(fresh, 'y');
    const old = new Date(Date.now() - 10 * 60_000);
    await nodeFs.utimes(stale, old, old);

    const run2 = r.nextRun();
    const [summary] = await run2.list();
    const result = await run2.load(must(summary).handle);
    expect(result).toMatchObject({ ok: true, openedFrom: 'project' });
    expect(result.ok && result.file.doc.info.jobNumber).toBe('J-7');
    expect((await nodeFs.readdir(folder)).sort()).toEqual(['.project.json.new-2-abcdef.tmp', 'project.json']);
  });

  it('a project that was open and is then refused can no longer be saved over', async () => {
    // Opened fine, back to Home, the file is replaced meanwhile (a sync client, another
    // computer, a newer version), the next open is refused: from then on the handle must
    // not write, or the slice could write over a file it refused (section 7, Opening).
    const r = await rig();
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    expect(await r.library.save(handle, file)).toEqual({ ok: true });

    const target = path.join(r.root, 'Job', 'project.json');
    const newer = JSON.stringify({ ...(JSON.parse(await nodeFs.readFile(target, 'utf8')) as object), schemaVersion: CURRENT_SCHEMA_VERSION + 1, appVersion: '9.9.9' });
    await nodeFs.writeFile(target, newer);
    const before = await snapshot(r.root);

    expect(await r.library.load(handle)).toMatchObject({ ok: false, status: 'newer-version' });
    await expect(r.library.save(handle, file)).rejects.toBeInstanceOf(Refused);
    expect(await snapshot(r.root)).toEqual(before);

    // Once the file reads ok again and is opened again, saving works again.
    await nodeFs.writeFile(target, serializeProjectFile(file));
    await loaded(r.library, handle);
    expect(await r.library.save(handle, file)).toEqual({ ok: true });
  });

  it('refuses a handle this run did not issue', async () => {
    const r = await rig();
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const otherRun = r.nextRun();
    await expect(otherRun.load(handle)).rejects.toBeInstanceOf(Refused);
    await expect(otherRun.save(handle, await readProject(r.root, 'Job'))).rejects.toBeInstanceOf(Refused);
    await expect(r.library.load(`ph_${'0'.repeat(32)}` as ProjectHandle)).rejects.toThrow(/not issued in this run/);
  });

  it('refuses a project whose folder was swapped for a link to somewhere else', async () => {
    const r = await rig();
    await r.library.create({ name: 'Job', jobNumber: '' });
    const run2 = r.nextRun();
    const [summary] = await run2.list();
    const outside = path.join(path.dirname(r.root), 'elsewhere');
    await nodeFs.rename(path.join(r.root, 'Job'), outside);
    await nodeFs.symlink(outside, path.join(r.root, 'Job'), dirLinkType);
    const before = await snapshot(outside);

    const result = await run2.load(must(summary).handle);
    expect(result).toEqual({ ok: false, status: 'unreadable', problem: 'its folder is no longer inside your projects folder' });
    await expect(run2.save(must(summary).handle, await readProject(path.dirname(r.root), 'elsewhere'))).rejects.toBeInstanceOf(Refused);
    expect(await snapshot(outside)).toEqual(before);
  });
});

describe('ids that differ only in capital letters', () => {
  const GOLDEN = path.join(__dirname, '..', '..', 'golden', 'v1', 'project.json');

  it('caseClash finds two sheets or two imported files whose ids differ only in case, and nothing else', () => {
    const doc = (sheets: string[], sources: string[]): ProjectDoc =>
      ({ sheets: Object.fromEntries(sheets.map((id) => [id, {}])), sources: Object.fromEntries(sources.map((id) => [id, {}])) }) as unknown as ProjectDoc;
    expect(caseClash(doc(['abcdefghjkmn', 'bbcdefghjkmn'], ['abcdefghjkmn']))).toBeNull();
    expect(caseClash(doc(['abcdefghjkmn', 'ABCDEFGHJKMN'], []))).toBe(
      'two sheets in it have ids that differ only in capital letters (abcdefghjkmn and ABCDEFGHJKMN), and Windows would keep them in one file',
    );
    expect(caseClash(doc([], ['xYz123456789', 'XyZ123456789']))).toBe(
      'two imported files in it have ids that differ only in capital letters (xYz123456789 and XyZ123456789), and Windows would keep them in one file',
    );
    // A sheet and a file may share an id in any case: they live in different folders.
    expect(caseClash(doc(['abcdefghjkmn'], ['ABCDEFGHJKMN']))).toBeNull();
  });

  it('the open refuses such a project, writes nothing, and it is not saved over; tiles are bound to open projects only', async () => {
    const r = await rig();
    const golden = await nodeFs.readFile(GOLDEN, 'utf8');
    const goldenId = (JSON.parse(golden) as { doc: { id: string } }).doc.id;
    // The golden file reads ok; the second sheet's id is made the first one's in other case.
    const clashing = golden.split('oR5GTXj2l7kM').join('z38MhRi6JKSK');
    const parsed = parseProjectFile(clashing);
    expect(parsed.ok).toBe(true);

    const quiet = (): void => undefined;
    const silent: Logger = { log: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet, file: '' };
    const handles = createHandleTable();
    const library = createLibrary({ libraryDir: r.root, appVersion: '0.1.0', log: silent, guard: createRealPathGuard(), handles, queue: createKeyedQueue() });
    await nodeFs.mkdir(path.join(r.root, 'Clash'), { recursive: true });
    await nodeFs.writeFile(path.join(r.root, 'Clash', 'project.json'), clashing);
    await nodeFs.mkdir(path.join(r.root, 'Fine'), { recursive: true });
    await nodeFs.writeFile(path.join(r.root, 'Fine', 'project.json'), golden);
    const listed = await library.list();
    const handleOf = (name: string): ProjectHandle => must(listed.find((p) => p.folderName === name)).handle;
    const before = await snapshot(path.join(r.root, 'Clash'));

    expect(await library.load(handleOf('Clash'))).toEqual({
      ok: false,
      status: 'unreadable',
      problem: 'two sheets in it have ids that differ only in capital letters (Z38mHRI6jksk and z38MhRi6JKSK), and Windows would keep them in one file',
    });
    if (!parsed.ok) throw new Error('unreachable');
    await expect(library.save(handleOf('Clash'), parsed.file)).rejects.toBeInstanceOf(Refused);
    expect(await snapshot(path.join(r.root, 'Clash'))).toEqual(before);

    // Tile calls name their project by its id: only an open project's id counts.
    expect(handles.isOpenProject(goldenId)).toBe(false);
    await loaded(library, handleOf('Fine'));
    expect(handles.isOpenProject(goldenId)).toBe(true);
    expect(handles.isOpenProject('abcdefghjkmn')).toBe(false);
    const created = await library.create({ name: 'New', jobNumber: '' });
    const createdId = (await readProject(r.root, 'New')).doc.id;
    expect(handles.resolve(created)?.projectId).toBe(createdId);
    expect(handles.isOpenProject(createdId)).toBe(true);
  });
});

describe('project.save', () => {
  it('writes what the core serializes and keeps the save before it as .bak', async () => {
    const r = await rig();
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const first = await loaded(r.library, handle);
    const firstText = await nodeFs.readFile(path.join(r.root, 'Job', 'project.json'), 'utf8');

    const second = withJobNumber(first, 'J-100');
    await expect(r.library.save(handle, second)).resolves.toEqual({ ok: true });
    expect(await nodeFs.readFile(path.join(r.root, 'Job', 'project.json'), 'utf8')).toBe(serializeProjectFile(second));
    expect(await nodeFs.readFile(path.join(r.root, 'Job', 'project.json.bak'), 'utf8')).toBe(firstText);
    expect((await nodeFs.readdir(path.join(r.root, 'Job'))).sort()).toEqual(['project.json', 'project.json.bak']);
  });

  it('writes nothing when the page sends a file that is not a valid project', async () => {
    const r = await rig();
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    const before = await snapshot(r.root);
    for (const broken of [{}, { ...file, format: 'something else' }, { ...file, doc: { ...file.doc, sheetOrder: ['abcdefghjkmn'] } }, { ...file, schemaVersion: CURRENT_SCHEMA_VERSION + 1 }]) {
      const result = await r.library.save(handle, broken as unknown as ProjectFile);
      expect(result).toMatchObject({ ok: false, kind: 'failed' });
      expect(!result.ok && result.cause).toMatch(/^the program made a project file that is not valid/);
    }
    expect(await snapshot(r.root)).toEqual(before);
  });

  it('reports a failed write with its cause, leaves the old file in place and no temp file behind', async () => {
    const full: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: (from, to) => (String(to).endsWith('project.json') ? Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })) : nodeFs.rename(from, to)),
    };
    let failing = false;
    const fs: AtomicFs = { ...full, rename: (from, to) => (failing ? full.rename(from, to) : nodeFs.rename(from, to)) };
    const r = await rig({ saveOptions: { fs } });
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    const beforeText = await nodeFs.readFile(path.join(r.root, 'Job', 'project.json'), 'utf8');

    failing = true;
    await expect(r.library.save(handle, withJobNumber(file, 'lost'))).resolves.toEqual({ ok: false, kind: 'failed', cause: 'disk full' });
    expect(await nodeFs.readFile(path.join(r.root, 'Job', 'project.json'), 'utf8')).toBe(beforeText);
    expect((await nodeFs.readdir(path.join(r.root, 'Job'))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(r.lines.some((line) => line.startsWith('error save failed for "Job"'))).toBe(true);

    // The failure does not block the next save.
    failing = false;
    await expect(r.library.save(handle, withJobNumber(file, 'kept'))).resolves.toEqual({ ok: true });
    expect((await readProject(r.root, 'Job')).doc.info.jobNumber).toBe('kept');
  });

  it('after a failed save, writes this session\'s work to the rescue folder and names the copy; a later failure of the same opening replaces it, a new opening gets its own', async () => {
    let failing = false;
    const fs: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: (from, to) => (failing && String(to).endsWith(`${path.sep}project.json`) ? Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })) : nodeFs.rename(from, to)),
    };
    const r = await rig({ saveOptions: { fs }, rescue: true });
    const rescueDir = path.join(path.dirname(r.root), 'rescue');
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    const before = await nodeFs.readFile(path.join(r.root, 'Job', 'project.json'), 'utf8');

    failing = true;
    const first = await r.library.save(handle, withJobNumber(file, 'one'));
    expect(first).toMatchObject({ ok: false, kind: 'failed', cause: 'disk full' });
    const name = !first.ok ? first.rescueName : undefined;
    // Named after the folder and the moment this opening began (the load), never a path.
    expect(name).toMatch(/^Job-20261218T1000\d\dZ\.json$/);
    expect(name).not.toContain(path.sep);
    const rescued = parseProjectFile(await nodeFs.readFile(path.join(rescueDir, must(name)), 'utf8'));
    expect(rescued.ok && rescued.file.doc.info.jobNumber).toBe('one');
    // The project file is untouched.
    expect(await nodeFs.readFile(path.join(r.root, 'Job', 'project.json'), 'utf8')).toBe(before);

    const second = await r.library.save(handle, withJobNumber(file, 'two'));
    expect(!second.ok && second.rescueName).toBe(name);
    const again = parseProjectFile(await nodeFs.readFile(path.join(rescueDir, must(name)), 'utf8'));
    expect(again.ok && again.file.doc.info.jobNumber).toBe('two');

    // Opened again: a new copy, and the first one stays.
    failing = false;
    await loaded(r.library, handle);
    failing = true;
    const third = await r.library.save(handle, withJobNumber(file, 'three'));
    const thirdName = !third.ok ? third.rescueName : undefined;
    expect(thirdName).toBeDefined();
    expect(thirdName).not.toBe(name);
    expect((await nodeFs.readdir(rescueDir)).sort()).toEqual([name, thirdName].sort());
    expect(r.lines.some((line) => line.startsWith('warn the work of this session in "Job" was written to the rescue copy'))).toBe(true);
  });

  it('a sharing violation that outlasts the retries is reported as retrying, with a rescue copy', async () => {
    const fs: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: (from, to) => (busy && String(to).endsWith(`${path.sep}project.json`) ? Promise.reject(Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' })) : nodeFs.rename(from, to)),
    };
    let busy = false;
    const r = await rig({ saveOptions: { fs, retries: 2, sleep: () => Promise.resolve() }, rescue: true });
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    busy = true;
    const result = await r.library.save(handle, withJobNumber(file, 'x'));
    expect(result).toMatchObject({ ok: false, kind: 'retrying', cause: 'file in use by another program, or Windows did not allow the change (EBUSY), retrying' });
    expect(!result.ok && result.rescueName).toMatch(/^Job-.*\.json$/);
  });

  it('a file the core refuses goes to the rescue folder as plain JSON, and nothing is written in the project', async () => {
    const r = await rig({ rescue: true });
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    const before = await snapshot(r.root);
    const broken = { ...file, doc: { ...file.doc, sheetOrder: ['abcdefghjkmn'] } };
    const result = await r.library.save(handle, broken);
    expect(result).toMatchObject({ ok: false, kind: 'failed' });
    const name = !result.ok ? result.rescueName : undefined;
    expect(JSON.parse(await nodeFs.readFile(path.join(path.dirname(r.root), 'rescue', must(name)), 'utf8'))).toEqual(broken);
    expect(await snapshot(r.root)).toEqual(before);
  });

  it('refuses a save larger than the open would accept, with a plain cause; the project file stays and the work is rescued', async () => {
    const r = await rig({ maxProjectFileBytes: 4096, rescue: true });
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    const withNotes = (n: number): ProjectFile => ({ ...file, doc: { ...file.doc, info: { ...file.doc.info, notes: 'n'.repeat(n) } } });
    const base = Buffer.byteLength(serializeProjectFile(withNotes(0)));
    // Exactly at the limit it saves, and opens again.
    const atLimit = withNotes(4096 - base);
    expect(Buffer.byteLength(serializeProjectFile(atLimit))).toBe(4096);
    await expect(r.library.save(handle, atLimit)).resolves.toEqual({ ok: true });
    await loaded(r.library, handle);
    const before = await snapshot(r.root);
    // One byte more is refused before anything is written.
    const over = withNotes(4097 - base);
    const text = serializeProjectFile(over);
    const result = await r.library.save(handle, over);
    expect(result).toMatchObject({ ok: false, kind: 'failed', cause: tooLargeCause(4097, 4096) });
    expect(await snapshot(r.root)).toEqual(before);
    expect(await nodeFs.readFile(path.join(path.dirname(r.root), 'rescue', must(!result.ok ? result.rescueName : undefined)), 'utf8')).toBe(text);
    await loaded(r.library, handle);
  });

  it('the size limit is the one the open uses: 64 MB, and the cause reads in megabytes', () => {
    expect(tooLargeCause(70 * 1024 * 1024, 64 * 1024 * 1024)).toBe('the project file would be 70 MB, more than the 64 MB Pipe Takeoff can open again');
  });

  it('rescue names: the UTC stamp form of section 7, and nothing the path guard would refuse', () => {
    expect(utcStamp(new Date(Date.UTC(2026, 11, 18, 6, 45, 12, 345)))).toBe('20261218T064512Z');
    expect(rescueFileName('Job (2)', '20261218T064512Z')).toBe('Job (2)-20261218T064512Z.json');
    expect(rescueFileName('a/b', '20261218T064512Z')).toBeNull();
  });

  it('names the cause of a failed save in plain words', () => {
    const err = (code?: string): Error => Object.assign(new Error('x'), code !== undefined ? { code } : {});
    expect(saveFailureCause(err('ENOSPC'))).toBe('disk full');
    expect(saveFailureCause(err('EROFS'))).toBe('the disk is read-only');
    expect(saveFailureCause(err('ENAMETOOLONG'))).toBe('the folder path is too long');
    expect(saveFailureCause(err('ENOENT'))).toBe('the project folder is missing');
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) expect(saveFailureCause(err(code))).toBe(`file in use by another program, or Windows did not allow the change (${code}), retrying`);
    expect(saveFailureCause(err('EISDIR'))).toBe('something else is in the way of the project file (EISDIR)');
    expect(saveFailureCause(err('EIO'))).toBe('the file could not be written (EIO)');
    expect(saveFailureCause(err())).toBe('the file could not be written');
    expect(saveFailureCause('text')).toBe('the file could not be written');
  });

  it('never overlaps: while the first save waits two seconds on a file in use, three more arrive, and they run one at a time in order', async () => {
    // The final rename onto project.json fails with EBUSY (what Windows reports while an
    // antivirus or sync program holds the file) until two seconds after its first attempt.
    // The save's own retry waits are real.
    const HOLD_MS = 2000;
    let armed = false;
    let heldSince: number | null = null;
    let busyAnswers = 0;
    const events: string[] = [];
    let inFlight = 0;
    let mostInFlight = 0;
    const fs: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: async (from, to) => {
        if (armed && String(to).endsWith(`${path.sep}project.json`)) {
          heldSince ??= Date.now();
          if (Date.now() - heldSince < HOLD_MS) {
            busyAnswers += 1;
            throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
          }
        }
        return nodeFs.rename(from, to);
      },
    };
    const r = await rig({
      saveOptions: {
        fs,
        onStage: (stage) => {
          if (stage === 'write-temp') {
            inFlight += 1;
            mostInFlight = Math.max(mostInFlight, inFlight);
            events.push('start');
          } else if (stage === 'done') {
            inFlight -= 1;
            events.push('end');
          }
        },
      },
    });
    const handle = await r.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(r.library, handle);
    events.length = 0;
    mostInFlight = 0;

    armed = true;
    const started = Date.now();
    const saves = [r.library.save(handle, withJobNumber(file, 'save 1'))];
    // Three more arrive while the first is held: at 300, 600 and 900 ms.
    for (const n of [2, 3, 4]) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(inFlight, 'the first save is still in flight').toBe(1);
      saves.push(r.library.save(handle, withJobNumber(file, `save ${String(n)}`)));
    }
    const results = await Promise.all(saves);
    const elapsed = Date.now() - started;

    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    expect(busyAnswers).toBeGreaterThanOrEqual(3);
    expect(elapsed).toBeGreaterThanOrEqual(HOLD_MS);
    // Never two at once, and each began only after the one before had finished.
    expect(mostInFlight).toBe(1);
    expect(events).toEqual(['start', 'end', 'start', 'end', 'start', 'end', 'start', 'end']);
    // The file ends as the newest save; the previous save is the one before it.
    expect((await readProject(r.root, 'Job')).doc.info.jobNumber).toBe('save 4');
    const bak = parseProjectFile(await nodeFs.readFile(path.join(r.root, 'Job', 'project.json.bak'), 'utf8'));
    expect(bak.ok && bak.file.doc.info.jobNumber).toBe('save 3');
    expect((await nodeFs.readdir(path.join(r.root, 'Job'))).sort()).toEqual(['project.json', 'project.json.bak']);
  });

  it('saves to two different projects do not wait for each other', async () => {
    // The final rename of project A is held until the test lets it go.
    const gate: { hold: boolean; release: () => void; opened: Promise<void> } = { hold: false, release: () => undefined, opened: Promise.resolve() };
    gate.opened = new Promise<void>((resolve) => (gate.release = resolve));
    const fs: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: async (from, to) => {
        if (gate.hold && String(to).endsWith(path.join('A', 'project.json'))) await gate.opened;
        return nodeFs.rename(from, to);
      },
    };
    const r = await rig({ saveOptions: { fs } });
    const a = await r.library.create({ name: 'A', jobNumber: '' });
    const b = await r.library.create({ name: 'B', jobNumber: '' });
    const fileA = await loaded(r.library, a);
    const fileB = await loaded(r.library, b);
    gate.hold = true;
    let aDone = false;
    const saveA = r.library.save(a, withJobNumber(fileA, 'a')).then((result) => {
      aDone = true;
      return result;
    });
    await expect(r.library.save(b, withJobNumber(fileB, 'b'))).resolves.toEqual({ ok: true });
    expect(aDone).toBe(false);
    gate.release();
    await expect(saveA).resolves.toEqual({ ok: true });
  });
});
