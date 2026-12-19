import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../../../scripts/paths.mjs';
import { buildCsp } from '../../../src/shared/csp';
import { APP_ENTRY_URL, APP_ORIGIN, LOCAL_SCHEME, NATIVE_API_KEY, TEST_SWITCH } from '../../../src/shared/identity';
import { IPC, IPC_NAMES, memberOf, sourceUrl, thumbUrl } from '../../../src/shared/ipc';
import type { ProjectHandle } from '../../../src/shared/ipc';

describe('the Content-Security-Policy', () => {
  it('is exactly the policy of docs/ARCHITECTURE.md section 15', () => {
    const meta =
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self' data: blob: ptk:; font-src 'self'; connect-src 'self' ptk:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
    expect(buildCsp()).toBe(meta);
    // frame-ancestors only works in a header.
    expect(buildCsp({ forHeader: true })).toBe(`${meta}; frame-ancestors 'none'`);
  });

  it('names the local scheme of src/shared/identity.ts, and nothing remote or unsafe', () => {
    const csp = buildCsp({ forHeader: true });
    expect(csp).toContain(`img-src 'self' data: blob: ${LOCAL_SCHEME}:`);
    expect(csp).toContain(`connect-src 'self' ${LOCAL_SCHEME}:`);
    for (const forbidden of ['http:', 'https:', 'ws:', 'wss:', 'file:', "'unsafe-inline'", "'unsafe-eval'", '*']) expect(csp).not.toContain(forbidden);
  });

  it('is written into the architecture document word for word', () => {
    const architecture = readFileSync(path.join(repoRoot, 'docs', 'ARCHITECTURE.md'), 'utf8').replace(/\s+/g, ' ');
    for (const directive of buildCsp({ forHeader: true }).split('; ')) expect(architecture, directive).toContain(directive);
  });
});

describe('names shared by main, preload, page and tests', () => {
  it('are the fixed ones', () => {
    expect(APP_ORIGIN).toBe('app://renderer');
    expect(APP_ENTRY_URL).toBe('app://renderer/index.html');
    expect(LOCAL_SCHEME).toBe('ptk');
    expect(NATIVE_API_KEY).toBe('ptkNative');
    expect(TEST_SWITCH).toBe('ptk-test');
  });
});

describe('the IPC contract', () => {
  it('gives every call its own channel, named after its Platform member', () => {
    const channels = IPC_NAMES.map((name) => IPC[name]);
    expect(new Set(channels).size).toBe(channels.length);
    for (const name of IPC_NAMES) {
      if (name === 'appInfo') continue;
      expect(IPC[name]).toBe(`ptk:${memberOf(name)}`);
    }
    expect(memberOf('tilesWrite')).toBe('tiles.write');
    expect(memberOf('shellStartupNotice')).toBe('shell.startupNotice');
    expect(memberOf('sourcesFromDrop')).toBe('sources.fromDrop');
  });

  it('covers every Platform member of section 12 that is a request and a reply', () => {
    expect([...IPC_NAMES].sort()).toEqual(
      [
        'appInfo',
        'libraryList',
        'libraryCreate',
        'libraryReveal',
        'libraryLocation',
        'projectLoad',
        'projectSave',
        'sourcesPick',
        'sourcesFromDrop',
        'sourcesAdd',
        'sourcesDiscard',
        'sourcesHash',
        'tilesIndex',
        'tilesRead',
        'tilesWrite',
        'tilesClear',
        'tilesRetain',
        'tilesRelease',
        'thumbsRead',
        'thumbsWrite',
        'thumbsDiscard',
        'shellStartupNotice',
        'shellLog',
        // shell.onCloseRequested, as three calls: the page waits for main's question, may say
        // that it is asking the user, then answers it. (The preload exposes no listener, so
        // main cannot call the page.)
        'shellCloseRequested',
        'shellCloseAsking',
        'shellCloseAnswer',
      ].sort(),
    );
  });

  it('is exposed by the preload script one named function per call, with no generic invoke or send', () => {
    // The preload script cannot be loaded outside Electron; its text is checked instead.
    // (The end-to-end security spec checks the object the page really gets.)
    const preload = readFileSync(path.join(repoRoot, 'src', 'preload', 'preload.ts'), 'utf8');
    for (const name of IPC_NAMES) expect(preload, name).toMatch(new RegExp(`^\\s+${name}: `, 'm'));
    expect(preload).toMatch(/exposeInMainWorld\(NATIVE_API_KEY, api\)/);
    expect(preload).not.toMatch(/ipcRenderer\.(send|sendSync|on|once|postMessage)\b/);
    // The channel always comes from the shared table, never from an argument of the page:
    // the only two calls of invoke are the helper's (channel looked up by name when the
    // script loads) and the one that sends a fixed empty list.
    const invokes = preload.split('\n').filter((line) => line.includes('ipcRenderer.invoke('));
    expect(invokes).toHaveLength(2);
    expect(preload).toMatch(/const channel = IPC\[name\];\s+return \(\.\.\.args\) => ipcRenderer\.invoke\(channel, \.\.\.args\)/);
    expect(preload).toMatch(/ipcRenderer\.invoke\(IPC\.sourcesFromDrop, \[\]\)/);
    expect(preload).not.toMatch(/from 'node:|require\(/);
  });

  it('builds ptk:// addresses from a handle and checked names only', () => {
    const handle = `ph_${'a'.repeat(32)}` as ProjectHandle;
    expect(sourceUrl(handle, 'abcdefghjkmn.pdf')).toBe(`ptk://project/${handle}/sources/abcdefghjkmn.pdf`);
    expect(thumbUrl(handle, 'abcdefghjkmn')).toBe(`ptk://project/${handle}/thumbs/abcdefghjkmn.png`);
    // Whatever is put in, it stays one path segment.
    expect(sourceUrl(handle, '../../x')).toBe(`ptk://project/${handle}/sources/..%2F..%2Fx`);
  });
});
