import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { home, OLD_HOME, until, wasHeard } from './homeTestSupport.js';

/** Home's timer does not keep Node running, and a tidy-up waits for it. */
async function open(t: TestContext, options?: Parameters<typeof home>[1]) {
  const alive = setInterval(() => undefined, 1_000);
  t.after(() => {
    clearInterval(alive);
  });
  return home(t, options);
}

async function withNotes(t: TestContext) {
  const h = await open(t);
  await h.service.updateMemory(0, [{ text: 'Writes in British English' }]);
  for (const text of ['Likes dark themes', 'Likes dark, calm themes', 'Ships on Thursdays'])
    await h.service.remember(text, undefined, () => undefined);
  const texts = () => h.service.peek(({ memory }) => memory.items.map((item) => item.text));
  /** A tidy-up as far as its turn, with the memory tools Home has in it. */
  const tidy = async () => {
    const turn = h.turns.length;
    await h.service.tidyNow();
    await until(() => h.turns.length > turn);
    const { handlers } = h.runtime.serve(OLD_HOME, 'home');
    return async (name: 'memory_save' | 'memory_forget', input: Record<string, unknown>) => {
      const handler = handlers[name];
      assert.ok(handler);
      return handler(input);
    };
  };
  const end = async (error?: string) => {
    h.runtime.chatTurnEnded(OLD_HOME, '', error);
    h.turns.at(-1)?.end();
    await until(() => !h.service.snapshot().home.busy);
  };
  return { ...h, texts, tidy, end };
}

test('a tidy-up that fails or is cut short changes no note and is tried again, not carried on', async (t) => {
  const h = await withNotes(t);
  await h.service.setTidy(3);
  const before = h.texts();
  const [, dark] = h.service.readRecord().memory.items;
  for (const error of ['The model is overloaded.', undefined]) {
    const call = await h.tidy();
    await call('memory_forget', { id: dark.id });
    assert.deepEqual(h.texts(), before);
    // A failed turn, then one DROIDEX closed in the middle of.
    if (error) await h.end(error);
    else await h.service.recoverHomeTurn();
    assert.deepEqual(h.texts(), before);
    assert.equal(h.service.snapshot().tidy.failed, true);
    assert.ok((h.service.snapshot().tidy.nextAt ?? 0) > Date.now());
    assert.deepEqual(h.service.readRecord().inbox, []);
    await h.service.endHomeHold('updates');
  }
});

test('a tidy-up leaves what the user wrote, changes a fifth at most, and can be undone', async (t) => {
  const h = await withNotes(t);
  const before = h.texts();
  const [own, dark, calm] = h.service.readRecord().memory.items;
  const call = await h.tidy();
  await assert.rejects(call('memory_forget', { id: own.id }), /user wrote/);
  await assert.rejects(call('memory_save', { text: 'Something new' }), /adds no new note/);
  await call('memory_forget', { id: dark.id });
  await assert.rejects(call('memory_forget', { id: calm.id }), /may change or forget 1/);
  await h.end();
  await until(() => !h.service.snapshot().tidy.running);
  assert.deepEqual(h.texts(), [before[0], before[2], before[3]]);

  await h.service.remember('Uses a 14 inch laptop', undefined, () => undefined);
  await h.service.undoTidy();
  assert.deepEqual([...h.texts()].sort(), [...before, 'Uses a 14 inch laptop'].sort());
  assert.equal(h.service.snapshot().tidy.undo, undefined);
});

test('a tidy-up waits at the usage line, also when a message of the user’s goes past it', async (t) => {
  const h = await open(t, { usedPercent: 99 });
  for (const text of ['One', 'Two', 'Three', 'Four'])
    await h.service.remember(text, undefined, () => undefined);
  await h.service.tidyNow();
  await until(() => h.service.snapshot().home.waiting !== undefined);
  assert.equal(h.turns.length, 0);
  await h.runtime.send('Hello');
  await until(() => wasHeard(h.service));
  assert.equal(h.turns.length, 1);
  assert.doesNotMatch(h.turns[0].prompt, /tidy/i);
  assert.equal(h.service.readRecord().tidy?.run, undefined);
});
