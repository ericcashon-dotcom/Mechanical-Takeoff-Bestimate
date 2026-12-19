/**
 * The status bar (docs/ui-notes.md, "Status bar"), as the bare slice has it: one plain
 * sentence for what the active tool expects next, what is to be said about the picture of the
 * sheet (sharpening, or why it cannot be shown as recorded), and the zoom of the sheet. The
 * cursor position is later in Phase 1.
 */
import type { ReactNode } from 'react';
import type { PictureNote } from '../../app/context';

/** "62%": the zoom in CSS pixels per sheet pixel, as a whole percent. */
export function zoomPercentText(zoom: number): string {
  return `${String(Math.round(zoom * 100))}%`;
}

export function StatusBar(props: { hint: string; zoom: number | null; picture?: PictureNote | null }): ReactNode {
  const { picture } = props;
  return (
    <footer className="ptk-statusbar" aria-label="Status" data-testid="status-bar">
      <span className="ptk-statusbar__hint" data-testid="status-hint">
        {props.hint}
      </span>
      {picture != null ? (
        <span className={`ptk-statusbar__picture${picture.problem ? ' ptk-statusbar__picture--problem' : ''}`} data-testid="status-raster" data-problem={picture.problem ? 'true' : 'false'} title={picture.text}>
          {picture.text}
        </span>
      ) : null}
      {props.zoom !== null ? (
        <span className="ptk-statusbar__zoom" data-testid="status-zoom" data-zoom={props.zoom}>
          {zoomPercentText(props.zoom)}
        </span>
      ) : null}
    </footer>
  );
}
