/**
 * Buttons that are clicked with the mouse give the keyboard back (the sheet rail's items,
 * the tool buttons, the undo and redo buttons, the Lengths rows). A button that kept the
 * focus after a click took Space for itself: Space then pressed that button instead of
 * panning, and the left press on the drawing that followed became a Calibrate point (seen
 * by a review on the owner's PC). A button reached with the keyboard keeps the focus.
 */
import type { MouseEvent } from 'react';

/** Call from a button's onClick: after a click made with a pointer, the button lets go of the keyboard. */
export function releaseFocusAfterPointerClick(event: MouseEvent<HTMLElement>): void {
  // `detail` is the click count: 0 for a click made with the keyboard (Enter or Space).
  if (event.detail > 0) event.currentTarget.blur();
}
