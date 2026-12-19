/**
 * The engine's input rules and the two tools of the bare slice, with REAL pointer, wheel and
 * keyboard input inside the pinned Electron (docs/ARCHITECTURE.md 9.11, 9.13, 9.14 and
 * section 10; docs/PLAN.md, "What the bare slice contains").
 *
 *   - the fractional-click test of 9.13: a press at a fractional CSS position stores a point
 *     equal to `screenToSheet` of the UNROUNDED position;
 *   - the double-click rule: the second press of a double-click never adds a point;
 *   - navigation (wheel, middle drag, Space drag) never reaches the tool, never scrolls or
 *     zooms the page, and leaves a run in progress as it was;
 *   - Draw is refused with its message while the sheet has no scale; Calibrate asks its host
 *     and leaves nothing behind on Cancel, Esc or a tool switch;
 *   - with the takeoff hidden (by the engine itself on a size mismatch, or by the caller)
 *     nothing of it is drawn, hit-testing finds nothing and the tool gets no event;
 *   - fit, the zoom limits, the clamp, rotation as a view transform, and the view each sheet
 *     is given back when it is shown again.
 */
import { fitView, zoomLimits } from '../../src/core/index';
import type { Point } from '../../src/core/index';
import { expect, loadTruth, record, test } from './support/canvasFixtures';
import type { AppUnderTest, TruthPage } from './support/canvasFixtures';
import { clickAt, clickError, clickSheetPoint, clientOf, dragBy, pointerSlack, sheetAt, sheetPoints, shoot, startEngine, viewportOf } from './support/engineFixtures';
import type { EngineFacts, Rig, Shot } from './support/engineFixtures';
import type { EngineSheetFacts } from './page/engineProtocol';

type TruthPagePlus = TruthPage & { readonly distances: readonly { readonly name: string; readonly a: string; readonly b: string; readonly feet: number; readonly label: string | null }[]; readonly runs: readonly { readonly name: string; readonly points: readonly string[] }[] };

interface Scene {
  readonly rig: Rig;
  readonly sheets: readonly EngineSheetFacts[];
  readonly sheet: EngineSheetFacts;
  readonly tp: TruthPagePlus;
  /** A truth point of the first drawing, sheet px. */
  at(name: string): Point;
}

/** Starts the page, adds the drawings and shows the first one. */
async function open(app: AppUnderTest, files: readonly string[]): Promise<Scene> {
  const rig = await startEngine(app, { width: 1400, height: 860 });
  const imported = await rig.call('importFixtures', files);
  expect(imported.outcomes.map((o) => o.outcome)).toEqual(files.map(() => 'imported'));
  const sheet = imported.sheets[0];
  const tp = loadTruth(files[0] ?? '').pages[0] as TruthPagePlus | undefined;
  if (sheet === undefined || tp === undefined) throw new Error('nothing was imported');
  await rig.call('show', sheet.id);
  await rig.call('firstPicture');
  const points = sheetPoints(tp.points, sheet);
  return {
    rig,
    sheets: imported.sheets,
    sheet,
    tp,
    at: (name) => {
      const p = points.get(name);
      if (p === undefined) throw new Error(`no truth point ${name}`);
      return p;
    },
  };
}

/** Sets the scale with the Calibrate tool: two real presses on the overall width and the text of its label. */
async function calibrate(scene: Scene): Promise<void> {
  const overall = scene.tp.distances.find((d) => d.name === 'overall-width');
  if (overall?.label == null) throw new Error('no labelled overall width');
  await scene.rig.call('tool', 'calibrate');
  await scene.rig.call('calibrationAnswer', { text: overall.label });
  await clickSheetPoint(scene.rig, scene.at(overall.a), { zoom: 2 });
  await clickSheetPoint(scene.rig, scene.at(overall.b), { zoom: 2 });
  expect(await scene.rig.call('calibration'), 'the sheet has a scale').not.toBeNull();
}

/** How many pixels of the canvas show the run colour (`#e11d8f`: red far above green). */
function runColourPixels(shot: Shot): number {
  const { picture, facts } = shot;
  const d = facts.devicePixelRatio;
  let n = 0;
  for (let y = Math.ceil(facts.host.top * d); y < Math.floor((facts.host.top + facts.host.height) * d); y++) {
    for (let x = Math.ceil(facts.host.left * d); x < Math.floor((facts.host.left + facts.host.width) * d); x++) {
      const i = 3 * (y * picture.width + x);
      if ((picture.rgb[i] ?? 0) - (picture.rgb[i + 1] ?? 0) > 120) n++;
    }
  }
  return n;
}

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

