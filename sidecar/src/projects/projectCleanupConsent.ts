import { randomUUID } from 'node:crypto';
import type { ProjectView } from '@droidex/protocol';
import { cleanupTarget } from './cleanupLanding.js';
import type { ProjectRecord } from './types.js';

export type CleanupScope = 'merged-task-resources-v1' | 'merged-task-resources-v2';

export class ProjectCleanupConsent {
  private readonly revocations = new Map<string, { grantId?: string }>();

  isRevoked(projectId: string, authorizationId: string): boolean {
    const revocation = this.revocations.get(projectId);
    return revocation !== undefined && revocation.grantId !== authorizationId;
  }

  async set(
    projectId: string,
    enabled: boolean,
    scope: CleanupScope | undefined,
    save: (
      edit: (record: ProjectRecord) => ProjectRecord | Promise<ProjectRecord>,
    ) => Promise<ProjectView>,
  ): Promise<ProjectView> {
    if (enabled && !scope) return save((record) => record);
    // A failed save must leave cleanup blocked until a later grant is saved.
    if (!enabled) this.revocations.set(projectId, {});
    const revocation = this.revocations.get(projectId);
    const saved = await save(async (record) => {
      const target = enabled ? await cleanupTarget(record) : undefined;
      if (enabled && !target)
        throw new Error('Set a GitHub integration repository before authorizing cleanup.');
      const cleanupAuthorization: ProjectRecord['cleanupAuthorization'] = target && {
        id: randomUUID(),
        repository: target.repository,
        branch: target.branch,
        ...(scope === 'merged-task-resources-v2' && { remote: true }),
      };
      if (revocation && cleanupAuthorization) revocation.grantId = cleanupAuthorization.id;
      return { ...record, autoCleanup: enabled ? undefined : false, cleanupAuthorization };
    });
    if (revocation && this.revocations.get(projectId) === revocation)
      this.revocations.delete(projectId);
    return saved;
  }
}
