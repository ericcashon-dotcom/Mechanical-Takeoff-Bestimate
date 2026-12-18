/**
 * The gate's viewer page: the viewer of the canvas spike (viewer/viewer.js, a copy) drawing
 * tiles that the gate's pdf.js raster worker made from a fixture PDF read over ptk://. So
 * the device-pixel, input and transform checks [CV B4, B6, B7] run on the spike's own
 * viewer inside the pinned Electron, and for the first time on pdf.js tiles.
 *
 * Query: `src` = the ptk:// address of the PDF; every other parameter is the spike
 * viewer's own (n, top, dpr, snap, labels, lw, wheelPassive, pdPrevent).
 */
import * as core from '../../../src/core/view';
import type { View } from '../../../src/core/view';
import type { PyramidResult, SourceStats } from './protocol';
import { call, pyramidTile, startWorker } from './rasterClient';
import * as V from './viewer/viewer.js';
import type { SpikeView, SpikeViewport } from './viewer/viewer.js';

export interface PrecisionRow {
  readonly cases: number;
  readonly screenRoundTripCssPx: number;
  readonly sheetRoundTripSheetPx: number;
  readonly sheetRoundTripAsCssPx: number;
  readonly zoomFixedPointCssPx: number;
  readonly backAndForthCssPx: number;
}
export interface GateViewerApi {
  readonly pyramid: PyramidResult;
  levelGrey(x: number, y: number, w: number, h: number): Promise<string>;
  sourceStats(): Promise<SourceStats>;
  warnings(): Promise<string[]>;
  /** [CV B7]: worst errors per implementation ("core" = src/core/view.ts, "spike" = the viewer's own) and rotation. */
  precision(): Record<string, Record<string, PrecisionRow>>;
}

declare global {
  interface Window {
    V?: typeof V;
    __boot?: { segments: number; pyramid: PyramidResult };
    __bootError?: string;
    __capture?: boolean;
    __busy?: boolean;
    gateViewer?: GateViewerApi;
  }
}

