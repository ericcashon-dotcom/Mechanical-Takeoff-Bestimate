/**
 * How the raster service makes and hands out tiles (docs/ARCHITECTURE.md 8.2, 8.3, 8.6 to
 * 8.8, 8.14), inside the pinned Electron:
 *
 *   - the overview comes first and is provisional; the manifest is written after the tiles
 *     it lists; the thumbnail is written once, at import, and never again;
 *   - a complete cached set opens without the source being opened (8.5, last bullet);
 *   - a job that was paused (its handle closed) keeps its finished blocks, and the sheet
 *     opened again finishes it, upper levels included;
 *   - `prioritize` decides which block is rendered first;
 *   - the sheet on screen comes before an import that is running (8.2);
 *   - a Platform that can only hand over a source's bytes (no address) works as well;
 *   - a stored tile that does not decode is drawn again (8.11 E1).
 */
import { blockGrid, blockOfTile, overviewLevel, thumbnailLevel } from '../../src/raster/blocks';
import { BLOCK_FAILURE_MESSAGE } from '../../src/raster/messages';
import { attach, expect, expectedLevel0, loadTruth, measureSheet, record, test } from './support/canvasFixtures';

/** `<recipe>/<level>/<col>_<row>.<ext>` or `<recipe>/manifest.json` -> what was written. */
function parseWrite(write: string): { manifest: boolean; level: number; col: number; row: number } {
  const m = /^[0-9a-f]{16}\/(?:(manifest\.json)|(\d+)\/(\d+)_(\d+)\.(?:webp|jpg))$/.exec(write);
  if (m === null) throw new Error(`a write the tests do not know: ${write}`);
  return { manifest: m[1] !== undefined, level: Number(m[2] ?? -1), col: Number(m[3] ?? -1), row: Number(m[4] ?? -1) };
}

