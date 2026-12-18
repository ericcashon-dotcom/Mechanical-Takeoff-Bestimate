// Q1: which pdfjs-dist asset folders must ship, and what breaks when each is missing.
// The server answers 404 for a withheld folder (= folder not shipped while the URL option still points at it);
// 'omit' scenarios do not pass the URL option at all (= developer forgot the option).
// Every render is compared pixel-for-pixel with the 'full' render of the same fixture.
// Run: node exp/q01-assets.cjs [where=w1|main]
'use strict';
const crypto = require('crypto');
const { openHarness } = require('../lib/harness.cjs');
const { saveJson } = require('../lib/browser.cjs');

const FIXTURES = [['/fx/vector-cad.pdf', 72], ['/fx/plan-jbig2.pdf', 72], ['/fx/plan-jpx.pdf', 72], ['/fx/plan-arch-d-jpeg.pdf', 72], ['/fx/plan-arch-d-g4.pdf', 72], ['/tmp/gen/asset-probe.pdf', 150]];
const SCEN = {
  full: {},
  denyCmaps: { deny: [/^\/pdfjs\/cmaps\//] },
  denyStandardFonts: { deny: [/^\/pdfjs\/standard_fonts\//] },
  denyWasm: { deny: [/^\/pdfjs\/wasm\//] },
  denyWasmBinariesOnly: { deny: [/^\/pdfjs\/wasm\/.*\.wasm$/] },
  denyIccs: { deny: [/^\/pdfjs\/iccs\//] },
  denyAllFour: { deny: [/^\/pdfjs\/(cmaps|standard_fonts|wasm|iccs)\//] },
  omitAllUrls: { assets: { cmaps: false, fonts: false, wasm: false, icc: false } },
  useWasmFalse: { extra: { useWasm: false } },
  noSystemFonts: { extra: { useSystemFonts: false } },
  noSystemFontsDenyStd: { extra: { useSystemFonts: false }, deny: [/^\/pdfjs\/standard_fonts\//] },
  denyParseWorkerScript: { deny: [/^\/pdfjs\/build\/pdf\.worker\.mjs$/] },
};

const body = async (core, state, a) => {
  if (!core.lib()) await core.init(a.init);
  const out = [];
  for (const [url, dpi] of a.fixtures) {
    const r = { url };
    try {
      const d = await core.openDoc({ url }, a.extra || {});
      const page = await d.doc.getPage(1);
      const s = dpi / 72; const ls = core.levelSize(page, s);
      const t0 = performance.now();
      const c = await core.renderRegion(page, { scale: s, w: ls.width, h: ls.height });
      r.ms = Math.round(performance.now() - t0);
      const g = core.grayWindow(c.getContext('2d'), 0, 0, c.width, c.height);
      r.size = [c.width, c.height];
      let dark = 0; for (const v of g) if (v < 128) dark++; r.dark = dark;
      r.gray = core.b64(g);
      core.releaseCanvas(c);
      await d.close();
    } catch (e) { r.error = core.errInfo(e); }
    out.push(r);
  }
  return out;
};

(async () => {
  const where = process.argv[2] || 'w1';
  const out = { where, scenarios: {} };
  const ref = {};
  for (const [name, sc] of Object.entries(SCEN)) {
    const b = await openHarness({ mode: 'new', serverOpts: { deny: sc.deny || [] } });
    const rec = { fixtures: [] };
    try {
      if (where !== 'main') await b.startWorker(where);
      const init = { parse: 'worker', ...(sc.assets ? { assets: sc.assets } : {}) };
      const t0 = Date.now();
      const res = await Promise.race([b.where(where, body, { init, fixtures: FIXTURES, extra: sc.extra }), new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT 60 s (no answer)')), 60000))]);
      rec.ms = Date.now() - t0;
      for (const r of res) {
        const f = { url: r.url, ms: r.ms, size: r.size, dark: r.dark, error: r.error };
        if (r.gray) {
          const buf = Buffer.from(r.gray, 'base64');
          f.hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10);
          if (name === 'full') ref[r.url] = buf;
          else if (ref[r.url]) { let d = 0, m = 0; const A = ref[r.url]; if (A.length !== buf.length) f.vsFull = 'size differs'; else { for (let i = 0; i < A.length; i++) { const x = Math.abs(A[i] - buf[i]); if (x) { d++; if (x > m) m = x; } } f.vsFull = { diffPixels: d, maxDiff: m }; } }
        }
        rec.fixtures.push(f);
      }
    } catch (e) { rec.error = String(e).slice(0, 400); }
    rec.assetRequests = [...new Set(b.server.log.filter((l) => /^\/pdfjs\/(cmaps|standard_fonts|wasm|iccs|build)\//.test(l.path)).map((l) => `${l.path} ${l.status}`))];
    rec.console = [...new Set(b.consoleLog.filter((l) => !/favicon/.test(l)).map((l) => l.slice(0, 260)))].slice(0, 25);
    await b.close();
    out.scenarios[name] = rec;
    console.log(`\n## ${name}` + (rec.error ? ' ERROR ' + rec.error : ''));
    for (const f of rec.fixtures) console.log(`  ${f.url.padEnd(28)} ${f.error ? 'THROWS ' + JSON.stringify(f.error) : `${f.size} ${f.ms} ms dark ${f.dark} ${f.vsFull ? 'vsFull ' + JSON.stringify(f.vsFull) : ''}`}`);
    console.log('  requests:', rec.assetRequests.filter((r) => !/build\/pdf\.mjs/.test(r)).join(', '));
    console.log('  console:', JSON.stringify(rec.console.slice(0, 10)));
  }
  saveJson(`q01-assets-${where}.json`, out);
})().catch((e) => { console.error(e); process.exit(1); });
