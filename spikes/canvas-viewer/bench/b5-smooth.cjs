'use strict';
// B5: image smoothing when magnified (400 %, 1600 %) and when far out (fit ~7.9 %, 3 %, 2 %),
// for three pyramid down-sampling filters (box / min / pmean) and a "one level finer" bias.
// Cost: tile layer redrawn every frame, 3 runs x 40 frames. Quality: device-px screenshots for analysis.
const L = require('./lib.cjs');
const fs = require('fs');
const path = require('path');
const OUT = path.join(__dirname, '..', 'tmp', 'smooth'); fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const env = await L.launch();
  const rows = [];
  const cell = async (q, view, name, shoot = true) => {
    const { page, ctx } = await L.openViewer(env, `n=0&${q}`, { width: 1200, height: 800 });
    await page.evaluate((v) => { window.V.setViewNow(v); return window.V.idle(); }, view);
    const all = []; const js = [];
    for (let i = 0; i < 3; i++) { const r = await page.evaluate(() => window.V.drive('tiles', 40)); all.push(...r.intervals); js.push(...r.renderMs); }
    const file = path.join(OUT, name + '.png');
    if (shoot) await page.screenshot({ path: file });
    const st = await page.evaluate(() => window.V.getState());
    const row = { name, q, view, frames: L.summarize(all), renderJs: L.summarize(js), file: shoot ? file : null, state: st };
    rows.push(row);
    console.log(name.padEnd(36), 'frame med', row.frames.median, 'p95', row.frames.p95, 'max', row.frames.max, '| js med', row.renderJs.median, 'p95', row.renderJs.p95);
    await ctx.close();
  };
  // magnified: 400 % and 1600 % on title-block text
  for (const z of [4, 16]) for (const sm of ['off', 'low', 'medium', 'high']) await cell(`smooth=${sm}`, { zoom: z, rotation: 0, cx: 13310.3, cy: 9302.7 }, `in-z${z}-${sm}`);
  // far out: filters x smoothing x level bias
  const fitZ = Math.min(1200 / 14400, 800 / 10800) * 0.95;
  for (const [zn, z] of [['fit', fitZ], ['z03', 0.03], ['z02', 0.02]]) for (const f of ['box', 'min', 'pmean']) for (const sm of ['low', 'medium', 'high']) for (const bias of [0, -1]) {
    if (bias === -1 && f !== 'box') continue;
    await cell(`tiles=e-${f}&smooth=${sm}&levelBias=${bias}`, { zoom: z, rotation: 0, cx: 7200, cy: 5400 }, `out-${zn}-${f}-${sm}-bias${bias}`);
  }
  fs.writeFileSync(path.join(OUT, 'shots.json'), JSON.stringify(rows, null, 1));
  L.save('b5-smooth-perf.json', rows.map(({ state, ...r }) => r));
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
