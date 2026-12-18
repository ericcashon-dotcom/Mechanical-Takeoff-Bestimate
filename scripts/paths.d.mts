/** The root of this checkout (the folder that holds package.json). */
export const repoRoot: string;
/** Built app: PTK_OUT_DIR, default `dist`. Absolute. */
export const outDir: string;
/** electron-builder output: PTK_RELEASE_DIR, default `release`. Absolute. */
export const releaseDir: string;
/** Test results and scratch files: PTK_TMP_DIR, default `tmp`. Absolute. */
export const tmpDir: string;
/** The files a build produces. Absolute paths. */
export const built: {
  readonly main: string;
  readonly preload: string;
  readonly rendererDir: string;
  readonly rendererIndex: string;
};
/** The generated test drawings: PTK_FIXTURES_DIR, default `fixtures/generated`. Absolute. */
export const fixturesDir: string;
/** Where the Stage 1a gate builds and writes (scripts/run-gate.mjs). Absolute paths. */
export const gate: {
  readonly dir: string;
  readonly outDir: string;
};