test('9.13: a press at a fractional CSS position stores a point equal to screenToSheet of the unrounded position', async ({ app }) => {
  const scene = await open(app, ['plan-arch-d-jpeg.pdf']);
  const { rig } = scene;
  const rows: { what: string; zoom: number; sent: Point; stored: Point; errorPx: number; allowedPx: number; roundedWouldBePx: number }[] = [];
  const check = (what: string, facts: EngineFacts, sent: Point, stored: Point): void => {
    const e = clickError({ client: sent, facts }, stored);
    rows.push({ what, zoom: facts.view.zoom, sent, stored, errorPx: e.error, allowedPx: e.allowed, roundedWouldBePx: dist(sheetAt(facts, { x: Math.round(sent.x), y: Math.round(sent.y) }), sheetAt(facts, sent)) });
  };
  const centre = { x: scene.sheet.widthPx / 2, y: scene.sheet.heightPx / 2 };

  // Calibrate at a zoom of 0.125, where one CSS pixel is 8 sheet pixels (9.11), with fractional presses.
  await rig.call('tool', 'calibrate');
  await rig.call('calibrationAnswer', { text: '100' });
  await rig.call('setView', { zoom: 0.125, rotation: 0, cx: centre.x, cy: centre.y });
  let facts = await rig.facts();
  const endA = { x: facts.host.left + 311.37, y: facts.host.top + 240.61 };
  const endB = { x: facts.host.left + 903.83, y: facts.host.top + 262.29 };
  await clickAt(rig.page, endA);
  await clickAt(rig.page, endB);
  const calibration = await rig.call('calibration');
  if (calibration === null) throw new Error('no scale was set');
  check('calibration end A', facts, endA, calibration.a);
  check('calibration end B', facts, endB, calibration.b);

  // Draw one run with a press at each of several zooms, each at a fractional position.
  await rig.call('tool', 'draw');
  const presses: { facts: EngineFacts; sent: Point }[] = [];
  for (const [i, zoom] of [0.125, 0.3317, 1, 3.7, 16].entries()) {
    await rig.call('setView', { zoom, rotation: 0, cx: centre.x + 13.7 * i, cy: centre.y - 9.1 * i });
    facts = await rig.facts();
    const sent = { x: facts.host.left + 400.37 + 60 * i, y: facts.host.top + 250.61 + 41 * i };
    await clickAt(rig.page, sent);
    presses.push({ facts, sent });
  }
  await rig.page.keyboard.press('Enter');
  const runs = await rig.call('runs');
  const events = await rig.call('events');
  for (const [i, press] of presses.entries()) {
    const stored = runs[0]?.vertices[i];
    if (stored === undefined) throw new Error(`the run has no vertex ${String(i)}`);
    check(`vertex ${String(i + 1)}`, press.facts, press.sent, stored);
  }

  record(
    'engine-input-fractional-click',
    [
      ...rows.map(
        (r) =>
          `${r.what} at zoom ${String(r.zoom)}: sent (${String(r.sent.x)}, ${String(r.sent.y)}), stored (${String(r.stored.x)}, ${String(r.stored.y)}) sheet px: ${r.errorPx.toExponential(2)} px from screenToSheet of the unrounded position (a 32-bit float allows ${r.allowedPx.toExponential(2)}); the position rounded to whole pixels would be ${r.roundedWouldBePx.toFixed(3)} px away`,
      ),
      `DOM events on the host: ${JSON.stringify(events.dom)}`,
    ],
    { rows, events },
  );

  expect(runs).toHaveLength(1);
  expect(runs[0]?.vertices).toHaveLength(presses.length);
  for (const r of rows) {
    expect(r.errorPx, `${r.what}: distance from screenToSheet of the unrounded position, sheet px`).toBeLessThanOrEqual(r.allowedPx);
    // The test can tell the two apart: a rounded position would be at least a thousand times further.
    expect(r.roundedWouldBePx, `${r.what}: what rounding would cost`).toBeGreaterThan(1000 * r.allowedPx);
  }
  // 9.13: no pointerdown is ever default-prevented, so every press has its compatibility mousedown.
  expect(events.dom['pointerdown:0']).toBe(7);
  expect(events.dom['mousedown:0']).toBe(7);
  expect(Object.keys(events.dom).filter((k) => k.startsWith('pointerdown') && k.endsWith(':prevented'))).toEqual([]);
  expect(events.toolDowns, 'each press reached the tool once, as a single click').toEqual([1, 1, 1, 1, 1, 1, 1]);
});

