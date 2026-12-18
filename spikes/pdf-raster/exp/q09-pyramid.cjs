// Q9: upper pyramid levels. On a 4096 x 4096 level-0 window (300 dpi) of three fixtures, build levels 1..4
// (150, 75, 37.5, 18.75 dpi = 50, 25, 12.5, 6.25 % zoom) four ways and ask whether thin lines survive:
//   direct  : pdf.js renders the window again at the lower scale
//   halveHi : drawImage halving, imageSmoothingQuality 'high', cascaded from level 0
//   halveLo : drawImage halving, default smoothing ('low'), cascaded
//   halveMin: JS 2x2 MIN (darkest pixel wins) cascaded - a line-preserving reducer
// Metric per level: of the level pixels whose source block at level 0 contains ink (<128),
// the share that is still visibly dark (<200) and the share that is ink (<128), plus the mean grey there.
// Run: node exp/q09-pyramid.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, SPIKE } = require('../lib/browser.cjs');
const { bodyOpen, bodyClose } = require('../lib/bodies.cjs');

const body = async (core, state, a) => {
  const N = 4096, base = 300 / 72;
  const ls = core.levelSize(state.page, base);
  const x0 = Math.floor((ls.width - N) / 2 / 512) * 512, y0 = Math.floor((ls.height - N) / 2 / 512) * 512;
  const gray = (c) => core.grayWindow(c.getContext('2d'), 0, 0, c.width, c.height);
  let t = performance.now();
  const L0c = await core.renderRegion(state.page, { scale: base, x: x0, y: y0, w: N, h: N });
  const l0ms = performance.now() - t;
  const L0 = gray(L0c);
  // ink map per level-k pixel: does its 2^k block at level 0 contain ink?
  const inkMap = (k) => { const s = 1 << k, n = N >> k, m = new Uint8Array(n * n); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (L0[y * N + x] < 128) m[(y >> k) * n + (x >> k)] = 1; return m; };
  const metric = (g, k) => { const m = inkMap(k); let n = 0, vis = 0, ink = 0, sum = 0; for (let i = 0; i < m.length; i++) if (m[i]) { n++; const v = g[i]; sum += v; if (v < 200) vis++; if (v < 128) ink++; } return { inkBlocks: n, visibleShare: +(vis / n).toFixed(3), inkShare: +(ink / n).toFixed(3), meanGrey: +(sum / n).toFixed(1) }; };
  const res = { window: [x0, y0, N], l0ms: Math.round(l0ms), methods: {} };
  const crops = {};
  const cropOf = async (c, label, k) => { const n = N >> k; const sz = 128; const cx = Math.max(0, (n >> 1) - sz / 2), cy = cx; const big = new OffscreenCanvas(sz * 3, sz * 3); const bx = big.getContext('2d'); bx.imageSmoothingEnabled = false; bx.drawImage(c, cx, cy, sz, sz, 0, 0, sz * 3, sz * 3); crops[label + '_L' + k] = core.b64(new Uint8Array(await (await big.convertToBlob({ type: 'image/png' })).arrayBuffer())); };
  // direct
  { const m = {}; let ms = 0; for (let k = 1; k <= 4; k++) { const s = base / (1 << k); t = performance.now(); const c = await core.renderRegion(state.page, { scale: s, x: x0 >> k, y: y0 >> k, w: N >> k, h: N >> k }); ms += performance.now() - t; m['L' + k] = metric(gray(c), k); if (k === 3) await cropOf(c, 'direct', k); core.releaseCanvas(c); } m.ms = Math.round(ms); res.methods.direct = m; }
  // drawImage halving
  for (const [label, q] of [['halveHi', 'high'], ['halveLo', 'low']]) {
    const m = {}; let ms = 0; let prev = L0c;
    for (let k = 1; k <= 4; k++) { t = performance.now(); const n = N >> k; const c = new OffscreenCanvas(n, n); const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = q; x.drawImage(prev, 0, 0, n, n); x.getImageData(0, 0, 1, 1); ms += performance.now() - t; m['L' + k] = metric(gray(c), k); if (k === 3) await cropOf(c, label, k); if (prev !== L0c) core.releaseCanvas(prev); prev = c; }
    core.releaseCanvas(prev); m.ms = Math.round(ms); res.methods[label] = m;
  }
  // min filter in JS on grey bytes
  { const m = {}; let ms = 0; let prev = L0, pn = N;
    for (let k = 1; k <= 4; k++) { t = performance.now(); const n = pn >> 1; const g = new Uint8Array(n * n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = 2 * y * pn + 2 * x; g[y * n + x] = Math.min(prev[i], prev[i + 1], prev[i + pn], prev[i + pn + 1]); } ms += performance.now() - t; m['L' + k] = metric(g, k);
      if (k === 3) { const c = new OffscreenCanvas(n, n); const id = new ImageData(n, n); for (let i = 0; i < g.length; i++) { id.data[4 * i] = id.data[4 * i + 1] = id.data[4 * i + 2] = g[i]; id.data[4 * i + 3] = 255; } c.getContext('2d').putImageData(id, 0, 0); await cropOf(c, 'halveMin', k); }
      prev = g; pn = n; }
    m.ms = Math.round(ms); res.methods.halveMin = m; }
  core.releaseCanvas(L0c);
  res.crops = crops;
  return res;
};

(async () => {
  const out = {};
  for (const name of ['vector-cad.pdf', 'plan-arch-d-g4.pdf', 'plan-arch-d-jpeg.pdf']) {
    out[name] = [];
    for (let rep = 0; rep < 3; rep++) {
      const b = await openHarness({ mode: 'new' });
      try {
        await b.startWorker('w1');
        await b.inWorker(bodyOpen, { name, init: { parse: 'worker' } }, 'w1');
        await b.inWorker(async (core, state) => { await core.renderRegion(state.page, { scale: 0.1, w: 10, h: 10 }); return 1; }, {}, 'w1'); // warm (decode)
        const r = await b.inWorker(body, {}, 'w1');
        if (rep === 0) for (const [k, v] of Object.entries(r.crops)) fs.writeFileSync(path.join(SPIKE, 'results', 'crops', `pyr_${name.replace('.pdf', '')}__${k}.png`), Buffer.from(v, 'base64'));
        delete r.crops;
        out[name].push(r);
        await b.inWorker(bodyClose, {}, 'w1');
      } finally { await b.close(); }
    }
    console.log(`\n## ${name} window ${out[name][0].window}  (ms for levels 1-4 of a 4096^2 window, 3 runs)`);
    for (const meth of Object.keys(out[name][0].methods)) {
      const r = out[name][0].methods[meth];
      console.log(`  ${meth.padEnd(9)} ms ${out[name].map((x) => x.methods[meth].ms).join('/')}  ` + [1, 2, 3, 4].map((k) => `L${k}: vis ${r['L' + k].visibleShare} ink ${r['L' + k].inkShare} grey ${r['L' + k].meanGrey}`).join(' | '));
    }
  }
  saveJson('q09-pyramid.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
