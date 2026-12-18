// COPY of spikes/canvas-viewer/web/viewer.js for the Stage 1a gate (docs/PLAN.md, "Gate
// before 1b"): the viewer the spike measured, so that [CV B4, B6, B7] are repeated on the
// same code inside the pinned Electron. Do not develop it: the product's engine is
// src/engine, written in Stage 1b. Changed against the spike's file, and nothing else:
//   - tiles come from a function handed to boot() (the gate gives the tiles its pdf.js
//     raster worker made) instead of being fetched as files made by PyMuPDF;
//   - boot() takes the pyramid description instead of fetching info.json.
//
// Canvas viewer spike: tile pyramid + view transform + geometry overlay + input.
// Not product code. Everything is configurable from the URL query so the Playwright
// benches can switch one design choice at a time. View convention copied from
// src/core/view.ts: view = { zoom, rotation, cx, cy }, screen = R·(sheet − c)·zoom + (W/2, H/2).
import { makeGeometry, Grid } from './geom.js';

const Q = new URLSearchParams(location.search);
const opt = (k, d) => (Q.has(k) ? Q.get(k) : d);
export const cfg = {
  mode: opt('mode', 'layered'),            // single | layered
  decode: opt('decode', 'bitmap'),         // bitmap | img | img-nodecode
  bitmapOpts: JSON.parse(opt('bmo', '{}')), // createImageBitmap options
  budgetMB: Number(opt('budget', 192)),
  conc: Number(opt('conc', 6)),
  delay: Number(opt('delay', 0)),
  tiles: opt('tiles', 'e-box'),
  n: Number(opt('n', 5000)),
  cull: opt('cull', '1') === '1',
  batch: opt('batch', '1') === '1',
  labels: opt('labels', 'zoomgate'),       // every | cache | zoomgate | off
  labelMin: Number(opt('labelMin', 0.25)),  // zoomgate: labels only at zoom >= this (CSS px per sheet px)
  dprMode: opt('dpr', 'exact'),            // none | round | exact
  snap: opt('snap', '1') === '1',          // snap tile edges to device pixels
  smooth: opt('smooth', 'auto'),           // auto | off | low | medium | high
  levelBias: Number(opt('levelBias', 0)),  // +1 = one level coarser than needed
  cancel: opt('cancel', '1') === '1',
  prefetch: Number(opt('prefetch', 0)),
  geomInJS: opt('geomInJS', '1') === '1',  // transform vertices in JS (1) or with ctx.setTransform (0)
  top: Number(opt('top', 0)),
  dash: opt('dash', '1') === '1',          // 0 = draw every style solid
  lw: Number(opt('lw', 2)),                // line width, CSS px
  lwz: Number(opt('lwz', 0)),              // below this zoom, stroke geometry at exactly 1 device px (hairline fast path)
  defer: Number(opt('defer', 0)),          // >0: while the view moves, CSS-transform the last geometry raster; real redraw at most every `defer` ms and when motion stops
};

