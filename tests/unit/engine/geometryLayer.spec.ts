/**
 * Geometry while the view moves (docs/ARCHITECTURE.md 9.8): the CSS transform that stands in
 * for a redraw, and the rule that a real redraw comes at most every 150 ms.
 */
import { describe, expect, it } from 'vitest';
import { ROTATIONS, panBy, sheetToScreen, zoomAt } from '../../../src/core/index';
import { GEOMETRY_REDRAW_INTERVAL_MS, GeometryScheduler, HAIRLINE_BELOW_ZOOM, movingTransform } from '../../../src/engine/geometryLayer';
import { VIEWPORT, viewOf } from './support';

describe('movingTransform', () => {
  it('maps the picture drawn for one view onto another view of the same rotation, for every sheet point', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 4000, y: 3000 },
      { x: 1234.5, y: 678.25 },
      { x: -50, y: 3100 },
    ];
    const limits = { min: 0.01, max: 16 };
    for (const rotation of ROTATIONS) {
      const from = viewOf(0.8, 1900.5, 1400.25, rotation);
      const moved = [
        panBy(from, 37.5, -12.25),
        zoomAt(from, VIEWPORT, { x: 123.4, y: 567.8 }, 1.37, limits),
        panBy(zoomAt(from, VIEWPORT, { x: 800, y: 20 }, 0.61, limits), -300, 45.5),
      ];
      for (const to of moved) {
        const { k, tx, ty } = movingTransform(from, to, VIEWPORT);
        expect(k).toBeCloseTo(to.zoom / from.zoom, 12);
        for (const p of points) {
          const before = sheetToScreen(from, VIEWPORT, p);
          const after = sheetToScreen(to, VIEWPORT, p);
          // CSS `matrix(k, 0, 0, k, tx, ty)` with transform-origin 0 0.
          expect(k * before.x + tx).toBeCloseTo(after.x, 8);
          expect(k * before.y + ty).toBeCloseTo(after.y, 8);
        }
      }
    }
  });

  it('is the identity for the same view', () => {
    const view = viewOf(1.3, 2000, 1500, 90);
    expect(movingTransform(view, view, VIEWPORT)).toEqual({ k: 1, tx: 0, ty: 0 });
  });
});

describe('GeometryScheduler', () => {
  it('names the constants of the documents', () => {
    expect(GEOMETRY_REDRAW_INTERVAL_MS).toBe(150);
    expect(HAIRLINE_BELOW_ZOOM).toBe(0.25);
  });

  it('draws the first frame, then nothing while nothing changes', () => {
    const s = new GeometryScheduler();
    const view = viewOf(1, 2000, 1500);
    expect(s.owesRedraw(view)).toBe(true);
    expect(s.frame(0, view, VIEWPORT).kind).toBe('draw');
    expect(s.owesRedraw(view)).toBe(false);
    expect(s.frame(16, view, VIEWPORT).kind).toBe('none');
    s.invalidate();
    expect(s.owesRedraw(view)).toBe(true);
    expect(s.frame(32, view, VIEWPORT).kind).toBe('draw');
  });

  it('while the view moves it moves the picture, and really redraws at most every 150 ms', () => {
    const s = new GeometryScheduler();
    let view = viewOf(1, 2000, 1500);
    s.viewChanged(0);
    expect(s.frame(0, view, VIEWPORT).kind).toBe('draw');
    const kinds: string[] = [];
    // A pan with a frame every 16 ms for 600 ms.
    for (let t = 16; t <= 600; t += 16) {
      view = panBy(view, 5, 0);
      s.viewChanged(t);
      kinds.push(s.frame(t, view, VIEWPORT).kind);
    }
    const draws = kinds.filter((k) => k === 'draw').length;
    expect(kinds.filter((k) => k === 'move').length).toBeGreaterThan(25);
    // 600 ms: redraws at about 150, 300, 450, 600.
    expect(draws).toBeGreaterThanOrEqual(3);
    expect(draws).toBeLessThanOrEqual(4);
    expect(s.stats.redraws).toBe(1 + draws);
    // Between two real redraws at least 150 ms pass.
    let last = 0;
    kinds.forEach((kind, i) => {
      if (kind !== 'draw') return;
      const t = (i + 1) * 16;
      expect(t - last).toBeGreaterThanOrEqual(GEOMETRY_REDRAW_INTERVAL_MS);
      last = t;
    });
  });

  it('gives the transform from the view really drawn, not from the last frame', () => {
    const s = new GeometryScheduler();
    const drawn = viewOf(1, 2000, 1500);
    s.viewChanged(0);
    s.frame(0, drawn, VIEWPORT);
    const one = panBy(drawn, 10, 0);
    const two = panBy(one, 10, 0);
    s.viewChanged(16);
    s.frame(16, one, VIEWPORT);
    s.viewChanged(32);
    const action = s.frame(32, two, VIEWPORT);
    expect(action).toEqual({ kind: 'move', ...movingTransform(drawn, two, VIEWPORT) });
    expect(action.kind === 'move' ? action.tx : 0).toBeCloseTo(20, 9);
  });

  it('redraws once the view has settled, and owes that redraw until then', () => {
    const s = new GeometryScheduler();
    const drawn = viewOf(1, 2000, 1500);
    s.viewChanged(0);
    s.frame(0, drawn, VIEWPORT);
    const moved = panBy(drawn, 10, 0);
    s.viewChanged(20);
    expect(s.frame(20, moved, VIEWPORT).kind).toBe('move');
    expect(s.owesRedraw(moved)).toBe(true);
    expect(s.settlesAt()).toBe(170);
    expect(s.frame(170, moved, VIEWPORT).kind).toBe('draw');
    expect(s.owesRedraw(moved)).toBe(false);
  });

  it('redraws at once when the rotation changes: a quarter turn is never a CSS move', () => {
    const s = new GeometryScheduler();
    s.viewChanged(0);
    s.frame(0, viewOf(1, 2000, 1500, 0), VIEWPORT);
    s.viewChanged(10);
    expect(s.frame(10, viewOf(1, 2000, 1500, 90), VIEWPORT).kind).toBe('draw');
  });
});
