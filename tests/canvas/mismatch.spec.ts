/**
 * The mismatch path of docs/ARCHITECTURE.md 8.5 and 8.12 (the bare-slice part: without the
 * two hash cases), at the raster service: what `status()` says when the drawing no longer
 * comes out as it was recorded. On these statuses the engine hides the takeoff by itself
 * (9.14); that half of the test belongs to the engine.
 *
 *   - re-rendered unchanged (tile set deleted): the content check passes, status `ready`;
 *   - 1 added to the sheet's recorded width: `size-mismatch`, with both sizes; the tiles
 *     are made at the size that came out, in a set of their own; the thumbnail is withheld;
 *   - the recorded page box altered: `content-mismatch` (page box);
 *   - the stored thumbnail replaced by its 180 degree turn, or by its mirror image, or
 *     taken away: `content-mismatch` (content); such a set is never trusted as cached.
 */
import { hidesTakeoff } from '../../src/raster/status';
import { statusMessage } from '../../src/raster/messages';
import type { RasterStatus } from '../../src/raster/api';
import { attach, expect, record, test } from './support/canvasFixtures';
import type { Canvas, HandleReport } from './support/canvasFixtures';

async function openFresh(canvas: Canvas, sheetId: string): Promise<{ report: HandleReport; thumbnail: { level: number; width: number; height: number } | null; handle: number }> {
  await canvas.call('clearTiles');
  const handle = await canvas.call('open', sheetId);
  const report = await canvas.call('settle', handle);
  const thumbnail = await canvas.call('thumbnail', handle);
  await canvas.call('closeHandle', handle);
  return { report, thumbnail, handle };
}

