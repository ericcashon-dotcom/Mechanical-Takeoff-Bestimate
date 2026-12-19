/**
 * The status bar (docs/ui-notes.md, "Status bar"), as the bare slice has it: one plain
 * sentence for what the active tool expects next, and the zoom of the sheet. The cursor
 * position and the sharpening progress are later in Phase 1.
 */
import type { ReactNode } from 'react';

/** "62%": the zoom in CSS pixels per sheet pixel, as a whole percent. */
export function zoomPercentText(zoom: number): string {
  return `${String(Math.round(zoom * 100))}%`;
}

export function StatusBar(props: { hint: string; zoom: number | null }): ReactNode {
  return (
    <footer className="ptk-statusbar" aria-label="Status" data-testid="status-bar">
      <span className="ptk-statusbar__hint" data-testid="status-hint">
        {props.hint}
      </span>
      {props.zoom !== null ? (
        <span className="ptk-statusbar__zoom" data-testid="status-zoom" data-zoom={props.zoom}>
          {zoomPercentText(props.zoom)}
        </span>
      ) : null}
    </footer>
  );
}
