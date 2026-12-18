/**
 * The path guard (docs/ARCHITECTURE.md section 7, "Writes stay inside their root", and
 * section 15, ptk://).
 *
 * Two layers:
 *  1. Lexical rules on every path segment, the same on every platform, so a name that is
 *     refused on Windows is refused in the Linux tests too (`resolveInsideRoot`,
 *     `resolveRelPathInsideRoot`). Promoted from the toolchain spike.
 *  2. A real-path check: the real path of the target folder must lie inside the real path of
 *     its root, so a junction or link inside a project folder cannot redirect a write
 *     (`createRealPathGuard`).
 *
 * The device-name test is the core's `isWindowsDeviceName`, the one such test in the program.
 */
import nodeFs from 'node:fs/promises';
import nodePath from 'node:path';
import { isWindowsDeviceName } from '../core/index';

/** The subset of node:path used here, so tests can run the Windows rules on Linux (path.win32). */
export interface PathImpl {
  readonly sep: string;
  resolve(...segments: string[]): string;
  relative(from: string, to: string): string;
  isAbsolute(path: string): boolean;
}

export type GuardResult =
  | { readonly ok: true; readonly path: string; readonly segments: readonly string[] }
  | { readonly ok: false; readonly reason: string };

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** Why `segment` may not be one step of a path below a root, or null when it may. */
export function segmentProblem(segment: string): string | null {
  if (segment === '') return 'empty segment';
  if (segment === '.' || segment === '..') return 'dot segment';
  if (segment.includes('/') || segment.includes('\\')) return 'path separator inside a segment';
  if (segment.includes(':')) return 'colon in segment';
  if (hasControlChar(segment)) return 'control character';
  if (segment.endsWith('.') || segment.endsWith(' ')) return 'trailing dot or space';
  if (isWindowsDeviceName(segment)) return 'reserved device name';
  return null;
}

/**
 * Maps the path part of a URL onto a file below `root`, or refuses.
 *
 * `urlPathname` is URL.pathname exactly as the URL parser produced it: still percent-encoded.
 * The rules are deliberately stricter than "does the resolved path start with root":
 *
 *  - every segment is percent-decoded exactly once, and validated AFTER decoding
 *    (the URL parser already collapsed plain "../", but "%2e%2e%2f" style segments reach us);
 *  - no empty, "." or ".." segments;
 *  - no "/" or "\" inside a decoded segment (encoded separators);
 *  - no ":" (drive letters, NTFS alternate data streams), no control characters, no NUL;
 *  - no segment ending in "." or " " (Win32 silently strips them: "secret.txt." opens "secret.txt");
 *  - no Windows device names (CON, NUL, COM1 ..., also "NUL .txt");
 *  - finally the joined path must still be inside root.
 *
 * Symbolic links are NOT resolved here: callers also compare real paths (`createRealPathGuard`).
 */
export function resolveInsideRoot(root: string, urlPathname: string, p: PathImpl = nodePath): GuardResult {
  if (typeof urlPathname !== 'string' || !urlPathname.startsWith('/')) return { ok: false, reason: 'pathname must start with /' };
  const segments: string[] = [];
  for (const raw of urlPathname.slice(1).split('/')) {
    try {
      segments.push(decodeURIComponent(raw));
    } catch {
      return { ok: false, reason: 'malformed percent-encoding' };
    }
  }
  return resolveSegmentsInsideRoot(root, segments, p);
}

/**
 * The same rules for a relative path made of names ("sources/Ab3xK9mQ2pLw.pdf").
 * Only "/" separates segments; nothing is percent-decoded.
 */
export function resolveRelPathInsideRoot(root: string, relPath: string, p: PathImpl = nodePath): GuardResult {
  if (typeof relPath !== 'string') return { ok: false, reason: 'not a string' };
  return resolveSegmentsInsideRoot(root, relPath.split('/'), p);
}

