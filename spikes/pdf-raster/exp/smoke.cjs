'use strict';
const { openHarness } = require('../lib/harness.cjs');
(async () => {
  const body = async (core, state, a) => {
    const info = await core.init(a.init);
    const t0 = performance.now();
    const d = await core.openDoc({ url: '/fx/' + a.name });
    const page = await d.doc.getPage(1);
    const t1 = performance.now();
    const s = 256 / Math.max(page.view[2] - page.view[0], page.view[3] - page.view[1]);
    const ls = core.levelSize(page, s);
    const c = await core.renderRegion(page, { scale: s, w: ls.width, h: ls.height });
    const t2 = performance.now();
    const ctx = c.getContext('2d');
    const px = Array.from(ctx.getImageData(ls.width >> 1, ls.height >> 1, 1, 1).data);
    const st = await core.tilePage(page, { scale: 300 / 72, limit: 6 });
    const out = { info, openMs: Math.round(t1 - t0), thumbMs: Math.round(t2 - t1), ls, px, workerRendered: c.__workerRendered, tiles6: { totalMs: Math.round(st.totalMs), first: Math.round(st.firstTileMs), med: st.renderMedianAfterFirstMs, bytes: st.bytes, wr: st.workerRendered } };
    await d.close();
    return out;
  };
  const b = await openHarness({ mode: 'new' });
  try {
    for (const [where, init] of [['main', { parse: 'worker' }], ['w1', { parse: 'worker' }], ['w2', { parse: 'same-thread' }]]) {
      if (where !== 'main') await b.startWorker(where);
      try { console.log(where, JSON.stringify(await b.where(where, body, { name: 'plan-arch-d-g4.pdf', init }))); }
      catch (e) { console.log(where, 'FAILED', String(e).slice(0, 600)); }
    }
    console.log('console:', JSON.stringify(b.consoleLog.slice(0, 12)));
    console.log('requests:', [...new Set(b.server.log.map((l) => l.path + ' ' + l.status))].join(' | '));
  } finally { await b.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
