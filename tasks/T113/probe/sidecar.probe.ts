// The whole sidecar process with a real Project whose lead is Claude Code. Messages are composed
// and sent as the composer does; what the model is given is read off the fake API.
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as lib from './lib.ts';
const { composePrompt } = await import(`${lib.ROOT}/src/lib/composePrompt.ts`);
const { queuedSend } = await import(
  `${lib.ROOT}/src/components/composer/useQueuedPromptDelivery.ts`
);
const { BRIDGE_PROTOCOL_VERSION, PROJECT_PROTOCOL_VERSION } = await import(
  `${lib.ROOT}/packages/protocol/src/index.ts`
);
const WebSocket = createRequire(`${lib.ROOT}/sidecar/package.json`)('ws');
await lib.listen();

const user = join(lib.WORK, 'App Support/DROIDEX Test');
const repo = join(lib.WORK, 'repo');
mkdirSync(user, { recursive: true });
mkdirSync(repo, { recursive: true });
const git = (...args: string[]) =>
  execFileSync('/usr/bin/git', [
    '-C',
    repo,
    '-c',
    'user.name=probe',
    '-c',
    'user.email=probe@example.invalid',
    ...args,
  ]);
git('init', '-q', '-b', 'main');
git('commit', '-q', '--allow-empty', '-m', 'start');

const cli = lib.sandboxedCli(true);
const token = randomUUID();
const child = spawn(
  '/usr/bin/sandbox-exec',
  [
    '-f',
    join(lib.WORK, 'deny.sb'),
    process.execPath,
    '--import',
    `${lib.ROOT}/node_modules/tsx/dist/loader.mjs`,
    'src/index.ts',
  ],
  {
    cwd: `${lib.ROOT}/sidecar`,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: `${join(process.execPath, '..')}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: join(lib.WORK, 'home'),
      TMPDIR: '/tmp',
      USER: 'probe',
      LANG: 'en_US.UTF-8',
      CLAUDE_PATH: cli,
      DROIDEX_USER_DATA_DIR: user,
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: randomUUID(),
      BRIDGE_PORT: '0',
    },
  },
);
process.on('exit', () => child.kill());
child.stderr.on('data', (d) => process.env.V && process.stderr.write(`[sidecar] ${d}`));
const port = await new Promise<number>((resolve, reject) => {
  let out = '';
  child.stdout.on('data', (d) => {
    out += d;
    const m = /SIDECAR_READY (\d+)/.exec(out);
    if (m) resolve(Number(m[1]));
  });
  child.once('exit', (code) => reject(new Error(`sidecar exited ${code}`)));
});
const ws = new WebSocket(
  `ws://127.0.0.1:${port}/?token=${token}&bridgeProtocol=${BRIDGE_PROTOCOL_VERSION}`,
);
const events: any[] = [];
ws.on('message', (raw: Buffer) => {
  const m = JSON.parse(String(raw));
  for (const e of m.type === 'events.batch' ? m.events.map((x: any) => x.event) : [m]) {
    events.push(e);
    if (
      process.env.V &&
      ['error', 'session.updated', 'project.result', 'project.error'].includes(e.type)
    )
      console.log('[event]', JSON.stringify(e).slice(0, 300));
  }
});
await new Promise((r) => ws.once('open', r));
const send = (c: object) => ws.send(JSON.stringify(c));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, find: () => T | undefined | false, ms = 15000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await pause(20)) {
    const v = find();
    if (v) return v;
  }
  throw new Error(`no ${what}`);
}
const requestId = randomUUID();
send({
  type: 'project.create',
  requestId,
  clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  name: 'Probe',
  goal: 'Look at pictures',
  cwd: repo,
  lead: { provider: 'claude' },
});
const made = await until('project', () => events.find((e) => e.requestId === requestId));
if (!made.project) throw new Error(JSON.stringify(made));
const lead =
  made.project.lead.appSessionId ??
  (await until(
    'lead chat',
    () => events.findLast((e) => e.type === 'projects.snapshot')?.projects[0]?.lead.appSessionId,
  ));
const live = () =>
  events.findLast((e) => e.type === 'session.updated' && e.session.appSessionId === lead)?.session
    .streaming === true;

/** What submitComposerPrompt.ts sends for these words and files; `steer` is Enter while the chat works. */
function message(words: string, files: string[], steer = false) {
  send({
    type: 'session.send',
    appSessionId: lead,
    text: composePrompt(words, [], files),
    fileBlock: { paths: files, after: 0 },
    ...(steer ? { steerId: randomUUID() } : {}),
  });
}
let failed = 0;
function say(image: boolean, name: string) {
  if (!image) failed++;
  console.log(`${image ? 'IMAGE    ' : 'PATH ONLY'} ${name}`);
}
const carrying = (from: number, p: string) =>
  lib.seen.slice(from).filter((r) => lib.delivered(r, p).paths.length);
