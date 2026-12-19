import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { CURRENT_SCHEMA_VERSION, parseProjectFile, projectFolderName, serializeProjectFile } from '../../../src/core/index';
import type { ProjectFile } from '../../../src/core/index';
import { createBrowserPlatform } from '../../../src/platform/browser';
import type { BrowserStartup } from '../../../src/platform/browser';
import { NotImplementedInThisStage, PlatformError, SourceMissingError } from '../../../src/platform/types';
import type { PickedFile, Platform, ProjectHandle, TileKey } from '../../../src/platform/types';

/**
 * The browser backend (tests and previews): it must follow the rules of the Electron one,
 * so that a test passing here says something about the product. The same cases are in
 * tests/unit/main/library.spec.ts and ipcHandlers.spec.ts for the Electron side.
 */
function start(): BrowserStartup & { lines: string[] } {
  const lines: string[] = [];
  let tick = 0;
  let n = 0;
  const startup = createBrowserPlatform({
    appVersion: '0.1.0',
    now: () => new Date(Date.UTC(2026, 11, 18, 10, 0, tick++)),
    randomHex: () => (++n).toString(16).padStart(32, '0'),
    logSink: (level, message) => void lines.push(`${level} ${message}`),
  });
  return { ...startup, lines };
}

const withJobNumber = (file: ProjectFile, jobNumber: string): ProjectFile => ({ ...file, doc: { ...file.doc, info: { ...file.doc.info, jobNumber } } });

async function loaded(platform: Platform, handle: ProjectHandle): Promise<ProjectFile> {
  const result = await platform.project.load(handle);
  if (!result.ok) throw new Error(`load refused: ${result.problem}`);
  return result.file;
}

async function refusal(promise: Promise<unknown>): Promise<PlatformError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof PlatformError) return err;
    throw err;
  }
  throw new Error('the call was not refused');
}

describe('library', () => {
  it('starts empty and says what kind of backend it is', async () => {
    const { platform, store } = start();
    expect(platform.kind).toBe('browser');
    expect(platform.appVersion).toBe('0.1.0');
    await expect(platform.library.list()).resolves.toEqual([]);
    expect(store.folderNames()).toEqual([]);
    await expect(platform.shell.startupNotice()).resolves.toBeNull();
  });

  it('creates a project the way the program does: the core names the folder and writes the file', async () => {
    const { platform, store } = start();
    const handle = await platform.library.create({ name: 'North Wing: Level 2?', jobNumber: 'J-22' });
    expect(handle).toMatch(/^ph_[0-9a-f]{32}$/);
    const folder = projectFolderName('North Wing: Level 2?', []);
    expect(store.folderNames()).toEqual([folder]);
    const text = store.readText(folder);
    const parsed = parseProjectFile(text ?? '');
    expect(parsed.ok && parsed.file.doc.info).toMatchObject({ name: 'North Wing: Level 2?', jobNumber: 'J-22' });
    expect(parsed.ok && serializeProjectFile(parsed.file)).toBe(text);
    expect(parsed.ok && parsed.file.appVersion).toBe('0.1.0');

    // The same name again gets its own folder.
    await platform.library.create({ name: 'North Wing: Level 2?', jobNumber: '' });
    expect(new Set(store.folderNames().map((f) => f.toLowerCase())).size).toBe(2);
  });

  it('lists newest save first, projects that cannot be opened last, and skips a folder without a project file', async () => {
    const { platform, store } = start();
    const older = await platform.library.create({ name: 'Older', jobNumber: '' });
    const newer = await platform.library.create({ name: 'Newer', jobNumber: 'J-2' });
    store.writeText('Damaged', '{ not json');
    const list = await platform.library.list();
    expect(list.map((p) => [p.folderName, p.status])).toEqual([
      ['Newer', 'opens'],
      ['Older', 'opens'],
      ['Damaged', 'cannot-open'],
    ]);
    expect(list[0]).toEqual({ handle: newer, folderName: 'Newer', status: 'opens', name: 'Newer', jobNumber: 'J-2', sheetCount: 0, savedAt: '2026-12-18T10:00:01.000Z' });
    expect(list[1]?.handle).toBe(older);
    expect(list[2]?.problem).toBe('the project file is damaged and cannot be read');
    // Handles are stable for the run.
    expect((await platform.library.list()).map((p) => p.handle)).toEqual(list.map((p) => p.handle));
  });

  it('refuses the same malformed requests as main', async () => {
    const { platform, store } = start();
    for (const bad of [{ name: '   ', jobNumber: '' }, { name: 'x' }, { name: 'x', jobNumber: '', folder: '../x' }, 'x', null]) {
      const err = await refusal(platform.library.create(bad as never));
      expect(err.code).toBe('refused');
    }
    expect(store.folderNames()).toEqual([]);
  });
});

