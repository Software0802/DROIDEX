import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ProviderSession } from '../session.js';
import { CodexProvider } from './CodexProvider.js';
import { DESIGN_SESSION_GUIDANCE } from '../../canvas/designSessionGuidance.js';
import { PROJECT_WORKER_GUIDE } from '../../sessionGuidance.js';

const HOME_PROBE = String.raw`#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  appendFileSync('home-probe.jsonl', JSON.stringify({ ...message, home: process.env.CODEX_HOME }) + '\n');
  let result = {};
  if (message.method === 'initialize') result = { userAgent: 'codex/0.180.0' };
  if (message.method === 'config/read') {
    let config = {};
    try { config = JSON.parse(readFileSync(join(process.env.CODEX_HOME, 'probe.json'), 'utf8')); } catch {}
    result = { config, layers: message.params?.includeLayers ? [] : null };
  }
  if (message.method === 'thread/start' || message.method === 'thread/resume')
    result = { thread: { id: 'synthetic-thread' }, model: 'test-model',
      ...(message.params?.permissions ? { activePermissionProfile: { id: message.params.permissions } } : {}) };
  process.stdout.write(JSON.stringify({ id: message.id, result }) + '\n');
});
`;

test('a Bot automation uses its isolated Codex home on start and resume', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-bot-automation-'));
  const userHome = join(root, 'synthetic-user');
  const profile = join(root, 'synthetic-profile');
  const executable = join(root, 'probe.cjs');
  mkdirSync(userHome);
  writeFileSync(
    join(userHome, 'probe.json'),
    JSON.stringify({ developer_instructions: 'SYNTHETIC_USER_MARKER' }),
  );
  writeFileSync(executable, HOME_PROBE);
  chmodSync(executable, 0o755);
  const saved = {
    CODEX_PATH: process.env.CODEX_PATH,
    CODEX_HOME: process.env.CODEX_HOME,
    DROIDEX_USER_DATA_DIR: process.env.DROIDEX_USER_DATA_DIR,
  };
  process.env.CODEX_PATH = executable;
  process.env.CODEX_HOME = userHome;
  process.env.DROIDEX_USER_DATA_DIR = profile;
  const sessions: ProviderSession[] = [];
  try {
    const provider = new CodexProvider();
    const input = {
      cwd: root,
      autonomy: 'low' as const,
      interactionMode: 'auto' as const,
      sessionPurpose: 'chat' as const,
      modelId: 'test-model',
      mcpServers: [],
      botAutomation: true,
      disableNativeMemory: true,
      systemPromptAppend: 'SYNTHETIC_BOT_MARKER',
      interactions: {
        botSandboxPaths: () => ({ denied: [join(root, 'other')], readable: [root] }),
        requestApproval: () => Promise.reject(new Error('unused')),
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    };
    const created = await provider.create(input);
    sessions.push(created);
    await created.close();
    const resumed = await provider.resume(created.providerSessionId, {
      ...input,
      appSessionId: created.providerSessionId,
      resumeId: created.resumeId,
    });
    sessions.push(resumed);
    await resumed.close();
    const ordinary = await provider.create({ ...input, botAutomation: false });
    sessions.push(ordinary);
    await ordinary.close();
    const opened = readFileSync(join(root, 'home-probe.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((request) => request.method === 'thread/start' || request.method === 'thread/resume');
    assert.equal(opened.length, 3);
    for (const request of opened.slice(0, 2)) {
      assert.equal(request.home, join(profile, 'bot', 'codex-home'));
      assert.match(request.params.developerInstructions, /SYNTHETIC_BOT_MARKER/);
      assert.doesNotMatch(request.params.developerInstructions, /SYNTHETIC_USER_MARKER/);
      assert.equal(request.params.config['features.memories'], false);
    }
    assert.equal(opened[2].home, userHome);
    assert.match(opened[2].params.developerInstructions, /SYNTHETIC_USER_MARKER/);
    assert.match(opened[2].params.developerInstructions, /SYNTHETIC_BOT_MARKER/);

    const invalidProfile = join(root, 'not-a-directory');
    writeFileSync(invalidProfile, 'synthetic');
    process.env.DROIDEX_USER_DATA_DIR = invalidProfile;
    const before = readFileSync(join(root, 'home-probe.jsonl'), 'utf8');
    await assert.rejects(provider.create(input));
    assert.equal(readFileSync(join(root, 'home-probe.jsonl'), 'utf8'), before);
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

const CONFIGURED_CODEX = String.raw`#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  appendFileSync('requests.jsonl', JSON.stringify({
    ...message, portRange: process.env.DROIDEX_PORT_RANGE,
  }) + '\n');
  let result = {};
  if (message.method === 'initialize') result = { userAgent: 'codex/0.180.0' };
  if (message.method === 'config/read') result = { config: {
    developer_instructions: 'PROJECT_NATIVE_GUIDANCE_MARKER',
    instructions: 'BASE_NATIVE_GUIDANCE_MARKER',
    mcp_servers: { 'droidex-chats': { url: 'http://127.0.0.1:1/sessions' }, mine: { command: 'x' } },
  }, layers: message.params?.includeLayers ? [] : null };
  if (message.method === 'thread/start' || message.method === 'thread/resume')
    result = {
      thread: { id: 'thread-one' },
      model: 'test-model',
      ...(message.params?.permissions
        ? { activePermissionProfile: { id: message.params.permissions } }
        : {}),
    };
  if (message.method === 'model/list') result = { data: [{ id: 'default-model', displayName: 'Default model', isDefault: true, hidden: false, supportedReasoningEfforts: [], defaultReasoningEffort: 'medium' }], nextCursor: null };
  if (message.method === 'skills/list') result = { data: [] };
  if (message.method === 'plugin/installed') result = { marketplaces: [] };
  if (message.method === 'app/list') result = { data: [], nextCursor: null };
  process.stdout.write(JSON.stringify({ id: message.id, result }) + '\n');
});
`;

test('Codex preserves configured instructions beside Design or worker guidance, keeps outside servers off, and opens a rescue read-only', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'codex-design-config-'));
  const executable = join(directory, 'configured-codex.cjs');
  writeFileSync(executable, CONFIGURED_CODEX);
  chmodSync(executable, 0o755);
  const previousPath = process.env.CODEX_PATH;
  process.env.CODEX_PATH = executable;
  const sessions: ProviderSession[] = [];
  try {
    const provider = new CodexProvider();
    const input = {
      cwd: directory,
      autonomy: 'low' as const,
      interactionMode: 'auto' as const,
      sessionPurpose: 'design' as const,
      modelId: 'test-model',
      mcpServers: [],
      interactions: {
        requestApproval: () => Promise.reject(new Error('unused')),
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    };
    const created = await provider.create(input);
    sessions.push(created);
    await created.close();
    const resumed = await provider.resume(created.providerSessionId, {
      ...input,
      appSessionId: created.providerSessionId,
      resumeId: created.resumeId,
    });
    sessions.push(resumed);
    await resumed.close();
    const worker = await provider.create({
      ...input,
      sessionPurpose: 'chat',
      projectRole: 'worker',
      extraEnv: { DROIDEX_PORT_RANGE: '4100-4109' },
    });
    sessions.push(worker);
    await worker.close();
    // A rescue reads only, whatever autonomy it is given, and sees none of the user's servers.
    const rescue = await provider.create({
      ...input,
      autonomy: 'high',
      sessionPurpose: 'chat',
      projectRole: 'rescue',
    });
    sessions.push(rescue);
    await rescue.close();
    const requests: { method: string; params: Record<string, unknown>; portRange?: string }[] =
      readFileSync(join(directory, 'requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    const opened = requests.filter(
      (request) => request.method === 'thread/start' || request.method === 'thread/resume',
    );
    assert.equal(opened.length, 4);
    for (const request of opened.slice(0, 2)) {
      assert.equal(
        request.params.developerInstructions,
        `PROJECT_NATIVE_GUIDANCE_MARKER\n\n${DESIGN_SESSION_GUIDANCE}`,
      );
      assert.equal('baseInstructions' in request.params, false);
    }
    // Only a server Codex defines can be turned off; the user's own stay on.
    for (const request of opened.slice(0, 2))
      assert.deepEqual(request.params.config, { 'mcp_servers.droidex-chats.enabled': false });
    const workerConfig = opened[2].params.config as Record<string, unknown>;
    assert.equal(workerConfig['mcp_servers.droidex-chats.enabled'], false);
    assert.equal(opened[2].params.approvalPolicy, 'untrusted');
    assert.equal(opened[2].params.approvalsReviewer, 'user');
    const rescueConfig = opened[3].params.config as Record<string, unknown>;
    assert.equal(rescueConfig['mcp_servers.droidex-chats.enabled'], false);
    assert.equal(rescueConfig['mcp_servers.mine.enabled'], false);
    assert.equal(opened[3].params.approvalPolicy, 'never');
    assert.equal(opened[3].params.approvalsReviewer, 'user');
    if (process.platform !== 'win32') {
      assert.equal(workerConfig.default_permissions, 'droidex-subsession-read');
      assert.equal(opened[2].params.permissions, 'droidex-subsession-write');
      assert.equal(opened[3].params.permissions, 'droidex-subsession-read');
    } else {
      assert.equal(opened[2].params.sandbox, 'workspace-write');
      assert.equal(opened[3].params.sandbox, 'read-only');
    }
    assert.equal(
      opened[2].params.developerInstructions,
      `PROJECT_NATIVE_GUIDANCE_MARKER\n\n${PROJECT_WORKER_GUIDE}`,
    );
    assert.equal(opened[2].portRange, '4100-4109');
    assert.equal(opened[1].params.threadId, created.resumeId);
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    if (previousPath === undefined) delete process.env.CODEX_PATH;
    else process.env.CODEX_PATH = previousPath;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a Codex chat picked without a model starts on the provider default, new and resumed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'codex-default-model-'));
  const executable = join(directory, 'configured-codex.cjs');
  writeFileSync(executable, CONFIGURED_CODEX);
  chmodSync(executable, 0o755);
  const previousPath = process.env.CODEX_PATH;
  process.env.CODEX_PATH = executable;
  const sessions: ProviderSession[] = [];
  try {
    const provider = new CodexProvider();
    const input = {
      cwd: directory,
      autonomy: 'low' as const,
      interactionMode: 'auto' as const,
      sessionPurpose: 'chat' as const,
      mcpServers: [],
      interactions: {
        requestApproval: () => Promise.reject(new Error('unused')),
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    };
    const created = await provider.create(input);
    sessions.push(created);
    await created.close();
    const resumed = await provider.resume(created.providerSessionId, {
      ...input,
      appSessionId: created.providerSessionId,
      resumeId: created.resumeId,
    });
    sessions.push(resumed);
    await resumed.close();
    const requests: { method: string; params: Record<string, unknown> }[] = readFileSync(
      join(directory, 'requests.jsonl'),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const opened = requests.filter(
      (request) => request.method === 'thread/start' || request.method === 'thread/resume',
    );
    assert.equal(opened.length, 2);
    for (const request of opened) assert.equal(request.params.model, 'default-model');
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
    if (previousPath === undefined) delete process.env.CODEX_PATH;
    else process.env.CODEX_PATH = previousPath;
    rmSync(directory, { recursive: true, force: true });
  }
});