test('the second press of a double-click never adds a point: it ends the run, or drops a start point with no segment', async ({ app }) => {
  const scene = await open(app, ['quick-letter-skew.pdf']);
  const { rig } = scene;
  await calibrate(scene);
  await rig.call('tool', 'draw');
  await rig.call('events', true);
  const run = scene.tp.runs.find((r) => r.name === 'RUN-2');
  if (run === undefined) throw new Error('no RUN-2');
  const p = run.points.map((name) => scene.at(name));
  const point = (i: number): Point => {
    const found = p[i];
    if (found === undefined) throw new Error(`RUN-2 has no point ${String(i)}`);
    return found;
  };
  const state = async (): Promise<string> => (await rig.facts()).tool?.state ?? 'no tool';
  const vertexCounts = async (): Promise<number[]> => (await rig.call('runs')).map((r) => r.vertices.length);
  const steps: string[] = [];
  const note = async (what: string): Promise<void> => void steps.push(`${what}: runs ${JSON.stringify(await vertexCounts())}, tool ${await state()}`);

  // 1. click, click, double-click: three points, and the second press of the double-click adds none.
  await clickSheetPoint(rig, point(0), { zoom: 3 });
  await clickSheetPoint(rig, point(1), { zoom: 3 });
  await clickSheetPoint(rig, point(2), { zoom: 3, clickCount: 2 });
  await note('click, click, double-click');
  expect(await vertexCounts()).toEqual([3]);
  expect(await state()).toBe('idle');

  // 2. a double-click with nothing in progress: its first press sets a start point, its second drops it.
  await clickSheetPoint(rig, point(3), { zoom: 3, clickCount: 2 });
  await note('double-click with nothing in progress');
  expect(await vertexCounts()).toEqual([3]);
  expect(await state()).toBe('idle');

  // 3. click, then a double-click on the SAME spot as the last point: the first press is too close to add (under 2 screen px), the second ends.
  await clickSheetPoint(rig, point(3), { zoom: 3 });
  await clickSheetPoint(rig, point(4), { zoom: 3 });
  const facts = await rig.facts();
  await clickAt(rig.page, clientOf(facts, point(4)), { clickCount: 2 });
  await note('click, click, double-click on the last point');
  expect(await vertexCounts()).toEqual([3, 2]);
  expect(await state()).toBe('idle');

  // 4. a triple click is still not a point.
  await clickSheetPoint(rig, point(5), { zoom: 3 });
  await clickSheetPoint(rig, point(6), { zoom: 3, clickCount: 3 });
  await note('click, triple click');
  expect(await vertexCounts()).toEqual([3, 2, 2]);
  expect(await state()).toBe('idle');

  const events = await rig.call('events');
  record('engine-input-double-click', [...steps, `click counts the tool was given: ${events.toolDowns.join(', ')}`, `DOM events on the host: ${JSON.stringify(events.dom)}`], { steps, events });
  // The click count comes from the compatibility mousedown of each press (9.11).
  expect(events.toolDowns).toEqual([1, 1, 1, 2, 1, 2, 1, 1, 1, 2, 1, 1, 2, 3]);
  expect(events.dom['dblclick:0'], 'the dblclick events arrived and were not used').toBe(4);
  expect(events.refusals).toEqual([]);
});

