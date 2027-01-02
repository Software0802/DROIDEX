import { isRecord } from './crypto';

export const COMPUTER_REMOTE_TERMINAL_RISK_NOTICE = {
  code: 'remote_terminal_full_account_access_v1',
  title: 'Enable Remote Terminal',
  message:
    'Turning on Remote Terminal lets paired Mac computers run shell commands as this Windows user account and perform anything this Windows account can do. It is off by default and requires explicit confirmation on this host computer.',
  messageZh:
    '开启远程终端后，已配对的 Mac 电脑将以当前 Windows 用户账户运行终端，并能执行该 Windows 账户能做的一切。此开关默认关闭，必须在当前主机本机显式确认后才能开启。',
} as const;

export const COMPUTER_REMOTE_TERMINAL_RISK_COPY = COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.message;

export type ComputerRemoteTerminalRiskNotice = typeof COMPUTER_REMOTE_TERMINAL_RISK_NOTICE;

export type LoopbackPreviewTargetHost = '127.0.0.1' | 'localhost';

export type ComputerRemoteTerminalEnableInput =
  | { enabled: false }
  | {
      enabled: true;
      confirmed: true;
      acknowledgedRiskCode: typeof COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code;
    };

export interface ComputerRemoteTerminalSummary {
  terminalId: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
  signal: number | null;
  seq: number;
  createdAt: number;
  lastActivityAt: number;
}

export interface ComputerRemoteTerminalState {
  enabled: boolean;
  enabledAt: number | null;
  riskNotice: ComputerRemoteTerminalRiskNotice;
  activeTerminals: ComputerRemoteTerminalSummary[];
}

export interface ComputerRemoteTerminalChunk {
  seq: number;
  data: string;
  byteOffset: number;
}

export interface ComputerRemoteTerminalOutputEnvelope {
  hostPin: string;
  terminalId: string;
  seq: number;
  generation: string;
  data: string;
  byteOffset: number;
}

export interface ComputerRemoteTerminalExitEnvelope {
  hostPin: string;
  terminalId: string;
  seq: number;
  generation: string;
  exitCode: number | null;
  signal: number | null;
}

export type ComputerRemoteTerminalRevokedReason =
  | 'terminal_disabled'
  | 'remote_disabled'
  | 'device_revoked';

export interface ComputerRemoteTerminalRevokedEnvelope {
  hostPin: string;
  terminalId?: string;
  reason: ComputerRemoteTerminalRevokedReason;
}

export interface ComputerRemotePreviewPortEntry {
  port: number;
  targetHost: LoopbackPreviewTargetHost;
  label?: string;
  registeredAt: number;
}

export interface ComputerRemotePreviewProxyView {
  proxyId: string;
  hostPin: string;
  remotePort: number;
  listenHost: '127.0.0.1';
  localPort: number;
  url: string;
  label?: string;
  createdAt: number;
}

export interface ComputerRemotePreviewProxyClosedEnvelope {
  proxyId: string;
  hostPin: string;
  remotePort: number;
  reason: string;
}

export type ComputerTerminalPreviewErrorCode =
  | 'terminal_disabled'
  | 'terminal_not_found'
  | 'preview_port_not_registered'
  | 'preview_target_forbidden'
  | 'preview_stream_closed';

export type ComputerPreviewFailureCode =
  | 'unauthorized'
  | 'remote_disabled'
  | 'invalid_request'
  | 'failed'
  | ComputerTerminalPreviewErrorCode;

