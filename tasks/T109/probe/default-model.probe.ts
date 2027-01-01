// Real sidecar + real Codex CLI, offline: does a Codex chat or Project lead start when no model is named?
// Everything is synthetic: own HOME and CODEX_HOME, a sandbox without network, keychain or the
// user's files, and a fake Responses API on loopback, so no quota is used.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const ROOT = process.env.ROOT!;
const WORK = process.env.WORK!;
const CODEX = process.env.CODEX!;
const API_PORT = 4100;
const { BRIDGE_PROTOCOL_VERSION, PROJECT_PROTOCOL_VERSION } = await import(
  `${ROOT}/packages/protocol/src/index.ts`
);
const WebSocket = createRequire(`${ROOT}/sidecar/package.json`)('ws');
const MODEL = 'gpt-6.2-sol';

const api = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (!req.url?.endsWith('/responses')) return void res.writeHead(404).end();
    const response = { id: `resp_${randomUUID()}`, object: 'response', model: 'mock', output: [] };
    const item = {
      type: 'message',
      id: `msg_${randomUUID()}`,
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: `ran on ${JSON.parse(body).model}`, annotations: [] }],
    };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('response.created', { response });
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', {
      response: {
        ...response,
        output: [item],
        usage: {
          input_tokens: 1,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 2,
        },
      },
    });
    res.end();
  });
});
await new Promise<void>((r) => api.listen(API_PORT, '127.0.0.1', () => r()));

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(find: () => T | undefined | false, ms: number): Promise<T | undefined> {
  for (const end = Date.now() + ms; Date.now() < end; await pause(20)) {
    const v = find();
    if (v) return v;
  }
  return undefined;
}

let nextPort = API_PORT + 1;
async function sidecar(name: string, codex = CODEX) {
  const dir = join(WORK, name);
  const home = join(dir, 'home');
  const repo = join(dir, 'repo');
  for (const d of [join(home, '.codex'), repo, join(dir, 'user')]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(home, '.codex/config.toml'),
    `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "http://127.0.0.1:${API_PORT}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`,
  );
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args]);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  const token = randomUUID();
  const child = spawn(
    '/usr/bin/sandbox-exec',
    ['-f', join(WORK, 'deny.sb'), process.execPath, '--import', `${ROOT}/node_modules/tsx/dist/loader.mjs`, 'src/index.ts'],
    {
      cwd: `${ROOT}/sidecar`,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: `${join(process.execPath, '..')}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        CODEX_PATH: codex,
        TMPDIR: '/tmp',
        USER: 'probe',
        LANG: 'en_US.UTF-8',
        DROIDEX_USER_DATA_DIR: join(dir, 'user'),
        BRIDGE_TOKEN: token,
        CANVAS_ASSET_SECRET: randomUUID(),
        BRIDGE_PORT: String(nextPort++),
      },
    },
  );
  process.on('exit', () => child.kill());
  child.stderr.on('data', (d) => process.env.V && process.stderr.write(`[${name}] ${d}`));
  const port = await new Promise<number>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const m = /SIDECAR_READY (\d+)/.exec(out);
      if (m) resolve(Number(m[1]));
    });
    child.once('exit', (code) => reject(new Error(`${name}: sidecar exited ${code}`)));
  });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}&bridgeProtocol=${BRIDGE_PROTOCOL_VERSION}`);
  const events: any[] = [];
  ws.on('message', (raw: Buffer) => {
    const m = JSON.parse(String(raw));
    for (const e of m.type === 'events.batch' ? m.events.map((x: any) => x.event) : [m]) {
      events.push(e);
      if (process.env.V && /error|session.created|project.result/i.test(e.type))
        console.log(`[${name}]`, JSON.stringify(e).slice(0, 400));
    }
  });
  await new Promise((r) => ws.once('open', r));
  const send = (c: object) => ws.send(JSON.stringify(c));
  const status = () =>
    events.findLast((e) => e.type === 'provider.status')?.statuses.find((s: any) => s.provider === 'codex');
  logs.set(logs.has(name) ? `${name}-again` : name, events);
  send({ type: 'connect' });
  const stop = () => new Promise((r) => (child.once('exit', r), child.kill()));
  return { repo, send, events, status, stop };
}
const logs = new Map<string, any[]>();
type Sidecar = Awaited<ReturnType<typeof sidecar>>;

const rows: { name: string; ok: boolean; detail: string }[] = [];
function report(name: string, ok: boolean, detail: string) {
  rows.push({ name, ok, detail });
  console.log(`${ok ? 'STARTED' : 'FAILED '} ${name}\n          ${detail}`);
}
const reply = (events: any[]) => /ran on [a-z0-9.-]+/.exec(JSON.stringify(events))?.[0];

async function chat(s: Sidecar, name: string, modelId?: string) {
  const from = s.events.length;
  const before = s.status();
  const clientRef = randomUUID();
  s.send({
    type: 'session.create',
    clientRef,
    cwd: s.repo,
    title: 'Probe',
    goal: 'hello',
    provider: 'codex',
    sessionPurpose: 'chat',
    autonomy: 'low',
    ...(modelId ? { modelId } : {}),
  });
  const fresh = () => s.events.slice(from);
  const end = await until(
    () => reply(fresh()) || fresh().find((e) => e.type === 'error' && !/^catalog\./.test(e.message)), // no droid here
    20000,
  );
  const ok = typeof end === 'string';
  report(
    name,
    ok,
    `codex status when sent: ${before?.readiness ?? 'not checked yet'}, default ${before?.defaultModelId ?? 'none'}; ` +
      (ok ? `"${end}"` : JSON.stringify(end ?? 'nothing in 20 s')),
  );
}