test('8.5: size, page-box and content mismatches are reported, and an unchanged drawing passes', async ({ app }) => {
  const canvas = await attach(app);
  await canvas.start();
  const fixture = 'plan-half-size.pdf';
  const imported = await canvas.call('importFixtures', [fixture]);
  const sheet = imported.sheets[0];
  if (sheet === undefined || sheet.pdfPage === null) throw new Error('no sheet');
  const { widthPx: W, heightPx: H } = sheet;
  const view = sheet.pdfPage.view;
  const summary: string[] = [];
  const data: Record<string, unknown> = {};
  const say = (what: string, status: RasterStatus): void => {
    summary.push(`${what}: ${JSON.stringify(status)}${statusMessage(status) !== null ? ` -> "${statusMessage(status) ?? ''}"` : ''}`);
  };

  // 1. Unchanged, twice: first render, then with the tile set deleted.
  const first = await openFresh(canvas, sheet.id);
  const second = await openFresh(canvas, sheet.id);
  say('unchanged, first render', first.report.status);
  say('unchanged, tile set deleted and rendered again', second.report.status);
  data.unchanged = [first, second];

  // 2. The recorded width one more than the drawing gives.
  await canvas.call('patchSheet', sheet.id, { widthPx: W + 1 });
  const size = await openFresh(canvas, sheet.id);
  const sizeStore = await canvas.call('store');
  // Opened again without deleting anything: the check runs again, the tiles are the cached ones.
  const sizeAgainHandle = await canvas.call('open', sheet.id);
  const sizeAgain = await canvas.call('settle', sizeAgainHandle);
  const sizeAgainStore = await canvas.call('store');
  await canvas.call('closeHandle', sizeAgainHandle);
  say('recorded width + 1', size.report.status);
  data.size = { size, sizeAgain, sets: sizeStore.sets };
  await canvas.call('patchSheet', sheet.id, { widthPx: W });

  // 3. The recorded page box moved by one point (the size stays what it was).
  await canvas.call('patchSheet', sheet.id, { view: [view[0] + 1, view[1], view[2] + 1, view[3]] });
  const box = await openFresh(canvas, sheet.id);
  say('recorded page box altered', box.report.status);
  data.box = box;
  await canvas.call('patchSheet', sheet.id, { view: [view[0], view[1], view[2], view[3]] });

  // 4. The stored thumbnail turned by 180 degrees.
  await canvas.call('thumbOp', sheet.id, 'turn180');
  const turned = await openFresh(canvas, sheet.id);
  const turnedStore = await canvas.call('store');
  const turnedAgainHandle = await canvas.call('open', sheet.id);
  const turnedAgain = await canvas.call('settle', turnedAgainHandle);
  await canvas.call('closeHandle', turnedAgainHandle);
  say('stored thumbnail turned 180 degrees', turned.report.status);
  data.turned = { turned, turnedAgain, sets: turnedStore.sets };
  await canvas.call('thumbOp', sheet.id, 'turn180');

  // 5. The stored thumbnail mirrored.
  await canvas.call('thumbOp', sheet.id, 'mirror');
  const mirrored = await openFresh(canvas, sheet.id);
  say('stored thumbnail mirrored', mirrored.report.status);
  data.mirrored = mirrored;
  await canvas.call('thumbOp', sheet.id, 'mirror');

  // 6. Everything put back: the drawing passes again.
  const restored = await openFresh(canvas, sheet.id);
  say('everything put back', restored.report.status);
  data.restored = restored;

  // 7. The stored thumbnail taken away: nothing to compare with.
  await canvas.call('thumbOp', sheet.id, 'delete');
  const gone = await openFresh(canvas, sheet.id);
  say('stored thumbnail missing', gone.report.status);
  data.gone = gone;

  record('mismatch', summary, data);

  // 1.
  for (const run of [first, second, restored]) {
    expect(run.report.status).toEqual({ kind: 'ready' });
    expect(hidesTakeoff(run.report.status)).toBe(false);
    expect(run.thumbnail).not.toBeNull();
    expect(run.report.pyramid.levels[0]).toMatchObject({ width: W, height: H });
  }

  // 2.
  expect(size.report.status).toEqual({ kind: 'size-mismatch', recorded: { width: W + 1, height: H }, actual: { width: W, height: H } });
  expect(hidesTakeoff(size.report.status)).toBe(true);
  expect(statusMessage(size.report.status)).toBe(
    `This drawing now comes out at ${String(W)} x ${String(H)} pixels; the takeoff on it was drawn at ${String(W + 1)} x ${String(H)}. To keep lines from landing in the wrong place, the takeoff on this sheet is hidden and cannot be changed. Nothing has been lost.`,
  );
  // The picture can still be seen: the pyramid and the tiles are those of the size that came out.
  expect(size.report.pyramid.levels[0]).toMatchObject({ width: W, height: H });
  expect(size.report.tiles.provisional + size.report.tiles.missing).toBe(0);
  expect(size.report.tiles.final).toBeGreaterThan(100);
  // The stored thumbnail belongs to the recorded picture: it is not handed out.
  expect(size.thumbnail).toBeNull();
  // One set, and its recipe carries the size that came out, not the recorded one.
  expect(sizeStore.sets).toHaveLength(1);
  expect((sizeStore.sets[0]?.manifest as { recipe: { widthPx: number; heightPx: number } }).recipe).toMatchObject({ widthPx: W, heightPx: H });
  expect(sizeAgain.status).toEqual(size.report.status);
  expect(sizeAgainStore.writes.slice(sizeStore.writes.length).filter((w) => !w.endsWith('manifest.json'))).toEqual([]);

  // 3.
  expect(box.report.status.kind).toBe('content-mismatch');
  expect(box.report.status.kind === 'content-mismatch' ? box.report.status.what : '').toBe('page-box');
  expect(hidesTakeoff(box.report.status)).toBe(true);
  expect(box.thumbnail).toBeNull();
  expect(statusMessage(box.report.status)).toBe(
    'This drawing now comes out differently from when the takeoff was drawn on it. To keep lines from landing in the wrong place, the takeoff on this sheet is hidden and cannot be changed. Nothing has been lost.',
  );
  expect(box.report.tiles.provisional + box.report.tiles.missing).toBe(0);

  // 4 and 5.
  for (const run of [turned, mirrored, gone]) {
    expect(run.report.status.kind).toBe('content-mismatch');
    expect(run.report.status.kind === 'content-mismatch' ? run.report.status.what : '').toBe('content');
    expect(hidesTakeoff(run.report.status)).toBe(true);
    expect(run.thumbnail).toBeNull();
    expect(run.report.tiles.provisional + run.report.tiles.missing).toBe(0);
  }
  // Such a set shares its folder with the set the takeoff was drawn on, so it is never
  // marked complete, and opening the sheet again runs the check again.
  expect((turnedStore.sets[0]?.manifest as { complete: boolean }).complete).toBe(false);
  expect(turnedAgain.status).toEqual(turned.report.status);
});
