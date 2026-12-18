// Q10: images (PNG, JPEG, TIFF) through the same tile pipeline, inside the raster worker.
// DPI from header bytes (web/image-dpi.mjs), decode (createImageBitmap for PNG/JPEG; utif2 for TIFF),
// tile 512 px to WebP lossless, mark positions measured against truth in the decoded pixels.
// Run: node exp/q10-images.cjs
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, loadTruth, stats } = require('../lib/browser.cjs');
const marks = require('../lib/marks.cjs');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

const body = async (core, state, a) => {
  const { readDpi } = await import('/web/image-dpi.mjs');
  if (!self.UTIF) { const src = await (await fetch('/nm/utif2/UTIF.js')).text(); (0, eval)(src); }
  const R = { url: a.url };
  let t = performance.now();
  const buf = await (await fetch(a.url)).arrayBuffer();
  R.readMs = performance.now() - t; R.bytes = buf.byteLength;
  R.dpi = readDpi(buf);
  const pages = [];
  t = performance.now();
  if (/\.tiff?$/.test(a.url)) {
    const ifds = UTIF.decode(buf);
    R.tiffPages = ifds.length; R.metaMs = performance.now() - t;
    for (let i = 0; i < ifds.length; i++) {
      const ifd = ifds[i];
      const t1 = performance.now();
      UTIF.decodeImage(buf, ifd);
      const t2 = performance.now();
      const rgba = UTIF.toRGBA8(ifd);
      const t3 = performance.now();
      const id = new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), ifd.width, ifd.height);
      const bm = await createImageBitmap(id);
      pages.push({ bm, w: ifd.width, h: ifd.height, decodeMs: t2 - t1, toRGBAms: t3 - t2, bitmapMs: performance.now() - t3, compression: ifd.t259 && ifd.t259[0], photometric: ifd.t262 && ifd.t262[0], dpi: [ifd.t282 && ifd.t282[0], ifd.t296 && ifd.t296[0]] });
      ifd.data = null;
    }
  } else {
    const bm = await createImageBitmap(new Blob([buf]));
    pages.push({ bm, w: bm.width, h: bm.height, decodeMs: performance.now() - t });
  }
  R.pages = [];
  for (let pi = 0; pi < pages.length; pi++) {
    const p = pages[pi];
    const pr = { w: p.w, h: p.h, decodeMs: Math.round(p.decodeMs), toRGBAms: p.toRGBAms && Math.round(p.toRGBAms), bitmapMs: p.bitmapMs && Math.round(p.bitmapMs), compression: p.compression, photometric: p.photometric, tagDpi: p.dpi };
    // marks: grey windows straight from the decoded bitmap
    const pts = (a.points[pi] || []);
    if (pts.length) {
      const n = 2 * a.half[pi] + 1; const c = new OffscreenCanvas(n, n); const x = c.getContext('2d', { willReadFrequently: true });
      pr.wins = pts.map(([px, py]) => { const x0 = Math.floor(px) - a.half[pi], y0 = Math.floor(py) - a.half[pi]; x.fillStyle = '#fff'; x.fillRect(0, 0, n, n); x.drawImage(p.bm, -x0, -y0); return [x0, y0, core.b64(core.grayWindow(x, 0, 0, n, n))]; });
    }
    // tiles: 512 px, WebP lossless
    const t4 = performance.now();
    const tc = new OffscreenCanvas(512, 512); let tx = tc.getContext('2d', { alpha: false, willReadFrequently: true });
    let bytes = 0, tiles = 0;
    for (let y = 0; y < p.h; y += 512) for (let xx = 0; xx < p.w; xx += 512) {
      const w = Math.min(512, p.w - xx), h = Math.min(512, p.h - y);
      if (tc.width !== w || tc.height !== h) { tc.width = w; tc.height = h; tx = tc.getContext('2d', { alpha: false, willReadFrequently: true }); }
      tx.fillStyle = '#fff'; tx.fillRect(0, 0, w, h); tx.drawImage(p.bm, xx, y, w, h, 0, 0, w, h);
      const blob = await tc.convertToBlob({ type: 'image/webp', quality: 1 }); bytes += blob.size; tiles++;
    }
    pr.tileMs = Math.round(performance.now() - t4); pr.tiles = tiles; pr.tileBytes = bytes;
    p.bm.close();
    R.pages.push(pr);
  }
  R.totalMs = Math.round(performance.now() - t);
  return R;
};