test('overview first, tiles before their manifest, one thumbnail, and a complete set opens without the source', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const fixture = 'plan-arch-d-g4.pdf';
  const imported = await canvas.call('importFixtures', [fixture]);
  const sheet = imported.sheets[0];
  if (sheet === undefined) throw new Error('no sheet');
  const { widthPx: W, heightPx: H } = sheet;
  const ko = overviewLevel(W, H);
  const kt = thumbnailLevel(W, H);
  const blocks = blockGrid(W, H).count;

  const afterImport = await canvas.call('store');
  const handle = await canvas.call('open', sheet.id);
  const thumb = await canvas.call('thumbnail', handle);
  const settled = await canvas.call('settle', handle);
  const store = await canvas.call('store');
  const writes = store.writes.map(parseWrite);
  const firstManifest = writes.findIndex((w) => w.manifest);
  const beforeFirstManifest = writes.slice(0, firstManifest);
  const statuses = settled.events.filter((e) => e.status !== undefined).map((e) => e.status);
  const firstTiles = settled.events.find((e) => e.tileLevels !== undefined)?.tileLevels ?? [];
  const manifest = store.sets[0]?.manifest as { complete: boolean; blocksDone: number[]; provisionalLevels: number[]; format: string; notes: string[]; recipe: Record<string, unknown> } | undefined;

  // The same sheet again: the set is complete, so nothing is rendered and the source is not opened.
  await canvas.call('closeHandle', handle);
  await canvas.takeRequests();
  const again = await canvas.call('open', sheet.id);
  const reopened = await canvas.call('settle', again);
  const requests = await canvas.takeRequests();
  const storeAfter = await canvas.call('store');

  record(
    'pipeline-order',
    [
      `${fixture}: ${String(W)}x${String(H)}, overview level ${String(ko)}, thumbnail level ${String(kt)}, ${String(blocks)} blocks; ${String(writes.length)} writes, ${String(writes.filter((w) => w.manifest).length)} of them the manifest; first ${String(firstManifest)} writes are levels ${[...new Set(beforeFirstManifest.map((w) => w.level))].join(', ')}`,
      `statuses: ${statuses.map((s) => (s?.kind === 'rendering' ? `rendering ${String(s.blocksDone)}/${String(s.blocksTotal)}` : (s?.kind ?? ''))).join(' -> ')}; ready after ${String(settled.settledMs)} ms; opened again: ${reopened.status.kind} after ${String(reopened.settledMs)} ms with ${String(requests.filter((r) => r.url.startsWith('ptk://')).length)} ptk:// requests`,
    ],
    { settled, reopened, manifest, thumb, requests },
  );

  // Import writes the thumbnail and no tile (the tile cache is keyed by the project's id, which importFiles is not given).
  expect(afterImport.thumbWrites[sheet.id]).toBe(1);
  expect(afterImport.writes).toEqual([]);
  // The never-blank stand-in: the thumbnail level, in register by its size.
  expect(thumb).toEqual({ level: kt, width: Math.ceil(W / 2 ** kt), height: Math.ceil(H / 2 ** kt) });

  // 8.7 step 1: the overview levels are written first, then the manifest that calls them provisional.
  expect(firstManifest).toBeGreaterThan(0);
  expect(beforeFirstManifest.every((w) => w.level >= ko)).toBe(true);
  expect(new Set(beforeFirstManifest.map((w) => w.level))).toEqual(new Set(settled.pyramid.levels.map((_, k) => k).filter((k) => k >= ko)));
  expect(firstTiles.length).toBe(beforeFirstManifest.length);
  expect(firstTiles.every((level) => level >= ko)).toBe(true);
  // 8.7 step 6: every tile is followed by a manifest write; the manifest is the last write.
  expect(writes.at(-1)?.manifest).toBe(true);
  // One manifest for the overview, one per block, one at the end.
  expect(writes.filter((w) => w.manifest)).toHaveLength(1 + blocks + 1);
  // Between two manifest writes, the level-0 tiles written belong to ONE block.
  let group = new Set<number>();
  for (const w of writes.slice(firstManifest + 1)) {
    if (w.manifest) {
      expect(group.size).toBeLessThanOrEqual(1);
      group = new Set();
    } else if (w.level === 0) {
      const block = blockOfTile(W, H, { level: 0, col: w.col, row: w.row });
      if (block !== null) group.add(block);
    }
  }
  // The handle starts as "rendering 0 of N" (no event: nothing changed); the overview's tiles
  // are announced without a status; then one step per block, then ready.
  expect(settled.events[0]?.status).toBeUndefined();
  expect(statuses).toEqual([...Array.from({ length: blocks }, (_, i) => ({ kind: 'rendering', blocksDone: i + 1, blocksTotal: blocks })), { kind: 'ready' }]);
  expect(settled.status).toEqual({ kind: 'ready' });
  expect(settled.tiles.provisional + settled.tiles.missing).toBe(0);
  expect(manifest?.complete).toBe(true);
  expect(manifest?.provisionalLevels).toEqual([]);
  expect(manifest?.blocksDone).toEqual(Array.from({ length: blocks }, (_, i) => i));
  expect(manifest?.recipe).toMatchObject({ rasterVersion: 1, renderer: 'pdfjs-dist@6.5.438', chromium: 156, widthPx: W, heightPx: H, pxPerPoint: sheet.pxPerPoint, tileSize: 512, source: { file: sheet.sourceFile, byteLength: sheet.sourceByteLength, pageIndex: 0 } });
  expect(manifest?.recipe).not.toHaveProperty('format');
  // The thumbnail is the reference of the content check: rendering never replaces it.
  expect(store.thumbWrites[sheet.id]).toBe(1);

  // Edge tiles are cropped, not padded (8.6).
  const level0 = settled.pyramid.levels[0];
  if (level0 === undefined) throw new Error('no level 0');
  expect(await canvas.call('tileSize', again, { level: 0, col: 0, row: 0 })).toEqual({ width: 512, height: 512 });
  expect(await canvas.call('tileSize', again, { level: 0, col: level0.cols - 1, row: level0.rows - 1 })).toEqual({ width: W - 512 * (level0.cols - 1), height: H - 512 * (level0.rows - 1) });
  const top = settled.pyramid.levels[settled.pyramid.maxLevel];
  expect(await canvas.call('tileSize', again, { level: settled.pyramid.maxLevel, col: 0, row: 0 })).toEqual({ width: top?.width, height: top?.height });
  expect(await canvas.call('tileSize', again, { level: 0, col: level0.cols, row: 0 })).toBeNull();

  // The cached, complete set: ready at once, nothing written, the source not asked for.
  expect(reopened.status).toEqual({ kind: 'ready' });
  expect(reopened.events.map((e) => e.status?.kind)).toEqual(['ready']);
  expect(storeAfter.writes).toEqual(store.writes);
  expect(requests.filter((r) => r.url.startsWith('ptk://'))).toEqual([]);
});

