/**
 * Pointer, wheel and Space routing (docs/ARCHITECTURE.md 9.11), with synthetic events and a
 * fake engine. The facts themselves were measured in the pinned Electron by the Stage 1a
 * gate; this file holds the router to them.
 */
import { describe, expect, it } from 'vitest';
import { screenToSheet } from '../../../src/core/index';
import type { Point, View } from '../../../src/core/index';
import { InputRouter, WHEEL_MAX_DELTA_PX, WHEEL_ZOOM_PER_PX, wheelZoomFactor } from '../../../src/engine/input';
import type { InputTarget, PointerLike, ToolPointerEvent } from '../../../src/engine/input';
import type { Tool } from '../../../src/engine/tools/tool';
import { VIEWPORT, viewOf } from './support';

interface Fake {
  readonly target: InputTarget;
  readonly router: InputRouter;
  view: View | null;
  tool: Tool | null;
  readonly log: string[];
  readonly downs: ToolPointerEvent[];
  readonly moves: ToolPointerEvent[];
  readonly ups: ToolPointerEvent[];
  readonly pans: Point[];
  readonly zooms: { at: Point; factor: number }[];
  readonly captured: Set<number>;
  cursor: string;
  pointer: Point | null;
  keys: boolean;
}

const ORIGIN = { left: 12.5, top: 37.25 };

function make(): Fake {
  const downs: ToolPointerEvent[] = [];
  const moves: ToolPointerEvent[] = [];
  const ups: ToolPointerEvent[] = [];
  const fake = {
    view: viewOf(1.25, 2000.5, 1500.25) as View | null,
    log: [] as string[],
    downs,
    moves,
    ups,
    pans: [] as Point[],
    zooms: [] as { at: Point; factor: number }[],
    captured: new Set<number>(),
    cursor: 'tool',
    pointer: null as Point | null,
    keys: true,
    tool: {
      id: 'draw',
      cursor: () => 'crosshair',
      onPointerDown: (e) => downs.push(e),
      onPointerMove: (e) => moves.push(e),
      onPointerUp: (e) => ups.push(e),
      cancel: () => undefined,
    } as Tool | null,
  };
  const target: InputTarget = {
    hostOrigin: () => ORIGIN,
    viewState: () => (fake.view === null ? null : { view: fake.view, viewport: VIEWPORT }),
    panBy: (dx, dy) => {
      fake.pans.push({ x: dx, y: dy });
    },
    zoomAt: (at, factor) => {
      fake.zooms.push({ at, factor });
    },
    activeTool: () => fake.tool,
    setPointerCapture: (id) => {
      fake.captured.add(id);
    },
    releasePointerCapture: (id) => {
      fake.captured.delete(id);
    },
    setCursorMode: (mode) => {
      fake.cursor = mode;
    },
    pointerAt: (screen) => {
      fake.pointer = screen;
    },
    keysAllowed: () => fake.keys,
  };
  return Object.assign(fake, { target, router: new InputRouter(target) });
}

function pointer(x: number, y: number, extra: Partial<PointerLike> = {}): PointerLike {
  return { pointerId: 1, clientX: x, clientY: y, button: 0, buttons: 1, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, pointerType: 'mouse', timeStamp: 100, ...extra };
}

function prevented(): { preventDefault(): void; readonly count: number } {
  let count = 0;
  return {
    preventDefault: () => {
      count++;
    },
    get count() {
      return count;
    },
  };
}

