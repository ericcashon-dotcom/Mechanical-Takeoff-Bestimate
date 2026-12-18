/**
 * The level-0 rule of docs/ARCHITECTURE.md 8.4, on its own: which factor a page gets and
 * the size that comes out. The page is described the way the worker describes it: its
 * viewport size at a scale, and the images it paints with their corners on the page.
 */
import { describe, expect, it } from 'vitest';
import { chooseLevel0, displayedImageSize, nativeScale } from '../../../src/raster/level0';
import type { PaintedImage, ViewportSizeAt } from '../../../src/raster/level0';

/** A page of `w` x `h` points as displayed. */
const page =
  (w: number, h: number): ViewportSizeAt =>
  (scale) => ({ width: w * scale, height: h * scale });

/** An image of iw x ih stored pixels drawn over the rectangle (x0, y0)-(x1, y1) of the page, upright. */
function upright(iw: number, ih: number, x0: number, y0: number, x1: number, y1: number): PaintedImage {
  // PDF images have their first row at the top: unit (0,0) is the bottom left of the picture.
  return {
    width: iw,
    height: ih,
    corners: [
      [x0, y1],
      [x1, y1],
      [x1, y0],
      [x0, y0],
    ],
  };
}

function level0(images: readonly PaintedImage[], w: number, h: number) {
  const got = chooseLevel0(images, page(w, h));
  if (!got.ok) throw new Error('refused');
  return got.level0;
}

describe('8.4 step 2: the scan at its own resolution', () => {
  it('a 300 DPI scan that covers its page keeps its own pixels', () => {
    // plan-arch-d-g4.pdf: 2616 x 1764.24 pt, image 10900 x 7351.
    const got = level0([upright(10900, 7351, 0, 0, 2616, 1764.24)], 2616, 1764.24);
    expect(got).toMatchObject({ rule: 'native', widthPx: 10900, heightPx: 7351, cappedDpi: null });
    expect(got.pxPerPoint).toBe(10900 / 2616);
    expect(got.pxPerInch).toBe(72 * (10900 / 2616));
  });

  it('a 200 DPI scan stays at 200 DPI, a 150 DPI scan at 150', () => {
    expect(level0([upright(7250, 4876, 0, 0, 2610, 1755.36)], 2610, 1755.36)).toMatchObject({ rule: 'native', widthPx: 7250, heightPx: 4876 });
    expect(level0([upright(1650, 1275, 0, 0, 792, 612)], 792, 612)).toMatchObject({ rule: 'native', widthPx: 1650, heightPx: 1275, pxPerInch: 150 });
  });

  it('a page turned by /Rotate 90 gives the image in displayed orientation', () => {
    // plan-rotate-flag.pdf: displayed 1728 x 2592 pt, image stored 10800 x 7200. The image's
    // x axis runs down the displayed page.
    const turned: PaintedImage = {
      width: 10800,
      height: 7200,
      corners: [
        [0, 0],
        [0, 2592],
        [1728, 2592],
        [1728, 0],
      ],
    };
    expect(displayedImageSize(turned, 1728, 2592)).toEqual({ width: 7200, height: 10800 });
    expect(level0([turned], 1728, 2592)).toMatchObject({ rule: 'native', widthPx: 7200, heightPx: 10800, pxPerInch: 300 });
  });

  it('a half turn and a mirror image still cover the page', () => {
    const half: PaintedImage = { width: 1650, height: 1275, corners: [[792, 0], [0, 0], [0, 612], [792, 612]] };
    expect(level0([half], 792, 612)).toMatchObject({ rule: 'native', widthPx: 1650, heightPx: 1275 });
  });

  it('an image that falls short of the page box, or overhangs it, does not qualify', () => {
    // Half an image pixel is the tolerance: 0.5 / s viewport units.
    const s = 1650 / 792;
    const within = upright(1650, 1275, 0.4 / s, 0, 792, 612);
    const beyond = upright(1650, 1275, 0.6 / s, 0, 792, 612);
    expect(nativeScale([within], page(792, 612))).toBe(s);
    expect(nativeScale([beyond], page(792, 612))).toBeNull();
    expect(level0([beyond], 792, 612)).toMatchObject({ rule: 'default', widthPx: 3300, heightPx: 2550, pxPerInch: 300 });
    expect(nativeScale([upright(1650, 1275, -5, -5, 797, 617)], page(792, 612))).toBeNull();
    // The canary's page: a 64 px box in the middle of a 128 pt page.
    expect(nativeScale([upright(64, 64, 32, 32, 96, 96)], page(128, 128))).toBeNull();
  });

  it('pixels that are not square on the page do not qualify', () => {
    // 1650 px across 792 pt, but 1300 px down 612 pt: no one factor reproduces both sides.
    expect(nativeScale([upright(1650, 1300, 0, 0, 792, 612)], page(792, 612))).toBeNull();
    expect(level0([upright(1650, 1300, 0, 0, 792, 612)], 792, 612).rule).toBe('default');
  });

  it('two images, or none, do not qualify', () => {
    const one = upright(1650, 1275, 0, 0, 792, 612);
    expect(nativeScale([one, one], page(792, 612))).toBeNull();
    expect(nativeScale([], page(792, 612))).toBeNull();
  });

  it('above 400 DPI, or above 200,000,000 pixels, the scan is not kept at its own resolution', () => {
    // 401 DPI on a letter page.
    expect(nativeScale([upright(4411, 3409, 0, 0, 792, 612.05)], page(792, 612.05))).toBeNull();
    // Exactly 400 DPI qualifies.
    expect(level0([upright(4400, 3400, 0, 0, 792, 612)], 792, 612)).toMatchObject({ rule: 'native', pxPerInch: 400 });
    // plan-arch-e-400dpi-jpeg.pdf: 19200 x 14400 = 276 MP at 400 DPI -> 300 DPI.
    const big = level0([upright(19200, 14400, 0, 0, 3456, 2592)], 3456, 2592);
    expect(big).toMatchObject({ rule: 'default', widthPx: 14400, heightPx: 10800, pxPerInch: 300, cappedDpi: null });
  });
});

