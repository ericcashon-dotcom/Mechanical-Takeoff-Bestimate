/**
 * `drawGeometry`: the takeoff of one sheet as a pure function of its inputs, usable on any
 * 2D context, on screen or off (docs/ARCHITECTURE.md 9.7). It does not clear the canvas,
 * reads no global state and touches no DOM.
 *
 * Also the per-sheet spatial index (a uniform grid of 512 sheet px cells over each run's
 * segments) that culling and hit-testing share.
 *
 * Every vertex is taken to device pixels in JavaScript, by `sheetToScreen` of
 * `core/view.ts` times the device scale; the context only ever sees device coordinates
 * (9.5). Every length is `distanceFt` of the core, shown by `formatFeetInches`: feet and
 * inches, never decimal feet (docs/core-notes.md OD1).
 */
import { distanceFt, formatFeetInches, sheetToScreen, visibleSheetBounds } from '../core/index';
import type { Bounds, Calibration, Id, Point, ProjectDoc, Run, Sheet, Size, View } from '../core/index';
import { LABEL_FONT_SIZE_CSS_PX, LABEL_PADDING_X_CSS_PX, LABEL_PADDING_Y_CSS_PX } from './styles';
import type { LineStyle, StyleLookup } from './styles';

/** The side of a cell of the culling grid, in sheet pixels (9.7). */
export const GEOMETRY_CELL_PX = 512;
/** A segment whose box covers more cells than this is kept in a list of its own and always considered. */
const MAX_CELLS_PER_SEGMENT = 4096;
/** In hairline mode a halo of 1 device px under a 1 device px line would not show. */
export const HAIRLINE_HALO_DEVICE_PX = 3;
/** The side of the square that marks a selected or highlighted vertex, CSS px. */
export const VERTEX_MARKER_CSS_PX = 6;

export interface GeometryDrawParams {
  readonly doc: ProjectDoc;
  readonly sheetId: Id;
  /** core/view.ts; its rotation is the sheet's. */
  readonly view: View;
  /** CSS px on screen; target px for an offscreen piece. */
  readonly viewport: Size;
  /** Device px per viewport px (1, 1 offscreen). */
  readonly deviceScale: { readonly x: number; readonly y: number };
  readonly styles: StyleLookup;
  /** `hairline`: every stroke exactly 1 device px. `style`: the style's width times `scale`. */
  readonly lineWidth: { readonly kind: 'hairline' } | { readonly kind: 'style'; readonly scale: number };
  readonly labels: boolean;
  readonly selection: ReadonlySet<Id>;
  readonly highlight: ReadonlySet<Id>;
  /** Culling grid; built from doc if absent. */
  readonly index?: SheetGeometryIndex;
  /** Test switch only: every label drawn is added here (its text and its centre, device px). */
  readonly drawnLabels?: DrawnLabel[];
}

/** A length label as it was drawn: its text and where its centre is, in device px of the canvas. */
export interface DrawnLabel {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

/** What `drawGeometry` needs of a 2D context (a `CanvasRenderingContext2D` or the offscreen one). */
export type GeometryContext = Pick<
  CanvasRenderingContext2D,
  | 'setTransform'
  | 'beginPath'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
  | 'setLineDash'
  | 'fillRect'
  | 'strokeRect'
  | 'fillText'
  | 'measureText'
  | 'lineWidth'
  | 'strokeStyle'
  | 'fillStyle'
  | 'lineJoin'
  | 'lineCap'
  | 'font'
  | 'textAlign'
  | 'textBaseline'
>;

interface IndexedRun {
  readonly run: Run;
  /** The cells that hold at least one segment of the run. */
  readonly cells: readonly string[];
  /** Segments too long for the grid. */
  readonly large: readonly number[];
}

function cellOf(v: number): number {
  return Math.floor(v / GEOMETRY_CELL_PX);
}

/** True when the segment a-b touches the closed rectangle (Liang-Barsky). */
function segmentMeetsRect(a: Point, b: Point, minX: number, minY: number, maxX: number, maxY: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const edges: readonly (readonly [number, number])[] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return true;
}

/**
 * The culling grid of one sheet: which segments of which runs lie in which 512 px cell. The
 * document is immutable, so a run is indexed again only when its object changed (identity).
 */
export class SheetGeometryIndex {
  readonly sheetId: Id;
  readonly #runs = new Map<Id, IndexedRun>();
  /** cell -> run id -> segment indexes */
  readonly #cells = new Map<string, Map<Id, number[]>>();
  #lastRuns: ProjectDoc['runs'] | null = null;
  /** How often a run was (re)indexed, for the tests. */
  rebuilt = 0;

