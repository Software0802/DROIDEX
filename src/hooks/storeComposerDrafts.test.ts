import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { organized } from '../test/chatOrganization';
import type { SkillInfo } from '@droidex/protocol';
import { activeDraftTileId } from '../features/tabs/tabNavigation';
import { loadTabStrip } from '../features/tabs/tabStorage';
import type { ComposerDraft, ComposerDraftPatch } from '../features/composer-drafts/composerDrafts';
import { settleComposerDraftLifecycle } from '../features/composer-drafts/composerDraftLifecycle';
import {
  bootComposerDrafts,
  startComposerDrafts,
} from '../features/composer-drafts/composerDraftBoot';
import { loadComposerDrafts } from '../features/composer-drafts/composerDraftStorage';
import {
  flushComposerDrafts,
  saveComposerDrafts,
  saveComposerDraftsNow,
} from '../features/composer-drafts/composerDraftWriter';
import { withLocalStorageMap } from '../test/localStorage';
import { sessionSummary } from '../test/sessionSummary';
import { draftScope, type FirstPromptDraft } from './storeComposerDrafts';
import { createPromptPreparations } from './promptPreparations';
import { persistStoreChanges } from './storePersistence';
import { initialState, reducer, type Action, type AppState } from './useStore';

const skill: SkillInfo = {
  provider: 'droid',
  kind: 'skill',
  name: 'review',
  description: 'Review the change',
  execution: 'harness',
  location: 'project',
  filePath: '/repo/skills/review/SKILL.md',
};

function write(key: string, patch: ComposerDraftPatch): Action {
  return { type: 'COMPOSER_EDIT', key: key as `chat:${string}`, update: () => patch };
}

function image(id: string, sequence = 0) {
  return { id, path: `/objects/${id}.png`, sequence };
}

function file(id: string, sequence = 1) {
  return { id, path: `/objects/${id}.txt`, name: `${id}.txt`, sequence };
}

function draft(patch: Partial<ComposerDraft>): ComposerDraft {
  return {
    text: '',
    pastedTexts: [],
    attachedFiles: [],
    images: [],
    pastedFiles: [],
    activeSkills: [],
    visualizeSelected: false,
    nextSequence: 0,
    ...patch,
  };
}

test('composer drafts are isolated by chat and by draft tile', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = {
    ...initialState,
    sessions: { a: sessionSummary('a'), b: sessionSummary('b') },
  };
  state = reducer(state, {
    type: 'COMPOSER_EDIT',
    key: 'chat:a',
    update: () => ({
      text: 'draft for a',
      images: [image('a-image')],
      pastedFiles: [file('a-file')],
      activeSkills: [skill],
      visualizeSelected: true,
    }),
  });
  state = reducer(state, write('chat:b', { text: 'draft for b' }));
  state = reducer(state, write(`draft:${tileId}`, { text: 'unsent draft' }));
  state = reducer(state, write('chat:b', { text: 'edited b', visualizeSelected: true }));

  assert.equal(state.composerDrafts['chat:a']?.text, 'draft for a');
  assert.deepEqual(state.composerDrafts['chat:a']?.activeSkills, [skill]);
  assert.equal(state.composerDrafts['chat:a']?.visualizeSelected, true);
  assert.equal(state.composerDrafts['chat:b']?.text, 'edited b');
  assert.equal(state.composerDrafts['chat:b']?.images.length, 0);
  assert.equal(state.composerDrafts[`draft:${tileId}`]?.text, 'unsent draft');
});

function sendCompose(clientRef: string, recovery?: FirstPromptDraft): Action[] {
  return [
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: clientRef },
    {
      type: 'SET_PENDING_COMPOSE',
      clientRef,
      text: recovery?.draft.text ?? 'hi',
      recovery,
      skills: [],
      files: [],
      originHoldId: clientRef,
    },
    { type: 'RELEASE_COMPOSE_ORIGIN', holdId: clientRef },
  ];
}

