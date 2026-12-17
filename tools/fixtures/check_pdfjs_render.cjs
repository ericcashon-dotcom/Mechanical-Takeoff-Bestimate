// Helper for check_pdfjs.py. Not used by generate.py or verify.py.
//
// Draws fixture PDF pages with pdf.js inside headless Chromium (Playwright) and returns, for
// every truth point, a small square of grey pixels cut from the canvas around the place where
// the truth file says the point is. check_pdfjs.py then measures where each mark really landed.
//
// Usage: node check_pdfjs_render.cjs PDFJS_DIST_DIR FIXTURE_DIR jobs.json out.json
//
// PDFJS_DIST_DIR is an installed pdfjs-dist package (the folder holding build/, wasm/, cmaps/).
// Nothing is fetched from the network: an HTTP server on 127.0.0.1, living only as long as
// this process, serves that folder and the fixture folder to the page.
//
// Written against pdfjs-dist 6.5.438 (its types/src/display/api.d.ts): getDocument() returns a
// loading task with .promise and .destroy(); PDFDocumentProxy itself has no destroy().
// page.render({ canvas, viewport }) is the documented form; `canvasContext` is the old one.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const http = require('http');

const [PDFJS, FIX, JOBS, OUT] = process.argv.slice(2).map((p, i) => (i < 2 ? path.resolve(p) : p));
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };

const HTML = `<!doctype html><meta charset="utf-8"><title>fixture check</title>
<script type="module">
import * as pdfjsLib from '/pdfjs/build/pdf.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';
window.fxVersion = pdfjsLib.version + ' (build ' + pdfjsLib.build + ')';
function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
window.fxRender = async (job) => {
  const out = { name: job.name, pages: [] };
  let task, doc;
  try {
    task = pdfjsLib.getDocument({ url: '/fx/' + encodeURIComponent(job.name), password: job.password || undefined,
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/', useWasm: job.useWasm !== false });
    doc = await task.promise;
  } catch (e) {
    out.error = e.name + ': ' + e.message;
    try { await task.destroy(); } catch (e2) { /* nothing to release */ }
    return out;
  }
  out.numPages = doc.numPages;
  for (const pj of job.pages) {
    const rec = { index: pj.index };
    try {
      const page = await doc.getPage(pj.index + 1);
      const vp = page.getViewport({ scale: pj.scale });
      rec.rotate = page.rotate; rec.vpWidth = vp.width; rec.vpHeight = vp.height;
      const W = Math.round(vp.width), H = Math.round(vp.height);
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      rec.width = canvas.width; rec.height = canvas.height;
      await page.render({ canvas, viewport: vp }).promise;
      const ctx = canvas.getContext('2d');
      const n = 2 * pj.half + 1;
      rec.n = n;
      rec.windows = pj.points.map(([x, y]) => {
        const x0 = Math.floor(x) - pj.half, y0 = Math.floor(y) - pj.half;
        const d = ctx.getImageData(x0, y0, n, n).data;
        const g = new Uint8Array(n * n);
        for (let i = 0; i < n * n; i++) g[i] = Math.round(0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]);
        return [x0, y0, b64(g)];
      });
      // Coarse whole-page figures on a lattice of rows: share of pixels that are not white, and
      // the smallest alpha seen. A canvas the browser could not really allocate reads back as
      // transparent black (alpha 0) WITHOUT any error, so alpha is the tell-tale.
      let dark = 0, tot = 0, minAlpha = 255;
      for (let y = 48; y < H; y += 97) {
        const row = ctx.getImageData(0, y, W, 1).data;
        for (let x = 0; x < W; x += 3) { tot++; if (row[4 * x] < 200) dark++; if (row[4 * x + 3] < minAlpha) minAlpha = row[4 * x + 3]; }
      }
      rec.darkShare = tot ? dark / tot : null;
      rec.minAlpha = minAlpha;
      page.cleanup();
      canvas.width = 0; canvas.height = 0;
    } catch (e) { rec.error = e.name + ': ' + e.message; }
    out.pages.push(rec);
  }
  await task.destroy();
  return out;
};
window.fxReady = true;
</script>`;

(async () => {
  const jobs = JSON.parse(fs.readFileSync(JOBS, 'utf8'));
  const asked = new Set();   // every pdf.js file the page asked for: these are what an offline app must bundle
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/pdfjs/')) asked.add(p.slice(7));
    if (p === '/index.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(HTML); return; }
    let file = null;
    if (p.startsWith('/pdfjs/')) file = path.join(PDFJS, p.slice(7));
    else if (p.startsWith('/fx/')) file = path.join(FIX, p.slice(4));
    const inside = file && (file.startsWith(PDFJS + path.sep) || file.startsWith(FIX + path.sep));
    if (!inside || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  // --no-sandbox: needed when running as root in a container; harmless for a page that only
  // talks to the local server above.
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const result = { chromium: browser.version(), jobs: [], console: [] };
  try {
    const page = await browser.newPage();
    page.on('console', (m) => { if (result.console.length < 200) result.console.push(m.type() + ': ' + m.text().slice(0, 300)); });
    page.on('pageerror', (e) => result.console.push('pageerror: ' + String(e).slice(0, 300)));
    await page.goto(base + '/index.html');
    await page.waitForFunction('window.fxReady === true', null, { timeout: 30000 });
    result.pdfjs = await page.evaluate('window.fxVersion');
    for (const job of jobs) {
      let r;
      try { r = await page.evaluate((j) => window.fxRender(j), job); } catch (e) { r = { name: job.name, pages: [], error: 'evaluate failed: ' + String(e).slice(0, 300) }; }
      result.jobs.push(r);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  result.pdfjsFiles = [...asked].sort();
  fs.writeFileSync(OUT, JSON.stringify(result));
})().catch((e) => { console.error(e); process.exit(1); });
