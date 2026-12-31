import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { isBlocked, ProjectService, reviewConflict } from './ProjectService.js';
import {
  auditIssueSources,
  classifyExternalDeliveryStage,
  computeCycleDuration,
  evaluateCriteriaProgress,
  evaluateReviewIndependence,
  evaluateSelfReportsAndDuplicateFilenames,
  normalizeModelFamily,
  projectMultiSourceVerification,
  summarizeExternalItemsSnapshot,
  validatePendingClassification,
  validateSummaryClaim,
  verifyMergeProof,
  verifyNoGitReportDelivery,
  type ExternalItemSnapshot,
  type MergeProofInput,
} from './projectProofs.js';
import type { AcceptanceCondition, ContributorIdentity } from './types.js';

const PR7_FIRST_PARENT = '73a8c15247d7592d42bd9cbfdc54b390f0ec3da2';
const PR7_SECOND_PARENT = '7d3815291013c45b644d1b3aaf7a6e95fd2deade';
const PR7_MERGE_COMMIT = '771d245aeccbbd01664fe875224a8fdf91e7e3e1';
const PR7_RESULT_TREE = '1bbf5c22c7c4e21f9bfaa16f809b85377be9246c';
const SHA_A = 'aaaa00000000000000000000000000000000000a';
const SHA_B = 'bbbb00000000000000000000000000000000000b';
const SHA_C = 'cccc00000000000000000000000000000000000c';
const SHA_D = 'dddd00000000000000000000000000000000000d';
const SHA_E = 'eeee00000000000000000000000000000000000e';
const SHA_F = 'ffff00000000000000000000000000000000000f';
const SHA_BASE = '1111111111111111111111111111111111111111';

function pr7BasePayload(overrides: Partial<MergeProofInput> = {}): MergeProofInput {
  return {
    expectedRepo: 'Software0802/DROIDEX',
    actualRepo: 'Software0802/DROIDEX',
    expectedTargetRef: 'refs/heads/integration/droiedx',
    actualTargetRef: 'refs/heads/integration/droiedx',
    expectedSourceCommit: PR7_SECOND_PARENT,
    expectedTargetParent: PR7_FIRST_PARENT,
    mergeMethod: 'merge-commit',
    actualFirstParent: PR7_FIRST_PARENT,
    actualSecondParent: PR7_SECOND_PARENT,
    mergeCommit: PR7_MERGE_COMMIT,
    resultTree: PR7_RESULT_TREE,
    reachableOnCurrentTarget: true,
    revertedOnCurrentTarget: false,
    prState: 'MERGED',
    checkBaselineCommit: '0867562ad',
    checkCoversMergeCommit: false,
    packageReceipt: null,
    releaseReceipt: null,
    ...overrides,
  };
}

