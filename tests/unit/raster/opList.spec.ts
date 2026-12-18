/**
 * What a page's operator list says about its images (docs/ARCHITECTURE.md 8.4 step 2, 8.7,
 * 8.9 step 4, 8.11 Q3), on hand-made lists, on the operator lists pdf.js itself gives for
 * the canary drawing, and against pdf.js's own down-sampling decisions.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { OPS, getDocument, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../../../scripts/paths.mjs';
import { PDFJS_MAX_IMAGE_AREA, PDFJS_MAX_IMAGE_SIDE, PDFJS_VERSION } from '../../../src/raster/constants';
import { chooseLevel0 } from '../../../src/raster/level0';
import { analyzeOperatorList, applyMatrix, compose, deliveredSmaller, downsampledByRule } from '../../../src/raster/worker/opList';
import type { Matrix, OpCodes } from '../../../src/raster/worker/opList';
import { pdfDocumentOptions } from '../../../src/raster/worker/pdfOptions';

/** Operator numbers of the test's own: only their being different matters. */
const ops: OpCodes = {
  save: 1,
  restore: 2,
  transform: 3,
  paintFormXObjectBegin: 4,
  paintFormXObjectEnd: 5,
  paintImageXObject: 6,
  paintImageXObjectRepeat: 7,
  paintInlineImageXObject: 8,
  paintInlineImageXObjectGroup: 9,
  paintImageMaskXObject: 10,
  paintImageMaskXObjectGroup: 11,
  paintImageMaskXObjectRepeat: 12,
  paintSolidColorImageMask: 13,
};
const OTHER = 99;

/** The viewport transform of an upright page of height `h` points at scale 1: y is turned over. */
const upright = (h: number): Matrix => [1, 0, 0, -1, 0, h];

type Op = [fn: number, args?: unknown];
function analyze(list: readonly Op[], viewport: Matrix) {
  return analyzeOperatorList(
    list.map((o) => o[0]),
    list.map((o) => o[1] ?? null),
    ops,
    viewport,
  );
}

describe('matrices', () => {
  it('compose applies the new matrix first, then the one in force', () => {
    const scale: Matrix = [2, 0, 0, 3, 0, 0];
    const shift: Matrix = [1, 0, 0, 1, 10, 20];
    // A point is shifted, then scaled.
    expect(applyMatrix(compose(scale, shift), 1, 1)).toEqual([22, 63]);
    // The other way round: scaled, then shifted.
    expect(applyMatrix(compose(shift, scale), 1, 1)).toEqual([12, 23]);
  });
});

