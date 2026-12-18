// Q5b: can Chromium decode a 276 MP image file at all? (synthetic 1-bit PNG grids, tmp/gen/big-*.png)
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson } = require('../lib/browser.cjs');
const body = async (core, state, a) => {
  const blob = await (await fetch(a.url)).blob();
  const out = { url: a.url };
  const probe = (bm, x, y) => { const c = new OffscreenCanvas(1, 1); const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, x, y, 1, 1, 0, 0, 1, 1); return Array.from(g.getImageData(0, 0, 1, 1).data).join(','); };
  let t = performance.now();
  try { const bm = await createImageBitmap(blob); out.full = { ms: Math.round(performance.now() - t), w: bm.width, h: bm.height, pixelOnLine: probe(bm, 401, 5000), pixelOffLine: probe(bm, 200, 200) }; bm.close(); } catch (e) { out.full = { error: String(e.message || e).slice(0, 200), ms: Math.round(performance.now() - t) }; }
  t = performance.now();
  try { const bm = await createImageBitmap(blob, 8000, 8000, 2048, 2048); out.region = { ms: Math.round(performance.now() - t), w: bm.width, h: bm.height, pixelOnLine: probe(bm, 1, 100) }; bm.close(); } catch (e) { out.region = { error: String(e.message || e).slice(0, 200) }; }
  t = performance.now();
  try { const bm = await createImageBitmap(blob, { resizeWidth: 2048, resizeQuality: 'medium' }); out.resized = { ms: Math.round(performance.now() - t), w: bm.width, h: bm.height }; bm.close(); } catch (e) { out.resized = { error: String(e.message || e).slice(0, 200) }; }
  t = performance.now();
  try { const d = new ImageDecoder({ data: blob.stream(), type: 'image/png' }); const r = await d.decode(); out.imageDecoder = { ms: Math.round(performance.now() - t), w: r.image.displayWidth, h: r.image.displayHeight, format: r.image.format }; r.image.close(); d.close(); } catch (e) { out.imageDecoder = { error: String(e.message || e).slice(0, 200) }; }
  return out;
};
(async () => {
  const out = [];
  for (const f of ['big-256mp.png', 'big-276mp.png']) {
    const b = await openHarness({ mode: 'new' });
    try { await b.startWorker('w1'); b.sampler.start(); const r = await b.inWorker(body, { url: '/tmp/gen/' + f }, 'w1'); r.mem = b.sampler.stop(); out.push(r); console.log(JSON.stringify(r)); }
    finally { const c = b.consoleLog.filter((l) => !/favicon/.test(l)); if (c.length) console.log('console', JSON.stringify(c.slice(0, 4))); await b.close(); }
  }
  saveJson('q05b-image-decode-cap.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
