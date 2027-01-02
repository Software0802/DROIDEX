import {
  PROJECT_PROTOCOL_VERSION,
  type FirstMateMigrationOutcome,
  type FirstMateMigrationPreview,
  type ProjectAccessChange,
  type ProjectCleanupPreviewEntry,
  type ProjectConditionEvidenceInput,
  type ProjectConditionInput,
  type ProjectContext,
  type ProjectEnvironment,
  type ProjectUsage,
  type ProjectContextChange,
  type ProjectDetailView,
  type ProjectMergeProofInput,
  type ProjectMark,
  type ProjectMemoryDraft,
  type ProjectPreferenceChange,
  type ProjectPlan,
  type ProjectTaskCommitContributorInput,
  type ProjectTold,
  type ProjectView,
  type ProviderKind,
} from '@droidex/protocol';
import { requestProject } from './client';

export interface ProjectLeadChoice {
  provider: ProviderKind;
  modelId?: string;
}

// Checking out a large repository for the Project can outlast the usual wait.
export async function createProject(input: {
  name: string;
  goal: string;
  cwd: string;
  lead: ProjectLeadChoice;
  mark: ProjectMark;
}): Promise<ProjectView> {
  const reply = await requestProject(
    'project.result',
    (requestId) => ({
      type: 'project.create',
      requestId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
      ...input,
    }),
    null,
  );
  if (!reply.project) throw new Error('DROIDEX did not return the new Project.');
  return reply.project;
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.rename',
    requestId,
    projectId,
    name,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function setProjectLook(
  projectId: string,
  look: { pinned?: boolean; mark?: ProjectMark },
): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.look.set',
    requestId,
    projectId,
    ...look,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

/** Saves the screens to the Library first, so it waits as long as that takes. */
export async function approveDesign(projectId: string, taskId: string): Promise<void> {
  await requestProject(
    'project.result',
    (requestId) => ({
      type: 'project.design.approve',
      requestId,
      projectId,
      taskId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }),
    null,
  );
}

export async function setProjectPreference(
  projectId: string,
  change: ProjectPreferenceChange,
): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.preferences.set',
    requestId,
    projectId,
    change,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function setProjectCleanup(projectId: string, enabled: boolean): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.cleanup.set',
    requestId,
    projectId,
    enabled,
    ...(enabled && { scope: 'merged-task-resources-v2' as const }),
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function setProjectAccess(
  projectId: string,
  change: ProjectAccessChange,
): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.access.set',
    requestId,
    projectId,
    change,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

// A model on the lead's own harness may apply only after the lead's turn, so
// the answer can take as long as that turn.
export async function setProjectLead(projectId: string, lead: ProjectLeadChoice): Promise<void> {
  await requestProject(
    'project.result',
    (requestId) => ({
      type: 'project.lead.set',
      requestId,
      projectId,
      lead,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }),
    null,
  );
}

export async function archiveProject(projectId: string, archived: boolean): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.archive',
    requestId,
    projectId,
    archived,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function deleteProject(projectId: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.delete',
    requestId,
    projectId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

/** The user accepts a task DROIDEX finished on its merged pull request. */
export async function acceptProjectTask(projectId: string, taskId: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.task.accept',
    requestId,
    projectId,
    taskId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function continueProjectWorker(projectId: string, workerId: string): Promise<void> {
  await requestProject(
    'project.result',
    (requestId) => ({
      type: 'project.worker.continue',
      requestId,
      projectId,
      workerId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }),
    null,
  );
}

export async function messageProject(projectId: string, text: string): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.message',
    requestId,
    projectId,
    text,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

/** Resolves to who got it; delivery can take as long as a turn starts, so it is not timed out. */
export async function tellProject(
  projectId: string,
  messageId: string,
  text: string,
  retry: boolean,
): Promise<ProjectTold[]> {
  const { told } = await requestProject(
    'project.result',
    (requestId) => ({
      type: 'project.tell',
      requestId,
      projectId,
      messageId,
      text,
      retry,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }),
    null,
  );
  if (!told) throw new Error('DROIDEX did not say who received it. Check the Project chat.');
  return told;
}

export async function answerProject(
  projectId: string,
  waitingId: string,
  answer: string,
): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.answer',
    requestId,
    projectId,
    waitingId,
    answer,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function readProjectPlan(projectId: string): Promise<ProjectPlan | null> {
  return (
    await requestProject('project.plan.result', (requestId) => ({
      type: 'project.plan.read',
      requestId,
      projectId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).plan;
}

/** A worker's newest to-do list, however far back in its chat; null if it never listed one. */
export async function readWorkerPlan(
  projectId: string,
  appSessionId: string,
): Promise<string | null> {
  const reply = await requestProject('project.worker.plan.result', (requestId) => ({
    type: 'project.worker.plan.read',
    requestId,
    projectId,
    appSessionId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
  return reply.todos;
}

export function readProjectFile(projectId: string, path: string) {
  return requestProject('project.file.result', (requestId) => ({
    type: 'project.file.read',
    requestId,
    projectId,
    path,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function readProjectWorkerDiff(projectId: string, workerId: string) {
  const { diff } = await requestProject('project.worker.diff.result', (requestId) => ({
    type: 'project.worker.diff.read',
    requestId,
    projectId,
    workerId,
  }));
  return diff;
}

export async function readProjectContext(
  projectId: string,
  memoryDraft?: ProjectMemoryDraft,
): Promise<ProjectContext> {
  return (
    await requestProject('project.context.result', (requestId) => ({
      type: 'project.context.read',
      requestId,
      projectId,
      ...(memoryDraft && { memoryDraft }),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).context;
}

export async function searchProjectNotes(projectId: string, query: string): Promise<string[]> {
  return (
    await requestProject('project.notes.result', (requestId) => ({
      type: 'project.notes.search',
      requestId,
      projectId,
      query,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).paths;
}

export async function readProjectEnvironment(projectId: string): Promise<ProjectEnvironment> {
  return (
    await requestProject('project.environment.result', (requestId) => ({
      type: 'project.environment.read',
      requestId,
      projectId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).environment;
}

export async function readProjectUsage(projectId: string): Promise<ProjectUsage> {
  return (
    await requestProject('project.usage.result', (requestId) => ({
      type: 'project.usage.read',
      requestId,
      projectId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).usage;
}

export async function changeProjectContext(
  projectId: string,
  change: ProjectContextChange,
): Promise<void> {
  await requestProject('project.result', (requestId) => ({
    type: 'project.context.change',
    requestId,
    projectId,
    change,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  }));
}

export async function readProjectDetail(projectId: string): Promise<ProjectDetailView> {
  return (
    await requestProject('project.detail.result', (requestId) => ({
      type: 'project.detail.read',
      requestId,
      projectId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).detail;
}

export async function previewProjectCleanup(
  projectId: string,
): Promise<ProjectCleanupPreviewEntry[]> {
  return (
    await requestProject('project.cleanup.preview.result', (requestId) => ({
      type: 'project.cleanup.preview',
      requestId,
      projectId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).previews;
}

export async function updateProjectConditions(
  projectId: string,
  expectedRevision: number,
  conditions: ProjectConditionInput[],
): Promise<ProjectView | undefined> {
  return (
    await requestProject('project.result', (requestId) => ({
      type: 'project.conditions.update',
      requestId,
      projectId,
      expectedRevision,
      conditions,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).project;
}

export async function decideProjectRestriction(
  projectId: string,
  input: {
    expectedRevision: number;
    restrictionId: string;
    decision: 'confirm-block' | 'narrow' | 'revoke';
    verbatim: string;
    narrowedKinds?: (
      | 'local-only'
      | 'no-cloud'
      | 'no-outbound'
      | 'no-network'
      | 'no-delete'
      | 'no-merge'
      | 'no-publish'
    )[];
  },
): Promise<ProjectView | undefined> {
  return (
    await requestProject('project.result', (requestId) => ({
      type: 'project.restriction.decide',
      requestId,
      projectId,
      ...input,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).project;
}

export async function retryProjectRestrictionSave(
  projectId: string,
  expectedRevision?: number,
): Promise<ProjectView | undefined> {
  return (
    await requestProject('project.result', (requestId) => ({
      type: 'project.restriction.retry_save',
      requestId,
      projectId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).project;
}

export async function recordProjectEvidence(
  projectId: string,
  input: {
    conditionId: string;
    evidence: ProjectConditionEvidenceInput;
    expectedRevision?: number;
  },
): Promise<ProjectView | undefined> {
  return (
    await requestProject('project.result', (requestId) => ({
      type: 'project.evidence.record',
      requestId,
      projectId,
      conditionId: input.conditionId,
      evidence: input.evidence,
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).project;
}

export async function verifyProjectMergeProof(
  projectId: string,
  input: {
    conditionId: string;
    mergeProof: ProjectMergeProofInput;
    forTaskId?: string;
    forTaskRevision: number;
    forConditionRevision: number;
    note?: string;
    expectedRevision?: number;
  },
): Promise<ProjectView | undefined> {
  return (
    await requestProject('project.result', (requestId) => ({
      type: 'project.merge_proof.verify',
      requestId,
      projectId,
      conditionId: input.conditionId,
      mergeProof: input.mergeProof,
      ...(input.forTaskId !== undefined ? { forTaskId: input.forTaskId } : {}),
      forTaskRevision: input.forTaskRevision,
      forConditionRevision: input.forConditionRevision,
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).project;
}

export async function recordProjectTaskCommit(
  projectId: string,
  input: {
    taskId: string;
    commit: string;
    contributor?: ProjectTaskCommitContributorInput;
    expectedRevision?: number;
  },
): Promise<ProjectView | undefined> {
  return (
    await requestProject('project.result', (requestId) => ({
      type: 'project.task_commit.record',
      requestId,
      projectId,
      taskId: input.taskId,
      commit: input.commit,
      ...(input.contributor !== undefined ? { contributor: input.contributor } : {}),
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).project;
}

export async function previewProjectMemoryMigration(
  projectId?: string,
): Promise<FirstMateMigrationPreview> {
  return (
    await requestProject('project.memory_migration.preview.result', (requestId) => ({
      type: 'project.memory_migration.preview',
      requestId,
      ...(projectId !== undefined ? { projectId } : {}),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).preview;
}

export async function runProjectMemoryMigration(
  projectId?: string,
): Promise<FirstMateMigrationOutcome> {
  return (
    await requestProject('project.memory_migration.result', (requestId) => ({
      type: 'project.memory_migration.run',
      requestId,
      ...(projectId !== undefined ? { projectId } : {}),
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).outcome;
}

export async function undoProjectMemoryMigration(): Promise<FirstMateMigrationOutcome> {
  return (
    await requestProject('project.memory_migration.result', (requestId) => ({
      type: 'project.memory_migration.undo',
      requestId,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).outcome;
}

export async function downgradeProjectMemoryToLegacy(
  restoreLeadInstructions = true,
): Promise<FirstMateMigrationOutcome> {
  return (
    await requestProject('project.memory_migration.result', (requestId) => ({
      type: 'project.memory_migration.downgrade',
      requestId,
      restoreLeadInstructions,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    }))
  ).outcome;
}
