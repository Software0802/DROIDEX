// Owns the download and recognizer lifetimes independently of any chat.
function createDictationService({ model, recognizer, settings, mic, notify }) {
  let download = null;
  let progress = null;
  let error = null;
  let generation = 0;
  let deleting = false;
  const requests = new Map();

  async function modelStatus() {
    const version = generation;
    const [installed, hasData] = deleting
      ? [false, false]
      : await Promise.all([model.ready(), model.hasData()]);
    return {
      installed: installed && version === generation && !deleting,
      hasData: hasData && version === generation && !deleting,
      downloading: download !== null,
      progress,
      error,
    };
  }

  function downloadModel() {
    if (deleting) return Promise.reject(new Error('Model deletion is in progress.'));
    if (download) return download;
    error = null;
    progress = null;
    let cancelled = false;
    const job = {
      cancel: () => {
        cancelled = true;
      },
    };
    currentJob = job;
    download = model
      .download()
      .catch((cause) => {
        if (!cancelled) error = cause instanceof Error ? cause.message : String(cause);
        throw cause;
      })
      .finally(() => {
        download = null;
        currentJob = null;
        notify('status');
      });
    notify('status');
    return download;
  }
  let currentJob = null;

  async function cancelDownload() {
    currentJob?.cancel();
    await model.cancel();
  }

  async function deleteModel() {
    if (deleting) throw new Error('Model deletion is in progress.');
    deleting = true;
    generation++;
    for (const controller of requests.values()) controller.abort();
    recognizer.stop();
    currentJob?.cancel();
    error = null;
    progress = null;
    notify('status');
    try {
      await model.remove();
    } finally {
      deleting = false;
      notify('status');
    }
  }

  async function transcribe(id, samples, sampleRate) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))
      throw new Error('Invalid voice input request.');
    if (!(samples instanceof Float32Array) || sampleRate !== 16000 || samples.length > 27 * 16000)
      throw new Error('Invalid voice input audio.');
    if (requests.has(id)) throw new Error('Voice input request already exists.');
    if (samples.length < 6400) return { text: '', tokens: [], timestamps: [] };
    let audible = false;
    for (let start = 0; start < samples.length; start += 1600) {
      const end = Math.min(start + 1600, samples.length);
      let energy = 0;
      for (let i = start; i < end; i++) {
        const sample = samples[i];
        if (!Number.isFinite(sample)) throw new Error('Invalid voice input audio.');
        energy += sample * sample;
      }
      if (Math.sqrt(energy / (end - start)) >= 0.006) audible = true;
    }
    if (!audible) return { text: '', tokens: [], timestamps: [] };
    if (deleting) throw new Error('Model deletion is in progress.');
    const controller = new AbortController();
    requests.set(id, controller);
    const version = generation;
    try {
      const installed = await model.ready();
      if (controller.signal.aborted || version !== generation || deleting)
        throw new Error('Voice input was cancelled.');
      if (!installed) throw new Error('Download the voice model before using voice input.');
      return await recognizer.transcribe(samples, sampleRate, controller.signal);
    } finally {
      if (requests.get(id) === controller) requests.delete(id);
    }
  }

  return {
    getSettings: settings.get,
    setSettings: settings.set,
    modelStatus,
    downloadModel,
    cancelDownload,
    deleteModel,
    onProgress(value) {
      progress = value;
      notify('progress', value);
    },
    microphoneStatus: mic.status,
    openMicrophoneSettings: mic.openSettings,
    transcribe,
    cancelTranscription(id) {
      requests.get(id)?.abort();
    },
    stop() {
      generation++;
      for (const controller of requests.values()) controller.abort();
      recognizer.stop();
      currentJob?.cancel();
      return model.cancel();
    },
  };
}

module.exports = { createDictationService };
