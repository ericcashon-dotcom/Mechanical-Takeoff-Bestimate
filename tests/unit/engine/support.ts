/**
 * Shared by the engine and tool unit tests (not a test file: the runner collects *.spec.ts).
 * A real core document store with one imported sheet, a recording 2D context, and synthetic
 * tool events made the way the engine makes them (screenToSheet of an unrounded position).
 */
import { createDocStore, createIdGenerator, importSheets, newProjectDoc, screenToSheet, setCalibration, validateProjectDoc } from '../../../src/core/index';
import type { DocStore, Id, IdGenerator, Point, Rotation, Size, View } from '../../../src/core/index';
import type { ToolPointerEvent } from '../../../src/engine/input';
import type { ToolHost, ToolRefusal } from '../../../src/engine/tools/host';

export const NOW = '2026-12-18T12:00:00.000Z';

/** A deterministic id generator: a fixed stream of pseudo-random numbers. */
export function testIds(seed = 1): IdGenerator {
  let state = seed >>> 0;
  return createIdGenerator(() => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  });
}

export interface TestProject {
  readonly store: DocStore;
  readonly sheetId: Id;
  readonly size: Size;
  readonly makeId: IdGenerator;
}

/** A project with one image sheet of `size` (default 4000 x 3000 px). Not calibrated. */
export function makeProject(size: Size = { width: 4000, height: 3000 }): TestProject {
  const makeId = testIds();
  // The store checks every document it is about to hold: a tool that left something half-made would throw here.
  const store = createDocStore(newProjectDoc({ name: 'Unit test' }, makeId, NOW), { validate: validateProjectDoc });
  const sourceId = makeId();
  const sheetId = makeId();
  store.dispatch(
    importSheets({
      sources: [{ id: sourceId, kind: 'image', file: `${sourceId}.png`, originalName: 'sheet.png', byteLength: 1000, sha256: 'a'.repeat(64), pageCount: 1, importedAt: NOW }],
      sheets: [
        {
          id: sheetId,
          name: 'S-1',
          source: { sourceId, pageIndex: 0 },
          raster: { widthPx: size.width, heightPx: size.height, pxPerInch: 300, pxPerPoint: null, orientationTag: null, orientationApplied: false, pdfPage: null },
        },
      ],
    }),
  );
  return { store, sheetId, size, makeId };
}

/** Calibrates the sheet so that one sheet pixel is `feetPerPx` feet (1000 px baseline). */
export function calibrate(project: TestProject, feetPerPx = 0.05): void {
  project.store.dispatch(
    setCalibration(project.sheetId, { a: { x: 100, y: 100 }, b: { x: 1100, y: 100 }, aZoom: 1, bZoom: 1, distanceFt: 1000 * feetPerPx, enteredText: `${String(1000 * feetPerPx)}'`, calibratedAt: NOW }),
  );
}

export const VIEWPORT: Size = { width: 1000, height: 700 };

export function viewOf(zoom: number, cx: number, cy: number, rotation: Rotation = 0): View {
  return { zoom, rotation, cx, cy };
}

/** A tool host over a project, with a view that the test may change, and a record of what the tool said. */
export interface TestHost extends ToolHost {
  view: View;
  sheet: Id | null;
  readonly refusals: ToolRefusal[];
  overlayInvalidations: number;
  changes: number;
}

export function makeHost(project: TestProject, view: View = viewOf(1, 2000, 1500)): TestHost {
  const host: TestHost = {
    store: project.store,
    view,
    sheet: project.sheetId,
    refusals: [],
    overlayInvalidations: 0,
    changes: 0,
    currentSheetId: () => host.sheet,
    getView: () => host.view,
    invalidateOverlay: () => {
      host.overlayInvalidations++;
    },
    makeId: project.makeId,
    changed: () => {
      host.changes++;
    },
    refused: (refusal) => {
      host.refusals.push(refusal);
    },
  };
  return host;
}

/**
 * A press, move or release at an unrounded screen position, converted once to sheet
 * coordinates exactly as the engine does (docs/ARCHITECTURE.md 9.11).
 */
export function pointerAt(view: View, screen: Point, extra: Partial<Pick<ToolPointerEvent, 'button' | 'buttons' | 'clickCount' | 'modifiers' | 'pointerType'>> = {}): ToolPointerEvent {
  return {
    screen,
    sheet: screenToSheet(view, VIEWPORT, screen),
    button: extra.button ?? 0,
    buttons: extra.buttons ?? 1,
    modifiers: extra.modifiers ?? { shift: false, ctrl: false, alt: false, meta: false },
    clickCount: extra.clickCount ?? 1,
    pointerType: extra.pointerType ?? 'mouse',
    timeStamp: 0,
  };
}

/** A press at a SHEET point (the event carries the matching screen position). */
export function pressSheet(host: TestHost, sheet: Point, clickCount = 1): ToolPointerEvent {
  const zoom = host.view.zoom;
  // Screen position for rotation 0, which is all the callers of this helper use.
  const screen = { x: (sheet.x - host.view.cx) * zoom + VIEWPORT.width / 2, y: (sheet.y - host.view.cy) * zoom + VIEWPORT.height / 2 };
  return { screen, sheet, button: 0, buttons: 1, modifiers: { shift: false, ctrl: false, alt: false, meta: false }, clickCount, pointerType: 'mouse', timeStamp: 0 };
}

