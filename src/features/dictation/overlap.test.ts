import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinOverlap } from './overlap';

test('matches a long unique overlap despite bounded timestamp drift', () => {
  const previous = {
    text: '我还记得先前的医生的议论',
    tokens: [...'我还记得先前的医生的议论'],
    timestamps: [22.8, 23.04, 23.28, 23.44, 23.72, 23.92, 24.04, 24.24, 24.4, 24.52, 24.68, 24.84],
  };
  const next = {
    text: '我还记得先前的医生的议论和方药',
    tokens: [...'我还记得先前的医生的议论和方药'],
    timestamps: [
      0.16, 0.28, 0.52, 0.64, 0.88, 1.12, 1.28, 1.48, 1.72, 1.88, 2.08, 2.32, 2.52, 2.8, 3,
    ],
  };
  assert.deepEqual(joinOverlap(previous, 25, next, 2), { text: '和方药', uncertain: false });
});

test('keeps differences and marks the boundary', () => {
  const previous = {
    text: '办了巴元的川资说',
    tokens: [...'办了巴元的川资说'],
    timestamps: [23.52, 23.64, 23.88, 24.12, 24.28, 24.48, 24.64, 24.84],
  };
  const next = {
    text: '办了八元的川资说是',
    tokens: [...'办了八元的川资说是'],
    timestamps: [0.44, 0.6, 0.88, 1.08, 1.32, 1.56, 1.8, 2.12, 2.32],
  };
  const result = joinOverlap(previous, 25, next, 2);
  assert.equal(result.uncertain, true);
  assert.equal(result.text, '八说是');
});

test('does not remove an English word split at the overlap', () => {
  const previous = {
    text: 'say HELLO',
    tokens: [' say', ' HEL', 'LO'],
    timestamps: [20, 23.3, 23.5],
  };
  const next = { text: 'HELLOWORLD', tokens: [' HE', 'LLO', 'WORLD'], timestamps: [0.3, 0.5, 2.4] };
  assert.deepEqual(joinOverlap(previous, 25, next, 2), { text: 'HELLOWORLD', uncertain: true });
});

test('does not calibrate an ambiguous repeated phrase', () => {
  const previous = {
    text: '哈哈哈哈哈哈哈哈',
    tokens: Array(8).fill('哈'),
    timestamps: [22.8, 23, 23.2, 23.4, 23.6, 23.8, 24, 24.2],
  };
  const next = {
    text: '哈哈哈哈哈哈哈哈后',
    tokens: [...Array(8).fill('哈'), '后'],
    timestamps: [0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 2.5],
  };
  const result = joinOverlap(previous, 25, next, 2);
  assert.equal(result.uncertain, true);
  assert.ok(result.text.startsWith('哈'));
});
