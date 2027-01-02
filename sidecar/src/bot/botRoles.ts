import {
  harnessDefinition,
  BOT_TOOL_ROLES,
  type Autonomy,
  type BotChildKind,
  type BotHarnessOption,
  type BotLogin,
  type BotToolRole,
  type ProviderKind,
} from '@droidex/protocol';
import { DEFAULT_PROVIDER } from '../providers/providerKind.js';
import { DEVIN_SUBSESSION_REFUSAL } from '../subsessionGuard.js';

type ChildRole = Exclude<BotToolRole, 'home'>;

// What each harness gives each Bot role.

/** How far Bot itself goes without the user, as far as a writer does unless told otherwise. */
export const HOME_AUTONOMY: Autonomy = 'high';

/**
 * What a role can do on each harness (docs/internal/bot-architecture.md 4.3).
 * Every harness Bot uses runs every kind of child. A sandboxed one keeps Bot
 * itself and a writer in its sandbox; the others ask DROIDEX before each step
 * (childSteps.ts). Bot itself runs only where its scope is named.
 */
function roleScope(provider: ProviderKind, role: BotToolRole): string | undefined {
  const bot = harnessDefinition(provider).bot;
  if (role === 'home') return bot?.home?.scope;
  return role === 'reader' ? bot?.readerScope : bot?.writerScope;
}

// The agents whose real CLI was seen to leave the user's native memory and instruction files out
// of a Bot session. The user's own chats and Projects run the others too. Tests of Droid's Bot
// mechanics add it back.
export const KEEPS_MEMORY_APART = new Set<ProviderKind>(['claude', 'codex']);

/** Why no Bot session may open on the agent, or undefined. */
export function botIsolationRefusal(provider: ProviderKind): string | undefined {
  if (KEEPS_MEMORY_APART.has(provider)) return undefined;
  return `Bot can’t use ${harnessDefinition(provider).name} yet: DROIDEX can’t confirm it keeps memory apart between Bots. Choose another agent in Customize.`;
}

/**
 * Why no automation of a Bot runs, or undefined. Every automation runs on the default agent,
 * whatever its Bot runs on. Once they may run, `stoppedReason` in AutomationRow.tsx goes too: a
 * paused automation that had failed would match it.
 */
export function botAutomationRefusal(): string | undefined {
  if (!botIsolationRefusal(DEFAULT_PROVIDER)) return undefined;
  const agent = harnessDefinition(DEFAULT_PROVIDER).name;
  return `Bots can’t run automations yet. Automations use ${agent}, and DROIDEX can’t confirm it keeps memory apart between Bots.`;
}

export const NO_HOME_HERE = 'Bot itself cannot run on this agent yet. Its children can.';

/** Whether Bot itself, not only its children, may run on the harness. */
export function runsHome(provider: ProviderKind): boolean {
  return roleScope(provider, 'home') !== undefined;
}

/** Whether the role gets the browser and computer use on the harness. */
export function usesAgentTools(provider: ProviderKind, role: BotToolRole): boolean {
  const bot = harnessDefinition(provider).bot;
  return bot !== null && (role === 'writer' || bot.readerUsesAgentTools);
}

/** Whether the harness starts a writer's commands in a sandbox, and asks before one leaves it. */
export function hasSandbox(provider: ProviderKind): boolean {
  return harnessDefinition(provider).bot?.sandbox ?? false;
}

export function childRole(kind: BotChildKind): ChildRole {
  return kind === 'implement' ? 'writer' : 'reader';
}

/** Why a child of this kind cannot run at `autonomy` on the harness, or undefined. */
export function autonomyRefusal(
  kind: BotChildKind,
  provider: ProviderKind,
  autonomy: Autonomy,
): string | undefined {
  if (provider === 'devin') return DEVIN_SUBSESSION_REFUSAL;
  if (kind !== 'implement')
    return autonomy === 'off' ? undefined : 'This child only reads, so leave its autonomy out.';
  return undefined;
}

export function harnessRoles(provider: ProviderKind): BotHarnessOption['roles'] {
  return BOT_TOOL_ROLES.map((role) => {
    const scope = roleScope(provider, role);
    return scope === undefined
      ? { role, available: false, scope: 'Unavailable', reason: NO_HOME_HERE }
      : {
          role,
          available: true,
          scope: `${scope}, ${usesAgentTools(provider, role) ? '' : 'no '}browser and computer use`,
        };
  });
}

export function sameLogin(left: BotLogin, right: BotLogin): boolean {
  return left.provider === right.provider && left.droidProfile === right.droidProfile;
}
