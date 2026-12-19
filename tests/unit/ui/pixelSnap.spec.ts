/**
 * src/ui/workspace/pixelSnap.ts: the insets that put the canvas stage on whole device pixels.
 *
 * The layout is modelled as Chromium does it (measured in the pinned Electron, tests/e2e/
 * registration.spec.ts): positions on a grid of 1/64 device px, and an inset in CSS px taken
 * DOWN to the grid unit below once scaled to device px. The stage's edges, laid that way, must
 * be on whole device pixels within the engine's own slack of 0.01 device px, and inside the
 * container.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LAYOUT_UNITS_PER_DEVICE_PX, snapInsets } from '../../../src/ui/workspace/pixelSnap';

const U = LAYOUT_UNITS_PER_DEVICE_PX;

/** Where the layout puts an edge moved by an inset (CSS px), in device px. */
function laid(edgeDevice: number, insetCss: number, dpr: number, sign: 1 | -1): number {
  // Floating-point noise on the way in, as getBoundingClientRect shows it (~1e-6 CSS px).
  const insetUnits = Math.floor(insetCss * dpr * U + 1e-9);
  return edgeDevice + (sign * insetUnits) / U;
}

const DPRS = [1, 1.25, 1.5, 1.75, 2, 1.1, 1.375, 1.65, 2.25];

describe('snapInsets', () => {
  it('leaves a box that is already on whole device pixels as it is', () => {
    expect(snapInsets({ left: 184, top: 44, right: 1280, bottom: 776 }, 1.25)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    expect(snapInsets({ left: 184, top: 44, right: 1066, bottom: 640 }, 1.5)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it('the case measured in the program: a rail of 197.3 CSS px at 125 %', () => {
    // The container's left edge at 246.625 device px; it must go to 247, an inset of 24 units.
    const insets = snapInsets({ left: 197.30000305, top: 44, right: 1280, bottom: 774 }, 1.25);
    expect(laid(246.625, insets.left, 1.25, 1)).toBe(247);
  });

  it('puts every edge on a whole device pixel, inside the container, at any ratio (layout grid of 1/64 device px)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...DPRS), fc.array(fc.integer({ min: 0, max: 2000 * U }), { minLength: 4, maxLength: 4 }), fc.double({ min: -2e-6, max: 2e-6, noNaN: true }), (dpr, units, noise) => {
        const [l = 0, t = 0, r = 0, b = 0] = units;
        const device = { left: l / U, top: t / U, right: r / U, bottom: b / U };
        const css = { left: device.left / dpr + noise, top: device.top / dpr - noise, right: device.right / dpr + noise, bottom: device.bottom / dpr - noise };
        const insets = snapInsets(css, dpr);
        const edges = [laid(device.left, insets.left, dpr, 1), laid(device.top, insets.top, dpr, 1), laid(device.right, insets.right, dpr, -1), laid(device.bottom, insets.bottom, dpr, -1)];
        for (const e of edges) expect(Math.abs(e - Math.round(e))).toBeLessThanOrEqual(0.01);
        // Inward, by less than one device pixel.
        expect(edges[0]).toBeGreaterThanOrEqual(device.left);
        expect(edges[0]).toBeLessThan(device.left + 1);
        expect(edges[1]).toBeGreaterThanOrEqual(device.top);
        expect(edges[2]).toBeLessThanOrEqual(device.right);
        expect(edges[2]).toBeGreaterThan(device.right - 1);
        expect(edges[3]).toBeLessThanOrEqual(device.bottom);
      }),
      { numRuns: 3000 },
    );
  });

  it('gives no insets for a ratio that is not a number', () => {
    expect(snapInsets({ left: 1.3, top: 2.7, right: 9.1, bottom: 8.2 }, Number.NaN)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    expect(snapInsets({ left: 1.3, top: 2.7, right: 9.1, bottom: 8.2 }, 0)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });
});
