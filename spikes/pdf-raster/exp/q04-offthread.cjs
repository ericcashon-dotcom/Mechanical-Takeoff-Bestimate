// Q4: where should rendering run? Three set-ups, same work, main-thread responsiveness measured:
//   main     : pdf.js display layer on the page's main thread (parsing in pdf.js's own worker)
//   renderer : same, plus pdf.js 6.5's built-in renderer worker (GlobalWorkerOptions.rendererSrc)
//   w1       : the WHOLE pdf.js display layer inside our own dedicated worker, OffscreenCanvas
// Work per fixture: open, 256 thumb, 2048 overview, full 300 dpi tiling (block 4096, PNG).
// Also proves the outputs are the same picture: overview and one 2048 region (title block corner)
// are returned as grey bytes and compared with the 'main' result pixel by pixel.
// Run: node exp/q04-offthread.cjs [reps=3] [fixture ...]
'use strict';
const crypto = require('crypto');
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, stats } = require('../lib/browser.cjs');

const body = async (core, state, a) => {
  if (!core.lib()) state.initInfo = await core.init(a.init);
  const t0 = performance.now();
  const d = await core.openDoc({ url: '/fx/' + a.name });
  const page = await d.doc.getPage(1);
  const R = {}; R.openMs = performance.now() - t0;
  const grab = (c) => { const ctx = c.getContext('2d'); return core.b64(core.grayWindow(ctx, 0, 0, c.width, c.height)); };
  const fit = async (px) => { const s = px / Math.max(page.view[2] - page.view[0], page.view[3] - page.view[1]); const ls = core.levelSize(page, s); const c = await core.renderRegion(page, { scale: s, w: ls.width, h: ls.height }); return c; };
  let a0 = performance.now();
  let c = await fit(256); await core.encode(c, 'image/png'); R.thumbMs = performance.now() - a0; core.releaseCanvas(c);
  a0 = performance.now();
  c = await fit(2048); R.workerRendered = c.__workerRendered; const ovBlob = await core.encode(c, 'image/png'); R.overviewMs = performance.now() - a0;
  if (a.grab) { R.ov = [c.width, c.height, grab(c)]; }
  core.releaseCanvas(c);
  const scale = 300 / 72; const ls = core.levelSize(page, scale);
  if (a.grab) {
    const x = ls.width - 2048, y = ls.height - 2048;
    const rc = await core.renderRegion(page, { scale, x, y, w: 2048, h: 2048 });
    R.corner = [x, y, grab(rc)]; core.releaseCanvas(rc);
  }
  a0 = performance.now();
  const st = await core.tilePageBlocks(page, { scale, tile: 512, block: a.block || 4096, type: 'image/png' });
  R.tileMs = performance.now() - a0; R.tiles = st.tiles; R.bytes = st.bytes;
  R.totalMs = performance.now() - t0;
  await d.close();
  return R;
};

