import { spawn } from 'node:child_process';
import { createHash, webcrypto } from 'node:crypto';
import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NotImplementedInThisStage, Refused } from '../../../src/main/errors';
import { createHandleTable } from '../../../src/main/handles';
import { createHandlers } from '../../../src/main/ipcHandlers';
import { COPY_CHUNK_BYTES, copyFailureCause, createSourceStore, sourceFilesNamedBy } from '../../../src/main/sources';
import type { SourceFs, SourceStore, SourceStoreDeps } from '../../../src/main/sources';
import { isDotTempName } from '../../../src/main/tempFiles';
import type { AddSourceResult, PickedFile, ProjectHandle } from '../../../src/shared/ipc';
import { DETAIL_BAD_SOURCE_ID, DETAIL_CHANGED_WHILE_COPYING, DETAIL_SOURCE_EXISTS, REFUSAL_DIALOG_OPEN, REFUSAL_NOT_DISCARDABLE, REFUSAL_NOT_OPEN, REFUSAL_TOKEN_MISMATCH, REFUSAL_UNKNOWN_HANDLE, REFUSAL_UNKNOWN_TOKEN } from '../../../src/shared/refusals';
import { ONLY_PDF_MESSAGE } from '../../../src/shared/sourceType';
import { JPEG_BYTES, PNG_BYTES, TIFF_BE_BYTES, TIFF_LE_BYTES, dirLinkType, libraryRig, pdfBytes, rejection, scratchFolder, snapshot } from './rig';
import type { LibraryRig } from './rig';

/**
 * Drawing files coming into a project (docs/ARCHITECTURE.md 8.9 step 1 and section 12),
 * against real folders: the pick, the copy with its hash, what is refused before anything
 * is copied, and the rule about which copies may be deleted again.
 */
const TMP = scratchFolder('sources');
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

const ID = 'abcdefghjkmn';
const ID2 = 'Zyxwvu987654';

interface Rig extends LibraryRig {
  readonly sources: SourceStore;
  /** Where the files to pick are: outside the library. */
  readonly outside: string;
  /** What the next Add files dialog returns. */
  picks: string[];
  /** Writes a file outside the library and returns its path. */
  file(name: string, bytes: Uint8Array): Promise<string>;
  /** Picks one file through the store. */
  pickOne(filePath: string): Promise<PickedFile>;
  /** A second store on the same library: the next run of the program (new tables). */
  store(extra?: Partial<SourceStoreDeps>): SourceStore;
}

