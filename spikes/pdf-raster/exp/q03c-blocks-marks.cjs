// Q3c: the RECOMMENDED pipeline (render 4096 px blocks with pdf.js, slice into 512 px tiles, encode WebP
// lossless) measured against truth: decode the stored tiles, reassemble windows round every truth point,
// find the marks. Fixtures at 300 dpi including /Rotate, sideways, and the 276 MP page.
// Run: node exp/q03c-blocks-marks.cjs
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, loadTruth } = require('../lib/browser.cjs');
const marks = require('../lib/marks.cjs');
const { bodyOpen, bodyWindowsFromTiles, bodyClose } = require('../lib/bodies.cjs');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const bodyTileBlocks = async (core, state, a) => {
  const st = await core.tilePageBlocks(state.page, { scale: a.scale, tile: 512, block: a.block, type: a.type, quality: a.quality, keep: true });
  state.tiles = new Map(st.blobs.map(([tx, ty, blob]) => [tx + ',' + ty, blob]));
  state.tileMeta = { W: st.W, H: st.H, tile: 512 };
  delete st.blobs; return st;
};
(async () => {
  const names = ['plan-arch-d-g4.pdf', 'plan-arch-d-jpeg.pdf', 'plan-jbig2.pdf', 'plan-jpx.pdf', 'plan-flate-rgb.pdf', 'vector-cad.pdf', 'plan-sideways.pdf', 'plan-rotate-flag.pdf', 'plan-half-size.pdf', 'plan-arch-e-g4.pdf', 'plan-arch-e-400dpi-jpeg.pdf', 'quick-letter-skew.pdf'];
  const out = {};
  for (const name of names) {
    const b = await openHarness({ mode: 'new' });
    try {
      await b.startWorker('w1');
      const tp = loadTruth(name).pages[0];
      const nativeDpi = tp.image ? tp.image.dpi : (tp.verifyDpi || 300);
      await b.inWorker(bodyOpen, { name, init: { parse: 'worker' } }, 'w1');
      const scale = 300 / 72;
      const clearR = tp.markClearRadiusPx * 300 / nativeDpi, half = marks.halfFor(clearR);
      const W = Math.round(tp.displayedSizePt[0] * scale), H = Math.round(tp.displayedSizePt[1] * scale);
      const pts = tp.points.map((p) => ({ name: p.name, x: p.xFrac * W, y: p.yFrac * H }));
      const st = await b.inWorker(bodyTileBlocks, { scale, block: 4096, type: 'image/webp', quality: 1 }, 'w1');
      const wf = await b.inWorker(bodyWindowsFromTiles, { half, points: pts.map((p) => [p.x, p.y]) }, 'w1');
      const m = marks.measure(pts.map((p, i) => ({ name: p.name, x: p.x, y: p.y, x0: wf.wins[i][0], y0: wf.wins[i][1], win: unb64(wf.wins[i][2]) })), clearR);
      out[name] = { level: [st.W, st.H], expected: [W, H], tiles: st.tiles, totalMs: Math.round(st.totalMs), bytes: st.bytes, straddling: wf.straddle, found: m.found, n: m.n, max: m.max, rms: m.rms, bias: [m.meanDx, m.meanDy], over1: m.over1 };
      await b.inWorker(bodyClose, {}, 'w1');
    } catch (e) { out[name] = { error: String(e).slice(0, 300) }; }
    finally { await b.close(); }
    console.log(name, JSON.stringify(out[name]));
  }
  saveJson('q03c-blocks-marks.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
