import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { PrWatch, PrWatchMode } from '@droidex/protocol';
import { PrWatchService } from './PrWatchService.js';
import { PrWatchStore } from './prWatchStore.js';

export const id = 'chat';
export const url = 'https://github.com/o/r/pull/1';
export const MINUTE = 60_000;
export const START = Date.UTC(2026, 11, 22, 9);
const at = (time: number) => new Date(time).toISOString();

/** One PR on a fake GitHub, and a chat that takes prompts, on a clock the test moves. */
export async function fixture(
  t: TestContext,
  canRunOutsideWatch: (id: string, clientId: string | undefined) => boolean | undefined = () =>
    true,
) {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-'));
  const clock = { now: START };
  const github = {
    state: 'OPEN',
    head: 'a',
    branch: 'task',
    base: 'integration',
    headOwner: 'o',
    committedAt: START - 60 * MINUTE,
    conflict: false,
    checks: new Array<Record<string, unknown>>(),
    comments: new Array<ReturnType<typeof said>>(),
    reviews: new Array<ReturnType<typeof said> & { state: string }>(),
    inline: new Array<ReturnType<typeof said>>(),
  };
  const gh = { offline: false, probes: 0, reads: 0 };
  const chat = {
    folder: dir as string | null | undefined,
    busy: false,
    unknown: false,
    fixing: false,
    opening: Promise.resolve(),
    settled: Promise.resolve(),
    prompts: new Array<string>(),
    targets: new Array<string>(),
  };
  const events = new Array<PrWatch | null>();
  const pullRequest = () => ({
    commits: { nodes: [{ commit: { committedDate: at(github.committedAt) } }] },
    comments: { nodes: github.comments },
    reviews: { nodes: github.reviews },
    reviewThreads: {
      nodes: github.inline.map((comment) => ({
        id: `thread-${comment.id}`,
        path: 'app.ts',
        line: 12,
        isResolved: false,
        isOutdated: false,
        comments: { nodes: [comment] },
      })),
    },
  });
  const create = () =>
    new PrWatchService(
      new PrWatchStore(dir),
      {
        cwd: () => chat.folder,
        canRunOutsideWatch,
        isAutoFixTurn: () => chat.fixing,
        emit: (event) => {
          if (event.type === 'pr_watch.updated') events.push(event.watch);
        },
        async deliver(target, prompt, isCurrent) {
          assert.ok(isCurrent());
          await chat.opening;
          if (!isCurrent()) return { status: 'cancelled' };
          if (chat.busy) return { status: 'busy', retryOn: 'target' };
          chat.targets.push(target);
          chat.prompts.push(prompt);
          if (chat.unknown) return { status: 'unknown', error: 'Delivery uncertain' };
          return { status: 'accepted', settled: chat.settled };
        },
      },
      (args) =>
        Promise.resolve().then(() => {
          if (gh.offline) throw Object.assign(new Error(), { code: 'ENOENT' });
          if (args[0] === 'run') return 'missing semicolon';
          if (args[0] === 'pr') {
            gh.reads++;
            return JSON.stringify({
              url,
              number: 1,
              title: 'A change',
              author: { login: 'owner' },
              state: github.state,
              mergeable: github.conflict ? 'CONFLICTING' : 'UNKNOWN',
              isDraft: false,
              headRefOid: github.head,
              headRefName: github.branch,
              baseRefName: github.base,
              headRepository: { name: 'r' },
              headRepositoryOwner: { login: github.headOwner },
              reviewDecision: null,
              statusCheckRollup: github.checks,
            });
          }
          const query = args.find((arg) => arg.startsWith('query=')) ?? '';
          if (!query.includes('...Probe'))
            return JSON.stringify({ data: { repository: { pullRequest: pullRequest() } } });
          gh.probes++;
          // Like GitHub, it answers only what was asked, so a change nobody asked about goes unseen.
          const probe = {
            state: github.state,
            headRefOid: github.head,
            baseRefName: github.base,
            mergeable: github.conflict ? 'CONFLICTING' : 'UNKNOWN',
            updatedAt: [github.comments, github.reviews, github.inline],
            checks: github.checks.map(({ conclusion, detailsUrl }) => ({
              conclusion,
              ...(query.includes('databaseId') && { detailsUrl }),
            })),
          };
          return JSON.stringify({
            data: Object.fromEntries(
              [...query.matchAll(/(p\d+):/g)].map(([, key]) => [key, { pullRequest: probe }]),
            ),
          });
        }),
      () => clock.now,
    );
  let service = create();
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  // A wake runs beside the check that found its news.
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    dir,
    github,
    gh,
    chat,
    events,
    get service() {
      return service;
    },
    get watch() {
      return service.status(id)[0] as PrWatch | undefined;
    },
    async set(mode: PrWatchMode, more: Partial<Parameters<PrWatchService['set']>[0]> = {}) {
      await service.set({ appSessionId: id, mode, prUrl: url, ...more });
      await settle();
    },
    /** Moves the clock and lets the watcher look again. */
    async after(minutes: number) {
      clock.now += minutes * MINUTE;
      await service.check();
      await settle();
    },
    async restart() {
      await service.close();
      service = create();
      service.start();
      await service.check();
      await settle();
    },
    settle,
    now: () => clock.now,
  };
}

export function said(commentId: string, time = START, login = 'reviewer') {
  return {
    id: commentId,
    body: `says-${commentId}`,
    updatedAt: at(time),
    author: { login, __typename: 'User' },
    authorAssociation: 'NONE',
  };
}

export function check(
  name: string,
  conclusion: string | null,
  time = START - 10 * MINUTE,
  job = 1,
) {
  return {
    name,
    status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion,
    startedAt: at(time),
    completedAt: conclusion ? at(time) : null,
    detailsUrl: `https://github.com/o/r/actions/runs/32/job/${String(job)}`,
  };
}
