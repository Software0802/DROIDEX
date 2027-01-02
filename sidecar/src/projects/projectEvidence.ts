/**
 * Checks acceptance evidence against what really exists: Git objects in the
 * task's checkouts, files in the Library and members of the Project. Nothing a
 * model says about a commit, a file or a reviewer is taken on trust.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';

import type { LibraryService } from '../library/LibraryService.js';
import {
  applyConditionEvidenceToRecord,
  applyTaskCommitToRecord,
  normalizeModelFamily,
  safeGitReadOnly,
  verifyMergeProofInRepo,
  type MergeProofInput,
} from './projectProofs.js';
import { parsePlan } from './formats.js';
import type {
  AcceptanceCondition,
  ConditionEvidence,
  EvidenceReviewer,
  ProjectRecord,
  ProjectTask,
  ProjectWorker,
} from './types.js';

export type ArtifactSource = Pick<LibraryService, 'readArtifact' | 'resolveObjectFile'>;

const isReviewerWorker = (worker: Pick<ProjectWorker, 'label'>) =>
  worker.label.toLowerCase() === 'reviewer';

const authorWorkers = (record: ProjectRecord, taskId: string | undefined) =>
  record.tasks
    .filter((task) => taskId === undefined || task.id === taskId)
    .flatMap((task) => task.workers)
    .filter((worker) => !isReviewerWorker(worker) && (worker.worktree ?? worker.branch));

async function commitOf(cwd: string, revision: string): Promise<string | undefined> {
  try {
    return await safeGitReadOnly(cwd, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
  } catch {
    return undefined;
  }
}

async function isAncestor(cwd: string, commit: string, of: string): Promise<boolean> {
  try {
    await safeGitReadOnly(cwd, ['merge-base', '--is-ancestor', commit, of]);
    return true;
  } catch {
    return false;
  }
}

/** A commit already holds `head` when it descends from it or has exactly the same files. */
async function holds(cwd: string, commit: string, head: string) {
  if (head === commit) return true;
  if (await isAncestor(cwd, head, commit)) return true;
  const tree = (revision: string) => safeGitReadOnly(cwd, ['rev-parse', `${revision}^{tree}`]);
  return (await tree(head)) === (await tree(commit));
}

// A reproduction shows the state before the fix, so later commits do not outdate it.
const beforeTheFix = (condition: AcceptanceCondition) =>
  condition.independentOfFixSource === true || condition.kind === 'reproduction';

/**
 * Where the work a condition covers stands now: one commit per author checkout
 * (the checkout's HEAD, or its branch once the folder is gone), or the Project
 * folder's HEAD when no author has a checkout.
 */
async function scopeHeads(record: ProjectRecord, taskId: string | undefined, folder = true) {
  const workers = authorWorkers(record, taskId);
  const heads = await Promise.all(
    workers.map(async ({ worktree, branch, cleanup }) => {
      // A removed checkout ended where it was checked, and nothing more can land in it.
      if (cleanup?.state === 'removed') return cleanup.head;
      if (worktree && existsSync(worktree)) return commitOf(worktree, 'HEAD');
      return branch ? commitOf(record.cwd, `refs/heads/${branch}`) : undefined;
    }),
  );
  if (!workers.length && folder) heads.push(await commitOf(record.cwd, 'HEAD'));
  return {
    heads: [...new Set(heads.filter((head): head is string => head !== undefined))],
    complete: heads.every((head) => head !== undefined),
  };
}

/** The branch a merge has to land on: the Project's own, or the folder's current one. */
async function mergeTargetRef(record: ProjectRecord): Promise<string> {
  const branch = record.integrationBranch;
  if (branch) return branch.startsWith('refs/') ? branch : `refs/heads/${branch}`;
  try {
    return await safeGitReadOnly(record.cwd, ['symbolic-ref', '--quiet', 'HEAD']);
  } catch {
    throw new Error(
      'MERGE_TARGET_UNKNOWN: This Project has no integration branch to verify against.',
    );
  }
}

/**
 * A commit counts only when it exists and, unless the condition is about the
 * state before the fix, holds everything the task's authors have committed.
 */
