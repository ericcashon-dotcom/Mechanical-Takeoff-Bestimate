/**
 * Where the program keeps its files (docs/ARCHITECTURE.md section 7).
 *
 *   library root   <Documents>\Pipe Takeoff\Projects            PTK_LIBRARY_DIR overrides
 *   cache root     <LocalAppData>\Pipe Takeoff\TileCache        PTK_CACHE_DIR overrides
 *   Chromium data  <LocalAppData>\Pipe Takeoff\Chromium         (app.setPath('sessionData') before ready)
 *   settings, logs <AppData>\Pipe Takeoff\                      Electron's userData
 *
 * The two overrides exist for hermetic tests. They count only when the program runs
 * unpackaged or was started with the test switch; otherwise they are ignored and the
 * caller logs that. There is no override for userData: tests pass Chromium's own
 * `--user-data-dir`, which is the only thing that moves userData and, with it, the
 * single-instance lock. When that switch is given, Chromium's data stays below the folder
 * it names, so two test runs never share a Chromium profile.
 *
 * Pure: everything it needs is passed in, so the Windows rules are unit-tested on Linux.
 */
import nodePath from 'node:path';
import { APP_NAME, CACHE_DIR_ENV, LIBRARY_DIR_ENV } from '../shared/identity';

export interface StorageRoots {
  /** The project library. */
  readonly libraryDir: string;
  /** The tile cache. Disposable. */
  readonly cacheDir: string;
  /** Chromium's own caches and storage. */
  readonly sessionDataDir: string;
  /** Settings and logs: Electron's userData. */
  readonly userDataDir: string;
  readonly logsDir: string;
  /** Overrides that were set but not honoured, for one log line each. */
  readonly ignoredOverrides: readonly string[];
}

export interface StorageInputs {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The user's Documents folder. */
  readonly documents: string;
  /** Electron's userData folder (already moved by --user-data-dir when that was given). */
  readonly userData: string;
  /** %LOCALAPPDATA% on Windows; null elsewhere or when it is not set. */
  readonly localAppData: string | null;
  /** True when Chromium's `--user-data-dir` switch was given. */
  readonly userDataDirSwitch: boolean;
  readonly packaged: boolean;
  readonly testMode: boolean;
}

type PathImpl = Pick<typeof nodePath, 'join' | 'resolve'>;

function overrideOf(env: StorageInputs['env'], name: string): string | null {
  const value = env[name];
  return value === undefined || value.trim() === '' ? null : value;
}

export function resolveStorageRoots(inputs: StorageInputs, p: PathImpl = nodePath): StorageRoots {
  const overridesAllowed = !inputs.packaged || inputs.testMode;
  const ignoredOverrides: string[] = [];
  const override = (name: string): string | null => {
    const value = overrideOf(inputs.env, name);
    if (value === null) return null;
    if (!overridesAllowed) {
      ignoredOverrides.push(name);
      return null;
    }
    return p.resolve(value);
  };

  // Off Windows (development and tests only) there is no LocalAppData. With --user-data-dir
  // the caller asked for everything of this run to live below that folder.
  const localBase = inputs.localAppData !== null && !inputs.userDataDirSwitch ? p.join(inputs.localAppData, APP_NAME) : p.join(inputs.userData, 'Local');

  return {
    libraryDir: override(LIBRARY_DIR_ENV) ?? p.join(inputs.documents, APP_NAME, 'Projects'),
    cacheDir: override(CACHE_DIR_ENV) ?? p.join(localBase, 'TileCache'),
    sessionDataDir: p.join(localBase, 'Chromium'),
    userDataDir: inputs.userData,
    logsDir: p.join(inputs.userData, 'logs'),
    ignoredOverrides,
  };
}
