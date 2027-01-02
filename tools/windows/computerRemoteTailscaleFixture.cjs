// Windows integration checks pair two isolated profiles on the same loopback.
// Supply their private route without installing Tailscale on the test machine.
async function readLoopbackTailscale({ listenHost, listenPort }) {
  return {
    status: 'connected',
    address: listenHost,
    route: { status: 'ready', address: listenHost, port: listenPort },
  };
}

module.exports = { readLoopbackTailscale };