test('a paused job keeps its blocks; the sheet opened again finishes it, and prioritize picks the first block', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const fixture = 'plan-arch-e-g4.pdf';
  const tp = loadTruth(fixture).pages[0];
  if (tp === undefined) throw new Error('no truth page');
  const imported = await canvas.call('importFixtures', [fixture]);
  const sheet = imported.sheets[0];
  if (sheet === undefined) throw new Error('no sheet');
  const { widthPx: W, heightPx: H } = sheet;
  const grid = blockGrid(W, H);

  // The view is the bottom right corner of the sheet: the last block must come first.
  const corner = { minX: W - 200, minY: H - 200, maxX: W, maxY: H };
  const first = await canvas.call('open', sheet.id, corner);
  // Wait for the first block (the first level-0 tiles), then close the handle: the job pauses.
  await canvas.call('until', first, 'block');
  await canvas.call('closeHandle', first);
  const paused = await canvas.call('store');
  const firstLevel0 = paused.writes.map(parseWrite).find((w) => w.level === 0);

  const second = await canvas.call('open', sheet.id);
  const settled = await canvas.call('settle', second);
  const store = await canvas.call('store');
  const writes = store.writes.map(parseWrite);
  // How often each block was rendered: the number of times its first level-0 tile was written.
  const renders = new Map<number, number>();
  for (let b = 0; b < grid.count; b++) {
    const col = (b % grid.cols) * 8;
    const row = Math.floor(b / grid.cols) * 8;
    renders.set(b, writes.filter((w) => w.level === 0 && w.col === col && w.row === row).length);
  }
  const m = await measureSheet(canvas, second, tp, { width: W, height: H }, sheet.pxPerInch ?? expectedLevel0(tp).dpi);
  // The upper levels (4 and up) were made partly from stored level-3 tiles: they must be whole pictures.
  const upper: Record<number, { width: number; height: number } | null> = {};
  for (let k = 4; k <= settled.pyramid.maxLevel; k++) upper[k] = await canvas.call('tileSize', second, { level: k, col: 0, row: 0 });
  record(
    'pipeline-pause-resume',
    [
      `${fixture}: ${String(grid.count)} blocks; first block rendered with the view in the bottom right corner: tile ${String(firstLevel0?.col)}_${String(firstLevel0?.row)} (block ${String(firstLevel0 === undefined ? null : blockOfTile(W, H, firstLevel0))}); renders per block after pause and resume: ${[...renders.values()].join(' ')}`,
      `resumed sheet: ${settled.status.kind}, marks ${String(m.found)}/${String(m.n)}, worst ${String(m.max)} px; upper levels ${JSON.stringify(upper)}`,
    ],
    { settled, renders: [...renders], m, upper },
  );
  expect(firstLevel0).toBeDefined();
  if (firstLevel0 !== undefined) expect(blockOfTile(W, H, firstLevel0)).toBe(grid.count - 1);
  expect(settled.status).toEqual({ kind: 'ready' });
  expect(settled.tiles.provisional + settled.tiles.missing).toBe(0);
  // No block twice: what the paused job finished was kept.
  expect([...renders.values()]).toEqual(Array.from({ length: grid.count }, () => 1));
  expect(settled.pyramid.maxLevel).toBeGreaterThan(3);
  for (let k = 4; k <= settled.pyramid.maxLevel; k++) {
    const lv = settled.pyramid.levels[k];
    expect(upper[k]).toEqual({ width: Math.min(512, lv?.width ?? 0), height: Math.min(512, lv?.height ?? 0) });
  }
  expect(m.missing).toEqual([]);
  expect(m.max).toBeLessThanOrEqual(1.0);
});

