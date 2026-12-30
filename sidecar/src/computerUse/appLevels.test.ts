import assert from 'node:assert/strict';
import test from 'node:test';
import { isUserOnlyApp } from './appLevels.js';

test('only the user can control either DROIDEX app or its helpers', () => {
  for (const id of ['app.droidex', 'com.github.software0802.droidex']) {
    assert.equal(isUserOnlyApp(id), true);
    assert.equal(isUserOnlyApp(`${id.toUpperCase()}.helper`), true);
    assert.equal(isUserOnlyApp(`${id}other`), false);
  }
});
