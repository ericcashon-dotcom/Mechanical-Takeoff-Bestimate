/**
 * The status bar: one plain sentence for what the active tool expects next, then the cursor
 * position, the zoom and the sharpening progress (docs/ui-notes.md, "Status bar"). This
 * stage: the bar with an empty hint; the tools of the bare slice fill it.
 */
import type { ReactNode } from 'react';

export function StatusBar(): ReactNode {
  return (
    <footer className="ptk-statusbar" aria-label="Status" data-testid="status-bar">
      <span className="ptk-statusbar__hint" data-testid="status-hint" />
    </footer>
  );
}