describe('the one scanned image of a page (8.4 step 2)', () => {
  it('a scan placed over the whole page: its unit square lands on the page box', () => {
    // q 2616 0 0 1764.24 0 0 cm /Im Do Q on a page of 2616 x 1764.24 pt.
    const got = analyze([[ops.save], [ops.transform, [2616, 0, 0, 1764.24, 0, 0]], [ops.paintImageXObject, ['img_p0_1', 10900, 7351]], [ops.restore]], upright(1764.24));
    expect(got.imagePaints).toBe(1);
    expect(got.nonMaskPaints).toBe(1);
    expect(got.declared).toEqual([{ objId: 'img_p0_1', width: 10900, height: 7351 }]);
    expect(got.singleImage).toEqual({
      width: 10900,
      height: 7351,
      corners: [
        [0, 1764.24],
        [2616, 1764.24],
        [2616, 0],
        [0, 0],
      ],
    });
    // And the rule of 8.4 keeps the scan's own pixels.
    const level0 = chooseLevel0(got.singleImage === null ? [] : [got.singleImage], (s) => ({ width: 2616 * s, height: 1764.24 * s }));
    expect(level0).toMatchObject({ ok: true, level0: { rule: 'native', widthPx: 10900, heightPx: 7351 } });
  });

  it('follows save, restore and nested transforms', () => {
    const got = analyze(
      [
        [ops.save],
        [ops.transform, [0.5, 0, 0, 0.5, 0, 0]],
        [ops.save],
        [ops.transform, [1, 0, 0, 1, 500, 500]], // a shift that is undone before the image
        [ops.restore],
        [ops.transform, [200, 0, 0, 100, 0, 0]],
        [ops.paintImageXObject, ['img_p0_1', 400, 200]],
        [ops.restore],
      ],
      upright(50),
    );
    expect(got.singleImage?.corners).toEqual([
      [0, 50],
      [100, 50],
      [100, 0],
      [0, 0],
    ]);
  });

  it('follows the matrix of a form XObject, and leaves it at the form\'s end', () => {
    const got = analyze(
      [
        [ops.paintFormXObjectBegin, [[100, 0, 0, 50, 0, 0], null]],
        [ops.paintImageXObject, ['img_p0_1', 400, 200]],
        [ops.paintFormXObjectEnd],
      ],
      upright(50),
    );
    expect(got.singleImage?.corners[1]).toEqual([100, 50]);
    // A form without a matrix changes nothing.
    const plain = analyze([[ops.transform, [100, 0, 0, 50, 0, 0]], [ops.paintFormXObjectBegin, [null, null]], [ops.paintImageXObject, ['img_p0_1', 400, 200]], [ops.paintFormXObjectEnd]], upright(50));
    expect(plain.singleImage?.corners[1]).toEqual([100, 50]);
  });

  it('a page turned by /Rotate 90 puts the image on its side', () => {
    // The viewport transform of a 100 x 50 pt page shown turned by 90 degrees (50 wide, 100 high).
    const turned: Matrix = [0, 1, 1, 0, 0, 0];
    const got = analyze([[ops.transform, [100, 0, 0, 50, 0, 0]], [ops.paintImageXObject, ['img_p0_1', 400, 200]]], turned);
    expect(got.singleImage?.corners).toEqual([
      [0, 0],
      [0, 100],
      [50, 100],
      [50, 0],
    ]);
  });

  it('two images, an inline image or a repeated image: there is no single image', () => {
    const one: Op = [ops.paintImageXObject, ['img_p0_1', 10, 10]];
    expect(analyze([one, [ops.paintImageXObject, ['img_p0_2', 10, 10]]], upright(10)).singleImage).toBeNull();
    expect(analyze([one, one], upright(10)).singleImage).toBeNull();
    expect(analyze([[ops.paintInlineImageXObject, [{}]]], upright(10)).singleImage).toBeNull();
    expect(analyze([[ops.paintImageXObjectRepeat, ['img_p0_1', 1, 1, [0, 0]]]], upright(10)).singleImage).toBeNull();
    expect(analyze([one, [ops.paintImageMaskXObject, [{}]]], upright(10)).singleImage).toBeNull();
    expect(analyze([], upright(10)).singleImage).toBeNull();
  });

  it('a transform that cannot be read makes every later placement unknown', () => {
    const got = analyze([[ops.transform, [1, 0, 0, Number.NaN, 0, 0]], [ops.paintImageXObject, ['img_p0_1', 10, 10]]], upright(10));
    expect(got.imagePaints).toBe(1);
    expect(got.singleImage).toBeNull();
    expect(analyze([[ops.transform, [1, 0, 0]], [ops.paintImageXObject, ['img_p0_1', 10, 10]]], upright(10)).singleImage).toBeNull();
    expect(analyze([[ops.paintFormXObjectBegin, [['a'], null]], [ops.paintImageXObject, ['img_p0_1', 10, 10]]], upright(10)).singleImage).toBeNull();
  });

  it('an image whose arguments cannot be read is counted and not placed', () => {
    const got = analyze([[ops.paintImageXObject, [null, 10, 10]]], upright(10));
    expect(got).toMatchObject({ imagePaints: 1, nonMaskPaints: 1, singleImage: null, declared: [] });
  });
});

