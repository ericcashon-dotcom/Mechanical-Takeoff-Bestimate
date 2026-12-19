/**
 * What the engine specs (tests/canvas/engine-*.spec.ts) share: the engine tests' page
 * (tests/canvas/page/engine.html) loaded in the program's own window, real pointer input on
 * its canvas host, and the two measurements made on a SCREENSHOT of the window:
 *
 *   marks     where the centre of a truth mark is seen (the mark finder of
 *             tests/support/marks.ts), against where a pointer would have to be to click
 *             that truth point;
 *   strokes   where the centre line of a run's stroke is seen, against the two truth points
 *             the segment was drawn between.
 *
 * Positions on screen are worked out HERE with `core/view.ts` from the view the engine
 * reports, never by a second copy of the math and never by the page.
 */
import type { Page } from '@playwright/test';
import { screenToSheet, sheetToScreen } from '../../../src/core/index';
import type { Point, Size, View } from '../../../src/core/index';
import { decodePng } from '../../gate/support/png';
import type { Picture } from '../../gate/support/png';
import { halfFor, measureMarks } from '../../support/marks';
import type { MarkMeasurement } from '../../support/marks';
import type { EngineFacts, EngineInit, EngineTestApi } from '../page/engineProtocol';
import type {} from '../page/engineMain';
import { PROJECT_ID, attach, expect } from './canvasFixtures';
import type { AppUnderTest, Canvas } from './canvasFixtures';

export type { EngineFacts, MarkMeasurement, Picture };

/** A colour no test drawing has: a tile position with no picture, or a gap between two tiles, shows in it. */
export const BLANK_COLOR = '#00ff00';

export interface Rig {
  readonly canvas: Canvas;
  readonly app: AppUnderTest;
  readonly page: Page;
  call<K extends keyof EngineTestApi>(method: K, ...args: Parameters<EngineTestApi[K]>): Promise<Awaited<ReturnType<EngineTestApi[K]>>>;
  facts(): Promise<EngineFacts>;
}

/**
 * Attaches to the running program (after a launch or `app.relaunch()`), gives its window a
 * content size in CSS pixels, loads the engine tests' page and starts the scene.
 */
export async function startEngine(
  app: AppUnderTest,
  options: { readonly width: number; readonly height: number; /** `fractional`: the host at (53, 37) CSS px, between device pixels at 150 %. */ readonly layout?: 'whole' | 'fractional' } & Omit<EngineInit, 'handle' | 'projectId'>,
): Promise<Rig> {
  const canvas = await attach(app);
  const { electronApp } = app;
  if (electronApp === null) throw new Error('the engine tests run on the Electron backend only');
  await electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win === undefined) throw new Error('no window');
      win.setMinimumSize(320, 240);
      win.setContentSize(size.width, size.height);
    },
    { width: options.width, height: options.height },
  );
  await expect.poll(() => app.page.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 30_000 }).toEqual([options.width, options.height]);
  // Main loads it: the page itself may not navigate (will-navigate is refused).
  await electronApp.evaluate(async ({ BrowserWindow }, target) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    await win.loadURL(target);
  }, `app://renderer/canvas/engine.html${options.layout === 'fractional' ? '?layout=fractional' : ''}`);
  await app.page.waitForFunction(() => window.engineTest !== undefined, undefined, { timeout: 60_000 });
  await app.page.evaluate(
    async (given) => {
      await window.engineTest?.init(given);
    },
    { handle: canvas.handle, projectId: PROJECT_ID, ...(options.blankColor !== undefined ? { blankColor: options.blankColor } : {}) },
  );
  const call: Rig['call'] = (method, ...args) =>
    app.page.evaluate(
      async ([m, a]) => {
        const api = window.engineTest as unknown as Record<string, (...given: unknown[]) => Promise<unknown>> | undefined;
        const fn = api?.[m];
        if (api === undefined || fn === undefined) throw new Error("the engine tests' page is not loaded");
        return fn(...a);
      },
      [method, args] as const,
    ) as Promise<never>;
  return { canvas, app, page: app.page, call, facts: () => call('facts') };
}

// ---- where things are ---------------------------------------------------------------------------

/** The engine's viewport: the host's content box, CSS px. */
export function viewportOf(facts: EngineFacts): Size {
  return { width: facts.host.width, height: facts.host.height };
}

/** Where a sheet point is in the window, CSS px (`clientX/Y`): the host's corner plus `sheetToScreen` of the core. */
export function clientOf(facts: EngineFacts, sheet: Point): Point {
  const s = sheetToScreen(facts.view, viewportOf(facts), sheet);
  return { x: facts.host.left + s.x, y: facts.host.top + s.y };
}

