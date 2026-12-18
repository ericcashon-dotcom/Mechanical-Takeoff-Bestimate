/**
 * The one queue of the raster service (docs/ARCHITECTURE.md 8.2): the worker holds one open
 * document, so one job has it at a time; a render job comes before an import, the sheet
 * opened last first; an import asks between pages whether a render job is waiting.
 */
import { describe, expect, it } from 'vitest';
import { Scheduler } from '../../../src/raster/service';

/** Lets every promise callback that is ready run. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the scheduler (8.2)', () => {
  it('gives the worker to one job at a time, in turn', async () => {
    const s = new Scheduler();
    const order: string[] = [];
    await s.acquire('import');
    order.push('import 1 runs');
    void s.acquire('import').then(() => order.push('import 2 runs'));
    await settle();
    expect(order).toEqual(['import 1 runs']);
    s.release();
    await settle();
    expect(order).toEqual(['import 1 runs', 'import 2 runs']);
    s.release();
    // Free again: the next one gets it at once.
    await s.acquire('render');
    s.release();
  });

  it('a render job comes before an import that waited longer', async () => {
    const s = new Scheduler();
    const order: string[] = [];
    await s.acquire('render'); // the self-test, say
    void s.acquire('import').then(() => order.push('import'));
    void s.acquire('render').then(() => order.push('render'));
    await settle();
    expect(s.renderWaiting()).toBe(true);
    s.release();
    await settle();
    expect(order).toEqual(['render']);
    expect(s.renderWaiting()).toBe(false);
    s.release();
    await settle();
    expect(order).toEqual(['render', 'import']);
  });

  it('of two render jobs the sheet opened last comes first; imports keep their order', async () => {
    const s = new Scheduler();
    const order: string[] = [];
    await s.acquire('import');
    void s.acquire('render').then(() => order.push('sheet A'));
    void s.acquire('import').then(() => order.push('file 2'));
    void s.acquire('render').then(() => order.push('sheet B'));
    void s.acquire('import').then(() => order.push('file 3'));
    for (let i = 0; i < 4; i++) {
      s.release();
      await settle();
    }
    expect(order).toEqual(['sheet B', 'sheet A', 'file 2', 'file 3']);
  });

  it('an import that is running sees a waiting render job, and only that', async () => {
    const s = new Scheduler();
    await s.acquire('import');
    expect(s.renderWaiting()).toBe(false);
    void s.acquire('import');
    expect(s.renderWaiting()).toBe(false);
    void s.acquire('render');
    expect(s.renderWaiting()).toBe(true);
  });

  it('nothing slips in between a release and the job it wakes', async () => {
    const s = new Scheduler();
    const order: string[] = [];
    await s.acquire('render');
    void s.acquire('render').then(() => order.push('waiting job'));
    s.release();
    // Asked after the release, before the woken job has run a line: it must wait its turn.
    void s.acquire('render').then(() => order.push('late job'));
    await settle();
    expect(order).toEqual(['waiting job']);
    s.release();
    await settle();
    expect(order).toEqual(['waiting job', 'late job']);
  });
});
