import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';

import type { PermissionKind } from '@droidex/protocol';

import { botToolSet } from './bot/botMcpServer.js';
import { COMPUTER_USE_CONFIRMATION } from './computerUse/computerUsePolicy.js';
import {
  approvalRequests,
  createInteractionsHarness,
  latestApprovalRequest,
  permissionInput,
} from './testing/sessionInteractionsSupport.js';
import { botStoreDirectory } from './bot/botStore.js';
import { droidexHistoryDir, droidexUserDataDir } from './droidexPaths.js';

test('a supervised Bot asks before sending a chat or creating an automation', async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('home').summary.botTools = botToolSet('home');
  harness.interactions.botAutonomy = () => 'off';
  harness.interactions.allowBotStep = () => true;
  const interactions = harness.interactions.interactionsFor({ id: 'home' });
  for (const [serverName, toolName] of [
    ['droidex-sessions', 'session_send'],
    ['droidex-automations', 'automation_create'],
    ['droidex-bot', 'project_send'],
    // The Library is the user's shared memory, and another server's tool is not the Bot's own.
    ['droidex-library', 'memory_remember'],
    ['notes', 'memory_save'],
    ['droidex-browser', 'browser_click'],
  ]) {
    const pending = interactions.requestApproval({
      request: {
        appSessionId: 'home',
        requestId: toolName,
        kind: 'mcp',
        canAlwaysAllow: true,
        title: toolName,
        detail: '',
        raw: {},
      },
      confirmationType: 'mcp_tool',
      mcpTools: [{ serverName, toolName }],
    });
    assert.equal(latestApprovalRequest(harness.emitted).requestId, toolName);
    await harness.interactions.respondToApproval('home', toolName, 'refuse');
    assert.equal(await pending, 'refuse');
  }
});

test('a Bot reads, saves and tidies its own memory at every autonomy without a card', async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high', 'bypass'] as const) {
    const harness = createInteractionsHarness();
    harness.addLiveSession('home').summary.botTools = botToolSet('home');
    harness.interactions.botAutonomy = () => autonomy;
    const interactions = harness.interactions.interactionsFor({ id: 'home' });
    for (const toolName of ['memory_list', 'memory_save', 'memory_forget']) {
      const outcome = interactions.requestApproval({
        request: {
          ...{ appSessionId: 'home', requestId: toolName, title: toolName, detail: '' },
          ...{ kind: 'mcp', canAlwaysAllow: true, raw: {} },
        },
        confirmationType: 'mcp_tool',
        mcpTools: [{ serverName: 'droidex-bot', toolName }],
      });
      assert.equal(approvalRequests(harness.emitted).length, 0, `${toolName} at ${autonomy}`);
      assert.equal(await outcome, 'proceed_once');
    }
  }
});

test('a Bot reader runs only its own role tools, the browser and computer use at every autonomy, and is refused any other step without a card', async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
    const harness = createInteractionsHarness();
    const reader = harness.addLiveSession('reader');
    reader.summary.autonomy = autonomy;
    reader.summary.botTools = botToolSet('reader');
    const interactions = harness.interactions.interactionsFor({ id: 'reader' });
    const ask = (serverName: string, toolName: string) =>
      interactions.requestApproval({
        request: {
          appSessionId: 'reader',
          requestId: toolName,
          kind: 'mcp',
          canAlwaysAllow: true,
          title: toolName,
          detail: '{}',
          raw: {},
        },
        confirmationType: 'mcp_tool',
        mcpTools: [{ serverName, toolName }],
      });
    assert.equal(await ask('droidex-bot', 'report'), 'proceed_once');
    assert.equal(await ask('droidex-browser', 'browser_click'), 'proceed_once');
    assert.equal(await ask('droidex_computer', 'computer_use'), 'proceed_once');
    assert.equal(await ask('droidex-browser', 'load_tools'), 'proceed_once');
    // Home's tool, an ordinary chat tool and the Library are not a reader's, and nobody could answer a card.
    assert.deepEqual(
      await Promise.all([
        ask('droidex-bot', 'item_save'),
        ask('droidex-sessions', 'session_list'),
        ask('droidex-library', 'memory_search'),
      ]),
      ['refuse', 'refuse', 'refuse'],
    );
    // Droid asks for a web page as if it were a command, in the same words a command could have.
    const askDroid = (name: string) =>
      interactions.requestApproval({
        request: {
          ...{ appSessionId: 'reader', requestId: name, title: '', detail: '' },
          ...{ kind: 'exec', canAlwaysAllow: true },
          raw: {
            toolUses: [
              {
                toolUse: { name },
                details: { type: 'exec', fullCommand: 'Fetch URL: https://x.y' },
              },
            ],
          },
        },
        confirmationType: 'exec',
      });
    assert.equal(await askDroid('FetchUrl'), 'proceed_once');
    assert.equal(await askDroid('Execute'), 'refuse');
    assert.equal(approvalRequests(harness.emitted).length, 0);
  }
});