/** The sheet point under a window position: `screenToSheet` of the core. */
export function sheetAt(facts: EngineFacts, client: Point): Point {
  return screenToSheet(facts.view, viewportOf(facts), { x: client.x - facts.host.left, y: client.y - facts.host.top });
}

/**
 * Where a sheet point is in a screenshot, in device pixels (continuous: the centre of the
 * top-left pixel is 0.5, 0.5). This is where the pointer is when it clicks that point, so
 * comparing it with what is SEEN there is the test of "what is seen is where a click lands".
 */
export function deviceOf(facts: EngineFacts, sheet: Point): Point {
  const c = clientOf(facts, sheet);
  return { x: c.x * facts.devicePixelRatio, y: c.y * facts.devicePixelRatio };
}

/**
 * Where the engine DRAWS a sheet point in a screenshot, as Chromium shows its canvases: the
 * backing store starts at the whole device pixel nearest the host's corner, and a point is
 * drawn at `sheetToScreen` times backing size over CSS size (9.5). The same as `deviceOf`
 * when the host lies on whole device pixels; up to half a device pixel from it when not.
 */
export function drawnDeviceOf(facts: EngineFacts, sheet: Point): Point {
  if (facts.backing === null) throw new Error('no frame was drawn yet');
  const s = sheetToScreen(facts.view, viewportOf(facts), sheet);
  const d = facts.devicePixelRatio;
  return { x: Math.round(facts.host.left * d) + (s.x * facts.backing.width) / facts.host.width, y: Math.round(facts.host.top * d) + (s.y * facts.backing.height) / facts.host.height };
}

/** True when a window position is inside the host, at least `margin` CSS px from its edge. */
export function insideHost(facts: EngineFacts, client: Point, margin: number): boolean {
  return client.x >= facts.host.left + margin && client.x <= facts.host.left + facts.host.width - margin && client.y >= facts.host.top + margin && client.y <= facts.host.top + facts.host.height - margin;
}

/** The view of this zoom and rotation that shows `sheet` at the host position `at` (CSS px from the host's corner). */
export function viewShowing(sheet: Point, at: Point, zoom: number, rotation: View['rotation'], viewport: Size): View {
  // With the view centred on the point, the sheet point seen at the mirror image of `at` is the centre wanted.
  const centred: View = { zoom, rotation, cx: sheet.x, cy: sheet.y };
  const centre = screenToSheet(centred, viewport, { x: viewport.width - at.x, y: viewport.height - at.y });
  return { zoom, rotation, cx: centre.x, cy: centre.y };
}

// ---- real input -------------------------------------------------------------------------------------

/**
 * One real press and release of the left button at a window position (CSS px, fractional).
 * The move comes first, as with a hand on a mouse.
 */
export async function clickAt(page: Page, client: Point, options: { readonly clickCount?: number } = {}): Promise<void> {
  await page.mouse.move(client.x, client.y);
  if (options.clickCount === undefined || options.clickCount === 1) {
    await page.mouse.down();
    await page.mouse.up();
  } else {
    // Playwright sends the presses of a multiple click with click counts 1, 2, ...
    await page.mouse.click(client.x, client.y, { clickCount: options.clickCount });
  }
}

/** A real drag with the middle button (or the left one), in `steps` moves. */
export async function dragBy(page: Page, from: Point, delta: Point, button: 'middle' | 'left', steps = 6): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + (delta.x * i) / steps, from.y + (delta.y * i) / steps);
  await page.mouse.up({ button });
}

/**
 * How far a pointer coordinate can arrive from the number that was sent, CSS px: two units in
 * the last place of a 32-bit float of that size. The DevTools protocol and Chromium carry a
 * pointer position as 32-bit floats (the Stage 1a gate: 100.37 sent, 100.37000274658203
 * seen), and at a device scale factor other than 1 the position is taken to device pixels
 * and back. Below 2048 CSS px this is at most 0.00025 px: thousands of times less than the
 * half pixel that rounding to whole pixels would cost.
 */
export function pointerSlack(value: number): number {
  return 2 * 2 ** (Math.floor(Math.log2(Math.max(Math.abs(value), 1))) - 23);
}

// ---- screenshots -------------------------------------------------------------------------------------

export interface Shot {
  readonly picture: Picture;
  readonly facts: EngineFacts;
}

/** A screenshot of the window in device pixels, with the facts of the same moment. */
export async function shoot(rig: Rig): Promise<Shot> {
  const facts = await rig.facts();
  const picture = decodePng(await rig.page.screenshot({ scale: 'device' }));
  const after = await rig.facts();
  if (JSON.stringify(after.view) !== JSON.stringify(facts.view)) throw new Error('the view changed while the screenshot was taken');
  return { picture, facts };
}

