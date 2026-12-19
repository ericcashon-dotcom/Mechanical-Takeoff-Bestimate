import { describe, expect, it } from 'vitest';
import { relaunchAtQuit, secondStartAction, secondStartLogLine } from '../../../src/main/secondStart';
import type { ProgramState, WindowPhase } from '../../../src/main/secondStart';

function state(window: WindowPhase, extra: Partial<ProgramState> = {}): ProgramState {
  return { window, quitting: false, sessionEnding: false, ready: true, ...extra };
}

describe('secondStartAction: a second launch always ends in an open window', () => {
  it('brings an open window to the front', () => {
    expect(secondStartAction(state('open'))).toBe('focus');
  });

  it('while the window is closing, brings it to the front and remembers the start', () => {
    expect(secondStartAction(state('closing'))).toBe('focus-and-remember');
  });

  it('while the program is quitting with its window still there, does the same (the user may still stay)', () => {
    expect(secondStartAction(state('open', { quitting: true }))).toBe('focus-and-remember');
    expect(secondStartAction(state('closing', { quitting: true }))).toBe('focus-and-remember');
  });

  it('with no window, creates one once start-up is far enough, and leaves it to start-up before', () => {
    expect(secondStartAction(state('none'))).toBe('create');
    expect(secondStartAction(state('none', { ready: false }))).toBe('nothing');
  });

  it('with no window while quitting, starts again after the quit', () => {
    expect(secondStartAction(state('none', { quitting: true }))).toBe('relaunch');
  });

  it('never starts again while the Windows session is ending, whatever else is true', () => {
    for (const window of ['open', 'closing', 'none'] as const) {
      for (const quitting of [false, true]) {
        const s = state(window, { quitting, sessionEnding: true });
        expect(secondStartAction(s)).toBe('nothing');
        expect(secondStartLogLine('nothing', s)).toBe('second launch while the session is ending: not started again');
      }
    }
  });

  it('has a log line for every action', () => {
    expect(secondStartLogLine('focus', state('open'))).toBe('second launch: bringing the window to the front');
    expect(secondStartLogLine('focus-and-remember', state('closing'))).toBe('second launch while the window is closing: a new window is opened if it does close');
    expect(secondStartLogLine('focus-and-remember', state('open', { quitting: true }))).toBe('second launch while the program is quitting: it starts again if it does quit');
    // The words an older test of the shell reads.
    expect(secondStartLogLine('create', state('none'))).toBe('second launch with no window open: creating one');
    expect(secondStartLogLine('relaunch', state('none', { quitting: true }))).toBe('second launch while the program is quitting: it starts again once it has quit');
    expect(secondStartLogLine('nothing', state('none', { ready: false }))).toBe('second launch during start-up: the window is on its way');
  });
});

describe('relaunchAtQuit', () => {
  it('starts again only for a launch still waiting for its window, and never when the session ends', () => {
    expect(relaunchAtQuit({ reopenAfterClose: true, sessionEnding: false })).toBe(true);
    expect(relaunchAtQuit({ reopenAfterClose: false, sessionEnding: false })).toBe(false);
    expect(relaunchAtQuit({ reopenAfterClose: true, sessionEnding: true })).toBe(false);
  });
});
