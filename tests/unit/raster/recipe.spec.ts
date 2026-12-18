/**
 * The tile recipe and its key (docs/ARCHITECTURE.md 8.8): canonical JSON, the SHA-256
 * written out for the page, the recipe id, tile file names, notes in the manifest.
 */
import fc from 'fast-check';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SheetNote } from '../../../src/raster/api';
import { MANIFEST_NAME, canonicalJson, chromiumMajor, decodeNote, encodeNote, formatExtension, makeManifest, manifestBytes, mergeNotes, pdfRecipe, recipeId, sameRecipe, sha256Hex, tileFileName, tileSetKey } from '../../../src/raster/recipe';

const nodeSha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const base = { chromium: 156, file: 'Ab3xK9mQ2pLw.pdf', byteLength: 123456, pageIndex: 0, widthPx: 10900, heightPx: 7351, pxPerPoint: 10900 / 2616 };

describe('sha256Hex', () => {
  it('gives the published test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it("equals Node's SHA-256 for any text, at every length round the block borders", () => {
    for (let n = 0; n <= 200; n++) expect(sha256Hex('x'.repeat(n))).toBe(nodeSha('x'.repeat(n)));
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 300 }), (text) => {
        expect(sha256Hex(text)).toBe(nodeSha(text));
      }),
      { numRuns: 300 },
    );
  });
});

