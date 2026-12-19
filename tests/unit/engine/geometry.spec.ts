/**
 * `drawGeometry` against a recording context (docs/ARCHITECTURE.md 9.7): where every stroke
 * goes in device pixels, how wide it is, which labels are written, what is culled.
 */
import { describe, expect, it } from 'vitest';
import { ROTATIONS, appendVertex, createRun, distanceFt, formatFeetInches, sheetToScreen, visibleSheetBounds } from '../../../src/core/index';
import type { Id, Point, ProjectDoc, View } from '../../../src/core/index';
import { GEOMETRY_CELL_PX, SheetGeometryIndex, drawGeometry, segmentLabels } from '../../../src/engine/geometry';
import type { GeometryDrawParams } from '../../../src/engine/geometry';
import { constantStyles } from '../../../src/engine/styles';
import type { StyleLookup } from '../../../src/engine/styles';
import { RecordingContext, VIEWPORT, asContext, calibrate, makeProject, viewOf } from './support';
import type { TestProject } from './support';

function addRun(project: TestProject, pts: readonly Point[]): Id {
  const id = project.makeId();
  project.store.dispatch(createRun({ id, sheetId: project.sheetId, vertices: pts.map((p) => ({ id: project.makeId(), x: p.x, y: p.y })) }));
  return id;
}

function params(project: TestProject, view: View, extra: Partial<GeometryDrawParams> = {}): GeometryDrawParams {
  return {
    doc: project.store.getState(),
    sheetId: project.sheetId,
    view,
    viewport: VIEWPORT,
    deviceScale: { x: 1, y: 1 },
    styles: constantStyles,
    lineWidth: { kind: 'style', scale: 1 },
    labels: false,
    selection: new Set(),
    highlight: new Set(),
    ...extra,
  };
}

function setup(): TestProject {
  const project = makeProject();
  calibrate(project, 0.05);
  return project;
}

