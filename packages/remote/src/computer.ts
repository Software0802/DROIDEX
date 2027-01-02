import { decodeBase64, encodeBase64, isRecord, publicKey } from './crypto';
import {
<<<<<<< ours
  isComputerTerminalPreviewErrorCode,
  parseComputerTerminalPreviewClientMessage,
  parseComputerTerminalPreviewHostMessage,
  type ComputerTerminalPreviewClientMessage,
  type ComputerTerminalPreviewErrorCode,
  type ComputerTerminalPreviewHostMessage,
} from './computerTerminalPreview';
=======
  isComputerA4ErrorCode,
  parseAttachmentIds,
  parseComputerA4ClientMessage,
  parseComputerA4HostMessage,
  type ComputerA4ClientMessage,
  type ComputerA4ErrorCode,
  type ComputerA4HostMessage,
  type RemoteApprovalEvent,
  type RemoteQuestionEvent,
} from './computerA4';
>>>>>>> theirs

export const COMPUTER_REMOTE_HANDLE = 'computer-remote';
export const COMPUTER_REMOTE_PATH = '/droidex-computer-remote/v1';
export const COMPUTER_REMOTE_PROTOCOL_VERSION = 1 as const;
export const COMPUTER_INVITE_TTL_MS = 10 * 60_000;
export const COMPUTER_PAIRING_APPROVAL_TTL_MS = 10 * 60_000;
export const COMPUTER_INVITE_PREFIX = 'droidex-pair:v1:';
export const REMOTE_SESSION_ID_PREFIX = 'remote:';

export type LoopbackListenHost = '127.0.0.1' | '::1';

export type ComputerHostOfflineReason = 'sleeping' | 'signed_out' | 'app_exited';

export type ComputerReplayGapReason = 'generation_changed' | 'buffer_overflow' | 'seq_out_of_range';

export type ComputerMessageDeliveryStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'unconfirmed'
  | 'unknown';

export interface ComputerMessageReceipt {
  clientMessageId: string;
  status: ComputerMessageDeliveryStatus;
  queueSeq?: number;
  contentHash?: string;
  duplicate?: boolean;
  conflict?: boolean;
  error?: string;
}

export type ComputerRemoteSendOutcome =
  | {
      outcome: 'confirmed';
      clientMessageId: string;
      status: 'completed';
      queueSeq?: number;
      duplicate?: boolean;
    }
  | {
      outcome: 'unconfirmed';
      clientMessageId: string;
      contentHash: string;
      reason: 'disconnected' | 'timeout' | 'host_unconfirmed' | 'queued';
      message: string;
    }
  | {
      outcome: 'rejected';
      clientMessageId: string;
      code: ComputerRemoteErrorCode;
      message: string;
    };

export interface ComputerInvitePayload {
  v: 1;
  endpoint: string;
  hostPin: string;
  hostName: string;
  inviteId: string;
  token: string;
  expiresAt: number;
}

export interface ComputerRemoteDeviceView {
  id: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number;
  connected: boolean;
}

export interface ComputerRemotePendingView {
  id: string;
  deviceId: string;
  deviceName: string;
  verificationCode: string;
  expiresAt: number;
}

export interface ComputerRemoteInviteView {
  id: string;
  endpoint: string;
  expiresAt: number;
}

export interface ComputerRemoteHostLinkView {
  hostPin: string;
  hostName: string;
  endpoint: string;
  pairedAt: number;
  lastConnectedAt: number;
  status: 'disconnected' | 'connecting' | 'pending_approval' | 'connected' | 'revoked' | 'error';
  reconnecting?: boolean;
  reconnectAttempt?: number;
  verificationCode?: string;
  error?: string;
  offlineReason?: ComputerHostOfflineReason;
  offlineAt?: number;
}

export interface ComputerRemoteOutgoingPairingView {
  hostPin: string;
  hostName: string;
  endpoint: string;
  verificationCode: string;
  status: 'connecting' | 'pending_approval' | 'denied' | 'error';
  error?: string;
}

export interface ComputerRemoteState {
  enabled: boolean;
  listenHost: LoopbackListenHost;
  listenPort: number | null;
  endpointUrl: string;
  status: 'off' | 'listening' | 'error';
  error?: string;
  hostPin: string;
  hostName: string;
  activeInvite: ComputerRemoteInviteView | null;
  pending: ComputerRemotePendingView[];
  devices: ComputerRemoteDeviceView[];
  pairedHosts: ComputerRemoteHostLinkView[];
  outgoingPairing: ComputerRemoteOutgoingPairingView | null;
}

