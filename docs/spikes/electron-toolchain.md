# Spike report: Electron toolchain (build, test, package for Windows)

- Date: 2026-12-17
- Machine: the Linux build container. Ubuntu 24.04.5, kernel 6.18.44, 4 CPUs, 15 GB RAM,
  no GPU, running as root. Node 22.23.5, npm 10.9.9.
- Code: `spikes/electron-toolchain/` (throwaway). Its `README.md` has the exact commands.
- Raw results: `spikes/electron-toolchain/evidence/` (JSON, logs, three screenshots).

## How to read this report

- **VERIFIED** means: I ran it on this machine today and saw the result. The command and
  the key output are given.
- **UNVERIFIED** means: I read it, inferred it or believe it. Nobody has run it.
- **Nothing in this report was run on Windows.** The Windows program was built here, taken
  apart here and inspected here, and its installer was run under Wine (a Windows imitation
  for Linux). The app itself does not start under Wine. Its first real start will be on a
  Windows machine, and until then every statement about Windows is UNVERIFIED.
- Timings were repeated at least 3 times; minimum and median are given. Two complete test
  runs were made about 80 minutes apart: **run A** in the working folder and **run B** from
  a clean copy of the final sources. Where both exist, both are shown. All rendering here
  was software rendering (no GPU), and other agents were using the machine at the same time.
