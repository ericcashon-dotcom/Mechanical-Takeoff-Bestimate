/**
 * Gate check: pdf.js set up the way docs/ARCHITECTURE.md 8.10 says, inside the pinned
 * Electron, under the program's policy, from app://, reading a PDF by byte ranges over
 * ptk:// from inside a worker. Part of "the decode checks" of the gate (docs/PLAN.md): the
 * WebAssembly decoders must really be the ones that decode.
 *
 *   - G4, JBIG2 and JPX pages render with ink and without a single warning, and the main
 *     process saw the decoders' .wasm files served and no JavaScript fallback. (jbig2.wasm
 *     and openjpeg.wasm: the two the fixtures need. No fixture carries an ICC profile, so
 *     qcms_bg.wasm is never asked for; colour management stays a "Chromium 158 only"
 *     result of [PR Q1].);
 *   - the vector page renders its text through FontFace loading inside the worker;
 *   - a PDF is opened through ranged reads only, and far fewer bytes than the file holds
 *     are read to render one page of a twelve-sheet set;
 *   - withholding control: with the decoder folder withheld, a G4 page comes out BLANK and
 *     the warning capture reports it from the nested parse worker.
 */
import { attach, expect, record, test } from './support/gateFixtures';

test('pdf.js decodes with its WebAssembly decoders under the policy, reading over ptk:// by ranges', async ({ app }) => {
  const gate = await attach(app);
  await gate.open('index.html');
  await gate.startWorker('w1');
  await gate.takeRequests();

  const summary: string[] = [];
  const data: Record<string, unknown> = {};
  const pages: Record<string, { darkShare: number; warnings: string[]; alpha: number; size: string }> = {};
  for (const name of ['plan-arch-d-g4.pdf', 'plan-jbig2.pdf', 'plan-jpx.pdf', 'plan-arch-d-jpeg.pdf', 'plan-flate-rgb.pdf', 'vector-cad.pdf']) {
    const opened = await gate.call('w1', 'open', { url: gate.source(name) });
    // 75 DPI: small enough to render whole, the decoders still have to decode the full image.
    const whole = await gate.call('w1', 'whole', { scale: 75 / 72, half: 4, points: [] });
    const warnings = await gate.call('w1', 'warnings', undefined);
    const stats = await gate.call('w1', 'sourceStats', undefined);
    pages[name] = { darkShare: whole.darkShare, warnings, alpha: whole.alpha, size: `${String(whole.width)}x${String(whole.height)}` };
    summary.push(
      `${name}: ${String(whole.width)}x${String(whole.height)} at 75 DPI, dark pixels ${(whole.darkShare * 100).toFixed(2)} %, warnings ${String(warnings.length)}, ` +
        `${String(stats.rangeCalls)} ranged reads, ${String(stats.bytesRead)} of ${String(opened.fileBytes)} bytes read`,
    );
    data[name] = { opened, whole: { ...whole, wins: undefined }, warnings, stats };
    expect(stats.failures).toEqual([]);
  }
  const facts = await gate.call('w1', 'facts', undefined);
  const requests = await gate.takeRequests();
  const assetRequests = requests.filter((r) => r.url.startsWith('app://renderer/pdfjs/'));
  const wasm = assetRequests.filter((r) => r.url.endsWith('.wasm')).map((r) => `${r.url.replace('app://renderer/pdfjs/', '')} ${String(r.status)}`);
  const fallbacks = assetRequests.filter((r) => r.url.includes('_nowasm_fallback'));
  const failed = requests.filter((r) => r.status >= 400 || r.error !== '');
  const kinds = [...new Set(assetRequests.map((r) => r.url.replace('app://renderer/pdfjs/', '').split('/')[0] ?? ''))].sort();
  summary.push(
    `decoder files main served: ${[...new Set(wasm)].join(', ')}; JavaScript fallbacks requested: ${String(fallbacks.length)}; failed requests: ${String(failed.length)}`,
    `pdf.js asset folders requested: ${kinds.join(', ')}`,
    `fonts registered in the worker after the vector page: ${String(facts.fonts.total)} (${String(facts.fonts.loaded)} loaded); policy violations in the worker: ${String(facts.violations.length)}`,
  );
  data.requests = { wasm, fallbacks, failed, kinds, count: requests.length };
  data.facts = facts;

  // One page of a multi-sheet set: only part of the file is read.
  const set = await gate.call('w1', 'open', { url: gate.source('set-12-sheets.pdf'), pageNumber: 7 });
  const setPage = await gate.call('w1', 'whole', { scale: 75 / 72, half: 4, points: [] });
  const setStats = await gate.call('w1', 'sourceStats', undefined);
  const setRequests = (await gate.takeRequests()).filter((r) => r.url.startsWith('ptk://'));
  summary.push(
    `set-12-sheets.pdf page 7 of ${String(set.numPages)}: ${String(setStats.bytesRead)} of ${String(setStats.fileBytes)} bytes read in ${String(setStats.rangeCalls)} ranged reads ` +
      `(${String(setRequests.filter((r) => r.status === 206).length)} answers 206, ${String(setRequests.filter((r) => r.status === 200).length)} answers 200), dark pixels ${(setPage.darkShare * 100).toFixed(2)} %`,
  );
  data.set = { set, setStats, darkShare: setPage.darkShare, statuses: setRequests.map((r) => r.status) };
  await gate.call('w1', 'warnings', undefined);

  // Withholding control 1: a decoder folder that is not there.
  await gate.call('w1', 'open', { url: gate.source('plan-arch-d-g4.pdf'), wasmDir: 'wasm-withheld' });
  const withheld = await gate.call('w1', 'whole', { scale: 75 / 72, half: 4, points: [] });
  const withheldWarnings = await gate.call('w1', 'warnings', undefined);
  // Withholding control 2: the folders named as URL objects, as 8.10 words it.
  await gate.call('w1', 'open', { url: gate.source('plan-arch-d-g4.pdf'), assetUrls: 'url-object' });
  const asObjects = await gate.call('w1', 'whole', { scale: 75 / 72, half: 4, points: [] });
  const asObjectsWarnings = await gate.call('w1', 'warnings', undefined);
  await gate.call('w1', 'close', undefined);
  summary.push(
    `withholding control, decoder folder missing: G4 page dark pixels ${(withheld.darkShare * 100).toFixed(2)} % (blank), ${String(withheldWarnings.length)} warnings captured, first: ${withheldWarnings[0] ?? '(none)'}`,
    `asset folders given as URL objects (the wording of 8.10): G4 page dark pixels ${(asObjects.darkShare * 100).toFixed(2)} %, ${String(asObjectsWarnings.length)} warnings captured, first: ${asObjectsWarnings[0] ?? '(none)'}`,
  );
  data.withheld = { darkShare: withheld.darkShare, warnings: withheldWarnings };
  data.asObjects = { darkShare: asObjects.darkShare, warnings: asObjectsWarnings };
  record('raster-setup', summary, data);

  for (const [name, p] of Object.entries(pages)) {
    expect(p.warnings, `${name}: no warning may be captured`).toEqual([]);
    expect(p.darkShare, `${name}: the page must carry ink`).toBeGreaterThan(0.002);
    expect(p.alpha, `${name}: opaque`).toBe(255);
  }
  expect([...new Set(wasm)].sort()).toEqual(['wasm/jbig2.wasm 200', 'wasm/openjpeg.wasm 200']);
  expect(fallbacks).toEqual([]);
  expect(failed).toEqual([]);
  expect(facts.violations).toEqual([]);
  expect(facts.fonts.total).toBeGreaterThan(0);
  expect(setStats.failures).toEqual([]);
  expect(setStats.rangeCalls).toBeGreaterThan(0);
  expect(setStats.bytesRead).toBeLessThan(setStats.fileBytes);
  expect(setRequests.every((r) => r.status === 206)).toBe(true);
  expect(setPage.darkShare).toBeGreaterThan(0.002);
  // The controls: the same page is blank without its decoder, and the capture says why.
  expect(withheld.darkShare).toBeLessThan(0.0001);
  expect(withheldWarnings.some((w) => w.startsWith('[parse] Warning:'))).toBe(true);
  expect(asObjects.darkShare).toBeLessThan(0.0001);
  expect(asObjectsWarnings.some((w) => w.startsWith('[parse] Warning:'))).toBe(true);
});
