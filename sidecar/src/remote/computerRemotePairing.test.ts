import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { createComputerRemoteClient } from './computerClient.js';

test('reconnecting to a paired computer reports its incompatible version', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  server.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'host-hello', version: 2 }));
  });
  const host = {
    hostPin: 'synthetic-pin',
    hostName: 'Cedar Windows',
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    pairedAt: 1,
    lastConnectedAt: 1,
  };
  const client = await createComputerRemoteClient({
    load: async () => JSON.stringify({ version: 1, pairedHosts: [host] }),
    save: async () => undefined,
  });
  t.after(() => client.close());
  await assert.rejects(client.connectHost(host.hostPin), /Incompatible DROIDEX versions/);
  assert.deepEqual(client.snapshot().pairedHosts, [
    {
      ...host,
      status: 'error',
      error: 'Incompatible DROIDEX versions.',
      errorCode: 'version_mismatch',
    },
  ]);
});

test('removing a paired computer cancels its pending connection', { timeout: 2_000 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const host = {
    hostPin: 'synthetic-pin',
    hostName: 'Cedar Windows',
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    pairedAt: 1,
    lastConnectedAt: 1,
  };
  const client = await createComputerRemoteClient({
    load: async () => JSON.stringify({ version: 1, pairedHosts: [host] }),
    save: async () => undefined,
  });
  t.after(() => client.close());
  const connected = once(server, 'connection');
  const pending = assert.rejects(client.connectHost(host.hostPin), /Removed paired host/);
  const [socket] = await connected;
  const disconnected = once(socket, 'close');

  await client.removeHost(host.hostPin);

  await pending;
  await disconnected;
  assert.deepEqual(client.snapshot().pairedHosts, []);
});
