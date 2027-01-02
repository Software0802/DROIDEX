import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { z } from 'zod';
import { BRIDGE_PROTOCOL_VERSION } from '@droidex/protocol';
import {
  COMPUTER_INVITE_TTL_MS,
  COMPUTER_PAIRING_APPROVAL_TTL_MS,
  COMPUTER_REMOTE_HANDLE,
  COMPUTER_REMOTE_PATH,
  COMPUTER_REMOTE_PROTOCOL_VERSION,
  createHostHello,
  deriveVerificationCode,
  encodeBase64,
  encodeComputerInvite,
  encodeComputerMessageContent,
  fingerprint,
  finishHostHello,
  HOST_SEND_LIMITS,
  isComputerA4ErrorCode,
  MAX_WAITING_FRAMES,
  parseComputerClientMessage,
  publicKey,
  SendBudget,
  Tunnel,
  validateComputerRemoteEndpoint,
  validateLoopbackListenHost,
  verifyIdentity,
  type ComputerClientMessage,
  type ComputerHostMessage,
  type ComputerHostOfflineReason,
  type ComputerRemoteDeviceView,
  type ComputerRemoteErrorCode,
  type ComputerRemoteInviteView,
  type ComputerRemotePendingView,
  type ComputerRemotePreviewPortEntry,
  type ComputerRemoteTerminalState,
  type ComputerReplayGapReason,
  type ComputerSessionEvent,
  type HostHandshake,
  type Identity,
  type LoopbackListenHost,
  type RemoteInteractionRespondResult,
  type RemoteQuestionAnswer,
  type SecureChannel,
  type SharedSessionSummary,
} from '../../../packages/remote/src/index.js';
import { createComputerMessageLedger, type LedgerMessageRecord } from './computerMessageLedger.js';
import { importIdentity, privateKeySchema } from './hostState.js';
import { rawText } from './relayConnection.js';
import type { ComputerSessionPolicy } from './computerSessionPolicy.js';
import {
  createComputerTerminalHost,
  isComputerTerminalCommand,
  type ComputerTerminalBackend,
} from './computerTerminalHost.js';
import { createComputerPreviewHost, isComputerPreviewCommand } from './computerPreviewHost.js';

class UnconfirmedMessageError extends Error {}

const MESSAGE_RECEIPT_TIMEOUT_MS = 10_000;
// A window that closed or hit a usage limit must not hold another computer's message.
const COMPOSER_QUEUE_TIMEOUT_MS = 10_000;
const TURN_START_REPORT_MS = 250;

import type { ComputerAuthorizedDirs } from './computerAuthorizedDirs.js';
import {
  createComputerProjectsHost,
  formatPromptWithAttachments,
  type ComputerProjectsHost,
  type RemoteGitOperations,
  type RemoteSessionCreateBackendInput,
} from './computerProjectsHost.js';
import type { ComputerUploadsHost } from './computerUploadsHost.js';
import { createComputerApprovalHost } from './computerApprovalHost.js';

const MAX_CLIENT_PACKET_CHARS = 16 * 1024 * 1024;
const MAX_PAIRED_DEVICES = 20;
const MAX_CONSUMED_INVITES = 200;
const MAX_WAITING_PEERS = 16;
const MAX_AUTHORIZED_PEERS = 8;
const MAX_SESSION_REPLAY_EVENTS = 500;
const DISMISS_FLUSH_MS = 1_500;
const HANDSHAKE_TIMEOUT_MS = 30_000;

const pairedDeviceSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  publicKey: z.record(z.unknown()),
  pairedAt: z.number().finite(),
  lastSeenAt: z.number().finite(),
});

const activeInviteRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    endpoint: z.string().min(1).max(500),
    expiresAt: z.number().finite(),
    consumed: z.boolean(),
  })
  .strict();

const hostStorageSchema = z
  .object({
    version: z.literal(1),
    enabled: z.boolean(),
    listenHost: z.union([z.literal('127.0.0.1'), z.literal('::1')]).default('127.0.0.1'),
    listenPort: z.number().int().min(1).max(65535).nullable().default(null),
    endpointUrl: z.string().max(500).default(''),
    hostName: z.string().max(80).default(''),
    privateKey: privateKeySchema.optional(),
    devices: z.array(pairedDeviceSchema).max(MAX_PAIRED_DEVICES).default([]),
    consumedInviteIds: z.array(z.string().min(1).max(128)).max(MAX_CONSUMED_INVITES).default([]),
    activeInvite: activeInviteRecordSchema.nullable().default(null),
  })
  .strict();

type PersistedComputerHostState = Omit<
  z.infer<typeof hostStorageSchema>,
  'devices' | 'privateKey'
> & {
  devices: {
    id: string;
    name: string;
    publicKey: JsonWebKey;
    pairedAt: number;
    lastSeenAt: number;
  }[];
  privateKey?: JsonWebKey;
};

export interface ComputerSessionBackend {
  listSessions(appSessionIds: string[], signal?: AbortSignal): Promise<SharedSessionSummary[]>;
  hasKnownSession(appSessionId: string, signal?: AbortSignal): Promise<boolean>;
  loadHistory(
    appSessionId: string,
    options: { cursor?: string; limit?: number; signal?: AbortSignal },
  ): Promise<{ transcripts: unknown[]; hasMore?: boolean; olderCursor?: string }>;
  sendMessage(
    appSessionId: string,
    text: string,
    signal?: AbortSignal,
    sendOptions?: { fileBlock?: { paths: string[]; after: number } },
  ): Promise<void>;
  createSession?(
    input: RemoteSessionCreateBackendInput,
    signal?: AbortSignal,
  ): Promise<SharedSessionSummary>;
  stopSession?(appSessionId: string, signal?: AbortSignal): Promise<void>;
  respondToApproval?(
    appSessionId: string,
    requestId: string,
    outcome: string,
    signal?: AbortSignal,
    deviceId?: string,
    connectionId?: string,
  ): Promise<'applied' | 'unavailable' | 'rejected'>;
  respondToQuestion?(
    appSessionId: string,
    requestId: string,
    cancelled: boolean,
    answers: RemoteQuestionAnswer[],
    signal?: AbortSignal,
    deviceId?: string,
    connectionId?: string,
  ): Promise<'applied' | 'unavailable' | 'rejected'>;
  subscribeEvents?(listener: (appSessionId: string, event: unknown) => void): () => void;
  subscribeBackendReset?(listener: (generation: string) => void): () => void;
  ensureConnected?(): Promise<void>;
  waitForIdle?(appSessionId: string, signal: AbortSignal): Promise<void>;
  close?(): void;
}

export interface ComputerHostSnapshot {
  enabled: boolean;
  listenHost: LoopbackListenHost;
  listenPort: number | null;
  endpointUrl: string;
  status: 'off' | 'listening' | 'error';
  portInUse?: true;
  error?: string;
  hostPin: string;
  hostName: string;
  activeInvite: ComputerRemoteInviteView | null;
  pending: ComputerRemotePendingView[];
  devices: ComputerRemoteDeviceView[];
}

interface LivePeer {
  id: string;
  ws: WebSocket;
  handshake: HostHandshake;
  channel?: SecureChannel;
  tunnel?: Tunnel;
  deviceId?: string;
  authorized: boolean;
  revoked: boolean;
  dismissed: boolean;
  queued: number;
  queue: Promise<void>;
  deadline: number;
  subscriptions: Set<string>;
  inFlightReads: Map<string, { appSessionId: string | null; controller: AbortController }>;
}

interface PendingPairing {
  id: string;
  deviceId: string;
  deviceName: string;
  publicKey: JsonWebKey;
  verificationCode: string;
  expiresAt: number;
  peer: LivePeer;
}

