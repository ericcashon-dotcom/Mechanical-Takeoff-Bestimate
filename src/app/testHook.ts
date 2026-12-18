/**
 * Installs the test hook `window.__ptk` (src/shared/testHook.ts). Called only when the test
 * switch is on; a program started normally never has the hook.
 */
import type { Platform } from '../platform/types';
import type { PtkTestHook } from '../shared/testHook';
import type { SessionStore } from './session';

export interface TestHookDeps {
  readonly platform: Platform;
  readonly session: SessionStore;
  /** Registers a shortcut through the program's own gate; returns the function that removes it. */
  readonly registerShortcut: (key: string, handler: () => void) => () => void;
}

export function installTestHook(deps: TestHookDeps): PtkTestHook {
  const { platform, session } = deps;
  const probes = new Map<string, number>();

  const isIdle = (): boolean => {
    const state = session.getState();
    return state.screen.kind !== 'starting' && state.busy === 0;
  };

  const hook: PtkTestHook = {
    platformKind: platform.kind,
    appVersion: platform.appVersion,
    screen: () => session.getState().screen.kind,
    isIdle,
    whenIdle: () =>
      new Promise<void>((resolve) => {
        // After a frame, so that what the idle state shows has been painted.
        const settle = (): void => {
          requestAnimationFrame(() => {
            if (isIdle()) resolve();
            else wait();
          });
        };
        const wait = (): void => {
          const unsubscribe = session.subscribe(() => {
            if (!isIdle()) return;
            unsubscribe();
            settle();
          });
        };
        if (isIdle()) settle();
        else wait();
      }),
    showControls: () => {
      session.showControls();
    },
    probeShortcut(key) {
      if (probes.has(key)) return;
      probes.set(key, 0);
      deps.registerShortcut(key, () => {
        probes.set(key, (probes.get(key) ?? 0) + 1);
      });
    },
    probeCount: (key) => probes.get(key) ?? 0,
  };
  window.__ptk = hook;
  return hook;
}
