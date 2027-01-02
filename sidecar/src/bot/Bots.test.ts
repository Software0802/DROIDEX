import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotCommand, BotReply } from '@droidex/protocol';
import { deferred } from '../testing/deferred.js';
import { botRecordPath } from './botDirectory.js';
import { createBotCommandHandler } from './bridge.js';
import { Bots, type OpenBot } from './Bots.js';
import { BotRuntime } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { botStoreDirectory } from './botStore.js';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

type Input = BotCommand extends infer Command
  ? Command extends BotCommand
    ? Omit<Command, 'requestId'>
    : never
  : never;

const noNativeRequests = {
  pendingApprovals: () => [],
  respondToApproval: () => Promise.resolve(false),
  isQuestionPending: () => false,
  answerQuestion: () => Promise.resolve(false),
  userChat: () => undefined,
  note: () => undefined,
  appQuestion: () => undefined,
  followUser: () => undefined,
};

/** A saved Bot from before there were several: commitment c_1 with a running writer. */
async function oldBot(t: TestContext) {
  const h = await setupWatchHarness(t, undefined, true);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.runtime.stop();
  await h.service.setAsksBots(false);
  const legacyFile = join(botStoreDirectory(h.dir), 'bot.json');
  const dedicatedRootDir = join(h.dir, 'dedicated');

  const load = async () => {
    const opened = new Map<string, OpenBot>();
    const bots = await Bots.load({
      historyDirectory: h.dir,
      userDataDirectory: h.dir,
      dedicatedRoot: { env: { DROIDEX_DATA_ROOT: dedicatedRootDir }, profileDir: h.dir },
      publish: () => undefined,
      limits: h.limits as never,
      createRuntime: (service: BotService) => {
        const runtime = new BotRuntime(service, h.host.host, undefined, noNativeRequests);
        opened.set(
          service.peek((bot) => bot.botId),
          { runtime, service },
        );
        return runtime;
      },
      disableAutomations: () => Promise.resolve(),
      keepAwake: () => undefined,
    });
    t.after(async () => {
      await bots.close();
    });
    const { handle } = createBotCommandHandler(
      () => Promise.resolve(bots),
      () => false,
    );
    let sent = 0;
    const send = (input: Input): Promise<BotReply> =>
      handle({ ...input, requestId: `r${String((sent += 1))}` });
    const snapshot = async (botId: string) => {
      const reply = await send({ type: 'bot.snapshot', botId });
      assert.equal(reply.type, 'bot.snapshot');
      return reply.snapshot;
    };
    return { bots, opened, send, snapshot };
  };
  const delivered = () => h.host.delivered;
  return {
    load,
    legacyFile,
    dedicatedRootDir,
    folder: botStoreDirectory(h.dir),
    delivered,
    host: h.host.host,
    holdDelivery: h.setDeliverSettle,
    onLimitsRead: h.setOnLimitsRead,
  };
}

test('the saved Bot becomes the first one with everything it had', async (t) => {
  const { load, legacyFile } = await oldBot(t);
  const before = JSON.parse(await readFile(legacyFile, 'utf8')) as {
    bot: { botId: string; commitments: unknown[] };
  };
  const first = await load();
  const [entry, ...others] = first.bots.roster();
  assert.deepEqual(others, []);
  assert.equal(entry.isFirst, true);
  assert.equal(entry.botId, before.bot.botId);
  // Migrated once into its dedicated directory and retired from legacy history storage.
  assert.equal(existsSync(legacyFile), false);
  const firstDir = first.bots.botDirOf(entry.botId);
  assert.ok(firstDir);
  const migrated = JSON.parse(await readFile(botRecordPath(firstDir), 'utf8')) as {
    bot: { botId: string; commitments: unknown[]; homeFolder: string };
  };
  assert.equal(migrated.bot.botId, before.bot.botId);
  assert.deepEqual(migrated.bot.commitments, before.bot.commitments);
  assert.equal(migrated.bot.homeFolder, firstDir);

  // A later Bot whose file is damaged leaves only itself out.
  const botId = await first.bots.create({ name: 'Two', role: '', appearance: '{}' });
  const secondDir = first.bots.botDirOf(botId);
  assert.ok(secondDir);
  await first.bots.close();
  await writeFile(botRecordPath(secondDir), '{');
  const again = await load();
  assert.deepEqual(
    again.bots.roster().map((bot) => [bot.botId, bot.error === undefined]),
    [
      [entry.botId, true],
      [botId, false],
    ],
  );
  assert.equal((await again.snapshot(entry.botId)).activity.length, 1);
});

