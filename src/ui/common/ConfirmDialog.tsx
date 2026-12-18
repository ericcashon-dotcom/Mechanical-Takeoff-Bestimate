/**
 * A question with two answers. The confirming button is the default (Enter) and has the
 * focus when the dialog opens; Esc and Cancel leave everything as it was.
 */
import type { ReactNode } from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';

export interface ConfirmDialogProps {
  readonly title: string;
  /** What will happen, in plain words, including what goes with it. */
  readonly children: ReactNode;
  /** The word on the confirming button: a verb, e.g. "Delete". */
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  /** True when confirming destroys something: the button is red. */
  readonly danger?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function ConfirmDialog(props: ConfirmDialogProps): ReactNode {
  return (
    <Dialog
      title={props.title}
      role="alertdialog"
      testId="confirm-dialog"
      onSubmit={props.onConfirm}
      onCancel={props.onCancel}
      buttons={
        <>
          <Button onClick={props.onCancel} testId="confirm-cancel">
            {props.cancelLabel ?? 'Cancel'}
          </Button>
          <Button type="submit" variant={props.danger ? 'danger' : 'primary'} autoFocus testId="confirm-ok">
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      {props.children}
    </Dialog>
  );
}