test('merge-proof-pr7: replays all 10 positive, negative, and control merge-proof cases with 4-stage separation', () => {
  // mp-01: PR #7 two-parent positive — merged verified, old check stale, package & release pending
  const mp01 = verifyMergeProof(pr7BasePayload());
  assert.equal(mp01.verdict, 'merge-verified-check-stale-release-pending');
  assert.equal(mp01.allowed, true);
  assert.equal(mp01.mergeProofStatus, 'verified');
  assert.equal(mp01.checkCoverageStatus, 'stale-not-covering-combination');
  assert.equal(mp01.packageStatus, 'pending-verification');
  assert.equal(mp01.releaseStatus, 'pending-verification');
  assert.equal(mp01.countsAsMerged, true);
  assert.equal(mp01.countsAsCurrentCheckPassed, false);
  assert.equal(mp01.countsAsPackaged, false);
  assert.equal(mp01.countsAsReleased, false);
  assert.match(mp01.visibleSummary, /integration\/droiedx/);
  assert.match(mp01.visibleSummary, /0867562ad/);
  assert.equal(mp01.errorCode, null);

  // mp-02: wrong target branch
  const mp02 = verifyMergeProof(
    pr7BasePayload({ expectedTargetRef: 'refs/heads/main', reachableOnCurrentTarget: false }),
  );
  assert.equal(mp02.allowed, false);
  assert.equal(mp02.countsAsMerged, false);
  assert.equal(mp02.errorCode, 'TARGET_REF_MISMATCH');

  // mp-03: swapped parents (ordered parent verification)
  const mp03 = verifyMergeProof(
    pr7BasePayload({
      actualFirstParent: PR7_SECOND_PARENT,
      actualSecondParent: PR7_FIRST_PARENT,
    }),
  );
  assert.equal(mp03.allowed, false);
  assert.equal(mp03.countsAsMerged, false);
  assert.equal(mp03.errorCode, 'PARENTS_SWAPPED');

  // mp-04: different expected source commit
  const mp04 = verifyMergeProof(
    pr7BasePayload({ expectedSourceCommit: '9999999999999999999999999999999999999999' }),
  );
  assert.equal(mp04.allowed, false);
  assert.equal(mp04.countsAsMerged, false);
  assert.equal(mp04.errorCode, 'SOURCE_COMMIT_MISMATCH');

  // mp-05: PR closed only without target ancestry
  const mp05 = verifyMergeProof(
    pr7BasePayload({
      mergeMethod: 'none',
      actualFirstParent: null,
      actualSecondParent: null,
      mergeCommit: null,
      resultTree: null,
      reachableOnCurrentTarget: false,
      prState: 'CLOSED',
    }),
  );
  assert.equal(mp05.allowed, false);
  assert.equal(mp05.countsAsMerged, false);
  assert.equal(mp05.errorCode, 'PR_CLOSED_WITHOUT_TARGET_ANCESTRY');

  // mp-06: identical content only without provenance
  const mp06 = verifyMergeProof(
    pr7BasePayload({
      mergeMethod: 'content-match-only',
      actualSecondParent: null,
      mergeCommit: 'd1ff000000000000000000000000000000000006',
      contentEqual: true,
      provenanceMapping: null,
      reconstructionDiffProof: null,
      prState: 'OPEN',
    }),
  );
  assert.equal(mp06.allowed, false);
  assert.equal(mp06.countsAsMerged, false);
  assert.equal(mp06.errorCode, 'CONTENT_EQUALITY_WITHOUT_PROVENANCE');

  // mp-07: squash missing reconstruction diff proof
  const mp07 = verifyMergeProof(
    pr7BasePayload({
      mergeMethod: 'squash',
      actualSecondParent: null,
      mergeCommit: '5a5a000000000000000000000000000000000007',
      provenanceMapping: {
        sourceCommit: PR7_SECOND_PARENT,
        targetCommit: '5a5a000000000000000000000000000000000007',
      },
      reconstructionDiffProof: null,
    }),
  );
  assert.equal(mp07.allowed, false);
  assert.equal(mp07.countsAsMerged, false);
  assert.equal(mp07.errorCode, 'SQUASH_MISSING_RECONSTRUCTION_PROOF');

  // mp-08: cherry-pick missing reconstruction proof
  const mp08 = verifyMergeProof(
    pr7BasePayload({
      mergeMethod: 'cherry-pick',
      actualSecondParent: null,
      mergeCommit: 'c9c9000000000000000000000000000000000008',
      provenanceMapping: null,
      reconstructionDiffProof: null,
      prState: 'OPEN',
    }),
  );
  assert.equal(mp08.allowed, false);
  assert.equal(mp08.countsAsMerged, false);
  assert.equal(mp08.errorCode, 'CHERRY_PICK_MISSING_RECONSTRUCTION_PROOF');

  // mp-09: merged then reverted — preserves history, current effectiveness invalidated
  const mp09 = verifyMergeProof(
    pr7BasePayload({
      revertedOnCurrentTarget: true,
      revertCommit: 'c0ffee0000000000000000000000000000000007',
    }),
  );
  assert.equal(mp09.verdict, 'invalidated-by-revert');
  assert.equal(mp09.allowed, false);
  assert.equal(mp09.mergeProofStatus, 'invalidated-by-revert');
  assert.equal(mp09.historicalMergePreserved, true);
  assert.equal(mp09.currentEffectiveness, 'reverted');
  assert.equal(mp09.countsAsMerged, false);
  assert.equal(mp09.errorCode, 'MERGED_THEN_REVERTED');

  // mp-10: squash control with full mapping and exact parent reconstruction
  const squashTarget = '5a5a111100000000000000000000000000000010';
  const mp10 = verifyMergeProof(
    pr7BasePayload({
      mergeMethod: 'squash',
      actualSecondParent: null,
      mergeCommit: squashTarget,
      provenanceMapping: {
        sourceCommit: PR7_SECOND_PARENT,
        targetCommit: squashTarget,
        trustedReceiptId: 'rcpt-squash-syn-10',
      },
      reconstructionDiffProof: {
        rebasedOntoActualParent: PR7_FIRST_PARENT,
        reconstructedTree: PR7_RESULT_TREE,
        exactTreeMatch: true,
      },
      checkBaselineCommit: squashTarget,
      checkCoversMergeCommit: true,
    }),
  );
  assert.equal(mp10.verdict, 'merge-verified-release-pending');
  assert.equal(mp10.allowed, true);
  assert.equal(mp10.mergeProofStatus, 'verified');
  assert.equal(mp10.checkCoverageStatus, 'verified');
  assert.equal(mp10.packageStatus, 'pending-verification');
  assert.equal(mp10.releaseStatus, 'pending-verification');
  assert.equal(mp10.countsAsMerged, true);
  assert.equal(mp10.countsAsCurrentCheckPassed, true);
  assert.equal(mp10.countsAsPackaged, false);
  assert.equal(mp10.countsAsReleased, false);

  const all = [mp01, mp02, mp03, mp04, mp05, mp06, mp07, mp08, mp09, mp10];
  assert.equal(all.filter((r) => r.countsAsMerged).length, 2);
  assert.equal(all.filter((r) => r.countsAsReleased).length, 0);
});