test('a draft follows its tile to the created chat, and a new chat then mints a fresh tile', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = { ...initialState, mainView: 'session' };
  state = reducer(
    state,
    write(`draft:${tileId}`, { text: 'promoted', images: [image('late', 4)], nextSequence: 5 }),
  );
  const before = state.composerDrafts[`draft:${tileId}`];
  for (const action of sendCompose('c1')) state = reducer(state, action);
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c1',
    session: sessionSummary('created'),
  });
  assert.equal(state.composerDraftAliases[`draft:${tileId}`], 'chat:created');
  assert.equal(state.composerDrafts['chat:created'], before);

  state = reducer(state, write(`draft:${tileId}`, { text: 'settled after promotion' }));
  assert.equal(state.composerDrafts[`draft:${tileId}`], undefined);

  state = reducer(state, { type: 'START_CHAT', cwd: '/workspace', executionMode: 'worktree' });
  const nextTileId = activeDraftTileId(state);
  assert.ok(nextTileId);
  assert.notEqual(nextTileId, tileId);
  state = reducer(state, write(`draft:${nextTileId}`, { text: 'next draft' }));

  assert.equal(state.composerDrafts[`draft:${nextTileId}`]?.text, 'next draft');
  assert.equal(state.composerDrafts['chat:created']?.text, 'settled after promotion');

  state = reducer(state, write('chat:created', { text: '', images: [] }));
  assert.equal(state.composerDrafts['chat:created']?.text, '');
  assert.equal(state.composerDrafts['chat:created']?.images.length, 0);
});

test('returning a promoted split tile to a new chat mints a fresh tile id', () => {
  let state: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  state = reducer(state, {
    type: 'SPLIT_TILE',
    targetTileId: null,
    edge: 'right',
    appSessionId: null,
  });
  const tileId = activeDraftTileId(state);
  assert.ok(tileId);
  state = reducer(state, write(`draft:${tileId}`, { text: 'promoted draft' }));
  for (const action of sendCompose('c3')) state = reducer(state, action);
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c3',
    session: sessionSummary('created'),
  });
  assert.equal(state.composerDraftAliases[`draft:${tileId}`], 'chat:created');

  state = reducer(state, { type: 'START_CHAT', cwd: '/workspace', executionMode: 'worktree' });
  const nextTileId = activeDraftTileId(state);
  assert.ok(nextTileId);
  assert.notEqual(nextTileId, tileId);
  state = reducer(state, write(`draft:${nextTileId}`, { text: 'next draft' }));

  assert.equal(state.composerDrafts[`draft:${nextTileId}`]?.text, 'next draft');
  assert.equal(state.composerDrafts['chat:created']?.text, 'promoted draft');
});

test('a chat promoted into its own tab does not alias the draft tile it leaves behind', () => {
  let state: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
    // A design never shares a tab, so it leaves the split tile it was sent from.
    chatMetadata: { design: { design: true } },
  };
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  state = reducer(state, {
    type: 'SPLIT_TILE',
    targetTileId: null,
    edge: 'right',
    appSessionId: null,
  });
  const tileId = activeDraftTileId(state);
  assert.ok(tileId);
  state = reducer(state, write(`draft:${tileId}`, { text: 'design draft' }));
  for (const action of sendCompose('c2')) state = reducer(state, action);
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'c2',
    session: { ...sessionSummary('design'), sessionPurpose: 'design' },
  });

  assert.equal(state.composerDraftAliases[`draft:${tileId}`], undefined);
  assert.equal(state.composerDrafts['chat:design'], undefined);
});

