import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  createHostHello,
  createIdentity,
  finishHostHello,
  fingerprint,
} from '../../packages/remote/src/crypto.ts';
import { startGateway } from './gateway.mjs';

const [parent, ...origins] = process.argv.slice(2);
if (!parent || origins.length === 0)
  throw Error('Specify the dedicated probe directory and origins');
const directory = join(parent, 'probe-runtime');
mkdirSync(directory, { mode: 0o700 });
const controlFile = join(directory, 'controls.txt');
const { invitationHash, expiresAt } = JSON.parse(
  readFileSync(join(parent, 'invitation.json'), 'utf8'),
);
const hash = (text) => createHash('sha256').update(text).digest('hex');
const identity = await createIdentity();
const otherIdentity = await createIdentity();
const context = 'droidex-cross-pc-probe-v1';
const invitationUsed = join(directory, 'invitation-used');
const sessionId = 'cross-pc-shared';
let useOtherIdentity = false;
let closing = false;
let approval;
let controlsSeen = 0;

writeFileSync(join(directory, 'owner.json'), JSON.stringify({ pid: process.pid }), { flag: 'wx' });
writeFileSync(join(directory, 'pin.txt'), await fingerprint(identity.publicKey), { flag: 'wx' });

function secureLink(ws, deliver) {
  const initial = createHostHello(context, useOtherIdentity ? otherIdentity : identity);
  useOtherIdentity = false;
  void initial.then(
    ({ hello }) => ws.send(JSON.stringify(hello)),
    () => ws.terminate(),
  );
  let channel;
  let received = Promise.resolve();
  const link = {
    async send(data) {
      if (!channel) return;
      try {
        const encrypted = await channel.encrypt(data);
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(encrypted));
      } catch {
        ws.terminate();
      }
    },
  };
  ws.on('message', (raw) => {
    received = received
      .then(async () => {
        if (ws.readyState !== ws.OPEN) return;
        const frame = JSON.parse(String(raw));
        if (!channel) {
          channel = await finishHostHello(context, await initial, frame);
          return;
        }
        const request = await channel.decrypt(frame);
        if (ws.readyState !== ws.OPEN) return;
        if (request?.v === 1 && request.type === 'pair') {
          if (existsSync(invitationUsed)) {
            await link.send({ type: 'error', code: 'invitation_used' });
            return;
          }
          if (
            typeof request.invitation !== 'string' ||
            hash(request.invitation) !== invitationHash ||
            Date.now() >= expiresAt
          ) {
            await link.send({ type: 'error', code: 'invalid_invitation' });
            return;
          }
          writeFileSync(invitationUsed, '', { flag: 'wx', mode: 0o600 });
        }
        deliver(request);
      })
      .catch(() => {
        ws.close(4402, 'secure frame rejected');
      });
  });
  return link;
}

const gateway = await startGateway({
  port: 4150,
  stateDirectory: directory,
  externalOrigin: origins,
  onPending: () => console.log('PAIRING_PENDING'),
  secureLink,
});
gateway.attach({
  shared: { sessionId, title: '已分享的合成会话' },
  send({ text }) {
    gateway.publish(sessionId, { kind: 'user', text });
    void stream(text).catch(() => {
      console.error('Probe stream failed');
      resolveDone();
    });
  },
});

async function stream(text) {
  const chunks =
    text === '中文流式验收'
      ? ['你好，', '数据正在流式返回，', '完成。']
      : ['第一片，', '第二片，', '第三片。'];
  const emit = (value) => {
    if (!closing) gateway.publish(sessionId, { kind: 'delta', text: value });
  };
  await wait(100);
  emit(chunks[0]);
  if (text === '仅主机审批' && !closing) {
    if (approval) throw Error('Probe already has a pending approval');
    console.log('APPROVAL_PENDING');
    const allowed = await new Promise((resolve) => {
      approval = resolve;
    });
    emit(allowed ? '主机已批准。' : '主机已拒绝。');
  }
  await wait(1200);
  emit(chunks[1]);
  await wait(500);
  emit(chunks[2]);
}

let resolveDone;
const done = new Promise((resolve) => {
  resolveDone = resolve;
});
const poll = setInterval(() => {
  if (!existsSync(controlFile)) return;
  const completed = readFileSync(controlFile, 'utf8').split('\n').slice(0, -1);
  for (const line of completed.slice(controlsSeen)) {
    const [action, id] = line.trim().split(/\s+/);
    switch (action) {
      case 'approve':
        console.log(gateway.approve(id) ? 'PAIRED' : 'NO_PAIR');
        break;
      case 'allow':
        approval?.(true);
        approval = undefined;
        break;
      case 'wrong-host':
        useOtherIdentity = true;
        break;
      case 'cut-receipt':
        gateway.cutBeforeReceipt();
        break;
      case 'offline':
        gateway.setOffline(true);
        break;
      case 'online':
        gateway.setOffline(false);
        break;
      case 'unshare':
        gateway.unshare();
        break;
      case 'revoke':
        gateway.revoke();
        break;
      case 'quit':
        resolveDone();
        break;
    }
    console.log('CONTROL_APPLIED ' + action);
  }
  controlsSeen = completed.length;
}, 60);
process.once('SIGINT', resolveDone);
if (process.platform !== 'win32') process.once('SIGTERM', resolveDone);
console.log('SECURE_PROBE_READY');
try {
  await done;
} finally {
  closing = true;
  clearInterval(poll);
  approval?.(false);
  await gateway.close();
}