describe('the press a tool gets', () => {
  it('comes from the mousedown, with its click count and the unrounded position of the pointerdown', () => {
    const f = make();
    // What Chromium gives: float32, a fraction of a pixel.
    const x = Math.fround(400.37);
    const y = Math.fround(300.62);
    f.router.pointerDown(pointer(x, y, { shiftKey: true }));
    expect(f.downs).toHaveLength(0); // not yet: the click count is on the mousedown
    f.router.mouseDown(Object.assign(prevented(), { button: 0, detail: 1 }));
    expect(f.downs).toHaveLength(1);
    const e = f.downs[0];
    expect(e?.screen).toEqual({ x: x - ORIGIN.left, y: y - ORIGIN.top });
    expect(Number.isInteger(e?.screen.x)).toBe(false);
    // Converted once, exactly, with the view of that moment.
    expect(e?.sheet).toEqual(screenToSheet(viewOf(1.25, 2000.5, 1500.25), VIEWPORT, { x: x - ORIGIN.left, y: y - ORIGIN.top }));
    expect(e?.clickCount).toBe(1);
    expect(e?.button).toBe(0);
    expect(e?.modifiers).toEqual({ shift: true, ctrl: false, alt: false, meta: false });
    expect(e?.pointerType).toBe('mouse');
    expect(f.captured.has(1)).toBe(true);
  });

  it('carries the click count of a double-click: 1, then 2', () => {
    const f = make();
    for (const detail of [1, 2, 3]) {
      f.router.pointerDown(pointer(400, 300));
      f.router.mouseDown(Object.assign(prevented(), { button: 0, detail }));
      f.router.pointerUp(pointer(400, 300, { buttons: 0 }));
    }
    expect(f.downs.map((e) => e.clickCount)).toEqual([1, 2, 3]);
    expect(f.ups.map((e) => e.clickCount)).toEqual([1, 2, 3]);
    expect(f.captured.size).toBe(0);
  });

  it('never prevents the default of a left mousedown (the click count depends on it)', () => {
    const f = make();
    const e = Object.assign(prevented(), { button: 0, detail: 1 });
    f.router.pointerDown(pointer(400, 300));
    f.router.mouseDown(e);
    expect(e.count).toBe(0);
  });

  it('delivers a touch press at once, as a single click', () => {
    const f = make();
    f.router.pointerDown(pointer(400.5, 300.5, { pointerType: 'touch' }));
    expect(f.downs.map((e) => [e.clickCount, e.pointerType])).toEqual([[1, 'touch']]);
  });

  it('gives no tool events while there is no tool to take them (takeoff hidden), but still navigates', () => {
    const f = make();
    f.tool = null;
    f.router.pointerDown(pointer(400, 300));
    f.router.mouseDown(Object.assign(prevented(), { button: 0, detail: 1 }));
    f.router.pointerMove(pointer(410, 300));
    f.router.pointerUp(pointer(410, 300, { buttons: 0 }));
    expect(f.downs).toHaveLength(0);
    expect(f.moves).toHaveLength(0);
    f.router.wheel(Object.assign(prevented(), { clientX: 410, clientY: 300, deltaY: -100, deltaMode: 0, ctrlKey: false }));
    expect(f.zooms).toHaveLength(1);
    f.router.pointerDown(pointer(400, 300, { button: 1, buttons: 4 }));
    f.router.pointerMove(pointer(420, 310, { buttons: 4 }));
    expect(f.pans).toEqual([{ x: 20, y: 10 }]);
  });

  it('moves are converted with the last coalesced sample', () => {
    const f = make();
    const samples = [pointer(401.25, 300), pointer(405.5, 301.75), pointer(409.75, 303.5)];
    f.router.pointerMove({ ...pointer(409.75, 303.5), getCoalescedEvents: () => samples });
    expect(f.moves).toHaveLength(1);
    expect(f.moves[0]?.screen).toEqual({ x: 409.75 - ORIGIN.left, y: 303.5 - ORIGIN.top });
    expect(f.router.stats.coalescedMax).toBe(3);
    expect(f.pointer).toEqual({ x: 409.75 - ORIGIN.left, y: 303.5 - ORIGIN.top });
  });
});

