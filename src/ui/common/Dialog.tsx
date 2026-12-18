/**
 * The modal dialog every dialog of the program is built from.
 *
 * It is the browser's own <dialog> opened with showModal(): the rest of the window cannot
 * be reached while it is open and the keyboard focus stays inside (the browser guarantees
 * both). On top of that:
 *  - Esc cancels (`onCancel`);
 *  - Enter triggers the default button: the content is a form, and the default button is
 *    its submit button (`onSubmit`);
 *  - it opens with the keyboard on the control marked `autoFocus`, else on its first control;
 *  - when it closes, the focus returns to the control that had it before;
 *  - a click on the dimmed window around it does nothing: a dialog is left by its buttons.
 *
 * The dialog is open for as long as it is mounted; the parent mounts and unmounts it.
 */
import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

export interface DialogProps {
  readonly title: string;
  /** Enter, or the default button. */
  readonly onSubmit: () => void;
  /** Esc, or the Cancel button. */
  readonly onCancel: () => void;
  /** The buttons, in reading order; the default one has `type="submit"`. */
  readonly buttons: ReactNode;
  readonly wide?: boolean;
  /** `alertdialog` for a question or an error that interrupts. */
  readonly role?: 'dialog' | 'alertdialog';
  readonly testId?: string;
  readonly children: ReactNode;
}

export function Dialog(props: DialogProps): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { onCancel } = props;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    // showModal() gives the keyboard to the first control; the one marked as the dialog's
    // starting point (autoFocus on a Button or TextField) gets it instead.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      dialog.close();
      // The control that opened the dialog gets the keyboard back, if it is still there.
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={props.wide ? 'ptk-dialog ptk-dialog--wide' : 'ptk-dialog'}
      role={props.role}
      aria-labelledby={titleId}
      data-testid={props.testId}
      onCancel={(event) => {
        // The browser would close the element itself; the parent decides instead, by unmounting.
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => {
        // Enter on anything that does not use it itself triggers the default button.
        if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        const target = event.target as HTMLElement;
        const tag = target.tagName.toLowerCase();
        if (tag === 'button' || tag === 'textarea' || tag === 'a' || tag === 'input' || tag === 'select') return;
        event.preventDefault();
        ref.current?.querySelector('form')?.requestSubmit();
      }}
    >
      <form
        className="ptk-dialog__form"
        method="dialog"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit();
        }}
      >
        <h2 className="ptk-dialog__title" id={titleId}>
          {props.title}
        </h2>
        <div className="ptk-dialog__body">{props.children}</div>
        <div className="ptk-dialog__buttons">{props.buttons}</div>
      </form>
    </dialog>
  );
}
