/**
 * "Something went wrong": the one way an unexpected error is shown (docs/ui-notes.md,
 * Dialogs and notices). The message, the details to copy, and where the log file is. The
 * program keeps running when it can.
 *
 * `ErrorDetails` is the content, shared with the error boundary's fallback screen.
 */
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from './Button';
import { copyText } from './copyText';
import { Dialog } from './Dialog';
import { CopyIcon } from './icons';

export interface ErrorContent {
  readonly message: string;
  readonly details: string;
  /** Where the log file is, or null when there is none. */
  readonly logLocation: string | null;
}

export function ErrorMessage(props: ErrorContent): ReactNode {
  return (
    <>
      <p data-testid="error-message">{props.message}</p>
      <textarea className="ptk-error__details" readOnly value={props.details} aria-label="Details" data-testid="error-details" />
      {props.logLocation !== null ? (
        <p className="ptk-error__log" data-testid="error-log-location">
          The log file is at {props.logLocation}
        </p>
      ) : null}
    </>
  );
}

export function CopyDetailsButton(props: { details: string }): ReactNode {
  const [result, setResult] = useState<'none' | 'copied' | 'failed'>('none');
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={ref}
        testId="error-copy-details"
        onClick={() => {
          setResult(copyText(props.details) ? 'copied' : 'failed');
        }}
      >
        <CopyIcon />
        Copy details
      </Button>
      <span className="ptk-error__copied" role="status" data-testid="error-copy-result">
        {result === 'copied' ? 'Copied' : result === 'failed' ? 'Could not copy. Select the details and press Ctrl+C.' : ''}
      </span>
    </>
  );
}

export interface ErrorDialogProps extends ErrorContent {
  readonly onClose: () => void;
}

export function ErrorDialog(props: ErrorDialogProps): ReactNode {
  return (
    <Dialog
      title="Something went wrong"
      role="alertdialog"
      wide
      testId="error-dialog"
      onSubmit={props.onClose}
      onCancel={props.onClose}
      buttons={
        <>
          <span className="ptk-dialog__buttons-start">
            <CopyDetailsButton details={props.details} />
          </span>
          <Button type="submit" variant="primary" autoFocus testId="error-close">
            Close
          </Button>
        </>
      }
    >
      <ErrorMessage message={props.message} details={props.details} logLocation={props.logLocation} />
    </Dialog>
  );
}
