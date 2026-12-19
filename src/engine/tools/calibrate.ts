/**
 * The Calibrate tool (docs/ARCHITECTURE.md section 10, Calibrate; bare slice).
 *
 * A state machine with no React and no dialog code: click A, click B (the view zoom at each
 * click is kept with the point), then the HOST is asked for the real distance through a
 * callback, and on an answer the tool dispatches `setCalibration`. Pan and zoom work between
 * the two clicks (that is the engine's job, not the tool's). Calibration clicks are accepted
 * while the sheet is still sharpening: nothing here asks about the raster.
 *
 *   idle ──click──▶ first (A) ──click──▶ asking (A, B) ──answer──▶ idle (scale set)
 *                     │ Esc, C             │ no answer / cancel() / Esc
 *                     ▼                    ▼
 *                    idle                 idle
 *
 * Nothing is stored before the answer, so `cancel()` has nothing to undo.
 */
import { CALIBRATION_EDGE_SLACK_PX, MIN_CALIBRATION_BASELINE_PX, distance, setCalibration } from '../../core/index';
import type { Id, IsoTimestamp, Point } from '../../core/index';
import type { ToolPointerEvent } from '../input';
import type { OverlayContext } from '../overlay';
import { CALIBRATION_LINE_COLOR, PREVIEW_DASH_CSS_PX, RUN_WIDTH_CSS_PX } from '../styles';
import { MIN_CLICK_SPACING_CSS_PX, isOwnLetter } from './drawRun';
import type { HintedTool, ToolHost } from './host';
import { angleFromHorizontalDeg, drawReadout, readoutText } from './readout';
import type { ToolKeyEvent } from './tool';

/** What the host is asked: the two ends as clicked. Nothing here is rounded. */
export interface CalibrationRequest {
  readonly sheetId: Id;
  /** Sheet px. */
  readonly a: Point;
  readonly b: Point;
  /** The view zoom (CSS px per sheet px) when each end was clicked: feeds `calibrationPrecision`, never a length. */
  readonly aZoom: number;
  readonly bZoom: number;
  /** Where the two ends were on screen when clicked (CSS px from the canvas host's top-left), to place a dialog near the line. */
  readonly aScreen: Point;
  readonly bScreen: Point;
  /** Aborted when the tool stops waiting (cancel(), tool switch, sheet switch): close the dialog. */
  readonly signal: AbortSignal;
}

/** The host's answer: the parsed distance and exactly what was typed. */
export interface CalibrationAnswer {
  /** Feet, greater than 0: `parseFeetInches(text).feet`. */
  readonly distanceFt: number;
  /** Exactly what the user typed; kept for audit, never read again. */
  readonly enteredText: string;
}

export interface CalibrateToolOptions {
  /**
   * Asks the user for the real distance between the two ends (the Calibrate dialog). Resolves
   * with the answer (Set scale), or null (Cancel). A rejection counts as Cancel.
   */
  askDistance(request: CalibrationRequest): Promise<CalibrationAnswer | null>;
  /** The time for `calibratedAt`. */
  now(): IsoTimestamp;
  /** Called after `setCalibration` was dispatched. */
  readonly calibrated?: (sheetId: Id) => void;
}

export const CALIBRATE_HINT_FIRST = 'Click one end of a long dimension you can read (one running straight across or straight up and down is best)';
export const CALIBRATE_HINT_SECOND = 'Click the other end';
/** While the host asks for the distance (the dialog has the user's attention; ui-notes gives no sentence). */
export const CALIBRATE_HINT_ASKING = 'Type the real distance between the two points';
export const CALIBRATE_OFF_SHEET_MESSAGE = 'Click on the drawing: that point is off the sheet';

interface End {
  readonly sheet: Point;
  readonly zoom: number;
  readonly screen: Point;
}

type State =
  | { readonly kind: 'idle' }
  | { readonly kind: 'first'; readonly sheetId: Id; readonly a: End }
  | { readonly kind: 'asking'; readonly sheetId: Id; readonly a: End; readonly b: End; readonly abort: AbortController };

export type CalibrateToolState = State['kind'];

export interface CalibrateTool extends HintedTool {
  readonly id: 'calibrate';
  /** Where the machine is (tests, and a host that wants to know). */
  state(): CalibrateToolState;
}

