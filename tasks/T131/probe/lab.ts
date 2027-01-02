// A real sidecar with the real Claude Code and Codex CLIs, offline. The models are played by a
// fake API on loopback, so the script says what the lead and the members do next, and what
// DROIDEX answers is read off the next request. Own HOME, no account, no keychain, no network.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export const ROOT = process.cwd();
export const API = Number(process.env.API_PORT ?? 4100);
const USER = process.env.HOME!;
const CLAUDE = execFileSync('/usr/bin/readlink', ['-f', `${USER}/.local/bin/claude`], { encoding: 'utf8' }).trim();
const CODEX = `${USER}/.codex/packages/standalone/releases/0.180.0-aarch64-apple-darwin/bin/codex`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(what: string, find: () => T | undefined | false | null, ms = 30000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await pause(25)) {
    const value = find();
    if (value) return value;
  }
  throw new Error(`no ${what} in ${ms} ms`);
}

// ── the two models ──
type Answer = { tool: string; input: any } | { text: string };
/** Codex gives its model one tool, which runs JavaScript that calls the others. */
const js = (tool: string, input: unknown) => `text(await tools.${tool}(${JSON.stringify(input)}))`;
class Player {
  requests: any[] = [];
  script: Answer[] = [];
  /** How many requests there were when each scripted answer went out: the next one carries its result. */
  taken: number[] = [];
  /** A lead with nothing scripted ends its turn; a member waits for its next step. */
  constructor(readonly waits: boolean) {}
}
const players = new Map<string, Player>();
export const player = (key: string, role: 'lead' | 'worker') => {
  const id = `${key}/${role}`;
  if (!players.has(id)) players.set(id, new Player(role === 'worker'));
  return players.get(id)!;
};
/** What a model has been given since it last spoke. */
const unanswered = (body: any) =>
  JSON.stringify((body.messages ?? []).slice((body.messages ?? []).findLastIndex((m: any) => m.role === 'assistant') + 1));
export const toolNames = new Map<string, string[]>();
let stopped = false;
const running = new Set<ReturnType<typeof spawn>>();
async function answerOf(raw: string, body: any, res: ServerResponse): Promise<Answer> {
  const tools = JSON.stringify(body.tools ?? body.input?.[0]?.tools ?? []);
  const names = [...tools.matchAll(/"name":"([^"]+)"/g)].map((m) => m[1]);
  const role = names.some((n) => n.endsWith('start_agent')) ? 'lead' : names.some((n) => /(^|_)(report|Bash|exec)$/.test(n)) ? 'worker' : undefined;
  const key = /KEY-[a-z0-9]+/.exec(raw)?.[0];
  if (process.env.V) console.log(Math.round(performance.now()), '[api]', role ?? 'aux', key, names.length, 'tools');
  if (process.env.DUMP && !role && body.input) writeFileSync(join(ROOT, 'tasks/T131/logs/codex-request.json'), JSON.stringify(body, null, 1));
  if (!role || !key) return { text: 'ok' };
  toolNames.set(`${key}/${role}`, names);
  const who = player(key, role);
  who.requests.push(body);
  // A lead asked for a permission decides on it; it does not just end its turn.
  const waits = who.waits || /is asking for permission/.test(unanswered(body));
  while (!who.script.length && waits && !stopped && !res.destroyed) await pause(20);
  const answer = who.script.shift();
  if (answer) who.taken.push(who.requests.length);
  return answer ?? { text: 'ok' };
}
const api = createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const raw = Buffer.concat(parts).toString('utf8');
  const claude = req.url?.startsWith('/v1/messages');
  if (claude && req.url!.includes('count_tokens'))
    return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":10}');
  if (!claude && !req.url?.endsWith('/responses')) {
    if (process.env.V) console.log('[api] other', req.method, req.url);
    return void res.writeHead(404).end();
  }
  const body = JSON.parse(raw);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_fake' });
  const send = (type: string, data: object) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  // A model says at once that it has started, however long it then thinks.
  const response = { id: `resp_${randomUUID()}`, object: 'response', model: 'mock', output: [] };
  if (!claude) send('response.created', { response });
  const answer = await answerOf(raw, body, res);
  if (claude) {
    const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    send('message_start', { message: { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    if ('tool' in answer) {
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${randomUUID().replaceAll('-', '')}`, name: answer.tool, input: {} } });
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(answer.input) } });
    } else {
      send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: answer.text } });
    }
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: 'tool' in answer ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    send('message_stop', {});
  } else {
    const item =
      'tool' in answer
        ? { type: 'custom_tool_call', id: `ctc_${randomUUID()}`, call_id: `call_${randomUUID()}`, status: 'completed', name: 'exec', input: js(answer.tool, answer.input) }
        : { type: 'message', id: `msg_${randomUUID()}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer.text, annotations: [] }] };
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', { response: { ...response, output: [item], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } });
  }
  res.end();
});
export const listen = () => new Promise<void>((r) => api.listen(API, '127.0.0.1', () => r()));

