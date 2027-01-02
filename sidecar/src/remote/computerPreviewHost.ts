import dns from 'node:dns';
import http from 'node:http';
import type { LookupFunction } from 'node:net';
import WebSocket, { type RawData } from 'ws';
import {
  validateLoopbackPreviewTarget,
  validatePreviewRequestPath,
  type ComputerHostMessage,
  type ComputerPreviewFailureCode,
  type ComputerRemotePreviewPortEntry,
  type ComputerTerminalPreviewClientMessage,
  type LoopbackPreviewTargetHost,
} from '../../../packages/remote/src/index.js';

const MAX_REGISTERED_PORTS = 32;
const MAX_ACTIVE_HTTP_STREAMS = 128;
const MAX_ACTIVE_WS_STREAMS = 32;
const MAX_RESPONSE_CHUNK_BYTES = 24 * 1024;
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

const WS_HANDSHAKE_STRIP_HEADERS = new Set([
  ...HOP_BY_HOP_HEADERS,
  'host',
  'sec-websocket-accept',
  'sec-websocket-extensions',
  'sec-websocket-key',
  'sec-websocket-protocol',
  'sec-websocket-version',
]);

export type ComputerPreviewClientCommand = Extract<
  ComputerTerminalPreviewClientMessage,
  {
    type:
      | 'preview.ports.list'
      | 'preview.http.request'
      | 'preview.http.body'
      | 'preview.http.abort'
      | 'preview.ws.open'
      | 'preview.ws.frame'
      | 'preview.ws.close';
  }
>;

export function isComputerPreviewCommand(command: {
  type: string;
}): command is ComputerPreviewClientCommand {
  return command.type.startsWith('preview.');
}

interface ActiveHttpStream {
  key: string;
  peerId: string;
  deviceId: string;
  streamId: string;
  port: number;
  req: http.ClientRequest;
  res: http.IncomingMessage | null;
  ended: boolean;
}

interface ActiveWsStream {
  key: string;
  peerId: string;
  deviceId: string;
  wsId: string;
  port: number;
  ws: WebSocket;
  closed: boolean;
}

function isLoopbackIp(address: string): boolean {
  return address === '127.0.0.1' || address === '::1';
}

function makeLoopbackLookup(targetHost: LoopbackPreviewTargetHost): LookupFunction {
  return (_hostname, lookupOptions, callback) => {
    const wantsAll = lookupOptions.all === true;
    if (targetHost === '127.0.0.1') {
      process.nextTick(() => {
        if (wantsAll) {
          callback(null, [{ address: '127.0.0.1', family: 4 }]);
        } else {
          callback(null, '127.0.0.1', 4);
        }
      });
      return;
    }
    dns.lookup('localhost', { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) {
        callback(error, '', 4);
        return;
      }
      const allowed = addresses.filter((entry) => isLoopbackIp(entry.address));
      if (allowed.length === 0) {
        callback(new Error('Preview target resolved to a non-loopback address.'), '', 4);
        return;
      }
      if (wantsAll) {
        callback(null, allowed);
      } else {
        const first = allowed[0];
        callback(null, first.address, first.family);
      }
    });
  };
}

function rawHeadersToPairs(rawHeaders: string[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (!name) continue;
    if (HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    pairs.push([name, value]);
  }
  return pairs;
}

function sanitizeHttpOutgoingHeaders(
  headers: [string, string][],
  targetHost: LoopbackPreviewTargetHost,
  port: number,
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [rawName, rawValue] of headers) {
    const lower = rawName.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === 'host') continue;
    const existing = out[lower];
    if (existing === undefined) {
      out[lower] = rawValue;
    } else if (Array.isArray(existing)) {
      existing.push(rawValue);
    } else {
      out[lower] = [String(existing), rawValue];
    }
  }
  out.host = `${targetHost}:${String(port)}`;
  return out;
}

