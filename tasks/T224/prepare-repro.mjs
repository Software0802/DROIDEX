import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'droidex-project-gates-'));
for (const path of [
  'package.json',
  'tsconfig.json',
  'tools',
  'electron',
  'packages/protocol',
  'sidecar/package.json',
  'sidecar/tsconfig.json',
  'sidecar/src',
]) {
  const destination = join(scratch, path);
  mkdirSync(dirname(destination), { recursive: true });
  execFileSync('cp', ['-cR', join(root, path), destination]);
}
for (const path of ['node_modules', 'sidecar/node_modules']) {
  symlinkSync(join(root, path), join(scratch, path), 'dir');
}

const gateTest = join(scratch, 'sidecar/src/projects/ProjectRuntime.gates.test.ts');
let source = readFileSync(gateTest, 'utf8');
const insert = (original, replacement) => {
  assert.equal(source.split(original).length, 2, original);
  source = source.replace(original, () => replacement);
};
const originalSetup =
  '  const { h, requestGate, ask, flush, record, answer, interactions, projects } =\n    await gateWorker(t);';
insert(
  originalSetup,
  String.raw`  const order = process.env.PROJECT_FLAKE_ORDER;
  assert.ok(order === 'race' || order === 'without-command' || order === 'settled');
  const saves: {
    current: () => boolean;
    release: ReturnType<typeof deferred>;
    saved: ReturnType<typeof deferred<boolean>>;
  }[] = [];
  const update = ProjectService.prototype.updateReportFollowUp;
  t.mock.method(
    ProjectService.prototype,
    'updateReportFollowUp',
    async function (this: ProjectService, ...args: Parameters<typeof update>) {
      const [, , followUp, current, notice] = args;
      if (followUp.state !== 'failed' || !notice?.includes('ended the follow-up')) {
        return update.apply(this, args);
      }
      const release = deferred();
      const saved = deferred<boolean>();
      saves.push({ current, release, saved });
      await release.promise;
      const result = await update.apply(this, args);
      saved.resolve(result);
      return result;
    },
  );
  t.after(() => {
    for (const save of saves) save.release.resolve();
  });

  const { h, requestGate, ask, flush, record, answer, interactions, worker, projects } =
    await gateWorker(t);
  await worker.waitForPrompts(2);
  assert.match(worker.prompts[1], /ended without a report/);

  async function publishNotice() {
    const save = await t.waitFor(() => {
      const pending = saves.find(({ current }) => current());
      assert.ok(pending, 'a current missing-report save is ready');
      return pending;
    });
    save.release.resolve();
    assert.equal(await save.saved.promise, true);
  }

  const state = () => {
    const member = record().tasks[0].workers[0];
    return {
      cards: h.events.filter(({ type }) => type === 'approval.requested').length,
      waiting: record().waiting.length,
      grants: member.commandGrants?.length ?? 0,
      followUp: record().reportFollowUps?.[member.id]?.state,
      notices: record().inbox.map(({ kind, text }) => ({ kind, text })),
    };
  };
  if (order === 'settled') {
    await publishNotice();
    await t.waitFor(() => {
      assert.equal(state().followUp, 'failed');
      assert.deepEqual(record().inbox, []);
      assert.equal(h.calls.filter(({ method, args }) =>
        method === 'stream' && args[0] === 'lead' && String(args[1]).includes('Report still needed')
      ).length, 1);
    });
  }`,
);
const originalFirstCommand = "  assert.equal(await ask('first', 'vercel --prod'), 'proceed_once');";
insert(
  originalFirstCommand,
  String.raw`  console.log('Before command', JSON.stringify(state()));
  if (order === 'without-command') {
    assert.deepEqual(beforeCommand, []);
    await publishNotice();
    console.log('No command submitted', JSON.stringify(state()));
    assert.equal(state().grants, 1);
    assert.equal(state().cards, 0);
    assert.equal(state().waiting, 0);
    assert.equal(state().followUp, 'failed');
    assert.equal(state().notices.length, 1);
    assert.equal(state().notices[0].kind, 'report');
    await t.waitFor(() => {
      assert.deepEqual(record().inbox, []);
      assert.equal(h.calls.filter(({ method, args }) =>
        method === 'stream' && args[0] === 'lead' && String(args[1]).includes('Report still needed')
      ).length, 1);
    });
    console.log('The lead received one notice');
    return;
  }
  if (order === 'race') {
    const consume = projects.consumeCommandGrant.bind(projects);
    t.mock.method(projects, 'consumeCommandGrant', async (...args: Parameters<typeof consume>) => {
      const result = await consume(...args);
      assert.equal(result, true);
      await publishNotice();
      return result;
    });
  }
${originalFirstCommand}
  console.log('After command', JSON.stringify(state()));`,
);
writeFileSync(gateTest, source);
process.stdout.write(`${scratch}\n`);
