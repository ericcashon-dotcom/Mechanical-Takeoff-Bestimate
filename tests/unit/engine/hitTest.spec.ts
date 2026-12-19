/** Hit-testing (docs/ARCHITECTURE.md 9.10): distances are CSS pixels on screen. */
import { describe, expect, it } from 'vitest';
import { ROTATIONS, createRun, sheetToScreen } from '../../../src/core/index';
import type { Id, Point } from '../../../src/core/index';
import { SheetGeometryIndex } from '../../../src/engine/geometry';
import { hitTestRuns } from '../../../src/engine/hitTest';
import { VIEWPORT, calibrate, makeProject, viewOf } from './support';
import type { TestProject } from './support';

function addRun(project: TestProject, pts: readonly Point[]): Id {
  const id = project.makeId();
  project.store.dispatch(createRun({ id, sheetId: project.sheetId, vertices: pts.map((p) => ({ id: project.makeId(), x: p.x, y: p.y })) }));
  return id;
}

function setup(): { project: TestProject; index: SheetGeometryIndex } {
  const project = makeProject();
  calibrate(project);
  return { project, index: new SheetGeometryIndex(project.sheetId) };
}

describe('hitTestRuns', () => {
  it('finds a run within the tolerance, measured in screen pixels at any zoom and rotation', () => {
    const { project, index } = setup();
    const id = addRun(project, [
      { x: 1000, y: 1000 },
      { x: 2000, y: 1000 },
      { x: 2000, y: 2000 },
    ]);
    const doc = project.store.getState();
    for (const rotation of ROTATIONS) {
      for (const zoom of [0.3, 1, 3.7]) {
        const view = viewOf(zoom, 1500, 1100, rotation);
        // A point 5 screen px off the first segment, 40 % along it.
        const onLine = { x: 1400, y: 1000 };
        const off = { x: 1400, y: 1000 + 5 / zoom };
        const screen = sheetToScreen(view, VIEWPORT, off);
        const hits = hitTestRuns(doc, index, view, VIEWPORT, screen, 6);
        expect(hits).toHaveLength(1);
        const hit = hits[0];
        expect(hit?.runId).toBe(id);
        expect(hit?.distancePx).toBeCloseTo(5, 9);
        expect(hit?.t).toBeCloseTo(0.4, 9);
        expect(hit?.point.x).toBeCloseTo(onLine.x, 9);
        expect(hit?.point.y).toBeCloseTo(onLine.y, 9);
        expect(hit?.segmentStartVertexId).toBe(doc.runs[id]?.vertices[0]?.id);
        expect(hit?.nearestVertexId).toBe(doc.runs[id]?.vertices[0]?.id);
        expect(hit?.nearestVertexDistancePx).toBeCloseTo(Math.hypot(400, 5 / zoom) * zoom, 9);
        // Just outside the tolerance: nothing.
        expect(hitTestRuns(doc, index, view, VIEWPORT, screen, 4.99)).toEqual([]);
      }
    }
  });

  it('gives one hit per run, on its closest segment, nearest run first', () => {
    const { project, index } = setup();
    const far = addRun(project, [
      { x: 1000, y: 1008 },
      { x: 2000, y: 1008 },
    ]);
    const near = addRun(project, [
      { x: 1000, y: 900 },
      { x: 1500, y: 1003 },
      { x: 2000, y: 1003 },
      { x: 2000, y: 900 },
    ]);
    const view = viewOf(1, 1500, 1000);
    const hits = hitTestRuns(project.store.getState(), index, view, VIEWPORT, sheetToScreen(view, VIEWPORT, { x: 1700, y: 1000 }), 10);
    expect(hits.map((h) => h.runId)).toEqual([near, far]);
    expect(hits.map((h) => h.distancePx)).toEqual([3, 8]);
    expect(hits[0]?.segmentStartVertexId).toBe(project.store.getState().runs[near]?.vertices[1]?.id);
    expect(hits[0]?.nearestVertexId).toBe(project.store.getState().runs[near]?.vertices[1]?.id);
  });

  it('puts the run drawn on top first when two are equally near', () => {
    const { project, index } = setup();
    const under = addRun(project, [
      { x: 1000, y: 1000 },
      { x: 2000, y: 1000 },
    ]);
    const over = addRun(project, [
      { x: 1500, y: 500 },
      { x: 1500, y: 1500 },
    ]);
    const view = viewOf(1, 1500, 1000);
    const hits = hitTestRuns(project.store.getState(), index, view, VIEWPORT, sheetToScreen(view, VIEWPORT, { x: 1500, y: 1000 }), 4);
    expect(hits.map((h) => h.runId)).toEqual([over, under]);
  });

  it('finds nothing away from every run, and nothing for a tolerance that is not a number', () => {
    const { project, index } = setup();
    addRun(project, [
      { x: 1000, y: 1000 },
      { x: 2000, y: 1000 },
    ]);
    const view = viewOf(1, 1500, 1000);
    const doc = project.store.getState();
    expect(hitTestRuns(doc, index, view, VIEWPORT, { x: 10, y: 10 }, 8)).toEqual([]);
    expect(hitTestRuns(doc, index, view, VIEWPORT, { x: 500, y: 350 }, Number.NaN)).toEqual([]);
    // Beyond the end of the segment the distance is to the end point.
    const hits = hitTestRuns(doc, index, view, VIEWPORT, sheetToScreen(view, VIEWPORT, { x: 2003, y: 1004 }), 6);
    expect(hits[0]?.distancePx).toBeCloseTo(5, 9);
    expect(hits[0]?.t).toBe(1);
  });

  it('follows the document: a run that was undone is not hit', () => {
    const { project, index } = setup();
    addRun(project, [
      { x: 1000, y: 1000 },
      { x: 2000, y: 1000 },
    ]);
    const view = viewOf(1, 1500, 1000);
    const at = sheetToScreen(view, VIEWPORT, { x: 1500, y: 1001 });
    expect(hitTestRuns(project.store.getState(), index, view, VIEWPORT, at, 5)).toHaveLength(1);
    project.store.undo();
    expect(hitTestRuns(project.store.getState(), index, view, VIEWPORT, at, 5)).toHaveLength(0);
  });
});