export type ComputerTerminalPreviewClientMessage =
  | { type: 'terminal.list'; requestId: string }
  | {
      type: 'terminal.open';
      requestId: string;
      cwd?: string;
      cols?: number;
      rows?: number;
    }
  | {
      type: 'terminal.subscribe';
      requestId: string;
      terminalId: string;
      afterSeq?: number;
    }
  | { type: 'terminal.unsubscribe'; terminalId: string }
  | {
      type: 'terminal.input';
      requestId: string;
      terminalId: string;
      data: string;
    }
  | {
      type: 'terminal.resize';
      requestId: string;
      terminalId: string;
      cols: number;
      rows: number;
    }
  | { type: 'terminal.close'; requestId: string; terminalId: string }
  | { type: 'preview.ports.list'; requestId: string }
  | {
      type: 'preview.http.request';
      requestId: string;
      streamId: string;
      port: number;
      targetHost?: string;
      method: string;
      path: string;
      headers: [string, string][];
      hasBody?: boolean;
    }
  | {
      type: 'preview.http.body';
      streamId: string;
      chunkBase64: string;
      end?: boolean;
    }
  | { type: 'preview.http.abort'; streamId: string }
  | {
      type: 'preview.ws.open';
      requestId: string;
      wsId: string;
      port: number;
      targetHost?: string;
      path: string;
      headers: [string, string][];
      protocols?: string[];
    }
  | {
      type: 'preview.ws.frame';
      wsId: string;
      dataBase64: string;
      isBinary: boolean;
    }
  | {
      type: 'preview.ws.close';
      wsId: string;
      code?: number;
      reason?: string;
    };

export type ComputerTerminalPreviewHostMessage =
  | {
      type: 'terminal.list.result';
      requestId: string;
      enabled: boolean;
      terminals: ComputerRemoteTerminalSummary[];
    }
  | {
      type: 'terminal.opened';
      requestId: string;
      terminal: ComputerRemoteTerminalSummary;
      generation: string;
      seq: number;
      replay: ComputerRemoteTerminalChunk[];
      truncated?: boolean;
    }
  | {
      type: 'terminal.subscribed';
      requestId: string;
      terminal: ComputerRemoteTerminalSummary;
      generation: string;
      seq: number;
      replayed: ComputerRemoteTerminalChunk[];
      truncated?: boolean;
    }
  | {
      type: 'terminal.output';
      terminalId: string;
      seq: number;
      generation: string;
      data: string;
      byteOffset: number;
    }
  | {
      type: 'terminal.exit';
      terminalId: string;
      seq: number;
      generation: string;
      exitCode: number | null;
      signal: number | null;
    }
  | { type: 'terminal.input.result'; requestId: string; terminalId: string; ok: true }
  | {
      type: 'terminal.resize.result';
      requestId: string;
      terminalId: string;
      cols: number;
      rows: number;
    }
  | { type: 'terminal.close.result'; requestId: string; terminalId: string; ok: true }
  | {
      type: 'terminal.revoked';
      terminalId?: string;
      reason: ComputerRemoteTerminalRevokedReason;
    }
  | {
      type: 'preview.ports.list.result';
      requestId: string;
      ports: ComputerRemotePreviewPortEntry[];
    }
  | {
      type: 'preview.ports.changed';
      ports: ComputerRemotePreviewPortEntry[];
    }
  | {
      type: 'preview.http.head';
      requestId: string;
      streamId: string;
      statusCode: number;
      statusMessage?: string;
      headers: [string, string][];
    }
  | {
      type: 'preview.http.chunk';
      streamId: string;
      chunkBase64: string;
    }
  | { type: 'preview.http.end'; streamId: string }
  | {
      type: 'preview.http.error';
      requestId?: string;
      streamId: string;
      code: ComputerPreviewFailureCode;
      message: string;
    }
  | {
      type: 'preview.ws.opened';
      requestId: string;
      wsId: string;
      protocol?: string;
      headers?: [string, string][];
    }
  | {
      type: 'preview.ws.frame';
      wsId: string;
      dataBase64: string;
      isBinary: boolean;
    }
  | {
      type: 'preview.ws.closed';
      wsId: string;
      code?: number;
      reason?: string;
      error?: string;
      errorCode?: ComputerPreviewFailureCode;
    };

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const HTTP_METHOD_PATTERN = /^[A-Z]{1,16}$/;
const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
const WS_PROTOCOL_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
const MAX_TERMINAL_INPUT_CHARS = 64 * 1024;
const MAX_TERMINAL_OUTPUT_CHARS = 256 * 1024;
const MAX_TERMINAL_COLS = 1_000;
const MAX_TERMINAL_ROWS = 500;
const MAX_PREVIEW_PATH_CHARS = 8 * 1024;
const MAX_PREVIEW_HEADERS = 128;
const MAX_HEADER_VALUE_CHARS = 16 * 1024;
const MAX_HTTP_CHUNK_BASE64_CHARS = 256 * 1024;
const MAX_WS_FRAME_BASE64_CHARS = 6 * 1024 * 1024;