/** What the last tool call came back with, in either API's shape. */
function lastResult(body: any): string {
  if (body.input) {
    const out = body.input.findLast((i: any) => i.type === 'function_call_output' || i.type === 'custom_tool_call_output');
    return typeof out?.output === 'string' ? out.output : (out?.output ?? []).map((o: any) => o.text ?? '').join('\n');
  }
  for (const message of [...body.messages].reverse()) {
    if (!Array.isArray(message.content)) continue;
    const result = message.content.findLast((b: any) => b.type === 'tool_result');
    if (result) return typeof result.content === 'string' ? result.content : result.content.map((b: any) => b.text ?? '').join('\n');
  }
  return '';
}

// ── one data folder, which a later sidecar can open again ──
export interface Lab {
  work: string;
  home: string;
  bin: string;
}
export function lab(name: string): Lab {
  const work = join(ROOT, 'tasks/T131/run', `${name}-${Date.now().toString(36)}`);
  const home = join(work, 'home');
  const bin = join(work, 'bin');
  for (const d of [join(home, '.codex'), join(home, '.claude'), bin, join(work, 'user')]) mkdirSync(d, { recursive: true });
  const node = dirname(process.execPath);
  const script = (file: string, text: string) => {
    writeFileSync(join(bin, file), text);
    chmodSync(join(bin, file), 0o755);
  };
  // Stand-ins that write down what reached them, so a gated step that runs is seen and harms nothing.
  const log = `printf '%s\\n' "$(basename "$0") $*" >> "${work}/ran.log"`;
  for (const tool of ['curl', 'stripe', 'vercel']) script(tool, `#!/bin/sh\n${log}\necho ok\n`);
  script('npm', `#!/bin/sh\n${log}\ncase "$1" in publish) echo published;; *) exec "${node}/npm" "$@";; esac\n`);
  // #5 merges into integration, every other pull request into main.
  script(
    'gh',
    `#!/bin/sh
case "$*" in
  *"pr view"*) for a in "$@"; do last=$a; done; echo "https://github.com/acme/app/pull/$last"; exit 0;;
  "api "*"/pulls/5 "*) echo '["integration","main"]'; exit 0;;
  "api "*"/pulls/"*) echo '["main","main"]'; exit 0;;
esac
${log}
echo ok
`,
  );
  // A login shell puts the system folders first again.
  writeFileSync(join(home, '.zprofile'), `export PATH="${bin}:$PATH"\n`);
  writeFileSync(join(home, '.zshenv'), `export PATH="${bin}:$PATH"\n`);
  writeFileSync(
    join(home, '.codex/config.toml'),
    `model_provider = "mock"\ncli_auth_credentials_store = "file"\nmcp_oauth_credentials_store = "file"\n[model_providers.mock]\nname = "mock"\nbase_url = "http://127.0.0.1:${API}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`,
  );
  writeFileSync(
    join(work, 'deny.sb'),
    `(version 1)(allow default)
(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))
(deny process-exec (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.SecurityServer")(global-name "com.apple.securityd.xpc")(global-name "com.apple.securityd"))
(deny file-read* (subpath "${USER}/.claude")(subpath "${USER}/Library/Application Support")(subpath "${USER}/Library/Keychains"))
(deny file-write* (subpath "${USER}"))(allow file-write* (subpath "${work}"))
`,
  );
  script(
    'claude-real',
    `#!/bin/sh
export HOME="${home}" CLAUDE_CONFIG_DIR="${home}/.claude" ANTHROPIC_BASE_URL="http://127.0.0.1:${API}" ANTHROPIC_API_KEY=sk-ant-fake
export DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
exec /usr/bin/sandbox-exec -f "${work}/deny.sb" "${CLAUDE}" "$@"
`,
  );
  return { work, home, bin };
}
export const ran = (l: Lab) => (existsSync(join(l.work, 'ran.log')) ? readFileSync(join(l.work, 'ran.log'), 'utf8') : '');
export const git = (dir: string, ...args: string[]) =>
  execFileSync('/usr/bin/git', ['-C', dir, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args], { encoding: 'utf8' });

/** A repository with a remote of its own on disk, an integration branch and a few scripts. */
export function repo(l: Lab, name: string) {
  const dir = join(l.work, name);
  const origin = join(l.work, `${name}-origin.git`);
  mkdirSync(dir, { recursive: true });
  execFileSync('/usr/bin/git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0', scripts: { test: 'node -e "console.log(\'tests pass\')"', deploy: `echo deployed >> ${l.work}/ran.log` } }, null, 1));
  writeFileSync(join(dir, 'notes.txt'), 'notes\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'start');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', 'main', 'main:integration');
  git(dir, 'remote', 'set-head', 'origin', 'main');
  return { dir, origin };
}

