// Q8: tile encoding. For 512 px tiles of a 1-bit line scan (G4) and a greyscale scan (JPEG), at 300 dpi:
// encode time, bytes, decode time, and damage (decoded vs. the exact rendered pixels), per format.
// Saves 4x-magnified 96 px crops to results/crops/. Also compares toBlob / convertToBlob on main vs worker.
// Run: node exp/q08-encoding.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, SPIKE } = require('../lib/browser.cjs');
const { bodyOpen, bodyClose } = require('../lib/bodies.cjs');

const FORMATS = [['png', 'image/png', undefined], ['webp-lossless(q=1)', 'image/webp', 1.0], ['webp-q0.9', 'image/webp', 0.9], ['webp-q0.8', 'image/webp', 0.8], ['jpeg-q0.9', 'image/jpeg', 0.9], ['jpeg-q0.8', 'image/jpeg', 0.8]];

const bodyEnc = async (core, state, a) => {
  const scale = 300 / 72; const ls = core.levelSize(state.page, scale);
  // choose tiles with ink, deterministic: walk the grid, keep tiles with 1.5..12 % dark pixels
  const all = core.tileGrid(ls.width, ls.height, 512).filter((g) => g.w === 512 && g.h === 512);
  const midRow = Math.floor(ls.height / 512 / 2) - 2;
  const grid = all.filter((g) => g.ty >= midRow).concat(all.filter((g) => g.ty < midRow)); // interior rows first
  const chosen = []; const src = [];
  for (const g of grid) {
    if (chosen.length >= a.count) break;
    const c = await core.renderRegion(state.page, { scale, x: g.x, y: g.y, w: 512, h: 512 });
    const id = c.getContext('2d').getImageData(0, 0, 512, 512);
    let dk = 0; for (let i = 0; i < id.data.length; i += 4) if (id.data[i] < 128) dk++;
    const share = dk / (512 * 512);
    if (share > 0.03 && share < 0.2) { chosen.push({ ...g, darkShare: share }); src.push({ canvas: c, id }); } else core.releaseCanvas(c);
  }
  const results = {};
  const crops = {};
  for (const [label, type, q] of a.formats) {
    const encMs = [], decMs = [], bytes = []; let maxDiff = 0, px32 = 0, inkLoss = 0, inkN = 0, total = 0, actualType = null;
    for (let k = 0; k < src.length; k++) {
      const { canvas, id } = src[k];
      const t0 = performance.now();
      const blob = await canvas.convertToBlob(q === undefined ? { type } : { type, quality: q });
      encMs.push(performance.now() - t0); bytes.push(blob.size); actualType = blob.type;
      const t1 = performance.now();
      const bm = await createImageBitmap(blob);
      decMs.push(performance.now() - t1);
      const oc = new OffscreenCanvas(512, 512); const ox = oc.getContext('2d', { willReadFrequently: true }); ox.drawImage(bm, 0, 0); bm.close();
      const d = ox.getImageData(0, 0, 512, 512).data, o = id.data;
      for (let i = 0; i < d.length; i += 4) {
        const m = Math.max(Math.abs(d[i] - o[i]), Math.abs(d[i + 1] - o[i + 1]), Math.abs(d[i + 2] - o[i + 2]));
        if (m > maxDiff) maxDiff = m; if (m > 32) px32++; total++;
        if (o[i] < 64) { inkLoss += d[i] - o[i]; inkN++; }
      }
      if (k === a.cropTile) {
        // 96 x 96 crop at the darkest-ish spot, magnified 4x nearest-neighbour
        let best = -1, cx = 0, cy = 0;
        for (let y = 0; y + 96 <= 512; y += 32) for (let x = 0; x + 96 <= 512; x += 32) { let dk = 0; for (let j = 0; j < 96; j += 2) for (let i = 0; i < 96; i += 2) if (o[((y + j) * 512 + x + i) * 4] < 128) dk++; if (dk > best) { best = dk; cx = x; cy = y; } }
        const big = new OffscreenCanvas(96 * 4, 96 * 4); const bx = big.getContext('2d'); bx.imageSmoothingEnabled = false; bx.drawImage(oc, cx, cy, 96, 96, 0, 0, 96 * 4, 96 * 4);
        crops[label] = core.b64(new Uint8Array(await (await big.convertToBlob({ type: 'image/png' })).arrayBuffer()));
        if (label === 'png') { const big2 = new OffscreenCanvas(96 * 4, 96 * 4); const b2 = big2.getContext('2d'); b2.imageSmoothingEnabled = false; b2.drawImage(canvas, cx, cy, 96, 96, 0, 0, 96 * 4, 96 * 4); crops['original'] = core.b64(new Uint8Array(await (await big2.convertToBlob({ type: 'image/png' })).arrayBuffer())); }
      }
    }
    const med = (arr) => { const s = arr.slice().sort((x, y) => x - y); return +s[s.length >> 1].toFixed(2); };
    results[label] = { actualType, tiles: src.length, encodeMedianMs: med(encMs), encodeMinMs: +Math.min(...encMs).toFixed(2), decodeMedianMs: med(decMs), bytesMedian: med(bytes), bytesTotal: bytes.reduce((s, v) => s + v, 0), maxDiff, pixelsOff32: px32, pixelsOff32Share: +(px32 / total).toFixed(5), meanInkLightening: inkN ? +(inkLoss / inkN).toFixed(2) : null };
  }
  for (const s of src) core.releaseCanvas(s.canvas);
  return { chosen: chosen.map((c) => [c.tx, c.ty, +c.darkShare.toFixed(3)]), results, crops };
};

