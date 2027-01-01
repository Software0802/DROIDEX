import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { startGateway } from './gateway.mjs';

const { values } = parseArgs({
  options: { origin: { type: 'string' }, 'state-parent': { type: 'string' } },
});
const origin = values.origin && new URL(values.origin);
if (
  !origin ||
  origin.protocol !== 'https:' ||
  !origin.hostname.endsWith('.ts.net') ||
  origin.origin !== values.origin ||
  !values['state-parent']
) {
  throw Error('Pass --origin https://A_NAME.TAILNET.ts.net:4154 --state-parent TEST_DIRECTORY');
}
// The parent must be explicitly chosen. Use only the dedicated child.
const stateDirectory = join(realpathSync(values['state-parent']), 'droidex-wire-probe');
mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });

const gateway = await startGateway({
  port: 4150,
  stateDirectory,
  externalOrigin: origin.origin,
  onPending: (id) => console.log('Pairing request', id),
});
const sessionId = 'synthetic-shared-session';
let pendingDecision;
let closing = false;
let finish;
const done = new Promise((resolve) => {
  finish = resolve;
});
gateway.attach({
  shared: { sessionId, title: 'Synthetic shared session' },
  send({ text }) {
    gateway.publish(sessionId, { kind: 'user', text });
    void stream(text).catch(() => {
      console.error('Could not record the synthetic stream');
      finish();
    });
  },
});
async function stream(text) {
  const emit = (value) => {
    if (!closing) gateway.publish(sessionId, { kind: 'delta', text: value });
  };
  await wait(100);
  emit('first|');
  if (text === 'probe approval' && !closing) {
    if (pendingDecision) {
      emit('another approval is pending|');
    } else {
      console.log('Synthetic approval pending on A. Type allow or deny.');
      const allowed = await new Promise((resolve) => {
        pendingDecision = resolve;
      });
      emit(allowed ? 'approved|' : 'declined|');
    }
  }
  await wait(1500);
  emit('second|');
  await wait(250);
  emit('third');
}

const terminal = createInterface({ input: process.stdin });
terminal.on('line', (line) => {
  const [verb, arg] = line.trim().split(/\s+/);
  switch (verb) {
    case 'approve':
      console.log('Pairing approved', gateway.approve(arg));
      break;
    case 'allow':
    case 'deny':
      pendingDecision?.(verb === 'allow');
      pendingDecision = undefined;
      break;
    case 'drop':
      gateway.drop();
      break;
    case 'cut-receipt':
      gateway.cutBeforeReceipt();
      break;
    case 'unshare':
      gateway.unshare();
      break;
    case 'revoke':
      gateway.revoke();
      break;
    case 'quit':
      finish();
      break;
    default:
      console.log('approve ID | allow | deny | drop | cut-receipt | unshare | revoke | quit');
  }
});
terminal.once('close', finish);
process.once('SIGINT', finish);
if (process.platform !== 'win32') process.once('SIGTERM', finish);
console.log('Listening on 127.0.0.1:4150. B opens', origin.origin + '/cross-pc-probe');
console.log('Use only synthetic data. Type help for A controls.');
try {
  await done;
} finally {
  closing = true;
  pendingDecision?.(false);
  terminal.close();
  await gateway.close();
}
