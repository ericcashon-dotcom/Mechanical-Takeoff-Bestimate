/**
 * The Calibrate tool as a state machine (docs/ARCHITECTURE.md section 10, Calibrate): two
 * clicks, each with the view zoom of its moment; the host is asked for the distance; the
 * answer becomes one `setCalibration`.
 */
import { describe, expect, it } from 'vitest';
import { feetPerPixel, screenToSheet, sheetToScreen } from '../../../src/core/index';
import { makeOverlayContext } from '../../../src/engine/overlay';
import { constantStyles } from '../../../src/engine/styles';
import { CALIBRATE_HINT_ASKING, CALIBRATE_HINT_FIRST, CALIBRATE_HINT_SECOND, createCalibrateTool } from '../../../src/engine/tools/calibrate';
import type { CalibrationAnswer, CalibrationRequest } from '../../../src/engine/tools/calibrate';
import { NOW, RecordingContext, VIEWPORT, asContext, calibrate, makeHost, makeProject, pointerAt, pressSheet, viewOf } from '../engine/support';
import type { TestHost, TestProject } from '../engine/support';

interface Asked {
  readonly request: CalibrationRequest;
  resolve(answer: CalibrationAnswer | null): void;
  reject(error: unknown): void;
}

function setup(): { project: TestProject; host: TestHost; tool: ReturnType<typeof createCalibrateTool>; asked: Asked[]; calibrated: string[] } {
  const project = makeProject();
  const host = makeHost(project);
  const asked: Asked[] = [];
  const calibrated: string[] = [];
  const tool = createCalibrateTool(host, {
    askDistance: (request) =>
      new Promise<CalibrationAnswer | null>((resolve, reject) => {
        asked.push({ request, resolve, reject });
      }),
    now: () => NOW,
    calibrated: (sheetId) => calibrated.push(sheetId),
  });
  return { project, host, tool, asked, calibrated };
}

/** Lets the promise callbacks of the tool run. */
const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const ESC = { key: 'Escape', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };

describe('Calibrate', () => {
  it('takes two clicks, keeps the zoom of each, asks for the distance and sets the scale', async () => {
    const { project, host, tool, asked, calibrated } = setup();
    expect(tool.state()).toBe('idle');
    expect(tool.hint()).toBe(CALIBRATE_HINT_FIRST);

    host.view = viewOf(2.5, 400, 300);
    tool.onPointerDown?.(pressSheet(host, { x: 300.25, y: 250.5 }));
    expect(tool.state()).toBe('first');
    expect(tool.hint()).toBe(CALIBRATE_HINT_SECOND);
    expect(asked).toHaveLength(0);

    // Pan and zoom between the two clicks.
    host.view = viewOf(1.75, 3300, 300);
    tool.onPointerDown?.(pressSheet(host, { x: 3300.75, y: 251.125 }));
    expect(tool.state()).toBe('asking');
    expect(tool.hint()).toBe(CALIBRATE_HINT_ASKING);
    expect(asked).toHaveLength(1);
    const request = asked[0]?.request;
    expect(request).toMatchObject({ sheetId: project.sheetId, a: { x: 300.25, y: 250.5 }, b: { x: 3300.75, y: 251.125 }, aZoom: 2.5, bZoom: 1.75 });
    expect(request?.signal.aborted).toBe(false);

    // Nothing is stored before the answer.
    expect(project.store.getState().sheets[project.sheetId]?.calibration).toBeNull();

    asked[0]?.resolve({ distanceFt: 150.5, enteredText: `150' 6"` });
    await settle();
    expect(tool.state()).toBe('idle');
    const calibration = project.store.getState().sheets[project.sheetId]?.calibration;
    expect(calibration).toEqual({ a: { x: 300.25, y: 250.5 }, b: { x: 3300.75, y: 251.125 }, aZoom: 2.5, bZoom: 1.75, distanceFt: 150.5, enteredText: `150' 6"`, calibratedAt: NOW });
    // Feet per pixel is derived from the two points and the distance, never stored.
    expect(calibration === null || calibration === undefined ? 0 : feetPerPixel(calibration)).toBeCloseTo(150.5 / Math.hypot(3000.5, 0.625), 15);
    expect(calibrated).toEqual([project.sheetId]);
    expect(host.refusals).toEqual([]);
    // One undo step takes it back.
    project.store.undo();
    expect(project.store.getState().sheets[project.sheetId]?.calibration).toBeNull();
  });

  it('stores the ends exactly where the unrounded pointer was', async () => {
    const { project, host, tool, asked } = setup();
    host.view = viewOf(1.3, 2000, 1500);
    const a = { x: Math.fround(100.37), y: Math.fround(300.62) };
    const b = { x: Math.fround(900.13), y: Math.fround(300.88) };
    tool.onPointerDown?.(pointerAt(host.view, a));
    tool.onPointerDown?.(pointerAt(host.view, b));
    asked[0]?.resolve({ distanceFt: 40, enteredText: '40' });
    await settle();
    const calibration = project.store.getState().sheets[project.sheetId]?.calibration;
    expect(calibration?.a).toEqual(screenToSheet(host.view, VIEWPORT, a));
    expect(calibration?.b).toEqual(screenToSheet(host.view, VIEWPORT, b));
    expect(asked[0]?.request.aScreen).toEqual(a);
    expect(asked[0]?.request.bScreen).toEqual(b);
  });

  it('changes nothing when the host answers with nothing (Cancel)', async () => {
    const { project, host, tool, asked, calibrated } = setup();
    const before = project.store.getState();
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 3300, y: 250 }));
    asked[0]?.resolve(null);
    await settle();
    expect(tool.state()).toBe('idle');
    expect(project.store.getState()).toBe(before);
    expect(calibrated).toEqual([]);
  });

  it('treats a failing host as Cancel', async () => {
    const { project, host, tool, asked } = setup();
    const before = project.store.getState();
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 3300, y: 250 }));
    asked[0]?.reject(new Error('the dialog broke'));
    await settle();
    expect(tool.state()).toBe('idle');
    expect(project.store.getState()).toBe(before);
  });

  it('cancel() while the host is asking: the request is aborted and a late answer sets nothing', async () => {
    const { project, host, tool, asked, calibrated } = setup();
    const before = project.store.getState();
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 3300, y: 250 }));
    tool.cancel();
    expect(tool.state()).toBe('idle');
    expect(asked[0]?.request.signal.aborted).toBe(true);
    asked[0]?.resolve({ distanceFt: 100, enteredText: '100' });
    await settle();
    expect(project.store.getState()).toBe(before);
    expect(calibrated).toEqual([]);
  });

  it('a late answer of an abandoned calibration does not disturb the next one', async () => {
    const { project, host, tool, asked } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 3300, y: 250 }));
    tool.cancel();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 2000 }));
    asked[0]?.resolve({ distanceFt: 100, enteredText: '100' });
    await settle();
    expect(tool.state()).toBe('first');
    expect(project.store.getState().sheets[project.sheetId]?.calibration).toBeNull();
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 2600 }));
    asked[1]?.resolve({ distanceFt: 30, enteredText: '30' });
    await settle();
    expect(project.store.getState().sheets[project.sheetId]?.calibration).toMatchObject({ a: { x: 500, y: 2000 }, b: { x: 500, y: 2600 }, distanceFt: 30 });
  });

  it('Esc drops the first point, and is not handled when nothing is in progress', () => {
    const { host, tool } = setup();
    expect(tool.onKeyDown?.(ESC)).toBe(false);
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    expect(tool.onKeyDown?.({ ...ESC, key: 'Enter' })).toBe(false);
    expect(tool.onKeyDown?.(ESC)).toBe(true);
    expect(tool.state()).toBe('idle');
    expect(tool.hint()).toBe(CALIBRATE_HINT_FIRST);
  });

  it('does not take a second end on the same spot, nor the second press of a double-click', () => {
    const { host, tool, asked } = setup();
    host.view = viewOf(4, 400, 300);
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    // Under 2 screen px away (0.4 sheet px at 400 %).
    tool.onPointerDown?.(pressSheet(host, { x: 300.4, y: 250 }));
    expect(tool.state()).toBe('first');
    // Over 2 screen px but under one sheet pixel: under the core's shortest baseline.
    tool.onPointerDown?.(pressSheet(host, { x: 300.9, y: 250 }));
    expect(tool.state()).toBe('first');
    // The second press of a double-click, wherever it lands.
    tool.onPointerDown?.(pressSheet(host, { x: 380, y: 250 }, 2));
    expect(tool.state()).toBe('first');
    expect(asked).toHaveLength(0);
    tool.onPointerDown?.(pressSheet(host, { x: 380, y: 250 }, 1));
    expect(tool.state()).toBe('asking');
  });

  it('ignores clicks on the canvas while the host is asking', () => {
    const { host, tool, asked } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 3300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 1000, y: 1000 }));
    expect(tool.state()).toBe('asking');
    expect(asked).toHaveLength(1);
  });

  it('refuses an end that is off the sheet (the rectangle setCalibration accepts)', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: -1.5, y: 250 }));
    expect(tool.state()).toBe('idle');
    expect(host.refusals.map((r) => r.code)).toEqual(['off-sheet']);
    tool.onPointerDown?.(pressSheet(host, { x: -1, y: 0 }));
    expect(tool.state()).toBe('first');
    tool.onPointerDown?.(pressSheet(host, { x: project.size.width + 1.01, y: 0 }));
    expect(tool.state()).toBe('first');
    tool.onPointerDown?.(pressSheet(host, { x: project.size.width + 1, y: project.size.height + 1 }));
    expect(tool.state()).toBe('asking');
  });

  it('reports a distance the command refuses and leaves the sheet as it was', async () => {
    const { project, host, tool, asked, calibrated } = setup();
    calibrate(project);
    const before = project.store.getState();
    tool.onPointerDown?.(pressSheet(host, { x: 300, y: 250 }));
    tool.onPointerDown?.(pressSheet(host, { x: 3300, y: 250 }));
    asked[0]?.resolve({ distanceFt: 0, enteredText: '0' });
    await settle();
    expect(tool.state()).toBe('idle');
    expect(project.store.getState()).toBe(before);
    expect(host.refusals.map((r) => r.code)).toEqual(['command-refused']);
    expect(calibrated).toEqual([]);
  });

  it('replaces the scale of a sheet that has one', async () => {
    const { project, host, tool, asked } = setup();
    calibrate(project, 0.05);
    tool.onPointerDown?.(pressSheet(host, { x: 0, y: 0 }));
    tool.onPointerDown?.(pressSheet(host, { x: 2000, y: 0 }));
    asked[0]?.resolve({ distanceFt: 50, enteredText: '50' });
    await settle();
    const calibration = project.store.getState().sheets[project.sheetId]?.calibration;
    expect(calibration === null || calibration === undefined ? 0 : feetPerPixel(calibration)).toBe(0.025);
  });

  it('shows a rubber line from the first point to the cursor with its angle, then the fixed line', () => {
    const { host, tool } = setup();
    const draw = (): RecordingContext => {
      const ctx = new RecordingContext();
      tool.drawOverlay?.(makeOverlayContext(asContext(ctx), { view: host.view, viewport: VIEWPORT, scale: { x: 1, y: 1 } }, constantStyles));
      return ctx;
    };
    expect(draw().calls).toHaveLength(0);
    tool.onPointerDown?.(pressSheet(host, { x: 1800, y: 1400 }));
    tool.onPointerMove?.(pressSheet(host, { x: 2200, y: 1400 }));
    let ctx = draw();
    const a = sheetToScreen(host.view, VIEWPORT, { x: 1800, y: 1400 });
    const b = sheetToScreen(host.view, VIEWPORT, { x: 2200, y: 1400 });
    const line = ctx.strokes().find((s) => s.path.length === 2);
    expect(line?.path).toEqual([
      ['M', a.x, a.y],
      ['L', b.x, b.y],
    ]);
    expect(line?.strokeStyle).toBe('#f59e0b');
    expect(line?.dash).toEqual([6, 4]);
    // No length is shown: the scale is what is being made. The angle is from the horizontal as displayed.
    expect(ctx.texts().map((t) => t.text)).toEqual(['0°']);
    host.view = viewOf(1, 2000, 1500, 90);
    expect(draw().texts().map((t) => t.text)).toEqual(['90°']);
    host.view = viewOf(1, 2000, 1500, 0);

    tool.onPointerDown?.(pressSheet(host, { x: 2200, y: 1400 }));
    tool.onPointerMove?.(pressSheet(host, { x: 100, y: 100 }));
    ctx = draw();
    const fixed = ctx.strokes().find((s) => s.path.length === 2);
    expect(fixed?.path).toEqual([
      ['M', a.x, a.y],
      ['L', b.x, b.y],
    ]);
    expect(fixed?.dash).toEqual([]);
    tool.cancel();
    expect(draw().calls).toHaveLength(0);
  });
});
