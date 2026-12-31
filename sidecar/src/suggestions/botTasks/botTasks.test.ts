import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  canonicalPrUrl,
  type Automation,
  type BotSuggestedTask,
  type SessionSummary,
} from '@droidex/protocol';
import { SuggestedTasks } from '../tasks/SuggestedTasks.js';
import { BotTasks, type BotTasksHost } from './BotTasks.js';

type Checks = 'SUCCESS' | 'FAILURE';

const rollup = (state: Checks) => ({ statusCheckRollup: { state } });
const urlOf = (number: number) => `https://github.com/Acme/shop/pull/${String(number)}`;

/** What `gh` answers for a repository, with the default branch's commits newest first. */
function github(main: Checks[], failing: number[], passing: number[] = []): string {
  const pullRequest = (state: Checks) => (number: number) => ({
    number,
    title: `Change ${String(number)}`,
    url: urlOf(number),
    isDraft: false,
    mergeable: 'MERGEABLE',
    reviewDecision: 'APPROVED',
    updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1_000).toISOString(),
    viewerDidAuthor: true,
    author: { login: 'me' },
    reviewRequests: { nodes: [] },
    reviewThreads: { nodes: [] },
    commits: { nodes: [{ commit: rollup(state) }] },
  });
  const commits = main.map((state, index) => ({
    oid: `commit-${String(main.length - index)}`,
    url: `https://github.com/Acme/shop/commit/${String(main.length - index)}`,
    messageHeadline: `Commit ${String(main.length - index)}`,
    ...rollup(state),
    parents: { nodes: [{ oid: `commit-${String(main.length - index - 1)}` }] },
  }));
  return JSON.stringify({
    data: {
      viewer: { login: 'me' },
      repository: {
        nameWithOwner: 'acme/shop',
        viewerPermission: 'WRITE',
        defaultBranchRef: { name: 'main', target: { history: { nodes: commits } } },
        pullRequests: {
          nodes: [...failing.map(pullRequest('FAILURE')), ...passing.map(pullRequest('SUCCESS'))],
        },
      },
    },
  });
}

