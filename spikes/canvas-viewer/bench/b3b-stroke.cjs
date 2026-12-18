'use strict';
// B3b: raster cost of strokes (line width in device px, dashes, batching) — draw + readback ms.
const L = require('./lib.cjs');
(async () => {
  const env = await L.launch();
  const ctx = await env.browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${env.base}/web/stroke.html`);
  await page.waitForFunction(() => window.bench);
  await page.evaluate(() => window.setup(1600, 900));
  const out = [];
  const fitZoom = 0.0792;
  for (const n of [5000, 20000]) for (const zoom of [fitZoom, 0.3]) for (const lw of [1, 1.25, 1.5, 2, 3]) for (const dash of [0, 1]) for (const batch of [0, 1]) {
    const r = await page.evaluate((a) => window.bench(a), { n, lw, dash, batch, zoom });
    const row = { n, zoom, lw, dash, batch, ...r }; out.push(row);
    console.log(JSON.stringify(row));
  }
  // round caps/joins (look of pipe runs) and readback off (JS-only cost)
  for (const extra of [{ cap: 'round', join: 'round' }, { readback: false }]) {
    for (const lw of [1, 2]) { const a = { n: 5000, zoom: fitZoom, lw, dash: 0, batch: 0, ...extra }; const r = await page.evaluate((a) => window.bench(a), a); out.push({ ...a, ...r }); console.log(JSON.stringify({ ...a, ...r })); }
  }
  L.save('b3b-stroke.json', out);
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