async function rig(extra: Partial<SourceStoreDeps> = {}): Promise<Rig> {
  const base = await libraryRig(TMP);
  const outside = path.join(base.base, 'Downloads');
  await nodeFs.mkdir(outside, { recursive: true });
  let n = 0;
  const self: Rig = {
    ...base,
    outside,
    picks: [],
    sources: undefined as never,
    store: (more = {}) =>
      createSourceStore({
        libraryDir: base.root,
        handles: base.handles,
        guard: base.guard,
        log: base.log,
        queue: base.queue,
        pickFiles: () => Promise.resolve(self.picks),
        randomHex: () => (++n).toString(16).padStart(32, '0'),
        retry: { sleep: () => Promise.resolve() },
        ...extra,
        ...more,
      }),
    async file(name, bytes) {
      const full = path.join(outside, name);
      await nodeFs.writeFile(full, bytes);
      return full;
    },
    async pickOne(filePath) {
      self.picks = [filePath];
      const [picked] = await self.sources.pick('files');
      if (picked === undefined) throw new Error('the file was not picked');
      return picked;
    },
  };
  (self as { sources: SourceStore }).sources = self.store();
  return self;
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const sourcesOf = async (folder: string): Promise<string[]> => (await nodeFs.readdir(path.join(folder, 'sources')).catch(() => [] as string[])).sort();
const couldNotCopy = (detail: string): AddSourceResult => ({ ok: false, reason: 'could-not-copy', detail });

describe('sources.pick', () => {
  it('gives one opaque token per picked file, with its name and size and never its path', async () => {
    const r = await rig();
    const a = await r.file('Bid Set.pdf', pdfBytes(5000));
    const b = await r.file('M-101.pdf', pdfBytes(700));
    r.picks = [a, b];
    const picked = await r.sources.pick('files');
    expect(picked).toEqual([
      { token: `pf_${'1'.padStart(32, '0')}`, name: 'Bid Set.pdf', byteLength: 5000 },
      { token: `pf_${'2'.padStart(32, '0')}`, name: 'M-101.pdf', byteLength: 700 },
    ]);
    expect(JSON.stringify(picked)).not.toContain('Downloads');
    expect(JSON.stringify(r.lines)).not.toContain('Downloads');
  });

  it('gives nothing when the dialog was cancelled', async () => {
    const r = await rig();
    await expect(r.sources.pick('files')).resolves.toEqual([]);
  });

  it('leaves out a folder and a file that is not there, and says so in the log without a path', async () => {
    const r = await rig();
    const good = await r.file('good.pdf', pdfBytes(100));
    r.picks = [r.outside, path.join(r.outside, 'gone.pdf'), good];
    const picked = await r.sources.pick('files');
    expect(picked.map((p) => p.name)).toEqual(['good.pdf']);
    expect(r.lines.filter((l) => l.startsWith('warn sources.pick'))).toHaveLength(2);
    expect(JSON.stringify(r.lines)).not.toContain('Downloads');
  });

  it("picking a folder is not built: it names the member", async () => {
    const r = await rig();
    const thrown = await rejection(r.sources.pick('folder'));
    expect(thrown).toBeInstanceOf(NotImplementedInThisStage);
    expect((thrown as NotImplementedInThisStage).member).toBe("sources.pick('folder')");
  });

  it('refuses a second dialog while one is open, and allows one again afterwards', async () => {
    const open: ((paths: string[]) => void)[] = [];
    const r = await rig({ pickFiles: () => new Promise<string[]>((resolve) => void open.push(resolve)) });
    const first = r.sources.pick('files');
    await expect(r.sources.pick('files')).rejects.toThrow(new Refused(REFUSAL_DIALOG_OPEN));
    await vi.waitFor(() => {
      expect(open).toHaveLength(1);
    });
    open[0]?.([]);
    await expect(first).resolves.toEqual([]);
    const again = r.sources.pick('files');
    await vi.waitFor(() => {
      expect(open).toHaveLength(2);
    });
    open[1]?.([]);
    await expect(again).resolves.toEqual([]);
  });

  it('a dialog that fails does not leave the store believing it is still open', async () => {
    let fail = true;
    const r = await rig({ pickFiles: () => (fail ? Promise.reject(new Error('the dialog broke')) : Promise.resolve([])) });
    await expect(r.sources.pick('files')).rejects.toThrow('the dialog broke');
    fail = false;
    await expect(r.sources.pick('files')).resolves.toEqual([]);
  });
});

describe('sources.add: the copy', () => {
  it('copies the file to sources/<sourceId>.pdf and returns its name, kind, size and SHA-256', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const bytes = Buffer.from('%PDF-1.7\npipe takeoff\n', 'latin1');
    const picked = await r.pickOne(await r.file('whatever its name is.PDF', bytes));
    const result = await r.sources.add(handle, picked, ID);
    expect(result).toEqual({
      ok: true,
      file: `${ID}.pdf`,
      kind: 'pdf',
      byteLength: 22,
      // Computed outside this program, with `sha256sum` and with Python's hashlib.
      sha256: '7c58d0abdae164e548ab622fc793a4f995ca59d0dc41b1eaeaa7838b5aead6b5',
    });
    expect(await sourcesOf(folder)).toEqual([`${ID}.pdf`]);
    expect(await nodeFs.readFile(path.join(folder, 'sources', `${ID}.pdf`))).toEqual(bytes);
    // The picked file itself is untouched.
    expect(await nodeFs.readFile(path.join(r.outside, 'whatever its name is.PDF'))).toEqual(bytes);
    expect(r.sources.discardable(handle)).toEqual([`${ID}.pdf`]);
  });

  it('hashes a file of several pieces exactly: the digest equals two independent computations', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const size = 3 * 1024 * 1024 + 17;
    expect(size).toBeGreaterThan(2 * COPY_CHUNK_BYTES);
    const bytes = pdfBytes(size);
    const result = await r.sources.add(handle, await r.pickOne(await r.file('big.pdf', bytes)), ID);
    if (!result.ok) throw new Error(result.detail);
    expect(result.byteLength).toBe(size);
    // 1. Python's hashlib over the same bytes (computed when this test was written).
    expect(result.sha256).toBe('c193c55735439d1987f11d2b2858a1aa37fac2e98534c67ba18057d47354800b');
    // 2. WebCrypto over the bytes of the stored copy, read back from disk.
    const stored = await nodeFs.readFile(path.join(folder, 'sources', result.file));
    expect(Buffer.from(await webcrypto.subtle.digest('SHA-256', stored)).toString('hex')).toBe(result.sha256);
    expect(stored.equals(bytes)).toBe(true);
  });

  it('copies an empty-tailed file whose size is an exact number of pieces', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const bytes = pdfBytes(COPY_CHUNK_BYTES);
    const result = await r.sources.add(handle, await r.pickOne(await r.file('exact.pdf', bytes)), ID);
    expect(result).toMatchObject({ ok: true, byteLength: COPY_CHUNK_BYTES, sha256: sha256(bytes) });
    expect((await nodeFs.readFile(path.join(folder, 'sources', `${ID}.pdf`))).equals(bytes)).toBe(true);
  });

  it('writes under a temp name, flushes the copy, renames it, then flushes the folder (not on Windows)', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const steps: string[] = [];
      const fs: SourceFs = {
        ...realFs,
        open: (async (file: string, flags?: string | number, mode?: number) => {
          const name = path.basename(file);
          const label = isDotTempName(name) ? 'temp' : name === 'sources' ? 'folder' : 'picked';
          if (label === 'folder' && process.platform === 'win32') {
            // The 'linux' pass pretends to be POSIX, but on a Windows host a folder cannot be
            // opened as a file, so its flush is recorded here instead of being done.
            steps.push(`open ${label} ${String(flags)}`);
            return {
              sync: () => {
                steps.push(`sync ${label}`);
                return Promise.resolve();
              },
              close: () => Promise.resolve(),
            } as unknown as Awaited<ReturnType<typeof nodeFs.open>>;
          }
          const handle = await nodeFs.open(file, flags, mode);
          steps.push(`open ${label} ${String(flags)}`);
          const sync = handle.sync.bind(handle);
          handle.sync = async () => {
            steps.push(`sync ${label}`);
            await sync();
          };
          return handle;
        }) as SourceFs['open'],
        rename: async (from, to) => {
          steps.push(`rename ${isDotTempName(path.basename(String(from))) ? 'temp' : '?'} -> ${path.basename(String(to))}`);
          await nodeFs.rename(from, to);
        },
      };
      const r = await rig({ fs, platform });
      const { handle } = await r.project('Job');
      const result = await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(3000))), ID);
      expect(result.ok, platform).toBe(true);
      expect(steps, platform).toEqual(['open picked r', 'open temp wx', 'sync temp', `rename temp -> ${ID}.pdf`, ...(platform === 'win32' ? [] : ['open folder r', 'sync folder'])]);
    }
  });

  it('the temp name is .<sourceId>-<pid>-<random>.tmp inside the sources folder', async () => {
    let tempName = '';
    const fs: SourceFs = {
      ...realFs,
      rename: async (from, to) => {
        tempName = path.relative(path.dirname(String(to)), String(from));
        await nodeFs.rename(from, to);
      },
    };
    const r = await rig({ fs });
    const { handle } = await r.project('Job');
    await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    expect(tempName).toMatch(new RegExp(`^\\.${ID}-${String(process.pid)}-[0-9a-f]{12}\\.tmp$`));
  });

  it('a rename that meets a sharing violation is tried again', async () => {
    let failures = 2;
    const fs: SourceFs = {
      ...realFs,
      rename: async (from, to) => {
        if (failures-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        await nodeFs.rename(from, to);
      },
    };
    const r = await rig({ fs });
    const { handle, folder } = await r.project('Job');
    const result = await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    expect(result.ok).toBe(true);
    expect(await sourcesOf(folder)).toEqual([`${ID}.pdf`]);
  });

  it('the same picked file can be added twice under two ids (the same drawing at two scales)', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const picked = await r.pickOne(await r.file('a.pdf', pdfBytes(300)));
    expect((await r.sources.add(handle, picked, ID)).ok).toBe(true);
    expect((await r.sources.add(handle, picked, ID2)).ok).toBe(true);
    expect(await sourcesOf(folder)).toEqual([`${ID2}.pdf`, `${ID}.pdf`].sort());
  });
});