// ---------------------------------------------------------------- transform
const R = { 0: [1, 0, 0, 1], 90: [0, 1, -1, 0], 180: [-1, 0, 0, -1], 270: [0, -1, 1, 0] }; // [a,b,c,d]: X=a·x+c·y, Y=b·x+d·y
export function sheetToScreen(v, vp, x, y) {
  const [a, b, c, d] = R[v.rotation]; const dx = x - v.cx, dy = y - v.cy;
  return [(a * dx + c * dy) * v.zoom + vp.width / 2, (b * dx + d * dy) * v.zoom + vp.height / 2];
}
export function screenToSheet(v, vp, X, Y) {
  const [a, b, c, d] = R[v.rotation]; const sx = (X - vp.width / 2) / v.zoom, sy = (Y - vp.height / 2) / v.zoom;
  return [a * sx + b * sy + v.cx, c * sx + d * sy + v.cy]; // R⁻¹ = Rᵀ
}
export function zoomAt(v, vp, X, Y, f, min = 0.02, max = 16) {
  const z = Math.min(Math.max(v.zoom * f, min), max);
  if (z === v.zoom) return v;
  const [sx, sy] = screenToSheet(v, vp, X, Y); const k = v.zoom / z;
  return { zoom: z, rotation: v.rotation, cx: sx + (v.cx - sx) * k, cy: sy + (v.cy - sy) * k };
}
export function panBy(v, dX, dY) {
  const [a, b, c, d] = R[v.rotation]; const ux = dX / v.zoom, uy = dY / v.zoom;
  return { ...v, cx: v.cx - (a * ux + b * uy), cy: v.cy - (c * ux + d * uy) };
}
export function rotateBy(v, q) { return { ...v, rotation: (((v.rotation + 90 * q) % 360) + 360) % 360 }; }
function visibleBounds(v, vp) {
  const pts = [[0, 0], [vp.width, 0], [0, vp.height], [vp.width, vp.height]].map(([X, Y]) => screenToSheet(v, vp, X, Y));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

// ---------------------------------------------------------------- stats
export const stats = {
  frames: 0, renderMs: [], tileDraws: 0, fallbackDraws: 0, blankTiles: 0,
  req: 0, done: 0, aborted: 0, wasted: 0, decodeMs: [], loadMs: [], evicted: 0,
  pointermoves: 0, coalesced: 0, rawupdates: 0, wheels: 0, ctrlWheels: 0, wheelDefaultPrevented: 0,
  lastWheel: null, captureMovesOutside: 0, ups: 0, keySpaceRepeats: 0, autoscrollSuppressed: 0,
};

// ---------------------------------------------------------------- DOM / canvases
const host = document.getElementById('host');
host.style.top = cfg.top + 'px';
const layerNames = cfg.mode === 'single' ? ['all'] : ['tiles', 'geom', 'overlay'];
const layers = {};
for (const name of layerNames) {
  const c = document.createElement('canvas'); c.className = 'layer'; c.dataset.layer = name; host.appendChild(c);
  layers[name] = { canvas: c, ctx: c.getContext('2d', { alpha: name !== 'tiles' && name !== 'all' }) };
}
const vp = { width: 0, height: 0 };
const scale = { x: 1, y: 1 }; // device (backing) px per CSS px, per axis
let devBox = null;
function applySize() {
  const r = host.getBoundingClientRect();
  vp.width = r.width; vp.height = r.height;
  const dpr = window.devicePixelRatio;
  let bw, bh;
  if (cfg.dprMode === 'none') { bw = Math.round(vp.width); bh = Math.round(vp.height); }
  else if (cfg.dprMode === 'round') { bw = Math.round(vp.width * dpr); bh = Math.round(vp.height * dpr); }
  else { bw = devBox ? devBox.w : Math.round(vp.width * dpr); bh = devBox ? devBox.h : Math.round(vp.height * dpr); }
  for (const L of Object.values(layers)) { if (L.canvas.width !== bw) L.canvas.width = bw; if (L.canvas.height !== bh) L.canvas.height = bh; }
  scale.x = bw / vp.width; scale.y = bh / vp.height;
  labelCache.clear();
  markDirty('tiles', 'geom', 'overlay');
}
const ro = new ResizeObserver((entries) => {
  for (const e of entries) {
    const d = e.devicePixelContentBoxSize && e.devicePixelContentBoxSize[0];
    devBox = d ? { w: d.inlineSize, h: d.blockSize } : null;
  }
  applySize();
});
try { ro.observe(host, { box: 'device-pixel-content-box' }); } catch { ro.observe(host); }
// a DPR change (window dragged to another monitor, Windows scale changed) needs a re-check
function watchDpr() { matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { applySize(); watchDpr(); }, { once: true }); }
watchDpr();

// ---------------------------------------------------------------- tiles
let info = null;
const TILE = 512;
class Lru {
  constructor(budget) { this.map = new Map(); this.bytes = 0; this.budget = budget; this.pinned = new Set(); this.peakBytes = 0; }
  get(k) { const e = this.map.get(k); if (e) { this.map.delete(k); this.map.set(k, e); } return e; }
  peek(k) { return this.map.get(k); }
  set(k, e) { this.map.set(k, e); this.bytes += e.bytes; this.peakBytes = Math.max(this.peakBytes, this.bytes); }
  evict(inUse) {
    for (const [k, e] of this.map) {
      if (this.bytes <= this.budget) break;
      if (this.pinned.has(k) || inUse.has(k)) continue;
      this.map.delete(k); this.bytes -= e.bytes; stats.evicted++;
      if (e.src.close) e.src.close(); else e.src.src = '';
    }
  }
}
export const cache = new Lru(cfg.budgetMB * 1024 * 1024);
const inflight = new Map(); // key -> { abort }
let wanted = [];
const key = (l, c, r) => `${l}/${c}_${r}`;
let tileSource = null; // (level, col, row) => Promise<Blob>, set by boot()
function levelSize(l) { return info.levels[l]; }

