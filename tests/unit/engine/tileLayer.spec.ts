/**
 * The tile layer (docs/ARCHITECTURE.md 9.6, 9.12): which picture each tile position is drawn
 * from, that a position is never blank once the sheet has shown, how tiles are asked for,
 * and the budget. A fake raster handle and fake pictures; the drawing is recorded.
 */
import { describe, expect, it } from 'vitest';
import { ROTATIONS, pyramidInfo, tileKey, tileRectLevel } from '../../../src/core/index';
import type { Bounds, PyramidInfo, Size, TileCoord } from '../../../src/core/index';
import type { RasterStatus, SheetRasterHandle } from '../../../src/raster/api';
import { MAX_TILE_REQUESTS, TILE_BUDGET_FLOOR_BYTES, TileCache, TileLayer, drawSheetImage, quarterTurn, tileSheetRect, toDevice } from '../../../src/engine/tileLayer';
import type { DeviceView, TilePicture } from '../../../src/engine/tileLayer';
import { RecordingContext, asContext, viewOf } from './support';

class FakePicture implements TilePicture {
  closed = false;
  constructor(
    readonly width: number,
    readonly height: number,
    readonly name: string,
  ) {}
  close(): void {
    this.closed = true;
  }
}

interface Pending {
  readonly coord: TileCoord;
  readonly key: string;
  readonly signal: AbortSignal;
  resolve(picture: FakePicture | null): void;
}

