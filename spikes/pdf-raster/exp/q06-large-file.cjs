// Q6: opening ONE page of a ~300 MB non-linearized PDF (tmp/gen/big.pdf, 64 pages) five ways, in the raster worker:
//   range        : url, server supports Range, pdf.js defaults (streaming + auto-fetch)
//   rangeLazy    : url + disableStream + disableAutoFetch (only the bytes needed)
//   noRange      : url, server ignores Range (pdf.js must read the whole stream)
//   arrayBuffer  : whole file fetched to an ArrayBuffer first, passed as `data`
//   transport    : custom PDFDataRangeTransport whose requestDataRange does a Range fetch
//                  (stands in for an Electron IPC "read bytes a..b of this file" call)
// Measures time to page object, time to a rendered 1024 px overview, bytes the server sent, peak memory.
// Run: node exp/q06-large-file.cjs [reps=3] [pageNumber=63]
'use strict';
const fs = require('fs');
const path = require('path');
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, stats, SPIKE } = require('../lib/browser.cjs');
const BIG = '/tmp/gen/big.pdf';
const SIZE = fs.statSync(path.join(SPIKE, 'tmp', 'gen', 'big.pdf')).size;

const body = async (core, state, a) => {
  if (!core.lib()) await core.init({ parse: 'worker' });
  const pdfjs = core.lib();
  const t0 = performance.now();
  let src = { url: a.url }, extra = {};
  const R = { mode: a.mode };
  if (a.mode === 'rangeLazy') extra = { disableStream: true, disableAutoFetch: true };
  if (a.mode === 'arrayBuffer') {
    const buf = new Uint8Array(await (await fetch(a.url)).arrayBuffer());
    R.fetchedMs = performance.now() - t0;
    src = { data: buf };
  }
  if (a.mode === 'transport') {
    class T extends pdfjs.PDFDataRangeTransport {
      requestDataRange(begin, end) {
        R.transportCalls = (R.transportCalls || 0) + 1;
        fetch(a.url, { headers: { Range: `bytes=${begin}-${end - 1}` } }).then((r) => r.arrayBuffer()).then((b) => this.onDataRange(begin, new Uint8Array(b)));
      }
    }
    // pdf.js wants the first chunk up front (initialData); give it 64 KiB
    const head = new Uint8Array(await (await fetch(a.url, { headers: { Range: 'bytes=0-65535' } })).arrayBuffer());
    const t = new T(a.size, head);
    src = { range: t };
    extra = { disableAutoFetch: true, disableStream: true };
  }
  const d = await core.openDoc(src, extra);
  R.openMs = performance.now() - t0;
  const page = await d.doc.getPage(a.pageNumber);
  R.pageMs = performance.now() - t0;
  const s = 1024 / Math.max(page.view[2] - page.view[0], page.view[3] - page.view[1]);
  const ls = core.levelSize(page, s);
  const c = await core.renderRegion(page, { scale: s, w: ls.width, h: ls.height });
  const g = core.grayWindow(c.getContext('2d'), 0, 0, c.width, c.height); let dk = 0; for (const v of g) if (v < 128) dk++;
  R.darkShare = +(dk / g.length).toFixed(4);
  R.firstRenderMs = performance.now() - t0;
  core.releaseCanvas(c);
  R.numPages = d.doc.numPages;
  state.keep = d; // keep open so background fetching (if any) continues for the next measurement
  return R;
};
const bodyClose = async (core, state) => { if (state.keep) { await state.keep.close(); state.keep = null; } return true; };

(async () => {
  const reps = Number(process.argv[2] || 3);
  const pageNumber = Number(process.argv[3] || 63);
  const out = { file: BIG, size: SIZE, pageNumber, runs: {} };
  for (const mode of ['range', 'rangeLazy', 'noRange', 'arrayBuffer', 'transport']) {
    out.runs[mode] = [];
    for (let rep = 0; rep < reps; rep++) {
      const b = await openHarness({ mode: 'new', serverOpts: mode === 'noRange' ? { noRange: [/big\.pdf$/] } : {} });
      const rec = {};
      try {
        await b.startWorker('w1');
        b.server.clearLog();
        b.sampler.start();
        rec.r = await b.inWorker(body, { url: BIG, mode, pageNumber, size: SIZE }, 'w1');
        rec.memAtFirstRender = b.sampler.stop();
        rec.bytesAtFirstRender = b.server.log.filter((l) => l.path === BIG).reduce((s, l) => s + l.bytes, 0);
        rec.requestsAtFirstRender = b.server.log.filter((l) => l.path === BIG).length;
        b.sampler.start();
        await new Promise((r) => setTimeout(r, 3000)); // what happens in the background afterwards?
        rec.mem3sLater = b.sampler.stop();
        rec.bytes3sLater = b.server.log.filter((l) => l.path === BIG).reduce((s, l) => s + l.bytes, 0);
        await b.inWorker(bodyClose, {}, 'w1');
      } catch (e) { rec.error = String(e && e.stack || e).slice(0, 500); }
      finally { rec.console = [...new Set(b.consoleLog.filter((l) => !/favicon|404/.test(l)).map((l) => l.slice(0, 200)))].slice(0, 5); await b.close(); }
      out.runs[mode].push(rec);
      const MB = (x) => (x / 1048576).toFixed(1);
      console.log(`${mode} rep${rep}` + (rec.error ? ' ERROR ' + rec.error : ` open ${Math.round(rec.r.openMs)} page ${Math.round(rec.r.pageMs)} firstRender ${Math.round(rec.r.firstRenderMs)} ms dark ${rec.r.darkShare} | sent ${MB(rec.bytesAtFirstRender)} MB in ${rec.requestsAtFirstRender} req (3 s later ${MB(rec.bytes3sLater)} MB) | peakTotal ${rec.memAtFirstRender.peakTotalMB} MB renderer ${rec.memAtFirstRender.peakLargestRendererMB} MB, 3 s later peak ${rec.mem3sLater.peakTotalMB} MB` + (rec.r.transportCalls ? ` transportCalls ${rec.r.transportCalls}` : '')) + (rec.console.length ? ' console ' + JSON.stringify(rec.console) : ''));
    }
    const ok = out.runs[mode].filter((r) => r.r);
    out.runs[mode + '#summary'] = { firstRenderMs: stats(ok.map((r) => r.r.firstRenderMs)), pageMs: stats(ok.map((r) => r.r.pageMs)), peakTotalMB: stats(ok.map((r) => r.memAtFirstRender.peakTotalMB)), peakRendererMB: stats(ok.map((r) => r.memAtFirstRender.peakLargestRendererMB)), MBsent: stats(ok.map((r) => r.bytesAtFirstRender / 1048576)), MBsent3s: stats(ok.map((r) => r.bytes3sLater / 1048576)) };
    console.log('SUMMARY', mode, JSON.stringify(out.runs[mode + '#summary']));
  }
  saveJson(`q06-large-file-p${pageNumber}.json`, out);
})().catch((e) => { console.error(e); process.exit(1); });