export function createCalibrateTool(host: ToolHost, options: CalibrateToolOptions): CalibrateTool {
  let state: State = { kind: 'idle' };
  /** The pointer, in sheet px, for the rubber line. */
  let cursor: Point | null = null;

  const set = (next: State): void => {
    state = next;
    host.invalidateOverlay();
    host.changed?.();
  };

  const onSheet = (sheetId: Id, p: Point): boolean => {
    const raster = host.store.getState().sheets[sheetId]?.raster;
    if (raster === undefined) return false;
    // The same rectangle `setCalibration` accepts.
    const slack = CALIBRATION_EDGE_SLACK_PX;
    return p.x >= -slack && p.x <= raster.widthPx + slack && p.y >= -slack && p.y <= raster.heightPx + slack;
  };

  const stop = (): boolean => {
    if (state.kind === 'idle') return false;
    const was = state;
    set({ kind: 'idle' });
    if (was.kind === 'asking') was.abort.abort();
    return true;
  };

  const ask = (sheetId: Id, a: End, b: End): void => {
    const abort = new AbortController();
    const asking: State = { kind: 'asking', sheetId, a, b, abort };
    set(asking);
    const finish = (answer: CalibrationAnswer | null): void => {
      // Cancelled, or another calibration started meanwhile: this answer belongs to nothing.
      if (state !== asking) return;
      set({ kind: 'idle' });
      if (answer === null) return;
      try {
        host.store.dispatch(
          setCalibration(sheetId, {
            a: { x: a.sheet.x, y: a.sheet.y },
            b: { x: b.sheet.x, y: b.sheet.y },
            aZoom: a.zoom,
            bZoom: b.zoom,
            distanceFt: answer.distanceFt,
            enteredText: answer.enteredText,
            calibratedAt: options.now(),
          }),
        );
      } catch (error) {
        host.refused?.({ code: 'command-refused', message: 'The scale could not be set. Click the two ends again.', detail: error instanceof Error ? error.message : String(error) });
        return;
      }
      options.calibrated?.(sheetId);
    };
    let pending: Promise<CalibrationAnswer | null>;
    try {
      pending = options.askDistance({ sheetId, a: a.sheet, b: b.sheet, aZoom: a.zoom, bZoom: b.zoom, aScreen: a.screen, bScreen: b.screen, signal: abort.signal });
    } catch {
      finish(null);
      return;
    }
    pending.then(finish, () => {
      finish(null);
    });
  };

  return {
    id: 'calibrate',
    cursor: () => 'crosshair',
    state: () => state.kind,
    hint: () => (state.kind === 'idle' ? CALIBRATE_HINT_FIRST : state.kind === 'first' ? CALIBRATE_HINT_SECOND : CALIBRATE_HINT_ASKING),

    onPointerDown(e: ToolPointerEvent): void {
      if (e.button !== 0) return;
      cursor = e.sheet;
      const sheetId = host.currentSheetId();
      if (sheetId === null) return;
      // The host is asking: the answer comes from there, not from the canvas.
      if (state.kind === 'asking') return;
      // The second press of a double-click is not another end (the same rule as Draw run).
      if (e.clickCount >= 2) return;
      if (!onSheet(sheetId, e.sheet)) {
        host.refused?.({ code: 'off-sheet', message: CALIBRATE_OFF_SHEET_MESSAGE });
        return;
      }
      const end: End = { sheet: e.sheet, zoom: host.getView().zoom, screen: e.screen };
      if (state.kind === 'idle' || state.sheetId !== sheetId) {
        set({ kind: 'first', sheetId, a: end });
        return;
      }
      const a = state.a;
      // Too close to be a second end: under the core's shortest baseline, or (as in Draw run) a click on the same spot.
      const apart = distance(a.sheet, end.sheet);
      if (!(apart >= MIN_CALIBRATION_BASELINE_PX) || apart * end.zoom < MIN_CLICK_SPACING_CSS_PX) return;
      ask(sheetId, a, end);
    },

    onPointerMove(e: ToolPointerEvent): void {
      cursor = e.sheet;
      if (state.kind === 'first') host.invalidateOverlay();
    },

    onKeyDown(e: ToolKeyEvent): boolean {
      // C, the letter of this tool, between the two clicks starts the calibration again: the
      // first end goes, as with Esc (the owner pressed C again to start over).
      if (isOwnLetter(e, 'c')) return stop();
      if (e.key !== 'Escape') return false;
      return stop();
    },

    drawOverlay(o: OverlayContext): void {
      if (state.kind === 'idle') return;
      const from = state.a.sheet;
      const to = state.kind === 'asking' ? state.b.sheet : cursor;
      const { ctx } = o;
      const s = Math.max(o.deviceScale.x, o.deviceScale.y);
      const a = o.toDevice(from);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.strokeStyle = CALIBRATION_LINE_COLOR;
      ctx.fillStyle = CALIBRATION_LINE_COLOR;
      ctx.lineWidth = RUN_WIDTH_CSS_PX * s;
      ctx.lineCap = 'butt';
      const mark = (p: Point): void => {
        // An open cross, so the clicked pixel itself stays visible.
        const r = 7 * s;
        const gap = 2 * s;
        ctx.setLineDash([]);
        ctx.lineWidth = 1.5 * s;
        ctx.beginPath();
        ctx.moveTo(p.x - r, p.y);
        ctx.lineTo(p.x - gap, p.y);
        ctx.moveTo(p.x + gap, p.y);
        ctx.lineTo(p.x + r, p.y);
        ctx.moveTo(p.x, p.y - r);
        ctx.lineTo(p.x, p.y - gap);
        ctx.moveTo(p.x, p.y + gap);
        ctx.lineTo(p.x, p.y + r);
        ctx.stroke();
      };
      if (to !== null) {
        const b = o.toDevice(to);
        ctx.lineWidth = RUN_WIDTH_CSS_PX * s;
        ctx.setLineDash(state.kind === 'asking' ? [] : PREVIEW_DASH_CSS_PX.map((d) => d * s));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        if (state.kind === 'asking') mark(b);
        else drawReadout(o, b, readoutText(null, angleFromHorizontalDeg(from, to, o.view.rotation)));
      }
      mark(a);
      ctx.setLineDash([]);
    },

    cancel(): void {
      stop();
    },
  };
}
