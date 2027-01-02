import type { ProviderKind, SessionPhase, SessionSummary } from '@droidex/protocol';
import {
  isRemoteSessionId,
  makeRemoteSessionId,
  parseRemoteSessionId,
  type ComputerRemoteHostLinkView,
  type ComputerRemoteHostSessions,
  type RemoteSessionSharingState,
  type SharedSessionSummary,
} from '../../../packages/remote/src/computer';
import { comparablePath } from '../../lib/pathComparison';
import { pruneRemovedSessionState } from '../../lib/transcriptStoreMemory';
import { workspaceName } from '../../lib/workspaces';
import { withoutChats, withTabPage } from '../tabs/tabStrip';
import { withTilePage } from '../tabs/tileGrid';
import type { AppState } from '../../hooks/useStore';

export interface RemoteSessionMeta {
  hostPin: string;
  hostName: string;
  remoteAppSessionId: string;
  awaitingHostApproval: boolean;
}

export type RemoteUnconfirmedReason =
  | 'disconnected'
  | 'timeout'
  | 'unknown'
  | 'host_unconfirmed'
  | 'check_failed'
  | 'queued'
  | 'conflict';

export interface RemoteUnconfirmedMessage {
  clientMessageId: string;
  contentHash: string;
  text: string;
  sentAt: number;
  state: 'unconfirmed' | 'checking';
  reason: RemoteUnconfirmedReason;
  message?: string;
}

export interface RemoteWorkspaceSection {
  /** Stable host-scoped key so same-named folders on two computers never collide. */
  key: string;
  hostPin: string;
  hostName: string;
  cwd: string;
  name: string;
  sessions: SessionSummary[];
}

export type RemoteSessionsAction =
  | {
      type: 'REMOTE_HOSTS_SESSIONS_SYNC';
      hostSessions: ComputerRemoteHostSessions[];
    }
  | {
      type: 'REMOTE_HOSTS_STATE_SYNC';
      hosts: ComputerRemoteHostLinkView[];
    }
  | {
      type: 'REMOTE_POLICY_SYNC';
      policy: RemoteSessionSharingState;
    }
  | {
      type: 'REMOTE_SESSION_REVOKED';
      hostPin: string;
      appSessionId: string;
      reason: 'session_unshared' | 'remote_disabled';
    }
  | {
      type: 'REMOTE_SESSION_UPDATED';
      hostPin: string;
      hostName: string;
      summary: SharedSessionSummary;
    }
  | {
      type: 'REMOTE_SESSION_APPROVAL';
      scopedId: string;
      awaitingHostApproval: boolean;
    }
  | {
      type: 'REMOTE_UNCONFIRMED_ADD';
      scopedId: string;
      item: RemoteUnconfirmedMessage;
    }
  | {
      type: 'REMOTE_UNCONFIRMED_UPDATE';
      scopedId: string;
      clientMessageId: string;
      patch: Partial<RemoteUnconfirmedMessage>;
    }
  | {
      type: 'REMOTE_UNCONFIRMED_REMOVE';
      scopedId: string;
      clientMessageId: string;
    };

const KNOWN_PROVIDERS = new Set<ProviderKind>(['droid', 'claude', 'codex', 'devin', 'opencode']);
const KNOWN_PHASES = new Set<SessionPhase>(['intake', 'running', 'paused', 'completed', 'failed']);

function normalizeProvider(value: string): ProviderKind {
  return KNOWN_PROVIDERS.has(value as ProviderKind) ? (value as ProviderKind) : 'droid';
}

function normalizePhase(value: string): SessionPhase {
  return KNOWN_PHASES.has(value as SessionPhase) ? (value as SessionPhase) : 'intake';
}

