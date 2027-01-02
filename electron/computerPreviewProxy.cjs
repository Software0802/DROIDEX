// Mac-side local loopback preview proxy for Computer Remote.
// Binds strictly on 127.0.0.1, tunnels HTTP requests/responses (including
// streaming bodies) and RFC 6455 WebSocket upgrade frames (Vite/Webpack HMR)
// over the encrypted Computer Remote client channel, and guarantees zero
// residual listening ports or sockets on disconnect, revoke, port unregister,
// cancellation, or shutdown.
const crypto = require('node:crypto');
const http = require('node:http');

const LISTEN_HOST = '127.0.0.1';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_REQUEST_CHUNK_BYTES = 24 * 1024;
const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const WS_HANDSHAKE_TIMEOUT_MS = 10_000;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

function isValidPort(port, allowZero = false) {
  return (
    typeof port === 'number' &&
    Number.isSafeInteger(port) &&
    port >= (allowZero ? 0 : 1) &&
    port <= 65535
  );
}

function assertLoopbackTargetHost(targetHost) {
  if (targetHost === undefined) return;
  if (typeof targetHost !== 'string') {
    throw new Error('Preview target host must be 127.0.0.1 or localhost.');
  }
  const normalized = targetHost.trim().toLowerCase();
  if (normalized !== '127.0.0.1' && normalized !== 'localhost') {
    throw new Error(
      'Preview target host must be 127.0.0.1 or localhost. LAN and public hosts are not allowed.',
    );
  }
}

function isLoopbackHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string' || hostHeader.trim().length === 0) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  const hostname = trimmed.startsWith('[')
    ? trimmed.slice(0, trimmed.indexOf(']') + 1)
    : trimmed.split(':')[0];
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

function isValidWsCloseCode(code) {
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) return false;
  if (code < 1000 || code > 4999) return false;
  return code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015;
}

function httpStatusForErrorCode(code) {
  if (
    code === 'preview_port_not_registered' ||
    code === 'preview_target_forbidden' ||
    code === 'unauthorized' ||
    code === 'remote_disabled'
  ) {
    return 403;
  }
  if (code === 'invalid_request') return 400;
  return 502;
}

function rawHeadersToPairs(rawHeaders, localPort, remotePort) {
  const pairs = [];
  const localOrigins = new Set([`http://127.0.0.1:${localPort}`, `http://localhost:${localPort}`]);
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (!name || value === undefined) continue;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host') continue;
    if ((lower === 'origin' || lower === 'referer') && value) {
      let rewritten = value;
      for (const localOrigin of localOrigins) {
        if (value === localOrigin || value.startsWith(`${localOrigin}/`)) {
          rewritten = `http://127.0.0.1:${remotePort}${value.slice(localOrigin.length)}`;
          break;
        }
      }
      pairs.push([name, rewritten]);
      continue;
    }
    pairs.push([name, value]);
  }
  return pairs;
}

function rewriteResponseHeaders(headers, localPort, remotePort) {
  const out = [];
  const remotePrefixes = [`http://127.0.0.1:${remotePort}`, `http://localhost:${remotePort}`];
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower === 'location') {
      let rewritten = value;
      for (const prefix of remotePrefixes) {
        if (value === prefix || value.startsWith(`${prefix}/`)) {
          rewritten = `http://127.0.0.1:${localPort}${value.slice(prefix.length)}`;
          break;
        }
      }
      out.push([name, rewritten]);
      continue;
    }
    out.push([name, value]);
  }
  return out;
}

function applyResponseHeaders(res, statusCode, statusMessage, headerPairs) {
  const headerMap = new Map();
  for (const [name, value] of headerPairs) {
    const lower = name.toLowerCase();
    const existing = headerMap.get(lower);
    if (!existing) {
      headerMap.set(lower, { name, values: [value] });
    } else {
      existing.values.push(value);
    }
  }
  for (const { name, values } of headerMap.values()) {
    res.setHeader(name, values.length === 1 ? values[0] : values);
  }
  res.writeHead(statusCode, statusMessage || undefined);
}

function encodeWsFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer) ? payloadBuffer : Buffer.from(payloadBuffer);
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsCloseFrame(code, reason) {
  const reasonBuf = reason ? Buffer.from(String(reason).slice(0, 120), 'utf8') : Buffer.alloc(0);
  if (isValidWsCloseCode(code)) {
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    return encodeWsFrame(0x8, payload);
  }
  return encodeWsFrame(0x8, Buffer.alloc(0));
}

function createWsFrameParser({ onMessage, onPing, onClose, onError }) {
  let buffer = Buffer.alloc(0);
  let fragmentOpcode = null;
  let fragments = [];
  let fragmentBytes = 0;

  return function push(chunk) {
    if (!chunk || chunk.length === 0) return;
    buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);

    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLength = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        onError(new Error('Unsupported WebSocket RSV bits.'));
        return;
      }
      if (!masked) {
        onError(new Error('Client WebSocket frames must be masked.'));
        return;
      }

      if (payloadLength === 126) {
        if (buffer.length < offset + 2) return;
        payloadLength = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLength === 127) {
        if (buffer.length < offset + 8) return;
        const bigLen = buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          onError(new Error('WebSocket frame exceeds maximum allowed size.'));
          return;
        }
        payloadLength = Number(bigLen);
        offset += 8;
      }

      if (payloadLength > MAX_WS_PAYLOAD_BYTES) {
        onError(new Error('WebSocket frame exceeds maximum allowed size.'));
        return;
      }

      const frameSize = offset + 4 + payloadLength;
      if (buffer.length < frameSize) return;

      const maskKey = buffer.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.allocUnsafe(payloadLength);
      for (let i = 0; i < payloadLength; i += 1) {
        payload[i] = buffer[offset + i] ^ maskKey[i & 3];
      }
      buffer = buffer.subarray(frameSize);

      // Control frames (0x8 close, 0x9 ping, 0xA pong) may appear between fragments.
      if (opcode >= 0x8) {
        if (!fin || payloadLength > 125) {
          onError(new Error('Invalid WebSocket control frame.'));
          return;
        }
        if (opcode === 0x9) {
          onPing(payload);
        } else if (opcode === 0x8) {
          let code;
          let reason = '';
          if (payload.length >= 2) {
            code = payload.readUInt16BE(0);
            reason = payload.subarray(2).toString('utf8');
          }
          onClose(code, reason);
          return;
        }
        continue;
      }

      if (opcode === 0x0) {
        if (fragmentOpcode === null) {
          onError(new Error('Unexpected WebSocket continuation frame.'));
          return;
        }
        fragmentBytes += payload.length;
        if (fragmentBytes > MAX_WS_PAYLOAD_BYTES) {
          onError(new Error('Fragmented WebSocket message exceeds maximum allowed size.'));
          return;
        }
        fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(fragments);
          const isBinary = fragmentOpcode === 0x2;
          fragmentOpcode = null;
          fragments = [];
          fragmentBytes = 0;
          onMessage(full, isBinary);
        }
        continue;
      }

      if (opcode !== 0x1 && opcode !== 0x2) {
        onError(new Error(`Unsupported WebSocket opcode: ${String(opcode)}`));
        return;
      }
      if (fragmentOpcode !== null) {
        onError(new Error('Received new WebSocket data frame while fragmented message open.'));
        return;
      }
      if (fin) {
        onMessage(payload, opcode === 0x2);
      } else {
        fragmentOpcode = opcode;
        fragments = [payload];
        fragmentBytes = payload.length;
      }
    }
  };
}

