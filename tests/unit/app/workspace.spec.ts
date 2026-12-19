import { describe, expect, it } from 'vitest';
import { createOpenProject } from '../../../src/app/project';
import type { OpenProject } from '../../../src/app/project';
import { STAND_IN_RASTER } from '../../../src/app/standInImporter';
import { DRAW_NEEDS_SCALE, MEASURE_NO_SCALE, SCALE_SET_NOTICE, TOOL_HINTS, createWorkspaceSession, neighbourSheet, resolveCurrentSheet } from '../../../src/app/workspace';
import type { CanvasPort, NoticeOptions, WorkspaceSession } from '../../../src/app/workspace';
import { createDocStore, createRun, importSheets, newProjectDoc, parseProjectFile, serializeProjectFile, setCalibration, sheetTotalFt, updateProjectInfo } from '../../../src/core/index';
import type { Id, ProjectDoc, ProjectFile, ProjectFileView } from '../../../src/core/index';
import { createBrowserPlatform } from '../../../src/platform/browser';
import type { BrowserStore } from '../../../src/platform/browser';
import type { Platform, ProjectHandle } from '../../../src/platform/types';

/**
 * The workspace session (src/app/workspace.ts): the current sheet, the active tool, and
 * the sheet rules of docs/ARCHITECTURE.md section 6, "Keeping the session in step", that
 * the bare slice has (steps 1 and 5 and the load fallback of step 4). Driven through the
 * in-memory backend, with a stand-in for the canvas that writes down what it is told.
 */
const WHEN = '2026-12-18T10:00:00.000Z';
const SOURCE_A = 'SourceAAAAAA';
const SOURCE_B = 'SourceBBBBBB';
const S1 = 'Sheet0000001';
const S2 = 'Sheet0000002';
const S3 = 'Sheet0000003';
const S4 = 'Sheet0000004';
const SHA = 'a'.repeat(64);

function sourceOf(id: Id, pageCount: number): { id: Id; kind: 'pdf'; file: string; originalName: string; byteLength: number; sha256: string; pageCount: number; importedAt: string } {
  return { id, kind: 'pdf', file: `${id}.pdf`, originalName: `${id}.pdf`, byteLength: 1000, sha256: SHA, pageCount, importedAt: WHEN };
}

/** One file of three pages: S1, S2, S3. */
const importA = () =>
  importSheets({
    sources: [sourceOf(SOURCE_A, 3)],
    sheets: [S1, S2, S3].map((id, pageIndex) => ({ id, name: `M-10${String(pageIndex + 1)}`, source: { sourceId: SOURCE_A, pageIndex }, raster: STAND_IN_RASTER })),
  });
/** A second file of one page: S4. */
const importB = () => importSheets({ sources: [sourceOf(SOURCE_B, 1)], sheets: [{ id: S4, name: 'P-201', source: { sourceId: SOURCE_B, pageIndex: 0 }, raster: STAND_IN_RASTER }] });

const calibration = (distanceFt: number) => ({ a: { x: 1000, y: 1000 }, b: { x: 1400, y: 1000 }, aZoom: 1, bZoom: 1, distanceFt, enteredText: String(distanceFt), calibratedAt: WHEN });

interface Rig {
  workspace: WorkspaceSession;
  project: OpenProject;
  platform: Platform;
  store: BrowserStore;
  handle: ProjectHandle;
  /** What the stand-in for the canvas was told, in order. */
  told: string[];
  /** Keys the stand-in's "tool" says it used. */
  handled: Set<string>;
  port: CanvasPort;
  notices: { id: number; text: string; options: NoticeOptions | undefined }[];
  dismissed: number[];
  errors: string[];
  lines: string[];
  urls: { made: string[]; revoked: string[] };
  pending: Promise<unknown>[];
  doc(): ProjectDoc;
}

