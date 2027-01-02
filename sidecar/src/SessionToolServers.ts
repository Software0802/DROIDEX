import { mkdirSync } from 'node:fs';
import { PROJECT_LIBRARY_TOOL_NAMES } from './projects/projectMcpPolicy.js';
import type { McpServerConfig } from '@factory/droid-sdk';
import type { SdkMcpServer } from '@factory/droid-sdk/node';
import {
  BOT_AGENT_ID,
  type BotToolRole,
  type ProviderKind,
  type ServerEvent,
  type SessionPurpose,
  type SessionSummary,
} from '@droidex/protocol';
import { isUnattendedAutomationSession } from './automations/automationSessionLookup.js';
import {
  normalizeMcpServerName,
  shouldAttachAutomationMcp,
} from './automations/permissionPolicy.js';
import type { BotChats } from './BotChats.js';
import { pathReachesAnotherBot, type BotData } from './bot/anotherBots.js';
import { pathReachesFirstMateMemory } from './projects/firstMateGuard.js';
import { botOutputDir } from './bot/botDirectory.js';
import type { BotSessionServe, ServeBotSession } from './bot/botMcpServer.js';
import { usesAgentTools } from './bot/botRoles.js';
import type { BrowserSessionManager } from './browser/BrowserSessionManager.js';
import type { CanvasCapture } from './canvas/canvasCaptures.js';
import type { CanvasTurns } from './canvas/canvasTurnContext.js';
import type { CanvasWorkspace } from './canvas/CanvasWorkspace.js';
import type { ImportProjectImage } from './canvas/desktopImageChannel.js';
import type { KitPreviews } from './canvas/kitPreviews.js';
import type { ComputerUse } from './computerUse/ComputerUse.js';
import { isChatServer } from './connectors/sharedServers.js';
import type { LibraryReach } from './library/libraryReach.js';
import type { LibraryService } from './library/LibraryService.js';
import type { ProjectService } from './projects/ProjectService.js';
import type { ProjectRole } from './projects/projectMcpPolicy.js';
import type {
  ProjectMcpServerResource,
  ProjectSessionRef,
  ProjectSessionTools,
} from './projects/projectSessionTools.js';
import type { HarnessLimits } from './providers/harnessLimits.js';
import type { PrWatchService } from './pullRequests/PrWatchService.js';
import { OutsideCards } from './secrets/outsideCards.js';
import { SECRETS_GUIDANCE } from './secrets/secretsGuidance.js';
import type { SecretToolsHost } from './secrets/secretTools.js';
import type { StartedLocalMcpResources } from './SessionLifecycle.js';
import type { SimulatorTools } from './simulator/simulatorTools.js';
import type { SidebarSessions } from './sidebar/SidebarSessions.js';
import type { SpawnedChats } from './sidebar/spawnedChats.js';
import type { WorktreeHost } from './sidebar/worktreeTools.js';
import { TASK_GUIDANCE } from './suggestions/tasks/taskGuidance.js';
import type { TaskSuggester } from './suggestions/tasks/taskTools.js';

export interface StartableLocalMcpResource {
  start(): Promise<McpServerConfig>;
  close(): Promise<void>;
}

/** What the servers reach DROIDEX through. */
export interface SessionToolServersDependencies {
  emit: (event: ServerEvent) => void;
  canvas: {
    canvasWorkspace: () => Promise<CanvasWorkspace>;
    canvasTurns: CanvasTurns;
    canvasCapture: CanvasCapture;
    kitPreviews: Pick<KitPreviews, 'check'>;
    importProjectImage: ImportProjectImage;
  };
  browsers: BrowserSessionManager | undefined;
  computerUse: ComputerUse | undefined;
  /** Absent where this Mac can show no simulator. */
  simulatorFor: (appSessionId: string) => Promise<SimulatorTools | undefined>;
  library: LibraryService | undefined;
  projectTools: ProjectSessionTools | undefined;
  prWatch: PrWatchService | undefined;
  secretTools: SecretToolsHost;
  sidebarSessions: SidebarSessions;
  spawnedChats: SpawnedChats;
  harnessLimits: HarnessLimits;
  /** Stand-ins for a test that opens no listener. */
  create: Partial<
    Record<
      'agentTools' | 'automations' | 'sessions',
      ((appSessionId: () => string) => StartableLocalMcpResource) | undefined
    >
  >;
  loadConfiguredMcpServers: (cwd: string | undefined) => McpServerConfig[];
  projectsKnown: () => Promise<boolean>;
  /** Absent while Projects cannot open, when every Project stays closed. */
  projects: () => Pick<ProjectService, 'libraryReach' | 'visitorOf'> | undefined;
  taskSuggester: (cwd: string | undefined) => TaskSuggester | undefined;
  /** For Bot, which names the folder with each task. */
  suggestedTasks: TaskSuggester;
  worktrees: WorktreeHost;
  isOwnedSession: (id: string) => boolean;
  isBotSession: (id: string) => boolean;
  serveBot: () => ServeBotSession | undefined;
  botChats?: Pick<BotChats, 'serveAutomation' | 'ownFolder'>;
  botData?: (id: string) => BotData | undefined;
  projectFolder: (id: string) => string | null;
  summary: (id: string) => SessionSummary | undefined;
}

