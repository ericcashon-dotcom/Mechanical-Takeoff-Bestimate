/**
 * Catches an error thrown while a screen is being drawn, so the window is never left blank.
 * It shows the same content as the error dialog, in place of the screen, with a way back.
 * The error is reported once through `onError` (which logs it).
 */
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Button } from './Button';
import { CopyDetailsButton, ErrorMessage } from './ErrorDialog';

export interface ErrorBoundaryProps {
  readonly logLocation: string | null;
  /** Called once per caught error; returns the details to show and copy. */
  readonly onError: (error: unknown, componentStack: string) => string;
  /** "Back to Projects": the parent shows a screen that works, and the boundary starts afresh. */
  readonly onRecover: () => void;
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly failed: { readonly message: string; readonly details: string } | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    const message = error instanceof Error && error.message !== '' ? error.message : String(error);
    return { failed: { message, details: message } };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const details = this.props.onError(error, info.componentStack ?? '');
    this.setState((state) => (state.failed !== null ? { failed: { message: state.failed.message, details } } : state));
  }

  override render(): ReactNode {
    const { failed } = this.state;
    if (failed === null) return this.props.children;
    return (
      <div className="ptk-crash" role="alert" data-testid="error-screen">
        <h1 className="ptk-dialog__title">Something went wrong</h1>
        <ErrorMessage message={failed.message} details={failed.details} logLocation={this.props.logLocation} />
        <div className="ptk-crash__buttons">
          <Button
            variant="primary"
            testId="error-screen-back"
            onClick={() => {
              this.props.onRecover();
              this.setState({ failed: null });
            }}
          >
            Back to Projects
          </Button>
          <CopyDetailsButton details={failed.details} />
        </div>
      </div>
    );
  }
}