/** Opens a project whose file is made by `prepare` (commands on a new document) with the given saved view. */
async function open(prepare: (doc: ProjectDoc) => ProjectDoc = (d) => d, view: ProjectFileView = { currentSheetId: null, sheets: {} }, attach = true): Promise<Rig> {
  const lines: string[] = [];
  const browser = createBrowserPlatform({ appVersion: '0.1.0', logSink: (level, message) => void lines.push(`${level} ${message}`) });
  const { platform, store } = browser;
  const handle = await platform.library.create({ name: 'Workspace', jobNumber: '' });
  const loaded = await platform.project.load(handle);
  if (!loaded.ok) throw new Error('the new project did not load');
  const file: ProjectFile = { ...loaded.file, doc: prepare(loaded.file.doc), view };
  // Through the file format, so that the document is exactly what a reopened project holds.
  const reread = parseProjectFile(serializeProjectFile(file));
  if (!reread.ok) throw new Error(`the prepared file is not valid: ${reread.message}`);

  const project = createOpenProject({ platform, handle, file: reread.file, now: () => new Date(WHEN), debounceMs: 1, maxWaitMs: 5 });
  const told: string[] = [];
  const handled = new Set<string>();
  const notices: Rig['notices'] = [];
  const dismissed: number[] = [];
  const errors: string[] = [];
  const urls = { made: [] as string[], revoked: [] as string[] };
  const pending: Promise<unknown>[] = [];
  const port: CanvasPort = {
    hostChanged: (host) => void told.push(host !== null ? 'host:on' : 'host:off'),
    sheetChanged: ({ sheetId, view: v, doc }) => {
      // The document a sheet arrives with always holds that sheet.
      if (sheetId !== null && !Object.hasOwn(doc.sheets, sheetId)) throw new Error('sheetChanged named a sheet its document lacks');
      told.push(`sheet:${sheetId ?? 'none'}:${v !== null ? `${String(v.zoom)}@${String(v.cx)},${String(v.cy)}` : 'fit'}`);
    },
    documentChanged: () => void told.push('document'),
    toolChanged: (tool) => void told.push(`tool:${tool}`),
    cancelTool: () => void told.push('cancel'),
    toolKeyDown(event) {
      told.push(`key:${event.key}`);
      return handled.has(event.key);
    },
  };
  let nextNotice = 1;
  const workspace = createWorkspaceSession({
    project,
    platform,
    notify(text, options) {
      const id = nextNotice++;
      notices.push({ id, text, options });
      return id;
    },
    dismissNotice: (id) => void dismissed.push(id),
    reportError: (error, where) => void errors.push(`${where}: ${error instanceof Error ? error.message : String(error)}`),
    track(action) {
      const running = action();
      pending.push(running.catch(() => undefined));
      return running;
    },
    now: () => new Date(WHEN),
    makeObjectUrl() {
      const url = `blob:test/${String(urls.made.length + 1)}`;
      urls.made.push(url);
      return url;
    },
    revokeObjectUrl: (url) => void urls.revoked.push(url),
  });
  if (attach) workspace.attachCanvas(port);
  return { workspace, project, platform, store, handle, told, handled, port, notices, dismissed, errors, lines, urls, pending, doc: () => project.store.getState() };
}

/** A new document with the given commands applied, by a store of its own. */
function withCommands(...commands: ReturnType<typeof importA>[]): (doc: ProjectDoc) => ProjectDoc {
  return (doc) => {
    const store = createDocStore(structuredClone<ProjectDoc>(doc));
    for (const command of commands) store.dispatch(command);
    return store.getState();
  };
}

const host = {} as HTMLElement;
const key = (k: string): KeyboardEvent => ({ key: k, ctrlKey: false, shiftKey: false }) as KeyboardEvent;