const TERMINAL_PREVIEW_ERROR_CODES = new Set<string>([
  'terminal_disabled',
  'terminal_not_found',
  'preview_port_not_registered',
  'preview_target_forbidden',
  'preview_stream_closed',
]);

const PREVIEW_FAILURE_CODES = new Set<string>([
  'unauthorized',
  'remote_disabled',
  'invalid_request',
  'failed',
  ...TERMINAL_PREVIEW_ERROR_CODES,
]);

export function isComputerTerminalPreviewErrorCode(
  value: unknown,
): value is ComputerTerminalPreviewErrorCode {
  return typeof value === 'string' && TERMINAL_PREVIEW_ERROR_CODES.has(value);
}

function isPreviewFailureCode(value: unknown): value is ComputerPreviewFailureCode {
  return typeof value === 'string' && PREVIEW_FAILURE_CODES.has(value);
}

export function validateLoopbackPreviewTarget(
  targetHost: unknown,
  port: unknown,
): { targetHost: LoopbackPreviewTargetHost; port: number } {
  const hostInput = targetHost === undefined ? '127.0.0.1' : targetHost;
  if (typeof hostInput !== 'string') {
    throw new Error('Preview target host must be 127.0.0.1 or localhost.');
  }
  const normalizedHost = hostInput.trim().toLowerCase();
  if (normalizedHost !== '127.0.0.1' && normalizedHost !== 'localhost') {
    throw new Error(
      'Preview target host must be 127.0.0.1 or localhost. LAN and public hosts are not allowed.',
    );
  }
  const validatedPort = validPort(port);
  return { targetHost: normalizedHost, port: validatedPort };
}

export function validatePreviewRequestPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PREVIEW_PATH_CHARS ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\r\n\0]/.test(value)
  ) {
    throw new Error('Invalid preview request path.');
  }
  return value;
}

export function validateTerminalDimensions(
  cols: unknown,
  rows: unknown,
): { cols: number; rows: number } {
  if (
    typeof cols !== 'number' ||
    !Number.isSafeInteger(cols) ||
    cols < 1 ||
    cols > MAX_TERMINAL_COLS
  ) {
    throw new Error('Invalid terminal cols.');
  }
  if (
    typeof rows !== 'number' ||
    !Number.isSafeInteger(rows) ||
    rows < 1 ||
    rows > MAX_TERMINAL_ROWS
  ) {
    throw new Error('Invalid terminal rows.');
  }
  return { cols, rows };
}

function validId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function validPort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 65535) {
    throw new Error('Preview port must be an integer between 1 and 65535.');
  }
  return value;
}

function validMethod(value: unknown): string {
  if (typeof value !== 'string' || !HTTP_METHOD_PATTERN.test(value)) {
    throw new Error('Invalid preview HTTP method.');
  }
  return value;
}

function validHeaders(value: unknown): [string, string][] {
  if (!Array.isArray(value) || value.length > MAX_PREVIEW_HEADERS) {
    throw new Error('Invalid preview headers.');
  }
  const result: [string, string][] = [];
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2) {
      throw new Error('Invalid preview header entry.');
    }
    const [name, rawVal] = item as [unknown, unknown];
    if (
      typeof name !== 'string' ||
      !HEADER_NAME_PATTERN.test(name) ||
      typeof rawVal !== 'string' ||
      rawVal.length > MAX_HEADER_VALUE_CHARS ||
      /[\r\n\0]/.test(rawVal)
    ) {
      throw new Error('Invalid preview header value.');
    }
    result.push([name, rawVal]);
  }
  return result;
}

function validProtocols(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 16) {
    throw new Error('Invalid WebSocket protocols.');
  }
  const protocols: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !WS_PROTOCOL_PATTERN.test(entry)) {
      throw new Error('Invalid WebSocket protocol.');
    }
    protocols.push(entry);
  }
  return protocols;
}

