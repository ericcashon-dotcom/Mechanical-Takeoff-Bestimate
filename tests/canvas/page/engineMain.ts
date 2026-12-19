/**
 * The engine tests' page: puts `window.engineTest` there for tests/canvas/engine-*.spec.ts.
 * Loaded from app://renderer/canvas/engine.html inside the pinned Electron, under the
 * program's real Content-Security-Policy.
 *
 * It is a stand-in for the workspace, wired the way the workspace will be:
 *
 *   document   a `DocStore` of the core; every new version goes to `engine.setDocument`;
 *   pictures   the raster service of src/raster (on the tests' own Platform, testPlatform.ts);
 *              each imported file's command is dispatched as one `importSheets`;
 *   canvas     `createEngine(host, { raster, styles: constantStyles, hooks })`;
 *   tools      `createCalibrateTool` and `createDrawRunTool` on a `ToolHost`; the Calibrate
 *              dialog is stood in for by an answer the test gives;
 *   keys       one handler on the window hands Space to `engine.keyDown` and any other key
 *              to the active tool's `onKeyDown`.
 *
 * Tests act through real pointer and keyboard events on the host element.
 */
import { createDocStore, createIdGenerator, importSheets, newProjectDoc, parseFeetInches, rotateSheet, segmentLengthsFt } from '../../../src/core/index';
import type { Id, Point, ProjectDoc, View } from '../../../src/core/index';
import { constantStyles, createCalibrateTool, createDrawRunTool, createEngine } from '../../../src/engine/api';
import type { CalibrationAnswer, CalibrationRequest, Engine, EngineFrameReport, HintedTool, ToolHost, ToolPointerEvent } from '../../../src/engine/api';
import type { PickedFile, ProjectHandle } from '../../../src/platform/types';
import { createRasterService } from '../../../src/raster/api';
import type { RasterStatus } from '../../../src/raster/api';
import type { CalibrationRequestFacts, EngineEvents, EngineFacts, EngineImportReport, EngineInit, EngineSheetFacts, EngineTestApi, FrameStats, RunFacts } from './engineProtocol';
import { TestStore, makeTestPlatform } from './testPlatform';
import type { Host } from './testPlatform';

declare global {
  interface Window {
    engineTest?: EngineTestApi;
    /** Put there by the test process (Playwright `exposeFunction`). */
    __canvasHost?: Host;
  }
}

interface PendingCalibration {
  readonly request: CalibrationRequest;
  answer: CalibrationRequestFacts['answer'];
  resolve: ((answer: CalibrationAnswer | null) => void) | null;
}

interface ToolState extends HintedTool {
  state(): string;
}

interface Scene {
  readonly options: EngineInit;
  readonly project: ProjectHandle;
  readonly store: ReturnType<typeof createDocStore>;
  readonly engine: Engine;
  readonly service: ReturnType<typeof createRasterService>;
  readonly host: HTMLElement;
  readonly makeId: ReturnType<typeof createIdGenerator>;
  sheetId: Id | null;
  /** The document the engine was given last when it is not the store's (showPatched). */
  shownDoc: ProjectDoc | null;
  tool: ToolState | null;
  raster: RasterStatus | null;
  cursor: Point | null;
  hasPicture: boolean;
  readonly views: Map<Id, View>;
  readonly calibrations: PendingCalibration[];
  /** What the next request is answered with; 'hold': it waits. */
  nextAnswer: { text: string | null } | 'hold';
  readonly pictureWaiters: (() => void)[];
}

let scene: Scene | null = null;

function need(): Scene {
  if (scene === null) throw new Error('engineTest.init was not called');
  return scene;
}

// ---- what is recorded ------------------------------------------------------------------------

/**
 * How long `idle()` waits before it gives up with a message. Far above anything measured (the
 * largest test drawing is sharp in well under a minute); it is there so that an engine that
 * never comes to rest says what it was doing. Nothing waits this long when things work.
 */
const IDLE_WATCHDOG_MS = 300_000;

