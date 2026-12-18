// Synthetic takeoff geometry for the canvas-viewer spike. Deterministic (seeded).
// Not product code.

export const COLORS = ['#d62728', '#1f77b4', '#2ca02c', '#ff7f0e', '#9467bd', '#8c564b',
  '#e377c2', '#17becf', '#bcbd22', '#0b3d91', '#b8860b', '#006400'];
export const DASHES = [[], [12, 6], [14, 4, 3, 4]]; // solid, dashed, dash-dot (CSS px)

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

const SIZES = ['1/2"', '3/4"', '1"', '1-1/4"', '1-1/2"', '2"', '2-1/2"', '3"', '4"', '6"'];
const SYS = ['CW', 'HW', 'HWR', 'CHWS', 'CHWR', 'HHWS', 'HHWR', 'SAN', 'V', 'G', 'CD', 'STM'];

/** n polylines over a W x H sheet. Each has 3-6 vertices (2-5 segments, mean ~4 with the weights below). */
export function makeGeometry(n, W, H, seed = 1) {
  const r = rng(seed);
  const polys = [];
  let segs = 0;
  for (let i = 0; i < n; i++) {
    const nv = 3 + Math.floor(r() * 4) + (r() < 0.5 ? 1 : 0); // 3..7 vertices, mean ~5 -> ~4 segments
    const pts = new Float64Array(nv * 2);
    let x = 200 + r() * (W - 400), y = 200 + r() * (H - 400);
    let dir = Math.floor(r() * 4) * 90;
    pts[0] = x; pts[1] = y;
    for (let k = 1; k < nv; k++) {
      const turn = r();
      if (turn < 0.1) dir += 45; else if (turn < 0.55) dir += 90; else if (turn < 0.9) dir -= 90;
      const len = 80 + r() * 820;
      const a = (dir * Math.PI) / 180;
      x = Math.min(W - 10, Math.max(10, x + Math.cos(a) * len));
      y = Math.min(H - 10, Math.max(10, y + Math.sin(a) * len));
      pts[2 * k] = x; pts[2 * k + 1] = y;
    }
    segs += nv - 1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, best = -1, ax = 0, ay = 0, total = 0;
    for (let k = 0; k < nv; k++) {
      const px = pts[2 * k], py = pts[2 * k + 1];
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      if (k > 0) {
        const dx = px - pts[2 * k - 2], dy = py - pts[2 * k - 1], l = Math.hypot(dx, dy);
        total += l;
        if (l > best) { best = l; ax = (px + pts[2 * k - 2]) / 2; ay = (py + pts[2 * k - 1]) / 2; }
      }
    }
    const style = i % (COLORS.length * DASHES.length);
    const ft = total / 37.5; // demo scale only: 1/8" = 1'-0" at 300 DPI
    const label = `${SIZES[i % SIZES.length]} ${SYS[style % SYS.length]} ${Math.floor(ft)}'-${Math.round((ft % 1) * 12)}"`;
    polys.push({ pts, style, color: COLORS[style % COLORS.length], dash: DASHES[Math.floor(style / COLORS.length)], label, bbox: [x0, y0, x1, y1], anchor: [ax, ay] });
  }
  return { polys, segments: segs, styles: COLORS.length * DASHES.length };
}

/** Uniform grid index over polyline bounding boxes. */
export class Grid {
  constructor(polys, W, H, cell = 512) {
    this.cell = cell; this.cols = Math.ceil(W / cell); this.rows = Math.ceil(H / cell);
    this.cells = Array.from({ length: this.cols * this.rows }, () => []);
    this.stamp = new Uint32Array(polys.length); this.frame = 0;
    polys.forEach((p, id) => {
      const [x0, y0, x1, y1] = p.bbox;
      for (let r = this.clampR(y0); r <= this.clampR(y1); r++) for (let c = this.clampC(x0); c <= this.clampC(x1); c++) this.cells[r * this.cols + c].push(id);
    });
  }
  clampC(x) { return Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cell))); }
  clampR(y) { return Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cell))); }
  query(b, polys, out) {
    out.length = 0; this.frame++;
    if (b.maxX < 0 || b.maxY < 0 || b.minX > this.cols * this.cell || b.minY > this.rows * this.cell) return out;
    for (let r = this.clampR(b.minY); r <= this.clampR(b.maxY); r++) for (let c = this.clampC(b.minX); c <= this.clampC(b.maxX); c++) {
      for (const id of this.cells[r * this.cols + c]) {
        if (this.stamp[id] === this.frame) continue;
        this.stamp[id] = this.frame;
        const bb = polys[id].bbox;
        if (bb[2] < b.minX || bb[0] > b.maxX || bb[3] < b.minY || bb[1] > b.maxY) continue;
        out.push(id);
      }
    }
    return out;
  }
}