function validBase64(value: unknown, maxChars: number, label: string): string {
  if (typeof value !== 'string' || value.length > maxChars) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function parseTerminalSummary(value: unknown): ComputerRemoteTerminalSummary {
  if (
    !isRecord(value) ||
    typeof value.terminalId !== 'string' ||
    !ID_PATTERN.test(value.terminalId) ||
    typeof value.cwd !== 'string' ||
    typeof value.shell !== 'string' ||
    typeof value.cols !== 'number' ||
    !Number.isSafeInteger(value.cols) ||
    typeof value.rows !== 'number' ||
    !Number.isSafeInteger(value.rows) ||
    typeof value.exited !== 'boolean' ||
    (value.exitCode !== null && typeof value.exitCode !== 'number') ||
    (value.signal !== null && typeof value.signal !== 'number') ||
    typeof value.seq !== 'number' ||
    !Number.isSafeInteger(value.seq) ||
    typeof value.createdAt !== 'number' ||
    typeof value.lastActivityAt !== 'number'
  ) {
    throw new Error('Invalid terminal summary.');
  }
  return {
    terminalId: value.terminalId,
    cwd: value.cwd,
    shell: value.shell,
    cols: value.cols,
    rows: value.rows,
    exited: value.exited,
    exitCode: value.exitCode,
    signal: value.signal,
    seq: value.seq,
    createdAt: value.createdAt,
    lastActivityAt: value.lastActivityAt,
  };
}

function parseTerminalChunks(value: unknown): ComputerRemoteTerminalChunk[] {
  if (!Array.isArray(value)) throw new Error('Invalid terminal replay chunks.');
  const chunks: ComputerRemoteTerminalChunk[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.seq !== 'number' ||
      !Number.isSafeInteger(item.seq) ||
      item.seq < 1 ||
      typeof item.data !== 'string' ||
      typeof item.byteOffset !== 'number' ||
      !Number.isSafeInteger(item.byteOffset) ||
      item.byteOffset < 0
    ) {
      throw new Error('Invalid terminal chunk.');
    }
    chunks.push({ seq: item.seq, data: item.data, byteOffset: item.byteOffset });
  }
  return chunks;
}

function parsePreviewPorts(value: unknown): ComputerRemotePreviewPortEntry[] {
  if (!Array.isArray(value) || value.length > 64) {
    throw new Error('Invalid preview ports list.');
  }
  const ports: ComputerRemotePreviewPortEntry[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.registeredAt !== 'number') {
      throw new Error('Invalid preview port entry.');
    }
    const target = validateLoopbackPreviewTarget(item.targetHost, item.port);
    if (item.label !== undefined && (typeof item.label !== 'string' || item.label.length > 120)) {
      throw new Error('Invalid preview port label.');
    }
    ports.push({
      port: target.port,
      targetHost: target.targetHost,
      ...(typeof item.label === 'string' ? { label: item.label } : {}),
      registeredAt: item.registeredAt,
    });
  }
  return ports;
}

