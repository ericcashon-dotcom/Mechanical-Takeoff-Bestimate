/**
 * Why a project file was refused, in plain words. One table for both backends, so the
 * Electron program and the browser test backend say the same thing.
 *
 * Each phrase completes the sentence of docs/ARCHITECTURE.md section 7 (Opening):
 * "This project cannot be opened: <problem>. Nothing has been deleted."
 * It must stay free of DOM and Node APIs.
 */
import type { ParseProjectFileResult } from '../core/index';

export type ParseFailure = Extract<ParseProjectFileResult, { ok: false }>;

export const PROBLEM_MISSING = 'the project file is missing';
export const PROBLEM_TOO_LARGE = 'the project file is too large to be a Pipe Takeoff project';
export const PROBLEM_NEWER = 'it was saved by a newer version of Pipe Takeoff';

/** The plain-words reason for a file `parseProjectFile` refused. */
export function problemOfParseFailure(failure: ParseFailure): string {
  switch (failure.code) {
    case 'NOT_JSON':
      return 'the project file is damaged and cannot be read';
    case 'NOT_A_PROJECT':
      return 'the file is not a Pipe Takeoff project';
    case 'NEWER_VERSION':
      return PROBLEM_NEWER;
    case 'INVALID':
      return `the project file has a problem (${failure.message})`;
  }
}

/**
 * The program version that wrote a file refused as NEWER_VERSION, when the core reports it
 * (docs/core-notes.md C95: the failure result gains an optional `appVersion`). Until the
 * core carries it, this returns undefined and the message does without the version.
 */
export function writtenByOf(failure: ParseFailure): string | undefined {
  if (failure.code !== 'NEWER_VERSION') return undefined;
  if ('appVersion' in failure && typeof failure.appVersion === 'string') return failure.appVersion;
  return undefined;
}
