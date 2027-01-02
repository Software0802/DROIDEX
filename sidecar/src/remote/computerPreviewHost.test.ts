import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { validateLoopbackPreviewTarget } from '../../../packages/remote/src/index.js';
import { createComputerRemoteClient } from './computerClient.js';
import { createComputerRemoteHost, type ComputerSessionBackend } from './computerHost.js';
import { createComputerSessionPolicy } from './computerSessionPolicy.js';

const require = createRequire(import.meta.url);
const { createComputerPreviewProxyManager } =
  require('../../../electron/computerPreviewProxy.cjs') as {
    createComputerPreviewProxyManager: (options: {
      transport: unknown;
      onProxiesChanged?: (proxies: unknown[]) => void;
      onProxyClosed?: (envelope: {
        proxyId: string;
        hostPin: string;
        remotePort: number;
        reason: string;
      }) => void;
    }) => {
      startProxy(input: {
        hostPin: string;
        remotePort: number;
        preferredLocalPort?: number;
        listenHost?: string;
        targetHost?: string;
        label?: string;
      }): Promise<{
        proxyId: string;
        hostPin: string;
        remotePort: number;
        listenHost: '127.0.0.1';
        localPort: number;
        url: string;
      }>;
      stopProxy(proxyId: string, reason?: string): Promise<boolean>;
      stopProxiesForHost(hostPin: string, reason?: string): Promise<void>;
      syncHostPorts(hostPin: string, ports: { port: number }[]): Promise<void>;
      listProxies(): unknown[];
      activeListenerCount(): number;
      handleHttpHead(hostPin: string, msg: unknown): void;
      handleHttpChunk(hostPin: string, msg: unknown): void;
      handleHttpEnd(hostPin: string, msg: unknown): void;
      handleHttpError(hostPin: string, msg: unknown): void;
      handleWsOpened(hostPin: string, msg: unknown): void;
      handleWsFrame(hostPin: string, msg: unknown): void;
      handleWsClosed(hostPin: string, msg: unknown): void;
      close(): Promise<void>;
    };
  };

function createMemoryVault() {
  let stored: string | null = null;
  return {
    load: async () => stored,
    save: async (value: string) => {
      stored = value;
    },
  };
}

function createNoopSessionBackend(): ComputerSessionBackend {
  return {
    listSessions: async () => [],
    hasKnownSession: async () => false,
    loadHistory: async () => ({ transcripts: [] }),
    sendMessage: async () => undefined,
  };
}

function createSignal() {
  const listeners = new Set<() => void>();
  return {
    notify() {
      for (const listener of [...listeners]) listener();
    },
    wait(check: () => boolean, timeoutMs = 5_000): Promise<void> {
      if (check()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(onChange);
          reject(new Error('Timed out waiting for condition.'));
        }, timeoutMs);
        timer.unref();
        const onChange = () => {
          if (!check()) return;
          clearTimeout(timer);
          listeners.delete(onChange);
          resolve();
        };
        listeners.add(onChange);
      });
    },
  };
}

async function pairHostAndClient(
  host: Awaited<ReturnType<typeof createComputerRemoteHost>>,
  client: Awaited<ReturnType<typeof createComputerRemoteClient>>,
  signal: ReturnType<typeof createSignal>,
): Promise<{ hostPin: string; deviceId: string }> {
  const { invite } = await host.createInvite();
  const pairing = await client.pairWithInvite(invite, 'Mac Pair Fixture');
  await signal.wait(() => host.snapshot().pending.length === 1);
  const pending = host.snapshot().pending[0];
  assert.ok(pending);
  assert.equal(pending.verificationCode, pairing.verificationCode);
  await host.decidePairing(pending.id, true);
  await pairing.approved;
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'connected');
  const device = host.snapshot().devices[0];
  assert.ok(device);
  return { hostPin: pairing.hostPin, deviceId: device.id };
}

function httpRequest(options: http.RequestOptions, body?: string) {
  return new Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const req = http.request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    },
  );
}

