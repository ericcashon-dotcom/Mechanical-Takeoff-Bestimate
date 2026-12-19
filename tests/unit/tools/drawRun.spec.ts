/**
 * The Draw run tool as a state machine (docs/ARCHITECTURE.md section 10, Draw run, steps 1
 * to 4), driven by synthetic events against a real core document store.
 */
import { describe, expect, it } from 'vitest';
import { CoreError, createRun, removeLastVertex, screenToSheet, segmentLengthsFt, setCalibration, sheetToScreen } from '../../../src/core/index';
import type { Point, Run } from '../../../src/core/index';
import { makeOverlayContext } from '../../../src/engine/overlay';
import { constantStyles } from '../../../src/engine/styles';
import { DRAW_HINT_DRAWING, DRAW_HINT_START, MIN_CLICK_SPACING_CSS_PX, createDrawRunTool } from '../../../src/engine/tools/drawRun';
import { NO_SCALE_MESSAGE } from '../../../src/engine/tools/host';
import { NOW, RecordingContext, VIEWPORT, asContext, calibrate, makeHost, makeProject, pointerAt, pressSheet, viewOf } from '../engine/support';
import type { TestHost, TestProject } from '../engine/support';

function setup(options: { calibrated?: boolean } = {}): { project: TestProject; host: TestHost; tool: ReturnType<typeof createDrawRunTool> } {
  const project = makeProject();
  if (options.calibrated !== false) calibrate(project);
  const host = makeHost(project);
  return { project, host, tool: createDrawRunTool(host) };
}

function runs(project: TestProject): Run[] {
  const doc = project.store.getState();
  return doc.runOrder.map((id) => doc.runs[id]).filter((run): run is Run => run !== undefined);
}

function points(run: Run | undefined): Point[] {
  return (run?.vertices ?? []).map((v) => ({ x: v.x, y: v.y }));
}

