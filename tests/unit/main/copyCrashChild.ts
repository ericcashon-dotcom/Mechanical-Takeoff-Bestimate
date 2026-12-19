/**
 * Child process for the kill-during-the-copy test. Makes a project, picks one file and adds
 * it with the real source store; after the first piece has been written into the temp file
 * it says so and then never goes on, so the parent can kill it there.
 *
 *   node copy-crash-child.mjs <library folder> <file to add> <source id>
 *
 * stdout: "FOLDER <project folder name>", then "COPIED <bytes>".
 */
import { writeSync } from 'node:fs';
import { createHandleTable } from '../../../src/main/handles';
import { createLibrary } from '../../../src/main/library';
import type { Logger } from '../../../src/main/log';
import { createRealPathGuard } from '../../../src/main/pathGuard';
import { createKeyedQueue } from '../../../src/main/saveQueue';
import { createSourceStore } from '../../../src/main/sources';

const [, , libraryDir, filePath, sourceId] = process.argv;
if (!libraryDir || !filePath || !sourceId) {
  console.error('usage: copy-crash-child <library folder> <file> <source id>');
  process.exit(2);
}
const say = (line: string): void => void writeSync(1, `${line}\n`);
const quiet: Logger = { log: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, file: '' };
const handles = createHandleTable();
const guard = createRealPathGuard();
const queue = createKeyedQueue();
const library = createLibrary({ libraryDir, appVersion: '0.1.0', log: quiet, guard, handles, queue });
const sources = createSourceStore({
  libraryDir,
  handles,
  guard,
  log: quiet,
  queue,
  pickFiles: () => Promise.resolve([filePath]),
  onCopyProgress: (bytes) => {
    say(`COPIED ${String(bytes)}`);
    // Never resolves: the copy stands still with part of the file in the temp file.
    return new Promise<void>(() => undefined);
  },
});
const handle = await library.create({ name: 'Killed', jobNumber: '' });
say(`FOLDER ${handles.resolve(handle)?.folderName ?? ''}`);
const [picked] = await sources.pick('files');
if (picked === undefined) throw new Error('nothing was picked');
// Keeps the process alive while the copy stands still.
setInterval(() => undefined, 1000);
await sources.add(handle, picked, sourceId);
say('DONE');