describe('which sheet is current', () => {
  it('step 1: the sheet now at the old position, else the one before it, else none', () => {
    expect(neighbourSheet(['a', 'b', 'c'], ['a', 'c'], 'b')).toBe('c');
    expect(neighbourSheet(['a', 'b', 'c'], ['a', 'b'], 'c')).toBe('b');
    expect(neighbourSheet(['a', 'b', 'c'], ['b', 'c'], 'a')).toBe('b');
    expect(neighbourSheet(['a'], [], 'a')).toBeNull();
    // Several sheets went at once (the undo of a file of several pages).
    expect(neighbourSheet(['a', 'b', 'c', 'd'], ['a'], 'd')).toBe('a');
    expect(neighbourSheet(['a', 'b', 'c', 'd'], ['a', 'd'], 'b')).toBe('d');
    expect(neighbourSheet(['a', 'b', 'c', 'd'], ['d'], 'b')).toBe('d');
  });

  it('step 4, on load: a saved current sheet that does not resolve falls back to the first sheet', async () => {
    const doc = withCommands(importA())(newProjectDoc({ name: 'x' }, () => 'DocId0000001', WHEN));
    expect(resolveCurrentSheet(doc, S2)).toBe(S2);
    expect(resolveCurrentSheet(doc, 'Gone00000001')).toBe(S1);
    expect(resolveCurrentSheet(doc, null)).toBe(S1);
    expect(resolveCurrentSheet(newProjectDoc({ name: 'x' }, () => 'DocId0000001', WHEN), S1)).toBeNull();

    const kept = { zoom: 0.5, cx: 4800, cy: 3600 };
    const rig = await open(withCommands(importA()), { currentSheetId: 'Gone00000001', sheets: { [S1]: kept, Gone00000001: { zoom: 2, cx: 1, cy: 1 } } });
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.workspace.getState().zoom).toBe(0.5);
    // The view that will be saved names the sheet that is shown; the views of sheets that are gone are kept (C78).
    expect(rig.project.getView()).toEqual({ currentSheetId: S1, sheets: { [S1]: kept, Gone00000001: { zoom: 2, cx: 1, cy: 1 } } });
  });

  it('opens on the saved sheet, with the tool that sheet can use', async () => {
    const uncalibrated = await open(withCommands(importA()), { currentSheetId: S2, sheets: {} });
    expect(uncalibrated.workspace.getState()).toMatchObject({ currentSheetId: S2, tool: 'calibrate', toolStep: 'first', hint: TOOL_HINTS.calibrate.first, zoom: null, calibrating: null });

    const calibrated = await open(withCommands(importA(), setCalibration(S2, calibration(100))), { currentSheetId: S2, sheets: {} });
    expect(calibrated.workspace.getState()).toMatchObject({ currentSheetId: S2, tool: 'draw', hint: TOOL_HINTS.draw.first });

    const empty = await open();
    expect(empty.workspace.getState()).toMatchObject({ currentSheetId: null, hint: '' });
  });

  it('step 5: a click in the rail cancels the tool, then shows that sheet at its saved view', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: { [S3]: { zoom: 0.25, cx: 100, cy: 200 } } });
    rig.workspace.setCanvasHost(host);
    expect(rig.told).toEqual(['host:on', `sheet:${S1}:fit`, 'tool:calibrate']);
    rig.told.length = 0;

    rig.workspace.viewChanged({ zoom: 2, cx: 10, cy: 20 });
    rig.workspace.selectSheet(S3);
    expect(rig.told).toEqual(['cancel', `sheet:${S3}:0.25@100,200`]);
    expect(rig.workspace.getState()).toMatchObject({ currentSheetId: S3, zoom: 0.25, toolStep: 'first' });
    expect(rig.project.getView()).toEqual({ currentSheetId: S3, sheets: { [S1]: { zoom: 2, cx: 10, cy: 20 }, [S3]: { zoom: 0.25, cx: 100, cy: 200 } } });

    // Back: the first sheet opens where it was left.
    rig.told.length = 0;
    rig.workspace.selectSheet(S1);
    expect(rig.told).toEqual(['cancel', `sheet:${S1}:2@10,20`]);
    // The sheet that is already shown, or one that does not exist: nothing happens.
    rig.told.length = 0;
    rig.workspace.selectSheet(S1);
    rig.workspace.selectSheet('Nowhere00001');
    expect(rig.told).toEqual([]);
    expect(rig.errors).toEqual([]);
  });

  it('step 1: when an undo removes the sheet on screen, a neighbour becomes current through the same path', async () => {
    const rig = await open();
    rig.workspace.setCanvasHost(host);
    rig.told.length = 0;

    // The first drawings arrive: the first of them is shown.
    rig.project.store.dispatch(importA());
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.told).toEqual(['cancel', `sheet:${S1}:fit`, 'document']);

    rig.project.store.dispatch(importB());
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    rig.workspace.selectSheet(S4);
    rig.told.length = 0;

    // Undo of the second file removes S4, the last sheet: the one before it becomes current.
    expect(rig.workspace.undo()).toBe(true);
    expect(rig.workspace.getState().currentSheetId).toBe(S3);
    expect(rig.told).toEqual(['cancel', `sheet:${S3}:fit`, 'document']);

    // Undo of the first file removes every sheet: none is current.
    rig.told.length = 0;
    expect(rig.workspace.undo()).toBe(true);
    expect(rig.workspace.getState()).toMatchObject({ currentSheetId: null, hint: '', zoom: null });
    expect(rig.told).toEqual(['cancel', 'sheet:none:fit', 'document']);
    expect(rig.project.getView().currentSheetId).toBeNull();

    // Redo brings the sheets back, and the first of them is shown again.
    expect(rig.workspace.redo()).toBe(true);
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.workspace.undo()).toBe(true);
    expect(rig.workspace.undo()).toBe(false);
    expect(rig.errors).toEqual([]);
  });

  it('a change that leaves the sheet on screen in place only announces the document', async () => {
    const rig = await open(withCommands(importA(), importB()), { currentSheetId: S2, sheets: {} });
    rig.told.length = 0;
    rig.project.store.dispatch(updateProjectInfo({ jobNumber: '24-117' }));
    expect(rig.told).toEqual(['document']);
    expect(rig.workspace.getState().doc.info.jobNumber).toBe('24-117');
    expect(rig.workspace.getState().currentSheetId).toBe(S2);
  });
});

