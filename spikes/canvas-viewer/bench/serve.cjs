// Tiny static server for the canvas-viewer spike. Serves spikes/canvas-viewer/.
// Optional artificial latency for tile requests: ?delay=ms on the tile URL, or
// SERVE_DELAY env. Counts requests that completed vs. were aborted by the client.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const stats = { requests: 0, completed: 0, aborted: 0, bytes: 0 };
function start(port = 0, defaultDelay = Number(process.env.SERVE_DELAY || 0)) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/__stats') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(stats)); return; }
    if (u.pathname === '/__reset') { Object.assign(stats, { requests: 0, completed: 0, aborted: 0, bytes: 0 }); res.end('ok'); return; }
    const p = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    if (!p.startsWith(ROOT)) { res.statusCode = 403; res.end(); return; }
    const isTile = /\/tiles\//.test(u.pathname);
    if (isTile) stats.requests++;
    const delay = Number(u.searchParams.get('delay') ?? defaultDelay) || 0;
    let closed = false;
    req.on('close', () => { if (!res.writableEnded) { closed = true; if (isTile) stats.aborted++; } });
    setTimeout(() => {
      if (closed) return;
      fs.readFile(p, (err, data) => {
        if (err) { res.statusCode = 404; res.end(); return; }
        res.setHeader('content-type', TYPES[path.extname(p)] || 'application/octet-stream');
        res.setHeader('cache-control', 'no-store');
        res.end(data, () => { if (isTile) { stats.completed++; stats.bytes += data.length; } });
      });
    }, delay);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
module.exports = { start, stats };
if (require.main === module) start(Number(process.argv[2] || 8765)).then((s) => console.log('serving', ROOT, 'on', s.address().port));