- A third complete run, **run C**, was made in the working folder at 22:31 UTC as the final
  gate on the files as they are left: type-check, lint, 48 unit tests, build and 30 UI tests,
  every step exit 0. Its start-up and kill-test results are quoted where they add something;
  its other numbers were not folded into the tables and are in
  `evidence/e2e-run3-final-gate/`. (One word in a unit-test sample path was changed after
  run C; that file's 36 tests, the type-check and the lint were re-run and pass.)

## 1. The short version

Works, measured here:

1. From a clean copy, every step exits 0: install, type-check, lint, 48 unit tests, build,
   30 automated UI tests, Windows packaging. Build takes 0.5 s; the UI test suite 2 minutes.
2. The app reaches "window drawn, all checks done" in about 0.3 s (median 304, 306 and
   276 ms in three runs of 10 launches; 0 failures in 30).
3. A strict security policy with no remote content is in force, and Web Workers and
   WebAssembly work under it (13 of 13 in-app self-checks).
4. Local files reach the page through a custom address scheme with path validation and
   byte-range support: 10 of 10 escape attempts refused; ranges of a 300 MB file are exact;
   a 60 KB image tile takes 1.2 to 2.8 ms.
5. Writing 500 files of 60 KB from the page takes 0.08 to 0.25 s. The crash-safe save
   helper survived 240 forced kills with 0 damaged files (the same 40 kill points, on two
   runtimes, in three runs); a plain save was damaged in 44 of 120.
6. A Windows x64 installer (102.5 MB, per-user, no administrator prompt, shortcuts, product
   name "Pipe Takeoff", own icon) and a zip (141.8 MB) are built on Linux in about 3.3 minutes.
   Under Wine the installer installs and uninstalls cleanly.
7. The built app made no network connection attempt in 180 s idle, and none while being
   used, once one Chromium default was switched off.

Does not work, or bit me:

1. **The Windows app cannot be started on this machine.** Electron 45 under Wine 9.0 creates
   a window that is never shown and its main thread dies (9 of 9 attempts, including an
   unmodified Electron). So nothing about the app on Windows is verified.
2. The installer step needs Wine on Linux. electron-builder's own downloadable Wine does
   not work; Ubuntu's Wine needs its 32-bit half and a folder that does not exist by default.
3. TypeScript 7 (both 7.0.2 and 7.1.2, the latter published during this spike) breaks the
   linter. TypeScript 6.0.3 works with everything.
4. Driving a *packaged* app with Playwright hangs intermittently (5 of 49 and 6 of 13
   launches) unless the app delays its first window by 400 ms (0 of 100).
5. Loading the page from `file://` leaves a hole in the security policy (workers) and stops
   working once the packaged app is hardened.
6. By default Chromium's spellchecker tries to download a dictionary from a Google server
   at start-up. That breaks project rule 4 until it is switched off (one line).
7. electron-vite's defaults produce a preload script that a sandboxed window cannot load,
   and an un-minified page bundle.
8. electron-builder copies production `dependencies` into the app even though the bundler
   already included them, and its installer keeps a 100 MB copy of itself on the user's disk.
   Both are fixed in the configuration here.

Recommended decisions are in section 12.

## 2. Versions and pins (question 1)

**VERIFIED** `npm ls --depth=0` in the clean copy, and `npm view <pkg> dist-tags.latest` at
22:19 UTC:

| Package | Pin (used for everything below) | Registry `latest` | Note |
|---|---|---|---|
| electron | 45.8.1 | 45.8.1 | Chromium 156.0.8078.157, Node 24.24.0, V8 15.6. Published 2026-12-17 (45.0.0 was 2026-10-21). 46 is in beta |
| electron-builder | 26.18.0 | 26.18.0 | 27 is alpha |
| vite | 8.4.4 | 8.4.4 | bundles with rolldown 1.5.1 |
| @vitejs/plugin-react | 6.3.1 | 6.3.1 | requires vite 8 |
| esbuild | 0.28.2 | 0.28.2 | bundles main and preload |
| react, react-dom | 19.3.1 | 19.3.1 | |
| typescript | **6.0.3** | 7.1.2 | see the experiment below |
| typescript-eslint | 8.76.0 | 8.76.0 | declares `typescript >=4.8.4 <6.1.0` |
| eslint, @eslint/js | 10.17.0, 10.0.1 | same | flat config |
| vitest | 5.1.2 | 5.1.2 | needs Node 22.12+ |
| @playwright/test | **1.63.0** | 1.66.0 | pinned to the version preinstalled on this machine |
| @types/node | **24.19.5** | 26.6.12 | matches the Node 24 inside Electron |
| @types/react, @types/react-dom | 19.3.4, 19.3.0 | same | |

- **VERIFIED** `ELECTRON_RUN_AS_NODE=1 npx electron -p "process.versions"` printed
  `electron 45.8.1, chrome 156.0.8078.157, node 24.24.0, modules 150`.
- **VERIFIED** The preinstalled global Playwright has Electron support: from `/`,
  `node -e "const p=require('playwright'); ..."` printed
  `playwright 1.63.0 typeof _electron.launch = function` (resolved from
  `/opt/node-tools/node_modules/playwright`). An ES module cannot import it (ESM ignores
  `NODE_PATH`), so the project has its own `@playwright/test` 1.63.0.
- **VERIFIED** The Electron tests need no Playwright browser download: with
  `PLAYWRIGHT_BROWSERS_PATH` pointing at an empty folder, `app.spec.ts` still passed 17 of 17.
  So no `playwright install` is needed anywhere, including CI.
- **VERIFIED** `npm ci` installs 407 packages (548 MB) with no peer-dependency conflict.
- **UNVERIFIED** Playwright 1.66.0 was not tried.
- Node requirement (read from the installed packages' `engines`): Electron 45's npm package
  and Vitest 5 need Node 22.12 or newer.

### Which TypeScript works: the experiment

Same project, only the `typescript` version changed. **VERIFIED**; the 7.1.2 row was run at
22:19 UTC, the others earlier the same day.

| TypeScript | `npm install` | `tsc -b` | `eslint .` (typescript-eslint 8.76.0) | vite build, esbuild | vitest | Playwright |
|---|---|---|---|---|---|---|
| 7.1.2 (published 2026-12-17 21:07 UTC) | repeated `ERESOLVE overriding peer dependency` warnings; `npm ls` reports `invalid` | pass, 0.51 s | **FAILS** | pass | 36 of 36 (one file run) | 17 of 17 (`app.spec.ts`) |
| 7.0.2 | same warnings | pass, 0.49 s | **FAILS** | pass | pass | pass |
| **6.0.3** | clean | pass, 1.5 to 2.0 s | pass, 4.7 to 5.3 s | pass | 48 of 48 | 30 of 30 |
| 5.9.3 | clean | pass, 1.8 s | pass, 5.7 s | pass | pass | not run |

The failure is a deliberate hard stop in typescript-eslint, not a subtle incompatibility:

```
$ npx eslint .
typescript-eslint does not support TS 7.0.
Please see https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-6.0 to run typescript-eslint using the TS 6 API.
...
Error: typescript-eslint does not support TS 7.0.
    at Object.<anonymous> (node_modules/typescript-eslint/dist/index.js:52:11)
```

The installed code throws for `versionMajor >= 7`, so 7.1.2 fails the same way (the message
still says "7.0"). The type-aware lint rules matter to this project: `no-floating-promises`
catches an un-awaited save, and `require-atomic-updates` caught a real lost-update bug in
this spike's own code.

**Recommendation: pin TypeScript 6.0.3.** Fallback 5.9.3. Do not move to TypeScript 7 until
a typescript-eslint release supports it.

## 3. The minimal app and its build (question 2)

What was built (**VERIFIED** by the tests in sections 3 and 4):

- Main process (`src/main/main.ts`), bundled by esbuild into one CommonJS file
  `dist/main/main.cjs` (26.3 kB).
- Preload script (`src/preload/preload.ts`) exposing one object `window.pt` through
  `contextBridge`; bundled by esbuild into `dist/preload/preload.cjs` (1.4 kB).
- Window created with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
  `webSecurity: true`, `webviewTag: false`.
- Renderer: React 19 + TypeScript, built by Vite into `dist/renderer/` (page script
  227.78 kB, 71.64 kB gzipped; worker 0.47 kB; a 41-byte WebAssembly module; CSS 0.42 kB).
- The preload reported `sandboxed: true, contextIsolated: true`, and its attempt to
  `require('node:fs')` was refused (`module not found: node:fs`). In the page, `require`,
  `process` and `Buffer` are undefined.
- Extra hardening, **VERIFIED** by a test: `window.open` returns `null`, navigating away is
  prevented, and four out-of-root paths sent over IPC are refused while a legitimate read
  returns the right number of bytes.
- Extra hardening that is written but has **no test of its own (UNVERIFIED)**: a second
  instance is refused; `<webview>` and every permission request are denied; every request
  whose scheme is not on a short allow-list is cancelled in the main process; IPC calls are
  only accepted from the app's own page.

Build times, **VERIFIED**:

| Step | Runs | Min | Median |
|---|---|---|---|
| `npm run build` (esbuild main + preload, then vite renderer), wall clock | 3 | 0.484 s | 0.493 s |

Inside that, the tools themselves reported 13 to 16 ms for esbuild and 101 to 121 ms for
Vite over the day's builds; the rest is npm and Node start-up. The clean-copy run took 0.555 s.

The build is deterministic: `dist/` built in the working folder and in the clean copy were
byte-identical (`cmp` on every file).

### electron-vite or plain Vite + esbuild?

electron-vite 6.0.0 was installed next to the app (`alt-electron-vite/`) and pointed at the
same sources. **VERIFIED** unless marked.

| | Plain vite 8.4.4 + esbuild 0.28.2 | electron-vite 6.0.0 |
|---|---|---|
| Works with vite 8.4.4 | yes | yes |
| Extra packages | none beyond vite, plugin-react, esbuild | 48 more packages, 71 MB, including `@babel/core` and a second, older bundler (rolldown 1.2.19 next to Vite's 1.5.1) |
| Config needed | `vite.config.ts` (51 lines) + `scripts/build-main.mjs` (44 lines) | one file of 48 lines once the defaults are corrected |
| Default preload output when the package is `"type": "module"` | not applicable (the script asks for CommonJS) | `preload.mjs`, an ES module. **A sandboxed window cannot load it**: `Cannot use import statement outside a module`, and `window.pt` is `undefined` |
| Default minification | page script minified: 227.78 kB | `minify: false` for all three parts: page script **580.98 kB** |
| With CommonJS forced and dependencies bundled into the preload | | works: `app.spec.ts` 17 of 17 against that build (twice) |
| Build wall time, 3 runs | min 0.484 s, median 0.493 s | min 0.415 s, median 0.423 s |
| Dev server with hot reload | not exercised | not exercised |

**Recommendation: plain Vite + esbuild.** Both produce a working app. electron-vite saves
nothing measurable here, adds a second bundler version and Babel to the dependency tree,
and its defaults are wrong for a sandboxed app in two ways that fail silently until the
window is opened. Its real advantage is the development server with hot reload, which was
not measured and matters little for a project where no human edits code. **UNVERIFIED**:
that hot reload works with either setup.

### The security policy, workers and WebAssembly

The policy has one definition (`src/shared/csp.ts`). The exact production value,
**VERIFIED** by reading the built `dist/renderer/index.html` and the response header:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self';
img-src 'self' data: blob: ptfile: ptsrc:; font-src 'self'; connect-src 'self' ptfile: ptsrc:;
object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'
```

(`frame-ancestors` is only in the header; it is ignored in a `<meta>` tag.) There is no
`http:`, `https:`, `ws:` or `'unsafe-inline'` anywhere. The built page, CSS and worker
contain no remote URL (`grep` found none).

The page runs 13 self-checks at start-up and shows the result; the tests read them.
**VERIFIED** (`xvfb-run -a npx playwright test tests/e2e/app.spec.ts`, 17 passed, about 9 s;
screenshot `evidence/e2e-run2-clean-copy/screenshot-app-under-xvfb.png`):

| Self-check | Result when loaded from `app://renderer` |
|---|---|
| preload bridge is sandboxed and isolated | pass |
| no Node in the page | pass |
| secure context | pass (`origin=app://renderer isSecureContext=true`) |
| Web Worker (module worker) | pass, replied 42 |
| WebAssembly on the main thread (`instantiateStreaming`) | pass, `add(2,3)=5` |
| WebAssembly inside the worker | pass, `add(40,2)=42` |
| `eval` blocked in the page | pass (`EvalError`) |
| `new Function` blocked inside the worker | pass (`EvalError`) |
| inline `<script>` blocked | pass |
| `fetch` to `https://example.invalid` blocked | pass (`connect-src` violation) |
| remote `<img>` blocked | pass (`img-src` violation) |
| canvas 2D draw and pixel read-back | pass, exact colours |
| 4096 x 4096 canvas | pass |

Three ways of loading the page were compared, **VERIFIED**:

| How the page is loaded | Self-checks | Finding |
|---|---|---|
| `app://renderer` served by `protocol.handle`, policy sent as a response header | 13 of 13 | recommended |
| `app://renderer` served by `protocol.registerSource` (new in Electron 45, marked experimental in its type definitions) | 13 of 13 | works, but experimental |
| `file://`, policy only in a `<meta>` tag | **12 of 13** | `new Function()` is **allowed inside the worker**: a `<meta>` policy does not govern a worker loaded from `file://`. In a hardened packaged build `file://` loading fails outright (section 7) |

Control, **VERIFIED**: with `'wasm-unsafe-eval'` removed from the header, exactly the two
WebAssembly checks fail and the other 11 pass. So that token is what WebAssembly needs, and
it does not open `eval`.

### Does the app talk to the network?

Method: start the app with `--proxy-server=127.0.0.1:<port>` pointing at a local program
that only writes down what it is asked for and forwards nothing. Anything in its list is a
phone-home. The app is started directly, not through Playwright, because Playwright adds
switches that suppress background networking.

- **VERIFIED** Before any fix, the app asked for `CONNECT redirector.gvt1.com:443` within
  seconds of starting. That is Chromium's spellchecker fetching a dictionary. Neither
  `webPreferences.spellcheck: false` nor `session.setSpellCheckerEnabled(false)` stopped it.
  `session.setSpellCheckerLanguages([])` did.
- **VERIFIED** With that line in place: 15 s idle, no attempt; 5 s of clicking and typing
  misspelled words into a text field, no attempt; 180 s idle, `network attempts: NONE`.
  The same three tests pass against the hardened packaged Linux build.
- **VERIFIED** Control: with the fix switched off, the same sink records
  `CONNECT redirector.gvt1.com:443`. So the method can see a phone-home when there is one.
- **UNVERIFIED** on Windows. Windows uses the operating system's spellchecker for most
  languages, so the behaviour may differ in either direction. The sink test is in the
  draft CI workflow's test run and should be the gate for rule 4.

## 4. Automated UI testing with Playwright (question 3)

All **VERIFIED** with `xvfb-run -a npm run test:e2e`: 30 passed in 1.9 min (run B, one
command, and again in run C). In run A the same test files were run one at a time and all
passed. The tests launch the built app (`dist/`), not a dev server.

| Asked for | Test | Result |
|---|---|---|
| Launch and get a window | `app.spec.ts` "starts into a window" | pass; title `Pipe Takeoff`, URL `app://renderer/index.html` |
| Click a button, read the text back | "click a button, read the text back, take a screenshot" | pass; `Clicked 3 times` |
| Take a screenshot | same test | pass; 1200 x 800 PNG |
| Replace the native file-open dialog | "the native file-open dialog is replaced by a stub" | pass, for "files chosen" and for "cancelled". In the test: `app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths }); }, fake)`. It runs in the main process; the app must look `dialog.showOpenDialog` up at call time, not keep a reference. The test also checks the options the app passed (title, `openFile`, `multiSelections`) |
| Draw on a canvas and read the pixels back | "canvas 2D: draw, read pixels back ..." | pass. `getImageData` returns the exact colours, and the same pixels in the composited screenshot match exactly |

### Start-up time and flakiness

**VERIFIED** `tests/e2e/startup.spec.ts`: 10 launches per run, each with a fresh profile folder.

| Milliseconds after the test spawned the process | Run A min / median / max | Run B min / median / max |
|---|---|---|
| `electron.launch()` returned | 139 / 148 / 166 | 138 / 146 / 153 |
| first window available to the test | 162 / 170 / 190 | 157 / 170 / 180 |
| page rendered and all 13 self-checks finished | 292 / 304 / 407 | 288 / 306 / 418 |
| app side: main script started | 52 / 58 / 66 | 50 / 58 / 61 |
| app side: `app.whenReady` | 95 / 102 / 120 | 91 / 102 / 111 |
| app side: `ready-to-show` | 199 / 211 / 230 | 194 / 212 / 222 |
| closing the app | 35 / 49 / 64 | 30 / 49 / 52 |

Failures: **0 of 20** in this test, and 0 of 10 more in run C (launch returned 97 / 134 /
142 ms, first window 143 / 153 / 168 ms, UI ready 264 / 276 / 299 ms; the machine was
quieter then). A full suite run launches the app about 50 times; three full runs and several
partial ones had no unexpected launch failure. These numbers are for
the unpackaged development build on Linux with software rendering. **UNVERIFIED**: start-up
time on Windows, and with antivirus scanning a freshly installed 251 MB executable.

Measuring note: `process.getCreationTime()` gave implausible offsets on Linux (about 430 ms
where 163 ms was observed), so the test uses wall-clock stamps taken in the main process.

### Which command-line flags are needed here

**VERIFIED** `tests/e2e/flags.spec.ts`, 3 launches per variant, all self-checks pass in every
variant:

| Variant | UI ready, run A min / median | Run B min / median | Rendering |
|---|---|---|---|
| no GPU flags at all | 314 / 327 ms | 303 / 306 ms | software |
| `--disable-gpu` | 297 / 311 | 293 / 296 | software |
| `--disable-gpu --disable-software-rasterizer` | 297 / 316 | 274 / 289 | software |
| `--disable-gpu-compositing` | 301 / 308 | 298 / 308 | software |
| `app.disableHardwareAcceleration()` | 298 / 299 | 271 / 289 | software |
| `--use-gl=angle --use-angle=swiftshader` | 532 / 536 | 495 / 510 | emulated GPU, slower |

- **`--no-sandbox` is the only flag needed**, and only because the container runs as root.
  Playwright adds it by itself on Linux. Without it, **VERIFIED**:
  `FATAL: Running as root without --no-sandbox is not supported`.
- **No GPU flag is needed.** Chromium falls back to software rendering on its own.
- A display is needed. Without one, **VERIFIED**: `Missing X server or $DISPLAY`.
  `xvfb-run -a` provides it.
- `app.enableSandbox()` cannot be combined with `--no-sandbox`: **VERIFIED**, no window ever
  appears. It cannot be tested as root.
- **UNVERIFIED**: on a Windows CI runner none of these should be needed.

### Driving a packaged build

This matters because the packaged app is what the user gets. Tested on a **Linux** packaged
build made from the same configuration (`electron-builder --linux dir`), because the Windows
one cannot run here.

With `executablePath` Playwright cannot inject its start-up helper (read in the installed
`playwright-core` 1.63.0: the `-r loader.js` argument is only added when no `executablePath`
is given). It attaches while the app is already starting.

**VERIFIED**:

| Build | Window delay | Launches | `electron.launch()` never returned |
|---|---|---|---|
| development (`electron .`, Playwright's helper in place) | none | all runs above | 0 |
| packaged, stock fuses | none | 49 | **5** |
| packaged, hardened fuses | none | 13 | **6** |
| packaged, one hardening fuse at a time | none | 8 each | 1, 0, 2, 4 |
| packaged, stock fuses | 400 ms | 20 | 0 |
| packaged, hardened fuses (earlier build) | 400 ms | 25 | 0 |
| packaged, hardened fuses (final configuration) | 400 ms | 55 | 0 |

- The hang is not tied to one fuse. The cause is not proven; it behaves like a race between
  the app creating its window and Playwright attaching. Delaying the first window by 400 ms
  (test-only switch `PT_TEST_DELAY_WINDOW_MS`) removed it in 100 of 100 launches.
- With the fuse `enableNodeCliInspectArguments` off, **VERIFIED**: `electron.launch()` times
  out 3 of 3, because the `Debugger listening` line it waits for never appears.
- **VERIFIED** fallback for a build with that fuse off: start the executable with
  `--remote-debugging-port` and attach with `chromium.connectOverCDP`
  (`scripts/cdp-attach.mjs`): 6 of 6 launches, all 13 self-checks read, click and screenshot
  worked, ready in 373 to 417 ms. This route has no access to the main process, so the
  dialog cannot be stubbed from the test.
- **UNVERIFIED**: whether the race, the 400 ms cure or the fallback behave the same on Windows.

## 5. Getting local files into the page (question 4)

Design tested: a privileged scheme `ptfile://` registered with
`protocol.registerSchemesAsPrivileged` (`standard, secure, supportFetchAPI, corsEnabled,
stream`) and served by `protocol.handle`. The handler (`src/main/localFiles.ts`) accepts
GET and HEAD only, validates the path (`src/main/pathGuard.ts`), compares `realpath` of the
file with `realpath` of the root, supports a single `Range`, and streams the body from disk.

Four ways of producing the response were measured, plus IPC:

| Name | What it is |
|---|---|
| `handle + stream` | `protocol.handle`, body from `fs.createReadStream` |
| `handle + buffer` | `protocol.handle`, small bodies read whole into memory |
| `handle + net.fetch` | `protocol.handle` passing the request on to `net.fetch('file://...')` |
| `registerSource` | Electron 45's experimental directory source, no JavaScript handler |
| IPC | `ipcRenderer.invoke` returning a `Uint8Array` |

### Path traversal

**VERIFIED** `tests/e2e/localfiles.spec.ts` "path traversal is refused on every transport":
a secret file was placed next to the served folder and 10 attacks were tried on each of the
4 URL transports.

| Attack | `handle` variants | `registerSource` |
|---|---|---|
| `../outside-secret.txt` | 404 (the URL parser collapses it; nothing by that name inside the root) | fetch fails |
| `..%2foutside-secret.txt` | 403 | fetch fails |
| `tiles/..%2f..%2foutside-secret.txt` | 403 | fetch fails |
| `%2e%2e/outside-secret.txt` | 404 | fetch fails |
| `%2e%2e%2foutside-secret.txt` | 403 | fetch fails |
| `..%5coutside-secret.txt` (backslash) | 403 | fetch fails |
| `tiles/%2e%2e%5c%2e%2e%5coutside-secret.txt` | 403 | fetch fails |
| `%2fetc%2fpasswd` | 403 | fetch fails |
| `/etc/passwd` (double slash) | 403 | fetch fails |
| a symbolic link inside the root pointing outside | 403 | fetch fails |

Nothing leaked in 40 of 40 attempts. The same guard refuses out-of-root paths arriving over
IPC (`app.spec.ts`: `../outside-secret.txt`, `tiles/../../outside-secret.txt`, `/etc/passwd`
and a backslash variant, all refused). Unit tests, **VERIFIED** (`npm test`, 36 path tests): the guard is run
with Windows path rules on Linux (`path.win32`) and also refuses drive letters, alternate
data streams (`:`), trailing dots and spaces, and device names such as `NUL` and `COM1`;
a fuzz test of 20,000 random inputs never produced a path outside the root under either
rule set. **UNVERIFIED**: the same tests on a real Windows file system.

### Byte ranges of a 300 MB file

**VERIFIED** "Range requests on a 300 MB file" (7 cases per transport; the file is
314,572,800 bytes and every returned byte is compared with the expected content):

| Request | `handle + stream`, `handle + buffer`, `registerSource` | `handle + net.fetch` |
|---|---|---|
| `bytes=0-99` | 206, `Content-Range: bytes 0-99/314572800`, 100 bytes | **200, no Content-Range**, 100 bytes |
| `bytes=1048577-2097152` | 206, correct range, 1,048,576 bytes | 200, no Content-Range |
| last 100 bytes by position | 206, correct | 200, no Content-Range |
| `bytes=314507264-` (open end) | 206, 65,536 bytes | 200, no Content-Range |
| `bytes=-100` (suffix) | 206, correct | 200, no Content-Range |
| range running past the end | 206, clipped to 10 bytes | 200, no Content-Range |
| range starting at the end | 416, `bytes */314572800` | **the fetch fails** |

So passing the request on to `net.fetch('file://')` returns the right bytes but labels them
as a complete response, and turns an unsatisfiable range into a network error. Anything
that checks for 206 (a PDF library loading by range, a media element) cannot use it.
`registerSource` is correct, but the page saw no `Accept-Ranges` header from it.
No CORS preflight request reached the handler for any range request (counter: 0 among about 4,100 requests).

### Speed

**VERIFIED** "random ranges out of the 300 MB file" (3 repetitions) and "300 PNG tiles"
(5 repetitions; 300 files, mean 58.9 KB, 18,091,031 bytes in total; each file is fetched and
decoded with `createImageBitmap`). Milliseconds, median, run A / run B.

300 PNG tiles, fetch + decode, total time:

| Transport | One at a time | per file | 6 in flight | per file |
|---|---|---|---|---|
| `handle + stream` | 842.5 / 801.3 | 2.81 / 2.67 | 388.9 / 410.9 | 1.30 / 1.37 |
| `handle + buffer` | 884.9 / 856.1 | 2.95 / 2.85 | 425.9 / 410.6 | 1.42 / 1.37 |
| `handle + net.fetch` | 1163.2 / 1107.8 | 3.88 / 3.69 | 522.0 / 513.0 | 1.74 / 1.71 |
| `registerSource` | 691.2 / 647.6 | 2.30 / 2.16 | 323.2 / 321.3 | 1.08 / 1.07 |
| IPC | 608.8 / 599.6 | 2.03 / 2.00 | 299.5 / 301.1 | 1.00 / 1.00 |

Minimum totals, one at a time: stream 678.3 / 760.0; registerSource 674.2 / 585.7;
IPC 547.5 / 527.5.

Random ranges of the 300 MB file, time per range:

| Transport | 64 KB, one at a time | 64 KB, 4 in flight | 1 MB, one at a time |
|---|---|---|---|
| `handle + stream` | 1.91 / 1.82 | 1.14 / 1.14 | 7.33 / 7.53 (137 / 133 MB/s) |
| `handle + buffer` | 1.96 / 1.98 | 1.14 / 1.15 | 8.18 / 8.00 |
| `handle + net.fetch` | 2.95 / 2.84 | 1.63 / 1.66 | 10.16 / 10.65 |
| `registerSource` | 1.34 / 1.29 | 0.78 / 0.77 | 6.45 / 6.42 |
| IPC | 0.74 / 0.76 | 0.26 / 0.33 | 5.57 / 5.44 (180 / 184 MB/s) |

Whole 300 MB file in one request:

| Transport | Time, run A / B | Main-process memory before -> peak (run A) |
|---|---|---|
| `handle + stream` | 546 / 514 ms (549 / 583 MB/s) | 231 -> 260 MB |
| `handle + buffer` (streams above 4 MB) | 528 / 506 ms | 221 -> 253 MB |
| `handle + net.fetch` | 1171 / 1106 ms | 202 -> 276 MB |
| `registerSource` | 333 / 334 ms | 210 -> 212 MB |

Reading:

- Streaming a 300 MB file through the handler raised the main process by about 30 MB, not
  300 MB: the body is not buffered.
- IPC is the fastest for small pieces (about 1.4 times faster than the stream handler for a
  60 KB tile one at a time, 2.5 times for a 64 KB range), but it has no URL, so it cannot
  feed an `<img>`, and every call copies the bytes.
- The stream handler costs 1.3 to 2.8 ms per 60 KB tile in runs A and B (run C: 2.67 ms one
  at a time, 1.23 ms at 6 in flight). At 6 in flight, 300 tiles arrive and decode in 0.4 s.
- **UNVERIFIED**: after the range workloads the total memory of all app processes was
  595 -> 879 MB (run A) and 558 -> 893 MB (run B). Whether that is released after garbage
  collection was not measured. `<img src="ptfile://...">` was not tested, only
  `fetch` + `createImageBitmap`. Disk speed on the user's Windows PC, with antivirus
  scanning each file, is unknown.

**Recommendation:** serve drawing files and tiles with `protocol.handle` and a streaming
body, using the guard in `pathGuard.ts`. Use IPC for small structured data. Do not pass
requests on to `net.fetch('file://')`. Do not build on `registerSource` yet: it was the
fastest URL transport here, but its own type definitions mark it experimental.

## 6. Writing files (question 5)

### 500 buffers through IPC to disk

**VERIFIED** `tests/e2e/ipcwrite.spec.ts`: the page sends 500 `ArrayBuffer`s of 61,440 bytes
each through `ipcRenderer.invoke`; the main process validates the path and writes each to
its own file; 5 repetitions; afterwards every file on disk is checked for size and content.
The main process received real `ArrayBuffer` objects.

| Calls in flight | Total, run A min / median | Total, run B min / median | Median throughput, run A / B |
|---|---|---|---|
| 1 | 209.5 / 249.2 ms | 197.2 / 207.4 ms | 2006 / 2411 files/s, 118 / 141 MB/s |
| 8 | 68.5 / 84.8 ms | 88.1 / 92.8 ms | 5896 / 5388 files/s, 345 / 316 MB/s |
| 32 | 81.8 / 83.7 ms | 88.0 / 97.0 ms | 5974 / 5155 files/s, 350 / 302 MB/s |

Reading: 0.4 to 0.5 ms per file one at a time, 0.17 to 0.19 ms with 8 in flight; nothing is
gained beyond 8. These writes are not flushed to disk (`fsync`), so this is the speed of
handing data to the operating system. **UNVERIFIED**: the same on Windows with real-time
antivirus scanning, which is commonly much slower for many small files.

A bug worth remembering: the first version of the benchmark helper added up results with
`total += await write()` from several concurrent workers and lost updates. ESLint's
`require-atomic-updates` rule reports exactly this, and is now switched on.

### Crash-safe save

`src/main/atomicSave.ts`: write the new content to a temporary file in the same folder,
`fsync` it, copy the current file to `<name>.bak` (itself through a temporary file and a
rename), rename the temporary file over the target, `fsync` the folder (not on Windows).
`EPERM`, `EBUSY` and `EACCES` are retried with a delay that starts at 25 ms and doubles up
to 1 s, at most 8 times. A reader falls back to `.bak` and says so.

**VERIFIED** `npm test` (12 tests in `tests/unit/atomicSave.test.ts`): backup rotation, no
temporary files left behind, retry timing `25, 50, 100 ms` for each of the three error codes
(simulated), giving up cleanly, no retry for `ENOSPC`, fallback to `.bak`.

Kill test, **VERIFIED**: a child process saves a 16 MB JSON document over and over; after
two complete saves it is killed with `SIGKILL` at a pseudo-random moment inside the third
(between 0 and 1.1 times the duration of the previous save). The file must then parse and be
entirely the previous or entirely the new document. The generator has a fixed seed, so every
run replays the same 40 kill points (20 for the control) and the runs differ only by timing
jitter: three runs are three repeats, not 120 independent kill points.

| Writer | Runtime | Kills | Previous intact | New complete | **Damaged** |
|---|---|---|---|---|---|
| atomic helper | Node 22.23.5 | 40 + 40 + 40 | 29 + 29 + 29 | 11 + 11 + 11 | **0** |
| atomic helper | Electron 45.8.1 as Node (Node 24.24.0) | 40 + 40 + 40 | 35 + 33 + 34 | 5 + 7 + 6 | **0** |
| plain `fs.writeFile` (control) | Node 22.23.5 | 20 + 20 + 20 | 13 + 13 + 13 | 1 + 0 + 0 | **6 + 7 + 7** |
| plain `fs.writeFile` (control) | Electron as Node | 20 + 20 + 20 | 12 + 12 + 12 | 0 + 0 + 0 | **8 + 8 + 8** |

(Each cell is run A + run B + run C. Totals: atomic helper 0 damaged in 240 kills, plain
write 44 damaged in 120.) The kills landed in every stage of the save: of the 40 kills
in one run, 13 while the temporary file was partly written, 3 during its `fsync`, 13 during
the backup, 3 during the rename, 1 during the folder `fsync`, 7 just after. A killed save leaves a temporary file behind
(29 to 35 of 40); `removeStaleTempFiles` deletes those on the next save.

What this does and does not show:

- It shows the save survives the *process* dying at any point, on Linux.
- **UNVERIFIED**: power loss (that needs the disk to honour `fsync`); Windows; the retry
  loop against a real antivirus, search indexer or OneDrive holding the file (only simulated
  error codes were tested); behaviour when the project folder is on a network share or a
  synchronised folder.

## 7. Packaging for Windows from Linux (question 6)

### The configuration

`spikes/electron-toolchain/electron-builder.yml` (comments removed here; the file explains
each line):

```yaml
appId: app.pipetakeoff.desktop        # placeholder, see "Before a real release"
productName: Pipe Takeoff
copyright: Copyright (c) 2026 Pipe Takeoff
directories: { output: release, buildResources: build }
files: [ "dist/**/*", "package.json", "!dist/**/*.map" ]
asar: true
npmRebuild: false
nodeGypRebuild: false
buildDependenciesFromSource: false
publish: null
electronLanguages: [ en-US ]
electronFuses:
  runAsNode: false
  enableNodeOptionsEnvironmentVariable: false
  onlyLoadAppFromAsar: true
  grantFileProtocolExtraPrivileges: false
  enableNodeCliInspectArguments: true
win:
  icon: build/icon.ico
  artifactName: Pipe-Takeoff-${version}-win-x64.${ext}
  requestedExecutionLevel: asInvoker
  signAndEditExecutable: true
  signExecutable: false
  target:
    - { target: nsis, arch: [x64] }
    - { target: zip, arch: [x64] }
nsis:
  oneClick: true
  perMachine: false
  packElevateHelper: false
  createDesktopShortcut: true
  createStartMenuShortcut: true
  shortcutName: Pipe Takeoff
  runAfterFinish: true
  deleteAppDataOnUninstall: false
  differentialPackage: false
  include: build/installer.nsh
  artifactName: Pipe-Takeoff-Setup-${version}-x64.${ext}
```

Run with `npm run package:win` (`electron-builder --win --x64 --config electron-builder.yml`).
The schema of 26.18.0 has no top-level `zip:` key (**VERIFIED**: it is rejected as an
unknown property); the zip's name comes from `win.artifactName`.

The icon is generated by `scripts/make-icon.mjs` with no dependencies: a blue rounded square
with a white pipe elbow, 7 PNG-compressed sizes (16, 24, 32, 48, 64, 128, 256), 4,132 bytes.
It is a placeholder. The generator's output is deterministic (**VERIFIED**: same SHA-256
after regenerating).

### What works without Wine and what needs it

**VERIFIED**, first on this machine before Wine was installed, then with a stand-in `wine`
on the `PATH` that records every call and fails:

| Target | Needs Wine on Linux | Evidence |
|---|---|---|
| Unpacked folder (`--win dir`) | no | exit 0; icon and version information are embedded by a pure JavaScript library |
| zip | no | exit 0 with the failing stand-in; zero Wine calls |
| portable single exe | no | exit 0 with the failing stand-in; zero Wine calls |
| Fuses on the Windows exe | no | flipped and read back on Linux |
| **NSIS installer** | **yes, exactly one call** | without Wine: exit 1 after 2 min 39 s, `wine process failed ENOENT ... spawn wine ENOENT` |

The one call is `wine <release>/Pipe-Takeoff-Setup-0.0.1-x64.exe` with no display set: the
tool builds a small 32-bit program whose only job is to write the uninstaller, and has to
run it. On Windows it runs natively, so a Windows CI runner needs no Wine.

Traps, all **VERIFIED**:

1. A failed NSIS build **leaves a 145 KB file with the installer's name** in `release/`.
   Check the exit code, never the existence of the file.
2. electron-builder can download its own Wine (`toolsets: { wine: "1.0.1" }`, a Wine 11
   build). **It does not work**: `wine: failed to load .../x86_64-unix/ntdll.dll error
   c0000135`. The archive matches electron-builder's own checksum and simply contains no
   Windows DLL folders. Not usable; not pursued.
3. Ubuntu's Wine 9.0 aborts for every program with `free(): invalid pointer` (exit 134) when
   `/run/user/<uid>` does not exist. `mkdir -p /run/user/0 && chmod 700 /run/user/0` fixes it.
4. With only 64-bit Wine installed the build fails: `wine: failed to load
   \??\C:\windows\syswow64\ntdll.dll error c0000135`. The helper is a 32-bit program, so
   `wine32:i386` is required, and a Wine prefix created before that must be deleted.

### What comes out

**VERIFIED** `npm run package:win` in the clean copy, exit 0, three runs:

| Run | Wall time | Installer bytes | Zip bytes |
|---|---|---|---|
| 1 | 196.5 s | 102,458,641 | 141,766,100 |
| 2 | 200.2 s | 102,458,640 | 141,766,100 |
| 3 | 184.5 s | 102,458,636 | 141,766,100 |

Min 184.5 s, median 196.5 s (an earlier run with a slightly older configuration: 206.9 s).
The executable and `app.asar` are byte-identical across the three runs
(SHA-256 `9f12f0a0...894b` and `9ffa9015...1611`); the installer and the zip are not
(different hashes and a size differing by a few bytes: timestamps). So the *content* is
reproducible but the downloadable files are not bit-for-bit.

Artifacts of run 3, now in `spikes/electron-toolchain/release/`:

| File | Bytes | `file` says |
|---|---|---|
| `Pipe-Takeoff-Setup-0.0.1-x64.exe` | 102,458,636 | PE32 executable (GUI) Intel 80386, Nullsoft Installer self-extracting archive |
| `Pipe-Takeoff-0.0.1-win-x64.zip` | 141,766,100 | zip of the unpacked folder |
| `win-unpacked/Pipe Takeoff.exe` | 250,901,504 | PE32+ executable (GUI) x86-64 |
| `win-unpacked/resources/app.asar` | 259,866 | Electron ASAR archive |
| `win-unpacked/` in total | 324,622,139 (18 files) | |

SHA-256 of the installer: `39ce1fc1da7b8402116a3f9841b457b2ff1781da243005606618a2ca70cca64c`.

Where the time goes. **VERIFIED**, every run exit 0. The first run of each kind was made
earlier in the day and included a one-off download of a helper tool; the other runs were
made from the clean copy.

| Target built alone | Runs | Min | Median | Output |
|---|---|---|---|---|
| unpacked folder (`--win dir`) | 5 | 5.2 s | 5.4 s | 18 files, 324.6 MB |
| zip | 3 | 53.5 s | 54.6 s | 141,766,100 bytes |
| NSIS installer with `-c.compression=store` | 3 | 11.4 s | 11.6 s | 325,646,116 bytes |
| portable single exe | 3 | 128.4 s | 140.2 s | 102,360,625 bytes |
| NSIS installer + zip, default compression (`npm run package:win`) | 3 | 184.5 s | 196.5 s | see above |

The time is almost entirely compression of a 325 MB folder, once for the zip and once for
the installer. While iterating, `-c.compression=store` gives a working installer in 12 s at
three times the size.

### What is inside

**VERIFIED** with `7z l`, `npx asar list`, `wrestool`, `strings`
(`evidence/packaging/artifact-inspection.txt`).

The installer (7-Zip identifies it as `Nsis`, `NSIS-3 Unicode`) contains 8 files:
`$PLUGINSDIR/app-64.7z` (101,968,915 bytes, the application), `$R0/Uninstall Pipe Takeoff.exe`
(130,374 bytes), and six NSIS plug-in DLLs (`System`, `StdUtils`, `SpiderBanner`, `nsExec`,
`nsis7z`, `WinShell`).

`app-64.7z` holds 18 files and 2 folders, 324,622,139 bytes unpacked:

| File | Bytes |
|---|---|
| `Pipe Takeoff.exe` | 250,901,504 |
| `dxcompiler.dll` | 25,784,320 |
| `resources.pak` | 13,225,326 |
| `icudtl.dat` | 10,824,576 |
| `LICENSES.chromium.html` | 5,716,797 |
| `vk_swiftshader.dll` | 5,456,896 |
| `d3dcompiler_47.dll` | 4,753,864 |
| `ffmpeg.dll` | 3,098,112 |
| `vulkan-1.dll` | 957,440 |
| `chrome_200_percent.pak`, `chrome_100_percent.pak` | 927,818 and 568,479 |
| `v8_context_snapshot.bin`, `snapshot_blob.bin` | 753,600 and 374,568 |
| `locales/en-US.pak` | 592,299 |
| `electron_wer.dll` | 425,472 |
| `resources/app.asar` | 259,866 |
| `LICENSE.electron.txt`, `vk_swiftshader_icd.json` | 1,096 and 106 |

`app.asar` contains exactly: `dist/main/main.cjs`, `dist/preload/preload.cjs`,
`dist/renderer/index.html`, four files under `dist/renderer/assets/` (script, CSS, worker,
WebAssembly), and `package.json` with `scripts` and `devDependencies` stripped. No source
maps, no `node_modules`.

Two things had to be fixed to get there:

- **VERIFIED** With React listed under `dependencies`, `app.asar` was 8.6 MB and contained
  `node_modules/react`, `react-dom` and `scheduler`, although Vite had already bundled them
  into the page script. Moving every package to `devDependencies` brought it to 260 KB.
- `electronLanguages: [en-US]` drops 54 of the 55 locale files a stock Electron ships
  (**VERIFIED** by listing a stock Electron 45.8.1 Windows zip: 55 files, 51.2 MB; one file,
  0.59 MB, remains).

Resources, **VERIFIED**: the app executable, the installer and the uninstaller each carry
one icon group with the 7 sizes and a version resource. The app executable says
`CompanyName, FileDescription, ProductName, InternalName = Pipe Takeoff`, `FileVersion 0.0.1`,
`ProductVersion 0.0.1.0`; its manifest says `requestedExecutionLevel level="asInvoker"` and
`dpiAware true/pm`. The installer's manifest is also `asInvoker`.

### Does anything in the build phone home?

**VERIFIED** by inspection of the final artifacts:

- No `app-update.yml`, `latest*.yml`, `*.blockmap` or `elevate.exe` anywhere in `release/`.
- `electron-updater` is not a dependency and is not in `app.asar`.
- The only URLs inside the files of `app.asar`: `http://www.w3.org` (18, XML namespace
  strings inside React), `https://react.dev` (2, error-message links inside React),
  `https://example.invalid` (2, this spike's own "is remote fetch blocked" self-check).
- At run time: section 3, "Does the app talk to the network?".

The *build* does use the network, once: electron-builder downloads the Electron Windows zip
and its helper tools (7-Zip, NSIS 3.0.4.1, NSIS resources) from GitHub release pages, then
caches them (`~/.cache/electron` 270 MB, `~/.cache/electron-builder` about 50 MB).
That worked through the proxy with no extra setting.

- **VERIFIED** electron-builder's installer template stores **a full copy of the installer**
  (102 MB) in `%LOCALAPPDATA%\<package name>-updater\installer.exe` for an auto-updater that
  this app does not have, and its uninstaller does not remove it. `build/installer.nsh`
  deletes it at the end of the install and again on uninstall; under Wine the folder is
  gone after install and after uninstall.

### Fuses (switches burned into the executable)

**VERIFIED** `npx electron-fuses read --app "release/win-unpacked/Pipe Takeoff.exe"` on the
final Windows executable, patched from Linux:

```
Analyzing app: Pipe Takeoff.exe
Fuse Version: v1
  RunAsNode is Disabled
  EnableCookieEncryption is Disabled
  EnableNodeOptionsEnvironmentVariable is Disabled
  EnableNodeCliInspectArguments is Enabled
  EnableEmbeddedAsarIntegrityValidation is Disabled
  OnlyLoadAppFromAsar is Enabled
  LoadBrowserProcessSpecificV8Snapshot is Disabled
  GrantFileProtocolExtraPrivileges is Disabled
  undefined is Enabled
```

(A stock Electron 45.8.1 has `RunAsNode` and `EnableNodeOptionsEnvironmentVariable` enabled,
`OnlyLoadAppFromAsar` disabled and `GrantFileProtocolExtraPrivileges` enabled. The last line
is a fuse that `@electron/fuses` 1.8.0 has no name for.)

- **VERIFIED** on a packaged **Linux** build with the same fuses: the app starts, 13 of 13
  self-checks pass, the 5 UI tests pass (55 launches), and no network attempt is made.
- **VERIFIED** With `GrantFileProtocolExtraPrivileges` off, loading the page from `file://`
  fails in a packaged build (the window shows `chrome-error://chromewebdata/`). One more
  reason to load from `app://renderer`.
- `enableNodeCliInspectArguments` is left **on** because Playwright's Electron launcher
  cannot attach without it (section 4). Turning it off is possible if packaged-app tests use
  the debugging-port route instead.
- **UNVERIFIED**: `enableEmbeddedAsarIntegrityValidation` (Windows and macOS only; not set,
  because a wrong hash means the app refuses to start and it could not be exercised here).
  **UNVERIFIED**: that the patched executable starts on Windows at all.

### Before a real release

Observed here and easy to get wrong:

- The install folder is named after the package **`name`**, not the product name:
  `%LOCALAPPDATA%\Programs\pipe-takeoff-toolchain-spike\` (**VERIFIED** under Wine). Name the
  real package `pipe-takeoff`.
- The installer's file description is the package **`description`** (**VERIFIED**: it reads
  "Throwaway spike: Electron toolchain for Pipe Takeoff"). Write a presentable one.
- The user's settings folder is named after the product name: `%APPDATA%\Pipe Takeoff`
  (**VERIFIED** under Wine; it is kept on uninstall, as configured).
- The uninstall registry key is a GUID, `f514318d-6c1f-56cb-b4ad-9ce0f5320ce7`
  (**VERIFIED**). **UNVERIFIED** (read in electron-builder's source, not tested): it is
  derived from `appId`, so changing `appId` after the first release would make a new
  installer not recognise the old installation. Decide `appId` once.
- The installer is not code-signed. **UNVERIFIED**: on Windows an unsigned installer normally
  triggers a SmartScreen warning that the user has to click through, and some company PCs
  block unsigned programs entirely. The zip is the fallback for that case. Nobody has
  checked the user's PC.
- The installer carries its user-interface text in 26 languages by default.

## 8. Smoke run under Wine (question 7)

Time box: about 21 minutes (21:03 to 21:24 UTC), plus two short confirmation runs on the
final build. Wine 9.0 (Ubuntu `9.0~repack-4build3`) with 32-bit support, inside
`xvfb-run -a -s "-screen 0 1280x1024x24"`.

### Launching the app: does not work

**VERIFIED**, 9 of 9 attempts failed the same way:
`wine "release/win-unpacked/Pipe Takeoff.exe" --no-sandbox --disable-gpu`, also with
`--disable-gpu-compositing`, with `--in-process-gpu`, with hardware acceleration disabled in
the app, inside a Wine virtual desktop, with a combination of flags, with the final hardened
build, **and with an unmodified Electron 45.8.1 `electron.exe` running its default app**.

What happens (`evidence/wine/wine-smoke-*.json`):

- The GPU and renderer child processes start (460 MB and 665 MB resident).
- An X window titled "Pipe Takeoff", 1192 x 766, is created but stays
  `Map State: IsUnMapped`. A screenshot of the display is entirely black.
- The log prints `DevTools listening on ws://127.0.0.1:9333/...`, but the port never answers.
- Wine reports `err:virtual:virtual_setup_exception stack overflow 2112 bytes addr
  0x6fffffc80dfa`, and `ps` shows the browser's main thread as a zombie (`Zl CrBrowserMain`)
  with about 38 threads still alive. The address lies inside Wine's own
  `x86_64-windows/ntdll.dll`.

Because a stock Electron fails identically, this is Electron 45 against Wine 9.0, not
something in the app or its packaging. I stopped here, as instructed. **UNVERIFIED**:
the root cause, and whether a newer Wine would run it.

**Consequence: Wine is not a way to test this app. A real Windows machine is required.**

### The installer: works under Wine, with one Wine-only workaround

**VERIFIED** `scripts/wine-installer-check.sh` on the final installer, twice (fresh Wine
prefix and existing one), all checks passing:

- Silent install (`/S`): exit code 0 in 6 to 13 s.
- 19 files, 324,752,513 bytes in `C:\users\root\AppData\Local\Programs\pipe-takeoff-toolchain-spike\`.
- `Desktop\Pipe Takeoff.lnk` and `Start Menu\Programs\Pipe Takeoff.lnk` created.
- One key under `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall` with
  `DisplayName "Pipe Takeoff 0.0.1"`, `Publisher "Pipe Takeoff"`, `EstimatedSize 0x4d656` KB,
  `QuietUninstallString "...\Uninstall Pipe Takeoff.exe" /currentuser /S`.
  Nothing naming the app under `HKLM`.
- No stored copy of the installer.
- Silent uninstall: exit code 0; folder, both shortcuts and the registry key are gone; no
  registry line naming the app remains; the settings folder is kept.

Two things to know:

1. Run silently under plain Wine, the installer exits with code 2 and installs nothing. Run
   with its window, it shows "Pipe Takeoff is running. Click OK to close it"
   (`evidence/wine/installer-window-under-wine-false-running-dialog.png`), which is false.
   Cause, **VERIFIED**: the installer asks PowerShell whether the app is running, and Wine's
   `powershell.exe` stand-in exits 0 whatever it is asked (`powershell -C "exit 1"` returned
   0). Disabling the stand-in (`WINEDLLOVERRIDES=powershell.exe=d`) makes the installer
   fall back to its other check. This is a Wine artefact. **UNVERIFIED**: on a locked-down
   Windows PC where PowerShell is restricted, the same check could misbehave.
2. The uninstaller returns at once (it copies itself to a temporary folder and continues
   there). A script must wait a few seconds before checking the result.

## 9. Windows CI workflow (question 8)

`spikes/electron-toolchain/ci/windows-build.yml` is a **draft that has never been run**.
On `windows-latest` it would: check out, set up Node 22, cache the Electron and
electron-builder downloads, `npm ci`, `npx install-electron`, type-check, lint, unit tests,
build, fixtures, UI tests, icon, `npm run package:win`, print the fuses and the `app.asar`
listing, smoke-test the packaged `Pipe Takeoff.exe` with Playwright (with the 400 ms window
delay), install and uninstall silently with PowerShell checks, and upload the installer and
the zip.

Everything about it is **UNVERIFIED**. Expect to fix on the first run:

- the major versions of the GitHub actions (`@v4` written from memory; I could not query them);
- the cache paths (`%LOCALAPPDATA%\electron\Cache` and `...\electron-builder\Cache`, read in
  the installed packages' source);
- tests that create a symbolic link or kill a child process, and the Linux-only expectations
  of the start-up, flag and network tests;
- the Wine-only assumptions in the install check.

It parses as YAML (checked with two parsers). That is all that is known about it.

## 10. Everything that bit me (question 9)

Proxy and downloads:

1. Electron 45 has **no install script**. After `npm ci` there is no Electron binary; the
   first `require('electron')` downloads it. Run `npx install-electron` as its own step so a
   failed download is not mistaken for a failed test. (Read in the installed package:
   `scripts` is absent, `bin` has `install-electron`.)
2. The Electron download goes through `@electron/get` and uses the proxy only when
   `ELECTRON_GET_USE_PROXY=1` is set together with `HTTPS_PROXY`. Both are preset here. The
   download took 2.8 s; from cache 1.2 s. electron-builder 26.18.0 downloads through the same
   library, and that also worked unchanged.
3. The spellchecker's request to `redirector.gvt1.com` is refused by the proxy (403). It is
   not needed and was not retried.
4. `NODE_OPTIONS=--use-openssl-ca` is preset here; Electron prints
   `The NODE_OPTION --use-openssl-ca is not supported in Electron`. Playwright removes
   `NODE_OPTIONS` for the app it launches; scripts that spawn Electron or Wine themselves
   must do the same.

Caches (all outside the repository):

5. `~/.cache/electron` (both Electron zips, 270 MB), `~/.cache/electron-builder` (7-Zip, NSIS,
   and 219 MB of the unusable Wine bundle from one experiment), the npm cache. On Windows:
   `%LOCALAPPDATA%\electron\Cache` and `%LOCALAPPDATA%\electron-builder\Cache`
   (**UNVERIFIED**, read in source).

Root, sandbox, display:

6. As root Chromium refuses to start without `--no-sandbox`. Playwright adds the flag;
   anything else that starts Electron must add it. `app.enableSandbox()` is untestable as root.
7. No GPU flag is needed. `--use-angle=swiftshader` makes start-up about 200 ms slower.
8. `xvfb-run -a` leaves an `Xvfb` zombie entry (state `Z`, parent 1) for a few seconds after
   it exits; they disappear by themselves. Once it printed
   `xvfb-run: error: problem while cleaning up temporary directory`. Killing `xvfb-run` with
   `timeout` can leave the child running for a moment: always check `ps` afterwards.
9. Harmless noise on standard error: `Failed to connect to the bus` (no D-Bus), ALSA errors
   under Wine.

Tooling:

10. Vite's native config loader wants the package to be `"type": "module"` and imports of
    `.ts` files to carry the extension. With `"type": "module"`, main and preload must be
    emitted as `.cjs`.
11. `tsc -b` writes `*.tsbuildinfo` next to each tsconfig; they are now directed to `tmp/`.
12. Vitest 5 does not print the `console.log` of passing tests; benchmarks write JSON files.
13. ESM scripts cannot import the globally installed Playwright (`NODE_PATH` is ignored by
    `import`).
14. `electron-builder` rejects unknown configuration keys (`zip:`), copies production
    `dependencies` into the app, and names the install folder after the package name.
15. `asar extract-file <archive> package.json` writes the file into the current folder
    (read in the installed `@electron/asar` 3.4.1; caught before running it). In the
    project folder that would overwrite the project's own `package.json`. Extract into a
    scratch folder instead.

Wine:

16. Four separate obstacles before the installer builds (section 7), then the app does not
    run at all (section 8).
17. Wine writes its registry files only when its server exits; query the registry through
    `wine reg query` instead of reading the files.

The registry moved under my feet: TypeScript 7.1.2 was published at 21:07 UTC, in the middle
of this spike. An unpinned install made after that moment would have broken the lint step.
This is the practical argument for exact pins and `npm ci`.

## 11. Side effects on the shared machine

Things changed outside `spikes/electron-toolchain/`, all by this spike:

- `apt-get install --no-install-recommends wine wine64 7zip icoutils`: 36 packages.
- `dpkg --add-architecture i386` and `apt-get install --no-install-recommends wine32:i386`:
  105 new packages **and 74 already-installed packages upgraded** to current patch levels
  (libc6, openssl, libstdc++, systemd, dbus and others). Node, Python and Electron still
  worked afterwards; other agents' tools were not checked.
- `apt-get install --no-install-recommends x11-utils`: 2 packages.
- Created `/run/user/0` (mode 700) and `/root/.wine` (Wine's default prefix, used by
  electron-builder's one Wine call).
- Download caches under `/root/.cache/electron` and `/root/.cache/electron-builder`, and
  temporary folders that Wine and electron-builder made under `/tmp`.
- No project file outside the spike folder was modified. This spike committed nothing.
- Repository hygiene: a sample Windows path in `tests/unit/pathGuard.test.ts` used a personal
  first name as the user folder. It was replaced with `estimator` at 22:35 UTC. The
  checkpoint commit that the orchestrating session made before that still contains the old
  line, which matters because the repository is public.

## 12. Recommendations

1. **Pin exactly the versions in section 2 and install with `npm ci`.** TypeScript 6.0.3,
   not 7: typescript-eslint 8.76.0 throws on TypeScript 7.0.2 and 7.1.2.
2. **Use plain Vite 8.4.4 for the page and esbuild 0.28.2 for main and preload**, both
   emitting CommonJS for the Electron side. electron-vite 6.0.0 adds 48 packages and two
   wrong defaults for no measured gain (0.42 s against 0.49 s).
3. **Load the page from `app://renderer` through `protocol.handle`, with the policy as a
   response header.** `file://` passes only 12 of 13 checks and fails in a hardened build.
4. **Keep `'wasm-unsafe-eval'` in `script-src`** if any library uses WebAssembly; nothing
   else needs loosening (11 of 13 checks still pass without it, the two WebAssembly ones fail).
5. **Call `session.setSpellCheckerLanguages([])` at start-up and keep the network-sink test
   as a permanent gate for rule 4.** Without the call the app contacts a Google server.
6. **Serve drawings and tiles through a `protocol.handle` stream handler behind
   `pathGuard.ts`** (1.2 to 2.8 ms per 60 KB tile, exact ranges, +30 MB for a 300 MB file);
   use IPC for small data. Not `net.fetch('file://')`, not `registerSource`.
7. **Save project files with the atomic helper** (0 damaged in 240 kills against 44 of 120
   for a plain write), and treat its Windows behaviour as untested until it has run there.
8. **Keep every npm package in `devDependencies`** (app.asar 260 KB instead of 8.6 MB).
9. **Package with electron-builder 26.18.0 as configured**: one-click per-user NSIS,
   `asInvoker`, `publish: null`, `differentialPackage: false`, English locale only, the
   `installer.nsh` include, the four hardening fuses.
10. **Get a real Windows machine into the loop before promising anything.** Wine cannot run
    the app (9 of 9 failures). The draft GitHub Actions workflow is the cheapest route; it
    also removes the need for Wine, because NSIS runs natively there.
11. **If the installer must be built on Linux**, install `wine`, `wine64`, `wine32:i386`,
    create `/run/user/<uid>`, and check the exit code of the build.
12. **For packaged-app tests, keep the inspect fuse on and delay the first window by 400 ms
    under test** (0 hangs in 100 launches against 11 in 62 without), or turn the fuse off and
    use the debugging-port route (6 of 6).
13. **Before the first real release** set the package `name` to `pipe-takeoff`, write a real
    `description`, and fix `appId` for good.

## 13. What is not verified

- Anything on Windows: that the app starts; that the fuses, the custom schemes, the policy,
  workers and WebAssembly behave the same; start-up time; the installer on real Windows; the
  SmartScreen warning for an unsigned installer; the installer's PowerShell check on a
  locked-down PC; shortcuts and uninstall on real Windows.
- The atomic save against real antivirus, the search indexer, OneDrive or a network share;
  durability across power loss.
- Small-file write speed with real-time antivirus scanning.
- The spellchecker's behaviour on Windows, and therefore rule 4 on Windows.
- The unit and UI tests on Windows (symbolic links, process kills, path rules on NTFS).
- The CI workflow, entirely, including its action versions and cache paths.
- GPU rendering: every run here was software rendering.
- `protocol.registerSource` beyond what was measured; it is experimental.
- Why Electron 45 fails under Wine 9.0, and whether another Wine version would work.
- Why `electron.launch()` hangs on packaged builds; only the cure was measured.
- A development server with hot reload, for either build setup.
- Whether memory grown during range workloads is released after garbage collection.
- `enableEmbeddedAsarIntegrityValidation`.
- That `appId` determines the uninstall key (read in source only).
- Playwright 1.66.0, Electron 45.8.0 or 44.x, and TypeScript 5.9.3 with the UI tests.

## Appendix: where the evidence is

All paths are under `spikes/electron-toolchain/evidence/`.

| Folder | Contents |
|---|---|
| `e2e-run1/` | Result JSON of run A: start-up, flags, traversal, ranges, benchmarks, kill tests, network silence |
| `e2e-run2-clean-copy/` | The same for run B, plus exit codes and times of every step from the clean copy, the full test output and two screenshots |
| `e2e-run3-final-gate/` | The same for run C: exit codes and times of the final gate in the working folder, test output, result JSON |
| `packaging/` | The three timed packaging runs, the artifact inspection, and the logs of each failed installer build |
| `wine/` | Wine smoke results for the app (JSON), the installer check output, the screenshot of the false dialog |
| `packaged-linux/` | Packaged-build tests: with and without the delay, inspect fuse off, debugging-port attach |
| `bundler-comparison/` | Build outputs of both setups and the UI test run against the electron-vite build |
| `typescript-7.1.2-experiment.txt` | The TypeScript 7.1.2 run |

One thing in the evidence was edited after the fact: in the process listings of
`wine/wine-smoke-*.json`, the line for the shell that started the test was removed (it was
listed only because its own command text mentioned an `.exe`). Nothing else was changed.
