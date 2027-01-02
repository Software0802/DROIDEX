import crypto from 'node:crypto';
import os from 'node:os';
import WebSocket, { type RawData } from 'ws';
import { z } from 'zod';
import {
  acceptHostHello,
  COMPUTER_REMOTE_HANDLE,
  decodeComputerInvite,
  deriveVerificationCode,
  endpointToWebSocketUrl,
  fingerprint,
  HOST_SEND_LIMITS,
  parseComputerHostMessage,
  SendBudget,
  signIdentity,
  Tunnel,
  validateComputerRemoteEndpoint,
  type AuthorizedDirectoryEntry,
  type ComputerClientMessage,
  type ComputerHostMessage,
  type ComputerHostOfflineReason,
  type ComputerRemoteHostLinkView,
  type ComputerRemoteOutgoingPairingView,
  type ComputerRemotePreviewPortEntry,
  type ComputerRemoteTerminalChunk,
  type ComputerRemoteTerminalExitEnvelope,
  type ComputerRemoteTerminalOutputEnvelope,
  type ComputerRemoteTerminalRevokedEnvelope,
  type ComputerRemoteTerminalSummary,
  type ComputerSessionEvent,
  type Identity,
  type RemoteApprovalEvent,
  type RemoteBranchCheckoutResult,
  type RemoteInteractionRespondResult,
  type RemoteProjectBranchesResult,
  type RemoteProjectEntry,
  type RemoteQuestionAnswer,
  type RemoteQuestionEvent,
  type RemoteUploadedAttachment,
  type RemoteWorktreeCreateResult,
  type SecureChannel,
  type SharedSessionSummary,
} from '../../../packages/remote/src/index.js';
import { importIdentity, privateKeySchema } from './hostState.js';
import { rawText } from './relayConnection.js';

const MAX_HOST_PACKET_CHARS = 32 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;

const pairedHostSchema = z.object({
  hostPin: z.string().min(1).max(128),
  hostName: z.string().min(1).max(80),
  endpoint: z.string().min(1).max(500),
  pairedAt: z.number().finite(),
  lastConnectedAt: z.number().finite(),
});

const clientStorageSchema = z
  .object({
    version: z.literal(1),
    clientPrivateKey: privateKeySchema.optional(),
    deviceName: z.string().max(80).default(''),
    pairedHosts: z.array(pairedHostSchema).max(20).default([]),
  })
  .strict();

type PersistedComputerClientState = Omit<
  z.infer<typeof clientStorageSchema>,
  'clientPrivateKey'
> & {
  clientPrivateKey?: JsonWebKey;
};

export interface ComputerClientSnapshot {
  pairedHosts: ComputerRemoteHostLinkView[];
  outgoingPairing: ComputerRemoteOutgoingPairingView | null;
}

interface PendingRequest {
  resolve: (message: ComputerHostMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface HostConnection {
  hostPin: string;
  hostName: string;
  endpoint: string;
  ws: WebSocket;
  channel?: SecureChannel;
  tunnel?: Tunnel;
  authorized: boolean;
  closed: boolean;
  queue: Promise<void>;
  status: ComputerRemoteHostLinkView['status'];
  verificationCode?: string;
  error?: string;
  offlineReason?: ComputerHostOfflineReason;
  offlineAt?: number;
  pendingRequests: Map<string, PendingRequest>;
}

function defaultDeviceName(): string {
  const raw = os
    .hostname()
    .replace(/\.local$/i, '')
    .trim();
  return (raw || 'Mac client').slice(0, 80);
}

async function generateExportableIdentity(): Promise<{
  privateKey: JsonWebKey;
  identity: Identity;
}> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const parsed = privateKeySchema.parse(jwk);
  return { privateKey: parsed, identity: await importIdentity(parsed) };
}

class ComputerRemoteRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ComputerRemoteRequestError';
  }
}

/**
 * Runs inside Mac's Electron main process: holds the WebSocket connection to
 * Windows (over Tailscale Serve HTTP/WS or loopback), pins Windows' fixed
 * identity, manages pairing approval & verification code, and reuses encrypted
 * credentials across restarts without re-pairing.
 */