describe('drawGeometry: where the strokes go', () => {
  it('puts every vertex at sheetToScreen times the device scale, for every rotation and a fractional scale', () => {
    const project = setup();
    const pts = [
      { x: 1800.25, y: 1400.5 },
      { x: 2100.75, y: 1400.5 },
      { x: 2100.75, y: 1650.125 },
      { x: 1950, y: 1700 },
    ];
    addRun(project, pts);
    for (const rotation of ROTATIONS) {
      for (const scale of [1, 1.5, 2]) {
        const view = viewOf(0.83, 1987.3, 1512.7, rotation);
        const ctx = new RecordingContext();
        const result = drawGeometry(asContext(ctx), params(project, view, { deviceScale: { x: scale, y: scale }, lineWidth: { kind: 'style', scale } }));
        expect(result).toEqual({ runsDrawn: 1, segmentsDrawn: 3, labelsDrawn: 0 });
        const strokes = ctx.strokes();
        expect(strokes).toHaveLength(1);
        const expected = pts.map((p, i) => {
          const s = sheetToScreen(view, VIEWPORT, p);
          return [i === 0 ? 'M' : 'L', s.x * scale, s.y * scale];
        });
        expect(strokes[0]?.path).toEqual(expected);
        expect(strokes[0]?.lineWidth).toBe(2.5 * scale);
        expect(strokes[0]?.strokeStyle).toBe('#e11d8f');
        expect(strokes[0]?.dash).toEqual([]);
        expect(strokes[0]?.lineJoin).toBe('round');
      }
    }
  });

  it('draws in device pixels with an identity transform and does not clear the canvas', () => {
    const project = setup();
    addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, viewOf(1, 2000, 1500)));
    expect(ctx.calls[0]).toEqual({ op: 'setTransform', m: [1, 0, 0, 1, 0, 0] });
    expect(ctx.calls.some((c) => c.op === 'clearRect')).toBe(false);
    const stroke = ctx.calls.findIndex((c) => c.op === 'stroke');
    expect(ctx.calls.slice(0, stroke).filter((c) => c.op === 'setTransform')).toHaveLength(1);
  });

  it('uses per-axis device scales when they differ', () => {
    const project = setup();
    addRun(project, [
      { x: 1900, y: 1400 },
      { x: 2100, y: 1600 },
    ]);
    const view = viewOf(1, 2000, 1500);
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, view, { deviceScale: { x: 1.5, y: 1.4985 } }));
    const a = sheetToScreen(view, VIEWPORT, { x: 1900, y: 1400 });
    expect(ctx.strokes()[0]?.path[0]).toEqual(['M', a.x * 1.5, a.y * 1.4985]);
  });

  it('strokes one path per run in style mode, in runOrder', () => {
    const project = setup();
    const first = addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    const second = addRun(project, [
      { x: 1800, y: 1500 },
      { x: 2100, y: 1500 },
      { x: 2100, y: 1600 },
    ]);
    const ctx = new RecordingContext();
    const result = drawGeometry(asContext(ctx), params(project, viewOf(1, 2000, 1500)));
    expect(result.runsDrawn).toBe(2);
    expect(ctx.strokes().map((s) => s.path.length)).toEqual([2, 3]);
    expect(project.store.getState().runOrder).toEqual([first, second]);
  });

  it('in hairline mode strokes every run of one style in a single path, exactly 1 device pixel wide', () => {
    const project = setup();
    for (let i = 0; i < 5; i++) {
      addRun(project, [
        { x: 1700 + i * 20, y: 1300 },
        { x: 1700 + i * 20, y: 1700 },
        { x: 2300, y: 1700 + i },
      ]);
    }
    const ctx = new RecordingContext();
    const result = drawGeometry(asContext(ctx), params(project, viewOf(0.2, 2000, 1500), { deviceScale: { x: 1.5, y: 1.5 }, lineWidth: { kind: 'hairline' }, labels: true }));
    expect(result).toEqual({ runsDrawn: 5, segmentsDrawn: 10, labelsDrawn: 0 });
    const strokes = ctx.strokes();
    expect(strokes).toHaveLength(1);
    expect(strokes[0]?.lineWidth).toBe(1);
    expect(strokes[0]?.path.filter((c) => c[0] === 'M')).toHaveLength(5);
    // No labels in hairline mode.
    expect(ctx.texts()).toHaveLength(0);
  });

  it('batches hairlines by style key', () => {
    const project = setup();
    const a = addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    addRun(project, [
      { x: 1800, y: 1500 },
      { x: 2100, y: 1500 },
    ]);
    addRun(project, [
      { x: 1800, y: 1600 },
      { x: 2100, y: 1600 },
    ]);
    const styles: StyleLookup = {
      ...constantStyles,
      run: (run) => (run.id === a ? { key: 'cw', color: '#0000ff', widthCssPx: 4, dash: null } : { key: 'hw', color: '#ff0000', widthCssPx: 2, dash: [4, 2] }),
    };
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, viewOf(0.2, 2000, 1500), { styles, lineWidth: { kind: 'hairline' } }));
    const strokes = ctx.strokes();
    expect(strokes.map((s) => [s.strokeStyle, s.lineWidth, s.path.length])).toEqual([
      ['#0000ff', 1, 2],
      ['#ff0000', 1, 4],
    ]);
    expect(strokes[1]?.dash).toEqual([4, 2]);
  });

  it('draws only the runs of the sheet it is asked for', () => {
    const project = setup();
    addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    const ctx = new RecordingContext();
    expect(drawGeometry(asContext(ctx), params(project, viewOf(1, 2000, 1500), { sheetId: 'NoSuchSheet1' }))).toEqual({ runsDrawn: 0, segmentsDrawn: 0, labelsDrawn: 0 });
    expect(ctx.calls).toHaveLength(0);
  });

  it('is a pure function of its inputs: the same call draws the same thing', () => {
    const project = setup();
    addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
      { x: 2100, y: 1700 },
    ]);
    const one = new RecordingContext();
    const two = new RecordingContext();
    const p = params(project, viewOf(1.2, 2000, 1500, 180), { labels: true });
    drawGeometry(asContext(one), p);
    drawGeometry(asContext(two), p);
    expect(two.calls).toEqual(one.calls);
  });
});

