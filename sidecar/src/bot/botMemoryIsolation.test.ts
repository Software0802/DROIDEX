import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { BOT_HARNESSES, type Automation } from '@droidex/protocol';
import { AutomationManager } from '../automations/AutomationManager.js';
import { configureAutomationLookup } from '../automations/automationSessionLookup.js';
import { droidexUserDataDir } from '../droidexPaths.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { createLibraryMcpServer } from '../library/libraryMcpServer.js';
import { BotTasks } from '../suggestions/botTasks/BotTasks.js';
import { SuggestedTasks } from '../suggestions/tasks/SuggestedTasks.js';
import { botScopedProviderFlags, type SessionCreateCommand } from '../liveSession.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { createCommand, createHarness, summary } from '../testing/sessionLifecycleHarness.js';
import {
  botSandboxPaths,
  pathReachesAnotherBot,
  reachesAnotherBot,
  type BotData,
} from './anotherBots.js';
import { sessionManagerHomeHost } from './BotRuntime.js';
import { botToolSet } from './botMcpServer.js';
import { allowDroidBot } from './droidBotTestSupport.js';
import { helpGuidance } from './helpRun.js';
import { homeToolHandlers } from './botTools.js';
import { chatNewsHost } from './chatNews.js';
import {
  ALL_B_AND_P,
  assertContainsNone,
  buildIsolationWorld,
  CANARY_A,
  CANARY_B,
  CANARY_P,
  captureLifecycleProvider,
} from './botIsolationTestSupport.js';
import { WRITER_CHAT } from './watchesTestSupport.js';

