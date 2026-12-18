/**
 * Gate check: the two input facts of docs/ARCHITECTURE.md 9.11, written anew as tests
 * (their scratch scripts are not in the repository; docs/PLAN.md "Gate before 1b").
 *
 *   1. A PointerEvent carries the unrounded position; the mouse event of the same press is
 *      in whole CSS pixels. (So positions come from `PointerEvent.clientX/Y` only.)
 *   2. On the second press of a double-click `pointerdown.detail` is 0 and
 *      `mousedown.detail` is 2. (So the click count comes from the press's `mousedown`.)
 *
 * Input is sent the way Playwright sends it to Electron: through the DevTools protocol, as
 * the e2e tests of the program will.
 */
import type { InputRecord } from './page/protocol';
import { attach, expect, record, test } from './support/gateFixtures';

test('pointer events carry unrounded coordinates; the click count is on mousedown, not on pointerdown', async ({ app }) => {
  const gate = await attach(app);
  await gate.open('index.html');
  const { page } = gate;
  const log = (): Promise<InputRecord[]> => page.evaluate(() => window.gate?.inputLog.splice(0) ?? []);
  const dpr = await page.evaluate(() => window.devicePixelRatio);

  // 1. One press at a fractional CSS position inside the pad.
  await page.mouse.move(100.37, 200.61);
  await page.mouse.down();
  await page.mouse.up();
  const single = await log();
  const pointerdown = single.find((e) => e.type === 'pointerdown');
  const mousedown = single.find((e) => e.type === 'mousedown');
  const click = single.find((e) => e.type === 'click');

  // 2. A double-click.
  await page.mouse.click(300.5, 300.25, { clickCount: 2 });
  const double = await log();
  const presses = double.filter((e) => e.type === 'pointerdown' || e.type === 'mousedown');

  record(
    'input-facts',
    [
      `devicePixelRatio ${String(dpr)}; press sent at (100.37, 200.61)`,
      `pointerdown.clientX/Y = ${String(pointerdown?.clientX)}, ${String(pointerdown?.clientY)}; mousedown.clientX/Y = ${String(mousedown?.clientX)}, ${String(mousedown?.clientY)}; click.clientX/Y = ${String(click?.clientX)}, ${String(click?.clientY)}; mousedown.offsetX = ${String(mousedown?.offsetX)}`,
      `double-click: ${presses.map((e) => `${e.type}.detail=${String(e.detail)}`).join(', ')}; dblclick events: ${String(double.filter((e) => e.type === 'dblclick').length)}`,
    ],
    { dpr, single, double },
  );

  expect(dpr).toBe(1);
  // Fact 1. The protocol hands the position on as a 32-bit float, hence the small allowance.
  expect(Math.abs((pointerdown?.clientX ?? 0) - 100.37)).toBeLessThan(1e-4);
  expect(Math.abs((pointerdown?.clientY ?? 0) - 200.61)).toBeLessThan(1e-4);
  expect(mousedown?.clientX).toBe(100);
  expect(mousedown?.clientY).toBe(200);
  // Fact 2.
  expect(presses.map((e) => `${e.type}.detail=${String(e.detail)}`)).toEqual(['pointerdown.detail=0', 'mousedown.detail=1', 'pointerdown.detail=0', 'mousedown.detail=2']);
  expect(double.filter((e) => e.type === 'dblclick').length).toBe(1);
});
