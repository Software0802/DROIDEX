const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createModelDownload } = require('./modelDownload.cjs');

const data = Buffer.from('voice model');
const sha256 = createHash('sha256').update(data).digest('hex');
const file = { name: 'model.onnx', bytes: data.length, sha256, url: 'https://example.com/model' };

async function setup(fetchImpl, onProgress) {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-model-download-test-'));
  return {
    directory,
    model: createModelDownload({ directory, files: [file], fetchImpl, onProgress }),
  };
}

test('only installs a complete verified model, retries failures, and detects corruption', async () => {
  let payload = Buffer.from('wrong model');
  let calls = 0;
  const updates = [];
  const { directory, model } = await setup(
    async () => {
      calls++;
      return new Response(payload);
    },
    (p) => updates.push(p),
  );
  assert.equal(await model.ready(), false);
  await assert.rejects(model.download(), /integrity/);
  assert.equal(await model.ready(), false);
  await assert.rejects(readFile(join(directory, file.name)), { code: 'ENOENT' });
  assert.ok(updates.every((update) => update.received < update.total));
  payload = data;
  await model.download();
  assert.equal(await model.ready(), true);
  assert.equal(await model.hasData(), true);
  assert.deepEqual(updates.at(-1), { received: data.length, total: data.length });
  await model.download();
  assert.equal(calls, 2);
  await writeFile(join(directory, file.name), Buffer.alloc(data.length));
  assert.equal(await model.ready(), false);
  await model.download();
  assert.equal(await model.ready(), true);
  await model.remove();
  assert.equal(await model.ready(), false);
  assert.equal(await model.hasData(), false);
});

test('cancelling an in-flight transfer leaves no model and allows retry', async () => {
  let started;
  const running = new Promise((resolve) => {
    started = resolve;
  });
  let blocked = true;
  const { directory, model } = await setup(async (_url, { signal }) => {
    if (!blocked) return new Response(data);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(data.subarray(0, 2));
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          started();
        },
      }),
    );
  });
  const download = model.download();
  await running;
  const cancel = model.cancel();
  await assert.rejects(download);
  await cancel;
  assert.ok((await readFile(join(directory, `${file.name}.partial`))).length <= data.length);
  assert.equal(await model.ready(), false);
  blocked = false;
  await model.download();
  assert.equal(await model.ready(), true);
});

test('rejects unsafe filenames and unhashed files before downloading', () => {
  for (const bad of [
    { ...file, name: '../model' },
    { ...file, sha256: '' },
    { ...file, url: 'http://example.com' },
  ]) {
    assert.throws(
      () => createModelDownload({ directory: '/tmp/models', files: [bad] }),
      /manifest/,
    );
  }
});

test('cancellation during atomic rename does not publish the file', async () => {
  const fs = require('node:fs/promises');
  const actualRename = fs.rename;
  let enteredRename;
  const renameStarted = new Promise((resolve) => {
    enteredRename = resolve;
  });
  let finishRename;
  const allowRename = new Promise((resolve) => {
    finishRename = resolve;
  });
  fs.rename = async (...args) => {
    enteredRename();
    await allowRename;
    return actualRename(...args);
  };
  const modulePath = require.resolve('./modelDownload.cjs');
  let createWithPausedRename;
  try {
    delete require.cache[modulePath];
    createWithPausedRename = require(modulePath).createModelDownload;
  } finally {
    fs.rename = actualRename;
    delete require.cache[modulePath];
  }
  const directory = await mkdtemp(join(tmpdir(), 'droidex-model-download-test-'));
  const model = createWithPausedRename({
    directory,
    files: [file],
    fetchImpl: async () => new Response(data),
  });
  const download = model.download();
  await renameStarted;
  const cancelled = model.cancel();
  finishRename();
  await assert.rejects(download);
  await cancelled;
  await assert.rejects(readFile(join(directory, file.name)), { code: 'ENOENT' });
  assert.equal(await model.ready(), false);
});

test('delete cancels a multi-file transfer and prevents an overlapping retry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-model-download-test-'));
  const other = { ...file, name: 'tokens.txt', url: 'https://example.com/tokens' };
  let pending;
  const started = new Promise((resolve) => {
    pending = resolve;
  });
  let block = true;
  let requests = [];
  const model = createModelDownload({
    directory,
    files: [file, other],
    fetchImpl: async (url, { signal }) => {
      requests.push(url);
      if (url === other.url && block)
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(data.subarray(0, 2));
              signal.addEventListener('abort', () => controller.error(signal.reason), {
                once: true,
              });
              pending();
            },
          }),
        );
      return new Response(data);
    },
  });
  const download = model.download();
  await started;
  const deletion = model.remove();
  assert.throws(() => model.download(), /deletion/);
  await assert.rejects(download);
  await deletion;
  for (const name of [file.name, other.name, `${other.name}.partial`]) {
    await assert.rejects(readFile(join(directory, name)), { code: 'ENOENT' });
  }
  block = false;
  requests = [];
  await model.download();
  assert.deepEqual(requests, [file.url, other.url]);
  assert.equal(await model.ready(), true);
});

test('retry after cancelling a multi-file transfer keeps verified files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-model-download-test-'));
  const other = { ...file, name: 'tokens.txt', url: 'https://example.com/tokens' };
  let started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  let block = true;
  let requests = [];
  const model = createModelDownload({
    directory,
    files: [file, other],
    fetchImpl: async (url, { signal }) => {
      requests.push(url);
      if (url === other.url && block) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(data.subarray(0, 2));
              signal.addEventListener('abort', () => controller.error(signal.reason), {
                once: true,
              });
              started();
            },
          }),
        );
      }
      return new Response(data);
    },
  });
  const download = model.download();
  await waiting;
  const cancelled = model.cancel();
  await assert.rejects(download);
  await cancelled;
  assert.deepEqual(await readFile(join(directory, file.name)), data);
  assert.equal(await model.ready(), false);
  block = false;
  requests = [];
  await model.download();
  assert.deepEqual(requests, [other.url]);
  assert.equal(await model.ready(), true);
});

test('resumes verified ranges and safely restarts on invalid Content-Range', async () => {
  for (const validRange of [true, false]) {
    const directory = await mkdtemp(join(tmpdir(), 'droidex-model-download-test-'));
    await writeFile(join(directory, `${file.name}.partial`), data.subarray(0, 4));
    const requests = [];
    const model = createModelDownload({
      directory,
      files: [file],
      fetchImpl: async (_url, options) => {
        requests.push(options.headers?.Range || null);
        if (options.headers?.Range)
          return new Response(data.subarray(4), {
            status: 206,
            headers: {
              'Content-Range': validRange
                ? `bytes 4-${data.length - 1}/${data.length}`
                : 'bytes 0-1/2',
            },
          });
        return new Response(data);
      },
    });
    await model.download();
    assert.equal(await model.ready(), true);
    assert.deepEqual(requests, validRange ? ['bytes=4-'] : ['bytes=4-', null]);
  }
});

test('publishes a fully downloaded partial without another request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-model-download-test-'));
  await writeFile(join(directory, `${file.name}.partial`), data);
  const model = createModelDownload({
    directory,
    files: [file],
    fetchImpl: async () => {
      throw new Error('unexpected network');
    },
  });
  await model.download();
  assert.equal(await model.ready(), true);
  assert.deepEqual(await readFile(join(directory, file.name)), data);
});
