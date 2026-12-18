// Q3: region rendering — is a page assembled from 512 px tiles the same picture as the page
// drawn in one piece, and do the fixture's truth points land on their marks?
// Run: node exp/q03-regions.cjs [where=w1|main] [fixture ...]
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, loadTruth } = require('../lib/browser.cjs');
const marks = require('../lib/marks.cjs');

const BASE_DPI = 300;

const { bodyOpen, bodyWhole, bodyTile, bodyWindowsFromTiles, bodyCompare, bodyRandomRects, bodyClose } = require('../lib/bodies.cjs');

function unb64(s) { return new Uint8Array(Buffer.from(s, 'base64')); }
function measureWins(points, wins, clearR) {
  return marks.measure(points.map((p, i) => ({ name: p.name, x: p.x, y: p.y, x0: wins[i][0], y0: wins[i][1], win: unb64(wins[i][2]) })), clearR);
}

(async () => {
  const where = process.argv[2] || 'w1';
  const names = process.argv.slice(3);
  const fixtures = names.length ? names : ['plan-arch-d-g4.pdf', 'plan-arch-d-jpeg.pdf', 'plan-jbig2.pdf', 'plan-jpx.pdf', 'plan-flate-rgb.pdf', 'vector-cad.pdf', 'plan-sideways.pdf', 'plan-rotate-flag.pdf', 'plan-half-size.pdf', 'plan-arch-e-g4.pdf'];
  const init = where === 'w2' ? { parse: 'same-thread' } : { parse: 'worker' };
  const results = { where, baseDpi: BASE_DPI, fixtures: {} };
  for (const name of fixtures) {
    const b = await openHarness({ mode: 'new' });
    const rec = { }; results.fixtures[name] = rec;
    try {
      if (where !== 'main') await b.startWorker(where);
      results.chromium = b.version;
      const truth = loadTruth(name);
      const tp = truth.pages[0];
      const info = await b.where(where, bodyOpen, { name, init });
      rec.info = info;
      const nativeDpi = tp.image ? tp.image.dpi : (tp.verifyDpi || 300);
      // --- A: whole page at NATIVE dpi on one canvas (validates the mark-finder port against the fixture report) ---
      {
        const scale = nativeDpi / 72;
        const clearR = tp.markClearRadiusPx;
        const half = marks.halfFor(clearR);
        const Wn = Math.round(tp.displayedSizePt[0] * scale), Hn = Math.round(tp.displayedSizePt[1] * scale);
        const pts = tp.points.map((p) => ({ name: p.name, x: p.xFrac * Wn, y: p.yFrac * Hn }));
        const r = await b.where(where, bodyWhole, { scale, half, points: pts.map((p) => [p.x, p.y]) });
        rec.wholeNative = { dpi: nativeDpi, width: r.width, height: r.height, ms: Math.round(r.ms), alpha: r.alpha, marks: measureWins(pts, r.wins, clearR) };
      }
      // --- B: whole page at 300 dpi + tiles at 300 dpi, both methods ---
      const scale = BASE_DPI / 72;
      const clearR = tp.markClearRadiusPx * BASE_DPI / nativeDpi;
      const half = marks.halfFor(clearR);
      const W = Math.round(tp.displayedSizePt[0] * scale), H = Math.round(tp.displayedSizePt[1] * scale);
      const pts = tp.points.map((p) => ({ name: p.name, x: p.xFrac * W, y: p.yFrac * H }));
      const whole = await b.where(where, bodyWhole, { scale, half, points: pts.map((p) => [p.x, p.y]) });
      rec.whole300 = { width: whole.width, height: whole.height, ms: Math.round(whole.ms), alpha: whole.alpha, marks: measureWins(pts, whole.wins, clearR) };
      for (const method of ['transform', 'offset']) {
        const st = await b.where(where, bodyTile, { scale, tile: 512, method });
        const wf = await b.where(where, bodyWindowsFromTiles, { half, points: pts.map((p) => [p.x, p.y]) });
        const cmp = await b.where(where, bodyCompare, {});
        rec['tiles_' + method] = {
          W: st.W, H: st.H, tiles: st.tiles, totalMs: Math.round(st.totalMs), bytes: st.bytes,
          marksStraddlingTileEdges: wf.straddle, marks: measureWins(pts, wf.wins, clearR),
          vsWhole: cmp,
        };
      }
      // --- C: random rectangles at 300 dpi and at an awkward scale ---
      rec.randomRects300 = await b.where(where, bodyRandomRects, { scale, count: 25, seed: 12345, method: 'transform' });
      rec.randomRects300offset = await b.where(where, bodyRandomRects, { scale, count: 10, seed: 777, method: 'offset' });
      {
        const odd = 137 / 72;
        const r = await b.where(where, bodyWhole, { scale: odd, half: 4, points: [] });
        rec.randomRects137 = { level: [r.width, r.height, r.vpWidth, r.vpHeight], ...(await b.where(where, bodyRandomRects, { scale: odd, count: 25, seed: 4242, method: 'transform' })) };
      }
      await b.where(where, bodyClose, {});
      rec.console = b.consoleLog.filter((l) => !/favicon|404/.test(l)).slice(0, 5);
    } catch (e) { rec.error = String(e && e.stack || e).slice(0, 800); }
    finally { await b.close(); }
    const m = (x) => x ? `found ${x.found}/${x.n} max ${x.max} rms ${x.rms} bias (${x.meanDx}, ${x.meanDy})` : 'n/a';
    console.log(`== ${name} [${where}]` + (rec.error ? ' ERROR ' + rec.error : ''));
    if (rec.wholeNative) console.log(`   whole @${rec.wholeNative.dpi}dpi ${rec.wholeNative.width}x${rec.wholeNative.height}: ${m(rec.wholeNative.marks)}`);
    if (rec.whole300) console.log(`   whole @300dpi ${rec.whole300.width}x${rec.whole300.height} alpha ${rec.whole300.alpha}: ${m(rec.whole300.marks)}`);
    for (const k of ['tiles_transform', 'tiles_offset']) if (rec[k]) console.log(`   ${k}: ${rec[k].tiles} tiles, ${m(rec[k].marks)}, straddling ${rec[k].marksStraddlingTileEdges}; vs whole: ${rec[k].vsWhole.diffPixels} of ${rec[k].vsWhole.pixels} px differ (max ${rec[k].vsWhole.maxDiff}, tiles ${rec[k].vsWhole.tilesWithDiff}, at tile edge ${rec[k].vsWhole.edgeDiff})`);
    for (const k of ['randomRects300', 'randomRects300offset', 'randomRects137']) if (rec[k]) console.log(`   ${k}: ${rec[k].count} rects, ${rec[k].diffPixels} of ${rec[k].pixels} px differ (max ${rec[k].maxDiff})` + (rec[k].level ? ' level ' + rec[k].level.join(' x ') : ''));
  }
  const f = saveJson(`q03-regions-${where}${names.length ? '-partial' : ''}.json`, results);
  console.log('saved', f);
})().catch((e) => { console.error(e); process.exit(1); });