describe('Draw run: clicks', () => {
  it('stores nothing for the first click, creates the run on the second and appends after that', () => {
    const { project, host, tool } = setup();
    expect(tool.state()).toBe('idle');
    expect(tool.hint()).toBe(DRAW_HINT_START);

    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    expect(tool.state()).toBe('started');
    expect(tool.hint()).toBe(DRAW_HINT_DRAWING);
    expect(runs(project)).toHaveLength(0);
    const before = project.store.getState();

    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    expect(tool.state()).toBe('drawing');
    expect(runs(project)).toHaveLength(1);
    expect(points(runs(project)[0])).toEqual([
      { x: 500, y: 500 },
      { x: 900, y: 500 },
    ]);
    expect(tool.runId()).toBe(runs(project)[0]?.id);
    expect(project.store.getState()).not.toBe(before);

    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 800 }));
    expect(runs(project)).toHaveLength(1);
    expect(points(runs(project)[0])).toEqual([
      { x: 500, y: 500 },
      { x: 900, y: 500 },
      { x: 900, y: 800 },
    ]);
    // Lengths are derived from the geometry, never stored: 400 px and 300 px at 0.05 ft per px.
    expect(segmentLengthsFt(project.store.getState(), runs(project)[0]?.id ?? '')).toEqual([20, 15]);
    expect(Object.keys(runs(project)[0] ?? {}).sort()).toEqual(['id', 'number', 'props', 'sheetId', 'vertices']);
  });

  it('stores the click exactly where it was: fractional coordinates are not rounded', () => {
    const { project, host, tool } = setup();
    host.view = viewOf(0.7331, 1987.25, 1502.5);
    // What a PointerEvent gives: float32 client coordinates, here at a fractional position.
    const first = { x: Math.fround(100.37), y: Math.fround(200.62) };
    const second = { x: Math.fround(733.13), y: Math.fround(455.87) };
    expect(first.x).not.toBe(100.37);
    expect(Number.isInteger(first.x)).toBe(false);
    tool.onPointerDown?.(pointerAt(host.view, first));
    tool.onPointerDown?.(pointerAt(host.view, second));
    const stored = points(runs(project)[0]);
    expect(stored).toEqual([screenToSheet(host.view, VIEWPORT, first), screenToSheet(host.view, VIEWPORT, second)]);
    // ... and they are where the pointer was, to well under a thousandth of a pixel.
    const back = stored.map((p) => sheetToScreen(host.view, VIEWPORT, p));
    expect(Math.abs((back[0]?.x ?? 0) - first.x)).toBeLessThan(1e-9);
    expect(Math.abs((back[1]?.y ?? 0) - second.y)).toBeLessThan(1e-9);
    // A whole-pixel click (what a MouseEvent would have given) would have been somewhere else.
    expect(stored[0]).not.toEqual(screenToSheet(host.view, VIEWPORT, { x: 100, y: 201 }));
  });

  it('ignores buttons other than the left one', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.({ ...pressSheet(host, { x: 500, y: 500 }), button: 2 });
    expect(tool.state()).toBe('idle');
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerDown?.({ ...pressSheet(host, { x: 900, y: 500 }), button: 1 });
    expect(tool.state()).toBe('started');
    expect(runs(project)).toHaveLength(0);
  });

  it('gives every run and vertex its own id', () => {
    const { project, host, tool } = setup();
    for (const p of [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 200, y: 200 },
    ])
      tool.onPointerDown?.(pressSheet(host, p));
    tool.onKeyDown?.({ key: 'Enter', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false });
    for (const p of [
      { x: 300, y: 300 },
      { x: 400, y: 300 },
    ])
      tool.onPointerDown?.(pressSheet(host, p));
    const all = runs(project);
    expect(all.map((r) => r.number)).toEqual([1, 2]);
    const ids = all.flatMap((r) => [r.id, ...r.vertices.map((v) => v.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('Draw run: the double-click rule', () => {
  it('ends the run on a press with a click count of 2 and adds no point', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 800 }));
    const before = project.store.getState();
    // The second press of the double-click, at a place that is NOT near the last vertex: the count alone decides.
    tool.onPointerDown?.(pressSheet(host, { x: 1200, y: 900 }, 2));
    expect(tool.state()).toBe('idle');
    expect(project.store.getState()).toBe(before);
    expect(runs(project)[0]?.vertices).toHaveLength(3);
    expect(tool.hint()).toBe(DRAW_HINT_START);
  });

  it('a real double-click on the last point: the first press is too close to add, the second ends', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    // The way a user finishes: click the end point, then double-click somewhere else.
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 800 }, 1));
    tool.onPointerDown?.(pressSheet(host, { x: 900.4, y: 800.3 }, 2));
    expect(tool.state()).toBe('idle');
    expect(points(runs(project)[0])).toEqual([
      { x: 500, y: 500 },
      { x: 900, y: 500 },
      { x: 900, y: 800 },
    ]);
  });

  it('drops a start point that has no segment yet', () => {
    const { project, host, tool } = setup();
    const before = project.store.getState();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }, 1));
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }, 2));
    expect(tool.state()).toBe('idle');
    expect(project.store.getState()).toBe(before);
    expect(runs(project)).toHaveLength(0);
  });

  it('does nothing else: a press with a click count of 2 or more never starts a run either', () => {
    const { project, host, tool } = setup();
    for (const count of [2, 3, 4]) {
      tool.onPointerDown?.(pressSheet(host, { x: 700, y: 700 }, count));
      expect(tool.state()).toBe('idle');
    }
    expect(runs(project)).toHaveLength(0);
    // The next single click starts a new run at its own place.
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 100 }));
    expect(points(runs(project)[0])).toEqual([
      { x: 100, y: 100 },
      { x: 300, y: 100 },
    ]);
  });

  it('ignores a single click closer than 2 screen pixels to the last vertex, at any zoom', () => {
    expect(MIN_CLICK_SPACING_CSS_PX).toBe(2);
    for (const zoom of [0.25, 1, 4]) {
      const { project, host, tool } = setup();
      host.view = viewOf(zoom, 2000, 1500);
      const justUnder = 1.99 / zoom;
      const justOver = 2.01 / zoom;
      tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
      // Too close to the start point: no run.
      tool.onPointerDown?.(pressSheet(host, { x: 500 + justUnder, y: 500 }));
      expect(tool.state()).toBe('started');
      expect(runs(project)).toHaveLength(0);
      tool.onPointerDown?.(pressSheet(host, { x: 500 + justOver, y: 500 }));
      expect(runs(project)[0]?.vertices).toHaveLength(2);
      // Too close to the last vertex: no segment.
      tool.onPointerDown?.(pressSheet(host, { x: 500 + justOver, y: 500 + justUnder }));
      expect(runs(project)[0]?.vertices).toHaveLength(2);
      tool.onPointerDown?.(pressSheet(host, { x: 500 + justOver, y: 500 + justOver }));
      expect(runs(project)[0]?.vertices).toHaveLength(3);
    }
  });
});

