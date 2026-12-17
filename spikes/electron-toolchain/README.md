# Electron toolchain spike

Throwaway code that answers one question with measurements: which Electron build,
test and packaging toolchain should Pipe Takeoff use, and what breaks.

The findings, numbers and recommendations are in
[`docs/spikes/electron-toolchain.md`](../../docs/spikes/electron-toolchain.md).
This file only says how to reproduce them.

Everything below was run on 2026-12-17 in the Linux build container (Ubuntu 24.04,
4 CPUs, 15 GB, no GPU, running as root) from a clean copy of this folder (no
`node_modules`, `dist`, `release` or `tmp`). **Nothing here has been run on Windows.**

## What you need

| Need | Version used | For |
|---|---|---|
| Node.js | 22.23.5 (22.12 or newer is required by Electron 45 and Vitest 5) | everything |
| npm | 10.9.9 | everything |
| `xvfb-run` | Ubuntu package `xvfb` | every command that starts Electron |
| Wine 9.0 with 32-bit support | Ubuntu `wine`, `wine64`, `wine32:i386` | only the NSIS installer build on Linux |
| `7z`, `wrestool`, `file` | Ubuntu `7zip`, `icoutils` | only for looking inside the artifacts |
| `xwininfo`, `import`, `identify` | Ubuntu `x11-utils`; ImageMagick 6 (was already installed here) | only `scripts/wine-smoke.mjs` |

Setting up Wine on Ubuntu 24.04 (as root). These are the commands that were run here; note
that installing `wine32:i386` also upgraded 74 already-installed system packages:

```bash
apt-get update
apt-get install -y --no-install-recommends wine wine64 7zip icoutils
dpkg --add-architecture i386
apt-get update
apt-get install -y --no-install-recommends wine32:i386
apt-get install -y --no-install-recommends x11-utils
mkdir -p /run/user/$(id -u) && chmod 700 /run/user/$(id -u)   # Wine 9.0 aborts without this folder
rm -rf ~/.wine    # only if a Wine prefix was created before wine32 was installed
```

Outbound HTTPS goes through the container's proxy. The environment already sets
`HTTPS_PROXY`, `ELECTRON_GET_USE_PROXY=1` and `NODE_EXTRA_CA_CERTS`; nothing extra was
needed. Never run `playwright install`: the tests drive Electron, not a browser.

## Build and test from a clean checkout

Run from `spikes/electron-toolchain/`. Times are wall-clock from the clean-copy run with
warm download caches; every command exited 0.

```bash
npm ci                         # 407 packages, exact versions from package-lock.json   (3 s)
npx install-electron           # Electron 45 has no postinstall: fetch the binary now  (1 s)
npm run typecheck              # tsc -b over three tsconfig projects                   (2 s)
npm run lint                   # eslint with type-aware rules                          (5 s)
npm test                       # vitest: 48 unit tests incl. kill-during-save tests    (35 s)
npm run build                  # esbuild (main, preload) + vite (renderer) -> dist/    (0.6 s)
npm run fixtures               # 300 PNG tiles + one 300 MB file -> tmp/fixtures/      (1.5 s)
xvfb-run -a npm run test:e2e   # 30 Playwright tests against the built app             (2 min)
```

`npm run test:e2e` needs `npm run build` and `npm run fixtures` first. It prints the
benchmark tables and writes the raw numbers to `tmp/results/*.json`.

Useful single runs:

```bash
xvfb-run -a npx playwright test tests/e2e/app.spec.ts        # window, click, dialog stub, canvas (9 s)
xvfb-run -a npx playwright test tests/e2e/startup.spec.ts    # 10 launches, start-up times
xvfb-run -a npx playwright test tests/e2e/localfiles.spec.ts # custom scheme: traversal, Range, speed
xvfb-run -a npx playwright test tests/e2e/network-silence.spec.ts
```

## Package for Windows (from Linux)