const realFs: SourceFs = {
  open: nodeFs.open.bind(nodeFs),
  rename: nodeFs.rename.bind(nodeFs),
  unlink: nodeFs.unlink.bind(nodeFs),
  stat: nodeFs.stat.bind(nodeFs),
  mkdir: (p) => nodeFs.mkdir(p),
  readdir: (p) => nodeFs.readdir(p),
};

describe('sources.add: main names the type, from the first bytes', () => {
  const unsupported: [string, string, Uint8Array][] = [
    ['a PNG', 'scan.png', PNG_BYTES],
    ['a JPEG', 'scan.jpg', JPEG_BYTES],
    ['a TIFF (little-endian)', 'scan.tif', TIFF_LE_BYTES],
    ['a TIFF (big-endian)', 'scan.tiff', TIFF_BE_BYTES],
    ['a PNG that is called .pdf', 'really a png.pdf', PNG_BYTES],
    ['a JPEG that carries %PDF- further in', 'tricky.pdf', Buffer.concat([JPEG_BYTES, Buffer.from('%PDF-1.7\n')])],
    ['text', 'notes.pdf', Buffer.from('Just some notes about the job.\n')],
    ['an empty file', 'empty.pdf', new Uint8Array(0)],
    ['a program', 'setup.exe', Buffer.from('MZ\u0090\u0000', 'latin1')],
    ['%PDF- that starts after the first 1024 bytes', 'late.pdf', Buffer.concat([Buffer.alloc(1024, 0x20), Buffer.from('%PDF-1.7\n')])],
    ['%PDF- that is cut by the 1024-byte line', 'cut.pdf', Buffer.concat([Buffer.alloc(1020, 0x20), Buffer.from('%PDF-1.7\n')])],
  ];

  it.each(unsupported)('%s is refused as unsupported before anything is copied', async (_what, name, bytes) => {
    const r = await rig();
    const { handle } = await r.project('Job');
    const picked = await r.pickOne(await r.file(name, bytes));
    const before = await snapshot(r.root);
    await expect(r.sources.add(handle, picked, ID)).resolves.toEqual({ ok: false, reason: 'unsupported', detail: ONLY_PDF_MESSAGE });
    // Not even the sources folder was made.
    expect(await snapshot(r.root)).toEqual(before);
    expect(r.sources.discardable(handle)).toEqual([]);
  });

  it('a PDF is a PDF whatever it is called, and %PDF- may start anywhere in the first 1024 bytes', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const late = Buffer.concat([Buffer.alloc(1019, 0x20), Buffer.from('%PDF-1.7\n%%EOF\n')]);
    await expect(r.sources.add(handle, await r.pickOne(await r.file('drawing.txt', pdfBytes(200))), ID)).resolves.toMatchObject({ ok: true, file: `${ID}.pdf`, kind: 'pdf' });
    await expect(r.sources.add(handle, await r.pickOne(await r.file('junk first.png', late)), ID2)).resolves.toMatchObject({ ok: true, file: `${ID2}.pdf`, kind: 'pdf', sha256: sha256(late) });
    expect(await sourcesOf(folder)).toEqual([`${ID2}.pdf`, `${ID}.pdf`].sort());
  });

  it('a file that changes type under the same name after it was picked is judged by what it is when it is copied', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const filePath = await r.file('drawing.pdf', pdfBytes(500));
    const picked = await r.pickOne(filePath);
    // Same name, same size, now a PNG.
    await nodeFs.writeFile(filePath, Buffer.concat([PNG_BYTES, Buffer.alloc(500 - PNG_BYTES.length)]));
    await expect(r.sources.add(handle, picked, ID)).resolves.toEqual({ ok: false, reason: 'unsupported', detail: ONLY_PDF_MESSAGE });
    expect(await sourcesOf(folder)).toEqual([]);
  });

  it('a file replaced by another PDF after it was picked: the answer describes the bytes that were copied', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const filePath = await r.file('drawing.pdf', pdfBytes(500));
    const picked = await r.pickOne(filePath);
    const newer = Buffer.concat([Buffer.from('%PDF-2.0\n'), Buffer.alloc(900, 0x41)]);
    await nodeFs.writeFile(filePath, newer);
    const result = await r.sources.add(handle, picked, ID);
    expect(result).toEqual({ ok: true, file: `${ID}.pdf`, kind: 'pdf', byteLength: newer.length, sha256: sha256(newer) });
    expect((await nodeFs.readFile(path.join(folder, 'sources', `${ID}.pdf`))).equals(newer)).toBe(true);
  });

  it('a file that changes type between the look at its first bytes and the copy is not kept', async () => {
    // What was checked is what is kept: the first bytes copied must be the bytes the type was read from.
    let pickedPath = '';
    const fs: SourceFs = {
      ...realFs,
      open: (async (file: string, flags?: string | number, mode?: number) => {
        const handle = await nodeFs.open(file, flags, mode);
        if (file !== pickedPath) return handle;
        const read = handle.read.bind(handle) as (...args: unknown[]) => Promise<unknown>;
        let reads = 0;
        (handle as { read: unknown }).read = async (...args: unknown[]) => {
          const result = await read(...args);
          // Right after main has read the first bytes: the file becomes a PNG of the same size.
          if (reads++ === 0) await nodeFs.writeFile(pickedPath, Buffer.concat([PNG_BYTES, Buffer.alloc(5000 - PNG_BYTES.length)]));
          return result;
        };
        return handle;
      }) as SourceFs['open'],
    };
    const r = await rig({ fs });
    const { handle, folder } = await r.project('Job');
    pickedPath = await r.file('drawing.pdf', pdfBytes(5000));
    const picked = await r.pickOne(pickedPath);
    await expect(r.sources.add(handle, picked, ID)).resolves.toEqual(couldNotCopy(DETAIL_CHANGED_WHILE_COPYING));
    expect(await sourcesOf(folder)).toEqual([]); // no copy and no temp file
    expect(r.lines.filter((l) => l.startsWith('error sources.add failed'))).toHaveLength(1);
  });
});

