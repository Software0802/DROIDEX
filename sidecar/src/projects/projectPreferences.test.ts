import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderKind } from '@droidex/protocol';

import { plan, project, start } from '../testing/leadToolFixture.js';
import type { Offering } from './dispatchRouting.js';
import { answerStop, endStops } from './dispatchStops.js';

const model = (id: string) => ({
  id,
  displayName: id,
  isCustom: false,
  supportedReasoningEfforts: ['low' as const, 'high' as const],
});

async function routed(
  t: Parameters<typeof project>[0],
  tasks: ((typeof plan.tasks)[number] & { harness?: ProviderKind })[] = plan.tasks,
) {
  const fixture = await project(t);
  const spent = new Set<ProviderKind>();
  await fixture.service.dispatch.save({
    review: false,
    levels: { premium: [], high: ['codex/strong'], medium: [], low: ['claude/small'] },
  });
  const offering = (harness: ProviderKind, id: string): Offering => ({
    harness,
    model: model(id),
    isDefault: false,
    allowance: spent.has(harness)
      ? { band: 'near-floor', spent: true, left: 0, priority: -100 }
      : { band: 'room', spent: false, left: 60, priority: 0 },
  });
  fixture.port.offerings = () =>
    Promise.resolve([offering('codex', 'strong'), offering('claude', 'small')]);
  fixture.port.harness = (harness) =>
    Promise.resolve({
      available: true,
      overLimit: spent.has(harness),
      models: [model(harness === 'codex' ? 'strong' : 'small')],
      defaultModel: harness === 'codex' ? 'strong' : 'small',
    });
  await fixture.call('update_plan', { ...plan, tasks });
  return { ...fixture, spent };
}

const small = { provider: 'claude' as const, modelId: 'small', effort: 'low' as const };