  constructor(sheetId: Id) {
    this.sheetId = sheetId;
  }

  /** Brings the grid in step with a document. Costs nothing when the runs did not change. */
  update(doc: ProjectDoc): void {
    if (doc.runs === this.#lastRuns) return;
    this.#lastRuns = doc.runs;
    for (const [id, entry] of this.#runs) {
      if (doc.runs[id] !== entry.run) this.#remove(id, entry);
    }
    for (const id of doc.runOrder) {
      const run = doc.runs[id];
      if (run?.sheetId !== this.sheetId || this.#runs.has(id)) continue;
      this.#add(run);
    }
  }

  #remove(id: Id, entry: IndexedRun): void {
    for (const key of entry.cells) {
      const cell = this.#cells.get(key);
      cell?.delete(id);
      if (cell?.size === 0) this.#cells.delete(key);
    }
    this.#runs.delete(id);
  }

  #add(run: Run): void {
    this.rebuilt++;
    const cells = new Set<string>();
    const large: number[] = [];
    for (let i = 0; i + 1 < run.vertices.length; i++) {
      const a = run.vertices[i];
      const b = run.vertices[i + 1];
      if (a === undefined || b === undefined) continue;
      const c0 = cellOf(Math.min(a.x, b.x));
      const c1 = cellOf(Math.max(a.x, b.x));
      const r0 = cellOf(Math.min(a.y, b.y));
      const r1 = cellOf(Math.max(a.y, b.y));
      if (!((c1 - c0 + 1) * (r1 - r0 + 1) <= MAX_CELLS_PER_SEGMENT)) {
        large.push(i);
        continue;
      }
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (!segmentMeetsRect(a, b, c * GEOMETRY_CELL_PX, r * GEOMETRY_CELL_PX, (c + 1) * GEOMETRY_CELL_PX, (r + 1) * GEOMETRY_CELL_PX)) continue;
          const key = `${String(c)},${String(r)}`;
          cells.add(key);
          let cell = this.#cells.get(key);
          if (cell === undefined) {
            cell = new Map();
            this.#cells.set(key, cell);
          }
          const list = cell.get(run.id);
          if (list === undefined) cell.set(run.id, [i]);
          else list.push(i);
        }
      }
    }
    this.#runs.set(run.id, { run, cells: [...cells], large });
  }

  /**
   * The segments that may meet `bounds` (sheet px): run id -> segment indexes, ascending. A
   * segment listed may still lie just outside; one not listed does not meet the bounds.
   */
  query(bounds: Bounds): Map<Id, number[]> {
    const found = new Map<Id, Set<number>>();
    const add = (id: Id, segments: readonly number[]): void => {
      let set = found.get(id);
      if (set === undefined) {
        set = new Set();
        found.set(id, set);
      }
      for (const i of segments) set.add(i);
    };
    const c0 = cellOf(bounds.minX);
    const c1 = cellOf(bounds.maxX);
    const r0 = cellOf(bounds.minY);
    const r1 = cellOf(bounds.maxY);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) <= this.#cells.size) {
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const cell = this.#cells.get(`${String(c)},${String(r)}`);
          if (cell !== undefined) for (const [id, segments] of cell) add(id, segments);
        }
      }
    } else {
      // The view covers more cells than hold anything: walk the cells that hold something.
      for (const [key, cell] of this.#cells) {
        const comma = key.indexOf(',');
        const c = Number(key.slice(0, comma));
        const r = Number(key.slice(comma + 1));
        if (c < c0 || c > c1 || r < r0 || r > r1) continue;
        for (const [id, segments] of cell) add(id, segments);
      }
    }
    for (const [id, entry] of this.#runs) {
      if (entry.large.length === 0) continue;
      const hit = entry.large.filter((i) => {
        const a = entry.run.vertices[i];
        const b = entry.run.vertices[i + 1];
        return a !== undefined && b !== undefined && segmentMeetsRect(a, b, bounds.minX, bounds.minY, bounds.maxX, bounds.maxY);
      });
      if (hit.length > 0) add(id, hit);
    }
    const out = new Map<Id, number[]>();
    for (const [id, set] of found) out.set(id, [...set].sort((x, y) => x - y));
    return out;
  }
}