describe('sources.add: what is refused (section 12, rules 2 and 8)', () => {
  it('an unknown, forged or stale handle is refused and nothing is read or written', async () => {
    const r = await rig();
    await r.project('Job');
    const picked = await r.pickOne(await r.file('a.pdf', pdfBytes(300)));
    const otherRun = createHandleTable().issue('Job', path.join(r.root, 'Job')).handle;
    const before = await snapshot(r.base);
    for (const handle of [`ph_${'0'.repeat(32)}`, otherRun, path.join(r.root, 'Job'), '../Job', 'Job', '', null, undefined, 7, {}]) {
      const thrown = await rejection(r.sources.add(handle as ProjectHandle, picked, ID));
      expect(thrown, JSON.stringify(handle)).toEqual(new Refused(REFUSAL_UNKNOWN_HANDLE));
    }
    expect(await snapshot(r.base)).toEqual(before);
  });

  it('a project that was listed but not opened in this run is not written to', async () => {
    const r = await rig();
    const { folder } = await r.project('Job');
    // The next run of the program: the project is listed, and its handle is new and not open.
    const next = await libraryRig(TMP);
    await nodeFs.rm(next.root, { recursive: true, force: true });
    await nodeFs.cp(r.root, next.root, { recursive: true });
    const [listed] = await next.library.list();
    if (listed === undefined) throw new Error('the project is not listed');
    const sources = createSourceStore({ libraryDir: next.root, handles: next.handles, guard: next.guard, log: next.log, queue: next.queue, pickFiles: () => Promise.resolve([path.join(r.outside, 'a.pdf')]) });
    await r.file('a.pdf', pdfBytes(300));
    const [picked] = await sources.pick('files');
    if (picked === undefined) throw new Error('not picked');
    await expect(sources.add(listed.handle, picked, ID)).rejects.toThrow(new Refused(REFUSAL_NOT_OPEN));
    expect(await sourcesOf(path.join(next.root, path.basename(folder)))).toEqual([]);
    // Once it has been opened, it may be.
    await next.library.load(listed.handle);
    await expect(sources.add(listed.handle, picked, ID)).resolves.toMatchObject({ ok: true });
  });

  it('an unknown, forged or stale token, or a token that does not match what was picked, is refused', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const filePath = await r.file('a.pdf', pdfBytes(300));
    const picked = await r.pickOne(filePath);
    // A token of another run of the program (another store), for the very same file.
    const otherRun = r.store({ randomHex: () => 'f'.repeat(32) });
    r.picks = [filePath];
    const [stale] = await otherRun.pick('files');
    const bad: [unknown, string][] = [
      [{ ...picked, token: `pf_${'9'.repeat(32)}` }, REFUSAL_UNKNOWN_TOKEN],
      [stale, REFUSAL_UNKNOWN_TOKEN],
      [{ ...picked, token: filePath }, REFUSAL_UNKNOWN_TOKEN],
      [{ ...picked, token: '../a.pdf' }, REFUSAL_UNKNOWN_TOKEN],
      [{ ...picked, token: 'constructor' }, REFUSAL_UNKNOWN_TOKEN],
      [{ ...picked, name: 'b.pdf' }, REFUSAL_TOKEN_MISMATCH],
      [{ ...picked, byteLength: 301 }, REFUSAL_TOKEN_MISMATCH],
    ];
    for (const [token, reason] of bad) {
      const thrown = await rejection(r.sources.add(handle, token as PickedFile, ID));
      expect(thrown, JSON.stringify(token)).toEqual(new Refused(reason));
    }
    expect(await sourcesOf(folder)).toEqual([]);
    // The token itself still works.
    await expect(r.sources.add(handle, picked, ID)).resolves.toMatchObject({ ok: true });
  });

  it('a source id that is not in the id form never becomes part of a path: could-not-copy, logged, nothing touched', async () => {
    const r = await rig();
    const { handle } = await r.project('Job');
    await r.project('Other job');
    const picked = await r.pickOne(await r.file('a.pdf', pdfBytes(300)));
    const before = await snapshot(r.base);
    const bad: unknown[] = [
      '..',
      '../../Other job/sources/x',
      '..\\..\\Other job\\sources\\x',
      `../${ID}`,
      `${ID}/..`,
      `${ID}.pdf`,
      `${ID}\u0000`,
      'CON',
      'con',
      'NUL',
      'COM1',
      'LPT1.pdf',
      'aux',
      'C:abcdefghj',
      ID.slice(0, 11),
      `${ID}a`,
      'abcdefghjkm ',
      'abcdefghjkm.',
      'abcdefghjk:$',
      '',
      null,
      undefined,
      5,
      {},
      [ID],
    ];
    for (const id of bad) {
      r.lines.length = 0;
      await expect(r.sources.add(handle, picked, id), String(id)).resolves.toEqual(couldNotCopy(DETAIL_BAD_SOURCE_ID));
      expect(r.lines, String(id)).toEqual(['warn refused sources.add: the source id is not a well-formed id']);
    }
    expect(await snapshot(r.base)).toEqual(before);
  });

  it('never replaces a stored source: a second add under the same id answers could-not-copy and leaves the first alone', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const first = pdfBytes(300);
    await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', first)), ID);
    const before = await snapshot(folder);
    r.lines.length = 0;
    const result = await r.sources.add(handle, await r.pickOne(await r.file('b.pdf', pdfBytes(900))), ID);
    expect(result).toEqual(couldNotCopy(DETAIL_SOURCE_EXISTS));
    expect(await snapshot(folder)).toEqual(before);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^error sources\.add refused for "Job": a file of source abcdefghjkmn is already there/);
    // Also when the file that is there has another extension, or differs only in case (one file on NTFS).
    const { handle: h2, folder: f2 } = await r.project('Job two');
    await nodeFs.mkdir(path.join(f2, 'sources'));
    await nodeFs.writeFile(path.join(f2, 'sources', `${ID}.png`), PNG_BYTES);
    await nodeFs.writeFile(path.join(f2, 'sources', `${ID2.toUpperCase()}.PDF`), first);
    const picked = await r.pickOne(await r.file('c.pdf', pdfBytes(100)));
    await expect(r.sources.add(h2, picked, ID)).resolves.toEqual(couldNotCopy(DETAIL_SOURCE_EXISTS));
    await expect(r.sources.add(h2, picked, ID2)).resolves.toEqual(couldNotCopy(DETAIL_SOURCE_EXISTS));
    expect(await sourcesOf(f2)).toEqual([`${ID2.toUpperCase()}.PDF`, `${ID}.png`].sort());
  });

  it('two adds under the same id at the same moment: exactly one is kept', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const a = await r.pickOne(await r.file('a.pdf', pdfBytes(40_000)));
    const b = await r.pickOne(await r.file('b.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40_000, 0x42)])));
    const results = await Promise.all([r.sources.add(handle, a, ID), r.sources.add(handle, b, ID)]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.find((x) => !x.ok)).toEqual(couldNotCopy(DETAIL_SOURCE_EXISTS));
    expect(await sourcesOf(folder)).toEqual([`${ID}.pdf`]);
    const kept = results.find((x) => x.ok);
    expect(kept?.ok === true && kept.sha256).toBe(sha256(await nodeFs.readFile(path.join(folder, 'sources', `${ID}.pdf`))));
  });

  it('a sources folder that is a link leading outside the library is refused, and nothing is written behind it', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const elsewhere = path.join(r.base, 'Elsewhere');
    await nodeFs.mkdir(elsewhere);
    await nodeFs.symlink(elsewhere, path.join(folder, 'sources'), dirLinkType);
    const picked = await r.pickOne(await r.file('a.pdf', pdfBytes(300)));
    const result = await r.sources.add(handle, picked, ID);
    expect(result).toEqual(couldNotCopy('the project’s sources folder is not inside your projects folder'));
    expect(await nodeFs.readdir(elsewhere)).toEqual([]);
    expect(r.lines.some((l) => l.startsWith('error sources.add refused for "Job": path guard'))).toBe(true);
  });

  it('a sources folder that is a link to ANOTHER project is refused too: a copy stays in its own project', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const other = await r.project('Other job');
    await nodeFs.mkdir(path.join(other.folder, 'sources'));
    await nodeFs.symlink(path.join(other.folder, 'sources'), path.join(folder, 'sources'), dirLinkType);
    const picked = await r.pickOne(await r.file('a.pdf', pdfBytes(300)));
    const result = await r.sources.add(handle, picked, ID);
    expect(result.ok).toBe(false);
    expect(await sourcesOf(other.folder)).toEqual([]);
  });

  it('a project folder that is a link leading outside is refused', async () => {
    // (A folder that passed the guard is remembered for the session, section 7; so this is
    // a folder the guard of this run has not seen yet.)
    const r = await rig();
    const elsewhere = path.join(r.base, 'Elsewhere');
    await nodeFs.mkdir(elsewhere);
    await nodeFs.mkdir(r.root, { recursive: true });
    const folder = path.join(r.root, 'Linked job');
    await nodeFs.symlink(elsewhere, folder, dirLinkType);
    const entry = r.handles.issue('Linked job', folder);
    entry.open = true;
    const picked = await r.pickOne(await r.file('a.pdf', pdfBytes(300)));
    const result = await r.sources.add(entry.handle, picked, ID);
    expect(result).toEqual(couldNotCopy('the project’s sources folder is not inside your projects folder'));
    expect(await nodeFs.readdir(elsewhere)).toEqual([]);
  });
});

