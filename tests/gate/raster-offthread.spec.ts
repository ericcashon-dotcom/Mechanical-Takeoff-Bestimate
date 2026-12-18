/**
 * Gate check: the worker set-up off the UI thread [PR Q4] inside the pinned Electron
 * (docs/PLAN.md "Gate before 1b"; docs/ARCHITECTURE.md 8.1, first VERIFIED item).
 *
 * The raster spike's experiment (spikes/pdf-raster/exp/q04-offthread.cjs): the same work,
 * open + 256 px thumbnail + 2048 px overview + the whole page tiled at 300 DPI, in two
 * set-ups, three runs each, while the page's main thread is watched (Long Tasks API,
 * animation-frame gaps, 10 ms timer lag):
 *
 *   w1     the whole pdf.js display layer inside our own module worker, on OffscreenCanvas,
 *          with its parse worker nested in it: the design;
 *   main   pdf.js on the page's main thread: the comparison.
 *
 * The spike's third set-up, pdf.js's own renderer worker, is not repeated: the design does
 * not use it, and `pdf.renderer.mjs` is not shipped (8.10).
 *
 * Passes when (a) the design's output is the same picture as the comparison's, pixel for
 * pixel, and (b) the middle one of the three `w1` runs of every fixture has no long task
 * on the UI thread, which is what the spike reported (0 / 0, with one 65 to 74 ms task in
 * the first run). The build machine is shared: the idle baseline is recorded beside the
 * runs so that a reader can tell machine noise from the work.
 */
import crypto from 'node:crypto';
import type { MonitorResult, OffThreadResult } from './page/protocol';
import { attach, expect, median, record, test } from './support/gateFixtures';

const FIXTURES = ['plan-arch-e-g4.pdf', 'plan-arch-e-400dpi-jpeg.pdf', 'vector-cad.pdf'];
const REPS = 3;

interface Run {
  readonly monitor: MonitorResult;
  readonly work: Omit<OffThreadResult, 'overview' | 'corner'>;
  readonly overviewHash: string | null;
  readonly cornerHash: string | null;
  readonly cornerDark: number | null;
}

function differing(a: Buffer, b: Buffer): number {
  if (a.length !== b.length) return -1;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

test('Q4: with pdf.js inside our worker the UI thread stays free, and the picture is the same', async ({ app }) => {
  const gate = await attach(app);
  const monitorStart = (): Promise<void> => gate.page.evaluate(() => window.gate?.monitorStart());
  const monitorStop = (): Promise<MonitorResult> => gate.page.evaluate(() => window.gate?.monitorStop()) as Promise<MonitorResult>;

  const idle: MonitorResult[] = [];
  for (let rep = 0; rep < REPS; rep++) {
    await gate.open('index.html');
    await monitorStart();
    await gate.page.waitForTimeout(3000);
    idle.push(await monitorStop());
  }

  const runs: Record<string, Run[]> = {};
  const reference: Record<string, { overview: Buffer; corner: Buffer }> = {};
  const versusMain: Record<string, { overview: number; corner: number }> = {};
  for (const name of FIXTURES) {
    for (const mode of ['main', 'w1'] as const) {
      const key = `${name} ${mode}`;
      runs[key] = [];
      for (let rep = 0; rep < REPS; rep++) {
        // A fresh page for every run, as the spike used a fresh browser.
        await gate.open('index.html');
        if (mode === 'w1') await gate.startWorker('w1');
        const url = gate.source(name);
        await monitorStart();
        const r = await gate.call(mode, 'offThread', { url, grab: rep === 0 });
        const monitor = await monitorStop();
        let overviewHash: string | null = null;
        let cornerHash: string | null = null;
        let cornerDark: number | null = null;
        if (r.overview !== null && r.corner !== null) {
          const overview = Buffer.from(r.overview[2], 'base64');
          const corner = Buffer.from(r.corner[2], 'base64');
          overviewHash = crypto.createHash('sha1').update(overview).digest('hex').slice(0, 12);
          cornerHash = crypto.createHash('sha1').update(corner).digest('hex').slice(0, 12);
          cornerDark = corner.reduce((s, v) => s + (v < 128 ? 1 : 0), 0);
          if (mode === 'main') reference[name] = { overview, corner };
          else {
            const ref = reference[name];
            if (ref !== undefined) versusMain[name] = { overview: differing(overview, ref.overview), corner: differing(corner, ref.corner) };
          }
        }
        const { overview: _o, corner: _c, ...work } = r;
        void _o;
        void _c;
        runs[key].push({ monitor, work, overviewHash, cornerHash, cornerDark });
      }
    }
  }

  const three = (list: Run[], pick: (r: Run) => number): string => list.map((r) => String(Math.round(pick(r)))).join(' / ');
  const summary = [
    `idle page, 3 s, ${String(REPS)} times (the machine's noise floor): long tasks ${idle.map((m) => String(m.longTasks)).join(' / ')}, longest ${idle.map((m) => String(m.longTaskMaxMs)).join(' / ')} ms, worst frame gap ${idle.map((m) => String(m.rafGapMaxMs)).join(' / ')} ms`,
  ];
  for (const [key, list] of Object.entries(runs)) {
    summary.push(
      `${key}: total ${three(list, (r) => r.work.totalMs)} ms, tiling ${three(list, (r) => r.work.tileMs)} ms, longest UI-thread task ${list.map((r) => String(r.monitor.longTaskMaxMs)).join(' / ')} ms ` +
        `(median ${String(median(list.map((r) => r.monitor.longTaskMaxMs)))}), long-task total ${list.map((r) => String(r.monitor.longTaskTotalMs)).join(' / ')} ms, worst frame gap ${list.map((r) => String(r.monitor.rafGapMaxMs)).join(' / ')} ms, frames over 50 ms ${list.map((r) => String(r.monitor.framesOver50ms)).join(' / ')}`,
    );
  }
  for (const [name, v] of Object.entries(versusMain)) summary.push(`${name}: w1 against main, pixels that differ: overview ${String(v.overview)}, title-block corner ${String(v.corner)} (corner dark pixels ${String(runs[`${name} w1`]?.[0]?.cornerDark)})`);
  record('raster-offthread', summary, { idle, runs, versusMain });

  for (const name of FIXTURES) {
    const v = versusMain[name];
    expect(v, `${name}: both set-ups returned their pictures`).toBeDefined();
    expect(v?.overview, `${name}: overview, pixels differing from the main-thread render`).toBe(0);
    expect(v?.corner, `${name}: title-block corner, pixels differing from the main-thread render`).toBe(0);
    expect(runs[`${name} w1`]?.[0]?.cornerDark ?? 0, `${name}: the corner carries ink`).toBeGreaterThan(1000);
    const w1 = runs[`${name} w1`] ?? [];
    expect(w1.length).toBe(REPS);
    expect(median(w1.map((r) => r.monitor.longTaskMaxMs)), `${name}: longest UI-thread task in the middle one of ${String(REPS)} w1 runs, ms`).toBe(0);
  }
});
