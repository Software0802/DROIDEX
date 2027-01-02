import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import type {
  BotToolSet,
  CanvasTurnContext,
  ClientCommand,
  PromptFileBlock,
  ProviderMention,
  SessionLineage,
  SessionSummary,
  ProviderKind,
} from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from './automations/types.js';
import type { CanvasTurnLeases } from './canvas/canvasTurnContext.js';
import type { ChatConnectors } from './connectors/chatConnectors.js';
import type { FactorySession } from './DroidRuntime.js';
import { botAutomationRefusal, botIsolationRefusal } from './bot/botRoles.js';
import { PrimaryTurnState } from './PrimaryTurnState.js';
import type { ProjectRole } from './projects/projectMcpPolicy.js';
import type { LeadTurnInput, WorkerPortUse } from './projects/projectSessionTools.js';
import type { ProviderOpenInput, ProviderSession } from './providers/session.js';
import type { TurnAttachment } from './providers/turnAttachments.js';
import type { SessionCreateAdmission } from './SessionCreateAdmission.js';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { droidexUserDataDir } from './droidexPaths.js';

export type SessionCreateCommand = Extract<ClientCommand, { type: 'session.create' }> & {
  /** Background material may no longer be shareable when the first turn starts. */
  allowPrompt?: () => boolean;
  /** Set when the user typed the first prompt. */
  onUserDelivery?: SessionPrompt['onUserDelivery'];
  /** The Library files the first prompt carries, already resolved to exact versions. */
  attachments?: readonly TurnAttachment[];
  /** Owning Bot for a Bot-scheduled automation run, set internally by the sidecar. */
  automationBotId?: string;
};

export interface SessionBranch {
  lineage: SessionLineage;
  prompt: string;
}

export interface SessionCloseOptions {
  abortIfOwnedProcesses?: boolean;
}

export function isBotScopedMcp(
  mcp: Pick<StartedLocalMcpResources, 'botTools' | 'automationBotId'>,
): boolean {
  return mcp.botTools !== undefined || mcp.automationBotId !== undefined;
}

export function botScopedProviderFlags(
  mcp: Pick<StartedLocalMcpResources, 'botTools' | 'automationBotId'>,
  provider: ProviderKind,
  disableNativeMemory?: boolean,
): { botTools?: BotToolSet; botAutomation?: true; disableNativeMemory?: true } {
  // Every Bot chat, question, child, automation and resume opens through here.
  const refusal = isBotScopedMcp(mcp) ? botIsolationRefusal(provider) : undefined;
  if (refusal) throw new Error((mcp.automationBotId && botAutomationRefusal()) ?? refusal);
  return {
    ...(mcp.botTools ? { botTools: mcp.botTools } : {}),
    ...(mcp.automationBotId ? { botAutomation: true as const } : {}),
    ...(disableNativeMemory || isBotScopedMcp(mcp) ? { disableNativeMemory: true as const } : {}),
  };
}

export interface StartedLocalMcpResources {
  servers: LocalMcpResource[];
  configs: McpServerConfig[];
  inAppServers?: SdkMcpServer[];
  ownedMcpServerNames?: readonly string[];
  /** What the agent is told of these tools: when to use them unasked, or its whole Bot role. */
  guidance?: string;
  /** Set for a Project session: the role its servers were chosen for. */
  projectRole?: ProjectRole['role'];
  /** Set for a Bot session: the role and tool set its one server was started for. */
  botTools?: BotToolSet;
  /** Set for a Bot-owned automation session: the owning Bot id. */
  automationBotId?: string;
  /** Bot child workspace and authority check, after MCP setup and before provider open. */
  validateWorkspace?: (cwd: string) => Promise<void>;
  /** Extra environment variables owned by this session's role (e.g. Bot `DROIDEX_OUTPUTS`). */
  extraEnv?: Readonly<Record<string, string>>;
  retainWorkerPorts?: () => Promise<WorkerPortUse | undefined>;
  mcpChange?: number;
  connectors?: ChatConnectors;
}

