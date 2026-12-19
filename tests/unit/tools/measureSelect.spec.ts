/**
 * The Measure and Select tools (docs/ARCHITECTURE.md section 10), and Backspace in Draw run
 * (step 5), as state machines against a real core document store.
 */
import { describe, expect, it } from 'vitest';
import { distanceFt } from '../../../src/core/index';
import type { Id, Run } from '../../../src/core/index';
import { createDrawRunTool } from '../../../src/engine/tools/drawRun';
import type { MeasureResult } from '../../../src/engine/tools/host';
import { MEASURE_HINT_FIRST, MEASURE_HINT_SECOND, createMeasureTool, measureBetween } from '../../../src/engine/tools/measure';
import { createSelectTool } from '../../../src/engine/tools/select';
import { calibrate, makeHost, makeProject, pressSheet } from '../engine/support';

const key = (k: string) => ({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false });

describe('Measure', () => {
  it('two clicks give the core length (feet), and nothing in the document changes', () => {
    const project = makeProject();
    calibrate(project, 0.05);
    const host = makeHost(project);
    const results: (MeasureResult | null)[] = [];
    const tool = createMeasureTool({ ...host, measured: (r) => void results.push(r) });
    const before = project.store.getState();
    const revision = project.store.revision;
    expect(tool.hint()).toBe(MEASURE_HINT_FIRST);
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    expect(tool.state()).toBe('first');
    expect(tool.hint()).toBe(MEASURE_HINT_SECOND);
    tool.onPointerDown?.(pressSheet(host, { x: 400, y: 500 }));
    expect(tool.state()).toBe('done');
    // 500 px at 0.05 ft per px: exactly 25 ft, the same number distanceFt gives.
    const sheet = project.store.getState().sheets[project.sheetId];
    if (sheet === undefined) throw new Error('no sheet');
    expect(results).toEqual([{ kind: 'length', feet: 25 }]);
    expect(results[0]).toEqual({ kind: 'length', feet: distanceFt(sheet, { x: 100, y: 100 }, { x: 400, y: 500 }) });
    expect(project.store.getState()).toBe(before);
    expect(project.store.revision).toBe(revision);
    expect(project.store.undoLabel).toBe('Set scale');

    // The next click starts a new measurement; Esc clears it.
    tool.onPointerDown?.(pressSheet(host, { x: 1000, y: 1000 }));
    expect(tool.state()).toBe('first');
    expect(results.at(-1)).toBeNull();
    tool.onPointerDown?.(pressSheet(host, { x: 1000, y: 1240 }));
    expect(results.at(-1)).toEqual({ kind: 'length', feet: 12 });
    expect(tool.onKeyDown?.(key('Escape'))).toBe(true);
    expect(tool.state()).toBe('idle');
    expect(results.at(-1)).toBeNull();
    expect(tool.onKeyDown?.(key('Escape'))).toBe(false);
    expect(project.store.getState()).toBe(before);
  });

  it('the second press of a double-click is not a point, and a click on the same spot is ignored', () => {
    const project = makeProject();
    calibrate(project);
    const host = makeHost(project);
    const tool = createMeasureTool(host);
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }, 2));
    expect(tool.state()).toBe('first');
    tool.onPointerDown?.(pressSheet(host, { x: 100.5, y: 100 }));
    expect(tool.state()).toBe('first');
  });

  it('on a sheet with no scale there is no length: it says so', () => {
    const project = makeProject();
    const host = makeHost(project);
    const results: (MeasureResult | null)[] = [];
    const tool = createMeasureTool({ ...host, measured: (r) => void results.push(r) });
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    tool.onPointerDown?.(pressSheet(host, { x: 400, y: 500 }));
    expect(results).toEqual([{ kind: 'no-scale' }]);
    const sheet = project.store.getState().sheets[project.sheetId];
    if (sheet === undefined) throw new Error('no sheet');
    expect(measureBetween(sheet, { x: 0, y: 0 }, { x: 1, y: 1 })).toEqual({ kind: 'no-scale' });
  });

  it('cancel() (tool or sheet switch) clears the measurement', () => {
    const project = makeProject();
    calibrate(project);
    const host = makeHost(project);
    const results: (MeasureResult | null)[] = [];
    const tool = createMeasureTool({ ...host, measured: (r) => void results.push(r) });
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    tool.onPointerDown?.(pressSheet(host, { x: 400, y: 100 }));
    tool.cancel();
    expect(tool.state()).toBe('idle');
    expect(results.at(-1)).toBeNull();
  });
});

