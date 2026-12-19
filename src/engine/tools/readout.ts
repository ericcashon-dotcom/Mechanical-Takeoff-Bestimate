/**
 * What the tools share on the overlay: the angle of a line as section 10 (Draw run, step 2)
 * defines it, and the small readout next to the cursor (docs/ui-notes.md, Canvas).
 */
import { MIN_SEGMENT_LENGTH_PX, bearingDeg, distance, turnDeg } from '../../core/index';
import type { Point, Rotation } from '../../core/index';
import type { OverlayContext } from '../overlay';
import { LABEL_FILL_COLOR, LABEL_FONT, LABEL_FONT_SIZE_CSS_PX, LABEL_PADDING_X_CSS_PX, LABEL_PADDING_Y_CSS_PX, LABEL_TEXT_COLOR } from '../styles';

/**
 * The angle a line makes with the horizontal of the sheet AS DISPLAYED, 0 to 90 degrees: the
 * sheet's view rotation is applied before it is worked out. For the first segment of a run,
 * and for the Calibrate line. Null for a line with no length.
 */
export function angleFromHorizontalDeg(a: Point, b: Point, rotation: Rotation): number | null {
  if (!(distance(a, b) >= MIN_SEGMENT_LENGTH_PX)) return null;
  // bearingDeg is clockwise from the sheet's +x; a sheet turned clockwise by `rotation` shows it at bearing + rotation.
  const folded = (bearingDeg(a, b) + rotation) % 180;
  return folded > 90 ? 180 - folded : folded;
}

/**
 * The turn off the previous segment, shown without its sign: 0 to 180 degrees, 0 is straight
 * on. `previous` is the vertex before the anchor. Null when either segment has no length.
 */
export function turnOffPreviousDeg(previous: Point, anchor: Point, cursor: Point): number | null {
  if (!(distance(previous, anchor) >= MIN_SEGMENT_LENGTH_PX) || !(distance(anchor, cursor) >= MIN_SEGMENT_LENGTH_PX)) return null;
  return Math.abs(turnDeg(previous, anchor, cursor));
}

/** "to the nearest degree" */
export function formatAngle(degrees: number): string {
  return `${String(Math.round(degrees))}°`;
}

/** The readout's text: the length (when there is one) and the angle, as ui-notes shows it: `24'-6"  90°`. */
export function readoutText(length: string | null, angleDeg: number | null): string {
  return [length, angleDeg === null ? null : formatAngle(angleDeg)].filter((part) => part !== null).join('  ');
}

/** How far from the pointer the readout sits, CSS px. */
const READOUT_OFFSET_CSS_PX = 14;

/** Draws the readout next to a device point. Leaves the context's transform at the identity. */
export function drawReadout(o: OverlayContext, at: Point, text: string): void {
  if (text === '') return;
  const { ctx } = o;
  const s = Math.max(o.deviceScale.x, o.deviceScale.y);
  ctx.setTransform(s, 0, 0, s, Math.round(at.x + READOUT_OFFSET_CSS_PX * s), Math.round(at.y + READOUT_OFFSET_CSS_PX * s));
  ctx.font = LABEL_FONT;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const width = ctx.measureText(text).width + 2 * LABEL_PADDING_X_CSS_PX;
  const height = LABEL_FONT_SIZE_CSS_PX + 2 * LABEL_PADDING_Y_CSS_PX + 2;
  ctx.fillStyle = LABEL_FILL_COLOR;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = LABEL_TEXT_COLOR;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(0, 0, width, height);
  ctx.fillStyle = LABEL_TEXT_COLOR;
  ctx.fillText(text, LABEL_PADDING_X_CSS_PX, height / 2);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
