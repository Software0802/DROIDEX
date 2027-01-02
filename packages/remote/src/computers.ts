export interface SharedChat {
  appSessionId: string;
  title: string;
  workspace: string;
  workspaceId: string;
  updatedAt: number;
  waitingForWindows: boolean;
}

export interface SharedText {
  id: string;
  author: 'user' | 'assistant';
  text: string;
  update?: 'delta' | 'snapshot';
}

export interface PairedComputer {
  id: string;
  name: string;
  lastSeenAt: number;
}

export interface RemoteComputer extends PairedComputer {
  status: 'connecting' | 'online' | 'offline' | 'paused' | 'revoked' | 'identity' | 'version';
  chats: SharedChat[];
}

export interface PairingRequest extends Pick<PairedComputer, 'id' | 'name'> {
  code: string;
}

export type PairingProgress =
  | { status: 'connecting'; name: string }
  | { status: 'waiting'; name: string; code: string }
  | { status: 'failed'; name: string; reason: string };

export interface ComputerRemoteState {
  name: string;
  platform: 'windows' | 'mac';
  enabled: boolean;
  sharedIds: string[];
  address?: string;
  connection: 'unchecked' | 'disconnected' | 'unconfigured' | 'occupied' | 'ready';
  devices: PairedComputer[];
  pending?: PairingRequest;
  pairing?: PairingProgress;
  computers: RemoteComputer[];
}

export interface ComputerChatView {
  hostId: string;
  appSessionId: string;
  messages: SharedText[];
  loading: boolean;
  older: boolean;
  error?: string;
}

export type ComputerRemoteAction =
  | { type: 'check' }
  | { type: 'enable'; enabled: boolean }
  | { type: 'share'; appSessionId: string; shared: boolean }
  | { type: 'invite' }
  | { type: 'pair'; invite: string }
  | { type: 'cancelPairing' }
  | { type: 'decide'; id: string; allow: boolean }
  | { type: 'revoke'; id: string }
  | { type: 'watch'; hostId: string; appSessionId: string }
  | { type: 'older'; hostId: string; appSessionId: string }
  | { type: 'unwatch' };