describe('navigation', () => {
  it('middle-drag pans, is captured, never reaches the tool, and its mousedown cancels autoscroll', () => {
    const f = make();
    f.router.pointerDown(pointer(400, 300, { button: 1, buttons: 4 }));
    const mouse = Object.assign(prevented(), { button: 1, detail: 1 });
    f.router.mouseDown(mouse);
    expect(mouse.count).toBe(1);
    expect(f.captured.has(1)).toBe(true);
    expect(f.cursor).toBe('grabbing');
    f.router.pointerMove(pointer(410.5, 295.25, { buttons: 4 }));
    f.router.pointerMove(pointer(430.5, 295.25, { buttons: 4 }));
    expect(f.pans).toEqual([
      { x: 10.5, y: -4.75 },
      { x: 20, y: 0 },
    ]);
    f.router.pointerUp(pointer(430.5, 295.25, { button: 1, buttons: 0 }));
    expect(f.cursor).toBe('tool');
    expect(f.captured.size).toBe(0);
    expect(f.downs).toHaveLength(0);
    expect(f.ups).toHaveLength(0);
    const aux = Object.assign(prevented(), { button: 1, detail: 1 });
    f.router.auxClick(aux);
    expect(aux.count).toBe(1);
    // After the pan the tool is told where the resting pointer is now (a plain move, no button).
    expect(f.moves.at(-1)).toMatchObject({ button: -1, buttons: 0, clickCount: 0 });
  });

  it('Space + left-drag pans in any tool; auto-repeat is ignored; key-up and blur end it', () => {
    const f = make();
    const down = Object.assign(prevented(), { code: 'Space', repeat: false });
    f.router.keyDown(down);
    expect(down.count).toBe(1);
    expect(f.cursor).toBe('grab');
    const repeat = Object.assign(prevented(), { code: 'Space', repeat: true });
    f.router.keyDown(repeat);
    expect(repeat.count).toBe(1); // still prevented: the page must not scroll
    f.router.pointerDown(pointer(400, 300));
    f.router.mouseDown(Object.assign(prevented(), { button: 0, detail: 1 }));
    expect(f.downs).toHaveLength(0);
    f.router.pointerMove(pointer(390, 310));
    expect(f.pans).toEqual([{ x: -10, y: 10 }]);
    // Space released during the drag: the drag goes on until the button is released.
    const up = Object.assign(prevented(), { code: 'Space', repeat: false });
    f.router.keyUp(up);
    expect(up.count).toBe(1);
    f.router.pointerMove(pointer(380, 310));
    expect(f.pans).toHaveLength(2);
    f.router.pointerUp(pointer(380, 310, { buttons: 0 }));
    expect(f.cursor).toBe('tool');
    // Now a left press is the tool's again.
    f.router.pointerDown(pointer(400, 300));
    f.router.mouseDown(Object.assign(prevented(), { button: 0, detail: 1 }));
    expect(f.downs).toHaveLength(1);
    f.router.pointerUp(pointer(400, 300, { buttons: 0 }));

    f.router.keyDown(Object.assign(prevented(), { code: 'Space', repeat: false }));
    expect(f.router.spaceHeld).toBe(true);
    f.router.windowBlur();
    expect(f.router.spaceHeld).toBe(false);
    expect(f.cursor).toBe('tool');
  });

  it('leaves Space alone while a text box or a dialog has the keyboard', () => {
    const f = make();
    f.keys = false;
    const e = Object.assign(prevented(), { code: 'Space', repeat: false });
    f.router.keyDown(e);
    expect(e.count).toBe(0);
    expect(f.router.spaceHeld).toBe(false);
    const other = Object.assign(prevented(), { code: 'KeyD', repeat: false });
    f.keys = true;
    f.router.keyDown(other);
    expect(other.count).toBe(0);
  });

  it('a lost capture or a cancelled pointer ends the pan', () => {
    const f = make();
    f.router.pointerDown(pointer(400, 300, { button: 1, buttons: 4 }));
    expect(f.router.panning).toBe(true);
    f.router.pointerLost({ pointerId: 1 });
    expect(f.router.panning).toBe(false);
    f.router.pointerMove(pointer(450, 300, { buttons: 0 }));
    expect(f.pans).toHaveLength(0);
    f.router.pointerDown(pointer(400, 300, { button: 1, buttons: 4 }));
    f.router.windowBlur();
    expect(f.router.panning).toBe(false);
    expect(f.captured.size).toBe(0);
  });

  it('the wheel always prevents the default and zooms about the unrounded pointer position', () => {
    const f = make();
    f.router.pointerMove(pointer(Math.fround(400.37), Math.fround(300.62), { buttons: 0 }));
    const e = Object.assign(prevented(), { clientX: 400, clientY: 301, deltaY: -100, deltaMode: 0, ctrlKey: false });
    f.router.wheel(e);
    expect(e.count).toBe(1);
    expect(f.zooms).toEqual([{ at: { x: Math.fround(400.37) - ORIGIN.left, y: Math.fround(300.62) - ORIGIN.top }, factor: Math.exp(100 * WHEEL_ZOOM_PER_PX) }]);
    // With no sheet the default is still prevented.
    f.view = null;
    const none = Object.assign(prevented(), { clientX: 400, clientY: 301, deltaY: -100, deltaMode: 0, ctrlKey: false });
    f.router.wheel(none);
    expect(none.count).toBe(1);
    expect(f.zooms).toHaveLength(1);
  });

  it('uses the wheel event\'s own position when the pointer was last seen somewhere else', () => {
    const f = make();
    f.router.pointerMove(pointer(100.5, 100.5, { buttons: 0 }));
    f.router.wheel(Object.assign(prevented(), { clientX: 400, clientY: 301, deltaY: 100, deltaMode: 0, ctrlKey: false }));
    expect(f.zooms[0]?.at).toEqual({ x: 400 - ORIGIN.left, y: 301 - ORIGIN.top });
  });

  it('after a wheel zoom the tool is told where the resting pointer is in the new view', () => {
    const f = make();
    f.router.pointerMove(pointer(400.5, 300.5, { buttons: 0 }));
    const before = f.moves.length;
    f.view = viewOf(2.5, 1800, 1400);
    f.router.wheel(Object.assign(prevented(), { clientX: 400, clientY: 300, deltaY: -100, deltaMode: 0, ctrlKey: false }));
    expect(f.moves).toHaveLength(before + 1);
    expect(f.moves.at(-1)?.sheet).toEqual(screenToSheet(viewOf(2.5, 1800, 1400), VIEWPORT, { x: 400.5 - ORIGIN.left, y: 300.5 - ORIGIN.top }));
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in for a negative delta, by the same factor back for the opposite one', () => {
    const zoomIn = wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false });
    const zoomOut = wheelZoomFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false });
    expect(zoomIn).toBeGreaterThan(1);
    expect(zoomIn * zoomOut).toBeCloseTo(1, 12);
  });

  it('counts lines and pages in pixels, gives Ctrl + wheel (a pinch) more, and limits one event', () => {
    expect(wheelZoomFactor({ deltaY: -3, deltaMode: 1, ctrlKey: false })).toBe(wheelZoomFactor({ deltaY: -120, deltaMode: 0, ctrlKey: false }));
    expect(wheelZoomFactor({ deltaY: -10, deltaMode: 0, ctrlKey: true })).toBe(wheelZoomFactor({ deltaY: -50, deltaMode: 0, ctrlKey: false }));
    const most = Math.exp(WHEEL_MAX_DELTA_PX * WHEEL_ZOOM_PER_PX);
    expect(wheelZoomFactor({ deltaY: -100000, deltaMode: 0, ctrlKey: false })).toBe(most);
    expect(wheelZoomFactor({ deltaY: -1, deltaMode: 2, ctrlKey: false })).toBe(most);
    expect(wheelZoomFactor({ deltaY: Number.NaN, deltaMode: 0, ctrlKey: false })).toBe(1);
    expect(wheelZoomFactor({ deltaY: 0, deltaMode: 0, ctrlKey: false })).toBe(1);
  });
});
