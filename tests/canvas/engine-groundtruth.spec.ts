/**
 * GROUND TRUTH through the whole path (docs/ARCHITECTURE.md section 14 item 2; CLAUDE.md rule
 * 2), inside the pinned Electron: a test drawing is added by the raster service, shown by
 * the engine, CALIBRATED with the Calibrate tool by two real presses on the ends of one
 * truth dimension and the text of its label, and then every OTHER truth dimension and every
 * truth pipe run is drawn with the Draw tool by real presses on its truth points. The
 * length of every segment is read unrounded (the read-only value of the test hook,
 * docs/PLAN.md 1b: `segmentLengthsFt` of the core) and compared with the truth file.
 *
 * Every press is a real pointer event at the unrounded window position
 * `sheetToScreen(truth)`; that this position is on the ink is what the registration test
 * (engine-registration.spec.ts) proves separately. The calibration is made at one zoom, pan
 * and rotation, and every length at others: each press has its own zoom and pan, and the
 * rotation changes from one line to the next, so an error that depends on the view cannot
 * cancel out. Runs are ended by Enter, by Esc and by a real double-click in turn.
 *
 * TOLERANCE. The documents give 0.1 % + 0.5 in (section 14 item 2) for lengths between
 * clicked truth points, and that is asserted for every length.
 *
 * What that tolerance has to cover in use, per drawing (printed beside each result): the
 * registration tests put what is seen within 1 device px of a truth point, so somebody who
 * clicks on the ink can be about 1 level-0 px off at each end. On the calibration baseline
 * of B px that is a relative error of 2 / B on every length; on a measured length it is
 * 2 px x feet per pixel. For the ARCH D sheet at 300 DPI and 1/8" = 1'-0" (B = 7,500 px,
 * 0.32 in per px): 0.027 % + 0.64 in.
 *
 * The presses of THIS test are not on the ink but at the truth coordinates themselves, so
 * none of that is in its numbers. What is left is derived per length and asserted as well,
 * because it is thousands of times tighter and is what catches a quiet bug (a position
 * rounded to whole pixels, a second copy of the view math):
 *
 *   - a pointer coordinate travels as a 32-bit float: each press may be off by
 *     `pointerSlack` (two units in the last place, at most 0.00025 CSS px below 2048),
 *     divided by the zoom of that press, in sheet px;
 *   - so a length of D px between presses with slacks e1, e2, on a calibration of B px made
 *     with slacks ea, eb, lies between F x (D - e1 - e2) / (B + ea + eb) and
 *     F x (D + e1 + e2) / (B - ea - eb);
 *   - the truth file's own feet agree with its coordinates to 1 part in 10^7
 *     (tools/fixtures/README.md), for the length and for the baseline: 2 parts in 10^7.
 */
import { fitView } from '../../src/core/index';
import type { Point, Rotation } from '../../src/core/index';
import { expect, loadTruth, record, test } from './support/canvasFixtures';
import type { TruthPage } from './support/canvasFixtures';
import { clickError, clickSheetPoint, seeded, sheetPoints, startEngine, viewportOf } from './support/engineFixtures';
import type { Rig, SentClick } from './support/engineFixtures';

interface TruthDistance {
  readonly name: string;
  readonly role: string;
  readonly a: string;
  readonly b: string;
  readonly feet: number;
  readonly label: string | null;
}
interface TruthRun {
  readonly name: string;
  readonly points: readonly string[];
  readonly totalFeet: number;
  readonly segmentFeet: readonly number[];
}
type TruthPagePlus = TruthPage & { readonly distances: readonly TruthDistance[]; readonly runs: readonly TruthRun[]; readonly trueFeetPerPx?: number | null; readonly statedScaleText?: string };

/** [file, pages (0-based)]. Every single-page PDF drawing, and five pages of the 12-sheet set: three other scales, a portrait page and a /Rotate 270 page. */
const DRAWINGS: readonly (readonly [string, readonly number[]])[] = [
  ['quick-letter-skew.pdf', [0]],
  ['plan-arch-d-g4.pdf', [0]],
  ['plan-arch-d-jpeg.pdf', [0]],
  ['plan-half-size.pdf', [0]],
  ['plan-sideways.pdf', [0]],
  ['plan-rotate-flag.pdf', [0]],
  ['plan-jbig2.pdf', [0]],
  ['plan-jpx.pdf', [0]],
  ['plan-flate-rgb.pdf', [0]],
  ['vector-cad.pdf', [0]],
  ['plan-arch-e-g4.pdf', [0]],
  ['plan-arch-e-400dpi-jpeg.pdf', [0]],
  ['set-12-sheets.pdf', [3, 4, 6, 7, 9]],
];