const ignoreError = (): undefined => undefined;

/** Which of DROIDEX's own tools, and of the user's, each session is started with. */
export class SessionToolServers {
  private readonly botCards = new OutsideCards((event) => {
    this.d.emit(event);
  });

  constructor(private readonly d: SessionToolServersDependencies) {}

  /** Ends what Bot asks of the user's secrets, as a Stop does in any other chat. */
  cancelBotSecrets(appSessionId: string): void {
    this.botCards.revoke(appSessionId, 'The turn was stopped before this finished.');
  }

  /** Starts the servers a session opens with, by what it is: the Bot's, a Project's or an ordinary chat. */
  async start(
    ref: ProjectSessionRef &
      Pick<SessionSummary, 'botTools'> & { purpose?: SessionPurpose; automationBotId?: string },
    kind: ProviderKind,
    cwd?: string,
  ): Promise<StartedLocalMcpResources> {
    if (ref.botTools || (ref.id && this.d.isBotSession(ref.id))) {
      const { startBotSessionMcp } = await import('./bot/botMcpServer.js');
      return startBotSessionMcp(
        ref,
        kind,
        (botServer, role, home) => this.startBotMcpServers(botServer, role, kind, ref, home),
        this.d.serveBot(),
      );
    }
    const project = await this.d.projectTools?.serve(ref);
    if (project) {
      const { role } = project.caller;
      // A member reads the Library files its Project may; a contained rescue does not.
      const files =
        role === 'rescue'
          ? undefined
          : await this.libraryMcpServer(ref, undefined, PROJECT_LIBRARY_TOOL_NAMES);
      const mcp = await this.startProjectMcpServers(
        [project.server, ...(files ? [files] : [])],
        role,
        kind,
        ref,
        cwd,
      );
      return { ...mcp, retainWorkerPorts: project.retainWorkerPorts };
    }
    if (ref.automationBotId) {
      return this.startBotAutomationMcpServers(ref.automationBotId, kind, ref);
    }
    // Asked now, since the app takes a moment to look the first time.
    const simulatorTools = this.d.simulatorFor(ref.id);
    // In-app MCP server modules pull in the provider SDKs and the canvas kit
    // chain; they load with the first session that needs them, not at boot.
    const [{ createAutomationMcpServer }, { createSessionsMcpServer }] = await Promise.all([
      import('./automations/automationMcpServer.js'),
      import('./sessionsMcpServer.js'),
    ]);
    const appSessionId = () => ref.id;
    const libraryServer = await this.libraryMcpServer(ref);
    const attended = shouldAttachAutomationMcp(
      ref.clientRef,
      await isUnattendedAutomationSession(ref.id),
    );
    // The session tools start and steer chats a person watches. An unattended
    // run has nobody watching, and only an ordinary chat may call them, so no
    // other session carries their schemas.
    const ordinary = attended && (ref.purpose === undefined || ref.purpose === 'chat');
    const managesChats =
      ordinary && (await this.d.projectsKnown()) && !this.d.isOwnedSession(ref.id);
    const simulatorServer = managesChats
      ? await simulatorMcpServer(await simulatorTools, appSessionId)
      : undefined;
    const tasks = managesChats ? this.d.taskSuggester(cwd) : undefined;
    const canvas = await this.canvasMcpServer(kind, ref);
    const makeSessionsServer = () =>
      createSessionsMcpServer(
        appSessionId,
        this.d.sidebarSessions,
        this.d.spawnedChats,
        this.d.harnessLimits,
        this.d.secretTools,
        this.d.prWatch,
        tasks,
      );
    const guidance = managesChats
      ? [SECRETS_GUIDANCE, tasks && TASK_GUIDANCE].filter(Boolean).join('\n\n')
      : undefined;
    if (kind === 'codex') {
      const inAppServers = [
        ...(managesChats ? [makeSessionsServer()] : []),
        ...(attended ? [createAutomationMcpServer(appSessionId)] : []),
        ...(libraryServer ? [libraryServer] : []),
        canvas,
        ...(await this.agentToolServers(appSessionId, attended)),
        ...(simulatorServer ? [simulatorServer] : []),
      ];
      requireUniqueMcpNames(inAppServers.map((server) => server.name));
      return { servers: [], configs: this.configuredMcpServers(cwd), inAppServers, guidance };
    }
    const { describedMcpServer, lightMcpServer } = await import('./onDemandMcpServer.js');
    const servers: StartableLocalMcpResource[] = [
      canvas,
      ...(await this.localAgentToolServers(kind, appSessionId, attended)),
      ...(simulatorServer ? [lightMcpServer(kind, simulatorServer)] : []),
      ...(libraryServer ? [describedMcpServer(libraryServer)] : []),
    ];
    if (attended) {
      servers.push((this.d.create.automations ?? createAutomationMcpServer)(appSessionId));
    }
    if (managesChats) {
      servers.push(
        this.d.create.sessions ? this.d.create.sessions(appSessionId) : makeSessionsServer(),
      );
    }
    return { ...(await this.startListeners(servers, this.configuredMcpServers(cwd))), guidance };
  }

