/**
 * The start-up self-test of the raster worker (docs/ARCHITECTURE.md 8.11 Q1) inside the
 * pinned Electron, and the `wasm/` withholding test of 8.12 (the bare-slice case).
 *
 *   1. On the build as made: the self-test passes; main served every file the manifest
 *      lists, nothing failed, and nothing was asked of any address outside app:// and ptk://.
 *   2. With the decoder folder `pdfjs/wasm/` taken out of the build before the program
 *      starts: the self-test fails loudly, on the asset check AND on the canary; an import
 *      is refused as "program damaged" with its copy removed; a sheet imported earlier
 *      opens with the status `program-damaged`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { built } from '../../scripts/paths.mjs';
import { IMPORT_MESSAGES } from '../../src/raster/messages';
import { attach, expect, record, restoreWasm, test, wasmDir, wasmWithheldDir } from './support/canvasFixtures';

test.beforeEach(() => restoreWasm());
test.afterEach(() => restoreWasm());

test('Q1: the self-test passes on the build as made, and asks only for the program\'s own files', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  await canvas.takeRequests();
  const t0 = performance.now();
  const result = await canvas.call('selfTest');
  const ms = Math.round(performance.now() - t0);
  const again = await canvas.call('selfTest');
  const requests = await canvas.takeRequests();
  const logs = await canvas.call('logs');

  const manifest = JSON.parse(fs.readFileSync(path.join(built.rendererDir, 'pdfjs', 'assets.json'), 'utf8')) as { files: { path: string }[] };
  const served = new Set(requests.filter((r) => r.status === 200).map((r) => r.url));
  const notServed = manifest.files.map((f) => `app://renderer/${f.path}`).filter((url) => !served.has(url));
  const failed = requests.filter((r) => r.status !== 200 && r.status !== 206);
  const outside = requests.filter((r) => !r.url.startsWith('app://') && !r.url.startsWith('ptk://'));
  record(
    'selftest',
    [
      `self-test on the build as made: ${JSON.stringify(result)} in ${String(ms)} ms; ${String(manifest.files.length)} files listed, ${String(notServed.length)} not served, ${String(failed.length)} failed requests, ${String(outside.length)} requests outside app:// and ptk://`,
      `log: ${logs.filter((l) => l.includes('self-test')).join(' | ')}`,
    ],
    { result, ms, requests: requests.length, notServed, failed, outside, logs },
  );
  expect(result).toEqual({ ok: true });
  expect(again).toEqual({ ok: true });
  expect(manifest.files.length).toBeGreaterThan(150);
  expect(manifest.files.some((f) => f.path.includes('rasterWorker-'))).toBe(true);
  expect(manifest.files.some((f) => f.path.includes('parseWorker-'))).toBe(true);
  expect(notServed).toEqual([]);
  expect(failed).toEqual([]);
  expect(outside).toEqual([]);
});

test('Q1: with pdfjs/wasm/ withheld the self-test fails loudly, imports are refused and sheets say the program is damaged', async ({ app }) => {
  // A sheet imported while the program is whole, to be opened when it is not.
  let canvas = await attach(app);
  await canvas.start();
  const before = await canvas.call('importFixtures', ['quick-letter.pdf']);
  expect(before.results.map((r) => r.outcome)).toEqual(['imported']);
  const sheet = before.sheets[0];
  if (sheet === undefined) throw new Error('no sheet');

  await app.close();
  fs.renameSync(wasmDir, wasmWithheldDir);
  try {
    await app.relaunch();
    // The missing files are asked for and not found; Chromium reports each on the console.
    app.allowConsoleError(/Failed to load resource|net::ERR|404/i);
    canvas = await attach(app);
    await canvas.start();
    const result = await canvas.call('selfTest');
    const imported = await canvas.call('importFixtures', ['quick-letter.pdf']);
    await canvas.call('adoptSheets', [sheet]);
    const handle = await canvas.call('open', sheet.id);
    const opened = await canvas.call('settle', handle);
    const store = await canvas.call('store');
    const reason = result.ok ? '' : result.reason;
    record(
      'selftest-wasm-withheld',
      [
        `with pdfjs/wasm/ withheld: self-test ok=${String(result.ok)}; reason: ${reason.slice(0, 600)}`,
        `import of a PDF: ${JSON.stringify(imported.results.map((r) => [r.outcome, 'message' in r ? r.message : '']))}; opening a sheet: status ${opened.status.kind}; tiles written: ${String(store.writes.length)}`,
      ],
      { result, imported, opened, hostCalls: canvas.hostCalls },
    );
    expect(result.ok).toBe(false);
    // (a) the asset check names the decoder files; (b) the canary fails as well.
    expect(reason).toMatch(/pdfjs\/wasm\/jbig2\.wasm is missing/);
    for (const codec of ['g4', 'jbig2', 'jpx']) expect(reason).toContain(`the ${codec} page came out with 0 dark pixels in its box`);
    expect(imported.results).toHaveLength(1);
    expect(imported.results[0]?.outcome).toBe('program-damaged');
    expect(imported.results[0] !== undefined && 'message' in imported.results[0] ? imported.results[0].message : '').toBe(IMPORT_MESSAGES['program-damaged']);
    // The copy the refused import made is gone again.
    const added = canvas.hostCalls.filter((c) => c.op === 'add').map((c) => c.file);
    expect(added).toHaveLength(1);
    expect(canvas.hostCalls.filter((c) => c.op === 'discard').map((c) => c.file)).toEqual(added);
    expect(fs.existsSync(path.join(canvas.sourcesDir, added[0] ?? ''))).toBe(false);
    expect(opened.status).toEqual({ kind: 'program-damaged' });
    expect(store.writes).toEqual([]);
  } finally {
    await app.close();
    restoreWasm();
  }
});
