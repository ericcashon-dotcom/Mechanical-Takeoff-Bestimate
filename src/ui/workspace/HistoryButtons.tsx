/**
 * Undo and Redo in the top bar (docs/ui-notes.md, "Top bar"; docs/ARCHITECTURE.md section
 * 11). The tooltip names the action ("Undo Draw run"), and the sheet when the change is on
 * another sheet than the one on screen ("Undo Draw run (P-102)"): that sheet comes on screen
 * first. With nothing to undo the button is disabled and says so.
 */
import type { ReactNode } from 'react';
import { historyTooltip } from '../../app/context';
import type { HistoryStep } from '../../app/context';
import { releaseFocusAfterPointerClick } from '../common/focus';
import { RedoIcon, UndoIcon } from '../common/icons';
import { Tooltip } from '../common/Tooltip';

export interface HistoryButtonsProps {
  readonly undo: HistoryStep | null;
  readonly redo: HistoryStep | null;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
}

function HistoryButton(props: { which: 'undo' | 'redo'; step: HistoryStep | null; onClick: () => void }): ReactNode {
  const words = historyTooltip(props.which, props.step);
  const keys = props.which === 'undo' ? 'Ctrl+Z' : 'Ctrl+Y';
  return (
    <Tooltip text={`${words} · ${keys}`} labelsControl>
      <button
        type="button"
        className="ptk-button ptk-button--quiet ptk-button--icon"
        aria-label={words}
        data-testid={props.which === 'undo' ? 'btn-undo' : 'btn-redo'}
        data-label={words}
        disabled={props.step === null}
        onClick={(event) => {
          releaseFocusAfterPointerClick(event);
          props.onClick();
        }}
      >
        {props.which === 'undo' ? <UndoIcon /> : <RedoIcon />}
      </button>
    </Tooltip>
  );
}

export function HistoryButtons(props: HistoryButtonsProps): ReactNode {
  return (
    <div className="ptk-history" role="group" aria-label="Undo and redo">
      <HistoryButton which="undo" step={props.undo} onClick={props.onUndo} />
      <HistoryButton which="redo" step={props.redo} onClick={props.onRedo} />
    </div>
  );
}