describe('drawGeometry: culling', () => {
  it('leaves out what does not meet the view and keeps a segment that only crosses it', () => {
    const project = setup();
    // Far from the view.
    addRun(project, [
      { x: 100, y: 100 },
      { x: 300, y: 100 },
    ]);
    // Crosses the view; neither end is inside.
    addRun(project, [
      { x: 200, y: 1500 },
      { x: 3800, y: 1500 },
    ]);
    // One segment inside, the others outside.
    addRun(project, [
      { x: 100, y: 2900 },
      { x: 1950, y: 1450 },
      { x: 2050, y: 1550 },
      { x: 3900, y: 100 },
      { x: 3900, y: 50 },
    ]);
    const view = viewOf(2, 2000, 1500);
    const ctx = new RecordingContext();
    const result = drawGeometry(asContext(ctx), params(project, view));
    expect(result.runsDrawn).toBe(2);
    // The crossing run: 1 segment. The third run: the 3 segments that meet the view, not the last.
    expect(result.segmentsDrawn).toBe(4);
    const bounds = visibleSheetBounds(view, VIEWPORT);
    expect(bounds.minX).toBeGreaterThan(300);
  });

  it('widens the view by the stroke, so a line just outside the edge still shows its half width', () => {
    const project = setup();
    const view = viewOf(1, 2000, 1500);
    const bounds = visibleSheetBounds(view, VIEWPORT);
    // 1 px above the top edge: its 2.5 px stroke reaches into the view.
    addRun(project, [
      { x: 1800, y: bounds.minY - 1 },
      { x: 2200, y: bounds.minY - 1 },
    ]);
    const ctx = new RecordingContext();
    expect(drawGeometry(asContext(ctx), params(project, view)).segmentsDrawn).toBe(1);
  });

  it('indexes a run again only when it changed', () => {
    const project = setup();
    const a = addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    addRun(project, [
      { x: 1800, y: 1500 },
      { x: 2100, y: 1500 },
    ]);
    const index = new SheetGeometryIndex(project.sheetId);
    index.update(project.store.getState());
    expect(index.rebuilt).toBe(2);
    index.update(project.store.getState());
    expect(index.rebuilt).toBe(2);
    project.store.dispatch(appendVertex(a, { id: project.makeId(), x: 2100, y: 1450 }));
    index.update(project.store.getState());
    expect(index.rebuilt).toBe(3);
    project.store.undo();
    index.update(project.store.getState());
    expect(index.rebuilt).toBe(4);
    project.store.undo();
    project.store.undo();
    index.update(project.store.getState());
    expect(index.query({ minX: 0, minY: 0, maxX: 4000, maxY: 3000 }).size).toBe(0);
  });

  it('finds exactly the segments that can meet a box (compared with the plain test over all segments)', () => {
    const project = setup();
    let seed = 12345;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 0x1_0000_0000;
    };
    const runs: { id: Id; pts: Point[] }[] = [];
    for (let r = 0; r < 40; r++) {
      const pts: Point[] = [];
      let x = random() * 4000;
      let y = random() * 3000;
      for (let k = 0; k < 6; k++) {
        pts.push({ x, y });
        x += (random() - 0.5) * 1800;
        y += (random() - 0.5) * 1800;
      }
      runs.push({ id: addRun(project, pts), pts });
    }
    const index = new SheetGeometryIndex(project.sheetId);
    index.update(project.store.getState());
    const meets = (a: Point, b: Point, box: { minX: number; minY: number; maxX: number; maxY: number }): boolean => {
      // Sampled: a point of the segment inside the box.
      for (let t = 0; t <= 1; t += 1 / 4096) {
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        if (x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY) return true;
      }
      return false;
    };
    for (let q = 0; q < 60; q++) {
      const x = random() * 3600;
      const y = random() * 2600;
      const box = { minX: x, minY: y, maxX: x + 20 + random() * 900, maxY: y + 20 + random() * 700 };
      const found = index.query(box);
      for (const run of runs) {
        for (let i = 0; i + 1 < run.pts.length; i++) {
          const a = run.pts[i];
          const b = run.pts[i + 1];
          if (a === undefined || b === undefined) continue;
          // Never misses a segment that meets the box.
          if (meets(a, b, box)) expect(found.get(run.id) ?? []).toContain(i);
        }
      }
    }
    expect(GEOMETRY_CELL_PX).toBe(512);
  });
});

