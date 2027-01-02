// Loaded into the walkthrough's apps ahead of their own code. Two profiles pair on
// one machine, so the private route Tailscale would give is a local port the
// walkthrough itself holds, and can cut.
const route = require('../../electron/computerRemoteTailscale.cjs');
const { readLoopbackTailscale } = require('./computerRemoteTailscaleFixture.cjs');

route.readComputerRemoteTailscale = (listener) =>
  readLoopbackTailscale({
    ...listener,
    listenPort: Number(process.env.DROIDEX_WALK_ROUTE_PORT) || listener.listenPort,
  });

// Which computer the screens should read as, when both run on the same one.
if (process.env.DROIDEX_WALK_USER_AGENT) {
  require('electron').app.userAgentFallback = process.env.DROIDEX_WALK_USER_AGENT;
}

// Away from Windows, the computer standing in for it may still grant access.
if (process.env.DROIDEX_WALK_USER_AGENT?.includes('Windows')) {
  const remote = require('../../electron/computerRemote.cjs');
  const { createComputerRemote } = remote;
  remote.createComputerRemote = (options) =>
    createComputerRemote({ ...options, platform: 'win32' });
}

// Keeps the machine's own name out of what the walkthrough pictures.
require('node:os').hostname = () => 'Cedar Studio';
require('node:module').syncBuiltinESMExports();