```bash
npm run icon          # writes build/icon.ico (7 sizes) and build/icon.png; the output is deterministic
npm run package:win   # electron-builder --win --x64: NSIS installer + zip -> release/   (3.1 to 3.3 min)
```

Result in `release/`:

| File | Size |
|---|---|
| `Pipe-Takeoff-Setup-0.0.1-x64.exe` (one-click per-user NSIS installer) | 102,458,636 bytes |
| `Pipe-Takeoff-0.0.1-win-x64.zip` (the unpacked app, zipped) | 141,766,100 bytes |
| `win-unpacked/` (18 files; `Pipe Takeoff.exe` is 250,901,504 bytes) | 324,622,139 bytes |

The installer step needs Wine on Linux (it runs one 32-bit Windows program once to write
the uninstaller). Without Wine the command fails after about 2 min 40 s with
`spawn wine ENOENT` **and still leaves a 145 KB file with the installer's name**: check the
exit code, not whether the file exists. These need no Wine:

```bash
npx electron-builder --win dir --x64 --config electron-builder.yml        # unpacked folder only (5 s)
npx electron-builder --win zip --x64 --config electron-builder.yml        # zip (55 s)
npx electron-builder --win portable --x64 --config electron-builder.yml   # single-file portable exe (2.3 min)
```

For a quick installer while iterating (this one does need Wine on Linux):

```bash
npx electron-builder --win nsis --x64 --config electron-builder.yml -c.compression=store   # 12 s, 326 MB
```

Look inside the result:

```bash
file release/Pipe-Takeoff-Setup-0.0.1-x64.exe "release/win-unpacked/Pipe Takeoff.exe"
7z l release/Pipe-Takeoff-Setup-0.0.1-x64.exe
npx asar list release/win-unpacked/resources/app.asar
npx electron-fuses read --app "release/win-unpacked/Pipe Takeoff.exe"
```

## Test a packaged build

The Windows build cannot be started on Linux (see below), so the packaged-app test was
run against a Linux build made from the same configuration:

```bash
npx electron-builder --linux dir --x64 --config electron-builder.yml -c.directories.output=tmp/release-linux
PT_E2E_EXECUTABLE="$PWD/tmp/release-linux/linux-unpacked/pipe-takeoff-toolchain-spike" \
PT_TEST_DELAY_WINDOW_MS=400 \
  xvfb-run -a npx playwright test tests/e2e/app.spec.ts -g 'loaded via "app"'
```

`PT_TEST_DELAY_WINDOW_MS=400` is required for packaged builds: without it
`electron.launch()` hung in 5 of 49 launches (stock fuses) and 6 of 13 (hardened fuses);
with it, 0 of 100.

A build with the `enableNodeCliInspectArguments` fuse turned off cannot be driven by
Playwright's Electron launcher at all (3 of 3 launches timed out). It can still be driven
through the browser debugging port, without access to the main process (6 of 6 worked):

```bash
npx electron-builder --linux dir --x64 --config electron-builder.yml \
  -c.directories.output=tmp/release-linux-noinspect -c.electronFuses.enableNodeCliInspectArguments=false
xvfb-run -a node scripts/cdp-attach.mjs tmp/release-linux-noinspect/linux-unpacked/pipe-takeoff-toolchain-spike
```

## Wine checks (optional, Linux only, prove nothing about Windows)

```bash
# Installer: silent install, list files/shortcuts/registry, silent uninstall, list leftovers.
scripts/wine-installer-check.sh                      # all checks pass, about half a minute

# App: start the unpacked Windows build and look at it. EXPECTED TO FAIL: Electron 45 does
# not come up under Wine 9.0 (window never shown, screenshot black). The script records why.
xvfb-run -a -s "-screen 0 1280x1024x24" node scripts/wine-smoke.mjs unpacked "release/win-unpacked/Pipe Takeoff.exe"
```

Both use the Wine prefix `tmp/wineprefix` (override with `WINEPREFIX`) and stop the Wine
server when they finish.

## Windows CI (draft, never run)

