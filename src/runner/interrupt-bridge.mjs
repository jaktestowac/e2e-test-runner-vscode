// Preloaded into the e2e CLI process with `node --import` (copied to dist/ at build time).
// Turns an IPC message from the extension into the same SIGINT the CLI's own SignalLadder handles,
// so a graceful interrupt works on Windows too, where child.kill('SIGINT') terminates instead.
// Each message climbs one rung: interrupt, then force, then kill managed process groups and exit 130.
// Measured in M0 SPIKE-03 on Windows and Linux.
if (process.channel) {
  process.on('message', (message) => {
    if (message && message.type === 'e2e-runner:interrupt') process.emit('SIGINT', 'SIGINT');
  });
  // Do not keep the CLI alive just because the IPC channel is open.
  process.channel.unref();
}