test('leaving a new chat keeps its draft, while archive keeps a chat draft', () => {
  const tileId = activeDraftTileId({ ...initialState, mainView: 'session' });
  assert.ok(tileId);
  let state: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  state = reducer(state, write(`draft:${tileId}`, { text: 'tile draft' }));
  state = reducer(state, write('chat:a', { text: 'chat draft' }));
  state = reducer(state, { type: 'OPEN_AUTOMATIONS' });
  const back = reducer(state, { type: 'START_CHAT', cwd: '', executionMode: 'local' });
  assert.equal(activeDraftTileId(back), tileId);
  assert.equal(back.composerDrafts[`draft:${tileId}`]?.text, 'tile draft');
  assert.equal(state.composerDrafts['chat:a']?.text, 'chat draft');

  const archived = reducer(state, organized(state, 'a', { archivedAt: 1 }));
  assert.equal(archived.composerDrafts['chat:a']?.text, 'chat draft');
  const deleted = reducer(state, organized(state, 'a', { deletedAt: 1 }));
  assert.equal(deleted.composerDrafts['chat:a'], undefined);
});

function draftKey(state: AppState) {
  const id = activeDraftTileId(state);
  assert.ok(id);
  return `draft:${id}` as const;
}

// Tabs are saved only by a window that is not embedded in another copy of the app.
function topLevelWindow(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const page = new EventTarget();
  Object.assign(page, { localStorage, self: page, top: page });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return page;
}

const newTab: Action = { type: 'OPEN_NEW_TAB', product: 'chat' };
const start: Action = { type: 'START_CHAT', cwd: '/a', executionMode: 'local' };

test('opening a notification before drafts load leaves the original workspace draft reachable', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = new Map<string, string>();
  withLocalStorageMap(storage, () => {
    topLevelWindow(t);
    let state = reducer({ ...initialState, sessions: { b: sessionSummary('b') } }, start);
    function dispatch(action: Action) {
      const previous = state;
      state = reducer(state, action);
      persistStoreChanges(previous, state);
    }
    const key = draftKey(state);
    const saved = {
      [key]: draft({ text: 'saved', images: [image('one')], scope: draftScope(state.draftChat) }),
      'chat:b': draft({ text: 'old', images: [image('two')] }),
    };
    saveComposerDraftsNow(saved);
    dispatch({ type: 'SET_ACTIVE_SESSION', id: 'b' });
    saveComposerDrafts(state.composerDrafts);
    t.mock.timers.tick(500);
    flushComposerDrafts(state.composerDrafts);
    assert.deepEqual(loadComposerDrafts(), saved);
    assert.equal(
      loadTabStrip().tabs.some(({ tileId }) => `draft:${tileId}` === key),
      false,
    );

    dispatch(write('chat:b', { text: 'new' }));
    bootComposerDrafts(state, (merge) => dispatch({ type: 'COMPOSER_HYDRATE', merge }));
    saveComposerDrafts(state.composerDrafts);
    t.mock.timers.tick(500);
    assert.deepEqual(loadComposerDrafts()['chat:b'], { ...saved['chat:b'], text: 'new' });

    state = reducer(state, start);
    assert.equal(draftKey(state), key);
    assert.equal(state.composerDrafts[key]?.text, 'saved');
    assert.deepEqual(state.composerDrafts[key]?.images, [image('one')]);
  });
});

test('leaving a restored draft before it loads and quitting keeps it for the next launch', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = new Map<string, string>();
  withLocalStorageMap(storage, () => {
    const page = topLevelWindow(t);
    let state = reducer({ ...initialState, sessions: { b: sessionSummary('b') } }, start);
    const listeners = new Set<() => void>();
    function dispatch(action: Action) {
      const previous = state;
      state = reducer(state, action);
      persistStoreChanges(previous, state);
      for (const listener of listeners) listener();
    }
    const stop = startComposerDrafts({
      getState: () => state,
      dispatch,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      preparations: createPromptPreparations(),
    });
    const key = draftKey(state);
    const scope = draftScope(state.draftChat);
    dispatch(write(key, { text: 'typed', images: [image('one')] }));
    t.mock.timers.tick(250);
    assert.equal(loadComposerDrafts()[key]?.scope, scope);
    dispatch(write(key, { text: 'typed last' }));
    page.dispatchEvent(new Event('pagehide'));
    const saved = loadComposerDrafts();
    assert.deepEqual(saved[key], draft({ text: 'typed last', images: [image('one')], scope }));
    stop();

    // This launch ends before the draft module loads, so only the tabs are saved.
    state = { ...state, composerDrafts: {} };
    dispatch({ type: 'SET_ACTIVE_SESSION', id: 'b' });
    assert.deepEqual(loadComposerDrafts(), saved);

    state = { ...initialState, tabStrip: loadTabStrip(), composerDrafts: loadComposerDrafts() };
    const other = reducer(state, { ...start, cwd: '/b' });
    assert.notEqual(draftKey(other), key);
    state = reducer(state, start);
    assert.equal(draftKey(state), key);
    assert.equal(state.composerDrafts[key]?.text, 'typed last');
  });
});

