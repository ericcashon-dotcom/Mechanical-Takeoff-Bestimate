/**
 * The Draw run tool (docs/ARCHITECTURE.md section 10, Draw run, steps 1 to 4; bare slice).
 *
 * A state machine with no React. The document is changed only through core commands: the
 * first committed segment is `createRun`, each later one `appendVertex`. Nothing is stored
 * for a start point that has no segment yet, and a run exists in the document only with
 * committed segments, so ending the run at any moment (double-click, Enter, Esc, `cancel()`)
 * leaves nothing half-made.
 *
 *   idle ──click──▶ started (start point; nothing stored)
 *   started ──click──▶ drawing (createRun: 2 vertices)
 *   drawing ──click──▶ drawing (appendVertex)
 *   started / drawing ── clickCount ≥ 2, Enter, Esc, cancel() ──▶ idle (what is committed stays)
 *   drawing ── Backspace ──▶ drawing (removeLastVertex), or started at the run's first point
 *                            when its only segment went (step 5)
 *
 * The anchor of the preview is read from the document every time, so the tool stays right
 * when the document changes under it (an undo of the last segment, or of the whole run).
 */
import { CoreError, appendVertex, createRun, distance, distanceFt, formatFeetInches, removeLastVertex } from '../../core/index';
import type { Id, Point, Run } from '../../core/index';
import type { ToolPointerEvent } from '../input';
import type { OverlayContext } from '../overlay';
import { PREVIEW_DASH_CSS_PX, RUN_COLOR, RUN_WIDTH_CSS_PX } from '../styles';
import { NO_SCALE_MESSAGE } from './host';
import type { HintedTool, ToolHost } from './host';
import { angleFromHorizontalDeg, drawReadout, readoutText, turnOffPreviousDeg } from './readout';
import type { ToolKeyEvent } from './tool';

/** Section 10, Draw run step 4: "a single click closer than 2 screen pixels to the last vertex is ignored". */
export const MIN_CLICK_SPACING_CSS_PX = 2;

export const DRAW_HINT_START = 'Click to start a run';
export const DRAW_HINT_DRAWING = 'Click to add a segment · double-click or Enter to finish · Backspace takes back a segment · Esc to stop';

type State =
  | { readonly kind: 'idle' }
  /** A start point with no segment yet. Nothing is in the document. */
  | { readonly kind: 'started'; readonly sheetId: Id; readonly start: Point }
  /** The run exists in the document with at least one segment. */
  | { readonly kind: 'drawing'; readonly sheetId: Id; readonly runId: Id };

export type DrawRunToolState = State['kind'];

export interface DrawRunTool extends HintedTool {
  readonly id: 'draw';
  state(): DrawRunToolState;
  /** The run being drawn, if it has a committed segment. */
  runId(): Id | null;
}

/** What the preview is measured from: the last point, and the one before it when there is a previous segment. */
interface Anchor {
  readonly last: Point;
  readonly previous: Point | null;
}