describe('project.load is the strict open', () => {
  it.each([
    ['a file that is not JSON', () => '{"format":', 'unreadable', 'the project file is damaged and cannot be read'],
    ['JSON that is not a project', () => '{"hello":1}', 'unreadable', 'the file is not a Pipe Takeoff project'],
    ['a file from a newer version', (good: string) => JSON.stringify({ ...(JSON.parse(good) as object), schemaVersion: CURRENT_SCHEMA_VERSION + 1 }), 'newer-version', 'it was saved by a newer version of Pipe Takeoff'],
  ] as const)('refuses %s, leaves it as it is, and never lets it be saved over', async (_what, content, status, problem) => {
    const { platform, store } = start();
    const template = await platform.library.create({ name: 'Template', jobNumber: '' });
    const good = store.readText('Template') ?? '';
    const goodFile = await loaded(platform, template);
    const bad = content(good);
    store.writeText('Job', bad);
    const job = (await platform.library.list()).find((p) => p.folderName === 'Job');
    if (job === undefined) throw new Error('the folder was not listed');
    const { handle } = job;

    const result = await platform.project.load(handle);
    expect(result).toMatchObject({ ok: false, status, problem });
    expect(store.readText('Job')).toBe(bad);
    const err = await refusal(platform.project.save(handle, goodFile));
    expect(err.code).toBe('refused');
    expect(err.message).toContain('not created or opened in this run');
    expect(store.readText('Job')).toBe(bad);
  });

  it('a project that was open and is then refused can no longer be saved over (as in main)', async () => {
    const { platform, store } = start();
    const handle = await platform.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(platform, handle);
    const newer = JSON.stringify({ ...(JSON.parse(store.readText('Job') ?? '') as object), schemaVersion: CURRENT_SCHEMA_VERSION + 1 });
    store.writeText('Job', newer);

    expect(await platform.project.load(handle)).toMatchObject({ ok: false, status: 'newer-version' });
    expect((await refusal(platform.project.save(handle, file))).code).toBe('refused');
    expect(store.readText('Job')).toBe(newer);
  });

  it('refuses handles it did not issue, whatever they look like', async () => {
    const { platform } = start();
    const handle = await platform.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(platform, handle);
    for (const forged of [`ph_${'f'.repeat(32)}`, 'Job', '../Job', handle.toUpperCase(), `${handle}/..`, '', null, undefined, 5, {}]) {
      expect((await refusal(platform.project.load(forged as never))).code, JSON.stringify(forged)).toBe('refused');
      expect((await refusal(platform.project.save(forged as never, file))).code, JSON.stringify(forged)).toBe('refused');
    }
    // A handle of another run (another backend instance) means nothing here.
    const other = start();
    expect((await refusal(other.platform.project.load(handle))).message).toContain('not issued in this run');
  });
});

