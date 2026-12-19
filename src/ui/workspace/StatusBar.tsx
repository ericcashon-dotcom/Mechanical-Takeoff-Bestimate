/**
 * The status bar (docs/ui-notes.md, "Status bar"): one plain sentence for what the active
 * tool expects next, the last measurement of the Measure tool, the import progress while
 * drawings are being added ("Adding <file>: page N of M", the same words as the rail), what
 * is to be said about the picture of the sheet (sharpening, or why it cannot be shown as
 * recorded), and the zoom of the sheet. The cursor position is later in Phase 1.
 */
import type { ReactNode } from 'react';
import type { ImportProgress, PictureNote } from '../../app/context';
import type { MeasureReading } from '../../app/context';
import { MEASURE_NO_SCALE } from '../../app/context';
import { formatFeetInches } from '../../core/index';
import { importProgressText } from '../rail/SheetRail';

/** "62%": the zoom in CSS pixels per sheet pixel, as a whole percent. */
export function zoomPercentText(zoom: number): string {
  return `${String(Math.round(zoom * 100))}%`;
}

/** "Measured 28'-0"" (to the nearest inch, as the labels on the drawing), or why there is no length. */
export function measureText(reading: MeasureReading): string {
  return reading.kind === 'length' ? `Measured ${formatFeetInches(reading.feet)}` : MEASURE_NO_SCALE;
}

export interface StatusBarProps {
  readonly hint: string;
  readonly zoom: number | null;
  readonly picture?: PictureNote | null;
  readonly importing?: ImportProgress | null;
  readonly measurement?: MeasureReading | null;
}

export function StatusBar(props: StatusBarProps): ReactNode {
  const { picture, importing, measurement } = props;
  return (
    <footer className="ptk-statusbar" aria-label="Status" data-testid="status-bar">
      <span className="ptk-statusbar__hint" data-testid="status-hint">
        {props.hint}
      </span>
      {measurement != null ? (
        <span
          className="ptk-statusbar__measure"
          role="status"
          data-testid="status-measure"
          data-kind={measurement.kind}
          data-length-ft={measurement.kind === 'length' ? measurement.feet : undefined}
        >
          {measureText(measurement)}
        </span>
      ) : null}
      {importing != null ? (
        <span className="ptk-statusbar__import" data-testid="status-import">
          {importProgressText(importing)}
        </span>
      ) : null}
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
