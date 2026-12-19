/**
 * Security and isolation of the Electron program (docs/ARCHITECTURE.md sections 12 and
 * 15): the page is sandboxed with no Node, the policy arrives as a response header and is
 * enforced, the page can neither navigate nor open windows, nothing is permitted, there is
 * no menu, and the main process refuses everything the page is not entitled to: forged,
 * stale and path-shaped handles, and names that would leave their folder.
 *
 * Electron only. The calls go straight to `window.ptkNative`, the way a taken-over page would.
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildCsp } from '../../src/shared/csp';
import { IPC_NAMES } from '../../src/shared/ipc';
import type { IpcReply, PtkNativeApi } from '../../src/shared/ipc';
import { createProject, expect, packagedExecutable, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';

/** Calls a function of window.ptkNative with arbitrary arguments, as a hostile page could. */
async function callNative(app: AppUnderTest, name: string, ...args: unknown[]): Promise<IpcReply<unknown>> {
  return app.page.evaluate(
    async ([fn, list]) => {
      const native = (window as unknown as { ptkNative: Record<string, (...a: unknown[]) => Promise<unknown>> }).ptkNative;
      const call = native[fn];
      if (call === undefined) throw new Error(`no native function ${fn}`);
      // Bytes cannot be handed over by the test tool; `{ __bytes: n }` stands for an ArrayBuffer of n bytes.
      const real = list.map((arg) => (typeof arg === 'object' && arg !== null && '__bytes' in arg ? new ArrayBuffer((arg as { __bytes: number }).__bytes) : arg));
      return (await call(...real)) as IpcReply<unknown>;
    },
    [name, args] as const,
  );
}

const refused = { kind: 'error', error: expect.objectContaining({ code: 'refused' }) };