export async function createComputerRemoteClient(options: {
  load: () => Promise<string | null>;
  save: (serialized: string) => Promise<void>;
  changed?: (snapshot: ComputerClientSnapshot) => void;
  onSessionsChanged?: (hostPin: string, hostName: string, sessions: SharedSessionSummary[]) => void;
  onHostCleared?: (
    hostPin: string,
    reason: 'disconnected' | 'revoked' | 'error' | 'removed',
  ) => void;
  onSessionEvent?: (hostPin: string, appSessionId: string, event: ComputerSessionEvent) => void;
  onSessionRevoked?: (
    hostPin: string,
    appSessionId: string,
    reason: 'session_unshared' | 'remote_disabled',
  ) => void;
  onHostOffline?: (hostPin: string, reason: ComputerHostOfflineReason, at: number) => void;
  onTerminalOutput?: (envelope: ComputerRemoteTerminalOutputEnvelope) => void;
  onTerminalExit?: (envelope: ComputerRemoteTerminalExitEnvelope) => void;
  onTerminalRevoked?: (envelope: ComputerRemoteTerminalRevokedEnvelope) => void;
  onPreviewPortsChanged?: (hostPin: string, ports: ComputerRemotePreviewPortEntry[]) => void;
  onPreviewHttpHead?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.http.head' }>,
  ) => void;
  onPreviewHttpChunk?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.http.chunk' }>,
  ) => void;
  onPreviewHttpEnd?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.http.end' }>,
  ) => void;
  onPreviewHttpError?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.http.error' }>,
  ) => void;
  onPreviewWsOpened?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.ws.opened' }>,
  ) => void;
  onPreviewWsFrame?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.ws.frame' }>,
  ) => void;
  onPreviewWsClosed?: (
    hostPin: string,
    message: Extract<ComputerHostMessage, { type: 'preview.ws.closed' }>,
  ) => void;
  now?: () => number;
}) {
  const clock = options.now ?? Date.now;
  let state: PersistedComputerClientState;
  const loadedRaw = await options.load();
  if (loadedRaw) {
    state = clientStorageSchema.parse(JSON.parse(loadedRaw));
  } else {
    state = {
      version: 1,
      deviceName: defaultDeviceName(),
      pairedHosts: [],
    };
  }

  let identity: Identity | null = state.clientPrivateKey
    ? await importIdentity(state.clientPrivateKey)
    : null;
  let clientId = identity ? await fingerprint(identity.publicKey) : '';
  let writes: Promise<void> = Promise.resolve();
  let outgoingConnection: HostConnection | null = null;
  let outgoingView: ComputerRemoteOutgoingPairingView | null = null;
  const connections = new Map<string, HostConnection>();
  const hostStatuses = new Map<
    string,
    {
      status: ComputerRemoteHostLinkView['status'];
      error?: string;
      offlineReason?: ComputerHostOfflineReason;
      offlineAt?: number;
    }
  >();
  const budget = new SendBudget(HOST_SEND_LIMITS, clock);

  function persist(): Promise<void> {
    const run = writes.then(() => options.save(JSON.stringify(state)));
    writes = run.catch(() => undefined);
    return run;
  }

  async function ensureIdentity(): Promise<{ identity: Identity; clientId: string }> {
    if (identity && clientId) return { identity, clientId };
    const generated = await generateExportableIdentity();
    state.clientPrivateKey = generated.privateKey;
    identity = generated.identity;
    clientId = await fingerprint(identity.publicKey);
    await persist();
    return { identity, clientId };
  }

  function snapshot(): ComputerClientSnapshot {
    return {
      pairedHosts: state.pairedHosts.map((host) => {
        const live = connections.get(host.hostPin);
        const reported = hostStatuses.get(host.hostPin);
        const status = live?.status ?? reported?.status ?? 'disconnected';
        const error = live?.error ?? reported?.error;
        const offlineReason = live?.offlineReason ?? reported?.offlineReason;
        const offlineAt = live?.offlineAt ?? reported?.offlineAt;
        return {
          ...host,
          status,
          ...(error ? { error } : {}),
          ...(offlineReason ? { offlineReason } : {}),
          ...(offlineAt !== undefined ? { offlineAt } : {}),
        };
      }),
      outgoingPairing: outgoingView ? { ...outgoingView } : null,
    };
  }

  function emitChanged(): void {
    options.changed?.(snapshot());
  }

  function rejectPendingRequests(conn: HostConnection, error: Error): void {
    for (const [id, pending] of conn.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(error);
      conn.pendingRequests.delete(id);
    }
  }

  function closeConnection(conn: HostConnection, reasonError?: Error): void {
    if (conn.closed) return;
    conn.closed = true;
    conn.authorized = false;
    rejectPendingRequests(conn, reasonError ?? new Error('Disconnected from host computer.'));
    conn.tunnel?.close();
    if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
      conn.ws.terminate();
    }
    if (connections.get(conn.hostPin) === conn) {
      connections.delete(conn.hostPin);
    }
    if (outgoingConnection === conn) {
      outgoingConnection = null;
    }
  }

  function sendOnConnection(conn: HostConnection, message: ComputerClientMessage): void {
    if (conn.closed || !conn.tunnel) throw new Error('Not connected to host computer.');
    conn.tunnel.send(message);
  }

  function isConnLive(conn: HostConnection): boolean {
    return !conn.closed;
  }

  function isSocketOpen(conn: HostConnection): boolean {
    return !conn.closed && conn.ws.readyState === WebSocket.OPEN;
  }

  function getLiveAuthorizedConnection(hostPin: string): HostConnection | null {
    const conn = connections.get(hostPin);
    if (
      !conn ||
      !conn.authorized ||
      conn.closed ||
      conn.status !== 'connected' ||
      conn.offlineReason !== undefined ||
      conn.ws.readyState !== WebSocket.OPEN
    ) {
      return null;
    }
    return conn;
  }

  function openEncryptedSocket(params: {
    hostPin: string;
    hostName: string;
    endpoint: string;
    mode:
      | { kind: 'pair'; inviteId: string; inviteToken: string; deviceName: string }
      | { kind: 'connect'; deviceName: string };
  }): Promise<{
    connection: HostConnection;
    verificationCode: string;
    settled: Promise<void>;
  }> {
    const wsUrl = endpointToWebSocketUrl(params.endpoint);
    return new Promise((resolveHandshake, rejectHandshake) => {
      let handshakeDone = false;
      let settledResolved = false;
      let resolveSettled!: () => void;
      let rejectSettled!: (error: Error) => void;
      const settled = new Promise<void>((resolve, reject) => {
        resolveSettled = resolve;
        rejectSettled = reject;
      });
      // Prevent unhandled rejections if caller only observes state changes.
      settled.catch(() => undefined);

      const ws = new WebSocket(wsUrl, { handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
      const conn: HostConnection = {
        hostPin: params.hostPin,
        hostName: params.hostName,
        endpoint: params.endpoint,
        ws,
        authorized: false,
        closed: false,
        queue: Promise.resolve(),
        status: 'connecting',
        pendingRequests: new Map(),
      };
      if (params.mode.kind === 'pair') {
        outgoingConnection = conn;
      }

      const failBeforeReady = (error: Error) => {
        if (!handshakeDone) {
          handshakeDone = true;
          rejectHandshake(error);
        }
        if (!settledResolved) {
          settledResolved = true;
          rejectSettled(error);
        }
        closeConnection(conn, error);
      };

      const handshakeTimer = setTimeout(() => {
        failBeforeReady(new Error('Timed out connecting to host computer.'));
      }, HANDSHAKE_TIMEOUT_MS);
      handshakeTimer.unref();

      const handleHostMessage = (message: ComputerHostMessage) => {
        switch (message.type) {
          case 'pair.pending':
            conn.status = 'pending_approval';
            if (outgoingConnection === conn && outgoingView) {
              outgoingView = {
                ...outgoingView,
                verificationCode: conn.verificationCode ?? outgoingView.verificationCode,
                status: 'pending_approval',
              };
            }
            if (params.mode.kind === 'pair' && !handshakeDone) {
              clearTimeout(handshakeTimer);
              handshakeDone = true;
              resolveHandshake({
                connection: conn,
                verificationCode: conn.verificationCode ?? '',
                settled,
              });
            }
            emitChanged();
            return;
          case 'pair.denied': {
            const err = new ComputerRemoteRequestError(
              'pair_denied',
              message.reason ?? 'The host computer declined pairing.',
            );
            conn.status = 'error';
            conn.error = err.message;
            if (outgoingConnection === conn && outgoingView) {
              outgoingView = { ...outgoingView, status: 'denied', error: err.message };
            }
            failBeforeReady(err);
            emitChanged();
            return;
          }
          case 'pair.error': {
            const err = new ComputerRemoteRequestError(message.code, message.message);
            conn.status = 'error';
            conn.error = err.message;
            if (outgoingConnection === conn && outgoingView) {
              outgoingView = { ...outgoingView, status: 'error', error: err.message };
            }
            failBeforeReady(err);
            emitChanged();
            return;
          }
          case 'auth.revoked': {
            const err = new ComputerRemoteRequestError('revoked', message.message);
            conn.status = 'revoked';
            conn.error = message.message;
            hostStatuses.set(conn.hostPin, { status: 'revoked', error: message.message });
            failBeforeReady(err);
            options.onHostCleared?.(conn.hostPin, 'revoked');
            emitChanged();
            return;
          }
          case 'auth.error': {
            const err = new ComputerRemoteRequestError(message.code, message.message);
            conn.status = 'error';
            conn.error = message.message;
            hostStatuses.set(conn.hostPin, { status: 'error', error: message.message });
            failBeforeReady(err);
            options.onHostCleared?.(conn.hostPin, 'error');
            emitChanged();
            return;
          }
          case 'auth.ok': {
            conn.authorized = true;
            conn.status = 'connected';
            conn.error = undefined;
            conn.offlineReason = undefined;
            conn.offlineAt = undefined;
            conn.hostName = message.hostName;
            const now = clock();
            const existing = state.pairedHosts.find((item) => item.hostPin === conn.hostPin);
            if (existing) {
              existing.hostName = message.hostName;
              existing.endpoint = conn.endpoint;
              existing.lastConnectedAt = now;
            } else {
              state.pairedHosts = [
                ...state.pairedHosts,
                {
                  hostPin: conn.hostPin,
                  hostName: message.hostName,
                  endpoint: conn.endpoint,
                  pairedAt: now,
                  lastConnectedAt: now,
                },
              ];
            }
            if (outgoingConnection === conn) {
              outgoingConnection = null;
              outgoingView = null;
            }
            const previous = connections.get(conn.hostPin);
            if (previous && previous !== conn) closeConnection(previous);
            connections.set(conn.hostPin, conn);
            hostStatuses.set(conn.hostPin, { status: 'connected' });
            void persist().then(() => {
              if (!settledResolved) {
                settledResolved = true;
                resolveSettled();
              }
              emitChanged();
              if (options.onSessionsChanged && connections.get(conn.hostPin) === conn) {
                void request(
                  conn.hostPin,
                  { type: 'sessions.list', requestId: crypto.randomUUID() },
                  'sessions.list.result',
                )
                  .then((reply) => {
                    if (connections.get(conn.hostPin) === conn && !conn.closed) {
                      options.onSessionsChanged?.(conn.hostPin, conn.hostName, reply.sessions);
                    }
                  })
                  .catch(() => undefined);
              }
            });
            return;
          }
          case 'pong':
            return;
          case 'sessions.changed':
            options.onSessionsChanged?.(conn.hostPin, conn.hostName, message.sessions);
            return;
          case 'host.offline': {
            conn.offlineReason = message.reason;
            conn.offlineAt = message.at;
            conn.status = 'disconnected';
            conn.error = undefined;
            hostStatuses.set(conn.hostPin, {
              status: 'disconnected',
              offlineReason: message.reason,
              offlineAt: message.at,
            });
            options.onHostOffline?.(conn.hostPin, message.reason, message.at);
            emitChanged();
            return;
          }
          case 'host.online': {
            conn.offlineReason = undefined;
            conn.offlineAt = undefined;
            if (conn.authorized) {
              conn.status = 'connected';
              conn.error = undefined;
              hostStatuses.set(conn.hostPin, { status: 'connected' });
            } else {
              const previous = hostStatuses.get(conn.hostPin);
              if (previous) {
                hostStatuses.set(conn.hostPin, {
                  status: previous.status,
                  ...(previous.error ? { error: previous.error } : {}),
                });
              }
            }
            emitChanged();
            return;
          }
          case 'session.event':
            options.onSessionEvent?.(conn.hostPin, message.appSessionId, {
              seq: message.seq,
              generation: message.generation,
              event: message.event,
            });
            return;
          case 'session.revoked':
            options.onSessionRevoked?.(conn.hostPin, message.appSessionId, message.reason);
            return;
          case 'sessions.list.result':
          case 'session.history.result':
          case 'session.subscribed':
          case 'session.send.result':
          case 'projects.list.result':
          case 'project.branches.result':
          case 'project.branch.checkout.result':
          case 'project.worktree.create.result':
          case 'session.create.result':
          case 'attachment.upload.result':
          case 'approval.respond.result':
          case 'question.respond.result':
          case 'session.stop.result':
          case 'terminal.list.result':
          case 'terminal.opened':
          case 'terminal.subscribed':
          case 'terminal.input.result':
          case 'terminal.resize.result':
          case 'terminal.close.result':
          case 'preview.ports.list.result': {
            const pending = conn.pendingRequests.get(message.requestId);
            if (pending) {
              conn.pendingRequests.delete(message.requestId);
              clearTimeout(pending.timer);
              pending.resolve(message);
            }
            return;
          }
          case 'terminal.output':
            options.onTerminalOutput?.({
              hostPin: conn.hostPin,
              terminalId: message.terminalId,
              seq: message.seq,
              generation: message.generation,
              data: message.data,
              byteOffset: message.byteOffset,
            });
            return;
          case 'terminal.exit':
            options.onTerminalExit?.({
              hostPin: conn.hostPin,
              terminalId: message.terminalId,
              seq: message.seq,
              generation: message.generation,
              exitCode: message.exitCode,
              signal: message.signal,
            });
            return;
          case 'terminal.revoked':
            options.onTerminalRevoked?.({
              hostPin: conn.hostPin,
              ...(message.terminalId !== undefined ? { terminalId: message.terminalId } : {}),
              reason: message.reason,
            });
            return;
          case 'preview.ports.changed':
            options.onPreviewPortsChanged?.(conn.hostPin, message.ports);
            return;
          case 'preview.http.head':
            options.onPreviewHttpHead?.(conn.hostPin, message);
            return;
          case 'preview.http.chunk':
            options.onPreviewHttpChunk?.(conn.hostPin, message);
            return;
          case 'preview.http.end':
            options.onPreviewHttpEnd?.(conn.hostPin, message);
            return;
          case 'preview.http.error':
            options.onPreviewHttpError?.(conn.hostPin, message);
            return;
          case 'preview.ws.opened':
            options.onPreviewWsOpened?.(conn.hostPin, message);
            return;
          case 'preview.ws.frame':
            options.onPreviewWsFrame?.(conn.hostPin, message);
            return;
          case 'preview.ws.closed':
            options.onPreviewWsClosed?.(conn.hostPin, message);
            return;
          case 'request.error': {
            const pending = conn.pendingRequests.get(message.requestId);
            if (pending) {
              conn.pendingRequests.delete(message.requestId);
              clearTimeout(pending.timer);
              pending.reject(new ComputerRemoteRequestError(message.code, message.message));
            }
            return;
          }
        }
      };

      const processRaw = async (raw: RawData) => {
        if (!isConnLive(conn)) return;
        const parsed: unknown = JSON.parse(rawText(raw));
        if (!conn.channel) {
          const { clientHello, channel } = await acceptHostHello(
            COMPUTER_REMOTE_HANDLE,
            conn.hostPin,
            parsed,
          );
          if (!isConnLive(conn)) return;
          conn.channel = channel;
          const ensured = await ensureIdentity();
          const verificationCode = await deriveVerificationCode(
            channel.challenge,
            conn.hostPin,
            ensured.clientId,
          );
          conn.verificationCode = verificationCode;
          conn.tunnel = new Tunnel({
            write: async (frame) => {
              if (!isSocketOpen(conn)) return;
              const encrypted = await channel.encrypt(frame);
              if (!isSocketOpen(conn)) return;
              conn.ws.send(JSON.stringify(encrypted));
            },
            deliver: (message) => {
              handleHostMessage(parseComputerHostMessage(message));
            },
            fail: (error) => {
              const err =
                error instanceof Error ? error : new Error('Encrypted channel integrity failure.');
              conn.status = 'error';
              conn.error = err.message;
              hostStatuses.set(conn.hostPin, { status: 'error', error: err.message });
              failBeforeReady(err);
              emitChanged();
            },
            budget,
            maxReceiveChars: MAX_HOST_PACKET_CHARS,
          });

          ws.send(JSON.stringify(clientHello));
          const signature = await signIdentity(ensured.identity.privateKey, channel.challenge);
          if (params.mode.kind === 'pair') {
            if (outgoingConnection === conn && outgoingView) {
              outgoingView = { ...outgoingView, verificationCode };
            }
            sendOnConnection(conn, {
              type: 'pair.request',
              publicKey: ensured.identity.publicKey,
              signature,
              deviceName: params.mode.deviceName,
              inviteId: params.mode.inviteId,
              inviteToken: params.mode.inviteToken,
            });
            return;
          }
          sendOnConnection(conn, {
            type: 'auth.connect',
            publicKey: ensured.identity.publicKey,
            signature,
            deviceName: params.mode.deviceName,
          });
          clearTimeout(handshakeTimer);
          handshakeDone = true;
          resolveHandshake({ connection: conn, verificationCode, settled });
          return;
        }
        const decrypted = await conn.channel.decrypt(parsed);
        if (!isConnLive(conn)) return;
        await conn.tunnel?.receive(decrypted);
      };

      ws.on('message', (raw: RawData) => {
        conn.queue = conn.queue
          .then(() => processRaw(raw))
          .catch((error: unknown) => {
            clearTimeout(handshakeTimer);
            const err = error instanceof Error ? error : new Error('Encrypted connection failed.');
            conn.status = 'error';
            conn.error = err.message;
            if (outgoingConnection === conn && outgoingView) {
              outgoingView = { ...outgoingView, status: 'error', error: err.message };
            } else {
              hostStatuses.set(conn.hostPin, { status: 'error', error: err.message });
            }
            failBeforeReady(err);
            emitChanged();
          });
      });

      ws.on('error', (error) => {
        clearTimeout(handshakeTimer);
        const wasActive = connections.get(conn.hostPin) === conn;
        const err = error instanceof Error ? error : new Error('Could not reach host computer.');
        conn.status = 'error';
        conn.error = err.message;
        if (outgoingConnection === conn && outgoingView) {
          outgoingView = { ...outgoingView, status: 'error', error: err.message };
        } else {
          const previous = hostStatuses.get(conn.hostPin);
          const offlineReason = conn.offlineReason ?? previous?.offlineReason;
          const offlineAt = conn.offlineAt ?? previous?.offlineAt;
          hostStatuses.set(conn.hostPin, {
            status: 'error',
            error: err.message,
            ...(offlineReason ? { offlineReason } : {}),
            ...(offlineAt !== undefined ? { offlineAt } : {}),
          });
        }
        failBeforeReady(err);
        if (wasActive) options.onHostCleared?.(conn.hostPin, 'error');
        emitChanged();
      });

      ws.on('close', () => {
        conn.queue = conn.queue.finally(() => {
          clearTimeout(handshakeTimer);
          if (!conn.closed) {
            const wasActive = connections.get(conn.hostPin) === conn;
            const reason: 'disconnected' | 'revoked' | 'error' =
              conn.status === 'revoked'
                ? 'revoked'
                : conn.status === 'error'
                  ? 'error'
                  : 'disconnected';
            if (conn.status !== 'revoked' && conn.status !== 'error') {
              conn.status = 'disconnected';
              const previous = hostStatuses.get(conn.hostPin);
              const offlineReason = conn.offlineReason ?? previous?.offlineReason;
              const offlineAt = conn.offlineAt ?? previous?.offlineAt;
              hostStatuses.set(conn.hostPin, {
                status: 'disconnected',
                ...(offlineReason ? { offlineReason } : {}),
                ...(offlineAt !== undefined ? { offlineAt } : {}),
              });
            }
            failBeforeReady(new Error(conn.error ?? 'Connection to host computer closed.'));
            if (wasActive) options.onHostCleared?.(conn.hostPin, reason);
            emitChanged();
          }
        });
      });
    });
  }

  function request<T extends ComputerHostMessage['type']>(
    hostPin: string,
    payload: Extract<ComputerClientMessage, { requestId: string }>,
    expectedType: T,
  ): Promise<Extract<ComputerHostMessage, { type: T }>> {
    const conn = getLiveAuthorizedConnection(hostPin);
    if (!conn) {
      return Promise.reject(
        new ComputerRemoteRequestError('unauthorized', 'Not connected to this host computer.'),
      );
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pendingRequests.delete(payload.requestId);
        reject(new ComputerRemoteRequestError('failed', 'Remote request timed out.'));
      }, REQUEST_TIMEOUT_MS);
      timer.unref();
      conn.pendingRequests.set(payload.requestId, {
        timer,
        resolve: (message) => {
          if (message.type !== expectedType) {
            reject(new ComputerRemoteRequestError('failed', 'Unexpected host response.'));
            return;
          }
          resolve(message as Extract<ComputerHostMessage, { type: T }>);
        },
        reject,
      });
      try {
        sendOnConnection(conn, payload);
      } catch (error) {
        clearTimeout(timer);
        conn.pendingRequests.delete(payload.requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  return {
    snapshot,
    getClientId: async () => (await ensureIdentity()).clientId,
    isHostConnected: (hostPin: string): boolean => getLiveAuthorizedConnection(hostPin) !== null,

    async pairWithInvite(
      inviteCode: string,
      deviceName?: string,
    ): Promise<{
      verificationCode: string;
      hostPin: string;
      hostName: string;
      approved: Promise<void>;
      state: ComputerClientSnapshot;
    }> {
      const invite = decodeComputerInvite(inviteCode);
      if (invite.expiresAt <= clock()) {
        throw new ComputerRemoteRequestError(
          'invite_expired',
          'This invite has expired. Create a new invite on the host computer.',
        );
      }
      const endpoint = validateComputerRemoteEndpoint(invite.endpoint);
      if (outgoingConnection) {
        closeConnection(outgoingConnection, new Error('Replaced by a new pairing request.'));
      }
      const requestedName = deviceName?.trim();
      const label = (
        (requestedName && requestedName.length > 0 ? requestedName : undefined) ??
        (state.deviceName || defaultDeviceName())
      ).slice(0, 80);
      state.deviceName = label;
      outgoingView = {
        hostPin: invite.hostPin,
        hostName: invite.hostName,
        endpoint,
        verificationCode: '',
        status: 'connecting',
      };
      emitChanged();

      try {
        const opened = await openEncryptedSocket({
          hostPin: invite.hostPin,
          hostName: invite.hostName,
          endpoint,
          mode: {
            kind: 'pair',
            inviteId: invite.inviteId,
            inviteToken: invite.token,
            deviceName: label,
          },
        });
        outgoingConnection = opened.connection;
        outgoingView = {
          hostPin: invite.hostPin,
          hostName: invite.hostName,
          endpoint,
          verificationCode: opened.verificationCode,
          status:
            opened.connection.status === 'pending_approval' ? 'pending_approval' : 'connecting',
        };
        emitChanged();
        return {
          verificationCode: opened.verificationCode,
          hostPin: invite.hostPin,
          hostName: invite.hostName,
          approved: opened.settled,
          state: snapshot(),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not pair with host.';
        outgoingView = {
          hostPin: invite.hostPin,
          hostName: invite.hostName,
          endpoint,
          verificationCode: '',
          status: 'error',
          error: message,
        };
        emitChanged();
        throw error;
      }
    },

    cancelOutgoingPairing(): ComputerClientSnapshot {
      if (outgoingConnection) {
        closeConnection(outgoingConnection, new Error('Pairing cancelled.'));
      }
      outgoingView = null;
      emitChanged();
      return snapshot();
    },

    async connectHost(hostPin: string): Promise<ComputerClientSnapshot> {
      const host = state.pairedHosts.find((item) => item.hostPin === hostPin);
      if (!host) throw new Error('Paired host not found.');
      const existing = connections.get(hostPin);
      if (existing && existing.authorized && !existing.closed && existing.status === 'connected') {
        return snapshot();
      }
      if (existing) closeConnection(existing);
      const previous = hostStatuses.get(hostPin);
      hostStatuses.set(hostPin, {
        status: 'connecting',
        ...(previous?.offlineReason ? { offlineReason: previous.offlineReason } : {}),
        ...(previous?.offlineAt !== undefined ? { offlineAt: previous.offlineAt } : {}),
      });
      emitChanged();
      const opened = await openEncryptedSocket({
        hostPin: host.hostPin,
        hostName: host.hostName,
        endpoint: host.endpoint,
        mode: {
          kind: 'connect',
          deviceName: state.deviceName || defaultDeviceName(),
        },
      });
      await opened.settled;
      return snapshot();
    },

    async resumeHosts(): Promise<void> {
      for (const host of state.pairedHosts) {
        await this.connectHost(host.hostPin).catch(() => undefined);
      }
    },

    disconnectHost(hostPin: string): ComputerClientSnapshot {
      const existing = connections.get(hostPin);
      if (existing) closeConnection(existing, new Error('Disconnected from host computer.'));
      hostStatuses.set(hostPin, { status: 'disconnected' });
      options.onHostCleared?.(hostPin, 'disconnected');
      emitChanged();
      return snapshot();
    },

    async removeHost(hostPin: string): Promise<ComputerClientSnapshot> {
      const existing = connections.get(hostPin);
      if (existing) closeConnection(existing, new Error('Removed paired host.'));
      hostStatuses.delete(hostPin);
      state.pairedHosts = state.pairedHosts.filter((item) => item.hostPin !== hostPin);
      await persist();
      options.onHostCleared?.(hostPin, 'removed');
      emitChanged();
      return snapshot();
    },

    async listSessions(hostPin: string): Promise<SharedSessionSummary[]> {
      const reply = await request(
        hostPin,
        { type: 'sessions.list', requestId: crypto.randomUUID() },
        'sessions.list.result',
      );
      return reply.sessions;
    },

    async loadHistory(
      hostPin: string,
      appSessionId: string,
      loadOptions?: { cursor?: string; limit?: number },
    ): Promise<{ transcripts: unknown[]; hasMore?: boolean; olderCursor?: string }> {
      const reply = await request(
        hostPin,
        {
          type: 'session.history',
          requestId: crypto.randomUUID(),
          appSessionId,
          ...(loadOptions?.cursor !== undefined ? { cursor: loadOptions.cursor } : {}),
          ...(loadOptions?.limit !== undefined ? { limit: loadOptions.limit } : {}),
        },
        'session.history.result',
      );
      return {
        transcripts: reply.transcripts,
        ...(reply.hasMore !== undefined ? { hasMore: reply.hasMore } : {}),
        ...(reply.olderCursor !== undefined ? { olderCursor: reply.olderCursor } : {}),
      };
    },

    async subscribeSession(
      hostPin: string,
      appSessionId: string,
      afterSeq?: number,
    ): Promise<{
      generation: string;
      seq: number;
      replayed: ComputerSessionEvent[];
      awaitingHostApproval?: boolean;
      hostGeneration?: string;
      pendingApprovals?: RemoteApprovalEvent[];
      pendingQuestions?: RemoteQuestionEvent[];
    }> {
      const reply = await request(
        hostPin,
        {
          type: 'session.subscribe',
          requestId: crypto.randomUUID(),
          appSessionId,
          ...(afterSeq !== undefined ? { afterSeq } : {}),
        },
        'session.subscribed',
      );
      return {
        generation: reply.generation,
        seq: reply.seq,
        replayed: reply.replayed,
        ...(reply.awaitingHostApproval !== undefined
          ? { awaitingHostApproval: reply.awaitingHostApproval }
          : {}),
        ...(reply.hostGeneration !== undefined ? { hostGeneration: reply.hostGeneration } : {}),
        ...(reply.pendingApprovals !== undefined
          ? { pendingApprovals: reply.pendingApprovals }
          : {}),
        ...(reply.pendingQuestions !== undefined
          ? { pendingQuestions: reply.pendingQuestions }
          : {}),
      };
    },

    unsubscribeSession(hostPin: string, appSessionId: string): void {
      const conn = connections.get(hostPin);
      if (conn && conn.authorized && !conn.closed) {
        sendOnConnection(conn, { type: 'session.unsubscribe', appSessionId });
      }
    },

    async sendMessage(
      hostPin: string,
      appSessionId: string,
      text: string,
      clientMessageId?: string,
      attachmentIds?: string[],
    ): Promise<void> {
      await request(
        hostPin,
        {
          type: 'session.send',
          requestId: crypto.randomUUID(),
          appSessionId,
          text,
          ...(clientMessageId !== undefined ? { clientMessageId } : {}),
          ...(attachmentIds !== undefined ? { attachmentIds } : {}),
        },
        'session.send.result',
      );
    },

    async listProjects(
      hostPin: string,
      rootPath?: string,
    ): Promise<{
      authorizedDirs: AuthorizedDirectoryEntry[];
      projects: RemoteProjectEntry[];
    }> {
      const reply = await request(
        hostPin,
        {
          type: 'projects.list',
          requestId: crypto.randomUUID(),
          ...(rootPath !== undefined ? { rootPath } : {}),
        },
        'projects.list.result',
      );
      return {
        authorizedDirs: reply.authorizedDirs,
        projects: reply.projects,
      };
    },

    async getProjectBranches(
      hostPin: string,
      projectPath: string,
    ): Promise<RemoteProjectBranchesResult> {
      const reply = await request(
        hostPin,
        {
          type: 'project.branches',
          requestId: crypto.randomUUID(),
          projectPath,
        },
        'project.branches.result',
      );
      return {
        projectPath: reply.projectPath,
        isGitRepo: reply.isGitRepo,
        currentBranch: reply.currentBranch,
        detached: reply.detached,
        localBranches: reply.localBranches,
        remoteBranches: reply.remoteBranches,
        worktrees: reply.worktrees,
      };
    },

    async checkoutBranch(
      hostPin: string,
      input: {
        projectPath: string;
        branch: string;
        create?: boolean;
        base?: string;
        allowDirty?: boolean;
      },
    ): Promise<RemoteBranchCheckoutResult> {
      const reply = await request(
        hostPin,
        {
          type: 'project.branch.checkout',
          requestId: crypto.randomUUID(),
          projectPath: input.projectPath,
          branch: input.branch,
          ...(input.create !== undefined ? { create: input.create } : {}),
          ...(input.base !== undefined ? { base: input.base } : {}),
          ...(input.allowDirty !== undefined ? { allowDirty: input.allowDirty } : {}),
        },
        'project.branch.checkout.result',
      );
      return {
        projectPath: reply.projectPath,
        currentBranch: reply.currentBranch,
        detached: reply.detached,
        ok: true,
      };
    },

    async createWorktree(
      hostPin: string,
      input: {
        projectPath: string;
        branch?: string;
        base?: string;
        newBranch?: boolean;
        detached?: boolean;
        name?: string;
      },
    ): Promise<RemoteWorktreeCreateResult> {
      const reply = await request(
        hostPin,
        {
          type: 'project.worktree.create',
          requestId: crypto.randomUUID(),
          projectPath: input.projectPath,
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.base !== undefined ? { base: input.base } : {}),
          ...(input.newBranch !== undefined ? { newBranch: input.newBranch } : {}),
          ...(input.detached !== undefined ? { detached: input.detached } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
        'project.worktree.create.result',
      );
      return {
        projectPath: reply.projectPath,
        worktreePath: reply.worktreePath,
        ...(reply.branch !== undefined ? { branch: reply.branch } : {}),
      };
    },

    async createSession(
      hostPin: string,
      input: {
        clientRequestId: string;
        cwd: string;
        title?: string;
        goal?: string;
        provider?: string;
        modelId?: string;
        reasoningEffort?: string;
        interactionMode?: 'auto' | 'spec';
        autonomy?: string;
        attachmentIds?: string[];
      },
    ): Promise<{
      clientRequestId: string;
      session: SharedSessionSummary;
      deduplicated: boolean;
    }> {
      const reply = await request(
        hostPin,
        {
          type: 'session.create',
          requestId: crypto.randomUUID(),
          clientRequestId: input.clientRequestId,
          cwd: input.cwd,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.goal !== undefined ? { goal: input.goal } : {}),
          ...(input.provider !== undefined ? { provider: input.provider } : {}),
          ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
          ...(input.reasoningEffort !== undefined
            ? { reasoningEffort: input.reasoningEffort }
            : {}),
          ...(input.interactionMode !== undefined
            ? { interactionMode: input.interactionMode }
            : {}),
          ...(input.autonomy !== undefined ? { autonomy: input.autonomy } : {}),
          ...(input.attachmentIds !== undefined ? { attachmentIds: input.attachmentIds } : {}),
        },
        'session.create.result',
      );
      return {
        clientRequestId: reply.clientRequestId,
        session: reply.session,
        deduplicated: reply.deduplicated,
      };
    },

    async uploadAttachment(
      hostPin: string,
      input: {
        appSessionId?: string;
        kind: 'image' | 'file';
        fileName: string;
        mimeType: string;
        dataBase64: string;
        sha256?: string;
      },
    ): Promise<RemoteUploadedAttachment> {
      const reply = await request(
        hostPin,
        {
          type: 'attachment.upload',
          requestId: crypto.randomUUID(),
          ...(input.appSessionId !== undefined ? { appSessionId: input.appSessionId } : {}),
          kind: input.kind,
          fileName: input.fileName,
          mimeType: input.mimeType,
          dataBase64: input.dataBase64,
          ...(input.sha256 !== undefined ? { sha256: input.sha256 } : {}),
        },
        'attachment.upload.result',
      );
      return reply.attachment;
    },

    async respondApproval(
      hostPin: string,
      input: {
        appSessionId: string;
        interactionRequestId: string;
        hostGeneration: string;
        decision: string;
        persistRule?: boolean;
      },
    ): Promise<RemoteInteractionRespondResult> {
      const reply = await request(
        hostPin,
        {
          type: 'approval.respond',
          requestId: crypto.randomUUID(),
          appSessionId: input.appSessionId,
          interactionRequestId: input.interactionRequestId,
          hostGeneration: input.hostGeneration,
          decision: input.decision,
          ...(input.persistRule !== undefined ? { persistRule: input.persistRule } : {}),
        },
        'approval.respond.result',
      );
      return {
        appSessionId: reply.appSessionId,
        interactionRequestId: reply.interactionRequestId,
        applied: reply.applied,
        alreadySettled: reply.alreadySettled,
        settlement: reply.settlement,
      };
    },

    async respondQuestion(
      hostPin: string,
      input: {
        appSessionId: string;
        interactionRequestId: string;
        hostGeneration: string;
        cancelled: boolean;
        answers: RemoteQuestionAnswer[];
      },
    ): Promise<RemoteInteractionRespondResult> {
      const reply = await request(
        hostPin,
        {
          type: 'question.respond',
          requestId: crypto.randomUUID(),
          appSessionId: input.appSessionId,
          interactionRequestId: input.interactionRequestId,
          hostGeneration: input.hostGeneration,
          cancelled: input.cancelled,
          answers: input.answers,
        },
        'question.respond.result',
      );
      return {
        appSessionId: reply.appSessionId,
        interactionRequestId: reply.interactionRequestId,
        applied: reply.applied,
        alreadySettled: reply.alreadySettled,
        settlement: reply.settlement,
      };
    },

    async stopSession(hostPin: string, appSessionId: string): Promise<void> {
      await request(
        hostPin,
        {
          type: 'session.stop',
          requestId: crypto.randomUUID(),
          appSessionId,
        },
        'session.stop.result',
      );
    },

    async sendRawRequestForTest(
      hostPin: string,
      payload: Extract<ComputerClientMessage, { requestId: string }>,
    ): Promise<ComputerHostMessage> {
      return request(hostPin, payload, 'session.stop.result');
    },

    async listRemoteTerminals(
      hostPin: string,
    ): Promise<{ enabled: boolean; terminals: ComputerRemoteTerminalSummary[] }> {
      const reply = await request(
        hostPin,
        { type: 'terminal.list', requestId: crypto.randomUUID() },
        'terminal.list.result',
      );
      return { enabled: reply.enabled, terminals: reply.terminals };
    },

    async openRemoteTerminal(
      hostPin: string,
      openOptions?: { cwd?: string; cols?: number; rows?: number },
    ): Promise<{
      terminal: ComputerRemoteTerminalSummary;
      generation: string;
      seq: number;
      replay: ComputerRemoteTerminalChunk[];
      truncated?: boolean;
    }> {
      const reply = await request(
        hostPin,
        {
          type: 'terminal.open',
          requestId: crypto.randomUUID(),
          ...(openOptions?.cwd !== undefined ? { cwd: openOptions.cwd } : {}),
          ...(openOptions?.cols !== undefined ? { cols: openOptions.cols } : {}),
          ...(openOptions?.rows !== undefined ? { rows: openOptions.rows } : {}),
        },
        'terminal.opened',
      );
      return {
        terminal: reply.terminal,
        generation: reply.generation,
        seq: reply.seq,
        replay: reply.replay,
        ...(reply.truncated ? { truncated: true } : {}),
      };
    },

    async subscribeRemoteTerminal(
      hostPin: string,
      terminalId: string,
      afterSeq?: number,
    ): Promise<{
      terminal: ComputerRemoteTerminalSummary;
      generation: string;
      seq: number;
      replayed: ComputerRemoteTerminalChunk[];
      truncated?: boolean;
    }> {
      const reply = await request(
        hostPin,
        {
          type: 'terminal.subscribe',
          requestId: crypto.randomUUID(),
          terminalId,
          ...(afterSeq !== undefined ? { afterSeq } : {}),
        },
        'terminal.subscribed',
      );
      return {
        terminal: reply.terminal,
        generation: reply.generation,
        seq: reply.seq,
        replayed: reply.replayed,
        ...(reply.truncated ? { truncated: true } : {}),
      };
    },

    unsubscribeRemoteTerminal(hostPin: string, terminalId: string): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (conn) {
        sendOnConnection(conn, { type: 'terminal.unsubscribe', terminalId });
      }
    },

    async sendRemoteTerminalInput(
      hostPin: string,
      terminalId: string,
      data: string,
    ): Promise<void> {
      // Never queue terminal input while disconnected or offline: fail immediately.
      if (!getLiveAuthorizedConnection(hostPin)) {
        throw new ComputerRemoteRequestError(
          'disconnected',
          'Remote terminal is disconnected; input was not sent and will not be queued.',
        );
      }
      await request(
        hostPin,
        {
          type: 'terminal.input',
          requestId: crypto.randomUUID(),
          terminalId,
          data,
        },
        'terminal.input.result',
      );
    },

    async resizeRemoteTerminal(
      hostPin: string,
      terminalId: string,
      cols: number,
      rows: number,
    ): Promise<{ cols: number; rows: number }> {
      const reply = await request(
        hostPin,
        {
          type: 'terminal.resize',
          requestId: crypto.randomUUID(),
          terminalId,
          cols,
          rows,
        },
        'terminal.resize.result',
      );
      return { cols: reply.cols, rows: reply.rows };
    },

    async closeRemoteTerminal(hostPin: string, terminalId: string): Promise<void> {
      await request(
        hostPin,
        {
          type: 'terminal.close',
          requestId: crypto.randomUUID(),
          terminalId,
        },
        'terminal.close.result',
      );
    },

    async listRemotePreviewPorts(hostPin: string): Promise<ComputerRemotePreviewPortEntry[]> {
      const reply = await request(
        hostPin,
        { type: 'preview.ports.list', requestId: crypto.randomUUID() },
        'preview.ports.list.result',
      );
      return reply.ports;
    },

    sendPreviewHttpRequest(
      hostPin: string,
      payload: {
        requestId: string;
        streamId: string;
        port: number;
        targetHost?: string;
        method: string;
        path: string;
        headers: [string, string][];
        hasBody?: boolean;
      },
    ): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (!conn) throw new ComputerRemoteRequestError('disconnected', 'Host is not connected.');
      sendOnConnection(conn, {
        type: 'preview.http.request',
        requestId: payload.requestId,
        streamId: payload.streamId,
        port: payload.port,
        ...(payload.targetHost !== undefined ? { targetHost: payload.targetHost } : {}),
        method: payload.method,
        path: payload.path,
        headers: payload.headers,
        ...(payload.hasBody !== undefined ? { hasBody: payload.hasBody } : {}),
      });
    },

    sendPreviewHttpBody(
      hostPin: string,
      payload: { streamId: string; chunkBase64: string; end?: boolean },
    ): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (!conn) throw new ComputerRemoteRequestError('disconnected', 'Host is not connected.');
      sendOnConnection(conn, {
        type: 'preview.http.body',
        streamId: payload.streamId,
        chunkBase64: payload.chunkBase64,
        ...(payload.end !== undefined ? { end: payload.end } : {}),
      });
    },

    abortPreviewHttpRequest(hostPin: string, streamId: string): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (conn) sendOnConnection(conn, { type: 'preview.http.abort', streamId });
    },

    openPreviewWebSocket(
      hostPin: string,
      payload: {
        requestId: string;
        wsId: string;
        port: number;
        targetHost?: string;
        path: string;
        headers: [string, string][];
        protocols?: string[];
      },
    ): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (!conn) throw new ComputerRemoteRequestError('disconnected', 'Host is not connected.');
      sendOnConnection(conn, {
        type: 'preview.ws.open',
        requestId: payload.requestId,
        wsId: payload.wsId,
        port: payload.port,
        ...(payload.targetHost !== undefined ? { targetHost: payload.targetHost } : {}),
        path: payload.path,
        headers: payload.headers,
        ...(payload.protocols !== undefined ? { protocols: payload.protocols } : {}),
      });
    },

    sendPreviewWebSocketFrame(
      hostPin: string,
      payload: { wsId: string; dataBase64: string; isBinary: boolean },
    ): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (!conn) throw new ComputerRemoteRequestError('disconnected', 'Host is not connected.');
      sendOnConnection(conn, {
        type: 'preview.ws.frame',
        wsId: payload.wsId,
        dataBase64: payload.dataBase64,
        isBinary: payload.isBinary,
      });
    },

    closePreviewWebSocket(
      hostPin: string,
      payload: { wsId: string; code?: number; reason?: string },
    ): void {
      const conn = getLiveAuthorizedConnection(hostPin);
      if (conn) {
        sendOnConnection(conn, {
          type: 'preview.ws.close',
          wsId: payload.wsId,
          ...(payload.code !== undefined ? { code: payload.code } : {}),
          ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
        });
      }
    },

    async close(): Promise<void> {
      if (outgoingConnection) closeConnection(outgoingConnection);
      for (const conn of [...connections.values()]) closeConnection(conn);
      await writes;
    },
  };
}
