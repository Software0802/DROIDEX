const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createTerminalManager } = require('./terminal.cjs');
const { createComputerPreviewProxyManager } = require('./computerPreviewProxy.cjs');
const { readComputerRemoteTailscale } = require('./computerRemoteTailscale.cjs');
const {
  createComputerDecisionAccess,
  resolveDecisionWorkspace,
} = require('./computerDecisionAccess.cjs');

function createComputerRemote(options) {
  const readTailscale = options.readTailscale ?? readComputerRemoteTailscale;
  const vaultFile = path.join(options.app.getPath('userData'), 'remote-pairing.bin');
  const policyFile = path.join(options.app.getPath('userData'), 'remote-session-policy.json');
  const terminalPolicyFile = path.join(
    options.app.getPath('userData'),
    'remote-terminal-policy.json',
  );
  const ledgerFile = path.join(options.app.getPath('userData'), 'computer-remote-ledger.sqlite');
  const authorizedDirsFile = path.join(
    options.app.getPath('userData'),
    'remote-authorized-dirs.json',
  );
  const uploadsStoreDir = path.join(options.app.getPath('userData'), 'chat-attachments');

  let runtimePromise = null;
  let policyPromise = null;
  let authorizedDirsPromise = null;
  let closingPromise = null;
  let enabled = false;
  let writes = Promise.resolve();
  let vaultCache = null; // { host: string | null, client: string | null }
  const remoteSessionsByHost = new Map(); // hostPin -> { hostPin, hostName, sessions }
  const decisionAccess = createComputerDecisionAccess({
    runIdentity: () => options.computerAuthorityRun?.() ?? null,
    authority: (action, ...args) => {
      if (!options.computerAuthority) throw new Error('Remote authority unavailable.');
      return options.computerAuthority(action, ...args);
    },
    resolveScope: async (deviceId, appSessionId) => {
      const runtime = await getRuntime();
      const policy = await getPolicy();
      const dirs = await getAuthorizedDirs();
      if (
        !dirs ||
        !runtime.host.snapshot().enabled ||
        !policy.isSessionShared(appSessionId) ||
        !runtime.host.snapshot().devices.some((device) => device.id === deviceId)
      ) {
        throw new Error('Remote decision permission has not been granted.');
      }
      const sessions = await runtime.backend.listSessions([appSessionId]);
      const session = sessions.find((item) => item.appSessionId === appSessionId);
      if (!session?.cwd) throw new Error('Remote workspace is unavailable.');
      return resolveDecisionWorkspace({
        dirs,
        host: runtime.host,
        grants: decisionAccess.snapshot(),
        deviceId,
        cwd: session.cwd,
      });
    },
  });

  function assertLocalHostSender(sender) {
    if (sender && typeof sender.id === 'string' && sender.id.startsWith('remote:')) {
      throw new Error('This action can only be performed locally on the host computer.');
    }
  }

  function listAllRemoteSessions() {
    return [...remoteSessionsByHost.values()].map((entry) => ({
      hostPin: entry.hostPin,
      hostName: entry.hostName,
      sessions: [...entry.sessions],
    }));
  }

  function emitRemoteSessionsChanged() {
    options.sessionsChanged?.(listAllRemoteSessions());
  }

  function assertEncryptionAvailable() {
    if (
      !options.safeStorage.isEncryptionAvailable() ||
      options.safeStorage.getSelectedStorageBackend?.() === 'basic_text'
    ) {
      throw new Error(
        'Computer Remote requires the operating system secure storage. Unlock it and restart DROIDEX.',
      );
    }
  }

  async function readVaultBytes() {
    try {
      return await fs.readFile(vaultFile);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function loadVault() {
    if (vaultCache) return vaultCache;
    const bytes = await readVaultBytes();
    if (!bytes) {
      vaultCache = { host: null, client: null };
      return vaultCache;
    }
    assertEncryptionAvailable();
    const parsed = JSON.parse(options.safeStorage.decryptString(bytes));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      throw new Error(
        'Saved Computer Remote credentials could not be read. Remove remote-pairing.bin from the profile folder to start over.',
      );
    }
    vaultCache = {
      host: typeof parsed.host === 'string' ? parsed.host : null,
      client: typeof parsed.client === 'string' ? parsed.client : null,
    };
    return vaultCache;
  }

  function saveVaultSection(section, serialized) {
    const run = writes.then(async () => {
      assertEncryptionAvailable();
      const current = await loadVault();
      const next = {
        version: 1,
        host: section === 'host' ? serialized : current.host,
        client: section === 'client' ? serialized : current.client,
      };
      const encrypted = options.safeStorage.encryptString(JSON.stringify(next));
      const temporary = `${vaultFile}.${String(process.pid)}.tmp`;
      const handle = await fs.open(temporary, 'w', 0o600);
      try {
        await handle.writeFile(encrypted);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, vaultFile);
      vaultCache = { host: next.host, client: next.client };
    });
    writes = run.catch(() => {});
    return run;
  }

  async function loadModule() {
    return import(pathToFileURL(options.hostModule).href);
  }

  function getPolicy() {
    if (!policyPromise) {
      const pending = loadModule()
        .then(async (module) => {
          const policy = module.createComputerSessionPolicy({
            filePath: policyFile,
            onChanged: (state) => {
              options.policyChanged?.(state);
              void runtimePromise
                ?.then((runtime) => {
                  runtime.host.notifySessionsChanged?.();
                })
                .catch(() => {});
            },
            onSessionRevoked: (appSessionId) => {
              void runtimePromise
                ?.then((runtime) => {
                  runtime.host.revokeSessionImmediately(appSessionId);
                })
                .catch(() => {});
            },
          });
          await policy.load();
          return policy;
        })
        .catch((error) => {
          if (policyPromise === pending) policyPromise = null;
          throw error;
        });
      policyPromise = pending;
    }
    return policyPromise;
  }

  function getAuthorizedDirs() {
    if (!authorizedDirsPromise) {
      const pending = loadModule()
        .then(async (module) => {
          if (typeof module.createComputerAuthorizedDirs !== 'function') return null;
          const dirs = module.createComputerAuthorizedDirs({
            filePath: authorizedDirsFile,
            onChanged: (state) => {
              options.authorizedDirsChanged?.(state);
            },
            now: options.now,
          });
          await dirs.load();
          return dirs;
        })
        .catch((error) => {
          if (authorizedDirsPromise === pending) authorizedDirsPromise = null;
          throw error;
        });
      authorizedDirsPromise = pending;
    }
    return authorizedDirsPromise;
  }

  function combinedSnapshot(runtime) {
    const host = runtime.host.snapshot();
    const client = runtime.client.snapshot();
    return {
      ...host,
      pairedHosts: client.pairedHosts,
      outgoingPairing: client.outgoingPairing,
    };
  }

  function createDefaultTerminalBackend() {
    const manager = createTerminalManager({
      ...(options.acquireTerminalAdmission
        ? { acquireAdmission: options.acquireTerminalAdmission }
        : {}),
      ...(options.defaultTerminalCwd ? { defaultCwd: options.defaultTerminalCwd } : {}),
    });
    return {
      create: (args) =>
        manager.create({
          appSessionId: args?.appSessionId || 'computer-remote',
          cwd: args?.cwd,
          cols: args?.cols,
          rows: args?.rows,
        }),
      write: (id, data) => manager.write(id, data),
      resize: (id, cols, rows) => manager.resize(id, cols, rows),
      subscribe: (id, callback) => manager.subscribe(id, callback),
      kill: (id) => manager.kill(id),
      summary: (id) => manager.summary(id),
      closeAll: () => manager.closeAll(),
    };
  }

  function getRuntime() {
    if (!runtimePromise) {
      const pending = Promise.all([loadModule(), getPolicy(), getAuthorizedDirs(), loadVault()])
        .then(async ([module, policy, authorizedDirs, vault]) => {
          const backend = options.createBackend
            ? options.createBackend()
            : module.createSidecarSessionBackend({
                bridgeInfo: options.bridgeInfo,
                resolveRemoteDecision: (deviceId, connectionId, appSessionId, command) =>
                  decisionAccess.resolve(deviceId, connectionId, appSessionId, command),
              });
          const terminalBackend = options.createTerminalBackend
            ? options.createTerminalBackend()
            : createDefaultTerminalBackend();
          const uploadsHost =
            typeof module.createComputerUploadsHost === 'function'
              ? module.createComputerUploadsHost({
                  storeDir: uploadsStoreDir,
                  now: options.now,
                })
              : undefined;

          const runtime = { host: null, client: null, previewProxies: null, backend };
          const notify = () => {
            if (!runtime.host || !runtime.client) return;
            const snap = combinedSnapshot(runtime);
            enabled = snap.enabled;
            options.changed?.(snap);
          };

          const configuredPort = Number(process.env.DROIDEX_COMPUTER_REMOTE_PORT);
          const defaultListenPort =
            Number.isSafeInteger(configuredPort) && configuredPort >= 1 && configuredPort <= 65535
              ? configuredPort
              : null;

          runtime.host = await module.createComputerRemoteHost({
            load: async () => vault.host,
            save: (value) => saveVaultSection('host', value),
            policy,
            backend,
            revokeRemoteDevice: (deviceId) => decisionAccess.revokeDevice(deviceId),
            connectRemoteDevice: (deviceId, connectionId) =>
              decisionAccess.connect(deviceId, connectionId),
            revokeAllRemoteDecisions: () => decisionAccess.revokeAll(),
            terminalBackend,
            terminalPolicyPath: terminalPolicyFile,
            onTerminalStateChanged: (state) => options.terminalStateChanged?.(state),
            onPreviewPortsChanged: (ports) => options.hostPreviewPortsChanged?.(ports),
            ledgerPath: ledgerFile,
            promptStorage: {
              seal(text) {
                assertEncryptionAvailable();
                return options.safeStorage.encryptString(text).toString('base64');
              },
              open(text) {
                assertEncryptionAvailable();
                return options.safeStorage.decryptString(Buffer.from(text, 'base64'));
              },
            },
            ...(authorizedDirs ? { authorizedDirs } : {}),
            ...(uploadsHost ? { uploadsHost } : {}),
            changed: notify,
            defaultListenHost: options.defaultListenHost,
            defaultListenPort: options.defaultListenPort ?? defaultListenPort,
            now: options.now,
          });
          runtime.client = await module.createComputerRemoteClient({
            load: async () => vault.client,
            save: (value) => saveVaultSection('client', value),
            changed: notify,
            onSessionsChanged: (hostPin, hostName, sessions) => {
              remoteSessionsByHost.set(hostPin, { hostPin, hostName, sessions });
              emitRemoteSessionsChanged();
            },
            onHostCleared: (hostPin, reason) => {
              if (remoteSessionsByHost.delete(hostPin)) {
                emitRemoteSessionsChanged();
              }
              void runtime.previewProxies?.stopProxiesForHost(hostPin, reason).catch(() => {});
            },
            onHostOffline: (hostPin, reason) => {
              void runtime.previewProxies?.stopProxiesForHost(hostPin, reason).catch(() => {});
            },
            onSessionEvent: (hostPin, appSessionId, entry) => {
              options.sessionEvent?.({
                hostPin,
                appSessionId,
                seq: entry.seq,
                generation: entry.generation,
                event: entry.event,
              });
            },
            onSessionResync: (hostPin, appSessionId, resync) => {
              options.sessionResync?.({
                hostPin,
                appSessionId,
                generation: resync.generation,
                seq: resync.seq,
                reason: resync.reason,
              });
            },
            onSessionRevoked: (hostPin, appSessionId, reason) => {
              // Before the list without it, so the window can still name the chat.
              options.sessionRevoked?.({ hostPin, appSessionId, reason });
              const current = remoteSessionsByHost.get(hostPin);
              if (current) {
                if (reason === 'remote_disabled') {
                  remoteSessionsByHost.delete(hostPin);
                } else {
                  remoteSessionsByHost.set(hostPin, {
                    ...current,
                    sessions: current.sessions.filter(
                      (session) => session.appSessionId !== appSessionId,
                    ),
                  });
                }
                emitRemoteSessionsChanged();
              }
            },
            onTerminalOutput: (envelope) => options.terminalOutput?.(envelope),
            onTerminalExit: (envelope) => options.terminalExit?.(envelope),
            onTerminalRevoked: (envelope) => options.terminalRevoked?.(envelope),
            onPreviewPortsChanged: (hostPin, ports) => {
              void runtime.previewProxies?.syncHostPorts(hostPin, ports).catch(() => {});
              options.remotePreviewPortsChanged?.({ hostPin, ports });
            },
            onPreviewHttpHead: (hostPin, message) =>
              runtime.previewProxies?.handleHttpHead(hostPin, message),
            onPreviewHttpChunk: (hostPin, message) =>
              runtime.previewProxies?.handleHttpChunk(hostPin, message),
            onPreviewHttpEnd: (hostPin, message) =>
              runtime.previewProxies?.handleHttpEnd(hostPin, message),
            onPreviewHttpError: (hostPin, message) =>
              runtime.previewProxies?.handleHttpError(hostPin, message),
            onPreviewWsOpened: (hostPin, message) =>
              runtime.previewProxies?.handleWsOpened(hostPin, message),
            onPreviewWsFrame: (hostPin, message) =>
              runtime.previewProxies?.handleWsFrame(hostPin, message),
            onPreviewWsClosed: (hostPin, message) =>
              runtime.previewProxies?.handleWsClosed(hostPin, message),
            now: options.now,
          });
          runtime.previewProxies = createComputerPreviewProxyManager({
            transport: runtime.client,
            onProxiesChanged: (proxies) => options.previewProxiesChanged?.(proxies),
            onProxyClosed: (envelope) => options.previewProxyClosed?.(envelope),
            now: options.now,
          });
          enabled = runtime.host.snapshot().enabled;
          return runtime;
        })
        .catch((error) => {
          if (runtimePromise === pending) runtimePromise = null;
          throw error;
        });
      runtimePromise = pending;
    }
    return runtimePromise;
  }

  function registerIpc(desktopIpc) {
    const handlers = {
      'computer-remote-state': async () => combinedSnapshot(await getRuntime()),
      'computer-remote-tailscale': async () => readTailscale((await getRuntime()).host.snapshot()),
      'computer-remote-set-enabled': async (payload) => {
        const runtime = await getRuntime();
        await runtime.host.setEnabled(Boolean(payload?.enabled), {
          ...(payload?.listenHost !== undefined ? { listenHost: payload.listenHost } : {}),
          ...(payload?.listenPort !== undefined ? { listenPort: payload.listenPort } : {}),
        });
        if (payload?.enabled) decisionAccess.allowAll();
        return combinedSnapshot(runtime);
      },
      'computer-remote-create-invite': async () => {
        const runtime = await getRuntime();
        const created = await runtime.host.createInvite({
          resolveEndpoint: async (listener) => {
            const result = await readTailscale(listener);
            if (result.status !== 'connected') throw new Error(result.message);
            const { route } = result;
            if (route.status !== 'ready') {
              throw new Error(route.message ?? 'The Computer Remote listener is not ready.');
            }
            return `http://${route.address}:${route.port}`;
          },
        });
        return { invite: created.invite, state: combinedSnapshot(runtime) };
      },
      'computer-remote-decide': async (payload) => {
        const runtime = await getRuntime();
        await runtime.host.decidePairing(payload?.pendingId, Boolean(payload?.approved));
        return combinedSnapshot(runtime);
      },
      'computer-remote-revoke-device': async (payload) => {
        const runtime = await getRuntime();
        await runtime.host.revokeDevice(payload?.deviceId);
        return combinedSnapshot(runtime);
      },
      'computer-remote-pair-invite': async (payload) => {
        const runtime = await getRuntime();
        await runtime.client.pairWithInvite(payload?.invite, payload?.deviceName);
        return combinedSnapshot(runtime);
      },
      'computer-remote-cancel-pairing': async () => {
        const runtime = await getRuntime();
        runtime.client.cancelOutgoingPairing();
        return combinedSnapshot(runtime);
      },
      'computer-remote-connect-host': async (payload) => {
        const runtime = await getRuntime();
        await runtime.client.connectHost(payload?.hostPin);
        return combinedSnapshot(runtime);
      },
      'computer-remote-disconnect-host': async (payload) => {
        const runtime = await getRuntime();
        await runtime.previewProxies?.stopProxiesForHost(payload?.hostPin, 'disconnected');
        runtime.client.disconnectHost(payload?.hostPin);
        return combinedSnapshot(runtime);
      },
      'computer-remote-remove-host': async (payload) => {
        const runtime = await getRuntime();
        await runtime.previewProxies?.stopProxiesForHost(payload?.hostPin, 'removed');
        await runtime.client.removeHost(payload?.hostPin);
        return combinedSnapshot(runtime);
      },
      'computer-remote-sessions-list': async () => {
        if (!runtimePromise) return [];
        await runtimePromise.catch(() => null);
        return listAllRemoteSessions();
      },
      'computer-remote-session-history': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.loadHistory(payload?.hostPin, payload?.appSessionId, {
          ...(payload?.cursor !== undefined ? { cursor: payload.cursor } : {}),
          ...(payload?.limit !== undefined ? { limit: payload.limit } : {}),
        });
      },
      'computer-remote-session-subscribe': async (payload) => {
        const runtime = await getRuntime();
        const cursor =
          payload?.afterSeq !== undefined || payload?.generation !== undefined
            ? {
                ...(payload?.afterSeq !== undefined ? { afterSeq: payload.afterSeq } : {}),
                ...(payload?.generation !== undefined ? { generation: payload.generation } : {}),
              }
            : undefined;
        return runtime.client.subscribeSession(payload?.hostPin, payload?.appSessionId, cursor);
      },
      'computer-remote-session-unsubscribe': async (payload) => {
        if (!runtimePromise) return;
        const runtime = await runtimePromise.catch(() => null);
        runtime?.client.unsubscribeSession(payload?.hostPin, payload?.appSessionId);
      },
      'computer-remote-session-send': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.sendMessageSafe(
          payload?.hostPin,
          payload?.appSessionId,
          payload?.text,
          payload?.clientMessageId,
          undefined,
          payload?.attachmentIds,
        );
      },
      'computer-remote-session-message-status': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.queryMessageStatus(
          payload?.hostPin,
          payload?.appSessionId,
          payload?.clientMessageId,
        );
      },
      'computer-remote-host-send': async (payload) => {
        const runtime = await getRuntime();
        return runtime.host.sendHostMessage(payload?.appSessionId, payload?.text);
      },
      'computer-remote-composer-queues': async (payload) => {
        if (!runtimePromise && payload?.appSessionIds?.length === 0) return;
        (await getRuntime()).host.setComposerQueues(payload?.appSessionIds ?? []);
      },
      'computer-remote-authorized-dirs-list': async () => {
        const dirs = await getAuthorizedDirs();
        return dirs ? dirs.snapshot() : { directories: [] };
      },
      'computer-remote-authorized-dirs-add': async (payload, sender) => {
        assertLocalHostSender(sender);
        const dirs = await getAuthorizedDirs();
        if (!dirs) throw new Error('Authorized directories manager is unavailable.');
        const result = await dirs.addDirectory(payload?.path, payload?.label);
        for (const dir of result.directories) decisionAccess.allowWorkspace(dir.path);
        return result;
      },
      'computer-remote-authorized-dirs-remove': async (payload, sender) => {
        assertLocalHostSender(sender);
        const dirs = await getAuthorizedDirs();
        if (!dirs) throw new Error('Authorized directories manager is unavailable.');
        const entry = dirs
          .snapshot()
          .directories.find(
            (item) => item.id === payload?.pathOrId || item.path === payload?.pathOrId,
          );
        if (!entry) throw new Error('Choose a shared workspace from the current list.');
        await decisionAccess.revokeWorkspace(entry.path);
        return dirs.removeDirectory(entry.id);
      },
      'computer-remote-decision-access-list': async (_payload, sender) => {
        assertLocalHostSender(sender);
        return decisionAccess.snapshot();
      },
      'computer-remote-decision-workspaces': async (_payload, sender) => {
        assertLocalHostSender(sender);
        return (await getRuntime()).host.listLocalDecisionWorkspaces();
      },
      'computer-remote-decision-access-set': async (payload, sender) => {
        assertLocalHostSender(sender);
        if ((options.platform ?? process.platform) !== 'win32')
          throw new Error('Workspace approval is available only on Windows.');
        const deviceId = payload?.deviceId;
        const workspace = payload?.workspace;
        if (typeof deviceId !== 'string' || typeof workspace !== 'string')
          throw new Error('Invalid workspace permission.');
        const ticket = decisionAccess.beginWorkspaceChange(deviceId);
        if (!payload?.enabled) {
          await decisionAccess.setWorkspace(deviceId, workspace, false, ticket);
          return decisionAccess.snapshot();
        }
        const runtime = await getRuntime();
        const dirs = await getAuthorizedDirs();
        if (
          !runtime.host.snapshot().enabled ||
          !runtime.host.snapshot().devices.some((device) => device.id === deviceId) ||
          !dirs
        )
          throw new Error('Paired device or workspace unavailable.');
        const projects = await runtime.host.listLocalDecisionWorkspaces();
        if (!projects.some((project) => project.path === workspace))
          throw new Error('Workspace unavailable.');
        const checked = await dirs.assertAuthorizedDirectory(workspace);
        if (checked.resolvedPath !== workspace) throw new Error('Workspace access changed.');
        await decisionAccess.setWorkspace(deviceId, workspace, true, ticket);
        const connectionId = runtime.host.getDeviceConnectionId?.(deviceId);
        if (connectionId) await decisionAccess.connect(deviceId, connectionId);
        return decisionAccess.snapshot();
      },
      'computer-remote-projects-list': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.listProjects(payload?.hostPin, payload?.rootPath);
      },
      'computer-remote-project-branches': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.getProjectBranches(payload?.hostPin, payload?.projectPath);
      },
      'computer-remote-project-branch-checkout': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.checkoutBranch(payload?.hostPin, {
          projectPath: payload?.projectPath,
          branch: payload?.branch,
          ...(payload?.create !== undefined ? { create: Boolean(payload.create) } : {}),
          ...(payload?.base !== undefined ? { base: payload.base } : {}),
          ...(payload?.allowDirty !== undefined ? { allowDirty: Boolean(payload.allowDirty) } : {}),
        });
      },
      'computer-remote-project-worktree-create': async (payload) => {
        const runtime = await getRuntime();
        try {
          return await runtime.client.createWorktree(payload?.hostPin, {
            projectPath: payload?.projectPath,
            clientRequestId: payload?.clientRequestId,
            ...(payload?.branch !== undefined ? { branch: payload.branch } : {}),
            ...(payload?.base !== undefined ? { base: payload.base } : {}),
            ...(payload?.newBranch !== undefined ? { newBranch: Boolean(payload.newBranch) } : {}),
            ...(payload?.detached !== undefined ? { detached: Boolean(payload.detached) } : {}),
            ...(payload?.name !== undefined ? { name: payload.name } : {}),
          });
        } catch (error) {
          if (error?.code === 'worktree_unconfirmed') return { unconfirmed: true };
          if (error?.code === 'git_error') return { rejected: true };
          throw error;
        }
      },
      'computer-remote-session-create': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.createSession(payload?.hostPin, {
          clientRequestId: payload?.clientRequestId,
          cwd: payload?.cwd,
          ...(payload?.title !== undefined ? { title: payload.title } : {}),
          ...(payload?.goal !== undefined ? { goal: payload.goal } : {}),
          ...(payload?.provider !== undefined ? { provider: payload.provider } : {}),
          ...(payload?.modelId !== undefined ? { modelId: payload.modelId } : {}),
          ...(payload?.reasoningEffort !== undefined
            ? { reasoningEffort: payload.reasoningEffort }
            : {}),
          ...(payload?.interactionMode !== undefined
            ? { interactionMode: payload.interactionMode }
            : {}),
          ...(payload?.autonomy !== undefined ? { autonomy: payload.autonomy } : {}),
          ...(payload?.attachmentIds !== undefined ? { attachmentIds: payload.attachmentIds } : {}),
        });
      },
      'computer-remote-attachment-upload': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.uploadAttachment(payload?.hostPin, {
          ...(payload?.appSessionId !== undefined ? { appSessionId: payload.appSessionId } : {}),
          kind: payload?.kind,
          fileName: payload?.fileName,
          mimeType: payload?.mimeType,
          dataBase64: payload?.dataBase64,
          ...(payload?.sha256 !== undefined ? { sha256: payload.sha256 } : {}),
        });
      },
      'computer-remote-local-attachment-upload': async (payload, sender) => {
        assertLocalHostSender(sender);
        if (typeof payload?.path !== 'string' || !path.isAbsolute(payload.path)) {
          throw new Error('Attachment path is invalid.');
        }
        const handle = await fs.open(payload.path, 'r');
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size < 1 || stat.size > 10 * 1024 * 1024) {
            throw new Error('Attachment is empty, unavailable, or exceeds the size limit.');
          }
          const bytes = Buffer.alloc(stat.size);
          let offset = 0;
          while (offset < bytes.length) {
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) throw new Error('Attachment changed while reading.');
            offset += bytesRead;
          }
          if ((await handle.stat()).size !== stat.size) throw new Error('Attachment changed while reading.');
          const imageType = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png'
            : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'image/jpeg'
            : /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii')) ? 'image/gif'
            : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP' ? 'image/webp'
            : null;
          const fileName = typeof payload.name === 'string' && payload.name ? payload.name : path.basename(payload.path);
          const runtime = await getRuntime();
          return runtime.client.uploadAttachment(payload.hostPin, {
            appSessionId: payload.appSessionId,
            kind: imageType ? 'image' : 'file',
            fileName,
            mimeType: imageType ?? 'application/octet-stream',
            dataBase64: bytes.toString('base64'),
          });
        } finally {
          await handle.close();
        }
      },
      'computer-remote-approval-respond': async (payload) => {
        const runtime = await getRuntime();
        try {
          return await runtime.client.respondApproval(payload?.hostPin, {
            appSessionId: payload?.appSessionId,
            interactionRequestId: payload?.interactionRequestId,
            hostGeneration: payload?.hostGeneration,
            decision: payload?.decision,
            ...(payload?.persistRule !== undefined
              ? { persistRule: Boolean(payload.persistRule) }
              : {}),
          });
        } catch (error) {
          if (error?.code === 'decision_authorization_required')
            return { authorizationRequired: true };
          throw error;
        }
      },
      'computer-remote-question-respond': async (payload) => {
        const runtime = await getRuntime();
        try {
          return await runtime.client.respondQuestion(payload?.hostPin, {
            appSessionId: payload?.appSessionId,
            interactionRequestId: payload?.interactionRequestId,
            hostGeneration: payload?.hostGeneration,
            cancelled: Boolean(payload?.cancelled),
            answers: Array.isArray(payload?.answers) ? payload.answers : [],
          });
        } catch (error) {
          if (error?.code === 'decision_authorization_required')
            return { authorizationRequired: true };
          throw error;
        }
      },
      'computer-remote-session-stop': async (payload) => {
        const runtime = await getRuntime();
        await runtime.client.stopSession(payload?.hostPin, payload?.appSessionId);
      },
      'computer-remote-host-approval-resolve': async (payload, sender) => {
        assertLocalHostSender(sender);
        const runtime = await getRuntime();
        return runtime.host.resolveApprovalLocal({
          appSessionId: payload?.appSessionId,
          interactionRequestId: payload?.interactionRequestId,
          decision: payload?.decision,
          ...(payload?.actorName !== undefined ? { actorName: payload.actorName } : {}),
        });
      },
      'computer-remote-host-question-resolve': async (payload, sender) => {
        assertLocalHostSender(sender);
        const runtime = await getRuntime();
        return runtime.host.resolveQuestionLocal({
          appSessionId: payload?.appSessionId,
          interactionRequestId: payload?.interactionRequestId,
          cancelled: Boolean(payload?.cancelled),
          answers: Array.isArray(payload?.answers) ? payload.answers : [],
          ...(payload?.actorName !== undefined ? { actorName: payload.actorName } : {}),
        });
      },
      'computer-remote-policy-get': async () => (await getPolicy()).snapshot(),
      'computer-remote-session-set': async (payload) => {
        if (!payload?.enabled) await decisionAccess.revokeSession(payload?.appSessionId);
        const result = await (
          await getPolicy()
        ).setSessionShared(payload?.appSessionId, Boolean(payload?.enabled));
        if (payload?.enabled) decisionAccess.allowSession(payload?.appSessionId);
        return result;
      },
      'computer-remote-terminal-state': async () =>
        (await getRuntime()).host.getRemoteTerminalState(),
      'computer-remote-terminal-set-enabled': async (payload) =>
        (await getRuntime()).host.setRemoteTerminalEnabled(payload),
      'computer-remote-terminal-list': async (payload) =>
        (await getRuntime()).client.listRemoteTerminals(payload?.hostPin),
      'computer-remote-terminal-open': async (payload) =>
        (await getRuntime()).client.openRemoteTerminal(payload?.hostPin, {
          ...(payload?.cwd !== undefined ? { cwd: payload.cwd } : {}),
          ...(payload?.cols !== undefined ? { cols: payload.cols } : {}),
          ...(payload?.rows !== undefined ? { rows: payload.rows } : {}),
        }),
      'computer-remote-terminal-subscribe': async (payload) =>
        (await getRuntime()).client.subscribeRemoteTerminal(
          payload?.hostPin,
          payload?.terminalId,
          payload?.afterSeq,
        ),
      'computer-remote-terminal-unsubscribe': async (payload) => {
        if (!runtimePromise) return;
        const runtime = await runtimePromise.catch(() => null);
        runtime?.client.unsubscribeRemoteTerminal(payload?.hostPin, payload?.terminalId);
      },
      'computer-remote-terminal-input': async (payload) =>
        (await getRuntime()).client.sendRemoteTerminalInput(
          payload?.hostPin,
          payload?.terminalId,
          payload?.data,
        ),
      'computer-remote-terminal-resize': async (payload) =>
        (await getRuntime()).client.resizeRemoteTerminal(
          payload?.hostPin,
          payload?.terminalId,
          payload?.cols,
          payload?.rows,
        ),
      'computer-remote-terminal-close': async (payload) =>
        (await getRuntime()).client.closeRemoteTerminal(payload?.hostPin, payload?.terminalId),
      'computer-remote-preview-ports-list': async () =>
        (await getRuntime()).host.listPreviewPorts(),
      'computer-remote-preview-register-port': async (payload) =>
        (await getRuntime()).host.registerPreviewPort(payload),
      'computer-remote-preview-unregister-port': async (payload) =>
        (await getRuntime()).host.unregisterPreviewPort(payload?.port),
      'computer-remote-preview-host-ports': async (payload) =>
        (await getRuntime()).client.listRemotePreviewPorts(payload?.hostPin),
      'computer-remote-preview-start': async (payload) =>
        (await getRuntime()).previewProxies.startProxy(payload),
      'computer-remote-preview-stop': async (payload) => {
        if (!runtimePromise) return false;
        const runtime = await runtimePromise.catch(() => null);
        return (await runtime?.previewProxies?.stopProxy(payload?.proxyId)) ?? false;
      },
      'computer-remote-preview-list': async () => {
        if (!runtimePromise) return [];
        const runtime = await runtimePromise.catch(() => null);
        return runtime?.previewProxies?.listProxies() ?? [];
      },
    };
    for (const [channel, handler] of Object.entries(handlers)) {
      desktopIpc.handle(channel, handler);
    }
  }

  return {
    registerIpc,
    isEnabled: () => enabled,
    getRuntime,
    getPolicy,
    getAuthorizedDirs,
    handleSidecarMessage(message) {
      if (message?.type !== 'remote.sessionCreated') return false;
      if (typeof message.appSessionId === 'string' && message.appSessionId) {
        void getPolicy()
          .then((policy) => policy.onSessionCreated(message.appSessionId))
          .catch(() => {});
      }
      return true;
    },
    async resume() {
      try {
        await fs.access(vaultFile);
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
      const runtime = await getRuntime();
      try {
        await runtime.host.resume();
      } finally {
        await runtime.client.resumeHosts();
      }
      const snap = combinedSnapshot(runtime);
      enabled = snap.enabled;
      options.changed?.(snap);
    },
    async notifyHostOffline(reason, notifyOptions) {
      const current = runtimePromise;
      if (!current) return;
      const runtime = await current.catch(() => null);
      if (runtime) await runtime.host.notifyOffline?.(reason, notifyOptions);
    },
    async notifyHostOnline() {
      const current = runtimePromise;
      if (!current) return;
      const runtime = await current.catch(() => null);
      if (runtime) await runtime.host.notifyOnline?.();
    },
    async close(closeOptions) {
      if (closingPromise) return closingPromise;
      closingPromise = (async () => {
        const current = runtimePromise;
        runtimePromise = null;
        enabled = false;
        if (current) {
          const runtime = await current.catch(() => null);
          if (runtime) {
            await runtime.previewProxies?.close();
            await runtime.host.close(closeOptions);
            await runtime.client.close();
          }
        }
        const policy = policyPromise ? await policyPromise.catch(() => null) : null;
        policyPromise = null;
        if (policy) await policy.flush();
        const dirs = authorizedDirsPromise ? await authorizedDirsPromise.catch(() => null) : null;
        authorizedDirsPromise = null;
        if (dirs) await dirs.flush();
        await writes;
      })().finally(() => {
        closingPromise = null;
      });
      return closingPromise;
    },
  };
}

module.exports = { createComputerRemote };
