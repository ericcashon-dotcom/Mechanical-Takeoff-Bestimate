/**
 * Never blank (docs/ARCHITECTURE.md 9.6, 9.13): a pan and zoom run with real wheel and drag
 * input over the 36 x 48 inch sheet (14,400 x 10,800 px), first WHILE its tiles are still
 * being rendered and then once it is sharp.
 *
 * Two witnesses, both must stay at zero:
 *
 *   - the engine's own count (its test hook): tile positions drawn with no picture of any
 *     level, in every frame it drew, from the first picture of the sheet on;
 *   - the screen: the engine is told to paint the paper under the tiles in a colour no
 *     drawing has, and screenshots taken in the middle of the run, without waiting for
 *     anything, must not show one pixel of it. A gap between two tiles would show the same way.
 *
 * The run is only a proof if stand-ins were really needed: the test also requires frames
 * that drew a coarser picture in place of a tile that had not arrived.
 *
 * Frame times are written down, not judged: this machine draws its canvases in software.
 */
import type { Point } from '../../src/core/index';
import { expect, record, test } from './support/canvasFixtures';
import { BLANK_COLOR, countColor, dragBy, shoot, startEngine } from './support/engineFixtures';
import type { Rig } from './support/engineFixtures';
import type { FrameStats } from './page/engineProtocol';

const SHEET = 'plan-arch-e-g4.pdf';

interface Phase {
  readonly name: string;
  readonly statuses: string[];
  readonly blankPixels: number[];
  readonly zooms: number[];
  stats: FrameStats | null;
  ms: number;
}

/** The scripted run: zoom in about several points, pan, zoom out, pan with Space, zoom far in, pan, zoom out again. */
async function panAndZoom(rig: Rig, phase: Phase): Promise<void> {
  const { page } = rig;
  const facts = await rig.facts();
  const at = (fx: number, fy: number): Point => ({ x: facts.host.left + fx * facts.host.width + 0.37, y: facts.host.top + fy * facts.host.height + 0.61 });
  const look = async (): Promise<void> => {
    // No waiting: whatever is on screen at this moment.
    const shot = await shoot(rig);
    phase.blankPixels.push(countColor(shot, [0, 255, 0]));
    phase.statuses.push(shot.facts.raster?.kind ?? 'none');
    phase.zooms.push(Number(shot.facts.view.zoom.toFixed(4)));
  };
  const wheel = async (where: Point, deltaY: number, times: number): Promise<void> => {
    await page.mouse.move(where.x, where.y);
    for (let i = 0; i < times; i++) await page.mouse.wheel(0, deltaY);
  };
  const t0 = Date.now();
  await wheel(at(0.3, 0.3), -100, 6);
  await look();
  await dragBy(page, at(0.5, 0.5), { x: -310.5, y: -204.25 }, 'middle', 8);
  await look();
  await wheel(at(0.7, 0.6), -100, 8);
  await look();
  await dragBy(page, at(0.5, 0.5), { x: 420.25, y: 260.5 }, 'middle', 8);
  await look();
  await wheel(at(0.2, 0.7), 100, 10);
  await look();
  await page.keyboard.down('Space');
  await dragBy(page, at(0.5, 0.5), { x: -255.5, y: 121.75 }, 'left', 8);
  await page.keyboard.up('Space');
  await look();
  await wheel(at(0.6, 0.4), -100, 14);
  await look();
  for (const delta of [
    { x: -500.5, y: 0 },
    { x: 0, y: -380.25 },
    { x: 380.75, y: 300.5 },
  ]) {
    await dragBy(page, at(0.5, 0.5), delta, 'middle', 6);
    await look();
  }
  await wheel(at(0.45, 0.55), 100, 12);
  await look();
  phase.ms = Date.now() - t0;
  phase.stats = await rig.call('frameStats', true);
}

