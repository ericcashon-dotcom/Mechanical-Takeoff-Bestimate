/**
 * The Measure tool (docs/ARCHITECTURE.md section 10, Measure; docs/SPEC.md "Measuring
 * without counting"): click, click, and the distance between the two points is shown in
 * feet and inches. It creates nothing: no command is ever dispatched, so nothing is stored,
 * counted or saved. The next click starts a new measurement; Esc clears it.
 *
 *   idle ──click──▶ first (A) ──click──▶ done (A, B) ──click──▶ first (new A)
 *                    │ Esc                 │ Esc
 *                    ▼                     ▼
 *                   idle                  idle
 *
 * The length is the core's `distanceFt` (the same function as run lengths). On a sheet with
 * no scale there is no length: the line and its angle are shown, and the host is told
 * `no-scale` so the status bar can say why.
 */
import { MIN_SEGMENT_LENGTH_PX, distance, distanceFt, formatFeetInches } from '../../core/index';
import type { Id, Point } from '../../core/index';
import type { ToolPointerEvent } from '../input';
import type { OverlayContext } from '../overlay';
import { LABEL_FILL_COLOR, LABEL_FONT, LABEL_FONT_SIZE_CSS_PX, LABEL_PADDING_X_CSS_PX, LABEL_PADDING_Y_CSS_PX, LABEL_TEXT_COLOR, MEASURE_LINE_COLOR, PREVIEW_DASH_CSS_PX, RUN_WIDTH_CSS_PX } from '../styles';
import { MIN_CLICK_SPACING_CSS_PX } from './drawRun';
import type { HintedTool, MeasureResult, ToolHost } from './host';
import { angleFromHorizontalDeg, drawReadout, readoutText } from './readout';
import type { ToolKeyEvent } from './tool';

export const MEASURE_HINT_FIRST = 'Click where the measurement starts. Nothing is drawn or counted';
export const MEASURE_HINT_SECOND = 'Click where it ends · Esc to clear';

type State =
  | { readonly kind: 'idle' }
  | { readonly kind: 'first'; readonly sheetId: Id; readonly a: Point }
  | { readonly kind: 'done'; readonly sheetId: Id; readonly a: Point; readonly b: Point };

export type MeasureToolState = State['kind'];

export interface MeasureTool extends HintedTool {
  readonly id: 'measure';
  state(): MeasureToolState;
}

/** The length between two points of a sheet, or `no-scale` when the sheet has none. */
export function measureBetween(sheet: Parameters<typeof distanceFt>[0], a: Point, b: Point): MeasureResult {
  if (sheet.calibration === null) return { kind: 'no-scale' };
  return { kind: 'length', feet: distanceFt(sheet, a, b) };
}

export function createMeasureTool(host: ToolHost): MeasureTool {
  let state: State = { kind: 'idle' };
  let cursor: Point | null = null;

  const set = (next: State): void => {
    const changed = next.kind !== state.kind;
    state = next;
    host.invalidateOverlay();
    if (changed) host.changed?.();
  };

  const sheetOf = (sheetId: Id) => host.store.getState().sheets[sheetId];

  const clear = (): boolean => {
    if (state.kind === 'idle') return false;
    set({ kind: 'idle' });
    host.measured?.(null);
    return true;
  };

  /** The text of a length, or null when there is none (no scale, or beyond what can be written). */
  const lengthText = (sheetId: Id, a: Point, b: Point): string | null => {
    const sheet = sheetOf(sheetId);
    if (sheet === undefined) return null;
    try {
      const result = measureBetween(sheet, a, b);
      return result.kind === 'length' ? formatFeetInches(result.feet) : null;
    } catch {
      return null;
    }
  };

  return {
    id: 'measure',
    cursor: () => 'crosshair',
    state: () => state.kind,
    hint: () => (state.kind === 'first' ? MEASURE_HINT_SECOND : MEASURE_HINT_FIRST),

    onPointerDown(e: ToolPointerEvent): void {
      if (e.button !== 0) return;
      cursor = e.sheet;
      const sheetId = host.currentSheetId();
      if (sheetId === null) return;
      // The second press of a double-click is not another point.
      if (e.clickCount >= 2) return;
      if (state.kind === 'first' && state.sheetId === sheetId) {
        const a = state.a;
        if (!(distance(a, e.sheet) >= MIN_SEGMENT_LENGTH_PX) || distance(a, e.sheet) * host.getView().zoom < MIN_CLICK_SPACING_CSS_PX) return;
        const sheet = sheetOf(sheetId);
        if (sheet === undefined) return;
        let result: MeasureResult;
        try {
          result = measureBetween(sheet, a, e.sheet);
        } catch {
          host.refused?.({ code: 'command-refused', message: 'That distance could not be measured. Click the two points again.' });
          set({ kind: 'idle' });
          return;
        }
        set({ kind: 'done', sheetId, a, b: e.sheet });
        host.measured?.(result);
        return;
      }
      // A new measurement (the one shown before goes).
      if (state.kind === 'done') host.measured?.(null);
      set({ kind: 'first', sheetId, a: e.sheet });
    },

    onPointerMove(e: ToolPointerEvent): void {
      cursor = e.sheet;
      if (state.kind === 'first') host.invalidateOverlay();
    },

    onKeyDown(e: ToolKeyEvent): boolean {
      if (e.key !== 'Escape') return false;
      return clear();
    },

    drawOverlay(o: OverlayContext): void {
      if (state.kind === 'idle') return;
      if (state.sheetId !== host.currentSheetId()) return;
      const from = state.a;
      const to = state.kind === 'done' ? state.b : cursor;
      if (to === null) return;
      const { ctx } = o;
      const s = Math.max(o.deviceScale.x, o.deviceScale.y);
      const a = o.toDevice(from);
      const b = o.toDevice(to);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.strokeStyle = MEASURE_LINE_COLOR;
      ctx.fillStyle = MEASURE_LINE_COLOR;
      ctx.lineWidth = RUN_WIDTH_CSS_PX * s;
      ctx.lineCap = 'butt';
      ctx.setLineDash(state.kind === 'done' ? [] : PREVIEW_DASH_CSS_PX.map((d) => d * s));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const p of state.kind === 'done' ? [a, b] : [a]) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, RUN_WIDTH_CSS_PX * s, 0, 2 * Math.PI);
        ctx.fill();
      }
      const length = lengthText(state.sheetId, from, to);
      if (state.kind === 'first') {
        drawReadout(o, b, readoutText(length, angleFromHorizontalDeg(from, to, o.view.rotation)));
        return;
      }
      if (length === null) return;
      // The finished measurement: its length in a pill at the middle of the line.
      ctx.setTransform(s, 0, 0, s, Math.round((a.x + b.x) / 2), Math.round((a.y + b.y) / 2));
      ctx.font = LABEL_FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const width = ctx.measureText(length).width + 2 * LABEL_PADDING_X_CSS_PX;
      const height = LABEL_FONT_SIZE_CSS_PX + 2 * LABEL_PADDING_Y_CSS_PX + 2;
      ctx.fillStyle = LABEL_FILL_COLOR;
      ctx.fillRect(-width / 2, -height / 2, width, height);
      ctx.strokeStyle = MEASURE_LINE_COLOR;
      ctx.lineWidth = 1;
      ctx.strokeRect(-width / 2, -height / 2, width, height);
      ctx.fillStyle = LABEL_TEXT_COLOR;
      ctx.fillText(length, 0, 0);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    },

    cancel(): void {
      clear();
    },
  };
}
