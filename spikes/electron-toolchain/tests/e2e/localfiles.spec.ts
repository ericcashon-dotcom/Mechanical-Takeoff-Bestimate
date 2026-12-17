import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { RangeProbe, TimingResult } from '../../src/renderer/src/spike';
import { FIXTURES_ROOT, freshDir, launchApp, round, saveResult, stats, type Launched } from './helpers';

const BIG_REL = 'big/big-300mb.bin';
const BIG_SIZE = 300 * 1024 * 1024;
const TILE_COUNT = 300;
const tileNames = Array.from({ length: TILE_COUNT }, (_, i) => `tiles/tile-${String(i).padStart(3, '0')}.png`);

/** The four ways the renderer can get file bytes by URL. */
const TRANSPORTS = [
  { id: 'handle+stream', base: 'ptfile://stream/', note: 'protocol.handle, fs.createReadStream' },
  { id: 'handle+buffer', base: 'ptfile://buffer/', note: 'protocol.handle, fs.readFile for files <= 4 MB' },
  { id: 'handle+net.fetch', base: 'ptfile://netfetch/', note: 'protocol.handle forwarding to net.fetch(file://)' },
  { id: 'registerSource', base: 'ptsrc://files/', note: 'protocol.registerSource (Electron 45, experimental)' },
] as const;

interface MainStats {
  localFiles: { requests: number; preflights: number; refused: number; partial: number; bytesServed: number };
}

let launched: Launched;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(fs.existsSync(path.join(FIXTURES_ROOT, BIG_REL)), 'run "npm run fixtures" first').toBe(true);
  // A symlink inside the served root that points outside it.
  const link = path.join(FIXTURES_ROOT, 'link-to-secret.txt');
  fs.rmSync(link, { force: true });
  fs.symlinkSync(path.join(FIXTURES_ROOT, '..', 'outside-secret.txt'), link);
  // Warm the OS page cache so the first transport measured is not charged for disk reads.
  for (const name of tileNames) fs.readFileSync(path.join(FIXTURES_ROOT, name));
  fs.readFileSync(path.join(FIXTURES_ROOT, BIG_REL));
  launched = await launchApp({ mode: 'app', filesRoot: FIXTURES_ROOT, writeRoot: freshDir('write') });
});

test.afterAll(async () => {
  await launched.close();
});

test('path traversal is refused on every transport', async () => {
  const attacks = [
    '../outside-secret.txt',
    '..%2foutside-secret.txt',
    'tiles/..%2f..%2foutside-secret.txt',
    '%2e%2e/outside-secret.txt',
    '%2e%2e%2foutside-secret.txt',
    '..%5coutside-secret.txt',
    'tiles/%2e%2e%5c%2e%2e%5coutside-secret.txt',
    '%2fetc%2fpasswd',
    '/etc/passwd',
    'link-to-secret.txt',
  ];
  const urls = TRANSPORTS.flatMap((t) => attacks.map((a) => ({ transport: t.id, attack: a, url: t.base + a })));
  const outcomes = await launched.page.evaluate(async (list) => {
    const out: { transport: string; attack: string; outcome: string; leaked: boolean }[] = [];
    for (const item of list) {
      try {
        const r = await fetch(item.url);
        const text = await r.text();
        out.push({ transport: item.transport, attack: item.attack, outcome: `HTTP ${r.status}`, leaked: text.includes('outside the served root') || text.includes('root:') });
      } catch (err) {
        out.push({ transport: item.transport, attack: item.attack, outcome: `fetch failed: ${(err as Error).message}`, leaked: false });
      }
    }
    return out;
  }, urls);
  saveResult('localfiles-traversal', outcomes);
  const leaks = outcomes.filter((o) => o.leaked);
  console.log(outcomes.map((o) => `${o.transport.padEnd(17)} ${o.attack.padEnd(46)} ${o.outcome}${o.leaked ? '   <-- LEAKED' : ''}`).join('\n'));
  // Our own handlers must never leak. The other two are reported, see the spike report.
  expect(leaks.filter((o) => o.transport === 'handle+stream' || o.transport === 'handle+buffer')).toEqual([]);
  for (const o of outcomes.filter((x) => x.transport === 'handle+stream' || x.transport === 'handle+buffer')) {
    expect(o.outcome, `${o.transport} ${o.attack}`).toMatch(/HTTP 40[34]/);
  }
});

