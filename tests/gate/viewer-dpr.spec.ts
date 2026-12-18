/**
 * Gate check: the device-pixel check [CV B4] inside the pinned Electron (docs/PLAN.md "Gate
 * before 1b"; docs/ARCHITECTURE.md 9.1: "Backing store from devicePixelContentBoxSize +
 * snapped tile edges: 100 % of pixels identical to the source at DPR 1, 1.25, 2; 99.86 % at
 * 1.5 (with a real --force-device-scale-factor)").
 *
 * The viewer spike's bench (spikes/canvas-viewer/bench/b4-dpr.cjs) and its analysis
 * (tools/analyse_dpr.py, ported below): Electron is started with a REAL scale factor, the
 * window is 1600 x 900 CSS px, the canvas host sits under a 37 px bar so that its device
 * height is fractional at 125 % and 150 %, and the sheet is shown at exactly one sheet
 * pixel per device pixel over the title block. A 640 x 400 device-pixel window of the
 * screenshot is compared with the level-0 pixels (coloured geometry masked out).
 *
 * Two things differ from the spike, both on purpose: it runs in Electron, and the tiles on
 * screen were made by pdf.js in the gate's raster worker (the spike drew PyMuPDF tiles). The
 * comparison is against those same level-0 tiles, read back from their encoded bytes.
 *
 * Requirement, for the design's policy (`exact` backing store, snapped tile edges): every
 * compared pixel identical at 1, 1.25 and 2; at 1.5 at least the 99.86 % the spike measured.
 * The spike's analysis wrote that share rounded to four decimals (0.9986), so the share
 * measured here is rounded the same way before it is compared; the unrounded value is in
 * the record.
 * The other two policies are measured and written down as the spike did, without a
 * requirement: `round` (canvas size = round(CSS size x devicePixelRatio)) and `exact`
 * without snapping.
 */
import { decodePng } from './support/png';
import { attach, expect, record, test } from './support/gateFixtures';

interface Shot {
  readonly dpr: number;
  readonly mode: string;
  readonly snap: number;
  readonly devicePixelRatio: number;
  readonly backing: readonly [number, number];
  readonly hostDevice: readonly [number, number];
  readonly scale: { x: number; y: number };
  readonly exactShare: number | null;
  readonly greyShare: number;
  readonly sourceGreyShare: number | null;
  readonly meanAbsDiff: number | null;
  readonly bestOffset: readonly [number, number] | null;
  readonly maskedShare: number;
}

const W = 640;
const H = 400;

