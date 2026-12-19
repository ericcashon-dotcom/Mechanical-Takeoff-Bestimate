/**
 * REGISTRATION through the whole path (docs/ARCHITECTURE.md section 14 item 3; 9.13), inside
 * the pinned Electron: test drawing -> the raster pipeline's own tiles -> the engine's tile
 * layer -> the SCREEN, and click -> tool -> document -> `drawGeometry` -> the SCREEN.
 *
 * What is measured, on screenshots of the program's window in device pixels:
 *
 *   marks     the centre of every truth mark that is wholly on screen (the mark finder of
 *             tests/support/marks.ts) against the device position of its truth point, which
 *             is where the pointer is when it clicks that point:
 *             (host corner + sheetToScreen(truth)) x devicePixelRatio;
 *   strokes   runs are drawn THROUGH THE TOOL by real presses on truth points; the centre
 *             line of each stroke of the run colour, fitted in the screenshot, against the
 *             two truth points of its segment.
 *
 * Requirement, from the documents and never loosened here: within 1 device pixel. At several
 * zooms, at all four rotations, after a pan and a zoom made with real wheel and drag input
 * have settled, at device scale factors 1 and 1.5 (a real --force-device-scale-factor).
 *
 * Which zooms a drawing is measured at. A mark on a 1-bit scan is itself up to about half a
 * level-0 pixel from its truth point (tools/fixtures/README.md; the pipeline's own tiles
 * measured 0.35 to 0.49 px, tests/canvas/registration.spec.ts), and on screen that shows
 * multiplied by the zoom. So the 1-bit scans are measured at up to half a device pixel per
 * sheet pixel, and the zooms above 1 use the grey scan (0.09 px) and the vector page
 * (0.008 px), where what is measured is the engine and not the scan.
 */
import { fitView } from '../../src/core/index';
import type { Point, Rotation, Size } from '../../src/core/index';
import { HAIRLINE_BELOW_ZOOM } from '../../src/engine/geometryLayer';
import { clearRadius, expect, loadTruth, record, test } from './support/canvasFixtures';
import type { TruthPage } from './support/canvasFixtures';
import { BLANK_COLOR, clickSheetPoint, clientOf, countColor, dragBy, drawnDeviceOf, insideHost, measureScreenMarks, measureStroke, sheetPoints, shoot, startEngine, viewportOf } from './support/engineFixtures';
import type { Rig } from './support/engineFixtures';

interface Drawing {
  readonly file: string;
  readonly what: string;
  /** Device pixels per sheet pixel at which the marks are measured. */
  readonly markZooms: readonly number[];
  /** Whether runs are drawn on it and their strokes measured. */
  readonly strokes: boolean;
}

const DRAWINGS: readonly Drawing[] = [
  { file: 'vector-cad.pdf', what: 'vector page', markZooms: [0.37, 1, 2.6, 6.1], strokes: true },
  { file: 'plan-arch-d-jpeg.pdf', what: 'grey JPEG scan', markZooms: [0.45, 1, 2.3], strokes: true },
  { file: 'plan-sideways.pdf', what: '1-bit scan stored sideways', markZooms: [0.3, 0.5], strokes: true },
  { file: 'quick-letter-skew.pdf', what: '1-bit letter scan, skewed', markZooms: [0.5], strokes: true },
  { file: 'plan-arch-e-g4.pdf', what: '1-bit 36 x 48 in scan', markZooms: [0.27, 0.5], strokes: false },
];

const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];
/** A zoom at which the engine strokes hairlines (the constant is the engine's own and provisional; nothing here fixes its value). */
const HAIRLINE_ZOOM = HAIRLINE_BELOW_ZOOM * 0.84;
/** The truth runs drawn through the tool: 90-degree turns and 45-degree turns. */
const RUNS = ['RUN-2', 'RUN-3'] as const;
/** The window's content in CSS px, per device scale factor: both fit the 1600 x 1000 test display in device pixels. */
const WINDOW: Readonly<Record<string, Size>> = { '1': { width: 1400, height: 860 }, '1.5': { width: 1000, height: 600 } };
type TruthPagePlus = TruthPage & { distances: readonly { name: string; a: string; b: string; label: string | null }[]; runs: readonly { name: string; points: readonly string[] }[] };

