import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// A Windows transport-only run can install just ws next to the extracted probe.
const wsPackage = new URL('../../sidecar/node_modules/ws/package.json', import.meta.url);
const { WebSocket, WebSocketServer } = existsSync(wsPackage)
  ? createRequire(wsPackage)('ws')
  : require('ws');

const prefix = '/cross-pc-probe';
const html = readFileSync(new URL('./client.html', import.meta.url));
const script = readFileSync(new URL('./client.js', import.meta.url));
const digest = (token) => createHash('sha256').update(token).digest('hex');

export async function startGateway({
  port,
  stateDirectory,
  externalOrigin,
  onPending,
  secureLink,
}) {
  const stateFile = join(stateDirectory, 'state.json');
  const stagingFile = join(stateDirectory, 'state.next.json');
  let state = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, 'utf8'))
    : { device: null, sessionShared: true, receipts: {}, events: [] };
  function save(next) {
    writeFileSync(stagingFile, JSON.stringify(next), { mode: 0o600 });
    renameSync(stagingFile, stateFile);
    state = next;
  }

  const localOrigin = `http://127.0.0.1:${port}`;
  const wss = new WebSocketServer({ noServer: true, maxPayload: secureLink ? 64_000 : 4096 });
  const server = createServer((req, res) => {
    const pages = {
      [prefix]: ['text/html; charset=utf-8', html],
      [prefix + '/client.js']: ['text/javascript; charset=utf-8', script],
      '/local-bootstrap': ['text/html; charset=utf-8', '<title>Isolated DROIDEX A</title>'],
    };
    const page = req.method === 'GET' && pages[new URL(req.url, localOrigin).pathname];
    if (!page) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': page[0],
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; connect-src 'self' wss: ws:; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(page[1]);
  });
  const allowedOrigins = [localOrigin, ...[externalOrigin].flat()];
  server.on('upgrade', (request, socket, head) => {
    if (
      request.url !== prefix + '/socket' ||
      !allowedOrigins.includes(request.headers.origin) ||
      !request.headers.origin
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  let runtime;
  let pending;
  let hold = false;
  let loseReply = false;
  const paired = new Map();
  const secured = new Map();
  const send = (ws, payload) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const link = secured.get(ws);
    if (link) return link.send(payload);
    ws.send(JSON.stringify(payload));
  };
  function isAuthorized(ws) {
    return Boolean(state.device && paired.get(ws) === state.device.id);
  }
  function revokeSocket(ws) {
    paired.delete(ws);
    const written = send(ws, { type: 'revoked' });
    if (written)
      void written.then(
        () => ws.close(4403, 'revoked'),
        () => ws.terminate(),
      );
    else ws.close(4403, 'revoked');
  }

  wss.on('connection', (ws) => {
    ws.on('error', () => ws.terminate());
    if (hold) {
      ws.terminate();
      return;
    }
    ws.on('close', () => {
      paired.delete(ws);
      secured.delete(ws);
      if (pending?.ws === ws) pending = undefined;
    });
    const receive = (request) => {
      try {
        if (request?.v !== 1) return send(ws, { type: 'error', code: 'bad_version' });
        handle(ws, request);
      } catch {
        send(ws, { type: 'error', code: 'request_failed' });
      }
    };
    if (secureLink) secured.set(ws, secureLink(ws, receive));
    else
      ws.on('message', (raw) => {
        try {
          receive(JSON.parse(String(raw)));
        } catch {
          send(ws, { type: 'error', code: 'request_failed' });
        }
      });
  });

  function handle(ws, request) {
    const fail = (code) => send(ws, { type: 'error', code });
    if (request.type === 'resume') {
      if (request.token == null) return send(ws, { type: 'ready', authenticated: false });
      if (typeof request.token !== 'string' || digest(request.token) !== state.device?.hash)
        return revokeSocket(ws);
      if (
        !Number.isSafeInteger(request.after) ||
        request.after < 0 ||
        request.after > state.events.length
      )
        return fail('bad_cursor');
      paired.set(ws, state.device.id);
      send(ws, { type: 'ready', authenticated: true });
      if (state.sessionShared)
        for (const event of state.events.slice(request.after)) send(ws, event);
      return;
    }
    if (request.type === 'pair') {
      if (state.device || pending) return fail('pairing_unavailable');
      pending = { id: randomUUID(), ws };
      send(ws, { type: 'pending', id: pending.id });
      onPending?.(pending.id);
      return;
    }
    if (!isAuthorized(ws)) return fail('not_paired');
    if (request.type === 'list') {
      if (!runtime) return fail('runtime_offline');
      send(ws, { type: 'sessions', items: state.sessionShared ? [runtime.shared] : [] });
      return;
    }
    if (request.type !== 'sendText') return fail('unsupported_operation');
    if (!runtime) return fail('runtime_offline');
    const { sessionId, clientMessageId, text } = request;
    if (!state.sessionShared || sessionId !== runtime.shared.sessionId)
      return fail('session_not_shared');
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 500 ||
      typeof clientMessageId !== 'string' ||
      !/^[\w-]{1,80}$/.test(clientMessageId)
    )
      return fail('invalid_message');

    const key = `${state.device.id}/${sessionId}/${clientMessageId}`;
    const hash = digest(text);
    const old = state.receipts[key];
    if (old && old.hash !== hash) return fail('message_id_conflict');
    if (old?.state === 'dispatching') return fail('delivery_uncertain');
    if (!old) {
      const record = (status) =>
        save({
          ...state,
          receipts: { ...state.receipts, [key]: { hash, state: status } },
        });
      record('dispatching');
      runtime.send({ sessionId, text, clientMessageId });
      record('accepted');
      if (loseReply) {
        loseReply = false;
        ws.terminate();
        return;
      }
    }
    send(ws, { type: 'accepted', clientMessageId, duplicate: Boolean(old) });
  }

  const heartbeats = setInterval(() => {
    for (const ws of wss.clients)
      if (isAuthorized(ws)) send(ws, { type: 'heartbeat', at: Date.now() });
  }, 5000);
  heartbeats.unref();

  return {
    server,
    localOrigin,
    attach(value) {
      runtime = value;
    },
    publish(sessionId, row) {
      if (!state.sessionShared || sessionId !== runtime?.shared.sessionId) return;
      const event = { type: 'event', seq: state.events.length + 1, ...row };
      save({ ...state, events: [...state.events, event] });
      for (const ws of wss.clients) if (isAuthorized(ws)) send(ws, event);
    },
    approve(id) {
      if (!pending || pending.id !== id || pending.ws.readyState !== WebSocket.OPEN) return false;
      const token = randomBytes(32).toString('base64url');
      save({ ...state, device: { id, hash: digest(token) } });
      paired.set(pending.ws, id);
      send(pending.ws, { type: 'paired', token });
      pending = undefined;
      return true;
    },
    drop() {
      for (const ws of wss.clients) ws.terminate();
    },
    cutBeforeReceipt() {
      loseReply = true;
    },
    setOffline(value) {
      hold = value;
      if (hold) this.drop();
    },
    unshare() {
      save({ ...state, sessionShared: false });
      for (const ws of wss.clients) if (isAuthorized(ws)) send(ws, { type: 'sessions', items: [] });
    },
    revoke() {
      save({ ...state, device: null });
      for (const ws of paired.keys()) revokeSocket(ws);
    },
    async close() {
      clearInterval(heartbeats);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