async function check(name: string, from: number, p: string) {
  const first = await until(`request with the picture (${name})`, () => carrying(from, p)[0]);
  await until('idle', () => !live());
  await pause(150);
  say(
    carrying(from, p).some((r) => lib.delivered(r, p).images.length),
    name,
  );
  return first;
}
let free: () => void = () => undefined;
async function busy() {
  const from = lib.seen.length;
  const tool =
    tools.find((t) => t.endsWith('__read_project')) ??
    tools.find((t) => t.includes('__read') || t.includes('__list') || t.includes('status'))!;
  lib.script.push({ tool, hold: new Promise((r) => (free = r)) });
  send({ type: 'session.send', appSessionId: lead, text: '先看一下项目进展' });
  await until('busy turn', () => lib.seen.length > from && live());
}
let tools: string[] = [];
try {
  const hello = lib.seen.length;
  send({ type: 'session.send', appSessionId: lead, text: '你好' });
  tools = (await until('first lead request', () => lib.seen[hello])).tools;
  await until('idle', () => !live());
  console.log('lead tools:', tools.map((t) => t.replace('mcp__droidex-project__', '')).join(', '));

  let p = lib.picture();
  let from = lib.seen.length;
  message('灰框是什么', [p]);
  await check('lead idle, Enter', from, p);

  p = join(user, 'chat-attachments/objects', 'large.png');
  writeFileSync(p, lib.padded(300_000));
  from = lib.seen.length;
  message('大一点的截图', [p]);
  const big = await until('request', () =>
    lib.seen.slice(from).find((r) => JSON.stringify(r.messages).includes('large.png')),
  );
  say(
    lib.imageSizes(big).length > lib.imageSizes(lib.seen[from - 1]!).length,
    'lead idle, Enter, a 300,000-byte picture',
  );
  await until('idle', () => !live());

  await busy();
  p = lib.picture();
  from = lib.seen.length;
  message('中间插一句', [p], true);
  await pause(400);
  free();
  await check('lead busy, Enter (Steer, the default), turn goes on to a tool', from, p);

  await busy();
  const [a, b] = [lib.picture(), lib.picture()];
  from = lib.seen.length;
  message('中文输入', [a], true);
  await pause(100);
  message('输入n之后的结果', [b], true);
  await pause(400);
  free();
  await check('lead busy, two messages in a row, first', from, a);
  await check('lead busy, two messages in a row, second', from, b);

  // No steerId: the sidecar keeps it until the turn is over, as it does a steer it could not hand over.
  await busy();
  p = lib.picture();
  from = lib.seen.length;
  message('排在后面', [p]);
  await pause(400);
  free();
  await check('lead busy, sent without Steer: waits in the sidecar and runs next', from, p);

  // The composer's own queue sends an ordinary message once the chat is idle.
  await until('idle', () => !live());
  p = lib.picture();
  from = lib.seen.length;
  const queued = queuedSend({ id: 'queued', text: '排队后发出', skills: [], files: [p] });
  send({ type: 'session.send', appSessionId: lead, text: queued.text, ...queued.options });
  await check('queued in the composer, sent when idle', from, p);

  // The turn answers in words instead of calling a tool.
  from = lib.seen.length;
  lib.script.push({ text: '好的', hold: new Promise((r) => (free = r)) });
  send({ type: 'session.send', appSessionId: lead, text: '直接回答' });
  await until('busy turn', () => lib.seen.length > from && live());
  p = lib.picture();
  from = lib.seen.length;
  message('最后一步插一句', [p], true);
  await pause(400);
  free();
  await check('lead busy, Enter (Steer), turn ends without another tool', from, p);

  send({ type: 'session.close', appSessionId: lead });
  await pause(700);
  send({ type: 'session.resume', appSessionId: lead });
  await pause(700);
  p = lib.picture();
  from = lib.seen.length;
  message('重开后', [p]);
  await check('chat closed and reopened, idle', from, p);
} catch (e) {
  failed++;
  console.log(
    'ERROR',
    (e as Error).message,
    JSON.stringify(events.filter((x) => x.type === 'error').slice(-3)),
  );
}
console.log(
  failed
    ? `FAIL: ${failed} messages reached the lead without their picture`
    : 'PASS: every picture reached the lead',
);
process.exit(failed ? 1 : 0);
