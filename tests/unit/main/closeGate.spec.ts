import { describe, expect, it } from 'vitest';
import { CLOSE_ANSWER_TIMEOUT_MS, createCloseGate } from '../../../src/main/closeGate';
import type { CloseGate } from '../../../src/main/closeGate';
import { Refused } from '../../../src/main/errors';
import { memoryLog } from './rig';

/**
 * Main's side of `shell.onCloseRequested` (docs/ARCHITECTURE.md section 12): the window is
 * asked to close, main asks the page, and the window closes on the page's answer. The page
 * can never leave a window that cannot be closed.
 */
function gate(): { gate: CloseGate; lines: string[]; timers: { fire(): void; cleared: boolean; ms: number }[] } {
  const lines: string[] = [];
  const timers: { fire(): void; cleared: boolean; ms: number }[] = [];
  const made = createCloseGate({
    log: memoryLog(lines),
    setTimer: (callback, ms) => {
      const timer = { fire: callback, cleared: false, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { cleared: boolean }).cleared = true;
    },
  });
  return { gate: made, lines, timers };
}

describe('the close gate', () => {
  it('closes at once when no page is waiting for the question', async () => {
    const g = gate();
    await expect(g.gate.request()).resolves.toBe('close');
    expect(g.timers).toEqual([]);
  });

  it('asks the waiting page and closes on its answer', async () => {
    const g = gate();
    const wait = g.gate.wait();
    const request = g.gate.request();
    await expect(wait).resolves.toEqual({ id: 1 });
    let settled = false;
    void request.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false); // the window stays open while the page flushes its save
    g.gate.answer(1, 'close');
    await expect(request).resolves.toBe('close');
    expect(g.timers.map((t) => [t.ms, t.cleared])).toEqual([[CLOSE_ANSWER_TIMEOUT_MS, true]]);
    expect(g.lines).toEqual([]);
  });

  it("passes on 'stay', and the next request asks again with a new id", async () => {
    const g = gate();
    const first = g.gate.wait();
    const request = g.gate.request();
    await first;
    g.gate.answer(1, 'stay');
    await expect(request).resolves.toBe('stay');
    const second = g.gate.wait();
    const again = g.gate.request();
    await expect(second).resolves.toEqual({ id: 2 });
    g.gate.answer(2, 'close');
    await expect(again).resolves.toBe('close');
  });

  it('a second click on the close button while the question is open joins it instead of asking twice', async () => {
    const g = gate();
    const wait = g.gate.wait();
    const a = g.gate.request();
    const b = g.gate.request();
    await wait;
    g.gate.answer(1, 'close');
    await expect(Promise.all([a, b])).resolves.toEqual(['close', 'close']);
    expect(g.timers).toHaveLength(1);
  });

  it('closes anyway, and says so in the log, when the page does not answer in time', async () => {
    const g = gate();
    void g.gate.wait();
    const request = g.gate.request();
    g.timers[0]?.fire();
    await expect(request).resolves.toBe('close');
    expect(g.lines).toEqual([`warn the page did not answer the close request within ${String(CLOSE_ANSWER_TIMEOUT_MS)} ms: closing the window`]);
    // An answer that arrives afterwards is refused: there is no such question any more.
    expect(() => g.gate.answer(1, 'stay')).toThrow(new Refused('there is no close request with this id'));
  });

  it('refuses an answer with an id that is not the open question', async () => {
    const g = gate();
    expect(() => g.gate.answer(1, 'close')).toThrow(Refused); // nothing was asked
    const wait = g.gate.wait();
    const request = g.gate.request();
    await wait;
    expect(() => g.gate.answer(2, 'close')).toThrow(new Refused('there is no close request with this id'));
    expect(() => g.gate.answer(0, 'close')).toThrow(Refused);
    g.gate.answer(1, 'close');
    await expect(request).resolves.toBe('close');
    expect(() => g.gate.answer(1, 'close')).toThrow(Refused); // answered once
  });

  it('a second wait replaces the first, which learns that nothing is coming', async () => {
    const g = gate();
    const first = g.gate.wait();
    const second = g.gate.wait();
    await expect(first).resolves.toBeNull();
    const request = g.gate.request();
    await expect(second).resolves.toEqual({ id: 1 });
    g.gate.answer(1, 'close');
    await expect(request).resolves.toBe('close');
  });

  it('a page that has gone (crash, reload) cannot hold the window open', async () => {
    const g = gate();
    void g.gate.wait();
    const request = g.gate.request();
    g.gate.pageGone();
    await expect(request).resolves.toBe('close');
    // Its wait is forgotten: the next request does not ask a page that is not there.
    await expect(g.gate.request()).resolves.toBe('close');
    void g.gate.wait();
    g.gate.pageGone();
    await expect(g.gate.request()).resolves.toBe('close');
  });
});
