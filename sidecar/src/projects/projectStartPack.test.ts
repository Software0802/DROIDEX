import assert from 'node:assert/strict';
import { symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { approxTokens } from '../library/approxTokens.js';
import { project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { briefForStart, parseBrief } from './formats.js';
import {
  changeProjectContext,
  packText,
  readProjectContext,
  readProjectStart,
  searchNotes,
} from './projectStartPack.js';

/** A Project whose workers' first messages are kept. */
async function launches(t: TestContext) {
  const p = await project(t);
  await p.call('update_plan', { reason: 'Divide the work', tasks: tasks.slice(0, 3) });
  const sent = new Map<string, string>();
  const startWorker = p.port.startWorker;
  p.port.startWorker = (input, bind) =>
    startWorker(input, async (assignment) => {
      const message = await bind(assignment);
      sent.set(input.taskId, message);
      return message;
    });
  const context = () => readProjectContext(p.service, p.id);
  const change = (value: Parameters<typeof changeProjectContext>[2]) =>
    changeProjectContext(p.service, p.id, value);
  const brief = async (task: string) => (await p.read(`tasks/${task}/BRIEF.md`)).content;
  function worker(taskId: string) {
    const found = p.service.leadRecord(p.id).tasks.find(({ id }) => id === taskId)?.workers[0];
    assert.ok(found?.appSessionId && found.assignmentId);
    const { appSessionId, assignmentId } = found;
    const role = { projectId: p.id, role: 'worker', taskId, workerId: found.id } as const;
    return toolCaller(
      createProjectMcpServer(role, p.service, {
        currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex' }),
      }),
    );
  }
  return { ...p, sent, context, change, brief, worker };
}

test('worker startup matches Context and keeps shared rules and pinned notes on demand', async (t) => {
  const { call, change, context, brief, sent, worker } = await launches(t);
  const team = (await context()).teamVersion ?? '';
  await change({ kind: 'instructions', text: '升级：保留任何消息。', baseVersion: team });
  await change({
    kind: 'remember',
    text: 'Database：Start the test database before running tests.',
  });
  await change({ kind: 'note', title: 'Words we use', body: 'A lead plans.' });
  await change({ kind: 'pin', path: 'notes/words-we-use.md', pinned: true });
  await call('start_agent', start);
  const before = await context();
  assert.equal(sent.get('T1'), `${await brief('T1')}\n\n${packText(before.every)}`);
  assert.equal(before.tokens, approxTokens(packText(before.every)));
  assert.match(
    await worker('T1')('read_team', { file: 'team' }),
    /升级：保留任何消息。[^]*Database/,
  );
  assert.doesNotMatch(sent.get('T1') ?? '', /升级：保留任何消息。|Database/);
  assert.doesNotMatch(sent.get('T1') ?? '', /Start the test database|words-we-use|A lead plans/);
  assert.equal(before.notes.find(({ path }) => path === 'notes/words-we-use.md')?.pinned, true);

  await change({ kind: 'forget', text: 'Database：Start the test database before running tests.' });
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Restart' });
  await call('start_agent', { ...start, worker: 'W1' });
  const restarted = sent.get('T1') ?? '';
  assert.ok(restarted.startsWith('You are continuing T1/W1.'));
  assert.ok(restarted.endsWith(packText((await context()).every)));
  assert.doesNotMatch(restarted, /Database|A lead plans/);
});

test('the first message includes only the assigned brief and authorized start projection', async (t) => {
  const { call, change, context, brief, sent, service, root, id, worker } = await launches(t);
  const other = await service.create({
    name: 'Other',
    goal: 'Elsewhere',
    cwd: root,
    lead: { provider: 'claude' },
  });
  await changeProjectContext(service, other.id, {
    kind: 'remember',
    text: 'Other project：Only the other Project knows this.',
  });
  await change({
    kind: 'instructions',
    text: 'Review：Keep it small.',
    baseVersion: (await context()).teamVersion ?? '',
  });
  await change({
    kind: 'lead-instructions',
    text: 'Dispatch：Use the private lead roster.',
    baseVersion: (await context()).teamVersion ?? '',
  });
  await change({
    kind: 'remember',
    text: 'Database：Start the test database before running tests.',
  });
  await service.writeFile(
    id,
    'tasks/T2/HANDOFF.md',
    '# T2 handoff\nstatus: done\nupdated: today\nsummary: Only T2 reads this.\n',
  );
  const privateView = (await context()).firstMateMemory;
  assert.ok(privateView);
  await call('remember', {
    section: 'firstMateMemory',
    text: 'SYNTHETIC-LEAD-ONLY-42',
    base_version: privateView.version,
  });
  assert.match(await call('read_team', { file: 'first_mate_memory' }), /SYNTHETIC-LEAD-ONLY-42/);
  await call('start_agent', start);
  const sentText = sent.get('T1') ?? '';
  assert.doesNotMatch(sentText, /Review：Keep it small|SYNTHETIC-LEAD-ONLY-42/);
  assert.equal(sentText, `${await brief('T1')}\n\n${packText((await context()).every)}`);
  assert.doesNotMatch(
    sentText,
    /private lead roster|Dispatch|other Project knows|Only T2|Start the test database/,
  );
  assert.match(
    (await readProjectStart(service, id, 'lead')).text,
    /Dispatch：Use the private lead roster/,
  );
  assert.match((await readProjectStart(service, id, 'lead')).text, /SYNTHETIC-LEAD-ONLY-42/);
  const member = worker('T1');
  assert.doesNotMatch(
    await member('read_team', { file: 'all' }),
    /Dispatch|private lead roster|Start the test database/,
  );
  assert.match(
    await member('read_team', { file: 'decision', name: 'Database' }),
    /Start the test database/,
  );
  assert.doesNotMatch(
    (await service.memory.readForAgent(id, 'visitor', 'team')).content,
    /Dispatch|private lead roster/,
  );
  const copy = await service.copyReadOnlyFromProject(id, 'TEAM.md', other.id, 'shared-memory', {
    explicitlySelectedByUser: true,
  });
  const copied = (await service.readFile(other.id, copy.targetPath)).content;
  assert.match(copied, /Review：Keep it small/);
  assert.doesNotMatch(copied, /Dispatch|private lead roster/);
});

test('temporary brief rules end only on accepted delivery and stay in the saved brief', async (t) => {
  const { call, brief, sent } = await launches(t);
  const temporary = 'Keep the demo read-only until the migration check is accepted.';
  await call('start_agent', {
    ...start,
    task: 'T2',
    temporary_rule: { until_task: 'T1', text: temporary },
  });
  const stored = await brief('T2');
  assert.ok(stored.includes(temporary));
  assert.ok(sent.get('T2')?.includes(temporary));
  const parsed = parseBrief(stored, 'T2');
  assert.ok(parsed.ok);
  assert.ok(
    briefForStart(parsed.value, [{ id: 'T1', state: 'done', unaccepted: true }]).includes(
      temporary,
    ),
  );
  assert.ok(
    briefForStart(parsed.value, [{ id: 'T1', state: 'done', cancelled: true }]).includes(temporary),
  );
  assert.ok(!briefForStart(parsed.value, [{ id: 'T1', state: 'done' }]).includes(temporary));
  assert.equal(await brief('T2'), stored);
});

test('an empty Project adds only the on-demand lookup hint', async (t) => {
  const { service, root } = await launches(t);
  const empty = await service.create({
    name: 'Empty',
    goal: 'Nothing yet',
    cwd: root,
    lead: { provider: 'claude' },
  });
  const { every, tokens } = await readProjectContext(service, empty.id);
  assert.match(packText(every), /^Use read_team/);
  assert.equal(tokens, approxTokens(packText(every)));
});

test('a worker can write task notes and cannot publish lasting memory', async (t) => {
  const { call, change, context, worker } = await launches(t);
  const original = 'Default port: Use port 4100 for the test server.';
  const text = 'Default port：Use port 4100 for the test server.';
  await change({ kind: 'remember', text: original });
  await call('start_agent', start);
  const member = worker('T1');
  await assert.rejects(member('remember', { text: original }), /remember/);
  await member('write_note', { title: 'Port test', text: 'Verified the test server.' });
  const stored = await context();
  assert.deepEqual(stored.memory, [text]);
  assert.equal(stored.memoryDetails?.[text]?.original, original);
  assert.equal(stored.memoryDetails?.[text]?.category, 'environment');
  assert.doesNotMatch(await member('read_team', { file: 'team' }), /4100|droidex-memory/);
  assert.match(
    await member('read_team', { file: 'decision', name: 'Default port' }),
    /Use port 4100/,
  );
});

test('a task lists and opens notes without loading them in its start prompt', async (t) => {
  const { call, change, brief, worker, sent } = await launches(t);
  await change({ kind: 'note', title: 'Long note', body: 'word '.repeat(2_000) });
  await call('start_agent', start);
  assert.doesNotMatch(sent.get('T1') ?? '', /Long note|word word/);
  const read = worker('T1');
  const all = JSON.parse(await read('read_team', { file: 'all' })) as {
    files: { path: string; content: string }[];
  };
  assert.equal(all.files[0].path, 'tasks/T1/workers/W1/BRIEF.md');
  assert.equal(all.files[0].content, await brief('T1'));
  const list = await read('read_team', { file: 'notes' });
  assert.match(list, /notes\/long-note\.md: Long note, by You/);
  assert.doesNotMatch(list, /word word/);
  assert.match(await read('read_team', { file: 'note', name: 'long-note' }), /word word/);
  await read('read_team', { file: 'note', name: '../TEAM.md' }, /is not a Project file/);
});

test('instructions that cannot be read stop the count instead of reading as none', async (t) => {
  const { id, root, context, change, call, service } = await launches(t);
  const folder = join(root, id);

  // Malformed installed prose stays visible in the cleanup preview.
  await writeFile(join(folder, 'TEAM.md'), '# TEAM\n\nKeep it small, please.\n');
  const raw = await context();
  assert.doesNotMatch(packText(raw.every), /Keep it small/);
  assert.match(raw.memoryCleanup?.entries[0].text ?? '', /Keep it small, please\./);
  await call('start_agent', start, /Review TEAM.md/);
  assert.equal(raw.teamVersion, undefined);

  await writeFile(join(root, 'elsewhere.md'), 'private');
  await unlink(join(folder, 'TEAM.md'));
  await symlink(join(root, 'elsewhere.md'), join(folder, 'TEAM.md'));
  await assert.rejects(context(), /must not link/);
  assert.equal(service.read(id).name, 'Release');
  await assert.rejects(
    change({ kind: 'note', path: 'notes/missing.md', title: 'x', body: 'y' }),
    /does not exist/,
  );
});

test('the user edits their own words only, and from the version they read', async (t) => {
  const { context, change, call, worker } = await launches(t);
  await call('start_agent', start);
  await worker('T1')('write_note', { title: 'Findings', text: 'The store is JSON.' });
  await assert.rejects(
    change({ kind: 'note', path: 'notes/findings.md', title: 'Mine', body: 'Changed' }),
    /Only your own notes/,
  );
  const note = (await context()).notes.find(({ path }) => path === 'notes/findings.md');
  assert.equal(note?.title, 'Findings');
  assert.equal(note?.by, 'Build T1');

  const { teamVersion } = await context();
  assert.ok(teamVersion);
  await change({
    kind: 'instructions',
    text: 'Owner：Inspect this meanwhile.',
    baseVersion: teamVersion,
  });
  await assert.rejects(
    change({ kind: 'instructions', text: 'Mine：Check it.', baseVersion: teamVersion }),
    /changed since you read it/,
  );
  const next = (await context()).teamVersion ?? '';
  await change({
    kind: 'instructions',
    text: 'First：Carry on.\nSecond：Other direction.',
    baseVersion: next,
  });
  assert.equal((await context()).instructions, 'First：Carry on.\nSecond：Other direction.');
});

test('an older note reads by its first sentence on the page, and a task is told no more than before', async (t) => {
  const { context, change, service, id } = await launches(t);
  const write = (path: string, body: string) =>
    service.writeFile(id, path, `by T1 (Codex), 5:00 PM\n\n${body}`);
  await write('notes/note-82.md', '升级到 1.8.4 后先看替换日志。再打开项目。\n');
  await write('notes/note.md', '');

  const before = await context();
  const titles = () => before.notes.map(({ title }) => title);
  assert.ok(titles().includes('升级到 1.8.4 后先看替换日志'));
  assert.ok(titles().includes('Untitled note'));
  assert.doesNotMatch(packText(before.every), /notes\/note-82\.md/);
  assert.doesNotMatch(packText(before.every), /替换日志/);

  // The list carries no one else's words, so they are searched where they are.
  assert.ok(before.notes.every(({ body }) => body === undefined));
  assert.deepEqual(await searchNotes(service, id, '打开项目'), ['notes/note-82.md']);

  await change({ kind: 'pin', path: 'notes/note-82.md', pinned: true });
  const pinned = (await context()).notes.find(({ path }) => path === 'notes/note-82.md');
  assert.equal(pinned?.title, '升级到 1.8.4 后先看替换日志');
  assert.ok(pinned.pinned);
});

test('an oversized installed Project still starts a worker with a cleanup warning', async (t) => {
  const { call, context, change, service, id, sent } = await launches(t);
  const file = join(service.read(id).folder, 'TEAM.md');
  const original = (await service.readFile(id, 'TEAM.md')).content
    .replace('## Rules\n', `## Rules\n- Older instructions：${'字'.repeat(1000)}\n`)
    .replace(
      '## Decisions\n',
      `## Decisions\n${Array.from({ length: 17 }, (_, index) => `- Past ${index}：${'歷'.repeat(150)}`).join('\n')}\n`,
    );
  await writeFile(file, original);
  const before = await context();
  assert.match(before.memoryProblems?.join(' ') ?? '', /over|16 or fewer/);

  const started = await call('start_agent', start);
  assert.match(started, /"state":"working"/);
  assert.match(started, /Review cleanup/);
  assert.ok(sent.get('T1')?.endsWith(packText(before.every)));
  assert.match(sent.get('T1') ?? '', /Use read_team/);
  assert.doesNotMatch(sent.get('T1') ?? '', /字{50}|歷{50}/);
  await assert.rejects(
    change({ kind: 'remember', text: 'New decision：Use a test workspace.' }),
    /over|16 or fewer/,
  );
  assert.equal((await service.readFile(id, 'TEAM.md')).content, original);
});

test('one-time memory cleanup checks the preview version and keeps only permitted history visible', async (t) => {
  const { call, context, change, service, id, open } = await launches(t);
  const file = join(service.read(id).folder, 'TEAM.md');
  const before = [
    '# TEAM',
    '',
    '## Rules',
    '- Old rule：Original shared restriction.',
    '',
    '## Lead instructions',
    '- Private：Lead only.',
    '',
    '## Decisions',
    ...Array.from({ length: 17 }, (_, index) => `- Past ${index}：${'歷'.repeat(150)}`),
    '',
    '## Routing',
    '',
  ].join('\n');
  await writeFile(file, before);
  const recorded = await context();
  assert.ok(recorded.memoryCleanup);
  assert.match(recorded.instructions, /Old rule/);
  assert.doesNotMatch(packText(recorded.every), /Old rule/);
  assert.doesNotMatch(packText(recorded.every), /Lead only|歷/);
  const draft = {
    rules: 'Safety：Always use a demo workspace.',
    leadRules: 'Lead only：Use the private roster.',
    decisions: 'Feature：Review the input before rendering.',
    privateEntries: recorded.memoryCleanup.entries
      .filter(({ layer }) => layer !== 'rules')
      .map(({ id }) => id),
    discardEntries: [],
  };
  const { version: baseVersion, libraryVersion } = recorded.memoryCleanup;
  const { rules, leadRules, decisions } = draft;
  const submission = { base_version: baseVersion, rules, leadRules, decisions };
  await call('propose_memory_cleanup', { ...submission, base_version: 'stale' }, /changed/);
  await call(
    'propose_memory_cleanup',
    { ...submission, decisions: recorded.memory.join('\n') },
    /Keep 16 or fewer/,
  );
  await call('propose_memory_cleanup', submission);
  const pending = (await context()).memoryCleanup?.proposal;
  assert.ok(pending?.draft);
  assert.deepEqual(pending.draft, {
    rules,
    leadRules,
    decisions,
    privateEntries: recorded.memoryCleanup.entries.map(({ id }) => id),
    discardEntries: [],
  });
  assert.deepEqual((await context()).memoryCleanupPreview?.problems, []);
  assert.deepEqual((await readProjectContext(await open(), id)).memoryCleanup?.proposal, pending);
  await assert.rejects(
    change({ kind: 'memory-proposal', id: pending.id, approve: true }),
    /Use Review cleanup/,
  );
  await call('propose_memory_cleanup', submission);
  const updated = (await context()).memoryCleanup?.proposal;
  assert.ok(updated && updated.id !== pending.id);
  await assert.rejects(
    change({ kind: 'memory-cleanup', baseVersion, libraryVersion, draft, proposalId: pending.id }),
    /proposal changed/,
  );
  const preview = await readProjectContext(service, id, draft);
  assert.deepEqual(preview.memoryCleanupPreview?.problems, []);
  await assert.rejects(
    change({ kind: 'memory-cleanup', baseVersion: 'stale', libraryVersion, draft }),
    /changed/,
  );
  assert.equal((await service.readFile(id, 'TEAM.md')).content, before);
  await change({
    kind: 'memory-cleanup',
    baseVersion,
    libraryVersion,
    draft,
    proposalId: updated.id,
  });
  const current = await context();
  assert.ok(current.memoryCleanup?.appliedAt);
  assert.equal(current.memoryBudget?.project, preview.memoryCleanupPreview?.usage.project);
  const shared = await service.memory.readForAgent(id, 'worker', 'history');
  assert.match(shared.content, /Historical memory[^]*Old rule/);
  assert.doesNotMatch(shared.content, /Private|Past 0/);
  assert.match(
    (await service.memory.readForAgent(id, 'worker', 'history', 'rules-0')).content,
    /Original shared restriction/,
  );
  assert.doesNotMatch(
    (await service.memory.readForAgent(id, 'visitor', 'history')).content,
    /Old rule/,
  );
  await change({ kind: 'memory-cleanup-undo', baseVersion: current.memoryCleanup?.version ?? '' });
  assert.equal((await service.readFile(id, 'TEAM.md')).content, before);
  assert.equal((await readProjectStart(service, id, 'worker')).overBudget, true);
  assert.equal((await context()).memoryCleanup?.proposal, undefined);
  assert.doesNotMatch(
    (await service.memory.readForAgent(id, 'worker', 'history')).content,
    /Old rule/,
  );
});

test('a raw TEAM edit cannot exceed a layer or the combined Project budget', async (t) => {
  const { service, id } = await launches(t);
  const team = await service.readFile(id, 'TEAM.md');
  const long = '漢'.repeat(230);
  const next = team.content.replace(
    '## Rules\n',
    `## Rules\n- A：${long}\n- B：${long}\n- C：${long}\n`,
  );
  await assert.rejects(service.writeFile(id, 'TEAM.md', next, team.version), /Instructions uses/);
  const combined = team.content
    .replace(
      '## Rules\n',
      `## Rules\n- A：${long}\n- B：${long}\n\n## Lead instructions\n- C：${long}\n- D：${'語'.repeat(220)}\n`,
    )
    .replace(
      '## Decisions\n',
      `## Decisions\n- E：${long}\n- F：${long}\n- G：${'字'.repeat(200)}\n`,
    );
  await assert.rejects(
    service.writeFile(id, 'TEAM.md', combined, team.version),
    /Project memory uses/,
  );
  assert.deepEqual(await service.readFile(id, 'TEAM.md'), team);
});