  /**
   * A Project session gets only what its role allows: the lead and a rescue
   * the droidex-project server alone, a worker also the browser, Canvas and the
   * user's own servers. None of them gets the session or automation tools.
   */
  private async startProjectMcpServers(
    own: ProjectMcpServerResource[],
    role: ProjectRole['role'],
    kind: ProviderKind,
    ref: { id: string; purpose?: SessionPurpose },
    cwd?: string,
  ): Promise<StartedLocalMcpResources> {
    if (role !== 'worker') {
      if (kind === 'codex')
        return { servers: [], configs: [], inAppServers: own, projectRole: role };
      return { ...(await this.startListeners(own, [])), projectRole: role };
    }
    const appSessionId = () => ref.id;
    const canvas = await this.canvasMcpServer(kind, ref);
    // The Project view does not show a worker's cards, so its sign-ins never ask.
    if (kind === 'codex')
      return {
        servers: [],
        configs: this.configuredMcpServers(cwd),
        inAppServers: [...own, canvas, ...(await this.agentToolServers(appSessionId, false))],
        projectRole: role,
      };
    const servers = [
      ...own,
      canvas,
      ...(await this.localAgentToolServers(kind, appSessionId, false)),
    ];
    return {
      ...(await this.startListeners(servers, this.configuredMcpServers(cwd))),
      projectRole: role,
    };
  }

  /**
   * A Bot chat's own server first, then for Bot itself the rest of DROIDEX,
   * then the browser and computer use, and none the user configured.
   */
  private async startBotMcpServers(
    botServer: SdkMcpServer,
    role: BotToolRole,
    kind: ProviderKind,
    ref: ProjectSessionRef,
    home: BotSessionServe['home'],
  ): Promise<StartedLocalMcpResources> {
    const appSessionId = () => ref.id;
    // No window lists a Bot chat, so a sign-in card in it would never be seen.
    const extraEnv = role === 'home' && home ? this.botOutputsEnv(home.botId) : undefined;
    const servers = [botServer, ...(home ? await this.homeAppServers(ref, home) : [])];
    if (kind === 'codex')
      return {
        servers: [],
        configs: [],
        inAppServers: [...servers, ...(await this.agentToolServers(appSessionId, false))],
        ...(extraEnv ? { extraEnv } : {}),
      };
    const agentTools = usesAgentTools(kind, role)
      ? await this.localAgentToolServers(kind, appSessionId, false)
      : [];
    return {
      ...(await this.startListeners([...servers, ...agentTools], [])),
      ...(extraEnv ? { extraEnv } : {}),
    };
  }

  private botOutputsEnv(botId: string): Readonly<Record<string, string>> | undefined {
    const folder = this.d.botChats?.ownFolder?.(botId);
    if (!folder) return undefined;
    const output = botOutputDir(folder);
    try {
      mkdirSync(output, { recursive: true, mode: 0o700 });
    } catch {
      // Directory creation failure is surfaced when a tool actually writes.
    }
    return { DROIDEX_OUTPUTS: output };
  }

