import assert from 'node:assert/strict';
import test from 'node:test';

import type { ArtifactRecord, ClientCommand, ServerEvent } from '@droidex/protocol';
import { createPromptPreparations } from '../../hooks/promptPreparations';
import { initialState, reducer, type Action, type AppState } from '../../hooks/useStore';
import { activeDraftTileId } from '../../features/tabs/tabNavigation';
import { EMPTY_COMPOSER_DRAFT } from '../../features/composer-drafts/composerDrafts';
import { settleComposerDraftLifecycle } from '../../features/composer-drafts/composerDraftLifecycle';
import {
  stageLibraryArtifact,
  stagedLibraryArtifacts,
} from '../../features/library/stagedLibraryArtifacts';
import { draftScope } from '../../hooks/storeComposerDrafts';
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

test('a Library file added after sending follows the draft into the created chat', () => {
  const draft = reducer(initialState, { type: 'START_CHAT', cwd: '/a', executionMode: 'local' });
  const tileId = activeDraftTileId(draft);
  assert.ok(tileId);
  const key = `draft:${tileId}`;
  const held = reducer(draft, { type: 'HOLD_COMPOSE_ORIGIN', holdId: 'send' });
  const sent = reducer(held, {
    type: 'SET_PENDING_COMPOSE',
    originHoldId: 'send',
    clientRef: 'first',
    text: 'first message',
    skills: [],
    files: [],
  });
  const later = { artifact: SAMPLE_ARTIFACT, version: 2 };
  stageLibraryArtifact(key, later);
  const created = reducer(sent, {
    type: 'SESSION_CREATED',
    clientRef: 'first',
    session: sessionSummary('created'),
  });
  settleComposerDraftLifecycle(sent, created);
  assert.deepEqual(stagedLibraryArtifacts('chat:created'), [later]);
  assert.deepEqual(stagedLibraryArtifacts(key), []);
});

test('a first message keeps the Canvas its draft was on when it was sent', async (t) => {
  t.mock.method(bridge, 'send', noop);
  const start = {
    type: 'START_CHAT',
    cwd: '',
    executionMode: 'local',
    canvas: { canvasId: 'canvas-sent' },
  } satisfies Action;
  let state: AppState = reducer(initialState, start);
  const tileId = activeDraftTileId(state);
  assert.ok(tileId);
  const snapshot = {
    ...EMPTY_COMPOSER_DRAFT,
    text: 'Make it calmer',
    scope: draftScope(state.draftChat),
  };
  const actions: Action[] = [];
  const dispatch = (action: Action) => {
    actions.push(action);
    state = reducer(state, action);
  };
  const key = `draft:${tileId}` as const;
  dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ text: snapshot.text }) });
  dispatch({ type: 'HOLD_COMPOSE_ORIGIN', holdId: 'send' });
  const file = { id: 'first', name: 'first.txt', path: '/objects/first.txt', sequence: 0 };
  const pendingFiles = Promise.withResolvers<(typeof file)[]>();
  const settled = { whenReady: async () => [], clearReady: noop };
  const submit = submitComposerPrompt({
    mode: 'queue',
    signal: undefined,
    runtimeReady: true,
    provider: 'droid',
    harnessCommands: [],
    draft: {
      input: snapshot.text,
      isTyped: true,
      pastedTexts: [],
      visualizeSelected: false,
      activeSkills: [],
      invocableSkills: [],
      revision: () => 1,
      clearTextAndHistory: noop,
      clearPastedTexts: noop,
      resetHistory: noop,
      reset: () => dispatch({ type: 'COMPOSER_EDIT', key, update: () => ({ text: '' }) }),
    },
    attachments: {
      intakeSequence: () => 1,
      stagedFiles: () => [],
      images: settled,
      documents: { ...settled, whenReady: () => pendingFiles.promise },
      canvasImages: {
        assetIdsFor: async () => [],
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
      originHoldId: 'send',
      tileId,
      snapshot,
      options: {
        cwd: '',
        interactionMode: 'auto',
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
    dispatch,
    getState: () => state,
  });
  dispatch({ ...start, canvas: { canvasId: 'canvas-opened-later' } });
  const other = `draft:${activeDraftTileId(state)}` as const;
  dispatch({ type: 'COMPOSER_EDIT', key: other, update: () => ({ text: 'different board' }) });
  dispatch(start);
  const back = `draft:${activeDraftTileId(state)}` as const;
  dispatch({ type: 'COMPOSER_EDIT', key: back, update: () => ({ text: 'new work' }) });
  pendingFiles.resolve([file]);
  await submit;
  assert.equal(state.composerDrafts[back]?.text, 'new work');
  const pending = actions.find((action) => action.type === 'SET_PENDING_COMPOSE');
  assert.equal(pending?.canvas?.canvasId, 'canvas-sent');
  assert.ok(pending);
  const { clientRef } = pending;
  assert.ok(state.canvasChatRequests[clientRef]);
  dispatch({ type: 'RELEASE_COMPOSE_ORIGIN', holdId: 'send' });
  dispatch({ type: 'SESSION_CREATE_FAILED', clientRef, message: 'Sign in' });
  assert.equal(state.composerDrafts[other]?.text, 'different board');
  assert.deepEqual(state.composerDrafts[other]?.pastedFiles, []);
  assert.deepEqual(state.composerSeeds, []);
  dispatch({ type: 'OPEN_NEW_TAB', product: 'chat' });
  assert.equal(state.composerDrafts[`draft:${activeDraftTileId(state)}`], undefined);
  dispatch(start);
  assert.equal(activeDraftTileId(state), tileId);
  assert.equal(state.composerDrafts[`draft:${tileId}`]?.text, snapshot.text);
  assert.deepEqual(state.composerDrafts[`draft:${tileId}`]?.pastedFiles, [file]);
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
