/**
 * What a page's operator list says about the images it paints (docs/ARCHITECTURE.md 8.9
 * step 4): where the one scanned image lies (for the native-resolution rule of 8.4), which
 * images pdf.js will have down-sampled (8.11 Q3), and whether the page is continuous tone
 * (the tile format of 8.7). Pure: it takes pdf.js's operator numbers and lists as plain
 * values, so a unit test can feed it a hand-made list.
 *
 * The transformation in force is tracked through `save` / `restore` / `transform` and form
 * XObjects, starting from the page's viewport transform at scale 1, as the raster spike's
 * probe `q03b` did. A matrix is pdf.js's `[a, b, c, d, e, f]`:
 * `x' = a x + c y + e`, `y' = b x + d y + f`.
 */
import { PDFJS_MAX_IMAGE_AREA, PDFJS_MAX_IMAGE_SIDE } from '../constants';
import type { PaintedImage, ViewportPoint } from '../level0';

export type Matrix = readonly [number, number, number, number, number, number];

/** The operator numbers this analysis reads: the members of pdf.js's `OPS` with these names. */
export interface OpCodes {
  readonly save: number;
  readonly restore: number;
  readonly transform: number;
  readonly paintFormXObjectBegin: number;
  readonly paintFormXObjectEnd: number;
  readonly paintImageXObject: number;
  readonly paintImageXObjectRepeat: number;
  readonly paintInlineImageXObject: number;
  readonly paintInlineImageXObjectGroup: number;
  readonly paintImageMaskXObject: number;
  readonly paintImageMaskXObjectGroup: number;
  readonly paintImageMaskXObjectRepeat: number;
  readonly paintSolidColorImageMask: number;
}

export interface DeclaredImage {
  /** pdf.js's object id of the image, by which the decoded image can be looked up after a render. */
  readonly objId: string;
  /** Width and height from the image's own dictionary. */
  readonly width: number;
  readonly height: number;
}

export interface PageAnalysis {
  /** Every painting of an image of any kind: XObject images, inline images and image masks. */
  readonly imagePaints: number;
  /** Paintings of images that are not 1-bit image masks. pdf.js does not say their bit depth. */
  readonly nonMaskPaints: number;
  /** The image and its placement, when the page paints exactly one image and it is an XObject image. */
  readonly singleImage: PaintedImage | null;
  /** The XObject images the page paints, with their declared sizes (each object once). */
  readonly declared: readonly DeclaredImage[];
}

/** `m` applied first, then `current`. */
export function compose(current: Matrix, m: Matrix): Matrix {
  return [
    current[0] * m[0] + current[2] * m[1],
    current[1] * m[0] + current[3] * m[1],
    current[0] * m[2] + current[2] * m[3],
    current[1] * m[2] + current[3] * m[3],
    current[0] * m[4] + current[2] * m[5] + current[4],
    current[1] * m[4] + current[3] * m[5] + current[5],
  ];
}

export function applyMatrix(m: Matrix, x: number, y: number): ViewportPoint {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function asMatrix(value: unknown): Matrix | null {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  const list = Array.from(value as ArrayLike<unknown>);
  if (list.length !== 6 || !list.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  return list as unknown as Matrix;
}

/**
 * @param fnArray,argsArray  the operator list of the page (`page.getOperatorList()`)
 * @param ops                pdf.js's `OPS`
 * @param viewportTransform  `page.getViewport({ scale: 1 }).transform`
 */
export function analyzeOperatorList(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, ops: OpCodes, viewportTransform: Matrix): PageAnalysis {
  let ctm: Matrix = viewportTransform;
  const stack: Matrix[] = [];
  let imagePaints = 0;
  let nonMaskPaints = 0;
  let placed: PaintedImage | null = null;
  // Set when a transform could not be read: the placement of anything after it is unknown.
  let placementKnown = true;
  const declared = new Map<string, DeclaredImage>();

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = (argsArray[i] ?? null) as ArrayLike<unknown> | null;
    switch (fn) {
      case ops.save:
        stack.push(ctm);
        break;
      case ops.restore:
        ctm = stack.pop() ?? ctm;
        break;
      case ops.transform: {
        const m = asMatrix(args);
        if (m === null) placementKnown = false;
        else ctm = compose(ctm, m);
        break;
      }
      case ops.paintFormXObjectBegin: {
        // pdf.js saves, then applies the form's matrix when it has one.
        stack.push(ctm);
        const given = args?.[0];
        if (given !== null && given !== undefined) {
          const m = asMatrix(given);
          if (m === null) placementKnown = false;
          else ctm = compose(ctm, m);
        }
        break;
      }
      case ops.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm;
        break;
      case ops.paintImageXObject: {
        imagePaints++;
        nonMaskPaints++;
        const objId = args?.[0];
        const width = args?.[1];
        const height = args?.[2];
        if (typeof objId === 'string' && typeof width === 'number' && typeof height === 'number') {
          if (!declared.has(objId)) declared.set(objId, { objId, width, height });
          placed = placementKnown ? { width, height, corners: [applyMatrix(ctm, 0, 0), applyMatrix(ctm, 1, 0), applyMatrix(ctm, 1, 1), applyMatrix(ctm, 0, 1)] } : null;
        } else {
          placed = null;
        }
        break;
      }
      case ops.paintImageXObjectRepeat:
      case ops.paintInlineImageXObject:
      case ops.paintInlineImageXObjectGroup:
        imagePaints++;
        nonMaskPaints++;
        break;
      case ops.paintImageMaskXObject:
      case ops.paintImageMaskXObjectGroup:
      case ops.paintImageMaskXObjectRepeat:
      case ops.paintSolidColorImageMask:
        imagePaints++;
        break;
      default:
        break;
    }
  }
  return { imagePaints, nonMaskPaints, singleImage: imagePaints === 1 ? placed : null, declared: [...declared.values()] };
}

/**
 * 8.11 Q3 by the rules: pdf.js down-samples an image when a side is above its largest
 * canvas side or its area above the pinned limit (8.1, 8.10). (A colour JPEG 2000 image is
 * reduced earlier, from 2^30 / (4 x components) pixels; the operator list does not say
 * which images are JPEG 2000, so that case is caught by `deliveredSmaller` instead.)
 */
export function downsampledByRule(image: { readonly width: number; readonly height: number }): boolean {
  return image.width > PDFJS_MAX_IMAGE_SIDE || image.height > PDFJS_MAX_IMAGE_SIDE || image.width * image.height > PDFJS_MAX_IMAGE_AREA;
}

/** 8.11 Q3 by what arrived: the decoded image pdf.js handed over is smaller than the image's dictionary says. */
export function deliveredSmaller(declared: { readonly width: number; readonly height: number }, delivered: { readonly width: number; readonly height: number }): boolean {
  return delivered.width < declared.width || delivered.height < declared.height;
}