test('wheel, middle drag and Space drag move the view, never reach the tool, never move the page, and a run in progress goes on', async ({ app }) => {
  const scene = await open(app, ['quick-letter-skew.pdf']);
  const { rig } = scene;
  const { page } = rig;
  await calibrate(scene);
  await rig.call('tool', 'draw');
  // The page itself can scroll, so a wheel event that is not cancelled would show.
  await page.evaluate(() => {
    document.documentElement.style.overflow = 'auto';
    document.documentElement.style.height = 'auto';
    document.body.style.overflow = 'visible';
    document.body.style.height = '5000px';
  });
  const start = scene.at('R1.1');
  const end = scene.at('R1.2');
  const lines: string[] = [];

  // A run in progress: one start point, nothing stored yet.
  await clickSheetPoint(rig, start, { zoom: 1.3 });
  expect((await rig.facts()).tool?.state).toBe('started');
  await rig.call('events', true);

  // ---- wheel: zooms about the cursor ----
  let before = await rig.facts();
  const cursor = { x: before.host.left + 412.37, y: before.host.top + 301.61 };
  await page.mouse.move(cursor.x, cursor.y);
  const under = sheetAt(before, cursor);
  await page.mouse.wheel(0, -100);
  await rig.call('frames2');
  let after = await rig.facts();
  const plainFactor = after.view.zoom / before.view.zoom;
  const moved = dist(sheetAt(after, cursor), under);
  const wheelSlack = Math.hypot(pointerSlack(cursor.x), pointerSlack(cursor.y)) * (1 / before.view.zoom + 1 / after.view.zoom) + 1e-9;
  lines.push(`wheel -100 at (${String(cursor.x)}, ${String(cursor.y)}): zoom x${plainFactor.toFixed(4)}; the sheet point under the cursor moved ${moved.toExponential(2)} sheet px (a 32-bit float pointer allows ${wheelSlack.toExponential(2)}); page scroll ${String(after.page.scrollY)}, page zoom ${String(after.page.visualViewportScale)}`);
  expect(plainFactor, 'wheel up zooms in').toBeGreaterThan(1);
  expect(moved, 'the sheet point under the cursor stays under it').toBeLessThanOrEqual(wheelSlack);
  expect(after.cursor, 'the cursor event follows the view').not.toBeNull();
  expect(dist(after.cursor ?? { x: 0, y: 0 }, under)).toBeLessThanOrEqual(wheelSlack);

  // ---- Ctrl + wheel (what a touchpad pinch sends): zooms the sheet more, never the page ----
  before = after;
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -40);
  await page.keyboard.up('Control');
  await rig.call('frames2');
  after = await rig.facts();
  const ctrlFactor = after.view.zoom / before.view.zoom;
  lines.push(`Ctrl + wheel -40: zoom x${ctrlFactor.toFixed(4)} (a plain wheel of -40 would be x${Math.pow(plainFactor, 0.4).toFixed(4)}); page zoom ${String(after.page.visualViewportScale)}, devicePixelRatio ${String(after.devicePixelRatio)}`);
  expect(ctrlFactor, 'Ctrl + wheel has the larger gain').toBeGreaterThan(Math.pow(plainFactor, 0.4) * 1.05);
  expect(after.devicePixelRatio).toBe(before.devicePixelRatio);

  // ---- middle drag: pans by exactly the pointer's movement ----
  before = after;
  const grab = { x: before.host.left + 500.25, y: before.host.top + 400.75 };
  const held = sheetAt(before, grab);
  const delta = { x: 83.4, y: -47.3 };
  await dragBy(page, grab, delta, 'middle');
  await rig.call('frames2');
  after = await rig.facts();
  const landed = clientOf(after, held);
  const panError = dist(landed, { x: grab.x + delta.x, y: grab.y + delta.y });
  const panSlack = 2 * Math.hypot(pointerSlack(grab.x + delta.x), pointerSlack(grab.y + delta.y)) + 1e-9;
  lines.push(`middle drag by (${String(delta.x)}, ${String(delta.y)}): the sheet point that was grabbed is ${panError.toExponential(2)} CSS px from the pointer (allowed ${panSlack.toExponential(2)})`);
  expect(panError, 'the grabbed point follows the pointer').toBeLessThanOrEqual(panSlack);

  // ---- a middle drag released OUTSIDE the canvas (over the bar) still ends ----
  before = after;
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(grab.x + 20, before.host.top - 15);
  await page.mouse.up({ button: 'middle' });
  const released = await rig.facts();
  await page.mouse.move(grab.x + 140, grab.y + 90);
  await rig.call('frames2');
  after = await rig.facts();
  lines.push(`middle drag released over the bar: the view moved ${String(dist({ x: released.view.cx, y: released.view.cy }, { x: after.view.cx, y: after.view.cy }))} sheet px after the release (must be 0)`);
  expect(after.view, 'no pan goes on after a release outside the canvas').toEqual(released.view);
  expect(released.view.cy, 'the drag itself panned, also outside the canvas').not.toBe(before.view.cy);

  // ---- Space + left drag: pans in any tool ----
  before = after;
  const heldBySpace = sheetAt(before, grab);
  await page.mouse.move(grab.x, grab.y);
  await page.keyboard.down('Space');
  const cursorHeld = (await rig.facts()).cursorStyle;
  await page.mouse.down();
  await page.mouse.move(grab.x - 35.5, grab.y + 22.25, { steps: 3 });
  const cursorDragging = (await rig.facts()).cursorStyle;
  await page.mouse.up();
  await page.keyboard.up('Space');
  await rig.call('frames2');
  after = await rig.facts();
  const spaceError = dist(clientOf(after, heldBySpace), { x: grab.x - 35.5, y: grab.y + 22.25 });
  lines.push(`Space + left drag by (-35.5, 22.25): the grabbed point is ${spaceError.toExponential(2)} CSS px from the pointer; cursor ${cursorHeld} while Space is held, ${cursorDragging} while dragging, ${after.cursorStyle} afterwards`);
  expect(spaceError).toBeLessThanOrEqual(panSlack);
  expect([cursorHeld, cursorDragging, after.cursorStyle]).toEqual(['grab', 'grabbing', 'crosshair']);

  // ---- none of it reached the tool, and none of it moved the page ----
  const events = await rig.call('events');
  lines.push(`presses the tool was given during all of this: ${String(events.toolDowns.length)}; tool state ${String(after.tool?.state)}; DOM events on the host: ${JSON.stringify(events.dom)}`);
  expect(events.toolDowns, 'no navigation press reached the tool').toEqual([]);
  expect(after.tool?.state, 'the run in progress is still in progress').toBe('started');
  expect(after.page, 'the page neither scrolled nor zoomed').toEqual({ scrollX: 0, scrollY: 0, visualViewportScale: 1 });
  // 9.13: the wheel is always cancelled; the middle button's pointerdown is not, and its mousedown (where autoscroll starts) is.
  expect(events.dom['wheel:0:prevented']).toBe(2);
  expect(events.dom['wheel:0']).toBeUndefined();
  expect(events.dom['pointerdown:1']).toBe(2);
  expect(events.dom['mousedown:1:prevented']).toBe(2);

  // ---- the run goes on from its start point ----
  const second = await clickSheetPoint(rig, end, { zoom: 1.7 });
  await page.keyboard.press('Enter');
  const runs = await rig.call('runs');
  record('engine-input-navigation', [...lines, `the run after all of it: ${JSON.stringify(runs[0]?.vertices)}`], { lines, events, runs });
  expect(runs).toHaveLength(1);
  const [v0, v1] = runs[0]?.vertices ?? [];
  if (v0 === undefined || v1 === undefined) throw new Error('the run has no two vertices');
  expect(dist(v0, start), 'the start point set before the navigation, sheet px').toBeLessThan(1e-3);
  expect(clickError(second, v1).error).toBeLessThanOrEqual(clickError(second, v1).allowed);
});

