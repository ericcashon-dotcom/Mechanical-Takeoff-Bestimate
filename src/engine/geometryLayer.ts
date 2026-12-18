/**
 * When the geometry canvas is really redrawn, and the moving-view technique in between
 * (docs/ARCHITECTURE.md 9.8): while the view moves, the picture drawn at view V0 is mapped to
 * the current view V1 by a CSS transform on its canvas, and `drawGeometry` runs at most
 * every 150 ms and once the view has settled [CV B1].
 *
 * No DOM here: the engine applies what `GeometryScheduler.frame` decides.
 */
import { sheetToScreen } from '../core/index';
import type { Size, View } from '../core/index';

/** 9.8 / 9.12: a real redraw at most this often while the view moves; and the view counts as settled after this long without a change (9.4). */
export const GEOMETRY_REDRAW_INTERVAL_MS = 150;
/**
 * 9.7: below this zoom (CSS px per sheet px) the engine strokes hairlines, exactly 1 device px.
 * PROVISIONAL: chosen from software rendering on a machine with no graphics card; re-decided
 * from frame times measured on a Windows PC with a graphics card. Tests never assert the value.
 */
export const HAIRLINE_BELOW_ZOOM = 0.25;

/** The CSS `matrix(k, 0, 0, k, tx, ty)` (transform-origin 0 0) that maps the screen drawn for `from` onto the screen of `to`. Same rotation. */
export function movingTransform(from: View, to: View, viewport: Size): { readonly k: number; readonly tx: number; readonly ty: number } {
  const k = to.zoom / from.zoom;
  // 9.8: (tx, ty) = (1 - k) C + V1.zoom R (c0 - c1); the last term is where V1 puts V0's
  // centre, minus the viewport centre C, by core/view.ts.
  const c0 = sheetToScreen(to, viewport, { x: from.cx, y: from.cy });
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;
  return { k, tx: (1 - k) * cx + (c0.x - cx), ty: (1 - k) * cy + (c0.y - cy) };
}

export function sameView(a: View, b: View): boolean {
  return a.zoom === b.zoom && a.rotation === b.rotation && a.cx === b.cx && a.cy === b.cy;
}

export type GeometryAction =
  /** Clear, call drawGeometry, reset the CSS transform. */
  | { readonly kind: 'draw' }
  /** Leave the picture and set this CSS transform. */
  | { readonly kind: 'move'; readonly k: number; readonly tx: number; readonly ty: number }
  | { readonly kind: 'none' };

export class GeometryScheduler {
  /** The view the picture on the canvas was really drawn at. */
  #drawnView: View | null = null;
  #drawnAt = -Infinity;
  #lastViewChange = -Infinity;
  #mustDraw = true;
  /** Counts, for the test hook. */
  readonly stats = { redraws: 0, moves: 0 };

  /** Something other than the view changed: the next frame redraws for real. */
  invalidate(): void {
    this.#mustDraw = true;
  }

  /** The view changed at `now` (ms). */
  viewChanged(now: number): void {
    this.#lastViewChange = now;
  }

  /** When the view counts as settled if it does not change again: `now` at or after this needs a frame. */
  settlesAt(): number {
    return this.#lastViewChange + GEOMETRY_REDRAW_INTERVAL_MS;
  }

  /** True when the canvas shows the picture of another view than the one it was drawn at (a redraw is still owed). */
  owesRedraw(view: View | null): boolean {
    return this.#mustDraw || (view !== null && (this.#drawnView === null || !sameView(this.#drawnView, view)));
  }

  /** What to do with the geometry canvas in the frame at `now`, showing `view` in `viewport`. */
  frame(now: number, view: View, viewport: Size): GeometryAction {
    const drawn = this.#drawnView;
    const settled = now - this.#lastViewChange >= GEOMETRY_REDRAW_INTERVAL_MS;
    if (this.#mustDraw || drawn === null || drawn.rotation !== view.rotation) return this.#draw(now, view);
    if (sameView(drawn, view)) return { kind: 'none' };
    if (settled || now - this.#drawnAt >= GEOMETRY_REDRAW_INTERVAL_MS) return this.#draw(now, view);
    this.stats.moves++;
    return { kind: 'move', ...movingTransform(drawn, view, viewport) };
  }

  #draw(now: number, view: View): GeometryAction {
    this.#mustDraw = false;
    this.#drawnView = view;
    this.#drawnAt = now;
    this.stats.redraws++;
    return { kind: 'draw' };
  }
}
