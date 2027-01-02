import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer } from '../../hooks/useStore';
import { newDraft } from '../tabs/tabStrip';

test('a Windows workspace draft stays remote and cannot seed a local design with its path', () => {
  const remote = { hostPin: 'a'.repeat(43), hostName: 'Synthetic Windows', projectName: 'Project', view: 'new' as const };
  const state = reducer(initialState, { type: 'START_CHAT', cwd: 'D:\\Synthetic\\Project', executionMode: 'worktree', remote });
  assert.deepEqual(state.draftChat?.remote, remote);
  assert.deepEqual(newDraft(state, 'chat').remote, remote);
  const design = newDraft(state, 'design');
  assert.equal(design.cwd, '');
  assert.equal(design.executionMode, 'local');
});
