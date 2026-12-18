'use strict';
// B6: input handling checks (pass/fail facts, not timings). Runs in headless Chromium on Linux:
// anything Windows-specific (middle-click autoscroll, precision-touchpad gestures, Windows browser zoom UI)
// can only be approximated here and is reported as such.
const L = require('./lib.cjs');
const out = {};
const check = (name, ok, detail) => { out[name] = { ok, ...detail }; console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(detail)); };
(async () => {
  const env = await L.launch();
  const open = (q, o) => L.openViewer(env, `n=200&top=60&${q}`, o);
  const st = (page) => page.evaluate(() => ({ view: window.V.view, s: Object.fromEntries(Object.entries(window.V.stats).filter(([k, v]) => typeof v === 'number' || k === 'lastWheel')), band: { ...window.V.band }, vv: { scale: visualViewport.scale, dpr: devicePixelRatio, scrollY: scrollY + document.body.scrollTop + document.documentElement.scrollTop, pageTop: visualViewport.pageTop }, active: document.activeElement && document.activeElement.id }));
  const scrollable = (page) => page.evaluate(() => { const h = document.documentElement, b = document.body; h.style.overflow = 'auto'; h.style.height = 'auto'; b.style.overflow = 'visible'; b.style.height = '5000px'; });

  // 1. plain wheel: zooms about the cursor, page does not scroll
  for (const passive of [0, 1]) {
    const { page, ctx } = await open(`wheelPassive=${passive}`);
    await scrollable(page);
    const X = 400, Y = 300; // CSS px in page; host starts at y=60
    const before = await st(page);
    const sheetBefore = await page.evaluate(([X, Y]) => { const r = document.getElementById('host').getBoundingClientRect(); return window.V.screenToSheet ? null : null; }, [X, Y]);
    await page.mouse.move(X, Y); await page.mouse.wheel(0, 100); await L.sleep(300); // scroll DOWN (zoom out): at scrollY 0 only a downward wheel could scroll the page
    const after = await st(page);
    // where is the sheet point that was under the cursor now? (only meaningful without page scroll)
    check(`wheel (listener passive=${passive})`, passive ? after.vv.scrollY > 0 : (after.vv.scrollY === 0 && after.view.zoom < before.view.zoom), { zoom: [before.view.zoom, after.view.zoom], scrollY: after.vv.scrollY, lastWheel: after.s.lastWheel, defaultPrevented: after.s.wheelDefaultPrevented });
    // 2. ctrl+wheel (what a mouse with Ctrl held and a precision touchpad pinch both deliver to the page)
    await page.evaluate(() => scrollTo(0, 0));
    const b2 = await st(page);
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control'); await L.sleep(300);
    const a2 = await st(page);
    check(`ctrl+wheel (listener passive=${passive})`, a2.s.ctrlWheels > b2.s.ctrlWheels && a2.vv.scale === 1 && a2.vv.dpr === b2.vv.dpr, { ctrlWheels: a2.s.ctrlWheels, zoom: [b2.view.zoom, a2.view.zoom], visualViewportScale: a2.vv.scale, dpr: [b2.vv.dpr, a2.vv.dpr], lastWheel: a2.s.lastWheel });
    // 3. synthesized touchpad pinch (CDP Input.synthesizePinchGesture)
    const cdp = await ctx.newCDPSession(page);
    const b3 = await st(page);
    try {
      await cdp.send('Input.synthesizePinchGesture', { x: 500, y: 400, scaleFactor: 2.0, relativeSpeed: 400, gestureSourceType: 'mouse' });
      await L.sleep(400);
      const a3 = await st(page);
      check(`pinch gesture (listener passive=${passive})`, passive ? true : (a3.vv.scale === 1 && a3.view.zoom > b3.view.zoom), { ctrlWheelsDelta: a3.s.ctrlWheels - b3.s.ctrlWheels, zoom: [b3.view.zoom, a3.view.zoom], visualViewportScale: a3.vv.scale, lastWheel: a3.s.lastWheel, note: passive ? 'expected: page (visual viewport) zooms instead of the sheet' : 'expected: sheet zooms, page does not' });
    } catch (e) { check(`pinch gesture (listener passive=${passive})`, false, { error: e.message }); }
    await ctx.close();
  }

  // 4a. the pointerdown-preventDefault variant: does mousedown still fire?
  {
    const { page, ctx } = await open('pdPrevent=1');
    await page.mouse.move(500, 400); await page.mouse.down({ button: 'middle' }); await page.mouse.move(520, 410); await page.mouse.up({ button: 'middle' }); await L.sleep(100);
    const a = await st(page);
    check('pointerdown.preventDefault suppresses mousedown (so mousedown cannot cancel autoscroll)', a.s.autoscrollSuppressed === 0, { mousedownSeen: a.s.autoscrollSuppressed });
    await ctx.close();
  }
  // 4. middle-button drag pans by exactly the mouse delta; mousedown default prevented (autoscroll suppression)
  {
    const { page, ctx } = await open('');
    const pt = await page.evaluate(() => { const v = window.V.view; return [v.cx, v.cy]; });
    const b = await st(page);
    await page.mouse.move(500, 400); await page.mouse.down({ button: 'middle' });
    for (let i = 1; i <= 10; i++) await page.mouse.move(500 + i * 13, 400 + i * 7);
    await page.mouse.up({ button: 'middle' }); await L.sleep(100);
    const a = await st(page);
    // the view centre must have moved by -(130, 70) CSS px / zoom
    const ex = [b.view.cx - 130 / b.view.zoom, b.view.cy - 70 / b.view.zoom];
    const err = Math.hypot(a.view.cx - ex[0], a.view.cy - ex[1]) * b.view.zoom;
    check('middle-drag pans exactly', err < 1e-9 && a.s.autoscrollSuppressed > 0 && !a.band.active, { errCssPx: err, autoscrollSuppressed: a.s.autoscrollSuppressed, bandStarted: a.band.active, note: 'Windows middle-click autoscroll itself cannot occur on Linux Chromium; only preventDefault on mousedown(button 1) is verified here' });

    // 5. pointer capture: drag from the canvas up into the "toolbar" (y < 60) and release there
    for (const capture of [true, false]) {
      await page.evaluate((c) => { window.__capture = c; }, capture);
      const b5 = await st(page);
      await page.mouse.move(600, 300); await page.mouse.down({ button: 'middle' });
      for (let i = 1; i <= 10; i++) await page.mouse.move(600, 300 - i * 28); // ends at y=20, outside host
      await page.mouse.up({ button: 'middle' }); await L.sleep(100);
      const a5 = await st(page);
      check(`pointer capture=${capture}`, capture ? (a5.s.captureMovesOutside > b5.s.captureMovesOutside && a5.s.ups > b5.s.ups) : true, { movesOutsideReceived: a5.s.captureMovesOutside - b5.s.captureMovesOutside, upReceived: a5.s.ups - b5.s.ups, cyMovedSheetPx: a5.view.cy - b5.view.cy, expectedSheetPx: 280 / b5.view.zoom, note: capture ? '' : 'without capture the pan stops at the edge and the pointerup is lost: the pan stays stuck on' });
      // release any stuck pan
      await page.mouse.move(600, 300); await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' });
    }
    await page.evaluate(() => { window.__capture = true; });

    // 6. space + left drag pans; does not start the rubber band; key repeat seen; page not scrolled
    await scrollable(page);
    await page.mouse.click(700, 500); // focus canvas; starts a band
    await page.keyboard.press('Escape');
    const b6 = await st(page);
    await page.keyboard.down('Space'); await page.keyboard.down('Space'); await page.keyboard.down('Space');
    await page.mouse.move(700, 500); await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(700 - i * 20, 500);
    await page.mouse.up(); await page.keyboard.up('Space'); await L.sleep(100);
    const a6 = await st(page);
    check('space+drag pans', Math.abs((a6.view.cx - b6.view.cx) * b6.view.zoom - 100) < 1e-6 && !a6.band.active && a6.vv.scrollY === 0, { movedCssPx: (a6.view.cx - b6.view.cx) * b6.view.zoom, bandStarted: a6.band.active, keyRepeatsSeen: a6.s.keySpaceRepeats - b6.s.keySpaceRepeats, scrollY: a6.vv.scrollY });
    // window blur while space is held must not leave the app stuck in pan mode
    await page.keyboard.down('Space'); await page.evaluate(() => window.dispatchEvent(new Event('blur'))); 
    const b7 = await st(page);
    await page.mouse.move(700, 500); await page.mouse.down(); await page.mouse.move(650, 500); await page.mouse.up(); await L.sleep(50);
    const a7 = await st(page);
    check('blur clears space-pan', a7.view.cx === b7.view.cx && a7.band.active, { cxDelta: a7.view.cx - b7.view.cx, bandStarted: a7.band.active });
    await page.keyboard.up('Space'); await page.keyboard.press('Escape');
    await ctx.close();
  }

  // 7. coalesced pointer events for the rubber band when the main thread is busy
  {
    const { page, ctx } = await open('');
    await page.mouse.click(300, 300);
    await page.evaluate(() => { const s = window.V.stats; s.pointermoves = 0; s.coalesced = 0; s.rawupdates = 0; s.maxCoalesced = 0; window.__busy = true; const loop = () => { if (!window.__busy) return; const t = performance.now(); while (performance.now() - t < 80) {} requestAnimationFrame(loop); }; requestAnimationFrame(loop); });
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) { page.mouse.move(300 + i * 5, 300 + i * 2); } // fire-and-forget: many moves per frame
    await page.mouse.move(300 + 60 * 5, 300 + 60 * 2);
    await L.sleep(300);
    const r = await page.evaluate(() => { window.__busy = false; const s = window.V.stats; const r = document.getElementById('host').getBoundingClientRect(); return { pointermoves: s.pointermoves, coalesced: s.coalesced, maxCoalesced: s.maxCoalesced, rawupdates: s.rawupdates, bandEnd: [window.V.band.mx, window.V.band.my + r.top] }; });
    check('coalesced pointer events under load', r.coalesced > r.pointermoves && r.bandEnd[0] === 600 && r.bandEnd[1] === 420, { ...r, ms: Date.now() - t0, note: 'pointermove is dispatched once per frame; getCoalescedEvents() returns the skipped samples; the rubber band must use the last one' });
    await ctx.close();
  }
  L.save('b6-input.json', out);
  await env.browser.close(); env.server.close();
})().catch((e) => { console.error(e); process.exit(1); });
