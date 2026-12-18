'use strict';
// B1: one canvas redrawn fully every frame vs. layered canvases with dirty flags (+ two cheap tricks:
// hairline strokes when zoomed out, and CSS-transform-then-redraw for the geometry layer during motion).
// In-page driver changes the view once per rAF (pan / zoom) or moves the rubber band (overlay).
// 3 runs x 60 frames per cell; also a CDP-input run (real wheel / middle-drag / mouse moves) per cell.
const L = require('./lib.cjs');
const VARIANTS = {
  single: 'mode=single',
  layered: 'mode=layered',
  'layered+hairline<0.25': 'mode=layered&lwz=0.25',
  'layered+defer150': 'mode=layered&defer=150',
  'layered+hairline+defer150': 'mode=layered&lwz=0.25&defer=150',
};
const ZOOMS = { fit: null, z030: 0.3, z100: 1.0 };
(async () => {
  const env = await L.launch();
  const out = [];
  const only = process.argv[2];
  for (const [vname, q] of Object.entries(VARIANTS)) {
    if (only && !vname.startsWith(only)) continue;
    for (const [zn, z] of Object.entries(ZOOMS)) {
      const { page, ctx } = await L.openViewer(env, `n=5000&${q}`);
      const setZ = async () => page.evaluate((z) => { const V = window.V; if (z) V.setViewNow({ zoom: z, rotation: 0, cx: 7200, cy: 5400 }); else V.fit(); return V.idle(); }, z);
      for (const kind of ['overlay', 'pan', 'zoom']) {
        let all = { intervals: [], renderMs: [], longtasks: [], loaf: [] }; const per = [];
        for (let i = 0; i < 3; i++) {
          await setZ();
          const r = await page.evaluate((k) => window.V.drive(k, 60), kind);
          per.push(L.summarize(r.intervals).median);
          for (const k of Object.keys(all)) all[k] = all[k].concat(r[k]);
        }
        const s = L.frameSummary(all);
        const row = { variant: vname, zoom: zn, kind, driver: 'in-page', runMedians: per, frames: s.frames, renderJs: s.render, longtasks: s.longtasks };
        out.push(row);
        console.log(vname.padEnd(26), zn.padEnd(5), kind.padEnd(8), 'in-page  med', s.frames.median, 'p95', s.frames.p95, 'max', s.frames.max, '| runs', per.join('/'), '| js', s.render.median, '| LT', s.longtasks.n, s.longtasks.max);
      }
      // CDP input (real events through the browser input pipeline), 3 runs each
      for (const sc of ['mousemove', 'pan', 'zoom']) {
        const per = []; let agg = null; const fr = [];
        for (let i = 0; i < 3; i++) {
          await setZ();
          await page.evaluate(() => window.V.rec.start());
          await L.scenario(page, sc, { n: 90 });
          await L.sleep(50);
          const r = await page.evaluate(() => window.V.rec.stop());
          per.push(L.summarize(r.intervals).median); fr.push(...r.intervals);
          agg = agg || { longtasks: [], renderMs: [] }; agg.longtasks.push(...r.longtasks); agg.renderMs.push(...r.renderMs);
          await page.mouse.up().catch(() => {}); await page.keyboard.press('Escape');
        }
        const s = L.frameSummary({ intervals: fr, renderMs: agg.renderMs, longtasks: agg.longtasks, loaf: [] });
        out.push({ variant: vname, zoom: zn, kind: sc, driver: 'cdp', runMedians: per, frames: s.frames, renderJs: s.render, longtasks: s.longtasks });
        console.log(vname.padEnd(26), zn.padEnd(5), sc.padEnd(8), 'cdp      med', s.frames.median, 'p95', s.frames.p95, 'max', s.frames.max, '| runs', per.join('/'), '| js', s.render.median, '| LT', s.longtasks.n, s.longtasks.max);
      }
      await ctx.close();
    }
  }
  L.save(`b1-layers${only ? '-' + only : ''}.json`, out);
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
