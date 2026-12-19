/**
 * The numbers of the raster pipeline (docs/ARCHITECTURE.md section 8). A number marked
 * *chosen* there is a design setting; every other one is a measured limit. Changing any of
 * them that can change a pixel means bumping `RASTER_VERSION`, which re-renders every tile
 * set (8.8, Invalidation).
 */

/**
 * Bumped on ANY change to rendering code or options (8.8). It is part of the tile recipe, so
 * a bump makes every sheet render again, and with it re-runs the reproducibility check.
 */
export const RASTER_VERSION = 1;

/** The pinned pdf.js (8.10). The worker refuses to work when the bundled pdf.js says another version. */
export const PDFJS_VERSION = '6.5.438';

/** The `renderer` field of the recipe of a PDF page (8.8). */
export const PDF_RENDERER = `pdfjs-dist@${PDFJS_VERSION}`;

/** Tile edge, level pixels (8.6; `DEFAULT_TILE_SIZE` of the core). */
export const TILE_SIZE = 512;

/** Edge of a render block, level-0 pixels: one pdf.js render call per block (8.7). */
export const BLOCK_SIZE = 4096;

/** Levels 1 to this one are made inside a block: 4096 / 2^3 = 512, one tile per block (8.7). */
export const BLOCK_TOP_LEVEL = 3;

/** The overview level is the smallest level whose width and height are both at most this (8.6). */
export const OVERVIEW_MAX_SIDE = 2048;

/** The thumbnail level is the smallest level whose width and height are both at most this (8.6). */
export const THUMBNAIL_MAX_SIDE = 256;

/** The resolution of level 0 when the page is not one qualifying scan (8.4 step 3). */
export const DEFAULT_DPI = 300;

/** A scan's own resolution is used only up to this many pixels per inch (8.4 step 2). */
export const NATIVE_MAX_DPI = 400;

/** Level 0 never has more pixels than this (8.4 step 4): well below the canvas limit. */
export const MAX_LEVEL0_PIXELS = 200_000_000;

/** A canvas with more pixels than this draws nothing and reports nothing [PR Q5]. */
export const CANVAS_SILENT_LIMIT_PIXELS = 268_435_456;

/** No canvas of the raster code has more pixels than a block, or a longer side than this (8.11 Q2). */
export const MAX_CANVAS_PIXELS = BLOCK_SIZE * BLOCK_SIZE;
export const MAX_CANVAS_SIDE = 32_767;

/** A pixel is "dark" (ink) when its grey value is below this (8.5, 8.11 Q5, Q7). */
export const DARK_BELOW = 200;

/** The content check of 8.5 step 4 (*chosen*): the ink centroid may move this far, in thumbnail pixels, in either axis. */
export const CONTENT_CENTROID_TOLERANCE_PX = 0.25;

/** The content check of 8.5 step 4 (*chosen*): the mean absolute grey difference may be this large. */
export const CONTENT_MEAN_DIFF_TOLERANCE = 8;

/** The canary of the start-up self-test must show this share of the dark pixels recorded for each box (8.11 Q1). */
export const CANARY_MIN_SHARE = 0.25;

/** Timeout of a worker request: open, one page, one block (8.11 Q6; *chosen*, the spike's example). */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** Where the shipped pdf.js files are, from the root of the page's origin (8.10). */
export const PDFJS_ASSET_DIR = 'pdfjs';
export const PDFJS_MANIFEST = 'assets.json';

/** pdf.js's image limits with the pinned `canvasMaxAreaInBytes` (8.1, 8.10): the rules of 8.11 Q3. */
export const PDFJS_MAX_IMAGE_SIDE = 32_767;
export const PDFJS_MAX_IMAGE_AREA = 268_435_456;

/** JPEG quality of continuous-tone tiles (8.7). */
export const JPEG_QUALITY = 0.9;

/** Later in Phase 1, with image import (8.4): kept here so the constant has one home. */
export const PIXEL_ASPECT_TOLERANCE = 0.001;
