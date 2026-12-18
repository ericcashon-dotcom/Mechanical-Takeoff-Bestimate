/**
 * Where the drawing is shown: the canvas engine mounts here in the bare slice
 * (docs/ARCHITECTURE.md section 9). This stage: the dark surround with one line of text, so
 * the region is never an empty box.
 */
import type { ReactNode } from 'react';

export function CanvasHost(): ReactNode {
  return (
    <main className="ptk-canvas-host" aria-label="Drawing" data-testid="canvas-host">
      <p className="ptk-canvas-host__empty">This project has no drawings yet</p>
    </main>
  );
}
