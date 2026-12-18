// Q5: limits. (1) raw OffscreenCanvas caps in a worker; (2) the 276 MP fixture: whole-canvas render at
// native 400 dpi, decoded bitmap size pdf.js really used, tiles at 400 dpi measured against truth;
// (3) maxImageSize and canvasMaxAreaInBytes effects. Run: node exp/q05-limits.cjs
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, loadTruth } = require('../lib/browser.cjs');
const marks = require('../lib/marks.cjs');
const { bodyOpen, bodyTile, bodyWindowsFromTiles, bodyClose } = require('../lib/bodies.cjs');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const NAME = 'plan-arch-e-400dpi-jpeg.pdf';

const bodyCanvasCaps = async () => {
  const tries = [[16384, 16384], [16384, 16385], [20000, 14000], [19200, 14400], [32767, 8192], [32768, 100], [32767, 8193], [23170, 11585], [24000, 12000], [16384, 16384 * 2]];
  const out = [];
  for (const [w, h] of tries) {
    const r = { w, h, mp: +(w * h / 1e6).toFixed(1) };
    try {
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      r.ctx = !!ctx;
      if (ctx) { ctx.fillStyle = '#123456'; ctx.fillRect(0, 0, w, h); const d = ctx.getImageData(w - 1, h - 1, 1, 1).data; r.lastPixel = Array.from(d).join(','); }
      c.width = 0; c.height = 0;
    } catch (e) { r.error = String(e.message).slice(0, 160); }
    out.push(r);
  }
  return out;
};
// Whole page on ONE canvas at `scale`, then: centre pixel, dark share on a 64-px grid, and the size of the decoded image object.
const bodyWholeProbe = async (core, state, a) => {
  const ls = core.levelSize(state.page, a.scale);
  const r = { level: [ls.width, ls.height] };
  const t0 = performance.now();
  try {
    const c = await core.renderRegion(state.page, { scale: a.scale, w: ls.width, h: ls.height });
    r.ms = Math.round(performance.now() - t0);
    const ctx = c.getContext('2d');
    let dark = 0, n = 0, transparent = 0;
    for (let y = 32; y < ls.height; y += 256) { const row = ctx.getImageData(0, y, ls.width, 1).data; for (let i = 0; i < row.length; i += 4 * 8) { n++; if (row[i + 3] === 0) transparent++; else if (row[i] < 128) dark++; } }
    r.sampled = n; r.darkShare = +(dark / n).toFixed(4); r.transparentShare = +(transparent / n).toFixed(4);
    core.releaseCanvas(c);
  } catch (e) { r.error = core.errInfo(e); }
  return r;
};
const bodyImageObjSize = async (core, state) => {
  const { OPS } = core.lib();
  const ol = await state.page.getOperatorList();
  const out = [];
  for (let i = 0; i < ol.fnArray.length; i++) if (ol.fnArray[i] === OPS.paintImageXObject) {
    const [id, w, h] = ol.argsArray[i];
    let o = null; try { o = state.page.objs.get(id); } catch (e) { o = { error: String(e.message) }; }
    out.push({ id, pdfW: w, pdfH: h, decodedW: o && (o.bitmap ? o.bitmap.width : o.width), decodedH: o && (o.bitmap ? o.bitmap.height : o.height), hasBitmap: !!(o && o.bitmap), err: o && o.error });
  }
  return out;
};
const bodyRegion = async (core, state, a) => {
  const t0 = performance.now();
  const c = await core.renderRegion(state.page, { scale: a.scale, x: a.x, y: a.y, w: a.w, h: a.h });
  const ms = performance.now() - t0;
  const g = core.grayWindow(c.getContext('2d'), 0, 0, a.w, a.h); let dark = 0, mid = 0; for (const v of g) { if (v < 128) dark++; if (v > 40 && v < 215) mid++; }
  core.releaseCanvas(c);
  return { ms: Math.round(ms), darkShare: +(dark / g.length).toFixed(4), midShare: +(mid / g.length).toFixed(4) };
};