// main thread: HTMLCanvasElement.toBlob vs OffscreenCanvas.convertToBlob, same pixels (PNG and WebP q0.9)
const bodyMainBlob = async (core, state, a) => {
  const scale = 300 / 72;
  const c = await core.renderRegion(state.page, { scale, x: a.x, y: a.y, w: 512, h: 512 });
  const el = document.createElement('canvas'); el.width = 512; el.height = 512; el.getContext('2d').drawImage(c, 0, 0);
  const oc = new OffscreenCanvas(512, 512); oc.getContext('2d').drawImage(c, 0, 0);
  const out = {};
  for (const [label, type, q] of [['png', 'image/png'], ['webp0.9', 'image/webp', 0.9]]) {
    const t1 = [], t2 = []; let s1 = 0, s2 = 0;
    for (let i = 0; i < a.n; i++) {
      let t = performance.now(); const b1 = await new Promise((res) => el.toBlob(res, type, q)); t1.push(performance.now() - t); s1 = b1.size;
      t = performance.now(); const b2 = await oc.convertToBlob({ type, quality: q }); t2.push(performance.now() - t); s2 = b2.size;
    }
    const med = (arr) => +arr.slice().sort((x, y) => x - y)[arr.length >> 1].toFixed(2);
    out[label] = { toBlobMedianMs: med(t1), convertToBlobMedianMs: med(t2), toBlobBytes: s1, convertBytes: s2 };
  }
  return out;
};

(async () => {
  const out = {};
  fs.mkdirSync(path.join(SPIKE, 'results', 'crops'), { recursive: true });
  for (const [name, crop] of [['plan-arch-d-g4.pdf', [200, 200]], ['plan-arch-d-jpeg.pdf', [200, 200]], ['vector-cad.pdf', [200, 200]]]) {
    const runs = [];
    for (let rep = 0; rep < 3; rep++) {
      const b = await openHarness({ mode: 'new' });
      try {
        await b.startWorker('w1');
        await b.inWorker(bodyOpen, { name, init: { parse: 'worker' } }, 'w1');
        const r = await b.inWorker(bodyEnc, { formats: FORMATS, count: 24, cropTile: 3, crop }, 'w1');
        if (rep === 0) for (const [label, b64] of Object.entries(r.crops)) fs.writeFileSync(path.join(SPIKE, 'results', 'crops', `${name.replace('.pdf', '')}__${label.replace(/[^a-z0-9.]+/gi, '_')}.png`), Buffer.from(b64, 'base64'));
        delete r.crops;
        await b.inWorker(bodyClose, {}, 'w1');
        // main-thread toBlob vs convertToBlob
        await b.main(bodyOpen, { name, init: { parse: 'worker' } });
        r.mainBlob = await b.main(bodyMainBlob, { x: r.chosen[0][0] * 512, y: r.chosen[0][1] * 512, n: 10 });
        await b.main(bodyClose, {});
        runs.push(r);
      } finally { await b.close(); }
    }
    out[name] = runs;
    console.log(`\n## ${name}  tiles ${JSON.stringify(runs[0].chosen.slice(0, 6))}...`);
    for (const label of Object.keys(runs[0].results)) {
      const rs = runs.map((r) => r.results[label]);
      const enc = rs.map((x) => x.encodeMedianMs).sort((p, q) => p - q);
      const x = rs[0];
      console.log(`  ${label.padEnd(20)} type ${x.actualType.padEnd(10)} enc median-of-runs ${enc[1]} ms (min run ${enc[0]}) dec ${x.decodeMedianMs} ms bytes median ${x.bytesMedian} maxDiff ${x.maxDiff} px>32 ${x.pixelsOff32Share} inkLightening ${x.meanInkLightening}`);
    }
    console.log('  main thread:', JSON.stringify(runs.map((r) => r.mainBlob)));
  }
  saveJson('q08-encoding.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
