import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { APP_ROOT, freshDir, launchApp, readChecks, round, saveResult, stats } from './helpers';

const electronPath = createRequire(import.meta.url)('electron') as string;

interface Variant {
  readonly name: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

// Playwright adds --no-sandbox on Linux by itself, so every variant below runs with it.
const VARIANTS: Variant[] = [
  { name: 'default (no GPU flags)', args: [] },
  { name: '--disable-gpu', args: ['--disable-gpu'] },
  { name: '--disable-gpu --disable-software-rasterizer', args: ['--disable-gpu', '--disable-software-rasterizer'] },
  { name: '--use-gl=angle --use-angle=swiftshader', args: ['--use-gl=angle', '--use-angle=swiftshader'] },
  { name: '--disable-gpu-compositing', args: ['--disable-gpu-compositing'] },
  { name: 'app.disableHardwareAcceleration()', args: [], env: { PT_DISABLE_HW_ACCEL: '1' } },
];

/** Chromium log lines look like "[pid:MMDD/HHMMSS.micro:ERROR:file.cc:123] message". */
function errorLines(stderr: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of stderr.split('\n')) {
    const m = /:(ERROR|FATAL):([^\]]+)\]\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = `${m[1] ?? ''} ${(m[2] ?? '').replace(/:\d+$/, '')}: ${(m[3] ?? '').slice(0, 90)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

test('which command-line flags are needed here; canvas works in every variant', async () => {
  const RUNS = 3;
  const report: unknown[] = [];
  for (const variant of VARIANTS) {
    const ready: number[] = [];
    let failed = 0;
    let gpu: unknown = null;
    let hwAccel: unknown = null;
    let failedChecks: string[] = [];
    let errors: Record<string, number> = {};
    for (let i = 0; i < RUNS; i++) {
      try {
        const launched = await launchApp({ mode: 'app', args: variant.args, env: variant.env });
        failedChecks = (await readChecks(launched.page)).filter((c) => !c.ok).map((c) => c.name);
        if (failedChecks.length) failed++;
        ready.push(launched.timings.readyMs);
        gpu = await launched.app.evaluate(({ app }) => app.getGPUFeatureStatus());
        hwAccel = await launched.app.evaluate(({ app }) => app.isHardwareAccelerationEnabled());
        await launched.page.waitForTimeout(300); // let late GPU-process messages arrive
        await launched.close();
        errors = errorLines(launched.stderr());
      } catch (err) {
        failed++;
        errors = { [`LAUNCH FAILED: ${String(err).split('\n')[0] ?? ''}`]: 1 };
      }
    }
    const s = ready.length ? stats(ready) : null;
    report.push({
      variant: variant.name,
      launches: RUNS,
      failed,
      failedChecks,
      uiReadyMs: s ? { min: round(s.min, 0), median: round(s.median, 0) } : null,
      hardwareAccelerationEnabled: hwAccel,
      gpuFeatureStatus: gpu,
      stderrErrorLinesLastRun: errors,
    });
  }
  saveResult('flags', report);
  console.log(JSON.stringify(report, null, 1));
  for (const row of report as { variant: string; failed: number }[]) expect(row.failed, row.variant).toBe(0);
});

test('app.enableSandbox() cannot be combined with --no-sandbox (so not usable when tests run as root)', async () => {
  test.skip(process.platform !== 'linux' || process.getuid?.() !== 0, 'only meaningful as root on Linux');
  const outcome = await launchApp({ mode: 'app', env: { PT_ENABLE_APP_SANDBOX: '1' }, windowTimeoutMs: 8000 }).then(
    async (launched) => {
      await launched.close();
      return 'started';
    },
    (err: Error) => err.message,
  );
  saveResult('flags-enable-sandbox', { outcome });
  console.log(outcome.slice(0, 700));
  expect(outcome).toContain('Timeout');
  expect(outcome).toContain('Network service crashed');
});

test('what happens WITHOUT --no-sandbox as root, and WITHOUT a display', () => {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const run = (args: string[], extraEnv: Record<string, string | undefined>): { status: number | null; signal: string | null; lastLines: string } => {
    const merged: NodeJS.ProcessEnv = { ...env, ...extraEnv };
    for (const [k, v] of Object.entries(extraEnv)) if (v === undefined) delete merged[k];
    const r = spawnSync(electronPath, ['.', `--user-data-dir=${freshDir('userdata')}`, ...args], { cwd: APP_ROOT, env: merged, encoding: 'utf8', timeout: 20_000 });
    const text = `${r.stdout}${r.stderr}`.trim().split('\n').slice(-3).join(' | ');
    return { status: r.status, signal: r.signal, lastLines: text.slice(0, 400) };
  };
  const isRoot = process.getuid?.() === 0;
  const noSandboxFlag = run([], {});
  const noDisplay = run(['--no-sandbox'], { DISPLAY: undefined, WAYLAND_DISPLAY: undefined });
  const result = { isRoot, withoutNoSandbox: noSandboxFlag, withoutDisplay: noDisplay };
  saveResult('flags-negative', result);
  console.log(JSON.stringify(result, null, 1));
  if (isRoot) {
    expect(noSandboxFlag.status).not.toBe(0);
    expect(noSandboxFlag.lastLines).toContain('no-sandbox');
  }
  expect(noDisplay.status === 0).toBe(false);
});
