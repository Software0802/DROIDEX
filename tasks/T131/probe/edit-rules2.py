def sub(p, pairs):
    s=open(p).read()
    for a,b,n in pairs:
        assert s.count(a)==n,(p,s.count(a),a)
        s=s.replace(a,b)
    open(p,'w').write(s)
sub('sidecar/src/providers/codex/codexSession.ts',[
('projectUnattended','projectAsksFirst',6),
('const unattended =','const asksFirst =',2),
('this.role, unattended)','this.role, asksFirst)',4),
('unattended: this.','asksFirst: this.',1),
])
sub('sidecar/src/providers/codex/codexTurn.ts',[('unattended','asksFirst',3)])
sub('sidecar/src/providers/codex/codexApprovals.ts',[('unattended','asksFirst',4)])
sub('sidecar/src/projects/projectRestrictions.test.ts',[
("""  // 3. Active "现在起只在本机" (local-only)""","""  // Each harness is held to what is known to break the ban: one that asks is refused,
  // and Claude Code, which runs a command unless its hook says to ask, is made to ask.
  const observed = (command: string) =>
    interactions.requiresApprovalReview?.('exec', { input: { command } }, 'observation');
  assert.equal(await askShell('nm-3', 'npm test'), 'proceed_once');
  assert.equal(observed('npm test'), false);
  assert.equal(observed('gh pr merge 7 --squash'), true);
  assert.equal(observed('rm notes.txt'), false);
  await h.handle({ type: 'session.send', appSessionId: 'lead', text: '别删' });
  await runtime.flushRestrictionSaves();
  assert.equal(await askShell('nd-1', 'rm notes.txt'), 'refuse');
  assert.equal(observed('rm notes.txt'), true);
  assert.equal(await askShell('nd-2', 'npm test'), 'proceed_once');
  // Codex's sandbox lets a worker delete in its own worktree, so Codex has to ask first.
  assert.equal(interactions.projectAsksFirst?.(), true);

  // 3. Active "现在起只在本机" (local-only)""",1),
("""  // Claude Code runs a command unless its hook is told to ask first.
  const observed = (command: string) =>
    interactions.requiresApprovalReview?.('exec', { input: { command } }, 'observation');
  assert.equal(observed('curl https://example.com/'), true);
  assert.equal(observed('git status'), false);
  assert.equal(observed('npm test'), false);
""","""  assert.equal(observed('curl https://example.com/'), true);
  assert.equal(observed('git status'), false);
""",1),
("""  const askShell = (requestId: string, command: string) =>
    interactions.requestApproval({
      confirmationType: 'exec',
      request: {
        appSessionId: workerSessionId,""","""  assert.equal(interactions.projectAsksFirst?.(), false);
  const askShell = (requestId: string, command: string) =>
    interactions.requestApproval({
      confirmationType: 'exec',
      request: {
        appSessionId: workerSessionId,""",1),
])