test("computer use's card for an app waits for the user in every Bot chat, whatever Bot would allow", async () => {
  for (const role of ['home', 'reader', 'writer'] as const) {
    const harness = createInteractionsHarness();
    const live = harness.addLiveSession(role);
    live.summary.autonomy = 'high';
    live.summary.botTools = botToolSet(role);
    harness.interactions.allowBotStep = () => true;
    harness.interactions.consumeBotGrant = () => Promise.resolve(true);
    // Only the user's answer may reach it, so it has to be open before anything is awaited.
    const card = harness.interactions.interactionsFor({ id: role }).requestApproval({
      request: {
        appSessionId: role,
        requestId: 'app-1',
        kind: 'mcp',
        canAlwaysAllow: true,
        title: 'Use Notes',
        detail: 'Click Save in Notes',
        raw: { toolName: 'computer_use' },
      },
      confirmationType: COMPUTER_USE_CONFIRMATION,
      signature: 'app-1',
    });
    assert.equal(latestApprovalRequest(harness.emitted).requestId, 'app-1');
    await harness.interactions.respondToApproval(role, 'app-1', 'proceed_once');
    assert.equal(await card, 'proceed_once');
  }
});

test("a Bot session's native steps are reviewed unless listed, and allowed once at most", async () => {
  for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
    const harness = createInteractionsHarness();
    const writer = harness.addLiveSession('writer');
    writer.summary.autonomy = autonomy;
    writer.summary.botTools = botToolSet('writer');
    const interactions = harness.interactions.interactionsFor({ id: 'writer' });
    const review = interactions.requiresApprovalReview;
    assert.equal(review?.('other', { toolName: 'Read', input: {} }), false);
    // The Project classifier would let these by; a Bot session's list does not.
    assert.equal(review?.('exec', permissionInput('ls', 'ls')), true);
    assert.equal(review?.('other', { permissions: { network: {} } }), true);
    assert.equal(review?.('mcp', { toolName: 'mcp__droidex-bot__report' }), true);

    const step = interactions.requestApproval({
      request: {
        appSessionId: 'writer',
        requestId: 'exec-1',
        kind: 'exec',
        canAlwaysAllow: true,
        title: 'Run tests',
        detail: 'npm test',
        raw: {},
      },
      confirmationType: 'exec',
      signature: 'exec::npm test',
    });
    assert.equal(latestApprovalRequest(harness.emitted).canAlwaysAllow, false);
    await harness.interactions.respondToApproval('writer', 'exec-1', 'proceed_always');
    assert.equal(await step, 'proceed_once');
  }
  const harness = createInteractionsHarness();
  harness.addLiveSession('chat');
  const ordinary = harness.interactions.interactionsFor({ id: 'chat' });
  assert.equal(ordinary.requiresApprovalReview?.('exec', permissionInput('ls', 'ls')), false);
});

