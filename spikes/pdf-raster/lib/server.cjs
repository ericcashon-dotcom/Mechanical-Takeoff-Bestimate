// Tiny static HTTP server for the pdf-raster spike. Not product code.
//
// - Serves several directory roots under URL prefixes.
// - Supports single-range `Range: bytes=a-b` requests (206) with streaming, so a 300 MB PDF
//   never sits in Node's memory.
// - Can refuse ("withhold") paths matching a list of regular expressions with 404, which is how
//   the spike tests what breaks when an asset folder is not shipped.
// - Can ignore Range headers for chosen paths (to compare "server without range support").
// - Logs every request (path, range, status, bytes sent) so a test can state exactly which
//   files pdf.js asked for and how many bytes of a PDF were really transferred.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.cjs': 'text/javascript',
  '.json': 'application/json', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.webp': 'image/webp',
  '.css': 'text/css', '.map': 'application/json', '.icc': 'application/vnd.iccprofile', '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream', '.ttf': 'font/ttf',
};

/**
 * @param {object} o
 * @param {Record<string,string>} o.roots  URL prefix (e.g. '/pdfjs/') -> absolute directory
 * @param {RegExp[]} [o.deny]              URL paths answered with 404
 * @param {RegExp[]} [o.noRange]           URL paths for which Range is ignored (200, no Accept-Ranges)
 * @param {boolean} [o.isolate]            send COOP/COEP headers (crossOriginIsolated page)
 */
async function startServer(o) {
  const state = { deny: o.deny || [], noRange: o.noRange || [], log: [], isolate: !!o.isolate, delayMs: 0 };
  const roots = Object.entries(o.roots).map(([prefix, dir]) => [prefix, path.resolve(dir)]);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const entry = { method: req.method, path: p, range: req.headers.range || null, status: 0, bytes: 0, t: Date.now() };
    state.log.push(entry);
    const head = {};
    if (state.isolate) {
      head['Cross-Origin-Opener-Policy'] = 'same-origin';
      head['Cross-Origin-Embedder-Policy'] = 'require-corp';
      head['Cross-Origin-Resource-Policy'] = 'same-origin';
    }
    head['Cache-Control'] = 'no-store';
    const send = (status, headers, body) => { entry.status = status; res.writeHead(status, { ...head, ...headers }); res.end(body); };
    if (state.deny.some((re) => re.test(p))) { entry.denied = true; send(404, { 'content-type': 'text/plain' }, 'withheld by test'); return; }
    let file = null;
    for (const [prefix, dir] of roots) {
      if (p.startsWith(prefix)) {
        const f = path.join(dir, p.slice(prefix.length));
        if (f === dir || f.startsWith(dir + path.sep)) file = f;
        break;
      }
    }
    let st = null;
    try { st = file && fs.statSync(file); } catch { st = null; }
    if (!st || !st.isFile()) { send(404, { 'content-type': 'text/plain' }, 'not found'); return; }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const size = st.size;
    const rangeAllowed = !state.noRange.some((re) => re.test(p));
    const m = rangeAllowed && req.headers.range ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null;
    let start = 0, end = size - 1, status = 200;
    const headers = { 'content-type': type };
    if (rangeAllowed) headers['accept-ranges'] = 'bytes';
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') { start = Math.max(0, size - Number(m[2])); } else { start = Number(m[1]); if (m[2] !== '') end = Math.min(size - 1, Number(m[2])); }
      if (start > end || start >= size) { send(416, { 'content-range': `bytes */${size}` }, ''); return; }
      status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['content-length'] = String(end - start + 1);
    entry.status = status;
    res.writeHead(status, { ...head, ...headers });
    if (req.method === 'HEAD' || size === 0) { res.end(); return; }
    const go = () => {
      const rs = fs.createReadStream(file, { start, end });
      rs.on('data', (c) => { entry.bytes += c.length; });
      rs.on('error', () => res.destroy());
      res.on('close', () => rs.destroy());
      rs.pipe(res);
    };
    if (state.delayMs) setTimeout(go, state.delayMs); else go();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    state,
    get log() { return state.log; },
    clearLog() { state.log.length = 0; },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

module.exports = { startServer };