describe('project.save', () => {
  it('stores exactly what the core serializes, and refuses a file that is not valid without storing it', async () => {
    const { platform, store } = start();
    const handle = await platform.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(platform, handle);
    const next = withJobNumber(file, 'J-100');
    await expect(platform.project.save(handle, next)).resolves.toEqual({ ok: true });
    expect(store.readText('Job')).toBe(serializeProjectFile(next));

    const before = store.readText('Job');
    for (const broken of [{}, { ...file, format: 'other' }, { ...file, doc: { ...file.doc, sheetOrder: ['abcdefghjkmn'] } }]) {
      const result = await platform.project.save(handle, broken as unknown as ProjectFile);
      expect(result).toMatchObject({ ok: false, kind: 'failed' });
    }
    expect((await refusal(platform.project.save(handle, 'text' as never))).code).toBe('refused');
    expect(store.readText('Job')).toBe(before);
  });

  it('never overlaps: saves asked for at once are written one at a time, in order, and the newest is what stays', async () => {
    const { platform, store } = start();
    const handle = await platform.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(platform, handle);
    let most = 0;
    const seen: (string | undefined)[] = [];
    const watch = setInterval(() => (most = Math.max(most, store.savesInFlight())), 0);
    const saves = [1, 2, 3, 4, 5].map((n) =>
      platform.project.save(handle, withJobNumber(file, `save ${String(n)}`)).then((result) => {
        most = Math.max(most, store.savesInFlight());
        const parsed = parseProjectFile(store.readText('Job') ?? '');
        seen.push(parsed.ok ? parsed.file.doc.info.jobNumber : undefined);
        return result;
      }),
    );
    // All five are queued; at most one is being written.
    expect(store.savesInFlight()).toBeLessThanOrEqual(1);
    const results = await Promise.all(saves);
    clearInterval(watch);
    expect(results).toEqual(Array.from({ length: 5 }, () => ({ ok: true })));
    expect(most).toBe(1);
    expect(seen).toEqual(['save 1', 'save 2', 'save 3', 'save 4', 'save 5']);
    expect(store.savesInFlight()).toBe(0);
  });
});

describe('members built in a later stage', () => {
  it('throw the one clearly named error, naming the member, exactly as the Electron backend does', async () => {
    const { platform } = start();
    const h = await platform.library.create({ name: 'Job', jobNumber: '' });
    const set = { projectId: 'abcdefghjkmn', sheetId: 'abcdefghjkmn', recipeId: '0123456789abcdef' };
    const calls: Record<string, () => unknown> = {
      'library.reveal': () => platform.library.reveal(h),
      'library.location': () => platform.library.location(),
      "sources.pick('folder')": () => platform.sources.pick('folder'),
      'sources.fromDrop': () => platform.sources.fromDrop([]),
      'sources.hash': () => platform.sources.hash(h, 'abcdefghjkmn.pdf'),
      'tiles.retain': () => platform.tiles.retain(set),
      'tiles.release': () => platform.tiles.release(set),
    };
    for (const [member, call] of Object.entries(calls)) {
      let thrown: unknown = null;
      try {
        await call();
      } catch (err) {
        thrown = err;
      }
      expect(thrown, member).toBeInstanceOf(NotImplementedInThisStage);
      expect((thrown as NotImplementedInThisStage).member).toBe(member);
      expect((thrown as NotImplementedInThisStage).message).toBe(`${member} is not implemented in this stage`);
      expect((thrown as NotImplementedInThisStage).code).toBe('not-implemented');
    }
  });
});

/**
 * The slice's members. The same cases, against real folders, are in
 * tests/unit/main/sources.spec.ts, thumbs.spec.ts and tileStore.spec.ts.
 */
const ID = 'abcdefghjkmn';
const ID2 = 'Zyxwvu987654';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const TIFF = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);

function pdf(size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) % 256;
  out.set(new TextEncoder().encode('%PDF-1.7\n'));
  return out;
}

const fileOf = (name: string, bytes: Uint8Array): File => new File([bytes.slice()], name);
const sha256Node = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** A backend whose "dialog" returns what the test puts in `picks`. */
interface PickerRig extends BrowserStartup {
  readonly lines: string[];
  picks: File[];
  pickOne(file: File): Promise<PickedFile>;
}

function startWithPicker(firstNumber = 0): PickerRig {
  const lines: string[] = [];
  let n = firstNumber;
  let picks: File[] = [];
  const startup = createBrowserPlatform({
    appVersion: '0.1.0',
    randomHex: () => (++n).toString(16).padStart(32, '0'),
    logSink: (level, message) => void lines.push(`${level} ${message}`),
    pickFiles: () => Promise.resolve(picks),
  });
  return {
    ...startup,
    lines,
    get picks() {
      return picks;
    },
    set picks(files: File[]) {
      picks = files;
    },
    async pickOne(file) {
      picks = [file];
      const [picked] = await startup.platform.sources.pick('files');
      if (picked === undefined) throw new Error('the file was not picked');
      return picked;
    },
  };
}