describe('the tools of the slice', () => {
  it('Draw is refused on a sheet without a scale: the status bar says why and the chip flashes', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.told.length = 0;
    expect(rig.workspace.selectTool('draw')).toBe(false);
    expect(rig.workspace.getState()).toMatchObject({ tool: 'calibrate', hint: DRAW_NEEDS_SCALE, scaleFlash: 1 });
    expect(DRAW_NEEDS_SCALE).toBe('Calibrate this sheet first (C)');
    expect(rig.told).toEqual([]);
    expect(rig.workspace.selectTool('draw')).toBe(false);
    expect(rig.workspace.getState().scaleFlash).toBe(2);

    // Choosing a tool that is available puts its own hint back.
    expect(rig.workspace.selectTool('calibrate')).toBe(true);
    expect(rig.workspace.getState().hint).toBe(TOOL_HINTS.calibrate.first);
    expect(rig.told).toEqual(['cancel']);
  });

  it('the hint follows the tool and its step, in the words of ui-notes', async () => {
    const rig = await open(withCommands(importA(), setCalibration(S1, calibration(100))), { currentSheetId: S1, sheets: {} });
    expect(rig.workspace.getState().hint).toBe('Click to start a run');
    rig.workspace.setToolStep('next');
    expect(rig.workspace.getState().hint).toBe('Click to add a segment · double-click or Enter to finish · Backspace takes back a segment · Esc to stop');
    rig.told.length = 0;
    expect(rig.workspace.selectTool('calibrate')).toBe(true);
    expect(rig.told).toEqual(['cancel', 'tool:calibrate']);
    expect(rig.workspace.getState().hint).toBe('Click one end of a long dimension you can read (one running straight across or straight up and down is best)');
    rig.workspace.setToolStep('next');
    expect(rig.workspace.getState().hint).toBe('Click the other end');
  });

  it('no tool can be chosen while the project has no sheet', async () => {
    const rig = await open();
    expect(rig.workspace.selectTool('calibrate')).toBe(false);
    expect(rig.workspace.selectTool('draw')).toBe(false);
    expect(rig.workspace.getState().scaleFlash).toBe(0);
    expect(rig.told).toEqual([]);
  });

  it('switching to a sheet without a scale takes Draw away; back on a sheet with a scale, the tool the user chose comes back', async () => {
    const rig = await open(withCommands(importA(), setCalibration(S1, calibration(100))), { currentSheetId: S1, sheets: {} });
    expect(rig.workspace.getState().tool).toBe('draw');
    rig.told.length = 0;
    rig.workspace.selectSheet(S2);
    expect(rig.workspace.getState().tool).toBe('calibrate');
    expect(rig.told).toEqual(['cancel', `sheet:${S2}:fit`, 'tool:calibrate']);
    rig.told.length = 0;
    rig.workspace.selectSheet(S1);
    expect(rig.workspace.getState().tool).toBe('draw');
    expect(rig.told).toEqual(['cancel', `sheet:${S1}:fit`, 'tool:draw']);

    // A tool chosen by the user on the sheet without a scale is the chosen one from then on.
    rig.workspace.selectSheet(S2);
    expect(rig.workspace.selectTool('measure')).toBe(true);
    rig.workspace.selectSheet(S1);
    expect(rig.workspace.getState().tool).toBe('measure');
    expect(rig.workspace.selectTool('select')).toBe(true);
    rig.workspace.selectSheet(S3);
    expect(rig.workspace.getState().tool).toBe('select');
  });

  it('a key that passed the gate is offered to the tool', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.told.length = 0;
    expect(rig.workspace.toolKey(key('Enter'))).toBe(false);
    rig.handled.add('Enter');
    expect(rig.workspace.toolKey(key('Enter'))).toBe(true);
    expect(rig.told).toEqual(['key:Enter', 'key:Enter']);

    // Without a canvas, and without a sheet, no key is the tool's.
    const bare = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} }, false);
    expect(bare.workspace.toolKey(key('Enter'))).toBe(false);
    const empty = await open();
    empty.handled.add('Enter');
    expect(empty.workspace.toolKey(key('Enter'))).toBe(false);
  });
});

