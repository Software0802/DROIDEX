import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  COMPUTER_REMOTE_TERMINAL_RISK_NOTICE,
  isRecord,
  type ComputerHostMessage,
  type ComputerRemoteErrorCode,
  type ComputerRemoteTerminalChunk,
  type ComputerRemoteTerminalRevokedReason,
  type ComputerRemoteTerminalState,
  type ComputerRemoteTerminalSummary,
  type ComputerTerminalPreviewClientMessage,
} from '../../../packages/remote/src/index.js';

const MAX_REMOTE_TERMINALS = 4;
const MAX_RING_BYTES = 2 * 1024 * 1024;
const MAX_RING_CHUNKS = 8_192;
const MAX_OUTPUT_CHUNK_CHARS = 32_768;

const persistedTerminalPolicySchema = z
  .object({
    version: z.literal(1),
    enabled: z.boolean(),
    enabledAt: z.number().finite().nullable(),
    acknowledgedRiskCode: z.string().nullable(),
  })
  .strict();

export interface ComputerTerminalPtySummary {
  id: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  exited?: boolean;
  exitCode?: number | null;
  signal?: number | null;
}

export type ComputerTerminalPtyEvent =
  | { kind: 'replay'; data: string; sequence: number; byteOffset: number; truncated?: boolean }
  | { kind: 'data'; data: string; sequence: number; byteOffset: number }
  | { kind: 'exit'; exitCode: number | null; signal: number | null; sequence: number };

export interface ComputerTerminalBackend {
  create(options: {
    appSessionId?: string;
    cwd?: string;
    cols?: number;
    rows?: number;
  }): Promise<ComputerTerminalPtySummary>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  subscribe(id: string, callback: (event: ComputerTerminalPtyEvent) => void): () => void;
  kill(id: string): void;
  summary(id: string): ComputerTerminalPtySummary | null;
  closeAll(): void;
}

export type ComputerTerminalClientCommand = Extract<
  ComputerTerminalPreviewClientMessage,
  {
    type:
      | 'terminal.list'
      | 'terminal.open'
      | 'terminal.subscribe'
      | 'terminal.unsubscribe'
      | 'terminal.input'
      | 'terminal.resize'
      | 'terminal.close';
  }
>;

export function isComputerTerminalCommand(command: {
  type: string;
}): command is ComputerTerminalClientCommand {
  return command.type.startsWith('terminal.');
}

interface TerminalRecord {
  terminalId: string;
  ownerDeviceId: string;
  generation: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  createdAt: number;
  lastActivityAt: number;
  exited: boolean;
  exitCode: number | null;
  signal: number | null;
  exitSeq: number | null;
  seq: number;
  byteOffset: number;
  chunks: ComputerRemoteTerminalChunk[];
  ringBytes: number;
  evictedBeforeSeq: number;
  subscribers: Set<string>;
  unsubscribeBackend: (() => void) | null;
  disposed: boolean;
}

