'use strict';
// B2: tile decode path (ImageBitmap vs HTMLImageElement), createImageBitmap options, decode cost,
// tile-layer draw cost, memory while tiles accumulate and are evicted, request cancellation, fallback.
const L = require('./lib.cjs');
const DEC = {
  'bitmap': 'decode=bitmap',
  'bitmap(premul:none,csc:none)': 'decode=bitmap&bmo=' + encodeURIComponent(JSON.stringify({ premultiplyAlpha: 'none', colorSpaceConversion: 'none' })),
  'img+decode()': 'decode=img',
  'img(onload only)': 'decode=img-nodecode',
};
const part = process.argv[2] || 'all';
async function tour(page, zoom, steps) {
  // visit a serpentine grid of centres over the whole sheet at this zoom, waiting for tiles each time
  const out = [];
  const cols = 6, rows = 5; let k = 0;
  for (let r = 0; r < rows; r++) for (let c0 = 0; c0 < cols; c0++) {
    const c = r % 2 ? cols - 1 - c0 : c0;
    const cx = 800 + (c * (14400 - 1600)) / (cols - 1), cy = 600 + (r * (10800 - 1200)) / (rows - 1);
    await page.evaluate(([z, cx, cy]) => { window.V.setViewNow({ zoom: z, rotation: 0, cx, cy }); return window.V.idle(); }, [zoom, cx, cy]);
    k++;
    if (steps.includes(k)) out.push({ step: k, st: await page.evaluate(() => { const s = window.V.getState(); return { cacheMB: +(s.cacheBytes / 2 ** 20).toFixed(1), count: s.cacheCount, peakMB: +(s.cachePeak / 2 ** 20).toFixed(1), evicted: window.V.stats.evicted, heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 2 ** 20).toFixed(1) : null }; }) });
  }
  return out;
}
(async () => {
  const env = await L.launch();
  const out = { decode: [], memory: [], cancel: [] };
  if (part === 'all' || part === 'decode') {
    for (const [name, q] of Object.entries(DEC)) {
      for (let rep = 0; rep < 3; rep++) {
        const { page, ctx } = await L.openViewer(env, `n=0&${q}`);
        // cold load of the level-0 tiles around the centre at 100 %
        const t = await page.evaluate(async () => { const V = window.V; V.stats.decodeMs.length = 0; V.stats.loadMs.length = 0; const t0 = performance.now(); V.setViewNow({ zoom: 1, rotation: 0, cx: 7200, cy: 5400 }); await V.idle(); return { ms: performance.now() - t0, tiles: V.stats.loadMs.length, decode: V.stats.decodeMs.slice(), load: V.stats.loadMs.slice() }; });
        const draw = {};
        for (const z of [1, 0.6]) {
          await page.evaluate((z) => { window.V.setViewNow({ zoom: z, rotation: 0, cx: 7200, cy: 5400 }); return window.V.idle(); }, z);
          const r = await page.evaluate(() => window.V.drive('tiles', 60));
          draw[z] = { frames: L.summarize(r.intervals), renderJs: L.summarize(r.renderMs), lt: r.longtasks.length };
        }
        const row = { name, rep, coldLoadMs: +t.ms.toFixed(1), tiles: t.tiles, decodeMs: L.summarize(t.decode), loadMs: L.summarize(t.load), draw };
        out.decode.push(row);
        console.log(name.padEnd(30), 'rep', rep, 'cold', row.coldLoadMs, 'ms for', t.tiles, 'tiles | decode med', row.decodeMs.median, '| load med', row.loadMs.median, 'p95', row.loadMs.p95, '| draw@1 js med', draw[1].renderJs.median, 'p95', draw[1].renderJs.p95, 'frame med', draw[1].frames.median, '| draw@0.6 js med', draw[0.6].renderJs.median, 'frame med', draw[0.6].frames.median, 'max', draw[0.6].frames.max);
        await ctx.close();
      }
    }
  }
  if (part === 'noisy') {
    // realistic tile payloads (grey paper texture): PNG ~178 KB and JPEG ~68 KB per level-0 tile.
    // Cold load at 100 %, then a fast pan (25 CSS px per frame, 120 frames) through tiles not yet loaded.
    out.noisy = [];
    for (const tiles of ['e-noisy', 'e-noisy-jpg']) for (const [name, q] of Object.entries(DEC)) for (let rep = 0; rep < 3; rep++) {
      const { page, ctx } = await L.openViewer(env, `n=0&tiles=${tiles}&${q}`);
      const t = await page.evaluate(async () => { const V = window.V; V.stats.decodeMs.length = 0; V.stats.loadMs.length = 0; V.stats.blankTiles = 0; V.stats.fallbackDraws = 0; const t0 = performance.now(); V.setViewNow({ zoom: 1, rotation: 0, cx: 3000, cy: 3000 }); await V.idle(); return { ms: performance.now() - t0, tiles: V.stats.loadMs.length, decode: V.stats.decodeMs.slice(), load: V.stats.loadMs.slice() }; });
      const r = await page.evaluate(() => window.V.drive('pan', 120, { speed: 25 }));
      const st = await page.evaluate(() => ({ blank: window.V.stats.blankTiles, fallback: window.V.stats.fallbackDraws }));
      const row = { tiles, name, rep, coldLoadMs: +t.ms.toFixed(1), n: t.tiles, decodeMs: L.summarize(t.decode), loadMs: L.summarize(t.load), pan: L.frameSummary(r), ...st };
      out.noisy.push(row);
      console.log(tiles.padEnd(12), name.padEnd(30), rep, 'cold', row.coldLoadMs, 'ms/', t.tiles, '| decode med', row.decodeMs.median, 'p95', row.decodeMs.p95, '| load med', row.loadMs.median, 'p95', row.loadMs.p95, '| pan frame med', row.pan.frames.median, 'p95', row.pan.frames.p95, 'max', row.pan.frames.max, 'LT', row.pan.longtasks.n, row.pan.longtasks.max, '| blank', st.blank);
      await ctx.close();
    }
  }
  if (part === 'all' || part === 'memory') {
    for (const dec of ['bitmap', 'img+decode()']) for (const budget of [64, 256, 2048]) {
      const { page, ctx } = await L.openViewer(env, `n=0&${DEC[dec]}&budget=${budget}`);
      const m0 = await L.procMem(env.browser);
      const steps = await tour(page, 1, [5, 10, 20, 30]);
      const m1 = await L.procMem(env.browser);
      // back to the start: are the tiles still decoded? measure the first frames there
      await page.evaluate(() => { window.V.setViewNow({ zoom: 1, rotation: 0, cx: 800, cy: 600 }); });
      const back = await page.evaluate(() => window.V.drive('tiles', 20));
      await page.evaluate(() => window.V.idle());
      const row = { dec, budgetMB: budget, before: m0, after: m1, steps, revisit: { frames: L.summarize(back.intervals), renderJs: L.summarize(back.renderMs) } };
      out.memory.push(row);
      console.log(dec.padEnd(14), 'budget', String(budget).padStart(4), '| cache', JSON.stringify(steps.map((s) => s.st.cacheMB)), 'peak', steps.at(-1).st.peakMB, 'evicted', steps.at(-1).st.evicted, '| RSS renderer', m0.renderer, '->', m1.renderer, 'GPU', m0.GPU, '->', m1.GPU, 'browser', m0.browser, '->', m1.browser, '| revisit js max', row.revisit.renderJs.max, 'frame max', row.revisit.frames.max);
      await ctx.close();
    }
  }
  if (part === 'all' || part === 'cancel') {
    // 40 ms server latency per tile; a fast wheel-zoom sweep in and out over 2 s; count wasted work and blank tiles
    for (const cancel of [1, 0]) for (let rep = 0; rep < 3; rep++) {
      const { page, ctx } = await L.openViewer(env, `n=0&delay=40&cancel=${cancel}&conc=6`);
      await page.evaluate(() => { const s = window.V.stats; s.req = s.done = s.aborted = s.wasted = s.blankTiles = s.fallbackDraws = s.tileDraws = 0; });
      await fetch(env.base + '/__reset');
      const t0 = Date.now();
      await L.scenario(page, 'zoom', { n: 60, pace: 30 });
      await L.scenario(page, 'pan', { n: 60, pace: 15 });
      const tMove = Date.now() - t0;
      await page.evaluate(() => window.V.idle());
      const tIdle = Date.now() - t0;
      const st = await page.evaluate(() => { const s = window.V.stats; return { req: s.req, done: s.done, aborted: s.aborted, wasted: s.wasted, blankTiles: s.blankTiles, fallbackDraws: s.fallbackDraws, tileDraws: s.tileDraws }; });
      const server = await (await fetch(env.base + '/__stats')).json();
      const row = { cancel, rep, moveMs: tMove, settledMs: tIdle, ...st, server };
      out.cancel.push(row);
      console.log('cancel', cancel, 'rep', rep, JSON.stringify(row));
      await ctx.close();
    }
  }
  L.save(`b2-tiles-${part}.json`, out);
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
