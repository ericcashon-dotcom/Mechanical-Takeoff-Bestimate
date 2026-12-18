// Q2: per-encoding timings and memory. Each repetition uses a FRESH browser so "first" really is first.
// Rendering happens inside a dedicated worker (w1) that hosts all of pdf.js, onto OffscreenCanvas.
// Run: node exp/q02-timings.cjs [reps=3] [fixture ...]
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, stats } = require('../lib/browser.cjs');
const { bodyStep } = require('../lib/steps.cjs');

const ALL = ['plan-arch-d-g4.pdf', 'plan-arch-d-jpeg.pdf', 'plan-jbig2.pdf', 'plan-jpx.pdf', 'plan-flate-rgb.pdf', 'vector-cad.pdf', 'plan-arch-e-g4.pdf', 'plan-arch-e-400dpi-jpeg.pdf'];
(async () => {
  const reps = Number(process.argv[2] || 3);
  const names = process.argv.slice(3).length ? process.argv.slice(3) : ALL;
  const where = process.env.WHERE || 'w1';
  const block = Number(process.env.BLOCK || 4096);
  const out = { where, block, reps, runs: {} };
  for (const name of names) {
    out.runs[name] = [];
    for (let rep = 0; rep < reps; rep++) {
      const b = await openHarness({ mode: 'new' });
      out.chromium = b.version;
      const rec = { steps: {} };
      try {
        if (where !== 'main') await b.startWorker(where);
        const step = async (key, s) => {
          b.sampler.start();
          const r = await b.where(where, bodyStep, s);
          r.mem = b.sampler.stop();
          if (where === 'main') r.heapMB = await b.heapMB();
          rec.steps[key] = r;
          return r;
        };
        const scale = 300 / 72;
        await step('init', { op: 'init', init: { parse: 'worker' } });
        await step('open', { op: 'open', name });
        await step('thumb256', { op: 'fit', px: 256, type: 'image/png' });
        await step('overview2048', { op: 'fit', px: 2048, type: 'image/png' });
        await step('region2048first', { op: 'region', scale, w: 2048, h: 2048 });
        await step('region2048repeat', { op: 'region', scale, w: 2048, h: 2048 });
        await step('tile300', { op: 'tile', scale, tile: 512, block, type: 'image/png' });
        await step('close', { op: 'close' });
        await step('gc', { op: 'gc' });
        // cold region: fresh document (new pdf.js parse worker), straight to a 2048 region, no thumbnail first
        await step('reopen', { op: 'open', name });
        await step('region2048cold', { op: 'region', scale, w: 2048, h: 2048 });
        await step('close2', { op: 'close' });
        await step('gc2', { op: 'gc' });
        await new Promise((r) => setTimeout(r, 500));
        rec.afterCloseMB = Math.round(b.sampler.snapshot().total / 1048576);
      } catch (e) { rec.error = String(e && e.stack || e).slice(0, 600); }
      finally { rec.console = b.consoleLog.filter((l) => !/favicon|404/.test(l)).slice(0, 5); await b.close(); }
      out.runs[name].push(rec);
      const S = rec.steps; const R = (x) => (x == null ? '-' : Math.round(x));
      console.log(`${name} rep${rep}` + (rec.error ? ' ERROR ' + rec.error : '') +
        ` open ${R(S.open && S.open.openMs)} thumb ${R(S.thumb256 && S.thumb256.renderMs)} ov ${R(S.overview2048 && S.overview2048.renderMs)} reg1 ${R(S.region2048first && S.region2048first.renderMs)} reg2 ${R(S.region2048repeat && S.region2048repeat.renderMs)} regCold ${R(S.region2048cold && S.region2048cold.renderMs)}` +
        (S.tile300 ? ` tile ${S.tile300.tiles} in ${R(S.tile300.totalMs)} ms ${S.tile300.W}x${S.tile300.H} ${S.tile300.bytes} B` : '') +
        ` peakTotal ${Math.max(...Object.values(S).map((s) => s.mem ? s.mem.peakTotalMB : 0))} MB peakRenderer ${Math.max(...Object.values(S).map((s) => s.mem ? s.mem.peakLargestRendererMB : 0))} MB`);
    }
    // summary
    const runs = out.runs[name].filter((r) => !r.error);
    const g = (k, f) => stats(runs.map((r) => r.steps[k] && f(r.steps[k])));
    out.runs[name + '#summary'] = {
      openMs: g('open', (s) => s.openMs), thumbMs: g('thumb256', (s) => s.renderMs), overviewMs: g('overview2048', (s) => s.renderMs),
      region1Ms: g('region2048first', (s) => s.renderMs), region2Ms: g('region2048repeat', (s) => s.renderMs), regionColdMs: g('region2048cold', (s) => s.renderMs), tileMs: g('tile300', (s) => s.totalMs),
      peakTotalMB: stats(runs.map((r) => Math.max(...Object.values(r.steps).map((s) => s.mem ? s.mem.peakTotalMB : 0)))),
      peakRendererMB: stats(runs.map((r) => Math.max(...Object.values(r.steps).map((s) => s.mem ? s.mem.peakLargestRendererMB : 0)))),
      tileBytes: runs[0] && runs[0].steps.tile300 && runs[0].steps.tile300.bytes, tiles: runs[0] && runs[0].steps.tile300 && runs[0].steps.tile300.tiles,
      level: runs[0] && runs[0].steps.tile300 && [runs[0].steps.tile300.W, runs[0].steps.tile300.H],
    };
    console.log('SUMMARY', name, JSON.stringify(out.runs[name + '#summary']));
  }
  saveJson(`q02-timings-${where}-b${block}${process.argv.slice(3).length ? '-' + names.map((n) => n.replace('.pdf', '')).join('+') : ''}.json`, out);
})().catch((e) => { console.error(e); process.exit(1); });
