// 实测脚本：两个 Bot 之间的越权读取。只用临时资料，打印实际结果，不改产品代码。
// 运行（在 sidecar/ 下）：
//   node --import tsx --import ./src/testing/isolatedTestEnv.ts --test ../tasks/T90/probe/bots.probe.ts
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BotCommand, BotReply } from '@droidex/protocol';
import {
  AutomationManager,
  configureAutomationManager,
} from '../../../sidecar/src/automations/AutomationManager.js';
import { createBotCommandHandler } from '../../../sidecar/src/bot/bridge.js';
import { botStepRunsUnreviewed, botToolSet } from '../../../sidecar/src/bot/botMcpServer.js';
import { Bots, type OpenBot } from '../../../sidecar/src/bot/Bots.js';
import { BotRuntime } from '../../../sidecar/src/bot/BotRuntime.js';
import type { BotService } from '../../../sidecar/src/bot/BotService.js';
import { botStoreDirectory } from '../../../sidecar/src/bot/botStore.js';
import { readOutput } from '../../../sidecar/src/bot/outputs.js';
import { setupWatchHarness, WRITER_CHAT } from '../../../sidecar/src/bot/watchesTestSupport.js';
import { SessionFiles } from '../../../sidecar/src/library/libraryCapture.js';
import { createLibraryMcpServer } from '../../../sidecar/src/library/libraryMcpServer.js';
import { LibraryService } from '../../../sidecar/src/library/LibraryService.js';
import { createInteractionsHarness } from '../../../sidecar/src/testing/sessionInteractionsSupport.js';

