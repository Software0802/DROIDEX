import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  ArtifactRecord,
  ProjectCleanupPreviewEntry,
  ProjectDetailView as ProjectDetailViewData,
  ProjectOverviewView,
  ProjectPlan,
  ProjectView,
} from '@droidex/protocol';
import type { ProjectRead } from './useProjectRead';
import type { WaitingAnswers } from './waitingAnswers';

const fakeWindow = new EventTarget();
if (!('window' in globalThis)) Object.assign(globalThis, { window: fakeWindow });

const { initialState, StaticStoreProvider } = await import('../../hooks/useStore');
const { pushEscapeLayer } = await import('../../components/ui/escapeStack');
const { OutputsPage, OutputsShelf } = await import('./OutputsShelf');
const { EvidenceArtifactView } = await import('./PanelPreviews');
const { formatNextWait, formatRestrictionNotice, ProjectOverviewStrip } =
  await import('./ProjectOverviewStrip');
const {
  buildConditionUpdatePayload,
  buildEvidenceRecordInput,
  buildMergeProofVerifyInput,
  ConditionEditorCard,
  formatCleanupRetainReason,
  isRevisionConflictError,
  ProjectDetailView,
  RecordEvidenceCard,
  RecordTaskCommitCard,
  UNBOUND_TASK_VALUE,
  VerifyMergeProofCard,
} = await import('./ProjectDetailView');
const { ProjectPanel, restorePanelFocus } = await import('./ProjectPanel');
const { ProjectLoadErrorState } = await import('./ProjectRoute');
const { RoutingRationaleSection } = await import('./ProjectSettingsDialog');
const { loadProjectOutputs, outputsBySource, outputSource, UNKNOWN_OUTPUT_SOURCE } =
  await import('./projectOutputs');
const { TasksHome } = await import('./TasksHome');
const { WaitingAnswersContext } = await import('./waitingAnswers');

const NOOP = () => {};
const CJK_RE = /[\u4e00-\u9fff]/;
const IDLE_ANSWERS: WaitingAnswers = {
  answering: () => ({ busy: false, error: null, sent: false, unconfirmed: false }),
  answer: async () => false,
  reveal: NOOP,
};

function assertMatchesAll(html: string, patterns: readonly RegExp[]): void {
  for (const pattern of patterns) assert.match(html, pattern);
  assert.doesNotMatch(html, CJK_RE);
}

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

function sampleProject(overview?: ProjectOverviewView): ProjectView {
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

function sampleArtifact(overrides: Partial<ArtifactRecord> = {}): ArtifactRecord {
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

function sampleDetail(): ProjectDetailViewData {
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
      check: { status: 'passed', summary: 'Unit suite green', commit: '0867562ad999', updatedAt: 120 },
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
      { id: 'ao-1', action: 'git push', ruleRevision: 4, outcome: 'blocked', reason: 'Blocked by R1', at: 160 },
      { id: 'ao-2', action: 'webhook notify', ruleRevision: 4, outcome: 'already-sent', reason: 'Before r4', at: 155 },
      { id: 'ao-3', action: 'worker sync', ruleRevision: 4, outcome: 'unknown', reason: 'Interrupted', at: 158 },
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
    cleanupPreview: [
      cleanupEntry('feat/wt-14', 'retain', ['external-package-inbound-link'], {
        evidenceLocations: ['/external/pkg/link'],
        errorCode: 'WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK',
      }),
      cleanupEntry('feat/wt-15', 'unverifiable-retain', ['external-borrowing-unverified'], {
        estimatedLogicalBytes: 8192,
        errorCode: 'WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE',
      }),
      cleanupEntry('feat/wt-16', 'eligible-candidate', [], { estimatedLogicalBytes: 2048 }),
    ],
    diagnostics: {
      quarantinedCount: 1,
      downgradeProtected: true,
      unsavedRestrictionHold: 'Restriction write failed; outbound actions held.',
    },
  };
}

function wrapStore(children: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: initialState,
      dispatch: NOOP,
      children: createElement(WaitingAnswersContext.Provider, { value: IDLE_ANSWERS, children }),
    }),
  );
}

