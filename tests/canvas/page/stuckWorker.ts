/**
 * A raster worker that stops answering: it says hello as the real one does, passes the
 * self-test, and then never answers a request that opens a file. For the test of the 60 s
 * timeout (docs/ARCHITECTURE.md 8.11 Q6), which is how a hang is found: a missing parse
 * worker script makes pdf.js wait for ever and report nothing.
 */
import { PDFJS_VERSION } from '../../../src/raster/constants';

const post = (message: unknown): void => {
  (self as unknown as { postMessage(m: unknown): void }).postMessage(message);
};

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const m = event.data as { id?: unknown; op?: unknown } | null;
  if (m === null || typeof m !== 'object' || typeof m.id !== 'number') return;
  if (m.op === 'selfTest') post({ id: m.id, ok: true, result: { assets: { ok: true, files: 0, problems: [] }, canary: { ok: true, problems: [] } } });
  else if (m.op === 'close') post({ id: m.id, ok: true, result: true });
  // Anything else: no answer.
});

post({ hello: 'ptk-raster', pdfjsVersion: PDFJS_VERSION });
