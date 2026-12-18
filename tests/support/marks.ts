/**
 * The mark finder: locates the centre of a truth mark in a grey picture and measures how
 * far it is from where the truth file says it is (docs/ARCHITECTURE.md 8.12).
 *
 * A port of `spikes/pdf-raster/lib/marks.cjs`, which is itself a port of
 * `find_mark_centre()` in `tools/fixtures/verify.py` (the fixture generator's independent
 * checker); the spike validated its port against the figures the fixture report publishes
 * [PR Q3]. The arithmetic is unchanged. Test tool only: nothing in `src/` imports it.
 */

/** numpy.percentile's default (linear interpolation) on a sorted array. */
function percentile(sorted: Float64Array, p: number): number {
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] ?? 0;
  return a + ((sorted[hi] ?? 0) - a) * (idx - lo);
}

/** Half the side of the window the finder needs for a mark with this clear radius. */
export function halfFor(clearR: number): number {
  return Math.ceil(clearR) + 4;
}

/**
 * @param win    grey window, row-major, n x n (0 = black ink)
 * @param x0,y0  pixel coordinates of the window's top-left pixel in the picture
 * @param n      side of the window: 2 * halfFor(clearR) + 1
 * @param x,y    expected position (truth), continuous pixel coordinates
 * @param clearR radius of the white disc around the mark, in pixels
 * @returns the centre found, or null when there is no mark to find
 */
export function findMarkCentre(win: Uint8Array, x0: number, y0: number, n: number, x: number, y: number, clearR: number): [number, number] | null {
  const R = clearR - 2.5;
  if (R < 3.0) throw new Error('mark too small to measure at this resolution');
  const half = halfFor(clearR);
  if (n !== 2 * half + 1) throw new Error(`window must be 2*half+1 wide, got ${String(n)} expected ${String(2 * half + 1)}`);
  if (win.length !== n * n) throw new Error(`window holds ${String(win.length)} values, expected ${String(n * n)}`);
  const sorted = Float64Array.from(win).sort();
  const paper = percentile(sorted, 90);
  const ink = percentile(sorted, 2);
  if (paper - ink < 40.0) return null;
  const wInk = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) wInk[i] = Math.min(1, Math.max(0, (paper - (win[i] ?? 0)) / (paper - ink)));
  const reach = half - R - 1.0;
  let cx = x;
  let cy = y;
  for (let it = 0; it < 400; it++) {
    let m = 0;
    let sx = 0;
    let sy = 0;
    for (let j = 0; j < n; j++) {
      const Y = y0 + j + 0.5;
      for (let i = 0; i < n; i++) {
        const wi = wInk[j * n + i] ?? 0;
        if (wi === 0) continue;
        const X = x0 + i + 0.5;
        const wt = wi * Math.min(1, Math.max(0, R + 0.5 - Math.hypot(X - cx, Y - cy)));
        if (wt === 0) continue;
        m += wt;
        sx += wt * X;
        sy += wt * Y;
      }
    }
    if (m < 2.0) return null;
    const nx = sx / m;
    const ny = sy / m;
    const step = Math.hypot(nx - cx, ny - cy);
    cx = nx;
    cy = ny;
    if (Math.hypot(cx - x, cy - y) > reach) return null;
    if (step < 1e-4) return [cx, cy];
  }
  return null;
}

export interface MarkWindow {
  readonly name: string;
  /** Expected position (truth). */
  readonly x: number;
  readonly y: number;
  /** Top-left pixel of the window. */
  readonly x0: number;
  readonly y0: number;
  readonly win: Uint8Array;
}

export interface MarkMeasurement {
  /** Marks asked for. */
  readonly n: number;
  readonly found: number;
  readonly missing: readonly string[];
  /** Worst distance between a found centre and its truth position, px (3 decimals). */
  readonly max: number;
  readonly worst: string | null;
  readonly rms: number;
  /** Mean signed error, px. */
  readonly meanDx: number;
  readonly meanDy: number;
  /** Marks further than 1 px from truth: [name, distance]. */
  readonly over1: readonly (readonly [string, number])[];
}

const round3 = (v: number): number => Number(v.toFixed(3));

/** Finds every mark and summarises the errors against truth. */
export function measureMarks(items: readonly MarkWindow[], clearR: number): MarkMeasurement {
  const n = 2 * halfFor(clearR) + 1;
  const missing: string[] = [];
  const over1: [string, number][] = [];
  let found = 0;
  let max = 0;
  let worst: string | null = null;
  let sx = 0;
  let sy = 0;
  let s2 = 0;
  for (const it of items) {
    const c = findMarkCentre(it.win, it.x0, it.y0, n, it.x, it.y, clearR);
    if (c === null) {
      missing.push(it.name);
      continue;
    }
    const dx = c[0] - it.x;
    const dy = c[1] - it.y;
    const e = Math.hypot(dx, dy);
    found++;
    sx += dx;
    sy += dy;
    s2 += e * e;
    if (e > max) {
      max = e;
      worst = it.name;
    }
    if (e > 1.0) over1.push([it.name, round3(e)]);
  }
  return {
    n: items.length,
    found,
    missing,
    max: round3(max),
    worst,
    rms: round3(found > 0 ? Math.sqrt(s2 / found) : 0),
    meanDx: round3(found > 0 ? sx / found : 0),
    meanDy: round3(found > 0 ? sy / found : 0),
    over1,
  };
}