async function lead(s: Sidecar, name: string, modelId?: string) {
  const from = s.events.length;
  const before = s.status();
  const requestId = randomUUID();
  s.send({
    type: 'project.create',
    requestId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    name,
    goal: 'hello',
    cwd: s.repo,
    lead: { provider: 'codex', ...(modelId ? { modelId } : {}) },
  });
  const fresh = () => s.events.slice(from);
  const made = await until(() => fresh().find((e) => e.requestId === requestId), 15000);
  const projectId = made?.project?.id ?? made?.project?.projectId;
  s.send({
    type: 'project.message',
    requestId: randomUUID(),
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    projectId,
    text: 'hello',
  });
  const refused = () =>
    fresh().find((e) => e.code === 'session.create_failed' && String(e.clientRef).startsWith('project:'));
  const first = await until(() => reply(fresh()) || refused(), 20000);
  const ok = typeof first === 'string';
  // Whether it gets going by itself once the startup check of Codex, 4 s in, has answered.
  const later = ok ? undefined : await until(() => reply(fresh()), 12000);
  let second = '';
  if (!ok && !later) {
    const at = s.events.length;
    s.send({ type: 'project.message', requestId: randomUUID(), clientProtocolVersion: PROJECT_PROTOCOL_VERSION, projectId, text: 'hello again' });
    const end = await until(
      () => reply(s.events.slice(at)) || s.events.slice(at).find((e) => e.code === 'session.create_failed'),
      8000,
    );
    second = `; a second message: ${typeof end === 'string' ? `"${end}"` : (end?.message ?? 'nothing in 8 s')}`;
  }
  report(
    name,
    ok,
    `codex status when sent: ${before?.readiness ?? 'not checked yet'}, default ${before?.defaultModelId ?? 'none'}; ` +
      (ok
        ? `"${first}"`
        : `${JSON.stringify(first ?? 'nothing in 20 s')}; 12 s later: ${later ?? 'still not started'}, codex status ${s.status()?.readiness}${second}`),
  );
}

const brokenCheck = join(WORK, 'codex-check-fails');
writeFileSync(
  brokenCheck,
  // The check runs in the temp folder and a chat in its own, so only the check fails.
  `#!/bin/sh\ncase "$(pwd -P)" in /private/tmp) exit 1;; esac\nexec "${CODEX}" "$@"\n`,
  { mode: 0o755 },
);

const scenarios: Record<string, () => Promise<unknown>> = {
  'cold-chat': async () => {
    const s = await sidecar('cold-chat');
    await chat(s, 'chat, no model, before Codex was checked');
    await chat(s, 'chat, model named, before Codex was checked', MODEL);
  },
  'cold-lead': async () => lead(await sidecar('cold-lead'), 'lead, no model, before Codex was checked'),
  'cold-lead-named': async () =>
    lead(await sidecar('cold-lead-named'), 'lead, model named, before Codex was checked', MODEL),
  warm: async () => {
    const s = await sidecar('warm');
    await until(() => s.status()?.readiness === 'ready' && s.status()?.defaultModelId, 40000);
    await chat(s, 'chat, no model, after Codex was checked');
    await lead(s, 'lead, no model, after Codex was checked');
  },
  'check-failed': async () => {
    const s = await sidecar('check-failed', brokenCheck);
    await until(() => s.status()?.readiness === 'error', 40000);
    await chat(s, 'chat, no model, the check of Codex failed');
    await chat(s, 'chat, model named, the check of Codex failed', MODEL);
    await lead(s, 'lead, no model, the check of Codex failed');
  },
};
// Both chats answered once, then DROIDEX restarts and the chats are reopened at once.
scenarios.reopen = async () => {
  const s = await sidecar('reopen');
  await until(() => s.status()?.readiness === 'ready' && s.status()?.defaultModelId, 40000);
  await chat(s, 'reopen setup: chat, no model');
  await chat(s, 'reopen setup: chat, model named', MODEL);
  await pause(1500);
  const chats = [...new Map(s.events.filter((e) => /^session\.(created|updated)$/.test(e.type)).map((e) => [e.session.appSessionId, e.session])).values()];
  await s.stop();
  const again = await sidecar('reopen');
  for (const { appSessionId, modelId } of chats) {
    const from = again.events.length;
    again.send({ type: 'session.resume', appSessionId });
    const end = await until(
      () => again.events.slice(from).find((e) =>
        (e.type === 'error' && !/^catalog\./.test(e.message)) ||
        (e.type === 'session.created' && e.session.appSessionId === appSessionId)),
      10000,
    );
    report(
      `reopened chat, saved model ${modelId ?? 'none'}, before Codex was checked`,
      end?.type === 'session.created',
      `codex status: ${again.status()?.readiness ?? 'not checked yet'}; ${end?.type === 'session.created' ? 'opened' : JSON.stringify(end ?? 'nothing in 10 s')}`,
    );
  }
};
const wanted = process.argv.slice(2);
await Promise.all(
  Object.entries(scenarios)
    .filter(([name]) => !wanted.length || wanted.includes(name))
    .map(([name, run]) => run().catch((e) => report(name, false, `probe error: ${(e as Error).message}`))),
);
for (const [name, events] of logs) writeFileSync(join(WORK, `${name}.events.json`), JSON.stringify(events, null, 1));
const failed = rows.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} of ${rows.length} did not start` : `\nall ${rows.length} started`);
process.exit(failed ? 1 : 0);