function toRemoteSessionSummary(hostPin: string, summary: SharedSessionSummary): SessionSummary {
  const scopedId = makeRemoteSessionId(hostPin, summary.appSessionId);
  const cwd = typeof summary.cwd === 'string' ? summary.cwd : '';
  const workspaceKind =
    summary.workspaceKind === 'folder' || summary.workspaceKind === 'none'
      ? summary.workspaceKind
      : cwd.trim()
        ? 'folder'
        : 'none';
  return {
    appSessionId: scopedId,
    provider: normalizeProvider(summary.provider),
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: summary.title,
    goal: '',
    cwd,
    workspaceKind,
    ...(summary.modelId ? { modelId: summary.modelId } : {}),
    autonomy: 'off',
    phase: normalizePhase(summary.phase),
    ...(summary.streaming ? { streaming: true } : {}),
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  };
}

function remoteWorkspaceKey(hostPin: string, cwd: string): string {
  const trimmed = cwd.trim();
  return trimmed
    ? `remote-ws:${hostPin}:${comparablePath(trimmed)}`
    : `remote-ws:${hostPin}:__chats__`;
}

/**
 * Groups shared remote sessions into host-scoped workspace sections for the
 * Mac Workspaces sidebar. Same-named folders across two computers keep distinct
 * keys and carry their host label so they are always distinguishable.
 */
export function buildRemoteWorkspaceSections(
  sessions: readonly SessionSummary[],
  remoteSessions: Partial<Record<string, RemoteSessionMeta>>,
): RemoteWorkspaceSection[] {
  const byKey = new Map<string, RemoteWorkspaceSection>();
  for (const session of sessions) {
    const meta = remoteSessions[session.appSessionId];
    if (!meta) continue;
    const trimmedCwd = session.cwd.trim();
    const hasFolder = session.workspaceKind !== 'none' && trimmedCwd.length > 0;
    const cwd = hasFolder ? trimmedCwd : '';
    const key = remoteWorkspaceKey(meta.hostPin, cwd);
    let section = byKey.get(key);
    if (!section) {
      section = {
        key,
        hostPin: meta.hostPin,
        hostName: meta.hostName,
        cwd,
        name: hasFolder ? workspaceName(cwd) : 'Chats',
        sessions: [],
      };
      byKey.set(key, section);
    }
    section.sessions.push(session);
  }
  return [...byKey.values()].sort((a, b) => {
    const hostCmp = a.hostName.localeCompare(b.hostName);
    if (hostCmp !== 0) return hostCmp;
    const latestA = a.sessions[0]?.updatedAt ?? 0;
    const latestB = b.sessions[0]?.updatedAt ?? 0;
    return latestB - latestA || a.name.localeCompare(b.name);
  });
}

function resetFocusedTabToNewChat(strip: AppState['tabStrip']): AppState['tabStrip'] {
  const active = strip.tabs.find((tab) => tab.id === strip.activeTabId);
  if (!active) return strip;
  if (active.page.kind === 'tiles') {
    const grid = withTilePage(active.page.grid, active.page.grid.focusedTileId, {
      kind: 'new-chat',
      draft: null,
    });
    return withTabPage(strip, active.id, { kind: 'tiles', grid });
  }
  if (active.page.kind === 'chat') {
    return withTabPage(strip, active.id, { kind: 'new-chat', draft: null });
  }
  return strip;
}

