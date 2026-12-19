/**
 * What is seen is where a click lands, in the REAL program (docs/ARCHITECTURE.md 9.5, 9.13):
 * at device scale factors 1, 1.25 and 1.5 (a real --force-device-scale-factor), the truth
 * marks of a fixture sheet are seen within 1 device pixel of the position the pointer has
 * when it is on their truth point.
 *
 * The workspace's layout puts the canvas host at fractional device pixels at 125 % and 150 %
 * (the rail is 184 CSS px wide: 230 and 276 device px, but the top bar is 44 CSS px: 55 and
 * 66; other edges fall between pixels after a window resize). Chromium draws a canvas from a
 * whole device pixel while the pointer is measured from the unrounded box, which put the
 * marks up to 1.34 device px off (measured on the canvas track). src/ui/workspace/pixelSnap.ts
 * keeps the stage on whole device pixels; this spec checks it in the program, through:
 *
 *   - the window as it opens;
 *   - a window resize to an odd size;
 *   - a change of the rail's width (to a width that ends between two device pixels);
 *   - a change of the device pixel ratio while the program runs (page zoom 110 %, then back).
 *
 * For each: the host's edges on whole device pixels, the backing store exactly the host's
 * size in device pixels, no engine warning, and every truth mark on screen found and within
 * 1 device pixel of the pointer position (two zooms: 1 and 2.6 device px per sheet px).
 *
 * Electron only (the browser backend has no real device scale factor).
 */
import { decodePng } from '../gate/support/png';
import type { Picture } from '../gate/support/png';
import { halfFor, measureMarks } from '../support/marks';
import type { CanvasFacts } from '../../src/shared/testHook';
import { createProject, expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';
import { canvasFacts, canvasIdle, clearRadiusSheetPx, clientOf, fixtureMissing, fixturePath, loadTruth, truthPoints, viewAt } from './support/canvas';
import { chooseFiles, documentNow } from './support/workspace';

/**
 * A vector page: its marks are drawn exactly where the truth says at any zoom. (On a scan the
 * marks themselves sit up to a third of a scan pixel off, which at 2.6 device px per sheet px
 * is most of the 1 device px being measured: the canvas track uses scans only at low zoom.)
 */
const FIXTURE = 'vector-cad.pdf';
const missing = fixtureMissing(FIXTURE);
test.skip(missing !== null, missing ?? '');

/** Content sizes, CSS px, that fit the 1600 x 1000 virtual display at each scale; and an odd size to resize to. */
const SIZES: Readonly<Record<string, { readonly first: readonly [number, number]; readonly odd: readonly [number, number] }>> = {
  '1': { first: [1280, 800], odd: [1203, 771] },
  '1.25': { first: [1200, 760], odd: [1137, 713] },
  '1.5': { first: [1000, 620], odd: [1003, 609] },
};

interface Row {
  readonly condition: string;
  readonly dpr: number;
  readonly host: string;
  readonly deviceZoom: number;
  readonly marks: number;
  readonly found: number;
  readonly worst: number;
  readonly offEdge: number;
  /** The control: the snap taken away, to show what it does. Not held to the bound. */
  readonly control: boolean;
}

async function setContentSize(app: AppUnderTest, size: readonly [number, number]): Promise<void> {
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  // The window may come out a CSS pixel larger than asked (whole device pixels at 125 %), or
  // smaller (the virtual display's size): the page is waited for at the size it got.
  const got = await electronApp.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    // The window opens maximised (section 15); a maximised window keeps its size.
    if (win.isMaximized()) win.unmaximize();
    win.setContentSize(w, h);
    return win.getContentSize();
  }, size);
  await app.page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, got);
}

async function setZoomFactor(app: AppUnderTest, factor: number, dpr: number): Promise<void> {
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  await electronApp.evaluate(({ BrowserWindow }, f) => {
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(f);
  }, factor);
  await app.page.waitForFunction((want) => Math.abs(window.devicePixelRatio - want) < 1e-6, dpr);
}

/**
 * A screenshot of the window in its real pixels: Electron's own `capturePage`. (Playwright's
 * screenshot at scale "device" uses the device scale factor alone, so under a page zoom it is
 * scaled down to CSS pixels.)
 */
