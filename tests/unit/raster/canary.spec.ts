/**
 * The canary drawing of the start-up self-test (docs/ARCHITECTURE.md 8.11 Q1) and what the
 * worker expects of it are written together by scripts/make-raster-canary.py. This holds
 * the two files to each other, and the build's asset list to what the self-test checks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../../../scripts/paths.mjs';
import { listedBuildFiles } from '../../../scripts/vite-pdfjs-assets.mjs';
import { CANARY } from '../../../src/raster/assets/canaryInfo';
import { CANARY_MIN_SHARE } from '../../../src/raster/constants';

const file = path.join(repoRoot, 'src', 'raster', 'assets', 'canary.pdf');

describe('the canary drawing (8.11 Q1)', () => {
  it('is the file its record describes, byte for byte', () => {
    const bytes = fs.readFileSync(file);
    expect(bytes.byteLength).toBe(CANARY.byteLength);
    expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(CANARY.sha256);
  });

  it('has one page for each decoder that fails quietly: CCITT G4, JBIG2 and JPEG 2000', () => {
    expect(CANARY.pages.map((p) => p.codec)).toEqual(['g4', 'jbig2', 'jpx']);
    const text = fs.readFileSync(file).toString('latin1');
    for (const filter of ['/CCITTFaxDecode', '/JBIG2Decode', '/JPXDecode']) expect(text).toContain(filter);
  });

  it('expects ink in a box that lies inside the page, and a real share of it', () => {
    const [pageWidth, pageHeight] = CANARY.pageSizePx;
    for (const page of CANARY.pages) {
      const [x, y, w, h] = page.box;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(pageWidth);
      expect(y + h).toBeLessThanOrEqual(pageHeight);
      // The box is solid black: every pixel of it was dark when the canary was made.
      expect(page.darkPixels).toBe(w * h);
      // Presence, not equality (anti-aliasing differs between machines), but far from nothing.
      expect(CANARY_MIN_SHARE * page.darkPixels).toBeGreaterThanOrEqual(1000);
    }
    expect(CANARY_MIN_SHARE).toBe(0.25);
  });
});

describe('the files the asset manifest lists besides pdf.js\'s own (8.10)', () => {
  it('are the worker bundles and the canary of a build, by the names Vite gives them', () => {
    const dir = path.join(repoRoot, 'tmp', `unit-raster-listed-${String(process.pid)}`);
    const assets = path.join(dir, 'assets');
    fs.mkdirSync(assets, { recursive: true });
    try {
      for (const name of ['rasterWorker-BfM7Y-qc.js', 'parseWorker-DmKoxVIl.js', 'canary-DBnSrsvQ.pdf', 'index-Dei9vKah.js', 'index-abc.css', 'rasterWorker-BfM7Y-qc.js.map']) fs.writeFileSync(path.join(assets, name), 'x');
      expect(listedBuildFiles(dir)).toEqual(['assets/canary-DBnSrsvQ.pdf', 'assets/parseWorker-DmKoxVIl.js', 'assets/rasterWorker-BfM7Y-qc.js']);
      // A build without the raster pipeline (or a folder that is not there) lists nothing.
      expect(listedBuildFiles(dir, ['nowhere'])).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