test('a Bot reads only its own chat, memory and tasks, also after a pause and a removal', async (t) => {
  const { load } = await oldBot(t);
  const { bots, opened, send, snapshot } = await load();
  const [{ botId: first }] = bots.roster();
  const firstDir = bots.botDirOf(first);
  assert.ok(firstDir);
  const firstRecordFile = botRecordPath(firstDir);
  const remembered = await send({
    type: 'bot.memory.update',
    botId: first,
    expectedRevision: (await snapshot(first)).memory.revision,
    items: [{ text: 'Releases go out on Thursdays.' }],
  });
  assert.equal(remembered.type === 'bot.result' && remembered.ok, true);
  const second = await bots.create({ name: 'Two', role: 'Answers questions.', appearance: '{}' });
  const secondDir = bots.botDirOf(second);
  assert.ok(secondDir);

  const own = await snapshot(second);
  assert.equal((await snapshot(first)).delegation.autonomy, undefined);
  assert.equal(own.delegation.autonomy, 'off');
  assert.equal(own.instructions.text, 'Answers questions.');
  assert.deepEqual(own.memory.items, []);
  assert.deepEqual(own.activity, []);
  const page = await send({ type: 'bot.home.read', botId: second });
  assert.deepEqual(page.type === 'bot.home.page' && page.messages, []);
  const task = await send({ type: 'bot.activity.read', botId: second, commitmentId: 'c_1' });
  assert.notEqual(task.type, 'bot.activity.detail');
  const chat = await send({ type: 'bot.chat.read', botId: second, chat: WRITER_CHAT });
  assert.notEqual(chat.type, 'bot.chat.page');
  assert.equal(opened.get(second)?.runtime.owns(WRITER_CHAT), false);
  assert.equal(opened.get(first)?.runtime.owns(WRITER_CHAT), true);
  // Home may read its Bot's own save; a spawned child reads only its own workspace, never its Bot's private record.
  const firstHome = (await snapshot(first)).home.activeAppSessionId;
  assert.ok(firstHome);
  assert.equal(bots.dataOf(firstHome)?.record, firstRecordFile);
  assert.equal(bots.dataOf(WRITER_CHAT)?.record, undefined);
  assert.ok(bots.dataOf(WRITER_CHAT)?.folder);

  await send({ type: 'bot.pause', botId: second });
  assert.equal((await snapshot(first)).paused, false);
  assert.deepEqual((await snapshot(second)).memory.items, []);

  const removed = opened.get(second);
  assert.ok(removed);
  const saved = await readFile(firstRecordFile, 'utf8');
  await bots.remove(second);
  const gone = await send({ type: 'bot.snapshot', botId: second });
  assert.equal(gone.type === 'bot.result' && gone.ok, false);
  // A write that was on its way does not bring its file back.
  await assert.rejects(removed.service.updateInstructions(0, 'Late'), /was removed/);
  await removed.service.idle();
  assert.equal(existsSync(botRecordPath(secondDir)), false);
  assert.equal(await readFile(firstRecordFile, 'utf8'), saved);
  await assert.rejects(bots.remove(first), /cannot be removed/);
});

const QUESTION = 'Which day do releases go out?';

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'It never happened.');
    await new Promise(setImmediate);
  }
}

/** The first Bot may ask a second one, which holds a note and a role of its own. */
async function twoBots(t: TestContext) {
  const saved = await oldBot(t);
  const loaded = await saved.load();
  const [{ botId: first }] = loaded.bots.roster();
  const second = await loaded.bots.create({
    name: 'Two',
    role: 'Knows releases.',
    appearance: '{}',
  });
  for (const [botId, note] of [
    [first, 'FIRST-SECRET'],
    [second, 'SECOND-SECRET'],
  ]) {
    const { memory } = await loaded.snapshot(botId);
    await loaded.send({
      type: 'bot.memory.update',
      botId,
      expectedRevision: memory.revision,
      items: [{ text: note }],
    });
  }
  const asker = loaded.opened.get(first);
  const helper = loaded.opened.get(second);
  assert.ok(asker?.runtime.desk && helper);
  const desk = asker.runtime.desk;
  const answering = async () => {
    await until(() => saved.delivered().some(({ prompt }) => prompt.includes(QUESTION)));
    const sent = saved.delivered().find(({ prompt }) => prompt.includes(QUESTION));
    assert.ok(sent);
    return sent;
  };
  return { ...saved, ...loaded, first, second, asker, helper, desk, answering };
}

