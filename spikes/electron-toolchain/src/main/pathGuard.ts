import nodePath from 'node:path';

/** The subset of node:path used here, so tests can run the Windows rules on Linux (path.win32). */
export interface PathImpl {
  readonly sep: string;
  resolve(...segments: string[]): string;
}

export type GuardResult =
  | { readonly ok: true; readonly path: string; readonly segments: readonly string[] }
  | { readonly ok: false; readonly reason: string };

// Device names Win32 resolves in ANY directory, with or without an extension ("NUL.txt" is still NUL).
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/**
 * Maps the path part of a URL onto a file below `root`, or refuses.
 *
 * `urlPathname` is URL.pathname exactly as the URL parser produced it: still percent-encoded.
 * The rules are deliberately stricter than "does the resolved path start with root", and are
 * the same on every platform, so a URL that is refused on Windows is refused in Linux tests:
 *
 *  - every segment is percent-decoded exactly once, and validated AFTER decoding
 *    (the URL parser already collapsed plain "../", but "%2e%2e%2f" style segments reach us);
 *  - no empty, "." or ".." segments;
 *  - no "/" or "\" inside a decoded segment (encoded separators);
 *  - no ":" (drive letters, NTFS alternate data streams), no control characters, no NUL;
 *  - no segment ending in "." or " " (Win32 silently strips them: "secret.txt." opens "secret.txt");
 *  - no Windows device names (CON, NUL, COM1 ...);
 *  - finally the joined path must still be inside root.
 *
 * Symbolic links are NOT resolved here: callers that serve user-controlled folders must also
 * compare fs.realpath() of the result against fs.realpath() of the root (see localFiles.ts).
 */
export function resolveInsideRoot(root: string, urlPathname: string, p: PathImpl = nodePath): GuardResult {
  if (!urlPathname.startsWith('/')) return { ok: false, reason: 'pathname must start with /' };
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
 * Same rules for a relative path that arrives over IPC ("tiles/3/0_0.png").
 * Only "/" separates segments; nothing is percent-decoded.
 */
export function resolveRelPathInsideRoot(root: string, relPath: string, p: PathImpl = nodePath): GuardResult {
  if (typeof relPath !== 'string') return { ok: false, reason: 'not a string' };
  return resolveSegmentsInsideRoot(root, relPath.split('/'), p);
}

function resolveSegmentsInsideRoot(root: string, segments: readonly string[], p: PathImpl): GuardResult {
  for (const seg of segments) {
    if (seg === '') return { ok: false, reason: 'empty segment' };
    if (seg === '.' || seg === '..') return { ok: false, reason: 'dot segment' };
    if (seg.includes('/') || seg.includes('\\')) return { ok: false, reason: 'encoded path separator' };
    if (seg.includes(':')) return { ok: false, reason: 'colon in segment' };
    if (hasControlChar(seg)) return { ok: false, reason: 'control character' };
    if (seg.endsWith('.') || seg.endsWith(' ')) return { ok: false, reason: 'trailing dot or space' };
    if (WINDOWS_DEVICE_NAME.test(seg)) return { ok: false, reason: 'reserved device name' };
  }
  if (segments.length === 0) return { ok: false, reason: 'no file named' };

  const resolvedRoot = p.resolve(root);
  const resolved = p.resolve(resolvedRoot, ...segments);
  const prefix = resolvedRoot.endsWith(p.sep) ? resolvedRoot : resolvedRoot + p.sep;
  if (!resolved.startsWith(prefix)) return { ok: false, reason: 'outside root' };
  return { ok: true, path: resolved, segments };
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