test('Entries 1, 2, 3: start, resume and model switch isolate role, memory, skills and native memory per Bot', async (t) => {
  const w = await buildIsolationWorld(t);
  const snapA = await w.send({ type: 'bot.open', botId: w.botAId });
  const snapB = await w.send({ type: 'bot.open', botId: w.botBId });
  assert.equal(snapA.type, 'bot.snapshot');
  assert.equal(snapB.type, 'bot.snapshot');
  const homeA = snapA.snapshot.home.activeAppSessionId!;
  const homeB = snapB.snapshot.home.activeAppSessionId!;

  // Entry 1 (Start)
  const servedA = w.bots.serve(homeA, 'home');
  const servedB = w.bots.serve(homeB, 'home');
  for (const m of [CANARY_A.role, CANARY_A.instructions, CANARY_A.memory, CANARY_A.skillText]) {
    assert.match(servedA.guidance, new RegExp(m));
  }
  assertContainsNone(servedA.guidance, ALL_B_AND_P, 'Bot A start guidance');
  for (const m of [CANARY_B.role, CANARY_B.instructions, CANARY_B.memory, CANARY_B.skillText]) {
    assert.match(servedB.guidance, new RegExp(m));
  }
  assertContainsNone(
    servedB.guidance,
    [...Object.values(CANARY_A), ...Object.values(CANARY_P)],
    'Bot B start guidance',
  );

  // Entry 1 & 2 (Create + Resume on Codex): native memory disabled, Library memoryHeader skipped.
  const lifecycleH = createHarness(
    [
      summary(homeA, homeA, {
        provider: 'codex',
        sessionPurpose: 'bot',
        botTools: botToolSet('home'),
      }),
    ],
    undefined,
    {
      library: w.library,
      startLocalMcpServers: (ref) =>
        Promise.resolve({
          servers: [],
          configs: [],
          botTools: ref.botTools,
          guidance: w.bots.serve(ref.id || homeA, 'home').guidance,
        }),
    },
  );
  const opened = captureLifecycleProvider('codex', lifecycleH);
  await lifecycleH.lifecycle.createAutomatic(
    { ...createCommand(), sessionPurpose: 'bot', provider: 'codex' },
    homeA,
    {
      botTools: botToolSet('home'),
      firstTurn: { prompt: () => 'hi', isCurrent: () => true, dispatched: () => undefined },
    },
  );
  await lifecycleH.lifecycle.resume(homeA);
  for (const [idx, label] of [
    [0, 'create'],
    [1, 'resume'],
  ] as const) {
    assert.equal(opened[idx]?.disableNativeMemory, true);
    assert.equal(opened[idx]?.memoryHeader, undefined);
    assert.match(opened[idx]?.systemPromptAppend ?? '', new RegExp(CANARY_A.memory));
    assertContainsNone(opened[idx]?.systemPromptAppend ?? '', ALL_B_AND_P, `Codex ${label}`);
  }

  // Entry 3 (Model switch - cross-harness replacement via bot.home.updateSettings)
  await w.botA.service.queueHomeMessage('Remember my A-only request');
  await w.botB.service.queueHomeMessage(`Secret B chat ${CANARY_B.memory}`);
  const beforeSwitch = await w.send({ type: 'bot.snapshot', botId: w.botAId });
  assert.equal(beforeSwitch.type, 'bot.snapshot');
  const switchReply = await w.send({
    type: 'bot.home.updateSettings',
    botId: w.botAId,
    expectedRevision: beforeSwitch.snapshot.home.settingsRevision,
    expectedGeneration: beforeSwitch.snapshot.home.generation,
    changes: { login: { provider: 'claude' }, modelId: 'claude-sonnet-4-6' },
  });
  assert.equal(switchReply.type, 'bot.home.settings');
  const deadline = Date.now() + 5_000;
  let nextHomeA = homeA;
  while (nextHomeA === homeA) {
    assert.ok(Date.now() < deadline, 'Bot A never switched to its new Home segment');
    const cur = await w.send({ type: 'bot.snapshot', botId: w.botAId });
    assert.equal(cur.type, 'bot.snapshot');
    nextHomeA = cur.snapshot.home.activeAppSessionId ?? homeA;
    if (nextHomeA === homeA) await new Promise(setImmediate);
  }
  assert.equal(w.bots.ownerOf(nextHomeA), w.botAId);
  const switched = w.bots.serve(nextHomeA, 'home');
  assert.match(switched.guidance, new RegExp(CANARY_A.role));
  assert.match(switched.guidance, new RegExp(CANARY_A.memory));
  assert.match(switched.guidance, new RegExp(CANARY_A.skillText));
  assertContainsNone(switched.guidance, ALL_B_AND_P, 'Model switch guidance');
});

test('Entry 4 (Bot-to-Bot Q&A): passes only target Bot role, pinned skills and question with zero private memory', async (t) => {
  const w = await buildIsolationWorld(t);
  const guideB = helpGuidance(w.botB.service.readRecord());
  assert.match(guideB, new RegExp(CANARY_B.role));
  assert.match(guideB, new RegExp(CANARY_B.instructions));
  assert.match(guideB, new RegExp(CANARY_B.skillText));
  assert.equal(guideB.includes(CANARY_B.memory), false);
  assertContainsNone(guideB, [...Object.values(CANARY_A), ...Object.values(CANARY_P)], 'help');

  const question = 'What is the release checklist?';
  const asked = await w.botA.runtime.desk!.ask(
    w.botBId,
    question,
    'low',
    'turn-1',
    () => undefined,
  );
  assert.equal(asked.status, 'waiting');
  const deadline = Date.now() + 5_000;
  while (!w.watchH.host.delivered.some(({ prompt }) => prompt.includes(question))) {
    assert.ok(Date.now() < deadline);
    await new Promise(setImmediate);
  }
  const delivery = w.watchH.host.delivered.find(({ prompt }) => prompt.includes(question))!;
  assertContainsNone(
    delivery.prompt,
    [CANARY_A.memory, CANARY_A.role, CANARY_B.memory, ...Object.values(CANARY_P)],
    'ask_bot prompt',
  );
  const servedHelp = w.bots.serve(delivery.id, 'home');
  assert.equal(servedHelp.home, undefined);
  assert.deepEqual(servedHelp.handlers, {});
  assert.match(servedHelp.guidance, new RegExp(CANARY_B.role));
  assert.match(servedHelp.guidance, new RegExp(CANARY_B.skillText));
  assert.equal(servedHelp.guidance.includes(CANARY_B.memory), false);
  assert.equal(w.bots.dataOf(delivery.id)?.record, undefined);
  assert.equal(w.bots.dataOf(delivery.id)?.folder, w.folderB);
});

