/**
 * Gate check: the shell's start-up self-checks with `ptk:` in the policy
 * (docs/PLAN.md "Gate before 1b"; docs/ARCHITECTURE.md section 15).
 *
 * The 13 self-checks of the toolchain spike (docs/spikes/electron-toolchain.md section 3)
 * were run there with the spike's own scheme names. Here they run from app://renderer inside
 * the program's real main process and policy, and with them what the spike left open:
 * `eval` inside a worker, `eval` and `new Function` inside the NESTED parse worker
 * (ARCHITECTURE 8.1), and reading a project file over ptk:// from the page, from a worker
 * and in an image element.
 */
import { buildCsp } from '../../src/shared/csp';
import { attach, expect, record, test, versions } from './support/gateFixtures';

test('the start-up self-checks pass inside the pinned Electron, with ptk: in the policy', async ({ app }) => {
  const gate = await attach(app);
  const running = await versions(app);
  await gate.open('index.html');
  const source = gate.source('quick-letter.pdf');
  const thumb = gate.thumb();
  const checks = await gate.page.evaluate(([u, t]) => window.gate?.selfChecks(u, t), [source, thumb] as const);
  const header = await gate.page.evaluate(async () => (await fetch(location.href)).headers.get('Content-Security-Policy'));
  const requests = await gate.takeRequests();
  const schemes = [...new Set(requests.map((r) => r.url.split(':')[0] ?? ''))].sort();
  const log = app.readLog();
  const blocked = log.split('\n').filter((line) => line.includes('blocked request to'));

  const passed = (checks ?? []).filter((c) => c.ok).length;
  record(
    'shell-selfchecks',
    [
      `Electron ${running.electron}, Chromium ${running.chrome}, page ${await gate.page.evaluate(() => location.href)}`,
      `${String(passed)} of ${String(checks?.length ?? 0)} self-checks pass`,
      ...(checks ?? []).map((c) => `${c.ok ? 'pass' : 'FAIL'}  ${c.name}: ${c.detail}`),
      `policy header on the page equals src/shared/csp.ts: ${String(header === buildCsp({ forHeader: true }))}`,
      `schemes of every request main saw complete or fail: ${schemes.join(', ')}; requests main cancelled and logged: ${String(blocked.length)}`,
    ],
    { running, checks, header, schemes, blocked, requests: requests.length },
  );

  expect(running.electron).toBe('45.8.1');
  expect(running.chrome.split('.')[0]).toBe('156');
  expect(header).toBe(buildCsp({ forHeader: true }));
  expect(checks?.length).toBe(24);
  // The inline script of the page was refused by the policy, and Chromium said so.
  expect(app.consoleLines.some((line) => /inline script/i.test(line) && /Content Security Policy/i.test(line))).toBe(true);
  for (const c of checks ?? []) expect(c.ok, `${c.name}: ${c.detail}`).toBe(true);
  // Nothing but the program's own schemes was ever requested: the policy stopped the probes
  // to https: and file: inside the page, before main's lock-down had to.
  expect(schemes.filter((s) => !['app', 'ptk', 'blob', 'data', 'devtools'].includes(s))).toEqual([]);
});
