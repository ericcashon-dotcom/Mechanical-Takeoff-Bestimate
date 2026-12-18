/**
 * Names that the main process, the preload script, the page and the tests must agree on.
 * Nothing here can be changed at run time. This file must stay free of DOM and Node APIs:
 * it is compiled into all three worlds.
 */

/** The product name: window title, storage folders (docs/ARCHITECTURE.md section 7). */
export const APP_NAME = 'Pipe Takeoff';

/** The scheme and host the bundled page is served from. Never file://. */
export const APP_SCHEME = 'app';
export const APP_HOST = 'renderer';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

/**
 * The one privileged scheme through which local files reach the page: read-only (GET and
 * HEAD), byte ranges, every path behind the path guard.
 *
 *   ptk://project/<project handle>/sources/<sourceId>.<ext>
 *   ptk://project/<project handle>/thumbs/<sheetId>.png
 */
export const LOCAL_SCHEME = 'ptk';
export const LOCAL_PROJECT_HOST = 'project';

/** The name of the object the preload script puts on `window`. Only src/platform/electron.ts reads it. */
export const NATIVE_API_KEY = 'ptkNative';

/**
 * The test switch. The Electron app is in test mode only when it was started with
 * `--ptk-test` on its command line; the browser backend (tests and previews only) when the
 * page URL carries `?ptk-test`. Test mode is what makes `window.__ptk` exist and what lets
 * the storage overrides below count in a packaged build.
 */
export const TEST_SWITCH = 'ptk-test';

/** Storage overrides for hermetic tests (section 7, Test overrides). There is no override for userData. */
export const LIBRARY_DIR_ENV = 'PTK_LIBRARY_DIR';
export const CACHE_DIR_ENV = 'PTK_CACHE_DIR';
/** Under the test switch only: wait this long before the first window (packaged builds driven by Playwright). */
export const TEST_DELAY_WINDOW_ENV = 'PTK_TEST_DELAY_WINDOW_MS';

/** Files and folders the program makes in a project folder (section 7). */
export const PROJECT_FILE_NAME = 'project.json';
export const SOURCES_DIR_NAME = 'sources';
export const THUMBS_DIR_NAME = 'thumbs';

/** A direct sub-folder of the library root that is never listed as a project (kept for Phase 2). */
export const RESERVED_ARCHIVE_NAME = 'Archive';
