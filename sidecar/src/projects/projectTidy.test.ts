import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { project } from '../testing/leadToolFixture.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';
import { TIDY_HEADING } from './projectMessages.js';
import { changeProjectContext, readProjectContext } from './projectStartPack.js';
import type { ProjectService } from './ProjectService.js';
import { setTeamSection } from './formats.js';
import { askTidy } from './projectTidy.js';

const OWN = [
  'Upgrade safety：Upgrades keep messages.',
  'Upgrade history：Upgrades keep every message.',
  'Old preview port：The old port was 3000.',
];
const MERGED = 'Upgrade safety：Upgrades keep every message and note.';
const USER = 'Release weekday：Ship on Fridays.';
const ASKED = 'Reply language：Answer me in Chinese.';
const ONLY = 'Only line：Only line';
const MINE = 'Mine：Mine';

async function seedLegacyTidy(service: ProjectService, id: string, lines: readonly string[]) {
  const { content } = await service.readFile(id, 'TEAM.md');
  await writeFile(
    join(service.read(id).folder, 'TEAM.md'),
    setTeamSection(content, 'decisions', lines),
  );
  await service.changeStops(id, (record) => ({
    record: { ...record, tidy: { ...record.tidy, team: [...lines] } },
  }));
}

/** A Project whose memory holds the user's line and three the lead wrote on its own. */
async function remembered(t: TestContext) {
  const p = await project(t);
  await seedLegacyTidy(p.service, p.id, OWN);
  const change = (value: Parameters<typeof changeProjectContext>[2]) =>
    changeProjectContext(p.service, p.id, value);
  await change({ kind: 'remember', text: USER });
  await p.call('remember', { section: 'decisions', text: ASKED });
  const proposal = p.service.leadRecord(p.id).memoryProposal;
  assert.ok(proposal);
  await change({ kind: 'memory-proposal', id: proposal.id, approve: true });
  const context = () => readProjectContext(p.service, p.id);
  const memory = async () => (await context()).memory;
  const tidy = (changes: unknown) => p.call('tidy_memory', { changes });
  return { ...p, change, context, memory, tidy };
}

test('a tidy-up changes only the team’s own lines, all or nothing, and can be undone', async (t) => {
  const { change, context, memory, tidy, call } = await remembered(t);
  const before = await memory();
  await assert.rejects(tidy([{ lines: [OWN[2]] }]), /has not asked/);
  await change({ kind: 'tidy-now' });
  assert.match(await call('tidy_memory', {}), /"mayRemove":2/);

  for (const line of [USER, ASKED])
    await assert.rejects(tidy([{ lines: [OWN[2]] }, { lines: [line] }]), /stays as it is/);
  await assert.rejects(tidy([{ lines: OWN }]), /at most/);
  assert.deepEqual(await memory(), before);

  await tidy([{ lines: OWN.slice(0, 2), replacement: MERGED }]);
  assert.deepEqual(await memory(), [MERGED, OWN[2], USER, ASKED]);
  assert.deepEqual(
    (await context()).tidy.removed.map(({ text }) => text),
    [OWN[1], OWN[0]],
  );
  await assert.rejects(tidy([{ lines: [OWN[2]] }]), /has not asked/);

  await change({ kind: 'tidy-undo' });
  assert.deepEqual([...(await memory())].sort(), [...before].sort());
  assert.deepEqual((await context()).tidy.removed, []);

  // A lead may propose a replacement for user memory, pending explicit approval.
  await call('remember', {
    section: 'decisions',
    text: 'Release weekday：Ship on Mondays.',
    replaces: USER,
  });
  assert.ok((await memory()).includes(USER));
  assert.equal((await context()).memoryProposal?.replaces, USER);
});

test('a line moved to a note is read when needed, and comes back on request', async (t) => {
  const { change, context, memory, tidy } = await remembered(t);
  await change({ kind: 'tidy-now' });
  await tidy([{ lines: [OWN[2]], move_to_note: true }]);
  assert.ok(!(await memory()).includes(OWN[2]));
  const note = (await context()).notes.find(({ path }) => path === 'notes/from-memory.md');
  assert.equal(note?.pinned, false);

  await change({ kind: 'restore', text: OWN[2] });
  assert.ok((await memory()).includes(OWN[2]));
  // Brought back, it is the user's.
  await change({ kind: 'tidy-now' });
  await assert.rejects(tidy([{ lines: [OWN[2]] }]), /stays as it is/);
});

test('a change by the user calls off the tidy-up under way, and no tidy-up empties memory', async (t) => {
  const p = await project(t);
  p.port.userTurn = () => false;
  await seedLegacyTidy(p.service, p.id, [ONLY]);
  await changeProjectContext(p.service, p.id, { kind: 'tidy-now' });
  await assert.rejects(p.call('tidy_memory', { changes: [{ lines: [ONLY] }] }), /empty/);

  await changeProjectContext(p.service, p.id, { kind: 'remember', text: 'Mine' });
  await assert.rejects(p.call('tidy_memory', { changes: [{ lines: [ONLY] }] }), /has not asked/);
  assert.deepEqual((await readProjectContext(p.service, p.id)).memory, [ONLY, MINE]);
});

