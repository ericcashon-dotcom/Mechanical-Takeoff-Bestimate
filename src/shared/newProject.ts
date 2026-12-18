/**
 * The first project file of a new project: one definition for the Electron program
 * (src/main/library.ts) and the browser backend (src/platform/browser.ts), so that both
 * start a project the same way. The document itself comes from the core's `newProjectDoc`.
 * This file must stay free of DOM and Node APIs.
 */
import { CURRENT_SCHEMA_VERSION, PROJECT_FILE_FORMAT, newProjectDoc } from '../core/index';
import type { IdGenerator, IsoTimestamp, ProjectFile } from '../core/index';
import type { NewProjectRequest } from './ipc';

/**
 * @throws CoreError when the core refuses the details (for example a blank name).
 */
export function newProjectFile(info: NewProjectRequest, appVersion: string, makeId: IdGenerator, nowIso: IsoTimestamp): ProjectFile {
  const doc = newProjectDoc({ name: info.name, jobNumber: info.jobNumber }, makeId, nowIso);
  return {
    format: PROJECT_FILE_FORMAT,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    appVersion,
    savedAt: nowIso,
    doc,
    view: { currentSheetId: null, sheets: {} },
  };
}