const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270];
/** docs/ARCHITECTURE.md section 14 item 2. */
const TOLERANCE_RELATIVE = 0.001;
const TOLERANCE_FEET = 0.5 / 12;
/** tools/fixtures/README.md: "every distance recomputed from the published coordinates matches its feet to better than 0.00001 %". */
const TRUTH_FILE_RELATIVE = 1e-7;

interface Line {
  readonly name: string;
  readonly points: readonly string[];
  /** Truth feet of each segment. */
  readonly feet: readonly number[];
  readonly totalFeet: number;
  readonly end: 'Enter' | 'Escape' | 'double-click';
  readonly rotation: Rotation;
  readonly clicks: SentClick[];
}

interface LengthRow {
  readonly line: string;
  readonly segment: number;
  readonly truthFt: number;
  readonly gotFt: number;
  readonly errorFt: number;
  /** The share of the documents' tolerance used. */
  readonly ofTolerance: number;
  /** The share of the derived exactness bound used. */
  readonly ofExact: number;
}

interface SheetResult {
  readonly label: string;
  readonly sheet: string;
  readonly size: readonly [number, number];
  readonly baselinePx: number;
  readonly feetPerPx: number;
  readonly calibratedAt: { readonly rotation: number; readonly aZoom: number; readonly bZoom: number };
  readonly lengths: readonly LengthRow[];
  readonly totals: readonly { readonly line: string; readonly truthFt: number; readonly gotFt: number }[];
  readonly worstErrorIn: number;
  readonly worstRelativePct: number;
  readonly worstOfTolerance: number;
  readonly worstOfExact: number;
  /** The worst distance of a stored vertex from the position its press was sent at, sheet px, and the share of what the pointer's 32-bit float allows. */
  readonly worstClickPx: number;
  readonly worstClickOfAllowed: number;
  readonly ends: Readonly<Record<string, number>>;
  readonly ms: number;
}

async function setRotation(rig: Rig, rotation: Rotation): Promise<void> {
  const now = (await rig.facts()).view.rotation;
  const turns = ((rotation - now) / 90 + 4) % 4;
  if (turns !== 0) await rig.call('rotate', turns);
}

