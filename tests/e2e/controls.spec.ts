/**
 * The shared controls (src/ui/common), driven with the real mouse and keyboard on both
 * backends, on the test screen that mounts each of them (src/ui/dev): buttons, tooltip,
 * text field, the modal dialog (focus kept inside and given back, Esc cancels, Enter
 * triggers the default), confirm, the error dialog and the error screen, notices, the
 * context menu, and the one rule that decides whether a keyboard shortcut may fire.
 */
import { expect, test } from './support/fixtures';
import type { AppUnderTest } from './support/fixtures';

async function openControls(app: AppUnderTest): Promise<void> {
  await app.page.evaluate(() => window.__ptk?.showControls());
  await expect(app.page.getByTestId('controls-screen')).toBeVisible();
}

test('buttons work with mouse and keyboard; a disabled button does nothing; an icon button has a tooltip', async ({ app }) => {
  const { page } = app;
  await openControls(app);
  const clicks = page.getByTestId('controls-clicks');

  await page.getByTestId('controls-button').click();
  await expect(clicks).toHaveText('1');
  await page.getByTestId('controls-button').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(clicks).toHaveText('3');
  await expect(page.getByTestId('controls-button-disabled')).toBeDisabled();
  await page.getByTestId('controls-button-disabled').click({ force: true });
  await expect(clicks).toHaveText('3');

  // Tab order follows the screen and skips the disabled button.
  await page.getByTestId('controls-button').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('controls-button-primary')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('controls-button-danger')).toBeFocused();
  await page.keyboard.press('Tab');
  const icon = page.getByTestId('controls-icon-button');
  await expect(icon).toBeFocused();

  // The icon button: named for screen readers, tooltip with its shortcut on keyboard focus, Esc hides it.
  await expect(icon).toHaveAccessibleName('More');
  const tip = page.getByRole('tooltip', { name: 'More (M)', includeHidden: true });
  await expect(tip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tip).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(clicks).toHaveText('4');

  // And on hover (after a short rest of the pointer). The click first takes the keyboard
  // focus off the icon button, so that what shows the tooltip here is the pointer alone.
  await page.getByTestId('controls-button').click();
  await expect(icon).not.toBeFocused();
  await expect(tip).toBeHidden();
  await icon.hover();
  await expect(tip).toBeVisible();
  await page.getByTestId('controls-button').hover();
  await expect(tip).toBeHidden();
});

test('a dialog keeps the keyboard inside, Esc cancels, Enter triggers the default button, and focus returns', async ({ app }) => {
  const { page } = app;
  await openControls(app);
  const opener = page.getByTestId('controls-open-dialog');
  const dialog = page.getByTestId('controls-dialog');
  const last = page.getByTestId('controls-last');

  // Opens with the keyboard in its first box.
  await opener.click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('controls-dialog-text')).toBeFocused();

  // Tab and Shift+Tab never leave the dialog. (The browser may rest on its own toolbar
  // between rounds, which is outside the page; it never lands on the page behind.)
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    const where = await page.evaluate(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) return 'nowhere';
      return active.closest('dialog') !== null ? 'dialog' : `outside: ${active.getAttribute('data-testid') ?? active.tagName}`;
    });
    expect(['dialog', 'nowhere']).toContain(where);
  }
  // The page behind cannot be clicked.
  await page.getByTestId('controls-button').click({ force: true, timeout: 2000 }).catch(() => undefined);
  await expect(page.getByTestId('controls-clicks')).toHaveText('0');
  // A click on the dimmed window does not close it.
  await page.mouse.click(5, 5);
  await expect(dialog).toBeVisible();

  // Esc cancels, and the button that opened the dialog has the keyboard again.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(last).toHaveText('Last: dialog cancelled');
  await expect(opener).toBeFocused();

  // Enter in a text box triggers the default button.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.type('typed');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(last).toHaveText('Last: dialog submitted');
  await expect(opener).toBeFocused();

  // Enter on something that is not a control does too.
  await opener.click();
  await page.getByTestId('controls-dialog-paragraph').focus();
  await page.keyboard.press('Enter');
  await expect(last).toHaveText('Last: dialog submitted');
  await expect(dialog).toHaveCount(0);

  // Enter on Cancel presses Cancel, not the default.
  await opener.click();
  await page.getByTestId('controls-dialog-cancel').focus();
  await page.keyboard.press('Enter');
  await expect(last).toHaveText('Last: dialog cancelled');
});

