// The desktop API the renderer sees as `window.droidex`, written once
// over two transports: the preload's IPC and a paired Remote browser.
function createDesktopApi({ invoke, on }) {
  return {
    bridgeInfo: () => invoke('bridge-info'),
    sidecarStatus: () => invoke('sidecar-status'),
    onSidecarStatus: (handler) => on('sidecar-status', handler),
    pickDirectory: () => invoke('pick-directory'),
    canonicalPath: (path, workspaceRoot) => invoke('canonical-path', { path, workspaceRoot }),
    pickFiles: () => invoke('pick-files'),
    listDirectories: (path) => invoke('list-directories', { path }),
    saveImage: (dataUrl) => invoke('save-image', { dataUrl }),
    saveAttachment: (name, dataUrl) => invoke('save-attachment', { name, dataUrl }),
    discardImage: (path) => invoke('discard-image', { path }),
    discardAttachment: (path) => invoke('discard-attachment', { path }),
    attachmentMetadata: (path) => invoke('attachment-metadata', { path }),
    commitAttachments: (paths) => invoke('commit-attachments', { paths }),
    releaseAttachments: (paths) => invoke('release-attachments', { paths }),
    restoreAttachments: (paths) => invoke('restore-attachments', { paths }),
    reconcileDraftAttachments: (retainedPaths) =>
      invoke('reconcile-draft-attachments', { retainedPaths }),
    copyImage: (url) => invoke('copy-image', { url }),
    saveImageAs: (url, name) => invoke('save-image-as', { url, name }),
    notify: (title, body, options) =>
      invoke('notify', {
        title,
        body,
        silent: options?.silent === true,
        appSessionId: typeof options?.appSessionId === 'string' ? options.appSessionId : undefined,
        picture: typeof options?.picture === 'string' ? options.picture : undefined,
      }),
    onNotificationActivate: (handler) => on('notification-activate', handler),
    readPendingNotificationSession: () => invoke('notification-read-pending'),
    ackNotificationActivate: (appSessionId) =>
      invoke('notification-activate-ack', { appSessionId }),
    setApiKey: (key) => invoke('set-api-key', { key }),
    listFiles: (dir) => invoke('list-files', { dir }),
    getPerformanceMetrics: () => invoke('get-performance-metrics'),
    systemIdleTime: () => invoke('system-idle-time'),
    powerTier: () => invoke('power-tier'),
    onPowerTier: (handler) => on('power-tier', handler),
    onWindowFocus: (handler) => on('window-focus', handler),
    onMemoryPressure: (handler) => on('memory-pressure', handler),
    readFile: (path) => invoke('read-file', { path }),
    readLocalImage: (url) => invoke('local-image-read', { url }),
    readRendererStorage: (keys) => invoke('renderer-storage-read', { keys }),
    writeSharedStorage: (key, value) => invoke('shared-storage-write', { key, value }),
    onSharedStorage: (handler) => on('shared-storage-changed', handler),
    repoStatus: (dir) => invoke('repo-status', { dir }),
    listEditors: () => invoke('list-editors'),
    editorIcon: (editor) => invoke('editor-icon', { editor }),
    macAppIcon: ({ bundleId, name }) => invoke('mac-app-icon', { bundleId, name }),
    openProject: (dir, editor, target) => invoke('open-project', { dir, editor, target }),

    gitEnvironment: (dir) => invoke('git-environment', { dir }),
    gitBranches: (dir) => invoke('git-branches', { dir }),
    gitWorktrees: (dir, options) => invoke('git-worktrees', { dir, options }),
    gitWorktreeCleanupSafety: (dir) => invoke('git-worktree-cleanup-safety', { dir }),
    gitWorktreeRemovalLosses: (dir) => invoke('git-worktree-removal-losses', { dir }),
    gitDiffStat: (dir, options) => invoke('git-diff-stat', { dir, options }),
    gitDiffFiles: (dir, options) => invoke('git-diff-files', { dir, options }),
    gitFileDiff: (dir, options) => invoke('git-file-diff', { dir, options }),
    gitMarkTurnStart: (dir, ownerId) => invoke('git-mark-turn-start', { dir, ownerId }),
    gitAdoptTurnBaseline: (dir, clientRef, appSessionId) =>
      invoke('git-adopt-turn-baseline', { dir, clientRef, appSessionId }),
    gitCreateBranch: (dir, options) => invoke('git-create-branch', { dir, options }),
    gitCheckout: (dir, options) => invoke('git-checkout', { dir, options }),
    gitCreateWorktree: (dir, options) => invoke('git-create-worktree', { dir, options }),
    gitRemoveWorktree: (dir, options) => invoke('git-remove-worktree', { dir, options }),
    gitCommit: (dir, options) => invoke('git-commit', { dir, options }),
    gitPush: (dir, options) => invoke('git-push', { dir, options }),
    gitFetch: (dir) => invoke('git-fetch', { dir }),

    githubAvailable: () => invoke('github-available'),
    githubInstall: () => invoke('github-install'),
    githubAuthenticate: () => invoke('github-authenticate'),
    githubCancelSetup: () => invoke('github-cancel-setup'),
    onGithubAuthCode: (handler) => on('github-auth-code', handler),
    githubDetectPr: (dir, options) => invoke('github-detect-pr', { dir, options }),
    githubListPrs: (dir, options) => invoke('github-list-prs', { dir, options }),
    githubViewPr: (dir, options) => invoke('github-view-pr', { dir, options }),
    githubPrDiff: (dir, options) => invoke('github-pr-diff', { dir, options }),
    githubPrChecks: (dir, options) => invoke('github-pr-checks', { dir, options }),
    githubPrComments: (dir, options) => invoke('github-pr-comments', { dir, options }),
    githubCreatePr: (dir, options) => invoke('github-create-pr', { dir, options }),
    githubPostComment: (dir, options) => invoke('github-post-comment', { dir, options }),
    githubMergePr: (dir, options) => invoke('github-merge-pr', { dir, options }),

    getOnboarding: () => invoke('onboarding-get'),
    setOnboarding: (patch) => invoke('onboarding-set', { patch }),
    appVersion: () => invoke('app-version'),
    getAppUpdate: () => invoke('app-update-get'),
    onAppUpdate: (handler) => on('app-update-changed', handler),
    checkAppUpdate: (shouldDownload) => invoke('app-update-check', shouldDownload),
    downloadAppUpdate: () => invoke('app-update-download'),
    restartToUpdate: () => invoke('app-update-restart'),
    previewFeedbackAttachments: (data, screenshot) =>
      invoke('feedback-preview', { data, screenshot }),
    submitFeedbackReport: (report) => invoke('feedback-report', report),
    getAutomaticDiagnostics: () => invoke('diagnostics-preference-get'),
    setAutomaticDiagnostics: (enabled) => invoke('diagnostics-preference-set', { enabled }),
    getRemoteState: (reason) => invoke('remote-state', reason),
    configureRemote: (patch) => invoke('remote-configure', patch),
    setupRemoteAuthenticator: () => invoke('remote-setup'),
    confirmRemoteAuthenticator: (code) => invoke('remote-confirm', code),
    decideRemoteRequest: (id, approved) => invoke('remote-decide', { id, approved }),
    revokeRemoteDevice: (id) => invoke('remote-revoke', id),
    resetRemotePairing: () => invoke('remote-reset'),
    getPublishedProfile: () => invoke('profile-public-get'),
    publishPublicProfile: (currentPayload, payload) =>
      invoke('profile-public-publish', { currentPayload, payload }),
    revokePublicProfile: (payload) => invoke('profile-public-revoke', payload),
    remoteQr: (text) => invoke('remote-qr', text),
    onRemoteState: (handler) => on('remote-state-changed', handler),
    getComputerRemoteState: () => invoke('computer-remote-state'),
    checkComputerRemoteTailscale: () => invoke('computer-remote-tailscale'),
    setComputerRemoteEnabled: (options) => invoke('computer-remote-set-enabled', options),
    createComputerRemoteInvite: () => invoke('computer-remote-create-invite'),
    decideComputerRemotePairing: (pendingId, approved) =>
      invoke('computer-remote-decide', { pendingId, approved }),
    revokeComputerRemoteDevice: (deviceId) => invoke('computer-remote-revoke-device', { deviceId }),
    pairComputerRemoteInvite: (invite, deviceName) =>
      invoke('computer-remote-pair-invite', { invite, deviceName }),
    cancelComputerRemotePairing: () => invoke('computer-remote-cancel-pairing'),
    connectComputerRemoteHost: (hostPin) => invoke('computer-remote-connect-host', { hostPin }),
    disconnectComputerRemoteHost: (hostPin) =>
      invoke('computer-remote-disconnect-host', { hostPin }),
    removeComputerRemoteHost: (hostPin) => invoke('computer-remote-remove-host', { hostPin }),
    onComputerRemoteState: (handler) => on('computer-remote-state-changed', handler),
    listComputerRemoteSessions: () => invoke('computer-remote-sessions-list'),
    loadComputerRemoteHistory: (hostPin, appSessionId, options) =>
      invoke('computer-remote-session-history', {
        hostPin,
        appSessionId,
        ...(options?.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      }),
    subscribeComputerRemoteSession: (hostPin, appSessionId, cursor) =>
      invoke('computer-remote-session-subscribe', {
        hostPin,
        appSessionId,
        ...cursor,
      }),
    unsubscribeComputerRemoteSession: (hostPin, appSessionId) =>
      invoke('computer-remote-session-unsubscribe', { hostPin, appSessionId }),
    queryComputerRemoteMessageStatus: (hostPin, appSessionId, clientMessageId) =>
      invoke('computer-remote-session-message-status', { hostPin, appSessionId, clientMessageId }),
    sendComputerRemoteHostMessage: (appSessionId, text) =>
      invoke('computer-remote-host-send', { appSessionId, text }),
    setComputerRemoteComposerQueues: (appSessionIds) =>
      invoke('computer-remote-composer-queues', { appSessionIds }),
    sendComputerRemoteMessage: (hostPin, appSessionId, text, clientMessageId, attachmentIds) =>
      invoke('computer-remote-session-send', {
        hostPin,
        appSessionId,
        text,
        ...(clientMessageId !== undefined ? { clientMessageId } : {}),
        ...(attachmentIds !== undefined ? { attachmentIds } : {}),
      }),
    uploadComputerRemoteLocalAttachment: (hostPin, appSessionId, path, name) =>
      invoke('computer-remote-local-attachment-upload', { hostPin, appSessionId, path, name }),
    listComputerRemoteAuthorizedDirs: () => invoke('computer-remote-authorized-dirs-list'),
    addComputerRemoteAuthorizedDir: (dirPath, label) =>
      invoke('computer-remote-authorized-dirs-add', {
        path: dirPath,
        ...(label !== undefined ? { label } : {}),
      }),
    removeComputerRemoteAuthorizedDir: (pathOrId) =>
      invoke('computer-remote-authorized-dirs-remove', { pathOrId }),
    onComputerRemoteAuthorizedDirs: (handler) =>
      on('computer-remote-authorized-dirs-changed', handler),
    listComputerRemoteDecisionAccess: () => invoke('computer-remote-decision-access-list'),
    listComputerRemoteDecisionWorkspaces: () => invoke('computer-remote-decision-workspaces'),
    setComputerRemoteDecisionAccess: (deviceId, workspace, enabled) =>
      invoke('computer-remote-decision-access-set', { deviceId, workspace, enabled }),
    listComputerRemoteProjects: (hostPin, rootPath) =>
      invoke('computer-remote-projects-list', {
        hostPin,
        ...(rootPath !== undefined ? { rootPath } : {}),
      }),
    getComputerRemoteProjectBranches: (hostPin, projectPath) =>
      invoke('computer-remote-project-branches', { hostPin, projectPath }),
    checkoutComputerRemoteBranch: (hostPin, projectPath, options) =>
      invoke('computer-remote-project-branch-checkout', {
        hostPin,
        projectPath,
        branch: options?.branch,
        ...(options?.create !== undefined ? { create: options.create } : {}),
        ...(options?.base !== undefined ? { base: options.base } : {}),
        ...(options?.allowDirty !== undefined ? { allowDirty: options.allowDirty } : {}),
      }),
    createComputerRemoteWorktree: (hostPin, projectPath, options) =>
      invoke('computer-remote-project-worktree-create', {
        hostPin,
        projectPath,
        clientRequestId: options?.clientRequestId,
        ...(options?.branch !== undefined ? { branch: options.branch } : {}),
        ...(options?.base !== undefined ? { base: options.base } : {}),
        ...(options?.newBranch !== undefined ? { newBranch: options.newBranch } : {}),
        ...(options?.detached !== undefined ? { detached: options.detached } : {}),
        ...(options?.name !== undefined ? { name: options.name } : {}),
      }),
    createComputerRemoteSession: (hostPin, input) =>
      invoke('computer-remote-session-create', {
        hostPin,
        clientRequestId: input?.clientRequestId,
        cwd: input?.cwd,
        ...(input?.title !== undefined ? { title: input.title } : {}),
        ...(input?.goal !== undefined ? { goal: input.goal } : {}),
        ...(input?.provider !== undefined ? { provider: input.provider } : {}),
        ...(input?.modelId !== undefined ? { modelId: input.modelId } : {}),
        ...(input?.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input?.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
        ...(input?.autonomy !== undefined ? { autonomy: input.autonomy } : {}),
        ...(input?.attachmentIds !== undefined ? { attachmentIds: input.attachmentIds } : {}),
      }),
    uploadComputerRemoteAttachment: (hostPin, input) =>
      invoke('computer-remote-attachment-upload', {
        hostPin,
        ...(input?.appSessionId !== undefined ? { appSessionId: input.appSessionId } : {}),
        kind: input?.kind,
        fileName: input?.fileName,
        mimeType: input?.mimeType,
        dataBase64: input?.dataBase64,
        ...(input?.sha256 !== undefined ? { sha256: input.sha256 } : {}),
      }),
    respondComputerRemoteApproval: (hostPin, input) =>
      invoke('computer-remote-approval-respond', {
        hostPin,
        appSessionId: input?.appSessionId,
        interactionRequestId: input?.interactionRequestId,
        hostGeneration: input?.hostGeneration,
        decision: input?.decision,
        ...(input?.persistRule !== undefined ? { persistRule: input.persistRule } : {}),
      }),
    respondComputerRemoteQuestion: (hostPin, input) =>
      invoke('computer-remote-question-respond', {
        hostPin,
        appSessionId: input?.appSessionId,
        interactionRequestId: input?.interactionRequestId,
        hostGeneration: input?.hostGeneration,
        cancelled: Boolean(input?.cancelled),
        answers: Array.isArray(input?.answers) ? input.answers : [],
      }),
    stopComputerRemoteSession: (hostPin, appSessionId) =>
      invoke('computer-remote-session-stop', { hostPin, appSessionId }),
    resolveComputerRemoteHostApproval: (appSessionId, interactionRequestId, decision) =>
      invoke('computer-remote-host-approval-resolve', {
        appSessionId,
        interactionRequestId,
        decision,
      }),
    resolveComputerRemoteHostQuestion: (appSessionId, interactionRequestId, cancelled, answers) =>
      invoke('computer-remote-host-question-resolve', {
        appSessionId,
        interactionRequestId,
        cancelled: Boolean(cancelled),
        answers: Array.isArray(answers) ? answers : [],
      }),
    onComputerRemoteSessions: (handler) => on('computer-remote-sessions-changed', handler),
    onComputerRemoteSessionEvent: (handler) => on('computer-remote-session-event', handler),
    onComputerRemoteSessionResync: (handler) => on('computer-remote-session-resync', handler),
    onComputerRemoteSessionRevoked: (handler) => on('computer-remote-session-revoked', handler),
    getRemoteSessionPolicy: () => invoke('computer-remote-policy-get'),
    setRemoteSessionShared: (appSessionId, enabled) =>
      invoke('computer-remote-session-set', { appSessionId, enabled }),
    onRemoteSessionPolicy: (handler) => on('computer-remote-policy-changed', handler),
    getComputerRemoteTerminalState: () => invoke('computer-remote-terminal-state'),
    setComputerRemoteTerminalEnabled: (options) =>
      invoke('computer-remote-terminal-set-enabled', options),
    onComputerRemoteTerminalState: (handler) =>
      on('computer-remote-terminal-state-changed', handler),
    listComputerRemoteTerminals: (hostPin) => invoke('computer-remote-terminal-list', { hostPin }),
    openComputerRemoteTerminal: (hostPin, options) =>
      invoke('computer-remote-terminal-open', {
        hostPin,
        ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(options?.cols !== undefined ? { cols: options.cols } : {}),
        ...(options?.rows !== undefined ? { rows: options.rows } : {}),
      }),
    subscribeComputerRemoteTerminal: (hostPin, terminalId, afterSeq) =>
      invoke('computer-remote-terminal-subscribe', {
        hostPin,
        terminalId,
        ...(afterSeq !== undefined ? { afterSeq } : {}),
      }),
    unsubscribeComputerRemoteTerminal: (hostPin, terminalId) =>
      invoke('computer-remote-terminal-unsubscribe', { hostPin, terminalId }),
    sendComputerRemoteTerminalInput: (hostPin, terminalId, data) =>
      invoke('computer-remote-terminal-input', { hostPin, terminalId, data }),
    resizeComputerRemoteTerminal: (hostPin, terminalId, cols, rows) =>
      invoke('computer-remote-terminal-resize', { hostPin, terminalId, cols, rows }),
    closeComputerRemoteTerminal: (hostPin, terminalId) =>
      invoke('computer-remote-terminal-close', { hostPin, terminalId }),
    onComputerRemoteTerminalOutput: (handler) => on('computer-remote-terminal-output', handler),
    onComputerRemoteTerminalExit: (handler) => on('computer-remote-terminal-exit', handler),
    onComputerRemoteTerminalRevoked: (handler) => on('computer-remote-terminal-revoked', handler),
    listComputerRemotePreviewPorts: () => invoke('computer-remote-preview-ports-list'),
    registerComputerRemotePreviewPort: (options) =>
      invoke('computer-remote-preview-register-port', options),
    unregisterComputerRemotePreviewPort: (port) =>
      invoke('computer-remote-preview-unregister-port', { port }),
    onComputerRemotePreviewPorts: (handler) => on('computer-remote-preview-ports-changed', handler),
    listComputerRemoteHostPreviewPorts: (hostPin) =>
      invoke('computer-remote-preview-host-ports', { hostPin }),
    onComputerRemoteHostPreviewPorts: (handler) =>
      on('computer-remote-preview-host-ports-changed', handler),
    startComputerRemotePreviewProxy: (options) => invoke('computer-remote-preview-start', options),
    stopComputerRemotePreviewProxy: (proxyId) =>
      invoke('computer-remote-preview-stop', { proxyId }),
    listComputerRemotePreviewProxies: () => invoke('computer-remote-preview-list'),
    onComputerRemotePreviewProxies: (handler) =>
      on('computer-remote-preview-proxies-changed', handler),
    onComputerRemotePreviewProxyClosed: (handler) =>
      on('computer-remote-preview-proxy-closed', handler),
    getHostBackgroundState: () => invoke('host-background-state'),
    setHostBackgroundSettings: (patch) => invoke('host-background-set', patch),
    onHostBackgroundState: (handler) => on('host-background-state-changed', handler),
    getProfileUsage: () => invoke('profile-usage-get'),
    getPrivacyMode: () => invoke('privacy-mode-get'),
    setPrivacyMode: (enabled) => invoke('privacy-mode-set', { enabled }),
    onPrivacyMode: (handler) => on('privacy-mode-changed', handler),
    getUsageAnalytics: () => invoke('usage-analytics-preference-get'),
    setUsageAnalytics: (enabled) => invoke('usage-analytics-preference-set', { enabled }),
    getHardwareAcceleration: () => invoke('hardware-acceleration-preference-get'),
    setHardwareAcceleration: (enabled) =>
      invoke('hardware-acceleration-preference-set', { enabled }),
    relaunchApp: () => invoke('app-relaunch'),
    getProfileImport: () => invoke('profile-import-status'),
    startProfileImport: () => invoke('profile-import-start'),
    getProfileImportResult: () => invoke('profile-import-result'),
    dismissProfileImportResult: () => invoke('profile-import-seen'),
    setAppIcon: (mode) => invoke('app-set-icon', { mode }),
    setWindowAppearance: (appearance) => invoke('window-appearance-set', appearance),
    openExternal: (url) => invoke('open-external', { url }),
    linkPreview: (url) => invoke('link-preview', { url }),

    terminalCreate: (options) => invoke('terminal-create', options),
    terminalResize: (id, cols, rows) => invoke('terminal-resize', { id, cols, rows }),
    terminalKill: (id) => invoke('terminal-kill', { id }),
    terminalHasChildren: (id) => invoke('terminal-has-children', { id }),
    terminalList: (appSessionId) => invoke('terminal-list', { appSessionId }),
    terminalUnsubscribe: (id) => invoke('terminal-unsubscribe', { id }),
    filesAuthorizeRoot: (root) => invoke('files-authorize-root', { root }),
    filesList: (accessToken, relative) => invoke('files-list', { accessToken, relative }),
    filesPreview: (accessToken, relative) => invoke('files-preview', { accessToken, relative }),
    filesWriteDocument: (accessToken, relative, expected, text) =>
      invoke('files-write-document', { accessToken, relative, expected, text }),
    filesOpen: (accessToken, relative) => invoke('files-open', { accessToken, relative }),
    filesReveal: (accessToken, relative) => invoke('files-reveal', { accessToken, relative }),
    attachmentPreview: (path, maxBytes) => invoke('attachment-preview', { path, maxBytes }),
    attachmentExcerpt: (path) => invoke('attachment-excerpt', { path }),
    attachmentReveal: (path) => invoke('attachment-reveal', { path }),

    nativeBrowserReserve: (browserSessionId, savedUrl, savedMode) =>
      invoke('native-browser-reserve', { browserSessionId, savedUrl, savedMode }),
    nativeBrowserRelease: (browserSessionId) =>
      invoke('native-browser-release', { browserSessionId }),
    nativeBrowserWorkingSessions: () => invoke('native-browser-working-sessions'),
    nativeBrowserShown: (browserSessionId, shown) =>
      invoke('native-browser-shown', { browserSessionId, shown }),
    nativeBrowserWatch: (browserSessionId, watching) =>
      invoke('native-browser-watch', { browserSessionId, watching }),
    nativeBrowserGoBack: (browserSessionId) =>
      invoke('native-browser-go-back', { browserSessionId }),
    nativeBrowserGoForward: (browserSessionId) =>
      invoke('native-browser-go-forward', { browserSessionId }),
    nativeBrowserSetDesignState: (browserSessionId, state) =>
      invoke('native-browser-set-design-state', { browserSessionId, state }),
    nativeBrowserSetShortcuts: (chords) => invoke('native-browser-set-shortcuts', { chords }),

    onNativeBrowserDesignEvent: (handler) => on('native-browser-design-event', handler),
    onNativeBrowserLoaded: (handler) => on('native-browser-loaded', handler),
    onNativeBrowserLoadFailed: (handler) => on('native-browser-load-failed', handler),
    onNativeBrowserPasskeyRefused: (handler) => on('native-browser-passkey-refused', handler),
    onNativeBrowserWorking: (handler) => on('native-browser-working', handler),
    onNativeBrowserAgentPoint: (handler) => on('native-browser-agent-point', handler),
    onNativeBrowserAgentTouch: (handler) => on('native-browser-agent-touch', handler),
    onNativeBrowserAgentPress: (handler) => on('native-browser-agent-press', handler),
    onNativeBrowserFrame: (handler) => on('native-browser-frame', handler),
    onNativeBrowserClosed: (handler) => on('native-browser-closed', handler),
    onNativeBrowserShortcut: (handler) => on('native-browser-shortcut', handler),
  };
}

module.exports = { createDesktopApi };
