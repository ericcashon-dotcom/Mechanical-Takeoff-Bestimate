/**
 * The overlay: the active tool's preview, redrawn exactly on every frame it is dirty
 * (docs/ARCHITECTURE.md 9.9). The tool draws through an `OverlayContext`.
 */
import type { Point, Size, View } from '../core/index';
import type { StyleLookup } from './styles';
import { toDevice } from './tileLayer';
import type { DeviceView } from './tileLayer';

export interface OverlayContext {
  readonly ctx: CanvasRenderingContext2D;
  /** Exact, via core/view.ts and (sx, sy). */
  toDevice(sheet: Point): Point;
  readonly deviceScale: { readonly x: number; readonly y: number };
  readonly view: View;
  readonly viewport: Size;
  readonly styles: StyleLookup;
}

export function makeOverlayContext(ctx: CanvasRenderingContext2D, dv: DeviceView, styles: StyleLookup): OverlayContext {
  return {
    ctx,
    toDevice: (sheet) => toDevice(dv, sheet),
    deviceScale: dv.scale,
    view: dv.view,
    viewport: dv.viewport,
    styles,
  };
}
