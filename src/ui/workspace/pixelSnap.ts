/**
 * Keeps the canvas stage on whole device pixels (docs/ARCHITECTURE.md 9.5, 9.13).
 *
 * At a display scale such as 125 % or 150 % a CSS position can fall between two device
 * pixels: the stage's corner at 53, 37 CSS px is at 79.5, 55.5 device px at 150 %. Chromium
 * draws a canvas from a whole device pixel, while a pointer position is measured from the
 * stage's unrounded corner, so the drawing is then seen up to half a device pixel from where
 * a click lands (measured in the pinned Electron at 150 %: up to 1.34 device px against the
 * bound of 1, tests/canvas/engine-registration.spec.ts). The engine cannot move its host; the
 * layout can.
 *
 * So the stage is laid inside its container with insets that move each edge inward to the
 * next whole device pixel (less than one device pixel per edge). The insets are worked out
 * again whenever the container's size changes (a window resize, the rail's width, the top
 * bar's height), when the window is resized, and when the device pixel ratio changes (the
 * window moved to another monitor, or the display scale changed). They are set as custom
 * properties with `style.setProperty`, which the Content-Security-Policy allows
 * (docs/dev-notes.md, "Conventions").
 */

/**
 * Chromium lays out in units of 1/64 of a device pixel (its layout works in device pixels,
 * the CSS px scaled by the device pixel ratio), and an inset given in CSS px is taken down to
 * the unit below. MEASURED in the pinned Electron at 125 % and 150 % (tests/e2e/registration
 * .spec.ts): an inset worked out as exactly 0.375 device px arrived as 0.29999695 CSS px, was
 * taken to 23/64 instead of 24/64, and left the edge 1/64 device px short of the whole pixel.
 */
export const LAYOUT_UNITS_PER_DEVICE_PX = 64;

/**
 * How close to a whole device pixel an edge must already be to stay where it is: less than a
 * third of a layout unit, so only the noise of floating point stays, never a unit off. (The
 * engine reports a host more than 0.01 device px off: src/engine/viewport.ts.)
 */
const SLACK_DEVICE_PX = 0.005;

export interface Insets {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * The insets, in CSS px, that put a box laid at `rect` (CSS px, viewport coordinates) onto
 * whole device pixels at `dpr`: left and top move right and down, right and bottom move left
 * and up, each by less than one device pixel. Zero for an edge already on a device pixel.
 *
 * The box's edges lie on the layout's grid of 1/64 device px, so the inset that is wanted is
 * a whole number of those units: it is rounded to that number and a quarter of a unit is
 * added, so that the layout, which takes an inset down to the unit below, lands on it.
 */
export function snapInsets(rect: { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }, dpr: number): Insets {
  if (!(dpr > 0) || !Number.isFinite(dpr)) return { left: 0, top: 0, right: 0, bottom: 0 };
  const inward = (css: number, up: boolean): number => {
    const device = css * dpr;
    const whole = Math.round(device);
    if (Math.abs(device - whole) <= SLACK_DEVICE_PX) return 0;
    const target = up ? Math.ceil(device) : Math.floor(device);
    const units = Math.round(Math.abs(target - device) * LAYOUT_UNITS_PER_DEVICE_PX);
    if (units === 0) return 0;
    return (units + 0.25) / LAYOUT_UNITS_PER_DEVICE_PX / dpr;
  };
  return { left: inward(rect.left, true), top: inward(rect.top, true), right: inward(rect.right, false), bottom: inward(rect.bottom, false) };
}

/**
 * Lays `stage` (absolutely positioned in `container`, with `inset` from the custom properties
 * `--ptk-stage-top/right/bottom/left`) on whole device pixels, and keeps it there. Returns the
 * function that stops.
 */
export function keepOnDevicePixels(stage: HTMLElement, container: HTMLElement): () => void {
  const view = stage.ownerDocument.defaultView;
  if (view === null) return () => undefined;
  let stopped = false;
  let applied = '';

  const apply = (): void => {
    if (stopped) return;
    const insets = snapInsets(container.getBoundingClientRect(), view.devicePixelRatio);
    const text = `${String(insets.top)} ${String(insets.right)} ${String(insets.bottom)} ${String(insets.left)}`;
    if (text === applied) return;
    applied = text;
    stage.style.setProperty('--ptk-stage-top', `${String(insets.top)}px`);
    stage.style.setProperty('--ptk-stage-right', `${String(insets.right)}px`);
    stage.style.setProperty('--ptk-stage-bottom', `${String(insets.bottom)}px`);
    stage.style.setProperty('--ptk-stage-left', `${String(insets.left)}px`);
  };

  // The container's size: a window resize, a change of the rail's width or of the bars' height.
  const sizeObserver = new ResizeObserver(apply);
  sizeObserver.observe(container);
  // Its position can change without its size (the rail and the window both change at once):
  // the page's own box is watched as well, and the window's resize.
  sizeObserver.observe(stage.ownerDocument.documentElement);
  view.addEventListener('resize', apply);

  // A change of the device pixel ratio moves every device pixel.
  let media: MediaQueryList | null = null;
  const onRatio = (): void => {
    arm();
    apply();
  };
  const arm = (): void => {
    media?.removeEventListener('change', onRatio);
    media = view.matchMedia(`(resolution: ${String(view.devicePixelRatio)}dppx)`);
    media.addEventListener('change', onRatio);
  };
  arm();
  apply();

  return () => {
    stopped = true;
    sizeObserver.disconnect();
    view.removeEventListener('resize', apply);
    media?.removeEventListener('change', onRatio);
  };
}
