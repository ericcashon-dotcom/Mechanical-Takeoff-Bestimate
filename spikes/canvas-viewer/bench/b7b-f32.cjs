'use strict';
// B7b: where does Canvas 2D (software Skia) actually put a 1 px line at large sheet coordinates and high zoom,
// (a) vertices transformed to device space in JS doubles, (b) sheet coordinates + ctx.setTransform, (c) Float32 storage.
// Reports (measured ink-centre row) - (exact row), device px.
const L = require('./lib.cjs');
(async () => {
  const env = await L.launch();
  const page = await (await env.browser.newContext()).newPage();
  await page.goto(`${env.base}/web/f32.html`); await page.waitForFunction(() => window.run);
  const r = await page.evaluate(() => window.run());
  for (const x of r) console.log(JSON.stringify(Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(4) : v]))));
  L.save('b7b-f32.json', r);
  await env.browser.close(); env.server.close();
})();
