# Developer notes

How to build, run and test Pipe Takeoff, where the code lives, and the
conventions that the code already follows. Written at Stage 1a of
`docs/PLAN.md` (the shell). The rules themselves are in
`docs/ARCHITECTURE.md`; this file says how to work inside them.

## Install

```
npm ci                 # exactly what package-lock.json says
npx install-electron   # Electron 45 has no install script; this fetches its binary
```

Node 22.12 or newer. Every package is a devDependency with an exact version
(`docs/ARCHITECTURE.md` section 15): the program is bundled, nothing is
installed beside it.

On the shared build machine, serialise installs:
`flock /home/user/pipe-takeoff/tmp/npm.lock npm ci`. Never run
`playwright install` (Chromium is preinstalled there), and never disable TLS
verification.

## Commands

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Type-checks five projects one after the other: `tsconfig.core.json` (the core alone, with neither DOM nor Node typings: the purity gate), `tsconfig.node.json` (main, preload, shared, scripts, tool configuration), `tsconfig.web.json` (the page), `tsconfig.test.json` (unit tests), `tsconfig.e2e.json` (end-to-end tests). |
| `npm run lint` | ESLint, including the dependency rule of section 3 (`scripts/eslint-boundaries.mjs`). |
| `npm test` | Unit tests (Vitest): `src/core/**/*.test.ts` and `tests/unit/**/*.spec.ts`. |
| `npm run build` | `dist/main/main.cjs` and `dist/preload/preload.cjs` (esbuild), `dist/renderer/` (Vite). |
| `npm start` | Builds, then starts the program. Arguments after `--` go to the program: `npm start -- --ptk-test`. |
| `npm run e2e:browser` | Builds, then runs the end-to-end specs on the browser backend. |
| `npm run e2e:electron` | Builds, then runs the same specs against the Electron program. |
| `npm run e2e` | Builds, then both. |
| `npm run verify` | typecheck, lint, unit tests, build, both end-to-end projects. Run this before handing work over. |
| `npm run fixtures` | Generates the synthetic test drawings and their truth files into `fixtures/generated/` (git-ignored; about a minute). Needs the Python environment of `tools/fixtures/README.md`; `PTK_FIXTURES_PYTHON` names a Python that has it. |
| `npm run gate` | The Stage 1a gate (below): builds the gate's own copy of the program into `tmp/gate/dist`, then runs the Playwright project `gate` inside the pinned Electron. About 8 minutes on a quiet build machine (13 tests; measured 8.1 minutes on 2026-12-18). Not part of `verify`. |
| `npm run icon` | Regenerates the placeholder icon `build/icon.ico` and `build/icon.png`. |
| `npm run dist:win` | Builds and packages `release/Pipe-Takeoff-Setup-<version>-x64.exe` (per-user NSIS installer) and `release/Pipe-Takeoff-<version>-win-x64.zip`. On Linux the installer step needs Wine. The script fails unless both files exist, are of a believable size, and `app.asar` holds the built program and `package.json` and nothing else. `node scripts/dist-win.mjs --dir` makes only `release/win-unpacked/` (seconds instead of minutes) for a look at what is packaged. |

Playwright arguments pass through: `node scripts/run-e2e.mjs --project=electron -g "second launch"`
(build first). One unit file: `npx vitest run tests/unit/main/library.spec.ts`.

On Linux without a display the end-to-end runner wraps itself in
`xvfb-run -a`. To start the program by hand there:
`xvfb-run -a npm start -- --no-sandbox` (Chromium refuses to run as root with
its sandbox on). `scripts/run-electron.mjs` removes `NODE_OPTIONS` from the
environment, because Electron refuses most of its flags; anything else that
starts Electron itself must do the same.

## Where things are