/** Read the opening prompt after beforeFirstTurn. Its receipt records runtime acceptance. */
interface FirstTurn {
  fileBlocks?: PromptFileBlock[];
  prompt: () => string | undefined;
  isCurrent: () => boolean;
  dispatched: (receipt: Promise<AutomationDeliveryReceipt>) => void;
  /** Written on the prompt's row, so a lost receipt reconciles by id. */
  deliveryId?: string;
}

export type AutomaticSessionLaunch = (
  | {
      firstTurn: FirstTurn;
      startedBy?: Extract<SessionSummary['startedBy'], { by: 'bot' }>;
      checkStarter?: never;
    }
  | {
      firstTurn?: never;
      startedBy: NonNullable<SessionSummary['startedBy']>;
      checkStarter?: () => void;
    }
  | {
      /** A Bot Home opened idle, before it replaces the current one. */
      firstTurn?: never;
      startedBy?: never;
      checkStarter?: never;
      botTools: `home-${string}`;
    }
) & {
  /** A Bot session's role and tool set, which decide its servers and harness scope. */
  botTools?: BotToolSet;
};
export interface ScheduledTurnOptions {
  attachments?: readonly TurnAttachment[];
  mentions?: ProviderMention[];
  steerId?: string;
  onDispatch?: () => Promise<void>;
  onAccepted?: () => Promise<void>;
  onSucceeded?: () => Promise<void>;

  fileBlocks?: PromptFileBlock[];
  wakingProjectLead?: boolean;
  permissionReview?: true;
  autoFix?: boolean;
  deliveryId?: string;
  /** Runs once the chat is open and idle, before the prompt. Resolves to why nothing may be sent. */
  prepare?: () => Promise<string | undefined>;
}

export interface SessionPrompt {
  leadInput?: LeadTurnInput;
  onDispatch?: () => Promise<void>;
  onAccepted?: () => Promise<void>;
  onSucceeded?: () => Promise<void>;

  text: string;
  onUserAdmission?: (id: string) => void;
  // Set only on what the user sends from a composer.
  onUserDelivery?: (id: string) => void;
  onUnsent?: () => void;
  // See PrimaryTurnRequest.onUnaccepted.
  onUnaccepted?: () => void;
  mentions?: ProviderMention[];
  fileBlocks?: readonly PromptFileBlock[];
  // See PrimaryTurnRequest.appStarted: set for a turn the app owes the chat.
  appStarted?: { notice?: string };
  // A typed steer stays pending in the queue or harness until the model takes it.
  steerId?: string;
  // Written on the user prompt row before provider dispatch so receipts reconcile by id.
  deliveryId?: string;
  // When it was sent, relative to the chat's other prompts.
  order: number;
  // The turn draws scheduled and relayed prompts because the chat has yet to show them.
  announce?: true;
  permissionReview?: true;
  autoFix?: boolean;
  // Stop marks a withdrawn answer on its original question row.
  onQuestionRow?: { unsent: () => void };
  // The sending chat can withdraw its prompt wherever it waits.
  isCurrent?: () => boolean;
  // Keep the original Canvas selection so a queued prompt can only lease that target.
  canvasContext?: CanvasTurnContext;
  attachments?: readonly TurnAttachment[];
  delivery?: SteeredReportDelivery;
}

/** What a sender adds to its prompt: who it is, and the answers it waits for. */
export type PromptSender = Pick<
  SessionPrompt,
  | 'onUserDelivery'
  | 'onUnsent'
  | 'onAccepted'
  | 'onUnaccepted'
  | 'isCurrent'
  | 'fileBlocks'
  | 'leadInput'
  | 'announce'
>;

/** Acceptance settles handoff; acknowledgement only clears the reply's unread flag. */
export interface SteeredReportDelivery {
  accepted: () => void;
  declined: (reason: 'stale' | 'refused') => void;
  acknowledged?: () => void;
}