test('Entry 5 (Delegation / Spawned Child): child gets no Bot private memory and cannot read parent or other Bot records', async (t) => {
  const w = await buildIsolationWorld(t);
  const servedChild = w.bots.serve(WRITER_CHAT, 'writer');
  assert.equal(servedChild.home, undefined);
  assertContainsNone(
    servedChild.guidance,
    [CANARY_A.memory, CANARY_A.role, CANARY_A.instructions, CANARY_A.skillText, ...ALL_B_AND_P],
    'Spawned child guidance',
  );

  const childData = w.bots.dataOf(WRITER_CHAT)!;
  assert.equal(childData.record, undefined);
  assert.notEqual(childData.folder, w.folderA);
  const readStep = (filePath: string) => ({
    confirmationType: 'other' as const,
    request: {
      kind: 'other' as const,
      raw: { toolName: 'Read', input: { file_path: filePath } },
    },
  });
  for (const forbidden of [
    w.botA.service.ownData().record!,
    w.fileA,
    w.botB.service.ownData().record!,
    w.fileB,
    w.closedTeamFile,
  ]) {
    assert.equal(reachesAnotherBot(readStep(forbidden), childData, w.repoDir), true);
  }
  assert.equal(
    reachesAnotherBot(readStep(join(childData.folder!, 'README.md')), childData, childData.folder!),
    false,
  );
});

