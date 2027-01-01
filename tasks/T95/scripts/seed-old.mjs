// Runs an older sidecar build and writes a Bot's save through its protocol.
// usage: node seed-old.mjs <home> <old sidecar.mjs> <its BRIDGE_PROTOCOL_VERSION>
import { randomUUID } from 'node:crypto';
import { WebSocket, startSidecar, until } from './lib.mjs';

const [home, sidecar, version] = process.argv.slice(2);
const side = await startSidecar(home, sidecar);
const socket = new WebSocket(`ws://127.0.0.1:4131?token=${side.token}&bridgeProtocol=${version}`);
const seen = [];
socket.on('message', (data) => seen.push(JSON.parse(String(data))));
await new Promise((resolve) => socket.on('open', resolve));
const send = async (command) => {
  const requestId = randomUUID();
  socket.send(JSON.stringify({ ...command, requestId }));
  const reply = await until(
    () => seen.flatMap((m) => m.events ?? [m]).find((m) => m.requestId === requestId),
    command.type,
  );
  console.log(command.type, JSON.stringify(reply).slice(0, 300));
  return reply;
};
try {
  await send({ type: 'bot.open' });
  await send({ type: 'bot.home.send', text: 'OLDCHAT remember the old days', files: [] });
  await new Promise((resolve) => setTimeout(resolve, 8000));
  const snapshot = (await send({ type: 'bot.snapshot' })).snapshot;
  await send({
    type: 'bot.memory.update',
    expectedRevision: snapshot.memory.revision,
    items: [{ text: 'OLDMEMORY the release day is Thursday' }],
  });
  await send({
    type: 'bot.instructions.update',
    expectedRevision: snapshot.instructions.revision,
    text: 'OLDROLE keeps an eye on releases.',
  });
  await new Promise((resolve) => setTimeout(resolve, 2000));
} finally {
  socket.close();
  await side.stop();
}