export async function verifyCommit(
  record: ProjectRecord,
  condition: AcceptanceCondition,
  revision: string,
  // A merged source stays behind the folder's HEAD, so only checkouts bound it.
  merged = false,
): Promise<{ commit: string; heads: string[] }> {
  const commit = await commitOf(record.cwd, revision);
  if (!commit) {
    throw new Error(`EVIDENCE_COMMIT_NOT_FOUND: ${revision} is not a commit in this Project.`);
  }
  const { heads, complete } = await scopeHeads(record, condition.boundTaskId, !merged);
  const reachable = await Promise.all(heads.map((head) => isAncestor(record.cwd, commit, head)));
  if (heads.length && !reachable.some(Boolean)) {
    throw new Error(
      `EVIDENCE_COMMIT_OUTSIDE_TASK: ${revision} is not in the history of this task's checkouts.`,
    );
  }
  if (!beforeTheFix(condition)) {
    const covered = await Promise.all(heads.map((head) => holds(record.cwd, commit, head)));
    if (!complete || !covered.every(Boolean)) {
      throw new Error(
        `STALE_SOURCE_COMMIT: The task's checkouts have work that ${revision} does not contain. Verify the latest commit.`,
      );
    }
  }
  return { commit, heads };
}

async function fileSha256(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The Library version must exist, belong to this Project and task, and match the digest. */
async function verifyArtifact(
  library: ArtifactSource | undefined,
  record: ProjectRecord,
  taskId: string | undefined,
  artifact: { id: string; version: number; sha256: string },
): Promise<void> {
  if (!library) {
    throw new Error('ARTIFACT_UNVERIFIABLE: The Library is unavailable, so this stays unverified.');
  }
  let found: ReturnType<ArtifactSource['readArtifact']>;
  try {
    found = library.readArtifact(artifact.id, artifact.version);
  } catch (error) {
    throw new Error(
      `ARTIFACT_NOT_FOUND: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const { projectId, appSessionId } = found.artifact;
  if (projectId !== record.id) {
    throw new Error('ARTIFACT_OUTSIDE_PROJECT: That Library item belongs to another Project.');
  }
  const owners = record.tasks
    .filter((task) => taskId === undefined || task.id === taskId)
    .flatMap((task) => task.workers.map((worker) => worker.appSessionId));
  if (appSessionId && appSessionId !== record.lead.appSessionId && !owners.includes(appSessionId)) {
    throw new Error('ARTIFACT_OUTSIDE_TASK: That Library item was saved by another task.');
  }
  const file = library.resolveObjectFile(artifact.id, artifact.version);
  if (!file) throw new Error('ARTIFACT_NOT_FOUND: The file for that version is missing.');
  if ((await fileSha256(file.path)) !== artifact.sha256.toLowerCase()) {
    throw new Error('ARTIFACT_DIGEST_MISMATCH: The digest does not match the saved file.');
  }
}

/**
 * The reviewer is a member of this Project who finished a review of this work.
 * Its model family comes from the model it really ran, never from the claim.
 */
async function verifyReviewer(
  record: ProjectRecord,
  taskId: string | undefined,
  actorId: string,
  reviewTaskIds: ReadonlySet<string>,
  commit: string | undefined,
): Promise<EvidenceReviewer> {
  const found = record.tasks
    .flatMap((task) => task.workers.map((worker) => ({ task, worker })))
    .find(({ worker }) => worker.id === actorId || worker.appSessionId === actorId);
  if (!found || !(isReviewerWorker(found.worker) || reviewTaskIds.has(found.task.id))) {
    throw new Error(`REVIEWER_NOT_A_MEMBER: ${actorId} is not a reviewer in this Project.`);
  }
  const { task, worker } = found;
  if (task.id !== taskId && !reviewTaskIds.has(task.id)) {
    throw new Error(`REVIEWER_NOT_A_MEMBER: ${actorId} reviews another task.`);
  }
  if (!worker.started || worker.state !== 'done') {
    throw new Error(`REVIEW_NOT_FINISHED: ${worker.id} has not reported a finished review.`);
  }
  if (commit && worker.worktree) {
    const head = existsSync(worker.worktree)
      ? await commitOf(worker.worktree, 'HEAD')
      : await commitOf(record.cwd, `refs/heads/${worker.branch ?? ''}`);
    if (!head || !(await isAncestor(record.cwd, commit, head))) {
      throw new Error(`REVIEW_STALE_AFTER_EDIT: ${worker.id} never had ${commit} to review.`);
    }
  }
  return {
    workerId: worker.id,
    actorId: worker.appSessionId ?? worker.id,
    tool: worker.harness,
    ...(worker.modelId ? { model: worker.modelId } : {}),
    modelFamily: normalizeModelFamily({ model: worker.modelId, tool: worker.harness }),
  };
}

const lines = (text: string) => text.split('\n').filter(Boolean);

/** Whether a later commit on the target put any file of the change back as it was before. */
async function revertedSince(cwd: string, before: string, merge: string, target: string) {
  const changed = lines(
    await safeGitReadOnly(cwd, ['diff', '--name-only', '--no-renames', before, merge]),
  );
  if (!changed.length) return false;
  const differs = async (from: string) =>
    new Set(
      lines(await safeGitReadOnly(cwd, ['diff', '--name-only', '--no-renames', from, target])),
    );
  const [sinceBefore, sinceMerge] = await Promise.all([differs(before), differs(merge)]);
  return changed.some((file) => !sinceBefore.has(file) && sinceMerge.has(file));
}

/**
 * Replaces everything the caller claimed about reachability, reverts, checks and
 * receipts with what this repository shows. Squash, rebase and cherry-pick are
 * accepted only when redoing the merge on the actual parent gives the same tree.
 */
export async function observedMergeInput(
  record: ProjectRecord,
  input: MergeProofInput,
): Promise<MergeProofInput> {
  const cwd = record.cwd;
  const target = await mergeTargetRef(record);
  const claimed = input.actualTargetRef.replace(/^refs\/heads\//, '');
  const expected =
    claimed === target.replace(/^refs\/heads\//, '') ? target : input.actualTargetRef;
  const [merge, parent, source] = await Promise.all(
    [input.mergeCommit ?? '', input.expectedTargetParent, input.expectedSourceCommit].map(
      (revision) => commitOf(cwd, revision),
    ),
  );
  const observed: MergeProofInput = {
    ...input,
    expectedTargetRef: target,
    actualTargetRef: expected,
    verificationMode: 'real-git',
    provenanceMapping: null,
    reconstructionDiffProof: null,
    contentEqual: false,
    checkBaselineCommit: null,
    checkCoversMergeCommit: false,
    packageReceipt: null,
    releaseReceipt: null,
    reachableOnCurrentTarget: false,
    revertedOnCurrentTarget: false,
  };
  if (expected !== target) return observed;
  // The object check that follows names what is missing.
  if (!merge || !parent || !source) return { ...observed, reachableOnCurrentTarget: true };
  observed.reachableOnCurrentTarget = await isAncestor(cwd, merge, target);
  observed.revertedOnCurrentTarget =
    observed.reachableOnCurrentTarget && (await revertedSince(cwd, parent, merge, target));
  if (input.mergeMethod !== 'merge-commit') {
    let rebuilt: string | undefined;
    try {
      rebuilt = lines(
        await safeGitReadOnly(cwd, ['merge-tree', '--write-tree', parent, source]),
      )[0];
    } catch {
      // A conflict means this parent and source cannot produce the commit unaided.
    }
    const [tree, parentTree] = await Promise.all(
      [merge, parent].map((commit) => safeGitReadOnly(cwd, ['rev-parse', `${commit}^{tree}`])),
    );
    if (rebuilt && rebuilt === tree && tree !== parentTree) {
      observed.provenanceMapping = { sourceCommit: source, targetCommit: merge };
      observed.reconstructionDiffProof = {
        rebasedOntoActualParent: parent,
        reconstructedTree: rebuilt,
        exactTreeMatch: true,
      };
    }
  }
  return {
    ...observed,
    resultTree:
      input.resultTree ?? (await safeGitReadOnly(cwd, ['rev-parse', `${merge}^{tree}`])).trim(),
    mergeCommit: merge,
    expectedTargetParent: parent,
    expectedSourceCommit: source,
    actualFirstParent: (await commitOf(cwd, `${merge}^1`)) ?? null,
    actualSecondParent: (await commitOf(cwd, `${merge}^2`)) ?? null,
  };
}

const latest = (condition: AcceptanceCondition): ConditionEvidence | undefined =>
  condition.evidence.at(-1);

function outdated(
  condition: AcceptanceCondition,
  reason: string,
  revision: number,
  now: number,
): AcceptanceCondition {
  return {
    ...condition,
    status: 'needs-check',
    invalidatedReason: reason,
    staleHistory: [
      ...(condition.staleHistory ?? []),
      {
        conditionRevision: condition.conditionRevision,
        taskRevision: condition.boundTaskRevision ?? revision,
        invalidatedAt: now,
        reason,
        evidence: condition.evidence,
      },
    ],
    updatedAt: now,
  };
}

async function mergeGone(cwd: string, parent: string, commit: string, target: string) {
  if (!(await isAncestor(cwd, commit, target)))
    return 'The merge is no longer on its target branch';
  if (await revertedSince(cwd, parent, commit, target))
    return 'The merge was reverted on its target branch';
  return undefined;
}

/** The delivery page's merge stage, which can outlive the condition that proved it. */
async function refreshMergeStage(record: ProjectRecord, now: number): Promise<ProjectRecord> {
  const stages = record.deliveryStages;
  const merge = stages?.merge;
  if (merge?.status !== 'verified' || !merge.commit || !merge.targetRef) return record;
  const reason = await mergeGone(record.cwd, `${merge.commit}^`, merge.commit, merge.targetRef);
  if (!reason) return record;
  return {
    ...record,
    deliveryStages: {
      ...stages,
      merge: { ...merge, status: 'needs-check', summary: reason, updatedAt: now },
    },
  };
}

/** Why evidence that was good when recorded no longer describes the work. */
async function movedSince(
  record: ProjectRecord,
  condition: AcceptanceCondition,
  library: ArtifactSource | undefined,
): Promise<{ reason: string; commit?: string } | undefined> {
  const evidence = latest(condition);
  if (!evidence) return undefined;
  if (evidence.libraryObjectId && library) {
    try {
      const current = library.readArtifact(evidence.libraryObjectId).artifact.currentVersion;
      if (current !== evidence.libraryObjectVersion)
        return { reason: 'The Library item has a newer version than the one accepted' };
    } catch {
      return { reason: 'The accepted Library item can no longer be read' };
    }
  }
  if (evidence.merge) {
    const { commit, parent, targetRef } = evidence.merge;
    const reason = await mergeGone(record.cwd, parent, commit, targetRef);
    if (reason) return { reason };
  }
  const accepted = evidence.heads;
  if (!accepted?.length || beforeTheFix(condition)) return undefined;
  const { heads, complete } = await scopeHeads(record, condition.boundTaskId, !evidence.merge);
  for (const head of heads) {
    const known = await Promise.all(accepted.map((entry) => holds(record.cwd, entry, head)));
    if (!known.some(Boolean)) return { reason: 'New commits after acceptance', commit: head };
  }
  if (complete) return undefined;
  // A merged checkout may have been removed with its branch: nothing can move there.
  try {
    const target = await mergeTargetRef(record);
    const merged = await Promise.all(
      accepted.map((entry) => isAncestor(record.cwd, entry, target)),
    );
    if (merged.every(Boolean)) return undefined;
  } catch {
    // No target to prove it against.
  }
  return { reason: 'The task checkout can no longer be read' };
}

/** Marks every satisfied condition whose work moved since it was accepted. */
export async function refreshAcceptance(
  record: ProjectRecord,
  library: ArtifactSource | undefined,
  now: number,
): Promise<ProjectRecord> {
  let next = await refreshMergeStage(record, now);
  for (const condition of record.conditions ?? []) {
    if (condition.status !== 'satisfied') continue;
    const moved = await movedSince(record, condition, library);
    if (!moved) continue;
    const task: ProjectTask | undefined = next.tasks.find(
      (entry) => entry.id === condition.boundTaskId,
    );
    if (task && moved.commit)
      next = applyTaskCommitToRecord(next, task.id, moved.commit, undefined, now);
    next = {
      ...next,
      conditions: next.conditions?.map((entry) =>
        entry.id === condition.id && entry.status === 'satisfied'
          ? outdated(entry, moved.reason, task?.taskRevision ?? 1, now)
          : entry,
      ),
      ...(task
        ? {
            tasks: next.tasks.map((entry) =>
              entry.id === task.id
                ? { ...entry, verificationStatus: 'new-commits-after-verification' as const }
                : entry,
            ),
          }
        : {}),
    };
  }
  return next;
}

/** Where a claim is checked beyond the record itself. */
export interface EvidenceSources {
  library: ArtifactSource | undefined;
  folder: { readIfPresent(id: string, path: string): Promise<{ content: string } | undefined> };
}

/** Evidence as the repository, Library and member list support it, or a refusal. */
export async function verifiedEvidence(
  record: ProjectRecord,
  conditionId: string,
  claim: Parameters<typeof applyConditionEvidenceToRecord>[2],
  sources: EvidenceSources,
): Promise<Parameters<typeof applyConditionEvidenceToRecord>[2]> {
  const condition = record.conditions?.find((entry) => entry.id === conditionId);
  if (!condition) throw new Error(`Acceptance condition ${conditionId} does not exist.`);
  const evidence = { ...claim };
  delete evidence.heads;
  delete evidence.reviewer;
  delete evidence.merge;
  delete evidence.precomputedMergeVerification;
  const taskId = condition.boundTaskId;
  if (evidence.mergeProofInput) {
    const observed = await observedMergeInput(record, evidence.mergeProofInput);
    const verification = await verifyMergeProofInRepo(record.cwd, observed);
    evidence.mergeProofInput = observed;
    evidence.precomputedMergeVerification = verification;
    if (verification.allowed) {
      evidence.sourceCommit = observed.expectedSourceCommit;
      evidence.merge = {
        commit: observed.mergeCommit ?? '',
        parent: observed.expectedTargetParent,
        targetRef: await mergeTargetRef(record),
      };
    }
  }
  const claimedCommit = evidence.sourceCommit ?? evidence.candidateTree;
  if (evidence.candidateTree && !evidence.sourceCommit) {
    throw new Error('EVIDENCE_ANCHOR_REQUIRED: Name the commit, not only its tree.');
  }
  if (claimedCommit) {
    const { commit, heads } = await verifyCommit(
      record,
      condition,
      claimedCommit,
      evidence.merge !== undefined,
    );
    evidence.sourceCommit = commit;
    evidence.heads = heads;
  }
  if (
    evidence.libraryObjectId &&
    evidence.libraryObjectVersion !== undefined &&
    evidence.contentSha256
  ) {
    await verifyArtifact(sources.library, record, taskId, {
      id: evidence.libraryObjectId,
      version: evidence.libraryObjectVersion,
      sha256: evidence.contentSha256,
    });
  }
  if (condition.kind === 'independent-review' || evidence.kind === 'independent-review') {
    const candidate = evidence.reviewerCandidate;
    if (!candidate) {
      throw new Error('REVIEW_IDENTITY_REQUIRED: Name the reviewer who checked this version.');
    }
    const file = await sources.folder.readIfPresent(record.id, 'PLAN.md');
    const plan = file ? parsePlan(file.content) : undefined;
    const reviewTasks = new Set(
      plan?.ok
        ? plan.value.tasks.filter((spec) => spec.reviews === taskId).map((spec) => spec.id)
        : [],
    );
    const reviewer = await verifyReviewer(
      record,
      taskId,
      candidate.actorId,
      reviewTasks,
      evidence.sourceCommit,
    );
    evidence.reviewer = reviewer;
    evidence.reviewerCandidate = {
      ...candidate,
      actorId: reviewer.actorId,
      tool: reviewer.tool,
      vendor: undefined,
      model: reviewer.model,
      modelFamily: reviewer.modelFamily,
    };
  }
  return evidence;
}

/** Keeps what a verified merge was checked against on the evidence just recorded. */
export function anchorEvidence(
  record: ProjectRecord,
  conditionId: string,
  heads: string[],
  merge: { mergeCommit?: string | null; expectedTargetParent: string; expectedTargetRef: string },
): ProjectRecord {
  const { mergeCommit, expectedTargetParent: parent, expectedTargetRef: targetRef } = merge;
  if (!mergeCommit) return record;
  return {
    ...record,
    conditions: record.conditions?.map((condition) =>
      condition.id === conditionId
        ? {
            ...condition,
            evidence: condition.evidence.map((entry, index) =>
              index === condition.evidence.length - 1
                ? { ...entry, heads, merge: { commit: mergeCommit, parent, targetRef } }
                : entry,
            ),
          }
        : condition,
    ),
  };
}