test('Draw is refused with its message while the sheet has no scale; Calibrate asks its host and leaves nothing behind on Cancel, Esc or a tool switch', async ({ app }) => {
  const scene = await open(app, ['quick-letter-skew.pdf']);
  const { rig } = scene;
  const a = scene.at('TOP2.0');
  const b = scene.at('TOP2.1');
  const lines: string[] = [];

  // Draw on a sheet with no scale.
  await rig.call('tool', 'draw');
  await clickSheetPoint(rig, a, { zoom: 1 });
  await clickSheetPoint(rig, b, { zoom: 1 });
  let events = await rig.call('events', true);
  lines.push(`Draw on a sheet with no scale: ${events.refusals.join(' | ')}; runs ${String((await rig.call('runs')).length)}`);
  expect(events.refusals).toEqual(['no-scale: Calibrate this sheet first (C)', 'no-scale: Calibrate this sheet first (C)']);
  expect(await rig.call('runs')).toEqual([]);
  expect((await rig.facts()).tool?.state).toBe('idle');

  // Calibrate: the hint follows the two clicks, then the host is asked.
  await rig.call('tool', 'calibrate');
  await rig.call('calibrationAnswer', 'hold');
  const hints = [(await rig.facts()).tool?.hint];
  const pressA = await clickSheetPoint(rig, a, { zoom: 0.9, at: { x: 300.4, y: 300.6 } });
  hints.push((await rig.facts()).tool?.hint);
  const pressB = await clickSheetPoint(rig, b, { zoom: 2.2, at: { x: 700.2, y: 420.9 } });
  hints.push((await rig.facts()).tool?.hint);
  let requests = await rig.call('calibrationRequests');
  lines.push(`Calibrate hints: ${hints.map((h) => `"${String(h)}"`).join(' -> ')}`);
  lines.push(`the host was asked: ${JSON.stringify(requests[0])}`);
  expect(hints).toEqual(['Click one end of a long dimension you can read (one running straight across or straight up and down is best)', 'Click the other end', 'Type the real distance between the two points']);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ sheetId: scene.sheet.id, aZoom: 0.9, bZoom: 2.2, aborted: false, answer: 'pending' });
  const asked = requests[0];
  if (asked === undefined) throw new Error('no request');
  expect(clickError(pressA, asked.a).error).toBeLessThanOrEqual(clickError(pressA, asked.a).allowed);
  expect(clickError(pressB, asked.b).error).toBeLessThanOrEqual(clickError(pressB, asked.b).allowed);
  // A press on the canvas while the host is asking is not another end.
  await clickSheetPoint(rig, a, { zoom: 1 });
  expect((await rig.facts()).tool?.state).toBe('asking');

  // Cancel.
  await rig.call('calibrationAnswer', { text: null });
  expect(await rig.call('calibration'), 'Cancel sets no scale').toBeNull();
  expect((await rig.facts()).tool?.state).toBe('idle');

  // A tool switch while the host is asking: the request is aborted, and a late answer sets nothing.
  await rig.call('calibrationAnswer', 'hold');
  await clickSheetPoint(rig, a, { zoom: 1 });
  await clickSheetPoint(rig, b, { zoom: 1 });
  await rig.call('tool', 'draw');
  requests = await rig.call('calibrationRequests');
  expect(requests[1]).toMatchObject({ aborted: true, answer: 'pending' });
  await rig.call('calibrationAnswer', { text: "28'" });
  expect(await rig.call('calibration'), 'an answer to an abandoned request sets no scale').toBeNull();
  lines.push(`tool switched while the host was asking: request aborted ${String(requests[1]?.aborted)}; scale after a late answer: ${JSON.stringify(await rig.call('calibration'))}`);

  // Esc drops the first end.
  await rig.call('tool', 'calibrate');
  await clickSheetPoint(rig, a, { zoom: 1 });
  expect((await rig.facts()).tool?.state).toBe('first');
  await rig.page.keyboard.press('Escape');
  expect((await rig.facts()).tool?.state).toBe('idle');

  // A distance that cannot be read is not a scale (the dialog would not offer Set scale).
  await rig.call('calibrationAnswer', { text: 'twenty-eight' });
  await clickSheetPoint(rig, a, { zoom: 1 });
  await clickSheetPoint(rig, b, { zoom: 1 });
  expect(await rig.call('calibration')).toBeNull();

  // Set scale; then Draw works; undo takes the scale away again.
  await rig.call('calibrationAnswer', { text: '28\'-0"' });
  await clickSheetPoint(rig, a, { zoom: 1 });
  await clickSheetPoint(rig, b, { zoom: 1 });
  const calibration = await rig.call('calibration');
  events = await rig.call('events');
  lines.push(`Set scale: ${JSON.stringify(calibration)}; keys the tools handled: ${events.keysHandled.join(', ')}`);
  expect(calibration).toMatchObject({ distanceFt: 28, enteredText: '28\'-0"', aZoom: 1, bZoom: 1 });
  expect(events.calibrated).toEqual([scene.sheet.id]);
  expect(events.keysHandled).toEqual(['Escape']);
  expect(await rig.call('undo')).toBe(true);
  expect(await rig.call('calibration'), 'undo takes the scale away').toBeNull();
  expect(await rig.call('redo')).toBe(true);
  expect(await rig.call('calibration')).not.toBeNull();
  record('engine-input-tools', lines, { requests: await rig.call('calibrationRequests'), calibration, events });
});