test('reopening a chat cannot reclaim the draft now being edited in another tab', () => {
  let state = reducer(
    { ...initialState, sessions: { a: sessionSummary('a', { cwd: '/a' }) } },
    start,
  );
  const first = draftKey(state);
  state = reducer(state, write(first, { text: 'left', images: [image('one')] }));
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  const chat = state.tabStrip.activeTabId;
  state = reducer(state, { type: 'CLOSE_TAB', tabId: chat });
  assert.equal(draftKey(state), first);
  state = reducer(state, { type: 'REOPEN_CLOSED_TAB' });
  state = reducer(state, start);
  const second = draftKey(state);
  assert.notEqual(second, first);
  assert.equal(state.composerDrafts[second], undefined);
  state = reducer(state, write(second, { pastedFiles: [file('two')] }));
  state = reducer(state, { type: 'CLOSE_TAB', tabId: state.tabStrip.activeTabId });
  assert.equal(draftKey(state), first);
  assert.deepEqual(state.composerDrafts[first]?.images, [image('one')]);
  assert.equal(state.composerDrafts[first]?.text, 'left');
  const empty = reducer(state, newTab);
  assert.equal(empty.composerDrafts[draftKey(empty)], undefined);
  state = reducer(state, { type: 'REOPEN_CLOSED_TAB' });
  assert.equal(draftKey(state), second);
  assert.deepEqual(state.composerDrafts[second]?.pastedFiles, [file('two')]);
});

test('a workspace, a PR prompt and each design have separate drafts in the same tab', () => {
  let state = reducer(initialState, start);
  const a = draftKey(state);
  state = reducer(state, write(a, { text: 'private', images: [image('a')] }));
  state = reducer(state, { type: 'SET_DRAFT_WORKSPACE', cwd: '/b', executionMode: 'local' });
  const b = draftKey(state);
  assert.equal(state.composerDrafts[b], undefined);
  state = reducer(state, write(b, { text: 'other', pastedFiles: [file('b')] }));
  state = reducer(state, { type: 'OPEN_PULL_REQUESTS' });
  state = reducer(state, { ...start, cwd: '/b', initialPrompt: 'Review this PR' });
  const pr = draftKey(state);
  assert.equal(state.composerDrafts[pr]?.text, 'Review this PR');
  assert.deepEqual(state.composerDrafts[pr]?.pastedFiles, []);
  assert.equal(state.composerDrafts[b]?.text, 'other');
  state = reducer(state, { type: 'OPEN_AUTOMATIONS' });
  state = reducer(state, { ...start, canvas: { canvasId: null } });
  const design = draftKey(state);
  assert.equal(state.composerDrafts[design], undefined);
  state = reducer(state, write(design, { text: 'mockup' }));
  state = reducer(state, { ...start, canvas: { canvasId: 'board' } });
  assert.equal(state.composerDrafts[draftKey(state)], undefined);
  state = reducer(state, { type: 'SET_DRAFT_PRODUCT', mode: 'chat' });
  assert.equal(draftKey(state), a);
  assert.deepEqual(state.composerDrafts[a]?.images, [image('a')]);
  assert.equal(state.composerDrafts[a]?.text, 'private');
  state = reducer(state, { type: 'SET_DRAFT_PRODUCT', mode: 'design' });
  assert.equal(draftKey(state), design);
});

