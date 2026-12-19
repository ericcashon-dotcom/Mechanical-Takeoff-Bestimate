/**
 * The tile layer (docs/ARCHITECTURE.md 9.6): which level to draw, which tiles to ask the
 * raster handle for, the cache of decoded tiles with its byte budget, and the drawing, which
 * is never blank once the first picture of the sheet has arrived: a tile that is not in
 * memory is stood in for by its nearest cached ancestor, by cached children, or by the
 * thumbnail.
 *
 * Proven by the viewer spike and repeated by the Stage 1a gate inside the pinned Electron
 * [CV B2, B4, B5, B7; 9.1]: ImageBitmap + close(), corners rounded to whole device pixels,
 * exact quarter-turns, a level drawn at a scale in (0.5, 1], pinned tiles never cancelled.
 *
 * No DOM here: the layer draws on the 2D context it is given, so its rules are unit-tested
 * with a recording context.
 */
import { ancestorTile, chooseLevel, sheetToScreen, tileKey, tileRectLevel, visibleSheetBounds, visibleTiles } from '../core/index';
import type { Point, PyramidInfo, Rect, Rotation, Size, TileCoord, View } from '../core/index';
// eslint-disable-next-line boundaries/imports -- docs/ARCHITECTURE.md section 9: "The engine imports core, raster/api.ts types" (and 9.14 names hidesTakeoff of 8.14); the lint rule follows section 3 and does not name raster/api yet
import type { SheetRasterHandle } from '../raster/api';
import { PAPER_COLOR } from './styles';

/** 9.12: decoded tiles in memory, floor of the budget. */
export const TILE_BUDGET_FLOOR_BYTES = 256 * 1024 * 1024;
/** 9.12: tile reads in flight. */
export const MAX_TILE_REQUESTS = 6;
/** 9.6: smoothing is off when one sheet pixel covers this many device pixels or more. */
export const SMOOTHING_OFF_AT_DEVICE_ZOOM = 2;

/** What the layer needs of a decoded picture. An `ImageBitmap` in the program. */
export interface TilePicture {
  readonly width: number;
  readonly height: number;
  close(): void;
}

/** What the layer needs of a 2D context. */
export type TileContext = Pick<CanvasRenderingContext2D, 'setTransform' | 'drawImage' | 'fillRect' | 'fillStyle' | 'imageSmoothingEnabled' | 'imageSmoothingQuality'>;

interface CacheEntry {
  readonly picture: TilePicture;
  readonly bytes: number;
}

/**
 * Decoded tiles, least recently used first, with a byte budget: 4 bytes per pixel, whatever
 * the tile's file was [CV B2]. `close()` on eviction. A pinned tile, one drawn in the
 * current frame, or one the current view wants, is never evicted.
 */
