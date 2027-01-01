// New Bots at their default Supervised, with nobody answering cards: one runs a
// scheduled tidy-up, one saves a note in a chat. Prints what waits and what was saved.
// usage: node tidy-walk.mjs
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SIDE,
  WebSocket,
  chromium,
  newHome,
  openPage,
  startSidecar,
  startWeb,
  until,
} from './lib.mjs';

const home = newHome();
const events = [];
async function connect() {
  const side = await startSidecar(home);
  const socket = new WebSocket(`ws://127.0.0.1:${SIDE}?token=${side.token}&bridgeProtocol=18`);
  socket.on('message', (data) => {
    const message = JSON.parse(String(data));
    events.push(...(message.events ?? [message]).map((item) => item.event ?? item));
  });
  await new Promise((resolve) => socket.on('open', resolve));
  const send = async (command) => {
    const requestId = randomUUID();
    socket.send(JSON.stringify({ ...command, requestId }));
    const reply = await until(() => events.find((e) => e.requestId === requestId), command.type);
    if (reply.ok === false) throw new Error(JSON.stringify(reply));
    return reply;
  };
  const close = async () => {
    socket.close();
    await side.stop();
  };
  return { side, send, close };
}
const saved = (botId) =>
  JSON.parse(readFileSync(join(home, '.factory/droidex/bot', `${botId}.json`), 'utf8'));
/** Cards still waiting for the user, as the Bot saved them. */
const cards = (botId) =>
  (saved(botId).bot.decisions ?? [])
    .filter(({ state }) => state === 'open')
    .map((decision) => JSON.stringify(decision).match(/"reason":"([^"]+)"/)?.[1] ?? decision.id);
const settle = async (test, label, timeout = 45_000) => {
  try {
    await until(test, label, timeout);
    return true;
  } catch {
    return false;
  }
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const newBot = async (app, name) => {
  const { botId } = await app.send({
    type: 'bot.create',
    name,
    role: 'Keeps notes.',
    appearance: 'plush',
  });
  await app.send({ type: 'bot.open', botId });
  return botId;
};

let app = await connect();
const stopWeb = await startWeb();
const browser = await chromium.launch();
try {
  const keeper = await newBot(app, 'Keeper');
  await app.send({ type: 'bot.home.send', botId: keeper, text: 'Hello', files: [] });
  await pause(6_000);
  await app.close();

  // Notes the Bot wrote itself, and a tidy-up that falls due while nobody watches.
  const file = join(home, '.factory/droidex/bot', `${keeper}.json`);
  const record = saved(keeper);
  record.bot.memory.items = [
    'TIDY-ME the stand-up used to be at nine',
    'TIDY-REWORD the user likes it when answers are kept quite short',
    'Releases go out on Thursdays',
    'Likes dark designs',
  ].map((text, i) => ({ id: `m_seed${i}`, text, at: Date.now() }));
  record.bot.memory.revision += 1;
  record.bot.tidy = { ...record.bot.tidy, dueAt: Date.now() + 3_000 };
  writeFileSync(file, JSON.stringify(record));
  app = await connect();
  // The app's own window, open and untouched, as it is when a schedule falls due.
  const page = await openPage(browser, app.side, { repo: join(home, 'repo') });
  await settle(
    () => cards(keeper).length > 0 || saved(keeper).bot.tidy.lastAt !== undefined,
    'tidy-up',
    // After a restart a background turn first waits for a usage reading.
    180_000,
  );
  await pause(2_000);
  const { memory, tidy, delegation } = saved(keeper).bot;
  console.log('— scheduled tidy-up of a Bot at autonomy', delegation.autonomy);
  console.log('finished:', tidy.lastAt !== undefined, '| still running:', tidy.run !== undefined);
  console.log('cards waiting:', cards(keeper));
  console.log('notes now:', memory.items.map(({ text }) => text));
  console.log('kept for Undo:', tidy.undo?.map(({ text }) => text) ?? null);
  console.log('failures:', tidy.failures ?? 0);
  console.log('next in days:', tidy.dueAt && Math.round((tidy.dueAt - Date.now()) / 86_400_000));

  const saver = await newBot(app, 'Saver');
  await app.send({
    type: 'bot.home.send',
    botId: saver,
    text: 'REMEMBER Releases go out on Thursdays',
    files: [],
  });
  await settle(
    () => cards(saver).length > 0 || saved(saver).bot.memory.items.length > 0,
    'save',
  );
  await pause(2_000);
  console.log('— saving in a chat at autonomy', saved(saver).bot.delegation.autonomy);
  console.log('cards waiting:', cards(saver));
  console.log('notes:', saved(saver).bot.memory.items.map(({ text }) => text));
  console.log('page errors:', page.errors, '| home:', home);
} finally {
  await browser.close();
  stopWeb();
  await app.close();
}
