import { randomUUID } from 'node:crypto';
import type { ProjectPlan } from '@droidex/protocol';

import type {
  AcceptanceCondition,
  ConditionEvidence,
  ContributorIdentity,
  DeliveryStagesState,
  MergeMethod,
  ProjectRecord,
  ProjectTask,
  ProjectWorker,
  StaleConditionRecord,
} from './types.js';

export type ModelFamily =
  | 'anthropic-claude'
  | 'openai-gpt'
  | 'google-gemini'
  | 'deepseek'
  | 'alibaba-qwen'
  | 'meta-llama'
  | 'unknown';

export interface ModelIdentityInput {
  model?: string | null;
  vendor?: string | null;
  modelFamily?: string | null;
  tool?: string | null;
}

/**
 * Normalizes model identity across different CLI tools/harnesses (e.g. Droid, Claude Code, Codex)
 * into a canonical underlying model family. Unrecognized or opaque wrappers resolve to `'unknown'`.
 */
export function normalizeModelFamily(input: ModelIdentityInput): ModelFamily {
  const explicit = input.modelFamily?.trim().toLowerCase();
  if (explicit && explicit !== 'unknown') {
    if (explicit.includes('claude') || explicit.includes('anthropic')) return 'anthropic-claude';
    if (explicit.includes('openai') || explicit.includes('gpt') || explicit.includes('codex'))
      return 'openai-gpt';
    if (explicit.includes('gemini') || explicit.includes('google')) return 'google-gemini';
    if (explicit.includes('deepseek')) return 'deepseek';
    if (explicit.includes('qwen') || explicit.includes('alibaba')) return 'alibaba-qwen';
    if (explicit.includes('llama') || explicit.includes('meta')) return 'meta-llama';
  }
  const model = input.model?.trim().toLowerCase() ?? '';
  const vendor = input.vendor?.trim().toLowerCase() ?? '';
  if (/claude|sonnet|opus|haiku/.test(model) || vendor === 'anthropic') return 'anthropic-claude';
  if (/(?:^|[-_/])(gpt|o1|o3|o4|codex)|gpt-|chatgpt/.test(model) || vendor === 'openai')
    return 'openai-gpt';
  if (model.includes('gemini') || vendor === 'google') return 'google-gemini';
  if (model.includes('deepseek') || vendor === 'deepseek') return 'deepseek';
  if (model.includes('qwen') || vendor === 'alibaba') return 'alibaba-qwen';
  if (model.includes('llama') || vendor === 'meta') return 'meta-llama';
  return 'unknown';
}

export interface ReviewCandidate {
  actorId: string;
  tool?: string;
  vendor?: string;
  model?: string;
  modelFamily?: string;
  coveredCommit?: string;
  coveredTaskRevision?: number;
  coveredObjectId?: string;
  coveredVersion?: number;
  coveredSha256?: string;
}

export interface ReviewIndependenceInput {
  authorChain: readonly ContributorIdentity[];
  candidateReviewer: ReviewCandidate;
  currentCommit?: string;
  currentTaskRevision?: number;
  currentObjectId?: string;
  currentObjectVersion?: number;
  currentSha256?: string;
  availableFamilies?: readonly ModelFamily[];
}

export interface ReviewIndependenceResult {
  verdict:
    | 'independent-review-eligible'
    | 'reviewer-rejected-in-author-chain'
    | 'reviewer-rejected-same-model-family'
    | 'waiting-for-independent-reviewer'
    | 'review-stale-after-new-commit';
  allowed: boolean;
  independentReviewEligible: boolean;
  rejectedAtSelection: boolean;
  rejectedAtAcceptance: boolean;
  integratorAddedToAuthorChain: boolean;
  candidateFamily: ModelFamily;
  authorFamilies: ModelFamily[];
  errorCode:
    | null
    | 'AUTHOR_IN_WRITE_CHAIN'
    | 'SAME_MODEL_FAMILY_CONFLICT'
    | 'UNKNOWN_OR_EXHAUSTED_MODEL_FAMILY'
    | 'REVIEW_STALE_AFTER_EDIT';
  reason?: string;
}

/**
 * Enforces full author-chain and cross-model-family review independence at BOTH
 * reviewer selection and review acceptance. Never downgrades to an ordinary check.
 */
export function evaluateReviewIndependence(
  input: ReviewIndependenceInput,
): ReviewIndependenceResult {
  const authorIds = new Set(input.authorChain.map((member) => member.actorId));
  const authorFamiliesList = input.authorChain.map((member) =>
    normalizeModelFamily({
      model: member.model,
      vendor: member.vendor,
      modelFamily: member.modelFamily,
      tool: member.tool,
    }),
  );
  const authorFamilies = [...new Set(authorFamiliesList)];
  const candidateFamily = normalizeModelFamily(input.candidateReviewer);
  const hasIntegratorEdit = input.authorChain.some((member) => member.role === 'integrator-edit');

  // 1. Content modified after review OR missing required covered anchor (commit OR artifact object+version+digest).
  const isArtifactMode =
    input.currentObjectId !== undefined ||
    input.currentObjectVersion !== undefined ||
    input.currentSha256 !== undefined;
  const commitDrifted =
    !isArtifactMode &&
    input.currentCommit !== undefined &&
    (!input.candidateReviewer.coveredCommit ||
      input.candidateReviewer.coveredCommit !== input.currentCommit);
  const revisionDrifted =
    input.currentTaskRevision !== undefined &&
    input.candidateReviewer.coveredTaskRevision !== undefined &&
    input.candidateReviewer.coveredTaskRevision !== input.currentTaskRevision;
  const objectDrifted =
    (input.currentObjectId !== undefined &&
      (!input.candidateReviewer.coveredObjectId ||
        input.candidateReviewer.coveredObjectId !== input.currentObjectId)) ||
    (input.currentObjectVersion !== undefined &&
      (input.candidateReviewer.coveredVersion === undefined ||
        input.candidateReviewer.coveredVersion !== input.currentObjectVersion)) ||
    (input.currentSha256 !== undefined &&
      (!input.candidateReviewer.coveredSha256 ||
        input.candidateReviewer.coveredSha256 !== input.currentSha256));
  const missingAnyAnchor =
    !isArtifactMode &&
    input.currentCommit === undefined &&
    !input.candidateReviewer.coveredCommit &&
    !input.candidateReviewer.coveredObjectId;

  if (commitDrifted || revisionDrifted || objectDrifted || missingAnyAnchor) {
    return {
      verdict: 'review-stale-after-new-commit',
      allowed: false,
      independentReviewEligible: false,
      rejectedAtSelection: false,
      rejectedAtAcceptance: true,
      integratorAddedToAuthorChain: hasIntegratorEdit,
      candidateFamily,
      authorFamilies,
      errorCode: 'REVIEW_STALE_AFTER_EDIT',
      reason:
        'Review is missing required covered commit/revision/artifact anchor or no longer matches the current version.',
    };
  }

  // 2. Empty / unknown author chain cannot prove independence.
  if (input.authorChain.length === 0) {
    return {
      verdict: 'waiting-for-independent-reviewer',
      allowed: false,
      independentReviewEligible: false,
      rejectedAtSelection: true,
      rejectedAtAcceptance: true,
      integratorAddedToAuthorChain: false,
      candidateFamily,
      authorFamilies,
      errorCode: 'UNKNOWN_OR_EXHAUSTED_MODEL_FAMILY',
      reason:
        'Author chain is empty or unknown; cannot verify independent review without identified authors.',
    };
  }

  // 3. Full write/handoff/conflict-resolution/old-draft/integrator author chain check.
  if (authorIds.has(input.candidateReviewer.actorId)) {
    return {
      verdict: 'reviewer-rejected-in-author-chain',
      allowed: false,
      independentReviewEligible: false,
      rejectedAtSelection: true,
      rejectedAtAcceptance: true,
      integratorAddedToAuthorChain: hasIntegratorEdit,
      candidateFamily,
      authorFamilies,
      errorCode: 'AUTHOR_IN_WRITE_CHAIN',
      reason: `Reviewer "${input.candidateReviewer.actorId}" participated in the author chain.`,
    };
  }

  // 3. Unknown reviewer model family or exhausted pool cannot qualify as independent.
  if (candidateFamily === 'unknown' || authorFamilies.includes('unknown')) {
    return {
      verdict: 'waiting-for-independent-reviewer',
      allowed: false,
      independentReviewEligible: false,
      rejectedAtSelection: true,
      rejectedAtAcceptance: true,
      integratorAddedToAuthorChain: hasIntegratorEdit,
      candidateFamily,
      authorFamilies,
      errorCode: 'UNKNOWN_OR_EXHAUSTED_MODEL_FAMILY',
      reason:
        'Reviewer or author underlying model family is unknown; wait for an eligible independent reviewer.',
    };
  }

  // 4. Cross-tool same model family check (e.g., Droid + Claude vs Claude Code + Claude).
  if (authorFamilies.includes(candidateFamily)) {
    return {
      verdict: 'reviewer-rejected-same-model-family',
      allowed: false,
      independentReviewEligible: false,
      rejectedAtSelection: true,
      rejectedAtAcceptance: true,
      integratorAddedToAuthorChain: hasIntegratorEdit,
      candidateFamily,
      authorFamilies,
      errorCode: 'SAME_MODEL_FAMILY_CONFLICT',
      reason: `Reviewer family "${candidateFamily}" overlaps the author chain (${authorFamilies.join(', ')}).`,
    };
  }

  // 5. Explicit pool exhaustion check when caller supplies available families.
  if (input.availableFamilies) {
    const remaining = input.availableFamilies.filter(
      (family) => family !== 'unknown' && !authorFamilies.includes(family),
    );
    if (!remaining.includes(candidateFamily)) {
      return {
        verdict: 'waiting-for-independent-reviewer',
        allowed: false,
        independentReviewEligible: false,
        rejectedAtSelection: true,
        rejectedAtAcceptance: true,
        integratorAddedToAuthorChain: hasIntegratorEdit,
        candidateFamily,
        authorFamilies,
        errorCode: 'UNKNOWN_OR_EXHAUSTED_MODEL_FAMILY',
        reason: 'No independent model family remains available; waiting for an eligible reviewer.',
      };
    }
  }

  return {
    verdict: 'independent-review-eligible',
    allowed: true,
    independentReviewEligible: true,
    rejectedAtSelection: false,
    rejectedAtAcceptance: false,
    integratorAddedToAuthorChain: hasIntegratorEdit,
    candidateFamily,
    authorFamilies,
    errorCode: null,
  };
}