test('a failed first prompt only restores its own draft, including after closing or editing it', () => {
  const original = reducer(initialState, start);
  const tileId = activeDraftTileId(original);
  assert.ok(tileId);
  const key = draftKey(original);
  const prompt = draft({
    text: 'first',
    images: [image('one')],
    pastedFiles: [file('note')],
    activeSkills: [skill],
    scope: draftScope(original.draftChat),
  });
  const sent = sendCompose('c1', { tileId, draft: prompt, artifacts: [] }).reduce(
    reducer,
    original,
  );
  const failure = {
    type: 'SESSION_CREATE_FAILED',
    clientRef: 'c1',
    message: 'Sign in',
  } satisfies Action;
  const returned = reducer(sent, failure);
  assert.deepEqual(returned.composerDrafts[key], prompt);
  assert.deepEqual(reducer(returned, failure).returnedAttachments, [
    { key, paths: ['/objects/one.png', '/objects/note.txt'], artifacts: [] },
  ]);

  const other = reducer(sent, newTab);
  const newer = { text: 'second', images: [image('two')] };
  const second = draftKey(other);
  const writing = reducer(other, write(second, newer));
  const closed = reducer(writing, { type: 'CLOSE_TAB', tabId: original.tabStrip.activeTabId });
  const failed = reducer(closed, failure);
  assert.equal(draftKey(failed), second);
  assert.equal(failed.composerDrafts[second], writing.composerDrafts[second]);
  const reopened = reducer(failed, { type: 'REOPEN_CLOSED_TAB' });
  assert.equal(draftKey(reopened), key);
  assert.deepEqual(reopened.composerDrafts[key], prompt);

  for (const edit of [newer, { pastedFiles: [file('later')] }]) {
    const edited = reducer(sent, write(key, edit));
    const back = reducer(edited, failure);
    assert.equal(back.composerDrafts[key], edited.composerDrafts[key]);
    const separate = reducer(back, newTab);
    assert.notEqual(draftKey(separate), key);
    assert.deepEqual(separate.composerDrafts[draftKey(separate)], prompt);
  }
});

test('a Library-only return keeps its own draft through other actions in the same batch', () => {
  const original = reducer(initialState, start);
  const tileId = activeDraftTileId(original);
  assert.ok(tileId);
  const key = draftKey(original);
  const scope = draftScope(original.draftChat);
  const library: FirstPromptDraft = {
    tileId,
    draft: draft({ scope }),
    artifacts: [
      {
        artifact: {
          id: 'doc',
          title: 'Notes',
          kind: 'doc',
          mimeType: 'text/plain',
          ext: '.txt',
          sizeBytes: 1,
          authorKind: 'user',
          tags: [],
          previewText: 'x',
          versionCount: 1,
          currentVersion: 1,
          pinned: false,
          archived: false,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    ],
  };
  const sent = sendCompose('one', library).reduce(reducer, original);
  const fail = (clientRef: string): Action => ({
    type: 'SESSION_CREATE_FAILED',
    clientRef,
    message: 'Offline',
  });
  const away = { ...start, cwd: '/other' };
  const second = { tileId, draft: draft({ scope, text: 'second' }), artifacts: [] };
  const both = sendCompose('two', second).reduce(reducer, sent);
  const failed = reducer(both, { type: 'BATCH', actions: [away, fail('one'), fail('two')] });
  assert.deepEqual(failed.returnedAttachments, [{ key, paths: [], artifacts: library.artifacts }]);
  assert.deepEqual(failed.composerDrafts[key], library.draft);
  const back = reducer(failed, start);
  assert.deepEqual(back.composerDrafts[draftKey(back)], second.draft);
  assert.equal(draftKey(reducer(back, newTab)), key);

  const left = reducer(sent, { type: 'BATCH', actions: [fail('one'), away] });
  assert.equal(draftKey(reducer(left, start)), key);
  const closed = reducer(reducer(sent, newTab), {
    type: 'BATCH',
    actions: [fail('one'), { type: 'CLOSE_TAB', tabId: original.tabStrip.activeTabId }],
  });
  assert.equal(draftKey(reducer(closed, { type: 'REOPEN_CLOSED_TAB' })), key);
});

test('scoped session lists never prune drafts; complete catalogs prune confirmed-gone chats', () => {
  const withDraft: AppState = {
    ...initialState,
    sessions: { gone: sessionSummary('gone'), kept: sessionSummary('kept') },
    listConfirmedSessionIds: null,
    composerDrafts: {
      'chat:gone': draft({ text: 'keep until catalog' }),
      'chat:kept': draft({ text: 'kept' }),
    },
  };
  const scoped = reducer(withDraft, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
  });
  assert.equal(scoped.composerDrafts['chat:gone']?.text, 'keep until catalog');

  const disconnected = reducer(scoped, { type: 'SET_CONNECTION', status: 'error' });
  assert.equal(disconnected.composerDrafts['chat:gone']?.text, 'keep until catalog');

  const catalog = reducer(scoped, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    catalogComplete: true,
  });
  assert.equal(catalog.composerDrafts['chat:gone'], undefined);
  assert.equal(catalog.composerDrafts['chat:kept']?.text, 'kept');
});