async function loadTile(l, c, r) {
  const k = key(l, c, r); const ac = new AbortController(); let img = null;
  const job = { abort: () => { ac.abort(); if (img) img.src = ''; } };
  inflight.set(k, job); stats.req++;
  const t0 = performance.now();
  try {
    let src, w, h;
    if (cfg.decode === 'bitmap') {
      const blob = await tileSource(l, c, r);
      if (ac.signal.aborted) throw new DOMException('aborted', 'AbortError');
      const t1 = performance.now();
      src = await createImageBitmap(blob, cfg.bitmapOpts);
      stats.decodeMs.push(performance.now() - t1);
      w = src.width; h = src.height;
    } else {
      img = new Image(); img.decoding = 'async';
      const p = new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      img.src = URL.createObjectURL(await tileSource(l, c, r));
      if (cfg.decode === 'img') { await img.decode(); } else { await p; }
      src = img; w = img.naturalWidth; h = img.naturalHeight;
    }
    if (ac.signal.aborted) { if (src.close) src.close(); throw new DOMException('aborted', 'AbortError'); }
    stats.loadMs.push(performance.now() - t0);
    cache.set(k, { src, bytes: w * h * 4, w, h });
    stats.done++;
    if (!wanted.some((t) => t.k === k)) stats.wasted++;
    markDirty('tiles');
  } catch (e) {
    if (ac.signal.aborted || e.name === 'AbortError' || e.type === 'error') stats.aborted++; else console.error(e);
  } finally { inflight.delete(k); pump(); }
}
function pump() {
  for (const t of wanted) {
    if (inflight.size >= cfg.conc) break;
    if (!cache.peek(t.k) && !inflight.has(t.k)) loadTile(t.l, t.c, t.r);
  }
}
function chooseLevel(zoomDevice) {
  const l = Math.floor(Math.log2(1 / zoomDevice) + 1e-9) + cfg.levelBias;
  return Math.min(Math.max(l, 0), info.maxLevel);
}
function tilesFor(l, b, margin) {
  const s = 2 ** l, L = levelSize(l), out = [];
  const c0 = Math.max(Math.floor(b.minX / s / TILE) - margin, 0), c1 = Math.min(Math.floor(b.maxX / s / TILE) + margin, L.cols - 1);
  const r0 = Math.max(Math.floor(b.minY / s / TILE) - margin, 0), r1 = Math.min(Math.floor(b.maxY / s / TILE) + margin, L.rows - 1);
  const mx = (b.minX + b.maxX) / 2 / s, my = (b.minY + b.maxY) / 2 / s;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push({ l, c, r, k: key(l, c, r), d: ((c + 0.5) * TILE - mx) ** 2 + ((r + 0.5) * TILE - my) ** 2 });
  return out.sort((p, q) => p.d - q.d);
}