const helpShown = ({ service }: OpenBot) =>
  service.peek(({ conversation }) => conversation.filter(({ kind }) => kind === 'help'));

test('Home can request an idle Bot deletion and only the user can settle it', async (t) => {
  const h = await twoBots(t);
  const { service } = h.helper;
  const opened = await h.send({ type: 'bot.open', botId: h.second });
  assert.equal(opened.type, 'bot.snapshot');
  const chat = opened.snapshot.home.activeAppSessionId;
  assert.ok(chat);
  const { delete_bot: request } = h.bots.serve(chat, 'home').handlers;
  assert.ok(request);
  const target = await h.bots.create({ name: 'Specialist', role: '', appearance: '{}' });
  await assert.rejects(request({ bot: target }), /active Home turn/);

  const hold = deferred();
  h.holdDelivery(() => hold.promise);
  const original = h.host.create;
  h.host.create = (command, id, launch) => {
    const firstTurn = launch.firstTurn;
    if (id !== chat || !firstTurn) return original(command, id, launch);
    return original(command, id, {
      ...launch,
      firstTurn: {
        ...firstTurn,
        dispatched: (receipt) =>
          firstTurn.dispatched(
            Promise.resolve(receipt).then((value) =>
              value.status === 'accepted' ? { ...value, settled: hold.promise } : value,
            ),
          ),
      },
    });
  };
  try {
    await h.send({ type: 'bot.home.send', botId: h.second, text: 'Delete the Specialist.' });
    await until(() =>
      h
        .delivered()
        .some(({ id, prompt }) => id === chat && prompt.includes('Delete the Specialist.')),
    );
    await assert.rejects(request({ bot: h.second }), /cannot delete itself/);
    await assert.rejects(request({ bot: h.first }), /own Bot cannot be removed/);
    const first = await request({ bot: 'Specialist' });
    assert.deepEqual(await request({ bot: target }), first);
    const [card] = (await h.snapshot(h.second)).decisions;
    assert.equal(card.subject.kind, 'delete-bot');
    assert.ok(card.awaitsUser);
    assert.ok(h.bots.roster().some(({ botId }) => botId === target));
    await assert.rejects(
      service.beginDecisionSettlement(
        card.id,
        card.revision,
        { by: 'rule', eventId: 'rule' },
        { kind: 'approve' },
      ),
      /Only the user/,
    );
    const approve = () =>
      h.send({
        type: 'bot.decision.settle',
        botId: h.second,
        decisionId: card.id,
        revision: card.revision,
        choice: { kind: 'approve' },
      });
    const [answer, repeat] = await Promise.all([approve(), approve()]);
    assert.equal(answer.type, 'bot.decision.settled');
    assert.equal(repeat.type, 'bot.decision.settled');
    assert.deepEqual(repeat.decision, answer.decision);
    assert.equal(answer.decision.state, 'approved');
    assert.ok(!h.bots.roster().some(({ botId }) => botId === target));
    assert.equal(h.bots.botDirOf(target), undefined);
  } finally {
    hold.resolve();
    h.host.create = original;
  }
});