function assertPortRefused(host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Expected ${host}:${String(port)} to be closed, but connection succeeded.`));
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      if (
        error.code === 'ECONNREFUSED' ||
        error.code === 'EHOSTUNREACH' ||
        error.code === 'ENETUNREACH'
      ) {
        resolve(error.code);
      } else {
        reject(error);
      }
    });
  });
}

test('remote preview proxies HTTP + WebSocket HMR over encrypted channel strictly on 127.0.0.1, rejects bad targets/ports/revoked/disabled, and leaves zero residual listeners', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a6-preview-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // Start a real Windows-side HTTP + WebSocket HMR dev server on 127.0.0.1:4266.
  const devPort = 4266;
  const unregisteredPort = 4267;
  const hmrSockets = new Set<WebSocket>();
  const devHttp = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-dev-server': 'vite-sim',
      });
      res.end(
        '<!doctype html><html><body><script type="module" src="/app.js"></script></body></html>',
      );
      return;
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.write('export const version = 1;\n');
      setTimeout(() => {
        res.end('export const ready = true;\n');
      }, 15);
      return;
    }
    if (req.url === '/echo' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ received: Buffer.concat(chunks).toString('utf8') }));
      });
      return;
    }
    res.writeHead(404).end('not found');
  });
  const devWss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has('vite-hmr') ? 'vite-hmr' : false),
  });
  devHttp.on('upgrade', (req, socket, head) => {
    devWss.handleUpgrade(req, socket, head, (ws) => {
      hmrSockets.add(ws);
      ws.send(JSON.stringify({ type: 'connected' }));
      ws.on('message', (data, isBinary) => {
        ws.send(data, { binary: isBinary });
      });
      ws.on('close', () => {
        hmrSockets.delete(ws);
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    devHttp.once('error', reject);
    devHttp.listen(devPort, '127.0.0.1', () => resolve());
  });
  t.after(async () => {
    for (const sock of hmrSockets) sock.terminate();
    await new Promise<void>((resolve) => devWss.close(() => resolve()));
    await new Promise<void>((resolve) => devHttp.close(() => resolve()));
  });

  // Also start a real server on an UNREGISTERED port to prove host refuses forwarding to it.
  const secretServer = http.createServer((_req, res) => {
    res.writeHead(200).end('UNREGISTERED_SECRET');
  });
  await new Promise<void>((resolve, reject) => {
    secretServer.once('error', reject);
    secretServer.listen(unregisteredPort, '127.0.0.1', () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve) => secretServer.close(() => resolve()));
  });

  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const policyFile = path.join(dir, 'policy.json');
  const signal = createSignal();

  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: createComputerSessionPolicy({ filePath: policyFile }),
    backend: createNoopSessionBackend(),
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);

  // Non-loopback target hosts MUST be rejected at registration and validation layers.
  for (const badHost of [
    '192.168.1.50',
    '10.0.0.1',
    '8.8.8.8',
    '0.0.0.0',
    'example.com',
    '127.0.0.2',
  ]) {
    assert.throws(
      () => validateLoopbackPreviewTarget(badHost, devPort),
      /127\.0\.0\.1 or localhost/,
    );
    assert.throws(
      () => host.registerPreviewPort({ port: devPort, targetHost: badHost }),
      /127\.0\.0\.1 or localhost/,
    );
  }

  host.registerPreviewPort({ port: devPort, targetHost: '127.0.0.1', label: 'Vite Dev' });
  assert.deepEqual(
    host.listPreviewPorts().map((p) => p.port),
    [devPort],
  );

  let proxyManager: ReturnType<typeof createComputerPreviewProxyManager> | null = null;
  const directHttpErrors: { streamId: string; code: string; message: string }[] = [];
  const directWsCloses: { wsId: string; errorCode?: string; error?: string }[] = [];

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    changed: () => signal.notify(),
    onHostCleared: (hostPin, reason) => {
      void proxyManager?.stopProxiesForHost(hostPin, reason);
      signal.notify();
    },
    onHostOffline: (hostPin, reason) => {
      void proxyManager?.stopProxiesForHost(hostPin, reason);
      signal.notify();
    },
    onPreviewPortsChanged: (hostPin, ports) => {
      void proxyManager?.syncHostPorts(hostPin, ports);
      signal.notify();
    },
    onPreviewHttpHead: (hostPin, msg) => proxyManager?.handleHttpHead(hostPin, msg),
    onPreviewHttpChunk: (hostPin, msg) => proxyManager?.handleHttpChunk(hostPin, msg),
    onPreviewHttpEnd: (hostPin, msg) => proxyManager?.handleHttpEnd(hostPin, msg),
    onPreviewHttpError: (hostPin, msg) => {
      directHttpErrors.push({ streamId: msg.streamId, code: msg.code, message: msg.message });
      proxyManager?.handleHttpError(hostPin, msg);
      signal.notify();
    },
    onPreviewWsOpened: (hostPin, msg) => proxyManager?.handleWsOpened(hostPin, msg),
    onPreviewWsFrame: (hostPin, msg) => proxyManager?.handleWsFrame(hostPin, msg),
    onPreviewWsClosed: (hostPin, msg) => {
      directWsCloses.push({
        wsId: msg.wsId,
        ...(msg.errorCode ? { errorCode: msg.errorCode } : {}),
        ...(msg.error ? { error: msg.error } : {}),
      });
      proxyManager?.handleWsClosed(hostPin, msg);
      signal.notify();
    },
  });
  t.after(() => client.close());

  proxyManager = createComputerPreviewProxyManager({
    transport: client,
    onProxiesChanged: () => signal.notify(),
  });
  t.after(() => proxyManager?.close());

  const { hostPin, deviceId } = await pairHostAndClient(host, client, signal);

  // Start Mac loopback proxy on 127.0.0.1:4272.
  const proxy = await proxyManager.startProxy({
    hostPin,
    remotePort: devPort,
    preferredLocalPort: 4272,
  });
  assert.equal(proxy.listenHost, '127.0.0.1');
  assert.equal(proxy.localPort, 4272);
  assert.equal(proxyManager.activeListenerCount(), 1);

  // 1. Fetch HTML, streamed JS, and POST through Mac loopback proxy.
  const html = await httpRequest({ hostname: '127.0.0.1', port: 4272, path: '/', method: 'GET' });
  assert.equal(html.statusCode, 200);
  assert.equal(html.headers['x-dev-server'], 'vite-sim');
  assert.ok(html.body.includes('/app.js'));

  const js = await httpRequest({
    hostname: '127.0.0.1',
    port: 4272,
    path: '/app.js',
    method: 'GET',
  });
  assert.equal(js.statusCode, 200);
  assert.equal(js.body, 'export const version = 1;\nexport const ready = true;\n');

  const post = await httpRequest(
    { hostname: '127.0.0.1', port: 4272, path: '/echo', method: 'POST' },
    'payload-123',
  );
  assert.equal(post.statusCode, 200);
  assert.deepEqual(JSON.parse(post.body), { received: 'payload-123' });

  // 2. Establish WebSocket HMR over loopback proxy and receive live HMR update push.
  const hmrClient = new WebSocket('ws://127.0.0.1:4272/', ['vite-hmr']);
  const hmrMessages: string[] = [];
  hmrClient.on('message', (data) => {
    hmrMessages.push(String(data));
    signal.notify();
  });
  await new Promise<void>((resolve, reject) => {
    hmrClient.once('open', () => resolve());
    hmrClient.once('error', reject);
  });
  assert.equal(hmrClient.protocol, 'vite-hmr');
  await signal.wait(() => hmrMessages.some((m) => m.includes('"connected"')));

  // Simulate Vite HMR update event pushed from Windows dev server.
  for (const sock of hmrSockets) {
    sock.send(
      JSON.stringify({
        type: 'update',
        updates: [{ type: 'js-update', path: '/src/App.tsx', timestamp: 12345 }],
      }),
    );
  }
  await signal.wait(() => hmrMessages.some((m) => m.includes('js-update')));

  // Bidirectional echo over HMR WebSocket.
  hmrClient.send(JSON.stringify({ type: 'ping-hmr' }));
  await signal.wait(() => hmrMessages.some((m) => m.includes('ping-hmr')));
  hmrClient.close();

  // 3. Negative checks: unregistered port and forged non-loopback target host rejected by BOTH proxy and host!
  await assert.rejects(
    () =>
      proxyManager.startProxy({
        hostPin,
        remotePort: unregisteredPort,
        preferredLocalPort: 4273,
      }),
    /not registered/i,
  );
  await assert.rejects(
    () =>
      proxyManager.startProxy({
        hostPin,
        remotePort: devPort,
        targetHost: '192.168.1.99',
        preferredLocalPort: 4273,
      }),
    /127\.0\.0\.1 or localhost/i,
  );
  client.sendPreviewHttpRequest(hostPin, {
    requestId: 'req-unreg',
    streamId: 'stream-unreg',
    port: unregisteredPort,
    method: 'GET',
    path: '/',
    headers: [],
    hasBody: false,
  });
  await signal.wait(() => directHttpErrors.some((e) => e.streamId === 'stream-unreg'));
  assert.equal(
    directHttpErrors.find((e) => e.streamId === 'stream-unreg')?.code,
    'preview_port_not_registered',
  );

  client.sendPreviewHttpRequest(hostPin, {
    requestId: 'req-bad-host',
    streamId: 'stream-bad-host',
    port: devPort,
    targetHost: '192.168.1.99',
    method: 'GET',
    path: '/',
    headers: [],
    hasBody: false,
  });
  await signal.wait(() => directHttpErrors.some((e) => e.streamId === 'stream-bad-host'));
  assert.equal(
    directHttpErrors.find((e) => e.streamId === 'stream-bad-host')?.code,
    'preview_target_forbidden',
  );

  client.openPreviewWebSocket(hostPin, {
    requestId: 'req-ws-bad-host',
    wsId: 'ws-bad-host',
    port: devPort,
    targetHost: '8.8.8.8',
    path: '/',
    headers: [],
  });
  await signal.wait(() => directWsCloses.some((e) => e.wsId === 'ws-bad-host'));
  assert.equal(
    directWsCloses.find((e) => e.wsId === 'ws-bad-host')?.errorCode,
    'preview_target_forbidden',
  );

  // 4. Unregister port -> Mac proxy closes immediately with zero residual listener!
  host.unregisterPreviewPort(devPort);
  await signal.wait(() => proxyManager?.activeListenerCount() === 0);
  await assertPortRefused('127.0.0.1', 4272);

  // 5. Re-register port, start proxy on 4273, then disconnect -> zero residual listener!
  host.registerPreviewPort({ port: devPort, targetHost: '127.0.0.1' });
  await proxyManager.startProxy({ hostPin, remotePort: devPort, preferredLocalPort: 4273 });
  assert.equal(proxyManager.activeListenerCount(), 1);
  client.disconnectHost(hostPin);
  await signal.wait(() => proxyManager?.activeListenerCount() === 0);
  await assertPortRefused('127.0.0.1', 4273);

  // 6. Reconnect, start proxy on 4274 with live WS open, then turn off master switch -> closed & zero residual listener!
  await client.connectHost(hostPin);
  await signal.wait(() => client.isHostConnected(hostPin));
  await proxyManager.startProxy({ hostPin, remotePort: devPort, preferredLocalPort: 4274 });
  assert.equal(proxyManager.activeListenerCount(), 1);
  const activeWs = new WebSocket('ws://127.0.0.1:4274/', ['vite-hmr']);
  await new Promise<void>((resolve, reject) => {
    activeWs.once('open', () => resolve());
    activeWs.once('error', reject);
  });
  const activeWsClosed = new Promise<void>((resolve) => {
    activeWs.once('close', () => resolve());
  });
  await host.setEnabled(false);
  await activeWsClosed;
  await signal.wait(() => proxyManager?.activeListenerCount() === 0);
  await assertPortRefused('127.0.0.1', 4274);
  await assert.rejects(
    () => proxyManager.startProxy({ hostPin, remotePort: devPort, preferredLocalPort: 4274 }),
    /not connected/i,
  );

  // 7. Re-enable host, reconnect, start proxy on 4275, then revoke device -> closed & zero residual listener!
  await host.setEnabled(true);
  host.registerPreviewPort({ port: devPort, targetHost: '127.0.0.1' });
  await client.connectHost(hostPin);
  await signal.wait(() => client.isHostConnected(hostPin));
  await proxyManager.startProxy({ hostPin, remotePort: devPort, preferredLocalPort: 4275 });
  assert.equal(proxyManager.activeListenerCount(), 1);
  await host.revokeDevice(deviceId);
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'revoked');
  await signal.wait(() => proxyManager?.activeListenerCount() === 0);
  await assertPortRefused('127.0.0.1', 4275);
});
