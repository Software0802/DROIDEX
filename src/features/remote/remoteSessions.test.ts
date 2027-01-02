import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isRemoteSessionId,
  makeRemoteSessionId,
  parseRemoteSessionId,
  type ComputerRemoteSendOutcome,
  type SharedSessionSummary,
} from '../../../packages/remote/src/computer';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { initialState, reducer } from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { dismissToast, subscribeToasts } from '../../lib/toast';
import { rewriteRemoteTranscriptEvent } from './remoteHistory';
import { buildRemoteWorkspaceSections } from './remoteSessions';
import { submitRemoteSessionPrompt } from './submitRemotePrompt';

const HOST_PIN_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HOST_PIN_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

test('a late rejection keeps the draft, and retrying an unconfirmed draft keeps its ID', async (t) => {
  const appSessionId = makeRemoteSessionId(HOST_PIN_A, 'shared');
  const key = `chat:${appSessionId}` as const;
  const text = 'Draft to keep until Windows confirms';
  const remoteSession = {
    hostPin: HOST_PIN_A,
    hostName: 'Windows',
    remoteAppSessionId: 'shared',
    awaitingHostApproval: false,
  };
  let state = initialState;
  const dispatch = (action: Parameters<typeof reducer>[1]) => { state = reducer(state, action); };
  dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ text }) });
  const sendIds: string[] = [];
  const outcomes = ['rejected', 'unconfirmed', 'confirmed'] as const;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      droidex: {
        async sendComputerRemoteMessage(
          _hostPin: string, _sessionId: string, _text: string, clientMessageId: string, contentHash: string,
        ): Promise<ComputerRemoteSendOutcome> {
          const outcome = outcomes[sendIds.length];
          sendIds.push(clientMessageId);
          await Promise.resolve();
          assert.equal(state.composerDrafts[key]?.text, text);
          if (outcome === 'rejected') {
            return { outcome, clientMessageId, code: 'failed', message: 'Rejected by Windows' };
          }
          if (outcome === 'unconfirmed') {
            return { outcome, clientMessageId, contentHash, reason: 'disconnected', message: 'Disconnected' };
          }
          return { outcome: 'confirmed', clientMessageId, status: 'completed' };
        },
      },
    },
  });
  let errorToast: { id: number; message: string } | undefined;
  const unsubscribe = subscribeToasts((toasts) => {
    errorToast = toasts.find((toast) => toast.message === 'Rejected by Windows');
  });
  t.after(() => {
    unsubscribe();
    if (errorToast) dismissToast(errorToast.id);
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const submit = () => submitRemoteSessionPrompt({
    appSessionId,
    remoteSession,
    remoteHostOffline: false,
    input: text,
    pastedTexts: [],
    readDrafts: () => state.composerDrafts,
    revision: () => 0,
    setRecalled() {},
    startTurnStarting() {},
    stopTurnStarting() {},
    dispatch,
  });
  await submit();
  assert.equal(state.composerDrafts[key]?.text, text);
  assert.equal(errorToast?.message, 'Rejected by Windows');
  await submit();
  assert.equal(state.composerDrafts[key]?.text, text);
  assert.equal(state.remoteUnconfirmed[appSessionId]?.[0]?.reason, 'disconnected');
  await submit();
  assert.equal(sendIds[1], sendIds[2]);
  assert.equal(state.composerDrafts[key]?.text, '');
  assert.equal(state.remoteUnconfirmed[appSessionId], undefined);
});

function sharedSummary(
  appSessionId: string,
  overrides: Partial<SharedSessionSummary> = {},
): SharedSessionSummary {
  return {
    appSessionId,
    title: 'Shared Task',
    cwd: 'C:\\Users\\dev\\我的 项目\\测试 目录',
    provider: 'codex',
    phase: 'intake',
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  };
}