/** The label of every segment of a run, worked out once per run object and calibration. */
const labelMemo = new WeakMap<Run, { readonly calibration: Calibration; readonly texts: readonly (string | null)[] }>();

/**
 * The length labels of a run's segments: `distanceFt` shown to the nearest inch. A segment
 * whose length cannot be shown (beyond what `formatFeetInches` takes) has no label.
 */
export function segmentLabels(sheet: Sheet, run: Run): readonly (string | null)[] {
  const calibration = sheet.calibration;
  if (calibration === null) return [];
  const known = labelMemo.get(run);
  if (known?.calibration === calibration) return known.texts;
  const texts: (string | null)[] = [];
  for (let i = 0; i + 1 < run.vertices.length; i++) {
    const a = run.vertices[i];
    const b = run.vertices[i + 1];
    if (a === undefined || b === undefined) continue;
    try {
      texts.push(formatFeetInches(distanceFt(sheet, a, b)));
    } catch {
      texts.push(null);
    }
  }
  labelMemo.set(run, { calibration, texts });
  return texts;
}

/** Bounds grown by `by` on every side. */
function grow(bounds: Bounds, by: number): Bounds {
  return { minX: bounds.minX - by, minY: bounds.minY - by, maxX: bounds.maxX + by, maxY: bounds.maxY + by };
}

interface VisibleRun {
  readonly run: Run;
  readonly segments: readonly number[];
  readonly style: LineStyle;
  /** Device coordinates of the vertices the visible segments use, by vertex index. */
  readonly device: Map<number, Point>;
}

/** Adds the visible segments of a run to the current path; consecutive segments share their vertex. */
function addRunPath(ctx: GeometryContext, item: VisibleRun): number {
  let previous = -2;
  let count = 0;
  for (const i of item.segments) {
    const a = item.device.get(i);
    const b = item.device.get(i + 1);
    if (a === undefined || b === undefined) continue;
    if (i !== previous + 1) ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    previous = i;
    count++;
  }
  return count;
}

