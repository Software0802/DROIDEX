import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCommitDraft,
  clearCreatePrDraft,
  getCommitDraft,
  getCreatePrDraft,
  gitDraftBranch,
  gitDraftKey,
  setCommitDraft,
  setCreatePrDraft,
  subscribeGitDrafts,
} from './gitDrafts';

test('gitDraftKey isolates folders and branches while normalizing equivalent paths', () => {
  const mainKey = gitDraftKey('/repo-a', 'main');
  assert.equal(gitDraftKey('/repo-a/', 'main'), mainKey);
  assert.equal(gitDraftKey('/repo-a/sub/..', 'main'), mainKey);
  assert.notEqual(gitDraftKey('/repo-b', 'main'), mainKey);
  assert.notEqual(gitDraftKey('/repo-a', 'feat/drafts'), mainKey);
  assert.notEqual(gitDraftKey('/repo-a', null), mainKey);
});

test('gitDraftBranch keeps detached HEAD separate from branch names', () => {
  assert.equal(gitDraftBranch(null), null);
  assert.equal(gitDraftBranch({ branch: 'main', detached: false, head: 'aaa' }), 'main');
  assert.equal(gitDraftBranch({ branch: null, detached: true, head: 'aaa' }), 'detached:aaa');
  assert.notEqual(
    gitDraftBranch({ branch: null, detached: true, head: 'aaa' }),
    gitDraftBranch({ branch: null, detached: true, head: 'bbb' }),
  );
  assert.notEqual(
    gitDraftBranch({ branch: null, detached: true, head: '' }),
    gitDraftBranch({ branch: 'detached', detached: false, head: 'aaa' }),
  );
  assert.equal(gitDraftBranch({ branch: '', detached: false, head: null }), null);
});

test('commit drafts save, isolate by key, clear on success, and preserve newer edits', () => {
  const repoAMain = gitDraftKey('/test-commit-a', 'main');
  const repoAFeat = gitDraftKey('/test-commit-a', 'feat');
  const repoBMain = gitDraftKey('/test-commit-b', 'main');
  const notifications: number[] = [];
  const unsubscribe = subscribeGitDrafts(() => {
    notifications.push(1);
  });

  try {
    setCommitDraft(repoAMain, { message: 'fix: keep draft', stageAll: false });
    assert.deepEqual(getCommitDraft(repoAMain), { message: 'fix: keep draft', stageAll: false });
    assert.deepEqual(getCommitDraft(repoAFeat), { message: '', stageAll: true });
    assert.deepEqual(getCommitDraft(repoBMain), { message: '', stageAll: true });
    assert.equal(notifications.length, 1);

    // Repeating the same values does not notify subscribers.
    setCommitDraft(repoAMain, { message: 'fix: keep draft', stageAll: false });
    assert.equal(notifications.length, 1);

    // A stale submit confirmation must not wipe edits made while commit was in flight.
    setCommitDraft(repoAMain, { message: 'fix: keep draft\n\nfollow-up' });
    clearCommitDraft(repoAMain, 'fix: keep draft');
    assert.deepEqual(getCommitDraft(repoAMain), {
      message: 'fix: keep draft\n\nfollow-up',
      stageAll: false,
    });

    // Clearing a matching snapshot resets the key back to defaults.
    setCommitDraft(repoAFeat, { message: 'feat: other branch' });
    clearCommitDraft(repoAMain, 'fix: keep draft\n\nfollow-up');
    assert.deepEqual(getCommitDraft(repoAMain), { message: '', stageAll: true });
    assert.deepEqual(getCommitDraft(repoAFeat), { message: 'feat: other branch', stageAll: true });

    // Restoring default values removes the entry cleanly.
    setCommitDraft(repoAFeat, { message: '', stageAll: true });
    assert.deepEqual(getCommitDraft(repoAFeat), { message: '', stageAll: true });
  } finally {
    unsubscribe();
    clearCommitDraft(repoAMain);
    clearCommitDraft(repoAFeat);
    clearCommitDraft(repoBMain);
  }
});

test('create PR drafts preserve user edits including cleared title and isolate keys', () => {
  const repoAFeat = gitDraftKey('/test-pr-a', 'feat/one');
  const repoAOther = gitDraftKey('/test-pr-a', 'feat/two');
  const repoBFeat = gitDraftKey('/test-pr-b', 'feat/one');

  try {
    setCreatePrDraft(repoAFeat, {
      title: 'Add drafts',
      body: 'Details here',
      base: 'develop',
      draft: true,
    });
    assert.deepEqual(getCreatePrDraft(repoAFeat), {
      title: 'Add drafts',
      body: 'Details here',
      base: 'develop',
      draft: true,
    });
    assert.deepEqual(getCreatePrDraft(repoAOther), { body: '', draft: false });
    assert.deepEqual(getCreatePrDraft(repoBFeat), { body: '', draft: false });

    // Explicitly clearing title preserves empty string instead of reverting to default branch name.
    setCreatePrDraft(repoAFeat, { title: '' });
    assert.equal(getCreatePrDraft(repoAFeat).title, '');

    const submitted = getCreatePrDraft(repoAFeat);
    setCreatePrDraft(repoAFeat, { body: 'Edited during submission' });
    clearCreatePrDraft(repoAFeat, submitted);
    assert.equal(getCreatePrDraft(repoAFeat).body, 'Edited during submission');

    // Clearing one branch leaves another branch's draft intact.
    setCreatePrDraft(repoAOther, { body: 'Other PR body' });
    clearCreatePrDraft(repoAFeat);
    assert.deepEqual(getCreatePrDraft(repoAFeat), { body: '', draft: false });
    assert.deepEqual(getCreatePrDraft(repoAOther), { body: 'Other PR body', draft: false });
  } finally {
    clearCreatePrDraft(repoAFeat);
    clearCreatePrDraft(repoAOther);
    clearCreatePrDraft(repoBFeat);
  }
});
