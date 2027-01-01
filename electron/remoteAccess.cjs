const { truncateSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { canDefer, rememberIdle } = require('./credentialStartup.cjs');
const { createKeepAwake } = require('./keepAwake.cjs');

function createRemoteAccess(options) {
  let hostPromise = null;
  let failed = false;
  const keepAwake = createKeepAwake(options.powerSaveBlocker);
  let enabled = false;
  let writes = Promise.resolve();
  const filename = path.join(options.app.getPath('userData'), 'remote-access.bin');

  function encryptionAvailable() {
    if (
      !options.safeStorage.isEncryptionAvailable() ||
      options.safeStorage.getSelectedStorageBackend?.() === 'basic_text'
    ) {
      throw new Error(
        'Remote access requires the operating system keychain. Unlock it and restart Droidex.',
      );
    }
  }

  // A reset keeps the pairing link. Only the relay knows whether the profile is public.
  let idleBytes = null;
  let needsProfileCheck = false;
  // A first publication can reach the relay after its reply is lost, so once one
  // is sent only a revoke, not an empty lookup, settles that no profile is public.
  let firstPublicationSent = false;
  let publicationRevision = 0;

  async function recordUsage(bytes, state) {
    idleBytes = state.enabled === false ? bytes : null;
    if (!state.pairingUrl) needsProfileCheck = false;
    if (idleBytes) await rememberIdle(filename, idleBytes, needsProfileCheck);
  }

  async function recordPublication(published) {
    if (needsProfileCheck === published) return;
    needsProfileCheck = published;
    if (published) {
      // The saved "no profile" hint is void now, even if the write below fails
      // or the app exits first. An empty hint reads as unknown.
      try {
        truncateSync(`${filename}.idle`);
      } catch {
        // Usually there is no hint yet.
      }
    }
    // Publishing and revoking do not save the Remote settings.
    writes = writes.then(() => {
      if (idleBytes) return rememberIdle(filename, idleBytes, needsProfileCheck);
    });
    await writes;
  }

  async function readBytes() {
    try {
      return await fs.readFile(filename);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  function save(value, state) {
    const run = writes.then(async () => {
      encryptionAvailable();
      const temporary = `${filename}.tmp`;
      const bytes = options.safeStorage.encryptString(value);
      await fs.writeFile(temporary, bytes, { mode: 0o600 });
      await fs.rename(temporary, filename);
      await recordUsage(bytes, state);
    });
    writes = run.catch(() => {});
    return run;
  }

  function host() {
    if (!hostPromise) {
      const pending = import(pathToFileURL(options.hostModule).href)
        .then(async (module) => {
          let stored;
          const remoteHost = await module.createRemoteHost({
            async load() {
              stored = await readBytes();
              if (!stored) return null;
              encryptionAvailable();
              return options.safeStorage.decryptString(stored);
            },
            save: (value) => save(value, remoteHost.snapshot()),
            keepAwake,
            bridgeInfo: options.bridgeInfo,
            desktop: options.desktop,
            changed: (state) => {
              enabled = state.enabled;
              options.changed(state);
            },
            defaults: {
              relayUrl:
                process.env.DROIDEX_REMOTE_RELAY_URL ||
                'wss://droidex-relay.mdanas7869292.workers.dev',
              clientUrl: process.env.DROIDEX_REMOTE_CLIENT_URL || 'https://droidex.vercel.app',
            },
          });
          if (stored) {
            const state = remoteHost.snapshot();
            // Older installs may already have a public profile. Keep checking
            // until the relay confirms its absence for this saved identity.
            needsProfileCheck = !!state.pairingUrl && !(await canDefer(filename, true));
            await recordUsage(stored, state);
            if (state.enabled === false) options.changed(state);
          }
          return remoteHost;
        })
        .catch((error) => {
          failed = true;
          if (hostPromise === pending) hostPromise = null;
          throw error;
        });
      hostPromise = pending;
    }
    return hostPromise;
  }

  async function backgroundHost(forPublication = false) {
    if (!hostPromise && options.isPrivacyModeEnabled()) {
      const deferred = await canDefer(filename, forPublication);
      if (!hostPromise && (failed || deferred)) return null;
    }
    return host();
  }

  function registerIpc(desktopIpc) {
    const handlers = {
      'remote-state': async (reason) => {
        const current = reason ? await backgroundHost(reason === 'publication') : await host();
        if (!current) return null;
        // An explicit retry can restore a connection missed at launch.
        if (failed) {
          failed = false;
          current.resume();
        }
        return current.snapshot();
      },
      'remote-configure': async (patch) => (await host()).configure(patch),
      'remote-setup': async () => (await host()).setup(),
      'remote-confirm': async (code) => (await host()).confirm(code),
      'remote-decide': async (value) => (await host()).decide(value?.id, value?.approved),
      'remote-revoke': async (id) => (await host()).revoke(id),
      'remote-reset': async () => (await host()).reset(),
      'profile-public-get': async () => {
        const current = await host();
        const revision = publicationRevision;
        const profile = await current.getPublishedProfile();
        if (revision === publicationRevision && (profile || !firstPublicationSent))
          await recordPublication(profile !== null);
        return profile;
      },
      'profile-public-publish': async (value) => {
        const current = await host();
        if (value?.currentPayload !== null)
          return current.publishPublicProfile(value?.currentPayload, value?.payload);
        firstPublicationSent = true;
        publicationRevision++;
        // Not awaited first: later changes must stay behind this one in the host.
        const recorded = recordPublication(true);
        try {
          return await current.publishPublicProfile(null, value.payload);
        } finally {
          await recorded;
        }
      },
      'profile-public-revoke': async (payload) => {
        const current = await host();
        const revision = publicationRevision;
        await current.revokePublicProfile(payload);
        // A first publication sent since then is still open.
        if (revision !== publicationRevision) return;
        firstPublicationSent = false;
        publicationRevision++;
        await recordPublication(false);
      },
      'remote-qr': qrDataUrl,
    };
    for (const [channel, handler] of Object.entries(handlers)) desktopIpc.handle(channel, handler);
  }

  return {
    registerIpc,
    isEnabled: () => enabled,
    notifyDevices(appSessionId) {
      if (enabled) void host().then((remoteHost) => remoteHost.notifyDevices(appSessionId));
    },
    reconnect() {
      if (enabled) void host().then((remoteHost) => remoteHost.reconnect());
    },
    async resume() {
      try {
        await fs.access(filename);
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
      const current = await backgroundHost();
      if (!current) return;
      failed = false;
      current.resume();
    },
    async close() {
      const current = hostPromise;
      if (current) {
        const remoteHost = await current.catch(() => null);
        if (remoteHost) await remoteHost.close();
      }
      keepAwake(false);
      await writes;
    },
  };
}

function qrDataUrl(value) {
  if (typeof value !== 'string' || value.length > 1000 || !/^[\x20-\x7E]+$/.test(value))
    throw new Error('Invalid pairing code');
  const QRCode = require('./vendor/QRCode');
  const code = new QRCode(0, 1);
  code.addData(value);
  code.make();
  const size = code.getModuleCount();
  let pixels = '';
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (code.isDark(y, x)) pixels += `M${x + 4} ${y + 4}h1v1h-1z`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size + 8} ${size + 8}" shape-rendering="crispEdges"><path fill="white" d="M0 0h${size + 8}v${size + 8}H0z"/><path fill="black" d="${pixels}"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

module.exports = { createRemoteAccess };