test('9.14: with the takeoff hidden nothing of it is drawn, hit-testing finds nothing and the tool gets no event; the engine hides it by itself on a size mismatch', async ({ app }) => {
  const scene = await open(app, ['quick-letter-skew.pdf']);
  const { rig } = scene;
  await calibrate(scene);
  await rig.call('tool', 'draw');
  const p1 = scene.at('R1.1');
  const p2 = scene.at('R1.2');
  await clickSheetPoint(rig, p1, { zoom: 1 });
  await clickSheetPoint(rig, p2, { zoom: 1 });
  await rig.page.keyboard.press('Enter');
  await rig.call('fit');
  await rig.call('idle');
  const lines: string[] = [];
  const middle = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };

  /** What a state looks like: run-coloured pixels, hits on the run's middle, and whether a press reaches the tool. */
  const look = async (what: string): Promise<{ pixels: number; hits: number; toolDowns: number; hidden: string | null; raster: string | undefined; zoomed: boolean }> => {
    await rig.call('idle');
    const shot = await shoot(rig);
    const { facts } = shot;
    const at = clientOf(facts, middle);
    const hits = await rig.call('hitTest', { x: at.x - facts.host.left, y: at.y - facts.host.top }, 6);
    await rig.call('events', true);
    // Double-clicks: on a visible takeoff they start and drop a point, so the document is the same either way.
    await clickAt(rig.page, clientOf(facts, { x: p1.x + 50, y: p1.y + 80 }), { clickCount: 2 });
    const toolDowns = (await rig.call('events')).toolDowns.length;
    await rig.page.mouse.wheel(0, -100);
    await rig.call('frames2');
    const zoomed = (await rig.facts()).view.zoom > facts.view.zoom;
    await rig.call('fit');
    const out = { pixels: runColourPixels(shot), hits: hits.length, toolDowns, hidden: facts.hidden, raster: facts.raster?.kind, zoomed };
    lines.push(`${what}: raster ${String(out.raster)}, hidden reason ${String(out.hidden)}, run-coloured pixels ${String(out.pixels)}, hits on the run ${String(out.hits)}, presses that reached the tool ${String(out.toolDowns)} of 2, wheel zoomed ${String(out.zoomed)}`);
    return out;
  };

  const shown = await look('takeoff shown');
  expect(shown).toMatchObject({ hits: 1, toolDowns: 2, hidden: null, raster: 'ready', zoomed: true });
  expect(shown.pixels).toBeGreaterThan(200);

  // The caller's extra reason.
  await rig.call('hide', 'the caller says so');
  const byCaller = await look('hidden by the caller');
  expect(byCaller).toEqual({ pixels: 0, hits: 0, toolDowns: 0, hidden: 'the caller says so', raster: 'ready', zoomed: true });
  await rig.call('hide', null);
  expect((await look('shown again')).hits).toBe(1);

  // The record says the sheet is one pixel wider than the drawing is: the engine hides the takeoff by itself.
  await rig.call('showPatched', scene.sheet.id, { widthPx: scene.sheet.widthPx + 1 });
  const mismatch = await look('recorded width + 1');
  expect(mismatch.raster).toBe('size-mismatch');
  expect(mismatch).toMatchObject({ pixels: 0, hits: 0, toolDowns: 0, zoomed: true });
  expect(mismatch.hidden).toMatch(/^drawing-changed:size-mismatch$/);
  // The caller cannot show what the engine hides.
  await rig.call('hide', null);
  const stillHidden = await look('after the caller removed its reason');
  expect(stillHidden).toMatchObject({ pixels: 0, hits: 0, toolDowns: 0 });
  expect(stillHidden.hidden).toMatch(/^drawing-changed:size-mismatch$/);
  const fitted = await rig.facts();
  // Fit and placement use the size the tiles were made at (9.14), not the recorded one.
  expect(fitted.view, 'the view is fitted to the size the tiles have').toEqual(fitView({ width: scene.sheet.widthPx, height: scene.sheet.heightPx }, viewportOf(fitted), 0, 16));

  // The right record again: everything is back.
  await rig.call('show', scene.sheet.id);
  await rig.call('firstPicture');
  const back = await look('the right record again');
  expect(back).toMatchObject({ hits: 1, toolDowns: 2, hidden: null, raster: 'ready' });
  expect(back.pixels).toBeGreaterThan(200);
  const frames = await rig.call('frameStats');
  record('engine-input-takeoff-hidden', [...lines, `geometry frames: drawn ${String(frames.geometryDrawn)}, cleared ${String(frames.geometryCleared)}`], { lines, frames });
  expect(frames.geometryCleared).toBeGreaterThan(0);
  expect((await rig.call('runs')).map((r) => r.vertices.length), 'no press changed the document').toEqual([2]);
});

