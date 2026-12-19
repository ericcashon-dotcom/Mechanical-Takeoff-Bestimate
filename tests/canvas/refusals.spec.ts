/**
 * What import refuses and what it says (docs/ARCHITECTURE.md 8.9, 8.11 Q6, Q7, Q10), inside
 * the pinned Electron:
 *
 *   - a damaged file and a password-protected file are refused with their messages, by the
 *     exception pdf.js raises (so an upgrade that starts "repairing" a cut-off file, or
 *     opening a locked one, is noticed); their copies in the project are removed;
 *   - a file that is no PDF is refused before it is copied; an owner-password file imports;
 *     one bad file in a batch sinks nothing;
 *   - a blank page is noted; sheets are named by page label, or by file name and page;
 *   - a worker that does not answer is given up on after the timeout: "not responding".
 */
import fs from 'node:fs';
import { IMPORT_MESSAGES } from '../../src/raster/messages';
import { DAMAGED_PREFIX, attach, expect, record, test } from './support/canvasFixtures';

test('damaged, password-protected and unsupported files are refused with their messages; the rest of the batch is added', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const batch = ['truncated.pdf', 'encrypted-user.pdf', 'encrypted-user-aes256.pdf', 'not-a-pdf.pdf', 'no-such-file.pdf', 'encrypted-owner.pdf', 'encrypted-owner-aes256.pdf', 'encrypted-owner-rc4.pdf', 'blank-page.pdf', 'quick-letter.pdf'];
  const report = await canvas.call('importFixtures', batch);
  const rows = report.results.map((r) => ({ file: r.originalName, outcome: r.outcome, message: 'message' in r ? r.message : '', detail: 'detail' in r ? (r.detail ?? '') : '', sheets: r.outcome === 'imported' ? r.command.sheets.map((s) => s.name) : [], notes: r.outcome === 'imported' ? r.notes.map((n) => `${r.command.sheets.findIndex((s) => s.id === n.sheetId) + 1}:${n.note.kind}`) : [] }));
  const left = fs.readdirSync(canvas.sourcesDir).sort();
  const logs = await canvas.call('logs');
  record(
    'refusals',
    rows.map((r) => `${r.file}: ${r.outcome}${r.message !== '' ? ` "${r.message}"` : ''}${r.detail !== '' ? ` [${r.detail.split('\n')[0] ?? ''}]` : ''}${r.sheets.length > 0 ? ` sheets ${r.sheets.join(', ')}` : ''}${r.notes.length > 0 ? ` notes ${r.notes.join(', ')}` : ''}`),
    { report, hostCalls: canvas.hostCalls, left, logs },
  );

  expect(rows.map((r) => [r.file, r.outcome])).toEqual([
    ['truncated.pdf', 'damaged'],
    ['encrypted-user.pdf', 'password'],
    ['encrypted-user-aes256.pdf', 'password'],
    ['not-a-pdf.pdf', 'damaged'],
    ['no-such-file.pdf', 'could-not-copy'],
    ['encrypted-owner.pdf', 'imported'],
    ['encrypted-owner-aes256.pdf', 'imported'],
    ['encrypted-owner-rc4.pdf', 'imported'],
    ['blank-page.pdf', 'imported'],
    ['quick-letter.pdf', 'imported'],
  ]);
  // onFile got each result as its file ended, in order.
  expect(report.onFile).toEqual(rows.map((r) => r.outcome));
  const byFile = Object.fromEntries(rows.map((r) => [r.file, r]));
  expect(byFile['truncated.pdf']?.message).toBe('This file is damaged or is not a PDF, so it could not be added.');
  expect(byFile['truncated.pdf']?.message).toBe(IMPORT_MESSAGES.damaged);
  // 8.11 Q10: by pdf.js's own exceptions.
  expect(byFile['truncated.pdf']?.detail).toMatch(/InvalidPDFException/);
  for (const file of ['encrypted-user.pdf', 'encrypted-user-aes256.pdf']) {
    expect(byFile[file]?.message).toBe('This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.');
    expect(byFile[file]?.detail).toMatch(/PasswordException/);
  }
  // A file named .pdf that main refuses as not a PDF is told it is damaged or not a PDF.
  expect(byFile['not-a-pdf.pdf']?.message).toBe(IMPORT_MESSAGES.damaged);
  expect(byFile['no-such-file.pdf']?.message).toContain('no-such-file.pdf');

  // The copy of every refused file is gone again; the copies of the added files are there.
  const added = canvas.hostCalls.filter((c) => c.op === 'add');
  const discarded = canvas.hostCalls.filter((c) => c.op === 'discard').map((c) => c.file);
  expect(added.map((c) => c.name)).toEqual(batch.filter((name) => name !== 'not-a-pdf.pdf' && name !== 'no-such-file.pdf'));
  expect(discarded).toEqual(added.filter((c) => ['truncated.pdf', 'encrypted-user.pdf', 'encrypted-user-aes256.pdf'].includes(c.name)).map((c) => c.file));
  expect(left).toEqual(
    added
      .filter((c) => !discarded.includes(c.file))
      .map((c) => c.file)
      .sort(),
  );

  // Owner-password files open silently and import as any other (8.9).
  for (const file of ['encrypted-owner.pdf', 'encrypted-owner-aes256.pdf', 'encrypted-owner-rc4.pdf']) {
    expect(byFile[file]?.sheets).toEqual([file.replace(/\.pdf$/, '')]);
    expect(byFile[file]?.notes).toEqual([]);
  }
  // Page labels name the sheets; the two empty pages are noted (8.11 Q7), the drawn one is not.
  expect(byFile['blank-page.pdf']?.sheets).toEqual(['BLANK-1', 'BLANK-2', 'P-001']);
  expect(byFile['blank-page.pdf']?.notes).toEqual(['1:blank-page', '2:blank-page']);
  expect(byFile['quick-letter.pdf']?.sheets).toEqual(['quick-letter']);

  // The data of the one importSheets command of a file: every field of the records (section 4).
  const quick = report.results.at(-1);
  if (quick?.outcome !== 'imported') throw new Error('quick-letter.pdf was not imported');
  const source = quick.command.sources[0];
  expect(quick.command.sources).toHaveLength(1);
  expect(source).toMatchObject({ kind: 'pdf', originalName: 'quick-letter.pdf', byteLength: fs.statSync(`${canvas.sourcesDir}/${source?.file ?? ''}`).size, pageCount: 1 });
  expect(source?.file).toBe(`${source?.id ?? ''}.pdf`);
  expect(source?.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(source?.importedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect(quick.command.sheets).toEqual([
    {
      id: expect.stringMatching(/^[0-9A-Za-z]{12}$/) as unknown,
      name: 'quick-letter',
      source: { sourceId: source?.id, pageIndex: 0 },
      raster: { widthPx: 1650, heightPx: 1275, pxPerInch: 150, pxPerPoint: 150 / 72, orientationTag: null, orientationApplied: false, pdfPage: { view: [0, 0, 792, 612], rotate: 0, userUnit: 1 } },
    },
  ]);
  // Every per-file result is in the log.
  for (const r of rows) expect(logs.some((l) => l.includes(`import: "${r.file}"`))).toBe(true);
});

test('Q6: a worker that does not answer is given up on after the timeout', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const before = await canvas.call('importFixtures', ['quick-letter.pdf']);
  const sheet = before.sheets[0];
  if (sheet === undefined) throw new Error('no sheet');

  // The same page, now with a worker that never answers a request that opens a file, and a
  // short timeout (the product's is 60 s).
  await canvas.call('init', { handle: canvas.handle, projectId: 'CanvasTest01', worker: 'stuck', timeoutMs: 1500, keep: true });
  const t0 = performance.now();
  const report = await canvas.call('importFixtures', ['quick-letter.pdf', 'plan-half-size.pdf']);
  const importMs = Math.round(performance.now() - t0);
  const handle = await canvas.call('open', sheet.id);
  const opened = await canvas.call('settle', handle);
  record(
    'refusals-timeout',
    [`a worker that does not answer, timeout 1500 ms: two files -> ${report.results.map((r) => r.outcome).join(', ')} in ${String(importMs)} ms; opening a sheet -> ${JSON.stringify(opened.status)}`],
    { report, opened, hostCalls: canvas.hostCalls },
  );
  expect(report.results.map((r) => r.outcome)).toEqual(['not-responding', 'not-responding']);
  for (const r of report.results) expect('message' in r ? r.message : '').toBe('The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff.');
  // The worker was ended and started again for the second file: it timed out on its own clock.
  expect(importMs).toBeGreaterThanOrEqual(2 * 1500);
  // Both copies were removed again.
  const added = canvas.hostCalls.filter((c) => c.op === 'add').slice(1);
  expect(canvas.hostCalls.filter((c) => c.op === 'discard').map((c) => c.file)).toEqual(added.map((c) => c.file));
  expect(opened.status.kind).toBe('failed');
  expect(opened.status.kind === 'failed' ? opened.status.message : '').toBe(IMPORT_MESSAGES['not-responding']);
});