test('Range requests on a 300 MB file: 206, Content-Range, exact bytes', async () => {
  const last = BIG_SIZE - 1;
  const cases: { range: string; verifyFrom: number | null; status: number; contentRange: string; bytes: number }[] = [
    { range: 'bytes=0-99', verifyFrom: 0, status: 206, contentRange: `bytes 0-99/${BIG_SIZE}`, bytes: 100 },
    { range: 'bytes=1048577-2097152', verifyFrom: 1048577, status: 206, contentRange: `bytes 1048577-2097152/${BIG_SIZE}`, bytes: 1048576 },
    { range: `bytes=${BIG_SIZE - 100}-${last}`, verifyFrom: BIG_SIZE - 100, status: 206, contentRange: `bytes ${BIG_SIZE - 100}-${last}/${BIG_SIZE}`, bytes: 100 },
    { range: `bytes=${BIG_SIZE - 65536}-`, verifyFrom: BIG_SIZE - 65536, status: 206, contentRange: `bytes ${BIG_SIZE - 65536}-${last}/${BIG_SIZE}`, bytes: 65536 },
    { range: 'bytes=-100', verifyFrom: BIG_SIZE - 100, status: 206, contentRange: `bytes ${BIG_SIZE - 100}-${last}/${BIG_SIZE}`, bytes: 100 },
    { range: `bytes=${BIG_SIZE - 10}-${BIG_SIZE + 5000}`, verifyFrom: BIG_SIZE - 10, status: 206, contentRange: `bytes ${BIG_SIZE - 10}-${last}/${BIG_SIZE}`, bytes: 10 },
    { range: `bytes=${BIG_SIZE}-`, verifyFrom: null, status: 416, contentRange: `bytes */${BIG_SIZE}`, bytes: 0 },
  ];
  const table: { transport: string; range: string; expected: string; got: string; ok: boolean; probe: RangeProbe }[] = [];
  for (const t of TRANSPORTS) {
    for (const c of cases) {
      const probe = await launched.page.evaluate(
        async ({ url, range, verifyFrom }) =>
          window.__spike.fetchRange(url, range, verifyFrom).catch(
            (err: Error): RangeProbe => ({ requested: range, status: -1, contentRange: null, contentLength: null, acceptRanges: null, received: 0, contentError: `fetch failed: ${err.message}`, ms: 0 }),
          ),
        { url: t.base + BIG_REL, range: c.range, verifyFrom: c.verifyFrom },
      );
      const ok = probe.status === c.status && probe.contentRange === c.contentRange && probe.received === c.bytes && probe.contentError === null;
      table.push({
        transport: t.id,
        range: c.range,
        expected: `${c.status} "${c.contentRange}" ${c.bytes} B`,
        got: `${probe.status} "${String(probe.contentRange)}" ${probe.received} B${probe.contentError ? ` CONTENT: ${probe.contentError}` : ''}`,
        ok,
        probe,
      });
    }
  }
  saveResult('localfiles-ranges', table);
  console.log(table.map((r) => `${r.ok ? 'ok  ' : 'DIFF'} ${r.transport.padEnd(17)} ${r.range.padEnd(28)} -> ${r.got}${r.ok ? '' : `   (expected ${r.expected})`}`).join('\n'));
  for (const row of table.filter((r) => r.transport === 'handle+stream' || r.transport === 'handle+buffer')) expect(row.ok, `${row.transport} ${row.range}: ${row.got}`).toBe(true);
});

