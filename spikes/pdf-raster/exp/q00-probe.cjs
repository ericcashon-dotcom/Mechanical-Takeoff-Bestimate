// Q0: what is this browser? Run: node exp/q00-probe.cjs
'use strict';
const { launch, saveJson } = require('../lib/browser.cjs');
(async () => {
  const out = {};
  for (const mode of ['shell', 'new']) {
    const b = await launch({ mode });
    try {
      await b.page.goto(b.base + '/web/blank.html');
      const info = await b.page.evaluate(async () => {
        const r = {};
        r.ua = navigator.userAgent; r.cores = navigator.hardwareConcurrency; r.dpr = devicePixelRatio;
        r.deviceMemory = navigator.deviceMemory;
        r.crossOriginIsolated = self.crossOriginIsolated;
        r.perfMemory = !!performance.memory; r.jsHeapLimitMB = performance.memory ? Math.round(performance.memory.jsHeapSizeLimit / 1048576) : null;
        r.offscreenCanvas = typeof OffscreenCanvas; r.imageDecoder = typeof ImageDecoder; r.gpu = typeof navigator.gpu;
        try { const c = document.createElement('canvas'); const gl = c.getContext('webgl'); const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
          r.webgl = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'no debug ext') : 'no webgl'; r.maxTex = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : null; } catch (e) { r.webgl = 'error ' + e.message; }
        const src = `self.onmessage = async () => { const r = {};
          r.offscreenCanvas = typeof OffscreenCanvas; r.imageDecoder = typeof ImageDecoder; r.perfMemory = !!performance.memory;
          r.fonts = typeof self.fonts; r.FontFace = typeof FontFace; r.nestedWorker = typeof Worker; r.createImageBitmap = typeof createImageBitmap;
          r.raf = typeof requestAnimationFrame; r.document = typeof document; r.dpr = typeof devicePixelRatio; r.Path2D = typeof Path2D; r.DOMMatrix = typeof DOMMatrix;
          r.ImageData = typeof ImageData; r.measureMem = typeof performance.measureUserAgentSpecificMemory;
          try { const c = new OffscreenCanvas(64, 64); const x = c.getContext('2d'); x.fillStyle = '#f00'; x.fillRect(0, 0, 64, 64); r.ctx2d = Array.from(x.getImageData(1, 1, 1, 1).data).join(','); const bl = await c.convertToBlob({ type: 'image/webp', quality: 0.8 }); r.webp = bl.type + ' ' + bl.size; const bl2 = await c.convertToBlob({ type: 'image/png' }); r.png = bl2.type + ' ' + bl2.size; } catch (e) { r.ctx2d = 'error ' + e.message; }
          postMessage(r); };`;
        const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        r.worker = await new Promise((res, rej) => { w.onmessage = (e) => res(e.data); w.onerror = (e) => rej(new Error(e.message)); w.postMessage(0); });
        w.terminate();
        return r;
      });
      const gpuPage = await b.context.newPage();
      let gpuText = '';
      try { await gpuPage.goto('chrome://gpu', { timeout: 15000 }); await gpuPage.waitForTimeout(1500);
        gpuText = await gpuPage.evaluate(() => { const el = document.querySelector('info-view'); const root = el && el.shadowRoot ? el.shadowRoot : document; return (root.textContent || document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 1500); });
      } catch (e) { gpuText = 'chrome://gpu unavailable: ' + String(e).slice(0, 120); }
      out[mode] = { version: b.version, pid: b.pid, mem: b.sampler && b.sampler.snapshot().per.map((p) => p.type + ':' + Math.round(p.rss / 1048576)), ...info, gpuFeatureStatus: gpuText };
    } finally { await b.close(); }
  }
  console.log(JSON.stringify(out, null, 1));
  saveJson('q00-probe.json', out);
})().catch((e) => { console.error(e); process.exit(1); });
