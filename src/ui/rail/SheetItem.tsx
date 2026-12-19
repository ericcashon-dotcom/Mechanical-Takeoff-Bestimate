/**
 * One sheet in the rail (docs/ui-notes.md, "Sheet rail"; bare slice): its thumbnail, its
 * name and its scale mark, and a click switches to it. Until the thumbnail is there, a
 * neutral placeholder with the sheet's name stands in for it: never an empty box.
 */
import type { ReactNode } from 'react';
import { releaseFocusAfterPointerClick } from '../common/focus';
import { SheetIcon, TickIcon } from '../common/icons';

export interface SheetItemProps {
  readonly id: string;
  readonly name: string;
  readonly calibrated: boolean;
  readonly current: boolean;
  /** An object URL of the stored thumbnail, or null while there is none. */
  readonly thumbnail: string | null;
  readonly onSelect: () => void;
  /** How many runs are drawn on the sheet (shown when there are any). */
  readonly runCount?: number;
}

/** The words of the scale mark: what a screen reader says and what the amber mark shows. */
export function scaleMarkText(calibrated: boolean): string {
  return calibrated ? 'Scale set' : 'No scale';
}

export function SheetItem(props: SheetItemProps): ReactNode {
  return (
    <button
      type="button"
      className={props.current ? 'ptk-sheet ptk-sheet--current' : 'ptk-sheet'}
      aria-current={props.current ? 'true' : undefined}
      data-testid="sheet-item"
      data-sheet-id={props.id}
      data-sheet-name={props.name}
      data-calibrated={props.calibrated}
      onClick={(event) => {
        // A click with the mouse gives the keyboard back: Space over the drawing then pans.
        releaseFocusAfterPointerClick(event);
        props.onSelect();
      }}
    >
      <span className="ptk-sheet__thumb">
        {props.thumbnail !== null ? (
          <img className="ptk-sheet__image" src={props.thumbnail} alt="" draggable={false} data-testid="sheet-thumb" />
        ) : (
          <span className="ptk-sheet__placeholder" data-testid="sheet-placeholder">
            <SheetIcon large />
            <span className="ptk-sheet__placeholder-name">{props.name}</span>
          </span>
        )}
      </span>
      <span className="ptk-sheet__line">
        <span className="ptk-sheet__name">{props.name}</span>
        {props.runCount !== undefined && props.runCount > 0 ? (
          <span className="ptk-sheet__runs" data-testid="sheet-run-count" data-run-count={props.runCount}>
            {props.runCount === 1 ? '1 run' : `${String(props.runCount)} runs`}
          </span>
        ) : null}
        {props.calibrated ? (
          <span className="ptk-sheet__mark ptk-sheet__mark--set" role="img" aria-label={scaleMarkText(true)} data-testid="sheet-scale-mark">
            <TickIcon />
          </span>
        ) : (
          <span className="ptk-sheet__mark ptk-sheet__mark--none" data-testid="sheet-scale-mark">
            {scaleMarkText(false)}
          </span>
        )}
      </span>
    </button>
  );
}
