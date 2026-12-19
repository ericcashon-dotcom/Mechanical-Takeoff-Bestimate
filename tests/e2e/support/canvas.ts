/**
 * Helpers for the end-to-end tests that use the real canvas of the program: the slice spec
 * (tests/e2e/slice.spec.ts), the registration spec (tests/e2e/registration.spec.ts) and the
 * owner's screenshots (tests/e2e/owner-shots.spec.ts).
 *
 * Everything the user does is done with the real mouse and keyboard: the view is moved with
 * the wheel and the middle button, points are clicked at the (fractional) window position of
 * a known sheet point. What the tests READ comes from `window.__ptk.canvas.facts()` (test
 * switch only): the engine's view, the canvas host's rectangle, and the length labels the
 * engine drew on its last frame.
 *
 * The drawings are the generated fixtures (tools/fixtures/, `npm run fixtures`) with their
 * ground truth. They are not in the repository: a spec that needs one is skipped, with the
 * reason in the report, when it is missing (the Windows build does not generate them).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fixturesDir } from '../../../scripts/paths.mjs';
import { screenToSheet, sheetToScreen } from '../../../src/core/index';
import type { Point } from '../../../src/core/index';
import type { CanvasFacts } from '../../../src/shared/testHook';
import { expect } from './fixtures';
import type { AppUnderTest } from './fixtures';

/** One point of a truth file: its place as a fraction of the page as shown. */
export interface TruthPoint {
  readonly name: string;
  readonly xFrac: number;
  readonly yFrac: number;
}

export interface TruthPage {
  readonly index: number;
  readonly sheetNumber: string;
  /** The radius of the white disc round each mark, in pixels at the page's own resolution (below). */
  readonly markClearRadiusPx: number;
  /** The page's picture, for a scanned page; null for a vector page. */
  readonly image: { readonly dpi: number } | null;
  /** The resolution of a vector page's pixels in this file (300 when not given). */
  readonly verifyDpi?: number;
  readonly points: readonly TruthPoint[];
  readonly distances: readonly { readonly name: string; readonly a: string; readonly b: string; readonly feet: number; readonly label: string }[];
  readonly runs: readonly { readonly name: string; readonly points: readonly string[]; readonly segmentFeet: readonly number[]; readonly totalFeet: number }[];
}

export interface Truth {
  readonly pages: readonly TruthPage[];
}

export function fixturePath(name: string): string {
  return path.join(fixturesDir, name);
}

/** Why a spec that needs this fixture cannot run here, or null when it can. */
export function fixtureMissing(name: string): string | null {
  const file = fixturePath(name);
  if (fs.existsSync(file) && fs.existsSync(`${file}.truth.json`)) return null;
  return `fixture missing: ${file}. Run: npm run fixtures (or set PTK_FIXTURES_DIR)`;
}

export function loadTruth(name: string): Truth {
  return JSON.parse(fs.readFileSync(`${fixturePath(name)}.truth.json`, 'utf8')) as Truth;
}

/** The truth points of a page in sheet pixels of a sheet of this size (as tests/canvas does). */
export function truthPoints(page: TruthPage, sheet: { readonly widthPx: number; readonly heightPx: number }): Map<string, Point> {
  return new Map(page.points.map((p) => [p.name, { x: p.xFrac * sheet.widthPx, y: p.yFrac * sheet.heightPx }]));
}

/** The clear radius of a page's marks in sheet px of a sheet of `pxPerInch` (as tests/canvas does). */
export function clearRadiusSheetPx(page: TruthPage, pxPerInch: number): number {
  return (page.markClearRadiusPx * pxPerInch) / (page.image?.dpi ?? page.verifyDpi ?? 300);
}

export function pointOf(points: ReadonlyMap<string, Point>, name: string): Point {
  const p = points.get(name);
  if (p === undefined) throw new Error(`no truth point ${name}`);
  return p;
}

