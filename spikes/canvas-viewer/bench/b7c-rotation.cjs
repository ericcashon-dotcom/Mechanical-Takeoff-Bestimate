'use strict';
// B7c: rendered registration under rotation. Same sheet centre at 100 % / 37.5 % / 400 %, rotation 0/90/180/270,
// square viewport; tools/analyse_rotation.py rotates each shot back and compares it with rotation 0.
const L = require('./lib.cjs');
const fs = require('fs'); const path = require('path');
const OUT = path.join(__dirname, '..', 'tmp', 'rot'); fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const env = await L.launch();
  const { page } = await L.openViewer(env, 'n=5000&labels=off&lw=1', { width: 800, height: 800 });
  const rows = [];
  for (const z of [1, 0.375, 4]) for (const rot of [0, 90, 180, 270]) {
    await page.evaluate(([z, rot]) => { window.V.setViewNow({ zoom: z, rotation: rot, cx: 7000.5, cy: 5000.5 }); return window.V.idle(); }, [z, rot]);
    await page.evaluate(() => window.V.drive('redraw', 3));
    const file = path.join(OUT, `z${z}-r${rot}.png`); await page.screenshot({ path: file });
    rows.push({ z, rot, file });
  }
  fs.writeFileSync(path.join(OUT, 'shots.json'), JSON.stringify(rows));
  await env.browser.close(); env.server.close();
})();
