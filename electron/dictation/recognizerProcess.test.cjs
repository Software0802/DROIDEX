const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createRecognizerProcess } = require('./recognizerProcess.cjs');

function setup() {
  const children = [];
  const recognizer = createRecognizerProcess({
    entry: 'recognizer.cjs',
    fork() {
      const child = new EventEmitter();
      child.postMessage = (message) => {
        child.lastMessage = message;
      };
      child.kill = () => {};
      children.push(child);
      return child;
    },
  });
  return { recognizer, children };
}

test('a crash rejects in-flight audio and the next recording uses a fresh process', async () => {
  const { recognizer, children } = setup();
  const first = recognizer.transcribe(new Float32Array([0.5]), 16000);
  children[0].emit('error', new Error('fatal child error'));
  children[0].emit('exit', 1);
  await assert.rejects(first, /stopped/);
  const second = recognizer.transcribe(new Float32Array([0.2]), 16000);
  children[1].emit('message', { type: 'result', id: children[1].lastMessage.id, result: '你好' });
  assert.equal(await second, '你好');
});

test('a cancelled process cannot settle a replacement recording', async () => {
  const { recognizer, children } = setup();
  const controller = new AbortController();
  const first = recognizer.transcribe(new Float32Array([0.5]), 16000, controller.signal);
  const oldId = children[0].lastMessage.id;
  controller.abort();
  await assert.rejects(first, /cancelled/);
  const second = recognizer.transcribe(new Float32Array([0.2]), 16000);
  children[0].emit('message', { type: 'result', id: oldId, result: '过期结果' });
  children[0].emit('exit', 0);
  children[1].emit('message', { type: 'result', id: children[1].lastMessage.id, result: '新结果' });
  assert.equal(await second, '新结果');
});

test('aborting a completed request cannot cancel a later recording', async () => {
  const { recognizer, children } = setup();
  const controller = new AbortController();
  const first = recognizer.transcribe(new Float32Array([0.5]), 16000, controller.signal);
  children[0].emit('message', { type: 'result', id: children[0].lastMessage.id, result: '完成' });
  assert.equal(await first, '完成');
  const second = recognizer.transcribe(new Float32Array([0.2]), 16000);
  controller.abort();
  children[0].emit('message', { type: 'result', id: children[0].lastMessage.id, result: '继续' });
  assert.equal(await second, '继续');
});
