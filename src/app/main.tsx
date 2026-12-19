/**
 * Start-up of the page. In order:
 *  1. choose the platform backend, once (src/app/platform.ts);
 *  2. make the session store, the raster service (src/raster: "Add files…" imports through
 *     it) and the canvas (src/app/canvas.ts: engine and tools in each open project);
 *  3. under the test switch only, install the test hook `window.__ptk`;
 *  4. draw the interface, then list the projects; then the raster service's start-up
 *     self-test (8.11 Q1), so that a damaged install is found before the first import.
 *
 * Until step 4 the window shows the "Starting…" line of index.html, and if start-up itself
 * fails the reason is written in its place: the window is never blank.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../ui/App';
import { registerShortcut } from '../ui/common/shortcuts';
import '../ui/styles/tokens.css';
import '../ui/styles/base.css';
import '../ui/styles/common.css';
import '../ui/styles/home.css';
import '../ui/styles/workspace.css';
import { createRasterService } from '../raster/api';
import { createCanvasConnection } from './canvas';
import { ServicesProvider } from './context';
import { choosePlatform } from './platform';
import { createSession, describeUnknown } from './session';
import { installTestHook } from './testHook';

async function start(container: HTMLElement): Promise<void> {
  const { platform, testMode, logLocation, browserStore } = await choosePlatform();
  const session = createSession({ platform });
  // The pictures: import ("Add files…") and the tiles the canvas draws, off the UI thread.
  const raster = createRasterService(platform);
  session.setImporter(raster);
  // The canvas of every project that is opened: engine and tools, on the workspace's port.
  const canvas = createCanvasConnection({ raster, testMode });
  session.setCanvasConnector(canvas.connect);

  // Nothing fails silently: an error nobody caught is logged and shown.
  window.addEventListener('error', (event) => {
    session.reportError(event.error ?? event.message, 'an uncaught error');
  });
  window.addEventListener('unhandledrejection', (event) => {
    session.reportError(event.reason, 'an unhandled promise rejection');
  });

  // Before the window closes, what is not saved yet is saved (section 6). If it cannot be,
  // the user is asked: Try again, Close anyway or Stay; 'stay' keeps the window open.
  platform.shell.onCloseRequested((request) => session.prepareToClose(request.reason, () => request.askingUser()));

  if (testMode) {
    installTestHook({ platform, session, browserStore, canvas, registerShortcut: (key, handler) => registerShortcut({ key }, handler) });
  }

  const root = createRoot(container, {
    // Errors caught by the error boundary are reported there (it logs them); React's own
    // copy on the console would only say the same thing again.
    onCaughtError: () => undefined,
    onUncaughtError: (error) => {
      session.reportError(error, 'drawing the interface');
    },
  });
  root.render(
    <StrictMode>
      <ServicesProvider services={{ platform, session, logLocation, testMode }}>
        <App />
      </ServicesProvider>
    </StrictMode>,
  );
  await session.start();
  // Logged either way; an import after a failed self-test says the program is damaged (8.11 Q1).
  void raster.selfTest();
}

const container = document.getElementById('root');
if (container !== null) {
  start(container).catch((err: unknown) => {
    // Start-up failed before the interface could show anything: say so in plain text.
    const { message } = describeUnknown(err);
    const line = document.createElement('p');
    line.className = 'ptk-boot';
    line.setAttribute('role', 'alert');
    line.setAttribute('data-testid', 'boot-failed');
    line.textContent = `Pipe Takeoff could not start: ${message}`;
    container.replaceChildren(line);
    console.error(err);
  });
}
