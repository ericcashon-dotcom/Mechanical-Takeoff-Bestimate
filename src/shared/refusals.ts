/**
 * The words of refusals and failures that both backends give for the same broken rule
 * (docs/ARCHITECTURE.md section 12), so that the Electron main process and the in-memory
 * browser backend cannot drift apart. No DOM, no Node.
 */

/** A handle that this run did not issue (rule 2). */
export const REFUSAL_UNKNOWN_HANDLE = 'the project handle was not issued in this run of the program';
/** A project whose file was not created or read `ok` in this run is never written to (section 7, Opening). */
export const REFUSAL_NOT_OPEN = 'the project was not created or opened in this run of the program';
/** `project.save` on such a project. */
export const REFUSAL_SAVE_NOT_OPEN = `${REFUSAL_NOT_OPEN}, so it is not saved over`;
/** A picked-file token that this run did not issue (rule 2). */
export const REFUSAL_UNKNOWN_TOKEN = 'the picked-file token was not issued in this run of the program';
/** A token that comes back with another name or size than it was issued with. */
export const REFUSAL_TOKEN_MISMATCH = 'the picked file does not match what was picked';
/** `sources.discard` on anything but a copy of this run that no save has named. */
export const REFUSAL_NOT_DISCARDABLE = 'this file was not added in this run of the program, or a save has named it since; it is not deleted';
/** A second `thumbs.write` for the same sheet. */
export const REFUSAL_THUMB_EXISTS = 'this sheet already has a thumbnail; a stored thumbnail is never replaced';
/** `thumbs.discard` on anything but a thumbnail of this run whose sheet no save has named. */
export const REFUSAL_THUMB_NOT_DISCARDABLE = 'this thumbnail was not written in this run of the program, or a save has named its sheet since; it is not deleted';
/** A tile call whose `projectId` is not that of a project created or opened in this run. */
export const REFUSAL_TILES_NOT_OPEN = 'no project with this id was created or opened in this run of the program; its tiles are not touched';
/** A second Add files dialog while one is open. */
export const REFUSAL_DIALOG_OPEN = 'the Add files dialog is already open';

/** `sources.add`, reason 'could-not-copy': the source id is not in the core form (rule 8). */
export const DETAIL_BAD_SOURCE_ID = 'the program made a drawing id that is not valid';
/** `sources.add`, reason 'could-not-copy': a file `<sourceId>.*` is there; a stored source is never replaced. */
export const DETAIL_SOURCE_EXISTS = 'a drawing file with this id is already in the project';
/** `sources.add`, reason 'could-not-copy': the picked file was written to while it was copied. */
export const DETAIL_CHANGED_WHILE_COPYING = 'the file changed while it was being copied';
