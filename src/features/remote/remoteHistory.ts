import type { TranscriptEvent } from '@droidex/protocol';
import { parseRemoteSessionId } from '../../../packages/remote/src/computer';
import type { Action } from '../../hooks/useStore';
import { ipcErrorMessage } from '../../lib/ipcError';

export type RemoteHistoryAction = Extract<
  Action,
  { type: 'SESSION_HISTORY' | 'SESSION_HISTORY_FAILED' }
>;

const KNOWN_TRANSCRIPT_KINDS = new Set<TranscriptEvent['kind']>([
  'text',
  'thinking',
  'tool_call',
  'tool_result',
  'error',
  'status',
  'compaction',
]);

export function rewriteRemoteTranscriptEvent(
  scopedId: string,
  remoteAppSessionId: string,
  raw: unknown,
): TranscriptEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Partial<TranscriptEvent>;
  if (typeof record.id !== 'string' || !record.id) return null;
  if (typeof record.kind !== 'string' || !KNOWN_TRANSCRIPT_KINDS.has(record.kind)) return null;
  const ts = typeof record.ts === 'number' && Number.isFinite(record.ts) ? record.ts : Date.now();
  const role =
    record.role === 'primary' || record.role === 'worker' || record.role === 'validator'
      ? record.role
      : 'primary';
  const rawSource = typeof record.sourceSessionId === 'string' ? record.sourceSessionId : scopedId;
  const sourceSessionId = rawSource === remoteAppSessionId ? scopedId : rawSource;
  return {
    ...record,
    id: record.id,
    appSessionId: scopedId,
    sourceSessionId,
    role,
    ts,
    kind: record.kind,
  };
}

/**
 * Loads one history page for a remote session over the Computer Remote tunnel
 * held by Electron main. Never sends any command to the local sidecar bridge.
 */
export function loadRemoteSessionHistoryPage(
  dispatch: (action: RemoteHistoryAction) => void,
  scopedAppSessionId: string,
  options: {
    cursor?: string;
    limit?: number;
    mode?: 'replace' | 'prepend';
    isCurrent?: () => boolean;
  } = {},
): Promise<void> {
  const parsed = parseRemoteSessionId(scopedAppSessionId);
  if (!parsed) return Promise.resolve();
  const api = window.droidex;
  if (!api) {
    dispatch({
      type: 'SESSION_HISTORY_FAILED',
      appSessionId: scopedAppSessionId,
      message: 'Desktop remote connection is unavailable.',
    });
    return Promise.resolve();
  }
  const mode = options.mode ?? (options.cursor ? 'prepend' : 'replace');
  return api
    .loadComputerRemoteHistory(parsed.hostPin, parsed.appSessionId, {
      ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    })
    .then(
      (page) => {
        if (options.isCurrent && !options.isCurrent()) return;
        const transcripts: TranscriptEvent[] = [];
        for (const raw of page.transcripts) {
          const event = rewriteRemoteTranscriptEvent(scopedAppSessionId, parsed.appSessionId, raw);
          if (event) transcripts.push(event);
        }
        dispatch({
          type: 'SESSION_HISTORY',
          appSessionId: scopedAppSessionId,
          transcripts,
          mode,
          hasMore: page.hasMore,
          olderCursor: page.olderCursor,
          loadedCount: transcripts.length,
        });
      },
      (cause: unknown) => {
        if (options.isCurrent && !options.isCurrent()) return;
        dispatch({
          type: 'SESSION_HISTORY_FAILED',
          appSessionId: scopedAppSessionId,
          message: ipcErrorMessage(cause),
        });
      },
    );
}
