'use strict';
const L = require('./lib.cjs');
(async () => {
  const env = await L.launch();
  const { page } = await L.openViewer(env, process.argv[2] || '');
  console.log(await page.evaluate(() => ({ boot: { segments: window.__boot.segments, ms: window.__boot.geomBuildMs }, st: window.V.getState(), stats: { req: window.V.stats.req, done: window.V.stats.done } })));
  await page.screenshot({ path: __dirname + '/../tmp/smoke-fit.png' });
  for (const s of ['mousemove', 'pan', 'zoom']) console.log(s, JSON.stringify(await L.measure(page, s)));
  await page.evaluate(() => window.V.idle());
  await page.screenshot({ path: __dirname + '/../tmp/smoke-end.png' });
  console.log(await page.evaluate(() => ({ st: window.V.getState(), stats: Object.fromEntries(Object.entries(window.V.stats).filter(([k, v]) => typeof v === 'number')) })));
  console.log(await L.procMem(env.browser));
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