test('loadProjectOutputs propagates search failures instead of disguising them as empty', async () => {
  await assert.rejects(
    loadProjectOutputs('proj-alpha', async () => {
      throw new Error('Library bridge unavailable');
    }),
    /Library bridge unavailable/,
  );
  const items = await loadProjectOutputs('proj-alpha', async () => [
    sampleArtifact({ id: 'keep', tags: ['report'] }),
    sampleArtifact({ id: 'drop', tags: ['workspace'] }),
  ]);
  assert.deepEqual(items.map((item) => item.id), ['keep']);
});

test('outputSource and outputsBySource never guess Lead when provenance is missing or unknown', () => {
  const project = sampleProject();
  const fromWorker = sampleArtifact({ id: 'a1', appSessionId: 'worker-w1' });
  const fromLead = sampleArtifact({ id: 'a2', appSessionId: 'lead-current' });
  const fromEarlierLead = sampleArtifact({ id: 'a3', appSessionId: 'lead-earlier' });
  const missingSession = sampleArtifact({ id: 'a4', appSessionId: undefined });
  const foreignSession = sampleArtifact({ id: 'a5', appSessionId: 'unrelated-session' });

  assert.equal(outputSource(project, fromWorker), 'Bundle offline fonts');
  assert.equal(outputSource(project, fromLead), 'Lead');
  assert.equal(outputSource(project, fromEarlierLead), 'Lead');
  assert.equal(outputSource(project, missingSession), UNKNOWN_OUTPUT_SOURCE);
  assert.equal(outputSource(project, foreignSession), UNKNOWN_OUTPUT_SOURCE);
  assert.deepEqual(
    outputsBySource(project, [fromLead, missingSession, foreignSession]).map((g) => ({
      key: g.key,
      source: g.source,
      count: g.artifacts.length,
    })),
    [
      { key: 'lead', source: 'Lead', count: 1 },
      { key: 'unknown', source: UNKNOWN_OUTPUT_SOURCE, count: 2 },
    ],
  );
});