  /** The user's chats, secrets, Library and automations, for Bot to see and manage. */
  private async homeAppServers(ref: ProjectSessionRef, home: NonNullable<BotSessionServe['home']>) {
    const [{ createAutomationMcpServer }, { createBotSessionsMcpServer }, library, projectsKnown] =
      await Promise.all([
        import('./automations/automationMcpServer.js'),
        import('./sessionsMcpServer.js'),
        this.libraryMcpServer(ref, home.botId),
        this.d.projectsKnown(),
      ]);
    const appSessionId = () => ref.id;
    const sessions = createBotSessionsMcpServer(
      appSessionId,
      {
        sidebar: this.d.sidebarSessions,
        limits: this.d.harnessLimits,
        worktrees: this.d.worktrees,
        secrets: {
          channel: this.d.secretTools.channel,
          scope: () =>
            this.botCards.scopeFor(
              { id: BOT_AGENT_ID, name: home.name() },
              { appSessionId: ref.id },
            ),
        },
        tasks: this.d.suggestedTasks,
      },
      home,
    );
    return [
      ...(projectsKnown ? [sessions] : []),
      ...(library ? [library] : []),
      createAutomationMcpServer(appSessionId, { bot: home }),
    ];
  }

  /**
   * A Bot-owned automation runs with that Bot's role, memory and pinned skills,
   * read-only Library access scoped to that Bot, and no user-configured servers.
   */
  private async startBotAutomationMcpServers(
    botId: string,
    kind: ProviderKind,
    ref: ProjectSessionRef & { purpose?: SessionPurpose },
  ): Promise<StartedLocalMcpResources> {
    const serve = this.d.botChats?.serveAutomation;
    if (!serve) throw new Error('Bot is not running, so this Bot automation was not opened.');
    const { guidance } = serve(botId);
    const extraEnv = this.botOutputsEnv(botId);
    const appSessionId = () => ref.id;
    const libraryServer = await this.libraryMcpServer(ref, botId);
    const canvas = await this.canvasMcpServer(kind, ref);
    if (kind === 'codex') {
      const inAppServers = [
        ...(libraryServer ? [libraryServer] : []),
        canvas,
        ...(await this.agentToolServers(appSessionId, false)),
      ];
      requireUniqueMcpNames(inAppServers.map((server) => server.name));
      return {
        servers: [],
        configs: [],
        inAppServers,
        guidance,
        automationBotId: botId,
        ...(extraEnv ? { extraEnv } : {}),
      };
    }
    const { describedMcpServer } = await import('./onDemandMcpServer.js');
    const servers: StartableLocalMcpResource[] = [
      canvas,
      ...(await this.localAgentToolServers(kind, appSessionId, false)),
      ...(libraryServer ? [describedMcpServer(libraryServer)] : []),
    ];
    return {
      ...(await this.startListeners(servers, [])),
      guidance,
      automationBotId: botId,
      ...(extraEnv ? { extraEnv } : {}),
    };
  }

  /** What the chat's Library tools see now: a Bot's Home comes with its Bot. */
  private libraryReach(id: string, botId?: string): LibraryReach {
    const projects = this.d.projects();
    if (!projects)
      return { projectIds: [], botId, unowned: true, personalMemory: true, workspaceMemory: true };
    return projects.libraryReach(
      botId === undefined ? projects.visitorOf(id) : { by: 'bot', botId },
    );
  }

  private async libraryMcpServer(ref: ProjectSessionRef, botId?: string, only?: readonly string[]) {
    if (!this.d.library) return undefined;
    // Its reach is asked of the Projects, which a resumed member may be the first to need.
    await this.d.projectsKnown();
    const { createLibraryMcpServer } = await import('./library/libraryMcpServer.js');
    return createLibraryMcpServer(
      this.d.library,
      () => ref.id,
      (sessionId) => {
        const summary = this.d.summary(sessionId);
        if (!summary) return undefined;
        const isBot = this.d.isBotSession(sessionId) || botId !== undefined;
        return {
          memoryReadOnly: isBot,
          cwd: this.d.projectFolder(sessionId) ?? undefined,
          title: summary.title,
          provider: summary.provider,
          modelId: summary.modelId,
          everywhere: isBot,
          hiddenWorkspace: (workspaceKey: string) => {
            if (pathReachesFirstMateMemory(workspaceKey)) return true;
            if (!isBot) return false;
            const ownFolder =
              (botId ? this.d.botChats?.ownFolder?.(botId) : undefined) ??
              this.d.botData?.(sessionId)?.folder;
            return pathReachesAnotherBot(workspaceKey, ownFolder ? { folder: ownFolder } : {});
          },
          unknownTarget: !ref.isCurrent(),
        };
      },
      () => this.libraryReach(ref.id, botId),
      ref.clientRef,
      only,
    );
  }

