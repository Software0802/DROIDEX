import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { HARNESSES, PROJECT_HARNESSES } from '../../packages/protocol/src/index.ts';
import { changeProjectContext, readProjectStart } from '../../sidecar/src/projects/projectStartPack.ts';
import { project, start, tasks } from '../../sidecar/src/testing/leadToolFixture.ts';
import { collect, fakeHarness, harnessInput } from '../../sidecar/src/testing/acpHarnessFixture.ts';
import { fixture as devinFixture } from '../../sidecar/src/testing/devinProviderFixture.ts';
import { FakeFactoryRuntime, FakeFactorySession } from '../../sidecar/src/testing/fakeFactoryRuntime.ts';
import type { ProviderSession } from '../../sidecar/src/providers/session.ts';
import { DroidProvider } from '../../sidecar/src/providers/droid/DroidProvider.ts';
import { ClaudeSession } from '../../sidecar/src/providers/claude/claudeSession.ts';
import { CodexSession } from '../../sidecar/src/providers/codex/codexSession.ts';
import { fakeClient } from '../../sidecar/src/providers/codex/codexTestSupport.ts';
import { harnessProviders } from '../../sidecar/src/providers/harnessProviders.ts';

const home = homedir();
assert.match(home, /[/\\]droidex-sidecar-test-[^/\\]+$/, 'Use the isolatedTestEnv preload.');
const dir = join(home, 'wires');
await mkdir(dir);
const leadOnly = 'LEAD_ONLY_17E8';
const shared = 'TEAM_SHARED_75EC';
const candidateFile = 'FIRST_MATE_FILE_A519';
const roleMarker = 'PROJECT_PROBE_ROLE_631D';
const possibleMemory = join(home, '.droidex', 'project', 'Release');
await mkdir(possibleMemory, { recursive: true });
await writeFile(join(possibleMemory, 'FirstMateMemory.md'), candidateFile);

type Role = 'lead' | 'worker' | undefined;
type Provider = (typeof PROJECT_HARNESSES)[number];
const roles = ['lead', 'worker', undefined] as const;
const promptFor = (role: Role, lead: string, worker: string) =>
  role === 'lead' ? lead : role === 'worker' ? worker : 'Synthetic ordinary chat';
const base = (cwd: string, projectRole: Role) => ({
  ...harnessInput(cwd),
  appSessionId: randomUUID(),
  projectRole,
  ...(projectRole && { systemPromptAppend: roleMarker }),
});

async function droid(cwd: string, role: Role, prompt: string, resume: boolean) {
  const calls: ConstructorParameters<typeof FakeFactoryRuntime>[0] = [];
  const daemon = new FakeFactoryRuntime(calls);
  const record = new FakeFactorySession('thread', {}, calls);
  daemon.createQueue.push(record);
  daemon.loadQueue.set(record.sessionId, [record]);
  const provider = new DroidProvider(daemon, () => undefined);
  const input = base(cwd, role);
  const active = resume
    ? await provider.resume(record.sessionId, input)
    : await provider.create(input);
  try {
    await collect(active.stream(prompt));
    return [daemon.createCalls, calls, record.prompts];
  } finally {
    await active.close();
  }
}

async function claude(cwd: string, role: Role, prompt: string, resume: boolean) {
  const source = await readFile(
    new URL('../../sidecar/src/providers/claude/claudeSession.test.ts', import.meta.url),
    'utf8',
  );
  const fake = /const fakeCli = String.raw`([\s\S]*?)`;/.exec(source)?.[1];
  assert.ok(fake);
  const executable = join(cwd, 'fake-claude.mjs');
  await writeFile(executable, fake, { mode: 0o755 });
  const active = new ClaudeSession({
    ...base(cwd, role),
    executable,
    models: [],
    mcpServers: {},
    ...(resume && { resumeId: randomUUID() }),
  });
  try {
    await active.start();
    await collect(active.stream(prompt));
    return Promise.all(['launch.json', 'controls.jsonl', 'prompt.json'].map((name) =>
      readFile(join(cwd, name), 'utf8'),
    ));
  } finally {
    await active.close();
  }
}

async function codex(cwd: string, role: Role, prompt: string, resume: boolean) {
  const calls: unknown[] = [];
  const threadId = 'probe-thread';
  const turn = { id: 'turn', status: 'completed' };
  const { client, notifications } = fakeClient((method, params) => {
    calls.push({ method, params });
    if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: threadId } };
    if (method === 'turn/start') {
      setImmediate(() => {
        notifications.get('turn/started')?.({ threadId, turn: { id: turn.id } });
        notifications.get('turn/completed')?.({ threadId, turn });
      });
      return { turn };
    }
    return undefined;
  });
  const active = new CodexSession({ ...base(cwd, role), client, model: {}, autonomy: 'off' });
  try {
    await active.open(resume ? threadId : undefined);
    await collect(active.stream(prompt));
    assert.match(JSON.stringify(calls), resume ? /thread\/resume/ : /thread\/start/);
    assert.match(JSON.stringify(calls), /turn\/start/);
    return calls;
  } finally {
    await active.close();
  }
}

