'use strict';
// B3: geometry drawing cost vs. object count, culling, batching, dashes, labels.
// In-page driver: geometry layer redrawn every animation frame, view fixed. 3 runs x 40 frames.
const L = require('./lib.cjs');
const ZOOMS = { fit: null, z030: 0.3, z100: 1.0 };
async function run(env, q, zoomName, runs = 3, frames = 40) {
  const { page, ctx } = await L.openViewer(env, `mode=layered&${q}`);
  const z = ZOOMS[zoomName];
  if (z) await page.evaluate((z) => { window.V.setViewNow({ zoom: z, rotation: 0, cx: 7200, cy: 5400 }); return window.V.idle(); }, z);
  const per = [];
  let all = { intervals: [], renderMs: [], longtasks: [], loaf: [] };
  for (let i = 0; i < runs; i++) {
    const r = await page.evaluate((f) => window.V.drive('geom', f), frames);
    per.push(L.summarize(r.intervals).median);
    for (const k of Object.keys(all)) all[k] = all[k].concat(r[k]);
  }
  const visible = await page.evaluate(() => window.V.getState().view.zoom);
  await ctx.close();
  const s = L.frameSummary(all);
  return { q, zoom: zoomName, zoomValue: +visible.toFixed(4), runMedians: per, frames: s.frames, renderJs: s.render, longtasks: s.longtasks };
}
(async () => {
  const env = await L.launch();
  const out = [];
  const log = (r) => { out.push(r); console.log(r.q.padEnd(48), r.zoom.padEnd(5), 'frame med', r.frames.median, 'p95', r.frames.p95, 'max', r.frames.max, '| runs', r.runMedians.join('/'), '| js', r.renderJs.median); };
  const which = process.argv[2] || 'all';
  if (which === 'all' || which === 'count') {
    for (const n of [500, 5000, 20000]) for (const cull of [0, 1]) for (const batch of [0, 1]) for (const zn of ['fit', 'z030', 'z100']) {
      if (n === 20000 && cull === 0 && batch === 0 && zn !== 'fit') continue; // keep time bounded; culling is the point there
      log(await run(env, `n=${n}&cull=${cull}&batch=${batch}&labels=off`, zn));
    }
  }
  if (which === 'hairline') { // same as 'count' but every stroke exactly 1 device px (lwz=99 forces it at every zoom)
    for (const n of [500, 5000, 20000]) for (const batch of [0, 1]) for (const zn of ['fit', 'z030', 'z100']) log(await run(env, `n=${n}&cull=1&batch=${batch}&labels=off&lwz=99`, zn));
  }
  if (which === 'all' || which === 'style') {
    for (const zn of ['fit', 'z030', 'z100']) {
      log(await run(env, `n=5000&labels=off&dash=0`, zn));
      log(await run(env, `n=5000&labels=off&lw=1`, zn));
      log(await run(env, `n=5000&labels=off&geomInJS=0`, zn));
    }
  }
  if (which === 'all' || which === 'labels') {
    for (const zn of ['fit', 'z030', 'z100']) for (const lab of ['every', 'cache', 'zoomgate']) log(await run(env, `n=5000&labels=${lab}`, zn));
  }
  L.save(`b3-geometry-${which}.json`, out);
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
