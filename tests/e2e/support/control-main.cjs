// A positive control for the network-silence test, NOT part of the program: a bare Electron
// main script that makes exactly one request and quits. Started the same way as the
// program (directly, with --proxy-server pointing at the sink), it shows that a request
// made by this Electron on this machine does reach the sink.
const { app, net } = require('electron');

app.whenReady().then(async () => {
  try {
    await net.fetch('http://ptk-control.invalid/ping');
  } catch {
    // The sink refuses everything; reaching it is the point.
  }
  app.quit();
});
