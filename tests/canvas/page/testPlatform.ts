/**
 * The Platform of the canvas tests: just enough of the interface of src/platform/types.ts
 * for the raster pipeline, so that src/raster is tested on its own, before the product's
 * backends have the calls (docs/PLAN.md 1b builds the two halves side by side).
 *
 *   sources   `add` and `discard` are done by the test process (Node), which copies the test
 *             drawing into the project's real `sources` folder and names its type from its
 *             first bytes, as main does (8.9); `reader` gives the real ptk:// address of the
 *             copy, so the worker reads it by byte ranges exactly as in the product;
 *   tiles     held in memory, with a record of every call (the order of writes is tested);
 *   thumbs    held in memory;
 *   shell     `log` collects the lines.
 *
 * Everything else throws: the raster pipeline must not need it.
 */
import type { Id } from '../../../src/core/index';
import type { AddSourceResult, PickedFile, Platform, ProjectHandle, SourceReader, TileIndex, TileKey, TileManifest, TileSetKey } from '../../../src/platform/types';

/** The test process's side (Playwright `exposeFunction`). */
export type Host = (op: 'add' | 'discard', handle: string, name: string, sourceId: string) => Promise<unknown>;

interface StoredSet {
  readonly key: TileSetKey;
  readonly files: Map<string, ArrayBuffer>;
}

export class TestStore {
  readonly sets = new Map<string, StoredSet>();
  readonly thumbs = new Map<string, ArrayBuffer>();
  readonly thumbWrites = new Map<string, number>();
  readonly writes: string[] = [];
  readonly logs: string[] = [];
  reads = 0;
  indexCalls = 0;
  clears = 0;

  static id(key: TileSetKey): string {
    return `${key.projectId}/${key.sheetId}/${key.recipeId}`;
  }

  set(key: TileSetKey, create: boolean): StoredSet | undefined {
    const id = TestStore.id(key);
    let found = this.sets.get(id);
    if (found === undefined && create) {
      found = { key, files: new Map() };
      this.sets.set(id, found);
    }
    return found;
  }
}

function notHere(member: string): never {
  throw new Error(`the test Platform has no ${member}: the raster pipeline must not call it`);
}

export function makeTestPlatform(store: TestStore, options: { readonly sourceMode: 'url' | 'bytes'; readonly host: Host }): Platform {
  const sourceAddress = (h: ProjectHandle, file: string): string => `ptk://project/${encodeURIComponent(h)}/sources/${encodeURIComponent(file)}`;

  const reader = (h: ProjectHandle, file: string): SourceReader => {
    const url = sourceAddress(h, file);
    return {
      url: options.sourceMode === 'url' ? url : null,
      size: async () => {
        const response = await fetch(url, { headers: { Range: 'bytes=0-0' } });
        if (!response.ok) throw new Error(`the source answered ${String(response.status)}`);
        const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1];
        if (total === undefined) throw new Error('the source did not say its size');
        return Number(total);
      },
      read: async (start, end) => {
        const response = await fetch(url, { headers: { Range: `bytes=${String(start)}-${String(end - 1)}` } });
        if (response.status !== 206) throw new Error(`the source answered ${String(response.status)}`);
        return response.arrayBuffer();
      },
    };
  };

  return {
    kind: 'browser',
    appVersion: '0.0.0-canvas-test',
    library: {
      list: () => notHere('library.list'),
      create: () => notHere('library.create'),
      reveal: () => notHere('library.reveal'),
      location: () => notHere('library.location'),
    },
    project: {
      load: () => notHere('project.load'),
      save: () => notHere('project.save'),
    },
    sources: {
      pick: () => notHere('sources.pick'),
      fromDrop: () => notHere('sources.fromDrop'),
      add: (h: ProjectHandle, picked: PickedFile, sourceId: Id) => options.host('add', h, picked.token, sourceId) as Promise<AddSourceResult>,
      discard: async (h: ProjectHandle, file: string) => {
        await options.host('discard', h, file, '');
      },
      reader,
      hash: () => notHere('sources.hash'),
    },
    tiles: {
      index: (key: TileSetKey): Promise<TileIndex> => {
        store.indexCalls++;
        const bytes = store.set(key, false)?.files.get('manifest.json');
        if (bytes === undefined) return Promise.resolve(null);
        try {
          const manifest = JSON.parse(new TextDecoder().decode(bytes)) as TileManifest;
          if (typeof manifest !== 'object' || !Array.isArray(manifest.blocksDone) || !Array.isArray(manifest.provisionalLevels) || !Array.isArray(manifest.notes)) return Promise.resolve(null);
          return Promise.resolve(manifest);
        } catch {
          return Promise.resolve(null);
        }
      },
      read: (key: TileKey): Promise<Blob | null> => {
        store.reads++;
        const bytes = store.set(key.set, false)?.files.get(key.name);
        return Promise.resolve(bytes === undefined ? null : new Blob([bytes]));
      },
      write: (key: TileKey, bytes: ArrayBuffer): Promise<void> => {
        store.set(key.set, true)?.files.set(key.name, bytes);
        store.writes.push(`${key.set.recipeId}/${key.name}`);
        return Promise.resolve();
      },
      clear: (key: TileSetKey): Promise<void> => {
        store.clears++;
        store.sets.delete(TestStore.id(key));
        return Promise.resolve();
      },
      // Later in Phase 1 (8.8): the raster service of the bare slice does not call these.
      retain: () => notHere('tiles.retain'),
      release: () => notHere('tiles.release'),
    },
    thumbs: {
      read: (_h: ProjectHandle, sheetId: Id): Promise<Blob | null> => {
        const bytes = store.thumbs.get(sheetId);
        return Promise.resolve(bytes === undefined ? null : new Blob([bytes], { type: 'image/png' }));
      },
      write: (_h: ProjectHandle, sheetId: Id, bytes: ArrayBuffer): Promise<void> => {
        store.thumbs.set(sheetId, bytes);
        store.thumbWrites.set(sheetId, (store.thumbWrites.get(sheetId) ?? 0) + 1);
        return Promise.resolve();
      },
      discard: (_h: ProjectHandle, sheetId: Id): Promise<void> => {
        store.thumbs.delete(sheetId);
        return Promise.resolve();
      },
    },
    shell: {
      onCloseRequested: () => notHere('shell.onCloseRequested'),
      startupNotice: () => notHere('shell.startupNotice'),
      log: (level: string, msg: string) => {
        store.logs.push(`[${level}] ${msg}`);
      },
    },
  };
}