describe('sources.pick and sources.add', () => {
  it('pick gives one token per file, with its name and size', async () => {
    const b = startWithPicker();
    b.picks = [fileOf('Bid Set.pdf', pdf(5000)), fileOf('M-101.pdf', pdf(700))];
    const picked = await b.platform.sources.pick('files');
    expect(picked).toEqual([
      { token: `pf_${'1'.padStart(32, '0')}`, name: 'Bid Set.pdf', byteLength: 5000 },
      { token: `pf_${'2'.padStart(32, '0')}`, name: 'M-101.pdf', byteLength: 700 },
    ]);
    b.picks = [];
    await expect(b.platform.sources.pick('files')).resolves.toEqual([]);
    expect((await refusal(b.platform.sources.pick('file' as never))).code).toBe('refused');
  });

  it('refuses a second dialog while one is open', async () => {
    const open: ((files: File[]) => void)[] = [];
    const { platform } = createBrowserPlatform({ appVersion: '0.1.0', pickFiles: () => new Promise<File[]>((resolve) => void open.push(resolve)) });
    const first = platform.sources.pick('files');
    expect((await refusal(platform.sources.pick('files'))).message).toBe('the Add files dialog is already open');
    await vi.waitFor(() => {
      expect(open).toHaveLength(1);
    });
    open[0]?.([]);
    await expect(first).resolves.toEqual([]);
  });

  it('add stores the bytes as <sourceId>.pdf and answers name, kind, size and SHA-256', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const small = new TextEncoder().encode('%PDF-1.7\npipe takeoff\n');
    const result = await b.platform.sources.add(handle, await b.pickOne(fileOf('whatever.PDF', small)), ID);
    // The digest was computed outside this program (sha256sum, Python's hashlib).
    expect(result).toEqual({ ok: true, file: `${ID}.pdf`, kind: 'pdf', byteLength: 22, sha256: '7c58d0abdae164e548ab622fc793a4f995ca59d0dc41b1eaeaa7838b5aead6b5' });
    expect(b.store.sourceNames('Job')).toEqual([`${ID}.pdf`]);
    expect(b.store.readSource('Job', `${ID}.pdf`)).toEqual(small);
    const big = pdf(3 * 1024 * 1024 + 17);
    const second = await b.platform.sources.add(handle, await b.pickOne(fileOf('big.pdf', big)), ID2);
    expect(second).toMatchObject({ ok: true, byteLength: big.length, sha256: 'c193c55735439d1987f11d2b2858a1aa37fac2e98534c67ba18057d47354800b' });
    expect(second.ok && second.sha256).toBe(sha256Node(big));
  });

  it.each([
    ['a PNG', 'scan.png', PNG],
    ['a JPEG', 'scan.jpg', JPEG],
    ['a TIFF', 'scan.tif', TIFF],
    ['a PNG that is called .pdf', 'really a png.pdf', PNG],
    ['text', 'notes.pdf', new TextEncoder().encode('just notes')],
    ['an empty file', 'empty.pdf', new Uint8Array(0)],
  ])('%s is refused as unsupported before anything is stored, with the words main uses', async (_what, name, bytes) => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    await expect(b.platform.sources.add(handle, await b.pickOne(fileOf(name, bytes)), ID)).resolves.toEqual({ ok: false, reason: 'unsupported', detail: 'This version can only add PDF files.' });
    expect(b.store.sourceNames('Job')).toEqual([]);
  });

  it('a PDF is a PDF whatever it is called', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    await expect(b.platform.sources.add(handle, await b.pickOne(fileOf('drawing.png', pdf(100))), ID)).resolves.toMatchObject({ ok: true, file: `${ID}.pdf`, kind: 'pdf' });
  });

  it('never replaces a stored source, also one that differs only in case or extension', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const first = pdf(300);
    await b.platform.sources.add(handle, await b.pickOne(fileOf('a.pdf', first)), ID);
    const again = await b.platform.sources.add(handle, await b.pickOne(fileOf('b.pdf', pdf(900))), ID);
    expect(again).toEqual({ ok: false, reason: 'could-not-copy', detail: 'a drawing file with this id is already in the project' });
    expect(b.store.readSource('Job', `${ID}.pdf`)).toEqual(first);
    b.store.writeSource('Job', `${ID2.toUpperCase()}.PNG`, PNG);
    await expect(b.platform.sources.add(handle, await b.pickOne(fileOf('c.pdf', pdf(100))), ID2)).resolves.toMatchObject({ ok: false, reason: 'could-not-copy' });
    // Two at the same moment: exactly one is kept.
    const [x, y] = await Promise.all([b.platform.sources.add(handle, await b.pickOne(fileOf('d.pdf', pdf(50))), 'qqqqqqqqqqqq'), b.platform.sources.add(handle, await b.pickOne(fileOf('e.pdf', pdf(60))), 'qqqqqqqqqqqq')]);
    expect([x.ok, y.ok].sort()).toEqual([false, true]);
  });

  it('a source id that is not in the id form: could-not-copy, logged, nothing stored', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const picked = await b.pickOne(fileOf('a.pdf', pdf(100)));
    for (const id of ['..', '../../Other job/sources/x', 'CON', `${ID}.pdf`, `${ID}a`, '', null, 5, {}]) {
      b.lines.length = 0;
      await expect(b.platform.sources.add(handle, picked, id as never), JSON.stringify(id)).resolves.toEqual({ ok: false, reason: 'could-not-copy', detail: 'the program made a drawing id that is not valid' });
      expect(b.lines).toEqual(['warn refused sources.add: the source id is not a well-formed id']);
    }
    expect(b.store.sourceNames('Job')).toEqual([]);
  });

  it('refuses forged and stale handles and tokens, a token that does not match, and a project that is not open', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const picked = await b.pickOne(fileOf('a.pdf', pdf(100)));
    // Another run of the program (another backend): its handle and token mean nothing here.
    const other = startWithPicker(1000);
    const staleHandle = await other.platform.library.create({ name: 'Job', jobNumber: '' });
    const staleToken = await other.pickOne(fileOf('a.pdf', pdf(100)));
    expect(staleToken).toEqual({ ...picked, token: staleToken.token });
    b.store.writeText('Listed', b.store.readText('Job') ?? '');
    const listed = (await b.platform.library.list()).find((p) => p.folderName === 'Listed');
    if (listed === undefined) throw new Error('not listed');

    for (const bad of [`ph_${'f'.repeat(32)}`, 'Job', '../Job', '', null, 5]) expect((await refusal(b.platform.sources.add(bad as never, picked, ID))).code, String(bad)).toBe('refused');
    expect((await refusal(b.platform.sources.add(staleHandle, picked, ID))).message).toBe('the project handle was not issued in this run of the program');
    expect((await refusal(b.platform.sources.add(handle, staleToken, ID))).message).toBe('the picked-file token was not issued in this run of the program');
    expect((await refusal(b.platform.sources.add(listed.handle, picked, ID))).message).toBe('the project was not created or opened in this run of the program');
    for (const bad of [{ ...picked, token: `pf_${'9'.repeat(32)}` }, { ...picked, token: '../a.pdf' }, { ...picked, name: 'b.pdf' }, { ...picked, byteLength: 101 }, { ...picked, path: '/x' }, 'pf_x', null]) {
      expect((await refusal(b.platform.sources.add(handle, bad as never, ID))).code, JSON.stringify(bad)).toBe('refused');
    }
    expect(b.store.sourceNames('Job')).toEqual([]);
    expect(b.store.sourceNames('Listed')).toEqual([]);
  });
});

