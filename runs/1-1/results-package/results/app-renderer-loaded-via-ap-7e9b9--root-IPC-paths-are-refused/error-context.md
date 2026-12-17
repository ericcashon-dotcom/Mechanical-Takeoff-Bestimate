# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: app.spec.ts >> renderer loaded via "app" >> new windows, navigation away and out-of-root IPC paths are refused
- Location: tests\e2e\app.spec.ts:152:5

# Error details

```
Error: page.evaluate: Error: Error invoking remote method 'pt:read-file': Error: ENOENT: no such file or directory, open 'D:\a\Mechanical-Takeoff-Bestimate\Mechanical-Takeoff-Bestimate\spikes\electron-toolchain\tmp\fixtures\tiles\tile-000.png'
```

# Test source

```ts
  75  |       try {
  76  |         const { page, app } = launched;
  77  |         const fake = [path.join(FIXTURES_ROOT, 'tiles', 'tile-000.png'), path.join(FIXTURES_ROOT, 'tiles', 'tile-001.png')];
  78  |         // Runs in the MAIN process. The app looks dialog.showOpenDialog up at call time, so
  79  |         // replacing the property is enough; no test-only code path is needed in the product.
  80  |         await app.evaluate(({ dialog }, filePaths) => {
  81  |           const calls: unknown[] = [];
  82  |           (globalThis as Record<string, unknown>).__dialogCalls = calls;
  83  |           dialog.showOpenDialog = (...args: unknown[]) => {
  84  |             calls.push(args[args.length - 1]);
  85  |             return Promise.resolve({ canceled: false, filePaths });
  86  |           };
  87  |         }, fake);
  88  |         await page.getByTestId('open-button').click();
  89  |         await expect(page.getByTestId('picked-text')).toHaveText(fake.join(' | '));
  90  |         const calls = await app.evaluate(() => (globalThis as Record<string, unknown>).__dialogCalls as { title?: string; properties?: string[] }[]);
  91  |         expect(calls).toHaveLength(1);
  92  |         expect(calls[0]?.title).toBe('Add drawings');
  93  |         expect(calls[0]?.properties).toEqual(['openFile', 'multiSelections']);
  94  | 
  95  |         // ... and the "user pressed Cancel" path.
  96  |         await app.evaluate(({ dialog }) => {
  97  |           dialog.showOpenDialog = () => Promise.resolve({ canceled: true, filePaths: [] });
  98  |         });
  99  |         await page.getByTestId('open-button').click();
  100 |         await expect(page.getByTestId('picked-text')).toHaveText('Cancelled');
  101 |       } finally {
  102 |         await launched.close();
  103 |       }
  104 |     });
  105 | 
  106 |     test('canvas 2D: draw, read pixels back, and the composited screenshot shows the same pixels', async () => {
  107 |       const launched = await launchApp({ mode });
  108 |       try {
  109 |         const { page } = launched;
  110 |         const readback = await page.getByTestId('canvas').evaluate((el) => {
  111 |           const canvas = el as HTMLCanvasElement;
  112 |           const ctx = canvas.getContext('2d');
  113 |           if (!ctx) throw new Error('no 2d context');
  114 |           ctx.fillStyle = '#ffffff';
  115 |           ctx.fillRect(0, 0, canvas.width, canvas.height);
  116 |           ctx.fillStyle = 'rgb(0, 128, 255)';
  117 |           ctx.fillRect(100, 40, 80, 60);
  118 |           ctx.strokeStyle = 'rgb(200, 0, 0)';
  119 |           ctx.lineWidth = 10;
  120 |           ctx.beginPath();
  121 |           ctx.moveTo(20, 130);
  122 |           ctx.lineTo(280, 130);
  123 |           ctx.stroke();
  124 |           const px = (x: number, y: number): number[] => Array.from(ctx.getImageData(x, y, 1, 1).data);
  125 |           return { rect: px(140, 70), line: px(150, 130), background: px(10, 10), dpr: window.devicePixelRatio };
  126 |         });
  127 |         expect(readback.rect).toEqual([0, 128, 255, 255]);
  128 |         expect(readback.line).toEqual([200, 0, 0, 255]);
  129 |         expect(readback.background).toEqual([255, 255, 255, 255]);
  130 | 
  131 |         // What actually reaches the screen (compositor output under Xvfb, no GPU):
  132 |         const shot = await page.getByTestId('canvas').screenshot({ path: path.join(RESULTS_DIR, `canvas-${mode}.png`) });
  133 |         const composited = await page.evaluate(async (bytes) => {
  134 |           const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
  135 |           const c = new OffscreenCanvas(bitmap.width, bitmap.height);
  136 |           const ctx = c.getContext('2d');
  137 |           if (!ctx) throw new Error('no 2d context');
  138 |           ctx.drawImage(bitmap, 0, 0);
  139 |           const sx = bitmap.width / 302; // the element is 300 px plus a 1 px border each side
  140 |           const px = (x: number, y: number): number[] => Array.from(ctx.getImageData(Math.round((x + 1) * sx), Math.round((y + 1) * sx), 1, 1).data);
  141 |           return { width: bitmap.width, height: bitmap.height, rect: px(140, 70), line: px(150, 130), background: px(10, 10) };
  142 |         }, Array.from(shot));
  143 |         expect(composited.rect).toEqual([0, 128, 255, 255]);
  144 |         expect(composited.line).toEqual([200, 0, 0, 255]);
  145 |         expect(composited.background).toEqual([255, 255, 255, 255]);
  146 |         saveResult(`canvas-${mode}`, { readback, composited });
  147 |       } finally {
  148 |         await launched.close();
  149 |       }
  150 |     });
  151 | 
  152 |     test('new windows, navigation away and out-of-root IPC paths are refused', async () => {
  153 |       const launched = await launchApp({ mode, filesRoot: FIXTURES_ROOT });
  154 |       try {
  155 |         const { page, app } = launched;
  156 |         const opened = await page.evaluate(() => window.open('https://example.invalid/') === null);
  157 |         expect(opened).toBe(true);
  158 |         await page.evaluate(() => {
  159 |           location.href = 'https://example.invalid/away';
  160 |         });
  161 |         await page.waitForTimeout(300);
  162 |         expect(page.url()).not.toContain('example.invalid');
  163 | 
  164 |         const refused = await page.evaluate(async () => {
  165 |           const out: Record<string, string> = {};
  166 |           for (const rel of ['../outside-secret.txt', 'tiles/../../outside-secret.txt', '/etc/passwd', 'tiles\\..\\..\\outside-secret.txt']) {
  167 |             out[rel] = await window.pt.readFile(rel).then(
  168 |               (d) => `READ ${d.byteLength} bytes`,
  169 |               (e: Error) => e.message,
  170 |             );
  171 |           }
  172 |           return out;
  173 |         });
  174 |         for (const [rel, outcome] of Object.entries(refused)) expect(outcome, rel).toContain('refused');
> 175 |         const okRead = await page.evaluate(async () => (await window.pt.readFile('tiles/tile-000.png')).byteLength);
      |                                   ^ Error: page.evaluate: Error: Error invoking remote method 'pt:read-file': Error: ENOENT: no such file or directory, open 'D:\a\Mechanical-Takeoff-Bestimate\Mechanical-Takeoff-Bestimate\spikes\electron-toolchain\tmp\fixtures\tiles\tile-000.png'
  176 |         expect(okRead).toBe(fs.statSync(path.join(FIXTURES_ROOT, 'tiles', 'tile-000.png')).size);
  177 | 
  178 |         const mainStats = await app.evaluate(() => (globalThis as unknown as { __ptStats: { deniedNavigations: string[]; blockedRequests: string[] } }).__ptStats);
  179 |         expect(mainStats.deniedNavigations).toEqual(['window.open https://example.invalid/', 'navigate https://example.invalid/away']);
  180 |       } finally {
  181 |         await launched.close();
  182 |       }
  183 |     });
  184 |   });
  185 | }
  186 | 
  187 | test('control: without \'wasm-unsafe-eval\' in the CSP header, WebAssembly is blocked (and only WebAssembly)', async () => {
  188 |   const launched = await launchApp({ mode: 'app', env: { PT_TEST_CSP_NO_WASM: '1' } });
  189 |   try {
  190 |     const checks = await readChecks(launched.page);
  191 |     saveResult('self-checks-app-without-wasm-unsafe-eval', checks);
  192 |     const failed = checks.filter((c) => !c.ok).map((c) => c.name);
  193 |     expect(failed).toEqual(['wasm-main-thread', 'wasm-in-worker']);
  194 |     expect(checks.find((c) => c.name === 'wasm-main-thread')?.text).toMatch(/CompileError|Content Security Policy/);
  195 |   } finally {
  196 |     await launched.close();
  197 |   }
  198 | });
  199 | 
  200 | test('the app root used by these tests is the built output, not a dev server', () => {
  201 |   const html = fs.readFileSync(path.join(APP_ROOT, 'dist', 'renderer', 'index.html'), 'utf8');
  202 |   expect(html).toContain('http-equiv="Content-Security-Policy"');
  203 |   expect(html).not.toMatch(/https?:\/\//);
  204 | });
  205 | 
```