  /**
   * The browser and computer use: the same tools, whatever harness the chat runs
   * on. Only a chat someone watches can put a sign-in card in front of the user.
   */
  private async agentToolServers(appSessionId: () => string, isWatched: boolean) {
    const [{ createBrowserMcpServer }, { createComputerUseMcpServer }] = await Promise.all([
      import('./browser/browserMcpServer.js'),
      import('./computerUse/computerUseMcpServer.js'),
    ]);
    return [
      ...(this.d.browsers
        ? [
            createBrowserMcpServer(
              this.d.browsers,
              appSessionId,
              (id) => this.d.projectFolder(id),
              isWatched ? this.d.secretTools : undefined,
            ),
          ]
        : []),
      ...(this.d.computerUse ? [createComputerUseMcpServer(this.d.computerUse, appSessionId)] : []),
    ];
  }

  private async localAgentToolServers(
    kind: ProviderKind,
    appSessionId: () => string,
    isWatched: boolean,
  ): Promise<StartableLocalMcpResource[]> {
    if (this.d.create.agentTools) return [this.d.create.agentTools(appSessionId)];
    const servers = await this.agentToolServers(appSessionId, isWatched);
    const { lightMcpServer } = await import('./onDemandMcpServer.js');
    return servers.map((server) => lightMcpServer(kind, server));
  }

  private async canvasMcpServer(kind: ProviderKind, ref: { id: string; purpose?: SessionPurpose }) {
    const { createCanvasMcpServer, canvasMcpInstructions } =
      await import('./canvas/canvasMcpServer.js');
    return createCanvasMcpServer(
      this.d.canvas.canvasWorkspace,
      this.d.canvas.canvasTurns,
      this.d.canvas.canvasCapture,
      this.d.canvas.kitPreviews,
      () => ref.id,
      (appSessionId) => this.d.projectFolder(appSessionId),
      this.d.canvas.importProjectImage,
      canvasMcpInstructions(kind, ref.purpose),
    );
  }

  // A folderless session has no project scope: user-level config only, the
  // same rule the MCP settings flows follow. The servers an agent outside
  // DROIDEX reaches it through are never a chat's: through them a chat could
  // pass as that agent.
  private configuredMcpServers(cwd: string | undefined) {
    const workspace = cwd?.trim();
    return this.d
      .loadConfiguredMcpServers(
        workspace !== undefined && workspace.length > 0 ? workspace : undefined,
      )
      .filter(isChatServer);
  }

  private async startListeners(
    servers: StartableLocalMcpResource[],
    configured: readonly McpServerConfig[],
  ): Promise<StartedLocalMcpResources> {
    const configs: StartedLocalMcpResources['configs'] = [...configured];
    const ownedMcpServerNames: string[] = [];
    try {
      for (const server of servers) {
        const config = await server.start();
        ownedMcpServerNames.push(config.name);
        const collision = configs.find(
          (candidate) =>
            normalizeMcpServerName(candidate.name) === normalizeMcpServerName(config.name),
        );
        if (collision) {
          throw new Error(
            configured.includes(collision)
              ? `Droid MCP server "${collision.name}" collides with "${config.name}", which is reserved by DROIDEX. Rename it in your Droid MCP configuration and start the session again.`
              : `DROIDEX in-app MCP servers "${collision.name}" and "${config.name}" share a reserved name.`,
          );
        }
        configs.push(config);
      }
      return { servers, configs, ownedMcpServerNames };
    } catch (err) {
      await Promise.all(servers.map((server) => server.close().catch(ignoreError)));
      throw err;
    }
  }
}

/** Only for a chat of the user's own, whose pane shows the simulator. */
async function simulatorMcpServer(tools: SimulatorTools | undefined, chat: () => string) {
  if (!tools) return undefined;
  const { createSimulatorMcpServer } = await import('./simulator/simulatorMcpServer.js');
  return createSimulatorMcpServer(tools, chat);
}

function requireUniqueMcpNames(names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    const normalized = normalizeMcpServerName(name);
    if (seen.has(normalized))
      throw new Error(`DROIDEX MCP server "${name}" has a reserved-name collision.`);
    seen.add(normalized);
  }
}