/** The same rules for segments that are already separate. */
export function resolveSegmentsInsideRoot(root: string, segments: readonly string[], p: PathImpl = nodePath): GuardResult {
  if (segments.length === 0) return { ok: false, reason: 'no file named' };
  for (const segment of segments) {
    if (typeof segment !== 'string') return { ok: false, reason: 'not a string' };
    const problem = segmentProblem(segment);
    if (problem !== null) return { ok: false, reason: problem };
  }
  const resolvedRoot = p.resolve(root);
  const resolved = p.resolve(resolvedRoot, ...segments);
  if (!isInside(resolvedRoot, resolved, p)) return { ok: false, reason: 'outside root' };
  return { ok: true, path: resolved, segments };
}

/** True when `candidate` is strictly below `root`. Both must already be resolved. */
export function isInside(root: string, candidate: string, p: PathImpl = nodePath): boolean {
  const prefix = root.endsWith(p.sep) ? root : root + p.sep;
  return candidate.startsWith(prefix) && candidate.length > prefix.length;
}

export type FolderCheck = { readonly ok: true; readonly realFolder: string } | { readonly ok: false; readonly reason: string };

export interface RealPathGuard {
  /**
   * Checks that the existing folder `folder` really lies inside `root` (or is `root` itself
   * when `allowRoot` is set): every step from the root to the folder passes the segment
   * rules, and the real path of the folder is inside the real path of the root. A folder
   * that passed is remembered for the session.
   */
  checkFolder(root: string, folder: string, options?: { allowRoot?: boolean }): Promise<FolderCheck>;
}

/**
 * The real-path layer. `realpath` is injectable for tests. A folder that does not exist is
 * refused (its real path cannot be known); results that passed are cached per folder for
 * the session, as section 7 specifies.
 */
export function createRealPathGuard(realpath: (path: string) => Promise<string> = (path) => nodeFs.realpath(path), p: PathImpl = nodePath): RealPathGuard {
  const passed = new Map<string, string>();
  return {
    async checkFolder(root, folder, options = {}) {
      const resolvedRoot = p.resolve(root);
      const resolvedFolder = p.resolve(folder);
      const cacheKey = `${resolvedRoot}\u0000${resolvedFolder}`;
      const cached = passed.get(cacheKey);
      if (cached !== undefined) return { ok: true, realFolder: cached };

      if (resolvedFolder !== resolvedRoot) {
        const rel = p.relative(resolvedRoot, resolvedFolder);
        if (rel === '' || p.isAbsolute(rel)) return { ok: false, reason: 'outside root' };
        for (const segment of rel.split(p.sep)) {
          const problem = segmentProblem(segment);
          if (problem !== null) return { ok: false, reason: problem };
        }
      } else if (!options.allowRoot) {
        return { ok: false, reason: 'the root itself is not a target' };
      }

      let realRoot: string;
      let realFolder: string;
      try {
        [realRoot, realFolder] = await Promise.all([realpath(resolvedRoot), realpath(resolvedFolder)]);
      } catch (err) {
        return { ok: false, reason: `cannot resolve the folder (${(err as NodeJS.ErrnoException).code ?? 'error'})` };
      }
      const same = realFolder === realRoot;
      if (same ? resolvedFolder !== resolvedRoot : !isInside(realRoot, realFolder, p)) return { ok: false, reason: 'resolves outside root' };
      passed.set(cacheKey, realFolder);
      return { ok: true, realFolder };
    },
  };
}

/** The part of node:fs/promises `ensureFolderInside` uses. */
export interface MkdirFs {
  mkdir(path: string): Promise<unknown>;
}

/**
 * A folder of one project (`sources`, `thumbs`), made when first needed. Besides the path
 * guard (the folder really lies inside the library), its real path must lie inside the real
 * path of ITS project folder: a link inside a project folder cannot lead a write into
 * another project either. The project folder itself is never made.
 */
