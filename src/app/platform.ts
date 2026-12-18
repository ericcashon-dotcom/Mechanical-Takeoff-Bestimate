/**
 * Chooses the platform backend, once, at start-up. This is the only module that imports a
 * backend; everything else gets the `Platform` through src/app/context.tsx.
 *
 *  - Inside the Electron program (the preload script has put the native API on `window`):
 *    the Electron backend. The test switch is the program's `--ptk-test` command-line
 *    switch, as main reports it.
 *  - Anywhere else: the browser backend, which exists for automated tests and previews. Its
 *    test switch is `?ptk-test` in the page URL.
 */
import { createBrowserPlatform } from '../platform/browser';
import { createElectronPlatform, hasElectronNative } from '../platform/electron';
import type { Platform } from '../platform/types';
import { TEST_SWITCH } from '../shared/identity';

declare const __APP_VERSION__: string;

export interface ChosenPlatform {
  readonly platform: Platform;
  readonly testMode: boolean;
  /** Where the log file is; null when the backend keeps none. */
  readonly logLocation: string | null;
}

export async function choosePlatform(): Promise<ChosenPlatform> {
  if (hasElectronNative()) {
    const { platform, info } = await createElectronPlatform();
    return { platform, testMode: info.testMode, logLocation: info.logLocation };
  }
  const testMode = new URLSearchParams(window.location.search).has(TEST_SWITCH);
  const { platform } = createBrowserPlatform({ appVersion: __APP_VERSION__ });
  return { platform, testMode, logLocation: null };
}
