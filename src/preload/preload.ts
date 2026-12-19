/**
 * The preload script. It runs in the SANDBOXED page process before the page:
 *  - it must be one CommonJS file (a sandboxed preload cannot be an ES module and cannot
 *    require anything except 'electron' and a few polyfilled builtins);
 *  - it is the only place that touches ipcRenderer. The page gets `window.ptkNative`: one
 *    named function per call of the contract, each bound to its own channel. There is no
 *    generic `invoke` or `send` (docs/ARCHITECTURE.md section 12, rule 6), and no function
 *    takes a channel name from the page.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { NATIVE_API_KEY, TEST_SWITCH } from '../shared/identity';
import { IPC } from '../shared/ipc';
import type { IpcContract, IpcName, IpcReply, PtkNativeApi } from '../shared/ipc';

/** The function for one call: forwards its arguments on that call's channel, and nothing else. */
function call<K extends IpcName>(name: K): (...args: IpcContract[K]['args']) => Promise<IpcReply<IpcContract[K]['result']>> {
  const channel = IPC[name];
  return (...args) => ipcRenderer.invoke(channel, ...args) as Promise<IpcReply<IpcContract[K]['result']>>;
}

const api: PtkNativeApi = {
  appInfo: call('appInfo'),

  libraryList: call('libraryList'),
  libraryCreate: call('libraryCreate'),
  libraryReveal: call('libraryReveal'),
  libraryLocation: call('libraryLocation'),

  projectLoad: call('projectLoad'),
  projectSave: call('projectSave'),

  sourcesPick: call('sourcesPick'),
  // Drops arrive later in Phase 1: the preload will turn each dropped File into a path with
  // webUtils.getPathForFile and main will check it (rule 3). Until then no file is looked at.
  sourcesFromDrop: () => ipcRenderer.invoke(IPC.sourcesFromDrop, []) as Promise<IpcReply<IpcContract['sourcesFromDrop']['result']>>,
  sourcesAdd: call('sourcesAdd'),
  sourcesDiscard: call('sourcesDiscard'),
  sourcesHash: call('sourcesHash'),

  tilesIndex: call('tilesIndex'),
  tilesRead: call('tilesRead'),
  tilesWrite: call('tilesWrite'),
  tilesClear: call('tilesClear'),
  tilesRetain: call('tilesRetain'),
  tilesRelease: call('tilesRelease'),

  thumbsRead: call('thumbsRead'),
  thumbsWrite: call('thumbsWrite'),
  thumbsDiscard: call('thumbsDiscard'),

  shellStartupNotice: call('shellStartupNotice'),
  shellCloseRequested: call('shellCloseRequested'),
  shellCloseAnswer: call('shellCloseAnswer'),
  shellCloseAsking: call('shellCloseAsking'),
  shellLog: call('shellLog'),

  // Main appends the switch to this process's arguments only when the program itself was
  // started with it; nothing in the page can turn it on.
  testMode: process.argv.includes(`--${TEST_SWITCH}`),
};

contextBridge.exposeInMainWorld(NATIVE_API_KEY, api);
