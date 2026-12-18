/**
 * The UI thread is not blocked while a page is added and rendered (docs/ARCHITECTURE.md
 * 8.1, 8.2; docs/PLAN.md 1b), inside the pinned Electron.
 *
 * The method is the Stage 1a gate's (tests/gate/raster-offthread.spec.ts), now on the real
 * pipeline: while `importFiles` and then `openSheet` up to the complete tile set run, the
 * page's main thread is watched (Long Tasks API: tasks of 50 ms and more; animation-frame
 * gaps; the lag of a 10 ms timer). Three runs per drawing, each on a fresh page.
 *
 * Passes when the middle one of the three runs of every drawing has no long task on the UI
 * thread, in the import and in the render. The build machine is shared: the idle baseline
 * is recorded beside the runs so that a reader can tell machine noise from the work.
 */
import type { MonitorResult } from './page/protocol';
import { attach, expect, median, record, test } from './support/canvasFixtures';

const FIXTURES = ['plan-arch-e-g4.pdf', 'plan-arch-e-400dpi-jpeg.pdf', 'vector-cad.pdf'];
const REPS = 3;

interface Run {
  readonly importing: MonitorResult;
  readonly rendering: MonitorResult;
  readonly importMs: number;
  readonly renderMs: number | null;
  readonly tiles: number;
}

test('the UI thread stays free while a page is added and while its tiles are rendered', async ({ app }) => {
  const canvas = await attach(app);

  const idle: MonitorResult[] = [];
  for (let rep = 0; rep < REPS; rep++) {
    await canvas.start();
    await canvas.call('selfTest');
    await canvas.call('monitorStart');
    // The noise floor of the machine: an idle page watched for three seconds.
    await canvas.page.waitForTimeout(3000);
    idle.push(await canvas.call('monitorStop'));
  }

  const runs: Record<string, Run[]> = {};
  for (const fixture of FIXTURES) {
    const list: Run[] = [];
    runs[fixture] = list;
    for (let rep = 0; rep < REPS; rep++) {
      // A fresh page for every run: a new worker, an empty tile store.
      await canvas.start();
      await canvas.call('selfTest');
      await canvas.call('monitorStart');
      const imported = await canvas.call('importFixtures', [fixture]);
      const importing = await canvas.call('monitorStop');
      const sheet = imported.sheets[0];
      if (sheet === undefined) throw new Error(`${fixture} was not imported`);
      await canvas.call('monitorStart');
      const handle = await canvas.call('open', sheet.id);
      const settled = await canvas.call('settle', handle);
      const rendering = await canvas.call('monitorStop');
      expect(settled.status, fixture).toEqual({ kind: 'ready' });
      list.push({ importing, rendering, importMs: Math.round(imported.ms), renderMs: settled.settledMs, tiles: settled.tiles.final });
    }
  }

  const each = (list: Run[], pick: (r: Run) => number | null): string => list.map((r) => String(pick(r))).join(' / ');
  const summary = [
    `idle page, 3 s, ${String(REPS)} times (the machine's noise floor): long tasks ${idle.map((m) => String(m.longTasks)).join(' / ')}, longest ${idle.map((m) => String(m.longTaskMaxMs)).join(' / ')} ms, worst frame gap ${idle.map((m) => String(m.rafGapMaxMs)).join(' / ')} ms`,
  ];
  for (const [fixture, list] of Object.entries(runs)) {
    summary.push(
      `${fixture}: import ${each(list, (r) => r.importMs)} ms, longest UI-thread task ${each(list, (r) => r.importing.longTaskMaxMs)} ms (median ${String(median(list.map((r) => r.importing.longTaskMaxMs)))}), worst frame gap ${each(list, (r) => r.importing.rafGapMaxMs)} ms; ` +
        `render of ${String(list[0]?.tiles)} tiles ${each(list, (r) => r.renderMs)} ms, longest UI-thread task ${each(list, (r) => r.rendering.longTaskMaxMs)} ms (median ${String(median(list.map((r) => r.rendering.longTaskMaxMs)))}), long-task total ${each(list, (r) => r.rendering.longTaskTotalMs)} ms, worst frame gap ${each(list, (r) => r.rendering.rafGapMaxMs)} ms, frames over 50 ms ${each(list, (r) => r.rendering.framesOver50ms)}`,
    );
  }
  record('offthread', summary, { idle, runs });

  for (const fixture of FIXTURES) {
    const list = runs[fixture] ?? [];
    expect(list).toHaveLength(REPS);
    expect(median(list.map((r) => r.importing.longTaskMaxMs)), `${fixture}: longest UI-thread task while it is added, middle one of ${String(REPS)} runs, ms`).toBe(0);
    expect(median(list.map((r) => r.rendering.longTaskMaxMs)), `${fixture}: longest UI-thread task while its tiles are rendered, middle one of ${String(REPS)} runs, ms`).toBe(0);
  }
});