describe('8.4 step 3: 300 DPI otherwise', () => {
  it('a vector page', () => {
    const got = level0([], 2592, 1728);
    expect(got).toMatchObject({ rule: 'default', widthPx: 10800, heightPx: 7200, pxPerInch: 300, cappedDpi: null });
    expect(got.pxPerPoint).toBe(300 / 72);
  });

  it('the size is Math.round of the viewport at the one factor', () => {
    // 1764.24 pt at 300/72 is 7351.0 exactly; 1755.12 pt is 7313.0; 612.1 pt is 2550.4 -> 2550.
    expect(level0([], 2616, 1764.24)).toMatchObject({ widthPx: 10900, heightPx: 7351 });
    expect(level0([], 792.2, 612.1)).toMatchObject({ widthPx: Math.round((792.2 * 300) / 72), heightPx: 2550 });
  });
});

describe('8.4 step 4: the large-page cap', () => {
  it('lowers the factor to the largest whole DPI that fits 200,000,000 pixels', () => {
    // 60 x 48 in at 300 DPI is 259.2 MP. At d DPI: 2880 d^2 <= 200e6 -> d = 263.
    const got = level0([], 60 * 72, 48 * 72);
    expect(got).toMatchObject({ rule: 'capped', cappedDpi: 263, widthPx: 60 * 263, heightPx: 48 * 263, pxPerInch: 263 });
    expect(got.pxPerPoint).toBe(263 / 72);
    expect(got.widthPx * got.heightPx).toBeLessThanOrEqual(200_000_000);
    expect(60 * 264 * 48 * 264).toBeGreaterThan(200_000_000);
  });

  it('a 48 x 36 in page at 300 DPI is 155.5 MP and passes uncapped', () => {
    expect(level0([], 48 * 72, 36 * 72)).toMatchObject({ rule: 'default', widthPx: 14400, heightPx: 10800 });
  });

  it('a page that does not fit even at 1 DPI is refused', () => {
    const got = chooseLevel0([], page(20000 * 72, 20000 * 72));
    expect(got).toEqual({ ok: false, reason: 'too-large', widthPt: 20000 * 72, heightPt: 20000 * 72 });
    // 14142 x 14142 in at 1 DPI is just under 200 MP.
    expect(level0([], 14142 * 72, 14142 * 72)).toMatchObject({ rule: 'capped', cappedDpi: 1, widthPx: 14142, heightPx: 14142 });
  });
});
