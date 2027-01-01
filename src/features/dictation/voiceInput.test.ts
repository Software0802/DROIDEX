import test from 'node:test';
import assert from 'node:assert/strict';
import { isAudioSilent, VOICE_SAMPLE_RATE } from './voiceInput';

test('a brief quiet phrase in a long clip is not discarded as silence', () => {
  const samples = new Float32Array(25 * VOICE_SAMPLE_RATE);
  assert.equal(isAudioSilent(samples), true);
  samples.fill(0.02, 10 * VOICE_SAMPLE_RATE, 11 * VOICE_SAMPLE_RATE);
  assert.equal(isAudioSilent(samples), false);
});