/** What a test measures of a drawing. */
interface Plan {
  readonly rotations: readonly Rotation[];
  /** View centres per zoom and rotation. */
  readonly centres: number;
  /** Also once after a zoom and a pan made with real wheel and drag input. */
  readonly afterInput: boolean;
}
const FULL: Plan = { rotations: ROTATIONS, centres: 2, afterInput: true };

interface MarkRow {
  readonly fixture: string;
  readonly rotation: number;
  readonly deviceZoom: number;
  readonly view: string;
  readonly marks: number;
  readonly found: number;
  /** Worst distance of a mark from where the POINTER is when it clicks its truth point: the requirement. */
  readonly worst: number;
  /** The same against where the engine draws that point (the same thing when the host lies on whole device pixels). */
  readonly worstDrawn: number;
  readonly bias: readonly [number, number];
  readonly blankPixels: number;
}

interface StrokeRow {
  readonly fixture: string;
  readonly rotation: number;
  readonly zoom: number;
  readonly view: string;
  readonly mode: 'hairline' | 'style';
  readonly segments: number;
  readonly measured: number;
  readonly worst: number;
  readonly worstDrawn: number;
  readonly widths: readonly [number, number];
  readonly transform: string;
}

/**
 * Up to `count` view centres (truth points) that put the most marks wholly on screen: the
 * best one, then the best of those outside what the views chosen so far show.
 */
function bestCentres(points: readonly Point[], viewport: Size, zoom: number, rotation: Rotation, margin: number, count: number): Point[] {
  const turned = rotation === 90 || rotation === 270;
  const hx = (turned ? viewport.height : viewport.width) / (2 * zoom) - margin / zoom;
  const hy = (turned ? viewport.width : viewport.height) / (2 * zoom) - margin / zoom;
  const sees = (c: Point, p: Point): boolean => Math.abs(p.x - c.x) <= hx && Math.abs(p.y - c.y) <= hy;
  const chosen: Point[] = [];
  for (let k = 0; k < count; k++) {
    let best: Point | null = null;
    let bestCount = 0;
    for (const c of points) {
      if (chosen.some((done) => sees(done, c))) continue;
      const n = points.filter((p) => sees(c, p)).length;
      if (n > bestCount) {
        best = c;
        bestCount = n;
      }
    }
    if (best === null) break;
    chosen.push(best);
  }
  return chosen;
}

async function setRotation(rig: Rig, rotation: Rotation): Promise<void> {
  const now = (await rig.facts()).view.rotation;
  const turns = ((rotation - now) / 90 + 4) % 4;
  if (turns !== 0) await rig.call('rotate', turns);
  expect((await rig.facts()).view.rotation, 'the view follows the sheet rotation').toBe(rotation);
}

/** A zoom in with the wheel and a pan with the middle button, with real input, then waits until the view has settled. */
async function wheelAndDrag(rig: Rig): Promise<void> {
  const facts = await rig.facts();
  const at = { x: facts.host.left + facts.host.width * 0.41 + 0.37, y: facts.host.top + facts.host.height * 0.57 + 0.61 };
  await rig.page.mouse.move(at.x, at.y);
  await rig.page.mouse.wheel(0, -100);
  await rig.page.mouse.wheel(0, -100);
  await dragBy(rig.page, at, { x: 61.4, y: -38.7 }, 'middle');
  await rig.call('idle');
}