// device-space matrix pieces
function devPoint(x, y) { const [X, Y] = sheetToScreen(view, vp, x, y); return [X * scale.x, Y * scale.y]; }
/** Draw src (sub-rect sx,sy,sw,sh) onto the sheet rect x0,y0..x1,y1, edges snapped to device pixels if cfg.snap. */
function drawSheetImage(ctx, src, sx, sy, sw, sh, x0, y0, x1, y1) {
  let [X0, Y0] = devPoint(x0, y0); let [X1, Y1] = devPoint(x1, y1);
  if (cfg.snap) { X0 = Math.round(X0); Y0 = Math.round(Y0); X1 = Math.round(X1); Y1 = Math.round(Y1); }
  const [a, b, c, d] = R[view.rotation];
  const W = (X1 - X0) * a + (Y1 - Y0) * b, H = (X1 - X0) * c + (Y1 - Y0) * d;
  if (W <= 0 || H <= 0) return;
  ctx.setTransform(a, b, c, d, X0, Y0);
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, W, H);
}
const usedThisFrame = new Set();
function drawTiles(ctx) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#6b6b6b'; ctx.fillRect(0, 0, cw, ch);
  if (!info) return;
  const zDev = view.zoom * Math.max(scale.x, scale.y);
  const l = chooseLevel(zDev);
  const b = visibleBounds(view, vp);
  const list = tilesFor(l, b, 0);
  // smoothing: off when magnifying level 0 past 100 % device (auto), else per cfg
  const mag = zDev * 2 ** l;
  if (cfg.smooth === 'off' || (cfg.smooth === 'auto' && mag > 1.0001 && l === 0 && zDev >= 2)) ctx.imageSmoothingEnabled = false;
  else { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = cfg.smooth === 'auto' ? 'low' : cfg.smooth; }
  usedThisFrame.clear();
  // white sheet under everything (so a missing tile with no ancestor shows white paper, never the void)
  for (const t of list) {
    const s = 2 ** l, L = levelSize(l);
    const tw = Math.min(TILE, L.width - t.c * TILE), th = Math.min(TILE, L.height - t.r * TILE);
    const x0 = t.c * TILE * s, y0 = t.r * TILE * s, x1 = Math.min(info.width, (t.c * TILE + tw) * s), y1 = Math.min(info.height, (t.r * TILE + th) * s);
    const e = cache.get(t.k);
    if (e) { usedThisFrame.add(t.k); drawSheetImage(ctx, e.src, 0, 0, tw, th, x0, y0, x1, y1); stats.tileDraws++; continue; }
    let drawn = false;
    for (let up = 1; l + up <= info.maxLevel && !drawn; up++) {
      const al = l + up, ac = t.c >> up, ar = t.r >> up, ak = key(al, ac, ar), ae = cache.get(ak);
      if (!ae) continue;
      const f = 2 ** up; // level-l px per level-al px
      const sx = (t.c * TILE) / f - ac * TILE, sy = (t.r * TILE) / f - ar * TILE;
      usedThisFrame.add(ak);
      drawSheetImage(ctx, ae.src, sx, sy, Math.min(tw / f, ae.w - sx), Math.min(th / f, ae.h - sy), x0, y0, x1, y1);
      stats.fallbackDraws++; drawn = true;
    }
    if (l > 0) { // finer children on top, if cached (after zooming out)
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const cl = l - 1, cc = t.c * 2 + dx, cr = t.r * 2 + dy, Lc = levelSize(cl);
        if (cc * TILE >= Lc.width || cr * TILE >= Lc.height) continue;
        const ce = cache.get(key(cl, cc, cr)); if (!ce) continue;
        const s2 = 2 ** cl; usedThisFrame.add(key(cl, cc, cr));
        drawSheetImage(ctx, ce.src, 0, 0, ce.w, ce.h, cc * TILE * s2, cr * TILE * s2, Math.min(info.width, (cc * TILE + ce.w) * s2), Math.min(info.height, (cr * TILE + ce.h) * s2));
        drawn = true;
      }
    }
    if (!drawn) stats.blankTiles++;
  }
  // loading: wanted = visible missing (+prefetch ring); cancel what is no longer wanted
  wanted = (cfg.prefetch ? tilesFor(l, b, cfg.prefetch) : list).filter((t) => !cache.peek(t.k));
  // the pinned coarsest level is the never-blank fallback: always wanted, never cancelled
  // (bug found in this spike: a resize-triggered frame during boot cancelled the pinned tile's load, leaving no fallback)
  for (const k of cache.pinned) if (!cache.peek(k)) { const [lv, cr] = k.split('/'); const [c, r] = cr.split('_').map(Number); wanted.unshift({ l: +lv, c, r, k, d: -1 }); }
  if (cfg.cancel) { const w = new Set(wanted.map((t) => t.k)); for (const [k, job] of inflight) if (!w.has(k) && !cache.pinned.has(k)) job.abort(); }
  pump();
  cache.evict(usedThisFrame);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---------------------------------------------------------------- geometry