/** The host's area in a screenshot, in whole device pixels that lie wholly inside it. */
export function hostDeviceRect(facts: EngineFacts): { x0: number; y0: number; x1: number; y1: number } {
  const d = facts.devicePixelRatio;
  return { x0: Math.ceil(facts.host.left * d), y0: Math.ceil(facts.host.top * d), x1: Math.floor((facts.host.left + facts.host.width) * d), y1: Math.floor((facts.host.top + facts.host.height) * d) };
}

/** How many pixels of the host's area have exactly this colour. */
export function countColor(shot: Shot, rgb: readonly [number, number, number]): number {
  const { picture } = shot;
  const r = hostDeviceRect(shot.facts);
  let n = 0;
  for (let y = r.y0; y < r.y1; y++) {
    for (let x = r.x0; x < r.x1; x++) {
      const i = 3 * (y * picture.width + x);
      if (picture.rgb[i] === rgb[0] && picture.rgb[i + 1] === rgb[1] && picture.rgb[i + 2] === rgb[2]) n++;
    }
  }
  return n;
}

export interface ScreenMarks extends MarkMeasurement {
  /** The clear radius of the marks on screen, device px. */
  readonly clearRadiusDevicePx: number;
}

/**
 * Finds every truth mark that is wholly on screen and measures how far its centre, as SEEN in
 * the screenshot, is from the device position of its truth point. `clearRadiusSheetPx` is the
 * radius of the white disc round a mark in level-0 pixels.
 */
export function measureScreenMarks(
  shot: Shot,
  points: readonly { readonly name: string; readonly x: number; readonly y: number }[],
  clearRadiusSheetPx: number,
  where: (facts: EngineFacts, sheet: Point) => Point = deviceOf,
): ScreenMarks {
  const { picture, facts } = shot;
  const clearR = clearRadiusSheetPx * facts.view.zoom * facts.devicePixelRatio;
  const half = halfFor(clearR);
  const n = 2 * half + 1;
  const area = hostDeviceRect(facts);
  const items = [];
  for (const p of points) {
    const at = where(facts, p);
    const x0 = Math.floor(at.x) - half;
    const y0 = Math.floor(at.y) - half;
    // The whole window must be on the canvas: a mark cut by the edge is not measured.
    if (x0 < area.x0 || y0 < area.y0 || x0 + n > area.x1 || y0 + n > area.y1) continue;
    const win = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = 3 * ((y0 + j) * picture.width + x0 + i);
        win[j * n + i] = Math.round(0.299 * (picture.rgb[k] ?? 0) + 0.587 * (picture.rgb[k + 1] ?? 0) + 0.114 * (picture.rgb[k + 2] ?? 0));
      }
    }
    items.push({ name: p.name, x: at.x, y: at.y, x0, y0, win });
  }
  return { ...measureMarks(items, clearR), clearRadiusDevicePx: Number(clearR.toFixed(2)) };
}

/** The run colour of docs/ui-notes.md, `#e11d8f`: red 225, green 29. */
const RUN_RED_MINUS_GREEN = 225 - 29;

export interface StrokeMeasurement {
  /** How far the centre line of the stroke passes from each of the two truth points, device px (signed, across the line). */
  readonly atA: number;
  readonly atB: number;
  /** The larger of the two, unsigned. */
  readonly worst: number;
  /** The width of the stroke as seen, device px. */
  readonly width: number;
  /** The length of the segment on screen and how much of it was measured, device px. */
  readonly length: number;
  readonly measured: number;
}

/**
 * Finds the stroke of the run colour along the segment a-b (sheet points) and fits its
 * centre line.
 *
 * A pixel's share of run colour is (red - green) / 196: the stroke is `#e11d8f` over a grey
 * picture, so red minus green is 196 times the stroke's coverage of that pixel whatever grey
 * lies under it. The centre line is the straight line fitted (least squares, weighted by
 * coverage) through the pixels within the stroke's half width plus `reachDevicePx` of the
 * expected line. Left out: `endGapDevicePx` at each end, where the next segment's stroke
 * comes in at an angle, and `middleGapDevicePx` either side of the middle, where the length
 * label sits. Null when too little of the segment is left to measure.
 */