test('a scheduled tidy-up waits for twenty new lines, asks once, and skips an archived Project', async (t) => {
  const p = await project(t);
  p.port.userTurn = () => false;
  const record = () => p.service.leadRecord(p.id);
  const day = 24 * 60 * 60_000;
  const later = () => (record().tidy?.dueAt ?? 0) + 1;
  const asks = () => record().inbox.filter(({ text }) => text.startsWith(TIDY_HEADING)).length;
  assert.equal(record().tidy?.everyDays, 7);

  const old = Array.from({ length: 19 }, (_, i) => `Line ${i}：Check it.`);
  await seedLegacyTidy(p.service, p.id, old);
  const first = later();
  await askTidy(p.service, p.id, false, first);
  assert.equal(asks(), 0);
  assert.equal(record().tidy?.dueAt, first + 7 * day);

  await seedLegacyTidy(p.service, p.id, [...old, 'Line 19：Check it.']);
  const due = later();
  await askTidy(p.service, p.id, false, due);
  // As after a restart: the time it was due at has been moved on.
  await askTidy(p.service, p.id, false, due);
  assert.equal(asks(), 1);

  await p.service.archive(p.id, true);
  await assert.rejects(
    changeProjectContext(p.service, p.id, { kind: 'tidy-now' }),
    /Restore the Project/,
  );
});

test('the turn that only tidies memory is quiet, and one that brings news too is not', async (t) => {
  const { h, id, projects, record } = await runningWorker(t);
  const lead = record().lead.appSessionId;
  assert.ok(lead);
  const chat = h.provider.session('lead');
  const quiet = () => h.manager.sessionSummary(lead)?.permissionReview;
  const tidyNow = () => changeProjectContext(projects, id, { kind: 'tidy-now' });
  // The worker ends without a report, which is news of its own.
  await chat.waitForPrompts(2);
  await h.waitForIdle();
  await seedLegacyTidy(projects, id, [USER]);

  await tidyNow();
  await chat.waitForPrompts(3);
  assert.ok(chat.prompts[2]?.includes(TIDY_HEADING));
  assert.equal(quiet(), true);
  await h.manager.registry.getLive(lead)?.turn.turnPromise;

  await projects.queueWake(id, { kind: 'message', text: 'How is it going?' });
  await tidyNow();
  await chat.waitForPrompts(4);
  assert.ok(chat.prompts[3]?.includes(TIDY_HEADING));
  assert.ok(chat.prompts[3].includes('How is it going?'));
  assert.equal(quiet(), undefined);
});

test('an old unformatted line restores verbatim from Project tidying history', async (t) => {
  const { service, id } = await project(t);
  const line = 'Legacy text without a title, with an exact condition.';
  await service.changeStops(id, (record) => ({
    record: { ...record, tidy: { removed: [{ text: line, at: 10 }] } },
  }));
  await changeProjectContext(service, id, { kind: 'restore', text: line });
  const context = await readProjectContext(service, id);
  assert.deepEqual(context.memory, [line]);
  assert.deepEqual(context.tidy.removed, []);
});

test('formatting an installed Project memory preserves the original outside the task prompt', async (t) => {
  const { service, id } = await project(t);
  const file = await service.readFile(id, 'TEAM.md');
  const original =
    'Open the link in a signed-out browser. Use the seeded invoice for guest checks.\n\nThe old fixtures folder was named March files.';
  await writeFile(
    join(service.read(id).folder, 'TEAM.md'),
    setTeamSection(file.content, 'decisions', [original]),
  );

  const before = await readProjectContext(service, id);
  assert.deepEqual(before.memory, [original]);
  assert.ok(before.teamVersion);
  const format = {
    title: 'Guest link checks',
    body: 'Open the link signed out and use the seeded invoice.',
    category: 'rule' as const,
  };
  await changeProjectContext(service, id, {
    kind: 'remember',
    text: original,
    replaces: original,
    baseVersion: before.teamVersion,
    format,
  });

  const after = await readProjectContext(service, id);
  const text = 'Guest link checks：Open the link signed out and use the seeded invoice.';
  assert.deepEqual(after.memory, [text]);
  assert.equal(after.memoryDetails?.[text]?.original, original);
  assert.equal(after.memoryDetails?.[text]?.category, 'rule');
  assert.ok(
    after.memoryBudget &&
      before.memoryBudget &&
      after.memoryBudget.project < before.memoryBudget.project,
  );
  assert.doesNotMatch(
    after.every.find(({ kind }) => kind === 'memory')?.text ?? '',
    /March files|droidex-memory/,
  );
  await assert.rejects(
    changeProjectContext(service, id, { kind: 'forget', text, baseVersion: before.teamVersion }),
    /Memory changed/,
  );
  assert.deepEqual((await readProjectContext(service, id)).memory, [text]);
});