describe('what the page paints (the tile format of 8.7)', () => {
  it('a vector page paints no image', () => {
    expect(analyze([[ops.save], [OTHER, [1, 2]], [ops.restore]], upright(10))).toMatchObject({ imagePaints: 0, nonMaskPaints: 0 });
  });

  it('image masks are images, and are not continuous tone', () => {
    const got = analyze([[ops.paintImageMaskXObject, [{}]], [ops.paintImageMaskXObjectGroup, [[]]], [ops.paintImageMaskXObjectRepeat, [{}]], [ops.paintSolidColorImageMask]], upright(10));
    expect(got).toMatchObject({ imagePaints: 4, nonMaskPaints: 0 });
  });

  it('every other image counts as continuous tone: pdf.js does not say its bit depth', () => {
    const got = analyze([[ops.paintImageXObject, ['a', 1, 1]], [ops.paintImageXObjectRepeat, ['a', 1, 1, []]], [ops.paintInlineImageXObject, [{}]], [ops.paintInlineImageXObjectGroup, [{}, []]]], upright(10));
    expect(got).toMatchObject({ imagePaints: 4, nonMaskPaints: 4 });
  });

  it('lists each image object once, with the size its dictionary states', () => {
    const got = analyze([[ops.paintImageXObject, ['a', 100, 50]], [ops.paintImageXObject, ['b', 7, 9]], [ops.paintImageXObject, ['a', 100, 50]]], upright(10));
    expect(got.declared).toEqual([
      { objId: 'a', width: 100, height: 50 },
      { objId: 'b', width: 7, height: 9 },
    ]);
  });
});

