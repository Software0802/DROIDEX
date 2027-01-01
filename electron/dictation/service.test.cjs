const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDictationService } = require('./service.cjs');
const id = '11111111-1111-4111-8111-111111111111';
const audio = new Float32Array(8000).fill(0.1);

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function setup({ model: overrides = {}, recognizer: recognizerOverrides = {} } = {}) {
  const model = {
    ready: async () => true,
    hasData: async () => true,
    download: async () => {},
    cancel: async () => {},
    remove: async () => {},
    ...overrides,
  };
  const recognizer = { transcribe: async () => 'word', stop() {}, ...recognizerOverrides };
  return createDictationService({ model, recognizer, settings: {}, mic: {}, notify() {} });
}

test('short or silent audio never reaches the recognizer', async () => {
  const service = setup({
    recognizer: {
      transcribe() {
        assert.fail('must not recognize silence');
      },
    },
  });
  assert.deepEqual(await service.transcribe(id, new Float32Array(1000).fill(0.2), 16000), {
    text: '',
    tokens: [],
    timestamps: [],
  });
  assert.deepEqual(await service.transcribe(id, new Float32Array(16000), 16000), {
    text: '',
    tokens: [],
    timestamps: [],
  });
});

test('a partial model is reported so it can be removed or resumed', async () => {
  const service = setup({ model: { ready: async () => false, hasData: async () => true } });
  assert.deepEqual(await service.modelStatus(), {
    installed: false,
    hasData: true,
    downloading: false,
    progress: null,
    error: null,
  });
});

test('rejects oversized audio before it can reach the native model', async () => {
  const service = setup({
    recognizer: {
      transcribe() {
        assert.fail('oversized audio');
      },
    },
  });
  await assert.rejects(service.transcribe(id, new Float32Array(27 * 16000 + 1), 16000), /Invalid/);
});

test('a quiet phrase in a long silent clip still reaches the recognizer', async () => {
  const samples = new Float32Array(25 * 16000);
  samples.fill(0.02, 10 * 16000, 11 * 16000);
  let received = false;
  const service = setup({
    recognizer: {
      async transcribe() {
        received = true;
        return { text: 'hello', tokens: [], timestamps: [] };
      },
    },
  });
  await service.transcribe(id, samples, 16000);
  assert.equal(received, true);
});

test('cancel before model validation finishes never starts recognition', async () => {
  const ready = deferred();
  const service = setup({
    model: { ready: () => ready.promise },
    recognizer: {
      transcribe() {
        assert.fail('stale request');
      },
    },
  });
  const pending = service.transcribe(id, audio, 16000);
  service.cancelTranscription(id);
  ready.resolve(true);
  await assert.rejects(pending, /cancelled/);
});

test('deleting the model invalidates work before awaiting removal', async () => {
  const ready = deferred();
  const remove = deferred();
  const service = setup({
    model: { ready: () => ready.promise, remove: () => remove.promise },
    recognizer: {
      transcribe() {
        assert.fail('stale request');
      },
    },
  });
  const pending = service.transcribe(id, audio, 16000);
  const deleting = service.deleteModel();
  ready.resolve(true);
  await assert.rejects(pending, /cancelled/);
  await assert.rejects(service.transcribe(id, audio, 16000), /deletion/);
  remove.resolve();
  await deleting;
});