describe('sources.discard', () => {
  it('deletes a copy of this run that no save has named, and refuses every other file', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const added = await b.platform.sources.add(handle, await b.pickOne(fileOf('a.pdf', pdf(100))), ID);
    await b.platform.sources.add(handle, await b.pickOne(fileOf('b.pdf', pdf(200))), ID2);
    b.store.writeSource('Job', 'qqqqqqqqqqqq.pdf', pdf(10)); // as if it had been there at start-up
    if (!added.ok) throw new Error(added.detail);

    expect((await refusal(b.platform.sources.discard(handle, 'qqqqqqqqqqqq.pdf'))).message).toBe('this file was not added in this run of the program, or a save has named it since; it is not deleted');
    for (const name of ['project.json', `../${ID}.pdf`, `sources/${ID}.pdf`, `${ID}.exe`, '', null, 5]) expect((await refusal(b.platform.sources.discard(handle, name as never))).code, String(name)).toBe('refused');
    expect((await refusal(b.platform.sources.discard(`ph_${'f'.repeat(32)}` as ProjectHandle, `${ID}.pdf`))).code).toBe('refused');
    expect(b.store.sourceNames('Job')).toEqual([`${ID2}.pdf`, `${ID}.pdf`, 'qqqqqqqqqqqq.pdf'].sort());

    await b.platform.sources.discard(handle, `${ID2}.pdf`);
    expect(b.store.sourceNames('Job')).toEqual([`${ID}.pdf`, 'qqqqqqqqqqqq.pdf'].sort());
    expect((await refusal(b.platform.sources.discard(handle, `${ID2}.pdf`))).code).toBe('refused');
  });

  it('refuses a copy that a save has named, whether or not that save succeeded, and the file stays', async () => {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const file = await loaded(b.platform, handle);
    const added = await b.platform.sources.add(handle, await b.pickOne(fileOf('a.pdf', pdf(100))), ID);
    const second = await b.platform.sources.add(handle, await b.pickOne(fileOf('b.pdf', pdf(200))), ID2);
    if (!added.ok || !second.ok) throw new Error('not added');
    const source = { id: ID, kind: 'pdf' as const, file: added.file, originalName: 'a.pdf', byteLength: added.byteLength, sha256: added.sha256, pageCount: 1, importedAt: file.savedAt };
    await expect(b.platform.project.save(handle, { ...file, doc: { ...file.doc, sources: { [ID]: source } } })).resolves.toEqual({ ok: true });
    expect((await refusal(b.platform.sources.discard(handle, added.file))).code).toBe('refused');
    // A save that fails (the file is not valid) still counts as received.
    const failing = await b.platform.project.save(handle, { ...file, format: 'other', doc: { ...file.doc, sources: { [ID2]: { file: second.file } } } } as never);
    expect(failing).toMatchObject({ ok: false, kind: 'failed' });
    expect((await refusal(b.platform.sources.discard(handle, second.file))).code).toBe('refused');
    expect(b.store.sourceNames('Job')).toEqual([second.file, added.file].sort());
  });
});

