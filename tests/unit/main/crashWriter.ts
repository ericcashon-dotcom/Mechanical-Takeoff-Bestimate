/**
 * Child process for the kill-mid-write test. Saves generation after generation of a large
 * JSON document until it is killed.
 *
 *   node crash-writer.cjs <atomic|naive> <target file> <payload bytes>
 *
 * stdout protocol (one line each): "BEGIN n", "STAGE n <stage>", "END n".
 */
import { writeSync } from 'node:fs';
import fs from 'node:fs/promises';
import { atomicWriteFile } from '../../../src/main/atomicSave';

const [, , mode, target, sizeArg] = process.argv;
if ((mode !== 'atomic' && mode !== 'naive') || !target || !sizeArg) {
  console.error('usage: crash-writer <atomic|naive> <target> <payloadBytes>');
  process.exit(2);
}
const payloadBytes = Number(sizeArg);

/** The filler is one letter repeated, a different letter per generation: mixing is detectable. */
export function makeDocument(gen: number, bytes: number): string {
  return JSON.stringify({ gen, filler: String.fromCharCode(97 + (gen % 26)).repeat(bytes), end: gen });
}

// writeSync(1, ...) so the parent sees each line before the next fs call starts.
const say = (line: string): void => void writeSync(1, `${line}\n`);

for (let gen = 1; ; gen++) {
  const text = makeDocument(gen, payloadBytes);
  say(`BEGIN ${gen}`);
  if (mode === 'atomic') {
    await atomicWriteFile(target, text, { onStage: (stage) => say(`STAGE ${gen} ${stage}`) });
  } else {
    // What most programs do. Truncates the real file first, then writes into it.
    await fs.writeFile(target, text);
  }
  say(`END ${gen}`);
}