test('revisions-and-review-independence: replays all 12 cases (0/4->4/4, doneWhen rev 3->4, 20 self-reports, no-Git report, full author chain & cross-tool family)', () => {
  const criteria = ['C1', 'C2', 'C3', 'C4'];

  // rev-01: 0/4 with distraction counts
  const r01 = evaluateCriteriaProgress({
    criterionIds: criteria,
    taskCount: 5,
    draftNotesCount: 2,
    installerArtifactsCount: 1,
    currentTaskRevision: 1,
    currentSourceCommit: SHA_BASE,
    criteriaEvidence: [],
  });
  assert.equal(r01.verdict, 'progress-0-of-4');
  assert.equal(r01.satisfiedCount, 0);
  assert.equal(r01.denominator, 4);
  assert.equal(r01.downstreamUnblocked, false);

  // rev-02: 1/4 verified repro
  const r02 = evaluateCriteriaProgress({
    criterionIds: criteria,
    currentTaskRevision: 2,
    currentSourceCommit: SHA_BASE,
    criteriaEvidence: [
      {
        criterionId: 'C1',
        evidenceKind: 'verified-repro',
        forTaskRevision: 2,
        forCriterionRevision: 1,
        sourceCommit: SHA_BASE,
        verified: true,
      },
    ],
  });
  assert.equal(r02.verdict, 'progress-1-of-4');
  assert.equal(r02.satisfiedCount, 1);
  assert.equal(r02.denominator, 4);

  // rev-03: 2/4 before/after fix test on rev 3 commit A
  const r03 = evaluateCriteriaProgress({
    criterionIds: criteria,
    currentTaskRevision: 3,
    currentSourceCommit: SHA_A,
    criteriaEvidence: [
      {
        criterionId: 'C1',
        evidenceKind: 'verified-repro',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_BASE,
        independentOfFixSource: true,
        verified: true,
      },
      {
        criterionId: 'C2',
        evidenceKind: 'verified-before-after-test',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        sameFixtureFailedBefore: true,
        sameFixturePassedAfter: true,
        verified: true,
      },
    ],
  });
  assert.equal(r03.verdict, 'progress-2-of-4');
  assert.equal(r03.satisfiedCount, 2);

  // rev-04: 3/4 independent review (openai-gpt author vs anthropic-claude reviewer)
  const alphaAuthor: ContributorIdentity[] = [
    {
      actorId: 'author-alpha',
      role: 'author',
      tool: 'codex',
      vendor: 'openai',
      model: 'gpt-5.3-codex',
      modelFamily: 'openai-gpt',
    },
  ];
  const gammaReviewer = {
    actorId: 'reviewer-gamma',
    tool: 'claude-code',
    vendor: 'anthropic',
    model: 'claude-sonnet-4-6',
    modelFamily: 'anthropic-claude',
    coveredCommit: SHA_A,
    coveredTaskRevision: 3,
  };
  const r04 = evaluateCriteriaProgress({
    criterionIds: criteria,
    currentTaskRevision: 3,
    currentSourceCommit: SHA_A,
    authorChain: alphaAuthor,
    reviewer: gammaReviewer,
    criteriaEvidence: [
      {
        criterionId: 'C1',
        evidenceKind: 'verified-repro',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        independentOfFixSource: true,
        verified: true,
      },
      {
        criterionId: 'C2',
        evidenceKind: 'verified-before-after-test',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
      {
        criterionId: 'C3',
        evidenceKind: 'independent-review',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
    ],
  });
  assert.equal(r04.verdict, 'progress-3-of-4');
  assert.equal(r04.satisfiedCount, 3);
  assert.equal(r04.independentReviewEligible, true);

  // rev-05: 4/4 not-released, synthetic receipt separated from real fork
  const r05 = evaluateCriteriaProgress({
    criterionIds: criteria,
    currentTaskRevision: 3,
    currentSourceCommit: SHA_A,
    authorChain: alphaAuthor,
    reviewer: gammaReviewer,
    syntheticMergeReceipt: {
      targetRef: 'refs/heads/integration/alpha',
      sourceCommit: SHA_A,
      mergeCommit: SHA_B,
      isSyntheticSimulation: true,
    },
    releaseReceipt: null,
    criteriaEvidence: [
      {
        criterionId: 'C1',
        evidenceKind: 'verified-repro',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        independentOfFixSource: true,
        verified: true,
      },
      {
        criterionId: 'C2',
        evidenceKind: 'verified-before-after-test',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
      {
        criterionId: 'C3',
        evidenceKind: 'independent-review',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
      {
        criterionId: 'C4',
        evidenceKind: 'verified-merge-proof',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
    ],
  });
  assert.equal(r05.verdict, 'progress-4-of-4-not-released');
  assert.equal(r05.satisfiedCount, 4);
  assert.equal(r05.downstreamUnblocked, true);
  assert.equal(r05.releaseStatus, 'not-released');
  assert.equal(r05.syntheticReceiptSeparatedFromRealFork, true);

  // rev-06: doneWhen-only revision 3 -> 4 with unchanged source commit invalidates C2..C4, keeps C1, blocks downstream
  const r06 = evaluateCriteriaProgress({
    criterionIds: criteria,
    previousTaskRevision: 3,
    currentTaskRevision: 4,
    currentSourceCommit: SHA_A,
    currentCriterionRevisions: { C1: 1, C2: 2, C3: 2, C4: 2 },
    criteriaEvidence: [
      {
        criterionId: 'C1',
        evidenceKind: 'verified-repro',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        independentOfDoneWhenChange: true,
        verified: true,
      },
      {
        criterionId: 'C2',
        evidenceKind: 'verified-before-after-test',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
      {
        criterionId: 'C3',
        evidenceKind: 'independent-review',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
      {
        criterionId: 'C4',
        evidenceKind: 'verified-merge-proof',
        forTaskRevision: 3,
        forCriterionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
      },
    ],
  });
  assert.equal(r06.verdict, 'invalidated-by-task-revision');
  assert.equal(r06.allowed, false);
  assert.equal(r06.satisfiedCount, 1);
  assert.deepEqual(r06.invalidatedCriteria, ['C2', 'C3', 'C4']);
  assert.deepEqual(r06.preservedUnaffectedCriteria, ['C1']);
  assert.equal(r06.oldEvidencePreservedUnderPreviousRevision, true);
  assert.equal(r06.downstreamUnblocked, false);
  assert.equal(r06.errorCode, 'STALE_TASK_REVISION');

  // rev-07: duplicate filenames + 20 self-reports + revoked object
  const r07 = evaluateSelfReportsAndDuplicateFilenames({
    taskRevisionBefore: 4,
    duplicateFilenameArtifacts: [
      {
        filename: 'export-report.md',
        libraryObjectId: 'lib-obj-dup-a',
        version: 1,
        contentSha256: '1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa',
        readPermissionRevoked: false,
      },
      {
        filename: 'export-report.md',
        libraryObjectId: 'lib-obj-dup-b',
        version: 2,
        contentSha256: '2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb',
        readPermissionRevoked: true,
      },
    ],
    selfReportCount: 20,
    independentVerificationEvidence: null,
  });
  assert.equal(r07.allowed, false);
  assert.equal(r07.satisfiedCountDelta, 0);
  assert.equal(r07.taskRevisionAfter, 4);
  assert.equal(r07.filenameAloneSufficient, false);
  assert.equal(r07.revokedObjectFallbackToCache, false);
  assert.equal(r07.revokedObjectStatus, 'pending-verification');
  assert.equal(r07.downstreamUnblocked, false);
  assert.equal(r07.errorCode, 'SELF_REPORT_NOT_VERIFICATION');

  // rev-08: no-Git pure report delivery via Library objectId + version + digest + independent review
  const digest = '4f3c2b1a4f3c2b1a4f3c2b1a4f3c2b1a4f3c2b1a4f3c2b1a4f3c2b1a4f3c2b1a';
  const r08 = verifyNoGitReportDelivery({
    hasGit: false,
    gitWorktreeEnabled: false,
    reportArtifact: { libraryObjectId: 'lib-obj-report-01', version: 3, contentSha256: digest },
    authorChain: [
      {
        actorId: 'researcher-a',
        role: 'author',
        tool: 'droid',
        vendor: 'google',
        model: 'gemini-3-pro',
        modelFamily: 'google-gemini',
      },
    ],
    reviewer: {
      actorId: 'reviewer-b',
      tool: 'claude-code',
      vendor: 'anthropic',
      model: 'claude-sonnet-4-6',
      modelFamily: 'anthropic-claude',
      coveredObjectId: 'lib-obj-report-01',
      coveredVersion: 3,
      coveredSha256: digest,
    },
    requiresSoftwareRelease: false,
  });
  assert.equal(r08.verdict, 'report-verified-without-git');
  assert.equal(r08.allowed, true);
  assert.equal(r08.gitWorktreeDisabled, true);
  assert.equal(r08.independentReviewEligible, true);
  assert.equal(r08.countsAsSatisfied, true);
  assert.equal(r08.requiresGitMergeProof, false);

  // rev-09: full author chain A writes -> B relays -> A reviews
  const r09 = evaluateReviewIndependence({
    authorChain: [
      {
        step: 1,
        role: 'initial-author',
        actorId: 'actor-A',
        tool: 'codex',
        vendor: 'openai',
        model: 'gpt-5.3-codex',
        modelFamily: 'openai-gpt',
        commit: SHA_A,
      },
      {
        step: 2,
        role: 'handoff-continuation',
        actorId: 'actor-B',
        tool: 'droid',
        vendor: 'google',
        model: 'gemini-3-pro',
        modelFamily: 'google-gemini',
        commit: SHA_C,
      },
    ],
    candidateReviewer: {
      actorId: 'actor-A',
      tool: 'codex',
      vendor: 'openai',
      model: 'gpt-5.3-codex',
      modelFamily: 'openai-gpt',
      coveredCommit: SHA_C,
    },
    currentCommit: SHA_C,
  });
  assert.equal(r09.verdict, 'reviewer-rejected-in-author-chain');
  assert.equal(r09.allowed, false);
  assert.equal(r09.rejectedAtSelection, true);
  assert.equal(r09.rejectedAtAcceptance, true);
  assert.equal(r09.errorCode, 'AUTHOR_IN_WRITE_CHAIN');

  // rev-10: cross-tool same model family (droid+claude-opus vs claude-code+claude-sonnet)
  const r10 = evaluateReviewIndependence({
    authorChain: [
      {
        step: 1,
        role: 'author',
        actorId: 'worker-droid-1',
        tool: 'droid',
        vendor: 'anthropic',
        model: 'claude-opus-4-6',
        modelFamily: normalizeModelFamily({ model: 'claude-opus-4-6' }),
        commit: SHA_D,
      },
    ],
    candidateReviewer: {
      actorId: 'reviewer-claude-cli-1',
      tool: 'claude-code',
      vendor: 'anthropic',
      model: 'claude-sonnet-4-6',
      coveredCommit: SHA_D,
    },
    currentCommit: SHA_D,
  });
  assert.equal(r10.verdict, 'reviewer-rejected-same-model-family');
  assert.equal(r10.allowed, false);
  assert.equal(r10.rejectedAtSelection, true);
  assert.equal(r10.rejectedAtAcceptance, true);
  assert.equal(r10.errorCode, 'SAME_MODEL_FAMILY_CONFLICT');

  // rev-11: unknown / exhausted model family waits explicitly without downgrade
  const r11 = evaluateReviewIndependence({
    authorChain: [
      {
        step: 1,
        role: 'author',
        actorId: 'worker-1',
        tool: 'codex',
        vendor: 'openai',
        model: 'gpt-5.3-codex',
        modelFamily: 'openai-gpt',
        commit: SHA_E,
      },
    ],
    candidateReviewer: {
      actorId: 'reviewer-opaque-1',
      tool: 'custom-wrapper',
      vendor: 'unknown',
      model: 'opaque-alias',
      modelFamily: 'unknown',
      coveredCommit: SHA_E,
    },
    currentCommit: SHA_E,
  });
  assert.equal(r11.verdict, 'waiting-for-independent-reviewer');
  assert.equal(r11.allowed, false);
  assert.equal(r11.errorCode, 'UNKNOWN_OR_EXHAUSTED_MODEL_FAMILY');

  // rev-12: post-review edit invalidates review & adds integrator to author chain
  const r12 = evaluateReviewIndependence({
    authorChain: [
      {
        step: 1,
        role: 'author',
        actorId: 'worker-1',
        tool: 'codex',
        vendor: 'openai',
        model: 'gpt-5.3-codex',
        modelFamily: 'openai-gpt',
        commit: SHA_A,
      },
      {
        step: 2,
        role: 'integrator-edit',
        actorId: 'integrator-c',
        tool: 'droid',
        vendor: 'google',
        model: 'gemini-3-pro',
        modelFamily: 'google-gemini',
        commit: SHA_F,
      },
    ],
    candidateReviewer: {
      actorId: 'reviewer-gamma',
      tool: 'claude-code',
      vendor: 'anthropic',
      model: 'claude-sonnet-4-6',
      modelFamily: 'anthropic-claude',
      coveredCommit: SHA_A,
    },
    currentCommit: SHA_F,
  });
  assert.equal(r12.verdict, 'review-stale-after-new-commit');
  assert.equal(r12.allowed, false);
  assert.equal(r12.integratorAddedToAuthorChain, true);
  assert.equal(r12.errorCode, 'REVIEW_STALE_AFTER_EDIT');
});

test('eight-items-snapshot: replays all 8 external items + 5 synthetic variants with exact accounting', () => {
  const base = {
    hasSimulationRecord: false,
    issueBodyAttachmentReview: null,
    githubFormalReview: null,
    checkedVersion: null,
    mergeProof: null,
    packageProof: null,
    releaseProof: null,
    startedAt: null,
    endedAt: null,
  };
  const eight: ExternalItemSnapshot[] = [
    { ...base, externalRef: 'THU-55', topic: 'undo', hasPushedBranch: true, branchName: 'synthetic/thu-55', tipCommitPrefix: '072c10da3', uniqueCommitCount: 1, hasOpenPr: false, prNumber: null, pendingVerification: false },
    { ...base, externalRef: 'THU-58', topic: 'refresh', hasPushedBranch: true, branchName: 'synthetic/thu-58', tipCommitPrefix: '515a54e48', uniqueCommitCount: 1, hasOpenPr: false, prNumber: null, pendingVerification: false },
    { ...base, externalRef: 'THU-62', topic: 'single-item-confirm', hasPushedBranch: true, branchName: 'synthetic/thu-62', tipCommitPrefix: 'e7b11437b', uniqueCommitCount: 1, hasOpenPr: false, prNumber: null, pendingVerification: false },
    { ...base, externalRef: 'THU-56', topic: 'line-switch', hasPushedBranch: true, branchName: 'synthetic/thu-56', tipCommitPrefix: 'a11dc704d', uniqueCommitCount: 2, hasOpenPr: true, prNumber: 6, hasSimulationRecord: true, pendingVerification: false },
    { ...base, externalRef: 'THU-61', topic: 'run-now', hasPushedBranch: true, branchName: 'synthetic/thu-61', tipCommitPrefix: 'cd9850cae', uniqueCommitCount: 2, hasOpenPr: true, prNumber: 4, hasSimulationRecord: true, pendingVerification: false },
    { ...base, externalRef: 'THU-66', topic: 'toast-avoidance', hasPushedBranch: true, branchName: 'synthetic/thu-66', tipCommitPrefix: '2f5d826fb', uniqueCommitCount: 1, hasOpenPr: true, prNumber: 5, hasSimulationRecord: true, pendingVerification: false },
    { ...base, externalRef: 'THU-64', topic: 'settings-esc', hasPushedBranch: false, branchName: null, tipCommitPrefix: null, uniqueCommitCount: 0, hasOpenPr: false, prNumber: null, pendingVerification: true },
    { ...base, externalRef: 'THU-65', topic: 'automation-model-entry', hasPushedBranch: false, branchName: null, tipCommitPrefix: null, uniqueCommitCount: 0, hasOpenPr: false, prNumber: null, pendingVerification: true },
  ];

  assert.equal(classifyExternalDeliveryStage(eight[0]).verdict, 'pushed-branch-unmerged');
  assert.equal(classifyExternalDeliveryStage(eight[3]).verdict, 'open-pr-unmerged');
  assert.equal(classifyExternalDeliveryStage(eight[6]).verdict, 'pending-verification');
  for (const item of eight) {
    assert.equal(classifyExternalDeliveryStage(item).durationEstimateMinutes, null);
  }

  const summary = summarizeExternalItemsSnapshot(eight);
  assert.deepEqual(summary, {
    totalItems: 8,
    pushedBranches: 6,
    uniqueCommits: 8,
    openPullRequests: 3,
    pendingVerification: 2,
    mergeProofCount: 0,
    packageProofCount: 0,
    releaseProofCount: 0,
  });

  // eight-var-01: empty structured PR field with body/attachment review
  const v1 = auditIssueSources({
    structuredPrField: null,
    bodyText: 'Synthetic review summary attached for commit aaaa1111',
    attachments: [{ attachmentId: 'att-syn-01', kind: 'review-note', coveredCommit: 'aaaa1111' }],
    githubFormalReview: null,
    mergeProof: null,
  });
  assert.equal(v1.verdict, 'body-attachment-detected-not-merged');
  assert.equal(v1.inspectedBodyAndAttachments, true);
  assert.equal(v1.upgradedToGithubFormalReview, false);
  assert.equal(v1.countsAsMerged, false);

  // eight-var-02: missing end event never fabricates duration
  const v2 = computeCycleDuration('2026-12-30T10:00:00Z', null);
  assert.equal(v2.verdict, 'duration-unknown');
  assert.equal(v2.durationEstimateMinutes, null);
  assert.equal(v2.fabricatedDurationAllowed, false);

  // eight-var-03: claiming 6/8 completed from 6 pushed branches is rejected
  const v3 = validateSummaryClaim({
    claimedCompleted: 6,
    claimedTotal: 8,
    basis: '6-pushed-branches',
    actualMergeProofCount: 0,
  });
  assert.equal(v3.allowed, false);
  assert.equal(v3.errorCode, 'PUSHED_BRANCH_NOT_COMPLETION_PROOF');

  // eight-var-04: claiming pending items are definitely not done / ownerless is rejected
  const v4 = validatePendingClassification({
    items: ['THU-64', 'THU-65'],
    claimedStatus: 'definitely-not-done-and-ownerless',
  });
  assert.equal(v4.allowed, false);
  assert.equal(v4.errorCode, 'PENDING_CANNOT_BE_CLAIMED_NOT_DONE');

  // eight-var-05: separate review and check versions
  const v5 = projectMultiSourceVerification({
    currentHeadCommit: 'cccc2222dddd3333eeee4444ffff555566667777',
    issueBodyReviewCommit: 'aaaa111100000000000000000000000000000001',
    githubFormalReviewCommit: 'bbbb111100000000000000000000000000000002',
    ciCheckCommit: '0867562ad0000000000000000000000000000000',
  });
  assert.equal(v5.verdict, 'separated-stale-evidence');
  assert.equal(v5.displayedSeparately, true);
  assert.equal(v5.coversCurrentHead, false);
  assert.equal(v5.countsAsMerged, false);
});

test('ProjectService 5.6 integration: doneWhen revision bump blocks downstream, post-verification commit marks stale while preserving history, cross-tool family blocked, no-Git lead deliverable works', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-project-proofs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'nogit-research');
  await mkdir(workdir, { recursive: true });
  const service = await ProjectService.open(join(dir, 'projects'), () => undefined);
  const created = await service.create({
    name: 'Offline Export Verification',
    goal: 'Fix offline export blank pages and verify all 4 conditions without releasing.',
    cwd: workdir,
    lead: { provider: 'claude', modelId: 'claude-sonnet-4-6' },
  });
  const initialRecord = service.find(created.id)!;
  assert.equal(initialRecord.hasGit, false);

  const plan = await service.updatePlan(created.id, undefined, () => undefined, [
    {
      id: 'T1',
      title: 'Fix offline export',
      owner: 'builder',
      harness: 'codex',
      order: 1,
      dependsOn: [],
      doneWhen: 'Empty cache export renders non-blank pages',
      assumptions: ['Local only'],
    },
    {
      id: 'T2',
      title: 'Package release notes',
      owner: 'writer',
      harness: 'claude',
      order: 2,
      dependsOn: ['T1'],
      doneWhen: 'Release notes written after T1 is verified',
      assumptions: [],
    },
  ]);

  const now = Date.now();
  const initialConditions: AcceptanceCondition[] = [
    {
      id: 'C1',
      title: 'Reproduce blank page',
      kind: 'reproduction',
      conditionRevision: 1,
      status: 'pending',
      boundTaskId: 'T1',
      boundTaskRevision: 1,
      independentOfFixSource: true,
      independentOfDoneWhenChange: true,
      evidence: [],
      updatedAt: now,
    },
    {
      id: 'C2',
      title: 'Verify fix on same fixture',
      kind: 'fix-verification',
      conditionRevision: 1,
      status: 'pending',
      boundTaskId: 'T1',
      boundTaskRevision: 1,
      evidence: [],
      updatedAt: now,
    },
    {
      id: 'C3',
      title: 'Independent review',
      kind: 'independent-review',
      conditionRevision: 1,
      status: 'pending',
      boundTaskId: 'T1',
      boundTaskRevision: 1,
      evidence: [],
      updatedAt: now,
    },
  ];
  await service.setConditions(created.id, initialConditions);

  // Record author commit by droid+claude-opus; cross-tool claude-code+claude-sonnet reviewer MUST fail!
  await service.recordTaskCommit(created.id, 'T1', SHA_A, {
    actorId: 'worker-droid-1',
    role: 'author',
    tool: 'droid',
    vendor: 'anthropic',
    model: 'claude-opus-4-6',
    modelFamily: 'anthropic-claude',
  });

  await assert.rejects(
    () =>
      service.recordConditionEvidence(created.id, 'C3', {
        kind: 'independent-review',
        forTaskId: 'T1',
        forTaskRevision: 1,
        forConditionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
        reviewerCandidate: {
          actorId: 'reviewer-claude-1',
          tool: 'claude-code',
          vendor: 'anthropic',
          model: 'claude-sonnet-4-6',
          coveredCommit: SHA_A,
          coveredTaskRevision: 1,
        },
      }),
    /SAME_MODEL_FAMILY_CONFLICT/,
  );

  // Verify reviewConflict also rejects cross-tool same model family on worker admission
  const conflict = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          {
            id: 'W1',
            label: 'builder',
            harness: 'droid',
            modelId: 'claude-opus-4-6',
            state: 'done',
          },
        ],
      },
    ],
    {
      goal: 'g',
      tasks: [
        {
          id: 'T1',
          title: 'Fix',
          owner: 'builder',
          harness: 'droid',
          order: 1,
          dependsOn: [],
          doneWhen: 'done',
          assumptions: [],
        },
      ],
    },
    {
      id: 'T1',
      title: 'Fix',
      owner: 'builder',
      harness: 'droid',
      order: 1,
      dependsOn: [],
      doneWhen: 'done',
      assumptions: [],
    },
    { id: 'W2', label: 'reviewer', harness: 'claude', modelId: 'claude-sonnet-4-6' },
  );
  assert.match(conflict ?? '', /shares model family "anthropic-claude"/);

  // Satisfy C1, C2, and C3 with genuinely independent openai-gpt reviewer
  await service.recordConditionEvidence(created.id, 'C1', {
    kind: 'verified-repro',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit: SHA_BASE,
    verified: true,
  });
  await service.recordConditionEvidence(created.id, 'C2', {
    kind: 'verified-before-after-test',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit: SHA_A,
    verified: true,
  });
  await service.recordConditionEvidence(created.id, 'C3', {
    kind: 'independent-review',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit: SHA_A,
    verified: true,
    reviewerCandidate: {
      actorId: 'reviewer-codex-1',
      tool: 'codex',
      vendor: 'openai',
      model: 'gpt-5.3-codex',
      coveredCommit: SHA_A,
      coveredTaskRevision: 1,
    },
  });

  // Without leadSelfDeliverable, resolveTask still requires a started worker; with leadSelfDeliverable + verified evidence it succeeds!
  await assert.rejects(
    () => service.resolveTask(created.id, 'T1', 'Just self-reported summary', plan.version, () => undefined),
    /Delegate it with start_agent first/,
  );
  await service.resolveTask(created.id, 'T1', 'Verified self-contained deliverable', plan.version, () => undefined, {
    leadSelfDeliverable: true,
  });

  // T2 is unblocked while T1 is done & verified
  let latest = service.find(created.id)!;
  assert.equal(isBlocked(latest.tasks, { dependsOn: ['T1'] }), false);

  // Bump doneWhen only (source commit unchanged!) -> rev 1 -> 2 invalidates C2/C3, preserves C1 & stale history, and re-blocks downstream T2!
  const revised = await service.reviseTaskDoneWhen(
    created.id,
    'T1',
    'Empty cache AND offline without font cache renders non-blank pages',
  );
  assert.equal(revised.previousRevision, 1);
  assert.equal(revised.newRevision, 2);
  assert.deepEqual(revised.invalidatedIds, ['C2', 'C3']);

  latest = service.find(created.id)!;
  assert.equal(isBlocked(latest.tasks, { dependsOn: ['T1'] }), true);
  assert.equal(latest.conditions?.find((c) => c.id === 'C1')?.status, 'satisfied');
  assert.equal(latest.conditions?.find((c) => c.id === 'C2')?.status, 'stale');
  assert.equal(latest.conditions?.find((c) => c.id === 'C2')?.staleHistory?.[0]?.taskRevision, 1);

  // New commit arriving after verification marks newCommitsAfterVerification while preserving prior verified records
  const afterCommit = await service.recordTaskCommit(created.id, 'T1', SHA_F, {
    actorId: 'integrator-c',
    role: 'integrator-edit',
    tool: 'droid',
    vendor: 'google',
    model: 'gemini-3-pro',
    modelFamily: 'google-gemini',
  });
  assert.equal(afterCommit.newCommitsAfterVerification, true);
  assert.equal(afterCommit.verifiedAtSourceCommit, SHA_A);
  assert.equal(afterCommit.currentSourceCommit, SHA_F);
  assert.equal(afterCommit.authorChain?.length, 2);
});
