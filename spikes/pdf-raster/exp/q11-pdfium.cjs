// Q11 (brief): @hyzyla/pdfium 3.0.1 (PDFium compiled to WebAssembly), whole page at 300 dpi, Gray, in Node 22.
// The wrapper exposes whole-page render only (no clip/region parameter in page.types.d.ts), so this is
// whole-page time and memory, compared with pdf.js whole-page numbers measured elsewhere. 3 runs each.
'use strict';
const fs = require('fs');
const path = require('path');
const { PDFiumLibrary } = require('@hyzyla/pdfium');
const FIX = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'generated');
(async () => {
  const lib = await PDFiumLibrary.init();
  const out = {};
  for (const name of ['plan-arch-d-g4.pdf', 'plan-arch-d-jpeg.pdf', 'plan-jbig2.pdf', 'plan-jpx.pdf', 'vector-cad.pdf', 'plan-arch-e-g4.pdf', 'plan-arch-e-400dpi-jpeg.pdf']) {
    const buf = fs.readFileSync(path.join(FIX, name));
    const rs = [];
    for (let rep = 0; rep < 3; rep++) {
      const t0 = performance.now();
      const doc = await lib.loadDocument(buf);
      const page = doc.getPage(0);
      const t1 = performance.now();
      let r, err = null;
      try { r = await page.render({ scale: 300 / 72, colorSpace: 'Gray' }); } catch (e) { err = String(e.message || e).slice(0, 200); }
      const t2 = performance.now();
      let dark = 0; if (r) for (let i = 0; i < r.data.length; i += 97) if (r.data[i] < 128) dark++;
      rs.push({ openMs: Math.round(t1 - t0), renderMs: Math.round(t2 - t1), w: r && r.width, h: r && r.height, darkShareSampled: r && +(dark / (r.data.length / 97)).toFixed(4), err, rssMB: Math.round(process.memoryUsage().rss / 1048576) });
      page.close(); doc.destroy();
    }
    out[name] = rs;
    console.log(name, JSON.stringify(rs));
  }
  lib.destroy();
  fs.writeFileSync(path.join(__dirname, '..', 'results', 'q11-pdfium.json'), JSON.stringify(out, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