export let geo = null, grid = null;
const ids = [];
const labelCache = new Map();
let groups = null;
function drawGeometry(ctx) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (!geo || !info) return;
  const polys = geo.polys;
  let list;
  if (cfg.cull) list = grid.query(visibleBounds(view, vp), polys, ids);
  else { if (ids.length !== polys.length) { ids.length = 0; for (let i = 0; i < polys.length; i++) ids.push(i); } list = ids; }
  const sc = scale.x;
  const [a, b, c, d] = R[view.rotation];
  const z = view.zoom, hx = vp.width / 2, hy = vp.height / 2, cx = view.cx, cy = view.cy;
  ctx.lineWidth = (cfg.lwz && view.zoom < cfg.lwz) ? 1 : cfg.lw * sc; ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';
  const addPath = cfg.geomInJS ? (p) => {
    const pts = p.pts;
    for (let k = 0; k < pts.length; k += 2) {
      const dx = pts[k] - cx, dy = pts[k + 1] - cy;
      const X = ((a * dx + c * dy) * z + hx) * sc, Y = ((b * dx + d * dy) * z + hy) * scale.y;
      if (k === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
    }
  } : (p) => { const pts = p.pts; ctx.moveTo(pts[0], pts[1]); for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1]); };
  const setXf = () => { if (!cfg.geomInJS) { ctx.setTransform(a * z * sc, b * z * scale.y, c * z * sc, d * z * scale.y, (hx - (a * cx + c * cy) * z) * sc, (hy - (b * cx + d * cy) * z) * scale.y); } };
  const strokeNow = () => { if (!cfg.geomInJS) ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.stroke(); };
  if (cfg.batch) {
    if (!groups) groups = Array.from({ length: geo.styles }, () => []);
    for (const g of groups) g.length = 0;
    for (const id of list) groups[polys[id].style].push(id);
    for (const g of groups) {
      if (!g.length) continue;
      const p0 = polys[g[0]];
      ctx.strokeStyle = p0.color; ctx.setLineDash(cfg.dash ? p0.dash.map((v) => v * sc) : []);
      setXf(); ctx.beginPath(); for (const id of g) addPath(polys[id]); strokeNow();
    }
  } else {
    for (const id of list) {
      const p = polys[id];
      ctx.strokeStyle = p.color; ctx.setLineDash(cfg.dash ? p.dash.map((v) => v * sc) : []);
      setXf(); ctx.beginPath(); addPath(p); strokeNow();
    }
  }
  ctx.setLineDash([]); ctx.setTransform(1, 0, 0, 1, 0, 0);
  // labels
  const mode = cfg.labels;
  if (mode === 'off' || (mode === 'zoomgate' && view.zoom < cfg.labelMin)) return;
  const fontPx = 12 * sc;
  ctx.font = `${fontPx}px sans-serif`; ctx.textBaseline = 'middle';
  for (const id of list) {
    const p = polys[id];
    const [X, Y] = devPoint(p.anchor[0], p.anchor[1]);
    if (X < -200 * sc || Y < -50 || X > ctx.canvas.width + 50 || Y > ctx.canvas.height + 50) continue;
    if (mode === 'cache') {
      let bm = labelCache.get(id);
      if (!bm) {
        const w = Math.ceil(ctx.measureText(p.label).width) + 4, h = Math.ceil(fontPx * 1.4);
        const oc = new OffscreenCanvas(w, h); const o = oc.getContext('2d');
        o.font = ctx.font; o.textBaseline = 'middle'; o.fillStyle = p.color; o.fillText(p.label, 2, h / 2);
        bm = oc.transferToImageBitmap(); labelCache.set(id, bm);
      }
      ctx.drawImage(bm, Math.round(X + 4 * sc), Math.round(Y - bm.height / 2));
    } else {
      ctx.fillStyle = p.color; ctx.fillText(p.label, X + 4 * sc, Y);
    }
  }
}

