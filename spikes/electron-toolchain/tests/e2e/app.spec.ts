import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, FIXTURES_ROOT, launchApp, pngSize, readChecks, RESULTS_DIR, saveResult, type RendererMode } from './helpers';

// The same built app, loaded three ways:
//   app    - custom scheme app://renderer/ served by protocol.handle (CSP as a real header)
//   file   - win.loadFile-style file:// URL (CSP only as <meta>)
//   source - app://renderer/ served by Electron 45's experimental protocol.registerSource
const MODES: RendererMode[] = ['app', 'file', 'source'];

for (const mode of MODES) {
  test.describe(`renderer loaded via "${mode}"`, () => {
    test('starts into a window; worker, wasm, CSP and canvas self-checks pass', async () => {
      const launched = await launchApp({ mode });
      try {
        const { page } = launched;
        await expect(page).toHaveTitle('Pipe Takeoff');
        const expectedUrl = mode === 'file' ? /^file:\/\/.*\/dist\/renderer\/index\.html$/ : /^app:\/\/renderer\/index\.html$/;
        expect(page.url()).toMatch(expectedUrl);
        await expect(page.getByTestId('versions')).toContainText('Electron 45.8.1');

        const checks = await readChecks(page);
        saveResult(`self-checks-${mode}`, checks);
        // MEASURED: a worker started from a file:// URL is NOT governed by the page's <meta> CSP
        // (a worker takes its policy from its own response headers, and file:// has none), so
        // eval is possible inside it. Served from app:// every response carries the CSP header.
        const expectedFailures = mode === 'file' ? ['csp-blocks-eval-in-worker'] : [];
        expect(checks.filter((c) => !c.ok).map((c) => c.name), JSON.stringify(checks, null, 1)).toEqual(expectedFailures);
        expect(checks.map((c) => c.name)).toEqual([
          'preload-bridge',
          'no-node-in-page',
          'secure-context',
          'worker',
          'wasm-main-thread',
          'wasm-in-worker',
          'csp-blocks-eval',
          'csp-blocks-eval-in-worker',
          'csp-blocks-inline-script',
          'csp-blocks-remote-fetch',
          'csp-blocks-remote-image',
          'canvas-2d-readback',
          'canvas-large',
        ]);

        // No Electron security warning and no unexpected page error in the console.
        expect(launched.consoleMessages.filter((m) => /Electron Security Warning|\[pageerror\]/.test(m))).toEqual([]);
      } finally {
        await launched.close();
      }
    });

    test('click a button, read the text back, take a screenshot', async () => {
      const launched = await launchApp({ mode });
      try {
        const { page } = launched;
        await expect(page.getByTestId('count-text')).toHaveText('Clicked 0 times');
        for (let i = 0; i < 3; i++) await page.getByTestId('count-button').click();
        await expect(page.getByTestId('count-text')).toHaveText('Clicked 3 times');

        const file = path.join(RESULTS_DIR, `screenshot-${mode}.png`);
        fs.mkdirSync(RESULTS_DIR, { recursive: true });
        const png = await page.screenshot({ path: file });
        const size = pngSize(png);
        expect(size.width).toBeGreaterThan(800);
        expect(size.height).toBeGreaterThan(500);
        expect(png.byteLength).toBeGreaterThan(10_000); // a blank frame compresses to far less
      } finally {
        await launched.close();
      }
    });

    test('the native file-open dialog is replaced by a stub', async () => {
      const launched = await launchApp({ mode });
      try {
        const { page, app } = launched;
        const fake = [path.join(FIXTURES_ROOT, 'tiles', 'tile-000.png'), path.join(FIXTURES_ROOT, 'tiles', 'tile-001.png')];
        // Runs in the MAIN process. The app looks dialog.showOpenDialog up at call time, so
        // replacing the property is enough; no test-only code path is needed in the product.
        await app.evaluate(({ dialog }, filePaths) => {
          const calls: unknown[] = [];
          (globalThis as Record<string, unknown>).__dialogCalls = calls;
          dialog.showOpenDialog = (...args: unknown[]) => {
            calls.push(args[args.length - 1]);
            return Promise.resolve({ canceled: false, filePaths });
          };
        }, fake);
        await page.getByTestId('open-button').click();
        await expect(page.getByTestId('picked-text')).toHaveText(fake.join(' | '));
        const calls = await app.evaluate(() => (globalThis as Record<string, unknown>).__dialogCalls as { title?: string; properties?: string[] }[]);
        expect(calls).toHaveLength(1);
        expect(calls[0]?.title).toBe('Add drawings');
        expect(calls[0]?.properties).toEqual(['openFile', 'multiSelections']);

        // ... and the "user pressed Cancel" path.
        await app.evaluate(({ dialog }) => {
          dialog.showOpenDialog = () => Promise.resolve({ canceled: true, filePaths: [] });
        });
        await page.getByTestId('open-button').click();
        await expect(page.getByTestId('picked-text')).toHaveText('Cancelled');
      } finally {
        await launched.close();
      }
    });

    test('canvas 2D: draw, read pixels back, and the composited screenshot shows the same pixels', async () => {
      const launched = await launchApp({ mode });
      try {
        const { page } = launched;
        const readback = await page.getByTestId('canvas').evaluate((el) => {
          const canvas = el as HTMLCanvasElement;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('no 2d context');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = 'rgb(0, 128, 255)';
          ctx.fillRect(100, 40, 80, 60);
          ctx.strokeStyle = 'rgb(200, 0, 0)';
          ctx.lineWidth = 10;
          ctx.beginPath();
          ctx.moveTo(20, 130);
          ctx.lineTo(280, 130);
          ctx.stroke();
          const px = (x: number, y: number): number[] => Array.from(ctx.getImageData(x, y, 1, 1).data);
          return { rect: px(140, 70), line: px(150, 130), background: px(10, 10), dpr: window.devicePixelRatio };
        });
        expect(readback.rect).toEqual([0, 128, 255, 255]);
        expect(readback.line).toEqual([200, 0, 0, 255]);
        expect(readback.background).toEqual([255, 255, 255, 255]);

        // What actually reaches the screen (compositor output under Xvfb, no GPU):
        const shot = await page.getByTestId('canvas').screenshot({ path: path.join(RESULTS_DIR, `canvas-${mode}.png`) });
        const composited = await page.evaluate(async (bytes) => {
          const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
          const c = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = c.getContext('2d');
          if (!ctx) throw new Error('no 2d context');
          ctx.drawImage(bitmap, 0, 0);
          const sx = bitmap.width / 302; // the element is 300 px plus a 1 px border each side
          const px = (x: number, y: number): number[] => Array.from(ctx.getImageData(Math.round((x + 1) * sx), Math.round((y + 1) * sx), 1, 1).data);
          return { width: bitmap.width, height: bitmap.height, rect: px(140, 70), line: px(150, 130), background: px(10, 10) };
        }, Array.from(shot));
        expect(composited.rect).toEqual([0, 128, 255, 255]);
        expect(composited.line).toEqual([200, 0, 0, 255]);
        expect(composited.background).toEqual([255, 255, 255, 255]);
        saveResult(`canvas-${mode}`, { readback, composited });
      } finally {
        await launched.close();
      }
    });

    test('new windows, navigation away and out-of-root IPC paths are refused', async () => {
      const launched = await launchApp({ mode, filesRoot: FIXTURES_ROOT });
      try {
        const { page, app } = launched;
        const opened = await page.evaluate(() => window.open('https://example.invalid/') === null);
        expect(opened).toBe(true);
        await page.evaluate(() => {
          location.href = 'https://example.invalid/away';
        });
        await page.waitForTimeout(300);
        expect(page.url()).not.toContain('example.invalid');

        const refused = await page.evaluate(async () => {
          const out: Record<string, string> = {};
          for (const rel of ['../outside-secret.txt', 'tiles/../../outside-secret.txt', '/etc/passwd', 'tiles\\..\\..\\outside-secret.txt']) {
            out[rel] = await window.pt.readFile(rel).then(
              (d) => `READ ${d.byteLength} bytes`,
              (e: Error) => e.message,
            );
          }
          return out;
        });
        for (const [rel, outcome] of Object.entries(refused)) expect(outcome, rel).toContain('refused');
        const okRead = await page.evaluate(async () => (await window.pt.readFile('tiles/tile-000.png')).byteLength);
        expect(okRead).toBe(fs.statSync(path.join(FIXTURES_ROOT, 'tiles', 'tile-000.png')).size);

        const mainStats = await app.evaluate(() => (globalThis as unknown as { __ptStats: { deniedNavigations: string[]; blockedRequests: string[] } }).__ptStats);
        expect(mainStats.deniedNavigations).toEqual(['window.open https://example.invalid/', 'navigate https://example.invalid/away']);
      } finally {
        await launched.close();
      }
    });
  });
}

test('control: without \'wasm-unsafe-eval\' in the CSP header, WebAssembly is blocked (and only WebAssembly)', async () => {
  const launched = await launchApp({ mode: 'app', env: { PT_TEST_CSP_NO_WASM: '1' } });
  try {
    const checks = await readChecks(launched.page);
    saveResult('self-checks-app-without-wasm-unsafe-eval', checks);
    const failed = checks.filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(['wasm-main-thread', 'wasm-in-worker']);
    expect(checks.find((c) => c.name === 'wasm-main-thread')?.text).toMatch(/CompileError|Content Security Policy/);
  } finally {
    await launched.close();
  }
});

test('the app root used by these tests is the built output, not a dev server', () => {
  const html = fs.readFileSync(path.join(APP_ROOT, 'dist', 'renderer', 'index.html'), 'utf8');
  expect(html).toContain('http-equiv="Content-Security-Policy"');
  expect(html).not.toMatch(/https?:\/\//);
});
