const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const test = require('node:test');
const { createComputerPreviewProxyManager } = require('./computerPreviewProxy.cjs');

function httpRequest(options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function assertPortRefused(host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Expected ${host}:${port} to be closed, but connection succeeded.`));
    });
    socket.once('error', (error) => {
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

test('computerPreviewProxy streams HTTP responses, headers, redirects, and POST bodies strictly on 127.0.0.1', async (t) => {
  const registeredPorts = [{ port: 5173, targetHost: '127.0.0.1', label: 'Vite', registeredAt: 1 }];
  const capturedRequests = [];
  let proxyManager;

  const transport = {
    isHostConnected: () => true,
    listRemotePreviewPorts: async () => registeredPorts,
    sendPreviewHttpRequest(hostPin, payload) {
      const record = { hostPin, payload, bodyChunks: [] };
      capturedRequests.push(record);
      if (payload.hasBody === false) {
        if (payload.path === '/redirect') {
          proxyManager.handleHttpHead(hostPin, {
            requestId: payload.requestId,
            streamId: payload.streamId,
            statusCode: 302,
            statusMessage: 'Found',
            headers: [['location', 'http://127.0.0.1:5173/dashboard']],
          });
          proxyManager.handleHttpEnd(hostPin, { streamId: payload.streamId });
          return;
        }
        proxyManager.handleHttpHead(hostPin, {
          requestId: payload.requestId,
          streamId: payload.streamId,
          statusCode: 200,
          statusMessage: 'OK',
          headers: [
            ['content-type', 'text/html; charset=utf-8'],
            ['x-preview-header', 'ok'],
          ],
        });
        proxyManager.handleHttpChunk(hostPin, {
          streamId: payload.streamId,
          chunkBase64: Buffer.from('<html><body>', 'utf8').toString('base64'),
        });
        setTimeout(() => {
          proxyManager.handleHttpChunk(hostPin, {
            streamId: payload.streamId,
            chunkBase64: Buffer.from('streamed-chunk</body></html>', 'utf8').toString('base64'),
          });
          proxyManager.handleHttpEnd(hostPin, { streamId: payload.streamId });
        }, 15);
      }
    },
    sendPreviewHttpBody(hostPin, payload) {
      const record = capturedRequests.find((item) => item.payload.streamId === payload.streamId);
      if (!record) return;
      if (payload.chunkBase64) {
        record.bodyChunks.push(Buffer.from(payload.chunkBase64, 'base64'));
      }
      if (payload.end) {
        const echoed = Buffer.concat(record.bodyChunks).toString('utf8');
        proxyManager.handleHttpHead(hostPin, {
          requestId: record.payload.requestId,
          streamId: payload.streamId,
          statusCode: 201,
          headers: [['content-type', 'application/json']],
        });
        proxyManager.handleHttpChunk(hostPin, {
          streamId: payload.streamId,
          chunkBase64: Buffer.from(JSON.stringify({ echoed }), 'utf8').toString('base64'),
        });
        proxyManager.handleHttpEnd(hostPin, { streamId: payload.streamId });
      }
    },
    abortPreviewHttpRequest() {},
    openPreviewWebSocket() {},
    sendPreviewWebSocketFrame() {},
    closePreviewWebSocket() {},
  };

  proxyManager = createComputerPreviewProxyManager({ transport });
  t.after(() => proxyManager.close());

  const proxy = await proxyManager.startProxy({
    hostPin: 'host-pin-a',
    remotePort: 5173,
    preferredLocalPort: 4260,
  });
  assert.equal(proxy.listenHost, '127.0.0.1');
  assert.equal(proxy.localPort, 4260);
  assert.equal(proxy.url, 'http://127.0.0.1:4260');
  assert.equal(proxyManager.activeListenerCount(), 1);

  const html = await httpRequest({
    hostname: '127.0.0.1',
    port: proxy.localPort,
    path: '/index.html',
    method: 'GET',
    headers: { origin: `http://127.0.0.1:${proxy.localPort}` },
  });
  assert.equal(html.statusCode, 200);
  assert.equal(html.headers['x-preview-header'], 'ok');
  assert.equal(html.body, '<html><body>streamed-chunk</body></html>');
  assert.ok(
    capturedRequests[0].payload.headers.some(
      ([k, v]) => k.toLowerCase() === 'origin' && v === 'http://127.0.0.1:5173',
    ),
  );

  const redirect = await httpRequest({
    hostname: '127.0.0.1',
    port: proxy.localPort,
    path: '/redirect',
    method: 'GET',
  });
  assert.equal(redirect.statusCode, 302);
  assert.equal(redirect.headers.location, 'http://127.0.0.1:4260/dashboard');

  const post = await httpRequest(
    {
      hostname: '127.0.0.1',
      port: proxy.localPort,
      path: '/api/echo',
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
    },
    'hello-post-body',
  );
  assert.equal(post.statusCode, 201);
  assert.deepEqual(JSON.parse(post.body), { echoed: 'hello-post-body' });

  // Non-loopback Host header (DNS rebinding attempt) must be rejected with 403.
  const rebind = await httpRequest({
    hostname: '127.0.0.1',
    port: proxy.localPort,
    path: '/',
    method: 'GET',
    headers: { host: 'attacker.example:4260' },
  });
  assert.equal(rebind.statusCode, 403);

  // Verify non-loopback LAN address (if present on host) cannot reach the 127.0.0.1-bound proxy.
  const interfaces = os.networkInterfaces();
  const nonLoopbackV4 = Object.values(interfaces)
    .flat()
    .find((entry) => entry && !entry.internal && entry.family === 'IPv4');
  if (nonLoopbackV4) {
    await assertPortRefused(nonLoopbackV4.address, proxy.localPort);
  }
});