test('the sheet on screen comes before a running import, and the import goes on afterwards', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const small = await canvas.call('importFixtures', ['quick-letter.pdf']);
  const sheet = small.sheets[0];
  if (sheet === undefined) throw new Error('no sheet');

  await canvas.takeRequests();
  await canvas.call('importStart', ['set-12-sheets.pdf']);
  await canvas.call('importReachedPage', 2);
  const handle = await canvas.call('open', sheet.id);
  const settled = await canvas.call('settle', handle);
  const whenSettled = await canvas.call('importSoFar');
  const report = await canvas.call('importResult');
  const requests = await canvas.takeRequests();
  const setFile = report.sheets[0]?.sourceFile ?? '(none)';
  // Each time the import opens its file again, pdf.js asks for the file's first bytes anew.
  const logs = await canvas.call('logs');
  record(
    'pipeline-scheduling',
    [
      `a sheet opened while page ${String(whenSettled.pages)} of 12 was being added: ${settled.status.kind} after ${String(settled.settledMs)} ms, with the import at page ${String(whenSettled.pages)} (ended: ${String(whenSettled.ended)}); the import then finished: ${String(report.sheets.length)} sheets in ${String(Math.round(report.ms))} ms`,
      `requests for the 12-page file: ${String(requests.filter((r) => r.url.endsWith(setFile)).length)}`,
    ],
    { settled, whenSettled, report: { ...report, progress: report.progress.length }, logs },
  );
  expect(settled.status).toEqual({ kind: 'ready' });
  // The sheet was drawn while the import still had pages to go.
  expect(whenSettled.ended).toBe(false);
  expect(whenSettled.pages).toBeGreaterThanOrEqual(2);
  expect(whenSettled.pages).toBeLessThan(12);
  // And the import lost nothing by stepping aside.
  expect(report.results.map((r) => r.outcome)).toEqual(['imported']);
  expect(report.sheets.map((s) => s.name)).toEqual(loadTruth('set-12-sheets.pdf').pages.map((p) => p.pageLabel));
  expect(report.sheets.map((s) => s.pageIndex)).toEqual(Array.from({ length: 12 }, (_, i) => i));
  expect(report.progress.filter((p) => p.page > 0).map((p) => p.page)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect(report.progress[0]).toEqual({ fileIndex: 0, fileCount: 1, fileName: 'set-12-sheets.pdf', page: 0, pageCount: null });
  expect(report.progress.at(-1)).toEqual({ fileIndex: 0, fileCount: 1, fileName: 'set-12-sheets.pdf', page: 12, pageCount: 12 });
});

test('a source that can only be read as bytes, and a stored tile that does not decode', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start({ sourceMode: 'bytes' });
  const fixture = 'plan-half-size.pdf';
  const tp = loadTruth(fixture).pages[0];
  if (tp === undefined) throw new Error('no truth page');
  const imported = await canvas.call('importFixtures', [fixture]);
  const sheet = imported.sheets[0];
  if (sheet === undefined) throw new Error('no sheet');
  const first = await canvas.call('open', sheet.id);
  const settled = await canvas.call('settle', first);
  const m = await measureSheet(canvas, first, tp, { width: sheet.widthPx, height: sheet.heightPx }, sheet.pxPerInch ?? 300);
  await canvas.call('closeHandle', first);

  // 8.11 E1: one tile of the finished set is spoiled in the store. The next reader gets
  // nothing for it, its block is drawn again, and then the tile is there.
  const before = await canvas.call('store');
  await canvas.call('spoilTile', first, { level: 0, col: 9, row: 1 });
  const second = await canvas.call('open', sheet.id);
  const opened = await canvas.call('settle', second);
  const spoiled = await canvas.call('tileSize', second, { level: 0, col: 9, row: 1 });
  await canvas.call('until', second, 'rendering');
  const repaired = await canvas.call('settle', second);
  const after = await canvas.call('tileSize', second, { level: 0, col: 9, row: 1 });
  const store = await canvas.call('store');
  const rewritten = store.writes.slice(before.writes.length).map(parseWrite);
  record(
    'pipeline-bytes-and-repair',
    [
      `${fixture} read as bytes (no address): ${settled.status.kind}, marks ${String(m.found)}/${String(m.n)}, worst ${String(m.max)} px`,
      `a spoiled tile: first read gives ${JSON.stringify(spoiled)}, then ${String(rewritten.filter((w) => !w.manifest).length)} tiles written again (blocks ${[...new Set(rewritten.filter((w) => w.level === 0).map((w) => blockOfTile(sheet.widthPx, sheet.heightPx, w)))].join(', ')}), status ${repaired.status.kind}, the tile now ${JSON.stringify(after)}`,
    ],
    { settled, m, opened, repaired, rewritten },
  );
  expect(settled.status).toEqual({ kind: 'ready' });
  expect(m.missing).toEqual([]);
  expect(m.max).toBeLessThanOrEqual(1.0);
  expect(opened.status).toEqual({ kind: 'ready' });
  expect(spoiled).toBeNull();
  expect(repaired.status).toEqual({ kind: 'ready' });
  expect(after).toEqual({ width: 512, height: 512 });
  // Only the block of the spoiled tile was drawn again (block 1 of 2: columns 8 and up).
  expect(new Set(rewritten.filter((w) => w.level === 0).map((w) => blockOfTile(sheet.widthPx, sheet.heightPx, w)))).toEqual(new Set([1]));
});