function finder(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'droidex-bot-tasks-')));
  process.env.DROIDEX_USER_DATA_DIR = profile;
  const shop = join(profile, 'shop');
  mkdirSync(shop);
  execFileSync('git', ['init', '-q', shop]);
  execFileSync('git', ['-C', shop, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git']);
  const chat = {
    appSessionId: 'chat',
    title: 'Prices',
    cwd: shop,
    updatedAt: Date.now(),
  } as SessionSummary;
  const state = {
    onGitHub: github(['SUCCESS'], []) as string | null,
    automations: [] as Automation[],
    shown: [] as BotSuggestedTask[],
  };
  const host: BotTasksHost = {
    emit: (event) => {
      if (event.type === 'suggestions.botTasks') state.shown = event.tasks;
    },
    wants: () => true,
    chats: () => [chat],
    organization: () => undefined,
    isOwnChat: () => true,
    pullRequests: () => [],
    automations: () => Promise.resolve(state.automations),
  };
  const suggested: SuggestedTasks = new SuggestedTasks({
    ...host,
    history: () => ({}),
    whenHistoryKnown: () => Promise.resolve(),
    // A chat named after a Bot is one of its own.
    chat: (id) =>
      id.startsWith('bot-')
        ? ({ ...chat, appSessionId: id, botTools: 'home-0' } as SessionSummary)
        : chat,
    liveSessionFile: () => undefined,
    changed: () => {
      tasks.publish();
    },
  });
  const tasks = new BotTasks(host, suggested, (args) => {
    if (args.some((arg) => arg.includes('vulnerabilityAlerts')))
      return Promise.reject(new Error('Alerts are off.'));
    return state.onGitHub ? Promise.resolve(state.onGitHub) : Promise.reject(new Error('offline'));
  });
  t.after(() => {
    suggested.close();
    delete process.env.DROIDEX_USER_DATA_DIR;
    rmSync(profile, { recursive: true, force: true });
  });
  return {
    state,
    tasks,
    suggested,
    shop,
    /** What shows after another look, with GitHub as given. Null is a GitHub out of reach. */
    look: async (onGitHub: string | null) => {
      state.onGitHub = onGitHub;
      t.mock.timers.tick(5 * 60 * 1_000);
      await tasks.show();
      return state.shown.map(({ title }) => title);
    },
  };
}

test('Bot is offered a broken main and stuck pull requests, but none it has in hand', async (t) => {
  const { state, tasks, shop, look } = finder(t);
  const now = github(['FAILURE', 'FAILURE', 'SUCCESS'], [1, 2], [3]);
  assert.deepEqual(await look(now), [
    'Get main green again',
    'Unblock 2 pull requests',
    'Get “Change 3” merged',
  ]);
  assert.match(state.shown[0].why, /Commit 2/, 'the commit that broke it, not the newest');
  assert.match(tasks.find(shop, state.shown[0].key)?.brief ?? '', /commit-2.*commit-1/s);
  assert.deepEqual(state.shown[0].sources, [
    { label: 'Commit 2', url: 'https://github.com/Acme/shop/commit/2' },
  ]);
  assert.deepEqual(state.shown[1].outline?.steps, [
    'See what is needed now',
    'Fix what the checks found',
    'Tell you what is ready to merge',
  ]);

  tasks.follows(new Set([canonicalPrUrl(urlOf(1))]));
  assert.equal(state.shown[1].title, 'Fix the failing checks on “Change 2”');
  assert.deepEqual(await look(null), [
    'Get main green again',
    'Fix the failing checks on “Change 2”',
    'Get “Change 3” merged',
  ]);

  const automation = { id: 'a', title: 'Nightly', enabled: true, workspaceCwd: shop };
  state.automations = [{ ...automation, lastRunStatus: 'failed' } as Automation];
  assert.ok((await look(now)).includes('Find out why “Nightly” failed'));
});

test('what the user passed on stays away until it was put right and breaks again', async (t) => {
  const { state, tasks, suggested, shop, look } = finder(t);
  const broken = github(['FAILURE', 'SUCCESS'], [1]);
  await look(broken);
  for (const { key } of state.shown) assert.ok(tasks.hide(shop, key));
  assert.deepEqual(await look(broken), []);
  assert.deepEqual(await look(null), []);
  assert.deepEqual(await look(github(['FAILURE', 'SUCCESS'], [1, 2])), [
    'Fix the failing checks on “Change 2”',
  ]);
  const [{ key }] = state.shown;
  tasks.hide(shop, key);
  assert.deepEqual(state.shown, []);
  tasks.restore(shop, key);
  assert.deepEqual(
    state.shown.map(({ title }) => title),
    ['Fix the failing checks on “Change 2”'],
    'what was passed on before stays away',
  );
  suggested.suggest('chat', { title: 'Protect main', prompt: 'Do it.' });
  assert.deepEqual(await look(github(['SUCCESS', 'FAILURE'], [])), []);
  assert.deepEqual(await look(broken), [
    'Get main green again',
    'Fix the failing checks on “Change 1”',
  ]);
});

test('each Bot sees, leaves and takes back only its own suggested tasks', async (t) => {
  const { tasks, suggested, shop, look } = finder(t);
  const first = { botId: 'a', isFirst: true };
  const later = { botId: 'b', isFirst: false };
  const brief = (title: string) => ({ title, prompt: `Do this: ${title}.` });
  // Written before a task recorded its Bot.
  suggested.suggest('bot-a', brief('Tidy the storeroom shelves'), shop);
  suggested.suggest('bot-b', brief('Polish the window sign'), shop, later);
  await look(github(['SUCCESS'], []));
  const shown = () =>
    Object.fromEntries(
      (tasks as unknown as { lastSent: BotSuggestedTask[] }).lastSent.map((task) => [
        task.title,
        task.botId,
      ]),
    );
  assert.deepEqual(shown(), {
    'Tidy the storeroom shelves': undefined,
    'Polish the window sign': 'b',
  });

  const none = /No suggested task has that title/;
  assert.throws(() => suggested.withdraw('bot-b', 'Tidy the storeroom shelves', shop, later), none);
  assert.throws(() => suggested.withdraw('bot-a', 'Polish the window sign', shop, first), none);
  const taken = /Another Bot/;
  assert.throws(
    () => suggested.suggest('bot-b', brief('Tidy the storeroom shelves'), shop, later),
    taken,
  );
  assert.throws(
    () => suggested.suggest('bot-a', brief('Polish the window sign'), shop, first),
    taken,
  );
  const [old] = suggested.writtenByBot().filter(({ task }) => task.title.startsWith('Tidy'));
  assert.equal(tasks.find(old.workspace, old.task.key, later), undefined);
  assert.ok(tasks.find(old.workspace, old.task.key, first));

  // However many one Bot has, another's still show.
  for (const room of ['cellar', 'attic', 'office', 'garden', 'porch'])
    suggested.suggest('bot-a', brief(`Sweep the ${room} floor`), shop, first);
  assert.equal(shown()['Polish the window sign'], 'b');

  suggested.withdraw('bot-b', 'Polish the window sign', shop, later);
  suggested.withdraw('bot-a', 'Tidy the storeroom shelves', shop, first);
  assert.equal(suggested.writtenByBot().length, 5);
});
