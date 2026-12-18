// Exploration: block size sweep, JPEG ImageDecoder on/off, worker variants.
// node exp/x-explore.cjs <where> <fixture> <dpi> [extraJson]
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { bodyStep } = require('../lib/steps.cjs');
(async () => {
  const [where = 'w1', name = 'plan-arch-d-g4.pdf', dpiS = '300', extraS = '{}', modeS = 'all'] = process.argv.slice(2);
  const scale = Number(dpiS) / 72, extra = JSON.parse(extraS);
  const b = await openHarness({ mode: 'new' });
  const R = (x) => Math.round(x);
  try {
    if (where !== 'main' && where !== 'renderer') await b.startWorker(where);
    const ctx = where === 'renderer' ? 'main' : where;
    const step = async (s) => { b.sampler.start(); const r = await b.where(ctx, bodyStep, s); r.mem = b.sampler.stop(); return r; };
    await step({ op: 'init', init: { parse: where === 'w2' ? 'same-thread' : 'worker', renderer: where === 'renderer' } });
    let r = await step({ op: 'open', name, extra });
    console.log(`open ${R(r.openMs)} ms, getPage ${R(r.getPageMs)} ms`);
    r = await step({ op: 'region', scale, w: 2048, h: 2048, check: true });
    console.log(`region 2048 first ${R(r.renderMs)} ms  dark ${r.darkShare.toFixed(4)} alpha ${r.minAlpha} level ${r.level}  peakRenderer ${r.mem.peakLargestRendererMB} MB workerRendered=${r.workerRendered}`);
    r = await step({ op: 'region', scale, w: 2048, h: 2048 });
    console.log(`region 2048 repeat ${R(r.renderMs)} ms`);
    const variants = modeS === 'blocks' ? [2048, 4096] : [0, 1024, 2048, 4096, 8192];
    for (const block of variants) {
      r = await step({ op: 'tile', scale, tile: 512, block, type: 'image/png', limit: extra.__limit || 0 });
      if (block) console.log(`tile block=${block}: ${r.tiles} tiles in ${R(r.totalMs)} ms (blocks ${r.blocks}, block render sum ${R(r.blockRenderSumMs)} median ${R(r.blockRenderMedianMs)} max ${R(r.blockRenderMaxMs)}, slice+encode ${R(r.sliceEncodeSumMs)}), ${r.bytes} bytes, peakRenderer ${r.mem.peakLargestRendererMB} MB`);
      else console.log(`tile per-tile: ${r.tiles} tiles in ${R(r.totalMs)} ms (render sum ${R(r.renderSumMs)} median ${r.renderMedianMs.toFixed(1)} max ${R(r.renderMaxMs)}, encode sum ${R(r.encodeSumMs)}), ${r.bytes} bytes, peakRenderer ${r.mem.peakLargestRendererMB} MB workerRendered=${r.workerRendered}`);
    }
    await step({ op: 'close' });
    const warn = b.consoleLog.filter((l) => !/favicon|404 \(Not Found\)/.test(l)); if (warn.length) console.log('console:', warn.slice(0, 6));
  } finally { await b.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