export function measureStroke(
  shot: Shot,
  a: Point,
  b: Point,
  options: { readonly strokeDevicePx: number; readonly endGapDevicePx: number; readonly middleGapDevicePx: number; readonly reachDevicePx?: number; readonly where?: (facts: EngineFacts, sheet: Point) => Point },
): StrokeMeasurement | null {
  const { picture, facts } = shot;
  const where = options.where ?? deviceOf;
  const A = where(facts, a);
  const B = where(facts, b);
  const length = Math.hypot(B.x - A.x, B.y - A.y);
  if (!(length > 0)) return null;
  const ux = (B.x - A.x) / length;
  const uy = (B.y - A.y) / length;
  const reach = options.strokeDevicePx / 2 + (options.reachDevicePx ?? 3);
  const area = hostDeviceRect(facts);
  const x0 = Math.max(area.x0, Math.floor(Math.min(A.x, B.x) - reach));
  const x1 = Math.min(area.x1, Math.ceil(Math.max(A.x, B.x) + reach));
  const y0 = Math.max(area.y0, Math.floor(Math.min(A.y, B.y) - reach));
  const y1 = Math.min(area.y1, Math.ceil(Math.max(A.y, B.y) + reach));
  let sw = 0;
  let st = 0;
  let sd = 0;
  let stt = 0;
  let std = 0;
  const seen = new Set<number>();
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const px = x + 0.5 - A.x;
      const py = y + 0.5 - A.y;
      const t = px * ux + py * uy;
      const d = -px * uy + py * ux;
      if (Math.abs(d) > reach || t < options.endGapDevicePx || t > length - options.endGapDevicePx || Math.abs(t - length / 2) < options.middleGapDevicePx) continue;
      seen.add(Math.floor(t));
      const k = 3 * (y * picture.width + x);
      const share = ((picture.rgb[k] ?? 0) - (picture.rgb[k + 1] ?? 0)) / RUN_RED_MINUS_GREEN;
      // Below this the difference is the picture's own noise (lossy tiles), not stroke.
      if (share < 0.08) continue;
      const w = Math.min(1, share);
      sw += w;
      st += w * t;
      sd += w * d;
      stt += w * t * t;
      std += w * t * d;
    }
  }
  const measured = seen.size;
  if (measured < 24 || !(sw > 0)) return null;
  const tMean = st / sw;
  const dMean = sd / sw;
  const spread = stt / sw - tMean * tMean;
  const slope = spread > 1 ? (std / sw - tMean * dMean) / spread : 0;
  const atA = dMean + slope * (0 - tMean);
  const atB = dMean + slope * (length - tMean);
  const r3 = (v: number): number => Number(v.toFixed(3));
  return { atA: r3(atA), atB: r3(atB), worst: r3(Math.max(Math.abs(atA), Math.abs(atB))), width: r3(sw / measured), length: r3(length), measured };
}

// ---- truth files and scenes ----------------------------------------------------------------------------

/** The truth points of a page in sheet pixels: the fraction of the displayed page times the level-0 size (tools/fixtures/README.md). */
export function sheetPoints(points: readonly { readonly name: string; readonly xFrac: number; readonly yFrac: number }[], sheet: { readonly widthPx: number; readonly heightPx: number }): Map<string, Point> {
  return new Map(points.map((p) => [p.name, { x: p.xFrac * sheet.widthPx, y: p.yFrac * sheet.heightPx }]));
}

/** A repeatable source of numbers in [0, 1), seeded by a text: the same test makes the same views every time. */
export function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SentClick {
  /** The window position the press was sent at, CSS px. */
  readonly client: Point;
  /** The facts (view, host) at the moment of the press. */
  readonly facts: EngineFacts;
}

/**
 * Puts a sheet point on screen at a view of the given zoom, with the point at the host
 * position `at` (or as near as the view may go), and clicks it with a real press at the
 * unrounded position `sheetToScreen` gives.
 */
export async function clickSheetPoint(rig: Rig, sheet: Point, options: { readonly zoom: number; readonly at?: Point; readonly clickCount?: number }): Promise<SentClick> {
  const before = await rig.facts();
  const viewport = viewportOf(before);
  const at = options.at ?? { x: viewport.width / 2, y: viewport.height / 2 };
  await rig.call('setView', viewShowing(sheet, at, options.zoom, before.view.rotation, viewport));
  let facts = await rig.facts();
  let client = clientOf(facts, sheet);
  if (!insideHost(facts, client, 4)) {
    // The view may not leave the sheet: with the point at the centre it is always on screen.
    await rig.call('setView', { zoom: options.zoom, rotation: before.view.rotation, cx: sheet.x, cy: sheet.y });
    facts = await rig.facts();
    client = clientOf(facts, sheet);
  }
  await clickAt(rig.page, client, options.clickCount === undefined ? {} : { clickCount: options.clickCount });
  return { client, facts };
}

/** How far a stored point is from where the press that made it was, in sheet px, and how far it may be (pointer coordinates are 32-bit floats). */
export function clickError(click: SentClick, stored: Point): { readonly error: number; readonly allowed: number } {
  const meant = sheetAt(click.facts, click.client);
  const allowed = Math.hypot(pointerSlack(click.client.x), pointerSlack(click.client.y)) / click.facts.view.zoom + 1e-9;
  return { error: Math.hypot(stored.x - meant.x, stored.y - meant.y), allowed };
}