test('random ranges out of the 300 MB file: time and memory, URL transports vs IPC', async () => {
  test.setTimeout(600_000);
  const REPS = 3;
  const workloads = [
    { name: '200 x 64 KB, one at a time', length: 65536, count: 200, concurrency: 1 },
    { name: '200 x 64 KB, 4 in flight', length: 65536, count: 200, concurrency: 4 },
    { name: '50 x 1 MB, one at a time', length: 1048576, count: 50, concurrency: 1 },
  ];
  const memory = async (): Promise<{ mainRssMb: number; totalMb: number }> => {
    const m = await launched.page.evaluate(() => window.pt.memory());
    return { mainRssMb: round(m.mainRss / 1048576, 0), totalMb: round(m.totalWorkingSet / 1048576, 0) };
  };
  const rows: unknown[] = [];
  const memBefore = await memory();
  for (const w of workloads) {
    const times: Record<string, number[]> = {};
    for (let rep = 0; rep < REPS; rep++) {
      const targets: { id: string; url: string }[] = [...TRANSPORTS.map((x) => ({ id: x.id, url: x.base + BIG_REL })), { id: 'ipc invoke', url: '' }];
      for (const t of targets) {
        const result: TimingResult = await launched.page.evaluate(
          async ({ url, rel, size, length, count, concurrency, seed, strict }) =>
            url ? window.__spike.fetchRandomRanges(url, size, length, count, concurrency, seed, strict) : window.__spike.ipcRandomRanges(rel, size, length, count, concurrency, seed),
          // net.fetch(file://) answers 200 without Content-Range (see the Range test), so it is only checked for content.
          { url: t.url, rel: BIG_REL, size: BIG_SIZE, length: w.length, count: w.count, concurrency: w.concurrency, seed: 1000 + rep, strict: t.id !== 'handle+net.fetch' },
        );
        (times[t.id] ??= []).push(result.totalMs);
      }
    }
    for (const [id, list] of Object.entries(times)) {
      const s = stats(list);
      rows.push({
        workload: w.name,
        transport: id,
        totalMs: { min: round(s.min), median: round(s.median) },
        perRangeMs: { min: round(s.min / w.count, 2), median: round(s.median / w.count, 2) },
        mbPerSec: round(((w.count * w.length) / 1048576 / s.median) * 1000, 0),
      });
    }
  }
  const memAfterRanges = await memory();

  // Read the WHOLE 300 MB file once through each streaming transport, discarding the bytes,
  // while sampling memory: a transport that buffers the file shows up here.
  const whole: unknown[] = [];
  for (const t of TRANSPORTS) {
    const before = await memory();
    let peakMain = before.mainRssMb;
    let peakTotal = before.totalMb;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const m = await memory();
        peakMain = Math.max(peakMain, m.mainRssMb);
        peakTotal = Math.max(peakTotal, m.totalMb);
        await new Promise((r) => setTimeout(r, 25));
      }
    })();
    const r = await launched.page.evaluate(async (url) => {
      const t0 = performance.now();
      const response = await fetch(url);
      const reader = response.body?.getReader();
      if (!reader) throw new Error('no body');
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
      }
      return { status: response.status, bytes, ms: performance.now() - t0 };
    }, t.base + BIG_REL);
    sampling = false;
    await sampler;
    whole.push({ transport: t.id, status: r.status, bytes: r.bytes, ms: round(r.ms, 0), mbPerSec: round((r.bytes / 1048576 / r.ms) * 1000, 0), mainRssMb: { before: before.mainRssMb, peak: peakMain }, allProcessesMb: { before: before.totalMb, peak: peakTotal } });
    expect(r.bytes, t.id).toBe(BIG_SIZE);
  }
  const memAfterWhole = await memory();
  const mainStats = await launched.app.evaluate(() => (globalThis as unknown as { __ptStats: MainStats }).__ptStats);
  const result = { reps: REPS, rows, wholeFile: whole, memoryMb: { before: memBefore, afterRanges: memAfterRanges, afterWholeFile: memAfterWhole }, corsPreflightsSeen: mainStats.localFiles.preflights, handlerRequests: mainStats.localFiles.requests };
  saveResult('localfiles-range-bench', result);
  console.log(JSON.stringify(result, null, 1));
  // "Memory does not balloon": serving 300 MB must not cost the main process anything near 300 MB.
  for (const w of whole as { transport: string; mainRssMb: { before: number; peak: number } }[]) {
    if (w.transport.startsWith('handle+stream')) expect(w.mainRssMb.peak - w.mainRssMb.before, w.transport).toBeLessThan(100);
  }
});

test('300 PNG tiles (about 60 KB each): fetch + createImageBitmap, URL transports vs IPC', async () => {
  test.setTimeout(600_000);
  const REPS = 5;
  const rows: unknown[] = [];
  for (const concurrency of [1, 6]) {
    const times: Record<string, number[]> = {};
    let bytes = 0;
    for (let rep = 0; rep < REPS; rep++) {
      const all: { id: string; base: string }[] = [...TRANSPORTS.map((x) => ({ id: x.id, base: x.base })), { id: 'ipc invoke', base: '' }];
      // rotate the order each repetition so no transport always runs first or last
      const shift = rep % all.length;
      const order = [...all.slice(shift), ...all.slice(0, shift)];
      for (const t of order) {
        const result: TimingResult = await launched.page.evaluate(
          async ({ base, names, c }) => (base ? window.__spike.fetchAndDecode(names.map((n) => base + n), c) : window.__spike.ipcAndDecode(names, c)),
          { base: t.base, names: tileNames, c: concurrency },
        );
        expect(result.count).toBe(TILE_COUNT);
        bytes = result.bytes;
        (times[t.id] ??= []).push(result.totalMs);
      }
    }
    for (const [id, list] of Object.entries(times)) {
      const s = stats(list);
      rows.push({ concurrency, transport: id, totalMs: { min: round(s.min), median: round(s.median), max: round(s.max) }, perFileMs: { min: round(s.min / TILE_COUNT, 2), median: round(s.median / TILE_COUNT, 2) }, bytes });
    }
  }
  saveResult('localfiles-tiles-bench', { reps: REPS, files: TILE_COUNT, rows });
  console.log(JSON.stringify(rows, null, 1));
});