export class TileCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly pinned = new Set<string>();
  #bytes = 0;
  budgetBytes = TILE_BUDGET_FLOOR_BYTES;
  /** How many tiles were evicted so far. */
  evicted = 0;

  get bytes(): number {
    return this.#bytes;
  }
  get size(): number {
    return this.#entries.size;
  }
  has(key: string): boolean {
    return this.#entries.has(key);
  }
  /** The picture, marked as used now. */
  get(key: string): TilePicture | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.picture;
  }
  /** Puts a picture in, closing the one it replaces. */
  set(key: string, picture: TilePicture): void {
    const old = this.#entries.get(key);
    if (old !== undefined) {
      this.#entries.delete(key);
      this.#bytes -= old.bytes;
      if (old.picture !== picture) old.picture.close();
    }
    const bytes = picture.width * picture.height * 4;
    this.#entries.set(key, { picture, bytes });
    this.#bytes += bytes;
  }
  /** Closes the least recently used tiles until the budget holds; never one in `inUse` or pinned. */
  evict(inUse: ReadonlySet<string>): void {
    if (this.#bytes <= this.budgetBytes) return;
    for (const [key, entry] of this.#entries) {
      if (this.#bytes <= this.budgetBytes) break;
      if (this.pinned.has(key) || inUse.has(key)) continue;
      this.#entries.delete(key);
      this.#bytes -= entry.bytes;
      entry.picture.close();
      this.evicted++;
    }
  }
  /** Closes everything. */
  clear(): void {
    for (const entry of this.#entries.values()) entry.picture.close();
    this.#entries.clear();
    this.pinned.clear();
    this.#bytes = 0;
  }
}

/**
 * The entries of the exact quarter-turn of a view, for `setTransform(a, b, c, d, ...)`: the
 * images of the sheet's x and y unit vectors on screen, taken from `core/view.ts` itself
 * (a view of zoom 1 centred on the origin), so there is no second copy of the rotation.
 */
export function quarterTurn(rotation: Rotation): { readonly a: number; readonly b: number; readonly c: number; readonly d: number } {
  const unit: View = { zoom: 1, rotation, cx: 0, cy: 0 };
  const none: Size = { width: 0, height: 0 };
  const x = sheetToScreen(unit, none, { x: 1, y: 0 });
  const y = sheetToScreen(unit, none, { x: 0, y: 1 });
  // "+ 0" turns a -0 into 0.
  return { a: x.x + 0, b: x.y + 0, c: y.x + 0, d: y.y + 0 };
}

/** Where a view puts things, in device pixels. */
export interface DeviceView {
  readonly view: View;
  /** CSS px. */
  readonly viewport: Size;
  /** Device px per CSS px, per axis (9.5). */
  readonly scale: { readonly x: number; readonly y: number };
}

/** A sheet point in device pixels: `sheetToScreen` of `core/view.ts`, times the device scale (9.5). */
export function toDevice(dv: DeviceView, p: Point): Point {
  const s = sheetToScreen(dv.view, dv.viewport, p);
  return { x: s.x * dv.scale.x, y: s.y * dv.scale.y };
}

/**
 * Draws the part `src` of a picture onto the sheet rectangle `sheetRect`. The rectangle's two
 * opposite corners are taken to device space and ROUNDED to whole device pixels, so tiles
 * that share a corner share the rounded corner and leave no seam [CV B4]; the rotation is an
 * exact quarter-turn [CV B7]. Leaves the context's transform changed.
 */
export function drawSheetImage(ctx: TileContext, dv: DeviceView, picture: TilePicture, src: Rect, sheetRect: Rect): boolean {
  const p0 = toDevice(dv, { x: sheetRect.x, y: sheetRect.y });
  const p1 = toDevice(dv, { x: sheetRect.x + sheetRect.width, y: sheetRect.y + sheetRect.height });
  const x0 = Math.round(p0.x);
  const y0 = Math.round(p0.y);
  const x1 = Math.round(p1.x);
  const y1 = Math.round(p1.y);
  const q = quarterTurn(dv.view.rotation);
  // The rounded diagonal, in the picture's own axes.
  const w = (x1 - x0) * q.a + (y1 - y0) * q.b;
  const h = (x1 - x0) * q.c + (y1 - y0) * q.d;
  if (!(w > 0) || !(h > 0) || !(src.width > 0) || !(src.height > 0)) return false;
  ctx.setTransform(q.a, q.b, q.c, q.d, x0, y0);
  ctx.drawImage(picture, src.x, src.y, src.width, src.height, 0, 0, w, h);
  return true;
}

/** The sheet rectangle a tile's picture covers: `tileRectLevel x 2^level`, never clipped to the sheet (9.6). */
export function tileSheetRect(info: PyramidInfo, coord: TileCoord): Rect {
  const r = tileRectLevel(info, coord.level, coord.col, coord.row);
  const s = 2 ** coord.level;
  return { x: r.x * s, y: r.y * s, width: r.width * s, height: r.height * s };
}

/** What one frame of the tile layer drew. */
export interface TileFrameReport {
  /** The level drawn, or null when no sheet is shown. */
  readonly level: number | null;
  /** Tile positions drawn from the tile itself. */
  readonly exact: number;
  /** Tile positions drawn from a stand-in (ancestor, children or thumbnail). */
  readonly standIn: number;
  /** Tile positions with no picture of any level (9.13: must stay 0 once the sheet has shown). */
  readonly blank: number;
  /** False until the first picture of this sheet (thumbnail or any tile) is in memory. */
  readonly hasPicture: boolean;
}

export interface TileLayerOptions {
  /** Called when a picture arrived or left, so that the tiles are drawn again. */
  readonly onChange: () => void;
  /** The paper under a tile position with no picture; a test gives a colour no drawing has. */
  readonly blankColor?: string;
}

interface Thumbnail {
  readonly level: number;
  readonly picture: TilePicture;
}

export class TileLayer {
  readonly cache = new TileCache();
  readonly #options: TileLayerOptions;
  #handle: SheetRasterHandle | null = null;
  #info: PyramidInfo | null = null;
  #thumbnail: Thumbnail | null = null;
  #thumbnailLoading = false;
  readonly #inflight = new Map<string, AbortController>();
  /** Tiles to read again although a picture is cached: provisional ones that became final. */
  readonly #refresh = new Set<string>();
  /** Tiles the handle did not have when asked; asked again once the handle announces them. */
  readonly #absent = new Set<string>();
  #wanted: TileCoord[] = [];
  #wantedKeys = new Set<string>();
  readonly #usedThisFrame = new Set<string>();
  /** Counts over the life of the layer, for the test hook. */
  readonly stats = { requests: 0, loaded: 0, aborted: 0, blankPositions: 0 };

  constructor(options: TileLayerOptions) {
    this.#options = options;
  }

  /** The pyramid drawn from: the handle's own (9.14). */
  get info(): PyramidInfo | null {
    return this.#info;
  }

  /** Shows another sheet's pictures, or none. Everything of the sheet before is closed. */
  setHandle(handle: SheetRasterHandle | null): void {
    this.#reset();
    this.#handle = handle;
    if (handle === null) return;
    this.#info = handle.pyramid();
    this.#pin();
    this.#loadThumbnail(handle);
    this.#pump();
  }

  /** The handle announced tiles, or its pyramid changed (a mismatch status). */
  rasterChanged(change: { readonly tiles?: readonly TileCoord[]; readonly pyramidChanged?: boolean }): void {
    const handle = this.#handle;
    if (handle === null) return;
    if (change.pyramidChanged === true) {
      // The tiles were made at another size: nothing cached belongs to this pyramid.
      this.#reset();
      this.#handle = handle;
      this.#info = handle.pyramid();
      this.#pin();
      this.#loadThumbnail(handle);
    }
    for (const coord of change.tiles ?? []) {
      const key = tileKey(coord.level, coord.col, coord.row);
      this.#absent.delete(key);
      if (this.cache.has(key) || this.#inflight.has(key)) this.#refresh.add(key);
    }
    this.#pump();
    this.#options.onChange();
  }

  /** True while a tile is being read, or a wanted tile that the handle has is not in memory yet. */
  busy(): boolean {
    if (this.#inflight.size > 0 || this.#thumbnailLoading) return true;
    const handle = this.#handle;
    if (handle === null) return false;
    for (const coord of this.#wanted) {
      const key = tileKey(coord.level, coord.col, coord.row);
      if (this.#absent.has(key)) continue;
      if ((!this.cache.has(key) || this.#refresh.has(key)) && handle.has(coord) !== 'missing') return true;
    }
    return false;
  }

  /**
   * Draws the frame: the paper, then every visible tile position of the level chosen for
   * this zoom, each from the best picture in memory. Then asks for what is missing and
   * evicts down to the budget. The caller has filled the surround.
   */
  draw(ctx: TileContext, dv: DeviceView, sheetSize: Size): TileFrameReport {
    const info = this.#info;
    const handle = this.#handle;
    this.#usedThisFrame.clear();
    if (info === null || handle === null) return { level: null, exact: 0, standIn: 0, blank: 0, hasPicture: false };

    const deviceZoom = dv.view.zoom * Math.max(dv.scale.x, dv.scale.y);
    const level = chooseLevel(dv.view.zoom, Math.max(dv.scale.x, dv.scale.y), info.maxLevel);
    const bounds = visibleSheetBounds(dv.view, dv.viewport);
    const visible = visibleTiles(info, level, bounds, 0);
    const hasPicture = this.#thumbnail !== null || this.cache.size > 0;

    // The paper: where no picture of any level is in memory, the sheet is paper, never the surround.
    const paper0 = toDevice(dv, { x: 0, y: 0 });
    const paper1 = toDevice(dv, { x: sheetSize.width, y: sheetSize.height });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.#options.blankColor ?? PAPER_COLOR;
    const px0 = Math.round(Math.min(paper0.x, paper1.x));
    const py0 = Math.round(Math.min(paper0.y, paper1.y));
    ctx.fillRect(px0, py0, Math.round(Math.max(paper0.x, paper1.x)) - px0, Math.round(Math.max(paper0.y, paper1.y)) - py0);

    // Hard pixels show where an edge really is once a sheet pixel covers two device pixels [CV B5].
    ctx.imageSmoothingEnabled = deviceZoom < SMOOTHING_OFF_AT_DEVICE_ZOOM;
    ctx.imageSmoothingQuality = 'low';

    let exact = 0;
    let standIn = 0;
    let blank = 0;
    for (const coord of visible) {
      const key = tileKey(coord.level, coord.col, coord.row);
      const rect = tileSheetRect(info, coord);
      const own = this.cache.get(key);
      if (own !== undefined) {
        this.#usedThisFrame.add(key);
        drawSheetImage(ctx, dv, own, { x: 0, y: 0, width: own.width, height: own.height }, rect);
        exact++;
        continue;
      }
      const under = this.#drawAncestor(ctx, dv, info, coord, rect) || this.#drawThumbnail(ctx, dv, rect);
      const children = this.#drawChildren(ctx, dv, info, coord);
      if (under || children === 'all') standIn++;
      else blank++;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (hasPicture) this.stats.blankPositions += blank;

    // What to have in memory: the visible tiles nearest the centre first, then a ring of one tile [CV 11].
    this.#wanted = visibleTiles(info, level, bounds, 1);
    this.#wantedKeys = new Set(this.#wanted.map((t) => tileKey(t.level, t.col, t.row)));
    for (const [key, controller] of this.#inflight) {
      // A request that left the wanted set is cancelled, except a pinned one [CV 10 item 1].
      if (!this.#wantedKeys.has(key) && !this.cache.pinned.has(key)) controller.abort();
    }
    let wantedBytes = 0;
    for (const coord of this.#wanted) {
      const r = tileRectLevel(info, coord.level, coord.col, coord.row);
      wantedBytes += r.width * r.height * 4;
    }
    // 9.6: max(256 MB, 2 x the wanted set), so a 4K view does not thrash.
    this.cache.budgetBytes = Math.max(TILE_BUDGET_FLOOR_BYTES, 2 * wantedBytes);
    this.#pump();
    // Never a tile the view wants (the ring is wanted but not drawn): one evicted here would be
    // missing with nobody reading it, and read again only to push out the next. The budget is
    // at least twice the wanted set, so what is wanted always fits.
    for (const key of this.#wantedKeys) this.#usedThisFrame.add(key);
    this.cache.evict(this.#usedThisFrame);
    return { level, exact, standIn, blank, hasPicture };
  }

  destroy(): void {
    this.#reset();
  }

  // ---- inside ------------------------------------------------------------------------------

  #reset(): void {
    for (const controller of this.#inflight.values()) controller.abort();
    this.#inflight.clear();
    this.cache.clear();
    this.#thumbnail?.picture.close();
    this.#thumbnail = null;
    this.#thumbnailLoading = false;
    this.#refresh.clear();
    this.#absent.clear();
    this.#wanted = [];
    this.#wantedKeys = new Set();
    this.#handle = null;
    this.#info = null;
  }

  /** The one tile of the coarsest level is kept for the life of the sheet: every tile has it as an ancestor. */
  #pin(): void {
    const info = this.#info;
    if (info === null) return;
    this.cache.pinned.add(tileKey(info.maxLevel, 0, 0));
  }

  #loadThumbnail(handle: SheetRasterHandle): void {
    this.#thumbnailLoading = true;
    handle
      .getThumbnail()
      .then((got) => {
        if (this.#handle !== handle) {
          got?.bitmap.close();
          return;
        }
        this.#thumbnailLoading = false;
        if (got === null) return;
        this.#thumbnail?.picture.close();
        this.#thumbnail = { level: got.level, picture: got.bitmap };
        this.#options.onChange();
      })
      .catch(() => {
        if (this.#handle === handle) {
          this.#thumbnailLoading = false;
          this.#options.onChange();
        }
      });
  }

  #pump(): void {
    const handle = this.#handle;
    const info = this.#info;
    if (handle === null || info === null) return;
    const top: TileCoord = { level: info.maxLevel, col: 0, row: 0 };
    for (const coord of [top, ...this.#wanted]) {
      if (this.#inflight.size >= MAX_TILE_REQUESTS) break;
      const key = tileKey(coord.level, coord.col, coord.row);
      if (this.#inflight.has(key) || this.#absent.has(key)) continue;
      if (this.cache.has(key) && !this.#refresh.has(key)) continue;
      if (handle.has(coord) === 'missing') continue;
      this.#load(handle, coord, key);
    }
  }

  #load(handle: SheetRasterHandle, coord: TileCoord, key: string): void {
    const controller = new AbortController();
    this.#inflight.set(key, controller);
    this.#refresh.delete(key);
    this.stats.requests++;
    const settle = (): boolean => {
      if (this.#inflight.get(key) !== controller) return false;
      this.#inflight.delete(key);
      return true;
    };
    handle
      .getTile(coord, controller.signal)
      .then((bitmap) => {
        const current = settle() && this.#handle === handle;
        if (!current || controller.signal.aborted) {
          bitmap?.close();
          if (controller.signal.aborted) this.stats.aborted++;
        } else if (bitmap === null) {
          // Not there (yet): asked again when the handle announces the tile.
          this.#absent.add(key);
        } else {
          this.cache.set(key, bitmap);
          this.stats.loaded++;
        }
        if (this.#handle === handle) {
          this.#pump();
          this.#options.onChange();
        }
      })
      .catch(() => {
        if (settle() && this.#handle === handle) {
          this.#absent.add(key);
          this.#pump();
          this.#options.onChange();
        }
      });
  }

  /** The nearest cached ancestor's sub-rectangle (9.6). */
  #drawAncestor(ctx: TileContext, dv: DeviceView, info: PyramidInfo, coord: TileCoord, rect: Rect): boolean {
    for (let up = 1; coord.level + up <= info.maxLevel; up++) {
      const ancestor = ancestorTile(info, coord.level, coord.col, coord.row, up);
      const key = tileKey(ancestor.tile.level, ancestor.tile.col, ancestor.tile.row);
      const picture = this.cache.get(key);
      if (picture === undefined) continue;
      this.#usedThisFrame.add(key);
      if (drawClipped(ctx, dv, picture, ancestor.rect, rect, 2 ** ancestor.tile.level)) return true;
    }
    return false;
  }

  /** Finer tiles that are still in memory (after zooming out), drawn over whatever stands in. */
  #drawChildren(ctx: TileContext, dv: DeviceView, info: PyramidInfo, coord: TileCoord): 'all' | 'some' | 'none' {
    if (coord.level === 0) return 'none';
    const below = info.levels[coord.level - 1];
    if (below === undefined) return 'none';
    let expected = 0;
    let drawn = 0;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const child: TileCoord = { level: coord.level - 1, col: coord.col * 2 + dx, row: coord.row * 2 + dy };
        if (child.col >= below.cols || child.row >= below.rows) continue;
        expected++;
        const key = tileKey(child.level, child.col, child.row);
        const picture = this.cache.get(key);
        if (picture === undefined) continue;
        this.#usedThisFrame.add(key);
        if (drawSheetImage(ctx, dv, picture, { x: 0, y: 0, width: picture.width, height: picture.height }, tileSheetRect(info, child))) drawn++;
      }
    }
    return drawn === 0 ? 'none' : drawn === expected ? 'all' : 'some';
  }

  /** The thumbnail: level kt, origin 0, 2^kt sheet pixels per picture pixel (8.6). */
  #drawThumbnail(ctx: TileContext, dv: DeviceView, rect: Rect): boolean {
    const thumbnail = this.#thumbnail;
    if (thumbnail === null) return false;
    const s = 2 ** thumbnail.level;
    return drawClipped(ctx, dv, thumbnail.picture, { x: rect.x / s, y: rect.y / s, width: rect.width / s, height: rect.height / s }, rect, s);
  }
}

/**
 * Draws `src` of a coarser picture onto `sheetRect`, cut down to what the picture really
 * holds (the last tile of a level is cropped, 8.6): `sheetPerPixel` sheet pixels per pixel
 * of the picture.
 */
function drawClipped(ctx: TileContext, dv: DeviceView, picture: TilePicture, src: Rect, sheetRect: Rect, sheetPerPixel: number): boolean {
  const width = Math.min(src.width, picture.width - src.x);
  const height = Math.min(src.height, picture.height - src.y);
  if (!(width > 0) || !(height > 0)) return false;
  const clipped: Rect = { x: sheetRect.x, y: sheetRect.y, width: Math.min(sheetRect.width, width * sheetPerPixel), height: Math.min(sheetRect.height, height * sheetPerPixel) };
  return drawSheetImage(ctx, dv, picture, { x: src.x, y: src.y, width, height }, clipped);
}