async function measureMarksOf(rig: Rig, drawing: Drawing, tp: TruthPage, sheet: { widthPx: number; heightPx: number; pxPerInch: number | null }, rows: MarkRow[], plan: Plan = FULL): Promise<void> {
  const points = [...sheetPoints(tp.points, sheet)].map(([name, p]) => ({ name, ...p }));
  const clearR = clearRadius(tp, sheet.pxPerInch ?? 300);
  const take = async (rotation: Rotation, deviceZoom: number, view: string): Promise<void> => {
    await rig.call('idle');
    const shot = await shoot(rig);
    const m = measureScreenMarks(shot, points, clearR);
    const drawn = measureScreenMarks(shot, points, clearR, drawnDeviceOf);
    rows.push({
      fixture: drawing.file,
      rotation,
      deviceZoom: Number((shot.facts.view.zoom * shot.facts.devicePixelRatio).toFixed(4)),
      view,
      marks: m.n,
      found: m.found,
      worst: m.max,
      worstDrawn: drawn.max,
      bias: [m.meanDx, m.meanDy],
      blankPixels: countColor(shot, [0, 255, 0]),
    });
    void deviceZoom;
  };
  for (const rotation of plan.rotations) {
    await setRotation(rig, rotation);
    for (const deviceZoom of drawing.markZooms) {
      const facts = await rig.facts();
      const zoom = deviceZoom / facts.devicePixelRatio;
      // Room for the mark's window round a point at the edge of the view, CSS px.
      const margin = (clearR * deviceZoom + 8) / facts.devicePixelRatio;
      const centres = bestCentres(points, viewportOf(facts), zoom, rotation, margin, plan.centres);
      for (const [k, centre] of centres.entries()) {
        // Off the pixel grid on purpose: a view never sits on whole device pixels in use.
        await rig.call('setView', { zoom, rotation, cx: centre.x + 0.3713 / zoom, cy: centre.y - 0.2129 / zoom });
        await take(rotation, deviceZoom, `set ${String(k + 1)}`);
      }
    }
  }
  if (!plan.afterInput) return;
  // Once more after a zoom and a pan made with the wheel and a middle drag have settled.
  await setRotation(rig, 0);
  const facts = await rig.facts();
  const zoom = (drawing.markZooms[0] ?? 1) / facts.devicePixelRatio;
  const centre = bestCentres(points, viewportOf(facts), zoom * 1.4, 0, 60, 1)[0] ?? points[0];
  if (centre === undefined) throw new Error('the truth page has no points');
  await rig.call('setView', { zoom, rotation: 0, cx: centre.x, cy: centre.y });
  await rig.call('idle');
  await wheelAndDrag(rig);
  await take(0, 0, 'after wheel and middle drag');
}

/** Calibrates on the overall width and draws the truth runs, all with real presses on truth points. */
async function drawRuns(rig: Rig, tp: TruthPagePlus, at: Map<string, Point>, fitZoom: number): Promise<string[][]> {
  const need = (name: string): Point => {
    const p = at.get(name);
    if (p === undefined) throw new Error(`no truth point ${name}`);
    return p;
  };
  const overall = tp.distances.find((d) => d.name === 'overall-width');
  if (overall?.label == null) throw new Error('the truth page has no labelled overall width');
  await rig.call('tool', 'calibrate');
  await rig.call('calibrationAnswer', { text: overall.label });
  await clickSheetPoint(rig, need(overall.a), { zoom: fitZoom * 3.1, at: { x: 301.37, y: 222.61 } });
  await clickSheetPoint(rig, need(overall.b), { zoom: fitZoom * 2.2, at: { x: 512.83, y: 317.19 } });
  expect(await rig.call('calibration'), 'the sheet has a scale after the two clicks and the answer').not.toBeNull();
  await rig.call('tool', 'draw');
  const drawn: string[][] = [];
  for (const name of RUNS) {
    const run = tp.runs.find((r) => r.name === name);
    if (run === undefined) throw new Error(`the truth page has no ${name}`);
    for (const [i, point] of run.points.entries()) {
      await clickSheetPoint(rig, need(point), { zoom: fitZoom * (i % 2 === 0 ? 2.7 : 4.3), at: { x: 240.29 + 31.7 * i, y: 180.43 + 17.3 * i } });
    }
    await rig.page.keyboard.press('Enter');
    drawn.push([...run.points]);
  }
  await rig.call('tool', null);
  const runs = await rig.call('runs');
  expect(runs.map((r) => r.vertices.length), 'the runs in the document have the truth runs\' vertices').toEqual(drawn.map((names) => names.length));
  return drawn;
}

