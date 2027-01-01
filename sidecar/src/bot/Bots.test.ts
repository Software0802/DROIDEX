import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotCommand, BotReply } from '@droidex/protocol';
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
  const file = join(botStoreDirectory(h.dir), 'bot.json');

  const load = async () => {
    const opened = new Map<string, OpenBot>();
    const bots = await Bots.load({
      historyDirectory: h.dir,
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
      bots.stop();
      await bots.settled();
      await bots.idle();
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
  return { load, file, folder: botStoreDirectory(h.dir) };
}

test('the saved Bot becomes the first one with everything it had', async (t) => {
  const { load, file, folder } = await oldBot(t);
  const before: unknown = JSON.parse(await readFile(file, 'utf8'));
  const first = await load();
  const [entry, ...others] = first.bots.roster();
  assert.deepEqual(others, []);
  assert.equal(entry.isFirst, true);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), before);

  // A later Bot whose file is damaged leaves only itself out.
  const botId = await first.bots.create({ name: 'Two', role: '', appearance: '{}' });
  await writeFile(join(folder, `${botId}.json`), '{');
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
  const { load, file, folder } = await oldBot(t);
  const { bots, opened, send, snapshot } = await load();
  const [{ botId: first }] = bots.roster();
  const remembered = await send({
    type: 'bot.memory.update',
    botId: first,
    expectedRevision: (await snapshot(first)).memory.revision,
    items: [{ text: 'Releases go out on Thursdays.' }],
  });
  assert.equal(remembered.type === 'bot.result' && remembered.ok, true);
  const second = await bots.create({ name: 'Two', role: 'Answers questions.', appearance: '{}' });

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
  // Which save its session may reach, and so which it is kept out of.
  assert.equal(bots.dataOf(WRITER_CHAT)?.record, file);

  await send({ type: 'bot.pause', botId: second });
  assert.equal((await snapshot(first)).paused, false);
  assert.deepEqual((await snapshot(second)).memory.items, []);

  const removed = opened.get(second);
  assert.ok(removed);
  const saved = await readFile(file, 'utf8');
  await bots.remove(second);
  const gone = await send({ type: 'bot.snapshot', botId: second });
  assert.equal(gone.type === 'bot.result' && gone.ok, false);
  // A write that was on its way does not bring its file back.
  await assert.rejects(removed.service.updateInstructions(0, 'Late'), /was removed/);
  await removed.service.idle();
  assert.deepEqual(
    (await readdir(folder)).filter((n) => n.endsWith('.json')),
    ['bot.json'],
  );
  assert.equal(await readFile(file, 'utf8'), saved);
  await assert.rejects(bots.remove(first), /cannot be removed/);
});