describe('Draw run: Enter, Esc and cancel', () => {
  const key = (name: string) => ({ key: name, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false });

  it('Enter and Esc end the run and keep what is committed', () => {
    for (const name of ['Enter', 'Escape']) {
      const { project, host, tool } = setup();
      expect(tool.onKeyDown?.(key(name))).toBe(false); // nothing in progress: not handled
      tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
      tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
      const before = project.store.getState();
      expect(tool.onKeyDown?.(key(name))).toBe(true);
      expect(tool.state()).toBe('idle');
      expect(project.store.getState()).toBe(before);
      expect(runs(project)[0]?.vertices).toHaveLength(2);
      expect(tool.onKeyDown?.(key(name))).toBe(false);
    }
  });

  it('Enter and Esc drop a start point that has no segment', () => {
    for (const name of ['Enter', 'Escape']) {
      const { project, host, tool } = setup();
      tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
      expect(tool.onKeyDown?.(key(name))).toBe(true);
      expect(tool.state()).toBe('idle');
      expect(runs(project)).toHaveLength(0);
    }
  });

  it('leaves other keys alone', () => {
    const { host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    for (const name of ['a', 'Backspace', 'z', ' ', 'Delete']) expect(tool.onKeyDown?.(key(name))).toBe(false);
    expect(tool.state()).toBe('started');
  });

  it('cancel() leaves nothing half-made, whenever it comes', () => {
    const { project, host, tool } = setup();
    const empty = project.store.getState();
    tool.cancel();
    expect(tool.state()).toBe('idle');

    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.cancel();
    expect(tool.state()).toBe('idle');
    expect(project.store.getState()).toBe(empty);

    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 800 }));
    const drawn = project.store.getState();
    tool.cancel();
    expect(tool.state()).toBe('idle');
    // What was committed is a whole run (the store validates every document it holds).
    expect(project.store.getState()).toBe(drawn);
    expect(runs(project)[0]?.vertices).toHaveLength(3);
    // No overlay is left behind.
    const ctx = new RecordingContext();
    tool.onPointerMove?.(pressSheet(host, { x: 1000, y: 900 }));
    tool.drawOverlay?.(makeOverlayContext(asContext(ctx), { view: host.view, viewport: VIEWPORT, scale: { x: 1, y: 1 } }, constantStyles));
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('Draw run: a sheet with no scale', () => {
  it('refuses the click with the message, and the command refuses as well', () => {
    const { project, host, tool } = setup({ calibrated: false });
    const before = project.store.getState();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    expect(tool.state()).toBe('idle');
    expect(host.refusals).toEqual([{ code: 'no-scale', message: NO_SCALE_MESSAGE }]);
    expect(NO_SCALE_MESSAGE).toBe('Calibrate this sheet first (C)');
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    expect(runs(project)).toHaveLength(0);
    expect(project.store.getState()).toBe(before);

    // The second half of the guard: the command itself.
    let code: string | null = null;
    try {
      project.store.dispatch(
        createRun({
          id: project.makeId(),
          sheetId: project.sheetId,
          vertices: [
            { id: project.makeId(), x: 1, y: 1 },
            { id: project.makeId(), x: 9, y: 9 },
          ],
        }),
      );
    } catch (error) {
      code = error instanceof CoreError ? error.code : 'other';
    }
    expect(code).toBe('SHEET_NOT_CALIBRATED');
  });

  it('stops drawing when the scale is undone under the tool', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    project.store.undo(); // the calibration
    expect(project.store.getState().sheets[project.sheetId]?.calibration).toBeNull();
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    expect(tool.state()).toBe('idle');
    expect(runs(project)).toHaveLength(0);
    expect(host.refusals.at(-1)?.code).toBe('no-scale');
  });
});

describe('Draw run: the document changes under the tool', () => {
  it('re-anchors on the vertex before when the last segment is undone', () => {
    const { project, host, tool } = setup();
    for (const p of [
      { x: 500, y: 500 },
      { x: 900, y: 500 },
      { x: 900, y: 800 },
    ])
      tool.onPointerDown?.(pressSheet(host, p));
    project.store.undo();
    expect(runs(project)[0]?.vertices).toHaveLength(2);
    tool.onPointerMove?.(pressSheet(host, { x: 1300, y: 500 }));
    const ctx = new RecordingContext();
    tool.drawOverlay?.(makeOverlayContext(asContext(ctx), { view: host.view, viewport: VIEWPORT, scale: { x: 1, y: 1 } }, constantStyles));
    const preview = ctx.strokes()[0];
    const anchor = sheetToScreen(host.view, VIEWPORT, { x: 900, y: 500 });
    expect(preview?.path[0]).toEqual(['M', anchor.x, anchor.y]);
    // The next click continues from there.
    tool.onPointerDown?.(pressSheet(host, { x: 1300, y: 500 }));
    expect(points(runs(project)[0])).toEqual([
      { x: 500, y: 500 },
      { x: 900, y: 500 },
      { x: 1300, y: 500 },
    ]);
  });

  it('is idle when the run itself is undone, and the next click starts a new run', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    project.store.undo();
    expect(runs(project)).toHaveLength(0);
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    expect(tool.state()).toBe('started');
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 100 }));
    expect(points(runs(project)[0])).toEqual([
      { x: 100, y: 100 },
      { x: 300, y: 100 },
    ]);
  });

  it('follows removeLastVertex down to the deletion of the run', () => {
    const { project, host, tool } = setup();
    for (const p of [
      { x: 500, y: 500 },
      { x: 900, y: 500 },
      { x: 900, y: 800 },
    ])
      tool.onPointerDown?.(pressSheet(host, p));
    const id = tool.runId() ?? '';
    project.store.dispatch(removeLastVertex(id));
    project.store.dispatch(removeLastVertex(id));
    expect(project.store.getState().runs[id]).toBeUndefined();
    expect(tool.onKeyDown?.({ key: 'Enter', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })).toBe(false);
    expect(tool.state()).toBe('idle');
  });

  it('drops what is in progress when another sheet is shown', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    host.sheet = null;
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    expect(runs(project)).toHaveLength(0);
    host.sheet = project.sheetId;
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    expect(tool.state()).toBe('started');
  });
});

