import type {
  ProjectDetailView as ProjectDetailViewData,
  ArtifactRecord,
  ProjectCleanupPreviewEntry,
  ProjectOverviewView,
  ProjectView,
} from '@droidex/protocol';

function cleanupEntry(
  branch: string,
  verdict: ProjectCleanupPreviewEntry['verdict'],
  retainReasons: string[],
  overrides: Partial<ProjectCleanupPreviewEntry> = {},
): ProjectCleanupPreviewEntry {
  return {
    canonicalPath: `/workspace/demo/.worktrees/${branch.replace('feat/', '')}`,
    branch,
    verdict,
    allowedToDeleteInBatch1: false,
    missingPermission: 'separate-delete-authorization',
    retainReasons,
    evidenceLocations: [],
    estimatedLogicalBytes: 4096,
    actualReclaimedBytesReported: null,
    recheckTrigger: 'recheck',
    fingerprintsUnchanged: true,
    errorCode: null,
    ...overrides,
  };
}

export function sampleProject(overview?: ProjectOverviewView): ProjectView {
  return {
    id: 'proj-alpha',
    name: 'Offline Export',
    goal: 'Support offline PDF export without font cache',
    cwd: '/workspace/demo',
    folder: '/workspace/.droidex/projects/proj-alpha',
    integrationBranch: 'feat/offline-export',
    lead: { provider: 'droid', modelId: 'gpt-5', appSessionId: 'lead-current' },
    earlierLeads: [{ provider: 'claude', appSessionId: 'lead-earlier' }],
    tasks: [
      {
        id: 'T1',
        title: 'Bundle offline fonts',
        state: 'done',
        resolvedSummary: 'Verified offline render in container',
        resolvedAt: 100,
        workers: [
          {
            id: 'W1',
            title: 'Font builder',
            label: 'builder',
            harness: 'droid',
            appSessionId: 'worker-w1',
            state: 'done',
          },
        ],
      },
      {
        id: 'T2',
        title: 'Verify zero-network fallback',
        state: 'working',
        workers: [
          {
            id: 'W2',
            title: 'Fallback checker',
            label: 'builder',
            harness: 'codex',
            appSessionId: 'worker-w2',
            state: 'done',
            lastReport: 'Self-reported green locally',
          },
        ],
      },
    ],
    waiting: [],
    ...(overview ? { overview } : {}),
    createdAt: 10,
    updatedAt: 200,
  };
}

export function sampleArtifact(overrides: Partial<ArtifactRecord> = {}): ArtifactRecord {
  return {
    id: 'art-1',
    title: 'Offline Export Report',
    kind: 'doc',
    currentVersion: 3,
    tags: [],
    pinned: false,
    archived: false,
    previewText: 'Summary',
    createdAt: 50,
    updatedAt: 60,
    ...overrides,
  } as ArtifactRecord;
}

export function sampleDetail(): ProjectDetailViewData {
  return {
    projectId: 'proj-alpha',
    protocolVersion: 2,
    ruleRevision: 4,
    conditionRevision: 3,
    hasGit: true,
    conditions: [
      {
        id: 'C1',
        title: 'Offline export passes without font cache',
        kind: 'fix-verification',
        conditionRevision: 3,
        status: 'satisfied',
        scope: 'task',
        boundTaskId: 'T1',
        boundTaskRevision: 2,
        evidenceCount: 1,
        staleHistoryCount: 1,
        revokedEvidencePending: false,
        latestEvidence: {
          id: 'ev-1',
          kind: 'library-report',
          forTaskRevision: 2,
          forConditionRevision: 3,
          libraryObjectId: 'art-1',
          libraryObjectVersion: 2,
          note: 'Offline container verified',
          recordedAt: 150,
        },
        updatedAt: 150,
      },
      {
        id: 'C2',
        title: 'Independent cross-family review',
        kind: 'independent-review',
        conditionRevision: 3,
        status: 'stale',
        scope: 'task',
        boundTaskId: 'T2',
        boundTaskRevision: 4,
        invalidatedReason: 'doneWhen changed on revision 4',
        evidenceCount: 0,
        staleHistoryCount: 2,
        revokedEvidencePending: true,
        updatedAt: 180,
      },
      {
        id: 'C3',
        title: 'Final release sign-off checklist',
        kind: 'custom',
        conditionRevision: 3,
        status: 'pending',
        scope: 'project',
        scopeNote:
          'Project-level delivery condition (applies to overall project delivery; does not block individual subtasks).',
        evidenceCount: 0,
        staleHistoryCount: 0,
        revokedEvidencePending: false,
        updatedAt: 185,
      },
    ],
    deliveryStages: {
      check: {
        status: 'passed',
        summary: 'Unit suite green',
        commit: '0867562ad999',
        updatedAt: 120,
      },
      merge: {
        status: 'verified',
        summary: 'PR #7 two-parent merge proof',
        commit: '771d245aeccbbd',
        targetRef: 'refs/heads/main',
        updatedAt: 140,
      },
      package: null,
      release: null,
    },
    decisions: [],
    restrictions: [
      {
        id: 'R1',
        verbatim: 'Run locally only and do not push remote branches',
        messageId: 'm-1',
        source: 'user',
        scope: 'project',
        kind: 'local-only',
        ruleRevision: 4,
        status: 'active',
        createdAt: 90,
        updatedAt: 90,
      },
      {
        id: 'R2',
        verbatim: 'Hold off on external endpoints for now',
        messageId: 'm-2',
        source: 'user',
        scope: 'project',
        kind: 'ambiguous',
        ruleRevision: 4,
        status: 'pending-clarification',
        clarificationPrompt: 'Confirm whether all outbound network requests should be blocked.',
        createdAt: 95,
        updatedAt: 95,
      },
    ],
    actionOutcomes: [
      {
        id: 'ao-1',
        action: 'git push',
        ruleRevision: 4,
        outcome: 'blocked',
        reason: 'Blocked by R1',
        at: 160,
      },
      {
        id: 'ao-2',
        action: 'webhook notify',
        ruleRevision: 4,
        outcome: 'already-sent',
        reason: 'Before r4',
        at: 155,
      },
      {
        id: 'ao-3',
        action: 'worker sync',
        ruleRevision: 4,
        outcome: 'unknown',
        reason: 'Interrupted',
        at: 158,
      },
    ],
    leadDelivery: {
      confirmed: false,
      leadGeneration: 2,
      compactionSeq: 3,
      eventSeqHighWater: 42,
      invalidatedReason: 'Lead compacted before delivery ack',
      updatedAt: 170,
    },
    routingRationale: {
      summary: 'Lead on Droid (gpt-5); routing stays read-only until explicit start.',
      limitReadAt: null,
      limitState: 'unknown',
    },
    diagnostics: {
      quarantinedCount: 1,
      downgradeProtected: true,
      unsavedRestrictionHold: 'Restriction write failed; outbound actions held.',
    },
  };
}

export function sampleCleanupPreview(): ProjectCleanupPreviewEntry[] {
  return [
    cleanupEntry('feat/wt-14', 'retain', ['external-package-inbound-link'], {
      evidenceLocations: ['/external/pkg/link'],
      errorCode: 'WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK',
    }),
    cleanupEntry('feat/wt-15', 'unverifiable-retain', ['external-borrowing-unverified'], {
      estimatedLogicalBytes: 8192,
      errorCode: 'WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE',
    }),
    cleanupEntry('feat/wt-16', 'eligible-candidate', [], { estimatedLogicalBytes: 2048 }),
  ];
}
