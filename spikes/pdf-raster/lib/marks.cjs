// JavaScript port of find_mark_centre() from tools/fixtures/verify.py (the fixture agent's
// independent checker), so that mark positions in pdf.js output can be measured here without
// importing anything from that tool. The port is validated in exp/q03-regions.cjs by
// reproducing the figures the fixture report publishes for whole-canvas pdf.js renders.
'use strict';

function percentile(sortedArr, p) {
  // numpy.percentile default (linear interpolation)
  const n = sortedArr.length;
  const idx = (p / 100) * (n - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (idx - lo);
}

/**
 * @param {Uint8Array} win   grey window, row-major, size n x n (0 = black ink)
 * @param {number} x0,y0     pixel coordinates of the window's top-left pixel in the page frame
 * @param {number} n         window side
 * @param {number} x,y       expected (truth) position, continuous pixel coordinates
 * @param {number} clearR    radius of the white disc around the mark
 * @returns {[number,number]|null}
 */
function findMarkCentre(win, x0, y0, n, x, y, clearR) {
  const R = clearR - 2.5;
  if (R < 3.0) throw new Error('mark too small to measure at this resolution');
  const half = Math.ceil(clearR) + 4;
  if (n !== 2 * half + 1) throw new Error('window must be 2*half+1 wide, got ' + n + ' expected ' + (2 * half + 1));
  const sorted = Float64Array.from(win).sort();
  const paper = percentile(sorted, 90), ink = percentile(sorted, 2);
  if (paper - ink < 40.0) return null;
  const wInk = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) wInk[i] = Math.min(1, Math.max(0, (paper - win[i]) / (paper - ink)));
  const reach = half - R - 1.0;
  let cx = x, cy = y;
  for (let it = 0; it < 400; it++) {
    let m = 0, sx = 0, sy = 0;
    for (let j = 0; j < n; j++) {
      const Y = y0 + j + 0.5;
      for (let i = 0; i < n; i++) {
        const wi = wInk[j * n + i];
        if (wi === 0) continue;
        const X = x0 + i + 0.5;
        const wt = wi * Math.min(1, Math.max(0, R + 0.5 - Math.hypot(X - cx, Y - cy)));
        if (wt === 0) continue;
        m += wt; sx += wt * X; sy += wt * Y;
      }
    }
    if (m < 2.0) return null;
    const nx = sx / m, ny = sy / m;
    const step = Math.hypot(nx - cx, ny - cy);
    cx = nx; cy = ny;
    if (Math.hypot(cx - x, cy - y) > reach) return null;
    if (step < 1e-4) return [cx, cy];
  }
  return null;
}

function halfFor(clearR) { return Math.ceil(clearR) + 4; }

/**
 * @param {Array<{name:string,x:number,y:number,x0:number,y0:number,win:Uint8Array}>} items
 */
function measure(items, clearR) {
  const n = 2 * halfFor(clearR) + 1;
  const out = { n: items.length, found: 0, missing: [], max: 0, worst: null, meanDx: 0, meanDy: 0, rms: 0, over1: [], over15: [] };
  let sx = 0, sy = 0, s2 = 0;
  for (const it of items) {
    const c = findMarkCentre(it.win, it.x0, it.y0, n, it.x, it.y, clearR);
    if (!c) { out.missing.push(it.name); continue; }
    const dx = c[0] - it.x, dy = c[1] - it.y, e = Math.hypot(dx, dy);
    out.found++; sx += dx; sy += dy; s2 += e * e;
    if (e > out.max) { out.max = e; out.worst = it.name; }
    if (e > 1.0) out.over1.push([it.name, +e.toFixed(3)]);
    if (e > 1.5) out.over15.push([it.name, +e.toFixed(3)]);
  }
  if (out.found) { out.meanDx = sx / out.found; out.meanDy = sy / out.found; out.rms = Math.sqrt(s2 / out.found); }
  for (const k of ['max', 'meanDx', 'meanDy', 'rms']) out[k] = +out[k].toFixed(3);
  return out;
}

module.exports = { findMarkCentre, measure, halfFor };
