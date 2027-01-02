const path = require('node:path');
function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}
async function resolveDecisionWorkspace({ dirs, host, grants, deviceId, cwd }) {
  const checked = await dirs.assertAuthorizedDirectory(cwd);
  for (const grant of grants.filter((item) => item.deviceId === deviceId)) {
    try {
      const project = await dirs.assertAuthorizedDirectory(grant.workspace);
      if (project.resolvedPath !== grant.workspace) continue;
      if (inside(project.resolvedPath, checked.resolvedPath))
        return { workspace: grant.workspace, cwd };
      const branches = await host.inspectLocalDecisionWorkspace(grant.workspace);
      for (const tree of branches.worktrees) {
        try {
          const verified = await dirs.assertAuthorizedDirectory(tree.path);
          if (inside(verified.resolvedPath, checked.resolvedPath))
            return { workspace: grant.workspace, cwd };
        } catch {
          /* An unauthorized worktree cannot confer access. */
        }
      }
    } catch {
      /* An unavailable workspace cannot authorize this decision. */
    }
  }
  throw new Error('Workspace permission unavailable.');
}
// Run-scoped intent lives only in the trusted host. The child is the ordering
// point for revocations and the actual claim on a pending interaction.
function createComputerDecisionAccess({ authority, resolveScope, runIdentity = () => true }) {
  const denied = () =>
    Object.assign(
      new Error(
        'On Windows, open Remote settings and enable Approve requests for this device and workspace.',
      ),
      { code: 'decision_authorization_required' },
    );
  const grants = new Map();
  const connections = new Map();
  const versions = new Map();
  const blockedSessions = new Set();
  const blockedWorkspaces = new Set();
  const within = inside;
  const isWorkspaceBlocked = (candidate) =>
    [...blockedWorkspaces].some((root) => within(root, candidate));
  const sessionVersions = new Map();
  const queues = new Map();
  let blockedAll = false;
  let knownRun = runIdentity();
  const version = (device) => versions.get(device) ?? 0;
  const invalidate = (device) => versions.set(device, version(device) + 1);
  function syncRun() {
    const current = runIdentity();
    if (current === knownRun) return;
    knownRun = current;
    for (const device of versions.keys()) invalidate(device);
    grants.clear();
    connections.clear();
  }
  const enqueue = (device, work) => {
    const next = (queues.get(device) ?? Promise.resolve()).catch(() => {}).then(work);
    queues.set(
      device,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  };
  function allowed(device, workspace) {
    return grants.get(device)?.has(workspace) === true;
  }
  return {
    beginWorkspaceChange(device) {
      syncRun();
      invalidate(device);
      return version(device);
    },
    snapshot() {
      syncRun();
      return [...grants].flatMap(([deviceId, paths]) =>
        [...paths].map((workspace) => ({ deviceId, workspace })),
      );
    },
    async setWorkspace(device, workspace, enabled, ticket) {
      syncRun();
      if (!device || !workspace) throw new Error('Invalid workspace permission.');
      if (ticket === undefined) invalidate(device);
      const expected = ticket ?? version(device);
      if (version(device) !== expected) throw new Error('Workspace permission changed.');
      if (!enabled) {
        grants.get(device)?.delete(workspace);
        await enqueue(device, () => authority('revokeDevice', device));
        return;
      }
      await enqueue(device, async () => {
        syncRun();
        if (
          !knownRun ||
          blockedAll ||
          isWorkspaceBlocked(workspace) ||
          version(device) !== expected
        )
          throw new Error('Workspace permission changed.');
        const paths = grants.get(device) ?? new Set();
        paths.add(workspace);
        grants.set(device, paths);
      });
    },
    async connect(device, connection) {
      syncRun();
      if (!device || !connection) throw new Error('Invalid remote connection.');
      invalidate(device);
      const expected = version(device);
      connections.delete(device);
      await enqueue(device, async () => {
        await authority('revokeDevice', device);
        syncRun();
        if (blockedAll || version(device) !== expected)
          throw new Error('Connection was superseded.');
        connections.set(device, connection);
      });
    },
    async revokeDevice(device) {
      invalidate(device);
      grants.delete(device);
      connections.delete(device);
      await enqueue(device, () => authority('revokeDevice', device));
    },
    async revokeWorkspace(workspace) {
      blockedWorkspaces.add(workspace);
      const affected = [...grants]
        .filter(([, paths]) => [...paths].some((candidate) => within(workspace, candidate)))
        .map(([device]) => device);
      for (const device of versions.keys()) invalidate(device);
      for (const device of affected)
        for (const candidate of grants.get(device) ?? [])
          if (within(workspace, candidate)) grants.get(device)?.delete(candidate);
      // A worktree may live under this root while its project is elsewhere.
      // Invalidate every outstanding child grant; unrelated workspace intent stays.
      await Promise.all(
        [...versions.keys()].map((device) =>
          enqueue(device, () => authority('revokeDevice', device)),
        ),
      );
    },
    allowWorkspace(workspace) {
      blockedWorkspaces.delete(workspace);
    },
    async revokeSession(session) {
      sessionVersions.set(session, (sessionVersions.get(session) ?? 0) + 1);
      blockedSessions.add(session);
      await authority('revokeSession', session);
    },
    allowSession(session) {
      sessionVersions.set(session, (sessionVersions.get(session) ?? 0) + 1);
      blockedSessions.delete(session);
    },
    async revokeAll() {
      blockedAll = true;
      for (const device of versions.keys()) invalidate(device);
      grants.clear();
      connections.clear();
      await authority('revokeAll');
    },
    allowAll() {
      blockedAll = false;
    },
    async resolve(device, connection, session, command) {
      syncRun();
      const currentVersion = version(device);
      const sessionVersion = sessionVersions.get(session) ?? 0;
      const pending = await enqueue(device, async () => {
        const check = (workspace) => {
          syncRun();
          if (
            blockedAll ||
            isWorkspaceBlocked(workspace) ||
            blockedSessions.has(session) ||
            (sessionVersions.get(session) ?? 0) !== sessionVersion ||
            version(device) !== currentVersion ||
            connections.get(device) !== connection ||
            !allowed(device, workspace)
          ) {
            throw denied();
          }
        };
        const scope = await resolveScope(device, session).catch(() => {
          throw denied();
        });
        check(scope.workspace);
        await authority('grant', device, session);
        const currentScope = await resolveScope(device, session).catch(() => {
          throw denied();
        });
        if (currentScope.workspace !== scope.workspace || currentScope.cwd !== scope.cwd)
          throw denied();
        check(scope.workspace);
        // Do not wait here: a later revoke must reach the child while a
        // decision is waiting on its normal session-manager checks.
        return { result: authority('resolve', device, session, command, scope.cwd) };
      });
      return pending.result;
    },
  };
}

module.exports = { createComputerDecisionAccess, resolveDecisionWorkspace };