export interface LiveSession {
  readonly turn: PrimaryTurnState;
  autoCompacting: boolean;
  summary: SessionSummary;
  session: ProviderSession;
  toolGeneration?: object;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly releaseWorkerPorts?: () => void;
  // The SDK session behind the provider session, for the subsystems only Droid
  // has: context stats, compaction, spec mode, rewind and child sessions.
  // Absent on every other provider, and each of those subsystems is skipped.
  droid?: FactorySession;
  closePromise?: Promise<void>;
  // The Canvas leases the running turn holds (spec §6), revoked wherever that
  // turn ends so a lease never outlives the turn that pinned it.
  canvasTurn?: CanvasTurnLeases;
  restartBeforeNextTurn?: boolean;
  /** The runtime predates turns taken outside DROIDEX, so a scheduled prompt restarts it too. */
  missesOutsideTurns?: boolean;
  /** Which change to its harness's MCP switches it opened with. */
  mcpChange?: number;
  connectors?: ChatConnectors;
  /** Codex keeps the tools a chat began with, whatever it is given when it is opened again. */
  isResumed?: boolean;
  providerClosePromise?: Promise<void>;
  createAdmission?: SessionCreateAdmission;
  mcpServers: LocalMcpResource[];
  // Running MCP handles reused when compaction swaps the provider session.
  mcpConfigs: McpServerConfig[];
  /** What its harness was told when it opened, which a compaction's replacement needs again. */
  told?: Pick<ProviderOpenInput, 'appDesignSystem' | 'systemPromptAppend' | 'memoryHeader'>;
  todoDisabled?: boolean;
  compacting?: boolean; // Manual-compaction overlap guard; auto-compaction is separate.
  unsubscribe?: () => void; // Primary provider notification subscription, replaced on swap.
  catalogUnsubscribe?: () => void;
}
let promptOrder = 0;

export function sessionPrompt(
  text: string,
  mentions?: ProviderMention[],
  steerId?: string,
  canvasContext?: CanvasTurnContext,
  attachments?: readonly TurnAttachment[],
): SessionPrompt {
  return {
    text,
    ...(mentions?.length ? { mentions } : {}),
    ...(steerId ? { steerId } : {}),
    ...(canvasContext ? { canvasContext } : {}),
    ...(attachments?.length ? { attachments } : {}),
    order: ++promptOrder,
  };
}

export function isWithdrawn(prompt: SessionPrompt): boolean {
  return prompt.isCurrent?.() === false;
}

export function createLiveSession(
  summary: SessionSummary,
  session: ProviderSession,
  droid: FactorySession | undefined,
  mcp: StartedLocalMcpResources,
  { appDesignSystem, systemPromptAppend, memoryHeader }: NonNullable<LiveSession['told']>,
  workerPorts?: WorkerPortUse,
): LiveSession {
  if (mcp.connectors?.missing.length) summary.failedMcpServers = [...mcp.connectors.missing];
  return {
    summary,
    session,
    ...(workerPorts
      ? { extraEnv: workerPorts.extraEnv, releaseWorkerPorts: workerPorts.release }
      : {}),
    ...(droid ? { droid } : {}),
    turn: new PrimaryTurnState(),
    mcpServers: mcp.servers,
    mcpConfigs: mcp.configs,
    told: { appDesignSystem, systemPromptAppend, memoryHeader },
    ...(mcp.mcpChange === undefined ? {} : { mcpChange: mcp.mcpChange }),
    ...(mcp.connectors ? { connectors: mcp.connectors } : {}),
    autoCompacting: false,
  };
}

export async function sessionRuntimeCwd(appCwd: string): Promise<string> {
  if (appCwd) return appCwd;
  const chatCwd = join(droidexUserDataDir(), 'chats');
  await mkdir(chatCwd, { recursive: true });
  return chatCwd;
}

export interface LocalMcpResource {
  close(): Promise<void>;
}

// The command line `droid` spawns for each stdio MCP server, in the shape a
// process table prints it.
export function stdioMcpCommandLines(configs: readonly McpServerConfig[]): string[] {
  return configs.flatMap((config) =>
    'command' in config ? [[config.command, ...config.args].join(' ')] : [],
  );
}
