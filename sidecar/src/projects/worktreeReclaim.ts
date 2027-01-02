import { existsSync, lstatSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { worktrees } from '../../../electron/gitWorktrees.cjs';
import { git } from '../gitWorktrees.js';
import { cleanupTarget, refreshCleanupTarget, type CleanupTarget } from './cleanupLanding.js';
import { cleanupWorkers } from './projectCleanupPlan.js';
import { removeCleanupResource, requestTestExit } from './projectCleanupResources.js';
import {
  deleteMergedRemoteBranch,
  restoreRemoteBranch,
  type RemoteCleanup,
} from './remoteBranchCleanup.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectRecord, ProjectWorker } from './types.js';

export function restrictsNetwork(
  projects: Pick<ProjectService, 'activeRestrictions'>,
  projectId: string,
): boolean {
  return projects
    .activeRestrictions(projectId)
    .some(
      (rule) =>
        rule.kind === 'no-network' ||
        rule.kind === 'local-only' ||
        rule.kind === 'ambiguous-restriction',
    );
}

export interface ReclaimHost {
  projects: ProjectService;
  removeProjectWorktree(cwd: string, root: string, requireCurrent: () => void): Promise<unknown>;
  checkoutSettled(cwd: string): Promise<unknown>;
  claimWorker(projectId: string, workerId: string): (() => void) | undefined;
  isClosed(): boolean;
}

async function freeBytes(cwd: string) {
  const stats = await statfs(cwd).catch(() => undefined);
  return stats ? stats.bavail * stats.bsize : undefined;
}

export class MergedWorktreeCleanup {
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly host: ReclaimHost) {}

  reclaim(projectId: string, again: boolean): void {
    const earlier = this.running.get(projectId) ?? Promise.resolve();
    const next = earlier
      .then(() => this.reclaimFinished(projectId, again))
      .catch((error: unknown) => {
        console.warn('Could not clean up merged Project work:', error);
      })
      .finally(() => {
        if (this.running.get(projectId) === next) this.running.delete(projectId);
      });
    this.running.set(projectId, next);
  }

  async settled(projectId: string): Promise<void> {
    await this.running.get(projectId);
  }

  private async recoverRemoteBranches(
    record: Readonly<ProjectRecord>,
    target: CleanupTarget,
    requireNetwork: () => void,
  ) {
    for (const { worker } of cleanupWorkers(record)) {
      const attempt = worker.remoteCleanup;
      if (attempt?.state !== 'checking' || attempt.repository !== target.repository) continue;
      const release = this.host.claimWorker(record.id, worker.id);
      if (!release) continue;
      try {
        requireNetwork();
        const outcome = await restoreRemoteBranch(
          record.cwd,
          target,
          attempt,
          attempt.reason ?? 'An interrupted remote cleanup was rolled back.',
          requireNetwork,
        );
        await this.host.projects.setWorkerCleanup(record.id, worker, { remoteCleanup: outcome });
      } finally {
        release();
      }
    }
  }

  private async reclaimFinished(projectId: string, again: boolean): Promise<void> {
    const { projects } = this.host;
    const record = projects.find(projectId);
    if (!record || record.archivedAt !== undefined || this.host.isClosed()) return;
    const members = cleanupWorkers(record);
    const requireNetwork = () => {
      const live = projects.find(projectId);
      if (
        !live ||
        live.cwd !== record.cwd ||
        projects.unsavedRestrictionHold(projectId) ||
        restrictsNetwork(projects, projectId)
      )
        throw new Error('Project restrictions or repository changed during remote cleanup.');
    };
    if (members.some(({ worker }) => worker.remoteCleanup?.state === 'checking')) {
      requireNetwork();
      const target = await cleanupTarget(record);
      if (target) await this.recoverRemoteBranches(record, target, requireNetwork);
    }
    const authorization = record.cleanupAuthorization;
    if (!authorization) return;
    const current = () => {
      const live = projects.find(projectId);
      return (
        !this.host.isClosed() &&
        live?.cleanupAuthorization?.id === authorization.id &&
        !projects.isCleanupRevoked(projectId, authorization.id) &&
        live.archivedAt === undefined &&
        live.cwd === record.cwd &&
        live.integrationBranch === record.integrationBranch &&
        !projects.unsavedRestrictionHold(projectId) &&
        !restrictsNetwork(projects, projectId) &&
        !projects.activeRestrictions(projectId).some((rule) => rule.kind === 'no-delete')
      );
    };
    if (!current()) return;
    const remoteEligible = (worker: ProjectWorker) =>
      authorization.remote === true &&
      (!worker.remoteCleanup || (again && worker.remoteCleanup.state === 'kept'));
    const workers = members.filter(
      ({ task, worker }) =>
        task.state === 'done' &&
        !task.cancelled &&
        worker.state === 'done' &&
        worker.worktree &&
        (remoteEligible(worker) ||
          (worker.cleanup?.state !== 'removed' && (again || worker.cleanup?.state !== 'kept'))),
    );
    if (!workers.length) return;
    await this.host.checkoutSettled(record.cwd);
    const target = await cleanupTarget(record);
    if (
      !current() ||
      target?.repository !== authorization.repository ||
      target.branch !== authorization.branch
    )
      return;
    await refreshCleanupTarget(record).catch(() => undefined);
    for (const { task, worker } of workers) {
      if (!current()) return;
      const { worktree, branch } = worker;
      if (!worktree || !branch) continue;
      const release = this.host.claimWorker(projectId, worker.id);
      if (!release) continue;
      const requireCurrent = () => {
        const latest = projects.find(projectId)?.tasks.find((entry) => entry.id === task.id);
        const member = latest?.workers.find((entry) => entry.id === worker.id);
        if (
          !current() ||
          latest?.state !== 'done' ||
          latest.cancelled ||
          member?.state !== 'done' ||
          member.pendingStart ||
          member.queuedLaunch ||
          member.assignmentId !== worker.assignmentId ||
          member.worktree !== worktree ||
          member.branch !== branch ||
          member.reportedAt !== worker.reportedAt
        )
          throw new Error('Project cleanup authorization or assignment changed.');
      };
      try {
        const plan = await projects.planWorkerCleanup(projectId, worker.id);
        requireCurrent();
        if (!plan.landing || !plan.registration) {
          if (worker.cleanup?.state !== 'removing' && worker.cleanup?.state !== 'removed') {
            const reason = plan.entries.find((entry) => entry.resourceKind === 'worktree')
              ?.retainReasons[0];
            if (reason)
              await projects.setWorkerCleanup(projectId, worker, {
                cleanup: { state: 'kept', reason },
              });
          }
          continue;
        }
        const { head, base } = plan.landing;
        const deleteRemote =
          remoteEligible(worker) &&
          plan.entries.some(
            (entry) =>
              entry.resourceKind === 'remote-branch' &&
              entry.verdict === 'eligible-candidate' &&
              entry.missingPermission === null,
          );
        const cleanLocal =
          worker.cleanup?.state !== 'removed' &&
          worker.remoteCleanup?.state !== 'checking' &&
          (plan.worktreeGone === true ||
            Boolean(plan.resources?.length) ||
            Boolean(plan.tests?.length) ||
            plan.entries.some(
              (entry) =>
                entry.resourceKind === 'worktree' && entry.verdict === 'eligible-candidate',
            ));
        if (!deleteRemote && !cleanLocal) continue;
        if (deleteRemote || !plan.worktreeGone) {
          // Keep the source commit reachable for recovery and the task diff after squash or rebase.
          await git(record.cwd, [
            'update-ref',
            `refs/droidex/project-cleanup/${plan.registration.id}`,
            head,
          ]);
          requireCurrent();
        }
        if (deleteRemote) {
          const attempt: RemoteCleanup = {
            state: 'checking',
            repository: target.repository,
            branch,
            head,
          };
          if (!(await projects.setWorkerCleanup(projectId, worker, { remoteCleanup: attempt })))
            continue;
          const outcome = await deleteMergedRemoteBranch(
            record.cwd,
            target,
            plan.landing,
            attempt,
            requireCurrent,
            requireNetwork,
          );
          await projects.setWorkerCleanup(projectId, worker, { remoteCleanup: outcome });
          requireCurrent();
          if (outcome.state === 'restored' || outcome.state === 'checking') continue;
        }
        if (!cleanLocal) continue;
        const before = await freeBytes(record.cwd);
        requireCurrent();
        if (!plan.worktreeGone) {
          if (
            !(await projects.setWorkerCleanup(projectId, worker, {
              cleanup: { state: 'removing', head, bytes: 0 },
              changeCommits: { base, head },
            }))
          )
            continue;
          let checked = await projects.planWorkerCleanup(projectId, worker.id);
          requireCurrent();
          if (
            checked.landing?.head !== head ||
            checked.registration?.id !== plan.registration.id ||
            checked.worktreeGone
          )
            continue;
          const resources = checked.registration.resourceRoot;
          if (resources && checked.tests?.length) {
            for (const instance of checked.tests)
              await requestTestExit(resources, instance, requireCurrent);
            await setTimeout(500);
            checked = await projects.planWorkerCleanup(projectId, worker.id);
            requireCurrent();
            if (
              checked.tests?.length ||
              checked.landing?.head !== head ||
              checked.registration?.id !== plan.registration.id ||
              checked.worktreeGone
            )
              continue;
          }
          if (resources)
            for (const resource of checked.resources ?? [])
              removeCleanupResource(resources, resource, requireCurrent);
          if (
            !checked.entries.some(
              (entry) =>
                entry.resourceKind === 'worktree' && entry.verdict === 'eligible-candidate',
            )
          )
            continue;
          const registration = checked.registration;
          await this.host.removeProjectWorktree(worktree, record.cwd, () => {
            requireCurrent();
            const info = lstatSync(worktree);
            if (
              !info.isDirectory() ||
              `dev${String(info.dev)}:ino${String(info.ino)}` !== registration.directoryIdentity ||
              (registration.directoryBirthtimeMs !== undefined &&
                info.birthtimeMs !== registration.directoryBirthtimeMs) ||
              existsSync(`${worktree}/sidecar/regression`)
            )
              throw new Error('The registered worktree changed before removal.');
          });
        }
        requireCurrent();
        if (existsSync(worktree)) continue;
        const checked = await projects.planWorkerCleanup(projectId, worker.id);
        requireCurrent();
        if (!checked.worktreeGone || checked.landing?.head !== head) continue;
        const checkouts = await worktrees(record.cwd, { live: true });
        requireCurrent();
        if (!checkouts.length || checkouts.some((entry) => entry.branch === branch)) continue;
        if (!checked.branchGone)
          await git(record.cwd, ['update-ref', '-d', `refs/heads/${branch}`, head]);
        const after = await freeBytes(record.cwd);
        const bytes = before !== undefined && after !== undefined ? Math.max(0, after - before) : 0;
        await projects.setWorkerCleanup(projectId, worker, {
          cleanup: { state: 'removed', head, bytes, at: Date.now() },
        });
      } catch (error) {
        if (current()) console.warn('Could not finish cleanup of a Project worktree:', error);
      } finally {
        release();
      }
    }
  }
}