async function measureTiles(b, tp, dpi, nativeDpi) {
  const scale = dpi / 72;
  const W = Math.round(tp.displayedSizePt[0] * scale), H = Math.round(tp.displayedSizePt[1] * scale);
  const clearR = tp.markClearRadiusPx * dpi / nativeDpi, half = marks.halfFor(clearR);
  const pts = tp.points.map((p) => ({ name: p.name, x: p.xFrac * W, y: p.yFrac * H }));
  b.sampler.start();
  const st = await b.inWorker(bodyTile, { scale, tile: 512, method: 'transform' }, 'w1');
  const mem = b.sampler.stop();
  const wf = await b.inWorker(bodyWindowsFromTiles, { half, points: pts.map((p) => [p.x, p.y]) }, 'w1');
  const m = marks.measure(pts.map((p, i) => ({ name: p.name, x: p.x, y: p.y, x0: wf.wins[i][0], y0: wf.wins[i][1], win: unb64(wf.wins[i][2]) })), clearR);
  return { dpi, W: st.W, H: st.H, tiles: st.tiles, totalMs: Math.round(st.totalMs), bytes: st.bytes, peakTotalMB: mem.peakTotalMB, peakRendererMB: mem.peakLargestRendererMB, marks: { found: m.found, n: m.n, max: m.max, rms: m.rms, bias: [m.meanDx, m.meanDy], over1: m.over1.length } };
}

(async () => {
  const out = {};
  const tp = loadTruth(NAME).pages[0];
  const nativeDpi = tp.image.dpi;
  out.fixture = { name: NAME, imagePx: [tp.image.widthPx, tp.image.heightPx], dpi: nativeDpi, mp: tp.image.widthPx * tp.image.heightPx / 1e6 };
  console.log('fixture', JSON.stringify(out.fixture));
  // 1. canvas caps
  { const b = await openHarness({ mode: 'new' }); try { await b.startWorker('w1'); out.canvasCaps = await b.inWorker(bodyCanvasCaps, {}, 'w1'); out.canvasCapsMain = await b.main(bodyCanvasCaps, {}); } finally { await b.close(); }
    for (const r of out.canvasCaps) console.log('cap(worker)', JSON.stringify(r)); for (const r of out.canvasCapsMain) console.log('cap(main)', JSON.stringify(r)); }
  // 2. defaults
  const variants = [['default', {}], ['maxImageSize=100e6', { maxImageSize: 100e6 }], ['canvasMaxAreaInBytes=4*64MP', { canvasMaxAreaInBytes: 4 * 64e6 }], ['canvasMaxAreaInBytes=4*300MP', { canvasMaxAreaInBytes: 4 * 300e6 }]];
  out.variants = {};
  for (const [label, extra] of variants) {
    const b = await openHarness({ mode: 'new' });
    const rec = {}; out.variants[label] = rec;
    try {
      await b.startWorker('w1');
      await b.inWorker(bodyOpen, { name: NAME, init: { parse: 'worker' }, extra }, 'w1');
      rec.region400 = await b.inWorker(bodyRegion, { scale: 400 / 72, x: 8192, y: 6144, w: 2048, h: 2048 }, 'w1');
      rec.imageObj = await b.inWorker(bodyImageObjSize, {}, 'w1');
      if (label === 'default') {
        b.sampler.start(); rec.whole400 = await b.inWorker(bodyWholeProbe, { scale: 400 / 72 }, 'w1'); rec.whole400.mem = b.sampler.stop();
        b.sampler.start(); rec.whole300 = await b.inWorker(bodyWholeProbe, { scale: 300 / 72 }, 'w1'); rec.whole300.mem = b.sampler.stop();
      }
      rec.tiles400 = await measureTiles(b, tp, 400, nativeDpi);
      await b.inWorker(bodyClose, {}, 'w1');
    } catch (e) { rec.error = String(e && e.stack || e).slice(0, 500); }
    finally { rec.console = [...new Set(b.consoleLog.filter((l) => !/favicon|404/.test(l)).map((l) => l.slice(0, 200)))].slice(0, 8); await b.close(); }
    console.log(label, JSON.stringify(rec));
  }
  saveJson('q05-limits.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