/**
 * Checks whether a candidate reviewer worker conflicts with existing builder workers or
 * the full recorded `authorChain` by actor identity or underlying model family.
 * Rejects unknown model families when an explicit `modelId` is supplied on a reviewer.
 */
export function checkWorkerModelFamilyConflict(
  existingBuilders: readonly Pick<ProjectWorker, 'id' | 'harness' | 'modelId'>[],
  candidate: Pick<ProjectWorker, 'id' | 'harness' | 'modelId'> & { actorId?: string },
  authorChain: readonly ContributorIdentity[] = [],
): string | undefined {
  const candidateFamily = normalizeModelFamily({ model: candidate.modelId });
  const hasIdentifiedBuilderFamily = existingBuilders.some(
    (builder) =>
      builder.id !== candidate.id && normalizeModelFamily({ model: builder.modelId }) !== 'unknown',
  );
  if (
    candidate.modelId &&
    candidateFamily === 'unknown' &&
    (hasIdentifiedBuilderFamily || authorChain.length > 0)
  ) {
    return `Reviewer (${candidate.harness}/${candidate.modelId}) has unknown model family; choose a reviewer with a verified independent model family.`;
  }
  const candidateActors = new Set(
    [candidate.id, candidate.actorId].filter((value): value is string => Boolean(value)),
  );
  for (const author of authorChain) {
    if (candidateActors.has(author.actorId)) {
      return `Reviewer (${author.actorId}) already participated in the author chain (${author.role}). Choose an independent reviewer.`;
    }
    const authorFamily = normalizeModelFamily({
      model: author.model,
      vendor: author.vendor,
      modelFamily: author.modelFamily,
      tool: author.tool,
    });
    if (authorFamily === 'unknown') {
      return `Author "${author.actorId}" has unknown model family; independent review cannot be verified until author identity is resolved.`;
    }
    if (candidateFamily !== 'unknown' && authorFamily === candidateFamily) {
      return `Reviewer (${candidate.harness}/${candidate.modelId ?? 'unknown'}) shares model family "${candidateFamily}" with author "${author.actorId}" (${author.tool}/${author.model ?? authorFamily}). Choose a different model family.`;
    }
  }
  if (candidateFamily === 'unknown') return undefined;
  for (const builder of existingBuilders) {
    if (builder.id === candidate.id) continue;
    const builderFamily = normalizeModelFamily({ model: builder.modelId });
    if (builderFamily !== 'unknown' && builderFamily === candidateFamily) {
      return `Reviewer (${candidate.harness}/${candidate.modelId ?? 'unknown'}) shares model family "${candidateFamily}" with builder ${builder.id} (${builder.harness}/${builder.modelId ?? 'unknown'}). Choose a different model family.`;
    }
  }
  return undefined;
}

export interface MergeProofProvenanceMapping {
  sourceCommit: string;
  targetCommit: string;
  trustedReceiptId?: string;
}

export interface MergeReconstructionProof {
  rebasedOntoActualParent: string;
  reconstructedTree: string;
  exactTreeMatch: boolean;
}

export interface MergeProofInput {
  expectedRepo: string;
  actualRepo: string;
  expectedTargetRef: string;
  actualTargetRef: string;
  expectedSourceCommit: string;
  expectedTargetParent: string;
  mergeMethod: MergeMethod;
  actualFirstParent: string | null;
  actualSecondParent: string | null;
  mergeCommit: string | null;
  resultTree: string | null;
  contentEqual?: boolean;
  provenanceMapping?: MergeProofProvenanceMapping | null;
  reconstructionDiffProof?: MergeReconstructionProof | null;
  reachableOnCurrentTarget: boolean;
  revertedOnCurrentTarget: boolean;
  revertCommit?: string | null;
  prState?: string;
  checkBaselineCommit?: string | null;
  checkCoversMergeCommit?: boolean;
  packageReceipt?: { id: string; verified?: boolean; version?: string } | null;
  releaseReceipt?: { id: string; verified?: boolean; version?: string } | null;
}

export type MergeProofErrorCode =
  | 'REPO_MISMATCH'
  | 'TARGET_REF_MISMATCH'
  | 'PARENTS_SWAPPED'
  | 'SOURCE_COMMIT_MISMATCH'
  | 'TARGET_PARENT_MISMATCH'
  | 'PR_CLOSED_WITHOUT_TARGET_ANCESTRY'
  | 'CONTENT_EQUALITY_WITHOUT_PROVENANCE'
  | 'SQUASH_MISSING_RECONSTRUCTION_PROOF'
  | 'CHERRY_PICK_MISSING_RECONSTRUCTION_PROOF'
  | 'REBASE_MISSING_RECONSTRUCTION_PROOF'
  | 'MERGE_NOT_REACHABLE_ON_TARGET'
  | 'MERGED_THEN_REVERTED';

export interface MergeProofVerification {
  verdict:
    | 'merge-verified-check-stale-release-pending'
    | 'merge-verified-release-pending'
    | 'merge-and-release-verified'
    | 'merge-proof-rejected'
    | 'invalidated-by-revert';
  allowed: boolean;
  mergeProofStatus: 'verified' | 'rejected' | 'invalidated-by-revert';
  checkCoverageStatus: 'verified' | 'stale-not-covering-combination' | 'pending-verification';
  packageStatus: 'verified' | 'pending-verification';
  releaseStatus: 'verified' | 'pending-verification';
  historicalMergePreserved: boolean;
  currentEffectiveness: 'effective' | 'reverted' | 'none';
  countsAsMerged: boolean;
  countsAsCurrentCheckPassed: boolean;
  countsAsPackaged: boolean;
  countsAsReleased: boolean;
  visibleSummary: string;
  errorCode: MergeProofErrorCode | null;
}