export interface RemoteSessionSharingState {
  masterEnabled: boolean;
  sessions: Partial<Record<string, boolean>>;
}

export interface SharedSessionSummary {
  appSessionId: string;
  title: string;
  cwd: string;
  workspaceKind?: 'folder' | 'none';
  provider: string;
  modelId?: string;
  phase: string;
  streaming?: boolean;
  awaitingHostApproval?: boolean;
  updatedAt: number;
  createdAt: number;
}

export interface ComputerRemoteHostSessions {
  hostPin: string;
  hostName: string;
  sessions: SharedSessionSummary[];
}

export interface ComputerHostApprovalEvent {
  type: 'host.approval';
  pendingCount: number;
}

export interface ComputerSessionEvent {
  seq: number;
  generation: string;
  event: unknown;
}

export interface ComputerRemoteSessionEventEnvelope extends ComputerSessionEvent {
  hostPin: string;
  appSessionId: string;
}

export interface ComputerRemoteSessionRevokedEvent {
  hostPin: string;
  appSessionId: string;
  reason: 'session_unshared' | 'remote_disabled';
}

export interface ComputerRemoteSessionResyncEvent {
  hostPin: string;
  appSessionId: string;
  generation: string;
  seq: number;
  reason: ComputerReplayGapReason;
}

export type ComputerRemoteErrorCode =
  | 'unauthorized'
  | 'session_not_shared'
  | 'session_not_found'
  | 'remote_disabled'
  | 'message_id_conflict'
  | 'invalid_request'
  | 'failed'
<<<<<<< ours
  | ComputerTerminalPreviewErrorCode;
=======
  | ComputerA4ErrorCode;
>>>>>>> theirs

export type ComputerPairErrorCode =
  | 'invite_invalid'
  | 'invite_expired'
  | 'invite_used'
  | 'disabled';

export type ComputerAuthErrorCode = 'untrusted' | 'disabled' | 'invalid';

export type ComputerClientMessage =
  | {
      type: 'pair.request';
      publicKey: JsonWebKey;
      signature: string;
      deviceName: string;
      inviteId: string;
      inviteToken: string;
    }
  | {
      type: 'auth.connect';
      publicKey: JsonWebKey;
      signature: string;
      deviceName: string;
    }
  | { type: 'ping' }
  | { type: 'sessions.list'; requestId: string }
  | {
      type: 'session.history';
      requestId: string;
      appSessionId: string;
      cursor?: string;
      limit?: number;
    }
  | {
      type: 'session.subscribe';
      requestId: string;
      appSessionId: string;
      afterSeq?: number;
      generation?: string;
    }
  | { type: 'session.unsubscribe'; appSessionId: string }
  | {
      type: 'session.send';
      requestId: string;
      appSessionId: string;
      text: string;
      clientMessageId?: string;
<<<<<<< ours
      contentHash?: string;
    }
  | {
      type: 'session.messageStatus';
      requestId: string;
      appSessionId: string;
      clientMessageId: string;
      contentHash?: string;
    }
  | ComputerTerminalPreviewClientMessage;
=======
      attachmentIds?: string[];
    }
  | ComputerA4ClientMessage;
>>>>>>> theirs

