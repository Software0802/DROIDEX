const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { mkdir, open, rename, stat, unlink } = require('node:fs/promises');
const { basename, join } = require('node:path');

// The manifest is owned by the recognizer, never supplied by a renderer.
function createModelDownload({ directory, files, fetchImpl = fetch, onProgress = () => {} }) {
  if (
    !files.length ||
    files.some(
      (file) =>
        basename(file.name) !== file.name ||
        file.name === '.' ||
        file.name === '..' ||
        !Number.isSafeInteger(file.bytes) ||
        file.bytes <= 0 ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !file.url.startsWith('https://'),
    )
  )
    throw new Error('Invalid voice model manifest');
  if (new Set(files.map((file) => file.name)).size !== files.length) {
    throw new Error('Duplicate voice model file');
  }
  let current = null;
  let removing = false;

  async function valid(file) {
    const path = join(directory, file.name);
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size !== file.bytes) return false;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      return hash.digest('hex') === file.sha256;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }

  async function ready() {
    for (const file of files) if (!(await valid(file))) return false;
    return true;
  }

  async function hasData() {
    for (const file of files) {
      for (const name of [file.name, `${file.name}.partial`]) {
        try {
          if ((await stat(join(directory, name))).size > 0) return true;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    }
    return false;
  }

  async function run(signal) {
    await mkdir(directory, { recursive: true });
    const total = files.reduce((sum, file) => sum + file.bytes, 0);
    let completed = 0;
    let lastPercent = -1;
    function progress(received) {
      const percent = Math.floor((received * 100) / total);
      if (percent !== lastPercent) {
        lastPercent = percent;
        onProgress({ received, total });
      }
    }
    for (const file of files) {
      signal.throwIfAborted();
      const present = await valid(file);
      signal.throwIfAborted();
      if (present) {
        completed += file.bytes;
        progress(completed);
        continue;
      }
      const target = join(directory, file.name);
      const partial = `${target}.partial`;
      let received = 0;
      try {
        const info = await stat(partial);
        if (info.isFile() && info.size === file.bytes) {
          const complete = await valid({ ...file, name: `${file.name}.partial` });
          signal.throwIfAborted();
          if (complete) {
            await rename(partial, target);
            if (signal.aborted) {
              await rename(target, partial);
              signal.throwIfAborted();
            }
            completed += file.bytes;
            progress(completed);
            continue;
          }
          await unlink(partial);
        }
        if (info.isFile() && info.size < file.bytes) received = info.size;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      let response = await fetchImpl(file.url, {
        signal,
        headers: received ? { Range: `bytes=${received}-` } : {},
      });
      if (received) {
        const range = response.headers.get('content-range');
        if (
          response.status !== 206 ||
          range !== `bytes ${received}-${file.bytes - 1}/${file.bytes}`
        ) {
          await response.body?.cancel();
          received = 0;
          response = await fetchImpl(file.url, { signal });
        }
      }
      if (!response.ok || !response.body || (received === 0 && response.status !== 200))
        throw new Error(`Model download failed (HTTP ${response.status})`);
      const hash = createHash('sha256');
      if (received) {
        for await (const chunk of createReadStream(partial)) {
          signal.throwIfAborted();
          hash.update(chunk);
        }
      }
      const handle = await open(partial, received ? 'a' : 'w');
      try {
        for await (const chunk of response.body) {
          signal.throwIfAborted();
          received += chunk.length;
          if (received > file.bytes) throw new Error('Model file exceeds expected size');
          hash.update(chunk);
          let offset = 0;
          while (offset < chunk.length) {
            const result = await handle.write(chunk, offset, chunk.length - offset);
            offset += result.bytesWritten;
          }
          progress(Math.min(completed + received, total - 1));
        }
      } finally {
        await handle.close();
      }
      signal.throwIfAborted();
      if (received !== file.bytes) throw new Error('Model download ended early');
      if (hash.digest('hex') !== file.sha256) {
        await unlink(partial).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
        throw new Error('Model file failed integrity check');
      }
      await rename(partial, target);
      if (signal.aborted) {
        await rename(target, partial);
        signal.throwIfAborted();
      }
      completed += file.bytes;
      progress(completed);
    }
  }

  function download() {
    if (removing) throw new Error('Model deletion is in progress');
    if (current) return current.promise;
    const controller = new AbortController();
    const job = { controller, promise: null };
    current = job;
    job.promise = run(controller.signal).finally(() => {
      if (current === job) current = null;
    });
    return job.promise;
  }

  async function cancel() {
    const job = current;
    if (!job) return;
    job.controller.abort();
    try {
      await job.promise;
    } catch (error) {
      if (!job.controller.signal.aborted) throw error;
    }
  }

  async function remove() {
    if (removing) throw new Error('Model deletion is in progress');
    removing = true;
    try {
      await cancel();
      for (const file of files) {
        for (const path of [join(directory, file.name), join(directory, `${file.name}.partial`)]) {
          await unlink(path).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
          });
        }
      }
    } finally {
      removing = false;
    }
  }

  return { ready, hasData, download, cancel, remove };
}

module.exports = { createModelDownload };