```
src/core/       the pure core: document, commands, geometry, scale, project file.
                Imports nothing but immer. Everyone else imports it through index.ts.
src/shared/     what main, preload and the page must agree on: names (identity.ts),
                the IPC contract (ipc.ts), the run-time checks of every argument
                (validate.ts), the CSP (csp.ts), the test hook's type (testHook.ts).
                No DOM, no Node.
src/main/       the Electron main process. main.ts is the only file that imports
                'electron'; everything else is plain Node and unit-tested:
                ipcHandlers.ts (dispatch), library.ts (list, create, strict open, save),
                atomicSave.ts, saveQueue.ts, pathGuard.ts, handles.ts, storageRoots.ts,
                log.ts, session.ts (request allow-list, permissions), appProtocol.ts
                (app://), localFiles.ts (ptk://).
src/preload/    preload.ts: one named function per IPC call, nothing generic.
src/platform/   the seam between the page and the computer: types.ts (the Platform
                interface), electron.ts (the product), browser.ts (in memory; tests
                and previews only).
src/app/        start-up of the page: main.tsx, platform.ts (chooses the backend once),
                session.ts (what is showing; not the document), context.tsx (hands
                platform and session to the UI), testHook.ts.
src/ui/         React components. common/ holds the shared controls; home/, workspace/,
                rail/ hold the screens, one region per file; dev/ is the test screen
                of the shared controls; styles/ is all the CSS.
build/          electron-builder.yml (the list of packaged files is not in it:
                scripts/dist-win.mjs supplies it), installer.nsh, the icon.
scripts/        build, run, test and packaging scripts; paths.mjs says where output goes.
tests/unit/     Vitest specs, in folders named after the src folder they test.
tests/e2e/      Playwright specs; support/fixtures.ts is the harness.
tests/gate/     the Stage 1a gate: Playwright specs (*.spec.ts), their helpers (support/)
                and the gate's own pages and workers (page/), which are built into the
                gate's copy of the program only. Not product code.
tests/support/  test tools shared by suites: marks.ts, the mark finder.
```

Lint enforces who may import whom (`scripts/eslint-boundaries.mjs`, tested by
`tests/unit/tooling/boundaries.spec.ts`). The short form: `ui` imports only
the core's index, `platform/types` and `app/context`; only
`src/platform/electron.ts` knows `window.ptkNative`; only `src/main` and
`src/preload` import `electron` or `node:` modules.

## Tests

**Unit tests** run in Node. Tests of main-process code use real files in
folders under `tmp/` (never the system temporary folder) and build expected
paths with `node:path`, so that they hold on Windows as well as on Linux. A
test that needs a clock, random numbers or a failing disk passes them in: the
modules take `now`, `randomHex`, `fs` and the like as options.

**End-to-end tests** are one set of spec files run on two backends:

- `browser`: the built page from a small static server on a free port, in
  the preinstalled Chromium, on the in-memory backend.
