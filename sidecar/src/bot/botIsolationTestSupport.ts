import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ProviderKind } from '@droidex/protocol';
import { droidexHistoryDir, droidexUserDataDir, providerSessionsDir } from '../droidexPaths.js';
import { LibraryService } from '../library/LibraryService.js';
import { seedLegacyMemory } from '../library/legacyMemoryFixture.js';
import { ProjectService } from '../projects/ProjectService.js';
import { changeProjectContext } from '../projects/projectStartPack.js';
import type { ProviderOpenInput, ProviderResumeInput } from '../providers/session.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import type { createHarness } from '../testing/sessionLifecycleHarness.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { Bots, type OpenBot } from './Bots.js';
import { BotRuntime } from './BotRuntime.js';
import { createBotCommandHandler } from './bridge.js';
import { botFolder } from './childFolder.js';
import { setupWatchHarness, WRITER_CHAT } from './watchesTestSupport.js';

export const CANARY_A = {
  role: 'CANARY_BOT_A_ROLE_9f1a',
  instructions: 'CANARY_BOT_A_INSTRUCTIONS_9f1a',
  memory: 'CANARY_BOT_A_MEMORY_9f1a',
  skillName: 'canary-skill-a',
  skillText: 'CANARY_BOT_A_SKILL_9f1a',
  file: 'CANARY_BOT_A_FILE_9f1a',
  artifact: 'CANARY_BOT_A_ARTIFACT_9f1a',
  wsMem: 'CANARY_BOT_A_WSMEM_9f1a',
};
export const CANARY_B = {
  role: 'CANARY_BOT_B_ROLE_4e2b',
  instructions: 'CANARY_BOT_B_INSTRUCTIONS_4e2b',
  memory: 'CANARY_BOT_B_MEMORY_4e2b',
  skillName: 'canary-skill-b',
  skillText: 'CANARY_BOT_B_SKILL_4e2b',
  file: 'CANARY_BOT_B_FILE_4e2b',
  artifact: 'CANARY_BOT_B_ARTIFACT_4e2b',
  wsMem: 'CANARY_BOT_B_WSMEM_4e2b',
};
export const CANARY_P = {
  goal: 'CANARY_PROJECT_CLOSED_GOAL_7c3d',
  team: 'CANARY_PROJECT_CLOSED_TEAM_7c3d',
  memory: 'CANARY_PROJECT_CLOSED_MEM_7c3d',
  artifact: 'CANARY_PROJECT_CLOSED_ARTIFACT_7c3d',
  chat: 'CANARY_PROJECT_CLOSED_CHAT_7c3d',
  canvas: 'CANARY_PROJECT_CLOSED_CANVAS_7c3d',
};

export const ALL_B_AND_P = [...Object.values(CANARY_B), ...Object.values(CANARY_P)];

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

export function assertContainsNone(
  text: string,
  forbidden: readonly string[],
  label: string,
): void {
  for (const marker of forbidden) {
    assert.equal(text.includes(marker), false, `${label} leaked forbidden canary ${marker}`);
  }
}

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