class FakeHandle {
  readonly info: PyramidInfo;
  readonly pending: Pending[] = [];
  readonly asked: string[] = [];
  readonly made: FakePicture[] = [];
  /** Tiles the handle has; everything by default. */
  missing = new Set<string>();
  thumbnail: { level: number; bitmap: FakePicture } | null;
  resolveThumbnail: (() => void) | null = null;
  constructor(size: Size, thumbnailLevel = 5) {
    this.info = pyramidInfo(size.width, size.height);
    const s = 2 ** thumbnailLevel;
    this.thumbnail = { level: thumbnailLevel, bitmap: new FakePicture(Math.ceil(size.width / s), Math.ceil(size.height / s), 'thumbnail') };
  }
  asHandle(): SheetRasterHandle {
    const handle = {
      pyramid: () => this.info,
      status: (): RasterStatus => ({ kind: 'ready' }),
      getTile: (coord: TileCoord, signal: AbortSignal) =>
        new Promise<ImageBitmap | null>((resolve) => {
          const key = tileKey(coord.level, coord.col, coord.row);
          this.asked.push(key);
          this.pending.push({ coord, key, signal, resolve: (picture) => resolve(picture) });
        }),
      getThumbnail: () =>
        new Promise<{ level: number; bitmap: ImageBitmap } | null>((resolve) => {
          this.resolveThumbnail = () => resolve(this.thumbnail);
        }),
      notes: () => [],
      has: (coord: TileCoord) => (this.missing.has(tileKey(coord.level, coord.col, coord.row)) ? 'missing' : 'final'),
      prioritize: (bounds: Bounds) => void bounds,
      onChange: () => () => undefined,
      close: () => undefined,
    };
    return handle as unknown as SheetRasterHandle;
  }
  /** Answers every pending request with a picture of the tile's own size. */
  answerAll(): void {
    for (const p of this.pending.splice(0)) this.answer(p);
  }
  answer(p: Pending): FakePicture {
    const r = tileRectLevel(this.info, p.coord.level, p.coord.col, p.coord.row);
    const picture = new FakePicture(r.width, r.height, p.key);
    this.made.push(picture);
    p.resolve(picture);
    return picture;
  }
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const SHEET: Size = { width: 10800, height: 7200 };
const VIEWPORT: Size = { width: 1000, height: 700 };

function dvOf(zoom: number, cx: number, cy: number, scale = 1, rotation: 0 | 90 | 180 | 270 = 0): DeviceView {
  return { view: viewOf(zoom, cx, cy, rotation), viewport: VIEWPORT, scale: { x: scale, y: scale } };
}

function makeLayer(handle: FakeHandle): { layer: TileLayer; changes: { n: number } } {
  const changes = { n: 0 };
  const layer = new TileLayer({
    onChange: () => {
      changes.n++;
    },
    blankColor: '#00ff00',
  });
  layer.setHandle(handle.asHandle());
  return { layer, changes };
}

/** Draws frames and answers requests until nothing is asked for any more. */
async function settle(layer: TileLayer, handle: FakeHandle, dv: DeviceView): Promise<void> {
  handle.resolveThumbnail?.();
  await tick();
  for (let i = 0; i < 50; i++) {
    layer.draw(asContext(new RecordingContext()), dv, SHEET);
    if (handle.pending.length === 0 && !layer.busy()) return;
    handle.answerAll();
    await tick();
  }
  throw new Error('the tile layer did not settle');
}

describe('drawSheetImage', () => {
  it('takes the quarter turn from core/view.ts', () => {
    expect(quarterTurn(0)).toEqual({ a: 1, b: 0, c: 0, d: 1 });
    expect(quarterTurn(90)).toEqual({ a: 0, b: 1, c: -1, d: 0 });
    expect(quarterTurn(180)).toEqual({ a: -1, b: 0, c: 0, d: -1 });
    expect(quarterTurn(270)).toEqual({ a: 0, b: -1, c: 1, d: 0 });
  });

  it('rounds both corners to whole device pixels, so neighbouring tiles share their edge, at every rotation', () => {
    const info = pyramidInfo(SHEET.width, SHEET.height);
    const picture = new FakePicture(512, 512, 'tile');
    for (const rotation of ROTATIONS) {
      for (const scale of [1, 1.5]) {
        const dv = dvOf(0.4173, 5321.7, 3611.3, scale, rotation);
        /** The device rectangle a tile was drawn to: [x0, y0, x1, y1] of its two corners. */
        const rectOf = (coord: TileCoord): number[] => {
          const ctx = new RecordingContext();
          const rect = tileSheetRect(info, coord);
          drawSheetImage(asContext(ctx), dv, picture, { x: 0, y: 0, width: 512, height: 512 }, rect);
          const image = ctx.images()[0];
          if (image === undefined) throw new Error('nothing was drawn');
          const [a, b, c, d, e, f] = image.m as [number, number, number, number, number, number];
          const w = image.args[6] ?? 0;
          const h = image.args[7] ?? 0;
          // Whole pixels, an exact quarter turn.
          for (const v of [e, f, w, h]) expect(Number.isInteger(v)).toBe(true);
          expect([Math.abs(a) + Math.abs(c), Math.abs(b) + Math.abs(d)]).toEqual([1, 1]);
          expect(w).toBeGreaterThan(0);
          expect(h).toBeGreaterThan(0);
          return [e, f, e + a * w + c * h, f + b * w + d * h];
        };
        const corner = (coord: TileCoord, dx: number, dy: number): { x: number; y: number } => {
          const r = tileSheetRect(info, coord);
          const p = toDevice(dv, { x: r.x + dx * r.width, y: r.y + dy * r.height });
          return { x: Math.round(p.x), y: Math.round(p.y) };
        };
        for (const coord of [
          { level: 1, col: 3, row: 2 },
          { level: 1, col: 4, row: 2 },
          { level: 1, col: 3, row: 3 },
          { level: 1, col: 4, row: 3 },
        ]) {
          const got = rectOf(coord);
          const p0 = corner(coord, 0, 0);
          const p1 = corner(coord, 1, 1);
          // Exactly the two rounded corners: the neighbour's corner is the same sheet point, hence the same pixel.
          expect(got).toEqual([p0.x, p0.y, p1.x, p1.y]);
        }
        expect(corner({ level: 1, col: 3, row: 2 }, 1, 1)).toEqual(corner({ level: 1, col: 4, row: 3 }, 0, 0));
      }
    }
  });

  it('draws nothing for a rectangle that rounds to no pixels', () => {
    const ctx = new RecordingContext();
    const dv = dvOf(0.001, 0, 0);
    expect(drawSheetImage(asContext(ctx), dv, new FakePicture(4, 4, 'x'), { x: 0, y: 0, width: 4, height: 4 }, { x: 0, y: 0, width: 100, height: 100 })).toBe(false);
    expect(ctx.images()).toHaveLength(0);
  });
});

describe('TileCache', () => {
  it('counts 4 bytes per pixel and evicts the least recently used first, never a pinned or an in-use tile', () => {
    const cache = new TileCache();
    expect(cache.budgetBytes).toBe(TILE_BUDGET_FLOOR_BYTES);
    const pictures = ['a', 'b', 'c', 'd'].map((name) => new FakePicture(512, 512, name));
    for (const p of pictures) cache.set(p.name, p);
    expect(cache.bytes).toBe(4 * 512 * 512 * 4);
    cache.pinned.add('a');
    cache.get('b'); // b is now the most recently used
    cache.budgetBytes = 2 * 512 * 512 * 4;
    cache.evict(new Set(['c']));
    // a is pinned and c is in use: d goes first, then b, although b was used last.
    expect(pictures.map((p) => p.closed)).toEqual([false, true, false, true]);
    expect(cache.evicted).toBe(2);
    expect(cache.bytes).toBe(2 * 512 * 512 * 4);
    // Replacing a picture closes the old one.
    const again = new FakePicture(512, 512, 'c2');
    cache.set('c', again);
    expect(pictures[2]?.closed).toBe(true);
    cache.clear();
    expect(again.closed).toBe(true);
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);
  });
});

