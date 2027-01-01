import { existsSync, lstatSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { worktrees } from '../../../electron/gitWorktrees.cjs';
import { git } from '../gitWorktrees.js';
import { cleanupTarget, refreshCleanupTarget } from './cleanupLanding.js';
import { cleanupWorkers } from './projectCleanupPlan.js';
import { removeCleanupResource, requestTestExit } from './projectCleanupResources.js';
import type { ProjectService } from './ProjectService.js';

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

  private async reclaimFinished(projectId: string, again: boolean): Promise<void> {
    const { projects } = this.host;
    const record = projects.find(projectId);
    if (!record || !record.cleanupAuthorization || this.host.isClosed()) return;
    const authorization = record.cleanupAuthorization;
    const current = () => {
      const live = projects.find(projectId);
      return (
        !this.host.isClosed() &&
        live?.cleanupAuthorization?.id === authorization.id &&
        live.archivedAt === undefined &&
        live.cwd === record.cwd &&
        live.integrationBranch === record.integrationBranch &&
        !projects.unsavedRestrictionHold(projectId) &&
        !restrictsNetwork(projects, projectId) &&
        !projects.activeRestrictions(projectId).some((rule) => rule.kind === 'no-delete')
      );
    };
    if (!current()) return;
    const workers = cleanupWorkers(record).filter(
      ({ task, worker }) =>
        task.state === 'done' &&
        worker.state === 'done' &&
        worker.worktree &&
        worker.cleanup?.state !== 'removed' &&
        (again || worker.cleanup?.state !== 'kept'),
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
          member?.state !== 'done' ||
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
          if (worker.cleanup?.state !== 'removing') {
            const reason = plan.entries.find((entry) => entry.resourceKind === 'worktree')
              ?.retainReasons[0];
            if (reason)
              await projects.setWorkerCleanup(projectId, worker, { state: 'kept', reason });
          }
          continue;
        }
        const worktreeEligible = plan.entries.some(
          (entry) => entry.resourceKind === 'worktree' && entry.verdict === 'eligible-candidate',
        );
        if (
          !worktreeEligible &&
          !plan.worktreeGone &&
          !plan.resources?.length &&
          !plan.tests?.length
        )
          continue;
        const { head, base } = plan.landing;
        const before = await freeBytes(record.cwd);
        requireCurrent();
        if (!plan.worktreeGone) {
          // Keep the objects reachable after a squash or rebase and subsequent Git GC.
          await git(record.cwd, [
            'update-ref',
            `refs/droidex/project-cleanup/${plan.registration.id}`,
            head,
          ]);
          requireCurrent();
          if (
            !(await projects.setWorkerCleanup(
              projectId,
              worker,
              { state: 'removing', head, bytes: 0 },
              { base, head },
            ))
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
          state: 'removed',
          head,
          bytes,
          at: Date.now(),
        });
      } catch (error) {
        if (current()) console.warn('Could not finish cleanup of a Project worktree:', error);
      } finally {
        release();
      }
    }
  }
}