test('B4: at 100 %, 125 %, 150 % and 200 % the screen shows the level-0 pixels', async ({ app }) => {
  const shots: Shot[] = [];
  for (const dpr of [1, 1.25, 1.5, 2]) {
    await app.relaunch({ args: [`--force-device-scale-factor=${String(dpr)}`] });
    const gate = await attach(app);
    await gate.resize(1600, 900);
    const src = encodeURIComponent(gate.source('plan-arch-e-g4.pdf'));
    for (const [mode, snap] of [
      ['exact', 1],
      ['round', 1],
      ['exact', 0],
    ] as const) {
      await gate.open('viewer.html', `src=${src}&n=400&top=37&dpr=${mode}&snap=${String(snap)}&labels=every&lw=1`);
      const { page } = gate;
      // The title-block area: text and thin rules.
      const st = await page.evaluate(async () => {
        const V = window.V;
        if (V === undefined) throw new Error('no viewer');
        V.setViewNow({ zoom: 1 / V.getState().scale.x, rotation: 0, cx: 13310.3, cy: 9302.7 });
        await V.idle();
        await V.drive('redraw', 3);
        await V.idle();
        const r = document.getElementById('host')?.getBoundingClientRect();
        if (r === undefined) throw new Error('no host');
        return { ...V.getState(), host: { x: r.x, y: r.y, w: r.width, h: r.height }, devicePixelRatio: window.devicePixelRatio };
      });
      const picture = decodePng(await page.screenshot({ scale: 'device' }));

      // ---- the analysis of tools/analyse_dpr.py ----
      const hx = (st.host.x + st.host.w / 2) * dpr;
      const hy = (st.host.y + st.host.h / 2) * dpr;
      const X0 = Math.round(hx - W / 2);
      const Y0 = Math.round(hy - H / 2);
      const grey = new Float64Array(W * H);
      const mask = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = 3 * ((Y0 + y) * picture.width + X0 + x);
          const r = picture.rgb[i] ?? 0;
          const g = picture.rgb[i + 1] ?? 0;
          const b = picture.rgb[i + 2] ?? 0;
          grey[y * W + x] = (r + g + b) / 3;
          if (Math.max(r, g, b) - Math.min(r, g, b) > 8) mask[y * W + x] = 1;
        }
      }
      // Pixels within 2 px of coloured geometry or labels are left out.
      const keep = new Uint8Array(W * H).fill(1);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (mask[y * W + x] !== 1) continue;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (y + dy >= 0 && y + dy < H && x + dx >= 0 && x + dx < W) keep[(y + dy) * W + x + dx] = 0;
        }
      }
      const kept = keep.reduce((s, v) => s + v, 0);
      const z = st.view.zoom;
      const toSheet = (X: number, Y: number): [number, number] => [st.view.cx + (X / dpr - st.host.x - st.vp.width / 2) / z, st.view.cy + (Y / dpr - st.host.y - st.vp.height / 2) / z];
      const [sx, sy] = toSheet(X0 + 0.5, Y0 + 0.5);
      let best: { meanAbs: number; ox: number; oy: number; exact: number } | null = null;
      let sourceGreyShare: number | null = null;
      if (Math.abs(W / (dpr * z) - W) < 1.0) {
        const bx = Math.floor(sx);
        const by = Math.floor(sy);
        const source = Buffer.from(await page.evaluate(([x, y, w, h]) => window.gateViewer?.levelGrey(x, y, w, h) ?? '', [bx - 6, by - 6, W + 12, H + 12] as const), 'base64');
        sourceGreyShare = source.reduce((s, v) => s + (v > 0 && v < 255 ? 1 : 0), 0) / source.length;
        for (let oy = 0; oy < 13; oy++) {
          for (let ox = 0; ox < 13; ox++) {
            let sum = 0;
            let same = 0;
            for (let y = 0; y < H; y++) {
              for (let x = 0; x < W; x++) {
                if (keep[y * W + x] !== 1) continue;
                const d = Math.abs((source[(oy + y) * (W + 12) + ox + x] ?? 0) - (grey[y * W + x] ?? 0));
                sum += d;
                if (d < 1) same++;
              }
            }
            const meanAbs = sum / kept;
            if (best === null || meanAbs < best.meanAbs) best = { meanAbs, ox: ox - 6, oy: oy - 6, exact: same / kept };
          }
        }
      }
      let greyCount = 0;
      for (let i = 0; i < W * H; i++) if (keep[i] === 1 && (grey[i] ?? 0) > 0.5 && (grey[i] ?? 0) < 254.5) greyCount++;
      shots.push({
        dpr,
        mode,
        snap,
        devicePixelRatio: st.devicePixelRatio,
        backing: st.canvas,
        hostDevice: [Number((st.host.w * dpr).toFixed(2)), Number((st.host.h * dpr).toFixed(2))],
        scale: st.scale,
        exactShare: best === null ? null : best.exact,
        greyShare: greyCount / kept,
        sourceGreyShare,
        meanAbsDiff: best === null ? null : Number(best.meanAbs.toFixed(3)),
        bestOffset: best === null ? null : [best.ox, best.oy],
        maskedShare: Number((1 - kept / (W * H)).toFixed(3)),
      });
    }
  }
  const pct = (v: number | null): string => (v === null ? 'n/a' : `${(v * 100).toFixed(4)} %`);
  record(
    'viewer-dpr',
    shots.map(
      (s) =>
        `scale factor ${String(s.dpr)} (devicePixelRatio ${String(s.devicePixelRatio)}), ${s.mode}${s.snap === 1 ? ', snapped' : ', NOT snapped'}: backing store ${String(s.backing[0])}x${String(s.backing[1])}, host ${String(s.hostDevice[0])}x${String(s.hostDevice[1])} device px, ` +
        `pixels identical to level 0: ${pct(s.exactShare)}, grey pixels ${pct(s.greyShare)}, best offset ${JSON.stringify(s.bestOffset)}, masked ${String(s.maskedShare)}`,
    ),
    shots,
  );

  for (const s of shots) {
    expect(s.devicePixelRatio, 'the scale factor is real').toBe(s.dpr);
    // The source is a bilevel scan at its native resolution: no grey in it.
    expect(s.sourceGreyShare, 'the level-0 source is bilevel').toBe(0);
    if (s.mode !== 'exact' || s.snap !== 1) continue;
    const label = `scale factor ${String(s.dpr)}, exact backing store, snapped`;
    expect(s.bestOffset, `${label}: no offset`).toEqual([0, 0]);
    if (s.dpr === 1.5) expect(Number((s.exactShare ?? 0).toFixed(4)), `${label}: share of pixels identical to level 0, to four decimals as the spike reported it`).toBeGreaterThanOrEqual(0.9986);
    else expect(s.exactShare, `${label}: share of pixels identical to level 0`).toBe(1);
  }
});
