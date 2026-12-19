/**
 * How the takeoff looks: `StyleLookup` and the Phase 1 constant styles
 * (docs/ARCHITECTURE.md 9.7; the colours and sizes are those of docs/ui-notes.md, "Look").
 *
 * Every size here is in CSS pixels. `drawGeometry` and the tools multiply by the device
 * scale; nothing else in the engine writes a colour of the takeoff.
 */
import type { ProjectDoc, Run } from '../core/index';

export interface LineStyle {
  /** Runs with the same key are stroked in one path when the engine batches (hairline mode). */
  readonly key: string;
  readonly color: string;
  readonly widthCssPx: number;
  readonly dash: readonly number[] | null;
}

export interface LabelStyle {
  /** A CSS font, sized in CSS pixels. */
  readonly font: string;
  /** The colour of the text. */
  readonly text: string;
  /** The fill of the pill behind the text. */
  readonly fill: string;
  /** The colour of the pill's 1 px border. */
  readonly border: string;
}

export interface StyleLookup {
  /** Phase 1: one constant. Phase 4: by the run's system. */
  run(run: Run, doc: ProjectDoc): LineStyle;
  halo(kind: 'selected' | 'highlighted'): LineStyle;
  label(run: Run, doc: ProjectDoc): LabelStyle;
}

/** ui-notes: runs are `#e11d8f`, 2.5 px, solid. */
export const RUN_COLOR = '#e11d8f';
export const RUN_WIDTH_CSS_PX = 2.5;
/** ui-notes: the preview of the segment being drawn is dashed 6-4. */
export const PREVIEW_DASH_CSS_PX: readonly number[] = [6, 4];
/** ui-notes: the calibration line. */
export const CALIBRATION_LINE_COLOR = '#f59e0b';
/** ui-notes: the measure line. */
export const MEASURE_LINE_COLOR = '#0d9488';
/** ui-notes: the selected run adds a 5 px `#2563eb` halo. */
export const HALO_COLOR = '#2563eb';
export const HALO_WIDTH_CSS_PX = 5;
/** ui-notes: the canvas surround. */
export const SURROUND_COLOR = '#3a3f47';
/** The paper under a part of the sheet that has no picture yet. */
export const PAPER_COLOR = '#ffffff';
/** ui-notes: labels are 12 px semibold dark text in a white pill with a 1 px border in the line's colour. */
export const LABEL_FONT = '600 12px "Segoe UI Variable", "Segoe UI", system-ui, sans-serif';
export const LABEL_TEXT_COLOR = '#1f2328';
export const LABEL_FILL_COLOR = '#ffffff';
/** The font size of `LABEL_FONT`, and the pill's padding round the text, CSS px. */
export const LABEL_FONT_SIZE_CSS_PX = 12;
export const LABEL_PADDING_X_CSS_PX = 5;
export const LABEL_PADDING_Y_CSS_PX = 2;

const RUN_STYLE: LineStyle = { key: 'run', color: RUN_COLOR, widthCssPx: RUN_WIDTH_CSS_PX, dash: null };
const LABEL_STYLE: LabelStyle = { font: LABEL_FONT, text: LABEL_TEXT_COLOR, fill: LABEL_FILL_COLOR, border: RUN_COLOR };
const SELECTED_HALO: LineStyle = { key: 'halo-selected', color: HALO_COLOR, widthCssPx: HALO_WIDTH_CSS_PX, dash: null };
// ui-notes gives the highlight (a Lengths-panel row, later in Phase 1) no look of its own;
// until it does, a highlighted run gets the same halo as a selected one.
const HIGHLIGHTED_HALO: LineStyle = { key: 'halo-highlighted', color: HALO_COLOR, widthCssPx: HALO_WIDTH_CSS_PX, dash: null };

/** The Phase 1 styles: every run looks the same. */
export const constantStyles: StyleLookup = {
  run: () => RUN_STYLE,
  halo: (kind) => (kind === 'selected' ? SELECTED_HALO : HIGHLIGHTED_HALO),
  label: () => LABEL_STYLE,
};
