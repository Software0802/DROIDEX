import assert from 'node:assert/strict';
import test from 'node:test';

import type { ArtifactRecord, ClientCommand, ServerEvent } from '@droidex/protocol';
import type { Action, AppState } from '../../hooks/useStore';
import { createPromptPreparations } from '../../hooks/promptPreparations';
import { sessionSummary } from '../../test/sessionSummary';
import { bridge } from '../../lib/bridge';
import { submitComposerPrompt } from './submitComposerPrompt';

const noop = () => undefined;

const SAMPLE_ARTIFACT: ArtifactRecord = {
  id: 'art-lib-1',
  title: 'Architecture notes',
  kind: 'doc',
  ext: '.md',
  mimeType: 'text/markdown',
  sizeBytes: 64,
  previewText: 'Key architecture decisions',
  currentVersion: 3,
  tags: [],
  archived: false,
  createdAt: 1000,
  updatedAt: 2000,
};

test('missing Library attachment aborts send, marks chip error, and preserves the draft', async () => {
  const actions: Action[] = [];
  const commands: ClientCommand[] = [];
  let cleared = false;
  let resetCalled = false;
  let markedErrors: ReadonlyMap<string, string> | null = null;
  const settled = { whenReady: async () => [], clearReady: noop };
  const listeners = new Set<(event: ServerEvent) => void>();

  const originalSend = bridge.send.bind(bridge);
  const originalSubscribe = bridge.subscribe.bind(bridge);
  bridge.subscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  bridge.send = (command: ClientCommand): void => {
    commands.push(command);
    if (command.type === 'library.artifact.resolve') {
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({
            type: 'library.artifact.resolve.result',
            requestId: command.requestId,
            results: [
              {
                artifactId: SAMPLE_ARTIFACT.id,
                version: 2,
                ok: false,
                reason: 'file_missing',
                message: 'The file for "Architecture notes" (v2) is missing from Library storage.',
              },
            ],
          });
        }
      });
    }
  };
  try {
    await submitComposerPrompt({
      mode: 'queue',
      signal: undefined,
      runtimeReady: true,
      provider: 'droid',
      harnessCommands: [],
      draft: {
        input: 'Keep my draft text intact',
        pastedTexts: [],
        visualizeSelected: false,
        activeSkills: [],
        invocableSkills: [],
        revision: () => 1,
        clearTextAndHistory: noop,
        clearPastedTexts: noop,
        resetHistory: noop,
        reset: () => {
          resetCalled = true;
        },
      },
      attachments: {
        intakeSequence: () => 0,
        stagedFiles: () => [],
        images: settled,
        documents: settled,
        canvasImages: { assetIdsFor: async () => [], remove: noop },
        libraryArtifacts: {
          items: [{ artifact: SAMPLE_ARTIFACT, version: 2 }],
          clearSent: () => {
            cleared = true;
          },
          markMissing: (errors) => {
            markedErrors = errors;
          },
        },
        closeViewers: noop,
      },
      references: {
        sideChatReplies: [],
        canvasKey: null,
        canvasContext: () => undefined,
        compose: (prompt) => prompt,
        queued: {},
        transcript: {},
        detach: noop,
      },
      destination: {
        appSessionId: 'session-1',
        workingDirectory: null,
        isLive: false,
      },
      turnStarting: { start: noop, stop: noop, armTimeout: noop, trackPending: noop },
      commands: {
        openUsage: noop,
        runFastCommand: () => false,
        openFeedback: noop,
        openSideChat: () => false,
      },
      dispatch: (action) => actions.push(action),
      getState: () => ({ draftChat: null, activeAppSessionId: 'session-1', promptQueue: {} }),
    });
  } finally {
    bridge.send = originalSend;
    bridge.subscribe = originalSubscribe;
  }

  assert.equal(
    commands.some((c) => c.type === 'session.send'),
    false,
  );
  assert.equal(actions.length, 0);
  assert.equal(cleared, false);
  assert.equal(resetCalled, false);
  assert.equal(markedErrors?.get(SAMPLE_ARTIFACT.id)?.includes('missing'), true);
});

test('a first message keeps the Canvas its draft was on when it was sent', async (t) => {
  t.mock.method(bridge, 'send', noop);
  let draftChat: AppState['draftChat'] = { cwd: null, canvas: { canvasId: 'canvas-sent' } };
  const actions: Action[] = [];
  const settled = { whenReady: async () => [], clearReady: noop };
  await submitComposerPrompt({
    mode: 'queue',
    signal: undefined,
    runtimeReady: true,
    provider: 'droid',
    harnessCommands: [],
    draft: {
      input: 'Make it calmer',
      pastedTexts: [],
      visualizeSelected: false,
      activeSkills: [],
      invocableSkills: [],
      revision: () => 1,
      clearTextAndHistory: noop,
      clearPastedTexts: noop,
      resetHistory: noop,
      reset: noop,
    },
    attachments: {
      intakeSequence: () => 0,
      stagedFiles: () => [],
      images: settled,
      documents: settled,
      canvasImages: {
        // The user opens another draft while this one settles.
        assetIdsFor: async () => {
          draftChat = { cwd: null, canvas: { canvasId: 'canvas-opened-later' } };
          return [];
        },
        remove: noop,
      },
      closeViewers: noop,
    },
    references: {
      sideChatReplies: [],
      canvasKey: null,
      canvasContext: () => undefined,
      compose: (prompt) => prompt,
      queued: {},
      transcript: {},
      detach: noop,
    },
    destination: {
      appSessionId: null,
      originHoldId: null,
      options: {
        cwd: '',
        mode: { kind: 'chat', interactionMode: 'auto' },
        compactionModel: 'current-model',
        compactionSettingsInput: { compactionTokenLimitPerModel: {} },
        draftAutonomy: 'high',
        draftProvider: 'droid',
        draftModelSettings: {},
        prepareDraftCwd: async () => ({ ok: true, path: '' }),
      },
    },
    turnStarting: { start: noop, stop: noop, armTimeout: noop, trackPending: noop },
    commands: {
      openUsage: noop,
      runFastCommand: () => false,
      openFeedback: noop,
      openSideChat: () => false,
    },
    dispatch: (action) => actions.push(action),
    getState: () => ({ draftChat, activeAppSessionId: null, promptQueue: {} }),
  });
  const pending = actions.find((action) => action.type === 'SET_PENDING_COMPOSE');
  assert.equal(pending?.canvas?.canvasId, 'canvas-sent');
});