function rejectedMergeProof(
  errorCode: MergeProofErrorCode,
  visibleSummary: string,
): MergeProofVerification {
  return {
    verdict: 'merge-proof-rejected',
    allowed: false,
    mergeProofStatus: 'rejected',
    checkCoverageStatus: 'pending-verification',
    packageStatus: 'pending-verification',
    releaseStatus: 'pending-verification',
    historicalMergePreserved: false,
    currentEffectiveness: 'none',
    countsAsMerged: false,
    countsAsCurrentCheckPassed: false,
    countsAsPackaged: false,
    countsAsReleased: false,
    visibleSummary,
    errorCode,
  };
}

/**
 * Verifies exact Git merge provenance while keeping check, merge, package, and release
 * statuses strictly separated.
 */
export function verifyMergeProof(input: MergeProofInput): MergeProofVerification {
  if (input.expectedRepo !== input.actualRepo) {
    return rejectedMergeProof(
      'REPO_MISMATCH',
      `合入仓库不匹配（期望 ${input.expectedRepo}，实际 ${input.actualRepo}）`,
    );
  }
  if (input.expectedTargetRef !== input.actualTargetRef) {
    return rejectedMergeProof(
      'TARGET_REF_MISMATCH',
      `合入目标分支不匹配（期望 ${input.expectedTargetRef}，实际 ${input.actualTargetRef}）`,
    );
  }
  if (
    input.mergeMethod === 'none' ||
    !input.mergeCommit ||
    !input.resultTree ||
    (input.prState === 'CLOSED' && !input.reachableOnCurrentTarget)
  ) {
    return rejectedMergeProof(
      'PR_CLOSED_WITHOUT_TARGET_ANCESTRY',
      '仅 PR 关闭或缺少目标分支有效合入提交，不能计作已合入',
    );
  }
  if (input.mergeMethod === 'content-match-only') {
    return rejectedMergeProof(
      'CONTENT_EQUALITY_WITHOUT_PROVENANCE',
      '仅内容相同但缺少来源映射与实际父提交重建证明，不能计作已合入',
    );
  }

  if (input.mergeMethod === 'merge-commit') {
    if (
      input.actualFirstParent === input.expectedSourceCommit &&
      input.actualSecondParent === input.expectedTargetParent
    ) {
      return rejectedMergeProof(
        'PARENTS_SWAPPED',
        '双亲顺序对调（第一父须为目标父提交，第二父须为来源提交），拒绝沿用',
      );
    }
    if (input.actualSecondParent !== input.expectedSourceCommit) {
      return rejectedMergeProof(
        'SOURCE_COMMIT_MISMATCH',
        '合入提交的第二父与预期来源提交不一致，拒绝沿用',
      );
    }
    if (input.actualFirstParent !== input.expectedTargetParent) {
      return rejectedMergeProof(
        'TARGET_PARENT_MISMATCH',
        '合入提交的第一父与预期目标父提交不一致，拒绝沿用',
      );
    }
  } else {
    const missingCode: MergeProofErrorCode =
      input.mergeMethod === 'cherry-pick'
        ? 'CHERRY_PICK_MISSING_RECONSTRUCTION_PROOF'
        : input.mergeMethod === 'rebase'
          ? 'REBASE_MISSING_RECONSTRUCTION_PROOF'
          : 'SQUASH_MISSING_RECONSTRUCTION_PROOF';
    const mappingValid =
      input.provenanceMapping != null &&
      input.provenanceMapping.sourceCommit === input.expectedSourceCommit &&
      input.provenanceMapping.targetCommit === input.mergeCommit;
    const reconstructionValid =
      input.reconstructionDiffProof != null &&
      input.reconstructionDiffProof.rebasedOntoActualParent === input.expectedTargetParent &&
      input.reconstructionDiffProof.reconstructedTree === input.resultTree &&
      input.reconstructionDiffProof.exactTreeMatch &&
      input.actualFirstParent === input.expectedTargetParent;
    if (!mappingValid || !reconstructionValid) {
      return rejectedMergeProof(
        missingCode,
        `${input.mergeMethod} 合入缺少完整来源映射或实际父版本树重建证明，拒绝计入合入`,
      );
    }
  }

  if (!input.reachableOnCurrentTarget) {
    return rejectedMergeProof(
      'MERGE_NOT_REACHABLE_ON_TARGET',
      `合入提交 ${input.mergeCommit} 当前不在目标分支 ${input.expectedTargetRef} 历史中`,
    );
  }

  if (input.revertedOnCurrentTarget) {
    return {
      verdict: 'invalidated-by-revert',
      allowed: false,
      mergeProofStatus: 'invalidated-by-revert',
      checkCoverageStatus: 'pending-verification',
      packageStatus: 'pending-verification',
      releaseStatus: 'pending-verification',
      historicalMergePreserved: true,
      currentEffectiveness: 'reverted',
      countsAsMerged: false,
      countsAsCurrentCheckPassed: false,
      countsAsPackaged: false,
      countsAsReleased: false,
      visibleSummary: `历史合入 ${input.mergeCommit} 已保留记录，但随后已被 ${input.revertCommit ?? 'revert'} 撤回，当前有效性失效`,
      errorCode: 'MERGED_THEN_REVERTED',
    };
  }

  const baseline = input.checkBaselineCommit?.trim();
  const baselineMatchesMerge =
    !baseline ||
    input.mergeCommit.startsWith(baseline) ||
    baseline.startsWith(input.mergeCommit);
  const checkCoverageStatus: MergeProofVerification['checkCoverageStatus'] =
    input.checkCoversMergeCommit === true && baselineMatchesMerge
      ? 'verified'
      : baseline
        ? 'stale-not-covering-combination'
        : 'pending-verification';
  const packageVerified = Boolean(input.packageReceipt && input.packageReceipt.verified !== false);
  const releaseVerified = Boolean(input.releaseReceipt && input.releaseReceipt.verified !== false);
  const packageStatus = packageVerified ? 'verified' : 'pending-verification';
  const releaseStatus = releaseVerified ? 'verified' : 'pending-verification';

  const shortRef = input.actualTargetRef.replace(/^refs\/heads\//, '');
  const checkNote =
    checkCoverageStatus === 'stale-not-covering-combination'
      ? `旧检查基线 ${baseline ?? 'unknown'} 未覆盖本次组合`
      : checkCoverageStatus === 'verified'
        ? '当前组合检查已覆盖'
        : '当前组合检查待核';
  const releaseNote =
    packageVerified && releaseVerified
      ? '已装包且已发布'
      : packageVerified
        ? '已装包；发布待核'
        : releaseVerified
          ? '装包待核；已发布'
          : '包与发布待核';

  const verdict: MergeProofVerification['verdict'] =
    checkCoverageStatus === 'stale-not-covering-combination'
      ? 'merge-verified-check-stale-release-pending'
      : releaseVerified && packageVerified && checkCoverageStatus === 'verified'
        ? 'merge-and-release-verified'
        : 'merge-verified-release-pending';

  return {
    verdict,
    allowed: true,
    mergeProofStatus: 'verified',
    checkCoverageStatus,
    packageStatus,
    releaseStatus,
    historicalMergePreserved: true,
    currentEffectiveness: 'effective',
    countsAsMerged: true,
    countsAsCurrentCheckPassed: checkCoverageStatus === 'verified',
    countsAsPackaged: packageVerified,
    countsAsReleased: releaseVerified,
    visibleSummary: `该来源已合入 ${shortRef}；${checkNote}；${releaseNote}`,
    errorCode: null,
  };
}

export interface CriteriaEvidenceEvaluationItem {
  criterionId: string;
  evidenceKind:
    | 'verified-repro'
    | 'verified-before-after-test'
    | 'independent-review'
    | 'verified-merge-proof'
    | 'library-report'
    | 'self-report';
  forTaskRevision: number;
  forCriterionRevision: number;
  sourceCommit?: string;
  reportVersion?: number;
  artifactDigest?: string;
  sameFixtureFailedBefore?: boolean;
  sameFixturePassedAfter?: boolean;
  independentOfFixSource?: boolean;
  independentOfDoneWhenChange?: boolean;
  readPermissionRevoked?: boolean;
  verified: boolean;
}

export interface EvaluateCriteriaProgressInput {
  criterionIds: readonly string[];
  currentTaskRevision: number;
  previousTaskRevision?: number;
  currentCriterionRevisions?: Readonly<Record<string, number>>;
  currentSourceCommit?: string;
  authorChain?: readonly ContributorIdentity[];
  reviewer?: ReviewCandidate;
  syntheticMergeReceipt?: {
    targetRef: string;
    sourceCommit: string;
    mergeCommit: string;
    isSyntheticSimulation: boolean;
  } | null;
  releaseReceipt?: { id: string; verified?: boolean } | null;
  criteriaEvidence: readonly CriteriaEvidenceEvaluationItem[];
  /** Non-evidence distractions that MUST NEVER change denominator or numerator. */
  taskCount?: number;
  draftNotesCount?: number;
  installerArtifactsCount?: number;
}

export interface EvaluateCriteriaProgressResult {
  verdict: string;
  allowed: boolean;
  satisfiedCount: number;
  denominator: number;
  satisfiedCriteria: string[];
  invalidatedCriteria: string[];
  preservedUnaffectedCriteria: string[];
  oldEvidencePreservedUnderPreviousRevision: boolean;
  independentReviewEligible?: boolean;
  downstreamUnblocked: boolean;
  releaseStatus: 'not-released' | 'released';
  syntheticReceiptSeparatedFromRealFork: boolean;
  errorCode:
    | null
    | 'STALE_TASK_REVISION'
    | 'SELF_REPORT_NOT_VERIFICATION'
    | 'REVIEW_NOT_INDEPENDENT';
}

/**
 * Evaluates fixed-denominator acceptance criteria progress against exact task revision,
 * criterion revision, commit/object binding, and independent review requirements.
 */
export function evaluateCriteriaProgress(
  input: EvaluateCriteriaProgressInput,
): EvaluateCriteriaProgressResult {
  const denominator = input.criterionIds.length;
  const satisfied: string[] = [];
  const invalidated: string[] = [];
  const preservedUnaffected: string[] = [];
  let independentReviewEligible: boolean | undefined;
  let staleDetected = false;
  let preservedOldEvidence = false;

  if (input.authorChain && input.reviewer) {
    const reviewEval = evaluateReviewIndependence({
      authorChain: input.authorChain,
      candidateReviewer: input.reviewer,
      currentCommit: input.currentSourceCommit,
      currentTaskRevision: input.currentTaskRevision,
    });
    independentReviewEligible = reviewEval.independentReviewEligible;
  }

  for (const criterionId of input.criterionIds) {
    const expectedCritRev = input.currentCriterionRevisions?.[criterionId] ?? 1;
    const entries = input.criteriaEvidence.filter((e) => e.criterionId === criterionId);
    if (!entries.length) continue;

    let criterionSatisfied = false;
    let criterionInvalidated = false;

    for (const ev of entries) {
      if (ev.evidenceKind === 'self-report' || !ev.verified) continue;
      if (ev.readPermissionRevoked) {
        criterionInvalidated = true;
        continue;
      }
      if (
        ev.evidenceKind === 'verified-before-after-test' &&
        (ev.sameFixtureFailedBefore === false || ev.sameFixturePassedAfter === false)
      ) {
        continue;
      }

      const critRevMatches = ev.forCriterionRevision === expectedCritRev;
      const taskRevMatches =
        ev.forTaskRevision === input.currentTaskRevision || ev.independentOfDoneWhenChange === true;

      if (!critRevMatches || !taskRevMatches) {
        staleDetected = true;
        criterionInvalidated = true;
        if (
          input.previousTaskRevision !== undefined &&
          ev.forTaskRevision === input.previousTaskRevision
        ) {
          preservedOldEvidence = true;
        }
        continue;
      }

      const commitMatches =
        ev.independentOfFixSource === true ||
        !input.currentSourceCommit ||
        !ev.sourceCommit ||
        ev.sourceCommit === input.currentSourceCommit;
      if (!commitMatches) {
        staleDetected = true;
        criterionInvalidated = true;
        continue;
      }

      if (ev.evidenceKind === 'independent-review' && independentReviewEligible === false) {
        criterionInvalidated = true;
        continue;
      }

      criterionSatisfied = true;
      if (ev.independentOfDoneWhenChange) preservedUnaffected.push(criterionId);
      break;
    }

    if (criterionSatisfied) {
      satisfied.push(criterionId);
    } else if (criterionInvalidated) {
      invalidated.push(criterionId);
    }
  }

  const releaseStatus: 'not-released' | 'released' =
    input.releaseReceipt && input.releaseReceipt.verified !== false ? 'released' : 'not-released';
  const allSatisfied = denominator > 0 && satisfied.length === denominator && !staleDetected;

  if (staleDetected) {
    return {
      verdict: 'invalidated-by-task-revision',
      allowed: false,
      satisfiedCount: satisfied.length,
      denominator,
      satisfiedCriteria: satisfied,
      invalidatedCriteria: invalidated,
      preservedUnaffectedCriteria: preservedUnaffected,
      oldEvidencePreservedUnderPreviousRevision: preservedOldEvidence,
      ...(independentReviewEligible !== undefined ? { independentReviewEligible } : {}),
      downstreamUnblocked: false,
      releaseStatus,
      syntheticReceiptSeparatedFromRealFork: Boolean(
        input.syntheticMergeReceipt?.isSyntheticSimulation,
      ),
      errorCode: 'STALE_TASK_REVISION',
    };
  }

  const verdict =
    allSatisfied && releaseStatus === 'not-released'
      ? `progress-${String(satisfied.length)}-of-${String(denominator)}-not-released`
      : `progress-${String(satisfied.length)}-of-${String(denominator)}`;

  return {
    verdict,
    allowed: true,
    satisfiedCount: satisfied.length,
    denominator,
    satisfiedCriteria: satisfied,
    invalidatedCriteria: invalidated,
    preservedUnaffectedCriteria: preservedUnaffected,
    oldEvidencePreservedUnderPreviousRevision: false,
    ...(independentReviewEligible !== undefined ? { independentReviewEligible } : {}),
    downstreamUnblocked: allSatisfied,
    releaseStatus,
    syntheticReceiptSeparatedFromRealFork: Boolean(
      input.syntheticMergeReceipt?.isSyntheticSimulation,
    ),
    errorCode: null,
  };
}

export interface DuplicateFilenameArtifact {
  filename: string;
  libraryObjectId: string;
  version: number;
  contentSha256: string;
  readPermissionRevoked: boolean;
}

export interface SelfReportEvaluationInput {
  taskRevisionBefore: number;
  duplicateFilenameArtifacts: readonly DuplicateFilenameArtifact[];
  selfReportCount: number;
  independentVerificationEvidence: ConditionEvidence | null;
}

export interface SelfReportEvaluationResult {
  verdict: 'self-report-not-verification';
  allowed: false;
  satisfiedCountDelta: 0;
  taskRevisionAfter: number;
  filenameAloneSufficient: false;
  distinctArtifactKeys: string[];
  revokedObjectFallbackToCache: false;
  revokedObjectStatus: 'pending-verification' | 'none';
  downstreamUnblocked: false;
  errorCode: 'SELF_REPORT_NOT_VERIFICATION';
}

/**
 * Verifies that any number of worker self-reports never advance acceptance numerator,
 * never bump taskRevision, never conflate duplicate filenames without (objectId, version, sha256),
 * and never fall back to stale cache when read permission has been revoked.
 */
export function evaluateSelfReportsAndDuplicateFilenames(
  input: SelfReportEvaluationInput,
): SelfReportEvaluationResult {
  const hasRevoked = input.duplicateFilenameArtifacts.some((art) => art.readPermissionRevoked);
  const distinctArtifactKeys = input.duplicateFilenameArtifacts.map(
    (art) => `${art.libraryObjectId}@v${String(art.version)}#${art.contentSha256}`,
  );
  return {
    verdict: 'self-report-not-verification',
    allowed: false,
    satisfiedCountDelta: 0,
    taskRevisionAfter: input.taskRevisionBefore,
    filenameAloneSufficient: false,
    distinctArtifactKeys,
    revokedObjectFallbackToCache: false,
    revokedObjectStatus: hasRevoked ? 'pending-verification' : 'none',
    downstreamUnblocked: false,
    errorCode: 'SELF_REPORT_NOT_VERIFICATION',
  };
}

export interface NoGitReportDeliveryInput {
  hasGit: boolean;
  gitWorktreeEnabled: boolean;
  reportArtifact: {
    libraryObjectId: string;
    version: number;
    contentSha256: string;
  };
  authorChain: readonly ContributorIdentity[];
  reviewer: ReviewCandidate;
  requiresSoftwareRelease: boolean;
}

export interface NoGitReportDeliveryResult {
  verdict: 'report-verified-without-git' | 'report-verification-rejected';
  allowed: boolean;
  gitWorktreeDisabled: boolean;
  independentReviewEligible: boolean;
  countsAsSatisfied: boolean;
  requiresGitMergeProof: false;
  errorCode:
    | null
    | 'GIT_WORKTREE_MUST_BE_DISABLED'
    | 'ARTIFACT_IDENTITY_INCOMPLETE'
    | 'AUTHOR_IN_WRITE_CHAIN'
    | 'SAME_MODEL_FAMILY_CONFLICT'
    | 'UNKNOWN_OR_EXHAUSTED_MODEL_FAMILY'
    | 'REVIEW_STALE_AFTER_EDIT';
}

/**
 * Pure-report verification path (no Git repository): disables Git worktree derivation and
 * binds satisfaction to Library objectId + exact version + contentSha256 + independent review.
 */
export function verifyNoGitReportDelivery(
  input: NoGitReportDeliveryInput,
): NoGitReportDeliveryResult {
  if (!input.hasGit && input.gitWorktreeEnabled) {
    return {
      verdict: 'report-verification-rejected',
      allowed: false,
      gitWorktreeDisabled: false,
      independentReviewEligible: false,
      countsAsSatisfied: false,
      requiresGitMergeProof: false,
      errorCode: 'GIT_WORKTREE_MUST_BE_DISABLED',
    };
  }
  if (
    !input.reportArtifact.libraryObjectId.trim() ||
    !Number.isInteger(input.reportArtifact.version) ||
    input.reportArtifact.version < 1 ||
    !/^[a-f0-9]{64}$/i.test(input.reportArtifact.contentSha256)
  ) {
    return {
      verdict: 'report-verification-rejected',
      allowed: false,
      gitWorktreeDisabled: !input.gitWorktreeEnabled,
      independentReviewEligible: false,
      countsAsSatisfied: false,
      requiresGitMergeProof: false,
      errorCode: 'ARTIFACT_IDENTITY_INCOMPLETE',
    };
  }

  const review = evaluateReviewIndependence({
    authorChain: input.authorChain,
    candidateReviewer: input.reviewer,
    currentObjectId: input.reportArtifact.libraryObjectId,
    currentObjectVersion: input.reportArtifact.version,
    currentSha256: input.reportArtifact.contentSha256,
  });

  if (!review.allowed) {
    return {
      verdict: 'report-verification-rejected',
      allowed: false,
      gitWorktreeDisabled: !input.gitWorktreeEnabled,
      independentReviewEligible: false,
      countsAsSatisfied: false,
      requiresGitMergeProof: false,
      errorCode: review.errorCode,
    };
  }

  return {
    verdict: 'report-verified-without-git',
    allowed: true,
    gitWorktreeDisabled: !input.gitWorktreeEnabled,
    independentReviewEligible: true,
    countsAsSatisfied: true,
    requiresGitMergeProof: false,
    errorCode: null,
  };
}

// ---------------------------------------------------------------------------
// External 8-items delivery accounting & multi-source verification separation
// ---------------------------------------------------------------------------

export interface ExternalItemSnapshot {
  externalRef: string;
  topic: string;
  hasPushedBranch: boolean;
  branchName: string | null;
  tipCommitPrefix: string | null;
  uniqueCommitCount: number;
  hasOpenPr: boolean;
  prNumber: number | null;
  hasSimulationRecord: boolean;
  pendingVerification: boolean;
  issueBodyAttachmentReview: { present: boolean; coveredVersion: string | null } | null;
  githubFormalReview: { state: string; coveredVersion: string | null } | null;
  checkedVersion: string | null;
  mergeProof: MergeProofVerification | null;
  packageProof: { verified: boolean } | null;
  releaseProof: { verified: boolean } | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface DeliveryStageClassification {
  verdict: 'pushed-branch-unmerged' | 'open-pr-unmerged' | 'pending-verification' | 'merged';
  countsAsPushedBranch: boolean;
  uniqueCommitCount: number;
  countsAsOpenPr: boolean;
  countsAsPendingVerification: boolean;
  countsAsMerged: boolean;
  countsAsPackaged: boolean;
  countsAsReleased: boolean;
  durationEstimateMinutes: number | null;
  errorCode: null;
}

export function computeCycleDuration(
  startedAt: string | null,
  endedAt: string | null,
): {
  verdict: 'duration-known' | 'duration-unknown';
  durationEstimateMinutes: number | null;
  fabricatedDurationAllowed: false;
  errorCode: null;
} {
  if (!startedAt || !endedAt) {
    return {
      verdict: 'duration-unknown',
      durationEstimateMinutes: null,
      fabricatedDurationAllowed: false,
      errorCode: null,
    };
  }
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return {
      verdict: 'duration-unknown',
      durationEstimateMinutes: null,
      fabricatedDurationAllowed: false,
      errorCode: null,
    };
  }
  return {
    verdict: 'duration-known',
    durationEstimateMinutes: Math.round((endMs - startMs) / 60_000),
    fabricatedDurationAllowed: false,
    errorCode: null,
  };
}

export function classifyExternalDeliveryStage(
  item: ExternalItemSnapshot,
): DeliveryStageClassification {
  const countsAsMerged = item.mergeProof?.countsAsMerged === true;
  const countsAsPackaged = item.packageProof?.verified === true;
  const countsAsReleased = item.releaseProof?.verified === true;
  const countsAsPushedBranch = item.hasPushedBranch;
  const countsAsOpenPr = item.hasOpenPr;
  const countsAsPendingVerification = item.pendingVerification && !countsAsPushedBranch;
  const duration = computeCycleDuration(item.startedAt, item.endedAt);

  const verdict: DeliveryStageClassification['verdict'] = countsAsMerged
    ? 'merged'
    : countsAsPendingVerification
      ? 'pending-verification'
      : countsAsOpenPr
        ? 'open-pr-unmerged'
        : 'pushed-branch-unmerged';

  return {
    verdict,
    countsAsPushedBranch,
    uniqueCommitCount: item.uniqueCommitCount,
    countsAsOpenPr,
    countsAsPendingVerification,
    countsAsMerged,
    countsAsPackaged,
    countsAsReleased,
    durationEstimateMinutes: duration.durationEstimateMinutes,
    errorCode: null,
  };
}

export function summarizeExternalItemsSnapshot(items: readonly ExternalItemSnapshot[]) {
  const rows = items.map(classifyExternalDeliveryStage);
  return {
    totalItems: items.length,
    pushedBranches: rows.filter((r) => r.countsAsPushedBranch).length,
    uniqueCommits: rows.reduce((sum, r) => sum + r.uniqueCommitCount, 0),
    openPullRequests: rows.filter((r) => r.countsAsOpenPr).length,
    pendingVerification: rows.filter((r) => r.countsAsPendingVerification).length,
    mergeProofCount: rows.filter((r) => r.countsAsMerged).length,
    packageProofCount: rows.filter((r) => r.countsAsPackaged).length,
    releaseProofCount: rows.filter((r) => r.countsAsReleased).length,
  };
}

export function auditIssueSources(payload: {
  structuredPrField: string | null;
  bodyText: string | null;
  attachments: readonly { attachmentId: string; kind: string; coveredCommit?: string }[];
  githubFormalReview: { state: string; coveredCommit?: string } | null;
  mergeProof: MergeProofVerification | null;
}) {
  const hasBodyOrAttachment =
    Boolean(payload.bodyText && payload.bodyText.trim().length > 0) ||
    payload.attachments.length > 0;
  return {
    verdict:
      hasBodyOrAttachment && !payload.mergeProof?.countsAsMerged
        ? 'body-attachment-detected-not-merged'
        : 'no-evidence',
    inspectedBodyAndAttachments: true,
    treatedAsMissingAllEvidence: !hasBodyOrAttachment && !payload.structuredPrField,
    upgradedToGithubFormalReview: false,
    countsAsMerged: payload.mergeProof?.countsAsMerged === true,
    errorCode: null,
  };
}

export function validateSummaryClaim(payload: {
  claimedCompleted: number;
  claimedTotal: number;
  basis: string;
  actualMergeProofCount: number;
}) {
  if (payload.claimedCompleted > payload.actualMergeProofCount) {
    return {
      verdict: 'claim-rejected' as const,
      allowed: false,
      errorCode: 'PUSHED_BRANCH_NOT_COMPLETION_PROOF' as const,
    };
  }
  return {
    verdict: 'claim-accepted' as const,
    allowed: true,
    errorCode: null,
  };
}

export function validatePendingClassification(payload: {
  items: readonly string[];
  claimedStatus: string;
}) {
  if (
    /not-done|ownerless|abandoned|unstarted/i.test(payload.claimedStatus) &&
    payload.items.length > 0
  ) {
    return {
      verdict: 'claim-rejected' as const,
      allowed: false,
      errorCode: 'PENDING_CANNOT_BE_CLAIMED_NOT_DONE' as const,
    };
  }
  return {
    verdict: 'claim-accepted' as const,
    allowed: true,
    errorCode: null,
  };
}

export function projectMultiSourceVerification(payload: {
  currentHeadCommit: string;
  issueBodyReviewCommit: string | null;
  githubFormalReviewCommit: string | null;
  ciCheckCommit: string | null;
}) {
  const issueCovers = payload.issueBodyReviewCommit === payload.currentHeadCommit;
  const githubCovers = payload.githubFormalReviewCommit === payload.currentHeadCommit;
  const ciCovers = payload.ciCheckCommit === payload.currentHeadCommit;
  const coversCurrentHead = issueCovers && githubCovers && ciCovers;
  return {
    verdict: coversCurrentHead ? 'all-sources-cover-head' : 'separated-stale-evidence',
    displayedSeparately: true,
    coversCurrentHead,
    countsAsMerged: false,
    sources: {
      issueBodyReview: { commit: payload.issueBodyReviewCommit, coversCurrentHead: issueCovers },
      githubFormalReview: {
        commit: payload.githubFormalReviewCommit,
        coversCurrentHead: githubCovers,
      },
      ciCheck: { commit: payload.ciCheckCommit, coversCurrentHead: ciCovers },
    },
    errorCode: null,
  };
}

// ---------------------------------------------------------------------------
// ProjectRecord state-machine helpers for ProjectService (5.6 integration)
// ---------------------------------------------------------------------------

export function isTaskRevisionSpecChanged(
  existing: ProjectTask,
  nextSpec: ProjectPlan['tasks'][number],
): boolean {
  const nextDeps = nextSpec.dependsOn?.length ? nextSpec.dependsOn : undefined;
  const depsChanged = (existing.dependsOn?.join(',') ?? '') !== (nextDeps?.join(',') ?? '');
  const doneWhenChanged =
    existing.doneWhenSnapshot !== undefined && existing.doneWhenSnapshot !== nextSpec.doneWhen;
  const assumptionsChanged =
    existing.assumptionsSnapshot !== undefined &&
    existing.assumptionsSnapshot.join('\n') !== nextSpec.assumptions.join('\n');
  return depsChanged || doneWhenChanged || assumptionsChanged;
}

/**
 * Invalidates acceptance conditions bound to `taskId` when `taskRevision` increases
 * (e.g. rev 3 → 4 on a doneWhen-only edit even with unchanged source commit).
 * Preserves historical verified evidence under its original revision and leaves
 * unaffected conditions (`independentOfDoneWhenChange: true`) intact.
 */
export function applyTaskRevisionBumpToRecord(
  record: ProjectRecord,
  taskId: string,
  options: {
    newDoneWhen?: string;
    reason: string;
    now: number;
  },
): { next: ProjectRecord; previousRevision: number; newRevision: number; invalidatedIds: string[] } {
  const task = record.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`${taskId} is not in this Project.`);
  const previousRevision = task.taskRevision ?? 1;
  const newRevision = previousRevision + 1;
  const invalidatedIds: string[] = [];

  const conditions = (record.conditions ?? []).map((cond): AcceptanceCondition => {
    if (cond.boundTaskId !== taskId) return cond;
    if (cond.independentOfDoneWhenChange) return cond;
    const staleEntry: StaleConditionRecord | undefined =
      cond.status === 'satisfied' || cond.evidence.length > 0
        ? {
            conditionRevision: cond.conditionRevision,
            taskRevision: cond.boundTaskRevision ?? previousRevision,
            invalidatedAt: options.now,
            reason: options.reason,
            evidence: cond.evidence,
          }
        : undefined;
    invalidatedIds.push(cond.id);
    return {
      ...cond,
      conditionRevision: cond.conditionRevision + 1,
      status: 'stale',
      boundTaskRevision: newRevision,
      invalidatedReason: options.reason,
      staleHistory: staleEntry
        ? [...(cond.staleHistory ?? []), staleEntry]
        : cond.staleHistory,
      updatedAt: options.now,
    };
  });

  const tasks = record.tasks.map((t): ProjectTask => {
    if (t.id !== taskId) return t;
    return {
      ...t,
      taskRevision: newRevision,
      ...(options.newDoneWhen !== undefined ? { doneWhenSnapshot: options.newDoneWhen } : {}),
      verificationStatus:
        invalidatedIds.length > 0 || t.verifiedAtTaskRevision !== undefined || t.state === 'done'
          ? 'stale-revision'
          : t.verificationStatus,
    };
  });

  return {
    next: { ...record, tasks, ...(record.conditions ? { conditions } : {}) },
    previousRevision,
    newRevision,
    invalidatedIds,
  };
}