describe('drawGeometry: length labels', () => {
  it('writes each segment length in feet and inches from distanceFt, at the middle of the segment', () => {
    const project = setup();
    const pts = [
      { x: 1700, y: 1400 },
      { x: 2190.5, y: 1400 },
      { x: 2190.5, y: 1716.25 },
    ];
    const id = addRun(project, pts);
    const view = viewOf(1, 2000, 1500);
    const ctx = new RecordingContext();
    const result = drawGeometry(asContext(ctx), params(project, view, { labels: true, deviceScale: { x: 1.5, y: 1.5 }, lineWidth: { kind: 'style', scale: 1.5 } }));
    const doc = project.store.getState();
    const sheet = doc.sheets[project.sheetId];
    const run = doc.runs[id];
    if (sheet === undefined || run === undefined) throw new Error('no sheet');
    const expected = [formatFeetInches(distanceFt(sheet, pts[0] ?? { x: 0, y: 0 }, pts[1] ?? { x: 0, y: 0 })), formatFeetInches(distanceFt(sheet, pts[1] ?? { x: 0, y: 0 }, pts[2] ?? { x: 0, y: 0 }))];
    // 490.5 px and 316.25 px at 0.05 ft per px: 24.525 ft and 15.8125 ft.
    expect(expected).toEqual([`24'-6"`, `15'-10"`]);
    expect(ctx.texts().map((t) => t.text)).toEqual(expected);
    expect(result.labelsDrawn).toBe(2);
    expect(segmentLabels(sheet, run)).toEqual(expected);
    // Placed at the middle of the segment, on a whole device pixel, drawn in CSS-pixel units.
    const a = sheetToScreen(view, VIEWPORT, pts[0] ?? { x: 0, y: 0 });
    const b = sheetToScreen(view, VIEWPORT, pts[1] ?? { x: 0, y: 0 });
    expect(ctx.texts()[0]?.m).toEqual([1.5, 0, 0, 1.5, Math.round(((a.x + b.x) / 2) * 1.5), Math.round(((a.y + b.y) / 2) * 1.5)]);
    expect(ctx.texts()[0]?.fillStyle).toBe('#1f2328');
    expect(ctx.texts()[0]?.font).toContain('600 12px');
    // A white pill with a border in the line's colour, under the text.
    const pill = ctx.calls.filter((c) => c.op === 'fillRect' || c.op === 'strokeRect');
    expect(pill.map((c) => (c.op === 'fillRect' || c.op === 'strokeRect' ? c.style : ''))).toEqual(['#ffffff', '#e11d8f', '#ffffff', '#e11d8f']);
    // The context is left with the identity transform.
    expect(ctx.calls.filter((c) => c.op === 'setTransform').at(-1)).toEqual({ op: 'setTransform', m: [1, 0, 0, 1, 0, 0] });
  });

  it('never writes decimal feet', () => {
    const project = setup();
    let x = 1600;
    const pts: Point[] = [];
    for (let i = 0; i < 9; i++) {
      pts.push({ x, y: 1400 + (i % 2) * 233.3 });
      x += 91.7;
    }
    addRun(project, pts);
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, viewOf(2, 2000, 1500), { labels: true }));
    expect(ctx.texts().length).toBeGreaterThan(4);
    for (const t of ctx.texts()) expect(t.text).toMatch(/^\d+'-\d{1,2}"$/);
  });

  it('labels a segment only when it is longer on screen than its label', () => {
    const project = setup();
    // 60 px long: 3'-0". The label is 5 characters x 7 px + 10 px of padding = 45 px wide.
    addRun(project, [
      { x: 2000, y: 1500 },
      { x: 2060, y: 1500 },
    ]);
    const drawAt = (zoom: number): string[] => {
      const ctx = new RecordingContext();
      drawGeometry(asContext(ctx), params(project, viewOf(zoom, 2000, 1500), { labels: true }));
      return ctx.texts().map((t) => t.text);
    };
    expect(drawAt(1)).toEqual([`3'-0"`]); // 60 px on screen
    expect(drawAt(0.8)).toEqual([`3'-0"`]); // 48 px on screen
    expect(drawAt(0.7)).toEqual([]); // 42 px on screen
    expect(drawAt(0.75)).toEqual([]); // 45 px: exactly as long as the label, not longer
    // The device scale does not change the rule: both sides are CSS pixels.
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, viewOf(0.7, 2000, 1500), { labels: true, deviceScale: { x: 2, y: 2 }, lineWidth: { kind: 'style', scale: 2 } }));
    expect(ctx.texts()).toEqual([]);
  });

  it('writes no labels when they are switched off or the sheet has no scale', () => {
    const project = setup();
    addRun(project, [
      { x: 1700, y: 1400 },
      { x: 2200, y: 1400 },
    ]);
    const view = viewOf(1, 2000, 1500);
    let ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, view, { labels: false }));
    expect(ctx.texts()).toEqual([]);
    // A document in which the scale is gone (the calibration undone under the runs).
    const doc = project.store.getState();
    const sheet = doc.sheets[project.sheetId];
    if (sheet === undefined) throw new Error('no sheet');
    const noScale: ProjectDoc = { ...doc, sheets: { ...doc.sheets, [project.sheetId]: { ...sheet, calibration: null } } };
    ctx = new RecordingContext();
    const result = drawGeometry(asContext(ctx), params(project, view, { labels: true, doc: noScale }));
    expect(result).toEqual({ runsDrawn: 1, segmentsDrawn: 1, labelsDrawn: 0 });
  });
});

