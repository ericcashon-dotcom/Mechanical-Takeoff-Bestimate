/**
 * Level 0 of a PDF page: the exact rule of docs/ARCHITECTURE.md 8.4. Pure arithmetic; the
 * worker supplies what pdf.js said about the page.
 *
 * Level 0 is the page as a correct viewer shows it, scaled by ONE factor `s` in both axes:
 *
 *   widthPx  = Math.round(viewport(s).width)
 *   heightPx = Math.round(viewport(s).height)
 *
 * `s` is chosen once, at import:
 *   2. the scan's own resolution, when the page is one image that covers the page and
 *      qualifies (below);
 *   3. otherwise 300 DPI;
 *   4. lowered to a whole number of DPI when the page would have more than 200,000,000
 *      pixels; a page that does not fit even at 1 DPI is refused.
 *
 * Nothing here reads a header resolution: the scale of a drawing comes from the user's
 * calibration alone (8.4, "Never from metadata").
 */
import { DEFAULT_DPI, MAX_LEVEL0_PIXELS, NATIVE_MAX_DPI } from './constants';

/** A point in viewport units at scale 1 (1/72 in of paper, y down, origin at the page's top-left). */
export type ViewportPoint = readonly [number, number];

/** One image the page paints: its stored size and where its unit square lands on the page. */
export interface PaintedImage {
  /** Stored width and height, pixels (from the image's own dictionary). */
  readonly width: number;
  readonly height: number;
  /** The corners (0,0), (1,0), (1,1), (0,1) of the image's unit square, in viewport units at scale 1. */
  readonly corners: readonly [ViewportPoint, ViewportPoint, ViewportPoint, ViewportPoint];
}

/** The page's size in viewport units at a scale: what `page.getViewport({ scale })` gives, unrounded. */
export type ViewportSizeAt = (scale: number) => { readonly width: number; readonly height: number };

export interface Level0 {
  /** The one factor: the `scale` given to `getViewport` (pixels per 1/72 in of paper). */
  readonly pxPerPoint: number;
  readonly pxPerInch: number;
  readonly widthPx: number;
  readonly heightPx: number;
  /** How the factor was chosen. */
  readonly rule: 'native' | 'default' | 'capped';
  /** For `capped`: the whole number of DPI the page is shown at. */
  readonly cappedDpi: number | null;
}

export type Level0Result = { readonly ok: true; readonly level0: Level0 } | { readonly ok: false; readonly reason: 'too-large'; readonly widthPt: number; readonly heightPt: number };

function sizeAt(viewportSizeAt: ViewportSizeAt, scale: number): { widthPx: number; heightPx: number } {
  const vp = viewportSizeAt(scale);
  return { widthPx: Math.round(vp.width), heightPx: Math.round(vp.height) };
}

/**
 * The image's size in DISPLAYED orientation, when its unit square equals the page box: each
 * corner of the image lies within `0.5 / s` viewport units (half an image pixel) of a
 * different corner of the page box. Null when the image overhangs, falls short, or is
 * turned by anything but a quarter turn.
 */
export function displayedImageSize(image: PaintedImage, pageWidth: number, pageHeight: number): { width: number; height: number } | null {
  if (!(image.width > 0) || !(image.height > 0) || !(pageWidth > 0) || !(pageHeight > 0)) return null;
  const pageCorners: ViewportPoint[] = [
    [0, 0],
    [pageWidth, 0],
    [pageWidth, pageHeight],
    [0, pageHeight],
  ];
  const [c00, c10, , c01] = image.corners;
  // The image's own x axis runs from corner (0,0) to (1,0): along the page's width when the
  // image is upright or turned by a half turn, along its height after a quarter turn.
  const alongWidth = Math.abs(c10[0] - c00[0]) >= Math.abs(c10[1] - c00[1]);
  const displayed = alongWidth ? { width: image.width, height: image.height } : { width: image.height, height: image.width };
  // The same along the image's y axis, or the image is sheared or mirrored into a line.
  const yAlongHeight = Math.abs(c01[1] - c00[1]) >= Math.abs(c01[0] - c00[0]);
  if (alongWidth !== yAlongHeight) return null;
  const s = displayed.width / pageWidth;
  const tolerance = 0.5 / s;
  const used = new Set<number>();
  for (const corner of image.corners) {
    if (!Number.isFinite(corner[0]) || !Number.isFinite(corner[1])) return null;
    const match = pageCorners.findIndex((p, index) => !used.has(index) && Math.abs(p[0] - corner[0]) <= tolerance && Math.abs(p[1] - corner[1]) <= tolerance);
    if (match === -1) return null;
    used.add(match);
  }
  return displayed;
}

