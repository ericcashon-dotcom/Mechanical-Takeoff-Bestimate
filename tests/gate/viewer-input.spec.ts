/**
 * Gate check: the input checks [CV B6] inside the pinned Electron (docs/PLAN.md "Gate
 * before 1b"; docs/ARCHITECTURE.md 9.1, "Input facts in [CV B6] (wheel, pinch, middle drag,
 * capture, Space, blur, coalesced events)").
 *
 * A port of spikes/canvas-viewer/bench/b6-input.cjs: the same steps, the same viewer (the
 * copy in tests/gate/page/viewer/), and the spike's own pass conditions, unchanged. Two of
 * its rows are observations of what goes WRONG with the mistaken variant (a passive wheel
 * listener under a pinch; no pointer capture); the spike gave those no condition, and
 * neither does this test: they are written down.
 *
 * Input goes through the DevTools protocol, as in the spike. What cannot happen on Linux is
 * the same as there: Windows middle-click autoscroll, precision-touchpad gestures and
 * high-resolution wheels are NOT covered.
 */
import type { Page } from '@playwright/test';
import { attach, expect, record, test } from './support/gateFixtures';
import type { Gate } from './support/gateFixtures';

interface Snapshot {
  view: { zoom: number; cx: number; cy: number };
  s: Record<string, number> & { lastWheel?: { deltaY: number; deltaMode: number; ctrl: boolean } };
  band: { active: boolean; mx: number; my: number };
  vv: { scale: number; dpr: number; scrollY: number };
}

const snapshot = (page: Page): Promise<Snapshot> =>
  page.evaluate(() => {
    const V = window.V;
    if (V === undefined) throw new Error('no viewer');
    return {
      view: { ...V.view },
      s: Object.fromEntries(Object.entries(V.stats).filter(([k, v]) => typeof v === 'number' || k === 'lastWheel')) as Snapshot['s'],
      band: { ...V.band },
      vv: { scale: window.visualViewport?.scale ?? -1, dpr: window.devicePixelRatio, scrollY: window.scrollY + document.body.scrollTop + document.documentElement.scrollTop },
    };
  });
/** Makes the page itself scrollable, so that a wheel event that is not cancelled shows. */
const scrollable = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const h = document.documentElement;
    const b = document.body;
    h.style.overflow = 'auto';
    h.style.height = 'auto';
    b.style.overflow = 'visible';
    b.style.height = '5000px';
  });
const sleep = (page: Page, ms: number): Promise<void> => page.waitForTimeout(ms);