export function parseComputerTerminalPreviewClientMessage(
  value: Record<string, unknown>,
): ComputerTerminalPreviewClientMessage {
  switch (value.type) {
    case 'terminal.list':
      return { type: 'terminal.list', requestId: validId(value.requestId, 'request ID') };
    case 'terminal.open': {
      if (value.cwd !== undefined && (typeof value.cwd !== 'string' || value.cwd.length > 4096)) {
        throw new Error('Invalid terminal cwd.');
      }
      const dims =
        value.cols !== undefined || value.rows !== undefined
          ? validateTerminalDimensions(value.cols ?? 80, value.rows ?? 24)
          : undefined;
      return {
        type: 'terminal.open',
        requestId: validId(value.requestId, 'request ID'),
        ...(typeof value.cwd === 'string' && value.cwd.length > 0 ? { cwd: value.cwd } : {}),
        ...(dims ? { cols: dims.cols, rows: dims.rows } : {}),
      };
    }
    case 'terminal.subscribe': {
      const afterSeq = value.afterSeq;
      if (
        afterSeq !== undefined &&
        (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)
      ) {
        throw new Error('Invalid terminal replay sequence.');
      }
      return {
        type: 'terminal.subscribe',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
      };
    }
    case 'terminal.unsubscribe':
      return {
        type: 'terminal.unsubscribe',
        terminalId: validId(value.terminalId, 'terminal ID'),
      };
    case 'terminal.input':
      if (
        typeof value.data !== 'string' ||
        value.data.length === 0 ||
        value.data.length > MAX_TERMINAL_INPUT_CHARS
      ) {
        throw new Error('Invalid terminal input.');
      }
      return {
        type: 'terminal.input',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
        data: value.data,
      };
    case 'terminal.resize': {
      const dims = validateTerminalDimensions(value.cols, value.rows);
      return {
        type: 'terminal.resize',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
        cols: dims.cols,
        rows: dims.rows,
      };
    }
    case 'terminal.close':
      return {
        type: 'terminal.close',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
      };
    case 'preview.ports.list':
      return { type: 'preview.ports.list', requestId: validId(value.requestId, 'request ID') };
    case 'preview.http.request':
      if (
        value.targetHost !== undefined &&
        (typeof value.targetHost !== 'string' || value.targetHost.length > 256)
      ) {
        throw new Error('Invalid preview target host.');
      }
      return {
        type: 'preview.http.request',
        requestId: validId(value.requestId, 'request ID'),
        streamId: validId(value.streamId, 'stream ID'),
        port: validPort(value.port),
        ...(typeof value.targetHost === 'string' ? { targetHost: value.targetHost } : {}),
        method: validMethod(value.method),
        path: validatePreviewRequestPath(value.path),
        headers: validHeaders(value.headers),
        ...(typeof value.hasBody === 'boolean' ? { hasBody: value.hasBody } : {}),
      };
    case 'preview.http.body':
      return {
        type: 'preview.http.body',
        streamId: validId(value.streamId, 'stream ID'),
        chunkBase64: validBase64(value.chunkBase64, MAX_HTTP_CHUNK_BASE64_CHARS, 'HTTP body chunk'),
        ...(typeof value.end === 'boolean' ? { end: value.end } : {}),
      };
    case 'preview.http.abort':
      return { type: 'preview.http.abort', streamId: validId(value.streamId, 'stream ID') };
    case 'preview.ws.open': {
      if (
        value.targetHost !== undefined &&
        (typeof value.targetHost !== 'string' || value.targetHost.length > 256)
      ) {
        throw new Error('Invalid preview target host.');
      }
      const protocols = validProtocols(value.protocols);
      return {
        type: 'preview.ws.open',
        requestId: validId(value.requestId, 'request ID'),
        wsId: validId(value.wsId, 'WebSocket ID'),
        port: validPort(value.port),
        ...(typeof value.targetHost === 'string' ? { targetHost: value.targetHost } : {}),
        path: validatePreviewRequestPath(value.path),
        headers: validHeaders(value.headers),
        ...(protocols !== undefined ? { protocols } : {}),
      };
    }
    case 'preview.ws.frame':
      if (typeof value.isBinary !== 'boolean') {
        throw new Error('Invalid WebSocket frame flag.');
      }
      return {
        type: 'preview.ws.frame',
        wsId: validId(value.wsId, 'WebSocket ID'),
        dataBase64: validBase64(value.dataBase64, MAX_WS_FRAME_BASE64_CHARS, 'WebSocket frame'),
        isBinary: value.isBinary,
      };
    case 'preview.ws.close':
      if (
        value.code !== undefined &&
        (typeof value.code !== 'number' ||
          !Number.isSafeInteger(value.code) ||
          value.code < 1000 ||
          value.code > 4999)
      ) {
        throw new Error('Invalid WebSocket close code.');
      }
      if (
        value.reason !== undefined &&
        (typeof value.reason !== 'string' || value.reason.length > 512)
      ) {
        throw new Error('Invalid WebSocket close reason.');
      }
      return {
        type: 'preview.ws.close',
        wsId: validId(value.wsId, 'WebSocket ID'),
        ...(typeof value.code === 'number' ? { code: value.code } : {}),
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
      };
    default:
      throw new Error('Unsupported remote command.');
  }
}

