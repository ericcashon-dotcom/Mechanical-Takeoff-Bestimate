// Function bodies that run in the raster context (main thread or raster worker) through
// harness run()/runIn(). Each is `async (core, state, args) => result`. Spike code.
'use strict';
// --- bodies that run in the raster context (worker or main) ---------------------------------
const bodyOpen = async (core, state, a) => {
  if (!core.lib()) await core.init(a.init);
  if (state.d) { await state.d.close(); state.d = null; }
  state.d = await core.openDoc({ url: '/fx/' + a.name }, a.extra || {});
  state.page = await state.d.doc.getPage(a.pageNumber || 1);
  const p = state.page;
  return { numPages: state.d.doc.numPages, rotate: p.rotate, view: p.view, userUnit: p.userUnit };
};
// whole page on ONE canvas at `scale`; returns grey windows around the given points
const bodyWhole = async (core, state, a) => {
  const ls = core.levelSize(state.page, a.scale);
  if (state.whole) core.releaseCanvas(state.whole);
  const t0 = performance.now();
  state.whole = await core.renderRegion(state.page, { scale: a.scale, w: ls.width, h: ls.height });
  const ms = performance.now() - t0;
  const ctx = state.whole.getContext('2d');
  const n = 2 * a.half + 1;
  const wins = (a.points || []).map(([x, y]) => {
    const x0 = Math.floor(x) - a.half, y0 = Math.floor(y) - a.half;
    return [x0, y0, core.b64(core.grayWindow(ctx, x0, y0, n, n))];
  });
  const alpha = ctx.getImageData(ls.width >> 1, ls.height >> 1, 1, 1).data[3];
  return { ...ls, ms, wins, alpha };
};
// tile the page, keep the encoded tiles in state
const bodyTile = async (core, state, a) => {
  const st = await core.tilePage(state.page, { scale: a.scale, tile: a.tile, type: 'image/png', method: a.method, keep: true });
  state.tiles = new Map(st.blobs.map(([tx, ty, blob]) => [tx + ',' + ty, blob]));
  state.tileMeta = { W: st.W, H: st.H, tile: a.tile };
  delete st.blobs;
  return st;
};
// grey windows around points, composed from the ENCODED tiles (decode PNG -> draw -> read)
const bodyWindowsFromTiles = async (core, state, a) => {
  const { W, H, tile } = state.tileMeta;
  const n = 2 * a.half + 1;
  const c = new OffscreenCanvas(n, n); const ctx = c.getContext('2d', { willReadFrequently: true });
  const cache = new Map();
  const bmp = async (key) => { if (!cache.has(key)) cache.set(key, await createImageBitmap(state.tiles.get(key))); return cache.get(key); };
  const out = []; let straddle = 0;
  for (const [x, y] of a.points) {
    const x0 = Math.floor(x) - a.half, y0 = Math.floor(y) - a.half;
    ctx.fillStyle = '#f0f'; ctx.fillRect(0, 0, n, n);
    const tx0 = Math.floor(x0 / tile), tx1 = Math.floor((x0 + n - 1) / tile), ty0 = Math.floor(y0 / tile), ty1 = Math.floor((y0 + n - 1) / tile);
    if (tx0 !== tx1 || ty0 !== ty1) straddle++;
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      if (!state.tiles.has(tx + ',' + ty)) continue;
      ctx.drawImage(await bmp(tx + ',' + ty), tx * tile - x0, ty * tile - y0);
    }
    out.push([x0, y0, core.b64(core.grayWindow(ctx, 0, 0, n, n))]);
  }
  for (const b of cache.values()) b.close();
  return { wins: out, straddle, W, H };
};
// every pixel of every decoded tile against the same rectangle of the whole-page canvas
const bodyCompare = async (core, state, a) => {
  const { W, H, tile } = state.tileMeta;
  const whole = state.whole.getContext('2d');
  const c = new OffscreenCanvas(tile, tile); const ctx = c.getContext('2d', { willReadFrequently: true });
  let diffPixels = 0, maxDiff = 0, tilesWithDiff = 0, pixels = 0; const examples = [];
  let edgeDiff = 0;
  for (const [key, blob] of state.tiles) {
    const [tx, ty] = key.split(',').map(Number);
    const bm = await createImageBitmap(blob);
    const w = bm.width, h = bm.height;
    ctx.clearRect(0, 0, tile, tile); ctx.drawImage(bm, 0, 0); bm.close();
    const A = ctx.getImageData(0, 0, w, h).data, B = whole.getImageData(tx * tile, ty * tile, w, h).data;
    let d = 0;
    for (let i = 0; i < A.length; i += 4) {
      const m = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]), Math.abs(A[i + 3] - B[i + 3]));
      if (m) { d++; if (m > maxDiff) maxDiff = m; const px = (i / 4) % w, py = Math.floor(i / 4 / w); if (px < 2 || py < 2 || px >= w - 2 || py >= h - 2) edgeDiff++; if (examples.length < 6) examples.push([tx, ty, px, py, m]); }
    }
    pixels += w * h; diffPixels += d; if (d) tilesWithDiff++;
  }
  return { tiles: state.tiles.size, pixels, diffPixels, maxDiff, tilesWithDiff, edgeDiff, examples, wholeW: state.whole.width, wholeH: state.whole.height, W, H };
};
// random rectangles at the whole canvas's scale, compared pixel by pixel with the whole canvas
const bodyRandomRects = async (core, state, a) => {
  const whole = state.whole.getContext('2d');
  const W = state.whole.width, H = state.whole.height;
  let seed = a.seed; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let diffPixels = 0, maxDiff = 0, pixels = 0; const bad = [];
  for (let k = 0; k < a.count; k++) {
    const w = 64 + Math.floor(rnd() * 1400), h = 64 + Math.floor(rnd() * 1400);
    const x = Math.floor(rnd() * (W - w)), y = Math.floor(rnd() * (H - h));
    const c = await core.renderRegion(state.page, { scale: a.scale, x, y, w, h, method: a.method });
    const A = c.getContext('2d').getImageData(0, 0, w, h).data, B = whole.getImageData(x, y, w, h).data;
    let d = 0;
    for (let i = 0; i < A.length; i += 4) { const m = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2])); if (m) { d++; if (m > maxDiff) maxDiff = m; } }
    pixels += w * h; diffPixels += d; if (d && bad.length < 5) bad.push([x, y, w, h, d]);
    core.releaseCanvas(c);
  }
  return { count: a.count, pixels, diffPixels, maxDiff, bad };
};
const bodyClose = async (core, state) => { if (state.whole) { core.releaseCanvas(state.whole); state.whole = null; } state.tiles = null; if (state.d) { await state.d.close(); state.d = null; } return true; };


module.exports = { bodyOpen, bodyWhole, bodyTile, bodyWindowsFromTiles, bodyCompare, bodyRandomRects, bodyClose };