function sanitizeWsOutgoingHeaders(
  headers: [string, string][],
  targetHost: LoopbackPreviewTargetHost,
  port: number,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawName, rawValue] of headers) {
    const lower = rawName.toLowerCase();
    if (WS_HANDSHAKE_STRIP_HEADERS.has(lower)) continue;
    if (lower === 'origin') {
      try {
        const parsed = new URL(rawValue);
        if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
          out.origin = `http://${targetHost}:${String(port)}`;
          continue;
        }
      } catch {
        // Keep unparseable origin untouched.
      }
    }
    out[lower] = rawValue;
  }
  return out;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function isValidWsCloseCode(code: number | undefined): code is number {
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) return false;
  if (code < 1000 || code > 4999) return false;
  return code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015;
}

export function createComputerPreviewHost(options: {
  isHostAuthorized: (peerId: string) => boolean;
  isHostEnabled: () => boolean;
  getPeerDeviceId: (peerId: string) => string | undefined;
  sendToPeer: (peerId: string, message: ComputerHostMessage) => void;
  listAuthorizedPeerIds: () => string[];
  onPortsChanged?: (ports: ComputerRemotePreviewPortEntry[]) => void;
  now?: () => number;
}) {
  const clock = options.now ?? Date.now;
  let closed = false;
  const registeredPorts = new Map<number, ComputerRemotePreviewPortEntry>();
  const httpStreams = new Map<string, ActiveHttpStream>();
  const wsStreams = new Map<string, ActiveWsStream>();

  function listPorts(): ComputerRemotePreviewPortEntry[] {
    return [...registeredPorts.values()]
      .sort((a, b) => a.port - b.port)
      .map((entry) => ({ ...entry }));
  }

  function notifyPortsChanged(): void {
    const ports = listPorts();
    options.onPortsChanged?.(ports);
    if (!options.isHostEnabled()) return;
    for (const peerId of options.listAuthorizedPeerIds()) {
      options.sendToPeer(peerId, { type: 'preview.ports.changed', ports });
    }
  }

  function streamKey(peerId: string, id: string): string {
    return `${peerId}:${id}`;
  }

  function terminateHttpStream(
    stream: ActiveHttpStream,
    notify?: { code: ComputerPreviewFailureCode; message: string },
  ): void {
    if (stream.ended) return;
    stream.ended = true;
    httpStreams.delete(stream.key);
    try {
      stream.req.destroy();
    } catch {
      // Upstream request already destroyed.
    }
    try {
      stream.res?.destroy();
    } catch {
      // Upstream response already destroyed.
    }
    if (notify && options.isHostAuthorized(stream.peerId)) {
      options.sendToPeer(stream.peerId, {
        type: 'preview.http.error',
        streamId: stream.streamId,
        code: notify.code,
        message: notify.message,
      });
    }
  }

  function terminateWsStream(
    stream: ActiveWsStream,
    notify?: {
      code?: number;
      reason?: string;
      error?: string;
      errorCode?: ComputerPreviewFailureCode;
    },
  ): void {
    if (stream.closed) return;
    stream.closed = true;
    wsStreams.delete(stream.key);
    try {
      if (
        stream.ws.readyState === WebSocket.OPEN ||
        stream.ws.readyState === WebSocket.CONNECTING
      ) {
        stream.ws.terminate();
      }
    } catch {
      // Upstream socket already closed.
    }
    if (notify && options.isHostAuthorized(stream.peerId)) {
      options.sendToPeer(stream.peerId, {
        type: 'preview.ws.closed',
        wsId: stream.wsId,
        ...(notify.code !== undefined ? { code: notify.code } : {}),
        ...(notify.reason !== undefined ? { reason: notify.reason } : {}),
        ...(notify.error !== undefined ? { error: notify.error } : {}),
        ...(notify.errorCode !== undefined ? { errorCode: notify.errorCode } : {}),
      });
    }
  }

  function closeStreamsMatching(
    predicate: (entry: { peerId: string; deviceId: string; port: number }) => boolean,
    notify?: { code: ComputerPreviewFailureCode; message: string },
  ): void {
    for (const stream of [...httpStreams.values()]) {
      if (predicate(stream)) terminateHttpStream(stream, notify);
    }
    for (const stream of [...wsStreams.values()]) {
      if (predicate(stream)) {
        terminateWsStream(
          stream,
          notify
            ? { code: 1008, reason: notify.message, error: notify.message, errorCode: notify.code }
            : undefined,
        );
      }
    }
  }

  function resolveAuthorizedEntry(
    peerId: string,
    port: number,
    requestedTargetHost: string | undefined,
  ):
    | { ok: true; deviceId: string; entry: ComputerRemotePreviewPortEntry }
    | { ok: false; code: ComputerPreviewFailureCode; message: string } {
    if (!options.isHostEnabled()) {
      return { ok: false, code: 'remote_disabled', message: 'Computer Remote is turned off.' };
    }
    if (!options.isHostAuthorized(peerId)) {
      return { ok: false, code: 'unauthorized', message: 'This device is not authorized.' };
    }
    const deviceId = options.getPeerDeviceId(peerId);
    if (!deviceId) {
      return { ok: false, code: 'unauthorized', message: 'This device is not authorized.' };
    }
    if (requestedTargetHost !== undefined) {
      try {
        validateLoopbackPreviewTarget(requestedTargetHost, port);
      } catch (error) {
        return {
          ok: false,
          code: 'preview_target_forbidden',
          message:
            error instanceof Error
              ? error.message
              : 'Preview target host must be 127.0.0.1 or localhost.',
        };
      }
    }
    const entry = registeredPorts.get(port);
    if (!entry) {
      return {
        ok: false,
        code: 'preview_port_not_registered',
        message: `Port ${String(port)} is not registered for remote preview on this host.`,
      };
    }
    return { ok: true, deviceId, entry };
  }

  function handleHttpRequest(
    peerId: string,
    command: Extract<ComputerPreviewClientCommand, { type: 'preview.http.request' }>,
  ): void {
    const resolved = resolveAuthorizedEntry(peerId, command.port, command.targetHost);
    if (!resolved.ok) {
      options.sendToPeer(peerId, {
        type: 'preview.http.error',
        requestId: command.requestId,
        streamId: command.streamId,
        code: resolved.code,
        message: resolved.message,
      });
      return;
    }
    let safePath: string;
    try {
      safePath = validatePreviewRequestPath(command.path);
    } catch (error) {
      options.sendToPeer(peerId, {
        type: 'preview.http.error',
        requestId: command.requestId,
        streamId: command.streamId,
        code: 'invalid_request',
        message: error instanceof Error ? error.message : 'Invalid preview request path.',
      });
      return;
    }
    if (httpStreams.size >= MAX_ACTIVE_HTTP_STREAMS) {
      options.sendToPeer(peerId, {
        type: 'preview.http.error',
        requestId: command.requestId,
        streamId: command.streamId,
        code: 'failed',
        message: 'Too many concurrent preview HTTP requests.',
      });
      return;
    }

    const { entry, deviceId } = resolved;
    const key = streamKey(peerId, command.streamId);
    const outgoingHeaders = sanitizeHttpOutgoingHeaders(
      command.headers,
      entry.targetHost,
      entry.port,
    );

    const upstreamReq = http.request({
      hostname: entry.targetHost,
      port: entry.port,
      method: command.method,
      path: safePath,
      headers: outgoingHeaders,
      lookup: makeLoopbackLookup(entry.targetHost),
    });

    const stream: ActiveHttpStream = {
      key,
      peerId,
      deviceId,
      streamId: command.streamId,
      port: entry.port,
      req: upstreamReq,
      res: null,
      ended: false,
    };
    httpStreams.set(key, stream);

    upstreamReq.on('response', (upstreamRes) => {
      if (stream.ended) {
        upstreamRes.destroy();
        return;
      }
      if (
        closed ||
        !options.isHostEnabled() ||
        !options.isHostAuthorized(peerId) ||
        !registeredPorts.has(entry.port)
      ) {
        upstreamRes.destroy();
        terminateHttpStream(stream, {
          code: !registeredPorts.has(entry.port) ? 'preview_port_not_registered' : 'unauthorized',
          message: 'Preview access was revoked.',
        });
        return;
      }
      stream.res = upstreamRes;
      options.sendToPeer(peerId, {
        type: 'preview.http.head',
        requestId: command.requestId,
        streamId: command.streamId,
        statusCode: upstreamRes.statusCode ?? 502,
        ...(upstreamRes.statusMessage ? { statusMessage: upstreamRes.statusMessage } : {}),
        headers: rawHeadersToPairs(upstreamRes.rawHeaders),
      });
      upstreamRes.on('data', (chunk: Buffer) => {
        if (stream.ended) return;
        if (!options.isHostAuthorized(peerId) || !registeredPorts.has(entry.port)) {
          terminateHttpStream(stream, {
            code: !registeredPorts.has(entry.port) ? 'preview_port_not_registered' : 'unauthorized',
            message: 'Preview access was revoked.',
          });
          return;
        }
        for (let offset = 0; offset < chunk.length; offset += MAX_RESPONSE_CHUNK_BYTES) {
          const slice = chunk.subarray(offset, offset + MAX_RESPONSE_CHUNK_BYTES);
          options.sendToPeer(peerId, {
            type: 'preview.http.chunk',
            streamId: command.streamId,
            chunkBase64: slice.toString('base64'),
          });
        }
      });
      upstreamRes.on('end', () => {
        if (stream.ended) return;
        stream.ended = true;
        httpStreams.delete(key);
        if (options.isHostAuthorized(peerId)) {
          options.sendToPeer(peerId, { type: 'preview.http.end', streamId: command.streamId });
        }
      });
      upstreamRes.on('error', (error) => {
        terminateHttpStream(stream, {
          code: 'failed',
          message: error instanceof Error ? error.message : 'Preview response stream failed.',
        });
      });
    });

    upstreamReq.on('error', (error) => {
      terminateHttpStream(stream, {
        code: 'failed',
        message: error instanceof Error ? error.message : 'Could not reach local dev server.',
      });
    });

    if (command.hasBody === false) {
      upstreamReq.end();
    }
  }

  function handleWsOpen(
    peerId: string,
    command: Extract<ComputerPreviewClientCommand, { type: 'preview.ws.open' }>,
  ): void {
    const resolved = resolveAuthorizedEntry(peerId, command.port, command.targetHost);
    if (!resolved.ok) {
      options.sendToPeer(peerId, {
        type: 'preview.ws.closed',
        wsId: command.wsId,
        code: 1008,
        reason: resolved.message,
        error: resolved.message,
        errorCode: resolved.code,
      });
      return;
    }
    let safePath: string;
    try {
      safePath = validatePreviewRequestPath(command.path);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid preview WebSocket path.';
      options.sendToPeer(peerId, {
        type: 'preview.ws.closed',
        wsId: command.wsId,
        code: 1008,
        reason: message,
        error: message,
        errorCode: 'invalid_request',
      });
      return;
    }
    if (wsStreams.size >= MAX_ACTIVE_WS_STREAMS) {
      const message = 'Too many concurrent preview WebSocket connections.';
      options.sendToPeer(peerId, {
        type: 'preview.ws.closed',
        wsId: command.wsId,
        code: 1013,
        reason: message,
        error: message,
        errorCode: 'failed',
      });
      return;
    }

    const { entry, deviceId } = resolved;
    const key = streamKey(peerId, command.wsId);
    const url = `ws://${entry.targetHost}:${String(entry.port)}${safePath}`;
    const headers = sanitizeWsOutgoingHeaders(command.headers, entry.targetHost, entry.port);
    const upstreamWs = new WebSocket(url, command.protocols ?? [], {
      headers,
      handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS,
      maxPayload: MAX_WS_PAYLOAD_BYTES,
      lookup: makeLoopbackLookup(entry.targetHost),
    });

    const stream: ActiveWsStream = {
      key,
      peerId,
      deviceId,
      wsId: command.wsId,
      port: entry.port,
      ws: upstreamWs,
      closed: false,
    };
    wsStreams.set(key, stream);

    upstreamWs.on('open', () => {
      if (stream.closed) {
        upstreamWs.terminate();
        return;
      }
      if (
        closed ||
        !options.isHostEnabled() ||
        !options.isHostAuthorized(peerId) ||
        !registeredPorts.has(entry.port)
      ) {
        terminateWsStream(stream, {
          code: 1008,
          reason: 'Preview access was revoked.',
          error: 'Preview access was revoked.',
          errorCode: !registeredPorts.has(entry.port)
            ? 'preview_port_not_registered'
            : 'unauthorized',
        });
        return;
      }
      options.sendToPeer(peerId, {
        type: 'preview.ws.opened',
        requestId: command.requestId,
        wsId: command.wsId,
        ...(upstreamWs.protocol ? { protocol: upstreamWs.protocol } : {}),
      });
    });

    upstreamWs.on('message', (data, isBinary) => {
      if (stream.closed) return;
      if (!options.isHostAuthorized(peerId) || !registeredPorts.has(entry.port)) {
        terminateWsStream(stream, {
          code: 1008,
          reason: 'Preview access was revoked.',
          error: 'Preview access was revoked.',
          errorCode: !registeredPorts.has(entry.port)
            ? 'preview_port_not_registered'
            : 'unauthorized',
        });
        return;
      }
      const buffer = rawDataToBuffer(data);
      options.sendToPeer(peerId, {
        type: 'preview.ws.frame',
        wsId: command.wsId,
        dataBase64: buffer.toString('base64'),
        isBinary,
      });
    });

    upstreamWs.on('close', (code, reasonBuf) => {
      if (stream.closed) return;
      stream.closed = true;
      wsStreams.delete(key);
      if (options.isHostAuthorized(peerId)) {
        const reason = reasonBuf.toString('utf8');
        options.sendToPeer(peerId, {
          type: 'preview.ws.closed',
          wsId: command.wsId,
          ...(isValidWsCloseCode(code) ? { code } : {}),
          ...(reason ? { reason } : {}),
        });
      }
    });

    upstreamWs.on('error', (error) => {
      terminateWsStream(stream, {
        code: 1011,
        reason: 'Upstream preview WebSocket failed.',
        error: error instanceof Error ? error.message : 'Upstream preview WebSocket failed.',
        errorCode: 'failed',
      });
    });
  }

  return {
    listPorts,

    registerPort(input: {
      port: unknown;
      targetHost?: unknown;
      label?: unknown;
    }): ComputerRemotePreviewPortEntry[] {
      const target = validateLoopbackPreviewTarget(input.targetHost, input.port);
      if (!registeredPorts.has(target.port) && registeredPorts.size >= MAX_REGISTERED_PORTS) {
        throw new Error(
          `Preview port limit reached (${String(MAX_REGISTERED_PORTS)}). Unregister a port first.`,
        );
      }
      let label: string | undefined;
      if (input.label !== undefined) {
        if (typeof input.label !== 'string' || input.label.trim().length > 120) {
          throw new Error('Preview port label must be 120 characters or fewer.');
        }
        const trimmed = input.label.trim();
        if (trimmed.length > 0) label = trimmed;
      }
      registeredPorts.set(target.port, {
        port: target.port,
        targetHost: target.targetHost,
        ...(label !== undefined ? { label } : {}),
        registeredAt: clock(),
      });
      notifyPortsChanged();
      return listPorts();
    },

    unregisterPort(port: number): ComputerRemotePreviewPortEntry[] {
      if (registeredPorts.delete(port)) {
        closeStreamsMatching((item) => item.port === port, {
          code: 'preview_port_not_registered',
          message: `Port ${String(port)} was unregistered from remote preview.`,
        });
        notifyPortsChanged();
      }
      return listPorts();
    },

    handleCommand(peerId: string, command: ComputerPreviewClientCommand): void {
      if (closed) return;
      switch (command.type) {
        case 'preview.ports.list': {
          if (!options.isHostEnabled()) {
            options.sendToPeer(peerId, {
              type: 'request.error',
              requestId: command.requestId,
              code: 'remote_disabled',
              message: 'Computer Remote is turned off.',
            });
            return;
          }
          if (!options.isHostAuthorized(peerId)) {
            options.sendToPeer(peerId, {
              type: 'request.error',
              requestId: command.requestId,
              code: 'unauthorized',
              message: 'This device is not authorized.',
            });
            return;
          }
          options.sendToPeer(peerId, {
            type: 'preview.ports.list.result',
            requestId: command.requestId,
            ports: listPorts(),
          });
          return;
        }
        case 'preview.http.request':
          handleHttpRequest(peerId, command);
          return;
        case 'preview.http.body': {
          const stream = httpStreams.get(streamKey(peerId, command.streamId));
          if (!stream || stream.ended) return;
          if (!options.isHostAuthorized(peerId) || !registeredPorts.has(stream.port)) {
            terminateHttpStream(stream, {
              code: !registeredPorts.has(stream.port)
                ? 'preview_port_not_registered'
                : 'unauthorized',
              message: 'Preview access was revoked.',
            });
            return;
          }
          if (command.chunkBase64.length > 0) {
            stream.req.write(Buffer.from(command.chunkBase64, 'base64'));
          }
          if (command.end) {
            stream.req.end();
          }
          return;
        }
        case 'preview.http.abort': {
          const stream = httpStreams.get(streamKey(peerId, command.streamId));
          if (stream) terminateHttpStream(stream);
          return;
        }
        case 'preview.ws.open':
          handleWsOpen(peerId, command);
          return;
        case 'preview.ws.frame': {
          const stream = wsStreams.get(streamKey(peerId, command.wsId));
          if (!stream || stream.closed) return;
          if (!options.isHostAuthorized(peerId) || !registeredPorts.has(stream.port)) {
            terminateWsStream(stream, {
              code: 1008,
              reason: 'Preview access was revoked.',
              error: 'Preview access was revoked.',
              errorCode: !registeredPorts.has(stream.port)
                ? 'preview_port_not_registered'
                : 'unauthorized',
            });
            return;
          }
          if (stream.ws.readyState === WebSocket.OPEN) {
            const payload = Buffer.from(command.dataBase64, 'base64');
            if (command.isBinary) {
              stream.ws.send(payload, { binary: true });
            } else {
              stream.ws.send(payload.toString('utf8'), { binary: false });
            }
          }
          return;
        }
        case 'preview.ws.close': {
          const stream = wsStreams.get(streamKey(peerId, command.wsId));
          if (!stream || stream.closed) return;
          stream.closed = true;
          wsStreams.delete(stream.key);
          try {
            if (stream.ws.readyState === WebSocket.OPEN) {
              if (isValidWsCloseCode(command.code)) {
                stream.ws.close(command.code, command.reason ?? '');
              } else {
                stream.ws.close();
              }
            } else {
              stream.ws.terminate();
            }
          } catch {
            // Upstream socket already closed.
          }
          return;
        }
      }
    },

    onPeerDisconnected(peerId: string): void {
      closeStreamsMatching((item) => item.peerId === peerId);
    },

    onDeviceRevoked(deviceId: string): void {
      closeStreamsMatching((item) => item.deviceId === deviceId, {
        code: 'unauthorized',
        message: 'This device was revoked.',
      });
    },

    onRemoteDisabled(): void {
      closeStreamsMatching(() => true, {
        code: 'remote_disabled',
        message: 'Computer Remote was turned off.',
      });
    },

    close(): void {
      closed = true;
      closeStreamsMatching(() => true);
      registeredPorts.clear();
    },
  };
}