export function parseComputerTerminalPreviewHostMessage(
  value: Record<string, unknown>,
): ComputerTerminalPreviewHostMessage {
  switch (value.type) {
    case 'terminal.list.result':
      if (typeof value.enabled !== 'boolean' || !Array.isArray(value.terminals)) {
        throw new Error('Invalid terminal list result.');
      }
      return {
        type: 'terminal.list.result',
        requestId: validId(value.requestId, 'request ID'),
        enabled: value.enabled,
        terminals: value.terminals.map(parseTerminalSummary),
      };
    case 'terminal.opened':
      if (
        typeof value.generation !== 'string' ||
        typeof value.seq !== 'number' ||
        !Number.isSafeInteger(value.seq) ||
        value.seq < 0
      ) {
        throw new Error('Invalid terminal opened message.');
      }
      return {
        type: 'terminal.opened',
        requestId: validId(value.requestId, 'request ID'),
        terminal: parseTerminalSummary(value.terminal),
        generation: value.generation,
        seq: value.seq,
        replay: parseTerminalChunks(value.replay),
        ...(typeof value.truncated === 'boolean' ? { truncated: value.truncated } : {}),
      };
    case 'terminal.subscribed':
      if (
        typeof value.generation !== 'string' ||
        typeof value.seq !== 'number' ||
        !Number.isSafeInteger(value.seq) ||
        value.seq < 0
      ) {
        throw new Error('Invalid terminal subscribed message.');
      }
      return {
        type: 'terminal.subscribed',
        requestId: validId(value.requestId, 'request ID'),
        terminal: parseTerminalSummary(value.terminal),
        generation: value.generation,
        seq: value.seq,
        replayed: parseTerminalChunks(value.replayed),
        ...(typeof value.truncated === 'boolean' ? { truncated: value.truncated } : {}),
      };
    case 'terminal.output':
      if (
        typeof value.generation !== 'string' ||
        typeof value.seq !== 'number' ||
        !Number.isSafeInteger(value.seq) ||
        value.seq < 1 ||
        typeof value.data !== 'string' ||
        value.data.length > MAX_TERMINAL_OUTPUT_CHARS ||
        typeof value.byteOffset !== 'number' ||
        !Number.isSafeInteger(value.byteOffset) ||
        value.byteOffset < 0
      ) {
        throw new Error('Invalid terminal output message.');
      }
      return {
        type: 'terminal.output',
        terminalId: validId(value.terminalId, 'terminal ID'),
        seq: value.seq,
        generation: value.generation,
        data: value.data,
        byteOffset: value.byteOffset,
      };
    case 'terminal.exit':
      if (
        typeof value.generation !== 'string' ||
        typeof value.seq !== 'number' ||
        !Number.isSafeInteger(value.seq) ||
        value.seq < 1 ||
        (value.exitCode !== null && typeof value.exitCode !== 'number') ||
        (value.signal !== null && typeof value.signal !== 'number')
      ) {
        throw new Error('Invalid terminal exit message.');
      }
      return {
        type: 'terminal.exit',
        terminalId: validId(value.terminalId, 'terminal ID'),
        seq: value.seq,
        generation: value.generation,
        exitCode: value.exitCode,
        signal: value.signal,
      };
    case 'terminal.input.result':
      if (value.ok !== true) throw new Error('Invalid terminal input result.');
      return {
        type: 'terminal.input.result',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
        ok: true,
      };
    case 'terminal.resize.result': {
      const dims = validateTerminalDimensions(value.cols, value.rows);
      return {
        type: 'terminal.resize.result',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
        cols: dims.cols,
        rows: dims.rows,
      };
    }
    case 'terminal.close.result':
      if (value.ok !== true) throw new Error('Invalid terminal close result.');
      return {
        type: 'terminal.close.result',
        requestId: validId(value.requestId, 'request ID'),
        terminalId: validId(value.terminalId, 'terminal ID'),
        ok: true,
      };
    case 'terminal.revoked':
      if (
        value.reason !== 'terminal_disabled' &&
        value.reason !== 'remote_disabled' &&
        value.reason !== 'device_revoked'
      ) {
        throw new Error('Invalid terminal revoked reason.');
      }
      return {
        type: 'terminal.revoked',
        ...(value.terminalId !== undefined
          ? { terminalId: validId(value.terminalId, 'terminal ID') }
          : {}),
        reason: value.reason,
      };
    case 'preview.ports.list.result':
      return {
        type: 'preview.ports.list.result',
        requestId: validId(value.requestId, 'request ID'),
        ports: parsePreviewPorts(value.ports),
      };
    case 'preview.ports.changed':
      return {
        type: 'preview.ports.changed',
        ports: parsePreviewPorts(value.ports),
      };
    case 'preview.http.head':
      if (
        typeof value.statusCode !== 'number' ||
        !Number.isSafeInteger(value.statusCode) ||
        value.statusCode < 100 ||
        value.statusCode > 599
      ) {
        throw new Error('Invalid preview HTTP status.');
      }
      return {
        type: 'preview.http.head',
        requestId: validId(value.requestId, 'request ID'),
        streamId: validId(value.streamId, 'stream ID'),
        statusCode: value.statusCode,
        ...(typeof value.statusMessage === 'string' ? { statusMessage: value.statusMessage } : {}),
        headers: validHeaders(value.headers),
      };
    case 'preview.http.chunk':
      return {
        type: 'preview.http.chunk',
        streamId: validId(value.streamId, 'stream ID'),
        chunkBase64: validBase64(value.chunkBase64, MAX_HTTP_CHUNK_BASE64_CHARS, 'HTTP chunk'),
      };
    case 'preview.http.end':
      return { type: 'preview.http.end', streamId: validId(value.streamId, 'stream ID') };
    case 'preview.http.error':
      if (!isPreviewFailureCode(value.code) || typeof value.message !== 'string') {
        throw new Error('Invalid preview HTTP error.');
      }
      return {
        type: 'preview.http.error',
        ...(value.requestId !== undefined
          ? { requestId: validId(value.requestId, 'request ID') }
          : {}),
        streamId: validId(value.streamId, 'stream ID'),
        code: value.code,
        message: value.message,
      };
    case 'preview.ws.opened':
      if (
        value.protocol !== undefined &&
        (typeof value.protocol !== 'string' || !WS_PROTOCOL_PATTERN.test(value.protocol))
      ) {
        throw new Error('Invalid preview WebSocket protocol.');
      }
      return {
        type: 'preview.ws.opened',
        requestId: validId(value.requestId, 'request ID'),
        wsId: validId(value.wsId, 'WebSocket ID'),
        ...(typeof value.protocol === 'string' ? { protocol: value.protocol } : {}),
        ...(value.headers !== undefined ? { headers: validHeaders(value.headers) } : {}),
      };
    case 'preview.ws.frame':
      if (typeof value.isBinary !== 'boolean') {
        throw new Error('Invalid preview WebSocket frame.');
      }
      return {
        type: 'preview.ws.frame',
        wsId: validId(value.wsId, 'WebSocket ID'),
        dataBase64: validBase64(value.dataBase64, MAX_WS_FRAME_BASE64_CHARS, 'WebSocket frame'),
        isBinary: value.isBinary,
      };
    case 'preview.ws.closed':
      if (
        value.code !== undefined &&
        (typeof value.code !== 'number' ||
          !Number.isSafeInteger(value.code) ||
          value.code < 1000 ||
          value.code > 4999)
      ) {
        throw new Error('Invalid preview WebSocket close code.');
      }
      if (value.errorCode !== undefined && !isPreviewFailureCode(value.errorCode)) {
        throw new Error('Invalid preview WebSocket error code.');
      }
      return {
        type: 'preview.ws.closed',
        wsId: validId(value.wsId, 'WebSocket ID'),
        ...(typeof value.code === 'number' ? { code: value.code } : {}),
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
        ...(typeof value.error === 'string' ? { error: value.error } : {}),
        ...(value.errorCode !== undefined ? { errorCode: value.errorCode } : {}),
      };
    default:
      throw new Error('Unsupported host message.');
  }
}