export function createDrawRunTool(host: ToolHost): DrawRunTool {
  let state: State = { kind: 'idle' };
  /** The pointer, in sheet px. */
  let cursor: Point | null = null;

  const set = (next: State): void => {
    const changed = next.kind !== state.kind;
    state = next;
    host.invalidateOverlay();
    if (changed) host.changed?.();
  };

  /** The run being drawn, as the document has it now; undefined when it is gone (undone). */
  const currentRun = (): Run | undefined => (state.kind === 'drawing' ? host.store.getState().runs[state.runId] : undefined);

  /**
   * Brings the state in step with the document, then gives the anchor. A run that is no
   * longer in the document (its creation was undone) ends the drawing: the tool is idle.
   */
  const anchor = (): Anchor | null => {
    if (state.kind === 'idle') return null;
    if (state.sheetId !== host.currentSheetId()) {
      set({ kind: 'idle' });
      return null;
    }
    if (state.kind === 'started') return { last: state.start, previous: null };
    const vertices = currentRun()?.vertices;
    const last = vertices?.[vertices.length - 1];
    if (vertices === undefined || last === undefined) {
      set({ kind: 'idle' });
      return null;
    }
    return { last, previous: vertices[vertices.length - 2] ?? null };
  };

  const end = (): boolean => {
    if (state.kind === 'idle') return false;
    set({ kind: 'idle' });
    return true;
  };

  /** Backspace while drawing. Handled only while a run with a segment is in progress. */
  const takeBack = (): boolean => {
    anchor();
    if (state.kind !== 'drawing') return false;
    const run = currentRun();
    const first = run?.vertices[0];
    if (run === undefined || first === undefined) return false;
    const { sheetId, runId } = state;
    try {
      host.store.dispatch(removeLastVertex(runId));
    } catch (error) {
      refuse(error);
      return true;
    }
    // The run's only segment went with it: the run is gone, and its first point is the start point again.
    if (host.store.getState().runs[runId] === undefined) set({ kind: 'started', sheetId, start: { x: first.x, y: first.y } });
    else host.invalidateOverlay();
    return true;
  };

  const refuse = (error: unknown): void => {
    if (error instanceof CoreError && error.code === 'SHEET_NOT_CALIBRATED') {
      host.refused?.({ code: 'no-scale', message: NO_SCALE_MESSAGE, detail: error.message });
    } else {
      host.refused?.({ code: 'command-refused', message: 'That point could not be added.', detail: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    id: 'draw',
    cursor: () => 'crosshair',
    state: () => state.kind,
    runId: () => (state.kind === 'drawing' ? state.runId : null),
    hint: () => (state.kind === 'idle' ? DRAW_HINT_START : DRAW_HINT_DRAWING),

    onPointerDown(e: ToolPointerEvent): void {
      if (e.button !== 0) return;
      cursor = e.sheet;
      // First of all: what is in progress, as the document and the sheet on screen have it now.
      const from = anchor();
      const sheetId = host.currentSheetId();
      if (sheetId === null) return;

      // Step 4: a press with a click count of 2 or more ends the run in progress, or drops a
      // start point that has no segment yet, and does nothing else. It never adds a point.
      if (e.clickCount >= 2) {
        end();
        return;
      }

      const sheet = host.store.getState().sheets[sheetId];
      if (sheet === undefined) return;
      if (sheet.calibration === null) {
        // The interface disables Draw on a sheet with no scale; this is the tool's own half of the guard (the command is the third).
        end();
        host.refused?.({ code: 'no-scale', message: NO_SCALE_MESSAGE });
        return;
      }

      if (from === null) {
        // Step 1: the start point. Nothing is stored yet.
        set({ kind: 'started', sheetId, start: e.sheet });
        return;
      }

      // The second guard of step 4: a single click closer than 2 screen px to the last vertex is ignored.
      if (distance(from.last, e.sheet) * host.getView().zoom < MIN_CLICK_SPACING_CSS_PX) return;

      // Step 3: commit a segment.
      try {
        if (state.kind === 'started') {
          const runId = host.makeId();
          host.store.dispatch(
            createRun({
              id: runId,
              sheetId,
              vertices: [
                { id: host.makeId(), x: state.start.x, y: state.start.y },
                { id: host.makeId(), x: e.sheet.x, y: e.sheet.y },
              ],
            }),
          );
          set({ kind: 'drawing', sheetId, runId });
        } else if (state.kind === 'drawing') {
          host.store.dispatch(appendVertex(state.runId, { id: host.makeId(), x: e.sheet.x, y: e.sheet.y }));
          host.invalidateOverlay();
        }
      } catch (error) {
        refuse(error);
      }
    },

    onPointerMove(e: ToolPointerEvent): void {
      cursor = e.sheet;
      if (state.kind !== 'idle') host.invalidateOverlay();
    },

    onKeyDown(e: ToolKeyEvent): boolean {
      // D, the letter of this tool, while a run is in progress: the user is already drawing,
      // so it changes nothing (taken here, so that the workspace does not choose Draw again,
      // which would end the run). C is not taken: choosing Calibrate ends the run like Esc.
      if (isOwnLetter(e, 'd')) return state.kind !== 'idle';
      // Step 5: Backspace takes back the last committed segment; the preview re-anchors to the vertex before it.
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.metaKey) return takeBack();
      // Enter and Esc end the run; what is committed stays. Handled only when something was in progress.
      if (e.key !== 'Enter' && e.key !== 'Escape') return false;
      anchor();
      return end();
    },

    drawOverlay(o: OverlayContext): void {
      const from = anchor();
      if (from === null || cursor === null || state.kind === 'idle') return;
      const doc = host.store.getState();
      const sheet = doc.sheets[state.sheetId];
      if (sheet === undefined) return;
      // The preview looks like the run it will join; a start point with no run yet takes the Phase 1 constant.
      const run = currentRun();
      const style = run === undefined ? { color: RUN_COLOR, widthCssPx: RUN_WIDTH_CSS_PX } : o.styles.run(run, doc);
      const { ctx } = o;
      const s = Math.max(o.deviceScale.x, o.deviceScale.y);
      const a = o.toDevice(from.last);
      const b = o.toDevice(cursor);
      // Step 2: the dashed preview from the last point to the cursor.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.strokeStyle = style.color;
      ctx.lineWidth = style.widthCssPx * s;
      ctx.lineCap = 'butt';
      ctx.setLineDash(PREVIEW_DASH_CSS_PX.map((d) => d * s));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (state.kind === 'started') {
        // The start point has no stroke yet: a dot shows where the run begins.
        ctx.fillStyle = style.color;
        ctx.beginPath();
        ctx.arc(a.x, a.y, style.widthCssPx * s, 0, 2 * Math.PI);
        ctx.fill();
      }
      drawReadout(o, b, previewReadout(sheet, from, cursor, o.view.rotation));
    },

    cancel(): void {
      end();
    },
  };
}

/** The plain letter key of a tool, without Ctrl, Alt or the Windows key. */
export function isOwnLetter(e: ToolKeyEvent, letter: string): boolean {
  return e.key.toLowerCase() === letter && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/**
 * The words next to the cursor: the live length in feet and inches (every length on screen
 * is feet and inches, never decimal feet) and the angle of step 2, to the nearest degree.
 */
export function previewReadout(sheet: Parameters<typeof distanceFt>[0], from: { readonly last: Point; readonly previous: Point | null }, cursor: Point, rotation: Parameters<typeof angleFromHorizontalDeg>[2]): string {
  let length: string | null = null;
  try {
    length = formatFeetInches(distanceFt(sheet, from.last, cursor));
  } catch {
    // No scale (the calibration was undone under the tool), or a length beyond what can be written: no length is shown.
  }
  const angle = from.previous === null ? angleFromHorizontalDeg(from.last, cursor, rotation) : turnOffPreviousDeg(from.previous, from.last, cursor);
  return readoutText(length, angle);
}