async function writeAtomically(filePath: string, payload: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${String(process.pid)}.${String(Date.now())}.tmp`;
  const handle = await fs.open(temp, 'w', 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temp, filePath);
}

function splitOutputPieces(data: string): string[] {
  if (data.length <= MAX_OUTPUT_CHUNK_CHARS) return [data];
  const pieces: string[] = [];
  let offset = 0;
  while (offset < data.length) {
    let end = Math.min(data.length, offset + MAX_OUTPUT_CHUNK_CHARS);
    if (end < data.length) {
      const lastCode = data.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        end -= 1;
      }
    }
    if (end <= offset) end = Math.min(data.length, offset + MAX_OUTPUT_CHUNK_CHARS);
    pieces.push(data.slice(offset, end));
    offset = end;
  }
  return pieces;
}

export function createComputerTerminalHost(options: {
  policyFilePath?: string;
  backend?: ComputerTerminalBackend;
  isHostAuthorized: (peerId: string) => boolean;
  isHostEnabled: () => boolean;
  getPeerDeviceId: (peerId: string) => string | undefined;
  sendToPeer: (peerId: string, message: ComputerHostMessage) => void;
  listAuthorizedPeerIds: () => string[];
  onStateChanged?: (state: ComputerRemoteTerminalState) => void;
  now?: () => number;
}) {
  const clock = options.now ?? Date.now;
  let enabled = false;
  let enabledAt: number | null = null;
  let loaded = false;
  let closed = false;
  let policyGeneration = 0;
  let writes: Promise<void> = Promise.resolve();
  const terminals = new Map<string, TerminalRecord>();

  const isClosed = (): boolean => closed;
  const isTerminalEnabled = (): boolean => enabled;

  function summaryOf(record: TerminalRecord): ComputerRemoteTerminalSummary {
    return {
      terminalId: record.terminalId,
      cwd: record.cwd,
      shell: record.shell,
      cols: record.cols,
      rows: record.rows,
      exited: record.exited,
      exitCode: record.exitCode,
      signal: record.signal,
      seq: record.seq,
      createdAt: record.createdAt,
      lastActivityAt: record.lastActivityAt,
    };
  }

  function snapshot(): ComputerRemoteTerminalState {
    return {
      enabled,
      enabledAt,
      riskNotice: COMPUTER_REMOTE_TERMINAL_RISK_NOTICE,
      activeTerminals: [...terminals.values()].map(summaryOf),
    };
  }

  function emitStateChanged(): void {
    options.onStateChanged?.(snapshot());
  }

  function persist(): Promise<void> {
    if (!options.policyFilePath) return Promise.resolve();
    const filePath = options.policyFilePath;
    const payload = `${JSON.stringify({
      version: 1,
      enabled,
      enabledAt,
      acknowledgedRiskCode: enabled ? COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code : null,
    })}\n`;
    const run = writes.then(() => writeAtomically(filePath, payload));
    writes = run.catch(() => undefined);
    return run;
  }

  async function load(): Promise<ComputerRemoteTerminalState> {
    if (loaded) return snapshot();
    loaded = true;
    if (!options.policyFilePath) return snapshot();
    try {
      const raw = await fs.readFile(options.policyFilePath, 'utf8');
      const parsed = persistedTerminalPolicySchema.parse(JSON.parse(raw));
      if (
        parsed.enabled &&
        parsed.acknowledgedRiskCode === COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code
      ) {
        enabled = true;
        enabledAt = parsed.enabledAt ?? clock();
      } else {
        enabled = false;
        enabledAt = null;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Fail closed on malformed policy files.
        enabled = false;
        enabledAt = null;
      }
    }
    return snapshot();
  }

  function disposeRecord(record: TerminalRecord): void {
    if (record.disposed) return;
    record.disposed = true;
    record.subscribers.clear();
    const unsub = record.unsubscribeBackend;
    record.unsubscribeBackend = null;
    try {
      unsub?.();
    } catch {
      // Backend may already have cleaned up the terminal entry.
    }
    try {
      options.backend?.kill(record.terminalId);
    } catch {
      // PTY may already have exited.
    }
    terminals.delete(record.terminalId);
  }

  function sendError(
    peerId: string,
    requestId: string,
    code: ComputerRemoteErrorCode,
    message: string,
  ): void {
    options.sendToPeer(peerId, { type: 'request.error', requestId, code, message });
  }

  function canUseTerminal(
    peerId: string,
    requestId: string,
  ): { ok: true; deviceId: string } | { ok: false } {
    if (!options.isHostEnabled()) {
      sendError(peerId, requestId, 'remote_disabled', 'Computer Remote is turned off.');
      return { ok: false };
    }
    if (!options.isHostAuthorized(peerId)) {
      sendError(peerId, requestId, 'unauthorized', 'This device is not authorized.');
      return { ok: false };
    }
    const deviceId = options.getPeerDeviceId(peerId);
    if (!deviceId) {
      sendError(peerId, requestId, 'unauthorized', 'This device is not authorized.');
      return { ok: false };
    }
    if (!enabled) {
      sendError(
        peerId,
        requestId,
        'terminal_disabled',
        'Remote Terminal is turned off on the host computer. Turn it on locally on the host computer first.',
      );
      return { ok: false };
    }
    return { ok: true, deviceId };
  }

  function appendOutput(record: TerminalRecord, rawData: string, broadcast: boolean): void {
    if (record.disposed || rawData.length === 0) return;
    for (const piece of splitOutputPieces(rawData)) {
      const pieceBytes = Buffer.byteLength(piece, 'utf8');
      record.seq += 1;
      record.byteOffset += pieceBytes;
      record.lastActivityAt = clock();
      const chunk: ComputerRemoteTerminalChunk = {
        seq: record.seq,
        data: piece,
        byteOffset: record.byteOffset,
      };
      record.chunks.push(chunk);
      record.ringBytes += pieceBytes;
      while (
        record.chunks.length > MAX_RING_CHUNKS ||
        (record.ringBytes > MAX_RING_BYTES && record.chunks.length > 1)
      ) {
        const evicted = record.chunks.shift();
        if (!evicted) break;
        record.ringBytes = Math.max(0, record.ringBytes - Buffer.byteLength(evicted.data, 'utf8'));
        record.evictedBeforeSeq = evicted.seq;
      }
      if (broadcast && enabled && options.isHostEnabled()) {
        for (const peerId of [...record.subscribers]) {
          if (
            options.isHostAuthorized(peerId) &&
            options.getPeerDeviceId(peerId) === record.ownerDeviceId
          ) {
            options.sendToPeer(peerId, {
              type: 'terminal.output',
              terminalId: record.terminalId,
              seq: chunk.seq,
              generation: record.generation,
              data: chunk.data,
              byteOffset: chunk.byteOffset,
            });
          } else {
            record.subscribers.delete(peerId);
          }
        }
      }
    }
  }

  function handlePtyExit(
    record: TerminalRecord,
    exitCode: number | null,
    signal: number | null,
    broadcast: boolean,
  ): void {
    if (record.disposed || record.exited) return;
    record.exited = true;
    record.exitCode = exitCode;
    record.signal = signal;
    record.lastActivityAt = clock();
    record.seq += 1;
    record.exitSeq = record.seq;
    if (broadcast && enabled && options.isHostEnabled()) {
      for (const peerId of [...record.subscribers]) {
        if (
          options.isHostAuthorized(peerId) &&
          options.getPeerDeviceId(peerId) === record.ownerDeviceId
        ) {
          options.sendToPeer(peerId, {
            type: 'terminal.exit',
            terminalId: record.terminalId,
            seq: record.exitSeq,
            generation: record.generation,
            exitCode,
            signal,
          });
        } else {
          record.subscribers.delete(peerId);
        }
      }
    }
    emitStateChanged();
  }

  function revokeAllTerminals(reason: ComputerRemoteTerminalRevokedReason): void {
    policyGeneration += 1;
    const hadTerminals = terminals.size > 0;
    for (const record of [...terminals.values()]) {
      disposeRecord(record);
    }
    for (const peerId of options.listAuthorizedPeerIds()) {
      options.sendToPeer(peerId, { type: 'terminal.revoked', reason });
    }
    if (hadTerminals) emitStateChanged();
  }

  async function setEnabled(input: unknown): Promise<ComputerRemoteTerminalState> {
    await load();
    if (!isRecord(input) || typeof input.enabled !== 'boolean') {
      throw new Error('Remote Terminal setting requires an explicit boolean enabled value.');
    }
    if (input.enabled) {
      if (
        input.confirmed !== true ||
        input.acknowledgedRiskCode !== COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code
      ) {
        throw new Error(
          `Enabling Remote Terminal requires explicit local confirmation on the host computer (${COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.message})`,
        );
      }
      enabled = true;
      enabledAt = clock();
      await persist();
      emitStateChanged();
      return snapshot();
    }

    // Cut off in memory immediately before awaiting persistence.
    enabled = false;
    enabledAt = null;
    revokeAllTerminals('terminal_disabled');
    await persist();
    emitStateChanged();
    return snapshot();
  }

  async function handleCommand(
    peerId: string,
    command: ComputerTerminalClientCommand,
  ): Promise<void> {
    if (closed) return;
    switch (command.type) {
      case 'terminal.list': {
        if (!options.isHostEnabled()) {
          sendError(peerId, command.requestId, 'remote_disabled', 'Computer Remote is turned off.');
          return;
        }
        if (!options.isHostAuthorized(peerId)) {
          sendError(peerId, command.requestId, 'unauthorized', 'This device is not authorized.');
          return;
        }
        const deviceId = options.getPeerDeviceId(peerId);
        if (!deviceId) {
          sendError(peerId, command.requestId, 'unauthorized', 'This device is not authorized.');
          return;
        }
        if (!enabled) {
          options.sendToPeer(peerId, {
            type: 'terminal.list.result',
            requestId: command.requestId,
            enabled: false,
            terminals: [],
          });
          return;
        }
        const owned = [...terminals.values()]
          .filter((record) => record.ownerDeviceId === deviceId)
          .map(summaryOf);
        options.sendToPeer(peerId, {
          type: 'terminal.list.result',
          requestId: command.requestId,
          enabled: true,
          terminals: owned,
        });
        return;
      }

      case 'terminal.open': {
        const auth = canUseTerminal(peerId, command.requestId);
        if (!auth.ok) return;
        const backend = options.backend;
        if (!backend) {
          sendError(
            peerId,
            command.requestId,
            'failed',
            'Host terminal backend is not available on this computer.',
          );
          return;
        }
        const liveCount = [...terminals.values()].filter((record) => !record.exited).length;
        if (liveCount >= MAX_REMOTE_TERMINALS) {
          sendError(
            peerId,
            command.requestId,
            'failed',
            `Remote terminal limit reached (${String(MAX_REMOTE_TERMINALS)}). Close an existing terminal first.`,
          );
          return;
        }
        const openGeneration = policyGeneration;
        let created: ComputerTerminalPtySummary;
        try {
          created = await backend.create({
            appSessionId: `computer-remote:${auth.deviceId}`,
            ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
            ...(command.cols !== undefined ? { cols: command.cols } : {}),
            ...(command.rows !== undefined ? { rows: command.rows } : {}),
          });
        } catch (error) {
          sendError(
            peerId,
            command.requestId,
            'failed',
            error instanceof Error ? error.message : 'Could not start remote terminal.',
          );
          return;
        }
        // Revalidate after await so a concurrent disable/revoke never leaks a PTY.
        if (
          isClosed() ||
          policyGeneration !== openGeneration ||
          !isTerminalEnabled() ||
          !options.isHostEnabled() ||
          !options.isHostAuthorized(peerId) ||
          options.getPeerDeviceId(peerId) !== auth.deviceId
        ) {
          try {
            backend.kill(created.id);
          } catch {
            // PTY may already have exited.
          }
          if (!isClosed()) {
            sendError(
              peerId,
              command.requestId,
              !isTerminalEnabled() ? 'terminal_disabled' : 'unauthorized',
              'Remote terminal authorization changed while opening.',
            );
          }
          return;
        }
        const now = clock();
        const record: TerminalRecord = {
          terminalId: created.id,
          ownerDeviceId: auth.deviceId,
          generation: crypto.randomUUID(),
          cwd: created.cwd,
          shell: created.shell,
          cols: created.cols,
          rows: created.rows,
          createdAt: now,
          lastActivityAt: now,
          exited: Boolean(created.exited),
          exitCode: created.exitCode ?? null,
          signal: created.signal ?? null,
          exitSeq: null,
          seq: 0,
          byteOffset: 0,
          chunks: [],
          ringBytes: 0,
          evictedBeforeSeq: 0,
          subscribers: new Set(),
          unsubscribeBackend: null,
          disposed: false,
        };
        terminals.set(record.terminalId, record);

        let initializing = true;
        record.unsubscribeBackend = backend.subscribe(record.terminalId, (event) => {
          if (event.kind === 'replay') {
            if (event.data.length > 0) appendOutput(record, event.data, !initializing);
            return;
          }
          if (event.kind === 'data') {
            appendOutput(record, event.data, !initializing);
            return;
          }
          handlePtyExit(record, event.exitCode, event.signal, !initializing);
        });
        initializing = false;

        record.subscribers.add(peerId);
        const replay = [...record.chunks];
        const truncated = record.evictedBeforeSeq > 0;
        options.sendToPeer(peerId, {
          type: 'terminal.opened',
          requestId: command.requestId,
          terminal: summaryOf(record),
          generation: record.generation,
          seq: record.seq,
          replay,
          ...(truncated ? { truncated: true } : {}),
        });
        if (record.exited && record.exitSeq !== null) {
          options.sendToPeer(peerId, {
            type: 'terminal.exit',
            terminalId: record.terminalId,
            seq: record.exitSeq,
            generation: record.generation,
            exitCode: record.exitCode,
            signal: record.signal,
          });
        }
        emitStateChanged();
        return;
      }

      case 'terminal.subscribe': {
        const auth = canUseTerminal(peerId, command.requestId);
        if (!auth.ok) return;
        const record = terminals.get(command.terminalId);
        if (!record || record.disposed || record.ownerDeviceId !== auth.deviceId) {
          sendError(peerId, command.requestId, 'terminal_not_found', 'Remote terminal not found.');
          return;
        }
        const afterSeq = command.afterSeq;
        const replayed =
          afterSeq !== undefined
            ? record.chunks.filter((chunk) => chunk.seq > afterSeq)
            : [...record.chunks];
        const truncated =
          afterSeq !== undefined ? record.evictedBeforeSeq > afterSeq : record.evictedBeforeSeq > 0;
        record.subscribers.add(peerId);
        options.sendToPeer(peerId, {
          type: 'terminal.subscribed',
          requestId: command.requestId,
          terminal: summaryOf(record),
          generation: record.generation,
          seq: record.seq,
          replayed,
          ...(truncated ? { truncated: true } : {}),
        });
        if (
          record.exited &&
          record.exitSeq !== null &&
          (afterSeq === undefined || afterSeq < record.exitSeq)
        ) {
          options.sendToPeer(peerId, {
            type: 'terminal.exit',
            terminalId: record.terminalId,
            seq: record.exitSeq,
            generation: record.generation,
            exitCode: record.exitCode,
            signal: record.signal,
          });
        }
        return;
      }

      case 'terminal.unsubscribe': {
        const record = terminals.get(command.terminalId);
        record?.subscribers.delete(peerId);
        return;
      }

      case 'terminal.input': {
        const auth = canUseTerminal(peerId, command.requestId);
        if (!auth.ok) return;
        const record = terminals.get(command.terminalId);
        if (!record || record.disposed || record.ownerDeviceId !== auth.deviceId) {
          sendError(peerId, command.requestId, 'terminal_not_found', 'Remote terminal not found.');
          return;
        }
        if (record.exited) {
          sendError(peerId, command.requestId, 'failed', 'Remote terminal has already exited.');
          return;
        }
        try {
          options.backend?.write(record.terminalId, command.data);
          record.lastActivityAt = clock();
          options.sendToPeer(peerId, {
            type: 'terminal.input.result',
            requestId: command.requestId,
            terminalId: record.terminalId,
            ok: true,
          });
        } catch (error) {
          sendError(
            peerId,
            command.requestId,
            'failed',
            error instanceof Error ? error.message : 'Could not write to remote terminal.',
          );
        }
        return;
      }

      case 'terminal.resize': {
        const auth = canUseTerminal(peerId, command.requestId);
        if (!auth.ok) return;
        const record = terminals.get(command.terminalId);
        if (!record || record.disposed || record.ownerDeviceId !== auth.deviceId) {
          sendError(peerId, command.requestId, 'terminal_not_found', 'Remote terminal not found.');
          return;
        }
        if (record.exited) {
          sendError(peerId, command.requestId, 'failed', 'Remote terminal has already exited.');
          return;
        }
        try {
          options.backend?.resize(record.terminalId, command.cols, command.rows);
          record.cols = command.cols;
          record.rows = command.rows;
          record.lastActivityAt = clock();
          options.sendToPeer(peerId, {
            type: 'terminal.resize.result',
            requestId: command.requestId,
            terminalId: record.terminalId,
            cols: record.cols,
            rows: record.rows,
          });
        } catch (error) {
          sendError(
            peerId,
            command.requestId,
            'failed',
            error instanceof Error ? error.message : 'Could not resize remote terminal.',
          );
        }
        return;
      }

      case 'terminal.close': {
        const auth = canUseTerminal(peerId, command.requestId);
        if (!auth.ok) return;
        const record = terminals.get(command.terminalId);
        if (!record || record.disposed || record.ownerDeviceId !== auth.deviceId) {
          sendError(peerId, command.requestId, 'terminal_not_found', 'Remote terminal not found.');
          return;
        }
        disposeRecord(record);
        options.sendToPeer(peerId, {
          type: 'terminal.close.result',
          requestId: command.requestId,
          terminalId: command.terminalId,
          ok: true,
        });
        emitStateChanged();
        return;
      }
    }
  }

  return {
    load,
    snapshot,
    isEnabled: () => enabled,
    setEnabled,
    handleCommand,
    onPeerDisconnected(peerId: string): void {
      for (const record of terminals.values()) {
        record.subscribers.delete(peerId);
      }
    },
    onDeviceRevoked(deviceId: string): void {
      policyGeneration += 1;
      let removed = false;
      for (const record of [...terminals.values()]) {
        if (record.ownerDeviceId === deviceId) {
          disposeRecord(record);
          removed = true;
        }
      }
      if (removed) emitStateChanged();
    },
    onRemoteDisabled(): void {
      revokeAllTerminals('remote_disabled');
    },
    async close(): Promise<void> {
      closed = true;
      policyGeneration += 1;
      for (const record of [...terminals.values()]) {
        disposeRecord(record);
      }
      try {
        options.backend?.closeAll();
      } catch {
        // Ignore backend errors during shutdown.
      }
      await writes;
    },
  };
}