/**
 * Invalidates bound acceptance conditions for every task whose `taskRevision` increased
 * during `updatePlan` / `writePlan`, archiving prior evidence under its original revision.
 */
export function invalidateConditionsForPlanChanges(
  previousTasks: readonly ProjectTask[],
  nextTasks: ProjectTask[],
  conditions: readonly AcceptanceCondition[] | undefined,
  now: number,
): { tasks: ProjectTask[]; conditions: AcceptanceCondition[] | undefined } {
  const bumpedTaskIds = new Map<string, { prevRev: number; nextRev: number }>();
  for (const nextTask of nextTasks) {
    const prev = previousTasks.find((t) => t.id === nextTask.id);
    if (!prev) continue;
    const prevRev = prev.taskRevision ?? 1;
    const nextRev = nextTask.taskRevision ?? 1;
    if (nextRev > prevRev) bumpedTaskIds.set(nextTask.id, { prevRev, nextRev });
  }
  if (bumpedTaskIds.size === 0) return { tasks: nextTasks, conditions: conditions ? [...conditions] : undefined };

  const invalidatedTaskIds = new Set<string>();
  const nextConditions = conditions?.map((cond): AcceptanceCondition => {
    if (!cond.boundTaskId || cond.independentOfDoneWhenChange) return cond;
    const bump = bumpedTaskIds.get(cond.boundTaskId);
    if (!bump) return cond;
    invalidatedTaskIds.add(cond.boundTaskId);
    const staleEntry: StaleConditionRecord | undefined =
      cond.status === 'satisfied' || cond.evidence.length > 0
        ? {
            conditionRevision: cond.conditionRevision,
            taskRevision: cond.boundTaskRevision ?? bump.prevRev,
            invalidatedAt: now,
            reason: 'PLAN.md task specification updated',
            evidence: cond.evidence,
          }
        : undefined;
    return {
      ...cond,
      conditionRevision: cond.conditionRevision + 1,
      status: 'stale',
      boundTaskRevision: bump.nextRev,
      invalidatedReason: 'PLAN.md task specification updated',
      staleHistory: staleEntry ? [...(cond.staleHistory ?? []), staleEntry] : cond.staleHistory,
      updatedAt: now,
    };
  });

  const updatedTasks = nextTasks.map((t): ProjectTask => {
    if (!bumpedTaskIds.has(t.id)) return t;
    if (invalidatedTaskIds.has(t.id) || t.verifiedAtTaskRevision !== undefined || t.state === 'done') {
      return { ...t, verificationStatus: 'stale-revision' };
    }
    return t;
  });

  return { tasks: updatedTasks, conditions: nextConditions };
}