function createComputerPreviewProxyManager(options) {
  const transport = options.transport;
  const clock = options.now ?? Date.now;
  const proxies = new Map(); // proxyId -> ProxyEntry
  const openServers = new Set(); // live bound http.Server instances
  const httpStreams = new Map(); // streamId -> { proxyId, hostPin, req, res, ended }
  const wsSessions = new Map(); // wsId -> WsSession
  let closed = false;

  function viewOf(entry) {
    return {
      proxyId: entry.proxyId,
      hostPin: entry.hostPin,
      remotePort: entry.remotePort,
      listenHost: LISTEN_HOST,
      localPort: entry.localPort,
      url: `http://${LISTEN_HOST}:${String(entry.localPort)}`,
      ...(entry.label ? { label: entry.label } : {}),
      createdAt: entry.createdAt,
    };
  }

  function listProxies() {
    return [...proxies.values()].map(viewOf);
  }

  function emitProxiesChanged() {
    options.onProxiesChanged?.(listProxies());
  }

  function closeWsSession(session, closeOpts) {
    if (session.closed) return;
    session.closed = true;
    if (session.handshakeTimer) {
      clearTimeout(session.handshakeTimer);
      session.handshakeTimer = null;
    }
    wsSessions.delete(session.wsId);
    const proxy = proxies.get(session.proxyId);
    proxy?.wsIds.delete(session.wsId);

    if (closeOpts?.notifyHost && transport.isHostConnected(session.hostPin)) {
      try {
        transport.closePreviewWebSocket(session.hostPin, {
          wsId: session.wsId,
          ...(isValidWsCloseCode(closeOpts.code) ? { code: closeOpts.code } : {}),
          ...(closeOpts.reason ? { reason: closeOpts.reason } : {}),
        });
      } catch {
        // Channel may already be closed.
      }
    }

    if (session.socket && !session.socket.destroyed) {
      if (session.state === 'opening') {
        const status = httpStatusForErrorCode(closeOpts?.errorCode);
        const statusText =
          status === 403 ? 'Forbidden' : status === 400 ? 'Bad Request' : 'Bad Gateway';
        const body = closeOpts?.error || 'Preview WebSocket connection rejected.';
        try {
          session.socket.end(
            `HTTP/1.1 ${String(status)} ${statusText}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\nConnection: close\r\n\r\n${body}`,
          );
        } catch {
          // Socket already errored.
        }
        session.socket.destroy();
      } else {
        try {
          session.socket.write(
            encodeWsCloseFrame(closeOpts?.code ?? 1001, closeOpts?.reason ?? ''),
          );
          session.socket.end();
        } catch {
          // Ignore write failures on half-closed socket.
        }
        session.socket.destroy();
      }
    }
  }

  function closeHttpStream(stream, errorOpts) {
    if (stream.ended) return;
    stream.ended = true;
    httpStreams.delete(stream.streamId);
    const proxy = proxies.get(stream.proxyId);
    proxy?.streamIds.delete(stream.streamId);

    if (errorOpts?.notifyHost && transport.isHostConnected(stream.hostPin)) {
      try {
        transport.abortPreviewHttpRequest(stream.hostPin, stream.streamId);
      } catch {
        // Channel already closed.
      }
    }

    if (errorOpts?.code || errorOpts?.message) {
      const status = httpStatusForErrorCode(errorOpts.code);
      if (!stream.res.headersSent && !stream.res.writableEnded) {
        const body = errorOpts.message || 'Remote preview request failed.';
        stream.res.writeHead(status, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        });
        stream.res.end(body);
      } else if (!stream.res.writableEnded) {
        stream.res.destroy();
      }
    }
  }

  async function closeProxyEntry(entry, reason) {
    if (entry.closing) return entry.closePromise;
    entry.closing = true;
    proxies.delete(entry.proxyId);

    for (const streamId of [...entry.streamIds]) {
      const stream = httpStreams.get(streamId);
      if (stream) {
        closeHttpStream(stream, {
          code: 'preview_stream_closed',
          message: `Preview proxy closed (${reason}).`,
          notifyHost: true,
        });
      }
    }
    entry.streamIds.clear();

    for (const wsId of [...entry.wsIds]) {
      const session = wsSessions.get(wsId);
      if (session) {
        closeWsSession(session, {
          code: 1001,
          reason: `Preview proxy closed (${reason})`,
          errorCode: 'preview_stream_closed',
          error: `Preview proxy closed (${reason})`,
          notifyHost: true,
        });
      }
    }
    entry.wsIds.clear();

    for (const socket of [...entry.sockets]) {
      try {
        socket.destroy();
      } catch {
        // Socket already destroyed.
      }
    }
    entry.sockets.clear();

    entry.closePromise = new Promise((resolve) => {
      try {
        entry.server.closeAllConnections?.();
      } catch {
        // Older/mock servers may not expose closeAllConnections.
      }
      entry.server.close(() => {
        openServers.delete(entry.server);
        resolve();
      });
    });

    await entry.closePromise;
    options.onProxyClosed?.({
      proxyId: entry.proxyId,
      hostPin: entry.hostPin,
      remotePort: entry.remotePort,
      reason,
    });
    emitProxiesChanged();
  }

  function handleIncomingHttp(entry, req, res) {
    if (!isLoopbackHostHeader(req.headers.host)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Preview proxy only accepts loopback Host headers.');
      return;
    }
    if (entry.closing || closed || !transport.isHostConnected(entry.hostPin)) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Remote host is disconnected.');
      return;
    }

    const requestId = crypto.randomUUID();
    const streamId = crypto.randomUUID();
    const method = (req.method || 'GET').toUpperCase();
    const reqPath = typeof req.url === 'string' && req.url.startsWith('/') ? req.url : '/';
    if (reqPath.startsWith('//')) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Invalid preview request path.');
      return;
    }

    const hasBody = method !== 'GET' && method !== 'HEAD';
    const headers = rawHeadersToPairs(req.rawHeaders, entry.localPort, entry.remotePort);
    const stream = {
      streamId,
      requestId,
      proxyId: entry.proxyId,
      hostPin: entry.hostPin,
      localPort: entry.localPort,
      remotePort: entry.remotePort,
      req,
      res,
      ended: false,
    };
    httpStreams.set(streamId, stream);
    entry.streamIds.add(streamId);

    res.on('close', () => {
      if (!stream.ended && !res.writableEnded) {
        closeHttpStream(stream, { notifyHost: true });
      }
    });

    try {
      transport.sendPreviewHttpRequest(entry.hostPin, {
        requestId,
        streamId,
        port: entry.remotePort,
        method,
        path: reqPath,
        headers,
        hasBody,
      });
    } catch (error) {
      closeHttpStream(stream, {
        code: 'failed',
        message: error instanceof Error ? error.message : 'Failed to forward preview request.',
      });
      return;
    }

    if (!hasBody) return;

    req.on('data', (chunk) => {
      if (stream.ended) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (let offset = 0; offset < buf.length; offset += MAX_REQUEST_CHUNK_BYTES) {
        const slice = buf.subarray(offset, offset + MAX_REQUEST_CHUNK_BYTES);
        try {
          transport.sendPreviewHttpBody(entry.hostPin, {
            streamId,
            chunkBase64: slice.toString('base64'),
          });
        } catch {
          closeHttpStream(stream, {
            code: 'failed',
            message: 'Host disconnected while streaming body.',
          });
          return;
        }
      }
    });

    req.on('end', () => {
      if (stream.ended) return;
      try {
        transport.sendPreviewHttpBody(entry.hostPin, { streamId, chunkBase64: '', end: true });
      } catch {
        closeHttpStream(stream, { code: 'failed', message: 'Host disconnected.' });
      }
    });

    req.on('error', () => {
      closeHttpStream(stream, { notifyHost: true });
    });
  }

  function handleIncomingUpgrade(entry, req, socket, head) {
    entry.sockets.add(socket);
    socket.on('close', () => {
      entry.sockets.delete(socket);
    });

    if (!isLoopbackHostHeader(req.headers.host)) {
      socket.end(
        'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nPreview proxy only accepts loopback Host headers.',
      );
      socket.destroy();
      return;
    }

    if (entry.closing || closed || !transport.isHostConnected(entry.hostPin)) {
      socket.end(
        'HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\nRemote host is disconnected.',
      );
      socket.destroy();
      return;
    }

    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const wsKey =
      typeof req.headers['sec-websocket-key'] === 'string'
        ? req.headers['sec-websocket-key'].trim()
        : '';
    if (upgradeHeader !== 'websocket' || !wsKey) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid WebSocket upgrade.');
      socket.destroy();
      return;
    }

    const reqPath = typeof req.url === 'string' && req.url.startsWith('/') ? req.url : '/';
    if (reqPath.startsWith('//')) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid WebSocket path.');
      socket.destroy();
      return;
    }

    const rawProto = req.headers['sec-websocket-protocol'];
    const protocols =
      typeof rawProto === 'string'
        ? rawProto
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : undefined;

    const requestId = crypto.randomUUID();
    const wsId = crypto.randomUUID();
    const headers = rawHeadersToPairs(req.rawHeaders, entry.localPort, entry.remotePort);

    const session = {
      wsId,
      requestId,
      proxyId: entry.proxyId,
      hostPin: entry.hostPin,
      socket,
      wsKey,
      pendingHead: head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
      state: 'opening',
      closed: false,
      parser: null,
      handshakeTimer: null,
    };

    session.handshakeTimer = setTimeout(() => {
      if (session.state === 'opening' && !session.closed) {
        closeWsSession(session, {
          errorCode: 'failed',
          error: 'Timed out opening preview WebSocket.',
          notifyHost: true,
        });
      }
    }, WS_HANDSHAKE_TIMEOUT_MS);
    session.handshakeTimer.unref();

    wsSessions.set(wsId, session);
    entry.wsIds.add(wsId);

    socket.on('close', () => {
      if (!session.closed) {
        closeWsSession(session, { code: 1001, reason: 'Client disconnected', notifyHost: true });
      }
    });
    socket.on('error', () => {
      if (!session.closed) {
        closeWsSession(session, { code: 1006, notifyHost: true });
      }
    });

    try {
      transport.openPreviewWebSocket(entry.hostPin, {
        requestId,
        wsId,
        port: entry.remotePort,
        path: reqPath,
        headers,
        ...(protocols && protocols.length > 0 ? { protocols } : {}),
      });
    } catch (error) {
      closeWsSession(session, {
        errorCode: 'failed',
        error: error instanceof Error ? error.message : 'Could not open preview WebSocket.',
      });
    }
  }

  return {
    listProxies,
    activeListenerCount: () => openServers.size,

    async startProxy(input) {
      if (closed) throw new Error('Preview proxy manager is closed.');
      const hostPin = input?.hostPin;
      if (typeof hostPin !== 'string' || hostPin.length === 0) {
        throw new Error('hostPin is required.');
      }
      if (input?.listenHost !== undefined && input.listenHost !== LISTEN_HOST) {
        throw new Error('Preview proxy only listens on 127.0.0.1.');
      }
      assertLoopbackTargetHost(input?.targetHost);

      const remotePort = input?.remotePort;
      if (!isValidPort(remotePort, false)) {
        throw new Error('Remote preview port must be an integer between 1 and 65535.');
      }
      const preferredLocalPort = input?.preferredLocalPort ?? 0;
      if (!isValidPort(preferredLocalPort, true)) {
        throw new Error('Local preview port must be an integer between 0 and 65535.');
      }
      if (!transport.isHostConnected(hostPin)) {
        throw new Error('Host computer is not connected.');
      }

      // Confirm port is registered on the host before opening any local listener.
      const hostPorts = await transport.listRemotePreviewPorts(hostPin);
      if (closed || !transport.isHostConnected(hostPin)) {
        throw new Error('Host computer disconnected while starting preview.');
      }
      const registered = hostPorts.find((item) => item.port === remotePort);
      if (!registered) {
        throw new Error(
          `Port ${String(remotePort)} is not registered for remote preview on this host.`,
        );
      }

      // Reuse an existing local proxy for the same (hostPin, remotePort) unless a specific port was requested.
      for (const existing of proxies.values()) {
        if (
          existing.hostPin === hostPin &&
          existing.remotePort === remotePort &&
          !existing.closing &&
          (preferredLocalPort === 0 || existing.localPort === preferredLocalPort)
        ) {
          return viewOf(existing);
        }
      }

      const proxyId = crypto.randomUUID();
      const server = http.createServer();
      const entry = {
        proxyId,
        hostPin,
        remotePort,
        localPort: 0,
        label:
          typeof input?.label === 'string' && input.label.trim()
            ? input.label.trim()
            : registered.label,
        createdAt: clock(),
        server,
        sockets: new Set(),
        streamIds: new Set(),
        wsIds: new Set(),
        closing: false,
        closePromise: null,
      };

      server.on('connection', (socket) => {
        entry.sockets.add(socket);
        socket.on('close', () => {
          entry.sockets.delete(socket);
        });
      });
      server.on('request', (req, res) => handleIncomingHttp(entry, req, res));
      server.on('upgrade', (req, socket, head) => handleIncomingUpgrade(entry, req, socket, head));
      server.on('close', () => {
        openServers.delete(server);
      });

      const boundPort = await new Promise((resolve, reject) => {
        const onError = (error) => {
          reject(error);
        };
        server.once('error', onError);
        server.listen(preferredLocalPort, LISTEN_HOST, () => {
          server.off('error', onError);
          const addr = server.address();
          if (!addr || typeof addr === 'string' || addr.address !== LISTEN_HOST) {
            server.close(() => {
              reject(new Error('Preview proxy did not bind strictly to 127.0.0.1.'));
            });
            return;
          }
          openServers.add(server);
          resolve(addr.port);
        });
      });

      entry.localPort = boundPort;

      // Revalidate after async bind: never leave a listener orphaned if host disconnected mid-listen.
      if (closed || !transport.isHostConnected(hostPin)) {
        await closeProxyEntry(entry, 'host_disconnected');
        throw new Error('Host computer disconnected while starting preview.');
      }

      proxies.set(proxyId, entry);
      emitProxiesChanged();
      return viewOf(entry);
    },

    async stopProxy(proxyId, reason = 'stopped') {
      const entry = proxies.get(proxyId);
      if (!entry) return false;
      await closeProxyEntry(entry, reason);
      return true;
    },

    async stopProxiesForHost(hostPin, reason = 'disconnected') {
      const matching = [...proxies.values()].filter((entry) => entry.hostPin === hostPin);
      await Promise.all(matching.map((entry) => closeProxyEntry(entry, reason)));
    },

    async syncHostPorts(hostPin, ports) {
      const allowedPorts = new Set(Array.isArray(ports) ? ports.map((item) => item.port) : []);
      const stale = [...proxies.values()].filter(
        (entry) => entry.hostPin === hostPin && !allowedPorts.has(entry.remotePort),
      );
      await Promise.all(stale.map((entry) => closeProxyEntry(entry, 'port_unregistered')));
    },

    handleHttpHead(hostPin, message) {
      const stream = httpStreams.get(message.streamId);
      if (!stream || stream.ended || stream.hostPin !== hostPin) return;
      if (stream.res.headersSent || stream.res.writableEnded) return;
      const rewritten = rewriteResponseHeaders(
        message.headers,
        stream.localPort,
        stream.remotePort,
      );
      applyResponseHeaders(stream.res, message.statusCode, message.statusMessage, rewritten);
    },

    handleHttpChunk(hostPin, message) {
      const stream = httpStreams.get(message.streamId);
      if (!stream || stream.ended || stream.hostPin !== hostPin) return;
      if (stream.res.writableEnded) return;
      if (message.chunkBase64.length > 0) {
        stream.res.write(Buffer.from(message.chunkBase64, 'base64'));
      }
    },

    handleHttpEnd(hostPin, message) {
      const stream = httpStreams.get(message.streamId);
      if (!stream || stream.ended || stream.hostPin !== hostPin) return;
      stream.ended = true;
      httpStreams.delete(stream.streamId);
      proxies.get(stream.proxyId)?.streamIds.delete(stream.streamId);
      if (!stream.res.writableEnded) {
        stream.res.end();
      }
    },

    handleHttpError(hostPin, message) {
      const stream = httpStreams.get(message.streamId);
      if (!stream || stream.ended || stream.hostPin !== hostPin) return;
      closeHttpStream(stream, {
        code: message.code,
        message: message.message,
        notifyHost: false,
      });
    },

    handleWsOpened(hostPin, message) {
      const session = wsSessions.get(message.wsId);
      if (
        !session ||
        session.closed ||
        session.state !== 'opening' ||
        session.hostPin !== hostPin
      ) {
        return;
      }
      if (session.handshakeTimer) {
        clearTimeout(session.handshakeTimer);
        session.handshakeTimer = null;
      }
      const accept = crypto
        .createHash('sha1')
        .update(`${session.wsKey}${WS_GUID}`, 'utf8')
        .digest('base64');
      const lines = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
      ];
      if (typeof message.protocol === 'string' && message.protocol.length > 0) {
        lines.push(`Sec-WebSocket-Protocol: ${message.protocol}`);
      }
      lines.push('', '');

      try {
        session.socket.write(lines.join('\r\n'));
      } catch {
        closeWsSession(session, { code: 1006, notifyHost: true });
        return;
      }

      session.state = 'open';
      session.parser = createWsFrameParser({
        onMessage: (payload, isBinary) => {
          if (session.closed) return;
          try {
            transport.sendPreviewWebSocketFrame(session.hostPin, {
              wsId: session.wsId,
              dataBase64: payload.toString('base64'),
              isBinary,
            });
          } catch {
            closeWsSession(session, { code: 1001, reason: 'Host disconnected', notifyHost: false });
          }
        },
        onPing: (payload) => {
          if (!session.closed && !session.socket.destroyed) {
            try {
              session.socket.write(encodeWsFrame(0xa, payload));
            } catch {
              // Ignore write error on closing socket.
            }
          }
        },
        onClose: (code, reason) => {
          closeWsSession(session, {
            code: isValidWsCloseCode(code) ? code : 1000,
            reason,
            notifyHost: true,
          });
        },
        onError: (error) => {
          closeWsSession(session, {
            code: 1002,
            reason: error.message,
            notifyHost: true,
          });
        },
      });

      session.socket.on('data', (chunk) => {
        if (!session.closed && session.parser) {
          session.parser(chunk);
        }
      });

      if (session.pendingHead.length > 0) {
        const head = session.pendingHead;
        session.pendingHead = Buffer.alloc(0);
        session.parser(head);
      }
    },

    handleWsFrame(hostPin, message) {
      const session = wsSessions.get(message.wsId);
      if (!session || session.closed || session.state !== 'open' || session.hostPin !== hostPin) {
        return;
      }
      if (session.socket.destroyed) return;
      const payload = Buffer.from(message.dataBase64, 'base64');
      try {
        session.socket.write(encodeWsFrame(message.isBinary ? 0x2 : 0x1, payload));
      } catch {
        closeWsSession(session, { code: 1006, notifyHost: true });
      }
    },

    handleWsClosed(hostPin, message) {
      const session = wsSessions.get(message.wsId);
      if (!session || session.closed || session.hostPin !== hostPin) return;
      closeWsSession(session, {
        code: message.code,
        reason: message.reason,
        error: message.error,
        errorCode: message.errorCode,
        notifyHost: false,
      });
    },

    async close() {
      closed = true;
      await Promise.all([...proxies.values()].map((entry) => closeProxyEntry(entry, 'app_closed')));
    },
  };
}

module.exports = { createComputerPreviewProxyManager };