interface Impl {
  s2p(v: SpikeView, vp: SpikeViewport, x: number, y: number): [number, number];
  p2s(v: SpikeView, vp: SpikeViewport, X: number, Y: number): [number, number];
  zoomAt(v: SpikeView, vp: SpikeViewport, X: number, Y: number, f: number): SpikeView;
  panBy(v: SpikeView, dx: number, dy: number): SpikeView;
}
const asSpike = (v: View): SpikeView => ({ zoom: v.zoom, rotation: v.rotation, cx: v.cx, cy: v.cy });
const impls: Record<string, Impl> = {
  core: {
    s2p: (v, vp, x, y) => {
      const p = core.sheetToScreen(v, vp, { x, y });
      return [p.x, p.y];
    },
    p2s: (v, vp, X, Y) => {
      const p = core.screenToSheet(v, vp, { x: X, y: Y });
      return [p.x, p.y];
    },
    zoomAt: (v, vp, X, Y, f) => asSpike(core.zoomAt(v, vp, { x: X, y: Y }, f, { min: 0.02, max: 16 })),
    panBy: (v, dx, dy) => asSpike(core.panBy(v, dx, dy)),
  },
  spike: {
    s2p: (v, vp, x, y) => V.sheetToScreen(v, vp, x, y),
    p2s: (v, vp, X, Y) => V.screenToSheet(v, vp, X, Y),
    zoomAt: (v, vp, X, Y, f) => V.zoomAt(v, vp, X, Y, f, 0.02, 16),
    panBy: (v, dx, dy) => V.panBy(v, dx, dy),
  },
};

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A port of spikes/canvas-viewer/bench/b7-precision.cjs: same seeds, same cases, same order. */
function precision(): Record<string, Record<string, PrecisionRow>> {
  const out: Record<string, Record<string, PrecisionRow>> = {};
  const vp: SpikeViewport = { width: 1920.0, height: 1080.0 };
  const vpOdd: SpikeViewport = { width: 1536.8, height: 864.8 };
  for (const [name, I] of Object.entries(impls)) {
    const r = rng(42);
    const rows: Record<string, PrecisionRow> = {};
    const partial: Record<number, Omit<PrecisionRow, 'backAndForthCssPx'>> = {};
    for (const rot of [0, 90, 180, 270] as const) {
      let e1 = 0;
      let e2 = 0;
      let e2s = 0;
      let ezf = 0;
      let cases = 0;
      for (let i = 0; i < 200000; i++) {
        const zoom = i % 1000 === 0 ? 16 : i % 1000 === 1 ? 0.02 : 0.02 * Math.pow(800, r());
        const v: SpikeView = { zoom, rotation: rot, cx: r() * 20000, cy: r() * 20000 };
        const VP = i & 1 ? vp : vpOdd;
        const X = r() * VP.width;
        const Y = r() * VP.height;
        const [sx, sy] = I.p2s(v, VP, X, Y);
        const [X2, Y2] = I.s2p(v, VP, sx, sy);
        e1 = Math.max(e1, Math.hypot(X2 - X, Y2 - Y));
        const px = r() * 20000;
        const py = r() * 20000;
        const [A, B] = I.s2p(v, VP, px, py);
        const [qx, qy] = I.p2s(v, VP, A, B);
        const d = Math.hypot(qx - px, qy - py);
        e2 = Math.max(e2, d);
        e2s = Math.max(e2s, d * zoom);
        const f = Math.exp((r() - 0.5) * 1.0);
        const v2 = I.zoomAt(v, VP, X, Y, f);
        const [ux, uy] = I.s2p(v2, VP, sx, sy);
        ezf = Math.max(ezf, Math.hypot(ux - X, uy - Y));
        cases++;
      }
      partial[rot] = { cases, screenRoundTripCssPx: e1, sheetRoundTripSheetPx: e2, sheetRoundTripAsCssPx: e2s, zoomFixedPointCssPx: ezf };
    }
    for (const rot of [0, 90, 180, 270] as const) {
      const r2 = rng(7 + rot);
      const v0: SpikeView = { zoom: 0.0791, rotation: rot, cx: 7200, cy: 5400 };
      let v = v0;
      const steps: (['z', number, number, number] | ['p', number, number])[] = [];
      for (let i = 0; i < 100000; i++) {
        if (r2() < 0.5) {
          const X = r2() * vp.width;
          const Y = r2() * vp.height;
          const f = Math.exp((r2() - 0.5) * 0.6);
          const before = v.zoom;
          v = I.zoomAt(v, vp, X, Y, f);
          steps.push(['z', X, Y, before]);
        } else {
          const dx = (r2() - 0.5) * 200;
          const dy = (r2() - 0.5) * 200;
          v = I.panBy(v, dx, dy);
          steps.push(['p', dx, dy]);
        }
      }
      for (let i = steps.length - 1; i >= 0; i--) {
        const o = steps[i];
        if (o === undefined) continue;
        if (o[0] === 'p') v = I.panBy(v, -o[1], -o[2]);
        else v = I.zoomAt(v, vp, o[1], o[2], o[3] / v.zoom);
      }
      let worst = 0;
      for (const [x, y] of [
        [0, 0],
        [14400, 10800],
        [7200, 5400],
        [20000, 20000],
      ] as const) {
        const a = I.s2p(v0, vp, x, y);
        const b = I.s2p(v, vp, x, y);
        worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
      }
      const first = partial[rot];
      if (first !== undefined) rows[String(rot)] = { ...first, backAndForthCssPx: worst };
    }
    out[name] = rows;
  }
  return out;
}

async function boot(): Promise<void> {
  const src = new URLSearchParams(location.search).get('src');
  if (src === null) throw new Error('no src in the query');
  await startWorker('viewer');
  await call('viewer', 'open', { url: src });
  const pyramid = await call('viewer', 'pyramid', { scale: 300 / 72 });
  const info = { width: pyramid.width, height: pyramid.height, maxLevel: pyramid.maxLevel, ext: 'webp', levels: pyramid.levels.map((l) => ({ ...l })) };
  const booted = await V.boot(info, (level, col, row) => pyramidTile('viewer', level, col, row));
  window.gateViewer = {
    pyramid,
    levelGrey: (x, y, w, h) => call('viewer', 'levelGrey', { x, y, w, h }),
    sourceStats: () => call('viewer', 'sourceStats', undefined),
    warnings: () => call('viewer', 'warnings', undefined),
    precision,
  };
  window.__boot = { segments: booted.segments, pyramid };
}

window.V = V;
boot().catch((err: unknown) => {
  window.__bootError = String(err);
  console.error(err);
});
