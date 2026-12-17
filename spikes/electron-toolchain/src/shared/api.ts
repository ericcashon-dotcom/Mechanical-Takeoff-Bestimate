/**
 * The whole surface the renderer can reach in the main process.
 * The preload script exposes exactly this object as `window.pt` through contextBridge.
 */
export interface AppInfo {
  readonly versions: { readonly electron: string; readonly chrome: string; readonly node: string };
  readonly rendererMode: 'file' | 'app';
  readonly isPackaged: boolean;
  readonly userDataDir: string;
  readonly filesRoot: string | null;
  readonly writeRoot: string;
  readonly platform: string;
}

export interface PreloadSelfCheck {
  /** process.sandboxed as seen by the preload script. */
  readonly sandboxed: boolean;
  /** process.contextIsolated as seen by the preload script. */
  readonly contextIsolated: boolean;
  /** What happened when the preload tried require('node:fs'). */
  readonly requireFs: string;
  /** typeof process.versions.node inside the preload (the sandbox polyfills `process`). */
  readonly nodeVersionType: string;
}

export interface SaveResult {
  readonly ok: true;
  readonly bytes: number;
  readonly attempts: number;
}

/** Bytes backed by a real ArrayBuffer (not a SharedArrayBuffer), so they can go into a Blob. */
export type Bytes = Uint8Array<ArrayBuffer>;

export interface PtApi {
  getInfo(): Promise<AppInfo>;
  preloadSelfCheck(): PreloadSelfCheck;
  /** Shows the native open dialog; resolves to the chosen paths ([] when cancelled). */
  openFileDialog(): Promise<string[]>;
  /** Reads a whole file below the files root. */
  readFile(relPath: string): Promise<Bytes>;
  /** Reads `length` bytes at `start` from a file below the files root. */
  readRange(relPath: string, start: number, length: number): Promise<Bytes>;
  /** Writes one file below the write root; resolves to the number of bytes written. */
  writeFile(relPath: string, data: ArrayBuffer): Promise<number>;
  /** Atomic JSON save of `project.json` below the write root. */
  saveProject(json: string): Promise<SaveResult>;
  /** Resident set size of the main process and the sum over all app processes, in bytes. */
  memory(): Promise<{ mainRss: number; totalWorkingSet: number }>;
}

export const IPC = {
  getInfo: 'pt:get-info',
  openFileDialog: 'pt:open-file-dialog',
  readFile: 'pt:read-file',
  readRange: 'pt:read-range',
  writeFile: 'pt:write-file',
  saveProject: 'pt:save-project',
  memory: 'pt:memory',
} as const;