/** Every file under a folder with its size and modification time: to show that nothing changed. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (folder: string): void => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = fs.readFileSync(full).toString('base64');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

test.beforeEach(({ app }) => {
  test.skip(app.kind !== 'electron', 'these are properties of the Electron program');
});

test('the page is sandboxed, isolated and has no Node', async ({ app }) => {
  const prefs = await app.electronApp?.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    // Not in Electron's typings, but it is what the window was really created with.
    const p = (win?.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> } | undefined)?.getLastWebPreferences();
    return { windows: BrowserWindow.getAllWindows().length, sandbox: p?.sandbox, contextIsolation: p?.contextIsolation, nodeIntegration: p?.nodeIntegration, webSecurity: p?.webSecurity, webviewTag: p?.webviewTag };
  });
  expect(prefs).toEqual({ windows: 1, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false });

  const page = await app.page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      process: typeof w.process,
      require: typeof w.require,
      module: typeof w.module,
      buffer: typeof w.Buffer,
      global: typeof w.global,
      electron: typeof w.electron,
      ipcRenderer: typeof w.ipcRenderer,
      url: window.location.href,
      secure: window.isSecureContext,
      native: Object.keys(w.ptkNative as object).sort(),
      nativeFrozen: Object.isFrozen(w.ptkNative),
    };
  });
  expect(page).toMatchObject({ process: 'undefined', require: 'undefined', module: 'undefined', buffer: 'undefined', global: 'undefined', electron: 'undefined', ipcRenderer: 'undefined' });
  expect(page.url).toBe('app://renderer/index.html');
  expect(page.secure).toBe(true);
  // One named function per call, and nothing else: no generic invoke or send.
  expect(page.native).toEqual([...IPC_NAMES, 'testMode'].sort());
});

test('without the test switch there is no test hook', async ({ app }) => {
  await app.relaunch({ noTestSwitch: true });
  await expect(app.page.getByTestId('home-screen')).toBeVisible();
  const seen = await app.page.evaluate(() => ({
    hook: typeof window.__ptk,
    testMode: (window as unknown as { ptkNative: PtkNativeApi }).ptkNative.testMode,
  }));
  expect(seen).toEqual({ hook: 'undefined', testMode: false });
  const info = await callNative(app, 'appInfo');
  expect(info).toMatchObject({ kind: 'value', value: { testMode: false, packaged: packagedExecutable() !== null } });
});

test('the Content-Security-Policy arrives as a response header and is enforced', async ({ app }) => {
  // Each refusal is also written to the console by the browser.
  app.allowConsoleError(/Content Security Policy|Refused to|violates the following/i);
  const expected = buildCsp({ forHeader: true });
  const headers = await app.page.evaluate(async () => {
    const script = document.querySelector<HTMLScriptElement>('script[src]')?.src ?? '';
    const style = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')?.href ?? '';
    const read = async (url: string): Promise<string | null> => (await fetch(url)).headers.get('content-security-policy');
    return { document: await read(window.location.href), script: await read(script), style: await read(style), scriptUrl: script };
  });
  expect(headers.scriptUrl).toMatch(/^app:\/\/renderer\/assets\//);
  expect(headers.document).toBe(expected);
  expect(headers.script).toBe(expected);
  expect(headers.style).toBe(expected);
  // The exact text of section 15.
  expect(expected).toBe(
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self' data: blob: ptk:; font-src 'self'; connect-src 'self' ptk:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'",
  );

  const enforced = await app.page.evaluate(async () => {
    const violations: string[] = [];
    document.addEventListener('securitypolicyviolation', (event) => violations.push(event.effectiveDirective));
    const w = window as unknown as Record<string, unknown>;

    // Inline script.
    const script = document.createElement('script');
    script.textContent = 'window.__inlineRan = true';
    document.head.append(script);
    // eval and new Function. After a timer, because the test tool's own evaluate() call is
    // allowed to compile strings while it runs; the page's own code is not.
    await new Promise((resolve) => setTimeout(resolve, 0));
    let evalBlocked = false;
    try {
      (0, eval)('window.__evalRan = true');
    } catch {
      evalBlocked = true;
    }
    let functionBlocked = false;
    try {
      // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- the point of the test
      new Function('window.__evalRan = true')();
    } catch {
      functionBlocked = true;
    }
    // WebAssembly must still compile ('wasm-unsafe-eval'): the PDF decoders need it. The
    // smallest module there is: the magic number and the version.
    const wasmCompiles = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(
      () => true,
      () => false,
    );
    // Inline style attribute and inline <style>.
    const box = document.createElement('div');
    box.setAttribute('style', 'width: 123px');
    document.body.append(box);
    const styled = getComputedStyle(box).width;
    box.remove();
    // A request to the outside.
    let fetchBlocked = false;
    try {
      await fetch('https://example.invalid/');
    } catch {
      fetchBlocked = true;
    }
    // A remote image.
    const imageBlocked = await new Promise<boolean>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(false);
      img.onerror = () => resolve(true);
      img.src = 'https://example.invalid/x.png';
    });
    // A worker from a blob.
    let workerBlocked: boolean;
    try {
      const worker = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })));
      workerBlocked = await new Promise<boolean>((resolve) => {
        worker.onmessage = () => resolve(false);
        worker.onerror = () => resolve(true);
        setTimeout(() => resolve(true), 1500);
      });
    } catch {
      workerBlocked = true;
    }
    // A frame.
    const frame = document.createElement('iframe');
    frame.src = 'data:text/html,<p>x</p>';
    document.body.append(frame);
    await new Promise((resolve) => setTimeout(resolve, 200));
    frame.remove();

    return { inlineRan: w.__inlineRan === true, evalRan: w.__evalRan === true, evalBlocked, functionBlocked, wasmCompiles, styled, fetchBlocked, imageBlocked, workerBlocked, violations: [...new Set(violations)].sort() };
  });
  expect(enforced.inlineRan).toBe(false);
  expect(enforced.evalRan).toBe(false);
  expect(enforced.evalBlocked).toBe(true);
  expect(enforced.functionBlocked).toBe(true);
  expect(enforced.wasmCompiles).toBe(true);
  expect(enforced.styled).not.toBe('123px');
  expect(enforced.fetchBlocked).toBe(true);
  expect(enforced.imageBlocked).toBe(true);
  expect(enforced.workerBlocked).toBe(true);
  expect(enforced.violations).toEqual(expect.arrayContaining(['script-src-elem', 'script-src', 'style-src-attr', 'connect-src', 'img-src', 'worker-src', 'frame-src']));
});

test('the page cannot navigate, open a window or get a permission; a request to the outside is cancelled', async ({ app }) => {
  app.allowConsoleError(/Content Security Policy|Refused to|violates the following|ERR_BLOCKED_BY_CLIENT|Failed to load resource/i);
  const { page } = app;
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__stillHere = true));

  // window.open.
  const opened = await page.evaluate(() => window.open('https://example.invalid/') === null && window.open('app://renderer/index.html') === null);
  expect(opened).toBe(true);

  // Navigation: by script, and by a link the user could be tricked into clicking.
  await page.evaluate(() => {
    window.location.href = 'https://example.invalid/away';
  });
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = 'app://renderer/assets/';
    link.textContent = 'away';
    link.setAttribute('data-testid', 'evil-link');
    document.body.append(link);
  });
  // Clicked from the page: the test tool's own click would wait for a navigation that never happens.
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>('[data-testid="evil-link"]')?.click());
  // Main has seen and refused both attempts before the page is looked at again.
  await expect.poll(() => app.readLog()).toContain('blocked navigation to https://example.invalid');
  await expect.poll(() => app.readLog()).toContain('blocked navigation to app://renderer');
  expect(page.url()).toBe('app://renderer/index.html');
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__stillHere)).toBe(true);
  expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  // Permissions.
  const permissions = await page.evaluate(async () => {
    const clipboard = await navigator.clipboard.readText().then(
      () => 'granted',
      () => 'denied',
    );
    const notification = await Notification.requestPermission();
    const geolocation = (await navigator.permissions.query({ name: 'geolocation' })).state;
    return { clipboard, notification, geolocation };
  });
  expect(permissions.clipboard).toBe('denied');
  expect(permissions.notification).toBe('denied');
  expect(permissions.geolocation).not.toBe('granted');

  // The session's allow-list, below the policy: a request main is asked to make for the
  // page's session on another scheme is cancelled before it leaves.
  const cancelled = await electronApp.evaluate(async ({ session }) => {
    const results: Record<string, string> = {};
    for (const url of ['https://example.invalid/', 'http://example.invalid/', 'file:///etc/hostname']) {
      try {
        await session.defaultSession.fetch(url);
        results[url] = 'fetched';
      } catch (err) {
        results[url] = String(err);
      }
    }
    return results;
  });
  for (const outcome of Object.values(cancelled)) expect(outcome).toContain('ERR_BLOCKED_BY_CLIENT');

  const log = app.readLog();
  expect(log).toContain('blocked a new window to https://example.invalid');
  expect(log).toContain('blocked navigation to https://example.invalid');
  expect(log).toContain('blocked navigation to app://renderer');
  expect(log).toContain('blocked request to https://example.invalid');
  expect(log).toContain('blocked request to file:');
  expect(log).toContain('denied permission request');
});

test('there is no menu: reload, close-window, developer-tools and zoom keys do nothing', async ({ app }) => {
  const { page } = app;
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  expect(await electronApp.evaluate(({ Menu }) => Menu.getApplicationMenu())).toBeNull();
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).__stillHere = true));
  await page.getByTestId('home-screen').click();
  for (const keys of ['Control+R', 'Control+Shift+R', 'F5', 'Control+W', 'Control+Shift+I', 'F12', 'Control+Equal', 'Control+Minus', 'Control+0']) {
    await page.keyboard.press(keys);
  }
  await page.waitForTimeout(500);
  const state = await electronApp.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows();
    const contents = all[0]?.webContents;
    return { windows: all.length, devTools: contents?.isDevToolsOpened(), zoom: contents?.getZoomFactor() };
  });
  expect(state).toEqual({ windows: 1, devTools: false, zoom: 1 });
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__stillHere)).toBe(true);
});

test('forged, stale and path-shaped project handles are refused, and nothing on disk changes', async ({ app }) => {
  const storage = app.storage;
  if (storage === null) throw new Error('no storage');
  await createProject(app, 'Real Project');
  await app.page.getByTestId('back-to-projects').click();
  await app.idle();
  const listed = (await callNative(app, 'libraryList')) as IpcReply<{ handle: string; name: string }[]>;
  if (listed.kind !== 'value') throw new Error('library.list failed');
  const realHandle = listed.value[0]?.handle ?? '';
  expect(realHandle).toMatch(/^ph_[0-9a-f]{32}$/);
  const loaded = (await callNative(app, 'projectLoad', realHandle)) as IpcReply<{ ok: boolean; file: unknown }>;
  if (loaded.kind !== 'value' || !loaded.value.ok) throw new Error('project.load failed');
  const file = loaded.value.file;
  const before = snapshot(storage.libraryDir);

  const forged = [
    `ph_${'0'.repeat(32)}`,
    `ph_${'f'.repeat(32)}`,
    realHandle.toUpperCase(),
    `${realHandle}0`,
    realHandle.slice(0, -1),
    '',
    'Real Project',
    '../Real Project',
    '..\\..\\Windows',
    storage.libraryDir,
    path.join(storage.libraryDir, 'Real Project'),
    'C:\\Users\\Public\\Documents',
    '/etc',
    null,
    undefined,
    42,
    { handle: realHandle },
    [realHandle],
  ];
  for (const handle of forged) {
    expect(await callNative(app, 'projectLoad', handle), `load ${JSON.stringify(handle)}`).toEqual(refused);
    expect(await callNative(app, 'projectSave', handle, file), `save ${JSON.stringify(handle)}`).toEqual(refused);
  }
  // Wrong number of arguments, and a file that is not an object.
  expect(await callNative(app, 'projectLoad')).toEqual(refused);
  expect(await callNative(app, 'projectLoad', realHandle, 'extra')).toEqual(refused);
  expect(await callNative(app, 'projectSave', realHandle)).toEqual(refused);
  expect(await callNative(app, 'projectSave', realHandle, 'not a file')).toEqual(refused);
  expect(await callNative(app, 'projectSave', realHandle, null)).toEqual(refused);
  // A file the core refuses is not written (it is a failed save, not a crash).
  expect(await callNative(app, 'projectSave', realHandle, { format: 'something-else' })).toMatchObject({ kind: 'value', value: { ok: false, kind: 'failed' } });
  expect(snapshot(storage.libraryDir)).toEqual(before);

  // The real handle works in this run...
  expect(await callNative(app, 'projectSave', realHandle, file)).toEqual({ kind: 'value', value: { ok: true } });
  // ...and is stale in the next one.
  await app.relaunch();
  const afterRestart = snapshot(storage.libraryDir);
  expect(await callNative(app, 'projectLoad', realHandle)).toEqual(refused);
  expect(await callNative(app, 'projectSave', realHandle, file)).toEqual(refused);
  // A project that is listed but was not opened in this run cannot be saved over.
  const relisted = (await callNative(app, 'libraryList')) as IpcReply<{ handle: string }[]>;
  if (relisted.kind !== 'value') throw new Error('library.list failed');
  const newHandle = relisted.value[0]?.handle ?? '';
  expect(newHandle).not.toBe(realHandle);
  expect(await callNative(app, 'projectSave', newHandle, file)).toEqual(refused);
  expect(snapshot(storage.libraryDir)).toEqual(afterRestart);
  expect(app.readLog()).toContain('refused');
});

test('names that would leave their folder are refused before anything is touched (section 12 rule 8)', async ({ app }) => {
  const storage = app.storage;
  if (storage === null) throw new Error('no storage');
  await createProject(app, 'Guarded');
  const listed = (await callNative(app, 'libraryList')) as IpcReply<{ handle: string }[]>;
  if (listed.kind !== 'value') throw new Error('library.list failed');
  const handle = listed.value[0]?.handle ?? '';
  const id = 'abcdefghjkmn';
  // Tile calls are served only for a project that is open, so the open project's id is used:
  // each tile call below is refused for its own fault, not for naming another project.
  const projectId = await app.page.evaluate(() => window.__ptk?.document()?.id ?? '');
  expect(projectId).toMatch(/^[0-9A-Za-z]{12}$/);
  const set = { projectId, sheetId: id, recipeId: '0123456789abcdef' };
  const bytes = { __bytes: 8 };
  const outside = path.join(storage.root, 'outside.txt');
  const before = { library: snapshot(storage.libraryDir), cache: snapshot(storage.cacheDir) };

  const calls: [string, unknown[]][] = [
    ['sourcesDiscard', [handle, '../project.json']],
    ['sourcesDiscard', [handle, '..\\project.json']],
    ['sourcesDiscard', [handle, 'project.json']],
    ['sourcesDiscard', [handle, `${id}.exe`]],
    ['sourcesDiscard', [handle, `sub/${id}.pdf`]],
    ['sourcesDiscard', [handle, outside]],
    ['sourcesHash', [handle, '../../outside.txt']],
    ['sourcesAdd', [handle, { token: outside, name: 'x.pdf', byteLength: 1 }, id]],
    ['sourcesAdd', [handle, { token: `pf_${'0'.repeat(32)}`, name: 'x.pdf', byteLength: 1 }, '../evil']],
    ['sourcesPick', ['folder; rm -rf']],
    ['thumbsRead', [handle, '../../outside']],
    ['thumbsWrite', [handle, '..', bytes]],
    ['thumbsWrite', [handle, id, 'not bytes']],
    ['thumbsWrite', [handle, id, { __bytes: 2 * 1024 * 1024 + 1 }]],
    ['tilesWrite', [{ set, name: '0/0_0.webp' }, { __bytes: 4 * 1024 * 1024 + 1 }]],
    ['tilesRead', [{ set, name: '../../../outside.txt' }]],
    ['tilesRead', [{ set, name: '0/0_0.png' }]],
    ['tilesRead', [{ set, name: '00/0_0.webp' }]],
    ['tilesWrite', [{ set, name: '..\\..\\outside.txt' }, bytes]],
    ['tilesWrite', [{ set: { ...set, recipeId: '../../../../x' }, name: '0/0_0.webp' }, bytes]],
    ['tilesWrite', [{ set: { ...set, projectId: '..' }, name: '0/0_0.webp' }, bytes]],
    ['tilesIndex', [{ ...set, sheetId: 'CON' }]],
    // A well-formed id of a project that is not open: its cache is not the page's to touch.
    ['tilesWrite', [{ set: { ...set, projectId: id }, name: '0/0_0.webp' }, bytes]],
    ['tilesIndex', [{ ...set, projectId: id }]],
    ['tilesClear', [{ ...set, extra: 1 }]],
    ['tilesRetain', [storage.cacheDir]],
    ['libraryReveal', [outside]],
    ['libraryCreate', [{ name: '   ', jobNumber: '' }]],
    ['libraryCreate', [{ name: 'x', jobNumber: '', folder: '../evil' }]],
    ['libraryCreate', ['../evil']],
    ['shellLog', ['shout', 'x']],
    ['shellLog', ['info', { toString: 'x' }]],
  ];
  for (const [name, args] of calls) {
    expect(await callNative(app, name, ...args), `${name}(${JSON.stringify(args)})`).toEqual(refused);
  }
  expect({ library: snapshot(storage.libraryDir), cache: snapshot(storage.cacheDir) }).toEqual(before);
  expect(fs.existsSync(outside)).toBe(false);

  // A project name full of path characters makes a folder INSIDE the projects folder.
  const made = await callNative(app, 'libraryCreate', { name: '..\\..\\evil/../CON', jobNumber: '' });
  expect(made.kind).toBe('value');
  const folders = fs.readdirSync(storage.libraryDir).sort();
  expect(folders).toHaveLength(2);
  expect(fs.readdirSync(storage.root).filter((name) => !['cache', 'library', 'user-data'].includes(name))).toEqual([]);
  for (const folder of folders) expect(fs.existsSync(path.join(storage.libraryDir, folder, 'project.json'))).toBe(true);

  // Members that are built later say so by name, once their arguments have passed.
  expect(await callNative(app, 'tilesRetain', set)).toEqual({
    kind: 'error',
    error: { code: 'not-implemented', message: 'tiles.retain is not implemented in this stage', member: 'tiles.retain' },
  });
  expect(await callNative(app, 'libraryLocation')).toMatchObject({ kind: 'error', error: { code: 'not-implemented', member: 'library.location' } });
  expect(await callNative(app, 'sourcesPick', 'folder')).toMatchObject({ kind: 'error', error: { code: 'not-implemented', member: "sources.pick('folder')" } });
  expect(await callNative(app, 'sourcesHash', handle, `${id}.pdf`)).toMatchObject({ kind: 'error', error: { code: 'not-implemented', member: 'sources.hash' } });
});

test('app:// serves only the bundled page; ptk:// serves only checked names of a real project, read-only, with byte ranges', async ({ app }) => {
  app.allowConsoleError(/Failed to load resource|net::ERR|Content Security Policy/i);
  const storage = app.storage;
  if (storage === null) throw new Error('no storage');
  await createProject(app, 'Served');
  const listed = (await callNative(app, 'libraryList')) as IpcReply<{ handle: string; folderName: string }[]>;
  if (listed.kind !== 'value') throw new Error('library.list failed');
  const handle = listed.value[0]?.handle ?? '';
  const folder = path.join(storage.libraryDir, listed.value[0]?.folderName ?? '');
  const id = 'abcdefghjkmn';
  fs.mkdirSync(path.join(folder, 'sources'));
  fs.mkdirSync(path.join(folder, 'thumbs'));
  fs.writeFileSync(path.join(folder, 'sources', `${id}.pdf`), '0123456789');
  // A 1x1 PNG.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(path.join(folder, 'thumbs', `${id}.png`), png);
  fs.writeFileSync(path.join(storage.root, 'outside.txt'), 'secret');

  const result = await app.page.evaluate(
    async ([h, sourceId]) => {
      const status = async (url: string, init?: RequestInit): Promise<number | string> => {
        try {
          return (await fetch(url, init)).status;
        } catch (err) {
          return String(err);
        }
      };
      const base = `ptk://project/${h}`;
      const whole = await fetch(`${base}/sources/${sourceId}.pdf`);
      const part = await fetch(`${base}/sources/${sourceId}.pdf`, { headers: { Range: 'bytes=2-5' } });
      const image = await new Promise<boolean>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img.naturalWidth === 1);
        img.onerror = () => resolve(false);
        img.src = `${base}/thumbs/${sourceId}.png`;
      });
      return {
        whole: { status: whole.status, text: await whole.text(), type: whole.headers.get('content-type') },
        part: { status: part.status, text: await part.text(), range: part.headers.get('content-range') },
        beyond: await status(`${base}/sources/${sourceId}.pdf`, { headers: { Range: 'bytes=50-60' } }),
        image,
        post: await status(`${base}/sources/${sourceId}.pdf`, { method: 'POST', body: 'x' }),
        put: await status(`${base}/sources/${sourceId}.pdf`, { method: 'PUT', body: 'x' }),
        del: await status(`${base}/sources/${sourceId}.pdf`, { method: 'DELETE' }),
        projectFile: await status(`${base}/project.json`),
        traversal: await status(`${base}/sources/..%2f..%2f..%2foutside.txt`),
        traversal2: await status(`${base}/sources/%2e%2e/project.json`),
        backslash: await status(`${base}/sources/..%5c..%5coutside.txt`),
        wrongName: await status(`${base}/sources/outside.txt`),
        missing: await status(`${base}/sources/zzzzzzzzzzzz.pdf`),
        forged: await status(`ptk://project/ph_${'0'.repeat(32)}/sources/${sourceId}.pdf`),
        otherHost: await status(`ptk://elsewhere/${h}/sources/${sourceId}.pdf`),
        appTraversal: await status('app://renderer/..%2f..%2fmain%2fmain.cjs'),
        appMain: await status('app://renderer/../main/main.cjs'),
        appOtherHost: await status('app://elsewhere/index.html'),
        appIndex: await status('app://renderer/index.html'),
        appPost: await status('app://renderer/index.html', { method: 'POST', body: 'x' }),
      };
    },
    [handle, id] as const,
  );
  expect(result.whole).toEqual({ status: 200, text: '0123456789', type: 'application/pdf' });
  expect(result.part).toEqual({ status: 206, text: '2345', range: 'bytes 2-5/10' });
  expect(result.beyond).toBe(416);
  expect(result.image).toBe(true);
  expect(result.appIndex).toBe(200);
  const mustFail = ['post', 'put', 'del', 'projectFile', 'traversal', 'traversal2', 'backslash', 'wrongName', 'missing', 'forged', 'otherHost', 'appTraversal', 'appMain', 'appOtherHost', 'appPost'] as const;
  for (const name of mustFail) {
    const outcome = result[name];
    const refusedStatus = typeof outcome === 'string' || (outcome >= 400 && outcome < 500);
    expect(refusedStatus, `${name} gave ${String(outcome)}`).toBe(true);
  }
  expect(fs.readFileSync(path.join(folder, 'sources', `${id}.pdf`), 'utf8')).toBe('0123456789');
});
