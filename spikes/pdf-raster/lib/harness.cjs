// Opens the harness page in a fresh browser and returns helpers. Spike code.
'use strict';
const { launch } = require('./browser.cjs');

async function openHarness(opts = {}) {
  const b = await launch(opts);
  await b.page.goto(b.base + '/web/harness.html');
  await b.page.waitForFunction('window.HReady === true', null, { timeout: 30000 });
  const fnSrc = (fn) => (typeof fn === 'function' ? fn.toString() : fn);
  b.main = (fn, args) => b.page.evaluate(([src, a]) => window.H.run(src, a), [fnSrc(fn), args]);
  b.startWorker = (name = 'w') => b.page.evaluate((n) => window.H.startWorker(n), name);
  b.inWorker = (fn, args, name = 'w') => b.page.evaluate(([n, src, a]) => window.H.runIn(n, src, a), [name, fnSrc(fn), args]);
  b.where = (where, fn, args) => (where === 'main' ? b.main(fn, args) : b.inWorker(fn, args, where));
  b.monitorStart = () => b.page.evaluate(() => window.H.monitor.start());
  b.monitorStop = () => b.page.evaluate(() => window.H.monitor.stop());
  b.heapMB = () => b.page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 104857.6) / 10);
  return b;
}
module.exports = { openHarness };
