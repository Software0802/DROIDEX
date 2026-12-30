const { archiveUrl, validChannel, readRelease } = require('./updateChannel.cjs');

// Owns the app update from finding a release to restarting into it. The renderer
// only shows this state, so reloading the window never loses a download.
//
// status: disabled | idle | available | downloading | preparing | ready | restarting | failed
function createAppUpdater(options) {
  const platform = options.platform || process.platform;
  const fetchText = options.fetchText || defaultFetchText;
  const current = options.app.getVersion();
  const arch = options.arch || process.arch;
  const { sparkleFeedUrl, sparklePublicKey } = options;
  const enabled =
    options.app.isPackaged &&
    platform === 'darwin' &&
    validChannel(sparkleFeedUrl, sparklePublicKey, arch);
  let state = { status: enabled ? 'idle' : 'disabled', current, version: current };
  let checking = null;
  let restarting = null;

  function setState(next) {
    state = { current, version: state.version, notes: state.notes, ...next };
    options.onState(state);
  }

  function isInProgress() {
    return ['downloading', 'preparing', 'ready', 'restarting'].includes(state.status);
  }

  // Manual and automatic requests share one result. Only the user starts a download.
  function check(automatic = false) {
    if (!enabled) return Promise.resolve('disabled');
    if (automatic && options.isPrivacyModeEnabled()) return Promise.resolve('failed');
    checking ??= lookForRelease().finally(() => {
      checking = null;
    });
    return checking;
  }

  // A check that fails leaves the state alone: losing the network must not take
  // back a release already found.
  async function lookForRelease() {
    if (isInProgress()) return 'found';
    let latest;
    try {
      const text = await fetchText(sparkleFeedUrl);
      if (isInProgress()) return 'found';
      if (text === null) {
        setState({ status: 'idle', version: current, notes: undefined });
        return 'unpublished';
      }
      latest = readRelease(text, sparklePublicKey, arch);
    } catch (error) {
      options.logError('Could not check for a new version', error);
      return 'failed';
    }
    if (compareSemverParts(latest.version, current) <= 0) {
      setState({ status: 'idle', version: current, notes: undefined });
      return 'current';
    }
    if (
      state.status !== 'available' ||
      latest.version !== state.version ||
      latest.notes !== state.notes
    ) {
      setState({ status: 'available', ...latest });
    }
    return 'found';
  }

  async function download() {
    if (state.status !== 'available' && state.status !== 'failed') return;
    const offer = state;
    const result = await check();
    if (result === 'failed' && state === offer) {
      setState({ status: 'failed', error: 'Could not reach or verify the update feed.' });
    }
    if (result !== 'found' || state.status !== 'available') return result;
    if (state.version !== offer.version || state.notes !== offer.notes) return result;
    setState({ status: 'downloading', percent: 0 });
    try {
      options.sparkleUpdater().download(offer.version, archiveUrl(offer.version, arch), onProgress);
    } catch (error) {
      onProgress('failed', error.message);
    }
  }

  function onProgress(event, detail) {
    if (!isInProgress()) return;
    switch (event) {
      // Sparkle saw a different item. Only the signed feed can supply a new offer.
      case 'changed':
        setState({ status: 'failed', error: 'The update changed. Check for updates again.' });
        return check();
      case 'downloading':
        setState({ status: 'downloading', percent: detail });
        break;
      case 'preparing':
      case 'ready':
        setState({ status: event });
        break;
      case 'failed':
        options.logError('Could not update', new Error(detail));
        setState({ status: 'failed', error: detail });
        break;
      case 'dismissed':
        setState({ status: 'available' });
        break;
    }
  }

  // Pressing again while the question is on its way does not ask it twice.
  function restart() {
    restarting ??= confirmAndInstall().finally(() => {
      restarting = null;
    });
    return restarting;
  }

  // Installing makes the app quit, and the quit saves and stops everything.
  async function confirmAndInstall() {
    const ready = state;
    if (ready.status !== 'ready' || !(await options.confirmRestart()) || ready !== state) return;
    setState({ status: 'restarting' });
    try {
      options.sparkleUpdater().install();
    } catch (error) {
      onProgress('failed', error.message);
    }
  }

  // The menu item answers in a dialog: the sidebar can be closed when it is used.
  async function checkFromMenu() {
    await showMenuResult(await check());
  }

  async function showMenuResult(result, changed = false) {
    const release = `${options.app.getName()} ${state.version}`;
    const offer = state;
    if (result === 'disabled') {
      await options.ask({ message: 'Updates are not configured for this build.' });
    } else if (result === 'unpublished') {
      await options.ask({ message: 'No update feed is published for this build yet.' });
    } else if (result === 'failed') {
      await options.ask({
        message: 'Could not check for updates',
        detail: 'Could not reach or verify the update feed. Try again later.',
      });
    } else if (result === 'current') {
      await options.ask({
        message: `${options.app.getName()} is up to date`,
        detail: `You have the newest version, ${current}.`,
      });
    } else if (state.status === 'ready') {
      const isConfirmed = await options.ask({
        message: `${release} is ready`,
        detail: `Restart ${options.app.getName()} to start using it.`,
        action: 'Restart to Update',
      });
      if (isConfirmed && offer === state) await restart();
    } else if (isInProgress()) {
      await options.ask({
        message: `${release} is on its way`,
        detail: 'You can follow it at the bottom of the sidebar.',
      });
    } else {
      const isConfirmed = await options.ask({
        message: `${release} is available`,
        detail: [
          changed ? 'The update changed. Review it before downloading.' : `You have ${current}.`,
          state.notes,
          'The update will install when you restart or quit.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        action: 'Download update',
      });
      if (!isConfirmed || isInProgress()) return;
      const recheck = offer === state ? await download() : await check();
      if (recheck && !isInProgress()) await showMenuResult(recheck, true);
    }
  }

  function registerIpc(desktopIpc) {
    desktopIpc.handle('app-update-get', () => state);
    desktopIpc.handle('app-update-check', (automatic) => check(automatic === true));
    desktopIpc.handle('app-update-download', async (version) => {
      if (version === state.version) await download();
    });
    desktopIpc.handle('app-update-restart', restart);
  }

  return {
    registerIpc,
    check,
    checkFromMenu,
    download,
    restart,
    state: () => state,
  };
}

async function defaultFetchText(url) {
  if (!url) throw new Error('Sparkle feed URL is missing.');
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Sparkle appcast returned HTTP ${response.status}.`);
  return readBoundedText(response);
}

async function readBoundedText(response, maxBytes = 256 * 1024) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let byteLength = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    byteLength += value.byteLength;
    if (byteLength > maxBytes) {
      await reader.cancel();
      throw new Error('Sparkle appcast exceeds the size limit.');
    }
    text += decoder.decode(value, { stream: true });
  }
}

function compareSemverParts(a, b) {
  const left = String(a).match(/\d+/g)?.map(Number) ?? [];
  const right = String(b).match(/\d+/g)?.map(Number) ?? [];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

module.exports = { createAppUpdater, compareSemverParts, readBoundedText };