test("a step in the user's own chat runs without a card once Bot allows it for them, and a Project worker's never does", async () => {
  const harness = createInteractionsHarness();
  harness.addLiveSession('chat');
  harness.addLiveSession('worker').summary.projectTools = 'worker-1';
  harness.interactions.allowBotStep = () => true;
  const ask = (id: string) =>
    harness.interactions.interactionsFor({ id }).requestApproval({
      request: {
        ...{ appSessionId: id, requestId: id, title: 'Run tests', detail: 'npm test' },
        ...{ kind: 'exec', canAlwaysAllow: true, raw: {} },
      },
      confirmationType: 'exec',
    });
  assert.equal(await ask('chat'), 'proceed_once');
  const held = ask('worker');
  assert.equal(latestApprovalRequest(harness.emitted).requestId, 'worker');
  await harness.interactions.respondToApproval('worker', 'worker', 'refuse');
  assert.equal(await held, 'refuse');
});

test('no Bot reaches what another Bot saved or its folder, however the step names it', async () => {
  const store = botStoreDirectory(droidexHistoryDir());
  const homes = join(droidexUserDataDir(), 'bot', 'home');
  const [own, other] = [join(homes, 'Bot'), join(homes, 'Two-0a1b2c3d')];
  const record = join(store, 'bot.json');
  const theirs = join(store, '0a1b2c3d-0000-0000-0000-000000000000.json');
  for (const folder of [store, own, other]) mkdirSync(folder, { recursive: true });
  for (const file of [record, theirs, join(own, 'notes.md')]) writeFileSync(file, '{}');
  symlinkSync(theirs, join(own, 'link.json'));
  symlinkSync(store, join(own, 'saved'));

  const harness = createInteractionsHarness();
  const live = harness.addLiveSession('home');
  live.summary.autonomy = 'high';
  live.summary.cwd = own;
  live.summary.botTools = botToolSet('home');
  harness.interactions.botData = () => ({ folder: own, record });
  harness.interactions.allowBotStep = () => true;
  const interactions = harness.interactions.interactionsFor({ id: 'home' });
  let asked = 0;
  // As Claude Code does: a step that needs no review runs, any other asks.
  const run = async (kind: PermissionKind, toolName: string, input: Record<string, unknown>) => {
    const raw = { toolName, input, cwd: own };
    if (!interactions.requiresApprovalReview?.(kind, raw)) return 'unasked';
    const requestId = `step-${String(asked++)}`;
    return interactions.requestApproval({
      request: {
        ...{ appSessionId: 'home', requestId, kind, raw },
        ...{ canAlwaysAllow: false, title: toolName, detail: '' },
      },
      confirmationType: kind,
    });
  };
  const bash = (command: string) => run('exec', 'Bash', { command });
  const ask = (kind: PermissionKind, raw: Record<string, unknown>) =>
    interactions.requestApproval({
      request: {
        ...{ appSessionId: 'home', requestId: `step-${String(asked++)}`, kind, raw },
        ...{ canAlwaysAllow: false, title: '', detail: '' },
      },
      confirmationType: kind,
    });

  const refused: [string, () => unknown][] = [
    [
      'read shared Codex home',
      () =>
        run('other', 'Read', {
          file_path: join(droidexUserDataDir(), 'bot', 'codex-home', 'sessions', 'other.jsonl'),
        }),
    ],
    [
      'read Project storage',
      () =>
        run('other', 'Read', {
          file_path: join(droidexUserDataDir(), 'projects', 'sealed', 'record.json'),
        }),
    ],
    [
      'read Library storage',
      () =>
        run('other', 'Read', { file_path: join(droidexUserDataDir(), 'library', 'library.db') }),
    ],
    ['read', () => run('other', 'Read', { file_path: theirs })],
    ['read by a relative path', () => run('other', 'Read', { file_path: relative(own, theirs) })],
    ['read through a link', () => run('other', 'Read', { file_path: join(own, 'link.json') })],
    ['grep the data', () => run('other', 'Grep', { pattern: 'x', path: droidexHistoryDir() })],
    ['glob by pattern', () => run('other', 'Glob', { pattern: `${store}/*.json` })],
    ['edit', () => run('edit', 'Edit', { file_path: theirs })],
    ['write in its folder', () => run('create', 'Write', { file_path: join(other, 'x.md') })],
    ['cat', () => bash(`cat '${theirs}'`)],
    [
      'cat from the home directory',
      () => bash(`cat "$HOME/${relative(process.env.HOME ?? '', theirs)}"`),
    ],
    ['cat after cd', () => bash(`cd '${store}' && cat *.json`)],
    ['cat through a linked folder', () => bash('cat saved/0a1b2c3d-*.json')],
    ['cat in a shell of its own', () => bash(`/bin/zsh -lc "cat '${theirs}'"`)],
    ['redirect over it', () => bash(`echo {} > '${theirs}'`)],
    ['a loop over the files', () => bash(`for f in '${store}'/*; do cat "$f"; done`)],
    ['a variable', () => bash(`D='${store}'; cat "$D/bot.json" "$D/$NAME.json"`)],
    ['a script argument', () => bash(`python3 -c "open('${theirs}').read()"`)],
    ['rm a folder', () => bash(`rm -rf '${other}'`)],
    ['rm its neighbour', () => bash('rm -rf ../Two-*')],
    ['rm above them', () => bash(`rm -rf '${dirname(homes)}'`)],
    ['find from above', () => bash(`find '${droidexHistoryDir()}' -name '*.json'`)],
    ['the automations file', () => bash(`cat '${join(droidexUserDataDir(), 'automations.json')}'`)],
    [
      'the suggested tasks',
      () => bash(`sqlite3 '${join(droidexUserDataDir(), 'suggested-tasks.sqlite')}' 'DELETE'`),
    ],
    ['the suggested tasks by a pattern', () => bash(`rm '${droidexUserDataDir()}'/suggested-*`)],
    // As Droid, Codex and the ACP harnesses word their requests.
    [
      'as Droid asks',
      () => harness.permissionHandler({ id: 'home' })(permissionInput('d', `cat '${theirs}'`)),
    ],
    ['as Codex asks to run', () => ask('exec', { command: `/bin/zsh -lc "cat '${theirs}'"` })],
    ['as Codex asks to change', () => ask('edit', { changes: [{ path: theirs, kind: 'update' }] })],
    [
      'as ACP asks',
      () => ask('other', { toolCallId: 't', kind: 'read', locations: [{ path: theirs }] }),
    ],
    [
      'as ACP searches',
      () => ask('other', { toolCallId: 's', kind: 'search', rawInput: { path: store } }),
    ],
  ];
  // Only where the disk ignores case does another case name the same file.
  if (existsSync(theirs.toUpperCase()))
    refused.push([
      'read in another case',
      () => run('other', 'Read', { file_path: theirs.toUpperCase() }),
    ]);
  const leaked: string[] = [];
  // Droid has one word for both refusals.
  for (const [name, step] of refused)
    if (!['refuse', 'cancel'].includes(String(await step()))) leaked.push(name);
  assert.deepEqual(leaked, []);
  assert.equal(approvalRequests(harness.emitted).length, 0);

  const allowed: [string, () => Promise<string>][] = [
    ['read its own save', () => run('other', 'Read', { file_path: record })],
    ['read its own file', () => run('other', 'Read', { file_path: 'notes.md' })],
    ['grep its folder', () => run('other', 'Grep', { pattern: '/a/b' })],
    ['edit its own file', () => run('edit', 'Edit', { file_path: join(own, 'notes.md') })],
    ['cat its own save', () => bash(`cat '${record}'`)],
    [
      'ordinary commands',
      () => bash('cd /workspace && rm -rf dist/* "$TMPDIR/x" && grep -r "a/b" . | cut -d/ -f1'),
    ],
    ['read elsewhere', () => run('other', 'Read', { file_path: '/workspace/a.ts' })],
  ];
  const held: string[] = [];
  for (const [name, step] of allowed)
    if (!['unasked', 'proceed_once'].includes(await step())) held.push(name);
  assert.deepEqual(held, []);
});
