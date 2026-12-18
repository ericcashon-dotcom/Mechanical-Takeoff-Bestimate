/**
 * The warning capture of docs/ARCHITECTURE.md 8.10 (promoted from the Stage 1a gate, where
 * it ran inside the pinned Electron).
 *
 * pdf.js reports decoder trouble only as `console.log('Warning: ...')` in whichever thread
 * hit it. This module wraps `console.log` and `console.warn`, passes everything through,
 * and keeps every line that starts with "Warning:". It has to be the FIRST import of a
 * worker's entry module, so that it runs before pdf.js is evaluated.
 */
const captured: string[] = [];
let forward: ((text: string) => void) | null = null;

function wrap(name: 'log' | 'warn'): void {
  const original = console[name].bind(console);
  console[name] = (...args: unknown[]): void => {
    original(...args);
    if (typeof args[0] === 'string' && args[0].startsWith('Warning:')) {
      const text = args.map((a) => String(a)).join(' ');
      captured.push(text);
      forward?.(text);
    }
  };
}
wrap('log');
wrap('warn');

/** A warning seen elsewhere (the nested parse worker) and handed over. */
export function addWarning(text: string): void {
  captured.push(text);
}

/** Every captured warning since the last call. */
export function takeWarnings(): string[] {
  return captured.splice(0);
}

/** Also hand each warning to `fn` as it happens (the parse worker posts it to the raster worker). */
export function forwardWarnings(fn: (text: string) => void): void {
  forward = fn;
}
