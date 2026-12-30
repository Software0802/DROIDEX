import assert from 'node:assert/strict';
import test from 'node:test';
import { organized } from '../test/chatOrganization';
import type { SkillInfo } from '@droidex/protocol';
import { activeDraftTileId } from '../features/tabs/tabNavigation';
import type { ComposerDraft, ComposerDraftPatch } from '../features/composer-drafts/composerDrafts';
import { settleComposerDraftLifecycle } from '../features/composer-drafts/composerDraftLifecycle';
import { sessionSummary } from '../test/sessionSummary';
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

function sendCompose(clientRef: string): Action[] {
  return [
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: clientRef },
    {
      type: 'SET_PENDING_COMPOSE',
      clientRef,
      text: 'hi',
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

test('a draft waits for its new chat to come back, and archive keeps a chat draft', () => {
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
  assert.equal(state.composerDrafts[`draft:${tileId}`]?.text, 'tile draft');
  assert.equal(state.composerDrafts['chat:a']?.text, 'chat draft');
  const back = reducer(state, { type: 'START_CHAT', cwd: '', executionMode: 'local' });
  assert.equal(activeDraftTileId(back), tileId);

  const archived = reducer(state, organized(state, 'a', { archivedAt: 1 }));
  assert.equal(archived.composerDrafts['chat:a']?.text, 'chat draft');
  const deleted = reducer(state, organized(state, 'a', { deletedAt: 1 }));
  assert.equal(deleted.composerDrafts['chat:a'], undefined);
});

test('a new chat opened elsewhere picks up a left draft once, and a closed tab keeps its own', () => {
  const run = (from: AppState, ...actions: Action[]) => actions.reduce(reducer, from);
  const shownDraft = (state: AppState) =>
    state.composerDrafts[`draft:${String(activeDraftTileId(state))}`]?.text;
  const written = (state: AppState, text: string) =>
    run(state, write(`draft:${String(activeDraftTileId(state))}`, { text, pastedTexts: [] }));
  const openNew: Action = { type: 'OPEN_NEW_TAB', product: 'chat' };

  const start: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  const left = run(written(start, 'left behind'), { type: 'SET_ACTIVE_SESSION', id: 'a' });
  const picked = run(left, openNew);
  assert.equal(shownDraft(picked), 'left behind');
  assert.equal(shownDraft(run(picked, openNew)), undefined);
  // The tile it was left in opens empty now, so no two tabs edit one draft.
  const [firstTab] = picked.tabStrip.tabs;
  const firstAgain = run(
    picked,
    { type: 'ACTIVATE_TAB', tabId: firstTab.id },
    { type: 'SET_ACTIVE_SESSION', id: null },
  );
  assert.equal(shownDraft(firstAgain), undefined);

  const closed = run(picked, { type: 'CLOSE_TAB', tabId: picked.tabStrip.activeTabId });
  assert.equal(shownDraft(run(closed, openNew)), undefined);
  assert.equal(shownDraft(run(closed, { type: 'REOPEN_CLOSED_TAB' })), 'left behind');
});

test('a first prompt whose chat was not created goes back to its place or the next new chat', () => {
  const run = (from: AppState, ...actions: Action[]) => actions.reduce(reducer, from);
  const prompt = { id: 'q', text: 'hi', skills: [], files: [] };
  const failed: Action = { type: 'SESSION_CREATE_FAILED', clientRef: 'c1', message: 'Sign in' };
  const start: AppState = {
    ...initialState,
    mainView: 'session',
    sessions: { a: sessionSummary('a') },
  };
  const sent = run(
    start,
    ...sendCompose('c1').map((action) =>
      action.type === 'SET_PENDING_COMPOSE' ? { ...action, prompt } : action,
    ),
  );
  const returnedTo = (state: AppState) =>
    state.composerSeeds.find((seed) => seed.prompt === prompt)?.draftTileId;

  assert.equal(returnedTo(run(sent, failed)), activeDraftTileId(start));

  const elsewhere = run(sent, { type: 'SET_ACTIVE_SESSION', id: 'a' }, failed);
  const next = run(elsewhere, { type: 'SET_ACTIVE_SESSION', id: null });
  assert.ok(activeDraftTileId(next));
  assert.equal(returnedTo(next), activeDraftTileId(next));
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