describe('Select', () => {
  it('a click hands the nearest run under it to the workspace, and a click on paper hands none', () => {
    const project = makeProject();
    calibrate(project);
    const host = makeHost(project);
    const revision = project.store.revision;
    const chosen: (readonly Id[])[] = [];
    const tolerances: number[] = [];
    let hits = [{ runId: 'RunAAAAAAAAA' }, { runId: 'RunBBBBBBBBB' }];
    const tool = createSelectTool({
      ...host,
      hitTest: (_screen, tolerance) => {
        tolerances.push(tolerance);
        return hits as never;
      },
      select: (ids) => void chosen.push(ids),
    });
    tool.onPointerDown?.(pressSheet(host, { x: 10, y: 10 }));
    hits = [];
    tool.onPointerDown?.(pressSheet(host, { x: 10, y: 10 }));
    expect(chosen).toEqual([['RunAAAAAAAAA'], []]);
    expect(tolerances).toEqual([6, 6]);
    expect(tool.cursor()).toBe('default');
    expect(project.store.revision).toBe(revision);
  });
});

describe('Draw run: Backspace (step 5)', () => {
  function setup() {
    const project = makeProject();
    calibrate(project);
    const host = makeHost(project);
    return { project, host, tool: createDrawRunTool(host) };
  }
  const runsOf = (project: ReturnType<typeof makeProject>): Run[] => Object.values(project.store.getState().runs);

  it('takes back the last segment; the preview re-anchors to the vertex before it', () => {
    const { project, host, tool } = setup();
    for (const p of [
      { x: 100, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 400 },
    ])
      tool.onPointerDown?.(pressSheet(host, p));
    expect(runsOf(project)[0]?.vertices).toHaveLength(3);
    expect(tool.onKeyDown?.(key('Backspace'))).toBe(true);
    expect(tool.state()).toBe('drawing');
    expect(runsOf(project)[0]?.vertices.map((v) => [v.x, v.y])).toEqual([
      [100, 100],
      [500, 100],
    ]);
    // The next click continues from the vertex before.
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 900 }));
    expect(runsOf(project)[0]?.vertices.map((v) => [v.x, v.y])).toEqual([
      [100, 100],
      [500, 100],
      [500, 900],
    ]);
    // Undoable like any change: Ctrl+Z brings the segment back.
    expect(project.store.undoLabel).toBe('Draw segment');
  });

  it('on a run of one segment the run goes and its first point is the start point again', () => {
    const { project, host, tool } = setup();
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    tool.onPointerDown?.(pressSheet(host, { x: 500, y: 100 }));
    expect(tool.onKeyDown?.(key('Backspace'))).toBe(true);
    expect(runsOf(project)).toHaveLength(0);
    expect(tool.state()).toBe('started');
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 700 }));
    expect(runsOf(project)[0]?.vertices.map((v) => [v.x, v.y])).toEqual([
      [100, 100],
      [100, 700],
    ]);
  });

  it('is not taken when no run with a segment is in progress', () => {
    const { tool, host } = setup();
    expect(tool.onKeyDown?.(key('Backspace'))).toBe(false);
    tool.onPointerDown?.(pressSheet(host, { x: 100, y: 100 }));
    expect(tool.onKeyDown?.(key('Backspace'))).toBe(false);
    expect(tool.state()).toBe('started');
  });
});
