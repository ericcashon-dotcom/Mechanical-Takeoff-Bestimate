/**
 * Preload script. Runs in the SANDBOXED renderer process before the page:
 *  - it must be one CommonJS file (a sandboxed preload cannot be an ES module and cannot
 *    require anything except 'electron' and a few polyfilled builtins);
 *  - it is the only place that touches ipcRenderer; the page gets plain functions.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type AppInfo, type Bytes, type PreloadSelfCheck, type PtApi, type SaveResult } from '../shared/api';

function preloadSelfCheck(): PreloadSelfCheck {
  let requireFs: string;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('node:fs');
    requireFs = 'ALLOWED';
  } catch (err) {
    requireFs = `blocked: ${(err as Error).message}`;
  }
  return {
    sandboxed: process.sandboxed === true,
    contextIsolated: process.contextIsolated === true,
    requireFs,
    nodeVersionType: typeof process.versions.node,
  };
}

const api: PtApi = {
  getInfo: () => ipcRenderer.invoke(IPC.getInfo) as Promise<AppInfo>,
  preloadSelfCheck,
  openFileDialog: () => ipcRenderer.invoke(IPC.openFileDialog) as Promise<string[]>,
  readFile: (relPath) => ipcRenderer.invoke(IPC.readFile, relPath) as Promise<Bytes>,
  readRange: (relPath, start, length) => ipcRenderer.invoke(IPC.readRange, relPath, start, length) as Promise<Bytes>,
  writeFile: (relPath, data) => ipcRenderer.invoke(IPC.writeFile, relPath, data) as Promise<number>,
  saveProject: (json) => ipcRenderer.invoke(IPC.saveProject, json) as Promise<SaveResult>,
  memory: () => ipcRenderer.invoke(IPC.memory) as Promise<{ mainRss: number; totalWorkingSet: number }>,
};

contextBridge.exposeInMainWorld('pt', api);