async function createPinnedSkillDir(dir: string, name: string, body: string): Promise<string> {
  const skillDir = join(dir, name);
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${body}\n---\n${body}\n`,
  );
  return skillDir;
}

export function captureLifecycleProvider(
  kind: ProviderKind,
  h: ReturnType<typeof createHarness>,
): (ProviderOpenInput | ProviderResumeInput)[] {
  const opened: (ProviderOpenInput | ProviderResumeInput)[] = [];
  const capture = (input: ProviderOpenInput | ProviderResumeInput) => {
    opened.push(input);
    return Promise.reject(new Error('captured'));
  };
  h.setProvider({
    kind,
    create: capture,
    resume: (_id, input) => capture(input),
    fork: () => Promise.reject(new Error('unused')),
    readUsage: () => Promise.reject(new Error('unused')),
  });
  return opened;
}

/** Builds an isolated world with Bot A, Bot B, a Closed Project P, Library and SessionManager. */
export async function buildIsolationWorld(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-b2-isolation-'));
  const repoDir = join(root, 'workspace-repo');
  const skillsDir = join(root, 'skills');
  await Promise.all([mkdir(repoDir, { recursive: true }), mkdir(skillsDir, { recursive: true })]);
  t.after(() => rm(root, { recursive: true, force: true }));

  const projectsBox: { value?: ProjectService } = {};
  const h = createSessionManagerTestContext({
    loadProjects: () => {
      if (!projectsBox.value) throw new Error('Projects not initialized');
      return Promise.resolve(projectsBox.value);
    },
  });
  t.after(() => h.dispose());

  const actualUserData = droidexUserDataDir();
  const actualHistory = droidexHistoryDir();
  const library = new LibraryService(actualUserData);
  t.after(() => {
    library.close();
  });

  const closedProjects = await ProjectService.open(
    join(actualUserData, 'projects'),
    () => undefined,
  );
  projectsBox.value = closedProjects;

  const folderA = join(botFolder(), 'bot-a');
  const folderB = join(botFolder(), 'bot-b');
  await Promise.all([mkdir(folderA, { recursive: true }), mkdir(folderB, { recursive: true })]);

  const fileA = join(folderA, 'secret-a.txt');
  const fileB = join(folderB, 'secret-b.txt');
  const imageA = join(folderA, 'shot-a.png');
  const imageB = join(folderB, 'shot-b.png');
  await Promise.all([
    writeFile(fileA, CANARY_A.file),
    writeFile(fileB, CANARY_B.file),
    writeFile(imageA, PNG_1X1),
    writeFile(imageB, PNG_1X1),
  ]);

  const transcriptDir = providerSessionsDir();
  await mkdir(transcriptDir, { recursive: true });
  const foreignTranscript = join(transcriptDir, 'bot-b-transcript.jsonl');
  await writeFile(foreignTranscript, `${CANARY_B.memory}\n`);

  const closedProject = await closedProjects.create({
    name: `Closed ${CANARY_P.goal}`,
    goal: CANARY_P.goal,
    cwd: repoDir,
    lead: { provider: 'droid' },
  });
  await changeProjectContext(closedProjects, closedProject.id, {
    kind: 'instructions',
    text: `Secret rule: ${CANARY_P.team}`,
    baseVersion: (await closedProjects.readFile(closedProject.id, 'TEAM.md')).version,
  });
  const closedTeamFile = join(actualUserData, 'projects', closedProject.id, 'TEAM.md');
  const closedLeadId = 'closed-project-lead-chat';
  h.runtime.createQueue.push(new FakeFactorySession(closedLeadId, {}, h.calls));
  await h.create({
    clientRef: closedLeadId,
    title: CANARY_P.chat,
    goal: CANARY_P.chat,
    cwd: repoDir,
    sessionPurpose: 'chat',
    autonomy: 'off',
  });
  await closedProjects.bindLead(closedProject.id, closedLeadId, { provider: 'droid' });

  const watchH = await setupWatchHarness(t, undefined, true);
  await watchH.reserveChild(WRITER_CHAT, 'implement', 'bot/ship');
  watchH.runtime.stop();
  await mkdir(join(actualHistory, 'bot'), { recursive: true });
  await copyFile(join(watchH.dir, 'bot', 'bot.json'), join(actualHistory, 'bot', 'bot.json'));
  const baseCatalog = watchH.host.host.catalog;
  watchH.host.host.catalog = async () => [
    ...(await baseCatalog()),
    {
      provider: 'claude',
      readiness: 'ready',
      defaultModelId: 'claude-sonnet-4-6',
      models: [
        {
          id: 'claude-sonnet-4-6',
          displayName: 'Claude Sonnet 4.6',
          isCustom: false,
          supportedReasoningEfforts: ['low', 'medium', 'high'],
          defaultReasoningEffort: 'medium',
        },
      ],
    },
  ];
  watchH.host.host.homeFolder = (name) => Promise.resolve(name === 'BotB' ? folderB : folderA);

  const opened = new Map<string, OpenBot>();
  const bots = await Bots.load({
    historyDirectory: actualHistory,
    publish: () => undefined,
    limits: watchH.limits as never,
    createRuntime: (service) => {
      const runtime = new BotRuntime(service, watchH.host.host, library, noNativeRequests);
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
  let req = 0;
  const send = (command: Record<string, unknown>) =>
    handle({ ...command, requestId: `r${String((req += 1))}` } as never);

  const [{ botId: botAId }] = bots.roster();
  const botBId = await bots.create({
    name: 'BotB',
    role: CANARY_B.instructions,
    appearance: '{}',
  });
  const botA = opened.get(botAId);
  const botB = opened.get(botBId);
  assert.ok(botA && botB, 'Both Bot A and Bot B must be open');

  const [skillDirA, skillDirB] = await Promise.all([
    createPinnedSkillDir(skillsDir, CANARY_A.skillName, CANARY_A.skillText),
    createPinnedSkillDir(skillsDir, CANARY_B.skillName, CANARY_B.skillText),
  ]);

  const configureBot = async (
    target: OpenBot,
    folder: string,
    name: string,
    c: typeof CANARY_A,
    skillDir: string,
  ) => {
    await target.service.placeHome(folder);
    await target.service.updateProfile(target.service.readRecord().profile.revision, {
      name,
      personality: c.role,
    });
    await target.service.updateInstructions(
      target.service.readRecord().instructions.revision,
      c.instructions,
    );
    await target.service.updateMemory(target.service.readRecord().memory.revision, [
      { text: c.memory },
    ]);
    await target.service.switchSkill(c.skillName, skillDir);
  };
  await configureBot(botA, folderA, 'BotA', CANARY_A, skillDirA);
  await botA.service.setAsksBots(true);
  await configureBot(botB, folderB, 'BotB', CANARY_B, skillDirB);

  const artifactA = library.saveArtifact({
    title: 'Bot A Output',
    content: CANARY_A.artifact,
    botId: botAId,
  });
  const artifactB = library.saveArtifact({
    title: 'Bot B Output',
    content: CANARY_B.artifact,
    botId: botBId,
  });
  const artifactClosed = library.saveArtifact({
    title: 'Closed Project Output',
    content: CANARY_P.artifact,
    projectId: closedProject.id,
    projectTitle: closedProject.name,
  });
  const wsMemA = library.memory.remember({
    scope: 'workspace',
    kind: 'fact',
    text: CANARY_A.wsMem,
    workspaceKey: folderA,
    sourceKind: 'user',
  }).entry;
  const wsMemB = library.memory.remember({
    scope: 'workspace',
    kind: 'fact',
    text: CANARY_B.wsMem,
    workspaceKey: folderB,
    sourceKind: 'user',
  }).entry;
  const teamMemClosed = seedLegacyMemory(library, {
    scope: 'team',
    kind: 'rule',
    text: CANARY_P.memory,
    projectId: closedProject.id,
    projectTitle: closedProject.name,
    sourceKind: 'agent',
  });
  library.memory.remember({
    scope: 'preference',
    kind: 'rule',
    text: 'SHARED_USER_PREFERENCE_VISIBLE_TO_ALL',
    sourceKind: 'user',
  });

  return {
    repoDir,
    actualUserData,
    folderA,
    folderB,
    fileA,
    fileB,
    imageA,
    imageB,
    foreignTranscript,
    closedTeamFile,
    closedLeadId,
    closedProject,
    closedProjects,
    library,
    h,
    watchH,
    bots,
    botAId,
    botBId,
    botA,
    botB,
    send,
    artifactA,
    artifactB,
    artifactClosed,
    wsMemA,
    wsMemB,
    teamMemClosed,
  };
}