export function drawGeometry(ctx: GeometryContext, p: GeometryDrawParams): { runsDrawn: number; segmentsDrawn: number; labelsDrawn: number } {
  const result = { runsDrawn: 0, segmentsDrawn: 0, labelsDrawn: 0 };
  const sheet = p.doc.sheets[p.sheetId];
  if (sheet === undefined) return result;
  const index = p.index ?? new SheetGeometryIndex(p.sheetId);
  index.update(p.doc);

  const hairline = p.lineWidth.kind === 'hairline';
  const scale = p.lineWidth.kind === 'style' ? p.lineWidth.scale : 1;
  const toDevice = (v: Point): Point => {
    const s = sheetToScreen(p.view, p.viewport, v);
    return { x: s.x * p.deviceScale.x, y: s.y * p.deviceScale.y };
  };

  // Culling (mandatory, [CV B3]): only what meets the view, widened by the widest stroke.
  const haloWidest = Math.max(p.styles.halo('selected').widthCssPx, p.styles.halo('highlighted').widthCssPx);
  let widestCssPx = Math.max(haloWidest, VERTEX_MARKER_CSS_PX);
  const candidates = index.query(grow(visibleSheetBounds(p.view, p.viewport), widestCssPx / p.view.zoom));
  const styleOf = new Map<Id, LineStyle>();
  for (const id of candidates.keys()) {
    const run = p.doc.runs[id];
    if (run === undefined) continue;
    const style = p.styles.run(run, p.doc);
    styleOf.set(id, style);
    widestCssPx = Math.max(widestCssPx, style.widthCssPx);
  }
  const bounds = grow(visibleSheetBounds(p.view, p.viewport), widestCssPx / p.view.zoom);
  const hits = index.query(bounds);

  const visible: VisibleRun[] = [];
  for (const id of p.doc.runOrder) {
    const segments = hits.get(id);
    const run = p.doc.runs[id];
    if (segments === undefined || run?.sheetId !== p.sheetId) continue;
    const device = new Map<number, Point>();
    for (const i of segments) {
      for (const k of [i, i + 1]) {
        const v = run.vertices[k];
        if (v !== undefined && !device.has(k)) device.set(k, toDevice(v));
      }
    }
    visible.push({ run, segments, style: styleOf.get(id) ?? p.styles.run(run, p.doc), device });
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const dashFor = (style: LineStyle): number[] => (style.dash === null ? [] : style.dash.map((d) => d * (hairline ? p.deviceScale.x : scale)));

  // Halos under the runs: highlight, then selection.
  for (const [kind, ids] of [
    ['highlighted', p.highlight],
    ['selected', p.selection],
  ] as const) {
    if (ids.size === 0) continue;
    const halo = p.styles.halo(kind);
    const marked = visible.filter((item) => ids.has(item.run.id));
    if (marked.length === 0) continue;
    ctx.strokeStyle = halo.color;
    ctx.lineWidth = hairline ? HAIRLINE_HALO_DEVICE_PX : halo.widthCssPx * scale;
    ctx.setLineDash(dashFor(halo));
    ctx.beginPath();
    for (const item of marked) addRunPath(ctx, item);
    ctx.stroke();
  }

  // The runs, in runOrder.
  if (hairline) {
    // One path per style key (x1.7-2 faster than a path per run [CV B3]), exactly 1 device px.
    const groups = new Map<string, VisibleRun[]>();
    for (const item of visible) {
      const group = groups.get(item.style.key);
      if (group === undefined) groups.set(item.style.key, [item]);
      else group.push(item);
    }
    for (const group of groups.values()) {
      const style = group[0]?.style;
      if (style === undefined) continue;
      ctx.strokeStyle = style.color;
      ctx.lineWidth = 1;
      ctx.setLineDash(dashFor(style));
      ctx.beginPath();
      for (const item of group) {
        result.segmentsDrawn += addRunPath(ctx, item);
        result.runsDrawn++;
      }
      ctx.stroke();
    }
  } else {
    for (const item of visible) {
      ctx.strokeStyle = item.style.color;
      ctx.lineWidth = item.style.widthCssPx * scale;
      ctx.setLineDash(dashFor(item.style));
      ctx.beginPath();
      result.segmentsDrawn += addRunPath(ctx, item);
      ctx.stroke();
      result.runsDrawn++;
    }
  }
  ctx.setLineDash([]);

  // Markers on the vertices that are selected or highlighted; ids of other kinds are ignored.
  if (p.selection.size > 0 || p.highlight.size > 0) {
    const half = (VERTEX_MARKER_CSS_PX * (hairline ? Math.max(p.deviceScale.x, p.deviceScale.y) : scale)) / 2;
    for (const item of visible) {
      for (const [k, at] of item.device) {
        const id = item.run.vertices[k]?.id;
        if (id === undefined) continue;
        const kind = p.selection.has(id) ? 'selected' : p.highlight.has(id) ? 'highlighted' : null;
        if (kind === null) continue;
        ctx.fillStyle = p.styles.halo(kind).color;
        ctx.fillRect(Math.round(at.x - half), Math.round(at.y - half), Math.round(2 * half), Math.round(2 * half));
      }
    }
  }

  // Labels last: plain fillText in a pill, only where the segment is longer on screen than
  // its label, and not in hairline mode (9.7; label bitmaps were about 8x slower [CV B3]).
  if (p.labels && !hairline && sheet.calibration !== null) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const item of visible) {
      const texts = segmentLabels(sheet, item.run);
      const style = p.styles.label(item.run, p.doc);
      ctx.font = style.font;
      for (const i of item.segments) {
        const text = texts[i];
        const a = item.run.vertices[i];
        const b = item.run.vertices[i + 1];
        const da = item.device.get(i);
        const db = item.device.get(i + 1);
        if (text === null || text === undefined || a === undefined || b === undefined || da === undefined || db === undefined) continue;
        const width = ctx.measureText(text).width + 2 * LABEL_PADDING_X_CSS_PX;
        const height = LABEL_FONT_SIZE_CSS_PX + 2 * LABEL_PADDING_Y_CSS_PX + 2;
        // The segment's length on screen, in the units the label is measured in.
        const onScreen = Math.hypot(b.x - a.x, b.y - a.y) * p.view.zoom;
        if (!(onScreen > width)) continue;
        // Drawn in CSS-pixel units about the segment's middle, snapped to a whole device pixel.
        const centreX = Math.round((da.x + db.x) / 2);
        const centreY = Math.round((da.y + db.y) / 2);
        ctx.setTransform(scale, 0, 0, scale, centreX, centreY);
        ctx.fillStyle = style.fill;
        ctx.fillRect(-width / 2, -height / 2, width, height);
        ctx.strokeStyle = style.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(-width / 2, -height / 2, width, height);
        ctx.fillStyle = style.text;
        ctx.fillText(text, 0, 0);
        result.labelsDrawn++;
        p.drawnLabels?.push({ text, x: centreX, y: centreY });
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  return result;
}
