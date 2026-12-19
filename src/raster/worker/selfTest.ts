/**
 * The start-up self-test of docs/ARCHITECTURE.md 8.11 Q1, run inside the raster worker.
 *
 * A missing or damaged pdf.js file never throws: without `wasm/` scanned pages render
 * blank, a missing CMap drops text, a missing font or colour profile falls back silently.
 * So, once per start of the program:
 *
 *  (a) ASSET CHECK. Every file listed in `pdfjs/assets.json` (written by the build,
 *      scripts/pdfjs-assets.mjs) is fetched from the program's own origin and its size and
 *      SHA-256 compared. This is what covers fonts, CMaps and the colour profile.
 *  (b) CANARY. A bundled PDF with a CCITT G4, a JBIG2 and a JPEG 2000 image must put ink in
 *      each known box: at least a quarter of the dark pixels recorded when the canary was
 *      made (presence, not equality), and no warning may be captured while it renders.
 *
 * Both parts always run, and each reports what it found.
 */
import { takeWarnings } from './capture';
// (The capture above has to be evaluated before pdf.js: keep it the first import.)
import canaryUrl from '../assets/canary.pdf?url';
import { CANARY as canaryInfo } from '../assets/canaryInfo';
import { CANARY_MIN_SHARE, PDFJS_ASSET_DIR, PDFJS_MANIFEST, PDFJS_VERSION } from '../constants';
import { closeDocument, darkPixelsInBox, openSource } from './pipeline';
import type { SelfTestReport } from './protocol';

const origin = self.location.origin;
const MAX_PROBLEMS = 8;
const FETCHES_AT_ONCE = 8;

interface AssetEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

function hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function checkAssets(): Promise<SelfTestReport['assets']> {
  const problems: string[] = [];
  const note = (text: string): void => {
    if (problems.length < MAX_PROBLEMS) problems.push(text);
    else if (problems.length === MAX_PROBLEMS) problems.push('(more)');
  };
  let files: AssetEntry[] = [];
  try {
    const response = await fetch(new URL(`/${PDFJS_ASSET_DIR}/${PDFJS_MANIFEST}`, origin));
    if (!response.ok) throw new Error(`status ${String(response.status)}`);
    const manifest = (await response.json()) as { pdfjsVersion?: unknown; files?: unknown };
    if (manifest.pdfjsVersion !== PDFJS_VERSION) note(`the list of program files is for pdf.js ${String(manifest.pdfjsVersion)}, this program needs ${PDFJS_VERSION}`);
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error('it lists no files');
    files = (manifest.files as unknown[]).filter((f): f is AssetEntry => {
      const e = f as Partial<AssetEntry> | null;
      return typeof e?.path === 'string' && typeof e.bytes === 'number' && typeof e.sha256 === 'string';
    });
    if (files.length !== manifest.files.length) note('the list of program files has entries that cannot be read');
  } catch (err) {
    return { ok: false, files: 0, problems: [`the list of program files (${PDFJS_ASSET_DIR}/${PDFJS_MANIFEST}) could not be read: ${err instanceof Error ? err.message : String(err)}`] };
  }
  let next = 0;
  const run = async (): Promise<void> => {
    for (;;) {
      const entry = files[next++];
      if (entry === undefined) return;
      try {
        const response = await fetch(new URL(`/${entry.path}`, origin));
        if (!response.ok) {
          note(`${entry.path} is missing (status ${String(response.status)})`);
          continue;
        }
        const body = await response.arrayBuffer();
        if (body.byteLength !== entry.bytes) {
          note(`${entry.path} has ${String(body.byteLength)} bytes, expected ${String(entry.bytes)}`);
          continue;
        }
        if (hex(await crypto.subtle.digest('SHA-256', body)) !== entry.sha256) note(`${entry.path} is not the file that was shipped`);
      } catch (err) {
        note(`${entry.path} could not be read: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: FETCHES_AT_ONCE }, () => run()));
  return { ok: problems.length === 0, files: files.length, problems };
}

async function checkCanary(): Promise<SelfTestReport['canary']> {
  const problems: string[] = [];
  try {
    const response = await fetch(new URL(canaryUrl, import.meta.url));
    if (!response.ok) throw new Error(`the canary drawing is missing (status ${String(response.status)})`);
    const data = await response.arrayBuffer();
    if (data.byteLength !== canaryInfo.byteLength || hex(await crypto.subtle.digest('SHA-256', data)) !== canaryInfo.sha256) throw new Error('the canary drawing is not the file that was shipped');
    takeWarnings();
    const opened = await openSource({ kind: 'data', data });
    if (opened.pageCount !== canaryInfo.pages.length) problems.push(`the canary drawing has ${String(opened.pageCount)} pages, expected ${String(canaryInfo.pages.length)}`);
    for (const [index, expected] of canaryInfo.pages.entries()) {
      if (index >= opened.pageCount) break;
      const [x = 0, y = 0, w = 0, h = 0] = expected.box;
      const got = await darkPixelsInBox(index, canaryInfo.scale, [x, y, w, h]);
      const [pw = 0, ph = 0] = canaryInfo.pageSizePx;
      if (got.width !== pw || got.height !== ph) problems.push(`the ${expected.codec} page came out at ${String(got.width)} x ${String(got.height)} pixels, expected ${String(pw)} x ${String(ph)}`);
      if (got.dark < CANARY_MIN_SHARE * expected.darkPixels) problems.push(`the ${expected.codec} page came out with ${String(got.dark)} dark pixels in its box, expected about ${String(expected.darkPixels)}`);
    }
    const warnings = takeWarnings();
    if (warnings.length > 0) problems.push(`warnings while drawing the canary: ${warnings.slice(0, 3).join(' | ')}`);
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
  } finally {
    await closeDocument().catch(() => undefined);
  }
  return { ok: problems.length === 0, problems };
}

export async function selfTest(): Promise<SelfTestReport> {
  const assets = await checkAssets();
  const canary = await checkCanary();
  return { assets, canary };
}
