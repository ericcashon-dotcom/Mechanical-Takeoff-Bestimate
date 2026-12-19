/**
 * Device-pixel sizing of the screen canvases (docs/ARCHITECTURE.md 9.5).
 *
 * The backing store is sized from `devicePixelContentBoxSize`, read by a `ResizeObserver`
 * on the host with `{ box: 'device-pixel-content-box' }`. `round(css x devicePixelRatio)`
 * was one row off at 150 % and blurred the canvas [CV B4; repeated by the Stage 1a gate
 * inside the pinned Electron, 9.1]; it is only the fallback when the entry lacks the field.
 */
import type { Size } from '../core/index';

/** A canvas above either limit draws nothing, with no error [FX 9.1; PR Q5]: the sizing throws instead (9.13). */
export const MAX_CANVAS_PIXELS = 268_435_456;
export const MAX_CANVAS_SIDE = 32_767;

export interface Backing {
  /** The host's content box, CSS px. */
  readonly css: Size;
  /** The canvases' backing store, device px. */
  readonly width: number;
  readonly height: number;
  /** Device px per CSS px, per axis: `sx = width / css.width`, `sy = height / css.height`. */
  readonly scale: { readonly x: number; readonly y: number };
  /** True when the size came from `devicePixelContentBoxSize`. */
  readonly exact: boolean;
}

/**
 * The backing store for a host of CSS size `css`. `deviceBox` is the entry's
 * `devicePixelContentBoxSize[0]`, or null when the entry lacks it. Null when the host has no
 * area (nothing to draw on yet).
 */
export function computeBacking(css: Size, deviceBox: { readonly inlineSize: number; readonly blockSize: number } | null, devicePixelRatio: number): Backing | null {
  if (!(css.width > 0) || !(css.height > 0)) return null;
  const exact = deviceBox !== null;
  const width = exact ? deviceBox.inlineSize : Math.round(css.width * devicePixelRatio);
  const height = exact ? deviceBox.blockSize : Math.round(css.height * devicePixelRatio);
  if (!(width > 0) || !(height > 0)) return null;
  if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE || width * height > MAX_CANVAS_PIXELS) {
    throw new Error(`the canvas would be ${String(width)} x ${String(height)} device pixels, more than a canvas can hold (${String(MAX_CANVAS_SIDE)} a side, ${String(MAX_CANVAS_PIXELS)} in all)`);
  }
  return { css: { width: css.width, height: css.height }, width, height, scale: { x: width / css.width, y: height / css.height }, exact };
}

export type ViewportWarning = 'no-device-pixel-box' | 'device-box-equals-css-box' | 'host-off-device-pixels';

/** How far from a whole device pixel an edge of the host may be before it is reported: rounding of the layout's own numbers stays under it. */
const OFF_PIXEL_SLACK = 0.01;

/**
 * Says whether the host's box (its `getBoundingClientRect()`, CSS px) lies on whole device
 * pixels, and null when it does. It matters at a scale factor such as 125 % or 150 %:
 * Chromium draws a canvas from a whole device pixel, so a host whose corner is at, say,
 * 55.5 device px shows its picture half a device pixel from where the pointer position says
 * it is (measured in the pinned Electron at 150 %: tests/canvas/engine-registration.spec.ts).
 * The engine cannot move its host; whoever lays it out can.
 */
export function offDevicePixels(rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number }, devicePixelRatio: number): string | null {
  const off = (['left', 'top', 'width', 'height'] as const).filter((side) => {
    const device = rect[side] * devicePixelRatio;
    return Math.abs(device - Math.round(device)) > OFF_PIXEL_SLACK;
  });
  if (off.length === 0) return null;
  return `the canvas host is not on whole device pixels at devicePixelRatio ${String(devicePixelRatio)}: ${off.map((side) => `${side} ${String(rect[side])} CSS px = ${String(rect[side] * devicePixelRatio)} device px`).join(', ')}`;
}

/**
 * Watches the host's size. `onBacking` gets every new backing size (null while the host has
 * no area). Returns the function that stops watching.
 */
export function observeViewport(host: HTMLElement, onBacking: (backing: Backing | null) => void, warn: (warning: ViewportWarning, detail: string) => void): () => void {
  const warned = new Set<ViewportWarning>();
  const warnOnce = (warning: ViewportWarning, detail: string): void => {
    if (warned.has(warning)) return;
    warned.add(warning);
    warn(warning, detail);
  };
  let stopped = false;
  const observer = new ResizeObserver((entries) => {
    if (stopped) return;
    const entry = entries.at(-1);
    if (entry === undefined) return;
    const css: Size = { width: entry.contentRect.width, height: entry.contentRect.height };
    // Absent in a browser without the box; never absent in the pinned Chromium.
    const boxes = entry.devicePixelContentBoxSize as readonly ResizeObserverSize[] | undefined;
    const deviceBox = boxes?.[0] ?? null;
    const dpr = window.devicePixelRatio;
    if (deviceBox === null) warnOnce('no-device-pixel-box', `the resize entry has no devicePixelContentBoxSize; using round(css x ${String(dpr)})`);
    else if (dpr !== 1 && deviceBox.inlineSize === Math.round(css.width) && deviceBox.blockSize === Math.round(css.height) && css.width > 0) {
      // An emulated device scale factor does not reach the device box [CV B4].
      warnOnce('device-box-equals-css-box', `devicePixelRatio is ${String(dpr)} but the device box equals the CSS box (${String(deviceBox.inlineSize)} x ${String(deviceBox.blockSize)})`);
    }
    if (css.width > 0 && css.height > 0) {
      const misplaced = offDevicePixels(host.getBoundingClientRect(), dpr);
      if (misplaced !== null) warnOnce('host-off-device-pixels', misplaced);
    }
    onBacking(computeBacking(css, deviceBox, dpr));
  });
  const observe = (): void => {
    try {
      observer.observe(host, { box: 'device-pixel-content-box' });
    } catch {
      observer.observe(host);
    }
  };
  observe();

  // A change of the device pixel ratio (the window moved to another monitor) needs a fresh entry.
  let media: MediaQueryList | null = null;
  const onDprChange = (): void => {
    if (stopped) return;
    observer.unobserve(host);
    observe();
    arm();
  };
  const arm = (): void => {
    media?.removeEventListener('change', onDprChange);
    media = window.matchMedia(`(resolution: ${String(window.devicePixelRatio)}dppx)`);
    media.addEventListener('change', onDprChange);
  };
  arm();

  return () => {
    stopped = true;
    observer.disconnect();
    media?.removeEventListener('change', onDprChange);
  };
}
