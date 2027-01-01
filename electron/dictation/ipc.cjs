const path = require('node:path');
const { utilityProcess } = require('electron');
const { createModelDownload } = require('./modelDownload.cjs');
const { createRecognizerProcess } = require('./recognizerProcess.cjs');
const { createDictationSettings } = require('./settings.cjs');
const { createMicAccess } = require('./micAccess.cjs');
const { createDictationService } = require('./service.cjs');
const { files } = require('./model.cjs');

function registerDictationIpc({
  ipcMain,
  assertRenderer,
  userDataPath,
  systemPreferences,
  shell,
  notify,
}) {
  const directory = path.join(userDataPath, 'voice-input-model');
  let service;
  const model = createModelDownload({
    directory,
    files,
    onProgress: (progress) => service.onProgress(progress),
  });
  service = createDictationService({
    model,
    recognizer: createRecognizerProcess({
      fork: utilityProcess.fork,
      entry: path.join(__dirname, '..', 'dictationRecognizer.cjs'),
      args: [directory],
    }),
    settings: createDictationSettings(userDataPath),
    mic: createMicAccess({ systemPreferences, shell }),
    notify,
  });
  const handlers = {
    'dictation-settings-get': () => service.getSettings(),
    'dictation-settings-set': (payload) => service.setSettings(payload),
    'dictation-model-status': () => service.modelStatus(),
    'dictation-model-download': () => service.downloadModel(),
    'dictation-model-cancel': () => service.cancelDownload(),
    'dictation-model-delete': () => service.deleteModel(),
    'dictation-microphone-status': () => service.microphoneStatus(),
    'dictation-microphone-settings': () => service.openMicrophoneSettings(),
    'dictation-transcribe': (payload) =>
      service.transcribe(payload?.requestId, payload?.samples, payload?.sampleRate),
    'dictation-cancel-transcription': (payload) => service.cancelTranscription(payload?.requestId),
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, payload) => {
      assertRenderer(event);
      return handler(payload);
    });
  }
  return service;
}

module.exports = { registerDictationIpc };
