import { spawn } from 'node:child_process';
import nodeFs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { atomicWriteFile, atomicWriteJson, isTempFileFor, readJsonWithBackup, removeStaleTempFiles, type AtomicFs } from '../../src/main/atomicSave';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const TMP = path.join(ROOT, 'tmp', 'unit-atomic');
const RESULTS = path.join(ROOT, 'tmp', 'results');

let dirCounter = 0;
async function freshDir(): Promise<string> {
  const dir = path.join(TMP, `d${process.pid}-${++dirCounter}`);
  await nodeFs.rm(dir, { recursive: true, force: true });
  await nodeFs.mkdir(dir, { recursive: true });
  return dir;
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

/** Real fs, except that rename() onto `victim` fails `times` times with `code` first. */
function flakyRenameFs(victim: string, code: string, times: number): { fs: AtomicFs; renameCalls: () => number } {
  let failuresLeft = times;
  let calls = 0;
  const fs: AtomicFs = {
    open: nodeFs.open,
    unlink: nodeFs.unlink,
    copyFile: nodeFs.copyFile,
    readdir: (p) => nodeFs.readdir(p),
    stat: nodeFs.stat,
    rename: async (from, to) => {
      if (String(to) === victim) {
        calls++;
        if (failuresLeft > 0) {
          failuresLeft--;
          throw errno(code);
        }
      }
      return nodeFs.rename(from, to);
    },
  };
  return { fs, renameCalls: () => calls };
}

beforeAll(async () => {
  await nodeFs.mkdir(TMP, { recursive: true });
  await nodeFs.mkdir(RESULTS, { recursive: true });
});
afterAll(async () => {
  await nodeFs.rm(TMP, { recursive: true, force: true });
});

describe('atomicWriteFile', () => {
  it('first save creates the file and no .bak; second save keeps the previous content as .bak', async () => {
    const dir = await freshDir();
    const target = path.join(dir, 'project.json');
    await atomicWriteJson(target, { v: 1 });
    expect(JSON.parse(await nodeFs.readFile(target, 'utf8'))).toEqual({ v: 1 });
    await expect(nodeFs.stat(`${target}.bak`)).rejects.toMatchObject({ code: 'ENOENT' });

    await atomicWriteJson(target, { v: 2 });
    expect(JSON.parse(await nodeFs.readFile(target, 'utf8'))).toEqual({ v: 2 });
    expect(JSON.parse(await nodeFs.readFile(`${target}.bak`, 'utf8'))).toEqual({ v: 1 });

    await atomicWriteJson(target, { v: 3 });
    expect(JSON.parse(await nodeFs.readFile(`${target}.bak`, 'utf8'))).toEqual({ v: 2 });
    // exactly one backup and no temp files left behind
    expect((await nodeFs.readdir(dir)).sort()).toEqual(['project.json', 'project.json.bak']);
  });

  it.each(['EPERM', 'EBUSY', 'EACCES'])('retries the final rename on %s with exponential backoff', async (code) => {
    const dir = await freshDir();
    const target = path.join(dir, 'project.json');
    await atomicWriteJson(target, { v: 1 });
    const flaky = flakyRenameFs(target, code, 3);
    const sleeps: number[] = [];
    const result = await atomicWriteFile(target, '{"v":2}', { fs: flaky.fs, sleep: (ms) => Promise.resolve(void sleeps.push(ms)) });
    expect(result.retried).toBe(3);
    expect(flaky.renameCalls()).toBe(4);
    expect(sleeps).toEqual([25, 50, 100]);
    expect(await nodeFs.readFile(target, 'utf8')).toBe('{"v":2}');
  });

  it('gives up after the configured retries, leaves the old file intact and removes its temp file', async () => {
    const dir = await freshDir();
    const target = path.join(dir, 'project.json');
    await atomicWriteJson(target, { v: 1 });
    const before = await nodeFs.readFile(target, 'utf8');
    const flaky = flakyRenameFs(target, 'EBUSY', Number.POSITIVE_INFINITY);
    const sleeps: number[] = [];
    await expect(atomicWriteFile(target, '{"v":2}', { fs: flaky.fs, retries: 8, sleep: (ms) => Promise.resolve(void sleeps.push(ms)) })).rejects.toMatchObject({ code: 'EBUSY' });
    expect(flaky.renameCalls()).toBe(9); // 1 try + 8 retries
    expect(sleeps).toEqual([25, 50, 100, 200, 400, 800, 1000, 1000]);
    expect(await nodeFs.readFile(target, 'utf8')).toBe(before);
    expect((await nodeFs.readdir(dir)).filter((n) => isTempFileFor(target, n))).toEqual([]);
  });

  it('does not retry errors that will not go away (ENOSPC)', async () => {
    const dir = await freshDir();
    const target = path.join(dir, 'project.json');
    await atomicWriteJson(target, { v: 1 });
    const flaky = flakyRenameFs(target, 'ENOSPC', 1);
    await expect(atomicWriteFile(target, '{"v":2}', { fs: flaky.fs, sleep: () => Promise.resolve() })).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(flaky.renameCalls()).toBe(1);
    expect(JSON.parse(await nodeFs.readFile(target, 'utf8'))).toEqual({ v: 1 });
  });

  it('readJsonWithBackup falls back to .bak when the main file is damaged, and says so', async () => {
    const dir = await freshDir();
    const target = path.join(dir, 'project.json');
    await atomicWriteJson(target, { v: 1 });
    await atomicWriteJson(target, { v: 2 });
    expect(await readJsonWithBackup(target)).toMatchObject({ source: 'main', value: { v: 2 } });
    await nodeFs.writeFile(target, '{"v": 2, "trunc'); // simulate damage from outside
    expect(await readJsonWithBackup(target)).toMatchObject({ source: 'backup', value: { v: 1 } });
    await nodeFs.rm(`${target}.bak`);
    expect(await readJsonWithBackup(target)).toMatchObject({ source: 'none' });
  });

  it('removeStaleTempFiles deletes old temp files of this target only', async () => {
    const dir = await freshDir();
    const target = path.join(dir, 'project.json');
    await nodeFs.writeFile(path.join(dir, '.project.json.new-1-aaaa.tmp'), 'stale');
    await nodeFs.writeFile(path.join(dir, '.other.json.new-1-aaaa.tmp'), 'not ours');
    await nodeFs.writeFile(path.join(dir, 'notes.tmp'), 'not ours');
    expect(await removeStaleTempFiles(target, 60_000)).toEqual([]); // too young
    expect(await removeStaleTempFiles(target, 0)).toEqual(['.project.json.new-1-aaaa.tmp']);
    expect((await nodeFs.readdir(dir)).sort()).toEqual(['.other.json.new-1-aaaa.tmp', 'notes.tmp']);
  });
});

// ---------------------------------------------------------------------------------------
// Kill the writing process at a random moment, many times, and look at what is on disk.
// ---------------------------------------------------------------------------------------
interface Trial {
  readonly killedDuringGen: number;
  readonly lastStage: string;
  readonly outcome: 'previous' | 'new' | 'CORRUPT';
  readonly detail: string;
  readonly tempLeft: number;
  readonly tempBytes: number;
}

const PAYLOAD_BYTES = 16 * 1024 * 1024;

function inspect(text: string): { gen: number } | string {
  let doc: { gen?: unknown; filler?: unknown; end?: unknown };
  try {
    doc = JSON.parse(text) as typeof doc;
  } catch (err) {
    return `does not parse (${text.length} chars): ${(err as Error).message.slice(0, 60)}`;
  }
  if (typeof doc.gen !== 'number' || doc.end !== doc.gen) return 'gen/end mismatch';
  if (typeof doc.filler !== 'string' || doc.filler.length !== PAYLOAD_BYTES) return 'filler has the wrong length';
  const letter = String.fromCharCode(97 + (doc.gen % 26));
  for (let i = 0; i < doc.filler.length; i += 4099) if (doc.filler[i] !== letter) return `filler mixed at ${i}`;
  return { gen: doc.gen };
}

async function oneTrial(runtime: { exe: string; env: NodeJS.ProcessEnv }, script: string, mode: 'atomic' | 'naive', rnd: () => number): Promise<Trial> {
  const dir = await freshDir();
  const target = path.join(dir, 'project.json');
  const child = spawn(runtime.exe, [script, mode, target, String(PAYLOAD_BYTES)], { env: runtime.env, stdio: ['ignore', 'pipe', 'inherit'] });
  let buffered = '';
  let lastStage = '';
  let currentGen = 0;
  let lastBegin = 0;
  let saveMs = 50;
  let killTimer: NodeJS.Timeout | undefined;
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
  child.stdout.on('data', (chunk: Buffer) => {
    buffered += chunk.toString();
    let nl: number;
    while ((nl = buffered.indexOf('\n')) !== -1) {
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      const [word, genText, stage] = line.split(' ');
      const gen = Number(genText);
      if (word === 'BEGIN') {
        currentGen = gen;
        lastBegin = performance.now();
        lastStage = mode === 'naive' ? 'writeFile' : 'begin';
        // Two complete saves first (so a previous file AND a .bak exist), then kill at a
        // random moment inside the third save.
        if (gen === 3 && !killTimer) killTimer = setTimeout(() => child.kill('SIGKILL'), rnd() * saveMs * 1.1);
      } else if (word === 'STAGE') {
        lastStage = stage ?? '';
      } else if (word === 'END') {
        saveMs = performance.now() - lastBegin;
        lastStage = 'between-saves';
      }
    }
  });
  await exited;
  clearTimeout(killTimer);

  const names = await nodeFs.readdir(dir);
  const temps = names.filter((n) => isTempFileFor(target, n));
  let tempBytes = 0;
  for (const t of temps) tempBytes += (await nodeFs.stat(path.join(dir, t))).size;
  const verdict = inspect(await nodeFs.readFile(target, 'utf8'));
  let outcome: Trial['outcome'];
  let detail = '';
  if (typeof verdict === 'string') {
    outcome = 'CORRUPT';
    detail = verdict;
  } else if (verdict.gen === currentGen) {
    outcome = 'new';
  } else if (verdict.gen === currentGen - 1) {
    outcome = 'previous';
  } else {
    outcome = 'CORRUPT';
    detail = `unexpected generation ${verdict.gen} while saving ${currentGen}`;
  }
  await nodeFs.rm(dir, { recursive: true, force: true });
  return { killedDuringGen: currentGen, lastStage, outcome, detail, tempLeft: temps.length, tempBytes };
}

function summarise(trials: Trial[]): Record<string, unknown> {
  const count = (pred: (t: Trial) => boolean): number => trials.filter(pred).length;
  const stages: Record<string, number> = {};
  for (const t of trials) stages[t.lastStage] = (stages[t.lastStage] ?? 0) + 1;
  return {
    trials: trials.length,
    previousFileIntact: count((t) => t.outcome === 'previous'),
    newFileComplete: count((t) => t.outcome === 'new'),
    corrupt: count((t) => t.outcome === 'CORRUPT'),
    killedWhileTempFilePartlyWritten: count((t) => t.tempLeft > 0 && t.tempBytes < PAYLOAD_BYTES),
    killedWithTempFileLeft: count((t) => t.tempLeft > 0),
    stageWhenKilled: stages,
    exampleCorruption: trials.find((t) => t.outcome === 'CORRUPT')?.detail ?? null,
  };
}

describe('kill -9 in the middle of a save', () => {
  const script = path.join(TMP, 'crash-writer.mjs');
  const electronExe = createRequire(import.meta.url)('electron') as string;
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_OPTIONS;
  const runtimes = [
    { name: `node-${process.versions.node}`, exe: process.execPath, env: cleanEnv },
    { name: 'electron-as-node', exe: electronExe, env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: '1' } },
  ];
  const TRIALS = Number(process.env.PT_KILL_TRIALS ?? 40);

  beforeAll(async () => {
    await nodeFs.mkdir(TMP, { recursive: true });
    buildSync({
      entryPoints: [path.join(ROOT, 'tests/unit/crashWriter.ts')],
      outfile: script,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      logLevel: 'silent',
    });
  });

  for (const runtime of runtimes) {
    it(`atomic save: the file on disk is always a complete generation (${runtime.name}, ${TRIALS} kills)`, async () => {
      let seed = 42;
      const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      const trials: Trial[] = [];
      for (let i = 0; i < TRIALS; i++) trials.push(await oneTrial(runtime, script, 'atomic', rnd));
      const summary = summarise(trials);
      await nodeFs.writeFile(path.join(RESULTS, `kill-atomic-${runtime.name}.json`), JSON.stringify({ host: os.release(), ...summary }, null, 2));
      console.log(`atomic / ${runtime.name}:`, JSON.stringify(summary));
      expect(summary.corrupt).toBe(0);
      // The test is only meaningful if kills really landed inside the save.
      expect(Number(summary.killedWithTempFileLeft)).toBeGreaterThan(TRIALS / 4);
    });

    it(`control - plain writeFile under the same kills DOES lose the file (${runtime.name})`, async () => {
      let seed = 43;
      const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      const trials: Trial[] = [];
      for (let i = 0; i < Math.min(TRIALS, 20); i++) trials.push(await oneTrial(runtime, script, 'naive', rnd));
      const summary = summarise(trials);
      await nodeFs.writeFile(path.join(RESULTS, `kill-naive-${runtime.name}.json`), JSON.stringify(summary, null, 2));
      console.log(`naive / ${runtime.name}:`, JSON.stringify(summary));
      expect(Number(summary.corrupt)).toBeGreaterThan(0);
    });
  }
});