`ci/windows-build.yml` is a GitHub Actions workflow for `windows-latest` that runs all of
the above natively (no Wine, no Xvfb), smoke-tests the packaged app, installs and
uninstalls the installer silently, and uploads the installer. To use it, copy it to
`.github/workflows/` in the repository root. It has not been executed anywhere.

## Bundler comparison (optional)

`alt-electron-vite/` builds the same sources with electron-vite 6.0.0 instead of
vite + esbuild:

```bash
(cd alt-electron-vite && npm ci && npx electron-vite build)
PT_E2E_APP_DIR=alt-electron-vite xvfb-run -a npx playwright test tests/e2e/app.spec.ts   # 17 pass
```

## Switches

All are environment variables read by the spike app (`src/main/main.ts`) or by the tests.
None of them is meant to exist in the product, except the idea behind the last one.

| Variable | Effect |
|---|---|
| `PT_RENDERER_MODE` | How the page is loaded: `app` (default; `protocol.handle` on `app://renderer`), `file` (`file://`), `source` (`protocol.registerSource`, experimental) |
| `PT_FILES_ROOT` | Folder served read-only on `ptfile://` and `ptsrc://` and through IPC |
| `PT_WRITE_ROOT` | Folder the IPC write and save calls may write below |
| `PT_TEST_CSP_NO_WASM=1` | Control: drops `'wasm-unsafe-eval'` from the CSP header |
| `PT_TEST_KEEP_SPELLCHECK=1` | Control: leaves the spellchecker alone (it then tries to download a dictionary) |
| `PT_ENABLE_APP_SANDBOX=1` | Calls `app.enableSandbox()` (cannot work as root) |
| `PT_DISABLE_HW_ACCEL=1` | Calls `app.disableHardwareAcceleration()` |
| `PT_TEST_DELAY_WINDOW_MS` | Waits before creating the first window (0 to 5000 ms); needed when Playwright drives a packaged build |
| `PT_E2E_EXECUTABLE` | Tests launch this packaged executable instead of `electron .` |
| `PT_E2E_APP_DIR` | Tests launch the app in this folder (default `.`) |
| `WINE_SMOKE_WAIT_MS`, `WINE_SMOKE_VIRTUAL_DESKTOP` | Options of `scripts/wine-smoke.mjs` |

## What is where

| Path | What |
|---|---|
| `package.json`, `package-lock.json`, `.npmrc` | Exact pins (every package is a devDependency: nothing is installed at run time) |
| `electron-builder.yml`, `build/installer.nsh`, `build/icon.*` | Packaging configuration worth keeping |
| `vite.config.ts`, `scripts/build-main.mjs` | Renderer build; main and preload build |
| `tsconfig*.json`, `eslint.config.mjs`, `vitest.config.ts`, `playwright.config.ts` | Tool configuration |
| `src/shared/csp.ts` | The one definition of the Content-Security-Policy |
| `src/main/pathGuard.ts`, `src/main/localFiles.ts` | Path validation and the Range-capable local file server |
| `src/main/atomicSave.ts` | Crash-safe save helper |
| `src/main/main.ts`, `src/preload/preload.ts`, `src/renderer/` | The minimal app with its 13 self-checks |
| `tests/unit/`, `tests/e2e/` | Vitest and Playwright tests, including the benchmarks |
| `scripts/` | Fixture and icon generators, network sink, debugging-port attach helper, Wine helpers |
| `ci/windows-build.yml` | Draft Windows workflow |
| `alt-electron-vite/` | The electron-vite variant, for comparison only |
| `evidence/` | Raw result files behind the report (JSON, logs, three screenshots) |
| `dist/`, `release/`, `tmp/`, `node_modules/` | Generated; git-ignored |

## Cleaning up

```bash
rm -rf dist release tmp node_modules alt-electron-vite/node_modules alt-electron-vite/dist
```

Downloads are cached outside this folder in `~/.cache/electron` (270 MB) and
`~/.cache/electron-builder` (about 50 MB without the unused Wine bundle).
