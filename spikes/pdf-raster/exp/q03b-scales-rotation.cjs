// Q3 (second part): (1) at which render scales are tiles pixel-identical to a whole-page render,
// (2) /Rotate: plan-rotate-flag.pdf against plan-sideways.pdf pixel by pixel, and every page of
// the orientation fixtures measured through tiles. Run: node exp/q03b-scales-rotation.cjs
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson, loadTruth } = require('../lib/browser.cjs');
const marks = require('../lib/marks.cjs');
const { bodyOpen, bodyWhole, bodyTile, bodyWindowsFromTiles, bodyCompare, bodyClose } = require('../lib/bodies.cjs');

const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const measureWins = (points, wins, clearR) => marks.measure(points.map((p, i) => ({ name: p.name, x: p.x, y: p.y, x0: wins[i][0], y0: wins[i][1], win: unb64(wins[i][2]) })), clearR);

// reads what pdf.js says about the page's images: operator list -> paintImageXObject + CTM
const bodyImageInfo = async (core, state) => {
  const { OPS } = core.lib();
  const page = state.page;
  const ol = await page.getOperatorList();
  const names = {}; for (const [k, v] of Object.entries(OPS)) names[v] = k;
  const hist = {}; for (const f of ol.fnArray) hist[names[f]] = (hist[names[f]] || 0) + 1;
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = []; const images = [];
  for (let i = 0; i < ol.fnArray.length; i++) {
    const f = ol.fnArray[i], a = ol.argsArray[i];
    if (f === OPS.save) stack.push(ctm);
    else if (f === OPS.restore) ctm = stack.pop() || ctm;
    else if (f === OPS.transform) ctm = mul(ctm, a);
    else if (f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject || f === OPS.paintImageMaskXObject) {
      let w = null, h = null, id = null, decoded = null;
      if (f === OPS.paintImageXObject) { id = a[0]; w = a[1]; h = a[2];
        try { const o = id.startsWith('g_') ? page.commonObjs.get(id) : page.objs.get(id); decoded = o ? { width: o.width, height: o.height, hasBitmap: !!o.bitmap, bitmapType: o.bitmap ? o.bitmap.constructor.name : null, dataLen: o.data ? o.data.length : null, kind: o.kind ?? null } : null; } catch (e) { decoded = { error: String(e.message) }; }
      } else if (a && a[0]) { w = a[0].width; h = a[0].height; }
      images.push({ op: names[f], id, w, h, ctm: ctm.map((v) => Math.round(v * 1e4) / 1e4), decoded });
    }
  }
  return { ops: ol.fnArray.length, hist, images, view: page.view, rotate: page.rotate, userUnit: page.userUnit };
};