const providers = harnessProviders(() => undefined);
async function devin(t: TestContext, role: Role, prompt: string, resume: boolean) {
  const { cwd, provider, requests } = await devinFixture(t);
  const input = base(cwd, role);
  const open = async () => {
    if (!resume) return provider.create(input);
    const seed = await provider.create(input);
    await seed.close();
    return provider.resume(seed.providerSessionId, input);
  };
  const active = await open();
  try {
    await collect(active.stream(prompt));
    const wire = (await requests()).filter(({ method }) =>
      ['session/new', 'session/load', 'session/prompt'].includes(method ?? ''),
    );
    assert.ok(wire.some(({ method }) => method === (resume ? 'session/load' : 'session/new')));
    assert.ok(wire.some(({ method }) => method === 'session/prompt'));
    return wire;
  } finally {
    await active.close();
  }
}

async function acp(
  t: TestContext,
  name: Exclude<Provider, 'droid' | 'claude' | 'codex' | 'devin'>,
  role: Role,
  prompt: string,
  resume: boolean,
) {
  const definition = HARNESSES[name];
  const copilotModes = ['agent', 'plan', 'autopilot'].map(
    (mode) => `https://agentclientprotocol.com/protocol/session-modes#${mode}`,
  );
  const { cwd, sent } = await fakeHarness(t, definition, {
    resume: true,
    ...(name === 'opencode' && {
      modes: { currentModeId: 'build', availableModes: [{ id: 'build', name: 'Build' }] },
    }),
    options: [
      {
        id: 'mode', category: 'mode',
        currentValue: name === 'copilot' ? copilotModes[0] : 'agent',
        values: name === 'copilot' ? copilotModes : ['agent', 'build', 'auto', 'code', 'ask', 'plan', 'default'],
      },
      { id: 'allow_all', category: 'permissions', currentValue: 'off', values: ['off', 'on'] },
    ],
  });
  const provider = providers[name];
  process.env.DROIDEX_USER_DATA_DIR = join(home, 'profile');
  const input = base(cwd, role);
  const active: ProviderSession = resume
    ? await provider.resume('previous-synthetic-thread', input)
    : await provider.create(input);
  try {
    await collect(active.stream(prompt));
    const opens = await sent(resume ? 'session/resume' : 'session/new');
    const loads = resume ? await sent('session/load') : [];
    assert.ok(opens.length + loads.length > 0);
    assert.ok((await sent('session/prompt')).length > 0);
    return [opens, loads, await sent('session/prompt'), await sent('argv')];
  } finally {
    await active.close();
  }
}

test('Project dispatch and provider payloads in the unmodified baseline', { timeout: 45_000 }, async (t) => {
  const p = await project(t);
  const sent = new Map<string, string>();
  const startWorker = p.port.startWorker;
  p.port.startWorker = (input, bind) => startWorker(input, async (assignment) => {
    const message = await bind(assignment);
    sent.set(input.harness, message);
    return message;
  });
  await p.call('update_plan', {
    reason: 'Seed one task for each supported agent',
    tasks: PROJECT_HARNESSES.map((provider, i) => ({
      ...tasks[0], id: `T${i + 1}`, title: `Check ${provider}`,
    })),
  });
  const change = (kind: 'instructions' | 'lead-instructions', value: string) =>
    p.read('TEAM.md').then(({ version }) =>
      changeProjectContext(p.service, p.id, { kind, text: value, baseVersion: version }),
    );
  await change('instructions', `Safe rule：${shared}`);
  await change('lead-instructions', `Lead rule：${leadOnly}`);
  const lead = (await readProjectStart(p.service, p.id, 'lead')).text;
  assert.match(lead, new RegExp(leadOnly));
  assert.doesNotMatch(lead, new RegExp(candidateFile));

  for (const [i, name] of PROJECT_HARNESSES.entries()) {
    await t.test(name, async (agent) => {
      await p.call('start_agent', { ...start, task: `T${i + 1}`, harness: name });
      const worker = sent.get(name);
      assert.ok(worker, 'the real dispatch path returned the member message');
      assert.match(worker, new RegExp(shared));
      assert.doesNotMatch(worker, new RegExp(`${leadOnly}|${candidateFile}`));
      for (const role of roles) for (const resume of [false, true]) {
        await agent.test(`${role ?? 'ordinary'} ${resume ? 'resume' : 'new'}`, async (entry) => {
          const cwd = join(dir, `${name}-${role}-${resume}`);
          await mkdir(cwd);
          const prompt = promptFor(role, lead, worker);
          const wire = JSON.stringify(await (
            name === 'droid' ? droid(cwd, role, prompt, resume)
            : name === 'claude' ? claude(cwd, role, prompt, resume)
            : name === 'codex' ? codex(cwd, role, prompt, resume)
            : name === 'devin' ? devin(entry, role, prompt, resume)
            : acp(entry, name, role, prompt, resume)
          ));
          if (role === 'lead') assert.match(wire, new RegExp(leadOnly));
          else assert.doesNotMatch(wire, new RegExp(leadOnly));
          if (role) assert.match(wire, new RegExp(shared));
          else assert.match(wire, /Synthetic ordinary chat/);
          assert.doesNotMatch(wire, new RegExp(candidateFile));
        });
      }
    });
  }
});
