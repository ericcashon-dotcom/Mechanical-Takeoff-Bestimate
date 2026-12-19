/** Device-pixel sizing of the canvases (docs/ARCHITECTURE.md 9.5). */
import { describe, expect, it } from 'vitest';
import { MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, computeBacking, offDevicePixels } from '../../../src/engine/viewport';

describe('computeBacking', () => {
  it('takes the backing store from the device-pixel content box, not from css x devicePixelRatio', () => {
    // The case the spike found: 1200 x 763 CSS px at 150 % is 1800 x 1144 device px; round(763 x 1.5) is 1145.
    const backing = computeBacking({ width: 1200, height: 763 }, { inlineSize: 1800, blockSize: 1144 }, 1.5);
    expect(backing).toEqual({ css: { width: 1200, height: 763 }, width: 1800, height: 1144, scale: { x: 1.5, y: 1144 / 763 }, exact: true });
    expect(Math.round(763 * 1.5)).toBe(1145);
  });

  it('falls back to round(css x devicePixelRatio) only without the box, and says so', () => {
    expect(computeBacking({ width: 1200, height: 763 }, null, 1.5)).toMatchObject({ width: 1800, height: 1145, exact: false });
    expect(computeBacking({ width: 800.4, height: 600.6 }, null, 1)).toMatchObject({ width: 800, height: 601, scale: { x: 800 / 800.4, y: 601 / 600.6 } });
  });

  it('has nothing to draw on while the host has no area', () => {
    expect(computeBacking({ width: 0, height: 600 }, { inlineSize: 0, blockSize: 600 }, 1)).toBeNull();
    expect(computeBacking({ width: 800, height: 0 }, null, 1)).toBeNull();
    expect(computeBacking({ width: 0.2, height: 0.2 }, null, 1)).toBeNull();
  });

  it('throws for a canvas larger than a canvas can be, instead of drawing nothing', () => {
    expect(() => computeBacking({ width: 40000, height: 100 }, { inlineSize: MAX_CANVAS_SIDE + 1, blockSize: 100 }, 1)).toThrow(/more than a canvas can hold/);
    expect(() => computeBacking({ width: 20000, height: 20000 }, { inlineSize: 20000, blockSize: 20000 }, 1)).toThrow(/more than a canvas can hold/);
    expect(20000 * 20000).toBeGreaterThan(MAX_CANVAS_PIXELS);
    expect(computeBacking({ width: 16384, height: 16384 }, { inlineSize: 16384, blockSize: 16384 }, 1)?.width).toBe(16384);
  });
});

describe('offDevicePixels', () => {
  it('says nothing for a host on whole device pixels', () => {
    expect(offDevicePixels({ left: 53, top: 37, width: 1347, height: 823 }, 1)).toBeNull();
    expect(offDevicePixels({ left: 52, top: 36, width: 948, height: 564 }, 1.5)).toBeNull();
    expect(offDevicePixels({ left: 52, top: 36, width: 948, height: 564 }, 1.25)).toBeNull();
    // The layout's own rounding (a third of a pixel written as 0.333333) is not a report.
    expect(offDevicePixels({ left: 100 / 3, top: 0, width: 200 / 3, height: 400 / 3 }, 1.5)).toBeNull();
  });

  it('names the sides that fall between device pixels at 125 % and 150 %', () => {
    // The case measured in the pinned Electron: a host at (53, 37) CSS px at 150 %.
    const said = offDevicePixels({ left: 53, top: 37, width: 947, height: 563 }, 1.5);
    expect(said).toContain('left 53 CSS px = 79.5 device px');
    expect(said).toContain('top 37 CSS px = 55.5 device px');
    expect(said).toContain('width 947 CSS px = 1420.5 device px');
    expect(said).toContain('height 563 CSS px = 844.5 device px');
    expect(offDevicePixels({ left: 52, top: 37, width: 948, height: 564 }, 1.25)).toMatch(/^the canvas host is not on whole device pixels at devicePixelRatio 1.25: top 37 CSS px = 46.25 device px$/);
  });
});