const stats = {
  frames: 0,
  tileFrames: 0,
  tileFramesWithoutPicture: 0,
  exact: 0,
  standIn: 0,
  blank: 0,
  framesWithStandIn: 0,
  levels: new Set<number>(),
  geometryDrawn: 0,
  geometryMoved: 0,
  geometryCleared: 0,
  overlayFrames: 0,
  lastGeometry: null as FrameStats['lastGeometry'],
  backing: null as { width: number; height: number } | null,
  rafGapMaxMs: 0,
};
const events = {
  refusals: [] as string[],
  warnings: [] as string[],
  calibrated: [] as string[],
  raster: [] as string[],
  views: 0,
  keysHandled: [] as string[],
  dom: {} as Record<string, number>,
  toolDowns: [] as number[],
  toolMoves: 0,
};

function resetStats(): void {
  stats.frames = 0;
  stats.tileFrames = 0;
  stats.tileFramesWithoutPicture = 0;
  stats.exact = 0;
  stats.standIn = 0;
  stats.blank = 0;
  stats.framesWithStandIn = 0;
  stats.levels.clear();
  stats.geometryDrawn = 0;
  stats.geometryMoved = 0;
  stats.geometryCleared = 0;
  stats.overlayFrames = 0;
  stats.rafGapMaxMs = 0;
}

function onFrame(report: EngineFrameReport): void {
  const s = scene;
  stats.frames++;
  stats.backing = report.backing;
  if (report.tiles?.level !== null && report.tiles !== null) {
    stats.tileFrames++;
    stats.exact += report.tiles.exact;
    stats.standIn += report.tiles.standIn;
    if (report.tiles.standIn > 0) stats.framesWithStandIn++;
    if (report.tiles.level !== null) stats.levels.add(report.tiles.level);
    if (report.tiles.hasPicture) {
      stats.blank += report.tiles.blank;
      if (s !== null && !s.hasPicture) {
        s.hasPicture = true;
        for (const waiter of s.pictureWaiters.splice(0)) waiter();
      }
    } else {
      stats.tileFramesWithoutPicture++;
    }
  }
  if (report.geometry === 'drawn') {
    stats.geometryDrawn++;
    stats.lastGeometry = report.geometryCounts;
  } else if (report.geometry === 'moved') stats.geometryMoved++;
  else if (report.geometry === 'cleared') stats.geometryCleared++;
  if (report.overlay) stats.overlayFrames++;
}

/** The longest gap between two frames of the page: a frame the UI thread missed shows here. */
function watchFrames(): void {
  let last = performance.now();
  const tick = (): void => {
    const now = performance.now();
    if (now - last > stats.rafGapMaxMs) stats.rafGapMaxMs = now - last;
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function twoFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
  });
}

// ---- the tools, as the workspace will make them ------------------------------------------------

/** A tool that also notes what the engine hands it. */
function recorded<T extends ToolState>(tool: T): T {
  const down = tool.onPointerDown?.bind(tool);
  const move = tool.onPointerMove?.bind(tool);
  return {
    ...tool,
    onPointerDown: (e: ToolPointerEvent) => {
      events.toolDowns.push(e.clickCount);
      down?.(e);
    },
    onPointerMove: (e: ToolPointerEvent) => {
      events.toolMoves++;
      move?.(e);
    },
  };
}

function toolHost(s: () => Scene): ToolHost {
  return {
    store: {
      getState: () => s().store.getState(),
      dispatch: (command, opts) => s().store.dispatch(command, opts),
    },
    currentSheetId: () => s().sheetId,
    getView: () => s().engine.getView(),
    invalidateOverlay: () => {
      s().engine.invalidateOverlay();
    },
    makeId: () => s().makeId(),
    refused: (refusal) => {
      events.refusals.push(`${refusal.code}: ${refusal.message}`);
    },
  };
}

/** The stand-in for the Calibrate dialog: the test says what is typed. */
function askDistance(request: CalibrationRequest): Promise<CalibrationAnswer | null> {
  const s = need();
  const entry: PendingCalibration = { request, answer: 'pending', resolve: null };
  s.calibrations.push(entry);
  return new Promise<CalibrationAnswer | null>((resolve) => {
    entry.resolve = resolve;
    const next = s.nextAnswer;
    if (next !== 'hold') answer(entry, next.text);
  });
}