export type ComputerHostMessage =
  | { type: 'pair.pending'; pendingId: string; expiresAt: number }
  | { type: 'pair.denied'; reason?: string }
  | { type: 'pair.error'; code: ComputerPairErrorCode; message: string }
  | {
      type: 'auth.ok';
      protocol: typeof COMPUTER_REMOTE_PROTOCOL_VERSION;
      hostPin: string;
      hostName: string;
    }
  | { type: 'auth.revoked'; message: string }
  | { type: 'auth.error'; code: ComputerAuthErrorCode; message: string }
  | { type: 'pong' }
  | { type: 'sessions.list.result'; requestId: string; sessions: SharedSessionSummary[] }
  | { type: 'sessions.changed'; sessions: SharedSessionSummary[] }
  | {
      type: 'session.history.result';
      requestId: string;
      appSessionId: string;
      transcripts: unknown[];
      hasMore?: boolean;
      olderCursor?: string;
    }
  | {
      type: 'session.subscribed';
      requestId: string;
      appSessionId: string;
      generation: string;
      seq: number;
      replayed: ComputerSessionEvent[];
      needsSnapshot?: boolean;
      gapReason?: ComputerReplayGapReason;
      awaitingHostApproval?: boolean;
      hostGeneration?: string;
      pendingApprovals?: RemoteApprovalEvent[];
      pendingQuestions?: RemoteQuestionEvent[];
    }
  | {
      type: 'session.resync';
      appSessionId: string;
      generation: string;
      seq: number;
      reason: ComputerReplayGapReason;
    }
  | {
      type: 'session.event';
      appSessionId: string;
      seq: number;
      generation: string;
      event: unknown;
    }
  | {
      type: 'session.revoked';
      appSessionId: string;
      reason: 'session_unshared' | 'remote_disabled';
    }
  | {
      type: 'session.send.result';
      requestId: string;
      appSessionId: string;
      ok: true;
      clientMessageId?: string;
      status?: ComputerMessageDeliveryStatus;
      queueSeq?: number;
      duplicate?: boolean;
    }
  | {
      type: 'session.messageStatus.result';
      requestId: string;
      appSessionId: string;
      clientMessageId: string;
      status: ComputerMessageDeliveryStatus;
      queueSeq?: number;
      contentHash?: string;
      conflict?: boolean;
      error?: string;
    }
  | {
      type: 'host.offline';
      reason: ComputerHostOfflineReason;
      at: number;
      message?: string;
    }
  | {
      type: 'host.online';
      at: number;
    }
  | {
      type: 'request.error';
      requestId: string;
      code: ComputerRemoteErrorCode;
      message: string;
    }
<<<<<<< ours
  | ComputerTerminalPreviewHostMessage;
=======
  | ComputerA4HostMessage<SharedSessionSummary>;
>>>>>>> theirs

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const PIN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const CONTENT_HASH_PATTERN = /^[0-9a-f]{64}$/;
const MAX_SEND_TEXT_CHARS = 512_000;
const MAX_HISTORY_LIMIT = 1_600;

export async function hashComputerMessageContent(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  let hex = '';
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function isReplayGapReason(value: unknown): value is ComputerReplayGapReason {
  return (
    value === 'generation_changed' || value === 'buffer_overflow' || value === 'seq_out_of_range'
  );
}

function isDeliveryStatus(value: unknown): value is ComputerMessageDeliveryStatus {
  return (
    value === 'queued' ||
    value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'unconfirmed' ||
    value === 'unknown'
  );
}

export function isValidSessionIdString(value: string): boolean {
  if (value.length === 0 || value.length > 256) return false;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 0x20) return false;
  }
  return true;
}

/**
 * Scopes a remote session's renderer identity under its host's fixed identity
 * pin (`remote:<hostPin>:<appSessionId>`). `hostPin` is a 43-character
 * base64url SHA-256 fingerprint (never contains `:`), so the encoding is
 * unambiguous, reversible, and isolated from local sessions and other hosts.
 */
export function makeRemoteSessionId(hostPin: string, remoteAppSessionId: string): string {
  if (!PIN_PATTERN.test(hostPin)) {
    throw new Error('Invalid remote host pin.');
  }
  if (!isValidSessionIdString(remoteAppSessionId)) {
    throw new Error('Invalid remote session ID.');
  }
  return `${REMOTE_SESSION_ID_PREFIX}${hostPin}:${remoteAppSessionId}`;
}

export function parseRemoteSessionId(
  value: string | null | undefined,
): { hostPin: string; appSessionId: string } | null {
  if (typeof value !== 'string' || !value.startsWith(REMOTE_SESSION_ID_PREFIX)) return null;
  const rest = value.slice(REMOTE_SESSION_ID_PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon <= 0) return null;
  const hostPin = rest.slice(0, colon);
  const appSessionId = rest.slice(colon + 1);
  if (!PIN_PATTERN.test(hostPin) || !isValidSessionIdString(appSessionId)) return null;
  return { hostPin, appSessionId };
}

export function isRemoteSessionId(value: string | null | undefined): boolean {
  return parseRemoteSessionId(value) !== null;
}

export function validateLoopbackListenHost(value: unknown): LoopbackListenHost {
  if (value === '127.0.0.1' || value === '::1') return value;
  throw new Error('Computer Remote only listens on loopback addresses (127.0.0.1 or ::1).');
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

function isTailscaleCgnatIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

function isTailscaleIpv6(hostname: string): boolean {
  const bare =
    hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1).toLowerCase()
      : hostname.toLowerCase();
  return bare.startsWith('fd7a:115c:a1e0:');
}

function isTailscaleServeHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower.endsWith('.ts.net') && lower.length > '.ts.net'.length) {
    // Reject trailing dots or empty labels.
    const labels = lower.split('.');
    return labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  }
  return isTailscaleCgnatIpv4(lower) || isTailscaleIpv6(lower);
}

/**
 * Accepts only Tailscale Serve endpoints (*.ts.net, Tailscale CGNAT/IPv6) or
 * loopback addresses (127.0.0.1 / [::1] / localhost). Never allows LAN IPs,
 * arbitrary public hosts, or Cloudflare relays.
 */
export function validateComputerRemoteEndpoint(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) {
    throw new Error('Enter a valid Tailscale Serve or loopback address.');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid Tailscale Serve or loopback address.');
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'ws:' && protocol !== 'wss:') {
    throw new Error('Use http, https, ws, or wss for Tailscale Serve or loopback.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Endpoint URL cannot contain credentials, query parameters, or fragments.');
  }
  if (!isTailscaleServeHostname(url.hostname) && !isLoopbackHostname(url.hostname)) {
    throw new Error(
      'Only Tailscale Serve (*.ts.net) or loopback addresses are allowed. LAN, public, Funnel, and Cloudflare relays are not allowed.',
    );
  }
  const normalizedProtocol =
    protocol === 'wss:' ? 'https:' : protocol === 'ws:' ? 'http:' : protocol;
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${normalizedProtocol}//${url.host}${pathname}`;
}

export function endpointToWebSocketUrl(endpoint: string): string {
  const normalized = validateComputerRemoteEndpoint(endpoint);
  const url = new URL(normalized);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = basePath.endsWith(COMPUTER_REMOTE_PATH)
    ? basePath
    : `${basePath}${COMPUTER_REMOTE_PATH}`;
  return url.toString();
}

export function encodeComputerInvite(payload: ComputerInvitePayload): string {
  const validated = validateInvitePayload(payload);
  const json = JSON.stringify(validated);
  return `${COMPUTER_INVITE_PREFIX}${encodeBase64(encoder.encode(json))}`;
}

export function decodeComputerInvite(raw: string): ComputerInvitePayload {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(COMPUTER_INVITE_PREFIX) || trimmed.length > 2_048) {
    throw new Error('Paste a valid one-time invite from the host computer.');
  }
  const encoded = trimmed.slice(COMPUTER_INVITE_PREFIX.length);
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(decodeBase64(encoded)));
  } catch {
    throw new Error('Invite code is invalid or corrupted.');
  }
  return validateInvitePayload(parsed);
}

function validateInvitePayload(value: unknown): ComputerInvitePayload {
  if (!isRecord(value) || value.v !== 1) {
    throw new Error('Unsupported invite version.');
  }
  if (typeof value.endpoint !== 'string') throw new Error('Invite is missing endpoint.');
  const endpoint = validateComputerRemoteEndpoint(value.endpoint);
  if (typeof value.hostPin !== 'string' || !PIN_PATTERN.test(value.hostPin)) {
    throw new Error('Invite has an invalid host identity pin.');
  }
  if (
    typeof value.hostName !== 'string' ||
    !value.hostName.trim() ||
    value.hostName.trim().length > 80
  ) {
    throw new Error('Invite has an invalid host name.');
  }
  if (typeof value.inviteId !== 'string' || !TOKEN_PATTERN.test(value.inviteId)) {
    throw new Error('Invite has an invalid identifier.');
  }
  if (typeof value.token !== 'string' || !TOKEN_PATTERN.test(value.token)) {
    throw new Error('Invite has an invalid token.');
  }
  if (typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt)) {
    throw new Error('Invite has an invalid expiry.');
  }
  return {
    v: 1,
    endpoint,
    hostPin: value.hostPin,
    hostName: value.hostName.trim(),
    inviteId: value.inviteId,
    token: value.token,
    expiresAt: value.expiresAt,
  };
}

/**
 * Derives a short authentication string (6-digit grouped code, e.g. "482 917")
 * independently on both Windows and Mac from the verified handshake transcript
 * and both fixed identities.
 */
