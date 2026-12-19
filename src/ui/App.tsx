/**
 * The root of the user interface: which screen shows, plus the things that sit above every
 * screen (notices and the "Something went wrong" dialog). The window is never blank: before
 * start-up has finished it says so, and a screen that cannot be drawn is replaced by the
 * error screen.
 */
import type { ReactNode } from 'react';
import { useServices, useSessionState } from '../app/context';
import { ErrorBoundary } from './common/ErrorBoundary';
import { ErrorDialog } from './common/ErrorDialog';
import { NoticeHost } from './common/NoticeHost';
import { UnsavedChangesDialog } from './common/UnsavedChangesDialog';
import { ControlsScreen } from './dev/ControlsScreen';
import { Home } from './home/Home';
import { Workspace } from './workspace/Workspace';

function CurrentScreen(): ReactNode {
  const { screen } = useSessionState();
  switch (screen.kind) {
    case 'starting':
      return (
        <p className="ptk-boot" data-testid="boot">
          Starting Pipe Takeoff…
        </p>
      );
    case 'home':
      return <Home />;
    case 'workspace':
      // Keyed by project: opening another project starts the workspace afresh.
      return <Workspace key={screen.handle} workspace={screen.workspace} />;
    case 'controls':
      return <ControlsScreen />;
  }
}

export function App(): ReactNode {
  const { session, logLocation } = useServices();
  const { notices, error, screen, question } = useSessionState();
  return (
    <div className="ptk-app" data-testid="app" data-screen={screen.kind}>
      <ErrorBoundary
        logLocation={logLocation}
        onError={(caught, componentStack) => {
          session.reportError(caught, `drawing the screen${componentStack !== '' ? `\n${componentStack.trim()}` : ''}`);
          const details = session.getState().error?.details ?? String(caught);
          // The error screen shows it; a dialog on top would say the same thing twice.
          session.dismissError();
          return details;
        }}
        onRecover={() => void session.backToProjects()}
      >
        <CurrentScreen />
      </ErrorBoundary>
      <NoticeHost notices={notices} onDismiss={session.dismissNotice} />
      {question !== null ? <UnsavedChangesDialog question={question} onAnswer={session.answerQuestion} /> : null}
      {error !== null ? <ErrorDialog message={error.message} details={error.details} logLocation={logLocation} onClose={session.dismissError} /> : null}
    </div>
  );
}