test('remote session IDs scope cleanly per host and isolate same-named workspaces, sessions, and drafts', () => {
  const localId = 'same-session-id';
  const remoteIdA = makeRemoteSessionId(HOST_PIN_A, localId);
  const remoteIdB = makeRemoteSessionId(HOST_PIN_B, localId);

  assert.equal(isRemoteSessionId(localId), false);
  assert.equal(isRemoteSessionId(remoteIdA), true);
  assert.deepEqual(parseRemoteSessionId(remoteIdA), {
    hostPin: HOST_PIN_A,
    appSessionId: localId,
  });
  assert.notEqual(remoteIdA, remoteIdB);
  assert.notEqual(composerDraftKey(localId, null), composerDraftKey(remoteIdA, null));
  assert.notEqual(composerDraftKey(remoteIdA, null), composerDraftKey(remoteIdB, null));

  let state = reducer(initialState, {
    type: 'SESSION_LIST',
    sessions: [
      sessionSummary(localId, {
        title: '同名会话',
        cwd: '/work/我的 项目/测试 目录',
        updatedAt: 3_000,
      }),
    ],
    catalogComplete: true,
  });

  state = reducer(state, {
    type: 'REMOTE_HOSTS_SESSIONS_SYNC',
    hostSessions: [
      {
        hostPin: HOST_PIN_A,
        hostName: 'Windows-A',
        sessions: [
          sharedSummary(localId, {
            title: '同名会话',
            cwd: 'C:\\work\\我的 项目\\测试 目录',
            updatedAt: 4_000,
          }),
        ],
      },
      {
        hostPin: HOST_PIN_B,
        hostName: 'Windows-B',
        sessions: [
          sharedSummary(localId, {
            title: '同名会话',
            cwd: 'D:\\work\\我的 项目\\测试 目录',
            updatedAt: 5_000,
          }),
        ],
      },
    ],
  });

  // Independent drafts for all three sessions with the exact same local ID & title.
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: composerDraftKey(localId, null)!,
    update: () => ({ text: '本机草稿' }),
  });
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: composerDraftKey(remoteIdA, null)!,
    update: () => ({ text: '主机 A 草稿' }),
  });
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: composerDraftKey(remoteIdB, null)!,
    update: () => ({ text: '主机 B 草稿' }),
  });

  assert.equal(state.composerDrafts[composerDraftKey(localId, null)!]?.text, '本机草稿');
  assert.equal(state.composerDrafts[composerDraftKey(remoteIdA, null)!]?.text, '主机 A 草稿');
  assert.equal(state.composerDrafts[composerDraftKey(remoteIdB, null)!]?.text, '主机 B 草稿');

  // Local catalog refresh must never prune remote sessions or their drafts.
  state = reducer(state, {
    type: 'SESSION_LIST',
    sessions: [
      sessionSummary(localId, {
        title: '同名会话',
        cwd: '/work/我的 项目/测试 目录',
        updatedAt: 3_500,
      }),
    ],
    catalogComplete: true,
  });
  assert.ok(state.sessions[remoteIdA]);
  assert.ok(state.sessions[remoteIdB]);
  assert.equal(state.composerDrafts[composerDraftKey(remoteIdA, null)!]?.text, '主机 A 草稿');
  assert.equal(state.composerDrafts[composerDraftKey(remoteIdB, null)!]?.text, '主机 B 草稿');

  // Remote workspace sections keep Chinese names with spaces and distinct host-scoped keys.
  const remoteOnly = [state.sessions[remoteIdA], state.sessions[remoteIdB]];
  const sections = buildRemoteWorkspaceSections(remoteOnly, state.remoteSessions);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].name, '测试 目录');
  assert.equal(sections[0].hostName, 'Windows-A');
  assert.equal(sections[1].name, '测试 目录');
  assert.equal(sections[1].hostName, 'Windows-B');
  assert.notEqual(sections[0].key, sections[1].key);
});

