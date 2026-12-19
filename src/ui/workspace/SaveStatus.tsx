/**
 * The save state in the top bar, always visible (docs/ui-notes.md, "Top bar"): `✓ Saved`,
 * `Saving…`, or a red `Not saved — <short cause>` that stays until a save succeeds. The
 * words come from `saveStatusText`, which is pure and unit-tested.
 */
import type { ReactNode } from 'react';
import type { SaveState } from '../../app/context';

export function saveStatusText(state: SaveState): string {
  switch (state.kind) {
    case 'saved':
      return '✓ Saved';
    case 'saving':
      return 'Saving…';
    case 'not-saved':
      return `Not saved — ${state.cause}`;
  }
}

export function SaveStatus(props: { state: SaveState }): ReactNode {
  const { state } = props;
  return (
    <span className={`ptk-save ptk-save--${state.kind}`} role="status" data-testid="save-status" data-state={state.kind}>
      {saveStatusText(state)}
    </span>
  );
}