test('a locally created chat survives a complete catalog that raced its creation', () => {
  let state = reducer(initialState, {
    type: 'SESSION_CREATED',
    clientRef: 'other-window',
    session: sessionSummary('racing'),
  });
  state = reducer(state, write('chat:racing', { text: 'post-submit draft' }));

  const staleCatalog = reducer(state, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    catalogComplete: true,
  });
  assert.equal(staleCatalog.composerDrafts['chat:racing']?.text, 'post-submit draft');
  assert.equal(staleCatalog.sessions.racing?.appSessionId, 'racing');

  const seenCatalog = reducer(staleCatalog, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept'), sessionSummary('racing')],
    catalogComplete: true,
  });
  const goneCatalog = reducer(seenCatalog, {
    type: 'SESSION_LIST',
    sessions: [sessionSummary('kept')],
    catalogComplete: true,
  });
  assert.equal(goneCatalog.composerDrafts['chat:racing'], undefined);
});

test('draft cleanup discards every removed item once, including shared paths', (t) => {
  const images: string[] = [];
  const files: string[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      droidex: {
        discardImage: async (path: string) => {
          images.push(path);
        },
        discardAttachment: async (path: string) => {
          files.push(path);
        },
      },
    },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const kept = draft({
    text: 'kept',
    images: [{ id: 'kept-image', path: '/objects/shared.png', sequence: 0 }],
    pastedFiles: [
      { id: 'kept-file', path: '/objects/shared.txt', name: 'shared.txt', sequence: 1 },
    ],
  });
  const removed = draft({
    text: 'removed',
    images: [
      { id: 'shared-image', path: '/objects/shared.png', sequence: 0 },
      { id: 'orphan-image', path: '/objects/orphan.png', sequence: 1 },
    ],
    pastedFiles: [
      { id: 'shared-file', path: '/objects/shared.txt', name: 'shared.txt', sequence: 2 },
      { id: 'orphan-file', path: '/objects/orphan.txt', name: 'orphan.txt', sequence: 3 },
    ],
  });
  settleComposerDraftLifecycle(
    { ...initialState, composerDrafts: { 'chat:gone': removed, 'chat:kept': kept } },
    { ...initialState, composerDrafts: { 'chat:kept': kept } },
  );

  assert.deepEqual(images, ['/objects/shared.png', '/objects/orphan.png']);
  assert.deepEqual(files, ['/objects/shared.txt', '/objects/orphan.txt']);
});