describe("pdf.js's own operator numbers and lists", () => {
  it('pdf.js has every operator the analysis reads, each with its own number', () => {
    const numbers = Object.keys(ops).map((name) => (OPS as Record<string, number | undefined>)[name]);
    for (const n of numbers) expect(typeof n).toBe('number');
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('the unit tests run the pinned pdf.js', () => {
    expect(version).toBe(PDFJS_VERSION);
  });

  it('the canary drawing: each page is one image that covers the page, and keeps its own pixels', async () => {
    const pkgDir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
    const data = new Uint8Array(fs.readFileSync(path.join(repoRoot, 'src', 'raster', 'assets', 'canary.pdf')));
    const task = getDocument({ data, wasmUrl: `${pkgDir}/wasm/`, cMapUrl: `${pkgDir}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${pkgDir}/standard_fonts/`, iccUrl: `${pkgDir}/iccs/`, useSystemFonts: false, verbosity: 0 });
    try {
      const doc = await task.promise;
      expect(doc.numPages).toBe(3);
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const vp1 = page.getViewport({ scale: 1 });
        const list = await page.getOperatorList();
        const got = analyzeOperatorList(list.fnArray, list.argsArray, OPS, vp1.transform as unknown as Matrix);
        expect(got.imagePaints, `page ${String(n)}`).toBe(1);
        expect(got.singleImage, `page ${String(n)}`).toMatchObject({ width: 128, height: 128 });
        const level0 = chooseLevel0(got.singleImage === null ? [] : [got.singleImage], (scale) => page.getViewport({ scale }));
        expect(level0, `page ${String(n)}`).toEqual({ ok: true, level0: { pxPerPoint: 1, pxPerInch: 72, widthPx: 128, heightPx: 128, rule: 'native', cappedDpi: null } });
      }
    } finally {
      await task.destroy();
    }
  });
});

describe('8.11 Q3: images pdf.js down-samples', () => {
  it('by the rules: a side above 32,767 or an area above 268,435,456', () => {
    expect(downsampledByRule({ width: 14400, height: 10800 })).toBe(false);
    // The 276 MP image of plan-arch-e-400dpi-jpeg.pdf.
    expect(downsampledByRule({ width: 19200, height: 14400 })).toBe(true);
    expect(downsampledByRule({ width: 16384, height: 16384 })).toBe(false);
    expect(downsampledByRule({ width: 16385, height: 16384 })).toBe(true);
    expect(downsampledByRule({ width: 32767, height: 100 })).toBe(false);
    expect(downsampledByRule({ width: 32768, height: 100 })).toBe(true);
    expect(downsampledByRule({ width: 100, height: 32768 })).toBe(true);
  });

  it('by what arrived: the decoded image is smaller than its dictionary says', () => {
    expect(deliveredSmaller({ width: 19200, height: 14400 }, { width: 9600, height: 7200 })).toBe(true);
    expect(deliveredSmaller({ width: 100, height: 100 }, { width: 100, height: 99 })).toBe(true);
    expect(deliveredSmaller({ width: 100, height: 100 }, { width: 100, height: 100 })).toBe(false);
  });

  /**
   * pdf.js's own decision. Its `ImageResizer` is not exported, so its text is cut out of
   * the shipped `pdf.worker.mjs` and run here against a canvas that behaves as Chromium's
   * does (nothing above 32,767 px on a side or 268,435,456 px in all [PR Q5]), with the
   * pinned `canvasMaxAreaInBytes`. An upgrade of pdf.js that changes the rules fails here.
   */
  function pdfjsImageResizer(): { setOptions(o: { canvasMaxAreaInBytes: number }): void; needsToBeResized(w: number, h: number): boolean; getReducePowerForJPX(w: number, h: number, components: number): number; MAX_DIM: number; MAX_AREA: number } {
    const pkgDir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
    const source = fs.readFileSync(path.join(pkgDir, 'build', 'pdf.worker.mjs'), 'utf8');
    const start = source.indexOf('class ImageResizer {');
    const end = source.indexOf('\nclass ', start + 1);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const constant = (name: string): number => {
      const m = new RegExp(`\\nconst ${name} = ([0-9]+);`).exec(source);
      if (m?.[1] === undefined) throw new Error(`pdf.worker.mjs no longer has the constant ${name}`);
      return Number(m[1]);
    };
    class ChromiumLikeCanvas {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext(): { fillRect(): void; getImageData(): { data: number[] } } {
        const sound = this.width <= 32767 && this.height <= 32767 && this.width * this.height <= 268_435_456;
        return { fillRect: () => undefined, getImageData: () => ({ data: [0, 0, 0, sound ? 255 : 0] }) };
      }
    }
    const shadow = (object: object, property: string, value: unknown): unknown => {
      Object.defineProperty(object, property, { value, enumerable: true, configurable: true, writable: false });
      return value;
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the class is cut out of the pinned pdf.js to ask it for its own decisions; nothing else can reach it
    const make = new Function('shadow', 'FeatureTest', 'MIN_IMAGE_DIM', 'MAX_IMAGE_DIM', 'MAX_ERROR', 'OffscreenCanvas', `${source.slice(start, end)}\nreturn ImageResizer;`) as (...given: unknown[]) => ReturnType<typeof pdfjsImageResizer>;
    return make(shadow, { isImageDecoderSupported: false }, constant('MIN_IMAGE_DIM'), constant('MAX_IMAGE_DIM'), constant('MAX_ERROR'), ChromiumLikeCanvas);
  }

  it("agrees with pdf.js's own ImageResizer, with the pinned options", () => {
    const resizer = pdfjsImageResizer();
    resizer.setOptions({ canvasMaxAreaInBytes: pdfDocumentOptions('app://renderer').canvasMaxAreaInBytes });
    expect(resizer.MAX_AREA).toBe(PDFJS_MAX_IMAGE_AREA);
    expect(resizer.MAX_DIM).toBe(PDFJS_MAX_IMAGE_SIDE);
    const sides = [1, 512, 2048, 2049, 4096, 7351, 10800, 10900, 14400, 16383, 16384, 16385, 19200, 23170, 23171, 32766, 32767, 32768, 40000, 65536];
    let resized = 0;
    for (const width of sides) {
      for (const height of sides) {
        const own = downsampledByRule({ width, height });
        expect(own, `${String(width)} x ${String(height)}`).toBe(resizer.needsToBeResized(width, height));
        if (own) resized++;
      }
    }
    // Both answers occur, so the comparison says something.
    expect(resized).toBeGreaterThan(50);
    expect(resized).toBeLessThan(sides.length * sides.length - 50);
  });

  it('pdf.js reduces a colour JPEG 2000 image from 2^30 / (4 x components) pixels: 89.5 MP for three components (caught by what arrives)', () => {
    const resizer = pdfjsImageResizer();
    resizer.setOptions({ canvasMaxAreaInBytes: pdfDocumentOptions('app://renderer').canvasMaxAreaInBytes });
    const limit = 2 ** 30 / (4 * 3);
    expect(Math.floor(limit)).toBe(89_478_485);
    expect(resizer.getReducePowerForJPX(10000, 8947, 3)).toBe(0);
    expect(resizer.getReducePowerForJPX(10000, 8948, 3)).toBe(1);
    // The rules of the operator list do not see it (the list does not say which images are JPEG 2000) ...
    expect(downsampledByRule({ width: 10000, height: 8948 })).toBe(false);
    // ... the size of the decoded image does.
    expect(deliveredSmaller({ width: 10000, height: 8948 }, { width: 5000, height: 4474 })).toBe(true);
  });
});
