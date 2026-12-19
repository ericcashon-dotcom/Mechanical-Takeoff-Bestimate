/**
 * The scale chip at the right of the top bar (docs/ui-notes.md, "Top bar"; bare slice):
 * `Scale set` on a calibrated sheet, an amber `No scale` on one that is not. A click starts
 * the Calibrate tool. One vocabulary: the state is "Scale" or "No scale", the action is
 * "Calibrate". (The scale's name, the detail and the tooltip come with the paper-scale
 * check, later in Phase 1.)
 *
 * It flashes when Draw was asked for on a sheet without a scale: `flash` goes up by one
 * each time, and the chip is drawn afresh so that the flash plays again.
 */
import type { ReactNode } from 'react';

export function scaleChipText(calibrated: boolean): string {
  return calibrated ? 'Scale set' : 'No scale';
}

export function ScaleChip(props: { calibrated: boolean; flash: number; onCalibrate: () => void }): ReactNode {
  const className = ['ptk-chip', props.calibrated ? 'ptk-chip--set' : 'ptk-chip--none', props.flash > 0 ? 'ptk-chip--flash' : ''].filter((c) => c !== '').join(' ');
  return (
    <button key={props.flash} type="button" className={className} data-testid="scale-chip" data-calibrated={props.calibrated} data-flash={props.flash} onClick={props.onCalibrate}>
      {scaleChipText(props.calibrated)}
    </button>
  );
}