function answer(entry: PendingCalibration, text: string | null): void {
  const resolve = entry.resolve;
  if (resolve === null || entry.answer !== 'pending') return;
  entry.resolve = null;
  if (text === null) {
    entry.answer = 'cancelled';
    resolve(null);
    return;
  }
  const parsed = parseFeetInches(text);
  if (!parsed.ok) {
    // The dialog would not let Set scale be pressed: nothing is answered but Cancel.
    entry.answer = 'unreadable';
    resolve(null);
    return;
  }
  entry.answer = 'set';
  resolve({ distanceFt: parsed.feet, enteredText: text });
}

function makeTool(id: 'calibrate' | 'draw'): ToolState {
  const host = toolHost(need);
  if (id === 'draw') return recorded(createDrawRunTool(host));
  return recorded(
    createCalibrateTool(host, {
      askDistance,
      now: () => new Date().toISOString(),
      calibrated: (sheetId) => {
        events.calibrated.push(sheetId);
      },
    }),
  );
}

// ---- the API -------------------------------------------------------------------------------------

function sheetFacts(doc: ProjectDoc, id: Id): EngineSheetFacts {
  const sheet = doc.sheets[id];
  if (sheet === undefined) throw new Error(`no sheet ${id}`);
  return { id, name: sheet.name, widthPx: sheet.raster.widthPx, heightPx: sheet.raster.heightPx, pxPerInch: sheet.raster.pxPerInch };
}

function showSheet(s: Scene, sheetId: Id | null, doc: ProjectDoc, view: View | undefined): void {
  s.sheetId = sheetId;
  s.shownDoc = doc === s.store.getState() ? null : doc;
  s.raster = null;
  s.hasPicture = false;
  s.engine.setSheet(sheetId === null ? null : { project: s.project, projectId: s.options.projectId, doc, sheetId, ...(view !== undefined ? { view } : {}) });
}