describe('calibrating through the session', () => {
  const points = { a: { x: 1000.25, y: 2000.5 }, b: { x: 2875.25, y: 2000.5 }, aZoom: 1.5, bZoom: 2 };

  it('Set scale stores exactly what was clicked and typed, shows the notice and makes Measure the tool', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S2, sheets: {} });
    rig.workspace.setToolStep('next');
    rig.workspace.requestCalibration(points);
    expect(rig.workspace.getState().calibrating).toEqual({ ...points, sheetId: S2 });
    rig.told.length = 0;

    rig.workspace.applyCalibration({ distanceFt: 125.5, enteredText: "125.50'" });
    expect(rig.doc().sheets[S2]?.calibration).toEqual({ ...points, distanceFt: 125.5, enteredText: "125.50'", calibratedAt: WHEN });
    expect(rig.workspace.getState()).toMatchObject({ calibrating: null, tool: 'measure', toolStep: 'first', hint: TOOL_HINTS.measure.first });
    expect(rig.told).toEqual(['document', 'cancel', 'tool:measure']);
    expect(rig.notices).toHaveLength(1);
    expect(rig.notices[0]?.text).toBe('Scale set. Check it: measure another dimension you know that runs the other way from the one you used.');
    expect(rig.notices[0]?.text).toBe(SCALE_SET_NOTICE);
    expect(rig.notices[0]?.options).toMatchObject({ sticky: true, action: { label: 'Undo' } });
    expect(rig.errors).toEqual([]);
  });

  it('the Undo link takes the calibration back; Measure stays and says the sheet has no scale', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S2, sheets: {} });
    rig.workspace.requestCalibration(points);
    rig.workspace.applyCalibration({ distanceFt: 40.5, enteredText: '40-6' });
    rig.told.length = 0;

    rig.notices[0]?.options?.action?.run();
    expect(rig.doc().sheets[S2]?.calibration).toBeNull();
    expect(rig.dismissed).toEqual([1]);
    expect(rig.workspace.getState()).toMatchObject({ tool: 'measure', hint: `${MEASURE_NO_SCALE} · ${TOOL_HINTS.measure.first}` });
    expect(rig.told).toEqual(['document']);
    // The undo was of the sheet on screen: no notice beyond the one that went.
    expect(rig.notices).toHaveLength(1);
    // It is one undo step like any other: redo sets the scale again.
    expect(rig.workspace.redo()).toBe(true);
    expect(rig.doc().sheets[S2]?.calibration?.distanceFt).toBe(40.5);
  });

  it('the notice goes at the next press on the sheet, and with any later change; its link never undoes anything else', async () => {
    const pressed = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    pressed.workspace.requestCalibration(points);
    pressed.workspace.applyCalibration({ distanceFt: 10, enteredText: '10' });
    pressed.workspace.sheetPressed();
    expect(pressed.dismissed).toEqual([1]);
    pressed.workspace.sheetPressed();
    expect(pressed.dismissed).toEqual([1]);

    const changed = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    changed.workspace.requestCalibration(points);
    changed.workspace.applyCalibration({ distanceFt: 10, enteredText: '10' });
    changed.project.store.dispatch(updateProjectInfo({ jobNumber: '7' }));
    expect(changed.dismissed).toEqual([1]);
    // A link that somebody still holds does nothing now: the job number stays, and so does the scale.
    changed.notices[0]?.options?.action?.run();
    expect(changed.doc().info.jobNumber).toBe('7');
    expect(changed.doc().sheets[S1]?.calibration?.distanceFt).toBe(10);
  });

  it('Cancel closes the dialog, cancels the tool and changes nothing', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.workspace.setToolStep('next');
    rig.workspace.requestCalibration(points);
    rig.told.length = 0;
    rig.workspace.cancelCalibration();
    expect(rig.workspace.getState()).toMatchObject({ calibrating: null, tool: 'calibrate', toolStep: 'first' });
    expect(rig.told).toEqual(['cancel']);
    expect(rig.doc().sheets[S1]?.calibration).toBeNull();
    expect(rig.notices).toEqual([]);
  });

  it('a calibration the command refuses is reported and changes nothing', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    // A point far off the sheet (rule V5).
    rig.workspace.requestCalibration({ ...points, b: { x: 50_000, y: 0 } });
    rig.workspace.applyCalibration({ distanceFt: 10, enteredText: '10' });
    expect(rig.doc().sheets[S1]?.calibration).toBeNull();
    expect(rig.workspace.getState()).toMatchObject({ calibrating: null, tool: 'calibrate' });
    expect(rig.errors).toHaveLength(1);
    expect(rig.errors[0]).toMatch(/^setting the scale: /);
    expect(rig.notices).toEqual([]);
  });

  it('recalibrating changes every length on the sheet by the ratio of the scales, and nothing is stored but the calibration', async () => {
    const rig = await open(withCommands(importA(), setCalibration(S1, calibration(100))), { currentSheetId: S1, sheets: {} });
    // 0.25 ft per pixel; a run of 300-400-500 and 600 px: 1100 px, 275 ft.
    rig.project.store.dispatch(
      createRun({ id: 'Run000000001', sheetId: S1, vertices: [{ id: 'Vtx000000001', x: 0, y: 0 }, { id: 'Vtx000000002', x: 300, y: 400 }, { id: 'Vtx000000003', x: 300, y: 1000 }] }),
    );
    expect(sheetTotalFt(rig.doc(), S1).totalFt).toBe(275);
    const runBefore = rig.doc().runs.Run000000001;

    rig.workspace.selectTool('calibrate');
    rig.workspace.requestCalibration({ a: { x: 1000, y: 1000 }, b: { x: 1400, y: 1000 }, aZoom: 1, bZoom: 1 });
    rig.workspace.applyCalibration({ distanceFt: 125, enteredText: '125' });
    expect(sheetTotalFt(rig.doc(), S1).totalFt).toBe(343.75);
    // The run itself is the same object: geometry is the truth, the length is derived.
    expect(rig.doc().runs.Run000000001).toBe(runBefore);
  });
});