describe('canonicalJson', () => {
  it('sorts keys, uses no white space and leaves out undefined', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'], c: { z: 0.5, y: undefined } })).toBe('{"a":[true,null,"x"],"b":1,"c":{"z":0.5}}');
  });

  it('is the same text whatever order the keys were written in', () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(canonicalJson({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('refuses what has no JSON form', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
});

describe('the recipe and its id', () => {
  it('holds everything that could change a pixel', () => {
    expect(pdfRecipe(base)).toEqual({
      rasterVersion: 1,
      renderer: 'pdfjs-dist@6.5.438',
      chromium: 156,
      source: { file: 'Ab3xK9mQ2pLw.pdf', byteLength: 123456, pageIndex: 0 },
      widthPx: 10900,
      heightPx: 7351,
      pxPerPoint: 10900 / 2616,
      tileSize: 512,
    });
  });

  it('the id is the first 16 hex digits of the SHA-256 of the canonical JSON, without the format', () => {
    const recipe = pdfRecipe(base);
    const id = recipeId(recipe);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(id).toBe(nodeSha(canonicalJson(recipe)).slice(0, 16));
    // A stored expectation: a change of the recipe's shape or of a constant moves every tile set.
    expect(canonicalJson(recipe)).toBe(
      '{"chromium":156,"heightPx":7351,"pxPerPoint":4.166666666666667,"rasterVersion":1,"renderer":"pdfjs-dist@6.5.438","source":{"byteLength":123456,"file":"Ab3xK9mQ2pLw.pdf","pageIndex":0},"tileSize":512,"widthPx":10900}',
    );
    // The format is decided while rendering: it never names the folder.
    expect(recipeId({ ...recipe, format: 'jpeg-0.9' } as never)).toBe(id);
    expect(recipeId({ ...recipe, format: 'webp-lossless' } as never)).toBe(id);
  });

  it('any change of the recipe is another id', () => {
    const id = recipeId(pdfRecipe(base));
    const changes: Partial<typeof base>[] = [{ chromium: 157 }, { file: 'Zz3xK9mQ2pLw.pdf' }, { byteLength: 123457 }, { pageIndex: 1 }, { widthPx: 10901 }, { heightPx: 7350 }, { pxPerPoint: 300 / 72 + 1e-12 }];
    const ids = changes.map((change) => recipeId(pdfRecipe({ ...base, ...change })));
    for (const other of ids) expect(other).not.toBe(id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(sameRecipe(pdfRecipe(base), pdfRecipe({ ...base }))).toBe(true);
    expect(sameRecipe(pdfRecipe(base), pdfRecipe({ ...base, widthPx: 10901 }))).toBe(false);
  });

  it('names the tile set by project, sheet and recipe', () => {
    const recipe = pdfRecipe(base);
    expect(tileSetKey('Proj00000001', 'Sheet0000001', recipe)).toEqual({ projectId: 'Proj00000001', sheetId: 'Sheet0000001', recipeId: recipeId(recipe) });
  });

  it('reads the major version of Chromium from the user agent', () => {
    expect(chromiumMajor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) PipeTakeoff/0.1.0 Chrome/156.0.8078.157 Electron/45.8.1 Safari/537.36')).toBe(156);
    expect(chromiumMajor('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/158.0.0.0 Safari/537.36')).toBe(158);
    expect(chromiumMajor('Mozilla/5.0 Firefox/140.0')).toBe(0);
  });
});

describe('tile file names', () => {
  it('are the core tile key with the extension of the format', () => {
    expect(tileFileName({ level: 0, col: 21, row: 14 }, 'jpeg-0.9')).toBe('0/21_14.jpg');
    expect(tileFileName({ level: 5, col: 0, row: 0 }, 'webp-lossless')).toBe('5/0_0.webp');
    expect(formatExtension('jpeg-0.9')).toBe('jpg');
    expect(formatExtension('webp-lossless')).toBe('webp');
    expect(MANIFEST_NAME).toBe('manifest.json');
  });
});

describe('the manifest', () => {
  const notes: SheetNote[] = [{ kind: 'reduced-sharpness' }, { kind: 'decode-warning', warning: '[parse] Warning: Unable to decode image "img_p0_1"' }, { kind: 'lowered-resolution', dpi: 263 }, { kind: 'blank-page' }, { kind: 'orientation-not-applied', tag: 6 }];

  it('carries its notes as text and gives them back unchanged', () => {
    for (const note of notes) expect(decodeNote(encodeNote(note))).toEqual(note);
    expect(decodeNote('not json')).toBeNull();
    expect(decodeNote('"text"')).toBeNull();
    expect(decodeNote('{"kind":"something-else"}')).toBeNull();
    expect(decodeNote('{"kind":"lowered-resolution"}')).toBeNull();
    expect(decodeNote('{"kind":"decode-warning","warning":5}')).toBeNull();
  });

  it('keeps a note once however often it is found', () => {
    const merged = mergeNotes([{ kind: 'reduced-sharpness' }], [{ kind: 'reduced-sharpness' }, { kind: 'decode-warning', warning: 'a' }, { kind: 'decode-warning', warning: 'a' }, { kind: 'decode-warning', warning: 'b' }]);
    expect(merged).toEqual([{ kind: 'reduced-sharpness' }, { kind: 'decode-warning', warning: 'a' }, { kind: 'decode-warning', warning: 'b' }]);
  });

  it('is written with sorted lists, and reads back as it was made', () => {
    const manifest = makeManifest({ recipe: pdfRecipe(base), format: 'jpeg-0.9', complete: false, blocksDone: [4, 1, 5], provisionalLevels: [5, 3, 4], notes, createdAt: '2026-12-18T10:00:00.000Z', now: '2026-12-18T10:00:05.000Z' });
    expect(manifest.blocksDone).toEqual([1, 4, 5]);
    expect(manifest.provisionalLevels).toEqual([3, 4, 5]);
    expect(manifest.createdAt).toBe('2026-12-18T10:00:00.000Z');
    expect(manifest.lastUsedAt).toBe('2026-12-18T10:00:05.000Z');
    expect(manifest.notes.every((n) => typeof n === 'string')).toBe(true);
    expect(JSON.parse(new TextDecoder().decode(manifestBytes(manifest)))).toEqual(manifest);
    expect(Object.keys(manifest).sort()).toEqual(['blocksDone', 'complete', 'createdAt', 'format', 'lastUsedAt', 'notes', 'provisionalLevels', 'recipe']);
  });
});
