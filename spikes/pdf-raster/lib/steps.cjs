// A generic step runner body for timing experiments: one call = one step, so the Node side can
// sample process memory around each step. Runs in the raster context. Spike code.
'use strict';
const bodyStep = async (core, state, s) => {
  const t0 = performance.now();
  const r = { op: s.op };
  const centre = (W, H, w, h) => [Math.max(0, Math.floor((W - w) / 2 / 512) * 512), Math.max(0, Math.floor((H - h) / 2 / 512) * 512)];
  if (s.op === 'init') { Object.assign(r, await core.init(s.init || {})); }
  else if (s.op === 'open') {
    const src = s.data ? { data: s.data } : { url: s.url || ('/fx/' + s.name) };
    state.d = await core.openDoc(src, s.extra || {});
    r.openMs = state.d.openMs; r.numPages = state.d.doc.numPages;
    const a = performance.now();
    state.page = await state.d.doc.getPage(s.pageNumber || 1);
    r.getPageMs = performance.now() - a;
    r.view = state.page.view; r.rotate = state.page.rotate; r.userUnit = state.page.userUnit;
  } else if (s.op === 'oplist') {
    const ol = await state.page.getOperatorList();
    r.ops = ol.fnArray.length;
  } else if (s.op === 'fit') {            // whole page fitted into `px` on its long side (thumbnail / overview)
    const pw = (state.page.rotate % 180 ? state.page.view[3] - state.page.view[1] : state.page.view[2] - state.page.view[0]) * state.page.userUnit;
    const ph = (state.page.rotate % 180 ? state.page.view[2] - state.page.view[0] : state.page.view[3] - state.page.view[1]) * state.page.userUnit;
    const scale = s.px / Math.max(pw, ph);
    const ls = core.levelSize(state.page, scale);
    const c = await core.renderRegion(state.page, { scale, w: ls.width, h: ls.height });
    r.renderMs = performance.now() - t0; r.w = ls.width; r.h = ls.height; r.workerRendered = c.__workerRendered;
    if (s.type) { const a = performance.now(); const blob = await core.encode(c, s.type, s.quality); r.encodeMs = performance.now() - a; r.bytes = blob.size; }
    if (s.thumbFrom) {                    // derive a small thumbnail from this canvas by drawImage
      const a = performance.now();
      const k = s.thumbFrom / Math.max(ls.width, ls.height);
      const t = new OffscreenCanvas(Math.round(ls.width * k), Math.round(ls.height * k));
      const tc = t.getContext('2d'); tc.imageSmoothingQuality = 'high'; tc.drawImage(c, 0, 0, t.width, t.height);
      const blob = await core.encode(t, s.type || 'image/png', s.quality); r.thumbFromOverviewMs = performance.now() - a; r.thumbBytes = blob.size;
    }
    core.releaseCanvas(c);
  } else if (s.op === 'region') {         // w x h region at `scale`, centred unless x,y given
    const ls = core.levelSize(state.page, s.scale);
    const w = Math.min(s.w, ls.width), h = Math.min(s.h, ls.height);
    const [cx, cy] = centre(ls.width, ls.height, w, h);
    const x = s.x ?? cx, y = s.y ?? cy;
    const c = await core.renderRegion(state.page, { scale: s.scale, x, y, w, h, method: s.method });
    r.renderMs = performance.now() - t0; r.x = x; r.y = y; r.w = w; r.h = h; r.level = [ls.width, ls.height]; r.workerRendered = c.__workerRendered;
    if (s.check) { const d = c.getContext('2d').getImageData(0, 0, w, h).data; let dark = 0, a0 = 255; for (let i = 0; i < d.length; i += 4) { if (d[i] < 128) dark++; if (d[i + 3] < a0) a0 = d[i + 3]; } r.darkShare = dark / (w * h); r.minAlpha = a0; }
    if (s.type) { const a = performance.now(); const blob = await core.encode(c, s.type, s.quality); r.encodeMs = performance.now() - a; r.bytes = blob.size; }
    core.releaseCanvas(c);
  } else if (s.op === 'tile') {
    const st = s.block ? await core.tilePageBlocks(state.page, s) : await core.tilePage(state.page, s);
    delete st.blobs; Object.assign(r, st);
  } else if (s.op === 'cleanup') { r.cleaned = state.page.cleanup(); }
  else if (s.op === 'close') { if (state.d) { await state.d.close(); state.d = null; state.page = null; } }
  else if (s.op === 'gc') { if (self.gc) self.gc(); r.gc = !!self.gc; }
  else throw new Error('unknown step ' + s.op);
  r.ms = performance.now() - t0;
  r.heapMB = core.jsHeapMB();
  return r;
};
module.exports = { bodyStep };