describe('what the canvas is told, and what it tells', () => {
  it('a canvas that is attached after the host is there gets the host, the sheet and the tool', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S2, sheets: { [S2]: { zoom: 1, cx: 5, cy: 6 } } }, false);
    rig.workspace.setCanvasHost(host);
    expect(rig.told).toEqual([]);
    const detach = rig.workspace.attachCanvas(rig.port);
    expect(rig.told).toEqual(['host:on', `sheet:${S2}:1@5,6`, 'tool:calibrate']);

    rig.told.length = 0;
    rig.workspace.setCanvasHost(host);
    expect(rig.told).toEqual([]);
    rig.workspace.setCanvasHost(null);
    expect(rig.told).toEqual(['host:off']);

    detach();
    rig.workspace.setCanvasHost(host);
    expect(rig.told).toEqual(['host:off']);
  });

  it('the view of the current sheet is kept for the save; a view that is not finite numbers is not', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.workspace.viewChanged({ zoom: 0.62, cx: 4800.5, cy: 3600.25 });
    expect(rig.workspace.getState().zoom).toBe(0.62);
    expect(rig.project.getView()).toEqual({ currentSheetId: S1, sheets: { [S1]: { zoom: 0.62, cx: 4800.5, cy: 3600.25 } } });

    for (const bad of [{ zoom: 0, cx: 1, cy: 1 }, { zoom: -1, cx: 1, cy: 1 }, { zoom: Number.NaN, cx: 1, cy: 1 }, { zoom: 1, cx: Number.POSITIVE_INFINITY, cy: 1 }, { zoom: 1, cx: 1, cy: Number.NaN }]) {
      rig.workspace.viewChanged(bad);
    }
    expect(rig.workspace.getState().zoom).toBe(0.62);
    expect(rig.project.getView().sheets[S1]).toEqual({ zoom: 0.62, cx: 4800.5, cy: 3600.25 });
    expect(rig.lines.filter((line) => line.includes('not finite numbers'))).toHaveLength(1);

    // The view is written with the project, and the project file still reads back.
    const flushed = await rig.project.saver.flush(2000);
    expect(flushed.saved).toBe(true);
    const folder = rig.store.folderNames()[0] ?? '';
    const saved = parseProjectFile(rig.store.readText(folder) ?? '');
    expect(saved.ok && saved.file.view).toEqual({ currentSheetId: S1, sheets: { [S1]: { zoom: 0.62, cx: 4800.5, cy: 3600.25 } } });
  });

  it('a failure of the canvas is reported and does not stop the screens', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} }, false);
    rig.workspace.attachCanvas({
      ...rig.port,
      cancelTool() {
        throw new Error('the tool fell over');
      },
      toolKeyDown() {
        throw new Error('the key fell over');
      },
    });
    rig.workspace.selectSheet(S2);
    expect(rig.workspace.getState().currentSheetId).toBe(S2);
    expect(rig.workspace.toolKey(key('Escape'))).toBe(false);
    expect(rig.errors).toEqual(['telling the canvas: cancel the tool: the tool fell over', 'a key in the active tool: the key fell over']);
  });
});

describe('thumbnails, the save state and the import state', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it('a sheet with a stored thumbnail gets an object URL; the others keep the placeholder', async () => {
    const rig = await open();
    await rig.platform.thumbs.write(rig.handle, S2, png.buffer.slice(0));
    rig.project.store.dispatch(importA());
    await Promise.all(rig.pending);
    expect(rig.workspace.getState().thumbnails).toEqual({ [S2]: 'blob:test/1' });

    // A thumbnail that was written late is read on request.
    await rig.platform.thumbs.write(rig.handle, S3, png.buffer.slice(0));
    rig.workspace.refreshThumbnail(S3);
    await Promise.all(rig.pending);
    expect(rig.workspace.getState().thumbnails).toEqual({ [S2]: 'blob:test/1', [S3]: 'blob:test/2' });

    rig.workspace.dispose();
    expect(rig.urls.revoked.sort()).toEqual(['blob:test/1', 'blob:test/2']);
  });

  it('the save state and the import state are part of the same state', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    expect(rig.workspace.getState().save).toEqual({ kind: 'saved' });
    rig.store.failSaves('disk full');
    rig.project.store.dispatch(updateProjectInfo({ jobNumber: '1' }));
    await rig.project.saver.flush(2000);
    expect(rig.workspace.getState().save).toEqual({ kind: 'not-saved', cause: 'disk full' });
    rig.store.failSaves(null);
    rig.project.store.dispatch(updateProjectInfo({ jobNumber: '2' }));
    await rig.project.saver.flush(2000);
    expect(rig.workspace.getState().save).toEqual({ kind: 'saved' });

    const progress = { fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 2, pageCount: 3 };
    rig.workspace.setImporting(progress);
    expect(rig.workspace.getState().importing).toBe(progress);
    rig.workspace.setImporting(null);
    expect(rig.workspace.getState().importing).toBeNull();
  });

  it('after the project is left, nothing more happens', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.workspace.setCanvasHost(host);
    rig.workspace.requestCalibration({ a: { x: 0, y: 0 }, b: { x: 400, y: 0 }, aZoom: 1, bZoom: 1 });
    rig.workspace.applyCalibration({ distanceFt: 10, enteredText: '10' });
    rig.told.length = 0;
    let calls = 0;
    rig.workspace.subscribe(() => (calls += 1));

    rig.workspace.dispose();
    // The notice with its Undo link goes with the project, and the canvas is told its host went.
    expect(rig.dismissed).toEqual([1]);
    expect(rig.told).toEqual(['host:off']);
    rig.told.length = 0;

    rig.project.store.dispatch(updateProjectInfo({ jobNumber: '9' }));
    rig.workspace.selectSheet(S2);
    rig.workspace.selectTool('calibrate');
    rig.workspace.viewChanged({ zoom: 3, cx: 1, cy: 1 });
    rig.workspace.setCanvasHost(null);
    rig.notices[0]?.options?.action?.run();
    expect(rig.workspace.undo()).toBe(false);
    expect(rig.told).toEqual([]);
    expect(calls).toBe(0);
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.doc().sheets[S1]?.calibration?.distanceFt).toBe(10);
  });
});