// ---------------------------------------------------------------- overlay (rubber band)
export const band = { active: false, ax: 0, ay: 0, mx: 0, my: 0 };
function ftIn(px) { const ft = px / 37.5; const f = Math.floor(ft); const inch = (ft - f) * 12; return `${f}'-${inch.toFixed(1)}"`; }
function drawOverlay(ctx) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (!band.active) return;
  const [AX, AY] = devPoint(band.ax, band.ay);
  const MX = band.mx * scale.x, MY = band.my * scale.y;
  ctx.lineWidth = 1.5 * scale.x; ctx.strokeStyle = '#e00'; ctx.setLineDash([8 * scale.x, 5 * scale.x]);
  ctx.beginPath(); ctx.moveTo(AX, AY); ctx.lineTo(MX, MY); ctx.stroke(); ctx.setLineDash([]);
  const [sx, sy] = screenToSheet(view, vp, band.mx, band.my);
  const txt = `${ftIn(Math.hypot(sx - band.ax, sy - band.ay))}  (demo scale)`;
  ctx.font = `${13 * scale.x}px sans-serif`; ctx.textBaseline = 'top';
  const w = ctx.measureText(txt).width;
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(MX + 12 * scale.x, MY + 12 * scale.y, w + 8 * scale.x, 18 * scale.y);
  ctx.fillStyle = '#000'; ctx.fillText(txt, MX + 16 * scale.x, MY + 14 * scale.y);
}

// ---------------------------------------------------------------- frame scheduling
export let view = { zoom: 0.1, rotation: 0, cx: 7200, cy: 5400 };
const dirty = { tiles: true, geom: true, overlay: true };
let geomView = null, geomAt = 0, settleTimer = 0; // view and time of the last real geometry raster (defer mode)
stats.geomRedraws = 0; stats.geomCssMoves = 0;
/** CSS matrix mapping the screen as rendered for view a onto the screen for view b (same rotation). */
function cssFromTo(a, b) {
  const P = [[0, 0], [100, 0], [0, 100]].map(([X, Y]) => sheetToScreen(b, vp, ...screenToSheet(a, vp, X, Y)));
  const m11 = (P[1][0] - P[0][0]) / 100, m12 = (P[1][1] - P[0][1]) / 100, m21 = (P[2][0] - P[0][0]) / 100, m22 = (P[2][1] - P[0][1]) / 100;
  return `matrix(${m11},${m12},${m21},${m22},${P[0][0]},${P[0][1]})`;
}
let rafPending = false; let forceGeom = false;
export function markDirty(...names) { for (const n of names) dirty[n] = true; if (!rafPending) { rafPending = true; requestAnimationFrame(frame); } }
export function setView(v) { view = v; markDirty('tiles', 'geom', 'overlay'); }
function frame() {
  rafPending = false;
  const t0 = performance.now();
  if (cfg.mode === 'single') {
    if (dirty.tiles || dirty.geom || dirty.overlay) {
      const ctx = layers.all.ctx;
      drawTiles(ctx); drawGeometry(ctx); drawOverlay(ctx);
    }
  } else {
    if (dirty.tiles) drawTiles(layers.tiles.ctx);
    if (dirty.geom) {
      const now = performance.now();
      const canDefer = cfg.defer > 0 && geomView && geomView.rotation === view.rotation && !forceGeom && now - geomAt < cfg.defer;
      if (canDefer) {
        layers.geom.canvas.style.transform = cssFromTo(geomView, view); stats.geomCssMoves++;
        clearTimeout(settleTimer); settleTimer = setTimeout(() => { forceGeom = true; markDirty('geom'); }, 60);
      } else {
        forceGeom = false;
        const g = layers.geom.ctx; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, g.canvas.width, g.canvas.height); drawGeometry(g);
        layers.geom.canvas.style.transform = ''; geomView = view; geomAt = now; stats.geomRedraws++;
      }
    }
    if (dirty.overlay) { const o = layers.overlay.ctx; o.setTransform(1, 0, 0, 1, 0, 0); o.clearRect(0, 0, o.canvas.width, o.canvas.height); drawOverlay(o); }
  }
  dirty.tiles = dirty.geom = dirty.overlay = false;
  stats.frames++; stats.renderMs.push(performance.now() - t0);
}