test('a pan and zoom run shows no blank frame, while the sheet is still sharpening and once it is sharp', async ({ app }) => {
  const rig = await startEngine(app, { width: 1400, height: 860, blankColor: BLANK_COLOR });
  const imported = await rig.call('importFixtures', [SHEET]);
  const sheet = imported.sheets[0];
  if (sheet === undefined) throw new Error(`${SHEET} was not imported`);

  await rig.call('show', sheet.id);
  // From the first picture on (the thumbnail, read from the project): nothing may be blank after it.
  await rig.call('firstPicture');
  await rig.call('frames2');
  const first = await rig.call('frameStats', true);
  const statusAtStart = (await rig.facts()).raster?.kind;

  const sharpening: Phase = { name: 'while sharpening', statuses: [], blankPixels: [], zooms: [], stats: null, ms: 0 };
  await panAndZoom(rig, sharpening);

  await rig.call('idle');
  await rig.call('fit');
  await rig.call('idle');
  await rig.call('frameStats', true);
  const sharp: Phase = { name: 'sharp', statuses: [], blankPixels: [], zooms: [], stats: null, ms: 0 };
  await panAndZoom(rig, sharp);

  // At rest every position shows its own tile.
  await rig.call('idle');
  await rig.call('zoomBy', 1.37);
  await rig.call('idle');
  await rig.call('frameStats', true);
  await rig.call('zoomBy', 1.0001);
  await rig.call('idle');
  const atRest = await rig.call('frameStats');
  const restShot = await shoot(rig);
  const events = await rig.call('events');

  const line = (p: Phase): string =>
    `${p.name}: ${String(p.stats?.frames)} frames in ${String(p.ms)} ms, ${String(p.stats?.tileFrames)} of them drew tiles (levels ${p.stats?.levels.join(', ') ?? ''}); positions drawn from their own tile ${String(p.stats?.exact)}, from a stand-in ${String(p.stats?.standIn)} (in ${String(p.stats?.framesWithStandIn)} frames), with NO picture ${String(p.stats?.blank)}; ` +
    `pixels of the blank colour in ${String(p.blankPixels.length)} screenshots: ${String(p.blankPixels.reduce((s, v) => s + v, 0))}; raster status at the screenshots: ${[...new Set(p.statuses)].join(', ')}; zooms ${String(Math.min(...p.zooms))} to ${String(Math.max(...p.zooms))}; ` +
    `geometry canvas moved ${String(p.stats?.geometryMoved)} / redrawn ${String(p.stats?.geometryDrawn)} times; longest gap between two frames ${String(p.stats?.rafGapMaxMs)} ms (written down, not judged)`;
  record(
    'engine-panzoom',
    [
      `${SHEET}, ${String(sheet.widthPx)}x${String(sheet.heightPx)}; before the first picture the engine drew ${String(first.tileFramesWithoutPicture)} frame(s) of plain paper; raster status when the run began: ${String(statusAtStart)}`,
      line(sharpening),
      line(sharp),
      `at rest: ${String(atRest.exact)} positions from their own tile, ${String(atRest.standIn)} from a stand-in, ${String(atRest.blank)} with no picture; blank-colour pixels ${String(countColor(restShot, [0, 255, 0]))}; engine warnings: ${events.warnings.join(' | ') || 'none'}`,
    ],
    { first, statusAtStart, sharpening, sharp, atRest, events },
  );

  expect(statusAtStart, 'the run began while the sheet was still being rendered').toBe('rendering');
  expect(sharpening.statuses.filter((s) => s === 'rendering').length, 'screenshots taken while the sheet was still being rendered').toBeGreaterThan(0);
  for (const phase of [sharpening, sharp]) {
    expect(phase.stats?.blank, `${phase.name}: tile positions drawn with no picture`).toBe(0);
    expect(phase.stats?.tileFramesWithoutPicture, `${phase.name}: frames drawn with no picture at all`).toBe(0);
    expect(phase.blankPixels, `${phase.name}: pixels of the blank colour, per screenshot`).toEqual(phase.blankPixels.map(() => 0));
    expect(phase.stats?.tileFrames ?? 0, `${phase.name}: the tile layer was redrawn while the view moved`).toBeGreaterThan(20);
    expect(phase.statuses.length).toBe(11);
  }
  // The proof needs stand-ins to have been needed.
  expect(sharpening.stats?.standIn ?? 0, 'while sharpening, coarser pictures stood in for tiles').toBeGreaterThan(0);
  expect(sharp.statuses.every((s) => s === 'ready')).toBe(true);
  expect(atRest.exact, 'at rest every position shows its own tile').toBeGreaterThan(0);
  expect(atRest.standIn).toBe(0);
  expect(atRest.blank).toBe(0);
  expect(countColor(restShot, [0, 255, 0])).toBe(0);
  expect(events.warnings).toEqual([]);
});