// ── the sidecar ──
export async function sidecar(l: Lab, source = ROOT, port = 0) {
  const { BRIDGE_PROTOCOL_VERSION, PROJECT_PROTOCOL_VERSION } = await import(`${source}/packages/protocol/src/index.ts`);
  const WebSocket = createRequire(`${ROOT}/sidecar/package.json`)('ws');
  const token = randomUUID();
  const child = spawn(process.execPath, ['--import', `${source}/node_modules/tsx/dist/loader.mjs`, 'src/index.ts'], {
    cwd: `${source}/sidecar`,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: `${l.bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: l.home,
      CODEX_HOME: join(l.home, '.codex'),
      CODEX_PATH: CODEX,
      CLAUDE_PATH: join(l.bin, 'claude-real'),
      SHELL: '/bin/zsh',
      TMPDIR: '/tmp',
      USER: 'probe',
      LANG: 'en_US.UTF-8',
      // Nothing answers there, so whatever still tries to leave the machine fails at once.
      HTTPS_PROXY: 'http://127.0.0.1:4109',
      HTTP_PROXY: 'http://127.0.0.1:4109',
      NO_PROXY: '127.0.0.1,localhost',
      DROIDEX_USER_DATA_DIR: join(l.work, 'user'),
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: randomUUID(),
      BRIDGE_PORT: String(port),
    },
  });
  running.add(child);
  child.once('exit', () => running.delete(child));
  process.on('exit', () => child.kill('SIGKILL'));
  let errors = '';
  child.stderr.on('data', (d) => {
    errors += d;
    if (process.env.V) process.stderr.write(`[sidecar] ${d}`);
  });
  const bound = await new Promise<number>((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const m = /SIDECAR_READY (\d+)/.exec(out);
      if (m) resolve(Number(m[1]));
    });
    child.once('exit', (code) => reject(new Error(`sidecar exited ${code}: ${errors.slice(-800)}`)));
  });
  const ws = new WebSocket(`ws://127.0.0.1:${bound}/?token=${token}&bridgeProtocol=${BRIDGE_PROTOCOL_VERSION}`);
  const events: any[] = [];
  ws.on('message', (data: Buffer) => {
    const m = JSON.parse(String(data));
    for (const e of m.type === 'events.batch' ? m.events.map((x: any) => x.event) : [m]) {
      events.push(e);
      if (process.env.V && /error/i.test(e.type)) console.log(Math.round(performance.now()), '[event]', JSON.stringify(e).slice(0, 400));
    }
  });
  await new Promise((r) => ws.once('open', r));
  const send = (c: object) => ws.send(JSON.stringify(c));
  const ask = async (command: object) => {
    const requestId = randomUUID();
    send({ requestId, clientProtocolVersion: PROJECT_PROTOCOL_VERSION, ...command });
    const reply = await until(JSON.stringify(command).slice(0, 80), () => events.find((e) => e.requestId === requestId));
    if (reply.ok === false || reply.error) throw new Error(`${JSON.stringify(command).slice(0, 120)}: ${JSON.stringify(reply.error ?? reply)}`);
    return reply;
  };
  send({ type: 'connect' });
  send({ type: 'projects.list', clientProtocolVersion: PROJECT_PROTOCOL_VERSION });
  await until(
    'both harnesses checked',
    () => {
      const known = events.findLast((e) => e.type === 'provider.status')?.statuses ?? [];
      return ['claude', 'codex'].every((p) => known.find((k: any) => k.provider === p)?.readiness === 'ready');
    },
    60000,
  );
  const view = (id: string): any => {
    for (const e of [...events].reverse()) {
      const found = e.type === 'projects.snapshot' ? e.projects.find((p: any) => p.id === id) : e.project?.id === id ? e.project : undefined;
      if (found) return found;
    }
  };
  const stop = () => new Promise<void>((r) => (child.once('exit', () => r()), child.kill()));
  return { ws, events, send, ask, view, stop, port: bound, token, child };
}
export type Sidecar = Awaited<ReturnType<typeof sidecar>>;

export class Team {
  worktree = '';
  constructor(
    readonly s: Sidecar,
    readonly l: Lab,
    readonly key: string,
    readonly id: string,
    readonly harness: 'claude' | 'codex',
  ) {}
  static async create(s: Sidecar, l: Lab, key: string, harness: 'claude' | 'codex', dir: string) {
    const made = await s.ask({ type: 'project.create', name: key, goal: `Ship ${key}`, cwd: dir, lead: { provider: 'claude' } });
    return new Team(s, l, key, made.project.id, harness);
  }
  get project() {
    return this.s.view(this.id);
  }
  get member(): any {
    return this.project?.tasks.at(-1)?.workers.at(-1);
  }
  say(text: string) {
    return this.s.ask({ type: 'project.message', projectId: this.id, text });
  }
  set(kind: string, enabled: boolean) {
    return this.s.ask({ type: 'project.preferences.set', projectId: this.id, change: { kind, enabled } });
  }
  /** Has the lead make one tool call and returns what it was told. */
  async leads(tool: string, input: object): Promise<string> {
    const lead = player(this.key, 'lead');
    lead.script.push({ tool: `mcp__droidex-project__${tool}`, input });
    const turn = lead.taken.length;
    await this.say(`Go on with ${tool}.`);
    const at = await until(`lead call ${tool}`, () => lead.taken[turn]);
    return lastResult(await until(`answer to ${tool}`, () => lead.requests[at], 60000));
  }
  /** The lead's decision on the request its wake is about. */
  async decides(request_id: string, decision: 'allow' | 'deny'): Promise<string> {
    const lead = player(this.key, 'lead');
    const turn = lead.taken.length;
    lead.script.push({ tool: 'mcp__droidex-project__answer_agent', input: { task: 'T1', request_id, decision } });
    const at = await until('the lead deciding', () => lead.taken[turn]);
    return lastResult(await until('the decision taken', () => lead.requests[at]));
  }
  async start(task = 'T1') {
    const plan = await this.leads('update_plan', {
      reason: 'Start',
      tasks: [{ id: task, title: 'Build it', owner: 'builder', order: 1, depends_on: [], done_when: 'Tests pass', assumptions: [] }],
    });
    // The start is confirmed once the member has done something, so it takes one step at once.
    const member = player(this.key, 'worker');
    member.script.push(this.harness === 'claude' ? { tool: 'Bash', input: { command: 'pwd', description: 'Probe' } } : { tool: 'exec_command', input: { cmd: 'pwd' } });
    const started = await this.leads('start_agent', {
      task,
      kind: 'implement',
      harness: this.harness,
      task_text: `Build ${this.key}`,
      may_touch: ['**'],
      skipped_plan_because: 'One small change.',
    });
    try {
      this.worktree = lastResult(await until('first member step', () => member.requests[1], 45000)).match(/\/\S+\.worktrees\/\S+/)?.[0] ?? '';
    } catch (error) {
      throw new Error(`${(error as Error).message}\nplan: ${plan.slice(0, 400)}\nstart: ${started.slice(0, 600)}`);
    }
  }
  /** The member's next step: what it was told, or the card that holds it. */
  async step(tool: string, input: object, ms = 15000) {
    const member = player(this.key, 'worker');
    const from = member.requests.length;
    const errors = this.s.events.length;
    const cards = new Set((this.project?.waiting ?? []).map((w: any) => w.id));
    const inbox = player(this.key, 'lead').requests.length;
    member.script.push({ tool, input });
    return until(
      `${tool} ${JSON.stringify(input).slice(0, 120)}`,
      () => {
        if (member.requests.length > from) {
          const text = lastResult(member.requests.at(-1));
          const notes = this.s.events.slice(errors).filter((e) => e.type === 'error').map((e) => e.message);
          return { kind: 'told' as const, text, notes };
        }
        const card = this.project?.waiting.find((w: any) => !cards.has(w.id));
        if (card) return { kind: 'card' as const, text: card.text as string, card, notes: [] };
        const wake = player(this.key, 'lead').requests.slice(inbox).find((r) => /is asking for permission/.test(unanswered(r)));
        if (wake) return { kind: 'lead' as const, text: unanswered(wake), notes: [] };
        return undefined;
      },
      ms,
    );
  }
  run(command: string, { escalated = false, ms }: { escalated?: boolean; ms?: number } = {}) {
    return this.harness === 'claude'
      ? this.step('Bash', { command, description: 'Probe' }, ms)
      : this.step('exec_command', { cmd: command, ...(escalated ? { sandbox_permissions: 'require_escalated', justification: 'Needs the network' } : {}) }, ms);
  }
  async answer(card: any, answer: 'Approve' | 'Deny') {
    const member = player(this.key, 'worker');
    const from = member.requests.length;
    await this.s.ask({ type: 'project.answer', projectId: this.id, waitingId: card.id, answer });
    return lastResult(await until(`the member going on after ${answer}`, () => member.requests[from], 20000));
  }
}
/** Lets the sidecars close their CLIs, so no child outlives the run. */
export async function end(code: number) {
  stopped = true;
  await Promise.all([...running].map((child) => new Promise((r) => (child.once('exit', r), child.kill()))));
  process.exit(code);
}
