'use strict';
// B4: fractional device pixel ratios. For each DPR and backing-store policy, render the sheet at
// 1 sheet px = 1 device px, screenshot in device pixels, and compare against the level-0 source pixels
// (python/analyse_dpr.py). Also records canvas backing sizes and a geometry crop.
// The host sits under a 37 px "toolbar" so its CSS height (863) times 1.25 / 1.5 is fractional.
const L = require('./lib.cjs');
const fs = require('fs');
const path = require('path');
const OUT = path.join(__dirname, '..', 'tmp', 'dpr'); fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const rows = [];
  const emulate = process.argv[2] === 'emulated';
  let env = null;
  for (const dpr of [1, 1.25, 1.5, 2]) { if (env) { await env.browser.close(); env.server.close(); } env = emulate ? await L.launch() : await L.launch([], dpr);
  for (const mode of ['none', 'round', 'exact']) for (const snap of mode === 'exact' ? [1, 0] : [1]) {
    const { page, ctx } = await L.openViewer(env, `n=400&top=37&dpr=${mode}&snap=${snap}&labels=every&lw=1`, { dpr });
    const cx = 13310.3, cy = 9302.7; // title-block area: text and thin rules
    await page.evaluate(([cx, cy]) => { const V = window.V; const s = V.getState(); V.setViewNow({ zoom: 1 / s.scale.x, rotation: 0, cx, cy }); return V.idle(); }, [cx, cy]);
    const st = await page.evaluate(() => ({ ...window.V.getState(), host: (() => { const r = document.getElementById('host').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(), dprReal: devicePixelRatio, inner: [innerWidth, innerHeight], cssCanvas: (() => { const r = document.querySelector('canvas').getBoundingClientRect(); return [r.width, r.height]; })() }));
    const file = path.join(OUT, `${emulate ? 'emu-' : ''}dpr${dpr}-${mode}-snap${snap}.png`);
    await page.screenshot({ path: file, scale: 'device' });
    const name = `${emulate ? 'emu-' : ''}dpr${dpr}-${mode}-snap${snap}`;
    rows.push({ name, dpr, mode, snap, file, state: st });
    console.log(name, 'backing', st.canvas.join('x'), 'css host', st.host.w + 'x' + st.host.h, '-> device', (st.host.w * dpr).toFixed(2) + 'x' + (st.host.h * dpr).toFixed(2), 'scale', JSON.stringify(st.scale));
    // tile + geometry cost at this DPR at fit and 100 % (3 runs x 40 frames, full redraw)
    if (snap === 1) {
      const perf = {};
      for (const z of ['fit', 1]) {
        await page.evaluate((z) => { const V = window.V; if (z === 'fit') V.fit(); else V.setViewNow({ zoom: z, rotation: 0, cx: 7200, cy: 5400 }); return V.idle(); }, z);
        const all = []; const js = [];
        for (let i = 0; i < 3; i++) { const r = await page.evaluate(() => window.V.drive('redraw', 40)); all.push(...r.intervals); js.push(...r.renderMs); }
        perf[z] = { frames: L.summarize(all), renderJs: L.summarize(js) };
      }
      rows.at(-1).perf = perf;
      console.log('   redraw fit frame med', perf.fit.frames.median, 'p95', perf.fit.frames.p95, '| 100% frame med', perf[1].frames.median, 'p95', perf[1].frames.p95);
    }
    await ctx.close();
  } }
  fs.writeFileSync(path.join(OUT, emulate ? 'shots-emulated.json' : 'shots.json'), JSON.stringify(rows, null, 1));
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
