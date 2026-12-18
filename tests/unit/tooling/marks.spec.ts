/**
 * The mark finder (tests/support/marks.ts) on pictures whose answer is known by
 * construction: a dark disc drawn at a known sub-pixel centre.
 */
import { describe, expect, it } from 'vitest';
import { findMarkCentre, halfFor, measureMarks } from '../../support/marks';

/** An n x n grey window (top-left pixel x0, y0) with a dark disc of radius r at (cx, cy), anti-aliased by 8 x 8 supersampling. */
function disc(x0: number, y0: number, n: number, cx: number, cy: number, r: number, paper = 255, ink = 0): Uint8Array {
  const win = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let inside = 0;
      for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) if (Math.hypot(x0 + i + (u + 0.5) / 8 - cx, y0 + j + (v + 0.5) / 8 - cy) <= r) inside++;
      win[j * n + i] = Math.round(paper + (ink - paper) * (inside / 64));
    }
  }
  return win;
}

describe('the mark finder', () => {
  const clearR = 22.5;
  const half = halfFor(clearR);
  const n = 2 * half + 1;

  it('needs a window of 2 * (ceil(clear radius) + 4) + 1 pixels', () => {
    expect(half).toBe(27);
    expect(() => findMarkCentre(new Uint8Array(9), 0, 0, 3, 1, 1, clearR)).toThrow(/window must be/);
    expect(() => findMarkCentre(new Uint8Array(n * n - 1), 0, 0, n, 1, 1, clearR)).toThrow(/window holds/);
  });

  it('refuses a mark too small to measure', () => {
    expect(() => findMarkCentre(new Uint8Array(15 * 15), 0, 0, 15, 7, 7, 5.4)).toThrow(/too small/);
  });

  it('finds a disc at a known sub-pixel centre within 0.02 px, wherever the window sits in the picture', () => {
    for (const [tx, ty, ox, oy] of [
      [5000.5, 3000.5, 0, 0],
      [5000.25, 3000.75, 0.3, -0.4],
      [123.9, 77.1, -0.7, 0.6],
      [10799.6, 7199.2, 0.45, 0.45],
    ] as const) {
      // The truth position is (tx, ty); the disc is really at (tx + ox, ty + oy).
      const x0 = Math.floor(tx) - half;
      const y0 = Math.floor(ty) - half;
      const c = findMarkCentre(disc(x0, y0, n, tx + ox, ty + oy, 6), x0, y0, n, tx, ty, clearR);
      expect(c).not.toBeNull();
      expect(Math.hypot((c?.[0] ?? 0) - (tx + ox), (c?.[1] ?? 0) - (ty + oy))).toBeLessThan(0.02);
    }
  });

  it('finds nothing on blank paper, on a picture without contrast, and when the ink is out of reach', () => {
    const x0 = 100 - half;
    const y0 = 100 - half;
    expect(findMarkCentre(new Uint8Array(n * n).fill(255), x0, y0, n, 100.5, 100.5, clearR)).toBeNull();
    expect(findMarkCentre(disc(x0, y0, n, 100.5, 100.5, 6, 200, 170), x0, y0, n, 100.5, 100.5, clearR)).toBeNull();
    // A disc 24 px away from the expected position: outside the measuring radius.
    expect(findMarkCentre(disc(x0, y0, n, 124.5, 100.5, 3), x0, y0, n, 100.5, 100.5, clearR)).toBeNull();
  });

  it('measures a set: counts, worst error, bias and the marks over 1 px', () => {
    const at = (name: string, tx: number, ty: number, ox: number, oy: number, present = true) => {
      const x0 = Math.floor(tx) - half;
      const y0 = Math.floor(ty) - half;
      return { name, x: tx, y: ty, x0, y0, win: present ? disc(x0, y0, n, tx + ox, ty + oy, 6) : new Uint8Array(n * n).fill(255) };
    };
    const m = measureMarks([at('a', 200.5, 200.5, 0.3, 0), at('b', 900.5, 400.5, 0.3, 0), at('c', 300.5, 800.5, 1.5, 0), at('gone', 50.5, 50.5, 0, 0, false)], clearR);
    expect(m.n).toBe(4);
    expect(m.found).toBe(3);
    expect(m.missing).toEqual(['gone']);
    expect(m.worst).toBe('c');
    expect(m.max).toBeGreaterThan(1.48);
    expect(m.max).toBeLessThan(1.52);
    expect(m.over1.map(([name]) => name)).toEqual(['c']);
    expect(m.meanDx).toBeGreaterThan(0.68);
    expect(m.meanDx).toBeLessThan(0.72);
    expect(Math.abs(m.meanDy)).toBeLessThan(0.02);
  });
});
