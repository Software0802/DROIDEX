import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderKind } from '@droidex/protocol';

import { end, plan, project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import type { Offering } from './dispatchRouting.js';
import { answerStop, endStops } from './dispatchStops.js';
import { createProjectMcpServer } from './projectMcpServer.js';

const resetsAt = Date.now() + 3_600_000;
const offering = (harness: ProviderKind, id: string, spent = false): Offering => ({
  harness,
  model: { id, displayName: id, isCustom: false },
  isDefault: false,
  allowance: spent
    ? { band: 'near-floor', spent, left: 0, priority: -100, resetsAt }
    : { band: 'room', spent, left: 60, priority: 0, resetsAt },
});

test('a spent allowance asks once, the answer covers later starts, and its reset tells the lead', async (t) => {
  const { service, id, call, port } = await project(t);
  await service.dispatch.save({
    review: false,
    levels: { premium: [], high: ['codex/strong'], medium: [], low: ['claude/small'] },
  });
  port.offerings = () =>
    Promise.resolve([offering('codex', 'strong', true), offering('claude', 'small')]);
  await call('update_plan', plan);
  const record = () => service.leadRecord(id);

  for (const task of ['T1', 'T2'])
    assert.match(await call('start_agent', { ...start, task }), /waiting for allowance.*was asked/);
  const [card, ...rest] = record().waiting;
  assert.deepEqual(rest, []);
  assert.ok(card.kind === 'failure');
  assert.match(card.text, /Codex allowance for hard work is spent.*Build T1, Build T2/);
  assert.deepEqual(card.options, ['Run on small', 'Wait for Codex']);
  const view = () => service.list()[0];
  assert.deepEqual(view().waiting[0].choices, [
    { kind: 'run', label: 'Run on small', harness: 'claude', model: 'small' },
    { kind: 'wait', label: 'Wait for Codex', until: resetsAt },
  ]);
  assert.deepEqual(view().stoppedStarts?.[0].tasks, ['T1', 'T2']);
  assert.deepEqual(view().stoppedStarts?.[0].decision, { kind: 'asking' });

  // Another save keeps the card itself, so it never reads as a change to the lead's tools.
  await service.rename(id, 'Renamed');
  assert.equal(record().waiting[0], card);

  await service.changeStops(id, (saved) => answerStop(saved, card.id, 'Run on small'));
  assert.deepEqual(record().waiting, []);
  assert.match(record().inbox.at(-1)?.text ?? '', /The user chose small.*T1.*T2/);
  assert.match(await call('start_agent', start), /"harness":"claude","model":"small"/);
  assert.equal(record().dispatch?.routes.W1?.level, 'high');
  assert.equal(view().tasks[0].workers[0].route?.modelBy, 'stop-choice');
  assert.deepEqual(view().stoppedStarts?.[0].decision, {
    kind: 'run',
    harness: 'claude',
    model: 'small',
  });
  // T3 was never on the card.
  assert.match(await call('start_agent', { ...start, task: 'T3' }), /"model":"small"/);
  assert.equal(record().tasks[2].workers[0].harness, 'claude');

  await service.changeStops(id, (saved) => endStops(saved, () => true));
  assert.match(record().inbox.at(-1)?.text ?? '', /Codex allowance.*is back.*Build T2 \(T2\)/);
  assert.doesNotMatch(record().inbox.at(-1)?.text ?? '', /T1|T3/);
  assert.deepEqual(record().dispatch?.stops, []);
});

test('a user can request a stronger model immediately and keeps the earlier branch', async (t) => {
  const { service, id, call, port } = await project(t);
  await service.dispatch.save({
    review: false,
    levels: { premium: [], high: ['codex/strong'], medium: ['claude/middle'], low: [] },
  });
  port.offerings = () =>
    Promise.resolve([offering('codex', 'strong'), offering('claude', 'middle')]);
  await call('update_plan', plan);
  assert.match(await call('start_agent', { ...start, kind: 'operation' }), /"model":"middle"/);
  const redo = { ...start, escalate_from: 'W1' };
  port.userTurn = () => false;
  await call('start_agent', redo, /same worker to redo the work once/);
  assert.equal(service.leadRecord(id).tasks[0].workers.length, 1);
  port.userTurn = () => true;
  const room = port.offerings;
  port.offerings = () =>
    Promise.resolve([offering('codex', 'strong', true), offering('claude', 'middle')]);
  assert.match(await call('start_agent', redo), /waiting for allowance/);
  // Its reset wakes the lead in a turn without the user, whose words still stand.
  port.userTurn = () => false;
  port.offerings = room;
  await service.changeStops(id, (saved) => endStops(saved, () => true));
  assert.equal(service.list()[0].stoppedStarts, undefined);
  assert.match(await call('start_agent', redo), /"worker":"W2".*"model":"strong"/);
  assert.equal(service.leadRecord(id).dispatch?.routes.W2?.redo?.count, 1);
  assert.deepEqual(service.leadRecord(id).dispatch?.stops, []);
  const [first, second] = service.leadRecord(id).tasks[0].workers;
  assert.deepEqual([first.state, second.state], ['stopped', 'working']);
  assert.ok(first.branch && first.worktree);
  const brief = await service.readBrief(id, 'T1', 'W2');
  assert.match(brief?.content ?? '', new RegExp(`redoes W1's attempt.*${first.branch}`, 's'));
});

test('after a redo by the same worker, the lead can move up from the level actually used', async (t) => {
  const { service, id, call, port } = await project(t);
  await service.dispatch.save({
    review: false,
    levels: { premium: [], high: ['codex/strong'], medium: ['claude/test'], low: [] },
  });
  port.offerings = async () => [offering('codex', 'strong'), offering('claude', 'test')];
  await call('update_plan', plan);
  await call('start_agent', { ...start, kind: 'chore' });
  const prior = () => service.leadRecord(id).tasks[0].workers[0];
  assert.equal(service.leadRecord(id).dispatch?.routes.W1?.servedLevel, 'medium');
  await call('interrupt_agent', end);
  port.userTurn = () => false;
  await call('start_agent', { ...start, worker: 'W1', rework: true });
  assert.equal(prior().reworks, 1);
  assert.match(await call('start_agent', { ...start, escalate_from: 'W1' }), /"model":"strong"/);
  assert.equal(service.leadRecord(id).dispatch?.routes.W2?.redo?.count, 1);
});

test('a step that builds on another gets its report, and lands on the lower level', async (t) => {
  const { service, id, call } = await project(t);
  await call('update_plan', plan);
  await call('start_agent', { ...start, kind: 'plan' });
  const planBrief = await service.readBrief(id, 'T1', 'W1');
  assert.match(planBrief?.content ?? '', /never cut along files or layers/);
  // Until the plan has reported, it is no basis.
  await call('start_agent', { ...start, task: 'T2', kind: 'implement', basis: 'T1' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W2?.level, 'high');

  await call('interrupt_agent', end);
  await service.releaseWorker(id, 'W1', 'done');
  const { plan_version: version } = JSON.parse(await call('list_agents', {}));
  assert.ok(version);
  await call('resolve_task', { task: 'T1', summary: 'Keep one table; the export stays as it is.' });
  await call('start_agent', { ...start, task: 'T3', kind: 'implement', basis: 'T1' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W3?.level, 'medium');
  const brief = await service.readBrief(id, 'T3', 'W3');
  assert.match(brief?.content ?? '', /grounded in T1 "Build T1".*Keep one table/s);
});

test('a Project saved by 1.8.4 keeps each task on the harness its plan names, through saved Project models, plan edits and a spent allowance', async (t) => {
  const { root, id, open, port, pullRequests } = await project(t);
  const old = { label: 'builder', harness: 'claude', modelId: 'large' };
  const queuedLaunch = { harness: 'claude', model: 'large', effort: 'max', restart: false };
  const saved = JSON.parse(await readFile(join(root, 'records.json'), 'utf8'));
  saved[0].tasks = [
    { id: 'T1', title: 'Build T1', state: 'done', workers: [{ ...old, id: 'W1', state: 'done' }] },
    { id: 'T2', title: 'Build T2', state: 'planned', workers: [] },
    {
      id: 'T3',
      title: 'Build T3',
      state: 'queued',
      workers: [{ ...old, id: 'W2', state: 'queued', queuedAt: 1, queuedLaunch }],
    },
    { id: 'T4', title: 'Build T4', state: 'planned', workers: [] },
  ];
  await writeFile(join(root, 'records.json'), JSON.stringify(saved));
  // 1.8.4 kept every Project in that one file.
  await rm(join(root, id, 'record.json'));
  await rm(join(root, 'index.json'));
  const planned = tasks.map(
    ({ id, title }) =>
      `## ${id}: ${title}\nowner: builder\nharness: claude\norder: 1\ndone when: Tests pass\nassumptions: none\n`,
  );
  await writeFile(join(root, id, 'PLAN.md'), `# PLAN\ngoal: Ship it\n${planned.join('')}`);

  const service = await open();
  const call = toolCaller(
    createProjectMcpServer({ projectId: id, role: 'lead' }, service, port, pullRequests),
  );
  let spent = false;
  const models = ['small', 'large'].map((model) => ({
    ...offering('claude', model).model,
    supportedReasoningEfforts: ['medium' as const, 'max' as const],
  }));
  const codex = [offering('codex', 'strong'), offering('codex', 'chosen')];
  port.harness = (harness) =>
    Promise.resolve({
      available: true,
      overLimit: harness === 'claude' && spent,
      models: harness === 'claude' ? models : codex.map(({ model }) => model),
      defaultModel: harness === 'claude' ? 'small' : 'strong',
    });
  port.offerings = () =>
    Promise.resolve([
      ...codex,
      ...models.map((model) => ({ ...offering('claude', model.id, spent), model })),
    ]);
  const harnesses = async () => (await service.plan(id))?.tasks.map((task) => task.harness);

  // Opening the settings reads the Project; saving puts new workers on another harness.
  assert.equal(service.read(id).models, undefined);
  const chosen = { provider: 'codex' as const, modelId: 'chosen' };
  await service.setPreferences(id, { kind: 'model', role: 'workers', model: chosen });
  await service.setPreferences(id, { kind: 'notify', notify: 'needs' });

  assert.match(await call('start_agent', { ...start, task: 'T2' }), /"harness":"claude"/);

  const { plan_version: version } = JSON.parse(await call('list_agents', {}));
  const edit = { ...tasks[3], title: 'Build it all' };
  const added = { ...tasks[3], id: 'T5' };
  await call('update_plan', { ...plan, base_version: version, tasks: [edit, added] });
  assert.deepEqual(await harnesses(), ['claude', 'claude', 'claude', 'claude', undefined]);

  // The queued worker's model and effort outlive it, and so does the wait for its harness.
  await service.releaseWorker(id, 'W2', 'stopped');
  spent = true;
  assert.match(await call('start_agent', { ...start, task: 'T3' }), /waiting for allowance/);
  assert.deepEqual(service.leadRecord(id).waiting, []);
  spent = false;
  await service.changeStops(id, (record) => endStops(record, () => true));
  assert.match(
    await call('start_agent', { ...start, task: 'T3' }),
    /"harness":"claude","model":"large","effort":"max"/,
  );
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"harness":"claude"/);
  assert.match(
    await call('start_agent', { ...start, task: 'T5' }),
    /"harness":"codex","model":"chosen"/,
  );
});