// ---------------------------------------------------------------- input
const target = host;
target.tabIndex = 0;
let pan = null; let spaceDown = false;
const ZOOM_PER_PX = 0.0015; // wheel: zoom factor exp(-deltaY * k); one 100 px notch ≈ ×0.86 / ×1.16
const wheelPassive = Q.get('wheelPassive') === '1'; // deliberately wrong variant for the input test
target.addEventListener('wheel', (e) => {
  if (!wheelPassive) e.preventDefault(); // stops page scroll AND ctrl+wheel browser zoom / touchpad pinch zoom
  stats.wheels++; if (e.ctrlKey) stats.ctrlWheels++; if (e.defaultPrevented) stats.wheelDefaultPrevented++;
  stats.lastWheel = { deltaY: e.deltaY, deltaMode: e.deltaMode, ctrl: e.ctrlKey };
  let dy = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
  if (e.ctrlKey) dy *= 5; // pinch deltas are small
  dy = Math.max(-300, Math.min(300, dy));
  const r = host.getBoundingClientRect();
  setView(zoomAt(view, vp, e.clientX - r.left, e.clientY - r.top, Math.exp(-dy * ZOOM_PER_PX)));
}, { passive: wheelPassive });
target.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); stats.autoscrollSuppressed++; } });
target.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
target.addEventListener('contextmenu', (e) => e.preventDefault());
target.addEventListener('pointerdown', (e) => {
  target.focus({ preventScroll: true });
  const r = host.getBoundingClientRect();
  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    // NOT preventDefault here: cancelling pointerdown suppresses the compatibility mousedown, and the
    // mousedown listener above is the one that must cancel middle-click autoscroll (found in this spike)
    if (e.button === 1 && Q.get('pdPrevent') === '1') e.preventDefault();
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY };
    if (window.__capture !== false) target.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button === 0) {
    const [sx, sy] = screenToSheet(view, vp, e.clientX - r.left, e.clientY - r.top);
    band.active = true; band.ax = sx; band.ay = sy; band.mx = e.clientX - r.left; band.my = e.clientY - r.top; markDirty('overlay');
  }
});
target.addEventListener('pointermove', (e) => {
  stats.pointermoves++; const ce = e.getCoalescedEvents ? e.getCoalescedEvents() : [e]; stats.coalesced += ce.length; stats.maxCoalesced = Math.max(stats.maxCoalesced || 0, ce.length);
  const r = host.getBoundingClientRect();
  if (pan && e.pointerId === pan.id) {
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) stats.captureMovesOutside++;
    setView(panBy(view, e.clientX - pan.x, e.clientY - pan.y)); pan.x = e.clientX; pan.y = e.clientY;
  }
  band.mx = e.clientX - r.left; band.my = e.clientY - r.top;
  if (band.active) markDirty('overlay');
});
target.addEventListener('pointerrawupdate', () => { stats.rawupdates++; });
const endPan = (e) => { if (pan && e.pointerId === pan.id) { pan = null; stats.ups++; } };
target.addEventListener('pointerup', endPan);
target.addEventListener('pointercancel', endPan);
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); if (e.repeat) stats.keySpaceRepeats++; spaceDown = true; }
  if (e.key === 'Escape') { band.active = false; markDirty('overlay'); }
  if (e.key === 'r' || e.key === 'R') { setView(rotateBy(view, e.shiftKey ? -1 : 1)); }
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') { e.preventDefault(); spaceDown = false; } });
window.addEventListener('blur', () => { spaceDown = false; pan = null; });

// ---------------------------------------------------------------- recorder for benches
export const rec = {
  on: false, t: [], longtasks: [], loaf: [],
  gen: 0,
  start() { this.on = true; const g = ++this.gen; this.t = []; this.longtasks = []; this.loaf = []; stats.renderMs = []; const loop = (ts) => { if (!this.on || g !== this.gen) return; this.t.push(ts); requestAnimationFrame(loop); }; requestAnimationFrame(loop); },
  stop() { this.on = false; const iv = this.t.slice(1).map((x, i) => x - this.t[i]); return { intervals: iv, longtasks: this.longtasks.slice(), loaf: this.loaf.slice(), renderMs: stats.renderMs.slice() }; },
};
try { new PerformanceObserver((l) => { if (rec.on) for (const e of l.getEntries()) rec.longtasks.push(e.duration); }).observe({ type: 'longtask', buffered: false }); } catch {}
try { new PerformanceObserver((l) => { if (rec.on) for (const e of l.getEntries()) rec.loaf.push({ d: e.duration, block: e.blockingDuration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0 }); }).observe({ type: 'long-animation-frame', buffered: false }); } catch {}