async function takeOff(rig: Rig, label: string, tp: TruthPagePlus, sheet: { id: string; name: string; widthPx: number; heightPx: number }): Promise<SheetResult> {
  const t0 = Date.now();
  const random = seeded(label);
  const at = sheetPoints(tp.points, sheet);
  const need = (name: string): Point => {
    const p = at.get(name);
    if (p === undefined) throw new Error(`${label}: no truth point ${name}`);
    return p;
  };
  await rig.call('show', sheet.id);
  // The sheet is on screen (at least its thumbnail); clicks do not wait for it to be sharp (section 10, Calibrate step 1).
  await rig.call('firstPicture');
  const viewport = viewportOf(await rig.facts());
  const fit = fitView({ width: sheet.widthPx, height: sheet.heightPx }, viewport, 0, 0).zoom;
  // From just above fit to far in; never under the engine's own lower limit (half of fit).
  const zooms = [fit * 1.15, fit * 2.4, fit * 5.3, 0.5, 1, 2.1, 4.4, 8.7].filter((z) => z >= fit / 2 && z <= 16);
  const press = (name: string, clickCount?: number): Promise<SentClick> =>
    clickSheetPoint(rig, need(name), {
      zoom: zooms[Math.floor(random() * zooms.length)] ?? 1,
      at: { x: 40 + random() * (viewport.width - 80), y: 40 + random() * (viewport.height - 80) },
      ...(clickCount !== undefined ? { clickCount } : {}),
    });

  // ---- calibrate on the overall width, typing its label ----
  const overall = tp.distances.find((d) => d.name === 'overall-width');
  if (overall?.label == null) throw new Error(`${label}: no labelled overall width`);
  const calRotation = ROTATIONS[Math.floor(random() * 4)] ?? 0;
  await setRotation(rig, calRotation);
  await rig.call('tool', 'calibrate');
  await rig.call('calibrationAnswer', { text: overall.label });
  const calA = await press(overall.a);
  const calB = await press(overall.b);
  const calibration = await rig.call('calibration');
  if (calibration === null) throw new Error(`${label}: the two presses and the answer set no scale`);
  expect(calibration.enteredText, `${label}: what was typed is kept`).toBe(overall.label);
  expect(calibration.distanceFt, `${label}: the label read as feet`).toBe(overall.feet);
  // The view zoom at each click is recorded with it (bare slice: calibration precision).
  expect(calibration.aZoom, `${label}: zoom at the first end`).toBe(calA.facts.view.zoom);
  expect(calibration.bZoom, `${label}: zoom at the second end`).toBe(calB.facts.view.zoom);
  const eA = clickError(calA, calibration.a);
  const eB = clickError(calB, calibration.b);
  const baselinePx = Math.hypot(need(overall.b).x - need(overall.a).x, need(overall.b).y - need(overall.a).y);
  const feetPerPx = overall.feet / baselinePx;

  // ---- draw every other dimension and every run ----
  const ends: Line['end'][] = ['Enter', 'Escape', 'double-click'];
  const lines: Line[] = [
    ...tp.distances.filter((d) => d.name !== overall.name).map((d) => ({ name: d.name, points: [d.a, d.b], feet: [d.feet], totalFeet: d.feet })),
    ...tp.runs.map((r) => ({ name: r.name, points: r.points, feet: r.segmentFeet, totalFeet: r.totalFeet })),
  ].map((line, i) => ({ ...line, end: ends[i % 3] ?? 'Enter', rotation: ROTATIONS[(i + 1 + ROTATIONS.indexOf(calRotation)) % 4] ?? 0, clicks: [] }));
  await rig.call('tool', 'draw');
  for (const line of lines) {
    await setRotation(rig, line.rotation);
    for (const [i, name] of line.points.entries()) {
      const last = i === line.points.length - 1;
      // A real double-click on the last point: its first press adds the point, its second ends the run and adds nothing.
      line.clicks.push(await press(name, last && line.end === 'double-click' ? 2 : undefined));
    }
    if (line.end !== 'double-click') await rig.page.keyboard.press(line.end);
  }
  const tool = (await rig.facts()).tool;
  await rig.call('tool', null);
  const runs = await rig.call('runs');

  // ---- compare ----
  expect(tool?.state, `${label}: the last run was ended`).toBe('idle');
  expect(runs.map((r) => r.vertices.length), `${label}: one run per line, with one vertex per press`).toEqual(lines.map((l) => l.points.length));
  const lengths: LengthRow[] = [];
  const totals: { line: string; truthFt: number; gotFt: number }[] = [];
  let worstClickPx = Math.max(eA.error, eB.error);
  let worstClickOfAllowed = Math.max(eA.error / eA.allowed, eB.error / eB.allowed);
  for (const [k, line] of lines.entries()) {
    const run = runs[k];
    if (run === undefined) throw new Error(`${label}: no run for ${line.name}`);
    const slack = line.clicks.map((click, j) => {
      const stored = run.vertices[j];
      if (stored === undefined) throw new Error(`${label}: ${line.name} has no vertex ${String(j)}`);
      const e = clickError(click, stored);
      worstClickPx = Math.max(worstClickPx, e.error);
      worstClickOfAllowed = Math.max(worstClickOfAllowed, e.error / e.allowed);
      return e.allowed;
    });
    for (const [i, truthFt] of line.feet.entries()) {
      const gotFt = run.segmentFt[i];
      if (gotFt === undefined) throw new Error(`${label}: ${line.name} has no segment ${String(i)}`);
      const dPx = truthFt / feetPerPx;
      const e = (slack[i] ?? 0) + (slack[i + 1] ?? 0);
      const high = (overall.feet * (dPx + e)) / (baselinePx - eA.allowed - eB.allowed);
      const low = (overall.feet * (dPx - e)) / (baselinePx + eA.allowed + eB.allowed);
      const exact = Math.max(high - truthFt, truthFt - low) + 2 * TRUTH_FILE_RELATIVE * truthFt;
      const errorFt = gotFt - truthFt;
      lengths.push({ line: line.name, segment: i, truthFt, gotFt, errorFt, ofTolerance: Math.abs(errorFt) / (TOLERANCE_RELATIVE * truthFt + TOLERANCE_FEET), ofExact: Math.abs(errorFt) / exact });
    }
    totals.push({ line: line.name, truthFt: line.totalFeet, gotFt: run.segmentFt.reduce((s, v) => s + v, 0) });
  }
  const worst = (pick: (row: LengthRow) => number): number => Math.max(0, ...lengths.map(pick));
  return {
    label,
    sheet: sheet.name,
    size: [sheet.widthPx, sheet.heightPx],
    baselinePx,
    feetPerPx,
    calibratedAt: { rotation: calRotation, aZoom: calibration.aZoom, bZoom: calibration.bZoom },
    lengths,
    totals,
    worstErrorIn: worst((r) => Math.abs(r.errorFt) * 12),
    worstRelativePct: worst((r) => (Math.abs(r.errorFt) / r.truthFt) * 100),
    worstOfTolerance: worst((r) => r.ofTolerance),
    worstOfExact: worst((r) => r.ofExact),
    worstClickPx,
    worstClickOfAllowed,
    ends: Object.fromEntries(ends.map((end) => [end, lines.filter((l) => l.end === end).length])),
    ms: Date.now() - t0,
  };
}