- `electron`: the built program, started with `--ptk-test`, with all of its
  storage (projects folder, tile cache, Chromium's own data, log) in a fresh
  folder under `tmp/e2e/` per test.

Every test fails if the page threw an uncaught error or wrote an error to
the console. A test that expects one says so first:
`app.allowConsoleError(/pattern/)`, `app.allowPageError(/pattern/)`.

**The Stage 1a gate** is a third Playwright project, `gate`, with its own
section below. `npm run e2e` and `npm run verify` do not run it.

### Writing an end-to-end test

```ts
import { createProject, expect, test } from './support/fixtures';

test('the project name is shown in the top bar', async ({ app }) => {
  await createProject(app, 'North Wing');            // through the real dialog
  await expect(app.page.getByTestId('project-name')).toHaveText('North Wing');

  await app.relaunch();                              // Electron: same storage
  if (app.kind === 'electron') {
    await expect(app.page.getByTestId('project-card')).toHaveCount(1);
  }
});

test('the log file gets the line', async ({ app }) => {
  test.skip(app.kind !== 'electron', 'there is no log file on the browser backend');
  // app.storage.libraryDir, app.storage.logFile, app.readLog(), app.electronApp
});
```

The fixture `app` gives: `kind` (`'browser'` or `'electron'`), `page`,
`storage` (the paths; null on the browser backend), `electronApp`,
`relaunch(extras?)`, `close()`, `idle()`, `allowConsoleError`,
`allowPageError`, `consoleLines`, `readLog()`. After `relaunch()` read
`app.page` again: it is a new page. On the browser backend a relaunch starts
empty, because that backend keeps nothing.

Rules for specs:

- Drive the program with real mouse and keyboard events and find things by
  `data-testid` (`docs/ui-notes.md`, "Test ids"). The test hook
  `window.__ptk` (`src/shared/testHook.ts`) gives facts and the idle signal
  only.
- Wait with `await app.idle()` or an `expect(...)` that retries; never sleep.
- Never use a fixed port, and keep every file under `tmp/`.
- Screenshots for people go to `tmp/screens/` (`screenshotPath('name.png')`,
  with `animations: 'disabled'`).

**One program window at a time.** The `electron` and `gate` projects run one
test at a time (`workers: 1` on those projects in `playwright.config.ts`;
the browser project may run beside them, because its Chromium is headless
and puts no window on the display). The reason, shown on the Linux build
machine on 2026-12-18: every window of a run is on the one display, and the
real pointer rests in the middle of it. When another program window opens
or closes there, the window under test gets a real pointer event at that
spot: a `pointerleave` when the other window covers the pointer, a
`mousemove` at the pointer's place when it goes away. That ends a hover
begun by `locator.hover()` (a tooltip never shows) and would land in the
middle of a drag. With the two hover tests run alone on a display, 12 of 12
passed; with a second copy of the program opening and closing on the same
display, 3 of 12 failed on the tooltip. So:

- never raise the workers of those two projects, and never start a second
  copy of the program on a display where a test is using the pointer (a test
  that needs two copies, such as the second-launch tests, sends no pointer
  input while both are up);
- do not answer a lost hover or a stray pointer event with a retry: find
  what else put a window on the display.

Windows has one desktop for the whole run, so the same holds there. It has
not been tried there.

**Against a packaged program.**
`PTK_E2E_EXECUTABLE=<path to Pipe Takeoff.exe>` runs the Electron project
against a packaged program instead of the build in the checkout (a relative
path is taken from the root of the checkout; a path that is not there fails
the run with a sentence saying so). Three things differ:

- The tests give the program `PTK_TEST_DELAY_WINDOW_MS=400`. Without it,
  Playwright attaching to a packaged build while its window appears can hang
  (the toolchain spike measured 11 launches of 62; with the delay, 0 of
  100). The program honours the variable only under the test switch.
- The control of the network-silence test always uses the Electron of the
  checkout: a packaged program runs nothing but its own `app.asar`.
- The network-silence test starts the program **without** the test switch,
  exactly as a user does. A packaged program then ignores the folder
  overrides, by design, so it makes (if missing) and lists the real
  `Documents/Pipe Takeoff/Projects` of whoever runs the test. It writes
  nothing else there. Fine on a CI runner; know it before running the
  packaged suite on a machine that holds real projects.

Checked on the Linux build machine only, with a packaged Linux folder made
from the same configuration and fuses: 31 of 31. The Windows workflow runs it
against `release/win-unpacked`.

## Conventions

**CSS.** Plain CSS in `src/ui/styles/`, imported once in `src/app/main.tsx`.
Class names are `.ptk-<block>`, `.ptk-<block>__<part>`,
`.ptk-<block>--<variant>`. Every colour, size and time is a custom property
from `tokens.css`; component styles never write a raw colour. No inline
styles and no `style` attributes: the CSP forbids them (`style-src 'self'`).
A position that is only known at run time is set as a custom property with
`element.style.setProperty` (see `ContextMenu.tsx`). Icons are inline SVG in
`src/ui/common/icons.tsx`. No UI, state, icon or font library.

**Naming.** Components are `PascalCase.tsx`, one screen region per file;
everything else is `camelCase.ts`. A `data-testid` is `kebab-case`, is listed
in `docs/ui-notes.md`, and is never renamed.

**Words on screen** come from `docs/ui-notes.md`. Plain sentences, no error
codes alone, never a path the user did not choose.

**Errors.** Nothing fails silently (section 13). In the page, an unexpected
error goes to `session.reportError(error, 'what was being done')`, which logs
it and shows the "Something went wrong" dialog; an expected refusal (a
project that cannot be opened) is a notice with its reason. In main, a
handler throws `Refused` for a call that broke a rule and lets anything else
propagate: `answer()` in `ipcHandlers.ts` turns both into a reply and logs
them. A message that goes to the page never contains a path.

**Logging.** Main writes `<userData>/logs/main.log` through the `Logger` of
`src/main/log.ts` (one line per entry, rotated by size). The page logs with
`platform.shell.log(level, message)`. Name a project by its folder name, and
never log what the page sent in a refused call.

**IPC.** To add or build a call: its types and channel in
`src/shared/ipc.ts`; a check for every argument in `src/shared/validate.ts`;
its handler in `src/main/ipcHandlers.ts`, which checks the number of
arguments and each argument before anything else; its named function in
`src/preload/preload.ts`; the member in `src/platform/electron.ts` and, with
the same rules, in `src/platform/browser.ts`. Then add it to the tables in
`tests/unit/main/ipcHandlers.spec.ts`: one of them fails until every argument
of every call has refusal cases. The page never sends a path: projects are
handles (`ph_` and 32 hex digits) that main issued in this run. A member that
is not built yet throws `NotImplementedInThisStage` naming itself, on both
backends.

**Shortcuts.** Every keyboard shortcut is registered with
`registerShortcut` in `src/ui/common/shortcuts.ts`. That module alone decides
whether a shortcut may fire: never while typing in a text box, never while a
dialog or a menu is open. Components do not listen for shortcut keys
themselves. (Keys that belong to a control, such as Esc in a dialog or the
arrows in a menu, are that control's own business.)

**Dialogs** are the native `<dialog>` through `Dialog.tsx`. Mark the control
that should have the keyboard first with `autoFocus` on `Button` or
`TextField`.

## Environment variables

| Variable | Read by | Meaning |
| --- | --- | --- |
| `PTK_LIBRARY_DIR` | the program | The projects folder. Honoured only when the program is not packaged, or was started with `--ptk-test`; an installed program started normally ignores it and logs that it did. |
| `PTK_CACHE_DIR` | the program | The tile cache folder. Same condition. |
| `PTK_TEST_DELAY_WINDOW_MS` | the program | Delays the first window by this many milliseconds (at most 5000). Only under `--ptk-test`; used by the second-launch tests. |
| `PTK_OUT_DIR` | build scripts, tests | Where the built program goes. Default `dist`. |
| `PTK_RELEASE_DIR` | `dist:win` | Where the installer and zip go. Default `release`. |
| `PTK_TMP_DIR` | tests | Test results, scratch folders, screenshots. Default `tmp`. |
| `PTK_E2E_EXECUTABLE` | end-to-end tests | A packaged program to test instead of the build. |
| `PTK_KILL_TRIALS` | `atomicSave.spec.ts` | How many times the save is killed half-way, per runtime. Default 20. |
| `PTK_FIXTURES_DIR` | the gate, `test:canvas`, the slice and registration e2e specs | Where the generated test drawings are. Default `fixtures/generated`. The e2e specs that need one are skipped, with the reason in the report, when it is missing (the Windows CI does not generate them). |
| `PTK_WRITE_GOLDEN` | `tests/e2e/slice.spec.ts` | Electron: copy the project.json of the finished flow to this file (how `tests/golden/v1/project.json` was made). |
| `PTK_OWNER_SHOTS` | `tests/e2e/owner-shots.spec.ts` | Folder for the owner's screenshots at 200 %; the spec runs only when it is set (with `PTK_XVFB_SCREEN=2600x1700x24`). |
| `PTK_FIXTURES_PYTHON` | `npm run fixtures` | The Python that runs the fixture generator. Default `tools/fixtures/.venv`. |
| `PTK_XVFB_SCREEN` | `scripts/run-e2e.mjs` | Size of the virtual display on Linux, as `WxHxDEPTH`. Default `1600x1000x24`; the gate sets `3840x2160x24`. |

A relative folder is taken from the root of the checkout; the defaults are
git-ignored. Two checkouts never share a folder, and no test uses a fixed
port, so several builds can run on one machine.

Two command-line switches matter: `--ptk-test` (the test switch: the test
hook exists, the overrides above are honoured in a packaged program) and
Chromium's `--user-data-dir=<folder>`, which is how tests move the program's
own data and log.

## The Stage 1a gate

`docs/PLAN.md` ("Gate before 1b: the pinned Electron") asks that the checks of
the two spikes be repeated inside the pinned Electron before Stage 1b starts,
because both spikes ran on Chromium 158 and the program ships Chromium 156.
`npm run gate` is that run. Its outcome is written into
`docs/ARCHITECTURE.md` 8.1, 9.1 and section 15.

What it needs: the generated test drawings (`npm run fixtures`; the run stops
with "fixture missing" and that command when they are not there) and, on
Linux, `xvfb-run`.

How it is put together:

- `scripts/build-gate.mjs` builds the program exactly as `npm run build` does,
  but into `tmp/gate/dist`, and adds two folders to its page folder:
  `renderer/gate/` (the pages and workers of `tests/gate/page/`, built by
  `tests/gate/page/vite.config.ts`) and `renderer/pdfjs/` (the pdf.js files
  the program will ship, with their manifest `assets.json`, written by
  `scripts/pdfjs-assets.mjs`). Nothing of the gate reaches `dist/` or the
  installer.
- `scripts/run-gate.mjs` then runs the Playwright project `gate` with
  `PTK_OUT_DIR=tmp/gate/dist` and `PTK_TMP_DIR=tmp/gate`, one test at a time
  (one check times the UI thread, others send pointer input), on a
  3840 x 2160 virtual display (one check starts the program at a real scale
  factor of 2). `node scripts/run-gate.mjs --no-build tests/gate/orientation.spec.ts`
  runs one file against the last build; any Playwright argument passes through.
- Every spec starts the real program (`tests/e2e/support/fixtures.ts`), makes
  a project through the interface, copies the drawings it needs into that
  project's `sources` folder, and has the **main process** load a gate page
  from `app://renderer/gate/` into the program's own window
  (`tests/gate/support/gateFixtures.ts`). So the gate's code runs under the
  real policy, with the real preload script, and reads drawings over
  `ptk://` the way the product will.
- What was measured goes to `tmp/gate/results/<check>.json`, and the summary
  lines are printed at the end of the run. A check writes its numbers down
  before it asserts, so a failed check leaves them behind.

What a later engineer can take from it:

- `scripts/pdfjs-assets.mjs`: which pdf.js files are shipped and the
  manifest of 8.10. `scripts/build-gate.mjs` shows the call; the product
  build of Stage 1b makes the same call for `dist/renderer`.
- `tests/gate/page/worker/`: the pdf.js set-up of 8.10 as it was shown to
  work in Electron 45.8.1: `documentParameters` (the options), the two
  factories, `PtkRangeTransport` (ranged reads over `ptk://`),
  `capture.ts` (the warning capture, first import of each worker),
  `parseWorker.ts` (the nested parse worker, with the `ptkReady` handshake)
  and how utif2 is imported. It is gate code; `src/raster` is written anew in
  Stage 1b and may copy from it.
- `tests/support/marks.ts`: the mark finder of 8.12, with a unit test.
- `tests/gate/page/viewer/viewer.js` and `geom.js` are a **copy of the viewer
  spike's code**, kept as the spike wrote it so that [CV B4, B6, B7] are
  repeated on the code the spike measured; ESLint leaves the two files
  alone. They are not a start for `src/engine`.

Three things the gate found that the architecture's wording did not expect
are written into 8.1 and 8.10: pdf.js takes its four asset folders as text
(a `URL` object silently means "no folder"); `isEvalSupported` is no longer
an option of pdfjs-dist 6.5.438; and no fixture needs the colour-management
decoder (`qcms_bg.wasm`), so that path stays a "Chromium 158 only" result.

## Files, saving and the stores (bare slice, data track)

What Stage 1b added on the data side, and how to use it.

```
src/main/sources.ts     pick (main's Add files dialog, PDF only), add (type from the first
                        bytes, temp copy, SHA-256 while copying, flush, rename), discard
src/main/tileStore.ts   the tile cache: index, read, write, clear
src/main/thumbs.ts      thumbs\<sheetId>.png: read, write (never replaced)
src/main/closeGate.ts   main asks the page before the window closes
src/main/tempFiles.ts   the .<id>-<pid>-<random>.tmp names and their clean-up at open
src/shared/sourceType.ts  the type of a file from its first bytes; what the slice may add
src/shared/refusals.ts  the words both backends use for the same refusal
src/platform/rules.ts   the byte-range check and media types both backends share
src/app/autosave.ts     the save controller: one save in flight, one waiting
src/app/project.ts      one open project: document store, saved view, save controller
src/app/importer.ts     the seam "Add files…" calls (the shape of raster's importFiles)
```

- **The document.** An open project is `session.getState().screen.project`
  (`OpenProject`): `store` is the core's document store, and a command
  dispatched there is saved by itself (1 s after the last change, at most 5 s
  after the first). Components read it with `useProjectDoc(project)` and the
  save state with `useSaveState(project)` (`src/app/context.tsx`). The view
  (current sheet, zoom and position per sheet) is set with
  `project.setView(view)` and is written by the next save and when the
  project is left or the window closes.
- **Add files…** `session.addFiles()` opens main's dialog
  (`platform.sources.pick('files')`) and hands the tokens to the importer set
  with `session.setImporter(...)`: the raster service's `importFiles`
  (`docs/ARCHITECTURE.md` 8.14). Each file's result comes back through
  `onFile`; the session dispatches its `importSheets` command or shows its
  message in a notice. Without an importer, Add files… says that the part is
  not built.
- **Closing.** The page cannot be sent to (the preload has no listener), so
  `shell.onCloseRequested` is two calls: the page keeps `shellCloseRequested`
  open, main answers it when the window is asked to close, the page flushes
  its save and answers with `shellCloseAnswer`. Main closes anyway after
  15 s without an answer, and at once when no page is waiting. A page that
  calls `window.close()` itself is closed by Chromium without being asked;
  the program's page never does.
- **In tests.** `__ptk.document()` and `__ptk.saveState()` are facts;
  `__ptk.readSource(file)` reads a stored source through
  `Platform.sources.reader` in pieces; `__ptk.useCopyOnlyImporter()` makes
  Add files… do the copy alone (sources without sheets), for tests without
  the rasterizer; `__ptk.stores` calls `Platform.tiles` and `Platform.thumbs`
  as they are. `app.idle()` also waits until no save is scheduled, in flight
  or waiting. To choose files in a test: on Electron replace
  `dialog.showOpenDialog` in the main process
  (`app.electronApp.evaluate`), on the browser backend answer the
  `filechooser` event; `addFiles` in `tests/e2e/persistence.spec.ts` does
  both. To close the window the way its close button does, call
  `BrowserWindow.close()` in the main process, not `window.close()` in the
  page.
- **Unit tests of main's stores** share `tests/unit/main/rig.ts` (a library
  on a scratch folder under `tmp/`, a log that keeps its lines).
  `copyCrashChild.ts` there is the child process of the kill-during-the-copy
  test.

## The workspace screens and the canvas seam (bare slice)

The screens of the slice are built without the canvas. What connects them to
it is one module and one interface.

```
src/app/workspace.ts        the workspace session of one open project, and CanvasPort
src/app/standInImporter.ts  tests only: Add files… without a rasterizer
src/ui/workspace/           TopBar, ToolBar, ScaleChip, CanvasHost, StatusBar,
                            CalibrateDialog (+ calibrateWords.ts, its words), keys.ts
src/ui/rail/                SheetRail, SheetItem
```

- **The workspace session** (`screen.workspace` while a project is open;
  made and disposed of by `src/app/session.ts`) holds the document as it is
  now, the current sheet, the active tool and its step, the status bar's
  sentence, the save state, the import progress, the zoom the canvas last
  reported, the calibration whose distance is being asked for, and the
  thumbnails. Components read it with `useWorkspaceState(workspace)` and
  call its methods from event handlers; no component calls the platform or
  the document store from its body.
- **Sheet rules** (`docs/ARCHITECTURE.md` section 6, "Keeping the session in
  step"). Every change of current sheet goes one way: the tool's `cancel()`,
  then the sheet with its saved view (step 5). When the sheet on screen no
  longer exists after a command, an undo or a redo, the sheet now at its old
  position becomes current, else the one before, else none (step 1). A saved
  current sheet that does not resolve at open falls back to the first sheet
  (step 4). Draw gives way to Calibrate on a sheet without a scale.
- **Connecting the canvas.** The canvas side implements `CanvasPort`
  (`hostChanged`, `sheetChanged`, `documentChanged`, `toolChanged`,
  `cancelTool`, `toolKeyDown`) and is connected once, in `src/app/main.tsx`:

  ```ts
  session.setCanvasConnector((workspace) => {
    const detach = workspace.attachCanvas(port); // port: CanvasPort
    return () => { detach(); /* destroy the engine */ };
  });
  ```

  The connector runs for every project that is opened and its return value
  when the project is left. The order of the calls on the port is written on
  `CanvasPort`. The element to mount in is the one `hostChanged` hands over
  (`data-testid="canvas-stage"`); React never puts anything inside it. The
  canvas calls back with `workspace.viewChanged(view)` (the engine's `view`
  event; kept and saved with the project), `workspace.setToolStep('next' |
  'first')` (the status bar's sentence follows), and
  `workspace.requestCalibration({ a, b, aZoom, bZoom })` when the Calibrate
  tool has its two points (the dialog opens; Set scale dispatches
  `setCalibration`, shows the notice with Undo and makes Draw the tool;
  Cancel calls `cancelTool()`). A thumbnail written after its sheet was
  imported is read again with `workspace.refreshThumbnail(sheetId)`.
- **Keys.** `registerWorkspaceKeys(workspace)` (`src/ui/workspace/keys.ts`)
  registers C, D, Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z, Enter, Escape, Backspace and
  Space through `registerShortcut`. Each is offered to the canvas side first
  (`CanvasPort.toolKeyDown`: the active tool's `onKeyDown`, and for Space the
  engine's own pan-while-held, with its auto-repeats); only when it is not
  used there does the workspace act (tool letters, undo, redo; Enter, Escape,
  Backspace and Space do nothing by themselves). No `keyup` goes through the
  gate: the engine watches `keyup` and the window's `blur` itself to end the
  Space pan. The gate has one
  more rule since this stage: Enter or Space on a button, and Enter on a
  link, belong to that control and are never a shortcut as well
  (`isControlsOwnKey`). A press on the canvas stage takes the keyboard away
  from whatever had it, so Enter after a click on the drawing is the tool's.
- **The Calibrate distance dialog** (`CalibrateDialog`) is a plain component:
  the two points and their zooms, the document and the sheet id as props;
  `onSetScale({ distanceFt, enteredText })` and `onCancel()` as callbacks. It
  reads the typed text with the core's `parseFeetInches` on every keystroke
  and shows the core's `normalized` text; the notes come from
  `calibrationPrecision`, the totals from `calibrationImpact`. It never
  shows decimal feet.
- **In tests.** `__ptk.useStandInImporter(script)` makes Add files… do the
  real copy and then add sheets with no drawing behind them (pages per file
  name, files to refuse and with which outcome, `hold` to stop before each
  page until `__ptk.releaseImport()`, thumbnails or none). Switching it on
  also disconnects the canvas, because such a sheet has nothing a canvas
  could show; `__ptk.workspace.detachCanvas()` does that alone, and a test
  that restarts the program calls it (`withoutCanvas(app)`) before it opens
  a project that holds stand-in sheets.
  `__ptk.workspace` is the canvas side by hand: `state()`,
  `requestCalibration(points)`, `viewChanged(view)`, `setToolStep(step)`,
  `drawRun(points)` (dispatches `createRun` on the current sheet),
  `attachProbe(handledKeys)` and `probeEvents()` (a stand-in `CanvasPort`
  that writes down what it is told). `__ptk.failBrowserSaves(cause | null)`
  makes saves fail on the browser backend. The helpers are in
  `tests/e2e/support/workspace.ts`; `expectFeetAndInchesOnly(text)` there is
  the check every length read from the screen goes through.

### After the first try: the screens and tools (2026-12-19)

- **Tools.** Four tools: Select (V), Calibrate (C), Draw (D), Measure (M)
  (`src/engine/tools/select.ts`, `measure.ts`). The workspace keeps the
  tool the owner chose last; on a sheet without a scale Draw gives way to
  Calibrate, and the chosen tool comes back on a calibrated sheet. After
  Set scale the tool is Measure. Measure stores nothing: it reports to
  `workspace.measured(result)` and the status bar shows it
  (`status-measure`). Select reports clicks through `ToolHost.select`; the
  workspace keeps the selection and tells the engine
  (`CanvasPort.selectionChanged`, `highlightChanged`).
- **Undo follows its sheet** (core C91). `workspace.undo()`/`redo()` read
  `store.undoTarget`/`redoTarget` before the step, switch to the first
  touched sheet that still exists when the current one was not touched, and
  give the one notice "Undid <label> on <sheet>" whenever the change was not
  on the sheet on screen. The top bar's buttons (`HistoryButtons.tsx`) show
  the same words as their tooltip.
- **Space and focus.** A mouse click on a rail item, a tool button, a
  Lengths row or the history buttons gives the keyboard back
  (`src/ui/common/focus.ts`), so Space cannot press the button again. Space
  is claimed for the canvas whenever the pointer is over the drawing
  (`claimsControlKey` on the shortcut), and the input router remembers a
  physical Space from a capture-phase listener, so a left press while Space
  is held always pans and never reaches the tool.
- **Lengths panel** (`LengthsPanel.tsx`, words and numbers in
  `lengthsWords.ts`). Every number comes from the core (`runLengthFt`,
  `sheetTotalFt`, `projectTotalFt`, `formatFeetInches`); nothing is stored.
- **Ctrl+S** goes through the gate with `everywhere: true` (it works from a
  text box too) and calls the open project's `saver.flush()`.
- **Tests.** `tests/e2e/tools.spec.ts` drives all of it on the real canvas
  with the six-page fixture; `chooseFiles(app, files, 'add-sheets')` uses
  "+ Add" in place of "Add files…".

## The canvas in the program (the join)

`src/app/main.tsx` makes the raster service and gives it to the session
(`session.setImporter(raster)`: Add files… rasterizes for real and writes the
thumbnails before each sheet is added), then the canvas connection
(`createCanvasConnection` in `src/app/canvas.ts`) and gives its `connect` to
`session.setCanvasConnector`. The raster self-test runs once after start.
Both backends get the same wiring; on the browser backend a reader has no
`url` and pdf.js is served from `/pdfjs/` of the page itself.

- `src/app/canvas.ts` implements `CanvasPort` over the engine and the two
  tools, as the canvas tests' page does (`tests/canvas/page/engineMain.ts`).
  The engine's `view` event goes to `workspace.viewChanged` (kept per sheet,
  saved); its `raster` event to the status bar (`data-testid="status-raster"`,
  "Sharpening this sheet… N%" or the raster's own message). The Calibrate
  tool's `askDistance` opens the workspace's dialog **in a task after the
  press**: opened inside the press's `mousedown`, the dialog lost the focus
  to that `mousedown`'s default action and typing went nowhere (found by the
  slice spec).
- **Keys.** Space reaches the engine only through the key gate
  (`CanvasPort.toolKeyDown` → `Engine.keyDown`); the engine watches `keyup`
  and `blur` itself. C and D while a run or a calibration is in progress:
  the active tool's own letter does nothing; the other letter switches tool,
  which ends the run like Esc (committed segments stay).
- **Whole device pixels.** `src/ui/workspace/pixelSnap.ts` insets the stage
  so its edges lie on whole device pixels at any device pixel ratio, again
  on every resize of the window or the rail and on a change of ratio.
  Chromium lays out in 1/64 device px and takes an inset down to the unit
  below, so an inset is rounded to whole units plus a quarter unit (measured;
  `tests/unit/ui/pixelSnap.spec.ts` models it). The engine's
  `host-off-device-pixels` warning stays silent in the program.
- **Under the test switch** `__ptk.canvas.facts()` says what is on screen:
  the host's box, the backing store, the view, the raster status, the tool
  and its state, and the length labels the engine drew on its last frame
  (text and centre in device px); `__ptk.canvas.idle()` waits for the engine.
  The e2e helpers are in `tests/e2e/support/canvas.ts` (`viewAt` moves the
  view with the real wheel and middle button, `clickSheet` clicks a sheet
  point at its unrounded window position, `labelOn` finds a segment's label).
- **Specs.** `tests/e2e/slice.spec.ts` (the slice end to end, both backends;
  restart and SIGKILL on Electron), `tests/e2e/registration.spec.ts` (truth
  marks against the pointer at device scale factors 1, 1.25, 1.5, through a
  window resize, a rail width change and a page zoom; Electron only),
  `tests/e2e/owner-shots.spec.ts` (screenshots, only with
  `PTK_OWNER_SHOTS`), `tests/unit/core/golden.spec.ts` (the golden file).
  Screenshots in real pixels under a page zoom come from Electron's
  `capturePage`: Playwright's `scale: 'device'` uses the device scale factor
  alone.

## The Windows workflow

`.github/workflows/windows.yml` runs on every push to `main` and on request,
on `windows-latest` with Node 22 (the Node line of the build machine and of
the spike's Windows run): install, type-check, lint, unit tests, build, the
Electron end-to-end project, `dist:win`, then the Electron end-to-end project
once more against the packaged program in `release/win-unpacked`
(`docs/ARCHITECTURE.md` section 14, item 7; its results go to
`tmp/packaged/`). It uploads the installer and the zip as the artifact
`pipe-takeoff-windows` and the test results of both runs as
`pipe-takeoff-windows-test-results`, each kept 30 days. Every step runs even
when an earlier one failed. It does not run the browser project (that needs
Playwright's own Chromium), and it does not run the installer: starting the
installed copy comes later in Phase 1.

The workflow has never run. It could not be run from the build machine.

The spike's first Windows run (run 1-1) had two failures. Both were read from
its logs on the `ci-results` branch, and both were faults of the tests, not
of the code under test:

- The path-guard unit test compared against paths written out by hand in
  POSIX form (`/srv/project/...`); on Windows `path.resolve` gives
  `D:\srv\project\...`. The tests carried into `tests/unit/main/pathGuard.spec.ts`
  build their expected paths with `node:path`. Cause confirmed from the log;
  the corrected tests have not been run on Windows yet.
- The packaged-app smoke test failed with `ENOENT` on a test image under
  `tmp/fixtures/`: the packaging job never generated the fixtures the test
  loads. Cause confirmed from the log. The tests of this stage need no
  generated fixtures.

## Known rough edges

- The program has only ever been started on Linux, under a virtual display.
  Nothing in this stage has been run on Windows; the workflow above is how
  that gets found out.
- On the Linux build machine Electron runs with `--no-sandbox` (it runs as
  root), so the operating-system sandbox is not exercised there. The tests
  check the settings (`sandbox`, `contextIsolation`, no Node in the page) and
  what the page can reach, not the sandbox itself.
- The browser backend keeps everything in memory: a reload is an empty
  library. It is for tests and previews, not for use.
- Saving in the bare slice (section "Files, saving and the stores" above):
  nothing is retried on a timer after a failed save, there is no rescue copy
  and no question on close, and Ctrl+S, the save on window blur and the save
  on a change of sheet are not wired to a key or an event yet
  (`SaveController.flush` and `requestSave` are what they will call).
- A tooltip is drawn inside its control's box and can be clipped by a
  scrolling container.
- The icon is a placeholder.
- The project card on Home shows a placeholder, not a picture of a sheet.
- The status bar keeps the tool's sentence ("Click the other end") while the
  Calibrate dialog is open.
- Core ids tell upper from lower case, Windows file names do not: two ids
  that differ only in case would name the same file. With 12 characters of a
  62-character alphabet this is not expected to happen; nothing guards it.
- The installer is not signed. Windows will warn about an unknown publisher.