describe('undo and redo follow their sheet (ARCHITECTURE.md section 6, steps 2 and 3)', () => {
  const run = (id: string, sheetId: Id) =>
    createRun({
      id,
      sheetId,
      vertices: [
        { id: `${id.slice(0, 9)}V01`, x: 0, y: 0 },
        { id: `${id.slice(0, 9)}V02`, x: 400, y: 0 },
      ],
    });

  it('(a) a run drawn on one sheet, Ctrl+Z on another: that sheet comes on screen, the run goes, the notice names the sheet', async () => {
    const rig = await open(withCommands(importA(), setCalibration(S1, calibration(100))), { currentSheetId: S1, sheets: {} });
    rig.project.store.dispatch(run('RunAAAAAA001', S1));
    rig.workspace.selectSheet(S3);
    expect(rig.workspace.getState().undo).toEqual({ label: 'Draw run', otherSheetName: 'M-101' });
    rig.told.length = 0;
    expect(rig.workspace.undo()).toBe(true);
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.doc().runs.RunAAAAAA001).toBeUndefined();
    expect(rig.notices.map((n) => n.text)).toEqual(['Undid Draw run on M-101']);
    // The switch went the one way (cancel, the sheet) and came after the document changed.
    expect(rig.told).toEqual(['document', 'cancel', `sheet:${S1}:fit`, 'tool:draw']);
    // Redo on the same sheet: no notice.
    expect(rig.workspace.getState().redo).toEqual({ label: 'Draw run', otherSheetName: null });
    expect(rig.workspace.redo()).toBe(true);
    expect(rig.notices).toHaveLength(1);
    // From another sheet, the redo comes back with its own notice.
    rig.workspace.undo();
    rig.workspace.selectSheet(S2);
    rig.workspace.redo();
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.notices.at(-1)?.text).toBe('Redid Draw run on M-101');
    expect(rig.errors).toEqual([]);
  });

  it('an undo on the sheet on screen gives no notice, and changes no sheet', async () => {
    const rig = await open(withCommands(importA(), setCalibration(S1, calibration(100))), { currentSheetId: S1, sheets: {} });
    rig.project.store.dispatch(run('RunAAAAAA001', S1));
    expect(rig.workspace.getState().undo).toEqual({ label: 'Draw run', otherSheetName: null });
    rig.workspace.undo();
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
    expect(rig.notices).toEqual([]);
  });

  it('(c) the undo of an import while another sheet is open: the sheets go, the current one stays, "Undid Add sheets"', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S2, sheets: {} });
    rig.project.store.dispatch(importB());
    expect(rig.workspace.getState().undo).toEqual({ label: 'Add sheets', otherSheetName: 'P-201' });
    rig.workspace.undo();
    expect(rig.doc().sheets[S4]).toBeUndefined();
    expect(rig.workspace.getState().currentSheetId).toBe(S2);
    expect(rig.notices.map((n) => n.text)).toEqual(['Undid Add sheets']);
    // Redo brings the sheet back and shows it.
    rig.workspace.redo();
    expect(rig.workspace.getState().currentSheetId).toBe(S4);
    expect(rig.notices.at(-1)?.text).toBe('Redid Add sheets on P-201');
  });

  it('(b) a deleted current sheet comes back on screen with Ctrl+Z; Ctrl+Y shows its neighbour', async () => {
    const { deleteSheets } = await import('../../../src/core/index');
    const rig = await open(withCommands(importA()), { currentSheetId: S2, sheets: {} });
    rig.project.store.dispatch(deleteSheets([S2]));
    expect(rig.workspace.getState().currentSheetId).toBe(S3);
    rig.workspace.undo();
    expect(rig.workspace.getState().currentSheetId).toBe(S2);
    expect(rig.notices.at(-1)?.text).toBe('Undid Delete sheets on M-102');
    rig.workspace.redo();
    expect(rig.workspace.getState().currentSheetId).toBe(S3);
    expect(rig.notices.at(-1)?.text).toBe('Redid Delete sheets');
    expect(rig.errors).toEqual([]);
  });

  it('a change that is on no sheet says so when undone', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.project.store.dispatch(updateProjectInfo({ jobNumber: '7' }));
    rig.workspace.undo();
    expect(rig.notices.map((n) => n.text)).toEqual(['Undid Edit project info']);
    expect(rig.workspace.getState().currentSheetId).toBe(S1);
  });
});