test('a confirm dialog starts on its confirming button; Enter confirms, Esc cancels', async ({ app }) => {
  const { page } = app;
  await openControls(app);
  await page.getByTestId('controls-open-confirm').click();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await expect(page.getByTestId('confirm-dialog')).toContainText('Delete P-102?');
  await expect(page.getByTestId('confirm-ok')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('controls-last')).toHaveText('Last: confirmed');
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);

  await page.getByTestId('controls-open-confirm').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('controls-last')).toHaveText('Last: confirm cancelled');

  await page.getByTestId('controls-open-confirm').click();
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('controls-last')).toHaveText('Last: confirm cancelled');
  await expect(page.getByTestId('controls-open-confirm')).toBeFocused();
});

test('an unexpected error is shown with its message, details to copy and the log location, and is logged', async ({ app }) => {
  // The browser backend writes its log to the console.
  app.allowConsoleError(/A test error from the controls screen|not implemented in this stage/);
  const { page } = app;
  await openControls(app);

  await page.getByTestId('controls-error').click();
  const dialog = page.getByTestId('error-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Something went wrong');
  await expect(page.getByTestId('error-message')).toHaveText('A test error from the controls screen');
  await expect(page.getByTestId('error-details')).toHaveValue(/Pipe Takeoff \d+\.\d+\.\d+ \((electron|browser)\)\nWhen: .*\nWhere: the controls screen\nMessage: A test error from the controls screen/);
  await expect(page.getByTestId('error-close')).toBeFocused();

  await page.getByTestId('error-copy-details').click();
  await expect(page.getByTestId('error-copy-result')).toHaveText('Copied');
  if (app.kind === 'electron' && app.storage !== null && app.electronApp !== null) {
    await expect(page.getByTestId('error-log-location')).toHaveText(`The log file is at ${app.storage.logFile}`);
    const clipboard = await app.electronApp.evaluate(({ clipboard: c }) => c.readText());
    expect(clipboard).toContain('Message: A test error from the controls screen');
    expect(app.readLog()).toMatch(/ERROR \[page\] the controls screen: A test error from the controls screen/);
  } else {
    await expect(page.getByTestId('error-log-location')).toHaveCount(0);
    expect(app.consoleLines.join('\n')).toContain('the controls screen: A test error from the controls screen');
  }
  // The keyboard is still on Copy details; Close is a click (or Esc) away.
  await expect(page.getByTestId('error-copy-details')).toBeFocused();
  await page.getByTestId('error-close').click();
  await expect(dialog).toHaveCount(0);
  // The program keeps running.
  await page.getByTestId('controls-button').click();
  await expect(page.getByTestId('controls-clicks')).toHaveText('1');

  // A Platform member that a later stage builds says so by name, on both backends.
  await page.getByTestId('controls-not-implemented').click();
  await expect(page.getByTestId('error-message')).toHaveText('This part of the program is not built yet (library.location).');
  await expect(page.getByTestId('error-details')).toHaveValue(/library\.location is not implemented in this stage \[not-implemented\]/);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('a screen that fails while drawing is replaced by the error screen, never a blank window', async ({ app }) => {
  app.allowConsoleError(/The controls screen was asked to fail while drawing/);
  const { page } = app;
  await openControls(app);
  await page.getByTestId('controls-break').click();
  const screen = page.getByTestId('error-screen');
  await expect(screen).toBeVisible();
  await expect(screen).toContainText('Something went wrong');
  await expect(page.getByTestId('error-message')).toHaveText('The controls screen was asked to fail while drawing');
  await expect(page.getByTestId('error-details')).toHaveValue(/Where: drawing the screen/);
  await expect(page.getByTestId('error-dialog')).toHaveCount(0);
  if (app.kind === 'electron') expect(app.readLog()).toContain('The controls screen was asked to fail while drawing');

  await page.getByTestId('error-screen-back').click();
  await expect(page.getByTestId('home-screen')).toBeVisible();
  await expect(page.getByTestId('home-empty')).toBeVisible();
});

test('an ordinary notice fades after about six seconds; an error notice stays until it is closed', async ({ app }) => {
  const { page } = app;
  await openControls(app);
  // The page itself times the fading notice, from when it appears to when it is gone, so
  // that a slow test process cannot change what is measured.
  await page.evaluate(() => {
    const times: { shown?: number; gone?: number } = {};
    (window as unknown as Record<string, unknown>).__noticeTimes = times;
    new MutationObserver(() => {
      const there = [...document.querySelectorAll('[data-testid="notice"]')].some((notice) => (notice.textContent ?? '').includes('A notice that fades'));
      if (there && times.shown === undefined) times.shown = performance.now();
      if (!there && times.shown !== undefined && times.gone === undefined) times.gone = performance.now();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByTestId('controls-notice-error').click();
  await page.getByTestId('controls-notice').click();
  const info = page.getByTestId('notice').filter({ hasText: 'A notice that fades' });
  const error = page.getByTestId('notice').filter({ hasText: 'A notice that carries an error' });
  await expect(info).toBeVisible();
  await expect(info).toHaveAttribute('role', 'status');
  await expect(error).toHaveAttribute('role', 'alert');
  // Keep the pointer away: a notice under the pointer does not fade.
  await page.mouse.move(10, 10);
  await expect(info).toHaveCount(0, { timeout: 30_000 });
  const times = await page.evaluate(() => (window as unknown as { __noticeTimes: { shown?: number; gone?: number } }).__noticeTimes);
  const stayed = (times.gone ?? Number.NaN) - (times.shown ?? Number.NaN);
  // Six seconds and the fade. A timer never fires early; the upper limit allows for a busy machine.
  expect(stayed).toBeGreaterThanOrEqual(5900);
  expect(stayed).toBeLessThan(10_000);
  await expect(error).toBeVisible();
  // The text of a notice is its message and nothing else (not the tooltip of its Close button).
  await expect(error).toHaveText('A notice that carries an error');
  await error.getByTestId('notice-close').click();
  await expect(page.getByTestId('notice')).toHaveCount(0);
});

test('a context menu opens at the pointer, is driven by the keyboard, and closes on Esc or a click elsewhere', async ({ app }) => {
  const { page } = app;
  await openControls(app);
  const area = page.getByTestId('controls-menu-area');
  const menu = page.getByTestId('controls-menu');
  const last = page.getByTestId('controls-last');

  await page.getByTestId('controls-button').focus();
  await area.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('role', 'menu');
  await expect(page.getByTestId('controls-menu-open')).toBeFocused();
  // Down skips the item that is not available, and wraps.
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('controls-menu-delete')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('controls-menu-open')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByTestId('controls-menu-delete')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(last).toHaveText('Last: menu: delete');

  // Esc closes without choosing, and the keyboard goes back to what was right-clicked.
  await area.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(last).toHaveText('Last: menu: delete');
  await expect(area).toBeFocused();

  // A click elsewhere closes it; a click on an item chooses it.
  await area.click({ button: 'right' });
  await page.mouse.click(700, 500);
  await expect(menu).toHaveCount(0);
  await area.click({ button: 'right' });
  await page.getByTestId('controls-menu-open').click();
  await expect(last).toHaveText('Last: menu: open');
  await expect(page.getByTestId('controls-menu-disabled')).toHaveCount(0);
});

test('a keyboard shortcut never fires while typing in a field, or while a dialog or a menu is open', async ({ app }) => {
  const { page } = app;
  await openControls(app);
  const count = page.getByTestId('controls-shortcut-count');
  const probe = (): Promise<number | undefined> => page.evaluate(() => window.__ptk?.probeCount('f'));
  await page.evaluate(() => window.__ptk?.probeShortcut('f'));

  // On the page: fires.
  await page.getByTestId('controls-screen').click({ position: { x: 600, y: 20 } });
  await page.keyboard.press('d');
  await expect(count).toHaveText('1');
  await page.keyboard.press('Shift+D');
  await expect(count).toHaveText('2');
  await page.keyboard.press('f');
  expect(await probe()).toBe(1);
  // With Ctrl or Alt it is another key.
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Alt+d');
  await expect(count).toHaveText('2');
  // On a button: still fires (a button is not a text box).
  await page.getByTestId('controls-button-primary').focus();
  await page.keyboard.press('d');
  await expect(count).toHaveText('3');

  // In a text box: the letter is typed and nothing fires.
  await page.getByTestId('controls-text').click();
  await page.keyboard.type('dfd');
  await expect(page.getByTestId('controls-text')).toHaveValue('dfd');
  await expect(count).toHaveText('3');
  expect(await probe()).toBe(1);

  // With a dialog open: nothing fires, wherever the keyboard is.
  await page.getByTestId('controls-open-dialog').click();
  await page.getByTestId('controls-dialog-paragraph').focus();
  await page.keyboard.press('d');
  await page.keyboard.press('f');
  await page.getByTestId('controls-dialog-ok').focus();
  await page.keyboard.press('d');
  await expect(count).toHaveText('3');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('controls-dialog')).toHaveCount(0);

  // With a menu open: nothing fires.
  await page.getByTestId('controls-menu-area').click({ button: 'right' });
  await expect(page.getByTestId('controls-menu')).toBeVisible();
  await page.keyboard.press('d');
  await page.keyboard.press('Escape');
  await expect(count).toHaveText('3');
  expect(await probe()).toBe(1);

  // Afterwards it fires again.
  await page.getByTestId('controls-button').focus();
  await page.keyboard.press('d');
  await expect(count).toHaveText('4');
});
