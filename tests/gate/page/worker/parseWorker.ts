/**
 * Entry script of the nested parse worker (docs/ARCHITECTURE.md 8.2 and 8.10): installs the
 * warning capture, then imports pdf.js's own `pdf.worker.mjs`, which is shipped as its own
 * file and attaches its message handler to this worker's port.
 *
 * It posts `{ ptkReady: true }` once pdf.js is listening. The raster worker waits for that
 * before it hands the port to pdf.js: a message sent while the import is still running
 * could arrive before pdf.js has its listener, and would be lost.
 *
 * pdf.js ignores every message that does not carry its own source and target names, so the
 * `ptk...` messages here do not disturb it.
 */
import { forwardWarnings } from './capture';
import { probeEval } from './evalProbe';

const post = (message: unknown): void => {
  (self as unknown as { postMessage(m: unknown): void }).postMessage(message);
};

forwardWarnings((text) => post({ ptkWarning: text }));

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const data = event.data as { ptkProbe?: string } | null;
  if (data?.ptkProbe === 'eval') post({ ptkProbeResult: probeEval() });
});

void (async () => {
  try {
    await import(/* @vite-ignore */ new URL('/pdfjs/pdf.worker.mjs', self.location.origin).href);
    post({ ptkReady: true });
  } catch (err) {
    post({ ptkReady: false, error: String(err) });
  }
})();