(async () => {
  const files = ['plan.png', 'plan-no-dpi.png', 'plan.jpg', 'quick-letter.jpg', 'plan-g4.tif', 'set-3-pages.tif', 'quick-letter-g4.tif', '/tmp/gen/exif-only.jpg', '/tmp/gen/jfif-dpcm.jpg'];
  const out = {};
  for (const f of files) {
    const url = f.startsWith('/') ? f : '/fx/' + f;
    const truth = f.startsWith('/') ? null : loadTruth(f);
    const runs = [];
    for (let rep = 0; rep < 3; rep++) {
      const b = await openHarness({ mode: 'new' });
      try {
        await b.startWorker('w1');
        const points = [], half = [], clear = [];
        if (truth) for (const tp of truth.pages) { const W = tp.image.widthPx, H = tp.image.heightPx; points.push(tp.points.map((p) => [p.xPx ?? p.xFrac * W, p.yPx ?? p.yFrac * H])); clear.push(tp.markClearRadiusPx); half.push(marks.halfFor(tp.markClearRadiusPx)); }
        b.sampler.start();
        const r = await b.inWorker(body, { url, points, half }, 'w1');
        r.mem = b.sampler.stop();
        if (truth) r.pages.forEach((pr, i) => { if (pr.wins) { const tp = truth.pages[i]; const m = marks.measure(tp.points.map((p, j) => ({ name: p.name, x: points[i][j][0], y: points[i][j][1], x0: pr.wins[j][0], y0: pr.wins[j][1], win: unb64(pr.wins[j][2]) })), clear[i]); pr.marks = { found: m.found, n: m.n, max: m.max, rms: m.rms }; delete pr.wins; pr.truthDpi = tp.image.dpi; pr.truthDpiMetadata = tp.image.dpiMetadata; } });
        runs.push(r);
      } catch (e) { runs.push({ error: String(e).slice(0, 400) }); }
      finally { const c = b.consoleLog.filter((l) => !/favicon|404/.test(l)); if (c.length && rep === 0) console.log('  console', JSON.stringify(c.slice(0, 4))); await b.close(); }
    }
    out[f] = runs;
    const r = runs[0];
    if (r.error) { console.log(f, 'ERROR', r.error); continue; }
    console.log(`${f}: ${r.bytes} B, header dpi ${JSON.stringify(r.dpi)}, total ms ${runs.map((x) => x.totalMs).join('/')}, peakRenderer ${runs.map((x) => x.mem.peakLargestRendererMB).join('/')} MB`);
    r.pages.forEach((p, i) => console.log(`   page ${i + 1}: ${p.w}x${p.h} decode ${runs.map((x) => x.pages[i].decodeMs).join('/')} ms` + (p.toRGBAms != null ? ` toRGBA8 ${runs.map((x) => x.pages[i].toRGBAms).join('/')} ms bitmap ${p.bitmapMs} ms comp ${p.compression} photometric ${p.photometric}` : '') + ` | ${p.tiles} webp-lossless tiles ${runs.map((x) => x.pages[i].tileMs).join('/')} ms ${p.tileBytes} B` + (p.marks ? ` | marks ${p.marks.found}/${p.marks.n} max ${p.marks.max} px (truth dpi ${p.truthDpi}, metadata ${p.truthDpiMetadata})` : '')));
  }
  saveJson('q10-images.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
