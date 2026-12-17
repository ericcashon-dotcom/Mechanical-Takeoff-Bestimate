import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { TimingResult } from '../../src/renderer/src/spike';
import { freshDir, launchApp, round, saveResult, stats } from './helpers';

const COUNT = 500;
const SIZE = 60 * 1024;

/** Same generator as ipcWriteMany() in the renderer. */
function expectedContent(index: number): Buffer {
  const out = Buffer.alloc(SIZE);
  let x = ((index + 1) * 2654435761) % 2 ** 53; // the renderer does this in double arithmetic
  for (let j = 0; j < SIZE; j++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[j] = x >>> 24;
  }
  out.writeUInt32LE(index, 0);
  return out;
}

test('500 ArrayBuffers of 60 KB each: renderer -> IPC -> main -> disk', async () => {
  test.setTimeout(600_000);
  const writeRoot = freshDir('write');
  const launched = await launchApp({ mode: 'app', writeRoot });
  try {
    const REPS = 5;
    const rows: unknown[] = [];
    for (const concurrency of [1, 8, 32]) {
      const totals: number[] = [];
      for (let rep = 0; rep < REPS; rep++) {
        const prefix = `c${concurrency}-r${rep}`;
        const result: TimingResult = await launched.page.evaluate(async ({ p, count, size, c }) => window.__spike.ipcWriteMany(p, count, size, c), { p: prefix, count: COUNT, size: SIZE, c: concurrency });
        expect(result.bytes).toBe(COUNT * SIZE);
        totals.push(result.totalMs);

        // Everything really is on disk, byte for byte.
        const dir = path.join(writeRoot, prefix);
        const names = fs.readdirSync(dir).sort();
        expect(names).toHaveLength(COUNT);
        for (const i of [0, 1, 137, 499]) {
          const onDisk = fs.readFileSync(path.join(dir, `${String(i).padStart(4, '0')}.bin`));
          expect(onDisk.equals(expectedContent(i)), `${prefix} file ${i}`).toBe(true);
        }
        expect(names.every((n) => fs.statSync(path.join(dir, n)).size === SIZE)).toBe(true);
      }
      const s = stats(totals);
      const mb = (COUNT * SIZE) / 1048576;
      rows.push({
        concurrency,
        totalMs: { min: round(s.min), median: round(s.median), max: round(s.max) },
        perFileMs: { min: round(s.min / COUNT, 3), median: round(s.median / COUNT, 3) },
        filesPerSec: { best: round((COUNT / s.min) * 1000, 0), median: round((COUNT / s.median) * 1000, 0) },
        mbPerSec: { best: round((mb / s.min) * 1000, 0), median: round((mb / s.median) * 1000, 0) },
      });
    }
    const main = await launched.app.evaluate(() => (globalThis as unknown as { __ptStats: { ipcWrites: number; ipcWriteDataType: string } }).__ptStats);
    const result = { files: COUNT, bytesEach: SIZE, reps: REPS, typeSeenInMain: main.ipcWriteDataType, writesCounted: main.ipcWrites, rows };
    saveResult('ipc-write-bench', result);
    console.log(JSON.stringify(result, null, 1));
    expect(main.ipcWriteDataType).toBe('[object ArrayBuffer]');
    expect(main.ipcWrites).toBe(COUNT * REPS * 3);
  } finally {
    await launched.close();
    fs.rmSync(writeRoot, { recursive: true, force: true });
  }
});

test('atomic project save through IPC: file, backup and no temp files', async () => {
  const writeRoot = freshDir('write');
  const launched = await launchApp({ mode: 'app', writeRoot });
  try {
    const save = (doc: unknown): Promise<{ ok: boolean; bytes: number; attempts: number }> =>
      launched.page.evaluate(async (json) => window.pt.saveProject(json), JSON.stringify(doc, null, 2));
    expect(await save({ schema: 1, name: 'Job A', runs: [] })).toMatchObject({ ok: true, attempts: 1 });
    expect(await save({ schema: 1, name: 'Job A', runs: [{ id: 1 }] })).toMatchObject({ ok: true, attempts: 1 });
    const read = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(writeRoot, name), 'utf8'));
    expect(read('project.json')).toEqual({ schema: 1, name: 'Job A', runs: [{ id: 1 }] });
    expect(read('project.json.bak')).toEqual({ schema: 1, name: 'Job A', runs: [] });
    expect(fs.readdirSync(writeRoot).sort()).toEqual(['project.json', 'project.json.bak']);
  } finally {
    await launched.close();
    fs.rmSync(writeRoot, { recursive: true, force: true });
  }
});