describe('selection, highlight and measurement', () => {
  const twoRuns = () =>
    withCommands(
      importA(),
      setCalibration(S1, calibration(100)),
      setCalibration(S2, calibration(100)),
      createRun({ id: 'RunAAAAAA001', sheetId: S1, vertices: [{ id: 'VtxAAAAAA001', x: 0, y: 0 }, { id: 'VtxAAAAAA002', x: 400, y: 0 }] }),
      createRun({ id: 'RunBBBBBB001', sheetId: S2, vertices: [{ id: 'VtxBBBBBB001', x: 0, y: 0 }, { id: 'VtxBBBBBB002', x: 0, y: 400 }] }),
    );

  it('Delete removes the selected run: undoable, with a notice; the selection goes to the canvas and is dropped with the run', async () => {
    const rig = await open(twoRuns(), { currentSheetId: S1, sheets: {} });
    const seen: string[][] = [];
    rig.port.selectionChanged = (ids) => void seen.push([...ids]);
    rig.workspace.selectTool('select');
    expect(rig.workspace.deleteSelection()).toBe(false);
    // A run on another sheet cannot be selected here.
    rig.workspace.selectRuns(['RunBBBBBB001']);
    expect(rig.workspace.getState().selection).toEqual([]);
    rig.workspace.selectRuns(['RunAAAAAA001']);
    expect(rig.workspace.getState()).toMatchObject({ selection: ['RunAAAAAA001'], hint: TOOL_HINTS.select.next });
    expect(rig.workspace.deleteSelection()).toBe(true);
    expect(rig.doc().runs.RunAAAAAA001).toBeUndefined();
    expect(rig.workspace.getState().selection).toEqual([]);
    expect(rig.notices.map((n) => n.text)).toEqual(['Deleted Run 1. Ctrl+Z brings it back.']);
    expect(seen).toEqual([['RunAAAAAA001'], []]);
    rig.workspace.undo();
    expect(rig.doc().runs.RunAAAAAA001).toBeDefined();
    expect(rig.project.store.redoLabel).toBe('Delete runs');
  });

  it('Esc clears the selection; another tool or another sheet drops it', async () => {
    const rig = await open(twoRuns(), { currentSheetId: S1, sheets: {} });
    rig.workspace.selectTool('select');
    rig.workspace.selectRuns(['RunAAAAAA001']);
    expect(rig.workspace.clearSelection()).toBe(true);
    expect(rig.workspace.clearSelection()).toBe(false);
    rig.workspace.selectRuns(['RunAAAAAA001']);
    rig.workspace.selectTool('measure');
    expect(rig.workspace.getState().selection).toEqual([]);
    rig.workspace.selectTool('select');
    rig.workspace.selectRuns(['RunAAAAAA001']);
    rig.workspace.selectSheet(S2);
    expect(rig.workspace.getState().selection).toEqual([]);
  });

  it('a Lengths row highlights its run and brings its sheet on screen; again: the highlight goes; hover is separate', async () => {
    const rig = await open(twoRuns(), { currentSheetId: S1, sheets: {} });
    const lit: string[][] = [];
    rig.port.highlightChanged = (ids) => void lit.push([...ids].sort());
    rig.workspace.highlightRun('RunBBBBBB001');
    expect(rig.workspace.getState()).toMatchObject({ currentSheetId: S2, highlight: 'RunBBBBBB001', tool: 'draw' });
    rig.workspace.hoverRun('RunAAAAAA001');
    expect(lit.at(-1)).toEqual(['RunAAAAAA001', 'RunBBBBBB001']);
    rig.workspace.hoverRun(null);
    rig.workspace.highlightRun('RunBBBBBB001');
    expect(rig.workspace.getState().highlight).toBeNull();
    expect(lit.at(-1)).toEqual([]);
    rig.workspace.highlightRun('RunBBBBBB001');
    rig.workspace.selectSheet(S1);
    expect(rig.workspace.getState().highlight).toBeNull();
  });

  it('a measurement is shown until it is cleared, a tool is chosen or the sheet changes', async () => {
    const rig = await open(twoRuns(), { currentSheetId: S1, sheets: {} });
    rig.workspace.selectTool('measure');
    rig.workspace.measured({ kind: 'length', feet: 28 });
    expect(rig.workspace.getState().measurement).toEqual({ kind: 'length', feet: 28 });
    rig.workspace.selectSheet(S2);
    expect(rig.workspace.getState().measurement).toBeNull();
    expect(rig.workspace.getState().tool).toBe('measure');
    rig.workspace.measured({ kind: 'no-scale' });
    rig.workspace.selectTool('draw');
    expect(rig.workspace.getState().measurement).toBeNull();
  });

  it('a calibration asked for on a sheet that is not on screen is refused', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.workspace.requestCalibration({ a: { x: 1000, y: 1000 }, b: { x: 2000, y: 1000 }, aZoom: 1, bZoom: 1, sheetId: S2 });
    expect(rig.workspace.getState().calibrating).toBeNull();
    expect(rig.notices.map((n) => n.options?.kind)).toEqual(['error']);
    rig.workspace.requestCalibration({ a: { x: 1000, y: 1000 }, b: { x: 2000, y: 1000 }, aZoom: 1, bZoom: 1, sheetId: S1 });
    expect(rig.workspace.getState().calibrating?.sheetId).toBe(S1);
    // The sheet changes while the dialog is open: Set scale sets nothing.
    const pending = rig.workspace.getState().calibrating;
    rig.workspace.selectSheet(S2);
    expect(rig.workspace.getState().calibrating).toBeNull();
    expect(pending).not.toBeNull();
    expect(rig.doc().sheets[S1]?.calibration).toBeNull();
  });

  it('Ctrl+S saves now', async () => {
    const rig = await open(withCommands(importA()), { currentSheetId: S1, sheets: {} });
    rig.project.store.dispatch(updateProjectInfo({ jobNumber: '9' }));
    rig.workspace.saveNow();
    await Promise.all(rig.pending);
    expect(rig.project.saver.getState().kind).toBe('saved');
    expect(rig.project.store.isDirty).toBe(false);
  });
});