describe('sources.add: when the copy fails', () => {
  it('a full disk in the middle of the copy: could-not-copy with the reason, and no file and no temp file is left', async () => {
    let writes = 0;
    const fs: SourceFs = {
      ...realFs,
      open: (async (file: string, flags?: string | number, mode?: number) => {
        const handle = await nodeFs.open(file, flags, mode);
        if (!isDotTempName(path.basename(file))) return handle;
        const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>;
        (handle as { write: unknown }).write = (...args: unknown[]) => {
          if (writes++ === 1) return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
          return write(...args);
        };
        return handle;
      }) as SourceFs['open'],
    };
    const r = await rig({ fs });
    const { handle, folder } = await r.project('Job');
    const picked = await r.pickOne(await r.file('big.pdf', pdfBytes(2 * COPY_CHUNK_BYTES + 5)));
    await expect(r.sources.add(handle, picked, ID)).resolves.toEqual(couldNotCopy('the disk is full'));
    expect(writes).toBe(2);
    expect(await sourcesOf(folder)).toEqual([]);
    expect(r.sources.discardable(handle)).toEqual([]);
    // The id is free again.
    await expect(r.store().add(handle, picked, ID)).rejects.toThrow(new Refused(REFUSAL_UNKNOWN_TOKEN));
  });

  it('a picked file that has gone says so, without a path', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const filePath = await r.file('a.pdf', pdfBytes(300));
    const picked = await r.pickOne(filePath);
    await nodeFs.rm(filePath);
    const result = await r.sources.add(handle, picked, ID);
    expect(result).toEqual(couldNotCopy('the file is no longer where it was picked'));
    expect(await sourcesOf(folder)).toEqual([]);
  });

  it('names the cause in plain words and never with a path', () => {
    const err = (code: string): Error => Object.assign(new Error(`${code}: something, open 'C:\\Users\\someone\\a.pdf'`), { code });
    expect(copyFailureCause(err('ENOSPC'))).toBe('the disk is full');
    expect(copyFailureCause(err('EROFS'))).toBe('the disk is read-only');
    expect(copyFailureCause(err('EBUSY'))).toBe('the file is in use by another program, or Windows did not allow it (EBUSY)');
    expect(copyFailureCause(err('EIO'))).toBe('the file could not be copied (EIO)');
    expect(copyFailureCause(new Error("cannot open 'C:\\Users\\someone\\a.pdf'"))).toBe('the file could not be copied');
  });

  describe('a kill in the middle of the copy', () => {
    const script = path.join(TMP, 'copy-crash-child.mjs');
    beforeAll(async () => {
      await nodeFs.mkdir(TMP, { recursive: true });
      buildSync({ entryPoints: [path.join(import.meta.dirname, 'copyCrashChild.ts')], outfile: script, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' });
    });

    it('leaves only a temp file, never a half-written <sourceId>.pdf; the next open after 60 s removes it', async () => {
      const base = await libraryRig(TMP);
      const filePath = path.join(base.base, 'big.pdf');
      const size = 3 * COPY_CHUNK_BYTES + 123;
      await nodeFs.writeFile(filePath, pdfBytes(size));
      const env = { ...process.env };
      delete env.NODE_OPTIONS;
      const child = spawn(process.execPath, [script, base.root, filePath, ID], { env, stdio: ['ignore', 'pipe', 'inherit'] });
      const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()));
      let out = '';
      let killedAt = -1;
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
        const copied = /^COPIED (\d+)$/m.exec(out);
        if (copied !== null && killedAt < 0) {
          killedAt = Number(copied[1]);
          child.kill('SIGKILL');
        }
      });
      await exited;
      expect(out).not.toContain('DONE');
      // The kill landed after the first piece and before the rest.
      expect(killedAt).toBe(COPY_CHUNK_BYTES);
      const folderName = /^FOLDER (.+)$/m.exec(out)?.[1] ?? '';
      const sourcesDir = path.join(base.root, folderName, 'sources');
      const left = await nodeFs.readdir(sourcesDir);
      expect(left).toHaveLength(1);
      const temp = left[0] ?? '';
      expect(temp).toMatch(new RegExp(`^\\.${ID}-\\d+-[0-9a-f]{12}\\.tmp$`));
      const tempSize = (await nodeFs.stat(path.join(sourcesDir, temp))).size;
      expect(tempSize).toBeGreaterThan(0);
      expect(tempSize).toBeLessThan(size);

      // The next run: the project is listed and opens. A young temp file may belong to a copy
      // that is running, so it stays; once it is older than 60 s the open removes it.
      const [listed] = await base.library.list();
      if (listed === undefined) throw new Error('the project is not listed');
      await expect(base.library.load(listed.handle)).resolves.toMatchObject({ ok: true });
      expect(await nodeFs.readdir(sourcesDir)).toEqual([temp]);
      const old = new Date(Date.now() - 61_000);
      await nodeFs.utimes(path.join(sourcesDir, temp), old, old);
      await expect(base.library.load(listed.handle)).resolves.toMatchObject({ ok: true });
      expect(await nodeFs.readdir(sourcesDir)).toEqual([]);
    }, 120_000);
  });
});

