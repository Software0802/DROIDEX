import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isRemoteSessionId,
  makeRemoteSessionId,
  parseRemoteSessionId,
  type ComputerMessageReceipt,
  type ComputerRemoteSendOutcome,
  type SharedSessionSummary,
} from '../../../packages/remote/src/computer';
import {
  composerDraftKey,
  EMPTY_COMPOSER_DRAFT,
  remoteSendPending,
  allComposerDraftAttachmentPaths,
} from '../composer-drafts/composerDrafts';
import { loadComposerDrafts } from '../composer-drafts/composerDraftStorage';
import { serializeComposerDrafts } from '../composer-drafts/composerDraftWriter';
import { initialState, reducer } from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { dismissToast, subscribeToasts } from '../../lib/toast';
import { rewriteRemoteTranscriptEvent } from './remoteHistory';
import { buildRemoteWorkspaceSections } from './remoteSessions';
import {
  checkRemoteDelivery,
  dismissRemoteSend,
  submitRemoteSessionPrompt,
} from './submitRemotePrompt';

const HOST_PIN_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HOST_PIN_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

test('a message to another computer is never lost and never sent twice by itself', async (t) => {
  const appSessionId = makeRemoteSessionId(HOST_PIN_A, 'shared');
  const key = `chat:${appSessionId}` as const;
  const remoteSession = {
    hostPin: HOST_PIN_A,
    hostName: 'Windows',
    remoteAppSessionId: 'shared',
    awaitingHostApproval: false,
  };
  let state = initialState;
  const dispatch = (action: Parameters<typeof reducer>[1]) => {
    state = reducer(state, action);
  };
  const type = (text: string) => {
    dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ text }) });
  };
  const draft = () => state.composerDrafts[key];
  const sends = () => (draft()?.remoteSends ?? []).map((send) => `${send.text} ${send.state}`);
  const sendIds: string[] = [];
  let answer: (clientMessageId: string) => ComputerRemoteSendOutcome | Promise<never>;
  let status: ComputerMessageReceipt['status'] | undefined = 'unknown';
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      droidex: {
        async uploadComputerRemoteLocalAttachment() { throw new Error('Synthetic upload failure'); },
        async sendComputerRemoteMessage(
          _hostPin: string,
          _sessionId: string,
          _text: string,
          clientMessageId: string,
        ) {
          sendIds.push(clientMessageId);
          await Promise.resolve();
          return answer(clientMessageId);
        },
        queryComputerRemoteMessageStatus(
          _hostPin: string,
          _sessionId: string,
          clientMessageId: string,
        ) {
          return status
            ? Promise.resolve({ clientMessageId, status })
            : Promise.reject(new Error('Timed out'));
        },
      },
    },
  });
  const shown: { id: number; message: string }[] = [];
  const unsubscribe = subscribeToasts((toasts) => {
    shown.splice(0, shown.length, ...toasts);
  });
  t.after(() => {
    unsubscribe();
    for (const { id } of [...shown]) dismissToast(id);
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const submit = () =>
    submitRemoteSessionPrompt({
      appSessionId,
      remoteSession,
      input: draft()?.text ?? '',
      pastedTexts: [],
      readDrafts: () => state.composerDrafts,
      dispatch,
    });
  const check = () =>
    checkRemoteDelivery(dispatch, appSessionId, {
      ...remoteSession,
      clientMessageId: sendIds.at(-1) ?? '',
    });
  const unconfirmed =
    (reason: 'disconnected' | 'host_unconfirmed') =>
    (clientMessageId: string): ComputerRemoteSendOutcome => ({
      outcome: 'unconfirmed',
      clientMessageId,
      contentHash: '',
      reason,
      message: reason,
    });

  // A late rejection puts the words back, ahead of what was typed meanwhile.
  type('first');
  answer = (clientMessageId) => {
    type('second');
    return { outcome: 'rejected', clientMessageId, code: 'failed', message: 'Rejected by Windows' };
  };
  await submit();
  assert.equal(draft()?.text, 'first\n\nsecond');
  assert.deepEqual(sends(), []);
  assert.equal(shown[0]?.message, 'Rejected by Windows');

  // A lost answer holds the message apart, through a restart, until Windows says it has it.
  type('third');
  answer = unconfirmed('disconnected');
  await submit();
  assert.equal(draft()?.text, '');
  assert.deepEqual(sends(), ['third dropped']);
  assert.equal(remoteSendPending(state.composerDrafts[key] ?? EMPTY_COMPOSER_DRAFT), true);
  const values = new Map<string, string>();
  Object.assign(window, { localStorage: { getItem: (name: string) => values.get(name) ?? null } });
  const restart = () => {
    values.set('droid-composer-drafts', serializeComposerDrafts(state.composerDrafts));
    state = { ...state, composerDrafts: loadComposerDrafts() };
  };
  restart();
  assert.deepEqual(sends(), ['third dropped']);
  status = 'completed';
  await check();
  assert.deepEqual(sends(), []);
  assert.equal(draft()?.text, '');

  // One Windows cannot vouch for stays out of the composer, where Enter would send it again,
  // and the next one joins it. Neither holds the chat or touches what was typed meanwhile.
  type('fourth');
  answer = unconfirmed('host_unconfirmed');
  await submit();
  assert.equal(draft()?.text, '');
  type('fifth');
  answer = (clientMessageId) => {
    type('sixth');
    return unconfirmed('disconnected')(clientMessageId);
  };
  await submit();
  status = undefined;
  await check();
  assert.equal(draft()?.text, 'sixth');
  assert.equal(remoteSendPending(state.composerDrafts[key] ?? EMPTY_COMPOSER_DRAFT), false);
  assert.deepEqual(sends(), ['fourth unconfirmed', 'fifth unconfirmed']);

  // Both outlive a restart and a chat that is shared again, and neither is sent again.
  const sessionsSync = () => {
    dispatch({
      type: 'REMOTE_HOSTS_SESSIONS_SYNC',
      hostSessions: [
        {
          hostPin: HOST_PIN_A,
          hostName: 'Windows',
          sessions: [sharedSummary('shared')],
        },
      ],
    });
  };
  sessionsSync();
  dispatch({
    type: 'REMOTE_SESSION_REVOKED',
    hostPin: HOST_PIN_A,
    appSessionId: 'shared',
    reason: 'session_unshared',
  });
  restart();
  sessionsSync();
  assert.deepEqual(sends(), ['fourth unconfirmed', 'fifth unconfirmed']);
  assert.equal(sendIds.length, 4);

  // Only the user deletes one, and a late answer still settles the other.
  dismissRemoteSend(dispatch, appSessionId, sendIds[2]);
  assert.deepEqual(sends(), ['fifth unconfirmed']);
  status = 'completed';
  await check();
  assert.deepEqual(sends(), []);
  assert.equal(draft()?.text, 'sixth');

  // Upload failure keeps both text and file in the composer.
  dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ attachedFiles: [{ path: '/synthetic/example.txt', sequence: 0 }] }) });
  await submit();
  assert.equal(sendIds.length, 4);
  assert.equal(draft()?.text, 'sixth');
  assert.equal(draft()?.attachedFiles[0]?.path, '/synthetic/example.txt');
});