// ---------------------------------------------------------------- boot
export async function boot(pyramidInfo, source) {
  tileSource = source;
  info = pyramidInfo;
  info.levels.forEach((L) => { L.cols = Math.ceil(L.width / TILE); L.rows = Math.ceil(L.height / TILE); });
  const t0 = performance.now();
  geo = makeGeometry(cfg.n, info.width, info.height, 7);
  grid = new Grid(geo.polys, info.width, info.height, 512);
  const tg = performance.now() - t0;
  // pin the coarsest level so there is always something to show
  const top = info.maxLevel; const L = levelSize(top);
  for (let r = 0; r < L.rows; r++) for (let c = 0; c < L.cols; c++) { cache.pinned.add(key(top, c, r)); await loadTile(top, c, r); }
  applySize();
  fit();
  return { info, segments: geo.segments, geomBuildMs: tg };
}
export function fit() {
  const rot = view.rotation % 180 !== 0;
  const w = rot ? info.height : info.width, h = rot ? info.width : info.height;
  setView({ zoom: Math.min(vp.width / w, vp.height / h) * 0.95, rotation: view.rotation, cx: info.width / 2, cy: info.height / 2 });
}
export function idle() { return new Promise((res) => { const chk = () => (inflight.size === 0 && wanted.length === 0 && !rafPending ? res() : setTimeout(chk, 20)); chk(); }); }
export function getState() { return { view, vp: { ...vp }, scale: { ...scale }, dpr: devicePixelRatio, cacheBytes: cache.bytes, cacheCount: cache.map.size, cachePeak: cache.peakBytes, inflight: inflight.size, wanted: wanted.length, canvas: [layers[layerNames[0]].canvas.width, layers[layerNames[0]].canvas.height] }; }

// In-page driver: changes the view once per animation frame (no CDP input involved) and
// records rAF intervals. kind: pan | zoom | overlay | redraw | rotate
export function drive(kind, frames = 120, arg = {}) {
  return new Promise((resolve) => {
    let k = 0; const ts = []; const lt = []; const loafs = []; const r0 = stats.renderMs.length;
    const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push(e.duration); }); po.observe({ type: 'longtask' });
    const po2 = new PerformanceObserver((l) => { for (const e of l.getEntries()) loafs.push(e.duration); }); po2.observe({ type: 'long-animation-frame' });
    if (kind === 'overlay' && !band.active) { band.active = true; [band.ax, band.ay] = screenToSheet(view, vp, vp.width * 0.2, vp.height * 0.2); }
    const step = (t) => {
      ts.push(t);
      if (k++ >= frames) {
        po.disconnect(); po2.disconnect();
        const iv = ts.slice(2).map((x, i) => x - ts[i + 1]);
        resolve({ intervals: iv, longtasks: lt, loaf: loafs, renderMs: stats.renderMs.slice(r0 + 1) });
        return;
      }
      const a = k / 15;
      if (kind === 'pan') setView(panBy(view, Math.cos(a) * (arg.speed || 6), Math.sin(a * 0.7) * (arg.speed || 6)));
      else if (kind === 'zoom') setView(zoomAt(view, vp, vp.width * 0.5 + Math.cos(a) * 100, vp.height * 0.5, k % 60 < 30 ? 1.03 : 1 / 1.03));
      else if (kind === 'overlay') { band.mx = vp.width / 2 + Math.cos(a) * vp.width * 0.3; band.my = vp.height / 2 + Math.sin(a) * vp.height * 0.3; markDirty('overlay'); }
      else if (kind === 'redraw') markDirty('tiles', 'geom', 'overlay');
      else if (kind === 'geom') markDirty('geom');
      else if (kind === 'tiles') markDirty('tiles');
      else if (kind === 'rotate') setView(rotateBy(view, 1));
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
export function setViewNow(v) { setView(v); }
export function setBand(on, ax, ay, mx, my) { Object.assign(band, { active: on, ax, ay, mx, my }); markDirty('overlay'); }