test('Q11: a scan whose image data is damaged is added with the note that part of it could not be decoded', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  // The same drawings with the first bytes of their one image overwritten: the PDF is sound, the image is not.
  const batch = ['plan-jbig2.pdf', 'plan-jpx.pdf'].map((name) => `${DAMAGED_PREFIX}${name}`);
  const report = await canvas.call('importFixtures', batch);
  const logs = await canvas.call('logs');
  const rows = report.results.map((r) => ({
    file: r.originalName,
    outcome: r.outcome,
    notes: r.outcome === 'imported' ? r.notes.map((n) => n.note) : [],
    message: 'message' in r ? r.message : '',
  }));
  // Opening such a sheet draws it again: the note is on the sheet (in its manifest), and the job ends.
  const opened: { file: string; status: string; notes: string[] }[] = [];
  for (const sheet of report.sheets) {
    const handle = await canvas.call('open', sheet.id);
    const settled = await canvas.call('settle', handle);
    opened.push({ file: sheet.name, status: settled.status.kind, notes: settled.notes.map((n) => (n.kind === 'decode-warning' ? `decode-warning: ${n.warning}` : n.kind)) });
    await canvas.call('closeHandle', handle);
  }
  record(
    'refusals-damaged-image',
    [
      ...rows.map((r) => `${r.file}: ${r.outcome}${r.message !== '' ? ` "${r.message}"` : ''}; notes: ${r.notes.map((n) => (n.kind === 'decode-warning' ? `decode-warning "${n.warning}"` : n.kind)).join(' | ') || 'none'}`),
      ...opened.map((o) => `opened ${o.file}: ${o.status}; notes of the sheet: ${o.notes.join(' | ') || 'none'}`),
    ],
    { report, opened, logs: logs.filter((l) => l.includes('pdf.js')) },
  );
  expect(rows.map((r) => r.outcome)).toEqual(['imported', 'imported']);
  for (const r of rows) {
    // The sheet is still added (the estimator may need the rest of it), with the note of 8.11 Q11.
    expect(
      r.notes.some((n) => n.kind === 'decode-warning'),
      `${r.file}: a decode warning is noted`,
    ).toBe(true);
  }
  for (const o of opened) {
    expect(o.notes.some((n) => n.startsWith('decode-warning')), `${o.file}: the note stays on the sheet`).toBe(true);
  }
});