test('revoking a viewed remote session or switching hosts returns cleanly to New chat', () => {
  const remoteIdA = makeRemoteSessionId(HOST_PIN_A, 'win-chat-1');
  const remoteIdB = makeRemoteSessionId(HOST_PIN_B, 'win-chat-2');

  let state = reducer(initialState, {
    type: 'REMOTE_HOSTS_SESSIONS_SYNC',
    hostSessions: [
      {
        hostPin: HOST_PIN_A,
        hostName: 'Windows-A',
        sessions: [sharedSummary('win-chat-1', { awaitingHostApproval: true })],
      },
    ],
  });
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: remoteIdA });
  assert.equal(state.activeAppSessionId, remoteIdA);
  assert.equal(state.remoteSessions[remoteIdA]?.awaitingHostApproval, true);

  // Per-session unshare while viewing -> disappears immediately and returns to ordinary New chat.
  state = reducer(state, {
    type: 'REMOTE_SESSION_REVOKED',
    hostPin: HOST_PIN_A,
    appSessionId: 'win-chat-1',
    reason: 'session_unshared',
  });
  assert.equal(state.sessions[remoteIdA], undefined);
  assert.equal(state.remoteSessions[remoteIdA], undefined);
  assert.equal(state.activeAppSessionId, null);
  assert.equal(state.draftChat, null);
  assert.equal(state.mainView, 'session');

  // Switch from host A to host B -> no stale sessions or transcripts leak across hosts.
  state = reducer(state, {
    type: 'REMOTE_HOSTS_SESSIONS_SYNC',
    hostSessions: [
      {
        hostPin: HOST_PIN_A,
        hostName: 'Windows-A',
        sessions: [sharedSummary('win-chat-1')],
      },
    ],
  });
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: remoteIdA });
  const eventA = rewriteRemoteTranscriptEvent(remoteIdA, 'win-chat-1', {
    id: 'msg-1',
    appSessionId: 'win-chat-1',
    sourceSessionId: 'win-chat-1',
    role: 'primary',
    ts: 1_000,
    kind: 'text',
    text: '来自主机 A',
  });
  assert.ok(eventA);
  assert.equal(eventA.appSessionId, remoteIdA);
  state = reducer(state, { type: 'SESSION_TRANSCRIPT', event: eventA });

  state = reducer(state, {
    type: 'REMOTE_HOSTS_SESSIONS_SYNC',
    hostSessions: [
      {
        hostPin: HOST_PIN_B,
        hostName: 'Windows-B',
        sessions: [sharedSummary('win-chat-2', { title: '主机 B 会话' })],
      },
    ],
  });

  assert.equal(state.sessions[remoteIdA], undefined);
  assert.equal(state.transcripts[remoteIdA], undefined);
  assert.equal(state.activeAppSessionId, null);
  assert.equal(state.draftChat, null);
  assert.ok(state.sessions[remoteIdB]);
  assert.equal(state.remoteSessions[remoteIdB]?.hostName, 'Windows-B');
});

test('transient host offline preserves remote session and draft while tracking unconfirmed messages without pruning', () => {
  const remoteId = makeRemoteSessionId(HOST_PIN_A, 'win-chat-offline');
  const draftKey = composerDraftKey(remoteId, null)!;

  let state = reducer(initialState, {
    type: 'REMOTE_HOSTS_SESSIONS_SYNC',
    hostSessions: [
      {
        hostPin: HOST_PIN_A,
        hostName: 'Windows-A',
        sessions: [sharedSummary('win-chat-offline')],
      },
    ],
  });
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: remoteId });
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: draftKey,
    update: () => ({ text: '断线期间保留的草稿内容' }),
  });

  // Host goes offline / sleeping -> session, active selection, and draft all remain intact.
  state = reducer(state, {
    type: 'REMOTE_HOSTS_STATE_SYNC',
    hosts: [
      {
        hostPin: HOST_PIN_A,
        hostName: 'Windows-A',
        endpoint: 'http://127.0.0.1:4205',
        pairedAt: 1_000,
        lastConnectedAt: 2_000,
        status: 'disconnected',
        reconnecting: true,
        reconnectAttempt: 2,
        offlineReason: 'sleeping',
        offlineAt: 3_000,
      },
    ],
  });

  assert.equal(state.activeAppSessionId, remoteId);
  assert.equal(state.composerDrafts[draftKey]?.text, '断线期间保留的草稿内容');
  assert.equal(state.remoteHosts[HOST_PIN_A]?.status, 'disconnected');
  assert.equal(state.remoteHosts[HOST_PIN_A]?.offlineReason, 'sleeping');
  assert.equal(state.remoteHosts[HOST_PIN_A]?.reconnecting, true);

  // Add unconfirmed message -> update checking/unknown -> remove on claim or dismiss.
  state = reducer(state, {
    type: 'REMOTE_UNCONFIRMED_ADD',
    scopedId: remoteId,
    item: {
      clientMessageId: 'msg-unc-1',
      contentHash: 'a'.repeat(64),
      text: '需要确认是否执行的消息',
      sentAt: 3_100,
      state: 'unconfirmed',
      reason: 'disconnected',
    },
  });
  assert.equal(state.remoteUnconfirmed[remoteId]?.length, 1);

  state = reducer(state, {
    type: 'REMOTE_UNCONFIRMED_UPDATE',
    scopedId: remoteId,
    clientMessageId: 'msg-unc-1',
    patch: { state: 'unconfirmed', reason: 'unknown' },
  });
  assert.equal(state.remoteUnconfirmed[remoteId]?.[0]?.reason, 'unknown');

  state = reducer(state, {
    type: 'REMOTE_UNCONFIRMED_REMOVE',
    scopedId: remoteId,
    clientMessageId: 'msg-unc-1',
  });
  assert.equal(state.remoteUnconfirmed[remoteId], undefined);
});