/**
 * Step 2 of 8.4: the factor of the scan's own resolution, or null when the page does not
 * qualify. `images` is every image the page paints (masks and inline images included).
 */
export function nativeScale(images: readonly PaintedImage[], viewportSizeAt: ViewportSizeAt): number | null {
  if (images.length !== 1) return null;
  const image = images[0];
  if (image === undefined) return null;
  const vp1 = viewportSizeAt(1);
  const displayed = displayedImageSize(image, vp1.width, vp1.height);
  if (displayed === null) return null;
  const s = displayed.width / vp1.width;
  if (!Number.isFinite(s) || s <= 0) return null;
  // The image's own pixels must be square on the page: one factor has to reproduce both sides.
  if (Math.round(vp1.width * s) !== displayed.width || Math.round(vp1.height * s) !== displayed.height) return null;
  if (72 * s > NATIVE_MAX_DPI) return null;
  if (displayed.width * displayed.height > MAX_LEVEL0_PIXELS) return null;
  // What pdf.js's own viewport gives at that factor must be the image's size too.
  const at = sizeAt(viewportSizeAt, s);
  if (at.widthPx !== displayed.width || at.heightPx !== displayed.height) return null;
  return s;
}

/** The whole rule: steps 2, 3 and 4 of 8.4. */
export function chooseLevel0(images: readonly PaintedImage[], viewportSizeAt: ViewportSizeAt): Level0Result {
  const vp1 = viewportSizeAt(1);
  const native = nativeScale(images, viewportSizeAt);
  let s = native ?? DEFAULT_DPI / 72;
  let rule: Level0['rule'] = native !== null ? 'native' : 'default';
  let cappedDpi: number | null = null;
  let size = sizeAt(viewportSizeAt, s);
  if (size.widthPx * size.heightPx > MAX_LEVEL0_PIXELS) {
    // The largest whole number of DPI at which the page fits. The pixel count grows with the
    // DPI, so a binary search finds it; the loop below then confirms the answer exactly.
    let lo = 0;
    let hi = Math.floor(72 * s);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const at = sizeAt(viewportSizeAt, mid / 72);
      if (at.widthPx * at.heightPx <= MAX_LEVEL0_PIXELS) lo = mid;
      else hi = mid - 1;
    }
    let d = lo;
    while (d >= 1) {
      const at = sizeAt(viewportSizeAt, d / 72);
      if (at.widthPx * at.heightPx <= MAX_LEVEL0_PIXELS && at.widthPx >= 1 && at.heightPx >= 1) break;
      d--;
    }
    if (d < 1) return { ok: false, reason: 'too-large', widthPt: vp1.width, heightPt: vp1.height };
    s = d / 72;
    rule = 'capped';
    cappedDpi = d;
    size = sizeAt(viewportSizeAt, s);
  }
  if (size.widthPx < 1 || size.heightPx < 1 || !Number.isFinite(s)) return { ok: false, reason: 'too-large', widthPt: vp1.width, heightPt: vp1.height };
  return { ok: true, level0: { pxPerPoint: s, pxPerInch: 72 * s, widthPx: size.widthPx, heightPx: size.heightPx, rule, cappedDpi } };
}