test('computerPreviewProxy forwards RFC 6455 WebSocket HMR subprotocol, text, and binary frames', async (t) => {
  let proxyManager;
  const receivedFrames = [];
  const transport = {
    isHostConnected: () => true,
    listRemotePreviewPorts: async () => [
      { port: 5174, targetHost: '127.0.0.1', label: 'Vite HMR', registeredAt: 1 },
    ],
    sendPreviewHttpRequest() {},
    sendPreviewHttpBody() {},
    abortPreviewHttpRequest() {},
    openPreviewWebSocket(hostPin, payload) {
      assert.deepEqual(payload.protocols, ['vite-hmr']);
      queueMicrotask(() => {
        proxyManager.handleWsOpened(hostPin, {
          requestId: payload.requestId,
          wsId: payload.wsId,
          protocol: 'vite-hmr',
        });
        proxyManager.handleWsFrame(hostPin, {
          wsId: payload.wsId,
          dataBase64: Buffer.from(
            JSON.stringify({ type: 'update', updates: [{ path: '/src/App.tsx' }] }),
            'utf8',
          ).toString('base64'),
          isBinary: false,
        });
      });
    },
    sendPreviewWebSocketFrame(hostPin, payload) {
      receivedFrames.push(payload);
      proxyManager.handleWsFrame(hostPin, {
        wsId: payload.wsId,
        dataBase64: payload.dataBase64,
        isBinary: payload.isBinary,
      });
    },
    closePreviewWebSocket() {},
  };

  proxyManager = createComputerPreviewProxyManager({ transport });
  t.after(() => proxyManager.close());

  const proxy = await proxyManager.startProxy({
    hostPin: 'host-pin-ws',
    remotePort: 5174,
    preferredLocalPort: 4261,
  });

  const ws = new WebSocket(`ws://127.0.0.1:${proxy.localPort}/`, ['vite-hmr']);
  const incoming = [];
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });
  assert.equal(ws.protocol, 'vite-hmr');

  const waitMessages = (count) =>
    new Promise((resolve) => {
      const check = () => {
        if (incoming.length >= count) resolve();
      };
      ws.addEventListener('message', (event) => {
        incoming.push(event.data);
        check();
      });
      check();
    });

  const messagesPromise = waitMessages(3);
  ws.send(JSON.stringify({ type: 'custom', event: 'client-ready' }));
  ws.send(new Uint8Array([1, 2, 3, 4]));
  await messagesPromise;

  assert.deepEqual(JSON.parse(incoming[0]), {
    type: 'update',
    updates: [{ path: '/src/App.tsx' }],
  });
  assert.deepEqual(JSON.parse(incoming[1]), { type: 'custom', event: 'client-ready' });
  const binary = new Uint8Array(await incoming[2].arrayBuffer());
  assert.deepEqual([...binary], [1, 2, 3, 4]);
  ws.close(1000, 'done');
});

test('computerPreviewProxy rejects unregistered ports, non-loopback targets, and leaves zero listeners on disconnect/unregister', async (t) => {
  let connected = true;
  const closedEvents = [];
  const transport = {
    isHostConnected: () => connected,
    listRemotePreviewPorts: async () => [
      { port: 5175, targetHost: '127.0.0.1', registeredAt: 1 },
      { port: 5176, targetHost: 'localhost', registeredAt: 1 },
    ],
    sendPreviewHttpRequest() {},
    sendPreviewHttpBody() {},
    abortPreviewHttpRequest() {},
    openPreviewWebSocket() {},
    sendPreviewWebSocketFrame() {},
    closePreviewWebSocket() {},
  };

  const proxyManager = createComputerPreviewProxyManager({
    transport,
    onProxyClosed: (event) => closedEvents.push(event),
  });
  t.after(() => proxyManager.close());

  await assert.rejects(
    () =>
      proxyManager.startProxy({
        hostPin: 'host-pin-sec',
        remotePort: 5175,
        listenHost: '0.0.0.0',
      }),
    /127\.0\.0\.1/,
  );
  await assert.rejects(
    () =>
      proxyManager.startProxy({
        hostPin: 'host-pin-sec',
        remotePort: 5175,
        targetHost: '192.168.1.10',
      }),
    /127\.0\.0\.1 or localhost/,
  );
  await assert.rejects(
    () =>
      proxyManager.startProxy({
        hostPin: 'host-pin-sec',
        remotePort: 9999,
      }),
    /not registered/,
  );
  assert.equal(proxyManager.activeListenerCount(), 0);

  const p1 = await proxyManager.startProxy({
    hostPin: 'host-pin-sec',
    remotePort: 5175,
    preferredLocalPort: 4263,
  });
  const p2 = await proxyManager.startProxy({
    hostPin: 'host-pin-sec',
    remotePort: 5176,
    preferredLocalPort: 4264,
  });
  assert.equal(proxyManager.activeListenerCount(), 2);

  // Unregister port 5175 -> proxy 4263 closes immediately.
  await proxyManager.syncHostPorts('host-pin-sec', [
    { port: 5176, targetHost: 'localhost', registeredAt: 1 },
  ]);
  assert.equal(proxyManager.activeListenerCount(), 1);
  await assertPortRefused('127.0.0.1', p1.localPort);

  // Disconnect host -> remaining proxy 4264 closes immediately with zero listeners left.
  connected = false;
  await proxyManager.stopProxiesForHost('host-pin-sec', 'disconnected');
  assert.equal(proxyManager.activeListenerCount(), 0);
  assert.deepEqual(proxyManager.listProxies(), []);
  await assertPortRefused('127.0.0.1', p2.localPort);
  assert.equal(closedEvents.length, 2);
});