test('a deletion card stays expired after the switch is turned back on or its target finishes work', async (t) => {
  const h = await twoBots(t);
  const request = (turn: string) => h.desk.requestRemoval(h.second, turn, () => undefined);
  const approve = ({ id, revision }: Awaited<ReturnType<typeof request>>) =>
    h.send({
      type: 'bot.decision.settle',
      botId: h.first,
      decisionId: id,
      revision,
      choice: { kind: 'approve' },
    });
  const setting = (on: boolean) => h.send({ type: 'bot.deletes.set', botId: h.first, on });
  assert.equal((await h.snapshot(h.first)).deletesBots, true);
  const disabled = await request('first');
  await setting(false);
  await assert.rejects(request('blocked'), /turned off/);
  assert.equal((await h.snapshot(h.second)).deletesBots, true);
  const child = await h.desk.create({ name: 'Inherited', role: '' }, 'inherited', () => undefined);
  assert.ok('botId' in child && typeof child.botId === 'string');
  assert.equal((await h.snapshot(child.botId)).deletesBots, false);
  await setting(true);
  assert.match(JSON.stringify(await approve(disabled)), /turned off/);

  const busy = await request('idle');
  const { messageId } = await h.helper.service.queueHomeMessage('Hold for later');
  await assert.rejects(request('busy'), /work in progress or waiting/);
  await h.helper.service.withdrawHomeMessage(messageId);
  await h.bots.idle();
  assert.match(JSON.stringify(await approve(busy)), /work/);
  const changed = await request('before rename');
  await h.helper.service.updateProfile(0, { name: 'Renamed' });
  await h.bots.idle();
  assert.match(JSON.stringify(await approve(changed)), /changed/);

  const source = h.opened.get(child.botId)?.runtime.desk;
  assert.ok(source);
  await h.send({ type: 'bot.deletes.set', botId: child.botId, on: true });
  const outgoing = await source.requestRemoval(h.second, 'before removal', () => undefined);
  await h.bots.remove(child.botId);
  const orphaned = await h.send({
    type: 'bot.decision.settle',
    botId: child.botId,
    decisionId: outgoing.id,
    revision: outgoing.revision,
    choice: { kind: 'approve' },
  });
  assert.match(JSON.stringify(orphaned), /removed/);
  await h.helper.service.queueHomeMessage('Still queued when manually removed');
  await h.bots.remove(h.second);
  assert.ok(!h.bots.roster().some(({ botId }) => botId === h.second));
});

test('restart preserves open cards and only completes deletions whose approved marker was saved', async (t) => {
  const h = await twoBots(t);
  const begun = await h.desk.requestRemoval(h.second, 'before quit', () => undefined);
  const next = await h.bots.create({ name: 'After approval', role: '', appearance: '{}' });
  const marked = await h.desk.requestRemoval(next, 'before quit', () => undefined);
  const idle = await h.bots.create({ name: 'Still waiting', role: '', appearance: '{}' });
  const open = await h.desk.requestRemoval(idle, 'before quit', () => undefined);
  for (const { id, revision } of [begun, marked])
    await h.asker.service.beginDecisionSettlement(
      id,
      revision,
      { by: 'user', eventId: id },
      { kind: 'approve' },
    );
  await h.opened
    .get(next)
    ?.service.markRemoving({ decisionId: marked.id, requireCurrent: () => undefined });
  const nextDir = h.bots.botDirOf(next);
  assert.ok(nextDir);
  await h.bots.close();

  const restored = await h.load();
  await restored.bots.start();
  assert.deepEqual(
    restored.bots.roster().map(({ botId }) => botId),
    [h.first, h.second, idle],
  );
  assert.equal(existsSync(botRecordPath(nextDir)), false);
  const { decisions } = await restored.snapshot(h.first);
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  assert.equal(byId.get(open.id)?.awaitsUser, true);
  assert.equal(byId.get(marked.id)?.state, 'approved');
  assert.match(byId.get(begun.id)?.unavailableReason ?? '', /closed before deletion began/);
  const retry = await restored.send({
    type: 'bot.decision.settle',
    botId: h.first,
    decisionId: marked.id,
    revision: marked.revision,
    choice: { kind: 'approve' },
  });
  assert.equal(retry.type, 'bot.decision.settled');
  assert.equal(retry.decision.state, 'approved');
});