test('a late attachment rejection restores the durable draft without resending', async (t) => {
  const appSessionId = makeRemoteSessionId(HOST_PIN_A, 'attachment-chat');
  const key = `chat:${appSessionId}` as const;
  const remoteSession = { hostPin: HOST_PIN_A, hostName: 'Windows', remoteAppSessionId: 'attachment-chat', awaitingHostApproval: false };
  let state = initialState;
  const dispatch = (action: Parameters<typeof reducer>[1]) => { state = reducer(state, action); };
  dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ text: 'synthetic prompt', attachedFiles: [{ path: '/synthetic/file.txt', sequence: 0 }], nextSequence: 1 }) });
  let calls = 0;
  let sentId = '';
  const values = new Map<string, string>();
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: { getItem: (name: string) => values.get(name) ?? null, setItem: (name: string, value: string) => values.set(name, value) },
    droidex: {
      async uploadComputerRemoteLocalAttachment(_host: string, _session: string, file: string) { assert.equal(file, '/synthetic/file.txt'); return { attachmentId: 'attachment' }; },
      async sendComputerRemoteMessage(_host: string, _session: string, _text: string, id: string, attachments: string[]) { calls++; sentId = id; assert.deepEqual(attachments, ['attachment']); return { outcome: 'unconfirmed', clientMessageId: id, reason: 'queued' }; },
      async queryComputerRemoteMessageStatus() { return { clientMessageId: sentId, status: 'failed', error: 'Synthetic late rejection' }; },
    },
  } });
  t.after(() => { if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window'); });
  await submitRemoteSessionPrompt({ appSessionId, remoteSession, input: 'synthetic prompt', pastedTexts: [], readDrafts: () => state.composerDrafts, dispatch });
  assert.deepEqual(allComposerDraftAttachmentPaths(state.composerDrafts), ['/synthetic/file.txt']);
  values.set('droid-composer-drafts', serializeComposerDrafts(state.composerDrafts));
  state = { ...state, composerDrafts: loadComposerDrafts() };
  dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ text: 'typed meanwhile' }) });
  await checkRemoteDelivery(dispatch, appSessionId, { ...remoteSession, clientMessageId: sentId });
  assert.equal(state.composerDrafts[key]?.text, 'synthetic prompt\n\ntyped meanwhile');
  assert.equal(state.composerDrafts[key]?.attachedFiles[0]?.path, '/synthetic/file.txt');
  assert.equal(calls, 1);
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
  assert.deepEqual(state.unsharedChat, { hostName: 'Windows-A', title: 'Shared Task' });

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

test('transient host offline preserves the remote session and its draft', () => {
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
});
