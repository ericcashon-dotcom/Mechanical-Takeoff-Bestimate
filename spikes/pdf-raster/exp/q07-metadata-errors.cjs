// Q7: metadata (page count, labels, sizes, /Rotate, UserUnit) and exactly what pdf.js throws for bad inputs.
// Runs inside the raster worker (w1). Each case also renders page 1 at 36 dpi and reports dark-pixel share,
// so a "silently blank" result is visible. Run: node exp/q07-metadata-errors.cjs
'use strict';
const { openHarness } = require('../lib/harness.cjs');
const { saveJson } = require('../lib/browser.cjs');

const body = async (core, state, a) => {
  if (!core.lib()) await core.init({ parse: 'worker' });
  const out = { url: a.url, password: a.password || null };
  const t0 = performance.now();
  let d;
  try {
    d = await core.openDoc({ url: a.url }, a.password ? { password: a.password } : {});
  } catch (e) { out.openError = core.errInfo(e); out.ms = Math.round(performance.now() - t0); return out; }
  try {
    const doc = d.doc;
    out.ms = Math.round(performance.now() - t0);
    out.numPages = doc.numPages;
    out.labels = await doc.getPageLabels();
    try { const md = await doc.getMetadata(); out.encrypted = md.info && md.info.EncryptFilterName ? md.info.EncryptFilterName : null; out.pdfVersion = md.info && md.info.PDFFormatVersion; out.isLinearized = md.info && md.info.IsLinearized; } catch (e) { out.metaError = core.errInfo(e); }
    try { out.permissions = await doc.getPermissions(); } catch (e) { out.permError = core.errInfo(e); }
    out.pages = [];
    for (let i = 1; i <= Math.min(doc.numPages, 12); i++) {
      const p = await doc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      const rec = { n: i, view: p.view, rotate: p.rotate, userUnit: p.userUnit, viewportPt: [+vp.width.toFixed(2), +vp.height.toFixed(2)], inches: [+(vp.width / 72).toFixed(2), +(vp.height / 72).toFixed(2)] };
      if (i <= 3) {
        try {
          const s = 36 / 72; const ls = core.levelSize(p, s);
          const c = await core.renderRegion(p, { scale: s, w: ls.width, h: ls.height });
          const g = core.grayWindow(c.getContext('2d'), 0, 0, c.width, c.height); let dk = 0; for (const v of g) if (v < 128) dk++;
          rec.render36 = [c.width, c.height]; rec.darkShare = +(dk / g.length).toFixed(4);
          core.releaseCanvas(c);
        } catch (e) { rec.renderError = core.errInfo(e); }
      }
      out.pages.push(rec);
    }
  } finally { await d.close(); }
  return out;
};

(async () => {
  const cases = [
    ['/fx/encrypted-user.pdf'], ['/fx/encrypted-user.pdf', 'wrong'], ['/fx/encrypted-user.pdf', 'test'],
    ['/fx/encrypted-user-aes256.pdf'], ['/fx/encrypted-user-aes256.pdf', 'test'],
    ['/fx/encrypted-owner.pdf'], ['/fx/encrypted-owner-rc4.pdf'], ['/fx/encrypted-owner-aes256.pdf'],
    ['/fx/truncated.pdf'], ['/fx/not-a-pdf.pdf'], ['/fx/blank-page.pdf'], ['/fx/does-not-exist.pdf'],
    ['/fx/set-12-sheets.pdf'], ['/fx/mixed-orientation.pdf'], ['/fx/plan-rotate-flag.pdf'], ['/tmp/gen/asset-probe.pdf'], ['/tmp/gen/empty.pdf'],
  ];
  require('fs').writeFileSync(require('path').join(__dirname, '..', 'tmp', 'gen', 'empty.pdf'), '');
  const b = await openHarness({ mode: 'new' });
  const out = [];
  try {
    await b.startWorker('w1');
    for (const [url, password] of cases) {
      let r;
      try { r = await Promise.race([b.inWorker(body, { url, password }, 'w1'), new Promise((_, rej) => setTimeout(() => rej(new Error('TIMEOUT 30 s')), 30000))]); }
      catch (e) { r = { url, password, harnessError: String(e).slice(0, 300) }; }
      out.push(r);
      console.log(JSON.stringify(r));
    }
  } finally { out.console = b.consoleLog.slice(0, 40); console.log('console', JSON.stringify([...new Set(b.consoleLog.map((l) => l.slice(0, 200)))].slice(0, 30))); await b.close(); }
  saveJson('q07-metadata-errors.json', { cases: out, console: out.console });
})().catch((e) => { console.error(e); process.exit(1); });
