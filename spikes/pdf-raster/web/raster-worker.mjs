// raster-worker.mjs — a dedicated module worker that hosts the WHOLE of pdf.js's display layer
// (pdf.mjs) and renders onto OffscreenCanvas. Spike code.
//
// Protocol: { id, op: 'run', src, args }  ->  { id, ok: true, result } | { id, ok: false, error }
// `src` is the source of an async function (core, state, args) => result, the same form the
// main-thread harness accepts, so one experiment body runs in either place.
//
// Messages that carry `targetName` belong to pdf.js itself (when pdf.worker.mjs is imported in
// this thread for same-thread parsing it attaches its own listener to `self`), so they are
// ignored here.
import * as core from './raster-core.mjs';

const state = {};
self.addEventListener('message', async (ev) => {
  const m = ev.data;
  if (!m || m.targetName !== undefined || m.op !== 'run') return;
  try {
    const fn = (0, eval)('(' + m.src + ')');
    const result = await fn(core, state, m.args);
    const transfer = [];
    if (result && result.__transfer) { transfer.push(...result.__transfer); delete result.__transfer; }
    self.postMessage({ id: m.id, ok: true, result }, transfer);
  } catch (e) {
    self.postMessage({ id: m.id, ok: false, error: { name: e && e.name, message: String(e && e.message), stack: String(e && e.stack).slice(0, 1500) } });
  }
});
self.postMessage({ hello: 'raster-worker' });
