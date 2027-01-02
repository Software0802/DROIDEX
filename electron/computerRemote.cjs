const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function createComputerRemote(options) {
  const vaultFile = path.join(options.app.getPath('userData'), 'remote-pairing.bin');
  const policyFile = path.join(options.app.getPath('userData'), 'remote-session-policy.json');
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

  function getRuntime() {
    if (!runtimePromise) {
      const pending = Promise.all([loadModule(), getPolicy(), getAuthorizedDirs(), loadVault()])
        .then(async ([module, policy, authorizedDirs, vault]) => {
          const backend = options.createBackend
            ? options.createBackend()
            : module.createSidecarSessionBackend({ bridgeInfo: options.bridgeInfo });
          const uploadsHost =
            typeof module.createComputerUploadsHost === 'function'
              ? module.createComputerUploadsHost({
                  storeDir: uploadsStoreDir,
                  now: options.now,
                })
              : undefined;

          const runtime = { host: null, client: null };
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
            onHostCleared: (hostPin) => {
              if (remoteSessionsByHost.delete(hostPin)) {
                emitRemoteSessionsChanged();
              }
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
            onSessionRevoked: (hostPin, appSessionId, reason) => {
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
              options.sessionRevoked?.({ hostPin, appSessionId, reason });
            },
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
      'computer-remote-set-enabled': async (payload) => {
        const runtime = await getRuntime();
        await runtime.host.setEnabled(Boolean(payload?.enabled), {
          ...(payload?.endpointUrl !== undefined ? { endpointUrl: payload.endpointUrl } : {}),
          ...(payload?.listenHost !== undefined ? { listenHost: payload.listenHost } : {}),
          ...(payload?.listenPort !== undefined ? { listenPort: payload.listenPort } : {}),
        });
        return combinedSnapshot(runtime);
      },
      'computer-remote-configure': async (payload) => {
        const runtime = await getRuntime();
        await runtime.host.configure({
          ...(payload?.endpointUrl !== undefined ? { endpointUrl: payload.endpointUrl } : {}),
          ...(payload?.hostName !== undefined ? { hostName: payload.hostName } : {}),
        });
        return combinedSnapshot(runtime);
      },
      'computer-remote-create-invite': async (payload) => {
        const runtime = await getRuntime();
        const created = await runtime.host.createInvite(
          payload?.endpointUrl !== undefined ? { endpointUrl: payload.endpointUrl } : undefined,
        );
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
        runtime.client.disconnectHost(payload?.hostPin);
        return combinedSnapshot(runtime);
      },
      'computer-remote-remove-host': async (payload) => {
        const runtime = await getRuntime();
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
        return runtime.client.subscribeSession(
          payload?.hostPin,
          payload?.appSessionId,
          payload?.afterSeq,
        );
      },
      'computer-remote-session-unsubscribe': async (payload) => {
        if (!runtimePromise) return;
        const runtime = await runtimePromise.catch(() => null);
        runtime?.client.unsubscribeSession(payload?.hostPin, payload?.appSessionId);
      },
      'computer-remote-session-send': async (payload) => {
        const runtime = await getRuntime();
        await runtime.client.sendMessage(
          payload?.hostPin,
          payload?.appSessionId,
          payload?.text,
          payload?.clientMessageId,
          payload?.attachmentIds,
        );
      },
      'computer-remote-authorized-dirs-list': async () => {
        const dirs = await getAuthorizedDirs();
        return dirs ? dirs.snapshot() : { directories: [] };
      },
      'computer-remote-authorized-dirs-add': async (payload, sender) => {
        assertLocalHostSender(sender);
        const dirs = await getAuthorizedDirs();
        if (!dirs) throw new Error('Authorized directories manager is unavailable.');
        return dirs.addDirectory(payload?.path, payload?.label);
      },
      'computer-remote-authorized-dirs-remove': async (payload, sender) => {
        assertLocalHostSender(sender);
        const dirs = await getAuthorizedDirs();
        if (!dirs) throw new Error('Authorized directories manager is unavailable.');
        return dirs.removeDirectory(payload?.pathOrId);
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
        return runtime.client.createWorktree(payload?.hostPin, {
          projectPath: payload?.projectPath,
          ...(payload?.branch !== undefined ? { branch: payload.branch } : {}),
          ...(payload?.base !== undefined ? { base: payload.base } : {}),
          ...(payload?.newBranch !== undefined ? { newBranch: Boolean(payload.newBranch) } : {}),
          ...(payload?.detached !== undefined ? { detached: Boolean(payload.detached) } : {}),
          ...(payload?.name !== undefined ? { name: payload.name } : {}),
        });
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
      'computer-remote-approval-respond': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.respondApproval(payload?.hostPin, {
          appSessionId: payload?.appSessionId,
          interactionRequestId: payload?.interactionRequestId,
          hostGeneration: payload?.hostGeneration,
          decision: payload?.decision,
          ...(payload?.persistRule !== undefined
            ? { persistRule: Boolean(payload.persistRule) }
            : {}),
        });
      },
      'computer-remote-question-respond': async (payload) => {
        const runtime = await getRuntime();
        return runtime.client.respondQuestion(payload?.hostPin, {
          appSessionId: payload?.appSessionId,
          interactionRequestId: payload?.interactionRequestId,
          hostGeneration: payload?.hostGeneration,
          cancelled: Boolean(payload?.cancelled),
          answers: Array.isArray(payload?.answers) ? payload.answers : [],
        });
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
      'computer-remote-session-set': async (payload) =>
        (await getPolicy()).setSessionShared(payload?.appSessionId, Boolean(payload?.enabled)),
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
      await runtime.host.resume();
      await runtime.client.resumeHosts();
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