async function capture(app: AppUnderTest): Promise<Picture> {
  const electronApp = app.electronApp;
  if (electronApp === null) throw new Error('no Electron application');
  const base64 = await electronApp.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win === undefined) throw new Error('no window');
    return (await win.webContents.capturePage()).toPNG().toString('base64');
  });
  return decodePng(Buffer.from(base64, 'base64'));
}

/** The truth point with the most other truth points round it within a view of this size (sheet px): the view is centred there. */
function richest(points: readonly { x: number; y: number }[], width: number, height: number): { x: number; y: number } {
  let best = points[0] ?? { x: 0, y: 0 };
  let most = -1;
  for (const p of points) {
    const n = points.filter((q) => Math.abs(q.x - p.x) < width / 2 - 40 && Math.abs(q.y - p.y) < height / 2 - 40).length;
    if (n > most) {
      most = n;
      best = p;
    }
  }
  return best;
}

/** How far each edge of the host is from a whole device pixel, the worst of the four. */
function offEdge(facts: CanvasFacts): number {
  const d = facts.devicePixelRatio;
  const { left, top, width, height } = facts.host;
  return Math.max(...[left, top, left + width, top + height].map((v) => Math.abs(v * d - Math.round(v * d))));
}

async function measure(app: AppUnderTest, condition: string, points: readonly { name: string; x: number; y: number }[], clearRadiusPx: number, rows: Row[], control = false): Promise<void> {
  const first = await canvasFacts(app);
  for (const deviceZoom of [1, 2.6]) {
    const zoom = deviceZoom / first.devicePixelRatio;
    await viewAt(app, richest(points, first.host.width / zoom, first.host.height / zoom), zoom);
    await canvasIdle(app);
    const facts = await canvasFacts(app);
    const d = facts.devicePixelRatio;
    const windowWidth = await app.page.evaluate(() => window.innerWidth);
    // Just after a resize the first screenshot can still be of the old size: taken again until it is the window's.
    let picture = await capture(app);
    for (let tries = 0; picture.width !== Math.round(windowWidth * d) && tries < 20; tries++) {
      await app.page.waitForTimeout(100);
      picture = await capture(app);
    }
    expect(picture.width, 'the screenshot is in device pixels, of the whole window').toBe(Math.round(windowWidth * d));
    const again = await canvasFacts(app);
    expect(JSON.stringify(again.view), 'the view stayed while the screenshot was taken').toBe(JSON.stringify(facts.view));

    // Every edge of the host on a whole device pixel, and the backing store its exact size.
    if (!control) expect(offEdge(facts), `${condition}: the host's edges are on whole device pixels (host ${JSON.stringify(facts.host)}, dpr ${String(d)})`).toBeLessThanOrEqual(0.01);
    expect(facts.backing, `${condition}: the backing store is the host's size in device pixels`).toEqual({ width: Math.round(facts.host.width * d), height: Math.round(facts.host.height * d) });
    if (!control) expect(facts.warnings, `${condition}: no engine warning`).toEqual([]);

    // The truth marks, as seen, against the pointer position of their truth points.
    const clearR = clearRadiusPx * facts.view.zoom * d;
    const half = halfFor(clearR);
    const n = 2 * half + 1;
    const area = { x0: Math.ceil(facts.host.left * d), y0: Math.ceil(facts.host.top * d), x1: Math.floor((facts.host.left + facts.host.width) * d), y1: Math.floor((facts.host.top + facts.host.height) * d) };
    const items = [];
    for (const p of points) {
      const c = clientOf(facts, p);
      const at = { x: c.x * d, y: c.y * d };
      const x0 = Math.floor(at.x) - half;
      const y0 = Math.floor(at.y) - half;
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
    const m = measureMarks(items, clearR);
    rows.push({
      condition,
      dpr: d,
      host: `(${String(facts.host.left)}, ${String(facts.host.top)}) ${String(facts.host.width)}x${String(facts.host.height)} CSS px`,
      deviceZoom: Number((facts.view.zoom * d).toFixed(3)),
      marks: m.n,
      found: m.found,
      worst: m.max,
      offEdge: Number(offEdge(facts).toFixed(4)),
      control,
    });
  }
}

for (const scale of ['1', '1.25', '1.5'] as const) {
  test(`at device scale factor ${scale} the truth marks are seen within 1 device pixel of the pointer, through resizes and a change of scale`, async ({ app }) => {
    test.skip(app.kind !== 'electron', 'a real device scale factor needs the Electron program');
    test.setTimeout(300_000);
    const size = SIZES[scale];
    if (size === undefined) throw new Error('no sizes');
    await app.relaunch({ args: [`--force-device-scale-factor=${scale}`] });
    await setContentSize(app, size.first);
    await createProject(app, `Registration ${scale}`);
    await chooseFiles(app, [fixturePath(FIXTURE)]);
    await expect(app.page.getByTestId('sheet-item')).toHaveCount(1, { timeout: 120_000 });
    await app.idle();
    await canvasIdle(app);
    const doc = await documentNow(app);
    const sheet = doc.sheets[doc.sheetOrder[0] ?? ''];
    if (sheet === undefined) throw new Error('no sheet');
    const tp = loadTruth(FIXTURE).pages[0];
    if (tp === undefined) throw new Error('no truth page');
    const points = [...truthPoints(tp, sheet.raster)].map(([name, p]) => ({ name, ...p }));
    const clearR = clearRadiusSheetPx(tp, sheet.raster.pxPerInch ?? 300);
    const dpr = Number(scale);
    expect((await canvasFacts(app)).devicePixelRatio, 'the scale factor is real').toBe(dpr);

    const rows: Row[] = [];
    await measure(app, 'as opened', points, clearR, rows);
    await setContentSize(app, size.odd);
    await canvasIdle(app);
    await measure(app, `window resized to ${String(size.odd[0])}x${String(size.odd[1])}`, points, clearR, rows);
    // A rail width whose right edge falls near the middle between two device pixels at this scale.
    const rail = scale === '1.5' ? 197.7 : 197.3;
    await app.page.locator('.ptk-rail').evaluate((element, width) => {
      (element as HTMLElement).style.width = `${String(width)}px`;
    }, rail);
    await canvasIdle(app);
    await measure(app, `rail ${String(rail)} CSS px wide`, points, clearR, rows);
    await setZoomFactor(app, 1.1, dpr * 1.1);
    await canvasIdle(app);
    await measure(app, `page zoom 110 % (devicePixelRatio ${String(dpr * 1.1)})`, points, clearR, rows);
    await setZoomFactor(app, 1, dpr);
    await canvasIdle(app);
    await measure(app, 'page zoom back to 100 %', points, clearR, rows);
    if (scale !== '1') {
      // The control: the stage's insets taken away (they stay away until the next resize),
      // so the host lies where the layout puts it, between device pixels. Written down, not
      // held to the bound: it shows what the snap is for.
      await app.page.getByTestId('canvas-stage').evaluate((stage) => {
        for (const side of ['top', 'right', 'bottom', 'left']) (stage as HTMLElement).style.setProperty(`--ptk-stage-${side}`, '0px');
      });
      await canvasIdle(app);
      await measure(app, 'CONTROL, snap taken away', points, clearR, rows, true);
      expect(rows.at(-1)?.offEdge, 'the control does put the host between device pixels').toBeGreaterThan(0.1);
    }

    const lines = rows.map((r) => `${r.condition}: dpr ${String(r.dpr)}, host ${r.host}, ${String(r.deviceZoom)} device px per sheet px: ${String(r.found)}/${String(r.marks)} marks, worst ${String(r.worst)} device px; host edges off whole device px by ${String(r.offEdge)}`);
    const worst = Math.max(...rows.filter((r) => !r.control).map((r) => r.worst));
    await test.info().attach(`registration-${scale}`, { body: lines.join('\n'), contentType: 'text/plain' });
    console.log(`[scale ${scale}] worst mark ${String(worst)} device px over ${String(rows.reduce((s, r) => s + r.found, 0))} marks in ${String(rows.length)} screenshots\n${lines.join('\n')}`);
    for (const r of rows.filter((row) => !row.control)) {
      const label = `${r.condition}, ${String(r.deviceZoom)} device px per sheet px`;
      expect(r.marks, `${label}: marks on screen`).toBeGreaterThanOrEqual(4);
      expect(r.found, `${label}: every mark on screen found`).toBe(r.marks);
      expect(r.worst, `${label}: worst mark against the pointer position, device px`).toBeLessThanOrEqual(1.0);
    }
  });
}
