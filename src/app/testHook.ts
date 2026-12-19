/**
 * Installs the test hook `window.__ptk` (src/shared/testHook.ts). Called only when the test
 * switch is on; a program started normally never has the hook.
 */
import { createRun } from '../core/index';
import type { BrowserStore } from '../platform/browser';
import type { Platform, ProjectHandle } from '../platform/types';
import type { PtkTestHook, StoredBytes } from '../shared/testHook';
import { createCopyOnlyImporter } from './importer';
import type { OpenProject } from './project';
import type { SessionStore } from './session';
import { createStandInImporter } from './standInImporter';
import type { StandInImporter } from './standInImporter';
import type { CanvasConnection } from './canvas';
import type { CanvasPort, WorkspaceSession } from './workspace';

/** How much of a source `readSource` asks for at a time. */
const READ_PIECE_BYTES = 256 * 1024;

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(text: string): ArrayBuffer {
  if (text.length % 2 !== 0 || !/^[0-9a-f]*$/.test(text)) throw new Error('not lower-case hex');
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(text.slice(2 * i, 2 * i + 2), 16);
  return bytes.buffer;
}

async function stored(blob: Blob | null): Promise<StoredBytes | null> {
  return blob === null ? null : { type: blob.type, hex: hex(await blob.arrayBuffer()) };
}

/** A small picture for a stand-in sheet's thumbnail: a sheet border, a few lines and the sheet's name. */
async function thumbnailPng(sheetName: string): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2d context for the stand-in thumbnail');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#1f2328';
  ctx.lineWidth = 2;
  ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    ctx.moveTo(24, 40 + i * 24);
    ctx.lineTo(24 + 60 + ((sheetName.length * 17 + i * 41) % 130), 40 + i * 24);
  }
  ctx.stroke();
  ctx.fillStyle = '#1f2328';
  ctx.font = '14px sans-serif';
  ctx.fillText(sheetName.slice(0, 28), 24, 172);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/png');
  });
  if (blob === null) throw new Error('the stand-in thumbnail could not be made');
  return blob.arrayBuffer();
}

export interface TestHookDeps {
  /** The browser backend's "disk"; null on the Electron backend. */
  readonly browserStore: BrowserStore | null;
  readonly platform: Platform;
  readonly session: SessionStore;
  /** The program's own canvas, as src/app/main.tsx connected it. */
  readonly canvas: CanvasConnection;
  /** Registers a shortcut through the program's own gate; returns the function that removes it. */
  readonly registerShortcut: (key: string, handler: () => void) => () => void;
}

