import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, parseProjectFile, projectFolderName, serializeProjectFile } from '../../../src/core/index';
import type { ProjectFile } from '../../../src/core/index';
import { createBrowserPlatform } from '../../../src/platform/browser';
import type { BrowserStartup } from '../../../src/platform/browser';
import { NotImplementedInThisStage, PlatformError } from '../../../src/platform/types';
import type { Platform, ProjectHandle } from '../../../src/platform/types';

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
    const tile = { set, name: 'manifest.json' };
    const calls: Record<string, () => unknown> = {
      'library.reveal': () => platform.library.reveal(h),
      'library.location': () => platform.library.location(),
      'sources.pick': () => platform.sources.pick('files'),
      'sources.fromDrop': () => platform.sources.fromDrop([]),
      'sources.add': () => platform.sources.add(h, { token: 'pf_x', name: 'a.pdf', byteLength: 1 }, 'abcdefghjkmn'),
      'sources.discard': () => platform.sources.discard(h, 'abcdefghjkmn.pdf'),
      'sources.reader': () => platform.sources.reader(h, 'abcdefghjkmn.pdf'),
      'sources.hash': () => platform.sources.hash(h, 'abcdefghjkmn.pdf'),
      'tiles.index': () => platform.tiles.index(set),
      'tiles.read': () => platform.tiles.read(tile),
      'tiles.write': () => platform.tiles.write(tile, new ArrayBuffer(1)),
      'tiles.clear': () => platform.tiles.clear(set),
      'tiles.retain': () => platform.tiles.retain(set),
      'tiles.release': () => platform.tiles.release(set),
      'thumbs.read': () => platform.thumbs.read(h, 'abcdefghjkmn'),
      'thumbs.write': () => platform.thumbs.write(h, 'abcdefghjkmn', new ArrayBuffer(1)),
      'shell.onCloseRequested': () => platform.shell.onCloseRequested(() => Promise.resolve('close')),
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

describe('shell.log', () => {
  it('passes a checked line to the sink and drops anything else', () => {
    const { platform, lines } = start();
    platform.shell.log('warn', 'careful');
    platform.shell.log('shout', 'not a level');
    platform.shell.log('info', 5 as never);
    expect(lines).toEqual(['warn careful']);
  });
});