function commitRemoteSessionSet(
  state: AppState,
  sessions: Record<string, SessionSummary>,
  remoteSessions: Partial<Record<string, RemoteSessionMeta>>,
  sessionOrder: string[],
  seedNewLastSeen?: Record<string, SessionSummary>,
): AppState {
  const pruned = pruneRemovedSessionState(state, new Set(Object.keys(sessions)));
  let sessionLastSeen = pruned.sessionLastSeen;
  if (seedNewLastSeen) {
    sessionLastSeen = { ...sessionLastSeen };
    for (const [id, summary] of Object.entries(seedNewLastSeen)) {
      if (!Object.hasOwn(sessionLastSeen, id)) sessionLastSeen[id] = summary.updatedAt;
    }
  }
  const activeWasRemoved =
    state.activeAppSessionId !== null &&
    isRemoteSessionId(state.activeAppSessionId) &&
    !Object.hasOwn(sessions, state.activeAppSessionId);

  let tabStrip = withoutChats(
    state.tabStrip,
    (id) => isRemoteSessionId(id) && !Object.hasOwn(sessions, id),
  );
  if (activeWasRemoved) tabStrip = resetFocusedTabToNewChat(tabStrip);

  const unreadMark =
    state.unreadMark && !Object.hasOwn(sessions, state.unreadMark.appSessionId)
      ? null
      : state.unreadMark;

  let remoteUnconfirmed = state.remoteUnconfirmed;
  const unconfirmedEntries = Object.entries(state.remoteUnconfirmed);
  if (unconfirmedEntries.some(([id]) => !Object.hasOwn(sessions, id))) {
    remoteUnconfirmed = {};
    for (const [id, list] of unconfirmedEntries) {
      if (list && Object.hasOwn(sessions, id)) remoteUnconfirmed[id] = list;
    }
  }

  return {
    ...pruned,
    sessions,
    remoteSessions,
    remoteUnconfirmed,
    sessionOrder,
    sessionLastSeen,
    activeAppSessionId: activeWasRemoved ? null : state.activeAppSessionId,
    draftChat: activeWasRemoved ? null : state.draftChat,
    mainView: activeWasRemoved ? 'session' : state.mainView,
    unreadMark,
    reviewFocusPath: activeWasRemoved ? null : state.reviewFocusPath,
    reviewFocusChange: activeWasRemoved ? null : state.reviewFocusChange,
    tabStrip,
  };
}

function removeRemoteSessions(
  state: AppState,
  shouldRemove: (scopedId: string) => boolean,
): AppState {
  let removedAny = false;
  const sessions: Record<string, SessionSummary> = {};
  for (const [id, summary] of Object.entries(state.sessions)) {
    if (isRemoteSessionId(id) && shouldRemove(id)) {
      removedAny = true;
      continue;
    }
    sessions[id] = summary;
  }
  if (!removedAny) return state;

  const remoteSessions: Partial<Record<string, RemoteSessionMeta>> = {};
  for (const [id, meta] of Object.entries(state.remoteSessions)) {
    if (meta && !shouldRemove(id)) remoteSessions[id] = meta;
  }
  const sessionOrder = state.sessionOrder.filter((id) => Object.hasOwn(sessions, id));
  return commitRemoteSessionSet(state, sessions, remoteSessions, sessionOrder);
}

