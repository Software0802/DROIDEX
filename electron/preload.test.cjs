const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadApi(invokeResult) {
  const calls = [];
  let api;
  const ipcRenderer = {
    invoke(channel, payload) {
      calls.push({ channel, payload });
      return Promise.resolve(invokeResult);
    },
  };
  const source = readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8');
  vm.runInNewContext(source, {
    process: { platform: 'darwin' },
    require(name) {
      // The preview guest's owned source has one owner; the preload reads it
      // from there rather than repeating the URL.
      if (name === './canvasPreview.cjs') return require('./canvasPreview.cjs');
      if (name === './desktopApi.cjs') return require('./desktopApi.cjs');
      if (name !== 'electron') throw new Error(`Unexpected preload dependency: ${name}`);
      return {
        contextBridge: {
          exposeInMainWorld(_name, exposed) {
            api = exposed;
          },
        },
        ipcRenderer,
      };
    },
  });
  return { api, calls };
}

// Each row is one exposed method: the channel it invokes and the exact payload
// it sends. Methods that take no renderer input must send no payload at all.
const invokeContract = [
  [
    'notify',
    [
      'Bot',
      'Finished',
      { silent: true, appSessionId: 'app-1', picture: 'data:image/png;base64,Zg==' },
    ],
    'notify',
    {
      title: 'Bot',
      body: 'Finished',
      silent: true,
      appSessionId: 'app-1',
      picture: 'data:image/png;base64,Zg==',
    },
  ],
  [
    'nativeBrowserReserve',
    ['browser-1', 'https://example.test', 'desktop'],
    'native-browser-reserve',
    { browserSessionId: 'browser-1', savedUrl: 'https://example.test', savedMode: 'desktop' },
  ],
  [
    'gitMarkTurnStart',
    ['/repo', 'client-1'],
    'git-mark-turn-start',
    { dir: '/repo', ownerId: 'client-1' },
  ],
  [
    'gitAdoptTurnBaseline',
    ['/repo', 'client-1', 'app-1'],
    'git-adopt-turn-baseline',
    { dir: '/repo', clientRef: 'client-1', appSessionId: 'app-1' },
  ],
  ['setAppIcon', ['dark'], 'app-set-icon', { mode: 'dark' }],
  ['linkPreview', ['https://example.com/a'], 'link-preview', { url: 'https://example.com/a' }],
  [
    'saveAttachment',
    ['notes.pdf', 'data:application/pdf;base64,Zg=='],
    'save-attachment',
    { name: 'notes.pdf', dataUrl: 'data:application/pdf;base64,Zg==' },
  ],
  [
    'restoreAttachments',
    [['/tmp/chat-attachments/objects/' + 'a'.repeat(64) + '.png']],
    'restore-attachments',
    { paths: ['/tmp/chat-attachments/objects/' + 'a'.repeat(64) + '.png'] },
  ],
  [
    'canvasImageSave',
    ['capture-1', 'design', new Uint8Array([1, 2, 3])],
    'canvas-image-save',
    { requestId: 'capture-1', suggestedName: 'design' },
  ],
  [
    'canvasExportSource',
    [
      'canvas_1',
      { designId: 'd', revisionId: 'r' },
      { appSessionId: 'app-1', folder: 'design/a', requestId: 'export-1', extra: true },
    ],
    'canvas-export-source',
    {
      canvasId: 'canvas_1',
      ref: { designId: 'd', revisionId: 'r' },
      project: { appSessionId: 'app-1', folder: 'design/a' },
      requestId: 'export-1',
    },
  ],
  [
    'canvasExportSourceCancel',
    ['export-1'],
    'canvas-export-source-cancel',
    { requestId: 'export-1' },
  ],
  [
    'canvasSvgSave',
    ['<svg/>', 'mark'],
    'canvas-image-save',
    { format: 'svg', svg: '<svg/>', suggestedName: 'mark' },
  ],
  ['getRemoteState', ['background'], 'remote-state', 'background'],
  ['getComputerRemoteState', [], 'computer-remote-state', undefined],
  ['checkComputerRemoteTailscale', [], 'computer-remote-tailscale', undefined],
  [
    'setComputerRemoteEnabled',
    [{ enabled: true }],
    'computer-remote-set-enabled',
    { enabled: true },
  ],
  ['createComputerRemoteInvite', [], 'computer-remote-create-invite', undefined],
  [
    'decideComputerRemotePairing',
    ['pending-1', true],
    'computer-remote-decide',
    { pendingId: 'pending-1', approved: true },
  ],
  ['revokeComputerRemoteDevice', ['dev-1'], 'computer-remote-revoke-device', { deviceId: 'dev-1' }],
  [
    'pairComputerRemoteInvite',
    ['droidex-pair:v1:abc', 'Mac'],
    'computer-remote-pair-invite',
    { invite: 'droidex-pair:v1:abc', deviceName: 'Mac' },
  ],
  ['cancelComputerRemotePairing', [], 'computer-remote-cancel-pairing', undefined],
  [
    'disconnectComputerRemoteHost',
    ['host-pin-1'],
    'computer-remote-disconnect-host',
    { hostPin: 'host-pin-1' },
  ],
  ['listComputerRemoteSessions', [], 'computer-remote-sessions-list', undefined],
  [
    'loadComputerRemoteHistory',
    ['host-pin-1', 'sess-1', { cursor: 'c1', limit: 50 }],
    'computer-remote-session-history',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1', cursor: 'c1', limit: 50 },
  ],
  [
    'subscribeComputerRemoteSession',
    ['host-pin-1', 'sess-1'],
    'computer-remote-session-subscribe',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1' },
  ],
  [
    'subscribeComputerRemoteSession',
    ['host-pin-1', 'sess-1', { afterSeq: 7, generation: 'gen-1' }],
    'computer-remote-session-subscribe',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1', afterSeq: 7, generation: 'gen-1' },
  ],
  [
    'unsubscribeComputerRemoteSession',
    ['host-pin-1', 'sess-1'],
    'computer-remote-session-unsubscribe',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1' },
  ],
  [
    'sendComputerRemoteMessage',
    ['host-pin-1', 'sess-1', '你好', 'msg-1'],
    'computer-remote-session-send',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1', text: '你好', clientMessageId: 'msg-1' },
  ],
  [
    'queryComputerRemoteMessageStatus',
    ['host-pin-1', 'sess-1', 'msg-1'],
    'computer-remote-session-message-status',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1', clientMessageId: 'msg-1' },
  ],
  [
    'sendComputerRemoteHostMessage',
    ['sess-1', '主机消息'],
    'computer-remote-host-send',
    { appSessionId: 'sess-1', text: '主机消息' },
  ],
  [
    'setComputerRemoteComposerQueues',
    [['sess-1']],
    'computer-remote-composer-queues',
    { appSessionIds: ['sess-1'] },
  ],
  ['listComputerRemoteAuthorizedDirs', [], 'computer-remote-authorized-dirs-list', undefined],
  [
    'addComputerRemoteAuthorizedDir',
    ['/dev/projects', 'Dev'],
    'computer-remote-authorized-dirs-add',
    { path: '/dev/projects', label: 'Dev' },
  ],
  [
    'removeComputerRemoteAuthorizedDir',
    ['dir-1'],
    'computer-remote-authorized-dirs-remove',
    { pathOrId: 'dir-1' },
  ],
  [
    'listComputerRemoteProjects',
    ['host-pin-1', '/dev/projects'],
    'computer-remote-projects-list',
    { hostPin: 'host-pin-1', rootPath: '/dev/projects' },
  ],
  [
    'getComputerRemoteProjectBranches',
    ['host-pin-1', '/dev/projects/app'],
    'computer-remote-project-branches',
    { hostPin: 'host-pin-1', projectPath: '/dev/projects/app' },
  ],
  [
    'checkoutComputerRemoteBranch',
    ['host-pin-1', '/dev/projects/app', { branch: 'feat/a4', create: true, base: 'main' }],
    'computer-remote-project-branch-checkout',
    {
      hostPin: 'host-pin-1',
      projectPath: '/dev/projects/app',
      branch: 'feat/a4',
      create: true,
      base: 'main',
    },
  ],
  [
    'createComputerRemoteWorktree',
    ['host-pin-1', '/dev/projects/app', { clientRequestId: 'request-1', branch: 'wt-a4', newBranch: true }],
    'computer-remote-project-worktree-create',
    { hostPin: 'host-pin-1', projectPath: '/dev/projects/app', clientRequestId: 'request-1', branch: 'wt-a4', newBranch: true },
  ],
  [
    'createComputerRemoteSession',
    ['host-pin-1', { clientRequestId: 'req-1', cwd: '/dev/projects/app', title: 'New Chat' }],
    'computer-remote-session-create',
    {
      hostPin: 'host-pin-1',
      clientRequestId: 'req-1',
      cwd: '/dev/projects/app',
      title: 'New Chat',
    },
  ],
  [
    'uploadComputerRemoteLocalAttachment',
    ['host-pin-1', 'sess-1', '/synthetic/notes.txt', 'notes.txt'],
    'computer-remote-local-attachment-upload',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1', path: '/synthetic/notes.txt', name: 'notes.txt' },
  ],
  [
    'uploadComputerRemoteAttachment',
    [
      'host-pin-1',
      {
        appSessionId: 'sess-1',
        kind: 'file',
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        dataBase64: 'aGk=',
      },
    ],
    'computer-remote-attachment-upload',
    {
      hostPin: 'host-pin-1',
      appSessionId: 'sess-1',
      kind: 'file',
      fileName: 'notes.txt',
      mimeType: 'text/plain',
      dataBase64: 'aGk=',
    },
  ],
  [
    'respondComputerRemoteApproval',
    [
      'host-pin-1',
      {
        appSessionId: 'sess-1',
        interactionRequestId: 'apr-1',
        hostGeneration: 'gen-1',
        decision: 'allow_once',
      },
    ],
    'computer-remote-approval-respond',
    {
      hostPin: 'host-pin-1',
      appSessionId: 'sess-1',
      interactionRequestId: 'apr-1',
      hostGeneration: 'gen-1',
      decision: 'allow_once',
    },
  ],
  [
    'respondComputerRemoteQuestion',
    [
      'host-pin-1',
      {
        appSessionId: 'sess-1',
        interactionRequestId: 'q-1',
        hostGeneration: 'gen-1',
        cancelled: false,
        answers: [{ index: 0, selected: ['Yes'] }],
      },
    ],
    'computer-remote-question-respond',
    {
      hostPin: 'host-pin-1',
      appSessionId: 'sess-1',
      interactionRequestId: 'q-1',
      hostGeneration: 'gen-1',
      cancelled: false,
      answers: [{ index: 0, selected: ['Yes'] }],
    },
  ],
  [
    'stopComputerRemoteSession',
    ['host-pin-1', 'sess-1'],
    'computer-remote-session-stop',
    { hostPin: 'host-pin-1', appSessionId: 'sess-1' },
  ],
  [
    'resolveComputerRemoteHostApproval',
    ['sess-1', 'apr-1', 'allow_once'],
    'computer-remote-host-approval-resolve',
    { appSessionId: 'sess-1', interactionRequestId: 'apr-1', decision: 'allow_once' },
  ],
  [
    'resolveComputerRemoteHostQuestion',
    ['sess-1', 'q-1', false, [{ index: 0, selected: ['A'] }]],
    'computer-remote-host-question-resolve',
    {
      appSessionId: 'sess-1',
      interactionRequestId: 'q-1',
      cancelled: false,
      answers: [{ index: 0, selected: ['A'] }],
    },
  ],
  ['getRemoteSessionPolicy', [], 'computer-remote-policy-get', undefined],
  [
    'setRemoteSessionShared',
    ['app-1', true],
    'computer-remote-session-set',
    { appSessionId: 'app-1', enabled: true },
  ],
  ['getComputerRemoteTerminalState', [], 'computer-remote-terminal-state', undefined],
  [
    'setComputerRemoteTerminalEnabled',
    [
      {
        enabled: true,
        confirmed: true,
        acknowledgedRiskCode: 'remote_terminal_full_account_access_v1',
      },
    ],
    'computer-remote-terminal-set-enabled',
    {
      enabled: true,
      confirmed: true,
      acknowledgedRiskCode: 'remote_terminal_full_account_access_v1',
    },
  ],
  [
    'listComputerRemoteTerminals',
    ['host-pin-1'],
    'computer-remote-terminal-list',
    { hostPin: 'host-pin-1' },
  ],
  [
    'openComputerRemoteTerminal',
    ['host-pin-1', { cwd: 'C:\\work', cols: 100, rows: 30 }],
    'computer-remote-terminal-open',
    { hostPin: 'host-pin-1', cwd: 'C:\\work', cols: 100, rows: 30 },
  ],
  [
    'subscribeComputerRemoteTerminal',
    ['host-pin-1', 'term-1', 12],
    'computer-remote-terminal-subscribe',
    { hostPin: 'host-pin-1', terminalId: 'term-1', afterSeq: 12 },
  ],
  [
    'unsubscribeComputerRemoteTerminal',
    ['host-pin-1', 'term-1'],
    'computer-remote-terminal-unsubscribe',
    { hostPin: 'host-pin-1', terminalId: 'term-1' },
  ],
  [
    'sendComputerRemoteTerminalInput',
    ['host-pin-1', 'term-1', '\x03'],
    'computer-remote-terminal-input',
    { hostPin: 'host-pin-1', terminalId: 'term-1', data: '\x03' },
  ],
  [
    'resizeComputerRemoteTerminal',
    ['host-pin-1', 'term-1', 120, 40],
    'computer-remote-terminal-resize',
    { hostPin: 'host-pin-1', terminalId: 'term-1', cols: 120, rows: 40 },
  ],
  [
    'closeComputerRemoteTerminal',
    ['host-pin-1', 'term-1'],
    'computer-remote-terminal-close',
    { hostPin: 'host-pin-1', terminalId: 'term-1' },
  ],
  ['listComputerRemotePreviewPorts', [], 'computer-remote-preview-ports-list', undefined],
  [
    'registerComputerRemotePreviewPort',
    [{ port: 5173, targetHost: '127.0.0.1', label: 'Vite' }],
    'computer-remote-preview-register-port',
    { port: 5173, targetHost: '127.0.0.1', label: 'Vite' },
  ],
  [
    'unregisterComputerRemotePreviewPort',
    [5173],
    'computer-remote-preview-unregister-port',
    { port: 5173 },
  ],
  [
    'listComputerRemoteHostPreviewPorts',
    ['host-pin-1'],
    'computer-remote-preview-host-ports',
    { hostPin: 'host-pin-1' },
  ],
  [
    'startComputerRemotePreviewProxy',
    [{ hostPin: 'host-pin-1', remotePort: 5173, preferredLocalPort: 4265 }],
    'computer-remote-preview-start',
    { hostPin: 'host-pin-1', remotePort: 5173, preferredLocalPort: 4265 },
  ],
  [
    'stopComputerRemotePreviewProxy',
    ['proxy-1'],
    'computer-remote-preview-stop',
    { proxyId: 'proxy-1' },
  ],
  ['listComputerRemotePreviewProxies', [], 'computer-remote-preview-list', undefined],
  ['getHostBackgroundState', [], 'host-background-state', undefined],
  [
    'setHostBackgroundSettings',
    [{ launchAtLogin: true, keepInTrayOnClose: true }],
    'host-background-set',
    { launchAtLogin: true, keepInTrayOnClose: true },
  ],
  ['getPrivacyMode', [], 'privacy-mode-get', undefined],
  ['setPrivacyMode', [false], 'privacy-mode-set', { enabled: false }],
  ['setAutomaticDiagnostics', [false], 'diagnostics-preference-set', { enabled: false }],
  ['setHardwareAcceleration', [false], 'hardware-acceleration-preference-set', { enabled: false }],
  [
    'setWindowAppearance',
    [{ translucent: true, backgroundColor: '#0a0a0a' }],
    'window-appearance-set',
    { translucent: true, backgroundColor: '#0a0a0a' },
  ],
  ['getAppUpdate', [], 'app-update-get', undefined],
  ['checkAppUpdate', [true], 'app-update-check', true],
  ['downloadAppUpdate', [], 'app-update-download', undefined],
  ['restartToUpdate', [], 'app-update-restart', undefined],
  ['getAutomaticDiagnostics', [], 'diagnostics-preference-get', undefined],
  ['getHardwareAcceleration', [], 'hardware-acceleration-preference-get', undefined],
  ['githubInstall', [], 'github-install', undefined],
  ['githubAuthenticate', [], 'github-authenticate', undefined],
  ['githubCancelSetup', [], 'github-cancel-setup', undefined],
  ['getPerformanceMetrics', [], 'get-performance-metrics', undefined],
  ['systemIdleTime', [], 'system-idle-time', undefined],
  ['powerTier', [], 'power-tier', undefined],
  ['sidecarStatus', [], 'sidecar-status', undefined],
];

test('invoke methods send closed payloads and return the main-process result unchanged', async () => {
  const mainResult = { shown: false, reason: 'failed' };
  for (const [method, args, channel, payload] of invokeContract) {
    const { api, calls } = loadApi(mainResult);
    assert.equal(await api[method](...args), mainResult, method);
    assert.equal(calls.length, 1, method);
    assert.equal(calls[0].channel, channel, method);
    // The payload is built inside the preload's realm; copy it before comparing.
    const sent = calls[0].payload === undefined ? undefined : structuredClone(calls[0].payload);
    assert.deepEqual(sent, payload, method);
  }
});
