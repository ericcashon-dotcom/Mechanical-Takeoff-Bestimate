/**
 * The test hook: `window.__ptk`. It exists ONLY under the test switch
 * (docs/ARCHITECTURE.md section 14):
 *
 *  - Electron: the program was started with `--ptk-test` on its command line. Main hands
 *    that fact to the preload script; nothing in the page can turn it on, and an installed
 *    program started normally never has the hook;
 *  - browser backend (automated tests and previews only): the page URL carries `?ptk-test`.
 *
 * All interaction in tests still goes through real mouse and keyboard events. The hook only
 * exposes facts and an "idle" signal, plus the test screen for the shared controls. It is
 * an object that grows: the bare slice adds the view transform and the unrounded length of
 * each run on the open sheet (read-only).
 */
export interface PtkTestHook {
  /** Which backend the page runs on. */
  readonly platformKind: 'electron' | 'browser';
  readonly appVersion: string;
  /** The screen that is showing. */
  screen(): string;
  /** True when start-up has finished and no platform call is in flight. */
  isIdle(): boolean;
  /** Resolves the next time the page is idle (after one frame when it is idle now). */
  whenIdle(): Promise<void>;
  /** Shows the test screen that mounts every shared control (src/ui/dev). */
  showControls(): void;
  /**
   * Registers a keyboard shortcut through the program's own shortcut gate
   * (src/ui/common/shortcuts.ts), for the test of the gate. `key` is `KeyboardEvent.key`,
   * compared without regard to case.
   */
  probeShortcut(key: string): void;
  /** How often a probed shortcut has fired. */
  probeCount(key: string): number;
}

declare global {
  interface Window {
    /** Present only under the test switch. */
    __ptk?: PtkTestHook;
  }
}