test('only the question goes to the asked Bot and only its answer comes back, on the lower permission', async (t) => {
  const h = await twoBots(t);
  const ask = () => h.desk.ask(h.second, QUESTION, 'low', 'turn', () => undefined);
  await assert.rejects(ask(), /has not let you/);
  await h.send({ type: 'bot.asks.set', botId: h.first, on: true });
  const { revision, ...delegation } = (await h.snapshot(h.second)).delegation;
  await h.send({
    type: 'bot.delegation.update',
    botId: h.second,
    expectedRevision: revision,
    delegation: { ...delegation, autonomy: 'high' },
  });

  await ask();
  const chat = await h.answering();
  assert.equal(chat.prompt.includes('SECRET'), false);
  const { guidance, handlers } = h.bots.serve(chat.id, 'home');
  assert.match(guidance, /Knows releases/);
  assert.equal(guidance.includes('SECRET'), false);
  assert.deepEqual(handlers, {});
  assert.equal(h.bots.autonomyOf(chat.id), 'low');
  // It reads neither Bot's save, its own included.
  assert.equal(h.bots.dataOf(chat.id)?.record, undefined);

  h.bots.chatTurnEnded(chat.id, 'On Thursdays.');
  await until(() => JSON.stringify(helpShown(h.asker)).includes('answered'));
  await until(() => !h.helper.service.peek(({ helps }) => helps?.length));
  const firstDir = h.bots.botDirOf(h.first);
  const secondDir = h.bots.botDirOf(h.second);
  assert.ok(firstDir && secondDir);
  const asked = await readFile(botRecordPath(firstDir), 'utf8');
  assert.match(asked, /On Thursdays\./);
  assert.equal(asked.includes('SECOND-SECRET'), false);
  assert.equal((await readFile(botRecordPath(secondDir), 'utf8')).includes('FIRST-SECRET'), false);
});

test('a restart neither sends a begun question again nor leaves the asker waiting', async (t) => {
  const h = await twoBots(t);
  await h.send({ type: 'bot.asks.set', botId: h.first, on: true });
  await h.desk.ask(h.second, QUESTION, 'high', 'turn', () => undefined);
  await h.answering();
  h.bots.stop();
  await h.bots.settled();
  await h.bots.idle();
  const sent = () => h.delivered().filter(({ prompt }) => prompt.endsWith(QUESTION)).length;
  assert.equal(sent(), 1);

  const again = await h.load();
  await again.bots.start();
  const asker = again.opened.get(h.first);
  const helper = again.opened.get(h.second);
  assert.ok(asker && helper);
  assert.match(JSON.stringify(helpShown(asker)), /"state":"failed"/);
  assert.equal(
    helper.service.peek(({ helps }) => helps?.length ?? 0),
    0,
  );
  assert.equal(sent(), 1);
});