interface SessionReplayBuffer {
  generation: string;
  seq: number;
  events: ComputerSessionEvent[];
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, 'hex');
  const right = Buffer.from(rightHex, 'hex');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function defaultHostName(): string {
  const raw = os
    .hostname()
    .replace(/\.local$/i, '')
    .trim();
  return (raw || 'Windows host').slice(0, 80);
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

function loopbackUrl(host: LoopbackListenHost, port: number): string {
  return host === '::1' ? `http://[::1]:${String(port)}` : `http://127.0.0.1:${String(port)}`;
}

export async function createComputerRemoteHost(options: {
  load: () => Promise<string | null>;
  save: (serialized: string) => Promise<void>;
  policy: ComputerSessionPolicy;
  backend: ComputerSessionBackend;
  revokeRemoteDevice?: (deviceId: string) => Promise<void>;
  connectRemoteDevice?: (deviceId: string, connectionId: string) => Promise<void>;
  revokeAllRemoteDecisions?: () => Promise<void>;
  terminalBackend?: ComputerTerminalBackend;
  terminalPolicyPath?: string;
  onTerminalStateChanged?: (state: ComputerRemoteTerminalState) => void;
  onPreviewPortsChanged?: (ports: ComputerRemotePreviewPortEntry[]) => void;
  authorizedDirs?: ComputerAuthorizedDirs;
  projectsHost?: ComputerProjectsHost;
  uploadsHost?: ComputerUploadsHost;
  git?: RemoteGitOperations;
  interactionTtlMs?: number;
  changed?: (snapshot: ComputerHostSnapshot) => void;
  now?: () => number;
  defaultListenHost?: LoopbackListenHost;
  defaultListenPort?: number | null;
  ledgerPath?: string;
  promptStorage?: { seal: (text: string) => string; open: (text: string) => string };
}) {
  const clock = options.now ?? Date.now;
  const ledger = createComputerMessageLedger({
    ...(options.ledgerPath ? { filePath: options.ledgerPath } : {}),
    now: clock,
  });
  await options.policy.load();

  let state: PersistedComputerHostState;
  const loadedRaw = await options.load();
  if (loadedRaw) {
    const parsed = hostStorageSchema.parse(JSON.parse(loadedRaw));
    state = {
      ...parsed,
      devices: parsed.devices.map((device) => ({
        ...device,
        publicKey: publicKey(device.publicKey),
      })),
    };
  } else {
    state = {
      version: 1,
      enabled: options.policy.isMasterEnabled(),
      listenHost: validateLoopbackListenHost(options.defaultListenHost ?? '127.0.0.1'),
      listenPort: options.defaultListenPort ?? null,
      endpointUrl: '',
      hostName: defaultHostName(),
      devices: [],
      consumedInviteIds: [],
      activeInvite: null,
    };
  }

  let identity: Identity | null = state.privateKey ? await importIdentity(state.privateKey) : null;
  let hostPin = identity ? await fingerprint(identity.publicKey) : '';
  let status: ComputerHostSnapshot['status'] = 'off';
  let portInUse = false;
  let errorMessage: string | undefined;
  let httpServer: http.Server | null = null;
  let wss: WebSocketServer | null = null;
  let boundPort: number | null = null;
  let closed = false;

  const peers = new Map<string, LivePeer>();
  const pending = new Map<string, PendingPairing>();
  const replayBuffers = new Map<string, SessionReplayBuffer>();
  const pendingApprovalIds = new Map<string, Set<string>>();
  const pendingApprovalCounts = new Map<string, number>();
  const sessionRunners = new Map<string, Promise<void>>();
  const admissions = new Map<string, Promise<unknown>>();
  const dispatching = new Map<string, { item: LedgerMessageRecord; controller: AbortController }>();
  const receiptWaiters = new Map<string, Set<() => void>>();
  const composerQueueWaiters = new Set<() => void>();
  let composerQueues: ReadonlySet<string> = new Set();
  const shutdownController = new AbortController();
  let hostGeneration: string = crypto.randomUUID();
  let ledgerRecovered = false;
  const sessionCwds = new Map<string, string>();
  let sessionsBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  let sessionsBroadcastInFlight = false;
  let sessionsBroadcastQueued = false;
  const budget = new SendBudget(HOST_SEND_LIMITS, clock);
  let mutations: Promise<void> = Promise.resolve();
  let writes: Promise<void> = Promise.resolve();

  const peerHostAdapter = {
    isHostAuthorized: (peerId: string): boolean => {
      const peer = peers.get(peerId);
      return peer ? isPeerAuthorized(peer) : false;
    },
    isHostEnabled: (): boolean => state.enabled && options.policy.isMasterEnabled(),
    getPeerDeviceId: (peerId: string): string | undefined => peers.get(peerId)?.deviceId,
    sendToPeer: (peerId: string, message: ComputerHostMessage): void => {
      const peer = peers.get(peerId);
      if (peer) sendMessage(peer, message);
    },
    listAuthorizedPeerIds: (): string[] =>
      [...peers.values()].filter((peer) => isPeerAuthorized(peer)).map((peer) => peer.id),
    now: clock,
  };

  const terminalHost = createComputerTerminalHost({
    ...peerHostAdapter,
    ...(options.terminalBackend ? { backend: options.terminalBackend } : {}),
    ...(options.terminalPolicyPath ? { policyFilePath: options.terminalPolicyPath } : {}),
    ...(options.onTerminalStateChanged ? { onStateChanged: options.onTerminalStateChanged } : {}),
  });
  await terminalHost.load();

  const previewHost = createComputerPreviewHost({
    ...peerHostAdapter,
    ...(options.onPreviewPortsChanged ? { onPortsChanged: options.onPreviewPortsChanged } : {}),
  });
  const approvalHost = createComputerApprovalHost({
    backend: options.backend,
    hostName: () => state.hostName || defaultHostName(),
    now: clock,
    ...(options.interactionTtlMs !== undefined
      ? { interactionTtlMs: options.interactionTtlMs }
      : {}),
    onSettledEvent: (appSessionId, event) => {
      emitProjectedSessionEvent(appSessionId, event, event.type === 'host.approval');
    },
  });

  const projectsHost: ComputerProjectsHost | null =
    options.projectsHost ??
    (options.authorizedDirs
      ? createComputerProjectsHost({
          authorizedDirs: options.authorizedDirs,
          policy: options.policy,
          backend: options.backend,
          uploads: options.uploadsHost,
          git: options.git,
          worktreeRequestFile: options.ledgerPath,
          onSessionsChanged: () => {
            scheduleSessionsBroadcast();
          },
        })
      : null);

  function mutate<T>(action: () => Promise<T>): Promise<T> {
    const run = mutations.then(action);
    mutations = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function persist(): Promise<void> {
    const run = writes.then(() => options.save(JSON.stringify(state)));
    writes = run.catch(() => undefined);
    return run;
  }

  async function ensureIdentity(): Promise<Identity> {
    if (identity) return identity;
    const generated = await generateExportableIdentity();
    state.privateKey = generated.privateKey;
    identity = generated.identity;
    hostPin = await fingerprint(identity.publicKey);
    await persist();
    return identity;
  }

  function connectedDeviceIds(): Set<string> {
    const ids = new Set<string>();
    for (const peer of peers.values()) {
      if (peer.authorized && !peer.revoked && !peer.dismissed && peer.deviceId) {
        ids.add(peer.deviceId);
      }
    }
    return ids;
  }

  function currentActiveInvite(): ComputerRemoteInviteView | null {
    const invite = state.activeInvite;
    if (!invite || invite.consumed || invite.expiresAt <= clock()) return null;
    return { id: invite.id, endpoint: invite.endpoint, expiresAt: invite.expiresAt };
  }

  function snapshot(): ComputerHostSnapshot {
    const connected = connectedDeviceIds();
    const now = clock();
    return {
      enabled: state.enabled,
      listenHost: state.listenHost,
      listenPort: boundPort ?? state.listenPort,
      endpointUrl: state.endpointUrl,
      status,
      ...(portInUse ? { portInUse: true } : {}),
      ...(errorMessage ? { error: errorMessage } : {}),
      hostPin,
      hostName: state.hostName || defaultHostName(),
      activeInvite: currentActiveInvite(),
      pending: [...pending.values()]
        .filter((item) => item.expiresAt > now && !item.peer.dismissed)
        .map((item) => ({
          id: item.id,
          deviceId: item.deviceId,
          deviceName: item.deviceName,
          verificationCode: item.verificationCode,
          expiresAt: item.expiresAt,
        })),
      devices: state.devices.map((device) => ({
        id: device.id,
        name: device.name,
        pairedAt: device.pairedAt,
        lastSeenAt: device.lastSeenAt,
        connected: connected.has(device.id),
      })),
    };
  }

  function emitChanged(): void {
    options.changed?.(snapshot());
  }

  function isPeerAlive(peer: LivePeer): boolean {
    return peers.get(peer.id) === peer && !peer.dismissed;
  }

  function isPeerSocketOpen(peer: LivePeer): boolean {
    return peers.get(peer.id) === peer && peer.ws.readyState === WebSocket.OPEN;
  }

  function isHostEnabled(): boolean {
    return state.enabled;
  }

  function isPeerAuthorized(peer: LivePeer): boolean {
    if (!state.enabled || !options.policy.isMasterEnabled()) return false;
    if (!peer.authorized || peer.revoked || peer.dismissed || !peer.deviceId) return false;
    return state.devices.some((device) => device.id === peer.deviceId);
  }

  function sharedSessionIds(): string[] {
    const { sessions } = options.policy.snapshot();
    return Object.keys(sessions).filter((id) => sessions[id]);
  }

  function canAccessSession(peer: LivePeer, appSessionId: string): boolean {
    if (!isPeerAuthorized(peer)) return false;
    return options.policy.isSessionShared(appSessionId);
  }

  function sendMessage(peer: LivePeer, message: ComputerHostMessage): void {
    if (peers.get(peer.id) !== peer) return;
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    peer.tunnel?.send(message);
  }

  function abortReads(peer: LivePeer, appSessionId?: string): void {
    for (const [requestId, read] of peer.inFlightReads) {
      if (appSessionId === undefined || read.appSessionId === appSessionId) {
        read.controller.abort();
        peer.inFlightReads.delete(requestId);
      }
    }
  }

  function dropPeer(peer: LivePeer, graceful = false): void {
    peer.authorized = false;
    peer.dismissed = true;
    terminalHost.onPeerDisconnected(peer.id);
    previewHost.onPeerDisconnected(peer.id);
    abortReads(peer);
    peer.subscriptions.clear();
    for (const [id, item] of pending) {
      if (item.peer === peer) pending.delete(id);
    }
    peer.tunnel?.close();
    peers.delete(peer.id);
    if (peer.ws.readyState === WebSocket.OPEN || peer.ws.readyState === WebSocket.CONNECTING) {
      if (graceful && peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.close(1000, 'closed');
        const force = setTimeout(() => {
          if (peer.ws.readyState !== WebSocket.CLOSED) peer.ws.terminate();
        }, 500);
        force.unref();
      } else {
        peer.ws.terminate();
      }
    }
    emitChanged();
  }

  async function dismissPeer(peer: LivePeer, message: ComputerHostMessage): Promise<void> {
    if (peer.dismissed) return;
    peer.authorized = false;
    peer.dismissed = true;
    terminalHost.onPeerDisconnected(peer.id);
    previewHost.onPeerDisconnected(peer.id);
    abortReads(peer);
    peer.subscriptions.clear();
    for (const [id, item] of pending) {
      if (item.peer === peer) pending.delete(id);
    }
    sendMessage(peer, message);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      peer.tunnel?.flush(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DISMISS_FLUSH_MS);
        timer.unref();
      }),
    ]);
    clearTimeout(timer);
    dropPeer(peer, true);
  }

  function recordConsumedInvite(inviteId: string): void {
    if (!state.consumedInviteIds.includes(inviteId)) {
      state.consumedInviteIds = [...state.consumedInviteIds, inviteId].slice(-MAX_CONSUMED_INVITES);
    }
  }

  function isPendingPeer(peer: LivePeer): boolean {
    return [...pending.values()].some((item) => item.peer === peer);
  }

  async function handleSocket(ws: WebSocket): Promise<void> {
    if (!state.enabled || !identity) {
      ws.close(1008, 'Computer Remote is off');
      return;
    }
    const waiting = [...peers.values()].filter((item) => !item.authorized && !isPendingPeer(item));
    if (waiting[0] && waiting.length >= MAX_WAITING_PEERS) {
      dropPeer(waiting[0]);
    }
    const handshake = await createHostHello(COMPUTER_REMOTE_HANDLE, identity);
    if (!isHostEnabled() || ws.readyState !== WebSocket.OPEN) {
      ws.close(1008, 'Computer Remote is off');
      return;
    }
    const peer: LivePeer = {
      id: crypto.randomUUID(),
      ws,
      handshake,
      authorized: false,
      revoked: false,
      dismissed: false,
      queued: 0,
      queue: Promise.resolve(),
      deadline: clock() + HANDSHAKE_TIMEOUT_MS,
      subscriptions: new Set(),
      inFlightReads: new Map(),
    };
    peers.set(peer.id, peer);
    ws.send(JSON.stringify(handshake.hello));

    ws.on('message', (raw: RawData) => {
      if (peers.get(peer.id) !== peer) return;
      if (++peer.queued > MAX_WAITING_FRAMES) {
        dropPeer(peer);
        return;
      }
      peer.queue = peer.queue
        .then(() => receiveRaw(peer, raw))
        .catch(() => {
          dropPeer(peer);
        })
        .finally(() => {
          peer.queued--;
        });
    });
    ws.on('close', () => {
      if (peers.get(peer.id) === peer) dropPeer(peer);
    });
    ws.on('error', () => {
      if (peers.get(peer.id) === peer) dropPeer(peer);
    });
  }

  async function receiveRaw(peer: LivePeer, raw: RawData): Promise<void> {
    if (!isPeerAlive(peer)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText(raw));
    } catch {
      dropPeer(peer);
      return;
    }
    if (!peer.channel) {
      const channel = await finishHostHello(COMPUTER_REMOTE_HANDLE, peer.handshake, parsed);
      if (!isPeerAlive(peer)) return;
      peer.channel = channel;
      peer.tunnel = new Tunnel({
        write: async (frame) => {
          if (!isPeerSocketOpen(peer)) return;
          const encrypted = await channel.encrypt(frame);
          if (!isPeerSocketOpen(peer)) return;
          peer.ws.send(JSON.stringify(encrypted));
        },
        deliver: (message) => {
          const command = parseComputerClientMessage(message);
          void dispatchCommand(peer, command);
        },
        fail: () => {
          dropPeer(peer);
        },
        budget,
        maxReceiveChars: MAX_CLIENT_PACKET_CHARS,
      });
      return;
    }
    const decrypted = await peer.channel.decrypt(parsed);
    if (!isPeerAlive(peer)) return;
    await peer.tunnel?.receive(decrypted);
  }

  async function dispatchCommand(peer: LivePeer, command: ComputerClientMessage): Promise<void> {
    if (peers.get(peer.id) !== peer || peer.dismissed) return;
    if (!peer.authorized) {
      if (command.type === 'pair.request') {
        await handlePairRequest(peer, command);
        return;
      }
      if (command.type === 'auth.connect') {
        await handleAuthConnect(peer, command);
        return;
      }
      dropPeer(peer);
      return;
    }
    if (!isPeerAuthorized(peer)) {
      void dismissPeer(peer, {
        type: 'auth.revoked',
        message: state.enabled ? 'This device was revoked.' : 'Computer Remote was turned off.',
      });
      return;
    }
    switch (command.type) {
      case 'ping':
        sendMessage(peer, { type: 'pong' });
        return;
      case 'sessions.list':
        await handleSessionsList(peer, command.requestId);
        return;
      case 'session.history':
        await handleSessionHistory(peer, command);
        return;
      case 'session.subscribe':
        await handleSessionSubscribe(peer, command);
        return;
      case 'session.unsubscribe':
        peer.subscriptions.delete(command.appSessionId);
        return;
      case 'session.send':
        await handleSessionSend(peer, command);
        return;
      case 'session.messageStatus':
        await handleSessionMessageStatus(peer, command);
        return;
      case 'projects.list':
        await handleProjectsList(peer, command);
        return;
      case 'project.branches':
        await handleProjectBranches(peer, command);
        return;
      case 'project.branch.checkout':
        await handleProjectBranchCheckout(peer, command);
        return;
      case 'project.worktree.create':
        await handleProjectWorktreeCreate(peer, command);
        return;
      case 'session.create':
        await handleSessionCreate(peer, command);
        return;
      case 'attachment.upload':
        await handleAttachmentUpload(peer, command);
        return;
      case 'approval.respond':
        await handleApprovalRespond(peer, command);
        return;
      case 'question.respond':
        await handleQuestionRespond(peer, command);
        return;
      case 'session.stop':
        await handleSessionStop(peer, command);
        return;
      case 'authorized_dirs.add':
      case 'authorized_dirs.remove':
      case 'session.escalate_permissions':
      case 'secret.respond':
      case 'auth.sign_in':
        handleForbiddenRemoteAction(peer, command);
        return;
      case 'pair.request':
      case 'auth.connect':
        return;
      default:
        if (isComputerTerminalCommand(command)) {
          await terminalHost.handleCommand(peer.id, command);
          return;
        }
        if (isComputerPreviewCommand(command)) {
          previewHost.handleCommand(peer.id, command);
          return;
        }
        return;
    }
  }

  async function handlePairRequest(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'pair.request' }>,
  ): Promise<void> {
    await mutate(async () => {
      if (peers.get(peer.id) !== peer || peer.dismissed || !peer.channel) return;
      if (!state.enabled) {
        void dismissPeer(peer, {
          type: 'pair.error',
          code: 'disabled',
          message: 'Computer Remote is turned off on the host.',
        });
        return;
      }
      if (isPendingPeer(peer)) return;
      const validSignature = await verifyIdentity(
        command.publicKey,
        peer.channel.challenge,
        command.signature,
      );
      if (!validSignature) {
        void dismissPeer(peer, {
          type: 'pair.error',
          code: 'invite_invalid',
          message: 'Device signature verification failed.',
        });
        return;
      }
      const invite = state.activeInvite;
      if (
        state.consumedInviteIds.includes(command.inviteId) ||
        (invite?.id === command.inviteId && invite.consumed)
      ) {
        void dismissPeer(peer, {
          type: 'pair.error',
          code: 'invite_used',
          message: 'This invite has already been used.',
        });
        return;
      }
      if (!invite || invite.id !== command.inviteId) {
        void dismissPeer(peer, {
          type: 'pair.error',
          code: 'invite_invalid',
          message: 'This invite is not valid on this host.',
        });
        return;
      }
      if (invite.expiresAt <= clock()) {
        void dismissPeer(peer, {
          type: 'pair.error',
          code: 'invite_expired',
          message: 'This invite has expired. Create a new invite on the host computer.',
        });
        return;
      }
      const presentedHash = sha256Hex(command.inviteToken);
      if (!timingSafeHexEqual(presentedHash, invite.tokenHash)) {
        void dismissPeer(peer, {
          type: 'pair.error',
          code: 'invite_invalid',
          message: 'This invite is not valid on this host.',
        });
        return;
      }

      // Single-use: consume and persist immediately before emitting pair.pending.
      invite.consumed = true;
      recordConsumedInvite(invite.id);
      const challenge = peer.channel.challenge;
      await persist();
      if (!isPeerAlive(peer)) return;

      const deviceId = await fingerprint(command.publicKey);
      const verificationCode = await deriveVerificationCode(challenge, hostPin, deviceId);
      if (!isPeerAlive(peer)) return;
      const pendingId = crypto.randomUUID();
      const expiresAt = clock() + COMPUTER_PAIRING_APPROVAL_TTL_MS;
      pending.set(pendingId, {
        id: pendingId,
        deviceId,
        deviceName: command.deviceName,
        publicKey: command.publicKey,
        verificationCode,
        expiresAt,
        peer,
      });
      peer.deadline = expiresAt;
      sendMessage(peer, { type: 'pair.pending', pendingId, expiresAt });
      emitChanged();
    });
  }

  async function handleAuthConnect(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'auth.connect' }>,
  ): Promise<void> {
    if (peers.get(peer.id) !== peer || peer.dismissed || !peer.channel) return;
    if (!state.enabled) {
      void dismissPeer(peer, {
        type: 'auth.error',
        code: 'disabled',
        message: 'Computer Remote is turned off on the host.',
      });
      return;
    }
    const validSignature = await verifyIdentity(
      command.publicKey,
      peer.channel.challenge,
      command.signature,
    );
    if (!validSignature) {
      void dismissPeer(peer, {
        type: 'auth.error',
        code: 'invalid',
        message: 'Device authentication failed.',
      });
      return;
    }
    const deviceId = await fingerprint(command.publicKey);
    if (!isPeerAlive(peer)) return;
    const device = state.devices.find((item) => item.id === deviceId);
    if (!device) {
      void dismissPeer(peer, {
        type: 'auth.revoked',
        message: 'This device is not paired or was revoked.',
      });
      return;
    }
    device.lastSeenAt = clock();
    device.name = command.deviceName || device.name;
    await authorizePeer(peer, device.id);
    void persist().catch(() => undefined);
    emitChanged();
  }

  function isAwaitingHostApproval(appSessionId: string): boolean {
    return approvalHost.isAwaitingHostApproval(appSessionId);
  }

  function sanitizeSharedSummary(raw: Record<string, unknown>): SharedSessionSummary | null {
    if (typeof raw.appSessionId !== 'string' || !raw.appSessionId) return null;
    if (raw.sessionPurpose === 'bot') return null;
    if (typeof raw.cwd === 'string' && raw.cwd) {
      sessionCwds.set(raw.appSessionId, raw.cwd);
    }
    const awaiting = raw.awaitingHostApproval === true || isAwaitingHostApproval(raw.appSessionId);
    return {
      appSessionId: raw.appSessionId,
      title: typeof raw.title === 'string' ? raw.title : '',
      cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
      ...(raw.workspaceKind === 'folder' || raw.workspaceKind === 'none'
        ? { workspaceKind: raw.workspaceKind }
        : {}),
      provider: typeof raw.provider === 'string' ? raw.provider : 'droid',
      ...(typeof raw.modelId === 'string' && raw.modelId ? { modelId: raw.modelId } : {}),
      phase: typeof raw.phase === 'string' ? raw.phase : 'intake',
      ...(raw.streaming === true ? { streaming: true } : {}),
      ...(awaiting ? { awaitingHostApproval: true } : {}),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : clock(),
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : clock(),
    };
  }

  function sanitizeTranscriptForRemote(
    appSessionId: string,
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const copy: Record<string, unknown> = { ...raw };
    // Never forward provider raw objects over Computer Remote.
    delete copy.raw;
    // While host approval is pending, strip unapproved transient tool_call
    // arguments so sensitive command args cannot leak ahead of host approval.
    if (
      copy.kind === 'tool_call' &&
      copy.transient === true &&
      isAwaitingHostApproval(appSessionId)
    ) {
      delete copy.toolArgs;
    }
    return copy;
  }

  function sanitizeRemoteEvent(
    appSessionId: string,
    rawEvent: unknown,
  ): {
    events: unknown[];
    notifySessions?: boolean;
  } {
    if (!rawEvent || typeof rawEvent !== 'object') return { events: [rawEvent] };
    const record = rawEvent as Record<string, unknown>;
    const type = record.type;

    const observed = approvalHost.observeBackendEvent(
      appSessionId,
      rawEvent,
      sessionCwds.get(appSessionId),
    );
    if (observed.handled) {
      return {
        events: observed.events,
        ...(observed.notifySessions ? { notifySessions: true } : {}),
      };
    }

    if (type === 'event.appended' && record.event && typeof record.event === 'object') {
      return {
        events: [
          {
            type: 'event.appended',
            event: sanitizeTranscriptForRemote(
              appSessionId,
              record.event as Record<string, unknown>,
            ),
          },
        ],
      };
    }

    if (
      (type === 'session.updated' || type === 'session.created' || type === 'session.forked') &&
      record.session &&
      typeof record.session === 'object'
    ) {
      const summary = sanitizeSharedSummary(record.session as Record<string, unknown>);
      if (!summary) return { events: [] };
      return {
        events: [{ type: 'session.updated', session: summary }],
        notifySessions: true,
      };
    }

    return { events: [rawEvent] };
  }

  function hasAuthorizedPeers(): boolean {
    for (const peer of peers.values()) {
      if (isPeerAuthorized(peer)) return true;
    }
    return false;
  }

  function isHostActive(): boolean {
    return !closed && state.enabled && options.policy.isMasterEnabled();
  }

  async function broadcastSharedSessionsNow(): Promise<void> {
    if (!isHostActive() || !hasAuthorizedPeers()) {
      return;
    }
    if (sessionsBroadcastInFlight) {
      sessionsBroadcastQueued = true;
      return;
    }
    sessionsBroadcastInFlight = true;
    try {
      const allSessions = await options.backend.listSessions(sharedSessionIds());
      if (!isHostActive()) return;
      for (const peer of peers.values()) {
        if (!isPeerAuthorized(peer)) continue;
        const allowed = allSessions
          .filter((session) => canAccessSession(peer, session.appSessionId))
          .map((session) => ({
            ...session,
            ...(isAwaitingHostApproval(session.appSessionId) ? { awaitingHostApproval: true } : {}),
          }));
        sendMessage(peer, { type: 'sessions.changed', sessions: allowed });
      }
    } catch {
      // Best-effort push; clients can still fetch via sessions.list.
    } finally {
      sessionsBroadcastInFlight = false;
      if (sessionsBroadcastQueued) {
        sessionsBroadcastQueued = false;
        scheduleSessionsBroadcast();
      }
    }
  }

  function scheduleSessionsBroadcast(): void {
    if (closed || !state.enabled || !options.policy.isMasterEnabled() || !hasAuthorizedPeers()) {
      return;
    }
    if (sessionsBroadcastTimer !== null) return;
    sessionsBroadcastTimer = setTimeout(() => {
      sessionsBroadcastTimer = null;
      void broadcastSharedSessionsNow();
    }, 30);
    sessionsBroadcastTimer.unref();
  }

  const latestDeviceConnections = new Map<string, string>();
  async function authorizePeer(peer: LivePeer, deviceId: string): Promise<void> {
    latestDeviceConnections.set(deviceId, peer.id);
    const existingPeers = [...peers.values()].filter(
      (item) => item.authorized && !item.dismissed,
    );
    for (const old of existingPeers) if (old.deviceId === deviceId && old !== peer) dropPeer(old);
    try { await options.connectRemoteDevice?.(deviceId, peer.id); } catch { /* Viewing and ordinary chat remain available. */ }
    if (!isPeerAlive(peer) || latestDeviceConnections.get(deviceId) !== peer.id || !state.enabled || !state.devices.some((device) => device.id === deviceId)) { dropPeer(peer); return; }
    const authorizedPeers = [...peers.values()].filter((item) => item.authorized && !item.dismissed);
    if (authorizedPeers.length >= MAX_AUTHORIZED_PEERS) {
      const oldest =
        authorizedPeers.find((item) => item.deviceId === deviceId) ?? authorizedPeers[0];
      dropPeer(oldest);
    }
    peer.deviceId = deviceId;
    peer.authorized = true;
    peer.revoked = false;
    void options.backend.ensureConnected?.().catch(() => undefined);
    sendMessage(peer, {
      type: 'auth.ok',
      protocol: COMPUTER_REMOTE_PROTOCOL_VERSION,
      hostPin,
      hostName: state.hostName || defaultHostName(),
    });
  }

  function sendRequestError(
    peer: LivePeer,
    requestId: string,
    code: ComputerRemoteErrorCode,
    message: string,
  ): void {
    sendMessage(peer, { type: 'request.error', requestId, code, message });
  }

  async function handleSessionsList(peer: LivePeer, requestId: string): Promise<void> {
    if (!isPeerAuthorized(peer)) {
      sendRequestError(peer, requestId, 'unauthorized', 'This device is not authorized.');
      return;
    }
    const controller = new AbortController();
    peer.inFlightReads.set(requestId, { appSessionId: null, controller });
    try {
      const allSessions = await options.backend.listSessions(sharedSessionIds(), controller.signal);
      if (controller.signal.aborted || !isPeerAuthorized(peer)) {
        if (!peer.dismissed) {
          sendRequestError(
            peer,
            requestId,
            state.enabled ? 'unauthorized' : 'remote_disabled',
            'Remote access was revoked.',
          );
        }
        return;
      }
      for (const session of allSessions) {
        if (session.cwd) sessionCwds.set(session.appSessionId, session.cwd);
      }
      const allowed = allSessions
        .filter((session) => canAccessSession(peer, session.appSessionId))
        .map((session) => ({
          ...session,
          ...(isAwaitingHostApproval(session.appSessionId) ? { awaitingHostApproval: true } : {}),
        }));
      sendMessage(peer, { type: 'sessions.list.result', requestId, sessions: allowed });
    } catch (error) {
      if (peer.dismissed) return;
      const aborted = controller.signal.aborted;
      sendRequestError(
        peer,
        requestId,
        aborted ? (state.enabled ? 'unauthorized' : 'remote_disabled') : 'failed',
        aborted
          ? 'Remote access was revoked while reading.'
          : error instanceof Error
            ? error.message
            : 'Could not list sessions.',
      );
    } finally {
      peer.inFlightReads.delete(requestId);
    }
  }

  async function verifySessionAuthorized(
    peer: LivePeer,
    requestId: string,
    appSessionId: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!state.enabled || !options.policy.isMasterEnabled()) {
      sendRequestError(peer, requestId, 'remote_disabled', 'Computer Remote is turned off.');
      return false;
    }
    if (!isPeerAuthorized(peer)) {
      sendRequestError(peer, requestId, 'unauthorized', 'This device is not authorized.');
      return false;
    }
    const known = await options.backend.hasKnownSession(appSessionId, signal);
    if (signal.aborted || peer.dismissed) return false;
    if (!known) {
      sendRequestError(peer, requestId, 'session_not_found', 'Session not found.');
      return false;
    }
    if (!canAccessSession(peer, appSessionId)) {
      sendRequestError(
        peer,
        requestId,
        'session_not_shared',
        'This session is not shared over Remote.',
      );
      return false;
    }
    return true;
  }

  async function handleSessionHistory(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'session.history' }>,
  ): Promise<void> {
    const { requestId, appSessionId, cursor, limit } = command;
    const controller = new AbortController();
    peer.inFlightReads.set(requestId, { appSessionId, controller });
    try {
      if (!(await verifySessionAuthorized(peer, requestId, appSessionId, controller.signal))) {
        return;
      }
      const page = await options.backend.loadHistory(appSessionId, {
        cursor,
        limit,
        signal: controller.signal,
      });
      if (controller.signal.aborted || !canAccessSession(peer, appSessionId)) {
        if (!peer.dismissed) {
          sendRequestError(
            peer,
            requestId,
            state.enabled ? 'session_not_shared' : 'remote_disabled',
            'Remote access to this session was revoked.',
          );
        }
        return;
      }
      sendMessage(peer, {
        type: 'session.history.result',
        requestId,
        appSessionId,
        transcripts: page.transcripts,
        ...(page.hasMore !== undefined ? { hasMore: page.hasMore } : {}),
        ...(page.olderCursor !== undefined ? { olderCursor: page.olderCursor } : {}),
      });
    } catch (error) {
      if (peer.dismissed) return;
      const aborted = controller.signal.aborted;
      sendRequestError(
        peer,
        requestId,
        aborted ? (state.enabled ? 'session_not_shared' : 'remote_disabled') : 'failed',
        aborted
          ? 'Remote access to this session was revoked while reading.'
          : error instanceof Error
            ? error.message
            : 'Could not load session history.',
      );
    } finally {
      peer.inFlightReads.delete(requestId);
    }
  }

  function nextSessionGeneration(): string {
    return `${hostGeneration}:${crypto.randomUUID().slice(0, 8)}`;
  }

  function bufferFor(appSessionId: string): SessionReplayBuffer {
    let buffer = replayBuffers.get(appSessionId);
    if (!buffer) {
      buffer = { generation: nextSessionGeneration(), seq: 0, events: [] };
      replayBuffers.set(appSessionId, buffer);
    }
    return buffer;
  }

  function isClosed(): boolean {
    return closed;
  }

  function admitInOrder<T>(appSessionId: string, admit: () => Promise<T>): Promise<T> {
    const previous = admissions.get(appSessionId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(admit)
      .finally(() => {
        if (admissions.get(appSessionId) === next) admissions.delete(appSessionId);
      });
    admissions.set(appSessionId, next);
    return next;
  }

  function notifyReceipt(clientMessageId: string): void {
    for (const resolve of receiptWaiters.get(clientMessageId) ?? []) resolve();
  }

  async function waitForReceipt(
    record: LedgerMessageRecord,
    signal: AbortSignal,
    timeoutMs?: number,
  ): Promise<void> {
    const current = ledger.queryStatus(record.appSessionId, record.clientMessageId);
    if (signal.aborted || (current.status !== 'queued' && current.status !== 'running')) return;
    const waiters = receiptWaiters.get(record.clientMessageId) ?? new Set<() => void>();
    receiptWaiters.set(record.clientMessageId, waiters);
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        waiters.delete(finish);
        if (waiters.size === 0) receiptWaiters.delete(record.clientMessageId);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = timeoutMs === undefined ? undefined : setTimeout(finish, timeoutMs);
      timer?.unref();
      waiters.add(finish);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  function revokeQueuedRemote(filter?: { appSessionId?: string; deviceId?: string }): void {
    for (const id of ledger.revokeQueuedRemote(filter)) notifyReceipt(id);
    for (const { item, controller } of dispatching.values()) {
      if (
        item.origin === 'remote' &&
        (filter?.appSessionId === undefined || item.appSessionId === filter.appSessionId) &&
        (filter?.deviceId === undefined || item.deviceId === filter.deviceId)
      ) {
        ledger.markUnconfirmed(item.clientMessageId, 'Remote access was revoked during delivery.');
        controller.abort();
        notifyReceipt(item.clientMessageId);
      }
    }
  }

  function stillAuthorized(item: LedgerMessageRecord): boolean {
    return (
      item.origin === 'host' ||
      (isHostEnabled() &&
        options.policy.isSessionShared(item.appSessionId) &&
        state.devices.some((device) => device.id === item.deviceId))
    );
  }

  /** True when this computer's composer sent a prompt it queued before the waiting message. */
  async function composerSentFirst(appSessionId: string): Promise<boolean> {
    if (!composerQueues.has(appSessionId)) return false;
    const changed = await new Promise<boolean>((resolve) => {
      const finish = (sent: boolean) => {
        clearTimeout(timer);
        composerQueueWaiters.delete(onChange);
        shutdownController.signal.removeEventListener('abort', onChange);
        resolve(sent);
      };
      const onChange = () => {
        finish(true);
      };
      const timer = setTimeout(() => {
        finish(false);
      }, COMPOSER_QUEUE_TIMEOUT_MS);
      composerQueueWaiters.add(onChange);
      shutdownController.signal.addEventListener('abort', onChange);
    });
    if (changed) await pause(TURN_START_REPORT_MS);
    return changed;
  }

  function pause(ms: number): Promise<void> {
    return delay(ms, undefined, { signal: shutdownController.signal }).catch(() => undefined);
  }

  async function drainSessionQueue(appSessionId: string): Promise<void> {
    try {
      while (!isClosed() && ledger.listQueuedSessions().includes(appSessionId)) {
        try {
          await options.backend.waitForIdle?.(appSessionId, shutdownController.signal);
        } catch {
          await pause(1000);
          continue;
        }
        if (await composerSentFirst(appSessionId)) continue;
        if (isClosed()) return;
        const item = ledger.claimNextQueued(appSessionId);
        if (!item) return;
        if (stillAuthorized(item)) await dispatchMessage(item);
        else ledger.markFailed(item.clientMessageId, 'Remote access was revoked before sending.');
        notifyReceipt(item.clientMessageId);
      }
    } finally {
      // In the same step as the last empty check, so a new message starts the next run.
      sessionRunners.delete(appSessionId);
    }
  }

  async function dispatchMessage(item: LedgerMessageRecord): Promise<void> {
    const controller = new AbortController();
    dispatching.set(item.appSessionId, { item, controller });
    try {
      const payload = options.promptStorage ? options.promptStorage.open(item.text) : item.text;
      let text = payload;
      let fileBlock: { paths: string[]; after: number } | undefined;
      if (item.payloadKind === 'attachments-v1') {
        if (!options.promptStorage || !options.uploadsHost) throw new Error('Attachment delivery is unavailable.');
        const parsed: unknown = JSON.parse(payload);
        if (!parsed || typeof parsed !== 'object' || !('version' in parsed) || parsed.version !== 1 || !('text' in parsed) || typeof parsed.text !== 'string' || !('attachments' in parsed)) throw new Error('Stored attachment payload is invalid.');
        const paths = await options.uploadsHost.verifyQueuedAttachments(parsed.attachments);
        if (!stillAuthorized(item) || controller.signal.aborted || isClosed()) throw new Error('Remote access was revoked before sending.');
        const formatted = formatPromptWithAttachments(parsed.text, paths);
        text = formatted.text;
        fileBlock = formatted.fileBlock;
      }
      await options.backend.sendMessage(
        item.appSessionId,
        text,
        AbortSignal.any([controller.signal, shutdownController.signal]),
        ...(fileBlock ? [{ fileBlock }] : []),
      );
      if (!isClosed() && !controller.signal.aborted) ledger.markCompleted(item.clientMessageId);
    } catch (error) {
      if (isClosed() || controller.signal.aborted) return;
      if (error instanceof UnconfirmedMessageError) {
        ledger.markUnconfirmed(item.clientMessageId, error.message);
      } else {
        ledger.markFailed(item.clientMessageId, 'The message was rejected by the host.');
      }
    } finally {
      dispatching.delete(item.appSessionId);
    }
  }

  function startSessionQueueDrain(appSessionId: string): void {
    if (!ledgerRecovered || isClosed() || sessionRunners.has(appSessionId)) return;
    const loop = Promise.resolve()
      .then(() => drainSessionQueue(appSessionId))
      .catch((error: unknown) => {
        console.warn('Computer Remote could not process the message queue:', error);
      });
    sessionRunners.set(appSessionId, loop);
  }

  function recoverLedgerIfNeeded(): void {
    if (ledgerRecovered || isClosed()) return;
    ledger.recoverInterrupted();
    ledgerRecovered = true;
    for (const sessionId of ledger.listQueuedSessions()) startSessionQueueDrain(sessionId);
  }

  function handleBackendReset(newGeneration?: string): void {
    if (isClosed()) return;
    hostGeneration =
      newGeneration && newGeneration.trim() ? newGeneration.trim() : crypto.randomUUID();
    const affected = new Set<string>(replayBuffers.keys());
    for (const peer of peers.values()) {
      for (const sessionId of peer.subscriptions) affected.add(sessionId);
    }
    replayBuffers.clear();
    for (const appSessionId of affected) {
      const freshBuffer = bufferFor(appSessionId);
      for (const peer of peers.values()) {
        if (peer.subscriptions.has(appSessionId) && canAccessSession(peer, appSessionId)) {
          sendMessage(peer, {
            type: 'session.resync',
            appSessionId,
            generation: freshBuffer.generation,
            seq: freshBuffer.seq,
            reason: 'generation_changed',
          });
        }
      }
    }
    scheduleSessionsBroadcast();
    for (const sessionId of ledger.listQueuedSessions()) startSessionQueueDrain(sessionId);
  }

  async function handleSessionSubscribe(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'session.subscribe' }>,
  ): Promise<void> {
    const { requestId, appSessionId, afterSeq, generation } = command;
    const controller = new AbortController();
    peer.inFlightReads.set(requestId, { appSessionId, controller });
    try {
      if (!(await verifySessionAuthorized(peer, requestId, appSessionId, controller.signal))) {
        return;
      }
      if (controller.signal.aborted || !canAccessSession(peer, appSessionId)) {
        if (!peer.dismissed) {
          sendRequestError(
            peer,
            requestId,
            state.enabled ? 'session_not_shared' : 'remote_disabled',
            'Remote access to this session was revoked.',
          );
        }
        return;
      }
      const buffer = bufferFor(appSessionId);
      let replayed: ComputerSessionEvent[] = [];
      let needsSnapshot: boolean | undefined;
      let gapReason: ComputerReplayGapReason | undefined;

      if (afterSeq !== undefined) {
        if (generation !== undefined && generation !== buffer.generation) {
          needsSnapshot = true;
          gapReason = 'generation_changed';
        } else if (afterSeq > buffer.seq) {
          needsSnapshot = true;
          gapReason = 'seq_out_of_range';
        } else if (afterSeq === buffer.seq) {
          needsSnapshot = false;
        } else {
          const oldestEvent = buffer.events.at(0);
          if (!oldestEvent || oldestEvent.seq > afterSeq + 1) {
            needsSnapshot = true;
            gapReason = 'buffer_overflow';
          } else {
            replayed = buffer.events.filter((entry) => entry.seq > afterSeq);
            needsSnapshot = false;
          }
        }
      }

      const pendingApprovals = approvalHost.pendingOrdinaryApprovals(appSessionId);
      const pendingQuestions = approvalHost.pendingOrdinaryQuestions(appSessionId);
      peer.subscriptions.add(appSessionId);
      sendMessage(peer, {
        type: 'session.subscribed',
        requestId,
        appSessionId,
        generation: buffer.generation,
        seq: buffer.seq,
        replayed,
        ...(needsSnapshot !== undefined ? { needsSnapshot } : {}),
        ...(gapReason !== undefined ? { gapReason } : {}),
        ...(isAwaitingHostApproval(appSessionId) ? { awaitingHostApproval: true } : {}),
        hostGeneration: approvalHost.hostGeneration,
        ...(pendingApprovals.length > 0 ? { pendingApprovals } : {}),
        ...(pendingQuestions.length > 0 ? { pendingQuestions } : {}),
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        requestId,
        controller.signal.aborted ? 'session_not_shared' : 'failed',
        error instanceof Error ? error.message : 'Could not subscribe to session.',
      );
    } finally {
      peer.inFlightReads.delete(requestId);
    }
  }

  function errorCodeFrom(
    error: unknown,
    fallback: ComputerRemoteErrorCode = 'failed',
  ): ComputerRemoteErrorCode {
    if (error && typeof error === 'object' && 'code' in error) {
      const code = (error as { code?: unknown }).code;
      if (
        code === 'unauthorized' ||
        code === 'session_not_shared' ||
        code === 'session_not_found' ||
        code === 'remote_disabled' ||
        code === 'invalid_request' ||
        code === 'failed' ||
        isComputerA4ErrorCode(code)
      ) {
        return code;
      }
    }
    return fallback;
  }

  function peerDeviceName(peer: LivePeer): string {
    return state.devices.find((device) => device.id === peer.deviceId)?.name ?? 'Paired computer';
  }

  async function handleSessionSend(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'session.send' }>,
  ): Promise<void> {
    const { requestId, appSessionId, text, attachmentIds } = command;
    const controller = new AbortController();
    peer.inFlightReads.set(requestId, { appSessionId, controller });
    try {
      const registered = await admitInOrder(appSessionId, async () => {
        if (!(await verifySessionAuthorized(peer, requestId, appSessionId, controller.signal))) {
          return;
        }
        if (controller.signal.aborted || !canAccessSession(peer, appSessionId) || !peer.deviceId) {
          if (!peer.dismissed) {
            sendRequestError(peer, requestId, 'session_not_shared', 'Remote access was revoked.');
          }
          return;
        }
        const actualHash = sha256Hex(encodeComputerMessageContent(text, attachmentIds));
        if (!command.contentHash || !command.clientMessageId) {
          sendRequestError(
            peer,
            requestId,
            'invalid_request',
            'Update DROIDEX on both computers before sending.',
          );
          return;
        }
        if (!timingSafeHexEqual(command.contentHash, actualHash)) {
          sendRequestError(
            peer,
            requestId,
            'invalid_request',
            'Message content hash does not match text.',
          );
          return;
        }
        const payloadKind = attachmentIds?.length ? 'attachments-v1' : 'text';
        const prior = ledger.queryStatus(appSessionId, command.clientMessageId, actualHash, peer.deviceId);
        let payload = '';
        if (prior.status === 'unknown') {
          if (payloadKind === 'attachments-v1') {
            if (!options.uploadsHost || !options.promptStorage || !attachmentIds) throw new Error('Attachment delivery is unavailable.');
            const resolved = await options.uploadsHost.resolveForSend(peer.deviceId, appSessionId, attachmentIds);
            if (controller.signal.aborted || !canAccessSession(peer, appSessionId)) throw new Error('Remote access was revoked.');
            payload = JSON.stringify({ version: 1, text, attachments: resolved.map(({ hostPath, sha256, sizeBytes }) => ({ hostPath, sha256, sizeBytes })) });
          } else payload = text;
          payload = options.promptStorage ? options.promptStorage.seal(payload) : payload;
        }
        return ledger.registerAndEnqueue({
          appSessionId,
          clientMessageId: command.clientMessageId,
          contentHash: actualHash,
          text: payload,
          payloadKind,
          origin: 'remote',
          deviceId: peer.deviceId,
        });
      });
      if (!registered) return;
      if (registered.outcome === 'conflict') {
        sendRequestError(
          peer,
          requestId,
          'message_id_conflict',
          'Message ID was already registered with different content.',
        );
        return;
      }
      const alreadyDraining = sessionRunners.has(appSessionId);
      startSessionQueueDrain(appSessionId);
      if (!alreadyDraining) {
        await waitForReceipt(registered.record, controller.signal, MESSAGE_RECEIPT_TIMEOUT_MS);
      }
      if (controller.signal.aborted || !canAccessSession(peer, appSessionId)) {
        if (!peer.dismissed) {
          sendRequestError(peer, requestId, 'session_not_shared', 'Remote access was revoked.');
        }
        return;
      }
      const { clientMessageId, queueSeq, contentHash } = registered.record;
      const latest = ledger.queryStatus(appSessionId, clientMessageId, contentHash, peer.deviceId);
      if (latest.status === 'failed') {
        sendRequestError(
          peer,
          requestId,
          'failed',
          latest.error ?? 'The message was rejected by the host.',
        );
        return;
      }
      sendMessage(peer, {
        type: 'session.send.result',
        requestId,
        appSessionId,
        ok: true,
        clientMessageId,
        status: latest.status,
        queueSeq,
        ...(registered.outcome === 'duplicate' ? { duplicate: true } : {}),
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        requestId,
        controller.signal.aborted ? 'session_not_shared' : errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not send message.',
      );
    } finally {
      peer.inFlightReads.delete(requestId);
    }
  }

  async function handleSessionMessageStatus(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'session.messageStatus' }>,
  ): Promise<void> {
    const { requestId, appSessionId, clientMessageId, contentHash } = command;
    const controller = new AbortController();
    peer.inFlightReads.set(requestId, { appSessionId, controller });
    try {
      if (!(await verifySessionAuthorized(peer, requestId, appSessionId, controller.signal))) {
        return;
      }
      if (controller.signal.aborted || !canAccessSession(peer, appSessionId)) {
        if (!peer.dismissed) {
          sendRequestError(
            peer,
            requestId,
            state.enabled ? 'session_not_shared' : 'remote_disabled',
            'Remote access to this session was revoked.',
          );
        }
        return;
      }
      const result = ledger.queryStatus(appSessionId, clientMessageId, contentHash, peer.deviceId);
      sendMessage(peer, {
        type: 'session.messageStatus.result',
        requestId,
        appSessionId,
        clientMessageId,
        status: result.status,
        ...(result.queueSeq !== undefined ? { queueSeq: result.queueSeq } : {}),
        ...(result.contentHash !== undefined ? { contentHash: result.contentHash } : {}),
        ...(result.conflict !== undefined ? { conflict: result.conflict } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        requestId,
        controller.signal.aborted ? 'session_not_shared' : 'failed',
        error instanceof Error ? error.message : 'Could not check message status.',
      );
    } finally {
      peer.inFlightReads.delete(requestId);
    }
  }

  async function handleProjectsList(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'projects.list' }>,
  ): Promise<void> {
    if (!projectsHost) {
      sendRequestError(
        peer,
        command.requestId,
        'failed',
        'Project browsing is not configured on this host.',
      );
      return;
    }
    try {
      const result = await projectsHost.listProjects(command.rootPath);
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'projects.list.result',
        requestId: command.requestId,
        authorizedDirs: result.authorizedDirs,
        projects: result.projects,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not list projects.',
      );
    }
  }

  async function handleProjectBranches(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'project.branches' }>,
  ): Promise<void> {
    if (!projectsHost) {
      sendRequestError(
        peer,
        command.requestId,
        'failed',
        'Project browsing is not configured on this host.',
      );
      return;
    }
    try {
      const result = await projectsHost.getProjectBranches(command.projectPath);
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'project.branches.result',
        requestId: command.requestId,
        ...result,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not inspect branches.',
      );
    }
  }

  async function handleProjectBranchCheckout(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'project.branch.checkout' }>,
  ): Promise<void> {
    if (!projectsHost) {
      sendRequestError(
        peer,
        command.requestId,
        'failed',
        'Project browsing is not configured on this host.',
      );
      return;
    }
    try {
      const result = await projectsHost.checkoutBranch(command);
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'project.branch.checkout.result',
        requestId: command.requestId,
        ...result,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not switch branch.',
      );
    }
  }

  async function handleProjectWorktreeCreate(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'project.worktree.create' }>,
  ): Promise<void> {
    if (!projectsHost || !peer.deviceId) {
      sendRequestError(
        peer,
        command.requestId,
        'failed',
        'Project browsing is not configured on this host.',
      );
      return;
    }
    try {
      const result = await projectsHost.createWorktree(peer.deviceId, command);
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'project.worktree.create.result',
        requestId: command.requestId,
        ...result,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not create worktree.',
      );
    }
  }

  async function handleSessionCreate(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'session.create' }>,
  ): Promise<void> {
    if (!projectsHost || !peer.deviceId) {
      sendRequestError(
        peer,
        command.requestId,
        'failed',
        'Remote session creation is not configured on this host.',
      );
      return;
    }
    const controller = new AbortController();
    peer.inFlightReads.set(command.requestId, { appSessionId: null, controller });
    try {
      const result = await projectsHost.createSessionIdempotent(
        peer.deviceId,
        command,
        controller.signal,
      );
      if (result.session.cwd) {
        sessionCwds.set(result.session.appSessionId, result.session.cwd);
      }
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'session.create.result',
        requestId: command.requestId,
        clientRequestId: command.clientRequestId,
        session: result.session,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not create session.',
      );
    } finally {
      peer.inFlightReads.delete(command.requestId);
    }
  }

  async function handleAttachmentUpload(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'attachment.upload' }>,
  ): Promise<void> {
    if (!options.uploadsHost || !peer.deviceId) {
      sendRequestError(
        peer,
        command.requestId,
        'upload_rejected',
        'Attachment uploads are not configured on this host.',
      );
      return;
    }
    const controller = new AbortController();
    peer.inFlightReads.set(command.requestId, {
      appSessionId: command.appSessionId ?? null,
      controller,
    });
    try {
      if (
        command.appSessionId !== undefined &&
        !(await verifySessionAuthorized(
          peer,
          command.requestId,
          command.appSessionId,
          controller.signal,
        ))
      ) {
        return;
      }
      const attachment = await options.uploadsHost.upload(peer.deviceId, command);
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'attachment.upload.result',
        requestId: command.requestId,
        attachment,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error, 'upload_rejected'),
        error instanceof Error ? error.message : 'Attachment upload was rejected.',
      );
    } finally {
      peer.inFlightReads.delete(command.requestId);
    }
  }

  async function handleApprovalRespond(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'approval.respond' }>,
  ): Promise<void> {
    const controller = new AbortController();
    peer.inFlightReads.set(command.requestId, { appSessionId: command.appSessionId, controller });
    try {
      if (
        !(await verifySessionAuthorized(
          peer,
          command.requestId,
          command.appSessionId,
          controller.signal,
        ))
      ) {
        return;
      }
      const result = await approvalHost.respondApprovalRemote(
        { deviceId: peer.deviceId ?? 'remote', deviceName: peerDeviceName(peer), connectionId: peer.id },
        command,
        controller.signal,
      );
      if (controller.signal.aborted || !canAccessSession(peer, command.appSessionId)) return;
      sendMessage(peer, {
        type: 'approval.respond.result',
        requestId: command.requestId,
        ...result,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not respond to approval.',
      );
    } finally {
      peer.inFlightReads.delete(command.requestId);
    }
  }

  async function handleQuestionRespond(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'question.respond' }>,
  ): Promise<void> {
    const controller = new AbortController();
    peer.inFlightReads.set(command.requestId, { appSessionId: command.appSessionId, controller });
    try {
      if (
        !(await verifySessionAuthorized(
          peer,
          command.requestId,
          command.appSessionId,
          controller.signal,
        ))
      ) {
        return;
      }
      const result = await approvalHost.respondQuestionRemote(
        { deviceId: peer.deviceId ?? 'remote', deviceName: peerDeviceName(peer), connectionId: peer.id },
        command,
        controller.signal,
      );
      if (controller.signal.aborted || !canAccessSession(peer, command.appSessionId)) return;
      sendMessage(peer, {
        type: 'question.respond.result',
        requestId: command.requestId,
        ...result,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not answer question.',
      );
    } finally {
      peer.inFlightReads.delete(command.requestId);
    }
  }

  async function handleSessionStop(
    peer: LivePeer,
    command: Extract<ComputerClientMessage, { type: 'session.stop' }>,
  ): Promise<void> {
    const controller = new AbortController();
    peer.inFlightReads.set(command.requestId, { appSessionId: command.appSessionId, controller });
    try {
      if (
        !(await verifySessionAuthorized(
          peer,
          command.requestId,
          command.appSessionId,
          controller.signal,
        ))
      ) {
        return;
      }
      if (!options.backend.stopSession) {
        sendRequestError(
          peer,
          command.requestId,
          'failed',
          'Host backend does not support stopping runs.',
        );
        return;
      }
      await options.backend.stopSession(command.appSessionId, controller.signal);
      if (!isPeerAuthorized(peer)) return;
      sendMessage(peer, {
        type: 'session.stop.result',
        requestId: command.requestId,
        appSessionId: command.appSessionId,
        ok: true,
      });
    } catch (error) {
      if (peer.dismissed) return;
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error),
        error instanceof Error ? error.message : 'Could not stop running session.',
      );
    } finally {
      peer.inFlightReads.delete(command.requestId);
    }
  }

  function handleForbiddenRemoteAction(
    peer: LivePeer,
    command: Extract<
      ComputerClientMessage,
      {
        type:
          | 'authorized_dirs.add'
          | 'authorized_dirs.remove'
          | 'session.escalate_permissions'
          | 'secret.respond'
          | 'auth.sign_in';
      }
    >,
  ): void {
    try {
      approvalHost.rejectForbiddenRemoteAction(command.type);
    } catch (error) {
      sendRequestError(
        peer,
        command.requestId,
        errorCodeFrom(error, 'host_only_action'),
        error instanceof Error ? error.message : 'Action is only allowed locally on the host.',
      );
    }
  }

  function emitProjectedSessionEvent(
    appSessionId: string,
    forwarded: unknown,
    notifySessions = false,
  ): void {
    if (!state.enabled || !options.policy.isSessionShared(appSessionId)) return;
    const buffer = bufferFor(appSessionId);
    const seq = ++buffer.seq;
    const entry: ComputerSessionEvent = {
      seq,
      generation: buffer.generation,
      event: forwarded,
    };
    buffer.events.push(entry);
    if (buffer.events.length > MAX_SESSION_REPLAY_EVENTS) {
      buffer.events.splice(0, buffer.events.length - MAX_SESSION_REPLAY_EVENTS);
    }
    for (const peer of peers.values()) {
      if (peer.subscriptions.has(appSessionId) && canAccessSession(peer, appSessionId)) {
        sendMessage(peer, {
          type: 'session.event',
          appSessionId,
          seq,
          generation: buffer.generation,
          event: forwarded,
        });
      }
    }
    if (notifySessions) {
      scheduleSessionsBroadcast();
    }
  }

  function publishSessionEvent(appSessionId: string, event: unknown): void {
    if (!state.enabled || !options.policy.isSessionShared(appSessionId)) return;
    const projected = sanitizeRemoteEvent(appSessionId, event);
    if (projected.events.length === 0) {
      if (projected.notifySessions) scheduleSessionsBroadcast();
      return;
    }
    for (let i = 0; i < projected.events.length; i++) {
      emitProjectedSessionEvent(
        appSessionId,
        projected.events[i],
        projected.notifySessions === true && i === projected.events.length - 1,
      );
    }
  }

  const unsubscribeBackendEvents = options.backend.subscribeEvents?.((appSessionId, event) => {
    publishSessionEvent(appSessionId, event);
  });
  const unsubscribeBackendReset = options.backend.subscribeBackendReset?.((newGeneration) => {
    handleBackendReset(newGeneration);
  });

  function revokeSessionImmediately(appSessionId: string): void {
    revokeQueuedRemote({ appSessionId });
    // Clear and rotate replay generation so stale cursors cannot pull old data.
    replayBuffers.delete(appSessionId);
    approvalHost.clearSession(appSessionId, 'replaced');
    options.uploadsHost?.revokeSession(appSessionId);
    for (const peer of peers.values()) {
      peer.subscriptions.delete(appSessionId);
      abortReads(peer, appSessionId);
      // Notify every authorized peer (not just active subscribers) so the
      // unshared session disappears immediately from Mac Workspaces as well.
      if (isPeerAuthorized(peer)) {
        sendMessage(peer, {
          type: 'session.revoked',
          appSessionId,
          reason: 'session_unshared',
        });
      }
    }
  }

  async function startListener(): Promise<void> {
    if (httpServer || closed) return;
    await ensureIdentity();
    const host = validateLoopbackListenHost(state.listenHost);
    const preferredPort = state.listenPort ?? 0;

    const createAndListen = (port: number) =>
      new Promise<{ server: http.Server; wsServer: WebSocketServer; actualPort: number }>(
        (resolve, reject) => {
          const server = http.createServer((_req, res) => {
            res.writeHead(404).end('not found');
          });
          const wsServer = new WebSocketServer({
            noServer: true,
            maxPayload: MAX_CLIENT_PACKET_CHARS,
          });
          server.on('upgrade', (req, socket, head) => {
            // Reject Tailscale Funnel (public internet) traffic at the host boundary.
            if (req.headers['tailscale-funnel-request'] !== undefined) {
              socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
              socket.destroy();
              return;
            }
            const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (parsedUrl.pathname !== COMPUTER_REMOTE_PATH) {
              socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
              socket.destroy();
              return;
            }
            wsServer.handleUpgrade(req, socket, head, (ws) => {
              void handleSocket(ws);
            });
          });
          server.once('error', (error) => {
            wsServer.close();
            reject(error);
          });
          server.listen(port, host, () => {
            const addr = server.address();
            if (!addr || typeof addr === 'string') {
              server.close();
              wsServer.close();
              reject(new Error('Computer Remote listener did not bind a TCP port.'));
              return;
            }
            resolve({ server, wsServer, actualPort: addr.port });
          });
        },
      );

    try {
      const bound = await createAndListen(preferredPort);
      httpServer = bound.server;
      wss = bound.wsServer;
      boundPort = bound.actualPort;
      if (state.listenPort !== bound.actualPort) {
        state.listenPort = bound.actualPort;
        await persist();
      }
      status = 'listening';
      portInUse = false;
      errorMessage = undefined;
    } catch (error) {
      status = 'error';
      portInUse =
        preferredPort !== 0 &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EADDRINUSE';
      errorMessage = portInUse
        ? `Port ${String(preferredPort)} is in use. Free the port and try again.`
        : error instanceof Error
          ? error.message
          : 'Could not start loopback listener.';
      emitChanged();
      throw new Error(errorMessage);
    }
  }

  async function stopListener(notifyDisabled = false): Promise<void> {
    if (sessionsBroadcastTimer !== null) {
      clearTimeout(sessionsBroadcastTimer);
      sessionsBroadcastTimer = null;
    }
    terminalHost.onRemoteDisabled();
    previewHost.onRemoteDisabled();
    const activePeers = [...peers.values()];
    pending.clear();
    replayBuffers.clear();
    approvalHost.clearAll();
    if (notifyDisabled) {
      const authorizedActive = activePeers.filter((peer) => peer.authorized && !peer.dismissed);
      for (const peer of activePeers) {
        if (!authorizedActive.includes(peer)) dropPeer(peer);
      }
      if (authorizedActive.length > 0) {
        await Promise.allSettled(
          authorizedActive.map((peer) => {
            peer.revoked = true;
            return dismissPeer(peer, {
              type: 'auth.revoked',
              message: 'Computer Remote was turned off on the host computer.',
            });
          }),
        );
      }
    } else {
      for (const peer of activePeers) {
        peer.authorized = false;
        peer.revoked = true;
        abortReads(peer);
        peer.subscriptions.clear();
      }
      for (const peer of activePeers) {
        dropPeer(peer);
      }
    }
    const currentWss = wss;
    const currentServer = httpServer;
    wss = null;
    httpServer = null;
    boundPort = null;
    status = 'off';
    portInUse = false;
    errorMessage = undefined;
    if (currentWss) {
      await new Promise<void>((resolve) => {
        currentWss.close(() => {
          resolve();
        });
      });
    }
    if (currentServer) {
      await new Promise<void>((resolve) => {
        currentServer.close(() => {
          resolve();
        });
      });
    }
  }

  const sweep = setInterval(() => {
    const now = clock();
    let dirty = false;
    for (const [id, item] of pending) {
      if (item.expiresAt <= now) {
        pending.delete(id);
        dropPeer(item.peer);
        dirty = true;
      }
    }
    for (const peer of [...peers.values()]) {
      if (!peer.authorized && !isPendingPeer(peer) && peer.deadline <= now) {
        dropPeer(peer);
        dirty = true;
      }
    }
    if (dirty) emitChanged();
  }, 10_000);
  sweep.unref();

  return {
    async listLocalDecisionWorkspaces() {
      if (!projectsHost) throw new Error('Project browsing is unavailable.');
      return (await projectsHost.listProjects()).projects;
    },
    async inspectLocalDecisionWorkspace(workspace: string) {
      if (!projectsHost) throw new Error('Project browsing is unavailable.');
      return projectsHost.getProjectBranches(workspace);
    },
    getDeviceConnectionId(deviceId: string): string | undefined {
      const connectionId = latestDeviceConnections.get(deviceId);
      const peer = connectionId ? peers.get(connectionId) : undefined;
      return peer && isPeerAuthorized(peer) ? peer.id : undefined;
    },
    snapshot,
    getHostGeneration: (): string => approvalHost.hostGeneration,
    resolveApprovalLocal(params: {
      appSessionId: string;
      interactionRequestId: string;
      decision: string;
      actorName?: string;
    }): Promise<RemoteInteractionRespondResult> {
      return approvalHost.respondApprovalLocal(params);
    },
    resolveQuestionLocal(params: {
      appSessionId: string;
      interactionRequestId: string;
      cancelled: boolean;
      answers: RemoteQuestionAnswer[];
      actorName?: string;
    }): Promise<RemoteInteractionRespondResult> {
      return approvalHost.respondQuestionLocal(params);
    },
    markInteractionReplaced(appSessionId: string, requestId: string): void {
      approvalHost.markInteractionReplaced(appSessionId, requestId);
    },
    getListenUrl: (): string | null =>
      boundPort !== null ? loopbackUrl(state.listenHost, boundPort) : null,
    publishSessionEvent,
    revokeSessionImmediately,
    notifySessionsChanged(): void {
      scheduleSessionsBroadcast();
    },
    getRemoteTerminalState: (): ComputerRemoteTerminalState => terminalHost.snapshot(),
    setRemoteTerminalEnabled: (input: unknown): Promise<ComputerRemoteTerminalState> =>
      mutate(() => terminalHost.setEnabled(input)),
    listPreviewPorts: (): ComputerRemotePreviewPortEntry[] => previewHost.listPorts(),
    registerPreviewPort: (input: {
      port: unknown;
      targetHost?: unknown;
      label?: unknown;
    }): ComputerRemotePreviewPortEntry[] => previewHost.registerPort(input),
    unregisterPreviewPort: (port: number): ComputerRemotePreviewPortEntry[] =>
      previewHost.unregisterPort(port),
    /**
     * Sends what the user typed on this computer. While a paired computer's
     * message waits for the same chat, it takes its place behind that one and
     * settles once sent. Otherwise nothing is queued and the chat's own send applies.
     */
    async sendHostMessage(
      appSessionId: string,
      text: string,
    ): Promise<{ status: 'direct' | 'completed' | 'failed' | 'unconfirmed' }> {
      const record = await admitInOrder(appSessionId, () => {
        if (isClosed() || !ledger.listQueuedSessions().includes(appSessionId)) {
          return Promise.resolve(undefined);
        }
        return Promise.resolve(
          ledger.registerAndEnqueue({
            appSessionId,
            clientMessageId: crypto.randomUUID(),
            contentHash: sha256Hex(text),
            text: options.promptStorage ? options.promptStorage.seal(text) : text,
            origin: 'host',
          }).record,
        );
      });
      if (!record) return { status: 'direct' };
      startSessionQueueDrain(appSessionId);
      await waitForReceipt(record, shutdownController.signal);
      if (isClosed()) return { status: 'unconfirmed' };
      const { status } = ledger.queryStatus(appSessionId, record.clientMessageId);
      return { status: status === 'completed' || status === 'failed' ? status : 'unconfirmed' };
    },

    /** The chats whose composer here has queued prompts; repeated as each one is sent. */
    setComposerQueues(appSessionIds: readonly string[]): void {
      composerQueues = new Set(appSessionIds);
      for (const notify of [...composerQueueWaiters]) notify();
    },

    async resume(): Promise<ComputerHostSnapshot> {
      return mutate(async () => {
        if (state.enabled !== options.policy.isMasterEnabled()) {
          await options.policy.setMasterEnabled(state.enabled);
        }
        recoverLedgerIfNeeded();
        if (state.enabled) {
          await startListener();
        }
        emitChanged();
        return snapshot();
      });
    },

    async setEnabled(
      enabled: boolean,
      config?: {
        endpointUrl?: string;
        listenHost?: LoopbackListenHost;
        listenPort?: number | null;
      },
    ): Promise<ComputerHostSnapshot> {
      return mutate(async () => {
        if (config?.listenHost !== undefined) {
          state.listenHost = validateLoopbackListenHost(config.listenHost);
        }
        if (config?.listenPort !== undefined) {
          if (
            config.listenPort !== null &&
            (!Number.isSafeInteger(config.listenPort) ||
              config.listenPort < 1 ||
              config.listenPort > 65535)
          ) {
            throw new Error('Listen port must be between 1 and 65535.');
          }
          state.listenPort = config.listenPort;
        }
        if (config?.endpointUrl !== undefined) {
          const trimmed = config.endpointUrl.trim();
          state.endpointUrl = trimmed ? validateComputerRemoteEndpoint(trimmed) : '';
        }

        state.enabled = enabled;
        if (!enabled) {
          revokeQueuedRemote();
          await options.revokeAllRemoteDecisions?.();
        }
        await options.policy.setMasterEnabled(enabled);

        if (enabled) {
          await ensureIdentity();
          recoverLedgerIfNeeded();
          await startListener();
        } else {
          await stopListener(true);
        }
        await persist();
        emitChanged();
        return snapshot();
      });
    },

    async configure(patch: {
      endpointUrl?: string;
      hostName?: string;
    }): Promise<ComputerHostSnapshot> {
      return mutate(async () => {
        if (patch.endpointUrl !== undefined) {
          const trimmed = patch.endpointUrl.trim();
          state.endpointUrl = trimmed ? validateComputerRemoteEndpoint(trimmed) : '';
        }
        if (patch.hostName !== undefined) {
          const trimmed = patch.hostName.trim();
          if (trimmed.length > 80) throw new Error('Host name must be 80 characters or fewer.');
          state.hostName = trimmed || defaultHostName();
        }
        await persist();
        emitChanged();
        return snapshot();
      });
    },

    async createInvite(input?: {
      endpointUrl?: string;
      resolveEndpoint?: (listener: {
        listenHost: LoopbackListenHost;
        listenPort: number;
      }) => Promise<string>;
    }): Promise<{ invite: string; view: ComputerRemoteInviteView; state: ComputerHostSnapshot }> {
      return mutate(async () => {
        if (!state.enabled) {
          throw new Error('Turn on Computer Remote before creating an invite.');
        }
        if (!httpServer || boundPort === null) {
          await startListener();
        }
        if (boundPort === null) {
          throw new Error('Computer Remote listener is not ready.');
        }
        await ensureIdentity();

        const requestedEndpoint = input?.resolveEndpoint
          ? await input.resolveEndpoint({ listenHost: state.listenHost, listenPort: boundPort })
          : input?.endpointUrl?.trim();
        const rawEndpoint =
          (requestedEndpoint && requestedEndpoint.length > 0 ? requestedEndpoint : undefined) ??
          state.endpointUrl.trim();
        const endpoint = rawEndpoint
          ? validateComputerRemoteEndpoint(rawEndpoint)
          : loopbackUrl(state.listenHost, boundPort);
        if (input?.endpointUrl !== undefined) {
          state.endpointUrl = input.endpointUrl.trim() ? endpoint : '';
        }

        // Invalidate any previous unused invite.
        if (state.activeInvite && !state.activeInvite.consumed) {
          recordConsumedInvite(state.activeInvite.id);
        }

        const inviteId = encodeBase64(crypto.randomBytes(16));
        const token = encodeBase64(crypto.randomBytes(32));
        const expiresAt = clock() + COMPUTER_INVITE_TTL_MS;
        state.activeInvite = {
          id: inviteId,
          tokenHash: sha256Hex(token),
          endpoint,
          expiresAt,
          consumed: false,
        };
        await persist();
        const invite = encodeComputerInvite({
          v: 1,
          endpoint,
          hostPin,
          hostName: state.hostName || defaultHostName(),
          inviteId,
          token,
          expiresAt,
        });
        emitChanged();
        return {
          invite,
          view: { id: inviteId, endpoint, expiresAt },
          state: snapshot(),
        };
      });
    },

    async decidePairing(pendingId: string, approved: boolean): Promise<ComputerHostSnapshot> {
      return mutate(async () => {
        const item = pending.get(pendingId);
        if (!item) throw new Error('This pairing request is no longer waiting.');
        const expired = item.expiresAt <= clock() || item.peer.dismissed;
        pending.delete(pendingId);
        if (expired) {
          dropPeer(item.peer);
          emitChanged();
          throw new Error('This pairing request expired.');
        }
        if (!approved) {
          void dismissPeer(item.peer, {
            type: 'pair.denied',
            reason: 'The host computer declined the pairing request.',
          });
          emitChanged();
          return snapshot();
        }
        const others = state.devices.filter((device) => device.id !== item.deviceId);
        if (others.length >= MAX_PAIRED_DEVICES) {
          pending.set(pendingId, item);
          throw new Error('Revoke a paired device before pairing another.');
        }
        const now = clock();
        const record = {
          id: item.deviceId,
          name: item.deviceName,
          publicKey: item.publicKey,
          pairedAt: now,
          lastSeenAt: now,
        };
        state.devices = [...others, record];
        await persist();
        await authorizePeer(item.peer, record.id);
        emitChanged();
        return snapshot();
      });
    },

    async revokeDevice(deviceId: string): Promise<ComputerHostSnapshot> {
      return mutate(async () => {
        // Cut off in memory immediately before awaiting persistence.
        state.devices = state.devices.filter((device) => device.id !== deviceId);
        revokeQueuedRemote({ deviceId });
        await options.revokeRemoteDevice?.(deviceId);
        terminalHost.onDeviceRevoked(deviceId);
        previewHost.onDeviceRevoked(deviceId);
        options.uploadsHost?.revokeDevice(deviceId);
        for (const peer of [...peers.values()]) {
          if (peer.deviceId === deviceId) {
            peer.revoked = true;
            peer.authorized = false;
            abortReads(peer);
            peer.subscriptions.clear();
            void dismissPeer(peer, {
              type: 'auth.revoked',
              message: 'This device was revoked on the host computer.',
            });
          }
        }
        await persist();
        emitChanged();
        return snapshot();
      });
    },

    async notifyOffline(
      reason: ComputerHostOfflineReason,
      notifyOptions?: { disconnect?: boolean; message?: string },
    ): Promise<void> {
      const disconnect = notifyOptions?.disconnect !== false;
      const message: ComputerHostMessage = {
        type: 'host.offline',
        reason,
        at: clock(),
        ...(notifyOptions?.message ? { message: notifyOptions.message } : {}),
      };
      const authorizedPeers = [...peers.values()].filter((peer) => isPeerAuthorized(peer));
      if (authorizedPeers.length === 0) return;
      if (disconnect) {
        await Promise.all(authorizedPeers.map((peer) => dismissPeer(peer, message)));
        return;
      }
      for (const peer of authorizedPeers) {
        sendMessage(peer, message);
      }
      await Promise.all(
        authorizedPeers.map((peer) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          return Promise.race([
            peer.tunnel?.flush(),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, DISMISS_FLUSH_MS);
              timer.unref();
            }),
          ]).finally(() => {
            clearTimeout(timer);
          });
        }),
      );
    },

    async notifyOnline(): Promise<ComputerHostSnapshot> {
      return mutate(async () => {
        if (closed) return snapshot();
        if (state.enabled && (!httpServer || boundPort === null)) {
          await startListener();
        }
        const at = clock();
        for (const peer of peers.values()) {
          if (isPeerAuthorized(peer)) {
            sendMessage(peer, { type: 'host.online', at });
          }
        }
        emitChanged();
        return snapshot();
      });
    },

    async close(closeOptions?: { offlineReason?: ComputerHostOfflineReason }): Promise<void> {
      if (closed) return;
      if (closeOptions?.offlineReason) {
        await this.notifyOffline(closeOptions.offlineReason, { disconnect: true }).catch(
          () => undefined,
        );
      }
      closed = true;
      shutdownController.abort();
      clearInterval(sweep);
      unsubscribeBackendEvents?.();
      previewHost.close();
      await terminalHost.close();
      unsubscribeBackendReset?.();
      await stopListener();
      options.backend.close?.();
      if (sessionRunners.size > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.allSettled([...sessionRunners.values()]),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 500);
            timer.unref();
          }),
        ]);
        clearTimeout(timer);
      }
      ledger.close();
      if (!options.projectsHost) await projectsHost?.close();
      await writes;
    },
  };
}