// ---- reading the canvas ------------------------------------------------------------------------------

export async function canvasFacts(app: AppUnderTest): Promise<CanvasFacts> {
  const facts = await app.page.evaluate(() => window.__ptk?.canvas.facts() ?? null);
  if (facts === null) throw new Error('no canvas is on screen');
  return facts;
}

/** Waits until the canvas is on screen and the engine has nothing left to do. */
export async function canvasIdle(app: AppUnderTest): Promise<void> {
  await app.page.waitForFunction(() => window.__ptk?.canvas.facts() != null, undefined, { timeout: 60_000 });
  await app.page.evaluate(() => window.__ptk?.canvas.idle());
}

function viewport(facts: CanvasFacts): { width: number; height: number } {
  return { width: facts.host.width, height: facts.host.height };
}

/** The window position (CSS px, unrounded) of a sheet point: `sheetToScreen` of the core, from the host's corner. */
export function clientOf(facts: CanvasFacts, sheet: Point): Point {
  const s = sheetToScreen(facts.view, viewport(facts), sheet);
  return { x: facts.host.left + s.x, y: facts.host.top + s.y };
}

/** The sheet point under a window position: `screenToSheet` of the core. */
export function sheetAt(facts: CanvasFacts, client: Point): Point {
  return screenToSheet(facts.view, viewport(facts), { x: client.x - facts.host.left, y: client.y - facts.host.top });
}

function inside(facts: CanvasFacts, client: Point, margin: number): boolean {
  return client.x >= facts.host.left + margin && client.x <= facts.host.left + facts.host.width - margin && client.y >= facts.host.top + margin && client.y <= facts.host.top + facts.host.height - margin;
}

/**
 * How far a pointer coordinate can arrive from the number that was sent, CSS px: two units
 * in the last place of a 32-bit float (tests/canvas/support/engineFixtures.ts says why).
 */
export function pointerSlack(value: number): number {
  return 2 * 2 ** (Math.floor(Math.log2(Math.max(Math.abs(value), 1))) - 23);
}

// ---- real input ---------------------------------------------------------------------------------------

/** A real drag with a mouse button, in `steps` moves. */
export async function dragBy(app: AppUnderTest, from: Point, delta: Point, button: 'middle' | 'left', steps = 6): Promise<void> {
  const { page } = app;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + (delta.x * i) / steps, from.y + (delta.y * i) / steps);
  await page.mouse.up({ button });
}

/** The wheel's zoom per pixel of delta (src/engine/input.ts WHEEL_ZOOM_PER_PX): exp(-deltaY x this). */
const WHEEL_ZOOM_PER_PX = 0.0015;

/**
 * Brings a sheet point near the middle of the canvas at about `zoom`, as a user does: a
 * middle-button drag towards it when it is off screen or near an edge, and the wheel over
 * it to zoom (the point under the pointer stays where it is).
 */
export async function viewAt(app: AppUnderTest, sheet: Point, zoom: number): Promise<CanvasFacts> {
  for (let step = 0; step < 24; step++) {
    const facts = await canvasFacts(app);
    const centre = { x: facts.host.left + facts.host.width / 2 + 0.31, y: facts.host.top + facts.host.height / 2 + 0.47 };
    const at = clientOf(facts, sheet);
    const toCentre = { x: centre.x - at.x, y: centre.y - at.y };
    const far = Math.hypot(toCentre.x, toCentre.y);
    if (!inside(facts, at, 60)) {
      // Off screen or at the edge: drag the sheet towards the middle, at most 300 px at a time.
      const k = Math.min(1, 300 / far);
      const d = { x: toCentre.x * k, y: toCentre.y * k };
      await dragBy(app, { x: centre.x - d.x / 2, y: centre.y - d.y / 2 }, d, 'middle');
      await canvasIdle(app);
      continue;
    }
    const wanted = Math.log(facts.view.zoom / zoom);
    if (Math.abs(wanted) > 0.01) {
      await app.page.mouse.move(at.x, at.y);
      const dy = Math.max(-300, Math.min(300, wanted / WHEEL_ZOOM_PER_PX));
      await app.page.mouse.wheel(0, dy);
      await canvasIdle(app);
      const after = await canvasFacts(app);
      // At a zoom limit the wheel changes nothing more: stop there.
      if (after.view.zoom === facts.view.zoom) return after;
      continue;
    }
    if (far > 120) {
      await dragBy(app, at, toCentre, 'middle');
      await canvasIdle(app);
      const after = await canvasFacts(app);
      // The view may not leave the sheet: stop when the drag moved nothing.
      if (after.view.cx === facts.view.cx && after.view.cy === facts.view.cy) return after;
      continue;
    }
    return facts;
  }
  throw new Error(`the view did not come to (${String(sheet.x)}, ${String(sheet.y)}) at zoom ${String(zoom)}`);
}

