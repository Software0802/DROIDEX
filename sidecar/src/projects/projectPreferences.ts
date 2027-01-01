import type {
  ProjectEnvironmentChange,
  ProjectPreferenceChange,
  ProjectRole,
} from '@droidex/protocol';
import { harnessNames as names } from '../providers/harnessNames.js';
import type { Named, WorkShape } from './dispatchRouting.js';
import { dropProjectStops } from './dispatchStops.js';
import type { ProjectRecord } from './types.js';
import { changeUnattended } from './unattended.js';

/** The setting that places this work. Screens with no model of their own go where other workers do. */
function settingFor(
  record: Pick<ProjectRecord, 'models'> | undefined,
  { kind, design }: Pick<WorkShape, 'kind' | 'design'>,
) {
  let role: ProjectRole = kind === 'review' ? 'reviewers' : 'workers';
  if (design && record?.models?.design) role = 'design';
  return { role, choice: record?.models?.[role] };
}

/**
 * The model the Project's settings put a new worker on. Nothing when the start
 * names where to run, or the user asked for the strongest models or a redo.
 */
export function projectModel(
  record: Pick<ProjectRecord, 'models'>,
  shape: WorkShape,
  start: Named,
) {
  if (start.model || start.harness || start.profile || shape.asked || shape.redo) return undefined;
  const { role, choice } = settingFor(record, shape);
  if (!choice) return undefined;
  const { provider, modelId, effort } = choice;
  return {
    named: { harness: provider, model: modelId, project: true } satisfies Named,
    /** The effort set with the model, which another model standing in does not take. */
    effort: (chosen: string) => (chosen === modelId ? effort : undefined),
    /** Why the start failed, said as a matter of the setting. Nothing else is tried. */
    explain: (error: unknown): never => {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `This Project's settings put ${role} on ${names[provider]} ${modelId}${effort ? ` at ${effort}` : ''}, and it cannot take this start: ${reason} Tell the user, who can change it in the Project's settings. Name another model only if they do.`,
        { cause: error },
      );
    },
  };
}

/** Marks a saved run as the Project's own setting, when it is still the one set. */
export function fromProject(
  record: Pick<ProjectRecord, 'models'> | undefined,
  shape: Pick<WorkShape, 'kind' | 'design'>,
  harness: string,
  modelId: string | undefined,
): { project?: true } {
  const { choice } = settingFor(record, shape);
  return choice?.provider === harness && choice.modelId === modelId ? { project: true } : {};
}

/** One setting changed, and what the lead must hear about starts it had stopped. */
export function changedPreferences(
  record: ProjectRecord,
  change: Exclude<ProjectPreferenceChange, ProjectEnvironmentChange>,
  now: number,
): { record: ProjectRecord; tell?: string } {
  if (change.kind === 'unattended') return changeUnattended(record, change.enabled, now);
  if (change.kind === 'auto-approve')
    return { record: { ...record, autoApprove: change.enabled ? undefined : false } };
  if (change.kind === 'notify')
    return { record: { ...record, notify: change.notify ?? undefined } };
  const saved: ProjectRecord['models'] = {
    ...record.models,
    [change.role]: change.model ?? undefined,
  };
  const { workers, reviewers, design } = saved;
  const models = {
    ...(workers && { workers }),
    ...(reviewers && { reviewers }),
    ...(design && { design }),
  };
  return dropProjectStops({
    ...record,
    models: Object.keys(models).length ? models : undefined,
  });
}