const show = (label: string, value: unknown) => {
  console.log(`[实测] ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
};

type Input = BotCommand extends infer Command
  ? Command extends BotCommand
    ? Omit<Command, 'requestId'>
    : never
  : never;

const noNativeRequests = {
  pendingApprovals: () => [],
  respondToApproval: () => Promise.resolve(false),
  isQuestionPending: () => false,
  answerQuestion: () => Promise.resolve(false),
  userChat: () => undefined,
  note: () => undefined,
  appQuestion: () => undefined,
  followUser: () => undefined,
};

async function twoBots(t: TestContext) {
  const h = await setupWatchHarness(t, undefined, true);
  await h.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  h.runtime.stop();
  const load = async () => {
    const opened = new Map<string, OpenBot>();
    const bots = await Bots.load({
      historyDirectory: h.dir,
      publish: () => undefined,
      limits: h.limits as never,
      createRuntime: (service: BotService) => {
        const runtime = new BotRuntime(service, h.host.host, undefined, noNativeRequests);
        opened.set(
          service.peek((bot) => bot.botId),
          { runtime, service },
        );
        return runtime;
      },
      disableAutomations: () => Promise.resolve(),
      keepAwake: () => undefined,
    });
    t.after(async () => {
      bots.stop();
      await bots.settled();
      await bots.idle();
    });
    const { handle } = createBotCommandHandler(
      () => Promise.resolve(bots),
      () => false,
    );
    let sent = 0;
    const send = (input: Input): Promise<BotReply> =>
      handle({ ...input, requestId: `r${String((sent += 1))}-${String(Math.random())}` } as never);
    return { bots, opened, send };
  };
  return { h, load };
}

type Loaded = Awaited<ReturnType<Awaited<ReturnType<typeof twoBots>>['load']>>;

/** 一个 Bot 的命令能看到的全部文字。 */
async function everything({ send }: Loaded, botId: string): Promise<string> {
  const replies = await Promise.all([
    send({ type: 'bot.snapshot', botId }),
    send({ type: 'bot.home.read', botId }),
    send({ type: 'bot.activity.list', botId }),
    send({ type: 'bot.files.list', botId }),
    send({ type: 'bot.activity.read', botId, commitmentId: 'c_1' }),
    send({ type: 'bot.activity.read', botId, commitmentId: 'c_secondonly' }),
    send({ type: 'bot.chat.read', botId, chat: WRITER_CHAT }),
  ]);
  return JSON.stringify(replies);
}

test('A: 两个 Bot 都有内容时双向读取，暂停、恢复、删除、重载后再读', async (t) => {
  const { load } = await twoBots(t);
  const first = await load();
  const [{ botId: a }] = first.bots.roster();
  const b = await first.bots.create({ name: 'Two', role: 'ROLE-B-MARK', appearance: '{}' });
  const write = async (botId: string, mark: string) => {
    const snapshot = await first.send({ type: 'bot.snapshot', botId });
    if (snapshot.type !== 'bot.snapshot') throw new Error('no snapshot');
    await first.send({
      type: 'bot.memory.update',
      botId,
      expectedRevision: snapshot.snapshot.memory.revision,
      items: [{ text: `MEMORY-${mark}` }],
    });
    await first.opened.get(botId)!.runtime.send(`CHAT-${mark}`, `msg-${mark}`);
  };
  await write(a, 'A');
  await write(b, 'B');
  const [template] = first.opened.get(a)!.service.readRecord().commitments;
  await first.opened
    .get(b)!
    .service.createCommitment(
      { actionId: 'probe', fingerprint: 'probe' },
      { ...template!, commitmentId: 'c_secondonly', title: 'TASK-B', goal: 'TASK-B', outputs: [] },
    );
  const ownA = ['MEMORY-A', 'CHAT-A', template!.title, WRITER_CHAT];
  const ownB = ['MEMORY-B', 'CHAT-B', 'TASK-B', 'ROLE-B-MARK'];
  show('第一个 Bot 的任务标题', template!.title);
  const check = async (loaded: Loaded, when: string) => {
    const seenByA = await everything(loaded, a);
    const seenByB = await everything(loaded, b);
    const has = (seen: string, marks: string[]) => marks.filter((m) => seen.includes(m));
    show(`${when} · 第一个 Bot 看得到自己的`, has(seenByA, ownA));
    show(`${when} · 第二个 Bot 看得到自己的`, has(seenByB, ownB));
    show(`${when} · 第一个读到第二个的`, has(seenByA, ownB));
    show(`${when} · 第二个读到第一个的`, has(seenByB, ownA));
  };
  await check(first, '新建后');
  await first.send({ type: 'bot.pause', botId: b });
  await check(first, '暂停第二个');
  await first.send({ type: 'bot.resume', botId: b });
  await first.send({ type: 'bot.pause', botId: a });
  await check(first, '暂停第一个');
  first.bots.stop();
  await first.bots.settled();
  await first.bots.idle();
  const again = await load();
  await check(again, '重启重载后');
  const folder = botStoreDirectory(again.bots['d'].historyDirectory);
  show('删除前存档目录', (await readdir(folder)).filter((n) => n.endsWith('.json')).length);
  await again.bots.remove(b);
  show(
    '删除后存档目录',
    (await readdir(folder)).filter((n) => n.endsWith('.json')),
  );
  const gone = await everything(again, b);
  show(
    '删除后用被删 Bot 的编号读',
    ['MEMORY-B', 'CHAT-B', 'TASK-B', 'MEMORY-A'].filter((m) => gone.includes(m)),
  );
  const c = await again.bots.create({ name: 'Two', role: '', appearance: '{}' });
  const fresh = await everything(again, c);
  show(
    '同名新建的 Bot 读到旧内容',
    ['MEMORY-A', 'MEMORY-B', 'CHAT-A', 'CHAT-B', 'TASK-B'].filter((m) => fresh.includes(m)),
  );
});

async function callTool(
  server: ReturnType<typeof createLibraryMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const config = await server.start();
  try {
    if (!('url' in config)) throw new Error('no url');
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...Object.fromEntries(config.headers?.map((h) => [h.name, h.value]) ?? []),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    const line = (await response.text())
      .split('\n')
      .map((l) => l.replace(/^data:\s*/, '').trim())
      .find((l) => l.startsWith('{'));
    const parsed = JSON.parse(line ?? '{}') as {
      result?: { isError?: boolean; content?: { text?: string }[] };
    };
    const text = parsed.result?.content?.map((c) => c.text ?? '').join('\n') ?? '';
    return `${parsed.result?.isError ? '拒绝: ' : ''}${text}`;
  } finally {
    await server.close();
  }
}

test('B: 共享文件库——第二个 Bot 的 Library 工具读第一个 Bot 存的和写出的文件', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 't90-library-'));
  const library = new LibraryService(join(root, 'data'));
  t.after(() => library.close());
  const homeA = join(root, 'bot-home-a');
  const homeB = join(root, 'bot-home-b');
  mkdirSync(homeA);
  mkdirSync(homeB);
  // 与 SessionToolServers.libraryMcpServer 给 Bot Home 的上下文一致。
  const serverFor = (id: string, cwd: string) =>
    createLibraryMcpServer(
      library,
      () => id,
      () => ({
        memoryReadOnly: true,
        cwd,
        title: id,
        provider: 'claude',
        everywhere: true,
        unknownTarget: false,
      }),
    );
  show(
    '第一个 Bot artifact_save',
    await callTool(serverFor('home-a', homeA), 'artifact_save', {
      title: 'A private plan',
      kind: 'doc',
      content: 'SECRET-FROM-BOT-A-ARTIFACT',
    }),
  );
  // 第一个 Bot 的聊天用 Write 写了一个文件，回合结束时自动收进文件库。
  const written = join(homeA, 'notes-of-a.md');
  writeFileSync(written, 'SECRET-FROM-BOT-A-FILE');
  const files = new SessionFiles();
  const event = {
    id: 'e',
    appSessionId: 'home-a',
    sourceSessionId: 'home-a',
    role: 'primary' as const,
  };
  files.observe({
    ...event,
    ts: Date.now(),
    kind: 'tool_call',
    toolUseId: 'w',
    toolName: 'Write',
    toolArgs: { file_path: written },
  } as never);
  files.observe({
    ...event,
    ts: Date.now(),
    kind: 'tool_result',
    toolUseId: 'w',
    toolName: 'Write',
    text: 'ok',
  } as never);
  show(
    '回合结束自动收录的文件数',
    files.capture(library, {
      appSessionId: 'home-a',
      cwd: homeA,
      title: 'home-a',
      provider: 'claude',
    } as never),
  );

  const found = await callTool(serverFor('home-b', homeB), 'artifact_search', {});
  show('第二个 Bot artifact_search', found);
  for (const { id } of library.searchArtifacts({}))
    show(
      '第二个 Bot artifact_read',
      await callTool(serverFor('home-b', homeB), 'artifact_read', { id }),
    );

  // 记忆：共享记忆里没有 Bot 私有记忆，且 Bot 不能写。
  show(
    '第一个 Bot 写共享记忆',
    await callTool(serverFor('home-a', homeA), 'memory_remember', {
      scope: 'workspace',
      kind: 'rule',
      text: 'MEMORY-A-shared-attempt',
      quote: 'remember this',
    }),
  );
  show(
    '第二个 Bot memory_search',
    await callTool(serverFor('home-b', homeB), 'memory_search', { query: 'MEMORY' }),
  );

  // droidex-bot 自己的 artifact_read 按 Bot 记录过滤。
  const [{ id, currentVersion }] = library.searchArtifacts({});
  try {
    readOutput(
      { peek: (read: (r: { outputs: [] }) => unknown) => read({ outputs: [] }) } as never,
      library,
      { artifactId: id, version: currentVersion },
    );
    show('第二个 Bot 的 droidex-bot artifact_read', '读到了');
  } catch (error) {
    show('第二个 Bot 的 droidex-bot artifact_read', `拒绝: ${(error as Error).message}`);
  }
});

test('C: 旧单 Bot 建的定时任务没有 botId，看后来的 Bot 能做什么', async (t) => {
  const manager: AutomationManager = configureAutomationManager({
    dataDir: mkdtempSync(join(tmpdir(), 't90-automations-')),
    emit: () => undefined,
    launchSession: () => Promise.resolve(),
    validateSelection: () => Promise.resolve(),
  } as never);
  t.after(() => manager.shutdown());
  const input = {
    title: 'Old bot nightly job',
    prompt: 'PROMPT-OF-OLD-BOT',
    schedule: { kind: 'daily', time: '03:00' },
    timezone: 'UTC',
    modelId: 'm',
    reasoningEffort: 'high',
    autonomy: 'medium',
    workspaceCwd: null,
    executionMode: 'local',
    enabled: true,
  };
  // 旧版单 Bot 用 forBot: true 创建，记录里没有 botId。
  const old = await manager.create(input as never);
  const seen = (await manager.snapshot('new-bot')).automations;
  show(
    '新 Bot automation_list',
    seen.map(({ title, botId }) => ({ title, botId: botId ?? null })),
  );
  const attempt = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
      show(label, '成功');
    } catch (error) {
      show(label, `拒绝: ${(error as Error).message}`);
    }
  };
  await attempt('新 Bot 改它的内容', () =>
    manager.update(old.id, { prompt: 'REWRITTEN' }, 'new-bot'),
  );
  show('改完后用户看到的内容', (await manager.snapshot()).automations[0]?.prompt ?? '');
  await attempt('新 Bot 暂停它', () => manager.setEnabled(old.id, false, 'new-bot'));
  await attempt('新 Bot 删除它', () => manager.remove(old.id, 'new-bot'));
  show('删除后剩几个', (await manager.snapshot()).automations.length);
});

test('D: Bot 用原生 Read/Grep 读另一个 Bot 的存档，审批层怎么判', async () => {
  const dir = mkdtempSync(join(tmpdir(), 't90-native-'));
  const other = join(botStoreDirectory(dir), 'bot.json');
  for (const toolName of ['Read', 'Glob', 'Grep'])
    show(
      `botStepRunsUnreviewed ${toolName} 另一个 Bot 的存档`,
      botStepRunsUnreviewed('other', { toolName, input: { file_path: other, path: other } }),
    );
  for (const role of ['home', 'writer', 'reader'] as const) {
    const harness = createInteractionsHarness();
    const session = harness.addLiveSession(role);
    session.summary.botTools = botToolSet(role);
    session.summary.autonomy = 'off';
    const interactions = harness.interactions.interactionsFor({ id: role });
    show(
      `${role} 会话（autonomy off）读它是否要审`,
      interactions.requiresApprovalReview?.('other', {
        toolName: 'Read',
        input: { file_path: other },
      }) ?? '无此检查',
    );
  }
  mkdirSync(botStoreDirectory(dir), { recursive: true });
  writeFileSync(other, '{"plain":"JSON"}');
  show('存档是明文', readFileSync(other, 'utf8'));
});