export interface SentClick {
  /** The window position the press was sent at, CSS px, unrounded. */
  readonly client: Point;
  /** The canvas at the moment of the press. */
  readonly facts: CanvasFacts;
}

/** A real click (or double-click) of the left button on a sheet point, at its unrounded window position. */
export async function clickSheet(app: AppUnderTest, sheet: Point, clickCount: 1 | 2 = 1): Promise<SentClick> {
  const facts = await canvasFacts(app);
  const client = clientOf(facts, sheet);
  expect(inside(facts, client, 4), `the point (${String(sheet.x)}, ${String(sheet.y)}) is on the canvas`).toBe(true);
  await app.page.mouse.move(client.x, client.y);
  if (clickCount === 1) {
    await app.page.mouse.down();
    await app.page.mouse.up();
  } else {
    await app.page.mouse.click(client.x, client.y, { clickCount: 2 });
  }
  return { client, facts };
}

/**
 * The fractional-click check of docs/ARCHITECTURE.md 9.13: the stored point equals
 * `screenToSheet` of the UNROUNDED position the press was sent at, within what 32-bit
 * pointer coordinates allow. Returns the error, sheet px.
 */
export function expectStoredAtClick(click: SentClick, stored: Point, what: string): number {
  const meant = sheetAt(click.facts, click.client);
  const allowed = Math.hypot(pointerSlack(click.client.x), pointerSlack(click.client.y)) / click.facts.view.zoom + 1e-9;
  const error = Math.hypot(stored.x - meant.x, stored.y - meant.y);
  expect(error, `${what}: stored point against screenToSheet of the unrounded click, sheet px (allowed ${String(allowed)})`).toBeLessThanOrEqual(allowed);
  return error;
}

// ---- the labels on screen ----------------------------------------------------------------------------

export interface SeenLabel {
  readonly text: string;
  /** Its centre, device px of the canvas. */
  readonly x: number;
  readonly y: number;
}

/**
 * The length label the engine drew on its last frame over the middle of the segment a-b,
 * or null when it drew none there. Labels are drawn about the segment's middle, snapped to a
 * whole device pixel.
 */
export function labelOn(facts: CanvasFacts, a: Point, b: Point): SeenLabel | null {
  const sa = sheetToScreen(facts.view, viewport(facts), a);
  const sb = sheetToScreen(facts.view, viewport(facts), b);
  const backing = facts.backing;
  if (backing === null) return null;
  const kx = backing.width / facts.host.width;
  const ky = backing.height / facts.host.height;
  const mx = ((sa.x + sb.x) / 2) * kx;
  const my = ((sa.y + sb.y) / 2) * ky;
  let best: SeenLabel | null = null;
  let bestD = Infinity;
  for (const label of facts.labels) {
    const d = Math.hypot(label.x - mx, label.y - my);
    if (d < bestD) {
      bestD = d;
      best = label;
    }
  }
  return bestD <= 1.5 ? best : null;
}
