import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { startNetworkSink } from '../../scripts/network-sink.mjs';
import { APP_ROOT, freshDir, launchApp, saveResult } from './helpers';

const electronPath = createRequire(import.meta.url)('electron') as string;

/**
 * Project rule 4: "The app never talks to the network."
 *
 * Method: every request Chromium/Electron makes is forced through --proxy-server, and the
 * "proxy" is a sink that only writes down what was asked for. Anything in the list is a
 * phone-home. The app is started directly (not through Playwright), because Playwright adds
 * --disable-background-networking and friends, which would hide exactly what we look for.
 */
async function runDirect(seconds: number, extraEnv: Record<string, string>): Promise<string[]> {
  const sink = await startNetworkSink();
  const userData = freshDir('userdata');
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
  for (const k of ['NODE_OPTIONS', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']) delete env[k];
  // PT_E2E_EXECUTABLE: observe a PACKAGED build (electron-builder output) instead of `electron .`.
  const packagedExe = process.env.PT_E2E_EXECUTABLE;
  const args = [...(packagedExe ? [] : ['.']), `--user-data-dir=${userData}`, `--proxy-server=127.0.0.1:${sink.port}`];
  if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox');
  const child = spawn(packagedExe ?? electronPath, args, { cwd: APP_ROOT, env, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await exited;
  await sink.close();
  fs.rmSync(userData, { recursive: true, force: true });
  return sink.attempts;
}

test('the app makes no network request at all (15 s after start, idle)', async () => {
  const attempts = await runDirect(15, {});
  saveResult('network-silence-idle', { seconds: 15, attempts });
  expect(attempts).toEqual([]);
});

test('the app makes no network request while being used (proxy sink + Playwright)', async () => {
  const sink = await startNetworkSink();
  const launched = await launchApp({ mode: 'app', args: [`--proxy-server=127.0.0.1:${sink.port}`] });
  try {
    const { page } = launched;
    for (let i = 0; i < 5; i++) await page.getByTestId('count-button').click();
    // A focused, editable text field is what wakes the spellchecker up.
    await page.evaluate(() => {
      const input = document.createElement('textarea');
      input.setAttribute('data-testid', 'scratch');
      input.spellcheck = true;
      document.body.appendChild(input);
    });
    await page.getByTestId('scratch').click();
    await page.keyboard.type('Thiss sentense has speling erors. 12 ft 6 in of pipe.');
    await page.waitForTimeout(5000);
  } finally {
    await launched.close();
    await sink.close();
  }
  saveResult('network-silence-in-use', { attempts: sink.attempts });
  expect(sink.attempts).toEqual([]);
});

test('control: with the spellchecker left alone the sink DOES see a request (so the sink works)', async () => {
  const attempts = await runDirect(10, { PT_TEST_KEEP_SPELLCHECK: '1' });
  saveResult('network-silence-control', { platform: process.platform, attempts });
  console.log('control saw:', JSON.stringify(attempts));
  // On Linux Chromium fetches hunspell dictionaries. Windows uses the OS spellchecker for most
  // languages, so the control may legitimately see nothing there; it is recorded either way.
  test.skip(process.platform !== 'linux', 'the dictionary download is a Linux/Windows-hunspell behaviour');
  expect(attempts.join('\n')).toContain('redirector.gvt1.com');
});