describe('TileLayer', () => {
  it('asks for the coarsest tile first, keeps at most 6 requests in flight and pins that tile', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    const top = tileKey(handle.info.maxLevel, 0, 0);
    expect(handle.asked).toEqual([top]);
    expect(layer.cache.pinned.has(top)).toBe(true);
    const dv = dvOf(1, 5400, 3600);
    layer.draw(asContext(new RecordingContext()), dv, SHEET);
    expect(handle.pending.length).toBe(MAX_TILE_REQUESTS);
    expect(layer.busy()).toBe(true);
    await settle(layer, handle, dv);
    expect(layer.busy()).toBe(false);
    // Every tile asked for once.
    expect(new Set(handle.asked).size).toBe(handle.asked.length);
    expect(layer.stats.loaded).toBe(handle.asked.length);
  });

  it('draws every visible position from its own tile once they are in memory, with no stand-in and no blank', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    const dv = dvOf(1, 5400, 3600);
    await settle(layer, handle, dv);
    const ctx = new RecordingContext();
    const report = layer.draw(asContext(ctx), dv, SHEET);
    expect(report).toMatchObject({ level: 0, standIn: 0, blank: 0, hasPicture: true });
    expect(report.exact).toBe(ctx.images().length);
    expect(report.exact).toBeGreaterThanOrEqual(6);
  });

  it('is never blank: the thumbnail stands in until tiles arrive, then ancestors, then the tiles', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    const dv = dvOf(1, 5400, 3600);
    // Nothing in memory yet: the positions are blank, but the sheet has not shown yet.
    let report = layer.draw(asContext(new RecordingContext()), dv, SHEET);
    expect(report.hasPicture).toBe(false);
    expect(report.blank).toBeGreaterThan(0);
    expect(layer.stats.blankPositions).toBe(0);

    handle.resolveThumbnail?.();
    await tick();
    let ctx = new RecordingContext();
    report = layer.draw(asContext(ctx), dv, SHEET);
    expect(report).toMatchObject({ exact: 0, blank: 0, hasPicture: true });
    expect(report.standIn).toBeGreaterThan(0);
    expect(new Set(ctx.images().map((i) => (i.image as FakePicture).name))).toEqual(new Set(['thumbnail']));

    // The coarsest tile arrives: it is the stand-in now (nearer than the thumbnail).
    const top = handle.pending.find((p) => p.key === tileKey(handle.info.maxLevel, 0, 0));
    if (top === undefined) throw new Error('the top tile was not asked for');
    handle.pending.splice(handle.pending.indexOf(top), 1);
    handle.answer(top);
    await tick();
    ctx = new RecordingContext();
    report = layer.draw(asContext(ctx), dv, SHEET);
    expect(report.blank).toBe(0);
    expect(new Set(ctx.images().map((i) => (i.image as FakePicture).name))).toEqual(new Set([top.key]));

    await settle(layer, handle, dv);
    report = layer.draw(asContext(new RecordingContext()), dv, SHEET);
    expect(report).toMatchObject({ standIn: 0, blank: 0 });
    expect(layer.stats.blankPositions).toBe(0);
  });

  it('stays covered through a pan and a zoom: tiles that are not there yet are stood in for', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    handle.resolveThumbnail?.();
    await settle(layer, handle, dvOf(1, 5400, 3600));
    for (const dv of [dvOf(1, 7400, 3600), dvOf(1, 9400, 5600), dvOf(3, 2000, 2000), dvOf(0.12, 5400, 3600), dvOf(0.5, 1000, 6000, 1.5, 90), dvOf(8, 10700, 7100, 1, 270)]) {
      const report = layer.draw(asContext(new RecordingContext()), dv, SHEET);
      expect(report.blank).toBe(0);
      expect(report.exact + report.standIn).toBeGreaterThan(0);
    }
    expect(layer.stats.blankPositions).toBe(0);
  });

  it('draws finer tiles still in memory over the stand-in after zooming out', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    handle.resolveThumbnail?.();
    await settle(layer, handle, dvOf(1, 5400, 3600));
    const ctx = new RecordingContext();
    // Level 1 is wanted now; none of its tiles is in memory, the level 0 ones are.
    const report = layer.draw(asContext(ctx), dvOf(0.5, 5400, 3600), SHEET);
    expect(report.level).toBe(1);
    expect(report.exact).toBe(0);
    expect(report.blank).toBe(0);
    const names = ctx.images().map((i) => (i.image as FakePicture).name);
    // Level 0 tiles (keys '0/col_row') were drawn, over the coarser stand-in that came first.
    expect(names.filter((n) => n.startsWith('0/')).length).toBeGreaterThan(0);
    expect(names[0]?.startsWith('0/')).toBe(false);
  });

  it('cancels a request that left the wanted set, but never the pinned one', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    layer.draw(asContext(new RecordingContext()), dvOf(1, 1000, 1000), SHEET);
    const first = [...handle.pending];
    expect(first.length).toBe(MAX_TILE_REQUESTS);
    // Far away: none of the first requests is wanted any more.
    layer.draw(asContext(new RecordingContext()), dvOf(1, 9800, 6200), SHEET);
    const top = tileKey(handle.info.maxLevel, 0, 0);
    for (const p of first) expect(p.signal.aborted).toBe(p.key !== top);
    // An aborted request that still answers is closed, not kept.
    const stale = first.find((p) => p.key !== top);
    if (stale === undefined) throw new Error('no stale request');
    const picture = handle.answer(stale);
    await tick();
    expect(picture.closed).toBe(true);
    expect(layer.cache.has(stale.key)).toBe(false);
    expect(layer.stats.aborted).toBe(1);
  });

  it('does not ask for a tile the handle does not have, and asks when the handle announces it', async () => {
    const handle = new FakeHandle(SHEET);
    const dv = dvOf(1, 5400, 3600);
    const { layer } = makeLayer(handle);
    handle.resolveThumbnail?.();
    await settle(layer, handle, dv);
    const some = handle.asked.find((k) => k !== tileKey(handle.info.maxLevel, 0, 0));
    if (some === undefined) throw new Error('nothing asked');

    const second = new FakeHandle(SHEET);
    second.missing = new Set(handle.asked);
    const made = makeLayer(second);
    second.resolveThumbnail?.();
    await tick();
    made.layer.draw(asContext(new RecordingContext()), dv, SHEET);
    expect(second.asked).toEqual([]);
    expect(made.layer.busy()).toBe(false); // nothing it could wait for
    const report = made.layer.draw(asContext(new RecordingContext()), dv, SHEET);
    expect(report.blank).toBe(0); // the thumbnail stands in

    // The render job finishes a block.
    const [level, col, row] = some.split(/[^0-9]+/).filter((part) => part !== '').map(Number);
    const coord: TileCoord = { level: level ?? 0, col: col ?? 0, row: row ?? 0 };
    expect(tileKey(coord.level, coord.col, coord.row)).toBe(some);
    second.missing.delete(some);
    made.layer.rasterChanged({ tiles: [coord] });
    expect(second.asked).toEqual([some]);
  });

  it('reads a tile again when a provisional one became final, and closes the picture it replaces', async () => {
    const handle = new FakeHandle(SHEET);
    const dv = dvOf(1, 5400, 3600);
    const { layer } = makeLayer(handle);
    await settle(layer, handle, dv);
    const key = handle.asked.find((k) => k !== tileKey(handle.info.maxLevel, 0, 0));
    if (key === undefined) throw new Error('nothing asked');
    const old = handle.made.find((p) => p.name === key);
    const [level, col, row] = key.split(/[^0-9]+/).filter((part) => part !== '').map(Number);
    const before = handle.asked.length;
    layer.rasterChanged({ tiles: [{ level: level ?? 0, col: col ?? 0, row: row ?? 0 }] });
    expect(handle.asked.length).toBe(before + 1);
    expect(handle.asked.at(-1)).toBe(key);
    expect(layer.busy()).toBe(true);
    handle.answerAll();
    await tick();
    expect(old?.closed).toBe(true);
    expect(layer.cache.has(key)).toBe(true);
    expect(layer.busy()).toBe(false);
  });

  it('keeps the budget: old tiles are closed, never one drawn in the frame nor the pinned one', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    const first = dvOf(1, 1000, 1000);
    await settle(layer, handle, first);
    const top = handle.made.find((p) => p.name === tileKey(handle.info.maxLevel, 0, 0));
    const loaded = layer.cache.size;
    // The budget is max(256 MB, 2 x the wanted set): nothing is evicted at this size.
    expect(layer.cache.budgetBytes).toBe(TILE_BUDGET_FLOOR_BYTES);
    expect(layer.cache.evicted).toBe(0);
    // Squeeze it by hand to see the rule (the frame sets the budget back, so evict directly).
    const second = dvOf(1, 9800, 6200);
    await settle(layer, handle, second);
    expect(layer.cache.size).toBeGreaterThan(loaded);
    layer.cache.budgetBytes = 1;
    const ctx = new RecordingContext();
    layer.draw(asContext(ctx), second, SHEET);
    const drawn = new Set(ctx.images().map((i) => (i.image as FakePicture).name));
    layer.cache.budgetBytes = 1;
    layer.cache.evict(drawn);
    for (const picture of handle.made) {
      if (picture.name === top?.name || drawn.has(picture.name)) expect(picture.closed).toBe(false);
      else expect(picture.closed).toBe(true);
    }
  });

  it('switches smoothing off once a sheet pixel covers two device pixels', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    handle.resolveThumbnail?.();
    await tick();
    const smoothingAt = (zoom: number, scale: number): boolean | undefined => {
      const ctx = new RecordingContext();
      layer.draw(asContext(ctx), dvOf(zoom, 5400, 3600, scale), SHEET);
      return ctx.images()[0]?.smoothing;
    };
    expect(smoothingAt(1, 1)).toBe(true);
    expect(smoothingAt(1.99, 1)).toBe(true);
    expect(smoothingAt(2, 1)).toBe(false);
    expect(smoothingAt(1.4, 1.5)).toBe(false);
    expect(smoothingAt(1.3, 1.5)).toBe(true);
  });

  it('fills the paper under the sheet and closes everything when another sheet is shown', async () => {
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    const dv = dvOf(0.05, 5400, 3600);
    const ctx = new RecordingContext();
    layer.draw(asContext(ctx), dv, SHEET);
    const paper = ctx.calls.find((c) => c.op === 'fillRect');
    const p0 = toDevice(dv, { x: 0, y: 0 });
    const p1 = toDevice(dv, { x: SHEET.width, y: SHEET.height });
    expect(paper).toMatchObject({ x: Math.round(p0.x), y: Math.round(p0.y), w: Math.round(p1.x) - Math.round(p0.x), h: Math.round(p1.y) - Math.round(p0.y), style: '#00ff00' });
    await settle(layer, handle, dv);
    handle.resolveThumbnail?.();
    await tick();
    layer.setHandle(null);
    for (const picture of handle.made) expect(picture.closed).toBe(true);
    expect(handle.thumbnail?.bitmap.closed).toBe(true);
    expect(layer.draw(asContext(new RecordingContext()), dv, SHEET)).toEqual({ level: null, exact: 0, standIn: 0, blank: 0, hasPicture: false });
  });

  it('never evicts a tile the view still wants, so with the budget full the layer still comes to rest', async () => {
    // Found by the registration test in Electron: after a long time on one sheet the cache is
    // at its budget, the oldest tiles are the ring around a place looked at before, and
    // evicting one of them left a wanted tile that nobody was reading: busy for ever.
    const handle = new FakeHandle(SHEET);
    const { layer } = makeLayer(handle);
    handle.resolveThumbnail?.();
    await tick();
    // A long walk over the sheet in steps of about a tile, turning back often, so places are
    // come back to after other tiles were read: 330 tiles of level 0 are more than 256 MB.
    let seed = 20261219;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const stops: DeviceView[] = [];
    let cx = 600;
    let cy = 400;
    for (let i = 0; i < 1500; i++) {
      cx = Math.min(SHEET.width - 1, Math.max(0, cx + (random() - 0.45) * 1100));
      cy = Math.min(SHEET.height - 1, Math.max(0, cy + (random() - 0.47) * 1100));
      if (random() < 0.02) {
        cx = random() * SHEET.width;
        cy = random() * SHEET.height;
      }
      stops.push(dvOf(1, cx, cy));
    }
    let frames = 0;
    for (const dv of stops) {
      for (let i = 0; i < 50; i++) {
        layer.draw(asContext(new RecordingContext()), dv, SHEET);
        frames++;
        // Whatever is still wanted is being read: something will call for the next frame.
        if (layer.busy() && handle.pending.length === 0) throw new Error(`frame ${String(frames)}: a wanted tile is neither in memory nor being read`);
        if (handle.pending.length === 0) break;
        handle.answerAll();
        await tick();
      }
      expect(layer.busy()).toBe(false);
    }
    expect(layer.cache.evicted).toBeGreaterThan(0);
    expect(layer.cache.bytes).toBeLessThanOrEqual(layer.cache.budgetBytes);
  });
});
