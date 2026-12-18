'use strict';
// B7: numeric precision of the view transform (no browser needed: same IEEE doubles as V8 in Chromium).
// Tests both the spike's web/viewer.js formulas and the repo's src/core/view.ts (transpiled on the fly).
const fs = require('fs');
const path = require('path');
const ts = require('/home/user/pipe-takeoff/node_modules/typescript');
const ROOT = '/home/user/pipe-takeoff';
const OUT = path.join(__dirname, '..', 'tmp', 'core-cjs');
fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, 'package.json'), '{"type":"commonjs"}');
for (const f of fs.readdirSync(path.join(ROOT, 'src/core'))) {
  if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
  const src = fs.readFileSync(path.join(ROOT, 'src/core', f), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  fs.writeFileSync(path.join(OUT, f.replace(/\.ts$/, '.js')), js);
}
const core = require(path.join(OUT, 'view.js'));

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

(async () => {
  const spike = await import(path.join(__dirname, '..', 'web', 'transform-node.mjs'));
  const impls = {
    core: {
      s2p: (v, vp, x, y) => { const p = core.sheetToScreen(v, vp, { x, y }); return [p.x, p.y]; },
      p2s: (v, vp, X, Y) => { const p = core.screenToSheet(v, vp, { x: X, y: Y }); return [p.x, p.y]; },
      zoomAt: (v, vp, X, Y, f) => core.zoomAt(v, vp, { x: X, y: Y }, f, { min: 0.02, max: 16 }),
      panBy: (v, dx, dy) => core.panBy(v, dx, dy),
    },
    spike: {
      s2p: (v, vp, x, y) => spike.sheetToScreen(v, vp, x, y),
      p2s: (v, vp, X, Y) => spike.screenToSheet(v, vp, X, Y),
      zoomAt: (v, vp, X, Y, f) => spike.zoomAt(v, vp, X, Y, f, 0.02, 16),
      panBy: (v, dx, dy) => spike.panBy(v, dx, dy),
    },
  };
  const results = {};
  const vp = { width: 1920.0, height: 1080.0 };
  const vpOdd = { width: 1536.8, height: 864.8 }; // 1921 x 1081 device px at 125 %: fractional CSS size
  for (const [name, I] of Object.entries(impls)) {
    const r = rng(42);
    const res = { roundTripScreen: {}, roundTripSheet: {}, zoomFixedPoint: {}, backAndForth: {} };
    for (const rot of [0, 90, 180, 270]) {
      let e1 = 0, e2 = 0, e2s = 0, ezf = 0, N = 0;
      for (let i = 0; i < 200000; i++) {
        const zoom = i % 1000 === 0 ? 16 : i % 1000 === 1 ? 0.02 : 0.02 * Math.pow(800, r());
        const v = { zoom, rotation: rot, cx: r() * 20000, cy: r() * 20000 };
        const VP = i & 1 ? vp : vpOdd;
        // screen -> sheet -> screen
        const X = r() * VP.width, Y = r() * VP.height;
        const [sx, sy] = I.p2s(v, VP, X, Y); const [X2, Y2] = I.s2p(v, VP, sx, sy);
        e1 = Math.max(e1, Math.hypot(X2 - X, Y2 - Y));
        // sheet -> screen -> sheet (any sheet point up to 20000, even off-screen)
        const px = r() * 20000, py = r() * 20000;
        const [A, B] = I.s2p(v, VP, px, py); const [qx, qy] = I.p2s(v, VP, A, B);
        const d = Math.hypot(qx - px, qy - py); e2 = Math.max(e2, d); e2s = Math.max(e2s, d * zoom);
        // zoom about cursor keeps the sheet point under the cursor
        const f = Math.exp((r() - 0.5) * 1.0);
        const v2 = I.zoomAt(v, VP, X, Y, f); const [ux, uy] = I.s2p(v2, VP, sx, sy);
        ezf = Math.max(ezf, Math.hypot(ux - X, uy - Y));
        N++;
      }
      res.roundTripScreen[rot] = { cases: N, maxErrCssPx: e1 };
      res.roundTripSheet[rot] = { cases: N, maxErrSheetPx: e2, maxErrAsScreenPx: e2s };
      res.zoomFixedPoint[rot] = { cases: N, maxErrCssPx: ezf };
    }
    // back and forth: 100,000 random zoom/pan ops, then their exact inverses in reverse order
    for (const rot of [0, 90, 180, 270]) {
      const r2 = rng(7 + rot);
      const v0 = { zoom: 0.0791, rotation: rot, cx: 7200, cy: 5400 };
      let v = v0; const ops = [];
      for (let i = 0; i < 100000; i++) {
        if (r2() < 0.5) { const X = r2() * vp.width, Y = r2() * vp.height; let f = Math.exp((r2() - 0.5) * 0.6); const before = v.zoom; v = I.zoomAt(v, vp, X, Y, f); ops.push(['z', X, Y, before, v.zoom]); }
        else { const dx = (r2() - 0.5) * 200, dy = (r2() - 0.5) * 200; v = I.panBy(v, dx, dy); ops.push(['p', dx, dy]); }
      }
      // where does a fixed sheet point land vs. where it should (track one point exactly through the inverse ops)
      for (let i = ops.length - 1; i >= 0; i--) {
        const o = ops[i];
        if (o[0] === 'p') v = I.panBy(v, -o[1], -o[2]);
        else v = I.zoomAt(v, vp, o[1], o[2], o[3] / v.zoom);
      }
      const pts = [[0, 0], [14400, 10800], [7200, 5400], [20000, 20000]];
      let worst = 0;
      for (const [x, y] of pts) { const a = I.s2p(v0, vp, x, y), b = I.s2p(v, vp, x, y); worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1])); }
      res.backAndForth[rot] = { ops: 200000, zoomRatio: v.zoom / v0.zoom, dCx: v.cx - v0.cx, dCy: v.cy - v0.cy, worstScreenShiftCssPx: worst };
    }
    results[name] = res;
  }
  console.log(JSON.stringify(results, null, 1));
  fs.writeFileSync(path.join(__dirname, '..', 'results', 'b7-precision.json'), JSON.stringify(results, null, 1));
})();