// ---- a recording 2D context ---------------------------------------------------------------

export type Call =
  | { readonly op: 'setTransform'; readonly m: readonly number[] }
  | { readonly op: 'beginPath' }
  | { readonly op: 'moveTo' | 'lineTo'; readonly x: number; readonly y: number }
  | { readonly op: 'stroke'; readonly strokeStyle: string; readonly lineWidth: number; readonly dash: readonly number[]; readonly lineJoin: string; readonly lineCap: string; readonly path: readonly (readonly ['M' | 'L', number, number])[] }
  | { readonly op: 'fill'; readonly fillStyle: string }
  | { readonly op: 'arc'; readonly x: number; readonly y: number; readonly r: number }
  | { readonly op: 'setLineDash'; readonly dash: readonly number[] }
  | { readonly op: 'fillRect' | 'strokeRect' | 'clearRect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly style: string; readonly m: readonly number[] }
  | { readonly op: 'fillText'; readonly text: string; readonly x: number; readonly y: number; readonly font: string; readonly fillStyle: string; readonly m: readonly number[] }
  | { readonly op: 'drawImage'; readonly image: unknown; readonly args: readonly number[]; readonly m: readonly number[]; readonly smoothing: boolean; readonly quality: string }
  | { readonly op: 'save' | 'restore' | 'clip' }
  | { readonly op: 'rect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number };

/** Records what is drawn. Text is measured at 7 px per character, so label widths are known. */
const styleText = (style: string | CanvasGradient | CanvasPattern): string => (typeof style === 'string' ? style : '[not a colour]');

export class RecordingContext {
  readonly calls: Call[] = [];
  lineWidth = 1;
  strokeStyle: string | CanvasGradient | CanvasPattern = '#000';
  fillStyle: string | CanvasGradient | CanvasPattern = '#000';
  lineJoin: CanvasLineJoin = 'miter';
  lineCap: CanvasLineCap = 'butt';
  font = '10px sans-serif';
  textAlign: CanvasTextAlign = 'start';
  textBaseline: CanvasTextBaseline = 'alphabetic';
  imageSmoothingEnabled = true;
  imageSmoothingQuality: ImageSmoothingQuality = 'low';
  #m: number[] = [1, 0, 0, 1, 0, 0];
  #dash: number[] = [];
  #path: (readonly ['M' | 'L', number, number])[] = [];

  static readonly CHAR_PX = 7;

  setTransform(...m: unknown[]): void {
    this.#m = m.map(Number);
    this.calls.push({ op: 'setTransform', m: [...this.#m] });
  }
  beginPath(): void {
    this.#path = [];
    this.calls.push({ op: 'beginPath' });
  }
  moveTo(x: number, y: number): void {
    this.#path.push(['M', x, y]);
    this.calls.push({ op: 'moveTo', x, y });
  }
  lineTo(x: number, y: number): void {
    this.#path.push(['L', x, y]);
    this.calls.push({ op: 'lineTo', x, y });
  }
  arc(x: number, y: number, r: number): void {
    this.calls.push({ op: 'arc', x, y, r });
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.calls.push({ op: 'rect', x, y, w, h });
  }
  stroke(): void {
    this.calls.push({ op: 'stroke', strokeStyle: styleText(this.strokeStyle), lineWidth: this.lineWidth, dash: [...this.#dash], lineJoin: this.lineJoin, lineCap: this.lineCap, path: [...this.#path] });
  }
  fill(): void {
    this.calls.push({ op: 'fill', fillStyle: styleText(this.fillStyle) });
  }
  save(): void {
    this.calls.push({ op: 'save' });
  }
  restore(): void {
    this.calls.push({ op: 'restore' });
  }
  clip(): void {
    this.calls.push({ op: 'clip' });
  }
  setLineDash(dash: Iterable<number>): void {
    this.#dash = [...dash];
    this.calls.push({ op: 'setLineDash', dash: [...this.#dash] });
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.calls.push({ op: 'fillRect', x, y, w, h, style: styleText(this.fillStyle), m: [...this.#m] });
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.calls.push({ op: 'strokeRect', x, y, w, h, style: styleText(this.strokeStyle), m: [...this.#m] });
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.calls.push({ op: 'clearRect', x, y, w, h, style: '', m: [...this.#m] });
  }
  fillText(text: string, x: number, y: number): void {
    this.calls.push({ op: 'fillText', text, x, y, font: this.font, fillStyle: styleText(this.fillStyle), m: [...this.#m] });
  }
  measureText(text: string): TextMetrics {
    return { width: text.length * RecordingContext.CHAR_PX } as TextMetrics;
  }
  drawImage(image: unknown, ...args: number[]): void {
    this.calls.push({ op: 'drawImage', image, args, m: [...this.#m], smoothing: this.imageSmoothingEnabled, quality: this.imageSmoothingQuality });
  }

  strokes(): Extract<Call, { op: 'stroke' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'stroke' }> => c.op === 'stroke');
  }
  texts(): Extract<Call, { op: 'fillText' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'fillText' }> => c.op === 'fillText');
  }
  images(): Extract<Call, { op: 'drawImage' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'drawImage' }> => c.op === 'drawImage');
  }
}

/** The recording context as the 2D context type the engine's functions take. */
export function asContext(ctx: RecordingContext): CanvasRenderingContext2D {
  return ctx as unknown as CanvasRenderingContext2D;
}
