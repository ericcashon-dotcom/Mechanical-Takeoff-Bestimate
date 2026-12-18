// Black-box tests of src/core/view.ts, written from the contract only
// (docs/core-notes.md "view.ts" and the TSDoc of each function).
//
// A view is { zoom, rotation, cx, cy }: zoom is CSS pixels per sheet pixel,
// rotation turns the sheet clockwise on screen, (cx, cy) is the sheet point at
// the centre of the viewport. With a viewport of CSS size (W, H):
//
//   screen = R(rotation) * (sheet - (cx, cy)) * zoom + (W/2, H/2)
//   R(0): (x, y) -> (x, y)     R(90): (x, y) -> (-y, x)
//   R(180): (x, y) -> (-x, -y) R(270): (x, y) -> (y, -x)
//
// What is seen must be where a click lands. Every expected value below is
// worked out by hand from those formulas; the working is in the comments.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  clampView,
  fitView,
  panBy,
  rotateBy,
  rotatePoint90,
  screenToSheet,
  sheetToScreen,
  unrotatePoint90,
  visibleSheetBounds,
  zoomAt,
  zoomLimits,
} from '../../../src/core/index';
import type { CoreErrorCode, Point, Rotation, Size, View, ZoomLimits } from '../../../src/core/index';
import { deepFreeze, expectClose, expectCoreError, expectNoNegativeZero, expectPointClose } from './helpers';

const RUNS = { seed: 20261217, numRuns: 500 };
const ROTS: readonly Rotation[] = [0, 90, 180, 270];
const pt = (x: number, y: number): Point => ({ x, y });
const view = (zoom: number, rotation: Rotation, cx: number, cy: number): View => ({ zoom, rotation, cx, cy });

// The main hand-worked set-up: a non-square viewport, centre (500, 300).
const VP: Size = { width: 1000, height: 600 };
// zoom 2, looking at sheet point (300, 200).
const BASE = { zoom: 2, cx: 300, cy: 200 } as const;
const at = (rotation: Rotation): View => ({ ...BASE, rotation });

describe('MAX_ZOOM', () => {
  it('is 16 CSS pixels per sheet pixel', () => {
    expect(MAX_ZOOM).toBe(16);
  });
});

// ---------------------------------------------------------------------------
// sheetToScreen
// ---------------------------------------------------------------------------

describe('sheetToScreen', () => {
  it('matches the documented examples', () => {
    const viewport = { width: 800, height: 600 };
    const v = view(0.5, 0, 1000, 500);
    expect(sheetToScreen(v, viewport, pt(1000, 500))).toStrictEqual({ x: 400, y: 300 });
    expect(sheetToScreen(v, viewport, pt(1100, 520))).toStrictEqual({ x: 450, y: 310 });
    expect(sheetToScreen({ ...v, rotation: 90 }, viewport, pt(1100, 520))).toStrictEqual({ x: 390, y: 350 });
    expect(sheetToScreen({ ...v, rotation: 180 }, viewport, pt(1100, 520))).toStrictEqual({ x: 350, y: 290 });
    expect(sheetToScreen({ ...v, rotation: 270 }, viewport, pt(1100, 520))).toStrictEqual({ x: 410, y: 250 });
  });

  it('places a point for all four rotations on a non-square viewport (worked by hand)', () => {
    // Sheet point (310, 195) is (dx, dy) = (10, -5) from the view centre; zoom 2; viewport centre (500, 300).
    const p = pt(310, 195);
    // rotation 0:   (10, -5)  -> (20, -10)  + (500, 300)
    expect(sheetToScreen(at(0), VP, p)).toStrictEqual({ x: 520, y: 290 });
    // rotation 90:  (-dy, dx) = (5, 10)    -> (10, 20)   + (500, 300)
    expect(sheetToScreen(at(90), VP, p)).toStrictEqual({ x: 510, y: 320 });
    // rotation 180: (-10, 5)  -> (-20, 10)  + (500, 300)
    expect(sheetToScreen(at(180), VP, p)).toStrictEqual({ x: 480, y: 310 });
    // rotation 270: (dy, -dx) = (-5, -10)  -> (-10, -20) + (500, 300)
    expect(sheetToScreen(at(270), VP, p)).toStrictEqual({ x: 490, y: 280 });
  });

  it('shows the view centre at the viewport centre at every rotation', () => {
    for (const r of ROTS) {
      expect(sheetToScreen(at(r), VP, pt(300, 200))).toStrictEqual({ x: 500, y: 300 });
      expect(sheetToScreen(view(0.37, r, -12.5, 9000.25), { width: 1280, height: 720 }, pt(-12.5, 9000.25))).toStrictEqual(
        { x: 640, y: 360 },
      );
    }
  });

  it('puts the sheet corner (0,0) where a clockwise turn puts it (full-size sheet, zoomed out)', () => {
    // Sheet 14400 x 10800 centred in a 1280 x 720 viewport at zoom 0.25: it is drawn 3600 x 2700 CSS px
    // (2700 x 3600 when turned a quarter), centred on (640, 360).
    const vp: Size = { width: 1280, height: 720 };
    const v = (r: Rotation): View => view(0.25, r, 7200, 5400);
    // rotation 0: the sheet's top-left is the top-left of the drawn sheet: (640 - 1800, 360 - 1350)
    expect(sheetToScreen(v(0), vp, pt(0, 0))).toStrictEqual({ x: -1160, y: -990 });
    // rotation 90: it is the top-right of the drawn sheet: (640 + 1350, 360 - 1800)
    expect(sheetToScreen(v(90), vp, pt(0, 0))).toStrictEqual({ x: 1990, y: -1440 });
    // rotation 180: the bottom-right: (640 + 1800, 360 + 1350)
    expect(sheetToScreen(v(180), vp, pt(0, 0))).toStrictEqual({ x: 2440, y: 1710 });
    // rotation 270: the bottom-left: (640 - 1350, 360 + 1800)
    expect(sheetToScreen(v(270), vp, pt(0, 0))).toStrictEqual({ x: -710, y: 2160 });
  });

  it('turns the sheet clockwise: +x on the sheet runs right, down, left, up on screen', () => {
    const centre = pt(300, 200);
    const east = pt(301, 200); // one sheet pixel to the right of the centre
    const south = pt(300, 201); // one sheet pixel below the centre
    const stepOf = (r: Rotation, q: Point): Point => {
      const a = sheetToScreen(at(r), VP, centre);
      const b = sheetToScreen(at(r), VP, q);
      return { x: b.x - a.x, y: b.y - a.y };
    };
    // zoom 2: one sheet pixel is two CSS pixels
    expect(stepOf(0, east)).toStrictEqual({ x: 2, y: 0 });
    expect(stepOf(90, east)).toStrictEqual({ x: 0, y: 2 });
    expect(stepOf(180, east)).toStrictEqual({ x: -2, y: 0 });
    expect(stepOf(270, east)).toStrictEqual({ x: 0, y: -2 });
    // +y on the sheet runs down, left, up, right
    expect(stepOf(0, south)).toStrictEqual({ x: 0, y: 2 });
    expect(stepOf(90, south)).toStrictEqual({ x: -2, y: 0 });
    expect(stepOf(180, south)).toStrictEqual({ x: 0, y: -2 });
    expect(stepOf(270, south)).toStrictEqual({ x: 2, y: 0 });
  });

  it('scales distances from the centre by the zoom', () => {
    // (dx, dy) = (100, 40) at zoom 0.125: (12.5, 5) from the viewport centre.
    expect(sheetToScreen(view(0.125, 0, 0, 0), VP, pt(100, 40))).toStrictEqual({ x: 512.5, y: 305 });
    // at zoom 16: (1600, 640)
    expect(sheetToScreen(view(16, 0, 0, 0), VP, pt(100, 40))).toStrictEqual({ x: 2100, y: 940 });
  });

  it('works in a collapsed viewport', () => {
    expect(sheetToScreen(at(0), { width: 0, height: 0 }, pt(310, 195))).toStrictEqual({ x: 20, y: -10 });
    expect(sheetToScreen(at(90), { width: 0, height: 600 }, pt(310, 195))).toStrictEqual({ x: 10, y: 320 });
  });

  it('agrees with rotatePoint90: screen = corner of the turned sheet + zoom * turned position', () => {
    // The sheet point shown at the top-left of the turned sheet is unrotatePoint90((0,0)).
    const size: Size = { width: 400, height: 300 };
    const vp: Size = { width: 1280, height: 720 };
    for (const r of ROTS) {
      const v = view(0.5, r, 130, 70);
      const origin = sheetToScreen(v, vp, unrotatePoint90(pt(0, 0), r, size));
      for (const p of [pt(0, 0), pt(400, 300), pt(10, 20), pt(399, 1), pt(200, 150)]) {
        const turned = rotatePoint90(p, r, size);
        expect(sheetToScreen(v, vp, p), `rotation ${r}, point (${p.x}, ${p.y})`).toStrictEqual({
          x: origin.x + 0.5 * turned.x,
          y: origin.y + 0.5 * turned.y,
        });
      }
    }
  });
});

// ---------------------------------------------------------------------------
// screenToSheet
// ---------------------------------------------------------------------------