test('Home creates one specialist per request, inherits permissions, and enforces live switches', async (t) => {
  const saved = await oldBot(t);
  const h = await saved.load();
  const [{ botId: first }] = h.bots.roster();
  const { createsBots, asksBots } = await h.snapshot(first);
  assert.deepEqual({ createsBots, asksBots }, { createsBots: true, asksBots: false });
  const opened = await h.send({ type: 'bot.open', botId: first });
  assert.equal(opened.type, 'bot.snapshot');
  const segment = opened.snapshot.home.activeAppSessionId;
  assert.ok(segment);
  const { create_bot: create, ask_bot: ask } = h.bots.serve(segment, 'home').handlers;
  assert.ok(create && ask);
  const input = { name: '发布核对员', role: '用中文确认发布检查。' };
  await assert.rejects(create(input), /active Home turn|message from the user/);

  const hold = deferred();
  saved.holdDelivery(() => hold.promise);
  const original = saved.host.create;
  saved.host.create = (command, id, launch) => {
    const firstTurn = launch.firstTurn;
    if (id !== segment || !firstTurn) return original(command, id, launch);
    return original(command, id, {
      ...launch,
      firstTurn: {
        ...firstTurn,
        dispatched: (receipt) =>
          firstTurn.dispatched(
            Promise.resolve(receipt).then((value) =>
              value.status === 'accepted' ? { ...value, settled: hold.promise } : value,
            ),
          ),
      },
    });
  };
  try {
    const prompt = '请创建发布核对员，然后发送测试消息。';
    await h.send({ type: 'bot.home.send', botId: first, text: prompt });
    await until(() =>
      saved.delivered().some(({ id, prompt: text }) => id === segment && text.includes(prompt)),
    );
    await h.send({ type: 'bot.creates.set', botId: first, on: false });
    await assert.rejects(create(input), /Creating Bots is disabled/);
    assert.equal(h.bots.roster().length, 1);

    await h.send({ type: 'bot.creates.set', botId: first, on: true });
    const [added, repeated] = await Promise.all([create(input), create(input)]);
    assert.deepEqual(repeated, added);
    assert.ok('botId' in added && typeof added.botId === 'string');
    const target = added.botId;
    const child = await h.snapshot(target);
    assert.equal(h.bots.roster().length, 2);
    assert.equal(child.profile.name, input.name);
    assert.equal(child.instructions.text, input.role);
    assert.equal(child.createsBots, true);
    assert.equal(child.asksBots, false);
    assert.equal(child.delegation.autonomy, 'off');
    assert.equal(child.delegation.anyFolder, false);
    assert.deepEqual(child.delegation.workspaces, []);
    const request = { bot: target, request: '请回复验收暗号。' };
    await assert.rejects(ask(request), /has not let you/);
    await h.send({ type: 'bot.asks.set', botId: first, on: true });
    assert.deepEqual(await ask(request), await ask(request));
    await until(() => saved.delivered().some(({ prompt: text }) => text.endsWith(request.request)));
    const calls = saved.delivered().filter(({ prompt: text }) => text.endsWith(request.request));
    assert.equal(calls.length, 1);
    const isolated = h.bots.serve(calls[0].id, 'home');
    assert.match(isolated.guidance, /用中文确认发布检查/);
    assert.deepEqual(isolated.handlers, {});
    h.bots.chatTurnEnded(calls[0].id, '已收到发布检查。');
    const asker = h.opened.get(first);
    assert.ok(asker);
    await until(() =>
      helpShown(asker).some((item) => item.kind === 'help' && item.answer === '已收到发布检查。'),
    );
    const replay = await ask(request);
    assert.ok('status' in replay && replay.status === 'answered');
    await h.send({ type: 'bot.asks.set', botId: first, on: false });
    await assert.rejects(ask(request), /has not let you/);
    assert.equal((await h.snapshot(target)).createsBots, true);
  } finally {
    hold.resolve();
  }
});

test('completed messages still count per turn and per sender, across reloads', async (t) => {
  const h = await twoBots(t);
  await h.send({ type: 'bot.asks.set', botId: h.first, on: true });
  const send = async (desk: typeof h.desk, turn: string, index: number) => {
    const { requestId } = await desk.ask(
      h.second,
      `${QUESTION} ${index}`,
      'off',
      turn,
      () => undefined,
    );
    await desk.settle(requestId, { state: 'answered', answer: 'Thursday', quiet: true });
  };
  for (let i = 0; i < 3; i += 1) await send(h.desk, 'one', i);
  await assert.rejects(send(h.desk, 'one', 3), /turn has sent its 3/);
  for (let i = 0; i < 3; i += 1) await send(h.desk, 'two', i);
  await h.bots.close();
  const after = await h.load();
  const desk = after.opened.get(h.first)?.runtime.desk;
  assert.ok(desk);
  await assert.rejects(send(desk, 'three', 0), /6 messages.*5 minutes/);
});

test('disabling sending cancels a question that is still waiting for account admission', async (t) => {
  const h = await twoBots(t);
  await h.send({ type: 'bot.asks.set', botId: h.first, on: true });
  let checking = false;
  const admission = deferred();
  h.onLimitsRead(() => {
    checking = true;
    return admission.promise;
  });
  const ask = () => h.desk.ask(h.second, QUESTION, 'off', 'turn', () => undefined);
  try {
    const { requestId } = await ask();
    await until(() => checking);
    await h.send({ type: 'bot.asks.set', botId: h.first, on: false });
    await h.send({ type: 'bot.asks.set', botId: h.first, on: true });
    assert.deepEqual(await ask(), { requestId, status: 'cancelled' });
    assert.ok(
      helpShown(h.helper).some(
        (item) => item.kind === 'help' && item.id === requestId && item.state === 'cancelled',
      ),
    );
  } finally {
    admission.resolve();
    h.onLimitsRead(undefined);
  }
  await h.bots.idle();
  assert.equal(
    h.delivered().some(({ prompt }) => prompt.endsWith(QUESTION)),
    false,
  );
});
