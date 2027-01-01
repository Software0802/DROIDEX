import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWhenReleased } from './voiceCallStart';

test('a call waits for the cancelled microphone request to release', async () => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opened = false;
  const cancel = startWhenReleased(
    () => pending,
    () => {
      opened = true;
    },
  );
  await Promise.resolve();
  assert.equal(opened, false);
  release();
  await pending;
  await Promise.resolve();
  assert.equal(opened, true);
  cancel();
});

test('a cancelled or replaced call does not open when the old wait resolves', async () => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const opened: string[] = [];
  const cancelOld = startWhenReleased(
    () => pending,
    () => {
      opened.push('old');
    },
  );
  cancelOld();
  const cancelNew = startWhenReleased(
    () => pending,
    () => {
      opened.push('new');
    },
  );
  release();
  await pending;
  await Promise.resolve();
  assert.deepEqual(opened, ['new']);
  cancelNew();
});