test('B6: wheel, pinch, middle drag, pointer capture, Space, blur and coalesced events behave as the viewer design assumes', async ({ app }) => {
  const gate: Gate = await attach(app);
  await gate.resize(1600, 900);
  const src = encodeURIComponent(gate.source('plan-arch-e-g4.pdf'));
  const open = async (query: string): Promise<Page> => {
    await gate.open('viewer.html', `src=${src}&n=200&top=60${query === '' ? '' : `&${query}`}`);
    return gate.page;
  };
  const out: { name: string; ok: boolean | null; detail: Record<string, unknown> }[] = [];
  /** `ok` null: an observation of the mistaken variant, with no condition (as in the spike). */
  const check = (name: string, ok: boolean | null, detail: Record<string, unknown>): void => void out.push({ name, ok, detail });

  for (const passive of [0, 1]) {
    const page = await open(`wheelPassive=${String(passive)}`);
    await scrollable(page);
    // 1. plain wheel: zooms about the cursor, the page does not scroll
    const before = await snapshot(page);
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, 100);
    await sleep(page, 300);
    const after = await snapshot(page);
    check(`wheel (listener passive=${String(passive)})`, passive === 1 ? after.vv.scrollY > 0 : after.vv.scrollY === 0 && after.view.zoom < before.view.zoom, {
      zoom: [before.view.zoom, after.view.zoom],
      scrollY: after.vv.scrollY,
      lastWheel: after.s.lastWheel,
      defaultPrevented: after.s.wheelDefaultPrevented,
    });
    // 2. Ctrl + wheel
    await page.evaluate(() => window.scrollTo(0, 0));
    const b2 = await snapshot(page);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await sleep(page, 300);
    const a2 = await snapshot(page);
    check(`ctrl+wheel (listener passive=${String(passive)})`, (a2.s.ctrlWheels ?? 0) > (b2.s.ctrlWheels ?? 0) && a2.vv.scale === 1 && a2.vv.dpr === b2.vv.dpr, {
      ctrlWheels: a2.s.ctrlWheels,
      zoom: [b2.view.zoom, a2.view.zoom],
      visualViewportScale: a2.vv.scale,
      dpr: [b2.vv.dpr, a2.vv.dpr],
      lastWheel: a2.s.lastWheel,
    });
    // 3. synthesised touchpad pinch
    const cdp = await page.context().newCDPSession(page);
    const b3 = await snapshot(page);
    try {
      await cdp.send('Input.synthesizePinchGesture', { x: 500, y: 400, scaleFactor: 2.0, relativeSpeed: 400, gestureSourceType: 'mouse' });
      await sleep(page, 400);
      const a3 = await snapshot(page);
      check(`pinch gesture (listener passive=${String(passive)})`, passive === 1 ? null : a3.vv.scale === 1 && a3.view.zoom > b3.view.zoom, {
        ctrlWheelsDelta: (a3.s.ctrlWheels ?? 0) - (b3.s.ctrlWheels ?? 0),
        zoom: [b3.view.zoom, a3.view.zoom],
        visualViewportScale: a3.vv.scale,
        lastWheel: a3.s.lastWheel,
        note: passive === 1 ? 'the mistaken variant; in the spike (Chromium 158 headless) the whole page pinch-zoomed to 2.0' : 'expected: the sheet zooms, the page does not',
      });
    } catch (err) {
      check(`pinch gesture (listener passive=${String(passive)})`, false, { error: String(err) });
    }
    await cdp.detach();
  }

  // 4a. pointerdown.preventDefault() for the middle button: is the mousedown still sent?
  {
    const page = await open('pdPrevent=1');
    await page.mouse.move(500, 400);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(520, 410);
    await page.mouse.up({ button: 'middle' });
    await sleep(page, 100);
    const a = await snapshot(page);
    check('pointerdown.preventDefault suppresses mousedown (so mousedown cannot cancel autoscroll)', a.s.autoscrollSuppressed === 0, { mousedownSeen: a.s.autoscrollSuppressed });
  }

  {
    const page = await open('');
    // 4. middle-button drag pans by exactly the mouse delta
    const b = await snapshot(page);
    await page.mouse.move(500, 400);
    await page.mouse.down({ button: 'middle' });
    for (let i = 1; i <= 10; i++) await page.mouse.move(500 + i * 13, 400 + i * 7);
    await page.mouse.up({ button: 'middle' });
    await sleep(page, 100);
    const a = await snapshot(page);
    const expected = [b.view.cx - 130 / b.view.zoom, b.view.cy - 70 / b.view.zoom] as const;
    const err = Math.hypot(a.view.cx - expected[0], a.view.cy - expected[1]) * b.view.zoom;
    check('middle-drag pans exactly', err < 1e-9 && (a.s.autoscrollSuppressed ?? 0) > 0 && !a.band.active, { errCssPx: err, autoscrollSuppressed: a.s.autoscrollSuppressed, bandStarted: a.band.active });

    // 5. pointer capture: drag from the canvas up into the bar above it and release there
    for (const capture of [true, false]) {
      await page.evaluate((c) => {
        window.__capture = c;
      }, capture);
      const b5 = await snapshot(page);
      await page.mouse.move(600, 300);
      await page.mouse.down({ button: 'middle' });
      for (let i = 1; i <= 10; i++) await page.mouse.move(600, 300 - i * 28);
      await page.mouse.up({ button: 'middle' });
      await sleep(page, 100);
      const a5 = await snapshot(page);
      check(`pointer capture=${String(capture)}`, capture ? (a5.s.captureMovesOutside ?? 0) > (b5.s.captureMovesOutside ?? 0) && (a5.s.ups ?? 0) > (b5.s.ups ?? 0) : null, {
        movesOutsideReceived: (a5.s.captureMovesOutside ?? 0) - (b5.s.captureMovesOutside ?? 0),
        upReceived: (a5.s.ups ?? 0) - (b5.s.ups ?? 0),
        cyMovedSheetPx: a5.view.cy - b5.view.cy,
        expectedSheetPx: 280 / b5.view.zoom,
        note: capture ? '' : 'the mistaken variant; in the spike the pan stopped at the edge and the pointerup was lost',
      });
      // release any stuck pan
      await page.mouse.move(600, 300);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.up({ button: 'middle' });
    }
    await page.evaluate(() => {
      window.__capture = true;
    });

    // 6. Space + left drag pans; no rubber band; key repeat seen; page not scrolled
    await scrollable(page);
    await page.mouse.click(700, 500);
    await page.keyboard.press('Escape');
    const b6 = await snapshot(page);
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.mouse.move(700, 500);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(700 - i * 20, 500);
    await page.mouse.up();
    await page.keyboard.up('Space');
    await sleep(page, 100);
    const a6 = await snapshot(page);
    check('space+drag pans', Math.abs((a6.view.cx - b6.view.cx) * b6.view.zoom - 100) < 1e-6 && !a6.band.active && a6.vv.scrollY === 0, {
      movedCssPx: (a6.view.cx - b6.view.cx) * b6.view.zoom,
      bandStarted: a6.band.active,
      keyRepeatsSeen: (a6.s.keySpaceRepeats ?? 0) - (b6.s.keySpaceRepeats ?? 0),
      scrollY: a6.vv.scrollY,
    });
    // window blur while Space is held must not leave the viewer stuck in pan mode
    await page.keyboard.down('Space');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    const b7 = await snapshot(page);
    await page.mouse.move(700, 500);
    await page.mouse.down();
    await page.mouse.move(650, 500);
    await page.mouse.up();
    await sleep(page, 50);
    const a7 = await snapshot(page);
    check('blur clears space-pan', a7.view.cx === b7.view.cx && a7.band.active, { cxDelta: a7.view.cx - b7.view.cx, bandStarted: a7.band.active });
    await page.keyboard.up('Space');
    await page.keyboard.press('Escape');
  }

  // 7. coalesced pointer events for the rubber band while the main thread is busy
  {
    const page = await open('');
    await page.mouse.click(300, 300);
    await page.evaluate(() => {
      const s = window.V?.stats;
      if (s === undefined) throw new Error('no viewer');
      s.pointermoves = 0;
      s.coalesced = 0;
      s.rawupdates = 0;
      s.maxCoalesced = 0;
      window.__busy = true;
      const loop = (): void => {
        if (window.__busy !== true) return;
        const t = performance.now();
        while (performance.now() - t < 80) {
          // keep the thread busy for 80 ms of every frame
        }
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    // Sent without waiting for each: many moves per frame.
    const sent: Promise<void>[] = [];
    for (let i = 0; i < 60; i++) sent.push(page.mouse.move(300 + i * 5, 300 + i * 2));
    await page.mouse.move(300 + 60 * 5, 300 + 60 * 2);
    await Promise.all(sent);
    await sleep(page, 300);
    const r = await page.evaluate(() => {
      window.__busy = false;
      const V = window.V;
      if (V === undefined) throw new Error('no viewer');
      const s = V.stats as Record<string, number>;
      const top = document.getElementById('host')?.getBoundingClientRect().top ?? 0;
      return { pointermoves: s.pointermoves ?? 0, coalesced: s.coalesced ?? 0, maxCoalesced: s.maxCoalesced ?? 0, rawupdates: s.rawupdates ?? 0, bandEnd: [V.band.mx, V.band.my + top] };
    });
    check('coalesced pointer events under load', r.coalesced > r.pointermoves && r.bandEnd[0] === 600 && r.bandEnd[1] === 420, r);
  }

  record(
    'viewer-input',
    out.map((c) => `${c.ok === null ? 'observed' : c.ok ? 'pass' : 'FAIL'}  ${c.name}: ${JSON.stringify(c.detail)}`),
    out,
  );
  expect(out.length).toBe(13);
  for (const c of out) if (c.ok !== null) expect(c.ok, `${c.name}: ${JSON.stringify(c.detail)}`).toBe(true);
});