describe('temp files left by a crash', () => {
  it('are removed from sources and thumbs at the next open when older than 60 s, and only when the project opens', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const old = new Date(Date.now() - 5 * 60_000);
    const names = { oldSource: `.${ID}-4242-0123456789ab.tmp`, youngSource: `.${ID2}-4242-ba9876543210.tmp`, oldThumb: `.${ID}-4242-aaaaaaaaaaaa.tmp` };
    for (const dir of ['sources', 'thumbs']) await nodeFs.mkdir(path.join(folder, dir));
    await nodeFs.writeFile(path.join(folder, 'sources', names.oldSource), 'partial');
    await nodeFs.writeFile(path.join(folder, 'sources', names.youngSource), 'partial');
    await nodeFs.writeFile(path.join(folder, 'thumbs', names.oldThumb), 'partial');
    await nodeFs.writeFile(path.join(folder, 'sources', `${ID}.pdf`), pdfBytes(100));
    await nodeFs.writeFile(path.join(folder, 'sources', 'notes.tmp'), 'not ours: no leading dot');
    for (const p of [path.join('sources', names.oldSource), path.join('thumbs', names.oldThumb), path.join('sources', `${ID}.pdf`), path.join('sources', 'notes.tmp')]) await nodeFs.utimes(path.join(folder, p), old, old);

    // A project that is refused is not touched at all.
    const good = await nodeFs.readFile(path.join(folder, 'project.json'));
    await nodeFs.writeFile(path.join(folder, 'project.json'), '{ not json');
    const before = await snapshot(folder);
    await expect(r.library.load(handle)).resolves.toMatchObject({ ok: false });
    expect(await snapshot(folder)).toEqual(before);

    await nodeFs.writeFile(path.join(folder, 'project.json'), good);
    await expect(r.library.load(handle)).resolves.toMatchObject({ ok: true });
    expect((await nodeFs.readdir(path.join(folder, 'sources'))).sort()).toEqual([names.youngSource, `${ID}.pdf`, 'notes.tmp'].sort());
    expect(await nodeFs.readdir(path.join(folder, 'thumbs'))).toEqual([]);
  });

  it('a sources folder that is a link leading outside is not cleaned', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const elsewhere = path.join(r.base, 'Elsewhere');
    await nodeFs.mkdir(elsewhere);
    const temp = path.join(elsewhere, `.${ID}-4242-0123456789ab.tmp`);
    await nodeFs.writeFile(temp, 'someone else’s file');
    const old = new Date(Date.now() - 5 * 60_000);
    await nodeFs.utimes(temp, old, old);
    await nodeFs.symlink(elsewhere, path.join(folder, 'sources'), dirLinkType);
    await expect(r.library.load(handle)).resolves.toMatchObject({ ok: true });
    expect(await nodeFs.readdir(elsewhere)).toHaveLength(1);
  });
});