describe('screenToSheet', () => {
  it('matches the documented examples', () => {
    const viewport = { width: 800, height: 600 };
    const v = view(0.5, 0, 1000, 500);
    expect(screenToSheet(v, viewport, pt(400, 300))).toStrictEqual({ x: 1000, y: 500 });
    expect(screenToSheet(v, viewport, pt(450, 310))).toStrictEqual({ x: 1100, y: 520 });
    expect(screenToSheet({ ...v, rotation: 90 }, viewport, pt(450, 310))).toStrictEqual({ x: 1020, y: 400 });
    expect(screenToSheet({ ...v, rotation: 180 }, viewport, pt(450, 310))).toStrictEqual({ x: 900, y: 480 });
    expect(screenToSheet({ ...v, rotation: 270 }, viewport, pt(450, 310))).toStrictEqual({ x: 980, y: 600 });
  });

  it('finds the sheet point under a click for all four rotations (worked by hand)', () => {
    // Click at (520, 290): (20, -10) from the viewport centre, (sx, sy) = (10, -5) sheet pixels at zoom 2.
    const click = pt(520, 290);
    // rotation 0:   (10, -5)               + (300, 200)
    expect(screenToSheet(at(0), VP, click)).toStrictEqual({ x: 310, y: 195 });
    // rotation 90:  (sy, -sx) = (-5, -10)  + (300, 200)
    expect(screenToSheet(at(90), VP, click)).toStrictEqual({ x: 295, y: 190 });
    // rotation 180: (-10, 5)               + (300, 200)
    expect(screenToSheet(at(180), VP, click)).toStrictEqual({ x: 290, y: 205 });
    // rotation 270: (-sy, sx) = (5, 10)    + (300, 200)
    expect(screenToSheet(at(270), VP, click)).toStrictEqual({ x: 305, y: 210 });
  });

  it('maps the viewport centre to the view centre at every rotation', () => {
    for (const r of ROTS) {
      expect(screenToSheet(at(r), VP, pt(500, 300))).toStrictEqual({ x: 300, y: 200 });
    }
  });

  it('maps the top-left corner of the viewport (worked by hand)', () => {
    // (0, 0) is (-500, -300) from the centre: (sx, sy) = (-250, -150).
    expect(screenToSheet(at(0), VP, pt(0, 0))).toStrictEqual({ x: 50, y: 50 });
    expect(screenToSheet(at(90), VP, pt(0, 0))).toStrictEqual({ x: 150, y: 450 }); // (sy, -sx) = (-150, 250)
    expect(screenToSheet(at(180), VP, pt(0, 0))).toStrictEqual({ x: 550, y: 350 }); // (250, 150)
    expect(screenToSheet(at(270), VP, pt(0, 0))).toStrictEqual({ x: 450, y: -50 }); // (-sy, sx) = (150, -250)
  });

  it('accepts positions outside the viewport', () => {
    // (-100, 700): (-600, 400) from the centre: (-300, 200) sheet pixels.
    expect(screenToSheet(at(0), VP, pt(-100, 700))).toStrictEqual({ x: 0, y: 400 });
    expect(screenToSheet(at(90), VP, pt(-100, 700))).toStrictEqual({ x: 500, y: 500 }); // (200, 300)
  });

  it('is the exact inverse of sheetToScreen for the worked examples, both ways', () => {
    const p = pt(310, 195);
    const screens: Record<Rotation, Point> = {
      0: pt(520, 290),
      90: pt(510, 320),
      180: pt(480, 310),
      270: pt(490, 280),
    };
    for (const r of ROTS) {
      expect(screenToSheet(at(r), VP, screens[r]), `rotation ${r}`).toStrictEqual({ x: 310, y: 195 });
      expect(sheetToScreen(at(r), VP, screenToSheet(at(r), VP, screens[r])), `rotation ${r}`).toStrictEqual(screens[r]);
      expect(screenToSheet(at(r), VP, sheetToScreen(at(r), VP, p)), `rotation ${r}`).toStrictEqual({ x: 310, y: 195 });
    }
    // the documented example, all rotations
    const viewport = { width: 800, height: 600 };
    for (const r of ROTS) {
      const v = view(0.5, r, 1000, 500);
      const there = sheetToScreen(v, viewport, pt(1100, 520));
      expect(screenToSheet(v, viewport, there)).toStrictEqual({ x: 1100, y: 520 });
    }
  });

  it('is exact for whole pixels at power-of-two zooms (no drift between what is seen and what is clicked)', () => {
    for (const zoom of [0.125, 0.25, 0.5, 1, 2, 4, 8, 16]) {
      for (const r of ROTS) {
        const v = view(zoom, r, 7200, 5400);
        const vp: Size = { width: 1280, height: 720 };
        for (const p of [pt(0, 0), pt(14400, 10800), pt(7201, 5399), pt(123, 9876)]) {
          const back = screenToSheet(v, vp, sheetToScreen(v, vp, p));
          expect(back, `zoom ${zoom}, rotation ${r}`).toStrictEqual({ x: p.x, y: p.y });
        }
      }
    }
  });

  describe('round trip (property)', () => {
    const anyView = fc.record({
      zoom: fc.double({ min: 0.01, max: 16, noNaN: true }),
      rotation: fc.constantFrom<Rotation>(0, 90, 180, 270),
      cx: fc.double({ min: -20000, max: 40000, noNaN: true }),
      cy: fc.double({ min: -20000, max: 40000, noNaN: true }),
    });
    const anyViewport = fc.record({
      width: fc.double({ min: 0, max: 4000, noNaN: true }),
      height: fc.double({ min: 0, max: 4000, noNaN: true }),
    });

    it('screenToSheet(sheetToScreen(p)) is p, for random views, rotations and viewports', () => {
      fc.assert(
        fc.property(
          anyView,
          anyViewport,
          fc.double({ min: -20000, max: 40000, noNaN: true }),
          fc.double({ min: -20000, max: 40000, noNaN: true }),
          (v, vp, x, y) => {
            const screen = sheetToScreen(v, vp, pt(x, y));
            expectNoNegativeZero(screen);
            const back = screenToSheet(v, vp, screen);
            expectNoNegativeZero(back);
            // Sheet pixels: a millionth of a pixel is far below anything that matters, far above rounding.
            expectPointClose(back, pt(x, y), 1e-9, 1e-6);
          },
        ),
        RUNS,
      );
    });

    it('sheetToScreen(screenToSheet(q)) is q, for random views, rotations and viewports', () => {
      fc.assert(
        fc.property(
          anyView,
          anyViewport,
          fc.double({ min: -1000, max: 5000, noNaN: true }),
          fc.double({ min: -1000, max: 5000, noNaN: true }),
          (v, vp, x, y) => {
            const sheet = screenToSheet(v, vp, pt(x, y));
            const back = sheetToScreen(v, vp, sheet);
            expectPointClose(back, pt(x, y), 1e-9, 1e-6);
          },
        ),
        RUNS,
      );
    });

    it('is exact for integer pixels at power-of-two zooms and even viewports', () => {
      fc.assert(
        fc.property(
          fc.constantFrom(0.125, 0.25, 0.5, 1, 2, 4, 8, 16),
          fc.constantFrom<Rotation>(0, 90, 180, 270),
          fc.integer({ min: -20000, max: 40000 }),
          fc.integer({ min: -20000, max: 40000 }),
          fc.integer({ min: 0, max: 2000 }),
          fc.integer({ min: 0, max: 2000 }),
          fc.integer({ min: -20000, max: 40000 }),
          fc.integer({ min: -20000, max: 40000 }),
          (zoom, rotation, cx, cy, halfW, halfH, x, y) => {
            const v = view(zoom, rotation, cx, cy);
            const vp: Size = { width: 2 * halfW, height: 2 * halfH };
            expect(screenToSheet(v, vp, sheetToScreen(v, vp, pt(x, y)))).toStrictEqual({ x, y });
          },
        ),
        RUNS,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// zoomAt
// ---------------------------------------------------------------------------

describe('zoomAt', () => {
  const LIMITS: ZoomLimits = { min: 0.1, max: 16 };

  it('matches the documented examples', () => {
    const viewport = { width: 800, height: 600 };
    const v = view(0.5, 0, 1000, 500);
    const limits = { min: 0.05, max: 16 };
    expect(zoomAt(v, viewport, pt(600, 200), 2, limits)).toStrictEqual({ zoom: 1, rotation: 0, cx: 1200, cy: 400 });
    expect(zoomAt({ ...v, rotation: 90 }, viewport, pt(600, 200), 2, limits)).toStrictEqual({
      zoom: 1,
      rotation: 90,
      cx: 900,
      cy: 300,
    });
    expect(zoomAt(v, viewport, pt(600, 200), 100, limits)).toStrictEqual({
      zoom: 16,
      rotation: 0,
      cx: 1387.5,
      cy: 306.25,
    });
    expect(zoomAt(v, viewport, pt(600, 200), 1, limits)).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 1000, cy: 500 });
  });

  it('keeps the sheet point under the cursor fixed, for all four rotations (worked by hand)', () => {
    // Cursor at (700, 100): (200, -200) from the viewport centre, (sx, sy) = (100, -100) at zoom 2.
    // Zooming in by 2: new zoom 4, k = 2 / 4 = 0.5, new centre = s + (c - s) * 0.5.
    const cursor = pt(700, 100);
    // rotation 0: s = (400, 100); centre (400 - 50, 100 + 50)
    expect(zoomAt(at(0), VP, cursor, 2, LIMITS)).toStrictEqual({ zoom: 4, rotation: 0, cx: 350, cy: 150 });
    // rotation 90: s = (300 - 100, 200 - 100) = (200, 100); centre (250, 150)
    expect(zoomAt(at(90), VP, cursor, 2, LIMITS)).toStrictEqual({ zoom: 4, rotation: 90, cx: 250, cy: 150 });
    // rotation 180: s = (200, 300); centre (250, 250)
    expect(zoomAt(at(180), VP, cursor, 2, LIMITS)).toStrictEqual({ zoom: 4, rotation: 180, cx: 250, cy: 250 });
    // rotation 270: s = (400, 300); centre (350, 250)
    expect(zoomAt(at(270), VP, cursor, 2, LIMITS)).toStrictEqual({ zoom: 4, rotation: 270, cx: 350, cy: 250 });

    // and the point under the cursor really is the same before and after
    const under: Record<Rotation, Point> = { 0: pt(400, 100), 90: pt(200, 100), 180: pt(200, 300), 270: pt(400, 300) };
    for (const r of ROTS) {
      expect(screenToSheet(at(r), VP, cursor), `before, rotation ${r}`).toStrictEqual(under[r]);
      const zoomed = zoomAt(at(r), VP, cursor, 2, LIMITS);
      expect(screenToSheet(zoomed, VP, cursor), `after, rotation ${r}`).toStrictEqual(under[r]);
      expect(sheetToScreen(zoomed, VP, under[r]), `after, rotation ${r}`).toStrictEqual({ x: 700, y: 100 });
    }
  });

  it('zooms out about the cursor as well', () => {
    // factor 0.5: zoom 1, k = 2; rotation 0: s = (400, 100); centre = (400 + (300 - 400) * 2, 100 + (200 - 100) * 2).
    const out = zoomAt(at(0), VP, pt(700, 100), 0.5, LIMITS);
    expect(out).toStrictEqual({ zoom: 1, rotation: 0, cx: 200, cy: 300 });
    expect(screenToSheet(out, VP, pt(700, 100))).toStrictEqual({ x: 400, y: 100 });
  });

  it('keeps the cursor point fixed when the zoom is clamped to the maximum', () => {
    // factor 100 would give 200; clamped to 16; k = 2 / 16 = 0.125; s = (400, 100).
    const clamped = zoomAt(at(0), VP, pt(700, 100), 100, LIMITS);
    expect(clamped).toStrictEqual({ zoom: 16, rotation: 0, cx: 387.5, cy: 112.5 });
    expect(screenToSheet(clamped, VP, pt(700, 100))).toStrictEqual({ x: 400, y: 100 });
    // the same at rotation 90: s = (200, 100); centre (200 + 100 * 0.125, 100 + 100 * 0.125)
    const clamped90 = zoomAt(at(90), VP, pt(700, 100), 100, LIMITS);
    expect(clamped90).toStrictEqual({ zoom: 16, rotation: 90, cx: 212.5, cy: 112.5 });
    expect(screenToSheet(clamped90, VP, pt(700, 100))).toStrictEqual({ x: 200, y: 100 });
  });

  it('keeps the cursor point fixed when the zoom is clamped to the minimum', () => {
    // factor 0.01 would give 0.02; clamped to 0.5; k = 2 / 0.5 = 4; s = (400, 100).
    const limits = { min: 0.5, max: 16 };
    const clamped = zoomAt(at(0), VP, pt(700, 100), 0.01, limits);
    expect(clamped).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 0, cy: 500 });
    expect(screenToSheet(clamped, VP, pt(700, 100))).toStrictEqual({ x: 400, y: 100 });
    // rotation 270: s = (400, 300); centre (400 + (300 - 400) * 4, 300 + (200 - 300) * 4)
    const clamped270 = zoomAt(at(270), VP, pt(700, 100), 0.01, limits);
    expect(clamped270).toStrictEqual({ zoom: 0.5, rotation: 270, cx: 0, cy: -100 });
    expect(screenToSheet(clamped270, VP, pt(700, 100))).toStrictEqual({ x: 400, y: 300 });
  });

  it('changes nothing when the zoom cannot change', () => {
    // already at the maximum, zooming in: cx and cy must come back exactly, however awkward they are
    const awkward = view(16, 90, 0.1 + 0.2, 1 / 3);
    const same = zoomAt(awkward, VP, pt(123.456, 78.9), 2, LIMITS);
    expect(same).toStrictEqual({ zoom: 16, rotation: 90, cx: 0.1 + 0.2, cy: 1 / 3 });
    expect(same).not.toBe(awkward);
    // already at the minimum, zooming out
    const low = view(0.1, 180, 0.7, -0.3);
    expect(zoomAt(low, VP, pt(999, 1), 0.5, LIMITS)).toStrictEqual({ zoom: 0.1, rotation: 180, cx: 0.7, cy: -0.3 });
    // factor 1
    expect(zoomAt(at(270), VP, pt(1, 2), 1, LIMITS)).toStrictEqual({ zoom: 2, rotation: 270, cx: 300, cy: 200 });
  });

  it('zooming about the centre of the viewport leaves the centre alone', () => {
    for (const r of ROTS) {
      expect(zoomAt(at(r), VP, pt(500, 300), 2, LIMITS)).toStrictEqual({ zoom: 4, rotation: r, cx: 300, cy: 200 });
      expect(zoomAt(at(r), VP, pt(500, 300), 0.25, LIMITS)).toStrictEqual({ zoom: 0.5, rotation: r, cx: 300, cy: 200 });
    }
  });

  it('brings a view that is outside the limits inside them, still about the cursor', () => {
    // zoom 32 with a maximum of 16, factor 1: new zoom 16, k = 2.
    // Cursor (820, 300): 320 px right of centre = 10 sheet px at zoom 32: s = (310, 200).
    // centre = (310 + (300 - 310) * 2, 200) = (290, 200).
    const tooFar = view(32, 0, 300, 200);
    const fixed = zoomAt(tooFar, VP, pt(820, 300), 1, LIMITS);
    expect(fixed).toStrictEqual({ zoom: 16, rotation: 0, cx: 290, cy: 200 });
    expect(screenToSheet(fixed, VP, pt(820, 300))).toStrictEqual({ x: 310, y: 200 });
    // zoom 0.05 with a minimum of 0.1, factor 1: new zoom 0.1.
    const tooSmall = zoomAt(view(0.05, 0, 300, 200), VP, pt(500, 300), 1, LIMITS);
    expect(tooSmall).toStrictEqual({ zoom: 0.1, rotation: 0, cx: 300, cy: 200 });
  });

  it('gives exactly the clamped product as the new zoom', () => {
    expect(zoomAt(view(0.3, 0, 0, 0), VP, pt(0, 0), 1.1, LIMITS).zoom).toBe(0.3 * 1.1);
    expect(zoomAt(view(0.3, 0, 0, 0), VP, pt(0, 0), 1000, LIMITS).zoom).toBe(16);
    expect(zoomAt(view(0.3, 0, 0, 0), VP, pt(0, 0), 0.001, LIMITS).zoom).toBe(0.1);
    // limits may be a single value
    expect(zoomAt(view(0.3, 0, 0, 0), VP, pt(500, 300), 7, { min: 1, max: 1 })).toStrictEqual({
      zoom: 1,
      rotation: 0,
      cx: 0,
      cy: 0,
    });
  });

  it('works in a collapsed viewport', () => {
    // viewport 0 x 0: the cursor (0, 0) is the centre.
    expect(zoomAt(at(0), { width: 0, height: 0 }, pt(0, 0), 2, LIMITS)).toStrictEqual({
      zoom: 4,
      rotation: 0,
      cx: 300,
      cy: 200,
    });
  });

  it('refuses a factor or limits outside their domain', () => {
    const cursor = pt(700, 100);
    expectCoreError(() => zoomAt(at(0), VP, cursor, 0, LIMITS), 'INVALID_ARGUMENT');
    expectCoreError(() => zoomAt(at(0), VP, cursor, -2, LIMITS), 'INVALID_ARGUMENT');
    expectCoreError(() => zoomAt(at(0), VP, cursor, NaN, LIMITS), 'NON_FINITE');
    expectCoreError(() => zoomAt(at(0), VP, cursor, Infinity, LIMITS), 'NON_FINITE');
    expectCoreError(() => zoomAt(at(0), VP, cursor, 2, { min: 0, max: 16 }), 'INVALID_ARGUMENT');
    expectCoreError(() => zoomAt(at(0), VP, cursor, 2, { min: -1, max: 16 }), 'INVALID_ARGUMENT');
    expectCoreError(() => zoomAt(at(0), VP, cursor, 2, { min: 4, max: 2 }), 'INVALID_ARGUMENT');
    expectCoreError(() => zoomAt(at(0), VP, cursor, 2, { min: NaN, max: 16 }), 'NON_FINITE');
    expectCoreError(() => zoomAt(at(0), VP, cursor, 2, { min: 0.1, max: Infinity }), 'NON_FINITE');
    expectCoreError(() => zoomAt(at(0), VP, pt(NaN, 100), 2, LIMITS), 'NON_FINITE');
    expectCoreError(() => zoomAt(at(0), VP, pt(700, -Infinity), 2, LIMITS), 'NON_FINITE');
    // finite first
    expectCoreError(() => zoomAt(at(0), VP, cursor, NaN, { min: 4, max: 2 }), 'NON_FINITE');
  });

  it('keeps the cursor point fixed for random views, cursors, factors and limits, clamped or not (property)', () => {
    fc.assert(
      fc.property(
        fc.record({
          zoom: fc.double({ min: 0.01, max: 16, noNaN: true }),
          rotation: fc.constantFrom<Rotation>(0, 90, 180, 270),
          cx: fc.double({ min: -20000, max: 40000, noNaN: true }),
          cy: fc.double({ min: -20000, max: 40000, noNaN: true }),
        }),
        fc.record({
          width: fc.double({ min: 0, max: 4000, noNaN: true }),
          height: fc.double({ min: 0, max: 4000, noNaN: true }),
        }),
        fc.double({ min: -500, max: 4500, noNaN: true }),
        fc.double({ min: -500, max: 4500, noNaN: true }),
        fc.double({ min: 0.01, max: 100, noNaN: true }),
        fc.double({ min: 0.01, max: 1, noNaN: true }),
        fc.double({ min: 1, max: 16, noNaN: true }),
        (v, vp, x, y, factor, min, max) => {
          const cursor = pt(x, y);
          const limits = { min, max };
          const before = screenToSheet(v, vp, cursor);
          const zoomed = zoomAt(v, vp, cursor, factor, limits);
          // the zoom is exactly the clamped product
          expect(zoomed.zoom).toBe(Math.min(Math.max(v.zoom * factor, min), max));
          expect(zoomed.rotation).toBe(v.rotation);
          expectNoNegativeZero(zoomed);
          // the sheet point under the cursor has not moved
          expectPointClose(screenToSheet(zoomed, vp, cursor), before, 1e-9, 1e-6);
          // seen the other way: that sheet point is still drawn under the cursor
          expectPointClose(sheetToScreen(zoomed, vp, before), cursor, 1e-9, 1e-6);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// panBy
// ---------------------------------------------------------------------------

describe('panBy', () => {
  it('matches the documented examples', () => {
    const v = view(0.5, 0, 1000, 500);
    expect(panBy(v, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 940, cy: 520 });
    expect(panBy({ ...v, rotation: 90 }, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 90, cx: 1020, cy: 560 });
    expect(panBy({ ...v, rotation: 180 }, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 180, cx: 1060, cy: 480 });
    expect(panBy({ ...v, rotation: 270 }, 30, -10)).toStrictEqual({ zoom: 0.5, rotation: 270, cx: 980, cy: 440 });
  });

  it('moves the centre against the pointer, for all four rotations (worked by hand)', () => {
    // Pointer moves (40, -20) CSS px at zoom 2: (ux, uy) = (20, -10) sheet px.
    // rotation 0:   (rx, ry) = (20, -10):             centre (300 - 20, 200 + 10)
    expect(panBy(at(0), 40, -20)).toStrictEqual({ zoom: 2, rotation: 0, cx: 280, cy: 210 });
    // rotation 90:  (uy, -ux) = (-10, -20):           centre (310, 220)
    expect(panBy(at(90), 40, -20)).toStrictEqual({ zoom: 2, rotation: 90, cx: 310, cy: 220 });
    // rotation 180: (-20, 10):                        centre (320, 190)
    expect(panBy(at(180), 40, -20)).toStrictEqual({ zoom: 2, rotation: 180, cx: 320, cy: 190 });
    // rotation 270: (-uy, ux) = (10, 20):             centre (290, 180)
    expect(panBy(at(270), 40, -20)).toStrictEqual({ zoom: 2, rotation: 270, cx: 290, cy: 180 });
  });

  it('shifts every sheet point on screen by exactly the pointer movement', () => {
    for (const r of ROTS) {
      const panned = panBy(at(r), 40, -20);
      for (const p of [pt(310, 195), pt(0, 0), pt(14400, 10800), pt(300, 200)]) {
        const before = sheetToScreen(at(r), VP, p);
        const after = sheetToScreen(panned, VP, p);
        expect({ x: after.x - before.x, y: after.y - before.y }, `rotation ${r}`).toStrictEqual({ x: 40, y: -20 });
      }
    }
  });

  it('keeps the grabbed sheet point under the pointer', () => {
    // The pointer grabs the sheet at screen (620, 340) and drags to (660, 320).
    for (const r of ROTS) {
      const grabbed = screenToSheet(at(r), VP, pt(620, 340));
      const panned = panBy(at(r), 40, -20);
      expect(screenToSheet(panned, VP, pt(660, 320)), `rotation ${r}`).toStrictEqual(grabbed);
    }
  });

  it('does nothing for no movement, and two pans add up', () => {
    for (const r of ROTS) {
      expect(panBy(at(r), 0, 0)).toStrictEqual({ zoom: 2, rotation: r, cx: 300, cy: 200 });
      const twice = panBy(panBy(at(r), 40, -20), -10, 60);
      expect(twice).toStrictEqual(panBy(at(r), 30, 40));
    }
    // there and back again
    expect(panBy(panBy(at(90), 40, -20), -40, 20)).toStrictEqual({ zoom: 2, rotation: 90, cx: 300, cy: 200 });
  });

  it('pans further in sheet pixels when zoomed out', () => {
    // 40 CSS px at zoom 0.125 is 320 sheet px.
    expect(panBy(view(0.125, 0, 7200, 5400), 40, -20)).toStrictEqual({ zoom: 0.125, rotation: 0, cx: 6880, cy: 5560 });
    // 40 CSS px at zoom 16 is 2.5 sheet px.
    expect(panBy(view(16, 0, 7200, 5400), 40, -20)).toStrictEqual({ zoom: 16, rotation: 0, cx: 7197.5, cy: 5401.25 });
  });

  it('refuses a movement that is not finite', () => {
    expectCoreError(() => panBy(at(0), NaN, 0), 'NON_FINITE');
    expectCoreError(() => panBy(at(0), 0, Infinity), 'NON_FINITE');
    expectCoreError(() => panBy(at(0), -Infinity, 0), 'NON_FINITE');
  });

  it('shifts the picture by the pointer movement for random views (property)', () => {
    fc.assert(
      fc.property(
        fc.record({
          zoom: fc.double({ min: 0.01, max: 16, noNaN: true }),
          rotation: fc.constantFrom<Rotation>(0, 90, 180, 270),
          cx: fc.double({ min: -20000, max: 40000, noNaN: true }),
          cy: fc.double({ min: -20000, max: 40000, noNaN: true }),
        }),
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        fc.double({ min: -3000, max: 3000, noNaN: true }),
        fc.double({ min: 0, max: 14400, noNaN: true }),
        fc.double({ min: 0, max: 10800, noNaN: true }),
        (v, dx, dy, x, y) => {
          const panned = panBy(v, dx, dy);
          expect(panned.zoom).toBe(v.zoom);
          expect(panned.rotation).toBe(v.rotation);
          expectNoNegativeZero(panned);
          const before = sheetToScreen(v, VP, pt(x, y));
          const after = sheetToScreen(panned, VP, pt(x, y));
          expectClose(after.x - before.x, dx, 1e-9, 1e-6);
          expectClose(after.y - before.y, dy, 1e-9, 1e-6);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// rotateBy
// ---------------------------------------------------------------------------

describe('rotateBy', () => {
  it('matches the documented examples', () => {
    const v = view(0.5, 0, 1000, 500);
    expect(rotateBy(v, 1).rotation).toBe(90);
    expect(rotateBy(v, -1).rotation).toBe(270);
    expect(rotateBy({ ...v, rotation: 270 }, 1).rotation).toBe(0);
    expect(rotateBy({ ...v, rotation: 90 }, 6).rotation).toBe(270);
    expect(rotateBy(v, 0)).toStrictEqual({ zoom: 0.5, rotation: 0, cx: 1000, cy: 500 });
  });

  it('turns clockwise for positive steps and counter-clockwise for negative ones, from every rotation', () => {
    // [start][steps] -> end
    const table: readonly (readonly [Rotation, number, Rotation])[] = [
      [0, 1, 90],
      [90, 1, 180],
      [180, 1, 270],
      [270, 1, 0],
      [0, -1, 270],
      [90, -1, 0],
      [180, -1, 90],
      [270, -1, 180],
      [0, 2, 180],
      [90, 2, 270],
      [180, 2, 0],
      [270, 2, 90],
      [0, -2, 180],
      [270, -2, 90],
      [0, 3, 270],
      [90, 3, 0],
      [0, -3, 90],
      [180, -3, 270],
      [0, 4, 0],
      [90, 4, 90],
      [180, -4, 180],
      [270, 8, 270],
      [0, 5, 90],
      [0, -5, 270],
      [90, 7, 0],
      [90, -7, 180],
      [270, 1001, 0], // 1001 = 4 * 250 + 1
      [270, -1001, 180],
      [0, 1e15 + 1, 90], // 1e15 is a multiple of 4
      [0, -(1e15 + 1), 270],
      [0, Number.MAX_SAFE_INTEGER, 270], // 9007199254740991 = 4 * n + 3
      [90, 1e300, 90], // an integer, and a multiple of 4
    ];
    for (const [start, steps, end] of table) {
      expect(rotateBy(view(1, start, 10, 20), steps).rotation, `${start} + ${steps} quarter turns`).toBe(end);
    }
  });

  it('leaves zoom and centre alone, so the centre of the viewport stays put', () => {
    for (const r of ROTS) {
      for (const steps of [-3, -1, 0, 1, 2, 5]) {
        const turned = rotateBy(at(r), steps);
        expect(turned.zoom).toBe(2);
        expect(turned.cx).toBe(300);
        expect(turned.cy).toBe(200);
        expect(Object.keys(turned).sort()).toEqual(['cx', 'cy', 'rotation', 'zoom']);
        expect(sheetToScreen(turned, VP, pt(300, 200))).toStrictEqual({ x: 500, y: 300 });
      }
    }
  });

  it('treats a negative zero as zero turns', () => {
    expect(rotateBy(at(180), -0)).toStrictEqual({ zoom: 2, rotation: 180, cx: 300, cy: 200 });
  });

  it('returns a new view even for zero turns', () => {
    const v = deepFreeze(at(90));
    const same = rotateBy(v, 0);
    expect(same).toStrictEqual({ zoom: 2, rotation: 90, cx: 300, cy: 200 });
    expect(same).not.toBe(v);
    expect(rotateBy(v, 4)).not.toBe(v);
  });

  it('throws NON_INTEGER_TURNS for anything but an integer', () => {
    for (const steps of [0.5, -0.25, 1.0000001, NaN, Infinity, -Infinity, '1', null, undefined]) {
      expectCoreError(() => rotateBy(at(0), steps as never), 'NON_INTEGER_TURNS');
    }
  });

  it('four quarter turns in either direction come back, and turns add up (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<Rotation>(0, 90, 180, 270),
        fc.integer({ min: -1000, max: 1000 }),
        fc.integer({ min: -1000, max: 1000 }),
        (rotation, a, b) => {
          const v = view(1.5, rotation, 7, 9);
          const ra = rotateBy(v, a);
          expect([0, 90, 180, 270]).toContain(ra.rotation);
          // the integer arithmetic of the definition, written out: clockwise quarter turns modulo 4
          const k = (((rotation / 90 + a) % 4) + 4) % 4;
          expect(ra.rotation).toBe(k * 90);
          expect(rotateBy(ra, b)).toStrictEqual(rotateBy(v, a + b));
          expect(rotateBy(ra, -a)).toStrictEqual({ zoom: 1.5, rotation, cx: 7, cy: 9 });
          expect(rotateBy(v, a + 4)).toStrictEqual(ra);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// fitView
// ---------------------------------------------------------------------------

describe('fitView', () => {
  const SHEET: Size = { width: 14400, height: 10800 };

  it('matches the documented examples', () => {
    const viewport = { width: 800, height: 600 };
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 0)).toStrictEqual({
      zoom: 0.8,
      rotation: 0,
      cx: 500,
      cy: 250,
    });
    expect(fitView({ width: 1000, height: 500 }, viewport, 90, 0)).toStrictEqual({
      zoom: 0.6,
      rotation: 90,
      cx: 500,
      cy: 250,
    });
    expect(fitView({ width: 1000, height: 500 }, viewport, 0, 50)).toStrictEqual({
      zoom: 0.7,
      rotation: 0,
      cx: 500,
      cy: 250,
    });
    expect(fitView(SHEET, { width: 1600, height: 900 }, 0, 20).zoom).toBe(0.07962962962962963);
    expect(fitView(SHEET, { width: 1600, height: 900 }, 90, 20).zoom).toBe(0.059722222222222225);
    expect(fitView({ width: 10, height: 10 }, viewport, 0, 0).zoom).toBe(16);
    expect(fitView({ width: 1000, height: 500 }, { width: 0, height: 0 }, 0, 20).zoom).toBe(0.001);
  });

  it('fits a landscape sheet into a landscape viewport, per rotation (worked by hand)', () => {
    // Viewport 1280 x 720 with 40 px padding: 1200 x 640 to fit into.
    const vp: Size = { width: 1280, height: 720 };
    // rotation 0 and 180: the sheet is 14400 x 10800 on screen: min(1200/14400, 640/10800) = 640/10800.
    expect(fitView(SHEET, vp, 0, 40)).toStrictEqual({ zoom: 640 / 10800, rotation: 0, cx: 7200, cy: 5400 });
    expect(fitView(SHEET, vp, 180, 40)).toStrictEqual({ zoom: 640 / 10800, rotation: 180, cx: 7200, cy: 5400 });
    // rotation 90 and 270: it is 10800 x 14400 on screen: min(1200/10800, 640/14400) = 640/14400.
    expect(fitView(SHEET, vp, 90, 40)).toStrictEqual({ zoom: 640 / 14400, rotation: 90, cx: 7200, cy: 5400 });
    expect(fitView(SHEET, vp, 270, 40)).toStrictEqual({ zoom: 640 / 14400, rotation: 270, cx: 7200, cy: 5400 });
  });

  it('fits the same sheet into a portrait viewport, per rotation', () => {
    // Viewport 720 x 1280 with 40 px padding: 640 x 1200.
    const vp: Size = { width: 720, height: 1280 };
    // rotation 0: min(640/14400, 1200/10800) = 640/14400: the width limits.
    expect(fitView(SHEET, vp, 0, 40).zoom).toBe(640 / 14400);
    expect(fitView(SHEET, vp, 180, 40).zoom).toBe(640 / 14400);
    // rotation 90: min(640/10800, 1200/14400) = 640/10800.
    expect(fitView(SHEET, vp, 90, 40).zoom).toBe(640 / 10800);
    expect(fitView(SHEET, vp, 270, 40).zoom).toBe(640 / 10800);
  });

  it('always centres on the middle of the unrotated sheet', () => {
    for (const r of ROTS) {
      const v = fitView({ width: 1000, height: 500 }, { width: 800, height: 600 }, r, 10);
      expect(v.cx).toBe(500);
      expect(v.cy).toBe(250);
      expect(v.rotation).toBe(r);
      expect(Object.keys(v).sort()).toEqual(['cx', 'cy', 'rotation', 'zoom']);
    }
  });

  it('leaves exactly the padding clear on the tight sides and centres the other way (worked by hand)', () => {
    const vp: Size = { width: 1280, height: 720 };
    // rotation 0: zoom 640/10800; the sheet is drawn 853.33 x 640: top 40, bottom 680, left 213.33, right 1066.67.
    const v0 = fitView(SHEET, vp, 0, 40);
    expectPointClose(sheetToScreen(v0, vp, pt(0, 0)), { x: 640 - (7200 * 640) / 10800, y: 40 });
    expectPointClose(sheetToScreen(v0, vp, pt(14400, 10800)), { x: 640 + (7200 * 640) / 10800, y: 680 });
    // rotation 90: zoom 640/14400; the turned sheet is drawn 480 x 640: left 400, right 880, top 40, bottom 680.
    // The sheet's top-left corner is the top-right of the turned sheet.
    const v90 = fitView(SHEET, vp, 90, 40);
    expectPointClose(sheetToScreen(v90, vp, pt(0, 0)), { x: 880, y: 40 });
    expectPointClose(sheetToScreen(v90, vp, pt(14400, 10800)), { x: 400, y: 680 });
    expectPointClose(sheetToScreen(v90, vp, pt(0, 10800)), { x: 400, y: 40 });
    // rotation 180: everything is opposite to rotation 0.
    const v180 = fitView(SHEET, vp, 180, 40);
    expectPointClose(sheetToScreen(v180, vp, pt(0, 0)), { x: 640 + (7200 * 640) / 10800, y: 680 });
    // rotation 270: the sheet's top-left corner is the bottom-left of the turned sheet.
    const v270 = fitView(SHEET, vp, 270, 40);
    expectPointClose(sheetToScreen(v270, vp, pt(0, 0)), { x: 400, y: 680 });
    expectPointClose(sheetToScreen(v270, vp, pt(14400, 10800)), { x: 880, y: 40 });
  });

  it('subtracts the padding from both sides', () => {
    // 800 x 600, sheet 1000 x 500, rotation 90 (500 x 1000 on screen), padding 50: min(700/500, 500/1000) = 0.5.
    expect(fitView({ width: 1000, height: 500 }, { width: 800, height: 600 }, 90, 50).zoom).toBe(0.5);
    // padding 0 and padding 100
    expect(fitView({ width: 1000, height: 500 }, { width: 800, height: 600 }, 0, 0).zoom).toBe(0.8);
    expect(fitView({ width: 1000, height: 500 }, { width: 800, height: 600 }, 0, 100).zoom).toBe(0.6);
    // a fractional padding
    expect(fitView({ width: 1000, height: 500 }, { width: 800, height: 600 }, 0, 12.5).zoom).toBe(0.775);
  });

  it('never fits into less than 1 x 1 CSS pixel', () => {
    const sheet: Size = { width: 1000, height: 500 };
    // collapsed viewport: min(1/1000, 1/500)
    expect(fitView(sheet, { width: 0, height: 0 }, 0, 0).zoom).toBe(0.001);
    expect(fitView(sheet, { width: 0, height: 0 }, 90, 0).zoom).toBe(0.001);
    // padding that eats the whole viewport (800 - 800 = 0, 600 - 800 < 0)
    expect(fitView(sheet, { width: 800, height: 600 }, 0, 400).zoom).toBe(0.001);
    expect(fitView(sheet, { width: 800, height: 600 }, 0, 5000).zoom).toBe(0.001);
    // only the height collapses: min(800/1000, 1/500)
    expect(fitView(sheet, { width: 800, height: 0 }, 0, 0).zoom).toBe(0.002);
    // exactly 1 px left after padding: min(1/1000, 1/500)
    expect(fitView(sheet, { width: 801, height: 601 }, 0, 400).zoom).toBe(0.001);
  });

  it('never zooms in past MAX_ZOOM', () => {
    expect(fitView({ width: 10, height: 10 }, { width: 800, height: 600 }, 0, 0)).toStrictEqual({
      zoom: 16,
      rotation: 0,
      cx: 5,
      cy: 5,
    });
    expect(fitView({ width: 1, height: 1 }, { width: 4000, height: 4000 }, 270, 0).zoom).toBe(16);
    // just below the cap: 50 x 37.5 sheet in 800 x 600 is exactly 16
    expect(fitView({ width: 50, height: 37.5 }, { width: 800, height: 600 }, 0, 0).zoom).toBe(16);
    // 64 x 64 in 800 x 600: min(12.5, 9.375) = 9.375
    expect(fitView({ width: 64, height: 64 }, { width: 800, height: 600 }, 0, 0).zoom).toBe(9.375);
  });

  it('refuses a negative padding, and a padding that is not finite', () => {
    const sheet: Size = { width: 1000, height: 500 };
    const vp: Size = { width: 800, height: 600 };
    expectCoreError(() => fitView(sheet, vp, 0, -1), 'INVALID_ARGUMENT');
    expectCoreError(() => fitView(sheet, vp, 0, -0.001), 'INVALID_ARGUMENT');
    expectCoreError(() => fitView(sheet, vp, 0, NaN), 'NON_FINITE');
    expectCoreError(() => fitView(sheet, vp, 0, Infinity), 'NON_FINITE');
  });

  it('shows the whole sheet inside the padding, centred, touching it on one axis (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 30000 }),
        fc.integer({ min: 100, max: 30000 }),
        fc.integer({ min: 200, max: 4000 }),
        fc.integer({ min: 200, max: 4000 }),
        fc.constantFrom<Rotation>(0, 90, 180, 270),
        fc.integer({ min: 0, max: 90 }),
        (sheetW, sheetH, vpW, vpH, rotation, padding) => {
          const sheet: Size = { width: sheetW, height: sheetH };
          const vp: Size = { width: vpW, height: vpH };
          const v = fitView(sheet, vp, rotation, padding);
          expect(v.zoom).toBeGreaterThan(0);
          expect(v.zoom).toBeLessThanOrEqual(16);
          const corners = [pt(0, 0), pt(sheetW, 0), pt(0, sheetH), pt(sheetW, sheetH)].map((c) =>
            sheetToScreen(v, vp, c),
          );
          const minX = Math.min(...corners.map((c) => c.x));
          const maxX = Math.max(...corners.map((c) => c.x));
          const minY = Math.min(...corners.map((c) => c.y));
          const maxY = Math.max(...corners.map((c) => c.y));
          const eps = 1e-6;
          // inside the padded area
          expect(minX).toBeGreaterThanOrEqual(padding - eps);
          expect(maxX).toBeLessThanOrEqual(vpW - padding + eps);
          expect(minY).toBeGreaterThanOrEqual(padding - eps);
          expect(maxY).toBeLessThanOrEqual(vpH - padding + eps);
          // centred
          expectClose((minX + maxX) / 2, vpW / 2, 1e-9, eps);
          expectClose((minY + maxY) / 2, vpH / 2, 1e-9, eps);
          // as large as it can be: touching the padding on one axis, unless the zoom is capped
          if (v.zoom < 16) {
            const touchesX = Math.abs(maxX - minX - (vpW - 2 * padding)) <= eps;
            const touchesY = Math.abs(maxY - minY - (vpH - 2 * padding)) <= eps;
            expect(touchesX || touchesY).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// zoomLimits
// ---------------------------------------------------------------------------

describe('zoomLimits', () => {
  it('matches the documented examples', () => {
    expect(zoomLimits({ width: 1000, height: 500 }, { width: 800, height: 600 }, 0)).toStrictEqual({ min: 0.4, max: 16 });
    expect(zoomLimits({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 0)).toStrictEqual({
      min: 0.041666666666666664,
      max: 16,
    });
    expect(zoomLimits({ width: 14400, height: 10800 }, { width: 1600, height: 900 }, 90)).toStrictEqual({
      min: 0.03125,
      max: 16,
    });
  });

  it('is half the unpadded fit zoom, per rotation', () => {
    const sheet: Size = { width: 14400, height: 10800 };
    const vp: Size = { width: 1280, height: 720 };
    // rotation 0/180: fit = min(1280/14400, 720/10800) = 720/10800; rotation 90/270: min(1280/10800, 720/14400) = 0.05
    expect(zoomLimits(sheet, vp, 0)).toStrictEqual({ min: 720 / 10800 / 2, max: 16 });
    expect(zoomLimits(sheet, vp, 180)).toStrictEqual({ min: 720 / 10800 / 2, max: 16 });
    expect(zoomLimits(sheet, vp, 90)).toStrictEqual({ min: 0.025, max: 16 });
    expect(zoomLimits(sheet, vp, 270)).toStrictEqual({ min: 0.025, max: 16 });
  });

  it('keeps min at or below max for a tiny sheet and above zero for a collapsed viewport', () => {
    // 10 x 10 in 800 x 600: fit capped at 16, so min is 8.
    expect(zoomLimits({ width: 10, height: 10 }, { width: 800, height: 600 }, 0)).toStrictEqual({ min: 8, max: 16 });
    expect(zoomLimits({ width: 1, height: 1 }, { width: 10000, height: 10000 }, 90)).toStrictEqual({ min: 8, max: 16 });
    // collapsed viewport: fit = 1/1000
    expect(zoomLimits({ width: 1000, height: 500 }, { width: 0, height: 0 }, 0)).toStrictEqual({ min: 0.0005, max: 16 });
  });

  it('gives limits that zoomAt accepts and that let the whole sheet be seen', () => {
    const sheet: Size = { width: 14400, height: 10800 };
    const vp: Size = { width: 1280, height: 720 };
    for (const r of ROTS) {
      const limits = zoomLimits(sheet, vp, r);
      const fit = fitView(sheet, vp, r, 0);
      expect(limits.min).toBe(fit.zoom / 2);
      expect(limits.min).toBeLessThanOrEqual(limits.max);
      // zooming all the way out from the fit view lands exactly on the minimum
      expect(zoomAt(fit, vp, pt(640, 360), 0.001, limits).zoom).toBe(limits.min);
      expect(zoomAt(fit, vp, pt(640, 360), 1e6, limits).zoom).toBe(16);
    }
  });
});

// ---------------------------------------------------------------------------
// clampView
// ---------------------------------------------------------------------------

describe('clampView', () => {
  const viewport: Size = { width: 800, height: 600 };
  const sheet: Size = { width: 1000, height: 500 };

  it('matches the documented examples', () => {
    expect(clampView(view(1, 0, -50, 300), viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 0, cx: 0, cy: 300 });
    expect(clampView(view(1, 90, 1200, 700), viewport, sheet)).toStrictEqual({
      zoom: 1,
      rotation: 90,
      cx: 1000,
      cy: 500,
    });
    expect(clampView(view(1, 0, 400, 100), viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 0, cx: 400, cy: 100 });
  });

  it('moves the centre onto the nearest edge or corner of the sheet, each axis on its own', () => {
    const cases: readonly (readonly [number, number, number, number])[] = [
      // cx, cy -> cx, cy
      [-1, -1, 0, 0],
      [1001, -1, 1000, 0],
      [1001, 501, 1000, 500],
      [-1, 501, 0, 500],
      [500, -0.001, 500, 0],
      [500, 500.001, 500, 500],
      [-1e9, 250, 0, 250],
      [1e9, 250, 1000, 250],
      [0, 0, 0, 0],
      [1000, 500, 1000, 500],
      [999.999, 499.999, 999.999, 499.999],
      [0.001, 0.001, 0.001, 0.001],
    ];
    for (const [cx, cy, wantX, wantY] of cases) {
      for (const r of ROTS) {
        expect(clampView(view(3, r, cx, cy), viewport, sheet), `(${cx}, ${cy}) at ${r}`).toStrictEqual({
          zoom: 3,
          rotation: r,
          cx: wantX,
          cy: wantY,
        });
      }
    }
  });

  it('uses the unrotated sheet size whatever the rotation', () => {
    // width 1000, height 500: at rotation 90 the limits are still cx <= 1000 and cy <= 500.
    expect(clampView(view(1, 90, 800, 800), viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 90, cx: 800, cy: 500 });
    expect(clampView(view(1, 270, 800, 800), viewport, sheet)).toStrictEqual({ zoom: 1, rotation: 270, cx: 800, cy: 500 });
  });

  it('does not depend on the viewport size or the zoom', () => {
    for (const vp of [viewport, { width: 0, height: 0 }, { width: 5000, height: 10 }]) {
      for (const zoom of [0.01, 1, 16, 100]) {
        expect(clampView(view(zoom, 0, 1200, -700), vp, sheet)).toStrictEqual({ zoom, rotation: 0, cx: 1000, cy: 0 });
      }
    }
  });

  it('keeps the sheet point at the centre of the viewport on the sheet', () => {
    // After clamping, the viewport centre shows a sheet point within the sheet.
    const clamped = clampView(view(2, 90, 5000, -5000), viewport, sheet);
    const centre = screenToSheet(clamped, viewport, pt(400, 300));
    expect(centre).toStrictEqual({ x: 1000, y: 0 });
  });

  it('returns a new view and is idempotent', () => {
    const v = deepFreeze(view(1, 0, 400, 100));
    const same = clampView(v, viewport, sheet);
    expect(same).not.toBe(v);
    const once = clampView(view(1, 0, -50, 900), viewport, sheet);
    expect(clampView(once, viewport, sheet)).toStrictEqual(once);
  });
});

// ---------------------------------------------------------------------------
// visibleSheetBounds
// ---------------------------------------------------------------------------

describe('visibleSheetBounds', () => {
  it('matches the documented examples', () => {
    const viewport = { width: 800, height: 600 };
    const v = view(0.5, 0, 1000, 500);
    expect(visibleSheetBounds(v, viewport)).toStrictEqual({ minX: 200, minY: -100, maxX: 1800, maxY: 1100 });
    expect(visibleSheetBounds({ ...v, rotation: 90 }, viewport)).toStrictEqual({
      minX: 400,
      minY: -300,
      maxX: 1600,
      maxY: 1300,
    });
    expect(visibleSheetBounds({ ...v, rotation: 180 }, viewport)).toStrictEqual({
      minX: 200,
      minY: -100,
      maxX: 1800,
      maxY: 1100,
    });
  });

  it('swaps the half-extents at 90 and 270 (worked by hand)', () => {
    // Viewport 1000 x 600 at zoom 2 shows 500 x 300 sheet pixels around (300, 200).
    // rotation 0 and 180: x 300 +- 250, y 200 +- 150.
    expect(visibleSheetBounds(at(0), VP)).toStrictEqual({ minX: 50, minY: 50, maxX: 550, maxY: 350 });
    expect(visibleSheetBounds(at(180), VP)).toStrictEqual({ minX: 50, minY: 50, maxX: 550, maxY: 350 });
    // rotation 90 and 270: the screen's long side runs along the sheet's y: x 300 +- 150, y 200 +- 250.
    expect(visibleSheetBounds(at(90), VP)).toStrictEqual({ minX: 150, minY: -50, maxX: 450, maxY: 450 });
    expect(visibleSheetBounds(at(270), VP)).toStrictEqual({ minX: 150, minY: -50, maxX: 450, maxY: 450 });
  });

  it('shows more of the sheet when zoomed out, and is not clipped to the sheet', () => {
    // 1280 x 720 at zoom 0.25 shows 5120 x 2880 sheet pixels; centred on (100, 100) it reaches past the origin.
    const vp: Size = { width: 1280, height: 720 };
    expect(visibleSheetBounds(view(0.25, 0, 100, 100), vp)).toStrictEqual({
      minX: -2460,
      minY: -1340,
      maxX: 2660,
      maxY: 1540,
    });
    expect(visibleSheetBounds(view(0.25, 270, 100, 100), vp)).toStrictEqual({
      minX: -1340,
      minY: -2460,
      maxX: 1540,
      maxY: 2660,
    });
    // at zoom 16 it shows 80 x 45 sheet pixels
    expect(visibleSheetBounds(view(16, 0, 7200, 5400), vp)).toStrictEqual({
      minX: 7160,
      minY: 5377.5,
      maxX: 7240,
      maxY: 5422.5,
    });
  });

  it('is a single point for a collapsed viewport', () => {
    for (const r of ROTS) {
      expect(visibleSheetBounds(at(r), { width: 0, height: 0 })).toStrictEqual({
        minX: 300,
        minY: 200,
        maxX: 300,
        maxY: 200,
      });
    }
    // only the width collapses: a line 300 sheet pixels long (600 CSS px at zoom 2)
    expect(visibleSheetBounds(at(0), { width: 0, height: 600 })).toStrictEqual({
      minX: 300,
      minY: 50,
      maxX: 300,
      maxY: 350,
    });
    expect(visibleSheetBounds(at(90), { width: 0, height: 600 })).toStrictEqual({
      minX: 150,
      minY: 200,
      maxX: 450,
      maxY: 200,
    });
  });

  it('is the bounds of the four viewport corners taken to the sheet', () => {
    for (const r of ROTS) {
      const b = visibleSheetBounds(at(r), VP);
      const corners = [pt(0, 0), pt(1000, 0), pt(0, 600), pt(1000, 600)].map((c) => screenToSheet(at(r), VP, c));
      expect(b.minX).toBe(Math.min(...corners.map((c) => c.x)));
      expect(b.maxX).toBe(Math.max(...corners.map((c) => c.x)));
      expect(b.minY).toBe(Math.min(...corners.map((c) => c.y)));
      expect(b.maxY).toBe(Math.max(...corners.map((c) => c.y)));
    }
  });

  it('contains exactly the sheet points that are on screen (property)', () => {
    fc.assert(
      fc.property(
        fc.record({
          zoom: fc.double({ min: 0.02, max: 16, noNaN: true }),
          rotation: fc.constantFrom<Rotation>(0, 90, 180, 270),
          cx: fc.double({ min: 0, max: 14400, noNaN: true }),
          cy: fc.double({ min: 0, max: 10800, noNaN: true }),
        }),
        fc.integer({ min: 1, max: 3000 }),
        fc.integer({ min: 1, max: 3000 }),
        fc.double({ min: -0.5, max: 1.5, noNaN: true }),
        fc.double({ min: -0.5, max: 1.5, noNaN: true }),
        (v, vpW, vpH, u, w) => {
          const vp: Size = { width: vpW, height: vpH };
          const b = visibleSheetBounds(v, vp);
          expectNoNegativeZero(b);
          expect(b.minX).toBeLessThanOrEqual(b.maxX);
          expect(b.minY).toBeLessThanOrEqual(b.maxY);
          // the size of what is shown: viewport / zoom, swapped at quarter turns
          const quarter = v.rotation === 90 || v.rotation === 270;
          expectClose(b.maxX - b.minX, (quarter ? vpH : vpW) / v.zoom, 1e-9, 1e-6);
          expectClose(b.maxY - b.minY, (quarter ? vpW : vpH) / v.zoom, 1e-9, 1e-6);
          // a screen position (possibly off screen) and the sheet point under it
          const screen = pt(u * vpW, w * vpH);
          const sheet = screenToSheet(v, vp, screen);
          const onScreen = screen.x >= 0 && screen.x <= vpW && screen.y >= 0 && screen.y <= vpH;
          const margin = 1e-6;
          const clearlyInside =
            sheet.x > b.minX + margin && sheet.x < b.maxX - margin && sheet.y > b.minY + margin && sheet.y < b.maxY - margin;
          const clearlyOutside =
            sheet.x < b.minX - margin || sheet.x > b.maxX + margin || sheet.y < b.minY - margin || sheet.y > b.maxY + margin;
          if (clearlyInside) expect(onScreen).toBe(true);
          if (clearlyOutside) expect(onScreen).toBe(false);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------
// What every function checks
// ---------------------------------------------------------------------------

describe('argument checks shared by the view functions', () => {
  const GOOD_VIEW: View = { zoom: 2, rotation: 0, cx: 300, cy: 200 };
  const GOOD_VP: Size = { width: 1000, height: 600 };
  const GOOD_SHEET: Size = { width: 14400, height: 10800 };
  const P = pt(310, 195);
  const LIMITS: ZoomLimits = { min: 0.1, max: 16 };

  // Each function, called with a given view, viewport and sheet size (it uses the ones it takes).
  const withView: readonly (readonly [string, (v: View) => unknown])[] = [
    ['sheetToScreen', (v) => sheetToScreen(v, GOOD_VP, P)],
    ['screenToSheet', (v) => screenToSheet(v, GOOD_VP, P)],
    ['zoomAt', (v) => zoomAt(v, GOOD_VP, P, 2, LIMITS)],
    ['panBy', (v) => panBy(v, 10, 10)],
    ['rotateBy', (v) => rotateBy(v, 1)],
    ['clampView', (v) => clampView(v, GOOD_VP, GOOD_SHEET)],
    ['visibleSheetBounds', (v) => visibleSheetBounds(v, GOOD_VP)],
  ];
  const withViewport: readonly (readonly [string, (vp: Size) => unknown])[] = [
    ['sheetToScreen', (vp) => sheetToScreen(GOOD_VIEW, vp, P)],
    ['screenToSheet', (vp) => screenToSheet(GOOD_VIEW, vp, P)],
    ['zoomAt', (vp) => zoomAt(GOOD_VIEW, vp, P, 2, LIMITS)],
    ['fitView', (vp) => fitView(GOOD_SHEET, vp, 0, 10)],
    ['zoomLimits', (vp) => zoomLimits(GOOD_SHEET, vp, 0)],
    ['clampView', (vp) => clampView(GOOD_VIEW, vp, GOOD_SHEET)],
    ['visibleSheetBounds', (vp) => visibleSheetBounds(GOOD_VIEW, vp)],
  ];
  const withSheet: readonly (readonly [string, (s: Size) => unknown])[] = [
    ['fitView', (s) => fitView(s, GOOD_VP, 0, 10)],
    ['zoomLimits', (s) => zoomLimits(s, GOOD_VP, 0)],
    ['clampView', (s) => clampView(GOOD_VIEW, GOOD_VP, s)],
  ];
  const withRotationArg: readonly (readonly [string, (r: Rotation) => unknown])[] = [
    ['fitView', (r) => fitView(GOOD_SHEET, GOOD_VP, r, 10)],
    ['zoomLimits', (r) => zoomLimits(GOOD_SHEET, GOOD_VP, r)],
  ];
  const withPoint: readonly (readonly [string, (p: Point) => unknown])[] = [
    ['sheetToScreen', (p) => sheetToScreen(GOOD_VIEW, GOOD_VP, p)],
    ['screenToSheet', (p) => screenToSheet(GOOD_VIEW, GOOD_VP, p)],
    ['zoomAt', (p) => zoomAt(GOOD_VIEW, GOOD_VP, p, 2, LIMITS)],
  ];

  const badViews: readonly (readonly [string, unknown, CoreErrorCode])[] = [
    ['zoom NaN', { ...GOOD_VIEW, zoom: NaN }, 'NON_FINITE'],
    ['zoom Infinity', { ...GOOD_VIEW, zoom: Infinity }, 'NON_FINITE'],
    ['cx NaN', { ...GOOD_VIEW, cx: NaN }, 'NON_FINITE'],
    ['cy -Infinity', { ...GOOD_VIEW, cy: -Infinity }, 'NON_FINITE'],
    ['zoom 0', { ...GOOD_VIEW, zoom: 0 }, 'INVALID_ARGUMENT'],
    ['zoom negative', { ...GOOD_VIEW, zoom: -2 }, 'INVALID_ARGUMENT'],
    ['rotation 45', { ...GOOD_VIEW, rotation: 45 }, 'INVALID_ROTATION'],
    ['rotation 360', { ...GOOD_VIEW, rotation: 360 }, 'INVALID_ROTATION'],
    ['rotation -90', { ...GOOD_VIEW, rotation: -90 }, 'INVALID_ROTATION'],
    ['rotation NaN', { ...GOOD_VIEW, rotation: NaN }, 'INVALID_ROTATION'],
    ['rotation "90"', { ...GOOD_VIEW, rotation: '90' }, 'INVALID_ROTATION'],
    // NON_FINITE is checked first
    ['zoom NaN and rotation 45', { ...GOOD_VIEW, zoom: NaN, rotation: 45 }, 'NON_FINITE'],
    ['cx Infinity and zoom 0', { ...GOOD_VIEW, cx: Infinity, zoom: 0 }, 'NON_FINITE'],
  ];
  const badViewports: readonly (readonly [string, Size, CoreErrorCode])[] = [
    ['width NaN', { width: NaN, height: 600 }, 'NON_FINITE'],
    ['height Infinity', { width: 1000, height: Infinity }, 'NON_FINITE'],
    ['width negative', { width: -1, height: 600 }, 'INVALID_SIZE'],
    ['height negative', { width: 1000, height: -0.5 }, 'INVALID_SIZE'],
    ['width NaN and height negative', { width: NaN, height: -1 }, 'NON_FINITE'],
  ];
  const badSheets: readonly (readonly [string, Size, CoreErrorCode])[] = [
    ['width NaN', { width: NaN, height: 10800 }, 'NON_FINITE'],
    ['height -Infinity', { width: 14400, height: -Infinity }, 'NON_FINITE'],
    ['width 0', { width: 0, height: 10800 }, 'INVALID_SIZE'],
    ['height 0', { width: 14400, height: 0 }, 'INVALID_SIZE'],
    ['width negative', { width: -14400, height: 10800 }, 'INVALID_SIZE'],
    ['height negative', { width: 14400, height: -1 }, 'INVALID_SIZE'],
  ];

  describe('a view', () => {
    for (const [fnName, call] of withView) {
      for (const [what, bad, code] of badViews) {
        it(`${fnName}: ${what} -> ${code}`, () => {
          expectCoreError(() => call(bad as View), code);
        });
      }
    }
  });

  describe('a viewport', () => {
    for (const [fnName, call] of withViewport) {
      for (const [what, bad, code] of badViewports) {
        it(`${fnName}: ${what} -> ${code}`, () => {
          expectCoreError(() => call(bad), code);
        });
      }
      it(`${fnName}: a collapsed viewport is allowed`, () => {
        expect(() => call({ width: 0, height: 0 })).not.toThrow();
        expect(() => call({ width: 0, height: 600 })).not.toThrow();
        expect(() => call({ width: 1000, height: 0 })).not.toThrow();
      });
    }
  });

  describe('a sheet size', () => {
    for (const [fnName, call] of withSheet) {
      for (const [what, bad, code] of badSheets) {
        it(`${fnName}: ${what} -> ${code}`, () => {
          expectCoreError(() => call(bad), code);
        });
      }
    }
  });

  describe('a rotation argument', () => {
    for (const [fnName, call] of withRotationArg) {
      it(`${fnName}: anything but 0, 90, 180, 270 -> INVALID_ROTATION`, () => {
        for (const r of [45, 360, -90, 1, NaN, Infinity, '90', null, undefined]) {
          expectCoreError(() => call(r as never), 'INVALID_ROTATION');
        }
      });
    }
  });

  describe('a point', () => {
    for (const [fnName, call] of withPoint) {
      it(`${fnName}: a coordinate that is not finite -> NON_FINITE`, () => {
        expectCoreError(() => call(pt(NaN, 0)), 'NON_FINITE');
        expectCoreError(() => call(pt(0, Infinity)), 'NON_FINITE');
        expectCoreError(() => call(pt(-Infinity, 0)), 'NON_FINITE');
      });
    }
  });

  it('NON_FINITE comes before the other checks across arguments', () => {
    // a bad rotation in the view, and a point that is not finite
    expectCoreError(() => sheetToScreen({ ...GOOD_VIEW, rotation: 45 as never }, GOOD_VP, pt(NaN, 0)), 'NON_FINITE');
    // a negative viewport, and a view centre that is not finite
    expectCoreError(() => screenToSheet({ ...GOOD_VIEW, cx: NaN }, { width: -1, height: 600 }, P), 'NON_FINITE');
    // a zero sheet size, and a padding that is not finite
    expectCoreError(() => fitView({ width: 0, height: 10800 }, GOOD_VP, 0, NaN), 'NON_FINITE');
    // a bad rotation, and a viewport that is not finite
    expectCoreError(() => zoomLimits(GOOD_SHEET, { width: NaN, height: 600 }, 45 as never), 'NON_FINITE');
  });

  it('a result that would overflow is NON_FINITE', () => {
    // (1e200 - 0) * 1e200 overflows
    expectCoreError(() => sheetToScreen(view(1e200, 0, 0, 0), GOOD_VP, pt(1e200, 0)), 'NON_FINITE');
    // (1e200 - 500) / 1e-200 overflows
    expectCoreError(() => screenToSheet(view(1e-200, 0, 0, 0), GOOD_VP, pt(1e200, 0)), 'NON_FINITE');
    // 1e200 / 1e-200 overflows
    expectCoreError(() => panBy(view(1e-200, 0, 0, 0), 1e200, 0), 'NON_FINITE');
  });

  it('no result contains a negative zero', () => {
    const zeroView = (r: Rotation): View => ({ zoom: 1, rotation: r, cx: -0, cy: -0 });
    const zeroVp: Size = { width: -0, height: -0 };
    for (const r of ROTS) {
      expectNoNegativeZero(sheetToScreen(zeroView(r), zeroVp, pt(0, 0)));
      expectNoNegativeZero(sheetToScreen(zeroView(r), zeroVp, pt(-0, -0)));
      expectNoNegativeZero(screenToSheet(zeroView(r), zeroVp, pt(0, 0)));
      expectNoNegativeZero(screenToSheet(zeroView(r), zeroVp, pt(-0, -0)));
      expectNoNegativeZero(panBy(zeroView(r), 0, 0));
      expectNoNegativeZero(panBy(zeroView(r), -0, -0));
      expectNoNegativeZero(rotateBy(zeroView(r), 1));
      expectNoNegativeZero(zoomAt(zeroView(r), zeroVp, pt(0, 0), 2, LIMITS));
      expectNoNegativeZero(zoomAt(zeroView(r), zeroVp, pt(0, 0), 1, LIMITS));
      expectNoNegativeZero(clampView(zeroView(r), zeroVp, GOOD_SHEET));
      expectNoNegativeZero(clampView({ zoom: 1, rotation: r, cx: -5, cy: -5 }, GOOD_VP, GOOD_SHEET));
      expectNoNegativeZero(visibleSheetBounds(zeroView(r), zeroVp));
      // a centre at the origin and a click at the centre: every term is a zero of some sign
      expectNoNegativeZero(sheetToScreen({ zoom: 1, rotation: r, cx: 0, cy: 0 }, { width: 0, height: 0 }, pt(0, 0)));
      expectNoNegativeZero(screenToSheet({ zoom: 1, rotation: r, cx: 0, cy: 0 }, { width: 0, height: 0 }, pt(0, 0)));
      expectNoNegativeZero(panBy({ zoom: 1, rotation: r, cx: 0, cy: 0 }, 0, 0));
    }
  });

  it('arguments are never modified and results are new objects', () => {
    const v = deepFreeze({ ...GOOD_VIEW });
    const vp = deepFreeze({ ...GOOD_VP });
    const sheet = deepFreeze({ ...GOOD_SHEET });
    const p = deepFreeze({ ...P });
    const limits = deepFreeze({ ...LIMITS });
    expect(sheetToScreen(v, vp, p)).not.toBe(p);
    expect(screenToSheet(v, vp, p)).not.toBe(p);
    expect(zoomAt(v, vp, p, 2, limits)).not.toBe(v);
    expect(zoomAt(v, vp, p, 1, limits)).not.toBe(v);
    expect(panBy(v, 0, 0)).not.toBe(v);
    expect(rotateBy(v, 0)).not.toBe(v);
    expect(clampView(v, vp, sheet)).not.toBe(v);
    expect(fitView(sheet, vp, 0, 10)).toStrictEqual(fitView(sheet, vp, 0, 10));
    expect(fitView(sheet, vp, 0, 10)).not.toBe(fitView(sheet, vp, 0, 10));
    expect(zoomLimits(sheet, vp, 0)).not.toBe(limits);
    expect(visibleSheetBounds(v, vp)).toStrictEqual(visibleSheetBounds(v, vp));
    expect(v).toStrictEqual({ zoom: 2, rotation: 0, cx: 300, cy: 200 });
  });
});

// ---------------------------------------------------------------------------
// Core review (2026-12-18)
// ---------------------------------------------------------------------------

describe('a rotation of -0 counts as 0 and never comes back out (C9, C112)', () => {
  // -0 === 0, so { rotation: -0 } is a valid view (rotation 0). "No result contains -0."
  const MINUS_ZERO = -0 as Rotation;
  const SHEET: Size = { width: 1000, height: 500 };
  const LIMITS: ZoomLimits = { min: 0.05, max: 16 };
  const turned = view(0.5, MINUS_ZERO, 1000, 500);
  const plain = view(0.5, 0, 1000, 500);

  it('the fixture really holds -0', () => {
    expect(Object.is(turned.rotation, -0)).toBe(true);
  });

  it('zoomAt: when the zoom changes and when it does not', () => {
    const zoomed = zoomAt(turned, VP, pt(600, 200), 2, LIMITS);
    expect(Object.is(zoomed.rotation, 0)).toBe(true);
    expect(zoomed).toStrictEqual(zoomAt(plain, VP, pt(600, 200), 2, LIMITS));
    const unchanged = zoomAt(turned, VP, pt(600, 200), 1, LIMITS);
    expect(Object.is(unchanged.rotation, 0)).toBe(true);
    expect(unchanged).toStrictEqual(plain);
    // clamped at the limit: the zoom does not change either
    const atMax = zoomAt(view(16, MINUS_ZERO, 10, 10), VP, pt(1, 1), 2, LIMITS);
    expect(Object.is(atMax.rotation, 0)).toBe(true);
  });

  it('panBy', () => {
    const panned = panBy(turned, 30, -10);
    expect(Object.is(panned.rotation, 0)).toBe(true);
    expect(panned).toStrictEqual(panBy(plain, 30, -10));
    expect(Object.is(panBy(turned, 0, 0).rotation, 0)).toBe(true);
  });

  it('rotateBy, by no turn and by whole turns', () => {
    for (const k of [0, 4, -4, 8]) {
      const result = rotateBy(turned, k);
      expect(Object.is(result.rotation, 0), `k = ${k}`).toBe(true);
      expect(result).toStrictEqual(plain);
    }
    expect(rotateBy(turned, 1).rotation).toBe(90);
    expect(rotateBy(turned, -1).rotation).toBe(270);
  });

  it('fitView', () => {
    const fitted = fitView(SHEET, VP, MINUS_ZERO, 0);
    expect(Object.is(fitted.rotation, 0)).toBe(true);
    expect(fitted).toStrictEqual(fitView(SHEET, VP, 0, 0));
    expect(zoomLimits(SHEET, VP, MINUS_ZERO)).toStrictEqual(zoomLimits(SHEET, VP, 0));
  });

  it('clampView, inside the sheet and outside it', () => {
    const inside = clampView(turned, VP, SHEET);
    expect(Object.is(inside.rotation, 0)).toBe(true);
    expect(inside).toStrictEqual(clampView(plain, VP, SHEET));
    const outside = clampView(view(1, MINUS_ZERO, -50, 9000), VP, SHEET);
    expect(Object.is(outside.rotation, 0)).toBe(true);
    expect(outside).toStrictEqual({ zoom: 1, rotation: 0, cx: 0, cy: 500 });
  });

  it('no result of any view function holds -0 anywhere for a -0 rotation (property)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.05, max: 16, noNaN: true }),
        fc.double({ min: -2000, max: 2000, noNaN: true }),
        fc.double({ min: -2000, max: 2000, noNaN: true }),
        fc.double({ min: 0.25, max: 4, noNaN: true }),
        fc.integer({ min: -8, max: 8 }),
        (zoom, cx, cy, factor, quarterTurns) => {
          const v = view(zoom, MINUS_ZERO, cx, cy);
          expectNoNegativeZero(zoomAt(v, VP, pt(cx / 4, cy / 4), factor, LIMITS));
          expectNoNegativeZero(panBy(v, cx / 8, cy / 8));
          expectNoNegativeZero(rotateBy(v, quarterTurns));
          expectNoNegativeZero(clampView(v, VP, SHEET));
          expectNoNegativeZero(fitView(SHEET, VP, MINUS_ZERO, Math.abs(cx) / 100));
          expectNoNegativeZero(sheetToScreen(v, VP, pt(cx, cy)));
          expectNoNegativeZero(screenToSheet(v, VP, pt(cx, cy)));
          expectNoNegativeZero(visibleSheetBounds(v, VP));
        },
      ),
      RUNS,
    );
  });
});

describe('zoomAt evaluates the documented form exactly (C13, C36, C118)', () => {
  // C13: the TSDoc gives the exact form. For zoomAt it is
  //   s  = screenToSheet(view, viewport, screenPoint)
  //   k  = view.zoom / newZoom
  //   cx = s.x + (view.cx - s.x) * k        cy = s.y + (view.cy - s.y) * k
  // An algebraically equal form (for example view.cx + (s.x - view.cx) * (1 - k)) differs in the
  // last bits, and the fixed-point tests with a tolerance cannot tell the two apart.
  it('cx and cy are s + (c - s) * (zoom / newZoom), bit for bit, on 2,000 ordinary inputs', () => {
    const viewport: Size = { width: 1280, height: 720 };
    const limits: ZoomLimits = { min: 0.01, max: 16 };
    let state = 42;
    const next = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
    let compared = 0;
    let wouldDifferInAnotherForm = 0;
    for (let i = 0; i < 2000; i++) {
      const rotation = ROTS[i % 4] as Rotation;
      const v = view(0.05 + next() * 4, rotation, next() * 9000, next() * 7000);
      const cursor = pt(next() * 1280, next() * 720);
      const factor = 0.5 + next() * 1.5;
      const result = zoomAt(v, viewport, cursor, factor, limits);
      if (result.zoom === v.zoom) continue;
      const s = screenToSheet(v, viewport, cursor);
      const k = v.zoom / result.zoom;
      expect(result.cx).toBe(s.x + (v.cx - s.x) * k);
      expect(result.cy).toBe(s.y + (v.cy - s.y) * k);
      if (result.cx !== v.cx + (s.x - v.cx) * (1 - k) || result.cy !== v.cy + (s.y - v.cy) * (1 - k)) {
        wouldDifferInAnotherForm++;
      }
      compared++;
    }
    expect(compared).toBeGreaterThan(1500);
    // the test has teeth: the other form really gives other bits on many of these inputs
    expect(wouldDifferInAnotherForm).toBeGreaterThan(50);
  });

  it('a hand-worked case in which every step is exact', () => {
    // viewport 1000 x 600, view zoom 0.5 at (1000, 500), rotation 0, cursor (600, 200), factor 2:
    // s = ((600 - 500) / 0.5 + 1000, (200 - 300) / 0.5 + 500) = (1200, 300); k = 0.5 / 1 = 0.5
    // cx = 1200 + (1000 - 1200) * 0.5 = 1100; cy = 300 + (500 - 300) * 0.5 = 400
    expect(zoomAt(view(0.5, 0, 1000, 500), VP, pt(600, 200), 2, { min: 0.05, max: 16 })).toStrictEqual({
      zoom: 1,
      rotation: 0,
      cx: 1100,
      cy: 400,
    });
  });
});