test('OutputsShelf, OutputsPage, and EvidenceArtifactView expose English error/loading states and trigger attributes', () => {
  const project = sampleProject();
  assertMatchesAll(
    renderToStaticMarkup(
      createElement(OutputsShelf, {
        project,
        artifacts: [],
        error: 'Library offline',
        onRetry: NOOP,
        onOpenArtifact: NOOP,
        onShowAll: NOOP,
      }),
    ),
    [/project-outputs-error/, /Couldn&#x27;t load outputs: Library offline/, /Retry/],
  );
  assertMatchesAll(
    renderToStaticMarkup(
      createElement(OutputsPage, {
        project,
        artifacts: [sampleArtifact({ id: 'art-1' })],
        error: 'Library offline',
        onRetry: NOOP,
        onOpenArtifact: NOOP,
      }),
    ),
    [/Library offline/, /Retry/, /data-panel-trigger="artifact:art-1"/],
  );
  assertMatchesAll(
    renderToStaticMarkup(createElement(EvidenceArtifactView, { artifactId: 'art-99', version: 2 })),
    [/Loading exact-version evidence/],
  );
});

test('TasksHome overview strip renders unified English copy, unknown time, new commits note, restriction hint, and focus triggers', () => {
  const overview: ProjectOverviewView = {
    protocolVersion: 2,
    conditionsSatisfied: 2,
    conditionsTotal: 4,
    latestVerifiedEvidence: {
      conditionId: 'C1',
      kind: 'library-report',
      summary: 'Offline PDF report v2 verified',
      openRef: 'library:art-1',
      recordedAt: Date.now() - 60_000,
    },
    nextWaitTarget: { kind: 'reviewer', label: 'Cross-family reviewer', etaMs: null, etaUnknown: true },
    needsUserDecision: false,
    activeRestrictionCount: 2,
    ruleRevision: 4,
    hasNewCommitsAfterVerification: true,
    quarantinedCount: 1,
    downgradeProtected: true,
  };
  assert.equal(formatNextWait(overview.nextWaitTarget), 'Waiting on review: Cross-family reviewer · Unknown time');
  assert.doesNotMatch(formatNextWait(overview.nextWaitTarget), /recovered|resumed/i);
  assert.deepEqual(formatRestrictionNotice(overview), { text: '2 active restrictions · 1 quarantined', tone: 'warning' });

  const plan: ProjectRead<ProjectPlan | null> = { value: null, error: null, loading: false, retry: NOOP };
  const html = wrapStore(
    createElement(TasksHome, {
      project: sampleProject(overview),
      plan,
      artifacts: [],
      doneOpen: false,
      needsYouRef: createRef<HTMLElement>(),
      onDoneOpen: NOOP,
      onOpenWorker: NOOP,
      onOpenArtifact: NOOP,
      onShowOutputs: NOOP,
    }),
  );
  assertMatchesAll(html, [
    /project-overview-strip/, /Verified 2 \/ 4/, /New commits after verification/, /data-panel-trigger="detail"/,
    /Details/, /data-panel-trigger="evidence"/, /Latest proof/, /Offline PDF report v2 verified/, /Next/,
    /Unknown time/, /Needs you/, /None/, /data-panel-trigger="restrictions"/, /2 active restrictions · 1 quarantined/,
    /The lead is checking the result|Waiting for the lead/,
  ]);
  assert.ok(html.indexOf('Verify zero-network fallback') < html.indexOf('aria-label="Done"'));
  assert.equal(
    renderToStaticMarkup(
      createElement(ProjectOverviewStrip, { project: sampleProject(), onOpenDetail: NOOP, onOpenEvidence: NOOP, onOpenNeedsYou: NOOP }),
    ),
    '',
  );
  assertMatchesAll(
    renderToStaticMarkup(
      createElement(ProjectOverviewStrip, {
        project: sampleProject({ ...overview, needsUserDecision: true }),
        onOpenDetail: NOOP,
        onOpenEvidence: NOOP,
        onOpenNeedsYou: NOOP,
      }),
    ),
    [/text-warning/, /Restriction needs confirmation/, /data-panel-trigger="needs-you"/],
  );
});

test('Conditions editor binds tasks or explicitly unbinds with boundTaskId: null and displays project scopeNote', () => {
  const project = sampleProject();
  const detail = sampleDetail();
  assert.deepEqual(
    buildConditionUpdatePayload([
      { id: 'C1', title: '  Pass unit tests  ', kind: 'fix-verification', boundTaskId: 'T1' },
      { id: 'C2', title: '  Release checklist  ', kind: 'custom', boundTaskId: null },
      { id: 'C3', title: '  Unbound implicit  ', kind: 'report-delivery' },
      { id: 'C4', title: '   ', kind: 'custom', boundTaskId: 'T2' },
    ]),
    [
      { id: 'C1', title: 'Pass unit tests', kind: 'fix-verification', boundTaskId: 'T1' },
      { id: 'C2', title: 'Release checklist', kind: 'custom', boundTaskId: null },
      { id: 'C3', title: 'Unbound implicit', kind: 'report-delivery', boundTaskId: null },
    ],
  );
  assert.equal(UNBOUND_TASK_VALUE, '__project_level__');

  assertMatchesAll(
    renderToStaticMarkup(
      createElement(ConditionEditorCard, {
        project,
        drafts: [
          { id: 'C1', title: 'Pass unit tests', kind: 'fix-verification', boundTaskId: 'T1' },
          { id: 'C3', title: 'Release checklist', kind: 'custom', boundTaskId: null },
        ],
        saving: false,
        saveError: null,
        onChangeDrafts: NOOP,
        onCancel: NOOP,
        onSubmit: NOOP,
        onRefreshConflict: NOOP,
      }),
    ),
    [
      /Condition 1 scope: T1 · Bundle offline fonts/,
      /Condition 2 scope: Project-level \(unbound\)/,
      /Project-level conditions apply to overall delivery and do not block subtasks/,
    ],
  );
  assertMatchesAll(
    wrapStore(
      createElement(ProjectDetailView, {
        project,
        initialSection: 'conditions',
        focusConditionId: 'C1',
        detailOverride: { value: detail, error: null, loading: false, retry: NOOP },
        onOpenArtifactVersion: NOOP,
      }),
    ),
    [/Conditions 1 \/ 3/, /1 project-level/, /data-scope="task"/, /data-scope="project"/, /condition-scope-note-C3/, /does not block individual subtasks/, /Record evidence/],
  );
});

test('Evidence, real-Git merge proof, and task commit forms validate anchors and keep four delivery stages separate', () => {
  const project = sampleProject();
  const detail = sampleDetail();

  assert.equal(
    buildEvidenceRecordInput({ kind: 'verified-before-after-test', sourceMode: 'git', forTaskId: 'T1', forTaskRevision: 2, forConditionRevision: 3, sourceCommit: '' }).ok,
    false,
  );
  assert.deepEqual(
    buildEvidenceRecordInput({
      kind: 'verified-before-after-test', sourceMode: 'git', forTaskId: 'T1', forTaskRevision: 2, forConditionRevision: 3,
      sourceCommit: '771d245aeccbbd', candidateTree: 'abc1234567890', note: 'Unit suite green',
    }),
    {
      ok: true,
      evidence: {
        kind: 'verified-before-after-test', forTaskId: 'T1', forTaskRevision: 2, forConditionRevision: 3,
        sourceCommit: '771d245aeccbbd', candidateTree: 'abc1234567890', note: 'Unit suite green',
      },
    },
  );
  assert.equal(
    buildEvidenceRecordInput({
      kind: 'library-report', sourceMode: 'library', forTaskRevision: 1, forConditionRevision: 3,
      libraryObjectId: 'art-1', libraryObjectVersion: '2', contentSha256: 'not-a-sha256',
    }).ok,
    false,
  );
  const sha = 'a'.repeat(64);
  assert.deepEqual(
    buildEvidenceRecordInput({
      kind: 'library-report', sourceMode: 'library', forTaskRevision: 1, forConditionRevision: 3,
      libraryObjectId: 'art-1', libraryObjectVersion: '2', contentSha256: sha,
    }),
    { ok: true, evidence: { kind: 'library-report', forTaskRevision: 1, forConditionRevision: 3, libraryObjectId: 'art-1', libraryObjectVersion: 2, contentSha256: sha } },
  );

  const mergeBuilt = buildMergeProofVerifyInput({
    conditionId: 'C1', repo: '/workspace/demo', targetRef: 'refs/heads/feat/offline-export', mergeMethod: 'merge-commit',
    sourceCommit: '1'.repeat(40), targetParent: '2'.repeat(40), mergeCommit: '3'.repeat(40), resultTree: '4'.repeat(40),
    forTaskId: 'T1', forTaskRevision: 2, forConditionRevision: 3, expectedRevision: 4,
  });
  assert.equal(mergeBuilt.ok, true);
  if (mergeBuilt.ok) {
    assert.equal(mergeBuilt.payload.mergeProof.actualFirstParent, '2'.repeat(40));
    assert.equal(mergeBuilt.payload.mergeProof.actualSecondParent, '1'.repeat(40));
    assert.equal('packageReceipt' in mergeBuilt.payload.mergeProof, false);
    assert.equal('releaseReceipt' in mergeBuilt.payload.mergeProof, false);
  }

  const evidenceHtml = renderToStaticMarkup(createElement(RecordEvidenceCard, { project, detail, onRecorded: NOOP, onRefresh: NOOP }));
  assertMatchesAll(evidenceHtml, [/record-evidence-form/, /Source commit/, /Candidate tree \(optional\)/]);
  assert.doesNotMatch(evidenceHtml, /self-report/i);
  assertMatchesAll(
    renderToStaticMarkup(createElement(RecordEvidenceCard, { project, detail: { ...detail, hasGit: false }, onRecorded: NOOP, onRefresh: NOOP })),
    [/Library object ID/, /Object version/, /Content SHA-256/],
  );
  assertMatchesAll(
    renderToStaticMarkup(createElement(VerifyMergeProofCard, { project, detail, onVerified: NOOP, onRefresh: NOOP })),
    [/verify-merge-proof-form/, /Package and release stay needs check until separately verified/, /Verify merge proof/],
  );
  assertMatchesAll(
    renderToStaticMarkup(createElement(RecordTaskCommitCard, { project, detail, onRecorded: NOOP, onRefresh: NOOP })),
    [/record-task-commit-form/, /Commit SHA/, /Record commit/],
  );
});

test('ProjectDetailView renders loading, error retry, four-stage delivery, active restriction Revoke (F2), and truthful cleanup preview (B6)', () => {
  const project = sampleProject();
  const detail = sampleDetail();
  const okRead: ProjectRead<ProjectDetailViewData> = { value: detail, error: null, loading: false, retry: NOOP };

  assertMatchesAll(
    wrapStore(createElement(ProjectDetailView, { project, detailOverride: { value: undefined, error: null, loading: true, retry: NOOP }, onOpenArtifactVersion: NOOP })),
    [/project-detail-loading/, /Loading project details/],
  );
  assertMatchesAll(
    wrapStore(createElement(ProjectDetailView, { project, detailOverride: { value: undefined, error: 'Sidecar busy', loading: false, retry: NOOP }, onOpenArtifactVersion: NOOP })),
    [/project-detail-error/, /Sidecar busy/, /Retry/],
  );
  assertMatchesAll(
    wrapStore(createElement(ProjectDetailView, { project, initialSection: 'conditions', focusConditionId: 'C1', detailOverride: okRead, onOpenArtifactVersion: NOOP })),
    [/Conditions 1 \/ 3/, /View v2/, /2 stale/, /doneWhen changed on revision 4/, /Evidence read access was revoked/],
  );
  assert.equal(isRevisionConflictError('REVISION_CONFLICT: Expected 3, got 4'), true);

  assertMatchesAll(
    wrapStore(createElement(ProjectDetailView, { project, initialSection: 'delivery', detailOverride: okRead, onOpenArtifactVersion: NOOP })),
    [/data-stage="check"/, /data-stage="merge"/, /data-stage="package"/, /data-stage="release"/, /Passed/, /Verified/, /Needs check/, /refs\/heads\/main/, /verify-merge-proof-panel/, /record-task-commit-panel/, /Compaction #3/],
  );
  assertMatchesAll(
    wrapStore(createElement(ProjectDetailView, { project, initialSection: 'restrictions', detailOverride: okRead, onOpenArtifactVersion: NOOP })),
    [/Run locally only and do not push remote branches/, /data-testid="revoke-restriction-R1"/, /data-testid="revoke-restriction-R2"/, /Confirm block/, /Revoke/, /Retry save/, /Blocked/, /Already sent/, /Unknown/],
  );
  assertMatchesAll(
    wrapStore(createElement(ProjectDetailView, { project, initialSection: 'cleanup', detailOverride: okRead, onOpenArtifactVersion: NOOP })),
    [
      /Read-only preview \(no files deleted\)/, /data-verdict="retain"/, /data-verdict="unverifiable-retain"/,
      /data-verdict="eligible-candidate"/, /Unverifiable — retain/, /Eligible candidate/,
      /external-borrowing-unverified/, /external-package-inbound-link/, /Reclaimed bytes not reported \(preview only\)/, /Fingerprints unchanged/,
    ],
  );
  assert.equal(formatCleanupRetainReason('external-borrowing-unverified'), 'External borrowing unverified (external-borrowing-unverified)');
});

test('RoutingRationaleSection shows read-only English notice, cleanup preview summary, unknown limit time, and no action buttons', () => {
  const project = sampleProject();
  const detail = sampleDetail();
  assertMatchesAll(
    renderToStaticMarkup(createElement(RoutingRationaleSection, { project, detail: { value: undefined, error: null, loading: true, retry: NOOP }, open: true, onToggle: NOOP })),
    [/Read-only in Batch 1\. Models do not switch automatically\./, /Loading routing rationale/],
  );
  assertMatchesAll(
    renderToStaticMarkup(createElement(RoutingRationaleSection, { project, detail: { value: undefined, error: 'Read timed out', loading: false, retry: NOOP }, open: true, onToggle: NOOP })),
    [/Read timed out/, /Retry/],
  );
  const loadedHtml = renderToStaticMarkup(
    createElement(RoutingRationaleSection, { project, detail: { value: detail, error: null, loading: false, retry: NOOP }, open: true, onToggle: NOOP }),
  );
  assertMatchesAll(loadedHtml, [
    /Read-only in Batch 1\. Models do not switch automatically\./, /Limit reading: Unknown time/,
    /Run locally only and do not push remote branches/, /Pending confirmation \(1\)/, /settings-cleanup-summary/,
    /Read-only preview \(no files deleted\)/, /Eligible 1 · Retain 1 · Unverifiable 1/, /external-borrowing-unverified/, /Unverifiable — retain/,
  ]);
  assert.equal((loadedHtml.match(/<button\b/g) ?? []).length, 1);
});

test('ProjectLoadErrorState provides in-place Retry button on load failure', () => {
  assertMatchesAll(
    renderToStaticMarkup(createElement(ProjectLoadErrorState, { error: 'Bridge disconnected', retrying: false, onRetry: NOOP })),
    [/Couldn&#x27;t load projects/, /Bridge disconnected/, /Retry/],
  );
});

test('ProjectPanel detail keyboard return path restores exact remounted trigger focus (F12) and respects IME Esc', async () => {
  const project = sampleProject();
  const plan: ProjectRead<ProjectPlan | null> = { value: null, error: null, loading: false, retry: NOOP };
  assertMatchesAll(
    wrapStore(
      createElement(ProjectPanel, {
        project, plan, artifacts: [], views: [{ kind: 'detail', section: 'conditions' }],
        width: 480, minWidth: 280, maxWidth: 560, headingRef: createRef<HTMLHeadingElement>(),
        needsYouRef: createRef<HTMLElement>(), doneOpen: false, onDoneOpen: NOOP, onOpen: NOOP,
        onBack: NOOP, onClose: NOOP, onResize: NOOP, onResizeEnd: NOOP,
      }),
    ),
    [/aria-label="Back"/, /Project details/],
  );

  let focused: string | null = null;
  const makeEl = (name: string, connected = true, triggerId?: string) =>
    ({
      isConnected: connected,
      getAttribute: (attr: string) => (attr === 'data-panel-trigger' ? (triggerId ?? null) : null),
      focus: () => {
        focused = name;
      },
    }) as unknown as HTMLElement;

  const heading = makeEl('panel-heading', true);
  const back = makeEl('back-button', true);
  const connectedTrigger = makeEl('live-detail-button', true, 'detail');
  assert.equal(restorePanelFocus([{ element: connectedTrigger, triggerId: 'detail' }], 0, { back, heading }), connectedTrigger);
  assert.equal(focused, 'live-detail-button');

  const remountedDetailBtn = makeEl('remounted-detail-button', true, 'detail');
  const remountedEvidenceBtn = makeEl('remounted-evidence-button', true, 'evidence');
  const container = {
    querySelectorAll: () => [remountedDetailBtn, remountedEvidenceBtn] as unknown as NodeListOf<Element>,
  };
  assert.equal(
    restorePanelFocus([{ element: makeEl('old-detail', false, 'detail'), triggerId: 'detail' }], 0, { container, back, heading }),
    remountedDetailBtn,
  );
  assert.equal(focused, 'remounted-detail-button');
  assert.equal(
    restorePanelFocus([{ element: makeEl('old-evidence', false, 'evidence'), triggerId: 'evidence' }], 0, { container, back, heading }),
    remountedEvidenceBtn,
  );
  assert.equal(focused, 'remounted-evidence-button');
  assert.equal(
    restorePanelFocus([{ element: makeEl('gone-row', false, 'restrictions'), triggerId: 'restrictions' }], 0, { container, back, heading }),
    heading,
  );
  assert.equal(focused, 'panel-heading');

  let backed = 0;
  const pop = pushEscapeLayer(() => {
    backed += 1;
  });
  fakeWindow.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing: true }));
  assert.equal(backed, 0);
  fakeWindow.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing: false }));
  assert.equal(backed, 1);
  pop();
});