test('a stopped, failed or replaced chat cannot send a late attachment or clear a retry', async (t) => {
  const commands: ClientCommand[] = [];
  t.mock.method(bridge, 'send', (command: ClientCommand) => commands.push(command));
  const actions: Action[] = [];
  const preparations = createPromptPreparations();
  const state = { listConfirmedSessionIds: ['chat'] };
  const session = sessionSummary('chat', { phase: 'running', streaming: true });
  const image = { id: 'image', path: '/tmp/icon @2x.png', sequence: 1 };
  const cleared: string[] = [];
  function submit(input: string, ready: Promise<(typeof image)[]>, isLive: boolean) {
    const preparation = preparations.start(session);
    return submitComposerPrompt({
      mode: 'queue',
      signal: preparation.signal,
      runtimeReady: true,
      provider: 'droid',
      harnessCommands: [],
      draft: {
        input,
        isTyped: true,
        pastedTexts: [],
        visualizeSelected: false,
        activeSkills: [],
        invocableSkills: [],
        revision: () => 1,
        clearTextAndHistory: noop,
        clearPastedTexts: noop,
        resetHistory: noop,
        reset: () => cleared.push(input),
      },
      attachments: {
        intakeSequence: () => 1,
        stagedFiles: () => [],
        images: { whenReady: () => ready, clearReady: noop },
        documents: { whenReady: async () => [], clearReady: noop },
        canvasImages: { assetIdsFor: async () => [], remove: noop },
        closeViewers: noop,
      },
      references: {
        sideChatReplies: [],
        canvasKey: null,
        canvasContext: () => undefined,
        compose: (text) => text,
        queued: {},
        transcript: {},
        detach: noop,
      },
      destination: { appSessionId: 'chat', workingDirectory: null, isLive },
      turnStarting: { start: noop, stop: noop, armTimeout: noop, trackPending: noop },
      commands: {
        openUsage: noop,
        runFastCommand: () => false,
        openFeedback: noop,
        openSideChat: () => false,
      },
      dispatch: (action) => actions.push(action),
      getState: () => ({ draftChat: null, activeAppSessionId: 'chat', promptQueue: {} }),
    }).finally(preparation.finish);
  }

  const files = Promise.withResolvers<(typeof image)[]>();
  const stopped = submit('stopped', Promise.resolve([image]), true);
  preparations.cancel('chat');
  await stopped;
  const failed = submit('failed', Promise.resolve([image]), false);
  preparations.observe({ type: 'SESSION_ERROR', appSessionId: 'chat', message: 'failed' }, state);
  await failed;
  const remote = submit('remote stop', Promise.resolve([image]), true);
  preparations.observe({ type: 'SESSION_UPDATED', session: sessionSummary('chat') }, state);
  await remote;
  const archived = submit('archived', Promise.resolve([image]), false);
  preparations.observe(
    { type: 'chats.organization', imported: true, chats: { chat: { archivedAt: 2 } } },
    state,
  );
  await archived;
  const recreated = submit('recreated', Promise.resolve([image]), false);
  preparations.observe(
    { type: 'SESSION_CREATED', clientRef: 'resume:chat', session: { ...session, createdAt: 2 } },
    state,
  );
  await recreated;
  const replaced = submit('replaced', files.promise, true);
  preparations.observe(
    {
      type: 'SESSION_UPDATED',
      session: sessionSummary('chat', { createdAt: 2 }),
    },
    state,
  );
  const retry = submit('retry', files.promise, false);
  preparations.observe({ type: 'SESSION_ERROR', appSessionId: 'other', message: 'failed' }, state);
  preparations.observe(
    { type: 'SESSION_CREATED', clientRef: 'resume:chat', session: sessionSummary('chat') },
    state,
  );
  files.resolve([image]);
  await Promise.all([replaced, retry]);
  assert.deepEqual(cleared, ['retry']);
  assert.deepEqual(
    actions.map((a) => a.type),
    ['SESSION_TRANSCRIPT'],
  );
  assert.deepEqual(
    commands.filter((c) => c.type === 'session.send').map((c) => c.text),
    ['retry\n\n@/tmp/icon @2x.png'],
  );
});
