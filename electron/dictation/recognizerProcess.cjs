// The recognizer runs separately so a native crash cannot take down the app.
function createRecognizerProcess({ fork, entry, args = [] }) {
  let current = null;
  let nextId = 0;

  function start() {
    const child = fork(entry, args, { serviceName: 'DROIDEX Dictation', stdio: 'ignore' });
    const pending = new Map();
    const instance = { child, pending };
    current = instance;

    // Electron follows fatal utility-process errors with an exit event.
    child.on('error', () => {});
    child.on('message', (message) => {
      if (!message || message.type !== 'result') return;
      const call = pending.get(message.id);
      if (!call) return;
      pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error));
      else call.resolve(message.result);
    });
    child.once('exit', () => {
      if (current === instance) current = null;
      for (const call of pending.values()) call.reject(new Error('The speech recognizer stopped.'));
      pending.clear();
    });
    return instance;
  }

  function stop(instance) {
    if (current !== instance) return;
    current = null;
    for (const call of instance.pending.values())
      call.reject(new Error('Speech recognition was cancelled.'));
    instance.pending.clear();
    instance.child.kill();
  }

  return {
    transcribe(samples, sampleRate, signal) {
      if (signal?.aborted) return Promise.reject(new Error('Speech recognition was cancelled.'));
      const instance = current || start();
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const abort = () => stop(instance);
        const cleanup = () => signal?.removeEventListener('abort', abort);
        instance.pending.set(id, {
          resolve: (value) => {
            cleanup();
            resolve(value);
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
        });
        signal?.addEventListener('abort', abort, { once: true });
        try {
          instance.child.postMessage({ type: 'transcribe', id, samples, sampleRate });
        } catch (error) {
          instance.pending.delete(id);
          cleanup();
          reject(error);
        }
      });
    },
    stop() {
      if (current) stop(current);
    },
  };
}

module.exports = { createRecognizerProcess };