describe('sources.discard', () => {
  it('deletes a copy that add made in this run and that no save has named', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    await r.sources.add(handle, await r.pickOne(await r.file('b.pdf', pdfBytes(400))), ID2);
    await r.sources.discard(handle, `${ID}.pdf`);
    expect(await sourcesOf(folder)).toEqual([`${ID2}.pdf`]);
    expect(r.sources.discardable(handle)).toEqual([`${ID2}.pdf`]);
    // Once only.
    await expect(r.sources.discard(handle, `${ID}.pdf`)).rejects.toThrow(new Refused(REFUSAL_NOT_DISCARDABLE));
  });

  it('refuses a copy that a save has named, whether or not that save succeeded, and the file stays', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    await r.sources.add(handle, await r.pickOne(await r.file('b.pdf', pdfBytes(400))), ID2);
    // What main receives is not checked yet; only the names are read from it. This save would fail.
    r.sources.saveReceived(handle, { format: 'not even a project file', doc: { sources: { [ID]: { id: ID, file: `${ID}.pdf` } } } });
    await expect(r.sources.discard(handle, `${ID}.pdf`)).rejects.toThrow(new Refused(REFUSAL_NOT_DISCARDABLE));
    expect(await sourcesOf(folder)).toEqual([`${ID2}.pdf`, `${ID}.pdf`].sort());
    // The copy the save did not name can still go.
    await r.sources.discard(handle, `${ID2}.pdf`);
    expect(await sourcesOf(folder)).toEqual([`${ID}.pdf`]);
  });

  it('through the handlers: project.save takes the copy off the list before it writes', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    const added = await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    if (!added.ok) throw new Error(added.detail);
    const handlers = createHandlers({
      appInfo: { appVersion: '0.1.0', testMode: false, packaged: false, logLocation: '', versions: { electron: '', chrome: '', node: '' } },
      library: r.library,
      sources: r.sources,
      tiles: undefined as never,
      thumbs: { saveReceived: () => undefined } as never,
      closeGate: undefined as never,
      log: r.log,
      isOpenProject: () => false,
      takeStartupNotice: () => null,
    });
    const loaded = await r.library.load(handle);
    if (!loaded.ok) throw new Error(loaded.problem);
    const source = { id: ID, kind: 'pdf', file: added.file, originalName: 'a.pdf', byteLength: added.byteLength, sha256: added.sha256, pageCount: 1, importedAt: loaded.file.savedAt };
    const file = { ...loaded.file, doc: { ...loaded.file.doc, sources: { [ID]: source } } };
    await expect(handlers.projectSave([handle, file])).resolves.toEqual({ ok: true });
    await expect(handlers.sourcesDiscard([handle, added.file])).rejects.toThrow(new Refused(REFUSAL_NOT_DISCARDABLE));
    expect(await sourcesOf(folder)).toEqual([added.file]);
  });

  it('refuses a file of a previous run, a file add never made, and a name that is not a bare <id>.<ext>', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    await nodeFs.writeFile(path.join(folder, 'sources', `${ID2}.pdf`), pdfBytes(100));
    const before = await snapshot(r.root);
    // The next run of the program: its list is empty.
    await expect(r.store().discard(handle, `${ID}.pdf`)).rejects.toThrow(new Refused(REFUSAL_NOT_DISCARDABLE));
    await expect(r.sources.discard(handle, `${ID2}.pdf`)).rejects.toThrow(new Refused(REFUSAL_NOT_DISCARDABLE));
    for (const name of ['project.json', `../sources/${ID}.pdf`, `..\\${ID}.pdf`, `sources/${ID}.pdf`, `${ID}.exe`, `${ID}.PDF`, `.${ID}-1-abc.tmp`, 'CON.pdf', '', null, 5, {}]) {
      expect(await rejection(r.sources.discard(handle, name as string)), JSON.stringify(name)).toBeInstanceOf(Refused);
    }
    for (const bad of [`ph_${'0'.repeat(32)}`, 'Job', null]) {
      expect(await rejection(r.sources.discard(bad as ProjectHandle, `${ID}.pdf`)), String(bad)).toEqual(new Refused(REFUSAL_UNKNOWN_HANDLE));
    }
    expect(await snapshot(r.root)).toEqual(before);
  });

  it('the list is per project: the same file name in another project is not on it', async () => {
    const r = await rig();
    const a = await r.project('Job');
    const b = await r.project('Other job');
    await r.sources.add(a.handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    await nodeFs.mkdir(path.join(b.folder, 'sources'));
    await nodeFs.writeFile(path.join(b.folder, 'sources', `${ID}.pdf`), pdfBytes(100));
    await expect(r.sources.discard(b.handle, `${ID}.pdf`)).rejects.toThrow(new Refused(REFUSAL_NOT_DISCARDABLE));
    expect(await sourcesOf(b.folder)).toEqual([`${ID}.pdf`]);
    // A save of the other project does not take this project's copy off its list.
    r.sources.saveReceived(b.handle, { doc: { sources: { [ID]: { file: `${ID}.pdf` } } } });
    await r.sources.discard(a.handle, `${ID}.pdf`);
    expect(await sourcesOf(a.folder)).toEqual([]);
  });

  it('a copy that is already gone counts as discarded', async () => {
    const r = await rig();
    const { handle, folder } = await r.project('Job');
    await r.sources.add(handle, await r.pickOne(await r.file('a.pdf', pdfBytes(300))), ID);
    await nodeFs.rm(path.join(folder, 'sources', `${ID}.pdf`));
    await expect(r.sources.discard(handle, `${ID}.pdf`)).resolves.toBeUndefined();
    expect(r.sources.discardable(handle)).toEqual([]);
  });

  it('reads the names a save gives from anything without failing', () => {
    expect(sourceFilesNamedBy({ doc: { sources: { a: { file: 'x.pdf' }, b: { file: 5 }, c: null, d: 'y.pdf' } } })).toEqual(['x.pdf']);
    for (const odd of [null, undefined, 5, 'x', [], { doc: null }, { doc: { sources: [] } }, { doc: { sources: 'x' } }]) expect(sourceFilesNamedBy(odd)).toEqual([]);
  });
});