export function reduceRemoteSessions(state: AppState, action: RemoteSessionsAction): AppState {
  switch (action.type) {
    case 'REMOTE_HOSTS_SESSIONS_SYNC': {
      const nextRemoteById: Record<string, SessionSummary> = {};
      const nextRemoteMeta: Partial<Record<string, RemoteSessionMeta>> = {};
      for (const host of action.hostSessions) {
        for (const summary of host.sessions) {
          let scopedId: string;
          try {
            scopedId = makeRemoteSessionId(host.hostPin, summary.appSessionId);
          } catch {
            continue;
          }
          nextRemoteById[scopedId] = toRemoteSessionSummary(host.hostPin, summary);
          nextRemoteMeta[scopedId] = {
            hostPin: host.hostPin,
            hostName: host.hostName,
            remoteAppSessionId: summary.appSessionId,
            awaitingHostApproval: summary.awaitingHostApproval === true,
          };
        }
      }

      const sessions: Record<string, SessionSummary> = {};
      for (const [id, summary] of Object.entries(state.sessions)) {
        if (!isRemoteSessionId(id)) sessions[id] = summary;
      }
      Object.assign(sessions, nextRemoteById);

      const order = [...new Set([...Object.keys(sessions), ...state.sessionOrder])]
        .filter((id) => Object.hasOwn(sessions, id))
        .sort((a, b) => sessions[b].updatedAt - sessions[a].updatedAt);

      return commitRemoteSessionSet(state, sessions, nextRemoteMeta, order, nextRemoteById);
    }

    case 'REMOTE_SESSION_REVOKED': {
      if (action.reason === 'remote_disabled') {
        return removeRemoteSessions(
          state,
          (id) => parseRemoteSessionId(id)?.hostPin === action.hostPin,
        );
      }
      let targetId: string;
      try {
        targetId = makeRemoteSessionId(action.hostPin, action.appSessionId);
      } catch {
        return state;
      }
      return removeRemoteSessions(state, (id) => id === targetId);
    }

    case 'REMOTE_SESSION_UPDATED': {
      let scopedId: string;
      try {
        scopedId = makeRemoteSessionId(action.hostPin, action.summary.appSessionId);
      } catch {
        return state;
      }
      const existingMeta = state.remoteSessions[scopedId];
      if (!existingMeta) return state;
      const summary = toRemoteSessionSummary(action.hostPin, action.summary);
      const nextMeta: RemoteSessionMeta = {
        ...existingMeta,
        hostName: action.hostName || existingMeta.hostName,
        awaitingHostApproval:
          action.summary.awaitingHostApproval ?? existingMeta.awaitingHostApproval,
      };
      const sessions = { ...state.sessions, [scopedId]: summary };
      const order = [...new Set([scopedId, ...state.sessionOrder])]
        .filter((id) => Object.hasOwn(sessions, id))
        .sort((a, b) => sessions[b].updatedAt - sessions[a].updatedAt);
      const sessionLastSeen =
        scopedId === state.activeAppSessionId && !state.chatsCovered
          ? { ...state.sessionLastSeen, [scopedId]: Math.max(Date.now(), summary.updatedAt) }
          : state.sessionLastSeen;
      return {
        ...state,
        sessions,
        remoteSessions: { ...state.remoteSessions, [scopedId]: nextMeta },
        sessionOrder: order,
        sessionLastSeen,
      };
    }

    case 'REMOTE_HOSTS_STATE_SYNC': {
      const remoteHosts: Partial<Record<string, ComputerRemoteHostLinkView>> = {};
      for (const host of action.hosts) {
        remoteHosts[host.hostPin] = host;
      }
      return { ...state, remoteHosts };
    }

    case 'REMOTE_POLICY_SYNC':
      return { ...state, remoteSessionPolicy: action.policy };

    case 'REMOTE_SESSION_APPROVAL': {
      const existing = state.remoteSessions[action.scopedId];
      if (!existing || existing.awaitingHostApproval === action.awaitingHostApproval) return state;
      return {
        ...state,
        remoteSessions: {
          ...state.remoteSessions,
          [action.scopedId]: {
            ...existing,
            awaitingHostApproval: action.awaitingHostApproval,
          },
        },
      };
    }

    case 'REMOTE_UNCONFIRMED_ADD': {
      const current = state.remoteUnconfirmed[action.scopedId] ?? [];
      const index = current.findIndex(
        (entry) => entry.clientMessageId === action.item.clientMessageId,
      );
      const nextList =
        index >= 0
          ? current.map((entry, idx) => (idx === index ? action.item : entry))
          : [...current, action.item];
      return {
        ...state,
        remoteUnconfirmed: {
          ...state.remoteUnconfirmed,
          [action.scopedId]: nextList,
        },
      };
    }

    case 'REMOTE_UNCONFIRMED_UPDATE': {
      const current = state.remoteUnconfirmed[action.scopedId];
      if (!current?.length) return state;
      if (!current.some((entry) => entry.clientMessageId === action.clientMessageId)) return state;
      const nextList = current.map((entry) =>
        entry.clientMessageId === action.clientMessageId ? { ...entry, ...action.patch } : entry,
      );
      return {
        ...state,
        remoteUnconfirmed: {
          ...state.remoteUnconfirmed,
          [action.scopedId]: nextList,
        },
      };
    }

    case 'REMOTE_UNCONFIRMED_REMOVE': {
      const current = state.remoteUnconfirmed[action.scopedId];
      if (!current?.length) return state;
      const nextList = current.filter((entry) => entry.clientMessageId !== action.clientMessageId);
      if (nextList.length === current.length) return state;
      const remoteUnconfirmed = { ...state.remoteUnconfirmed };
      if (nextList.length === 0) {
        Reflect.deleteProperty(remoteUnconfirmed, action.scopedId);
      } else {
        remoteUnconfirmed[action.scopedId] = nextList;
      }
      return { ...state, remoteUnconfirmed };
    }
  }
}