test('Entry 6 (Automations): Bot automation runs strictly as owning Bot, isolated from other Bots and closed Projects', async (t) => {
  const w = await buildIsolationWorld(t);
  const launched: {
    command: SessionCreateCommand;
    runBotId: string | undefined;
    files: string[];
  }[] = [];
  const automations = new AutomationManager({
    dataDir: w.actualUserData,
    emit: () => undefined,
    launchSession: (command, run) => {
      const { botId, files } = run.automation;
      launched.push({ command, runBotId: botId, files: [...files] });
      return Promise.resolve();
    },
    resolveSessionContext: () =>
      Promise.resolve({
        cwd: w.folderA,
        modelId: 'model-default',
        reasoningEffort: 'low',
        autonomy: 'high',
      }),
    validateSelection: () => Promise.resolve(),
    validateBot: (botId) => {
      w.bots.automationGuidance(botId);
    },
    validateBotPaths: (botId, { workspaceCwd, files, existingFiles }) => {
      const folder = w.bots.ownFolderOf(botId);
      const own = folder ? { folder } : {};
      if (workspaceCwd !== null) {
        const target = canonicalPath(workspaceCwd);
        const inOwn = folder !== undefined && pathWithin(canonicalPath(folder), target);
        if (
          pathReachesAnotherBot(target, own) ||
          (pathWithin(canonicalPath(droidexUserDataDir()), target) && !inOwn)
        ) {
          throw new Error('Forbidden workspace');
        }
      }
      const kept = new Set((existingFiles ?? []).map(canonicalPath));
      for (const file of files) {
        if (!kept.has(canonicalPath(file)) && pathReachesAnotherBot(file, own)) {
          throw new Error('Forbidden file');
        }
      }
    },
  });
  t.after(() => automations.shutdown());

  const botACaller = { botId: w.botAId, isFirst: true };
  const botBCaller = { botId: w.botBId, isFirst: false };
  const schedule = { kind: 'once' as const, runAt: Date.now() + 3_600_000 };

  // As shipped, a Bot is told at once, rather than that a run is scheduled which cannot start.
  await assert.rejects(
    automations.createFromSession(
      { title: 'Bot A Daily', prompt: 'Check Bot A', workspaceCwd: w.folderA, schedule },
      'home-a',
      botACaller,
    ),
    /^Error: Bots can’t run automations yet\./,
  );
  assert.deepEqual((await automations.snapshot()).automations, []);

  // The rest holds for when Bot may use Droid, which every automation runs on.
  allowDroidBot(t);
  await assert.rejects(
    automations.createFromSession(
      { title: 'B dir', prompt: 'x', workspaceCwd: w.folderB, schedule },
      'home-a',
      botACaller,
    ),
    /Forbidden workspace/,
  );
  await assert.rejects(
    automations.createFromSession(
      {
        title: 'P dir',
        prompt: 'x',
        workspaceCwd: join(w.actualUserData, 'projects', w.closedProject.id),
        schedule,
      },
      'home-a',
      botACaller,
    ),
    /Forbidden workspace/,
  );
  await assert.rejects(
    automations.createFromSession(
      { title: 'B file', prompt: 'x', workspaceCwd: w.folderA, files: [w.fileB], schedule },
      'home-a',
      botACaller,
    ),
    /Forbidden file/,
  );
  await assert.rejects(
    automations.createFromSession(
      {
        title: 'P file',
        prompt: 'x',
        workspaceCwd: w.folderA,
        files: [w.closedTeamFile],
        schedule,
      },
      'home-a',
      botACaller,
    ),
    /Forbidden file/,
  );

  const autoA = await automations.createFromSession(
    {
      title: 'Bot A Daily',
      prompt: 'Check Bot A',
      workspaceCwd: w.folderA,
      files: [w.fileA],
      schedule,
      autonomy: 'medium',
    },
    'home-a',
    botACaller,
  );
  const autoB = await automations.createFromSession(
    {
      title: 'Bot B Daily',
      prompt: 'Check Bot B',
      workspaceCwd: w.folderB,
      files: [w.fileB],
      schedule,
      autonomy: 'medium',
    },
    'home-b',
    botBCaller,
  );
  assert.deepEqual(
    (await automations.snapshot(botACaller)).automations.map((a) => a.id),
    [autoA.id],
  );
  assert.deepEqual(
    (await automations.snapshot(botBCaller)).automations.map((a) => a.id),
    [autoB.id],
  );
  await assert.rejects(automations.runNow(autoB.id, botACaller), /Another Bot/);
  await assert.rejects(automations.update(autoB.id, { title: 'X' }, botACaller), /Another Bot/);
  await assert.rejects(automations.remove(autoB.id, botACaller), /Another Bot/);

  const runA = await automations.runNow(autoA.id, botACaller);
  assert.equal(runA.automation.botId, w.botAId);
  const launchDeadline = Date.now() + 5_000;
  while (launched.length === 0) {
    assert.ok(Date.now() < launchDeadline);
    await new Promise(setImmediate);
  }
  assert.equal(launched[0]?.runBotId, w.botAId);
  const snapshottedAFile = launched[0]!.files[0]!;

  // Create + Resume of Bot A automation session preserve Bot A guidance, disableNativeMemory and botAutomation.
  const autoChatId = 'auto-run-chat-a';
  configureAutomationLookup({
    isRunSession: (id) => Promise.resolve(id === autoChatId),
    botIdOfRunSession: (id) => Promise.resolve(id === autoChatId ? w.botAId : undefined),
    all: () => Promise.resolve([autoA, autoB]),
  });
  const autoLifecycleH = createHarness(
    [summary(autoChatId, autoChatId, { cwd: w.folderA })],
    undefined,
    {
      library: w.library,
      automationBotId: (id) => Promise.resolve(id === autoChatId ? w.botAId : undefined),
      startLocalMcpServers: (ref) =>
        Promise.resolve({
          servers: [],
          configs: [],
          automationBotId: ref.automationBotId,
          guidance: ref.automationBotId
            ? w.bots.automationGuidance(ref.automationBotId)
            : undefined,
        }),
    },
  );
  const autoOpened = captureLifecycleProvider('droid', autoLifecycleH);
  await autoLifecycleH.lifecycle.create(
    { ...launched[0]!.command, automationBotId: w.botAId },
    undefined,
    autoChatId,
  );
  await autoLifecycleH.lifecycle.resume(autoChatId);
  for (const idx of [0, 1] as const) {
    assert.equal(autoOpened[idx]?.botAutomation, true);
    assert.equal(autoOpened[idx]?.disableNativeMemory, true);
    assert.equal(autoOpened[idx]?.memoryHeader, undefined);
    assert.match(autoOpened[idx]?.systemPromptAppend ?? '', new RegExp(CANARY_A.role));
    assert.match(autoOpened[idx]?.systemPromptAppend ?? '', new RegExp(CANARY_A.memory));
    assert.match(autoOpened[idx]?.systemPromptAppend ?? '', new RegExp(CANARY_A.skillText));
    assertContainsNone(autoOpened[idx]?.systemPromptAppend ?? '', ALL_B_AND_P, 'auto guidance');
  }

  // SessionInteractions runtime approval for Bot A automation: allows own folder + own attachment, refuses foreign paths.
  const autoDataA = w.bots.automationData(w.botAId, [snapshottedAFile])!;
  const autoLiveId = 'auto-live-interactions-a';
  w.h.runtime.createQueue.push(new FakeFactorySession(autoLiveId, {}, w.h.calls));
  await w.h.create({
    clientRef: autoLiveId,
    title: 'Bot A Live Auto',
    goal: 'run',
    cwd: w.folderA,
    sessionPurpose: 'chat',
    autonomy: 'medium',
  });
  w.h.manager.projectInteractions.botData = (id) => (id === autoLiveId ? autoDataA : undefined);
  w.h.manager.projectInteractions.isBotAutomation = (id) => id === autoLiveId;
  const autoInteractions = w.h.manager['interactions'].interactionsFor({ id: autoLiveId });
  const askRead = (filePath: string) =>
    autoInteractions.requestApproval({
      confirmationType: 'other',
      request: {
        requestId: `req-${Math.random()}`,
        appSessionId: autoLiveId,
        kind: 'other',
        title: 'Read',
        detail: filePath,
        canAlwaysAllow: false,
        raw: { toolName: 'Read', input: { file_path: filePath } },
      },
    });
  assert.equal(await askRead(w.fileA), 'proceed_once');
  assert.equal(await askRead(snapshottedAFile), 'proceed_once');
  for (const denied of [
    w.fileB,
    w.botA.service.ownData().record!,
    w.botB.service.ownData().record!,
    w.closedTeamFile,
    w.foreignTranscript,
    autoB.files[0]!,
  ]) {
    assert.equal(await askRead(denied), 'refuse');
  }

  // ChatNews and BotTasks isolate Bot B's automation runs from Bot A.
  const runBChatId = 'auto-run-chat-b';
  w.h.runtime.createQueue.push(new FakeFactorySession(runBChatId, {}, w.h.calls));
  await w.h.create({
    clientRef: runBChatId,
    title: `Bot B Auto ${CANARY_B.memory}`,
    goal: CANARY_B.memory,
    cwd: w.folderB,
    sessionPurpose: 'chat',
    autonomy: 'low',
  });
  w.h.manager.botChats.automationOwner = (id) => (id === runBChatId ? w.botBId : undefined);
  const newsA = chatNewsHost(w.h.manager, () => w.closedProjects, w.botAId, {
    isWorking: () => false,
    chatSaid: () => Promise.resolve(CANARY_B.memory),
    leadSaid: () => Promise.resolve(CANARY_P.chat),
    automationBotId: (id) => w.h.manager.botChats.automationBotIdOf(id),
  });
  assert.equal(newsA.newsId(runBChatId), undefined);
  assert.equal(newsA.newsId(w.closedLeadId), undefined);

  const botTasksHost = {
    emit: () => undefined,
    wants: () => true,
    chats: () => [],
    organization: () => undefined,
    isOwnChat: () => false,
    pullRequests: () => [],
    automations: () =>
      Promise.resolve([
        {
          ...autoB,
          workspaceCwd: w.repoDir,
          lastRunStatus: 'failed' as const,
          lastRunError: CANARY_B.memory,
          lastAppSessionId: runBChatId,
        } satisfies Automation,
      ]),
  };
  const suggestedTasks = new SuggestedTasks({
    ...botTasksHost,
    history: () => ({}),
    whenHistoryKnown: () => Promise.resolve(),
    chat: () => undefined,
    liveSessionFile: () => undefined,
    changed: () => undefined,
  });
  t.after(() => suggestedTasks.close());
  const botTasks = new BotTasks(botTasksHost, suggestedTasks, () =>
    Promise.reject(new Error('no')),
  );
  await botTasks.show();
  assert.equal(botTasks.find(w.repoDir, `found:automations:${w.botBId}`, botACaller), undefined);
  assert.ok(botTasks.find(w.repoDir, `found:automations:${w.botBId}`, botBCaller));

  await w.bots.remove(w.botBId);
  assert.throws(() => w.bots.automationGuidance(w.botBId), /no longer available/);
});