describe('sources.reader', () => {
  async function withSource(): Promise<{ b: PickerRig; handle: ProjectHandle; bytes: Uint8Array }> {
    const b = startWithPicker();
    const handle = await b.platform.library.create({ name: 'Job', jobNumber: '' });
    const bytes = pdf(1000);
    await b.platform.sources.add(handle, await b.pickOne(fileOf('a.pdf', bytes)), ID);
    return { b, handle, bytes };
  }

  it('has no URL (the page hands the bytes to a worker) and reads the stored bytes by range', async () => {
    const { b, handle, bytes } = await withSource();
    const reader = b.platform.sources.reader(handle, `${ID}.pdf`);
    expect(reader.url).toBeNull();
    await expect(reader.size()).resolves.toBe(1000);
    expect(new Uint8Array(await reader.read(0, 10))).toEqual(bytes.slice(0, 10));
    expect(new Uint8Array(await reader.read(990, 1000))).toEqual(bytes.slice(990));
    expect(new Uint8Array(await reader.read(995, 5000))).toEqual(bytes.slice(995));
    expect((await reader.read(1000, 2000)).byteLength).toBe(0);
    expect((await reader.read(7, 7)).byteLength).toBe(0);
    // What the caller does with the bytes never reaches the store.
    new Uint8Array(await reader.read(0, 10)).fill(0);
    expect(new Uint8Array(await reader.read(0, 10))).toEqual(bytes.slice(0, 10));
  });

  it('refuses the same ranges and names as the Electron backend, and says SourceMissingError for a file that is not there', async () => {
    const { b, handle } = await withSource();
    const reader = b.platform.sources.reader(handle, `${ID}.pdf`);
    for (const [start, end] of [[-1, 5], [5, 4], [0.5, 2], [0, Number.NaN], ['0', 5]] as [number, number][]) expect((await refusal(reader.read(start, end))).code).toBe('refused');
    for (const name of [`../${ID}.pdf`, 'project.json', `${ID}.exe`, '', null]) expect(() => b.platform.sources.reader(handle, name as never), String(name)).toThrow(PlatformError);
    expect(() => b.platform.sources.reader(`ph_${'f'.repeat(32)}` as ProjectHandle, `${ID}.pdf`)).toThrow(PlatformError);
    const missing = b.platform.sources.reader(handle, `${ID2}.pdf`);
    await expect(missing.size()).rejects.toBeInstanceOf(SourceMissingError);
    await expect(missing.read(0, 1)).rejects.toMatchObject({ file: `${ID2}.pdf`, code: 'failed' });
  });
});