describe('Draw run: the preview', () => {
  function overlay(host: TestHost, tool: ReturnType<typeof createDrawRunTool>, scale = 1): RecordingContext {
    const ctx = new RecordingContext();
    tool.drawOverlay?.(makeOverlayContext(asContext(ctx), { view: host.view, viewport: VIEWPORT, scale: { x: scale, y: scale } }, constantStyles));
    return ctx;
  }

  it('draws nothing while idle', () => {
    const { host, tool } = setup();
    tool.onPointerMove?.(pressSheet(host, { x: 700, y: 700 }));
    expect(overlay(host, tool).calls).toHaveLength(0);
  });

  it('is a dashed line from the last point to the cursor, in device pixels', () => {
    const { host, tool } = setup();
    host.view = viewOf(0.8, 1900.5, 1400.25);
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerMove?.(pressSheet(host, { x: 1000.5, y: 500 }));
    const ctx = overlay(host, tool, 1.5);
    const stroke = ctx.strokes()[0];
    const a = sheetToScreen(host.view, VIEWPORT, { x: 500, y: 500 });
    const b = sheetToScreen(host.view, VIEWPORT, { x: 1000.5, y: 500 });
    expect(stroke?.path).toEqual([
      ['M', a.x * 1.5, a.y * 1.5],
      ['L', b.x * 1.5, b.y * 1.5],
    ]);
    expect(stroke?.dash).toEqual([9, 6]); // 6-4 CSS px at a device scale of 1.5
    expect(stroke?.strokeStyle).toBe('#e11d8f');
    expect(stroke?.lineWidth).toBe(3.75);
  });

  it('shows the live length in feet and inches and, for a first segment, the angle from the horizontal as displayed', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    // 500 px along x at 0.05 ft per px: 25 ft, level.
    tool.onPointerMove?.(pressSheet(host, { x: 1000, y: 500 }));
    expect(overlay(host, tool).texts()[0]?.text).toBe(`25'-0"  0°`);
    // 300 across and 400 down: 500 px = 25 ft at atan(400/300) = 53.13 degrees.
    tool.onPointerMove?.(pressSheet(host, { x: 800, y: 900 }));
    expect(overlay(host, tool).texts()[0]?.text).toBe(`25'-0"  53°`);
    // Up and to the left reads the same: 0 to 90 degrees.
    tool.onPointerMove?.(pressSheet(host, { x: 200, y: 100 }));
    expect(overlay(host, tool).texts()[0]?.text).toBe(`25'-0"  53°`);
    // The sheet turned a quarter: what ran across the sheet now runs up and down the screen.
    host.view = viewOf(1, 2000, 1500, 90);
    tool.onPointerMove?.(pressSheet(host, { x: 1000, y: 500 }));
    expect(overlay(host, tool).texts()[0]?.text).toBe(`25'-0"  90°`);
    tool.onPointerMove?.(pressSheet(host, { x: 800, y: 900 }));
    expect(overlay(host, tool).texts()[0]?.text).toBe(`25'-0"  37°`);
    expect(project.store.getState().runOrder).toHaveLength(0);
  });

  it('shows the turn off the previous segment once there is one: 0 is straight on, without a sign', () => {
    const { host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerDown?.(pressSheet(host, { x: 900, y: 500 }));
    const at = (p: Point): string => {
      tool.onPointerMove?.(pressSheet(host, p));
      return overlay(host, tool).texts()[0]?.text ?? '';
    };
    expect(at({ x: 1300, y: 500 })).toBe(`20'-0"  0°`);
    expect(at({ x: 900, y: 900 })).toBe(`20'-0"  90°`);
    expect(at({ x: 900, y: 100 })).toBe(`20'-0"  90°`);
    expect(at({ x: 500, y: 500 })).toBe(`20'-0"  180°`);
    expect(at({ x: 1300, y: 900 })).toBe(`28'-3"  45°`);
    // The turn does not depend on how the sheet is shown.
    host.view = viewOf(1, 2000, 1500, 270);
    expect(at({ x: 1300, y: 900 })).toBe(`28'-3"  45°`);
  });

  it('never shows decimal feet, and follows a new scale at once', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    tool.onPointerMove?.(pressSheet(host, { x: 1000.7, y: 512.3 }));
    const text = overlay(host, tool).texts()[0]?.text ?? '';
    expect(text).toMatch(/^\d+'-\d{1,2}" {2}\d+°$/);
    project.store.dispatch(setCalibration(project.sheetId, { a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, aZoom: 1, bZoom: 1, distanceFt: 100, enteredText: `100'`, calibratedAt: NOW }));
    tool.onPointerMove?.(pressSheet(host, { x: 1000, y: 500 }));
    expect(overlay(host, tool).texts()[0]?.text).toBe(`50'-0"  0°`);
  });

  it('asks for a new overlay frame when the pointer moves while drawing, and not while idle', () => {
    const { host, tool } = setup();
    tool.onPointerMove?.(pressSheet(host, { x: 700, y: 700 }));
    expect(host.overlayInvalidations).toBe(0);
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 500 }));
    const after = host.overlayInvalidations;
    tool.onPointerMove?.(pressSheet(host, { x: 700, y: 700 }));
    expect(host.overlayInvalidations).toBe(after + 1);
  });
});