(async () => {
  const where = 'w1';
  const out = { scaleSweep: {}, rotation: {}, imageInfo: {} };
  // ---- 1. scale sweep ----
  const sweep = [
    ['plan-arch-d-jpeg.pdf', 200, [100, 150, 200, 250, 300, 400, 600]],
    ['plan-arch-d-g4.pdf', 300, [75, 150, 200, 300, 450, 600]],
    ['plan-jpx.pdf', 200, [200, 300, 400]],
    ['vector-cad.pdf', 300, [150, 300]],
  ];
  for (const [name, nativeDpi, dpis] of sweep) {
    const b = await openHarness({ mode: 'new' });
    out.scaleSweep[name] = [];
    try {
      await b.startWorker(where);
      await b.where(where, bodyOpen, { name, init: { parse: 'worker' } });
      out.imageInfo[name] = await b.where(where, bodyImageInfo, {});
      const tp = loadTruth(name).pages[0];
      for (const dpi of dpis) {
        const scale = dpi / 72;
        const W = Math.round(tp.displayedSizePt[0] * scale), H = Math.round(tp.displayedSizePt[1] * scale);
        if (W * H > 200e6) { out.scaleSweep[name].push({ dpi, skipped: 'whole canvas would exceed 200 MP' }); continue; }
        const clearR = tp.markClearRadiusPx * dpi / nativeDpi;
        let whole, st, wf, cmp, mW = null, mT = null;
        if (clearR - 2.5 >= 3) {
          const half = marks.halfFor(clearR);
          const pts = tp.points.map((p) => ({ name: p.name, x: p.xFrac * W, y: p.yFrac * H }));
          whole = await b.where(where, bodyWhole, { scale, half, points: pts.map((p) => [p.x, p.y]) });
          st = await b.where(where, bodyTile, { scale, tile: 512, method: 'transform' });
          wf = await b.where(where, bodyWindowsFromTiles, { half, points: pts.map((p) => [p.x, p.y]) });
          mW = measureWins(pts, whole.wins, clearR); mT = measureWins(pts, wf.wins, clearR);
        } else {
          whole = await b.where(where, bodyWhole, { scale, half: 4, points: [] });
          st = await b.where(where, bodyTile, { scale, tile: 512, method: 'transform' });
        }
        cmp = await b.where(where, bodyCompare, {});
        const rec = { dpi, ratio: +(dpi / nativeDpi).toFixed(3), W: st.W, H: st.H, tiles: st.tiles, diffPixels: cmp.diffPixels, pixels: cmp.pixels, maxDiff: cmp.maxDiff, tilesWithDiff: cmp.tilesWithDiff,
          marksWhole: mW && { max: mW.max, rms: mW.rms, bias: [mW.meanDx, mW.meanDy], found: mW.found }, marksTiles: mT && { max: mT.max, rms: mT.rms, bias: [mT.meanDx, mT.meanDy], found: mT.found } };
        out.scaleSweep[name].push(rec);
        console.log(name, JSON.stringify(rec));
      }
      await b.where(where, bodyClose, {});
    } catch (e) { out.scaleSweep[name].push({ error: String(e).slice(0, 400) }); console.log(name, 'ERROR', String(e).slice(0, 400)); }
    finally { await b.close(); }
  }
  // ---- 2. /Rotate ----
  {
    const b = await openHarness({ mode: 'new' });
    try {
      await b.startWorker(where);
      const scale = 300 / 72;
      // (a) rotate-flag vs sideways, every pixel
      const cmp = await b.where(where, async (core, state, a) => {
        if (!core.lib()) await core.init({ parse: 'worker' });
        const res = {};
        const cv = {};
        for (const name of ['plan-sideways.pdf', 'plan-rotate-flag.pdf']) {
          const d = await core.openDoc({ url: '/fx/' + name });
          const page = await d.doc.getPage(1);
          const ls = core.levelSize(page, a.scale);
          cv[name] = await core.renderRegion(page, { scale: a.scale, w: ls.width, h: ls.height });
          res[name] = { rotate: page.rotate, view: page.view, level: [ls.width, ls.height] };
          await d.close();
        }
        const A = cv['plan-sideways.pdf'], B = cv['plan-rotate-flag.pdf'];
        let diff = 0, maxDiff = 0, n = 0, dark = 0;
        const ca = A.getContext('2d'), cb = B.getContext('2d');
        for (let y = 0; y < A.height; y += 512) {
          const h = Math.min(512, A.height - y);
          const a1 = ca.getImageData(0, y, A.width, h).data, b1 = cb.getImageData(0, y, A.width, h).data;
          for (let i = 0; i < a1.length; i += 4) { n++; if (a1[i] < 128) dark++; const m = Math.abs(a1[i] - b1[i]); if (m) { diff++; if (m > maxDiff) maxDiff = m; } }
        }
        res.compare = { pixels: n, darkPixels: dark, diffPixels: diff, maxDiff, sameSize: A.width === B.width && A.height === B.height };
        core.releaseCanvas(A); core.releaseCanvas(B);
        return res;
      }, { scale });
      out.rotation.flagVsSideways = cmp;
      console.log('rotate-flag vs sideways:', JSON.stringify(cmp));
      // (b) every page of the orientation fixtures, measured through 300 dpi tiles
      for (const name of ['mixed-orientation.pdf', 'set-12-sheets.pdf']) {
        const truth = loadTruth(name);
        out.rotation[name] = [];
        for (const tp of truth.pages) {
          const info = await b.where(where, bodyOpen, { name, init: { parse: 'worker' }, pageNumber: tp.index + 1 });
          const nativeDpi = tp.image.dpi;
          const clearR = tp.markClearRadiusPx * 300 / nativeDpi, half = marks.halfFor(clearR);
          const W = Math.round(tp.displayedSizePt[0] * scale), H = Math.round(tp.displayedSizePt[1] * scale);
          const pts = tp.points.map((p) => ({ name: p.name, x: p.xFrac * W, y: p.yFrac * H }));
          const st = await b.where(where, bodyTile, { scale, tile: 512, method: 'transform' });
          const wf = await b.where(where, bodyWindowsFromTiles, { half, points: pts.map((p) => [p.x, p.y]) });
          const m = measureWins(pts, wf.wins, clearR);
          const rec = { page: tp.index + 1, label: tp.pageLabel, rotate: info.rotate, truthRotate: tp.rotate, level: [st.W, st.H], expected: [W, H], nativeDpi, tiles: st.tiles, found: m.found, n: m.n, max: m.max, rms: m.rms, bias: [m.meanDx, m.meanDy], over1: m.over1.length };
          out.rotation[name].push(rec);
          console.log(name, JSON.stringify(rec));
        }
      }
      await b.where(where, bodyClose, {});
    } catch (e) { out.rotation.error = String(e && e.stack || e).slice(0, 600); console.log('ERROR', out.rotation.error); }
    finally { await b.close(); }
  }
  console.log('imageInfo', JSON.stringify(out.imageInfo));
  console.log('saved', saveJson('q03b-scales-rotation.json', out));
})().catch((e) => { console.error(e); process.exit(1); });