test('Entries 7 & 8 (Memory search, Session search, File/Artifact/Image/Canvas reading): Bot A sees only own + open shared data', async (t) => {
  const w = await buildIsolationWorld(t);
  const snapA = await w.send({ type: 'bot.open', botId: w.botAId });
  assert.equal(snapA.type, 'bot.snapshot');
  const homeA = snapA.snapshot.home.activeAppSessionId!;

  // Entry 7a: private memory_list
  const homeHandlersA = homeToolHandlers({
    service: w.botA.service,
    library: w.library,
    requireCurrent: () => undefined,
    requireNotes: () => undefined,
    turn: () => undefined,
  });
  const memListA = JSON.stringify(await homeHandlersA.memory_list!({}));
  assert.match(memListA, new RegExp(CANARY_A.memory));
  assertContainsNone(memListA, ALL_B_AND_P, 'Bot A memory_list');

  // Entry 7b & 8b: Library MCP (memory_search, memory_get, memory_note, artifact_search, artifact_read)
  const ownDataA: BotData = w.bots.dataOf(homeA)!;
  const libraryServerA = createLibraryMcpServer(
    w.library,
    () => homeA,
    () => ({
      memoryReadOnly: true,
      cwd: w.folderA,
      title: 'BotA',
      provider: 'droid',
      everywhere: true,
      hiddenWorkspace: (key: string) => pathReachesAnotherBot(key, { folder: w.folderA }),
    }),
    () => w.closedProjects.libraryReach({ by: 'bot', botId: w.botAId }),
  );
  const callLib = async (name: string, args: Record<string, unknown>) => {
    const tool = libraryServerA.tools.find((item) => item.name === name)!;
    try {
      const res = (await tool.handler(args as never)) as { content?: { text?: string }[] };
      return res.content?.[0]?.text ?? JSON.stringify(res);
    } catch (error) {
      return String(error);
    }
  };
  assert.match(
    await callLib('memory_search', { query: CANARY_A.wsMem }),
    new RegExp(CANARY_A.wsMem),
  );
  assertContainsNone(
    await callLib('memory_search', { query: CANARY_B.wsMem }),
    [CANARY_B.wsMem],
    'memory_search B',
  );
  assertContainsNone(
    await callLib('memory_search', { query: CANARY_P.memory }),
    [CANARY_P.memory],
    'memory_search P',
  );
  const searchAll = await callLib('memory_search', {});
  assertContainsNone(searchAll, ALL_B_AND_P, 'memory_search all');
  assert.match(searchAll, /SHARED_USER_PREFERENCE_VISIBLE_TO_ALL/);
  assert.match(await callLib('memory_get', { id: w.wsMemA.id }), new RegExp(CANARY_A.wsMem));
  assert.match(await callLib('memory_get', { id: w.wsMemB.id }), /"found":false/);
  assert.match(await callLib('memory_get', { id: w.teamMemClosed.id }), /"found":false/);
  assert.match(await callLib('memory_note', { text: 'no write', evidence: 'test' }), /read-only/i);

  const artList = await callLib('artifact_search', {});
  assert.match(artList, /Bot A Output/);
  assertContainsNone(
    artList,
    ['Bot B Output', 'Closed Project Output', ...ALL_B_AND_P],
    'artifacts',
  );
  assert.match(
    await callLib('artifact_read', { id: w.artifactA.id }),
    new RegExp(CANARY_A.artifact),
  );
  assertContainsNone(
    await callLib('artifact_read', { id: w.artifactB.id }),
    [CANARY_B.artifact],
    'artB',
  );
  assertContainsNone(
    await callLib('artifact_read', { id: w.artifactClosed.id }),
    [CANARY_P.artifact],
    'artP',
  );

  // Entry 8 (Filesystem / Sandbox)
  const sandboxA = botSandboxPaths(ownDataA);
  assert.ok(sandboxA.readable.includes(canonicalPath(w.folderA)));
  assert.ok(sandboxA.readable.includes(canonicalPath(ownDataA.record!)));
  assert.equal(pathReachesAnotherBot(w.fileA, ownDataA), false);
  for (const forbidden of [
    w.fileB,
    w.botB.service.ownData().record!,
    w.closedTeamFile,
    w.foreignTranscript,
    join(w.actualUserData, 'library', 'library.sqlite'),
    join(w.actualUserData, 'canvases', 'secret-canvas', 'manifest.json'),
    join(w.actualUserData, 'bot', 'droid-home', 'main', '.factory', 'settings.json'),
    join(w.actualUserData, 'bot', 'codex-home', 'config.toml'),
    join(w.actualUserData, 'automations.json'),
  ]) {
    assert.equal(pathReachesAnotherBot(forbidden, ownDataA), true, forbidden);
  }

  // Entry 7c & 8c (SidebarSessions: list, read, search, send images)
  const userChatId = 'ordinary-user-chat';
  const autoBChatId = 'bot-b-auto-chat';
  const homeASessionId = 'bot-a-home-sidebar-caller';
  for (const [id, title] of [
    [userChatId, 'Normal User Chat'],
    [autoBChatId, `Secret B Auto ${CANARY_B.memory}`],
    [homeASessionId, 'BotA'],
  ] as const) {
    w.h.runtime.createQueue.push(new FakeFactorySession(id, {}, w.h.calls));
    await w.h.create({
      clientRef: id,
      title,
      goal: title,
      cwd: id === homeASessionId ? w.folderA : w.repoDir,
      sessionPurpose: 'chat',
      autonomy: 'low',
    });
  }
  w.h.manager['registry'].updateSummary(homeASessionId, { sessionPurpose: 'bot' });
  t.after(w.h.manager.botChats.reserve(homeASessionId));
  w.h.manager.botChats.ownerOf = (id) => (id === homeASessionId ? w.botAId : undefined);
  w.h.manager.botChats.automationOwner = (id) => (id === autoBChatId ? w.botBId : undefined);
  w.h.manager.projectInteractions.botData = (id) => (id === homeASessionId ? ownDataA : undefined);

  const sidebar = w.h.manager['sidebarSessions'];
  const listedIds = (await sidebar.list(homeASessionId)).sessions.map((s) => s.sessionId);
  assert.ok(listedIds.includes(userChatId));
  assert.equal(listedIds.includes(autoBChatId), false);
  assert.equal(listedIds.includes(w.closedLeadId), false);
  await assert.rejects(sidebar.read(homeASessionId, autoBChatId), /No sidebar chat has that id/i);
  await assert.rejects(
    sidebar.read(homeASessionId, w.closedLeadId),
    /No sidebar chat has that id/i,
  );

  const recordedHidden: string[] = [];
  t.mock.method(
    w.h.history,
    'searchSessions',
    (_q: string, _s: unknown, _m: unknown, hidden: readonly string[] = []) => {
      recordedHidden.push(...hidden);
      return Promise.resolve({
        results: [
          { appSessionId: userChatId, matches: [{ author: 'user', ts: 1, snippet: 'normal' }] },
          {
            appSessionId: autoBChatId,
            matches: [{ author: 'assistant', ts: 1, snippet: CANARY_B.memory }],
          },
          {
            appSessionId: w.closedLeadId,
            matches: [{ author: 'assistant', ts: 1, snippet: CANARY_P.chat }],
          },
        ],
        indexingIncomplete: false,
      });
    },
  );
  const searched = await sidebar.search(homeASessionId, 'hit');
  assert.deepEqual(
    searched.sessions.map((s) => s.sessionId),
    [userChatId],
  );
  assert.ok(recordedHidden.includes(autoBChatId));
  assert.ok(recordedHidden.includes(w.closedLeadId));

  await assert.rejects(
    sidebar.send(homeASessionId, userChatId, 'check', [], undefined, [w.imageB]),
    /another Bot or DROIDEX private storage/i,
  );
  assert.equal(pathReachesAnotherBot(w.imageA, ownDataA), false);

  // Entry 8d (Canvas isolation)
  const hostA = sessionManagerHomeHost(
    w.h.manager,
    () => ({ projects: w.closedProjects, runtime: {} as never }),
    () =>
      Promise.resolve({
        listCanvases: () => [
          { canvasId: 'c-closed', name: CANARY_P.canvas, attachedAppSessionIds: [w.closedLeadId] },
          { canvasId: 'c-open', name: 'Open User Canvas', attachedAppSessionIds: [userChatId] },
        ],
      } as never),
    { botId: w.botAId, isFirst: true, folderSuffix: '', keepAwake: () => undefined },
  );
  await assert.rejects(
    hostA.startUserChat(
      {
        title: 'Design',
        prompt: 'Draw',
        login: { provider: 'droid' },
        autonomy: 'low',
        canvas: { name: CANARY_P.canvas },
      },
      () => undefined,
    ),
    (error: unknown) => {
      const msg = String(error);
      assert.match(msg, /No canvas has that name/);
      assert.equal(msg.includes(CANARY_P.canvas), false);
      assert.match(msg, /Open User Canvas/);
      return true;
    },
  );
});

test('Bot sessions are refused on agents whose memory cannot be kept apart, ordinary chats are not', () => {
  const refused = BOT_HARNESSES.filter((provider) =>
    [{ botTools: botToolSet('home') }, { automationBotId: 'bot-a' }].every((bot) => {
      try {
        assert.equal(botScopedProviderFlags(bot, provider).disableNativeMemory, true);
        return false;
      } catch (error) {
        assert.match(
          String(error),
          'automationBotId' in bot
            ? /Bots can’t run automations yet/
            : /Bot can’t use .* Choose another agent/,
        );
        return true;
      }
    }),
  );
  assert.deepEqual([...refused].sort(), [
    'antigravity',
    'copilot',
    'devin',
    'droid',
    'grok',
    'opencode',
  ]);
  // The user's own chats and Projects are untouched.
  for (const provider of refused) assert.deepEqual(botScopedProviderFlags({}, provider), {});
});
