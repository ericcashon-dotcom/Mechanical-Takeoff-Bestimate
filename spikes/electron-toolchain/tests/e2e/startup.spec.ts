import { expect, test } from '@playwright/test';
import { launchApp, readChecks, round, saveResult, stats } from './helpers';

interface MainStats {
  timeline: { mainScriptAt: number; appReadyAt: number; loadFinishedAt: number; readyToShowAt: number };
}

test('start-up time and flakiness over 10 launches', async () => {
  const LAUNCHES = 10;
  const rows: { run: number; ok: boolean; error?: string; launchMs?: number; windowMs?: number; readyMs?: number; closeMs?: number; timeline?: { mainScriptMs: number; appReadyMs: number; readyToShowMs: number; loadFinishedMs: number } }[] = [];
  for (let run = 1; run <= LAUNCHES; run++) {
    try {
      const launched = await launchApp({ mode: 'app' });
      const failedChecks = (await readChecks(launched.page)).filter((c) => !c.ok).map((c) => c.name);
      await launched.page.getByTestId('count-button').click();
      await expect(launched.page.getByTestId('count-text')).toHaveText('Clicked 1 times');
      const abs = (await launched.app.evaluate(() => (globalThis as unknown as { __ptStats: MainStats }).__ptStats)).timeline;
      const since = (at: number): number => at - launched.timings.spawnedAt;
      const timeline = { mainScriptMs: since(abs.mainScriptAt), appReadyMs: since(abs.appReadyAt), readyToShowMs: since(abs.readyToShowAt), loadFinishedMs: since(abs.loadFinishedAt) };
      const t0 = performance.now();
      await launched.close();
      const closeMs = performance.now() - t0;
      rows.push({ run, ok: failedChecks.length === 0, error: failedChecks.join(',') || undefined, ...launched.timings, closeMs, timeline });
    } catch (err) {
      rows.push({ run, ok: false, error: String(err).split('\n')[0] });
    }
  }
  const good = rows.filter((r) => r.ok);
  const pick = (f: (r: (typeof rows)[number]) => number | undefined): { min: number; median: number; max: number } => {
    const s = stats(good.map((r) => f(r) ?? Number.NaN));
    return { min: round(s.min, 0), median: round(s.median, 0), max: round(s.max, 0) };
  };
  const summary = {
    launches: LAUNCHES,
    failures: rows.length - good.length,
    // measured in the test process, includes Playwright attaching its two debugger connections
    testSide: {
      launchResolvedMs: pick((r) => r.launchMs),
      firstWindowMs: pick((r) => r.windowMs),
      uiReadyAllSelfChecksDoneMs: pick((r) => r.readyMs),
      closeMs: pick((r) => r.closeMs),
    },
    // events stamped inside the app (Date.now()), minus the moment the test called launch()
    appSide: {
      mainScriptStartMs: pick((r) => r.timeline?.mainScriptMs),
      appReadyMs: pick((r) => r.timeline?.appReadyMs),
      readyToShowMs: pick((r) => r.timeline?.readyToShowMs),
      pageLoadFinishedMs: pick((r) => r.timeline?.loadFinishedMs),
    },
    rows,
  };
  saveResult('startup', summary);
  console.log(JSON.stringify({ ...summary, rows: undefined }, null, 1));
  expect(summary.failures).toBe(0);
});