/**
 * Connects Computer Remote Host to the local Windows sidecar bridge over its
 * authenticated loopback WebSocket. All authorization is enforced by
 * `createComputerRemoteHost` before any method on this backend is invoked.
 */
export function createSidecarSessionBackend(options: {
  bridgeInfo: () => Promise<{ port: number; token: string }>;
  resolveRemoteDecision?: (
    deviceId: string,
    connectionId: string,
    appSessionId: string,
    command: Record<string, unknown>,
  ) => Promise<'applied' | 'unavailable' | 'rejected'>;
}): ComputerSessionBackend {
  const knownSessions = new Map<string, SharedSessionSummary>();
  const pendingApprovalsBySession = new Map<string, Set<string>>();
  const eventListeners = new Set<(appSessionId: string, event: unknown) => void>();
  const createWaiters = new Map<
    string,
    {
      resolve: (summary: SharedSessionSummary) => void;
      reject: (error: Error) => void;
    }
>();
  const backendResetListeners = new Set<(generation: string) => void>();
  const listWaiters = new Map<
    string,
    { resolve: (sessions: SharedSessionSummary[]) => void; reject: (error: Error) => void }
  >();
  const historyWaiters = new Map<
    string,
    {
      resolve: (page: { transcripts: unknown[]; hasMore?: boolean; olderCursor?: string }) => void;
      reject: (error: Error) => void;
    }[]
  >();
  const sendWaiters = new Map<
    string,
    { appSessionId: string; resolve: () => void; reject: (error: Error) => void }
  >();
  const idleWaiters = new Map<
    string,
    Set<{ resolve: () => void; reject: (error: Error) => void }>
  >();

  let socket: WebSocket | null = null;
  let connecting: Promise<WebSocket> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let sidecarGeneration: string | null = null;
  let sidecarSeq = 0;
  let closed = false;

  function resolveIdleWaiters(appSessionId: string): void {
    const waiters = idleWaiters.get(appSessionId);
    if (!waiters) return;
    idleWaiters.delete(appSessionId);
    for (const waiter of waiters) waiter.resolve();
  }

  function emitApprovalState(appSessionId: string): void {
    const pendingCount = pendingApprovalsBySession.get(appSessionId)?.size ?? 0;
    const summary = knownSessions.get(appSessionId);
    if (summary) {
      if (pendingCount > 0) summary.awaitingHostApproval = true;
      else delete summary.awaitingHostApproval;
    }
    for (const listener of eventListeners) {
      listener(appSessionId, { type: 'host.approval', pendingCount });
    }
  }

  function addPendingApproval(appSessionId: string, requestId: string): void {
    let set = pendingApprovalsBySession.get(appSessionId);
    if (!set) {
      set = new Set<string>();
      pendingApprovalsBySession.set(appSessionId, set);
    }
    const before = set.size;
    set.add(requestId);
    if (set.size !== before) emitApprovalState(appSessionId);
  }

  function removePendingApproval(appSessionId: string, requestId: string): void {
    const set = pendingApprovalsBySession.get(appSessionId);
    if (!set?.delete(requestId)) return;
    if (set.size === 0) pendingApprovalsBySession.delete(appSessionId);
    emitApprovalState(appSessionId);
  }

  function toSharedSummary(raw: Record<string, unknown>): SharedSessionSummary | null {
    if (typeof raw.appSessionId !== 'string' || !raw.appSessionId) return null;
    if (raw.sessionPurpose === 'bot') return null;
    return {
      appSessionId: raw.appSessionId,
      title: typeof raw.title === 'string' ? raw.title : '',
      cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
      ...(raw.workspaceKind === 'folder' || raw.workspaceKind === 'none'
        ? { workspaceKind: raw.workspaceKind }
        : {}),
      provider: typeof raw.provider === 'string' ? raw.provider : 'droid',
      ...(typeof raw.modelId === 'string' && raw.modelId ? { modelId: raw.modelId } : {}),
      phase: typeof raw.phase === 'string' ? raw.phase : 'intake',
      ...(raw.streaming === true ? { streaming: true } : {}),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    };
  }

  function extractNestedSessionId(
    event: Record<string, unknown>,
    key: 'request' | 'run' | 'connection' | 'signIn' | 'question',
  ): string | null {
    const item = event[key];
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    return typeof record.appSessionId === 'string' && record.appSessionId
      ? record.appSessionId
      : null;
  }

  function extractNestedInteraction(
    event: Record<string, unknown>,
    key: 'request' | 'run' | 'connection' | 'signIn',
  ): { appSessionId: string; requestId: string } | null {
    const item = event[key];
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    if (typeof record.appSessionId !== 'string' || !record.appSessionId) return null;
    if (typeof record.requestId !== 'string' || !record.requestId) return null;
    return { appSessionId: record.appSessionId, requestId: record.requestId };
  }

  function handleServerEvent(event: Record<string, unknown>): void {
    const type = event.type;
    if (type === 'session.summaries' && Array.isArray(event.sessions)) {
      const summaries: SharedSessionSummary[] = [];
      for (const item of event.sessions) {
        if (item && typeof item === 'object') {
          const summary = toSharedSummary(item as Record<string, unknown>);
          if (summary) {
            knownSessions.set(summary.appSessionId, summary);
            summaries.push(summary);
          }
        }
      }
      if (typeof event.requestId === 'string') listWaiters.get(event.requestId)?.resolve(summaries);
      return;
    }
    if (type === 'session.created' || type === 'session.forked' || type === 'session.updated') {
      const session = event.session;
      if (session && typeof session === 'object') {
        const summary = toSharedSummary(session as Record<string, unknown>);
        if (summary) {
          knownSessions.set(summary.appSessionId, summary);
          if (!summary.streaming) resolveIdleWaiters(summary.appSessionId);
          if (type === 'session.created' && typeof event.clientRef === 'string') {
            const waiter = createWaiters.get(event.clientRef);
            if (waiter) {
              createWaiters.delete(event.clientRef);
              waiter.resolve(summary);
            }
          }
          for (const listener of eventListeners) {
            listener(summary.appSessionId, { type: 'session.updated', session: summary });
          }
        }
      }
      return;
    }
    if (
      type === 'approval.requested' ||
      type === 'secret.requested' ||
      type === 'secret.run_requested' ||
      type === 'secret.connection_requested' ||
      type === 'secret.sign_in_requested' ||
      type === 'question.requested'
    ) {
      const key =
        type === 'secret.run_requested'
          ? 'run'
          : type === 'secret.connection_requested'
            ? 'connection'
            : type === 'secret.sign_in_requested'
              ? 'signIn'
              : type === 'question.requested'
                ? 'question'
                : 'request';
      const appSessionId = extractNestedSessionId(event, key);
      if (appSessionId) {
        for (const listener of eventListeners) listener(appSessionId, event);
      }
      return;
    }
    if (
      (type === 'interaction.cancelled' || type === 'question.answered') &&
      typeof event.appSessionId === 'string'
    ) {
      for (const listener of eventListeners) listener(event.appSessionId, event);
      return;
    }
    if (type === 'session.closed' && typeof event.appSessionId === 'string') {
      if (pendingApprovalsBySession.delete(event.appSessionId)) {
        emitApprovalState(event.appSessionId);
      }
      knownSessions.delete(event.appSessionId);
      const waiters = idleWaiters.get(event.appSessionId);
      idleWaiters.delete(event.appSessionId);
      for (const waiter of waiters ?? []) waiter.reject(new Error('Session closed.'));
      for (const listener of eventListeners) listener(event.appSessionId, event);
      return;
    }
    if (
      type === 'session.history' &&
      typeof event.appSessionId === 'string' &&
      !event.childSessionId
    ) {
      const waiters = historyWaiters.get(event.appSessionId);
      if (waiters && waiters.length > 0) {
        const next = waiters.shift();
        if (waiters.length === 0) historyWaiters.delete(event.appSessionId);
        const rawTranscripts: unknown[] = Array.isArray(event.transcripts)
          ? (event.transcripts as unknown[])
          : [];
        const transcripts: unknown[] = rawTranscripts.map((item: unknown): unknown => {
          if (!item || typeof item !== 'object') return item;
          const copy = { ...(item as Record<string, unknown>) };
          delete copy.raw;
          return copy;
        });
        next?.resolve({
          transcripts,
          ...(typeof event.hasMore === 'boolean' ? { hasMore: event.hasMore } : {}),
          ...(typeof event.olderCursor === 'string' ? { olderCursor: event.olderCursor } : {}),
        });
      }
      return;
    }
    if (
      type === 'session.history.error' &&
      typeof event.appSessionId === 'string' &&
      !event.childSessionId
    ) {
      const waiters = historyWaiters.get(event.appSessionId);
      if (waiters && waiters.length > 0) {
        const next = waiters.shift();
        if (waiters.length === 0) historyWaiters.delete(event.appSessionId);
        next?.reject(
          new Error(
            typeof event.message === 'string' ? event.message : 'Failed to load session history.',
          ),
        );
      }
      return;
    }
    if (type === 'error' && typeof event.clientRef === 'string') {
      const waiter = createWaiters.get(event.clientRef);
      if (waiter) {
        createWaiters.delete(event.clientRef);
        waiter.reject(
          new Error(
            typeof event.message === 'string' ? event.message : 'Failed to create session.',
          ),
        );
      }
    }
    if (typeof event.requestId === 'string') {
      const waiter = sendWaiters.get(event.requestId);
      if (waiter && type === 'session.sendAccepted' && event.appSessionId === waiter.appSessionId) {
        waiter.resolve();
        return;
      }
      if (waiter && type === 'error') {
        waiter.reject(
          new Error(typeof event.message === 'string' ? event.message : 'Sidecar command failed.'),
        );
        return;
      }
    }

    if (
      type === 'event.appended' &&
      event.event &&
      typeof event.event === 'object' &&
      typeof (event.event as Record<string, unknown>).appSessionId === 'string'
    ) {
      const sessionId = (event.event as Record<string, unknown>).appSessionId as string;
      for (const listener of eventListeners) listener(sessionId, event);
    }
  }

  function handleWireMessage(raw: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText(raw));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const message = parsed as Record<string, unknown>;
    if (message.type === 'events.batch' && Array.isArray(message.events)) {
      if (typeof message.generation === 'string' && message.generation) {
        sidecarGeneration = message.generation;
      }
      if (typeof message.lastSeq === 'number' && Number.isSafeInteger(message.lastSeq)) {
        sidecarSeq = Math.max(sidecarSeq, message.lastSeq);
      }
      for (const item of message.events) {
        if (
          item &&
          typeof item === 'object' &&
          (item as Record<string, unknown>).event &&
          typeof (item as Record<string, unknown>).event === 'object'
        ) {
          handleServerEvent((item as Record<string, unknown>).event as Record<string, unknown>);
        }
      }
      return;
    }
    if (
      message.type === 'bridge.snapshot' &&
      message.snapshot &&
      typeof message.snapshot === 'object'
    ) {
      const nextGeneration =
        typeof message.generation === 'string' && message.generation ? message.generation : null;
      const generationChanged =
        nextGeneration !== null &&
        sidecarGeneration !== null &&
        sidecarGeneration !== nextGeneration;
      if (nextGeneration !== null) {
        sidecarGeneration = nextGeneration;
      }
      if (typeof message.lastSeq === 'number' && Number.isSafeInteger(message.lastSeq)) {
        sidecarSeq = message.lastSeq;
      }
      const snap = message.snapshot as Record<string, unknown>;
      const previousApprovalSessions = new Set(pendingApprovalsBySession.keys());
      pendingApprovalsBySession.clear();
      if (Array.isArray(snap.approvals)) {
        for (const item of snap.approvals) {
          if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>;
            if (typeof record.appSessionId === 'string' && typeof record.requestId === 'string') {
              let set = pendingApprovalsBySession.get(record.appSessionId);
              if (!set) {
                set = new Set<string>();
                pendingApprovalsBySession.set(record.appSessionId, set);
              }
              set.add(record.requestId);
            }
          }
        }
      }
      if (Array.isArray(snap.secrets)) {
        for (const item of snap.secrets) {
          if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>;
            const key =
              record.type === 'secret.run_requested'
                ? 'run'
                : record.type === 'secret.connection_requested'
                  ? 'connection'
                  : record.type === 'secret.sign_in_requested'
                    ? 'signIn'
                    : 'request';
            const extracted = extractNestedInteraction(record, key);
            if (extracted) {
              let set = pendingApprovalsBySession.get(extracted.appSessionId);
              if (!set) {
                set = new Set<string>();
                pendingApprovalsBySession.set(extracted.appSessionId, set);
              }
              set.add(extracted.requestId);
            }
          }
        }
      }

      if (Array.isArray(snap.sessions)) {
        for (const item of snap.sessions) {
          if (item && typeof item === 'object') {
            const summary = toSharedSummary(item as Record<string, unknown>);
            if (summary) knownSessions.set(summary.appSessionId, summary);
          }
        }
      }
      if (Array.isArray(snap.approvals)) {
        for (const item of snap.approvals) {
          if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>;
            if (typeof record.appSessionId === 'string') {
              for (const listener of eventListeners) {
                listener(record.appSessionId, { type: 'approval.requested', request: record });
              }
            }
          }
        }
      }
      if (Array.isArray(snap.questions)) {
        for (const item of snap.questions) {
          if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>;
            if (typeof record.appSessionId === 'string') {
              for (const listener of eventListeners) {
                listener(record.appSessionId, { type: 'question.requested', question: record });
              }
            }
          }
        }
      }
      if (Array.isArray(snap.secrets)) {
        for (const item of snap.secrets) {
          if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>;
            const key =
              record.type === 'secret.run_requested'
                ? 'run'
                : record.type === 'secret.connection_requested'
                  ? 'connection'
                  : record.type === 'secret.sign_in_requested'
                    ? 'signIn'
                    : 'request';
            const appSessionId = extractNestedSessionId(record, key);
            if (appSessionId) {
              for (const listener of eventListeners) listener(appSessionId, record);
            }
          }
        }
      }
      if (Array.isArray(snap.sessions)) {
        knownSessions.clear();
        for (const item of snap.sessions) {
          if (item && typeof item === 'object') {
            const summary = toSharedSummary(item as Record<string, unknown>);
            if (summary) knownSessions.set(summary.appSessionId, summary);
          }
        }
      }
      const affected = new Set([...previousApprovalSessions, ...pendingApprovalsBySession.keys()]);
      for (const appSessionId of affected) emitApprovalState(appSessionId);
      if (nextGeneration && (generationChanged || message.reason === 'replay_unavailable')) {
        for (const listener of backendResetListeners) listener(nextGeneration);
      }
      return;
    }
    handleServerEvent(message);
  }

  function failAllWaiters(reason: string): void {
    const error = new Error(reason);
    for (const waiter of listWaiters.values()) waiter.reject(error);
    listWaiters.clear();
    for (const waiter of createWaiters.values()) waiter.reject(error);
    createWaiters.clear();
    for (const waiters of historyWaiters.values()) {
      for (const waiter of waiters) waiter.reject(error);
    }
    historyWaiters.clear();
    for (const waiter of sendWaiters.values()) waiter.reject(new UnconfirmedMessageError(reason));
    sendWaiters.clear();
    for (const waiters of idleWaiters.values()) {
      for (const waiter of waiters) waiter.reject(error);
    }
    idleWaiters.clear();
  }

  function scheduleReconnect(): void {
    if (closed || reconnectTimer !== null) return;
    if (eventListeners.size === 0 && backendResetListeners.size === 0) return;
    const delayMs = Math.min(5_000, 250 * 2 ** reconnectAttempt);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed) return;
      void ensureSocket().catch(() => {
        scheduleReconnect();
      });
    }, delayMs);
    reconnectTimer.unref();
  }

  async function ensureSocket(): Promise<WebSocket> {
    if (closed) throw new Error('Sidecar backend closed.');
    if (socket && socket.readyState === WebSocket.OPEN) return socket;
    if (connecting) return connecting;
    connecting = (async () => {
      const info = await options.bridgeInfo();
      const url = new URL(`ws://127.0.0.1:${String(info.port)}`);
      if (info.token) url.searchParams.set('token', info.token);
      url.searchParams.set('bridgeProtocol', String(BRIDGE_PROTOCOL_VERSION));
      url.searchParams.set('resumeGeneration', sidecarGeneration ?? '__init__');
      url.searchParams.set('resumeSeq', String(sidecarSeq));
      const ws = new WebSocket(url, { handshakeTimeout: 8_000 });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => {
          resolve();
        });
        ws.once('error', (error) => {
          reject(error);
        });
      });
      socket = ws;
      reconnectAttempt = 0;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      ws.on('message', handleWireMessage);
      ws.on('close', () => {
        if (socket === ws) socket = null;
        failAllWaiters('Local sidecar bridge disconnected.');
        scheduleReconnect();
      });
      ws.on('error', () => {
        ws.terminate();
      });
      return ws;
    })().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new Error('Aborted'));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        reject(new Error('Aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  return {
    async listSessions(
      appSessionIds: string[],
      signal?: AbortSignal,
    ): Promise<SharedSessionSummary[]> {
      if (appSessionIds.length === 0) return [];
      const ws = await withAbort(ensureSocket(), signal);
      const requestId = crypto.randomUUID();
      const answer = new Promise<SharedSessionSummary[]>((resolve, reject) => {
        listWaiters.set(requestId, { resolve, reject });
      });
      const timer = setTimeout(() => {
        listWaiters.get(requestId)?.reject(new Error('Timed out listing sessions.'));
      }, 10_000);
      timer.unref();
      try {
        ws.send(JSON.stringify({ type: 'session.summaries', requestId, appSessionIds }));
        return await withAbort(answer, signal);
      } finally {
        clearTimeout(timer);
        listWaiters.delete(requestId);
      }
    },

    async hasKnownSession(appSessionId: string, signal?: AbortSignal): Promise<boolean> {
      if (knownSessions.has(appSessionId)) return true;
      return (await this.listSessions([appSessionId], signal)).length > 0;
    },

    async loadHistory(
      appSessionId: string,
      loadOptions: { cursor?: string; limit?: number; signal?: AbortSignal },
    ): Promise<{ transcripts: unknown[]; hasMore?: boolean; olderCursor?: string }> {
      const ws = await withAbort(ensureSocket(), loadOptions.signal);
      const pendingHistory = new Promise<{
        transcripts: unknown[];
        hasMore?: boolean;
        olderCursor?: string;
      }>((resolve, reject) => {
        const queue = historyWaiters.get(appSessionId) ?? [];
        const entry = {
          resolve: (page: { transcripts: unknown[]; hasMore?: boolean; olderCursor?: string }) => {
            clearTimeout(timer);
            resolve(page);
          },
          reject: (error: Error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        const timer = setTimeout(() => {
          const current = historyWaiters.get(appSessionId);
          if (current) {
            const idx = current.indexOf(entry);
            if (idx >= 0) current.splice(idx, 1);
            if (current.length === 0) historyWaiters.delete(appSessionId);
          }
          reject(new Error('Timed out loading session history.'));
        }, 15_000);
        timer.unref();
        queue.push(entry);
        historyWaiters.set(appSessionId, queue);
      });
      ws.send(
        JSON.stringify({
          type: 'session.loadHistory',
          appSessionId,
          ...(loadOptions.cursor !== undefined ? { cursor: loadOptions.cursor } : {}),
          ...(loadOptions.limit !== undefined ? { limit: loadOptions.limit } : {}),
        }),
      );
      return withAbort(pendingHistory, loadOptions.signal);
    },

    async waitForIdle(appSessionId: string, signal: AbortSignal): Promise<void> {
      await withAbort(ensureSocket(), signal);
      if (!knownSessions.get(appSessionId)?.streaming) return;
      const waiters = idleWaiters.get(appSessionId) ?? new Set();
      idleWaiters.set(appSessionId, waiters);
      let waiter: { resolve: () => void; reject: (error: Error) => void } | undefined;
      const idle = new Promise<void>((resolve, reject) => {
        waiter = { resolve, reject };
        waiters.add(waiter);
      });
      try {
        await withAbort(idle, signal);
      } finally {
        if (waiter) waiters.delete(waiter);
        if (waiters.size === 0 && idleWaiters.get(appSessionId) === waiters) {
          idleWaiters.delete(appSessionId);
        }
      }
    },

    async sendMessage(
      appSessionId: string,
      text: string,
      signal?: AbortSignal,
      sendOptions?: { fileBlock?: { paths: string[]; after: number } },
    ): Promise<void> {
      const ws = await withAbort(ensureSocket(), signal);
      signal?.throwIfAborted();
      if (socket !== ws || ws.readyState !== WebSocket.OPEN) {
        throw new UnconfirmedMessageError('Local sidecar bridge disconnected.');
      }
      const requestId = `remote-send-${crypto.randomUUID()}`;
      const acceptance = new Promise<void>((resolve, reject) => {
        sendWaiters.set(requestId, { appSessionId, resolve, reject });
      });
      const timer = setTimeout(() => {
        sendWaiters
          .get(requestId)
          ?.reject(new UnconfirmedMessageError('The host could not confirm reception.'));
      }, 60_000);
      timer.unref();
      try {
        ws.send(
          JSON.stringify({ type: 'session.send', appSessionId, text, requestId, announce: true, ...(sendOptions?.fileBlock ? { fileBlock: sendOptions.fileBlock } : {}) }),
        );
        await withAbort(acceptance, signal);
      } finally {
        clearTimeout(timer);
        sendWaiters.delete(requestId);
      }
    },

    async createSession(
      input: RemoteSessionCreateBackendInput,
      signal?: AbortSignal,
    ): Promise<SharedSessionSummary> {
      const ws = await withAbort(ensureSocket(), signal);
      const clientRef = `remote-create:${input.clientRequestId}`;
      const pendingCreate = new Promise<SharedSessionSummary>((resolve, reject) => {
        const timer = setTimeout(() => {
          createWaiters.delete(clientRef);
          reject(new Error('Timed out creating remote session.'));
        }, 20_000);
        timer.unref();
        createWaiters.set(clientRef, {
          resolve: (summary) => {
            clearTimeout(timer);
            resolve(summary);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
      });
      ws.send(
        JSON.stringify({
          type: 'session.create',
          clientRef,
          cwd: input.cwd,
          title: input.title,
          goal: input.goal,
          sessionPurpose: 'chat',
          interactionMode: input.interactionMode,
          autonomy: 'off',
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
          ...(input.fileBlock ? { fileBlock: input.fileBlock } : {}),
        }),
      );
      return withAbort(pendingCreate, signal);
    },

    async stopSession(appSessionId: string, signal?: AbortSignal): Promise<void> {
      const ws = await withAbort(ensureSocket(), signal);
      ws.send(JSON.stringify({ type: 'session.interrupt', appSessionId }));
    },

    async respondToApproval(
      appSessionId: string,
      requestId: string,
      outcome: string,
      signal?: AbortSignal,
      deviceId?: string,
      connectionId?: string,
    ): Promise<'applied' | 'unavailable' | 'rejected'> {
      if (!deviceId || !connectionId || !options.resolveRemoteDecision) throw new Error('Remote authority unavailable.');
      return withAbort(options.resolveRemoteDecision(deviceId, connectionId, appSessionId, { type: 'approval.respond', appSessionId, requestId, outcome }), signal);
    },

    async respondToQuestion(
      appSessionId: string,
      requestId: string,
      cancelled: boolean,
      answers: RemoteQuestionAnswer[],
      signal?: AbortSignal,
      deviceId?: string,
      connectionId?: string,
    ): Promise<'applied' | 'unavailable' | 'rejected'> {
      if (!deviceId || !connectionId || !options.resolveRemoteDecision) throw new Error('Remote authority unavailable.');
      return withAbort(options.resolveRemoteDecision(deviceId, connectionId, appSessionId, { type: 'question.respond', appSessionId, requestId, cancelled, answers }), signal);
    },

    async ensureConnected(): Promise<void> {
      await ensureSocket();
    },

    subscribeEvents(listener: (appSessionId: string, event: unknown) => void): () => void {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },

    subscribeBackendReset(listener: (generation: string) => void): () => void {
      backendResetListeners.add(listener);
      return () => {
        backendResetListeners.delete(listener);
      };
    },

    close(): void {
      closed = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      failAllWaiters('Sidecar backend closed.');
      socket?.terminate();
      socket = null;
    },
  };
}