(async () => {
  const reps = Number(process.argv[2] || 3);
  const names = process.argv.slice(3).length ? process.argv.slice(3) : ['plan-arch-e-g4.pdf', 'plan-arch-e-400dpi-jpeg.pdf', 'vector-cad.pdf'];
  const out = { runs: {} };
  const ref = {};
  // idle baseline: what the monitor reports when the page does nothing for 3 s (noise floor of this machine)
  out.idle = [];
  for (let rep = 0; rep < reps; rep++) {
    const b = await openHarness({ mode: 'new' });
    try { await b.monitorStart(); await new Promise((r) => setTimeout(r, 3000)); out.idle.push(await b.monitorStop()); } finally { await b.close(); }
    console.log('idle', JSON.stringify(out.idle.at(-1)));
  }
  for (const name of names) {
    for (const mode of ['main', 'renderer', 'w1']) {
      const key = name + ' ' + mode; out.runs[key] = [];
      for (let rep = 0; rep < reps; rep++) {
        const b = await openHarness({ mode: 'new' });
        const rec = {};
        try {
          const where = mode === 'w1' ? 'w1' : 'main';
          if (where === 'w1') await b.startWorker('w1');
          const init = { parse: 'worker', renderer: mode === 'renderer' };
          await b.monitorStart();
          b.sampler.start();
          const r = await b.where(where, body, { name, init, grab: rep === 0 });
          rec.mem = b.sampler.stop();
          rec.monitor = await b.monitorStop();
          if (r.ov) {
            const ovBuf = Buffer.from(r.ov[2], 'base64'), coBuf = Buffer.from(r.corner[2], 'base64');
            rec.ovHash = crypto.createHash('sha1').update(ovBuf).digest('hex').slice(0, 12);
            rec.cornerHash = crypto.createHash('sha1').update(coBuf).digest('hex').slice(0, 12);
            rec.cornerDark = coBuf.reduce((s, v) => s + (v < 128 ? 1 : 0), 0);
            if (mode === 'main') ref[name] = { ov: ovBuf, co: coBuf };
            else if (ref[name]) {
              const cmp = (A, B) => { if (A.length !== B.length) return { sizeDiffers: [A.length, B.length] }; let d = 0, m = 0; for (let i = 0; i < A.length; i++) { const x = Math.abs(A[i] - B[i]); if (x) { d++; if (x > m) m = x; } } return { diffPixels: d, maxDiff: m }; };
              rec.vsMain = { overview: cmp(ovBuf, ref[name].ov), corner: cmp(coBuf, ref[name].co) };
            }
            delete r.ov; delete r.corner;
          }
          rec.r = r;
        } catch (e) { rec.error = String(e && e.stack || e).slice(0, 600); try { rec.monitor = await b.monitorStop(); } catch { /* ignore */ } }
        finally { rec.console = b.consoleLog.filter((l) => !/favicon|404/.test(l)).slice(0, 6); await b.close(); }
        out.runs[key].push(rec);
        const m = rec.monitor || {}; const R = (x) => Math.round(x || 0);
        console.log(`${key} rep${rep}` + (rec.error ? ' ERROR ' + rec.error : '') + (rec.r ? ` workerRendered=${rec.r.workerRendered} open ${R(rec.r.openMs)} thumb ${R(rec.r.thumbMs)} ov ${R(rec.r.overviewMs)} tile ${R(rec.r.tileMs)} total ${R(rec.r.totalMs)}` : '') +
          ` | longTasks ${m.longTasks} max ${m.longTaskMaxMs} sum ${m.longTaskTotalMs} rafGapMax ${m.rafGapMaxMs} p99 ${m.rafGapP99Ms} frames>50ms ${m.framesOver50ms} timerLagMax ${m.timerLagMaxMs}` +
          (rec.mem ? ` peakTotal ${rec.mem.peakTotalMB} MB` : '') + (rec.vsMain ? ' vsMain ' + JSON.stringify(rec.vsMain) : '') + (rec.cornerDark != null ? ` cornerDark ${rec.cornerDark} ovHash ${rec.ovHash}` : '') + (rec.console.length ? ' console ' + JSON.stringify(rec.console) : ''));
      }
      const ok = out.runs[key].filter((r) => r.r);
      out.runs[key + '#summary'] = {
        totalMs: stats(ok.map((r) => r.r.totalMs)), tileMs: stats(ok.map((r) => r.r.tileMs)), longTaskMaxMs: stats(ok.map((r) => r.monitor.longTaskMaxMs)), longTaskTotalMs: stats(ok.map((r) => r.monitor.longTaskTotalMs)),
        rafGapMaxMs: stats(ok.map((r) => r.monitor.rafGapMaxMs)), framesOver50ms: stats(ok.map((r) => r.monitor.framesOver50ms)), peakTotalMB: stats(ok.map((r) => r.mem.peakTotalMB)),
      };
      console.log('SUMMARY', key, JSON.stringify(out.runs[key + '#summary']));
    }
  }
  saveJson('q04-offthread' + (process.argv.slice(3).length ? '-partial' : '') + '.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