describe('tiles and thumbs', () => {
  const SET = { projectId: ID, sheetId: ID2, recipeId: '0123456789abcdef' };
  const tile = (name: string): TileKey => ({ set: SET, name });
  const MANIFEST = {
    recipe: { rasterVersion: 1, renderer: 'pdfjs-6.5.438', chromium: 156, source: { file: `${ID}.pdf`, byteLength: 12345, pageIndex: 0 }, widthPx: 14400, heightPx: 10800, pxPerPoint: 200 / 72, tileSize: 512 },
    format: 'webp-lossless',
    complete: false,
    blocksDone: [0, 1],
    provisionalLevels: [0],
    notes: [],
    createdAt: '2026-12-18T10:00:00.000Z',
    lastUsedAt: '2026-12-18T10:00:00.000Z',
  };
  const json = (value: unknown): ArrayBuffer => new TextEncoder().encode(JSON.stringify(value)).buffer;

  it('writes and reads tiles and the manifest under checked keys; clear deletes the set', async () => {
    const { platform, store } = start();
    await expect(platform.tiles.index(SET)).resolves.toBeNull();
    await expect(platform.tiles.read(tile('0/0_0.webp'))).resolves.toBeNull();
    const data = new Uint8Array([1, 2, 3]);
    await platform.tiles.write(tile('0/0_0.webp'), data.buffer);
    data.fill(9); // the store keeps its own copy
    await platform.tiles.write(tile('1/0_0.jpg'), new Uint8Array([4]).buffer);
    await platform.tiles.write(tile('manifest.json'), json(MANIFEST));
    const back = await platform.tiles.read(tile('0/0_0.webp'));
    expect(back?.type).toBe('image/webp');
    expect(new Uint8Array(await (back!).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect((await platform.tiles.read(tile('1/0_0.jpg')))?.type).toBe('image/jpeg');
    await expect(platform.tiles.index(SET)).resolves.toEqual(MANIFEST);
    expect(store.tileNames(SET)).toEqual(['0/0_0.webp', '1/0_0.jpg', 'manifest.json']);
    await platform.tiles.clear(SET);
    expect(store.tileNames(SET)).toEqual([]);
    await expect(platform.tiles.index(SET)).resolves.toBeNull();
  });

  it('refuses the keys, names and manifests main refuses, and stores nothing for them', async () => {
    const { platform, store } = start();
    const one = new ArrayBuffer(1);
    for (const set of [{ ...SET, projectId: '..' }, { ...SET, recipeId: '../../x' }, { ...SET, recipeId: '0123456789ABCDEF' }, { ...SET, extra: 1 }, 'x', null]) {
      expect((await refusal(platform.tiles.index(set as never))).code).toBe('refused');
      expect((await refusal(platform.tiles.clear(set as never))).code).toBe('refused');
      expect((await refusal(platform.tiles.write({ set: set as never, name: '0/0_0.webp' }, one))).code).toBe('refused');
      expect((await refusal(platform.tiles.read({ set: set as never, name: '0/0_0.webp' }))).code).toBe('refused');
    }
    for (const name of ['../../x.webp', '0/0_0.exe', '00/0_0.webp', 'Manifest.json', '', null]) {
      expect((await refusal(platform.tiles.write(tile(name as never), one))).code, String(name)).toBe('refused');
      expect((await refusal(platform.tiles.read(tile(name as never)))).code, String(name)).toBe('refused');
    }
    for (const bytes of ['bytes', new Uint8Array(1), null, new ArrayBuffer(4 * 1024 * 1024 + 1)]) expect((await refusal(platform.tiles.write(tile('0/0_0.webp'), bytes as never))).code).toBe('refused');
    for (const manifest of [{ ...MANIFEST, complete: 'yes' }, { ...MANIFEST, recipe: { ...MANIFEST.recipe, format: 'webp-lossless' } }, [MANIFEST]]) {
      expect((await refusal(platform.tiles.write(tile('manifest.json'), json(manifest)))).code).toBe('refused');
    }
    expect((await refusal(platform.tiles.write(tile('manifest.json'), new TextEncoder().encode('{ not json').buffer))).message).toBe('the manifest is not JSON');
    expect(store.tileNames(SET)).toEqual([]);
  });

  it('a manifest in the store that does not validate makes the set invalid: index answers null and the set is deleted', async () => {
    const { platform, store, lines } = start();
    await platform.tiles.write(tile('0/0_0.webp'), new ArrayBuffer(1));
    store.writeTileFile(SET, 'manifest.json', new TextEncoder().encode('{ "recipe": '));
    await expect(platform.tiles.index(SET)).resolves.toBeNull();
    expect(store.tileNames(SET)).toEqual([]);
    expect(lines.filter((l) => l.startsWith('warn tile cache: the manifest of'))).toHaveLength(1);
  });

  it('thumbs: written once per sheet and never replaced; ids and handles checked as in main', async () => {
    const { platform, store, lines } = start();
    const handle = await platform.library.create({ name: 'Job', jobNumber: '' });
    await expect(platform.thumbs.read(handle, ID)).resolves.toBeNull();
    await platform.thumbs.write(handle, ID, PNG.slice().buffer);
    const back = await platform.thumbs.read(handle, ID);
    expect(back?.type).toBe('image/png');
    expect(new Uint8Array(await (back!).arrayBuffer())).toEqual(PNG);
    const again = await refusal(platform.thumbs.write(handle, ID, new Uint8Array([1]).buffer));
    expect(again.message).toBe('this sheet already has a thumbnail; a stored thumbnail is never replaced');
    expect(lines.filter((l) => l.startsWith('warn thumbs.write refused'))).toHaveLength(1);
    expect(new Uint8Array(await ((await platform.thumbs.read(handle, ID))!).arrayBuffer())).toEqual(PNG);
    for (const id of ['..', '../x', 'CON', `${ID}.png`, '', null, 5]) {
      expect((await refusal(platform.thumbs.write(handle, id as never, new ArrayBuffer(1)))).code, String(id)).toBe('refused');
      expect((await refusal(platform.thumbs.read(handle, id as never))).code, String(id)).toBe('refused');
    }
    expect((await refusal(platform.thumbs.write(`ph_${'f'.repeat(32)}` as ProjectHandle, ID2, new ArrayBuffer(1)))).code).toBe('refused');
    expect((await refusal(platform.thumbs.write(handle, ID2, new ArrayBuffer(2 * 1024 * 1024 + 1)))).code).toBe('refused');
    // A project that is listed but not opened is not written to.
    store.writeText('Listed', store.readText('Job') ?? '');
    const listed = (await platform.library.list()).find((p) => p.folderName === 'Listed');
    if (listed === undefined) throw new Error('not listed');
    expect((await refusal(platform.thumbs.write(listed.handle, ID, new ArrayBuffer(1)))).message).toBe('the project was not created or opened in this run of the program');
    expect(store.thumbIds('Job')).toEqual([ID]);
    expect(store.thumbIds('Listed')).toEqual([]);
  });
});

describe('shell.onCloseRequested', () => {
  it('the close button runs the newest callback; without one the window just closes', async () => {
    const { platform, store } = start();
    await expect(store.requestClose()).resolves.toBe('close');
    const order: string[] = [];
    platform.shell.onCloseRequested(() => Promise.resolve('close'));
    platform.shell.onCloseRequested(async () => {
      order.push('flushed');
      await Promise.resolve();
      return 'stay';
    });
    await expect(store.requestClose()).resolves.toBe('stay');
    expect(order).toEqual(['flushed']);
  });
});

describe('shell.log', () => {
  it('passes a checked line to the sink and drops anything else', () => {
    const { platform, lines } = start();
    platform.shell.log('warn', 'careful');
    platform.shell.log('shout', 'not a level');
    platform.shell.log('info', 5 as never);
    expect(lines).toEqual(['warn careful']);
  });
});
