import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { project } from '../testing/leadToolFixture.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';
import { TIDY_HEADING } from './projectMessages.js';
import { changeProjectContext, readProjectContext } from './projectStartPack.js';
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

/** A Project whose memory holds the user's line and three the lead wrote on its own. */
async function remembered(t: TestContext) {
  const p = await project(t);
  let asked = false;
  p.port.userTurn = () => asked;
  const change = (value: Parameters<typeof changeProjectContext>[2]) =>
    changeProjectContext(p.service, p.id, value);
  await change({ kind: 'remember', text: USER });
  for (const text of OWN) await p.call('remember', { section: 'decisions', text });
  asked = true;
  await p.call('remember', { section: 'decisions', text: ASKED });
  asked = false;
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
  assert.deepEqual(await memory(), [USER, MERGED, OWN[2], ASKED]);
  assert.deepEqual(
    (await context()).tidy.removed.map(({ text }) => text),
    [OWN[1], OWN[0]],
  );
  await assert.rejects(tidy([{ lines: [OWN[2]] }]), /has not asked/);

  await change({ kind: 'tidy-undo' });
  assert.deepEqual([...(await memory())].sort(), [...before].sort());
  assert.deepEqual((await context()).tidy.removed, []);

  // The lead's own remember can write over the user's line, never silently.
  const replaces = USER;
  await call('remember', { section: 'decisions', text: 'Ship on Mondays', replaces });
  assert.deepEqual(
    (await context()).tidy.removed.map(({ text }) => text),
    [replaces],
  );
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
  await p.call('remember', { section: 'decisions', text: 'Only line' });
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

  for (let line = 0; line < 19; line++)
    await p.call('remember', { section: 'decisions', text: `Line ${String(line)}` });
  const first = later();
  await askTidy(p.service, p.id, false, first);
  assert.equal(asks(), 0);
  assert.equal(record().tidy?.dueAt, first + 7 * day);

  await p.call('remember', { section: 'decisions', text: 'Line 19' });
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
  const { h, id, projects, call, record } = await runningWorker(t);
  const lead = record().lead.appSessionId;
  assert.ok(lead);
  const chat = h.provider.session('lead');
  const quiet = () => h.manager.sessionSummary(lead)?.permissionReview;
  const tidyNow = () => changeProjectContext(projects, id, { kind: 'tidy-now' });
  // The worker ends without a report, which is news of its own.
  await chat.waitForPrompts(2);
  await h.waitForIdle();
  await call('remember', { section: 'decisions', text: 'Releases go out on Fridays' });

  await tidyNow();
  await chat.waitForPrompts(3);
  assert.ok(chat.prompts[2]?.includes(TIDY_HEADING));
  assert.equal(quiet(), true);
  await h.waitForIdle();

  await projects.queueWake(id, { kind: 'message', text: 'How is it going?' });
  await tidyNow();
  await chat.waitForPrompts(4);
  assert.ok(chat.prompts[3]?.includes(TIDY_HEADING));
  assert.ok(chat.prompts[3].includes('How is it going?'));
  assert.equal(quiet(), undefined);
});

test('formatting an installed Project memory preserves the original outside the task prompt', async (t) => {
  const { service, id } = await project(t);
  const file = await service.readFile(id, 'TEAM.md');
  const original =
    'Open the link in a signed-out browser. Use the seeded invoice for guest checks.\n\nThe old fixtures folder was named March files.';
  await service.writeFile(
    id,
    'TEAM.md',
    file.content.replace(
      '## Decisions\n',
      `## Decisions\n- ${original.replaceAll('\n', '\n  ')}\n`,
    ),
    file.version,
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
  assert.ok(after.tokens <= before.tokens);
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
