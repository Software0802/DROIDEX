// T119 walkthrough data: real lead and worker tools over real Git worktrees.
// Usage, from sidecar/: node --import tsx ../tasks/T119/walk/seed.ts <work dir> seed|cancel|close
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { LeadToolPort } from '../../../sidecar/src/projects/leadTools.js';
import { createProjectMcpServer } from '../../../sidecar/src/projects/projectMcpServer.js';
import { ProjectService } from '../../../sidecar/src/projects/ProjectService.js';
import type { PullRequestPort } from '../../../sidecar/src/projects/pullRequests.js';
import { testLimits, toolCaller } from '../../../sidecar/src/testing/leadToolFixture.js';

const [dir, phase] = process.argv.slice(2);
const repo = join(dir, 'repo');
const data = join(dir, 'data');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=walk', '-c', 'user.email=walk@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const service = await (async () => {
  if (phase === 'seed') {
    mkdirSync(repo, { recursive: true });
    mkdirSync(data, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'readme.md'), 'walk\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'start');
  }
  return ProjectService.open(join(data, 'projects'), () => undefined);
})();
const id =
  phase === 'seed'
    ? (
        await service.create({
          name: 'Release',
          goal: 'Ship the release',
          cwd: repo,
          lead: { provider: 'claude' },
        })
      ).id
    : service.list()[0].id;
const record = () => service.leadRecord(id);
const model = { id: 'test', displayName: 'Test', alias: 'family', isCustom: false };
const port: LeadToolPort = {
  isCurrent: () => true,
  leadSaid: () => Promise.resolve(''),
  userMessages: () => [{ id: 'm1', text: 'Ship the release' }],
  limits: (provider) => testLimits().read(provider),
  userTurn: () => true,
  offerings: () =>
    Promise.resolve(
      (['codex', 'claude'] as const).map((harness) => ({
        harness,
        model,
        isDefault: true,
        allowance: { band: 'unknown', spent: false, priority: 0 },
      })),
    ),
  limit: () => Promise.resolve({ overLimit: false }),
  harness: () =>
    Promise.resolve({ available: true, overLimit: false, models: [model], defaultModel: 'test' }),
  worker: () => undefined,
  workerChanges: () => Promise.resolve(undefined),
  async startWorker({ taskId, workerId, queue }, bind) {
    const branch = `thread/project-${id.slice(0, 8)}-${taskId}-${workerId}`;
    const worktree = join(dir, `wt-${workerId}`);
    const baseCommit = git(record().cwd, 'rev-parse', 'HEAD');
    git(record().cwd, 'worktree', 'add', '-q', '-b', branch, worktree, baseCommit);
    const workspace = { worktree, branch, baseCommit, ports: '6000-6009' };
    const assignment = queue ? workspace : { ...workspace, appSessionId: `walk-${workerId}` };
    await bind(assignment);
    return assignment;
  },
  messageWorker: () => Promise.resolve('now'),
  answeredRequest: () => undefined,
  answerWorker: () => undefined,
  interruptWorker: () => Promise.resolve(),
  hasTranscript: () => Promise.resolve(false),
  rescue: () => Promise.reject(new Error('No rescue here.')),
  updatesThisWake: () => 0,
  postUpdate: () => Date.now(),
};
const pullRequests: PullRequestPort = { view: () => Promise.resolve({ status: 'no-pr' }) };
const call = toolCaller(
  createProjectMcpServer({ projectId: id, role: 'lead' }, service, port, pullRequests),
);

if (phase === 'seed') {
  const task = (taskId: string, title: string, depends_on: string[] = []) => ({
    id: taskId,
    title,
    owner: 'builder',
    order: Number(taskId.slice(1)),
    depends_on,
    done_when: 'Checks pass',
    assumptions: [],
  });
  await call('update_plan', {
    reason: 'Split the work',
    tasks: [
      task('T1', '功能改动（走 PR）'),
      task('T2', '依赖功能改动的后续任务', ['T1']),
      task('T3', 'Pi 迁移（排队时取消的旧任务）', ['T1']),
      task('T4', '调研报告（没有 PR）'),
    ],
  });
  const start = (taskId: string) =>
    call('start_agent', {
      task: taskId,
      kind: 'implement',
      task_text: 'Implement the change',
      may_touch: [`${taskId}/**`],
    });
  for (const taskId of ['T1', 'T2', 'T3', 'T4']) await start(taskId);
  await call('interrupt_agent', { task: 'T3', mode: 'end', reason: 'Cancelled by the user' });
  const branches: Record<string, string> = {};
  for (const taskId of ['T1', 'T4']) {
    const worker = record().tasks.find((t) => t.id === taskId)!.workers[0];
    const { id: workerId, appSessionId, assignmentId, harness, worktree, branch } = worker;
    writeFileSync(join(worktree!, `${taskId}.md`), `${taskId} done\n`);
    git(worktree!, 'add', '.');
    git(worktree!, 'commit', '-qm', `${taskId} work`);
    branches[taskId] = JSON.stringify({ branch, head: git(worktree!, 'rev-parse', 'HEAD') });
    await toolCaller(
      createProjectMcpServer({ role: 'worker', projectId: id, taskId, workerId }, service, {
        currentAttempt: () => ({
          appSessionId: appSessionId!,
          assignmentId: assignmentId!,
          harness,
        }),
      }),
    )('report', { status: 'done', message: `${taskId} is built and checked.` });
  }
  writeFileSync(
    join(dir, 'seed.json'),
    JSON.stringify({
      branch: record().integrationBranch,
      cwd: record().cwd,
      T1: JSON.parse(branches.T1),
    }),
  );
} else if (phase === 'cancel') {
  await call('resolve_task', { task: 'T3', summary: 'No longer wanted', cancelled: true });
} else {
  await call('resolve_task', { task: 'T4', summary: 'Read the report; it answers the question.' });
}
console.log(
  readFileSync(join(data, 'projects', 'records.json'), 'utf8').length > 0 ? 'records saved' : '',
);
for (const task of record().tasks)
  console.log(
    task.id,
    task.state,
    task.cancelled ? 'cancelled' : '',
    task.unaccepted ? 'unaccepted' : '',
    task.workers.map((w) => w.state).join(','),
  );
process.exit(0);