export async function deriveVerificationCode(
  challenge: string,
  hostPin: string,
  clientId: string,
): Promise<string> {
  const input = `droidex-computer-pair:sas:1|${challenge}|${hostPin}|${clientId}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(input)));
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const digits = String(view.getUint32(0, false) % 1_000_000).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

function validRequestId(value: unknown): string {
  if (typeof value !== 'string' || !REQUEST_ID_PATTERN.test(value)) {
    throw new Error('Invalid request ID.');
  }
  return value;
}

function validSessionId(value: unknown): string {
  if (typeof value !== 'string' || !isValidSessionIdString(value)) {
    throw new Error('Invalid session ID.');
  }
  return value;
}

function validDeviceName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid device name.');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) throw new Error('Invalid device name.');
  return trimmed;
}

export function parseComputerClientMessage(value: unknown): ComputerClientMessage {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new Error('Invalid remote message.');
  }
  switch (value.type) {
    case 'pair.request':
      if (
        typeof value.signature !== 'string' ||
        typeof value.inviteId !== 'string' ||
        !TOKEN_PATTERN.test(value.inviteId) ||
        typeof value.inviteToken !== 'string' ||
        !TOKEN_PATTERN.test(value.inviteToken)
      ) {
        throw new Error('Invalid pairing request.');
      }
      return {
        type: 'pair.request',
        publicKey: publicKey(value.publicKey),
        signature: value.signature,
        deviceName: validDeviceName(value.deviceName),
        inviteId: value.inviteId,
        inviteToken: value.inviteToken,
      };
    case 'auth.connect':
      if (typeof value.signature !== 'string') throw new Error('Invalid auth request.');
      return {
        type: 'auth.connect',
        publicKey: publicKey(value.publicKey),
        signature: value.signature,
        deviceName: validDeviceName(value.deviceName),
      };
    case 'ping':
      return { type: 'ping' };
    case 'sessions.list':
      return { type: 'sessions.list', requestId: validRequestId(value.requestId) };
    case 'session.history': {
      const limit = value.limit;
      if (
        limit !== undefined &&
        (typeof limit !== 'number' ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > MAX_HISTORY_LIMIT)
      ) {
        throw new Error('Invalid history limit.');
      }
      if (
        value.cursor !== undefined &&
        (typeof value.cursor !== 'string' || value.cursor.length > 128)
      ) {
        throw new Error('Invalid history cursor.');
      }
      return {
        type: 'session.history',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
        ...(value.cursor !== undefined ? { cursor: value.cursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
      };
    }
    case 'session.subscribe': {
      const afterSeq = value.afterSeq;
      if (
        afterSeq !== undefined &&
        (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)
      ) {
        throw new Error('Invalid replay sequence.');
      }
      if (
        value.generation !== undefined &&
        (typeof value.generation !== 'string' ||
          value.generation.length === 0 ||
          value.generation.length > 128)
      ) {
        throw new Error('Invalid replay generation.');
      }
      return {
        type: 'session.subscribe',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(value.generation !== undefined ? { generation: value.generation } : {}),
      };
    }
    case 'session.unsubscribe':
      return {
        type: 'session.unsubscribe',
        appSessionId: validSessionId(value.appSessionId),
      };
    case 'session.send': {
      const attachmentIds = parseAttachmentIds(value.attachmentIds);
      const hasAttachments = attachmentIds !== undefined && attachmentIds.length > 0;
      if (
        typeof value.text !== 'string' ||
        (!hasAttachments && value.text.length === 0) ||
        value.text.length > MAX_SEND_TEXT_CHARS
      ) {
        throw new Error('Invalid message text.');
      }
      if (
        value.clientMessageId !== undefined &&
        (typeof value.clientMessageId !== 'string' ||
          value.clientMessageId.length === 0 ||
          value.clientMessageId.length > 128)
      ) {
        throw new Error('Invalid client message ID.');
      }
      if (
        value.contentHash !== undefined &&
        (typeof value.contentHash !== 'string' || !CONTENT_HASH_PATTERN.test(value.contentHash))
      ) {
        throw new Error('Invalid message content hash.');
      }
      return {
        type: 'session.send',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
        text: value.text,
        ...(value.clientMessageId !== undefined ? { clientMessageId: value.clientMessageId } : {}),
<<<<<<< ours
        ...(value.contentHash !== undefined ? { contentHash: value.contentHash } : {}),
      };
    case 'session.messageStatus':
      if (
        typeof value.clientMessageId !== 'string' ||
        value.clientMessageId.length === 0 ||
        value.clientMessageId.length > 128
      ) {
        throw new Error('Invalid client message ID.');
      }
      if (
        value.contentHash !== undefined &&
        (typeof value.contentHash !== 'string' || !CONTENT_HASH_PATTERN.test(value.contentHash))
      ) {
        throw new Error('Invalid message content hash.');
      }
      return {
        type: 'session.messageStatus',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
        clientMessageId: value.clientMessageId,
        ...(value.contentHash !== undefined ? { contentHash: value.contentHash } : {}),
      };
    default:
      return parseComputerTerminalPreviewClientMessage(value);
=======
        ...(attachmentIds !== undefined ? { attachmentIds } : {}),
      };
    }
    default: {
      const a4 = parseComputerA4ClientMessage(value);
      if (a4) return a4;
      throw new Error('Unsupported remote command.');
    }
>>>>>>> theirs
  }
}

export function parseComputerHostMessage(value: unknown): ComputerHostMessage {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new Error('Invalid host message.');
  }
  switch (value.type) {
    case 'pair.pending':
      if (typeof value.pendingId !== 'string' || typeof value.expiresAt !== 'number') {
        throw new Error('Invalid pairing pending message.');
      }
      return { type: 'pair.pending', pendingId: value.pendingId, expiresAt: value.expiresAt };
    case 'pair.denied':
      return {
        type: 'pair.denied',
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
      };
    case 'pair.error':
      if (
        (value.code === 'invite_invalid' ||
          value.code === 'invite_expired' ||
          value.code === 'invite_used' ||
          value.code === 'disabled') &&
        typeof value.message === 'string'
      ) {
        return { type: 'pair.error', code: value.code, message: value.message };
      }
      break;
    case 'auth.ok':
      if (
        value.protocol === COMPUTER_REMOTE_PROTOCOL_VERSION &&
        typeof value.hostPin === 'string' &&
        typeof value.hostName === 'string'
      ) {
        return {
          type: 'auth.ok',
          protocol: COMPUTER_REMOTE_PROTOCOL_VERSION,
          hostPin: value.hostPin,
          hostName: value.hostName,
        };
      }
      break;
    case 'auth.revoked':
      if (typeof value.message === 'string') {
        return { type: 'auth.revoked', message: value.message };
      }
      break;
    case 'auth.error':
      if (
        (value.code === 'untrusted' || value.code === 'disabled' || value.code === 'invalid') &&
        typeof value.message === 'string'
      ) {
        return { type: 'auth.error', code: value.code, message: value.message };
      }
      break;
    case 'pong':
      return { type: 'pong' };
    case 'sessions.list.result':
      if (Array.isArray(value.sessions)) {
        return {
          type: 'sessions.list.result',
          requestId: validRequestId(value.requestId),
          sessions: value.sessions as SharedSessionSummary[],
        };
      }
      break;
    case 'sessions.changed':
      if (Array.isArray(value.sessions)) {
        return {
          type: 'sessions.changed',
          sessions: value.sessions as SharedSessionSummary[],
        };
      }
      break;
    case 'session.history.result':
      if (Array.isArray(value.transcripts)) {
        return {
          type: 'session.history.result',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          transcripts: value.transcripts,
          ...(typeof value.hasMore === 'boolean' ? { hasMore: value.hasMore } : {}),
          ...(typeof value.olderCursor === 'string' ? { olderCursor: value.olderCursor } : {}),
        };
      }
      break;
    case 'session.subscribed':
      if (
        typeof value.generation === 'string' &&
        typeof value.seq === 'number' &&
        Number.isSafeInteger(value.seq) &&
        Array.isArray(value.replayed)
      ) {
        return {
          type: 'session.subscribed',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          generation: value.generation,
          seq: value.seq,
          replayed: value.replayed as ComputerSessionEvent[],
          ...(typeof value.needsSnapshot === 'boolean'
            ? { needsSnapshot: value.needsSnapshot }
            : {}),
          ...(isReplayGapReason(value.gapReason) ? { gapReason: value.gapReason } : {}),
          ...(typeof value.awaitingHostApproval === 'boolean'
            ? { awaitingHostApproval: value.awaitingHostApproval }
            : {}),
          ...(typeof value.hostGeneration === 'string'
            ? { hostGeneration: value.hostGeneration }
            : {}),
          ...(Array.isArray(value.pendingApprovals)
            ? { pendingApprovals: value.pendingApprovals as RemoteApprovalEvent[] }
            : {}),
          ...(Array.isArray(value.pendingQuestions)
            ? { pendingQuestions: value.pendingQuestions as RemoteQuestionEvent[] }
            : {}),
        };
      }
      break;
    case 'session.resync':
      if (
        typeof value.generation === 'string' &&
        typeof value.seq === 'number' &&
        Number.isSafeInteger(value.seq) &&
        isReplayGapReason(value.reason)
      ) {
        return {
          type: 'session.resync',
          appSessionId: validSessionId(value.appSessionId),
          generation: value.generation,
          seq: value.seq,
          reason: value.reason,
        };
      }
      break;
    case 'session.event':
      if (
        typeof value.generation === 'string' &&
        typeof value.seq === 'number' &&
        Number.isSafeInteger(value.seq)
      ) {
        return {
          type: 'session.event',
          appSessionId: validSessionId(value.appSessionId),
          seq: value.seq,
          generation: value.generation,
          event: value.event,
        };
      }
      break;
    case 'session.revoked':
      if (value.reason === 'session_unshared' || value.reason === 'remote_disabled') {
        return {
          type: 'session.revoked',
          appSessionId: validSessionId(value.appSessionId),
          reason: value.reason,
        };
      }
      break;
    case 'session.send.result':
      if (value.ok === true) {
        return {
          type: 'session.send.result',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          ok: true,
          ...(typeof value.clientMessageId === 'string' && value.clientMessageId
            ? { clientMessageId: value.clientMessageId }
            : {}),
          ...(isDeliveryStatus(value.status) ? { status: value.status } : {}),
          ...(typeof value.queueSeq === 'number' && Number.isSafeInteger(value.queueSeq)
            ? { queueSeq: value.queueSeq }
            : {}),
          ...(typeof value.duplicate === 'boolean' ? { duplicate: value.duplicate } : {}),
        };
      }
      break;
    case 'session.messageStatus.result':
      if (
        typeof value.clientMessageId === 'string' &&
        value.clientMessageId.length > 0 &&
        value.clientMessageId.length <= 128 &&
        isDeliveryStatus(value.status)
      ) {
        return {
          type: 'session.messageStatus.result',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          clientMessageId: value.clientMessageId,
          status: value.status,
          ...(typeof value.queueSeq === 'number' && Number.isSafeInteger(value.queueSeq)
            ? { queueSeq: value.queueSeq }
            : {}),
          ...(typeof value.contentHash === 'string' && CONTENT_HASH_PATTERN.test(value.contentHash)
            ? { contentHash: value.contentHash }
            : {}),
          ...(typeof value.conflict === 'boolean' ? { conflict: value.conflict } : {}),
          ...(typeof value.error === 'string' ? { error: value.error } : {}),
        };
      }
      break;
    case 'host.offline':
      if (
        (value.reason === 'sleeping' ||
          value.reason === 'signed_out' ||
          value.reason === 'app_exited') &&
        typeof value.at === 'number' &&
        Number.isSafeInteger(value.at)
      ) {
        return {
          type: 'host.offline',
          reason: value.reason,
          at: value.at,
          ...(typeof value.message === 'string' ? { message: value.message } : {}),
        };
      }
      break;
    case 'host.online':
      if (typeof value.at === 'number' && Number.isSafeInteger(value.at)) {
        return { type: 'host.online', at: value.at };
      }
      break;
    case 'request.error':
      if (
        (value.code === 'unauthorized' ||
          value.code === 'session_not_shared' ||
          value.code === 'session_not_found' ||
          value.code === 'remote_disabled' ||
          value.code === 'message_id_conflict' ||
          value.code === 'invalid_request' ||
          value.code === 'failed' ||
<<<<<<< ours
          isComputerTerminalPreviewErrorCode(value.code)) &&
=======
          isComputerA4ErrorCode(value.code)) &&
>>>>>>> theirs
        typeof value.message === 'string'
      ) {
        return {
          type: 'request.error',
          requestId: validRequestId(value.requestId),
          code: value.code,
          message: value.message,
        };
      }
      break;
<<<<<<< ours
    default:
      return parseComputerTerminalPreviewHostMessage(value);
=======
    default: {
      const a4 = parseComputerA4HostMessage<SharedSessionSummary>(value);
      if (a4) return a4;
      break;
    }
>>>>>>> theirs
  }
  throw new Error('Unsupported host message.');
}
