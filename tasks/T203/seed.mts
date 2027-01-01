import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProjectStore } from '../../sidecar/src/projects/projectStore.ts';
import { renderLead, renderPlan } from '../../sidecar/src/projects/formats.ts';
import { captureWorktreeRegistration } from '../../sidecar/src/projects/projectCleanupPreview.ts';
import type {
  ProjectRecord,
  ProjectTask,
  ProjectWorker,
  WorktreeRegistration,
} from '../../sidecar/src/projects/types.ts';

const parent = process.argv[2];
if (!parent?.startsWith('/private/tmp/'))
  throw new Error('Use an isolated /private/tmp directory.');
const root = await mkdtemp(join(parent, 'fixture-'));
const maxRegistered = Number(process.argv[3] ?? 120);
const legacy = process.argv[4] === 'legacy';
const projectRoot = join(root, 'profile', 'projects');
const now = Date.now();

function git(cwd: string, ...args: string[]): string {
  return execFileSync('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function fixture(id: string, name: string, taskCount: number, registeredCount: number) {
  const cwd = join(root, `repo-${name}`);
  const checkoutRoot = join(root, `checkouts-${name}`);
  const folder = join(projectRoot, id);
  await Promise.all([cwd, checkoutRoot, folder].map((path) => mkdir(path, { recursive: true })));
  git(cwd, 'init', '-q', '-b', 'integration');
  await writeFile(join(cwd, 'README.md'), '# Synthetic repository\n');
  git(cwd, 'add', 'README.md');
  git(
    cwd,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'Seed',
  );
  // The runner intercepts gh in this fixture. Git never contacts this host.
  git(cwd, 'remote', 'add', 'origin', 'https://github.com/example-synthetic/routing-fixture.git');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const tasks: ProjectTask[] = [];
  const registrations: WorktreeRegistration[] = [];
  let member = 0;
  for (let i = 0; i < taskCount; i += 1) {
    const taskId = `T${i + 1}`;
    const workers: ProjectWorker[] = [];
    for (let j = 0; j < (taskCount === 1 || i >= 171 ? 1 : 2); j += 1) {
      const workerId = `W${++member}`;
      const worker: ProjectWorker = {
        id: workerId,
        label: 'builder',
        harness: 'droid',
        state: 'done',
      };
      if (member <= registeredCount) {
        const branch = `thread/project-${id.slice(0, 8)}-${taskId}-${workerId}`;
        const worktree = join(checkoutRoot, workerId);
        git(cwd, 'worktree', 'add', '-qb', branch, worktree);
        const assignmentId = `assignment-${workerId}`;
        const registration = await captureWorktreeRegistration({
          projectId: id,
          taskId,
          workerId,
          worktreePath: worktree,
          repoRoot: cwd,
          branch,
          sourceHead: head,
        });
        Object.assign(worker, { branch, worktree: registration.canonicalPath, assignmentId });
        registrations.push(legacy ? registration : { ...registration, assignmentId });
      }
      workers.push(worker);
    }
    tasks.push({
      id: taskId,
      title: `Synthetic task ${i + 1}`,
      state: 'done',
      workers,
      resolvedAt: now,
      resolvedSummary: 'Synthetic checked result. '.repeat(10).trim(),
    });
  }
  const record: ProjectRecord = {
    id,
    name,
    cwd,
    integrationBranch: 'integration',
    goal: 'Exercise a read-only Project view.',
    lead: { provider: 'droid' },
    tasks,
    waiting: [],
    wakes: [],
    inbox: [],
    createdAt: now,
    updatedAt: now,
    autoCleanup: false,
    worktreeRegistrations: registrations,
  };
  const plan = {
    goal: record.goal,
    tasks: tasks.map((task, order) => ({
      id: task.id,
      title: task.title ?? task.id,
      owner: 'builder',
      order: order + 1,
      doneWhen: 'Synthetic result checked.',
      assumptions: [],
    })),
  };
  const lead = renderLead(record, plan);
  await Promise.all([
    writeFile(join(folder, 'LEAD.md'), lead),
    writeFile(join(folder, 'PLAN.md'), renderPlan(plan)),
  ]);
  console.log(
    JSON.stringify({
      name,
      tasks: tasks.length,
      members: member,
      registered: registrations.length,
      leadBytes: Buffer.byteLength(lead),
    }),
  );
  return record;
}

const records = [];
for (const args of [
  ['11111111-1111-4111-8111-111111111111', 'Small control', 1, 1],
  ['22222222-2222-4222-8222-222222222222', 'Large size control', 200, 0],
  ['33333333-3333-4333-8333-333333333333', 'Large with worktrees', 200, maxRegistered],
] as const) {
  records.push(await fixture(...args));
}
await new ProjectStore(join(projectRoot, 'records.json')).save(records);
console.log(JSON.stringify({ root }));