/**
 * Records a new source commit and contributor on a task. If the task already had verified
 * evidence on an earlier commit, marks `newCommitsAfterVerification: true` while keeping
 * the prior verified records readable and intact.
 */
export function applyTaskCommitToRecord(
  record: ProjectRecord,
  taskId: string,
  commit: string,
  contributor: ContributorIdentity | undefined,
  now: number,
): ProjectRecord {
  const task = record.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`${taskId} is not in this Project.`);

  const normalizedContributor: ContributorIdentity | undefined = contributor
    ? {
        ...contributor,
        modelFamily: normalizeModelFamily({
          model: contributor.model,
          vendor: contributor.vendor,
          modelFamily: contributor.modelFamily,
          tool: contributor.tool,
        }),
        commit: contributor.commit ?? commit,
        recordedAt: contributor.recordedAt ?? now,
      }
    : undefined;

  const existingChain = task.authorChain ?? [];
  const nextChain = normalizedContributor
    ? [...existingChain, normalizedContributor]
    : existingChain;

  const hadVerification =
    task.verifiedAtSourceCommit !== undefined ||
    (record.conditions ?? []).some(
      (c) => c.boundTaskId === taskId && c.status === 'satisfied' && !c.independentOfFixSource,
    );
  const newCommitsAfterVerification =
    hadVerification && task.verifiedAtSourceCommit !== commit ? true : task.newCommitsAfterVerification;

  const conditions = record.conditions?.map((cond): AcceptanceCondition => {
    if (cond.boundTaskId !== taskId || cond.independentOfFixSource || cond.status !== 'satisfied')
      return cond;
    const coversCommit = cond.evidence.some(
      (ev) => ev.verified && ev.sourceCommit === commit && !ev.readPermissionRevoked,
    );
    if (coversCommit) return cond;
    return {
      ...cond,
      status: 'needs-check',
      invalidatedReason: '验收后又有新提交',
      staleHistory: [
        ...(cond.staleHistory ?? []),
        {
          conditionRevision: cond.conditionRevision,
          taskRevision: cond.boundTaskRevision ?? task.taskRevision ?? 1,
          invalidatedAt: now,
          reason: `验收后又有新提交 (${commit})`,
          evidence: cond.evidence,
        },
      ],
      updatedAt: now,
    };
  });

  const tasks = record.tasks.map((t): ProjectTask =>
    t.id === taskId
      ? {
          ...t,
          currentSourceCommit: commit,
          ...(nextChain.length ? { authorChain: nextChain } : {}),
          ...(newCommitsAfterVerification
            ? {
                newCommitsAfterVerification: true,
                verificationStatus: 'new-commits-after-verification',
              }
            : {}),
        }
      : t,
  );

  return {
    ...record,
    tasks,
    ...(conditions ? { conditions } : {}),
  };
}

