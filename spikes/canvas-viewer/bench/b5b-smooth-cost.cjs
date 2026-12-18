'use strict';
// B5b: raster cost of tile drawing per smoothing setting and scale (forced flush), 3 page loads x 9 runs.
const L = require('./lib.cjs');
(async () => {
  const env = await L.launch();
  const out = [];
  for (let rep = 0; rep < 3; rep++) {
    const ctx = await env.browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${env.base}/web/smooth-cost.html`); await page.waitForFunction(() => window.ready);
    await page.evaluate(() => window.setup('e-noisy'));
    for (const s of [16, 4, 1.0, 0.75, 0.51, 0.25, 0.125]) for (const sm of ['off', 'low', 'medium', 'high']) {
      const r = await page.evaluate((a) => window.bench(a), { s, sm });
      out.push({ rep, s, sm, ...r });
      console.log('rep', rep, 'scale', String(s).padEnd(5), sm.padEnd(6), JSON.stringify(r));
    }
    await ctx.close();
  }
  L.save('b5b-smooth-cost.json', out);
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