export function installTestHook(deps: TestHookDeps): PtkTestHook {
  const { platform, session } = deps;
  const probes = new Map<string, number>();

  const isIdle = (): boolean => {
    const state = session.getState();
    return state.screen.kind !== 'starting' && state.busy === 0 && !state.savePending;
  };
  const openProject = (): OpenProject | null => {
    const { screen } = session.getState();
    return screen.kind === 'workspace' ? screen.project : null;
  };

  const handleOfOpenProject = (): ProjectHandle => {
    const project = openProject();
    if (project === null) throw new Error('no project is open');
    return project.handle;
  };

  const workspaceNow = (): WorkspaceSession | null => {
    const { screen } = session.getState();
    return screen.kind === 'workspace' ? screen.workspace : null;
  };
  const workspaceOrThrow = (): WorkspaceSession => {
    const workspace = workspaceNow();
    if (workspace === null) throw new Error('no project is open');
    return workspace;
  };
  let standIn: StandInImporter | null = null;
  const probeEvents: string[] = [];

  const hook: PtkTestHook = {
    platformKind: platform.kind,
    appVersion: platform.appVersion,
    screen: () => session.getState().screen.kind,
    isIdle,
    whenIdle: () =>
      new Promise<void>((resolve) => {
        // After a frame, so that what the idle state shows has been painted.
        const settle = (): void => {
          requestAnimationFrame(() => {
            if (isIdle()) resolve();
            else wait();
          });
        };
        const wait = (): void => {
          const unsubscribe = session.subscribe(() => {
            if (!isIdle()) return;
            unsubscribe();
            settle();
          });
        };
        if (isIdle()) settle();
        else wait();
      }),
    showControls: () => {
      session.showControls();
    },
    probeShortcut(key) {
      if (probes.has(key)) return;
      probes.set(key, 0);
      deps.registerShortcut(key, () => {
        probes.set(key, (probes.get(key) ?? 0) + 1);
      });
    },
    probeCount: (key) => probes.get(key) ?? 0,
    document: () => openProject()?.store.getState() ?? null,
    saveState: () => openProject()?.saver.getState() ?? null,
    async readSource(file) {
      const project = openProject();
      if (project === null) throw new Error('no project is open');
      const reader = platform.sources.reader(project.handle, file);
      const byteLength = await reader.size();
      const all = new Uint8Array(byteLength);
      for (let start = 0; start < byteLength; start += READ_PIECE_BYTES) {
        const piece = new Uint8Array(await reader.read(start, Math.min(byteLength, start + READ_PIECE_BYTES)));
        if (piece.byteLength !== Math.min(byteLength, start + READ_PIECE_BYTES) - start) throw new Error(`read ${piece.byteLength} bytes at ${start}, not the bytes asked for`);
        all.set(piece, start);
      }
      return { byteLength, sha256: hex(await crypto.subtle.digest('SHA-256', all)) };
    },
    useCopyOnlyImporter() {
      session.setImporter(createCopyOnlyImporter(platform));
    },
    useStandInImporter(script) {
      standIn = createStandInImporter(platform, script, { thumbnail: thumbnailPng });
      session.setImporter(standIn);
      // A stand-in sheet has no drawing behind it: no canvas is asked to show it.
      session.setCanvasConnector(null);
    },
    releaseImport() {
      standIn?.release();
    },
    importWaiting: () => standIn?.waiting() ?? false,
    failBrowserSaves(cause) {
      if (deps.browserStore === null) throw new Error('failBrowserSaves is for the browser backend; on Electron make the disk refuse the save');
      deps.browserStore.failSaves(cause);
    },
    workspace: {
      state() {
        const workspace = workspaceNow();
        if (workspace === null) return null;
        const state = workspace.getState();
        const { store } = workspace.project;
        return {
          currentSheetId: state.currentSheetId,
          tool: state.tool,
          toolStep: state.toolStep,
          hint: state.hint,
          zoom: state.zoom,
          calibrating: state.calibrating !== null,
          savedView: workspace.project.getView(),
          canUndo: store.canUndo,
          canRedo: store.canRedo,
        };
      },
      requestCalibration(points) {
        workspaceOrThrow().requestCalibration(points);
      },
      viewChanged(view) {
        workspaceOrThrow().viewChanged(view);
      },
      setToolStep(step) {
        workspaceOrThrow().setToolStep(step);
      },
      drawRun(points) {
        const workspace = workspaceOrThrow();
        const sheetId = workspace.getState().currentSheetId;
        if (sheetId === null) throw new Error('no sheet is open');
        const { makeId, store } = workspace.project;
        const id = makeId();
        store.dispatch(createRun({ id, sheetId, vertices: points.map((point) => ({ id: makeId(), x: point.x, y: point.y })) }));
        return id;
      },
      attachProbe(handledKeys = []) {
        const port: CanvasPort = {
          hostChanged: (host) => void probeEvents.push(host !== null ? 'host:on' : 'host:off'),
          sheetChanged: ({ sheetId, view }) => void probeEvents.push(`sheet:${sheetId ?? 'none'}:${view !== null ? `${String(view.zoom)}@${String(view.cx)},${String(view.cy)}` : 'fit'}`),
          documentChanged: () => void probeEvents.push('document'),
          toolChanged: (tool) => void probeEvents.push(`tool:${tool}`),
          cancelTool: () => void probeEvents.push('cancel'),
          toolKeyDown(event) {
            probeEvents.push(`key:${event.ctrlKey ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`);
            return handledKeys.includes(event.key);
          },
        };
        // Every workspace that opens from now on, and the one that is open, gets the stand-in.
        session.setCanvasConnector((workspace) => workspace.attachCanvas(port));
      },
      detachCanvas() {
        session.setCanvasConnector(null);
      },
      probeEvents: () => [...probeEvents],
    },
    canvas: {
      facts: () => deps.canvas.probe()?.facts() ?? null,
      async idle() {
        const probe = deps.canvas.probe();
        if (probe === null) throw new Error('no canvas is on screen');
        await probe.idle();
      },
      attach() {
        session.setCanvasConnector(deps.canvas.connect);
      },
    },
    stores: {
      tilesIndex: (set) => platform.tiles.index(set),
      tilesWrite: (key, bytes) => platform.tiles.write(key, fromHex(bytes)),
      tilesRead: async (key) => stored(await platform.tiles.read(key)),
      tilesClear: (set) => platform.tiles.clear(set),
      thumbsWrite: (sheetId, bytes) => platform.thumbs.write(handleOfOpenProject(), sheetId, fromHex(bytes)),
      thumbsRead: async (sheetId) => stored(await platform.thumbs.read(handleOfOpenProject(), sheetId)),
    },
  };
  window.__ptk = hook;
  return hook;
}