describe('drawGeometry: selection and highlight', () => {
  it('draws the halo under the run, and a marker on a selected vertex', () => {
    const project = setup();
    const id = addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    addRun(project, [
      { x: 1800, y: 1500 },
      { x: 2100, y: 1500 },
    ]);
    const vertexId = project.store.getState().runs[id]?.vertices[1]?.id ?? '';
    const view = viewOf(1, 2000, 1500);
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, view, { selection: new Set([id, vertexId]), deviceScale: { x: 2, y: 2 }, lineWidth: { kind: 'style', scale: 2 } }));
    const strokes = ctx.strokes();
    expect(strokes.map((s) => [s.strokeStyle, s.lineWidth])).toEqual([
      ['#2563eb', 10],
      ['#e11d8f', 5],
      ['#e11d8f', 5],
    ]);
    expect(strokes[0]?.path).toEqual(strokes[1]?.path);
    const markers = ctx.calls.filter((c) => c.op === 'fillRect');
    expect(markers).toHaveLength(1);
    const at = sheetToScreen(view, VIEWPORT, { x: 2100, y: 1400 });
    expect(markers[0]).toMatchObject({ x: at.x * 2 - 6, y: at.y * 2 - 6, w: 12, h: 12, style: '#2563eb' });
  });

  it('gives a highlighted run a halo too, visible in hairline mode', () => {
    const project = setup();
    const id = addRun(project, [
      { x: 1800, y: 1400 },
      { x: 2100, y: 1400 },
    ]);
    const ctx = new RecordingContext();
    drawGeometry(asContext(ctx), params(project, viewOf(0.2, 2000, 1500), { highlight: new Set([id]), lineWidth: { kind: 'hairline' } }));
    expect(ctx.strokes().map((s) => [s.strokeStyle, s.lineWidth])).toEqual([
      ['#2563eb', 3],
      ['#e11d8f', 1],
    ]);
  });
});