export async function ensureProjectSubfolder(
  guard: RealPathGuard,
  libraryDir: string,
  projectFolderName: string,
  name: string,
  options: { fs?: MkdirFs; p?: PathImpl & Pick<typeof nodePath, 'join'> } = {},
): Promise<FolderCheck & { readonly folder: string }> {
  const p = options.p ?? nodePath;
  const made = await ensureFolderInside(guard, libraryDir, [projectFolderName, name], { existing: 1, ...options });
  if (!made.ok) return made;
  const project = await guard.checkFolder(libraryDir, p.join(libraryDir, projectFolderName));
  if (!project.ok) return { ...project, folder: made.folder };
  if (!isInside(project.realFolder, made.realFolder, p)) return { ok: false, reason: 'resolves outside its project folder', folder: made.folder };
  return made;
}

/**
 * Makes sure the folder `<root>/<segments...>` exists and really lies inside `root`, and
 * never makes a folder anywhere else on the way: the folders are made one step at a time,
 * and each step is checked (segment rules, real path inside the real path of the root)
 * before the next one is made inside it. So a link or junction somewhere along the way is
 * found before anything is created behind it.
 *
 * The first `existing` segments must be there already and are never made: a project's
 * `sources` folder is made when first needed, a project folder never is.
 */
export async function ensureFolderInside(
  guard: RealPathGuard,
  root: string,
  segments: readonly string[],
  options: { existing?: number; fs?: MkdirFs; p?: Pick<typeof nodePath, 'join'> } = {},
): Promise<FolderCheck & { readonly folder: string }> {
  const fs = options.fs ?? nodeFs;
  const p = options.p ?? nodePath;
  const existing = options.existing ?? 0;
  let folder = root;
  if (segments.length === 0) return { ok: false, reason: 'no folder named', folder };
  let last: FolderCheck = { ok: false, reason: 'no folder named' };
  for (const [index, segment] of segments.entries()) {
    const problem = segmentProblem(segment);
    if (problem !== null) return { ok: false, reason: problem, folder };
    folder = p.join(folder, segment);
    if (index >= existing) {
      try {
        // Not recursive: the parent has just been checked, so this makes one folder inside it.
        await fs.mkdir(folder);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false, reason: `cannot make the folder (${(err as NodeJS.ErrnoException).code ?? 'error'})`, folder };
      }
    }
    last = await guard.checkFolder(root, folder);
    if (!last.ok) return { ...last, folder };
  }
  return { ...last, folder };
}

export type RangeResult =
  | { readonly kind: 'full' }
  | { readonly kind: 'partial'; readonly start: number; readonly end: number }
  | { readonly kind: 'unsatisfiable' };

/**
 * Parses an HTTP Range header for a resource of `size` bytes (RFC 9110 section 14).
 * Only a single byte range is supported. Anything this function does not understand is
 * treated as "no Range header" (kind 'full'), which the RFC allows; a syntactically valid
 * range that cannot be satisfied gives 'unsatisfiable' (HTTP 416).
 * `end` is inclusive, as in Content-Range.
 */
export function parseRange(header: string | null | undefined, size: number): RangeResult {
  if (header == null) return { kind: 'full' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return { kind: 'full' };
  const [, a, b] = m;
  if (a === '' && b === '') return { kind: 'full' };
  if (a === '') {
    // suffix range: the last N bytes
    const n = Number(b);
    if (!Number.isSafeInteger(n)) return { kind: 'full' };
    if (n === 0 || size === 0) return { kind: 'unsatisfiable' };
    return { kind: 'partial', start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isSafeInteger(start)) return { kind: 'full' };
  if (start >= size) return { kind: 'unsatisfiable' };
  if (b === '') return { kind: 'partial', start, end: size - 1 };
  const end = Number(b);
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'full' };
  return { kind: 'partial', start, end: Math.min(end, size - 1) };
}
