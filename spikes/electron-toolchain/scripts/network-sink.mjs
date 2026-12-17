// A proxy that forwards nothing and records every connection attempt.
// Launch the app with --proxy-server=127.0.0.1:<port>: every request Chromium (or Electron,
// or our own code) tries to make to the outside world arrives here as a
// "CONNECT host:443" or "GET http://host/..." line and is refused with 403.
// Used to prove "the app never talks to the network".
import net from 'node:net';

export function startNetworkSink() {
  /** @type {string[]} */
  const attempts = [];
  const server = net.createServer((socket) => {
    let head = '';
    socket.on('data', (chunk) => {
      head += chunk.toString('latin1');
      const eol = head.indexOf('\r\n');
      if (eol !== -1) {
        attempts.push(head.slice(0, eol));
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      }
    });
    socket.on('error', () => undefined);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ port, attempts, close: () => new Promise((r) => server.close(() => r(undefined))) });
    });
  });
}