const api: EngineTestApi = {
  init: (options) => {
    const hostFn = window.__canvasHost;
    if (hostFn === undefined) throw new Error('the test process has not installed its host function');
    const host = document.getElementById('host');
    if (host === null) throw new Error('the page has no host element');
    if (scene !== null) throw new Error('engineTest.init was called twice: load the page again instead');
    // Before the engine is made: where the host sits (engine.css).
    if (new URLSearchParams(window.location.search).get('layout') === 'fractional') document.body.classList.add('fractional');
    const makeId = createIdGenerator();
    const store = createDocStore(newProjectDoc({ name: 'Canvas tests' }, makeId, new Date().toISOString()));
    const service = createRasterService(makeTestPlatform(new TestStore(), { sourceMode: 'url', host: hostFn }));
    const engine = createEngine(host, {
      raster: service,
      styles: constantStyles,
      hooks: {
        frame: onFrame,
        warning: (code, detail) => {
          events.warnings.push(`${code}: ${detail}`);
        },
        ...(options.blankColor !== undefined ? { blankColor: options.blankColor } : {}),
      },
    });
    const s: Scene = {
      options,
      project: options.handle as ProjectHandle,
      store,
      engine,
      service,
      host,
      makeId,
      sheetId: null,
      shownDoc: null,
      tool: null,
      raster: null,
      cursor: null,
      hasPicture: false,
      views: new Map(),
      calibrations: [],
      nextAnswer: 'hold',
      pictureWaiters: [],
    };
    scene = s;
    // Every new version of the document goes to the engine (section 9.14).
    store.subscribe(() => {
      if (s.shownDoc === null) engine.setDocument(store.getState());
    });
    engine.on('view', (view) => {
      events.views++;
      if (s.sheetId !== null) s.views.set(s.sheetId, view);
    });
    engine.on('cursor', (sheet) => {
      s.cursor = sheet;
    });
    engine.on('raster', (status) => {
      s.raster = status;
      events.raster.push(status.kind);
    });
    // The one keyboard handler of the window (section 10, "Where keys act"): the active tool gets the key.
    window.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || document.querySelector('dialog[open]') !== null) return;
      // Space is the engine's own (pan while held); it listens to no keydown itself.
      if (s.engine.keyDown(e)) return;
      if (s.tool?.onKeyDown?.(e) === true) {
        events.keysHandled.push(e.key);
        e.preventDefault();
      }
    });
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel'] as const) {
      host.addEventListener(type, (e) => {
        const key = `${type}:${String(e.button)}${e.defaultPrevented ? ':prevented' : ''}`;
        events.dom[key] = (events.dom[key] ?? 0) + 1;
      });
    }
    watchFrames();
    return Promise.resolve();
  },

  importFixtures: async (names) => {
    const s = need();
    const picked: PickedFile[] = names.map((name) => ({ token: name, name, byteLength: 0 }));
    const sheets: EngineSheetFacts[] = [];
    const results = await s.service.importFiles(
      s.project,
      picked,
      s.makeId,
      () => undefined,
      (result) => {
        if (result.outcome !== 'imported') return;
        // One importSheets command per file, as the caller of importFiles must (8.14).
        s.store.dispatch(importSheets(result.command));
        for (const added of result.command.sheets) sheets.push(sheetFacts(s.store.getState(), added.id));
      },
    );
    const report: EngineImportReport = { outcomes: results.map((r) => ({ name: r.originalName, outcome: r.outcome, message: r.outcome === 'imported' ? null : r.message })), sheets };
    return report;
  },

  show: (sheetId, options) => {
    const s = need();
    showSheet(s, sheetId, s.store.getState(), sheetId !== null && options?.restore === true ? s.views.get(sheetId) : undefined);
    return Promise.resolve();
  },

  showPatched: (sheetId, patch) => {
    const s = need();
    const doc = s.store.getState();
    const sheet = doc.sheets[sheetId];
    if (sheet === undefined) throw new Error(`no sheet ${sheetId}`);
    const patched: ProjectDoc = {
      ...doc,
      sheets: { ...doc.sheets, [sheetId]: { ...sheet, raster: { ...sheet.raster, widthPx: patch.widthPx ?? sheet.raster.widthPx, heightPx: patch.heightPx ?? sheet.raster.heightPx } } },
    };
    // Straight over the sheet that is showing: the engine itself must see that the record is another one.
    showSheet(s, sheetId, patched, undefined);
    return Promise.resolve();
  },

  idle: async () => {
    const s = need();
    // An engine that never comes to rest fails here with what it was doing, not as a test that timed out with nothing to read.
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise<never>((_resolve, reject) => {
      watchdog = setTimeout(() => {
        reject(
          new Error(
            `the engine did not come to rest within ${String(IDLE_WATCHDOG_MS / 1000)} s: raster ${s.raster?.kind ?? 'none'}, view ${JSON.stringify(s.engine.getView())}, frames ${JSON.stringify(stats)}`,
          ),
        );
      }, IDLE_WATCHDOG_MS);
    });
    try {
      await Promise.race([s.engine.idle(), stuck]);
    } finally {
      clearTimeout(watchdog);
    }
    await twoFrames();
  },

  firstPicture: () => {
    const s = need();
    if (s.hasPicture) return Promise.resolve();
    return new Promise<void>((resolve) => {
      s.pictureWaiters.push(resolve);
    });
  },

  frames2: twoFrames,

  facts: () => {
    const s = need();
    const rect = s.host.getBoundingClientRect();
    const geometry = s.host.querySelector<HTMLCanvasElement>('canvas[data-layer="geometry"]');
    const facts: EngineFacts = {
      devicePixelRatio: window.devicePixelRatio,
      host: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      backing: stats.backing,
      view: s.engine.getView(),
      sheetId: s.sheetId,
      raster: s.raster,
      hidden: s.engine.takeoffHiddenReason(),
      tool: s.tool === null ? null : { id: s.tool.id, state: s.tool.state(), hint: s.tool.hint() },
      cursorStyle: s.host.style.cursor,
      cursor: s.cursor,
      page: { scrollX: window.scrollX + document.documentElement.scrollLeft, scrollY: window.scrollY + document.documentElement.scrollTop + document.body.scrollTop, visualViewportScale: window.visualViewport?.scale ?? -1 },
      geometryTransform: geometry?.style.transform ?? '(no geometry canvas)',
    };
    return Promise.resolve(facts);
  },

  setView: (view) => {
    need().engine.setView(view);
    return Promise.resolve();
  },
  fit: () => {
    need().engine.fit();
    return Promise.resolve();
  },
  zoomBy: (factor, at) => {
    need().engine.zoomBy(factor, at);
    return Promise.resolve();
  },

  rotate: (quarterTurns) => {
    const s = need();
    if (s.sheetId === null) throw new Error('no sheet is shown');
    s.store.dispatch(rotateSheet(s.sheetId, quarterTurns));
    return Promise.resolve();
  },

  tool: (id) => {
    const s = need();
    const tool: ToolState | null = id === null ? null : makeTool(id);
    s.tool = tool;
    s.engine.setTool(tool);
    return Promise.resolve();
  },

  calibrationAnswer: (given) => {
    const s = need();
    const waiting = s.calibrations.find((c) => c.answer === 'pending');
    if (given !== 'hold' && waiting !== undefined) answer(waiting, given.text);
    else s.nextAnswer = given;
    return Promise.resolve();
  },

  calibrationRequests: () =>
    Promise.resolve(
      need().calibrations.map((c) => ({
        sheetId: c.request.sheetId,
        a: c.request.a,
        b: c.request.b,
        aZoom: c.request.aZoom,
        bZoom: c.request.bZoom,
        aScreen: c.request.aScreen,
        bScreen: c.request.bScreen,
        aborted: c.request.signal.aborted,
        answer: c.answer,
      })),
    ),

  calibration: () => {
    const s = need();
    return Promise.resolve(s.sheetId === null ? null : (s.store.getState().sheets[s.sheetId]?.calibration ?? null));
  },

  runs: () => {
    const s = need();
    const doc = s.store.getState();
    const out: RunFacts[] = [];
    for (const id of doc.runOrder) {
      const run = doc.runs[id];
      if (run?.sheetId !== s.sheetId) continue;
      // The read-only value of the test hook (docs/PLAN.md 1b): the core's own unrounded lengths.
      out.push({ id, number: run.number, vertices: run.vertices.map((v) => ({ x: v.x, y: v.y })), segmentFt: segmentLengthsFt(doc, id) });
    }
    return Promise.resolve(out);
  },

  undo: () => Promise.resolve(need().store.undo()),
  redo: () => Promise.resolve(need().store.redo()),

  frameStats: (reset) => {
    const out: FrameStats = {
      frames: stats.frames,
      tileFrames: stats.tileFrames,
      tileFramesWithoutPicture: stats.tileFramesWithoutPicture,
      exact: stats.exact,
      standIn: stats.standIn,
      blank: stats.blank,
      framesWithStandIn: stats.framesWithStandIn,
      levels: [...stats.levels].sort((a, b) => a - b),
      geometryDrawn: stats.geometryDrawn,
      geometryMoved: stats.geometryMoved,
      geometryCleared: stats.geometryCleared,
      overlayFrames: stats.overlayFrames,
      lastGeometry: stats.lastGeometry,
      rafGapMaxMs: Math.round(stats.rafGapMaxMs * 10) / 10,
    };
    if (reset === true) resetStats();
    return Promise.resolve(out);
  },

  events: (reset) => {
    const out: EngineEvents = {
      refusals: events.refusals.slice(),
      warnings: events.warnings.slice(),
      calibrated: events.calibrated.slice(),
      raster: events.raster.slice(),
      views: events.views,
      keysHandled: events.keysHandled.slice(),
      dom: { ...events.dom },
      toolDowns: events.toolDowns.slice(),
      toolMoves: events.toolMoves,
    };
    if (reset === true) {
      events.refusals.length = 0;
      events.calibrated.length = 0;
      events.raster.length = 0;
      events.views = 0;
      events.keysHandled.length = 0;
      events.dom = {};
      events.toolDowns.length = 0;
      events.toolMoves = 0;
    }
    return Promise.resolve(out);
  },

  hide: (reason) => {
    need().engine.setTakeoffHidden(reason);
    return Promise.resolve();
  },

  hitTest: (screen, tolerancePx) =>
    Promise.resolve(
      need()
        .engine.hitTest(screen, { tolerancePx })
        .map((h) => ({ runId: h.runId, distancePx: h.distancePx, t: h.t })),
    ),

};

window.engineTest = api;