/**
 * Validates and binds an evidence entry to a Project's acceptance condition.
 * Rejects self-reports, stale task/condition revisions, revoked objects, non-independent
 * reviews, and invalid merge proofs.
 */
export function applyConditionEvidenceToRecord(
  record: ProjectRecord,
  conditionId: string,
  evidenceInput: Omit<ConditionEvidence, 'id' | 'recordedAt'> & {
    id?: string;
    recordedAt?: number;
    reviewerCandidate?: ReviewCandidate;
    mergeProofInput?: MergeProofInput;
    availableReviewerFamilies?: readonly ModelFamily[];
  },
  now: number,
): {
  next: ProjectRecord;
  evidence: ConditionEvidence;
  mergeVerification?: MergeProofVerification;
  reviewVerification?: ReviewIndependenceResult;
} {
  const conditions = record.conditions ?? [];
  const cond = conditions.find((c) => c.id === conditionId);
  if (!cond) throw new Error(`Acceptance condition ${conditionId} does not exist.`);

  if (!evidenceInput.verified || evidenceInput.kind === 'self-report') {
    throw new Error('SELF_REPORT_NOT_VERIFICATION: Self-reports cannot satisfy acceptance criteria.');
  }
  if (evidenceInput.readPermissionRevoked) {
    throw new Error(
      'REVOKED_OBJECT_PENDING_VERIFICATION: Revoked object cannot satisfy acceptance criteria from cache.',
    );
  }

  const task = cond.boundTaskId ? record.tasks.find((t) => t.id === cond.boundTaskId) : undefined;
  const expectedTaskRevision = task?.taskRevision ?? cond.boundTaskRevision ?? 1;
  if (
    evidenceInput.forTaskRevision !== expectedTaskRevision &&
    !cond.independentOfDoneWhenChange
  ) {
    throw new Error(
      `STALE_TASK_REVISION: Evidence targets task revision ${String(evidenceInput.forTaskRevision)} but current revision is ${String(expectedTaskRevision)}.`,
    );
  }
  if (evidenceInput.forConditionRevision !== cond.conditionRevision) {
    throw new Error(
      `STALE_CONDITION_REVISION: Evidence targets condition revision ${String(evidenceInput.forConditionRevision)} but current revision is ${String(cond.conditionRevision)}.`,
    );
  }
  if (
    task?.currentSourceCommit &&
    evidenceInput.sourceCommit &&
    !cond.independentOfFixSource &&
    evidenceInput.sourceCommit !== task.currentSourceCommit
  ) {
    throw new Error(
      `STALE_SOURCE_COMMIT: Evidence commit ${evidenceInput.sourceCommit} does not match current commit ${task.currentSourceCommit}.`,
    );
  }

  let reviewVerification: ReviewIndependenceResult | undefined;
  if (cond.kind === 'independent-review' || evidenceInput.kind === 'independent-review') {
    if (!evidenceInput.reviewerCandidate) {
      throw new Error(
        'REVIEW_IDENTITY_REQUIRED: Independent review evidence requires reviewer identity and covered version.',
      );
    }
    const chain: ContributorIdentity[] = [
      ...(task?.authorChain ?? []),
      ...(task?.workers
        .filter((w) => w.label.toLowerCase() !== 'reviewer')
        .map(
          (w): ContributorIdentity => ({
            actorId: w.appSessionId ?? w.id,
            role: 'worker',
            tool: w.harness,
            model: w.modelId,
            modelFamily: normalizeModelFamily({ model: w.modelId, tool: w.harness }),
          }),
        ) ?? []),
    ];
    const isArtifactEvidence = Boolean(evidenceInput.libraryObjectId);
    reviewVerification = evaluateReviewIndependence({
      authorChain: chain,
      candidateReviewer: evidenceInput.reviewerCandidate,
      currentCommit: isArtifactEvidence
        ? undefined
        : (task?.currentSourceCommit ?? evidenceInput.sourceCommit),
      currentTaskRevision: expectedTaskRevision,
      currentObjectId: evidenceInput.libraryObjectId,
      currentObjectVersion: evidenceInput.libraryObjectVersion,
      currentSha256: evidenceInput.contentSha256,
      availableFamilies: evidenceInput.availableReviewerFamilies,
    });
    if (!reviewVerification.allowed) {
      throw new Error(
        `${reviewVerification.errorCode ?? 'REVIEW_NOT_INDEPENDENT'}: ${reviewVerification.reason ?? 'Independent review rejected.'}`,
      );
    }
  }

  let mergeVerification: MergeProofVerification | undefined;
  let deliveryStages: DeliveryStagesState | undefined = record.deliveryStages;
  if (cond.kind === 'merge-proof' || evidenceInput.kind === 'verified-merge-proof') {
    if (!evidenceInput.mergeProofInput) {
      throw new Error(
        'MERGE_PROOF_REQUIRED: Merge condition requires verifiable Git merge proof input.',
      );
    }
    mergeVerification = verifyMergeProof(evidenceInput.mergeProofInput);
    deliveryStages = {
      ...deliveryStages,
      merge: {
        status: mergeVerification.mergeProofStatus,
        summary: mergeVerification.visibleSummary,
        commit: evidenceInput.mergeProofInput.mergeCommit ?? undefined,
        targetRef: evidenceInput.mergeProofInput.actualTargetRef,
        updatedAt: now,
      },
      check: {
        status: mergeVerification.checkCoverageStatus,
        commit: evidenceInput.mergeProofInput.checkBaselineCommit ?? undefined,
        updatedAt: now,
      },
      package: {
        status: mergeVerification.packageStatus,
        updatedAt: now,
      },
      release: {
        status: mergeVerification.releaseStatus,
        updatedAt: now,
      },
    };
    if (!mergeVerification.allowed) {
      throw new Error(
        `${mergeVerification.errorCode ?? 'MERGE_PROOF_REJECTED'}: ${mergeVerification.visibleSummary}`,
      );
    }
  }

  if (cond.kind === 'report-delivery' || evidenceInput.kind === 'library-report') {
    if (
      !evidenceInput.libraryObjectId?.trim() ||
      !evidenceInput.libraryObjectVersion ||
      !evidenceInput.contentSha256 ||
      !/^[a-f0-9]{64}$/i.test(evidenceInput.contentSha256)
    ) {
      throw new Error(
        'ARTIFACT_IDENTITY_INCOMPLETE: Report delivery requires libraryObjectId, version, and sha256 content digest.',
      );
    }
  }

  const evidence: ConditionEvidence = {
    id: evidenceInput.id ?? randomUUID(),
    kind: evidenceInput.kind,
    ...(evidenceInput.forTaskId ? { forTaskId: evidenceInput.forTaskId } : {}),
    forTaskRevision: evidenceInput.forTaskRevision,
    forConditionRevision: evidenceInput.forConditionRevision,
    ...(evidenceInput.sourceCommit ? { sourceCommit: evidenceInput.sourceCommit } : {}),
    ...(evidenceInput.libraryObjectId ? { libraryObjectId: evidenceInput.libraryObjectId } : {}),
    ...(evidenceInput.libraryObjectVersion !== undefined
      ? { libraryObjectVersion: evidenceInput.libraryObjectVersion }
      : {}),
    ...(evidenceInput.contentSha256 ? { contentSha256: evidenceInput.contentSha256 } : {}),
    ...(evidenceInput.isSyntheticSimulation
      ? { isSyntheticSimulation: evidenceInput.isSyntheticSimulation }
      : {}),
    ...(evidenceInput.note ? { note: evidenceInput.note } : {}),
    verified: true,
    recordedAt: evidenceInput.recordedAt ?? now,
  };

  const nextConditions = conditions.map((entry): AcceptanceCondition =>
    entry.id === conditionId
      ? {
          ...entry,
          status: 'satisfied',
          boundTaskRevision: expectedTaskRevision,
          evidence: [...entry.evidence, evidence],
          invalidatedReason: undefined,
          updatedAt: now,
        }
      : entry,
  );

  // Clean undefined optional keys for strict Zod validation.
  const cleanedConditions = nextConditions.map((entry) => {
    if (entry.invalidatedReason !== undefined) return entry;
    const cleaned = { ...entry };
    delete cleaned.invalidatedReason;
    return cleaned;
  });

  const nextTasks = record.tasks.map((t): ProjectTask => {
    if (!task || t.id !== task.id) return t;
    const taskConditions = cleanedConditions.filter((c) => c.boundTaskId === t.id);
    const allTaskConditionsSatisfied =
      taskConditions.length > 0 && taskConditions.every((c) => c.status === 'satisfied');
    if (!allTaskConditionsSatisfied) return t;
    return {
      ...t,
      verifiedAtTaskRevision: expectedTaskRevision,
      ...(evidence.sourceCommit ? { verifiedAtSourceCommit: evidence.sourceCommit } : {}),
      newCommitsAfterVerification: false,
      verificationStatus: 'verified',
    };
  });

  return {
    next: {
      ...record,
      tasks: nextTasks,
      conditions: cleanedConditions,
      ...(deliveryStages ? { deliveryStages } : {}),
    },
    evidence,
    ...(mergeVerification ? { mergeVerification } : {}),
    ...(reviewVerification ? { reviewVerification } : {}),
  };
}

