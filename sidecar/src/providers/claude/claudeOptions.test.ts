import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk';

import type { Autonomy, BotToolSet } from '@droidex/protocol';
import { botToolSet } from '../../bot/botMcpServer.js';
import type { ProviderSession } from '../session.js';
import { ClaudeProvider } from './ClaudeProvider.js';
import { managedExecutableSettings, sessionOptions } from './claudeOptions.js';

const BOT_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/bot' };
const BROWSER_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/browser' };
const COMPUTER_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/computer' };
const USER_SERVER = { type: 'stdio' as const, command: 'mine' };
// The Bot tools stay in view; the other two wait for a tool search.
const BOT_CHAT_SERVERS = {
  'droidex-bot': { ...BOT_SERVER, alwaysLoad: true },
  'droidex-browser': BROWSER_SERVER,
  'droidex-computer': COMPUTER_SERVER,
};

function options(
  input: {
    botTools?: BotToolSet;
    projectRole?: 'lead' | 'worker';
    resumeId?: string;
    autonomy?: Autonomy;
  } = {},
  mcpServers: Record<string, typeof BOT_SERVER | typeof USER_SERVER> = {
    'droidex-bot': BOT_SERVER,
    'droidex-browser': BROWSER_SERVER,
    'droidex-computer': COMPUTER_SERVER,
    mine: USER_SERVER,
  },
) {
  return sessionOptions(
    {
      appSessionId: 'app',
      executable: '/unused',
      cwd: '/workspace',
      autonomy: input.autonomy ?? 'high',
      interactionMode: 'auto',
      ...(input.botTools ? { botTools: input.botTools } : {}),
      ...(input.projectRole ? { projectRole: input.projectRole } : {}),
      ...(input.resumeId ? { resumeId: input.resumeId } : {}),
      models: [],
      mcpServers,
      interactions: {
        requestApproval: async () => 'cancel',
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    },
    new AbortController(),
    () => false,
    () => undefined,
    () => input.autonomy ?? 'high',
  );
}

test("a Bot reader runs with read-only built-in tools, DROIDEX's servers alone and no settings file, on start and resume, at every autonomy", () => {
  for (const resumeId of [undefined, 'provider-1'])
    for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
      const scoped = options({ botTools: botToolSet('reader'), resumeId, autonomy });
      assert.deepEqual(scoped.tools, [
        ...['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'],
        'ToolSearch',
      ]);
      assert.deepEqual(scoped.mcpServers, BOT_CHAT_SERVERS);
      assert.equal(scoped.strictMcpConfig, true);
      // The user's hooks and plugins come from settings files, not MCP config.
      assert.deepEqual(scoped.settingSources, []);
    }
  const ordinary = options();
  assert.deepEqual(ordinary.settingSources, ['user', 'project', 'local']);
  assert.deepEqual(Object.values(ordinary.mcpServers ?? {}), [
    ...[BOT_SERVER, BROWSER_SERVER, COMPUTER_SERVER],
    USER_SERVER,
  ]);
  assert.equal(ordinary.tools, undefined);
});

test("Bot Home and a writer build with DROIDEX's servers alone and no settings file, and only a writer has tools whose card or work Home could not follow", () => {
  for (const role of ['home', 'writer'] as const) {
    const scoped = options({ botTools: botToolSet(role) });
    assert.ok(Array.isArray(scoped.tools));
    for (const tool of ['Edit', 'Write', 'Bash']) assert.ok(scoped.tools.includes(tool), tool);
    for (const tool of ['Agent', 'AskUserQuestion'])
      assert.equal(scoped.tools.includes(tool), role === 'writer', tool);
    assert.deepEqual(scoped.settingSources, []);
    assert.deepEqual(scoped.mcpServers, BOT_CHAT_SERVERS);
    assert.equal(scoped.strictMcpConfig, true);
  }
});

// Writes down how it was started, and answers what the SDK asks while opening.
const LAUNCH_PROBE = String.raw`#!/usr/bin/env node
require('node:fs').writeFileSync('launch.json', JSON.stringify(process.argv.slice(2)));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { type, request_id } = JSON.parse(line);
  if (type !== 'control_request') return;
  const response = { subtype: 'success', request_id, response: { models: [], commands: [] } };
  process.stdout.write(JSON.stringify({ type: 'control_response', response }) + '\n');
});
`;

test('a Bot automation loads none of the settings files or CLAUDE.md an ordinary chat does, on start and resume', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'claude-bot-automation-'));
  const executable = join(cwd, 'probe.cjs');
  writeFileSync(executable, LAUNCH_PROBE, { mode: 0o755 });
  process.env.CLAUDE_PATH = executable;
  t.after(() => {
    delete process.env.CLAUDE_PATH;
    rmSync(cwd, { recursive: true, force: true });
  });
  const ordinary = {
    cwd,
    autonomy: 'low' as const,
    interactionMode: 'auto' as const,
    mcpServers: [],
    disableNativeMemory: true,
    interactions: {
      requestApproval: () => Promise.reject(new Error('unused')),
      requestQuestion: () => Promise.reject(new Error('unused')),
      isActive: () => true,
      cancelPending: () => undefined,
    },
  };
  // Claude Code reads CLAUDE.md, like settings, only from the sources it is given.
  const loadsUserFiles = async (opening: Promise<ProviderSession>) => {
    const session = await opening;
    await session.setModel({ fastMode: false });
    await session.close();
    const args: string[] = JSON.parse(readFileSync(join(cwd, 'launch.json'), 'utf8'));
    return /--setting-sources[= ]user/.test(args.join(' '));
  };
  const provider = new ClaudeProvider();
  const automation = { ...ordinary, botAutomation: true };
  const appSessionId = randomUUID();
  assert.equal(await loadsUserFiles(provider.create(ordinary)), true);
  assert.equal(await loadsUserFiles(provider.create(automation)), false);
  assert.equal(
    await loadsUserFiles(provider.resume(appSessionId, { ...automation, appSessionId })),
    false,
  );
});

test('a Project chat always has its Project tools in view, since a lead has no tool search', () => {
  for (const projectRole of ['lead', 'worker'] as const)
    assert.deepEqual(
      options({ projectRole }, { 'droidex-project': BOT_SERVER, 'droidex-browser': BROWSER_SERVER })
        .mcpServers,
      {
        'droidex-project': { ...BOT_SERVER, alwaysLoad: true },
        'droidex-browser': BROWSER_SERVER,
      },
    );
});

test('Claude Code refuses a Bot chat opened without its Bot server, on start and resume', () => {
  for (const role of ['home', 'writer'] as const)
    for (const resumeId of [undefined, 'provider-1'])
      assert.throws(
        () => options({ botTools: botToolSet(role), resumeId }, { mine: USER_SERVER }),
        /without its Bot tools/,
      );
});

test('managed hooks and helpers, which run whatever a Bot session turns off, are found in the policy tier', async () => {
  const resolved = await resolveSettings({
    settingSources: [],
    serverManagedSettings: {
      model: 'opus',
      apiKeyHelper: '/usr/local/bin/key',
      hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'true' }] }] },
      enabledPlugins: {},
    },
  });
  assert.deepEqual(managedExecutableSettings(resolved), ['hooks', 'apiKeyHelper']);
});
