export type {
  ComputerHostApprovalEvent,
  ComputerHostOfflineReason,
  ComputerMessageDeliveryStatus,
  ComputerMessageReceipt,
  ComputerRemoteDeviceView,
  ComputerRemoteErrorCode,
  ComputerRemoteHostLinkView,
  ComputerRemoteHostSessions,
  ComputerRemoteInviteView,
  ComputerRemoteOutgoingPairingView,
  ComputerRemotePendingView,
  ComputerRemoteSendOutcome,
  ComputerRemoteSessionEventEnvelope,
  ComputerRemoteSessionResyncEvent,
  ComputerRemoteSessionRevokedEvent,
  ComputerRemoteState,
  ComputerReplayGapReason,
  ComputerSessionEvent,
  LoopbackListenHost,
  RemoteSessionSharingState,
  SharedSessionSummary,
} from './computer';
<<<<<<< ours
export {
  COMPUTER_REMOTE_TERMINAL_RISK_COPY,
  COMPUTER_REMOTE_TERMINAL_RISK_NOTICE,
  type ComputerRemotePreviewPortEntry,
  type ComputerRemotePreviewProxyClosedEnvelope,
  type ComputerRemotePreviewProxyView,
  type ComputerRemoteTerminalChunk,
  type ComputerRemoteTerminalEnableInput,
  type ComputerRemoteTerminalExitEnvelope,
  type ComputerRemoteTerminalOutputEnvelope,
  type ComputerRemoteTerminalRevokedEnvelope,
  type ComputerRemoteTerminalRevokedReason,
  type ComputerRemoteTerminalRiskNotice,
  type ComputerRemoteTerminalState,
  type ComputerRemoteTerminalSummary,
  type LoopbackPreviewTargetHost,
} from './computerTerminalPreview';
=======
export type {
  AuthorizedDirectoryEntry,
  ComputerAuthorizedDirsState,
  RemoteApprovalEvent,
  RemoteBranchCheckoutResult,
  RemoteBranchInfo,
  RemoteInteractionRespondResult,
  RemoteInteractionSettlement,
  RemoteProjectBranchesResult,
  RemoteProjectEntry,
  RemoteQuestionAnswer,
  RemoteQuestionEvent,
  RemoteUploadedAttachment,
  RemoteWorktreeCreateResult,
  RemoteWorktreeInfo,
} from './computerA4';
>>>>>>> theirs

export interface RemoteProfile {
  displayName: string;
  username: string;
  /** A small square picture as a data URL (`isProfilePhoto`). Without one the pixel avatar stands in. */
  photo?: string;
}
export type TrustDays = 0 | 1 | 7 | 30;
export interface RemoteDevice {
  id: string;
  name: string;
  publicKey: JsonWebKey;
  expiresAt: number;
  lastSeenAt: number;
}
export interface RemotePending {
  id: string;
  title: string;
  detail: string;
  expiresAt: number;
}
export interface RemoteSettings {
  profile: RemoteProfile;
  enabled: boolean;
  relayUrl: string;
  clientUrl: string;
  trustDays: TrustDays;
  keepAwake: boolean;
  workspace: string;
}
export interface RemoteState extends RemoteSettings {
  status: 'off' | 'connecting' | 'connected' | 'error';
  error?: string;
  devices: RemoteDevice[];
  /** Browsers approved for their current connection only, while they stay connected. */
  temporaryDevices: RemoteDevice[];
  pending: RemotePending[];
  pairingUrl?: string;
  /** The relay registered the username to this laptop's key. */
  usernameClaimed: boolean;
  authenticatorReady: boolean;
}
export interface RemoteSetup {
  secret: string;
  uri: string;
}