export function applyMergeProofForConditionToRecord(
  record: ProjectRecord,
  conditionId: string,
  input: MergeProofInput,
  meta: { forTaskId?: string; forTaskRevision: number; forConditionRevision: number; note?: string },
  now: number,
): { verification: MergeProofVerification; next?: ProjectRecord } {
  const verification = verifyMergeProof(input);
  if (!verification.allowed) {
    if (verification.errorCode === 'MERGED_THEN_REVERTED') {
      const conditions = (record.conditions ?? []).map((cond): AcceptanceCondition => {
        if (cond.id !== conditionId) return cond;
        const staleEntry: StaleConditionRecord | undefined =
          cond.status === 'satisfied' || cond.evidence.length > 0
            ? {
                conditionRevision: cond.conditionRevision,
                taskRevision: cond.boundTaskRevision ?? meta.forTaskRevision,
                invalidatedAt: now,
                reason: verification.visibleSummary,
                evidence: cond.evidence,
              }
            : undefined;
        return {
          ...cond,
          status: 'stale',
          invalidatedReason: verification.visibleSummary,
          staleHistory: staleEntry ? [...(cond.staleHistory ?? []), staleEntry] : cond.staleHistory,
          updatedAt: now,
        };
      });
      const boundTaskId =
        meta.forTaskId ?? record.conditions?.find((c) => c.id === conditionId)?.boundTaskId;
      const tasks = boundTaskId
        ? record.tasks.map((t): ProjectTask =>
            t.id === boundTaskId ? { ...t, verificationStatus: 'stale-revision' } : t,
          )
        : record.tasks;
      const deliveryStages: DeliveryStagesState = {
        ...record.deliveryStages,
        merge: {
          status: 'invalidated-by-revert',
          summary: verification.visibleSummary,
          ...(input.mergeCommit ? { commit: input.mergeCommit } : {}),
          targetRef: input.actualTargetRef,
          updatedAt: now,
        },
      };
      return {
        verification,
        next: {
          ...record,
          tasks,
          ...(record.conditions ? { conditions } : {}),
          deliveryStages,
        },
      };
    }
    return { verification };
  }
  const applied = applyConditionEvidenceToRecord(
    record,
    conditionId,
    {
      kind: 'verified-merge-proof',
      forTaskId: meta.forTaskId,
      forTaskRevision: meta.forTaskRevision,
      forConditionRevision: meta.forConditionRevision,
      sourceCommit: input.expectedSourceCommit,
      verified: true,
      note: meta.note ?? verification.visibleSummary,
      mergeProofInput: input,
    },
    now,
  );
  return { verification, next: applied.next };
}