test('a Project’s model places new workers, and nothing changes without one', async (t) => {
  const { service, id, call } = await routed(t);
  assert.match(await call('start_agent', start), /"model":"strong","effort":"high"/);

  await service.setPreferences(id, { kind: 'model', role: 'workers', model: small });
  assert.match(
    await call('start_agent', { ...start, task: 'T2' }),
    /"model":"small","effort":"low"/,
  );
  const route = service.leadRecord(id).dispatch?.routes.W2;
  assert.equal(route?.level, 'high');
  assert.match(route?.modelWhy ?? '', /This Project's settings/);

  // What the start itself names still comes first.
  assert.match(
    await call('start_agent', { ...start, task: 'T3', harness: 'codex' }),
    /"model":"strong"/,
  );
});

test('a spent Project model asks before anything else runs, and only for that work', async (t) => {
  const { service, id, call, spent } = await routed(t);
  await service.setPreferences(id, { kind: 'model', role: 'workers', model: small });
  spent.add('claude');
  assert.match(await call('start_agent', start), /waiting for allowance.*was asked/);
  const [card] = service.leadRecord(id).waiting;
  assert.match(card.text, /This Project's settings put small on this work/);
  assert.deepEqual(card.options, ['Run on strong', 'Wait for Claude Code']);
  assert.deepEqual(service.leadRecord(id).tasks[0].workers, []);

  await service.changeStops(id, (saved) => answerStop(saved, card.id, 'Run on strong'));
  // The stand-in does not take the effort that was set with the other model.
  assert.match(await call('start_agent', start), /"model":"strong","effort":"high"/);

  await service.changeStops(id, (saved) => endStops(saved, () => true));
  spent.delete('claude');
  assert.match(await call('start_agent', { ...start, task: 'T2' }), /"model":"small"/);
});

test('a Project model that cannot run is refused and said, and changing it frees its stops', async (t) => {
  const { service, id, call, spent } = await routed(t);
  const gone = { provider: 'claude' as const, modelId: 'retired' };
  await service.setPreferences(id, { kind: 'model', role: 'workers', model: gone });
  await call('start_agent', start, /This Project's settings put workers on Claude.*retired/);
  assert.deepEqual(service.leadRecord(id).tasks[0].workers, []);

  await service.setPreferences(id, { kind: 'model', role: 'workers', model: small });
  spent.add('claude');
  await call('start_agent', start);
  assert.equal(service.leadRecord(id).waiting.length, 1);
  await service.setPreferences(id, { kind: 'model', role: 'workers', model: null });
  assert.deepEqual(service.leadRecord(id).waiting, []);
  assert.match(service.leadRecord(id).inbox.at(-1)?.text ?? '', /changed.*Build T1 \(T1\)/);
  assert.equal(service.read(id).models, undefined);
});

test('a Project’s models and notifications survive a write by an earlier version', async (t) => {
  const { root, id, service, open } = await project(t);
  await service.setPreferences(id, { kind: 'model', role: 'reviewers', model: small });
  await service.setPreferences(id, { kind: 'notify', notify: 'needs' });
  const path = join(root, 'records.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  delete saved[0].models;
  delete saved[0].notify;
  saved[0].name = 'Renamed by an earlier version';
  await writeFile(path, JSON.stringify(saved));

  const view = (await open()).read(id);
  assert.equal(view.name, 'Renamed by an earlier version');
  assert.deepEqual(view.models, { reviewers: small });
  assert.equal(view.notify, 'needs');
});

test('a tool an existing plan already names for a task stays ahead of the Project’s model', async (t) => {
  const [first, ...rest] = plan.tasks;
  const { service, id, call } = await routed(t, [{ ...first, harness: 'codex' }, ...rest]);
  await service.setPreferences(id, { kind: 'model', role: 'workers', model: small });
  assert.match(await call('start_agent', start), /"model":"strong"/);
});

test('lead reserve keeps the last ten percent except for expiring simple work and named models', async (t) => {
  const { service, id, call, port } = await project(t);
  const reset = Date.now() + 6 * 60 * 60_000;
  let left = 10;
  let expiresAt: number | undefined;
  const claude = model('small');
  const codex = model('middle');
  port.harness = (harness) =>
    Promise.resolve({
      available: true,
      overLimit: false,
      models: [harness === 'claude' ? claude : codex],
      defaultModel: harness === 'claude' ? 'small' : 'middle',
    });
  port.offerings = () =>
    Promise.resolve([
      {
        harness: 'claude',
        model: claude,
        isDefault: true,
        allowance: {
          band: left <= 10 ? 'near-floor' : 'room',
          spent: false,
          left,
          priority: 0,
          resetsAt: reset,
          ...(expiresAt && { expiresAt }),
        },
      },
      {
        harness: 'codex',
        model: codex,
        isDefault: true,
        allowance: { band: 'room', spent: false, left: 60, priority: 0 },
      },
    ]);
  await service.dispatch.save({
    review: false,
    levels: { premium: [], high: [], medium: ['claude/small', 'codex/middle'], low: [] },
  });
  await call('update_plan', {
    ...plan,
    tasks: [
      ...plan.tasks,
      ...['T5', 'T6'].map((id) => ({ ...plan.tasks[0], id, title: `Build ${id}` })),
    ],
  });
  await call('start_agent', { ...start, kind: 'chore' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W1?.model, 'middle');
  expiresAt = reset;
  await call('start_agent', { ...start, task: 'T2', kind: 'chore' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W2?.model, 'small');
  assert.match(service.leadRecord(id).dispatch?.routes.W2?.modelWhy ?? '', /10%.*resets/);
  await call('start_agent', { ...start, task: 'T3', kind: 'operation' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W3?.model, 'middle');
  await call('start_agent', { ...start, task: 'T4', kind: 'plan' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W4?.model, 'middle');
  expiresAt = undefined;
  await call('start_agent', {
    ...start,
    task: 'T5',
    kind: 'chore',
    harness: 'claude',
    model: 'small',
  });
  assert.equal(service.leadRecord(id).dispatch?.routes.W5?.model, 'small');
  left = 11;
  await call('start_agent', { ...start, task: 'T6', kind: 'chore' });
  assert.equal(service.leadRecord(id).dispatch?.routes.W6?.model, 'small');
});
