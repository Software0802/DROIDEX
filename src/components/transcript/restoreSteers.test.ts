import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queuedSend } from '../composer/useQueuedPromptDelivery';
import type { Action } from '../../hooks/useStore';
import { addLocalSteer } from '../../lib/localSteers';
import { restoreSteer, returnSteersOnStop } from './restoreSteers';

test('Stop gives the steers typed here back to the composer, never a lead message', () => {
  const typed = { id: 'typed', text: 'also check the tests', skills: [], files: [] };
  addLocalSteer('chat', { id: typed.id, text: typed.text, sentAt: 1 }, typed);
  const seeded: Action[] = [];
  returnSteersOnStop((action) => seeded.push(action), 'chat', [
    { id: 'typed', text: typed.text, canWithdraw: true },
    { id: 'lead', text: 'From the lead:\n\nRebase first.', canWithdraw: true },
  ]);
  assert.deepEqual(seeded, [
    { type: 'SEED_COMPOSER', text: typed.text, appSessionId: 'chat', focus: true, prompt: typed },
  ]);
});

test('another window resends a withdrawn attachment once, leaving identical typed words alone', () => {
  const paths = ['images/icon @2x.png', 'two/"same name".png'];
  const words = '@images/icon @2x.png @two/"same name".png';
  const text = [words, words].join('\n\n');
  const fileBlock = { paths, after: 0 };
  const seeded: Action[] = [];
  restoreSteer((action) => seeded.push(action), 'chat', 'other-window', { text, fileBlock });
  const [seed] = seeded;
  assert.ok(seed.type === 'SEED_COMPOSER' && seed.prompt);
  assert.equal(seed.prompt.text, words);
  assert.deepEqual(seed.prompt.files, paths);
  const sent = queuedSend(seed.prompt);
  assert.equal(sent.text, text);
  assert.deepEqual(sent.options.fileBlock, fileBlock);
});
