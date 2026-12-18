/**
 * Hit-testing over the spatial index (docs/ARCHITECTURE.md 9.10): which runs lie under a
 * screen point, measured in CSS pixels on screen.
 */
import { closestPointOnSegment, distance, screenToSheet } from '../core/index';
import type { Id, Point, ProjectDoc, Size, View } from '../core/index';
import type { SheetGeometryIndex } from './geometry';

export interface RunHit {
  readonly kind: 'run';
  readonly runId: Id;
  /** `vertices[i].id` for segment i. */
  readonly segmentStartVertexId: Id;
  /** 0..1 along segment i from that vertex. */
  readonly t: number;
  /** The closest point, sheet px. */
  readonly point: Point;
  /** CSS px. */
  readonly distancePx: number;
  /** The run's vertex nearest the pointer. */
  readonly nearestVertexId: Id;
  readonly nearestVertexDistancePx: number;
}
/** Later: `| ItemHit`. */
export type Hit = RunHit;

/**
 * Every run of the sheet within `tolerancePx` of the screen point: nearest first, and of two
 * at the same distance the later one in `runOrder` (drawn on top) first. One hit per run:
 * its closest segment.
 */
export function hitTestRuns(doc: ProjectDoc, index: SheetGeometryIndex, view: View, viewport: Size, screen: Point, tolerancePx: number): Hit[] {
  if (!(tolerancePx >= 0) || !Number.isFinite(tolerancePx)) return [];
  index.update(doc);
  const p = screenToSheet(view, viewport, screen);
  const reach = tolerancePx / view.zoom;
  const candidates = index.query({ minX: p.x - reach, minY: p.y - reach, maxX: p.x + reach, maxY: p.y + reach });
  const hits: { hit: RunHit; order: number }[] = [];
  for (const [order, runId] of doc.runOrder.entries()) {
    const segments = candidates.get(runId);
    const run = doc.runs[runId];
    if (segments === undefined || run?.sheetId !== index.sheetId) continue;
    let best: { i: number; t: number; point: Point; distancePx: number } | null = null;
    for (const i of segments) {
      const a = run.vertices[i];
      const b = run.vertices[i + 1];
      if (a === undefined || b === undefined) continue;
      const closest = closestPointOnSegment(p, a, b);
      // Distances on screen: sheet pixels times zoom (a rotation does not change a length).
      const distancePx = closest.distance * view.zoom;
      if (best === null || distancePx < best.distancePx) best = { i, t: closest.t, point: closest.point, distancePx };
    }
    if (best === null || best.distancePx > tolerancePx) continue;
    const start = run.vertices[best.i];
    if (start === undefined) continue;
    let nearest = start;
    let nearestDistance = Infinity;
    for (const v of run.vertices) {
      const d = distance(p, v) * view.zoom;
      if (d < nearestDistance) {
        nearest = v;
        nearestDistance = d;
      }
    }
    hits.push({
      order,
      hit: { kind: 'run', runId, segmentStartVertexId: start.id, t: best.t, point: best.point, distancePx: best.distancePx, nearestVertexId: nearest.id, nearestVertexDistancePx: nearestDistance },
    });
  }
  hits.sort((x, y) => x.hit.distancePx - y.hit.distancePx || y.order - x.order);
  return hits.map((h) => h.hit);
}
