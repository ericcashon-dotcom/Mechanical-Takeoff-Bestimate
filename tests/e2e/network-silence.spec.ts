/**
 * Project rule 4: the program never talks to the network.
 *
 * Method (from the toolchain spike): every request Chromium or Electron makes is forced
 * through `--proxy-server`, and the "proxy" is a sink that only writes down what was asked
 * for and refuses it. Anything on the list is a request the program tried to make.
 *
 *  1. The program is started directly, not through Playwright (which adds
 *     --disable-background-networking and the like, and would hide exactly what we look
 *     for), and left alone for a while.
 *  2. The program is driven through start-up and a create-project round trip.
 *  3. Controls: the same sink does see a request when one is made, both from a bare
 *     Electron started the direct way and from inside the program's own process.
 *
 * Electron only: the browser backend is not the product.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { startNetworkSink } from '../../scripts/network-sink.mjs';
import { repoRoot, tmpDir } from '../../scripts/paths.mjs';
import { bareElectronBinary, createProject, electronBinary, electronCommand, electronEnv, expect, rootArgs, test } from './support/fixtures';
import type { StoragePaths } from './support/fixtures';

const IDLE_SECONDS = 15;
const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];

function scratchStorage(): StoragePaths {
  const base = path.join(tmpDir, 'e2e');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'net-'));
  const userDataDir = path.join(root, 'user-data');
  return { root, userDataDir, libraryDir: path.join(root, 'library'), cacheDir: path.join(root, 'cache'), logFile: path.join(userDataDir, 'logs', 'main.log') };
}

/** Starts Electron directly with every request sent to a sink; returns what the sink saw. */
async function runDirect(binary: string, args: (storage: StoragePaths, port: number) => string[], seconds: number | 'until-exit'): Promise<{ attempts: string[]; log: string }> {
  const sink = await startNetworkSink();
  const storage = scratchStorage();
  const env = electronEnv(storage);
  // The machine's own proxy settings must not compete with the sink.
  for (const name of PROXY_VARIABLES) delete env[name];
  const child = spawn(binary, [...args(storage, sink.port), ...rootArgs()], { cwd: repoRoot, env, stdio: 'ignore' });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  if (seconds === 'until-exit') {
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 60_000))]);
  } else {
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
  child.kill();
  await exited;
  await sink.close();
  const log = fs.existsSync(storage.logFile) ? fs.readFileSync(storage.logFile, 'utf8') : '';
  fs.rmSync(storage.root, { recursive: true, force: true });
  return { attempts: sink.attempts, log };
}

test.describe('network silence', () => {
  test.beforeEach(({ app }) => {
    test.skip(app.kind !== 'electron', 'the Electron program is the product; the browser backend is served over HTTP by the test itself');
  });

  test(`started directly and left alone for ${String(IDLE_SECONDS)} s, the program makes no network request`, async () => {
    // Without the test switch: exactly what a user starts.
    const { attempts, log } = await runDirect(electronBinary(), (storage, port) => [...electronCommand(storage, [`--proxy-server=127.0.0.1:${String(port)}`], false).args], IDLE_SECONDS);
    // The program did start: otherwise an empty list would prove nothing.
    expect(log).toContain('Pipe Takeoff');
    expect(log).toContain('projects folder:');
    expect(attempts).toEqual([]);
  });

  test('control: a bare Electron started the same way does reach the sink', async () => {
    const controlMain = path.join(repoRoot, 'tests', 'e2e', 'support', 'control-main.cjs');
    // Always this checkout's own Electron: a packaged program loads nothing but its own app.asar
    // (the onlyLoadAppFromAsar fuse), so it cannot be made to run the control script.
    const { attempts } = await runDirect(bareElectronBinary(), (storage, port) => [controlMain, `--user-data-dir=${storage.userDataDir}`, `--proxy-server=127.0.0.1:${String(port)}`], 'until-exit');
    expect(attempts.join('\n')).toContain('ptk-control.invalid');
  });
});

test.describe('network silence while the program is used', () => {
  let sink: Awaited<ReturnType<typeof startNetworkSink>>;

  test.beforeAll(async () => {
    sink = await startNetworkSink();
  });
  test.afterAll(async () => {
    await sink.close();
  });

  test('start-up and a create-project round trip make no network request', async ({ app }) => {
    test.skip(app.kind !== 'electron', 'the Electron program is the product');
    // Start again with every request sent to the sink.
    await app.relaunch({ args: [`--proxy-server=127.0.0.1:${String(sink.port)}`] });
    const { page } = app;
    await expect(page.getByTestId('home-empty')).toBeVisible();
    await createProject(app, 'Quiet Project', 'Q-1');
    await page.getByTestId('back-to-projects').click();
    await expect(page.getByTestId('project-card')).toHaveCount(1);
    // A focused text box with misspelt words is what wakes a spellchecker up.
    await page.getByTestId('home-new-project').click();
    await page.getByTestId('new-project-name').fill('Thiss sentense has speling erors');
    await page.waitForTimeout(5000);
    await page.keyboard.press('Escape');
    expect(sink.attempts).toEqual([]);

    // Control: a request made inside this very process does reach the sink. It is made in a
    // separate in-memory session, because the program's own session cancels it (see the
    // security spec) before it could reach any proxy.
    const electronApp = app.electronApp;
    if (electronApp === null) throw new Error('no Electron application');
    await electronApp.evaluate(async ({ session }) => {
      try {
        await session.fromPartition('ptk-network-control').fetch('http://ptk-control.invalid/ping');
      } catch {
        // refused by the sink
      }
    });
    expect(sink.attempts.join('\n')).toContain('ptk-control.invalid');
  });
});