test('lengths drawn with the tools on truth points match the truth files: calibrate on one dimension, draw every other dimension and every run', async ({ app }) => {
  const rig = await startEngine(app, { width: 1400, height: 860 });
  const imported = await rig.call('importFixtures', DRAWINGS.map(([file]) => file));
  expect(imported.outcomes.map((o) => o.outcome)).toEqual(DRAWINGS.map(() => 'imported'));

  const results: SheetResult[] = [];
  let next = 0;
  for (const [file, pages] of DRAWINGS) {
    const truth = loadTruth(file);
    const first = next;
    next += truth.pages.length;
    for (const page of pages) {
      const tp = truth.pages[page] as TruthPagePlus | undefined;
      const sheet = imported.sheets[first + page];
      if (tp === undefined || sheet === undefined) throw new Error(`${file}: page ${String(page + 1)} was not imported`);
      results.push(await takeOff(rig, pages.length > 1 || page > 0 ? `${file} p.${String(page + 1)}` : file, tp, sheet));
    }
  }
  const events = await rig.call('events');
  const facts = await rig.facts();

  const n = (v: number, digits: number): string => v.toPrecision(digits);
  record(
    'engine-groundtruth',
    [
      `${String(results.length)} sheets, ${String(results.reduce((s, r) => s + r.lengths.length, 0))} lengths; tolerance of the documents 0.1 % + 0.5 in; worst share of it used: ${n(Math.max(...results.map((r) => r.worstOfTolerance)), 3)}; worst share of the derived exactness bound used: ${n(Math.max(...results.map((r) => r.worstOfExact)), 3)}`,
      `worst length error over all sheets: ${n(Math.max(...results.map((r) => r.worstErrorIn)), 3)} in, ${n(Math.max(...results.map((r) => r.worstRelativePct)), 3)} %; worst stored vertex ${n(Math.max(...results.map((r) => r.worstClickPx)), 3)} sheet px from its press (${n(Math.max(...results.map((r) => r.worstClickOfAllowed)), 3)} of what the pointer's 32-bit float allows)`,
      ...results.map(
        (r) =>
          `${r.label} "${r.sheet}" ${String(r.size[0])}x${String(r.size[1])}: ${String(r.lengths.length)} lengths, WORST ${n(r.worstErrorIn, 3)} in / ${n(r.worstRelativePct, 3)} % (tolerance used ${n(r.worstOfTolerance, 3)}; exactness bound used ${n(r.worstOfExact, 3)}); ` +
          `calibrated at rotation ${String(r.calibratedAt.rotation)}, zooms ${n(r.calibratedAt.aZoom, 3)} and ${n(r.calibratedAt.bZoom, 3)}, baseline ${n(r.baselinePx, 6)} px, ${n(r.feetPerPx * 12, 4)} in per px; ` +
          `clicking on the ink (1 px off at each end) would cost up to ${n((2 / r.baselinePx) * 100, 2)} % + ${n(2 * r.feetPerPx * 12, 3)} in; ended by ${Object.entries(r.ends).map(([k, v]) => `${k} x${String(v)}`).join(', ')}; ${String(r.ms)} ms`,
      ),
      `tool refusals: ${events.refusals.join(' | ') || 'none'}; raster status of the last sheet when read: ${facts.raster?.kind ?? 'none'}`,
    ],
    { results, events },
  );

  expect(events.refusals, 'no press was refused').toEqual([]);
  for (const r of results) {
    expect(r.lengths.length, `${r.label}: lengths compared`).toBeGreaterThanOrEqual(40);
    for (const row of r.lengths) {
      const what = `${r.label}, ${row.line} segment ${String(row.segment + 1)}: ${String(row.gotFt)} ft against ${String(row.truthFt)} ft`;
      expect(row.ofTolerance, `${what}: share of 0.1 % + 0.5 in`).toBeLessThanOrEqual(1);
      expect(row.ofExact, `${what}: share of the bound derived from the pointer's 32-bit float`).toBeLessThanOrEqual(1);
    }
    for (const total of r.totals) {
      expect(Math.abs(total.gotFt - total.truthFt), `${r.label}, ${total.line}: total ${String(total.gotFt)} ft against ${String(total.truthFt)} ft`).toBeLessThanOrEqual(TOLERANCE_RELATIVE * total.truthFt + TOLERANCE_FEET);
    }
    // Every stored point is where its press was, to the precision a pointer position has.
    expect(r.worstClickOfAllowed, `${r.label}: stored vertices against the presses (worst ${String(r.worstClickPx)} sheet px)`).toBeLessThanOrEqual(1);
  }
});