test('8.11 Q2 and Q5: a block that comes out blank or transparent stops the job with its message, and the overview stays', async ({ app }) => {
  const canvas = await attach(app);
  const fixture = 'plan-half-size.pdf';
  const rows: { worker: string; status: unknown; tiles: unknown; overviewTile: unknown; manifest: unknown }[] = [];
  // The program's worker with the test hook of 8.12: every block is wiped after pdf.js drew it.
  for (const worker of ['blank-blocks', 'transparent-blocks'] as const) {
    await canvas.start({ worker });
    const imported = await canvas.call('importFixtures', [fixture]);
    const sheet = imported.sheets[0];
    if (sheet === undefined) throw new Error('no sheet');
    const ko = overviewLevel(sheet.widthPx, sheet.heightPx);
    const handle = await canvas.call('open', sheet.id);
    const settled = await canvas.call('settle', handle);
    const overviewTile = await canvas.call('tileSize', handle, { level: ko, col: 0, row: 0 });
    const level0Tile = await canvas.call('tileSize', handle, { level: 0, col: 0, row: 0 });
    const store = await canvas.call('store');
    const manifest = store.sets[0]?.manifest as { complete: boolean; blocksDone: number[]; provisionalLevels: number[] } | undefined;
    rows.push({ worker, status: settled.status, tiles: settled.tiles, overviewTile, manifest });
    record(
      `pipeline-ink-check-${worker}`,
      [`${fixture}, every block wiped (${worker}): ${JSON.stringify(settled.status)}; tiles ${JSON.stringify(settled.tiles)}; an overview tile is still served: ${JSON.stringify(overviewTile)}`],
      { settled, manifest, overviewTile, level0Tile },
    );
    expect(imported.results.map((r) => r.outcome)).toEqual(['imported']);
    expect(settled.status.kind).toBe('failed');
    if (settled.status.kind !== 'failed') throw new Error('unreachable');
    expect(settled.status.message).toBe(BLOCK_FAILURE_MESSAGE);
    expect(settled.status.message).toBe('This drawing could not be drawn at full sharpness.');
    expect(settled.status.detail).toMatch(worker === 'blank-blocks' ? /came out blank/ : /came out transparent/);
    // No tile of the failed block was written; the overview stays, as provisional tiles.
    expect(settled.tiles.final).toBe(0);
    expect(settled.tiles.provisional).toBeGreaterThan(0);
    expect(overviewTile).not.toBeNull();
    expect(level0Tile).toBeNull();
    expect(manifest?.complete).toBe(false);
    expect(manifest?.blocksDone).toEqual([]);
    expect(store.writes.map(parseWrite).filter((w) => !w.manifest && w.level < ko)).toEqual([]);
  }
});