test('fit, the zoom limits, the clamp, rotation as a view transform, and each sheet comes back with the view it was left at', async ({ app }) => {
  const scene = await open(app, ['quick-letter-skew.pdf', 'plan-half-size.pdf']);
  const { rig } = scene;
  const { page } = rig;
  const [first, second] = scene.sheets;
  if (first === undefined || second === undefined) throw new Error('two sheets are needed');
  const sizeOf = (s: EngineSheetFacts): { width: number; height: number } => ({ width: s.widthPx, height: s.heightPx });
  const lines: string[] = [];
  let facts = await rig.facts();
  const viewport = viewportOf(facts);

  // A sheet shown for the first time is fitted, with the engine's margin.
  expect(facts.view, 'first shown: fitted').toEqual(fitView(sizeOf(first), viewport, 0, 16));
  lines.push(`first shown: ${JSON.stringify(facts.view)} = fitView with a 16 px margin`);

  // The wheel cannot leave the zoom limits of core/view.ts.
  const limits = zoomLimits(sizeOf(first), viewport, 0);
  const centre = { x: facts.host.left + viewport.width / 2, y: facts.host.top + viewport.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 300);
  await rig.call('frames2');
  const out = (await rig.facts()).view.zoom;
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -300);
  await rig.call('frames2');
  const inn = (await rig.facts()).view.zoom;
  lines.push(`wheel out as far as it goes: zoom ${String(out)} (limit ${String(limits.min)}); in: ${String(inn)} (limit ${String(limits.max)})`);
  expect(out).toBe(limits.min);
  expect(inn).toBe(limits.max);

  // A pan cannot lose the sheet: the centre of the view stays on it.
  await rig.call('fit');
  for (let i = 0; i < 6; i++) await dragBy(page, centre, { x: 600, y: 380 }, 'middle', 2);
  await rig.call('frames2');
  facts = await rig.facts();
  lines.push(`dragged far to the bottom right: view centre (${String(facts.view.cx)}, ${String(facts.view.cy)}) on a sheet of ${String(first.widthPx)}x${String(first.heightPx)}`);
  expect([facts.view.cx, facts.view.cy]).toEqual([0, 0]);

  // Rotation is a view transform: the sheet point at the centre stays there, and the view's rotation is the sheet's.
  await rig.call('setView', { zoom: 1.37, rotation: 0, cx: 801.25, cy: 433.5 });
  const turned: number[] = [];
  for (let i = 0; i < 4; i++) {
    await rig.call('rotate', 1);
    facts = await rig.facts();
    turned.push(facts.view.rotation);
    expect({ zoom: facts.view.zoom, cx: facts.view.cx, cy: facts.view.cy }).toEqual({ zoom: 1.37, cx: 801.25, cy: 433.5 });
  }
  lines.push(`four quarter turns: view rotation ${turned.join(', ')}; zoom and centre unchanged`);
  expect(turned).toEqual([90, 180, 270, 0]);
  await rig.call('rotate', 1);
  await rig.call('fit');
  expect((await rig.facts()).view, 'fit on a turned sheet').toEqual(fitView(sizeOf(first), viewport, 90, 16));
  expect(await rig.call('setView', { zoom: 1, rotation: 0, cx: 10, cy: 10 }).then(() => 'accepted', (e: unknown) => String(e)), 'a view whose rotation is not the sheet\'s is refused').toContain('rotation');

  // The saved view per sheet, and the sheet-switch path (the tool's cancel()).
  await rig.call('setView', { zoom: 2.25, rotation: 90, cx: 640.5, cy: 512.25 });
  await page.mouse.move(centre.x + 30.5, centre.y - 20.25);
  await page.mouse.wheel(0, -100);
  await rig.call('idle');
  const left = (await rig.facts()).view;
  await rig.call('calibrationAnswer', { text: '10' });
  await rig.call('tool', 'calibrate');
  await clickAt(page, { x: centre.x + 12.5, y: centre.y + 40.25 });
  expect((await rig.facts()).tool?.state, 'a calibration is in progress').toBe('first');
  await rig.call('show', second.id, { restore: true });
  await rig.call('firstPicture');
  facts = await rig.facts();
  expect(facts.tool?.state, 'switching sheets cancels what the tool had in progress').toBe('idle');
  expect(facts.view, 'the other sheet, shown for the first time, is fitted').toEqual(fitView(sizeOf(second), viewport, 0, 16));
  await page.mouse.wheel(0, -200);
  await rig.call('idle');
  const leftSecond = (await rig.facts()).view;
  await rig.call('show', first.id, { restore: true });
  await rig.call('firstPicture');
  const backFirst = (await rig.facts()).view;
  await rig.call('show', second.id, { restore: true });
  await rig.call('firstPicture');
  const backSecond = (await rig.facts()).view;
  lines.push(`sheet 1 left at ${JSON.stringify(left)}, came back at ${JSON.stringify(backFirst)}; sheet 2 left at ${JSON.stringify(leftSecond)}, came back at ${JSON.stringify(backSecond)}`);
  expect(backFirst).toEqual(left);
  expect(backSecond).toEqual(leftSecond);
  expect(await rig.call('calibration'), 'the cancelled calibration set nothing').toBeNull();
  record('engine-input-view', lines, { lines });
});