async function measureStrokesOf(rig: Rig, drawing: Drawing, at: Map<string, Point>, drawn: readonly (readonly string[])[], fitZoom: number, rows: StrokeRow[], plan: Plan = FULL): Promise<void> {
  const take = async (rotation: Rotation, view: string): Promise<void> => {
    await rig.call('idle');
    const shot = await shoot(rig);
    const { facts } = shot;
    const d = facts.devicePixelRatio;
    const stats = await rig.call('frameStats');
    // The engine's own rule (9.7): no labels and exactly 1 device px below the hairline zoom.
    const hairline = stats.lastGeometry?.labelsDrawn === 0 && facts.view.zoom < HAIRLINE_BELOW_ZOOM;
    const stroke = hairline ? 1 : 2.5 * d;
    let segments = 0;
    let measured = 0;
    let worst = 0;
    let worstDrawn = 0;
    let wMin = Infinity;
    let wMax = 0;
    for (const names of drawn) {
      for (let i = 0; i + 1 < names.length; i++) {
        const a = at.get(names[i] ?? '');
        const b = at.get(names[i + 1] ?? '');
        if (a === undefined || b === undefined) throw new Error('a drawn point is not in the truth file');
        if (!insideHost(facts, clientOf(facts, a), 8) || !insideHost(facts, clientOf(facts, b), 8)) continue;
        segments++;
        const gaps = { strokeDevicePx: stroke, endGapDevicePx: Math.max(14, 4 * stroke), middleGapDevicePx: hairline ? 0 : 42 * d };
        const m = measureStroke(shot, a, b, gaps);
        const asDrawn = measureStroke(shot, a, b, { ...gaps, where: drawnDeviceOf });
        if (m === null || asDrawn === null) continue;
        measured++;
        worst = Math.max(worst, m.worst);
        worstDrawn = Math.max(worstDrawn, asDrawn.worst);
        wMin = Math.min(wMin, m.width);
        wMax = Math.max(wMax, m.width);
      }
    }
    rows.push({ fixture: drawing.file, rotation, zoom: Number(facts.view.zoom.toFixed(4)), view, mode: hairline ? 'hairline' : 'style', segments, measured, worst, worstDrawn, widths: [measured > 0 ? wMin : 0, wMax], transform: facts.geometryTransform });
  };
  const bounds = (names: readonly string[]): { cx: number; cy: number; w: number; h: number } => {
    const ps = names.map((n) => at.get(n)).filter((p): p is Point => p !== undefined);
    const xs = ps.map((p) => p.x);
    const ys = ps.map((p) => p.y);
    return { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  for (const rotation of plan.rotations) {
    await setRotation(rig, rotation);
    const viewport = viewportOf(await rig.facts());
    for (const [k, names] of drawn.entries()) {
      const box = bounds(names);
      const turned = rotation === 90 || rotation === 270;
      const whole = 0.86 * Math.min(viewport.width / (turned ? box.h : box.w), viewport.height / (turned ? box.w : box.h));
      // The whole run; closer on its middle; and, where the sheet allows a zoom that low, hairlines.
      const zooms = [whole, whole * 2.1, ...(fitZoom / 2 <= HAIRLINE_ZOOM ? [HAIRLINE_ZOOM] : [])];
      for (const zoom of zooms) {
        await rig.call('setView', { zoom, rotation, cx: box.cx + 0.2871 / zoom, cy: box.cy + 0.4133 / zoom });
        await take(rotation, `run ${String(k + 1)} at ${zoom === whole ? 'whole' : zoom === HAIRLINE_ZOOM ? 'hairline zoom' : 'closer'}`);
      }
    }
  }
  if (!plan.afterInput) return;
  // After a zoom and a pan with real input: the picture went through the moving-view transform (9.8) and its redraw.
  await setRotation(rig, 0);
  const first = drawn[0];
  if (first === undefined) return;
  const box = bounds(first);
  const viewport = viewportOf(await rig.facts());
  const zoom = 0.6 * Math.min(viewport.width / box.w, viewport.height / box.h);
  await rig.call('setView', { zoom, rotation: 0, cx: box.cx, cy: box.cy });
  await rig.call('idle');
  await rig.call('frameStats', true);
  await wheelAndDrag(rig);
  const moved = await rig.call('frameStats');
  expect(moved.geometryMoved, 'while the view moved, the geometry canvas was moved by its CSS transform at least once').toBeGreaterThan(0);
  await take(0, 'after wheel and middle drag');
}

for (const scale of ['1', '1.5'] as const) {
  test(`what is seen is where a click lands: truth marks and tool-drawn runs within 1 device pixel, device scale factor ${scale}`, async ({ app }) => {
    await app.relaunch({ args: [`--force-device-scale-factor=${scale}`] });
    const size = WINDOW[scale];
    if (size === undefined) throw new Error('no window size');
    const rig = await startEngine(app, { ...size, blankColor: BLANK_COLOR });
    const imported = await rig.call('importFixtures', DRAWINGS.map((d) => d.file));
    expect(imported.outcomes.map((o) => o.outcome)).toEqual(DRAWINGS.map(() => 'imported'));

    const markRows: MarkRow[] = [];
    const strokeRows: StrokeRow[] = [];
    let facts = await rig.facts();
    for (const [index, drawing] of DRAWINGS.entries()) {
      const sheet = imported.sheets[index];
      const tp = loadTruth(drawing.file).pages[0] as TruthPagePlus | undefined;
      if (sheet === undefined || tp === undefined) throw new Error(`${drawing.file}: not imported`);
      await rig.call('show', sheet.id);
      await rig.call('idle');
      facts = await rig.facts();
      expect(facts.raster?.kind, `${drawing.file}: the sheet is sharp before it is measured`).toBe('ready');
      await measureMarksOf(rig, drawing, tp, sheet, markRows);
      if (!drawing.strokes) continue;
      const at = sheetPoints(tp.points, sheet);
      const fitZoom = fitView({ width: sheet.widthPx, height: sheet.heightPx }, viewportOf(facts), 0, 0).zoom;
      const drawn = await drawRuns(rig, tp, at, fitZoom);
      await measureStrokesOf(rig, drawing, at, drawn, fitZoom, strokeRows);
    }
    const frames = await rig.call('frameStats');
    const events = await rig.call('events');

    const perFixture = DRAWINGS.map((d) => {
      const marks = markRows.filter((r) => r.fixture === d.file);
      const strokes = strokeRows.filter((r) => r.fixture === d.file);
      return (
        `${d.file} (${d.what}): marks WORST ${String(Math.max(0, ...marks.map((r) => r.worst)))} device px over ${String(marks.reduce((s, r) => s + r.found, 0))} marks in ${String(marks.length)} screenshots` +
        (strokes.length > 0 ? `; stroke centre lines WORST ${String(Math.max(0, ...strokes.map((r) => r.worst)))} device px over ${String(strokes.reduce((s, r) => s + r.measured, 0))} segments in ${String(strokes.length)} screenshots` : '; no runs drawn')
      );
    });
    const worstMark = Math.max(0, ...markRows.map((r) => r.worst));
    const worstStroke = Math.max(0, ...strokeRows.map((r) => r.worst));
    const bias = (rows: readonly MarkRow[], axis: 0 | 1): string => {
      const weighted = rows.reduce((s, r) => s + r.bias[axis] * r.found, 0) / Math.max(1, rows.reduce((s, r) => s + r.found, 0));
      return weighted.toFixed(3);
    };
    record(
      `engine-registration-scale-${scale}`,
      [
        `device scale factor ${scale} (devicePixelRatio ${String(facts.devicePixelRatio)}), window ${String(size.width)}x${String(size.height)} CSS px, canvas host at (${String(facts.host.left)}, ${String(facts.host.top)}) CSS px = (${String(facts.host.left * facts.devicePixelRatio)}, ${String(facts.host.top * facts.devicePixelRatio)}) device px, backing store ${String(facts.backing?.width)}x${String(facts.backing?.height)}`,
        `truth marks: worst ${String(worstMark)} device px (requirement: within 1), mean offset ${bias(markRows, 0)}, ${bias(markRows, 1)} device px, rotations 0/90/180/270, ${String(markRows.length)} screenshots`,
        `strokes of runs drawn through the tool: worst ${String(worstStroke)} device px from the truth points (requirement: within 1), ${String(strokeRows.length)} screenshots, hairline views ${String(strokeRows.filter((r) => r.mode === 'hairline').length)}`,
        ...perFixture,
        `tile positions drawn with no picture: ${String(frames.blank)} in ${String(frames.tileFrames)} tile frames; pixels of the blank colour in the screenshots: ${String(markRows.reduce((s, r) => s + r.blankPixels, 0))}; engine warnings: ${events.warnings.join(' | ') || 'none'}`,
      ],
      { scale, facts, markRows, strokeRows, frames, events },
    );

    expect(facts.devicePixelRatio, 'the scale factor is real').toBe(Number(scale));
    expect(events.warnings, 'the backing store came from devicePixelContentBoxSize').toEqual([]);
    for (const row of markRows) {
      const label = `${row.fixture}, rotation ${String(row.rotation)}, ${String(row.deviceZoom)} device px per sheet px, ${row.view}`;
      expect(row.marks, `${label}: marks on screen`).toBeGreaterThan(0);
      expect(row.found, `${label}: every mark on screen found`).toBe(row.marks);
      expect(row.worst, `${label}: worst mark, device px`).toBeLessThanOrEqual(1.0);
      expect(row.blankPixels, `${label}: no pixel of the sheet without a picture`).toBe(0);
    }
    for (const drawing of DRAWINGS.filter((d) => d.strokes)) {
      const rows = strokeRows.filter((r) => r.fixture === drawing.file);
      for (const rotation of ROTATIONS) expect(rows.filter((r) => r.rotation === rotation).reduce((s, r) => s + r.measured, 0), `${drawing.file}, rotation ${String(rotation)}: segments measured`).toBeGreaterThan(0);
    }
    for (const row of strokeRows) {
      const label = `${row.fixture}, rotation ${String(row.rotation)}, zoom ${String(row.zoom)}, ${row.view}`;
      expect(row.transform, `${label}: the geometry canvas shows a real draw, not a moved one`).toBe('');
      expect(row.worst, `${label}: worst stroke centre line, device px`).toBeLessThanOrEqual(1.0);
      if (row.measured > 0) {
        // A check that the stroke found is the run's own, not a measure of its width: 1 device px
        // as a hairline, 2.5 CSS px otherwise. Edge pixels fainter than the noise threshold of
        // the stroke finder are not counted, which costs a slanted hairline up to a third.
        const want = row.mode === 'hairline' ? 1 : 2.5 * Number(scale);
        expect(row.widths[0], `${label}: stroke width seen`).toBeGreaterThan(want * (row.mode === 'hairline' ? 0.5 : 0.8));
        expect(row.widths[1], `${label}: stroke width seen`).toBeLessThan(want * 1.2);
      }
    }
    expect(strokeRows.some((r) => r.mode === 'hairline' && r.measured > 0), 'hairline strokes were measured too').toBe(true);
    expect(frames.blank, 'no tile position was ever drawn with no picture').toBe(0);
  });
}

/**
 * The layout the engine warns about (`host-off-device-pixels`): at 150 % a host at (53, 37)
 * CSS px has its corner at (79.5, 55.5) device px and a size of 1420.5 x 844.5. Chromium
 * shows the canvases from the whole device pixel (80, 56), so everything on them, picture
 * and takeoff alike, is seen up to half a device pixel per axis from where the pointer
 * position says it is. Measured here and written down; the two requirements that still hold
 * are asserted: against where the engine draws, marks are within 1 device pixel as in any
 * layout, and the strokes stay within 1 device pixel of the pointer positions even so.
 */
test('at 150 % a canvas host between device pixels is reported, and shows everything up to half a device pixel from the pointer', async ({ app }) => {
  await app.relaunch({ args: ['--force-device-scale-factor=1.5'] });
  const size = WINDOW['1.5'];
  if (size === undefined) throw new Error('no window size');
  const rig = await startEngine(app, { ...size, blankColor: BLANK_COLOR, layout: 'fractional' });
  const drawing: Drawing = { file: 'vector-cad.pdf', what: 'vector page', markZooms: [1, 2.6], strokes: true };
  const plan: Plan = { rotations: [0, 90], centres: 2, afterInput: false };
  const imported = await rig.call('importFixtures', [drawing.file]);
  const sheet = imported.sheets[0];
  const tp = loadTruth(drawing.file).pages[0] as TruthPagePlus | undefined;
  if (sheet === undefined || tp === undefined) throw new Error(`${drawing.file}: not imported`);
  await rig.call('show', sheet.id);
  await rig.call('idle');
  const facts = await rig.facts();
  const markRows: MarkRow[] = [];
  const strokeRows: StrokeRow[] = [];
  await measureMarksOf(rig, drawing, tp, sheet, markRows, plan);
  const at = sheetPoints(tp.points, sheet);
  const fitZoom = fitView({ width: sheet.widthPx, height: sheet.heightPx }, viewportOf(facts), 0, 0).zoom;
  const drawn = await drawRuns(rig, tp, at, fitZoom);
  await measureStrokesOf(rig, drawing, at, drawn, fitZoom, strokeRows, plan);
  const events = await rig.call('events');

  const d = facts.devicePixelRatio;
  const max = (values: readonly number[]): number => Math.max(0, ...values);
  record(
    'engine-registration-host-between-pixels',
    [
      `device scale factor 1.5, canvas host at (${String(facts.host.left)}, ${String(facts.host.top)}) CSS px = (${String(facts.host.left * d)}, ${String(facts.host.top * d)}) device px, ${String(facts.host.width * d)}x${String(facts.host.height * d)} device px; backing store ${String(facts.backing?.width)}x${String(facts.backing?.height)}`,
      `engine warning: ${events.warnings.join(' | ') || 'NONE'}`,
      `truth marks against the POINTER position: worst ${String(max(markRows.map((r) => r.worst)))} device px; against where the engine draws: worst ${String(max(markRows.map((r) => r.worstDrawn)))} device px (${String(markRows.reduce((s, r) => s + r.found, 0))} marks, ${String(markRows.length)} screenshots)`,
      `strokes against the POINTER position: worst ${String(max(strokeRows.map((r) => r.worst)))} device px; against where the engine draws: worst ${String(max(strokeRows.map((r) => r.worstDrawn)))} device px (${String(strokeRows.reduce((s, r) => s + r.measured, 0))} segments, ${String(strokeRows.length)} screenshots)`,
    ],
    { facts, markRows, strokeRows, events },
  );

  expect(d).toBe(1.5);
  expect(events.warnings.filter((w) => w.startsWith('host-off-device-pixels')), 'the engine reports the layout, once').toHaveLength(1);
  expect(events.warnings[0]).toContain('left 53 CSS px = 79.5 device px');
  for (const row of markRows) {
    expect(row.found, `${row.view}: every mark on screen found`).toBe(row.marks);
    expect(row.marks).toBeGreaterThan(0);
    expect(row.worstDrawn, `rotation ${String(row.rotation)}, ${String(row.deviceZoom)} device px per sheet px, ${row.view}: worst mark against where the engine draws, device px`).toBeLessThanOrEqual(1.0);
  }
  expect(strokeRows.reduce((s, r) => s + r.measured, 0)).toBeGreaterThan(0);
  for (const row of strokeRows) {
    expect(row.worst, `rotation ${String(row.rotation)}, zoom ${String(row.zoom)}, ${row.view}: worst stroke centre line against the pointer position, device px`).toBeLessThanOrEqual(1.0);
    expect(row.worstDrawn, `rotation ${String(row.rotation)}, zoom ${String(row.zoom)}, ${row.view}: against where the engine draws`).toBeLessThanOrEqual(1.0);
  }
});
