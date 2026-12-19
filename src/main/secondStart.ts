/**
 * What a second start of the program does (docs/ARCHITECTURE.md section 2: one running
 * copy; a second launch focuses the window, or creates one when none exists).
 *
 * The second copy only hands its start to the running one and quits. The running one must
 * then end up with an open window, whatever it was doing:
 *
 *   open        the window is there: bring it to the front;
 *   closing     the window is being closed (its page is flushing the save, or asking the
 *               user about changes that are not saved), or the program is quitting with
 *               its window still there: bring the window to the front, so that a question
 *               can be seen, and remember the start. If the user stays, the window is
 *               open and that is the end of it. If the window does close, a new one is
 *               created instead of quitting; if the program quits after all, it starts
 *               again once it has quit (Electron's app.relaunch(), called at will-quit);
 *   none        no window (it is still being created at start-up): create one, once
 *               start-up has got far enough to;
 *   none, quitting  the window is gone and the program is on its way out: it starts again
 *               once it has quit (app.relaunch() at once).
 *
 * A session that is ending (log-off, shut-down) is not a reason to start again: a start
 * that arrives then is dropped, and the log says so.
 */

export type WindowPhase = 'open' | 'closing' | 'none';

export interface ProgramState {
  readonly window: WindowPhase;
  /** before-quit has been seen, and the quit was not called off since. */
  readonly quitting: boolean;
  /** The Windows session is ending: nothing is started again. */
  readonly sessionEnding: boolean;
  /** Start-up has registered what a window needs, so one can be created now. */
  readonly ready: boolean;
}

export type SecondStartAction =
  /** Bring the window to the front. */
  | 'focus'
  /** Bring the window to the front, and open a new one if it closes (start again if the program quits). */
  | 'focus-and-remember'
  /** Create a window now. */
  | 'create'
  /** Start the program again after it has quit. */
  | 'relaunch'
  /** Nothing to do: start-up creates the window anyway, or the session is ending. */
  | 'nothing';

export function secondStartAction(state: ProgramState): SecondStartAction {
  if (state.sessionEnding) return 'nothing';
  if (state.window === 'none') {
    if (state.quitting) return 'relaunch';
    return state.ready ? 'create' : 'nothing';
  }
  if (state.window === 'closing' || state.quitting) return 'focus-and-remember';
  return 'focus';
}

/**
 * The program is about to quit (will-quit). True when a second launch is still waiting for
 * its window: the program then starts again once it has quit.
 */
export function relaunchAtQuit(state: { readonly reopenAfterClose: boolean; readonly sessionEnding: boolean }): boolean {
  return state.reopenAfterClose && !state.sessionEnding;
}

/** The words for the log, one per action. */
export function secondStartLogLine(action: SecondStartAction, state: ProgramState): string {
  switch (action) {
    case 'focus':
      return 'second launch: bringing the window to the front';
    case 'focus-and-remember':
      return state.quitting
        ? 'second launch while the program is quitting: it starts again if it does quit'
        : 'second launch while the window is closing: a new window is opened if it does close';
    case 'create':
      return 'second launch with no window open: creating one';
    case 'relaunch':
      return 'second launch while the program is quitting: it starts again once it has quit';
    case 'nothing':
      return state.sessionEnding ? 'second launch while the session is ending: not started again' : 'second launch during start-up: the window is on its way';
  }
}
