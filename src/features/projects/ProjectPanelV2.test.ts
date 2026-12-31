import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  ArtifactRecord,
  ProjectDetailView as ProjectDetailViewData,
  ProjectOverviewView,
  ProjectPlan,
  ProjectView,
} from '@droidex/protocol';
import type { ProjectRead } from './useProjectRead';
import type { WaitingAnswers } from './waitingAnswers';

// Install a minimal window EventTarget before importing any UI component that
// pulls in `escapeStack`, so the Escape listener attaches in Node test runtime.
const fakeWindow = new EventTarget();
if (!('window' in globalThis)) Object.assign(globalThis, { window: fakeWindow });

const { initialState, StaticStoreProvider } = await import('../../hooks/useStore');
const { pushEscapeLayer } = await import('../../components/ui/escapeStack');
const { OutputsPage, OutputsShelf } = await import('./OutputsShelf');
const { formatNextWait, formatRestrictionNotice, ProjectOverviewStrip } =
  await import('./ProjectOverviewStrip');
const { isRevisionConflictError, ProjectDetailView } = await import('./ProjectDetailView');
const { ProjectPanel, restorePanelFocus } = await import('./ProjectPanel');
const { ProjectLoadErrorState } = await import('./ProjectRoute');
const { RoutingRationaleSection } = await import('./ProjectSettingsDialog');
const { loadProjectOutputs, outputsBySource, outputSource, UNKNOWN_OUTPUT_SOURCE } =
  await import('./projectOutputs');
const { TasksHome } = await import('./TasksHome');
const { WaitingAnswersContext } = await import('./waitingAnswers');

const NOOP = () => {};
const IDLE_ANSWERS: WaitingAnswers = {
  answering: () => ({ busy: false, error: null, sent: false, unconfirmed: false }),
  answer: async () => false,
  reveal: NOOP,
};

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
        boundTaskId: 'T2',
        boundTaskRevision: 4,
        invalidatedReason: 'doneWhen changed on revision 4',
        evidenceCount: 0,
        staleHistoryCount: 2,
        revokedEvidencePending: true,
        updatedAt: 180,
      },
    ],
    deliveryStages: {
      check: {
        status: 'passed',
        summary: 'Unit suite green on prior baseline',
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
        verbatim: '现在起只在本机运行，不要推送远端',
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
        verbatim: '先别动外部接口',
        messageId: 'm-2',
        source: 'user',
        scope: 'project',
        kind: 'ambiguous',
        ruleRevision: 4,
        status: 'pending-clarification',
        clarificationPrompt: '确认是否阻止所有远端网络调用？',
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
        reason: 'Blocked by local-only restriction R1',
        at: 160,
      },
      {
        id: 'ao-2',
        action: 'webhook notify',
        ruleRevision: 4,
        outcome: 'already-sent',
        reason: 'Dispatched before rule r4',
        at: 155,
      },
      {
        id: 'ao-3',
        action: 'worker sync',
        ruleRevision: 4,
        outcome: 'unknown',
        reason: 'Process interrupted mid-flight',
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
    cleanupPreview: [
      {
        canonicalPath: '/workspace/demo/.worktrees/wt-14',
        branch: 'feat/wt-14',
        verdict: 'retain',
        allowedToDeleteInBatch1: false,
        missingPermission: 'separate-delete-authorization',
        retainReasons: ['存在外部包级入站符号链接'],
        evidenceLocations: ['/external/pkg/link'],
        estimatedLogicalBytes: 4096,
        actualReclaimedBytesReported: null,
        recheckTrigger: 'remove-external-symlink',
        fingerprintsUnchanged: true,
        errorCode: null,
      },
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
      children: createElement(WaitingAnswersContext.Provider, {
        value: IDLE_ANSWERS,
        children,
      }),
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
  assert.deepEqual(
    items.map((item) => item.id),
    ['keep'],
  );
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

  const groups = outputsBySource(project, [fromLead, missingSession, foreignSession]);
  assert.deepEqual(
    groups.map((group) => ({
      key: group.key,
      source: group.source,
      count: group.artifacts.length,
    })),
    [
      { key: 'lead', source: 'Lead', count: 1 },
      { key: 'unknown', source: UNKNOWN_OUTPUT_SOURCE, count: 2 },
    ],
  );
});

test('OutputsShelf and OutputsPage expose Library error and Retry button even when artifacts list is empty', () => {
  const project = sampleProject();
  const shelfHtml = renderToStaticMarkup(
    createElement(OutputsShelf, {
      project,
      artifacts: [],
      error: 'Library offline',
      onRetry: NOOP,
      onOpenArtifact: NOOP,
      onShowAll: NOOP,
    }),
  );
  assert.match(shelfHtml, /project-outputs-error/);
  assert.match(shelfHtml, /Couldn&#x27;t load outputs: Library offline/);
  assert.match(shelfHtml, /Retry/);

  const pageHtml = renderToStaticMarkup(
    createElement(OutputsPage, {
      project,
      artifacts: [],
      error: 'Library offline',
      onRetry: NOOP,
      onOpenArtifact: NOOP,
    }),
  );
  assert.match(pageHtml, /Library offline/);
  assert.match(pageHtml, /Retry/);
});

test('TasksHome overview strip renders three core signals, unknown ETA, new commits note, and restriction hint concisely', () => {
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
    nextWaitTarget: {
      kind: 'reviewer',
      label: 'Cross-family reviewer',
      etaMs: null,
      etaUnknown: true,
    },
    needsUserDecision: false,
    activeRestrictionCount: 2,
    ruleRevision: 4,
    hasNewCommitsAfterVerification: true,
    quarantinedCount: 1,
    downgradeProtected: true,
  };

  assert.equal(
    formatNextWait(overview.nextWaitTarget),
    '等待复审：Cross-family reviewer · 时间未知',
  );
  assert.doesNotMatch(formatNextWait(overview.nextWaitTarget), /已恢复/);

  const notice = formatRestrictionNotice(overview);
  assert.deepEqual(notice, {
    text: '2 条有效限制 · 1 项受损已隔离',
    tone: 'warning',
  });

  const project = sampleProject(overview);
  const plan: ProjectRead<ProjectPlan | null> = {
    value: null,
    error: null,
    loading: false,
    retry: NOOP,
  };

  const html = wrapStore(
    createElement(TasksHome, {
      project,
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

  assert.match(html, /project-overview-strip/);
  assert.match(html, /已满足 2 \/ 4 项/);
  assert.match(html, /验收后有新提交/);
  assert.match(html, /详情/);
  assert.match(html, /最近证实/);
  assert.match(html, /Offline PDF report v2 verified/);
  assert.match(html, /下一步/);
  assert.match(html, /时间未知/);
  assert.match(html, /需要你/);
  assert.match(html, /暂无/);
  assert.match(html, /2 条有效限制 · 1 项受损已隔离/);
  // T2 worker finished with self-report only: must stay under In progress waiting on lead verification, not Done.
  assert.match(html, /The lead is checking the result|Waiting for the lead/);
  assert.ok(html.indexOf('Verify zero-network fallback') < html.indexOf('aria-label="Done"'));

  // Without overview, ProjectOverviewStrip renders nothing; with needsUserDecision, it warns.
  assert.equal(
    renderToStaticMarkup(
      createElement(ProjectOverviewStrip, {
        project: sampleProject(),
        onOpenDetail: NOOP,
        onOpenEvidence: NOOP,
        onOpenNeedsYou: NOOP,
      }),
    ),
    '',
  );
  const needsYouStrip = renderToStaticMarkup(
    createElement(ProjectOverviewStrip, {
      project: sampleProject({ ...overview, needsUserDecision: true }),
      onOpenDetail: NOOP,
      onOpenEvidence: NOOP,
      onOpenNeedsYou: NOOP,
    }),
  );
  assert.match(needsYouStrip, /text-warning/);
  assert.match(needsYouStrip, /有待确认限制/);
});

test('ProjectDetailView renders loading, error retry, conditions, four-stage delivery, restrictions, and read-only cleanup preview', () => {
  const project = sampleProject();
  const detail = sampleDetail();

  const loadingHtml = wrapStore(
    createElement(ProjectDetailView, {
      project,
      detailOverride: { value: undefined, error: null, loading: true, retry: NOOP },
      onOpenArtifactVersion: NOOP,
    }),
  );
  assert.match(loadingHtml, /project-detail-loading/);

  const errorHtml = wrapStore(
    createElement(ProjectDetailView, {
      project,
      detailOverride: { value: undefined, error: 'Sidecar busy', loading: false, retry: NOOP },
      onOpenArtifactVersion: NOOP,
    }),
  );
  assert.match(errorHtml, /project-detail-error/);
  assert.match(errorHtml, /Sidecar busy/);
  assert.match(errorHtml, /Retry/);

  const okRead: ProjectRead<ProjectDetailViewData> = {
    value: detail,
    error: null,
    loading: false,
    retry: NOOP,
  };

  const conditionsHtml = wrapStore(
    createElement(ProjectDetailView, {
      project,
      initialSection: 'conditions',
      focusConditionId: 'C1',
      detailOverride: okRead,
      onOpenArtifactVersion: NOOP,
    }),
  );
  assert.match(conditionsHtml, /验收条件 1 \/ 2/);
  assert.match(conditionsHtml, /查看 v2/);
  assert.match(conditionsHtml, /历史失效 2 条/);
  assert.match(conditionsHtml, /doneWhen changed on revision 4/);
  assert.match(conditionsHtml, /证据读取权限已撤回/);
  assert.equal(isRevisionConflictError('REVISION_CONFLICT: Expected 3, got 4'), true);

  const deliveryHtml = wrapStore(
    createElement(ProjectDetailView, {
      project,
      initialSection: 'delivery',
      detailOverride: okRead,
      onOpenArtifactVersion: NOOP,
    }),
  );
  assert.match(deliveryHtml, /检查/);
  assert.match(deliveryHtml, /合入/);
  assert.match(deliveryHtml, /候选包/);
  assert.match(deliveryHtml, /发布/);
  assert.match(deliveryHtml, /待核/);
  assert.match(deliveryHtml, /refs\/heads\/main/);
  assert.match(deliveryHtml, /压缩 #3/);

  const restrictionsHtml = wrapStore(
    createElement(ProjectDetailView, {
      project,
      initialSection: 'restrictions',
      detailOverride: okRead,
      onOpenArtifactVersion: NOOP,
    }),
  );
  assert.match(restrictionsHtml, /现在起只在本机运行，不要推送远端/);
  assert.match(restrictionsHtml, /确认拦截/);
  assert.match(restrictionsHtml, /作废/);
  assert.match(restrictionsHtml, /重试保存/);
  assert.match(restrictionsHtml, /已阻止/);
  assert.match(restrictionsHtml, /已发出/);
  assert.match(restrictionsHtml, /未知/);

  const cleanupHtml = wrapStore(
    createElement(ProjectDetailView, {
      project,
      initialSection: 'cleanup',
      detailOverride: okRead,
      onOpenArtifactVersion: NOOP,
    }),
  );
  assert.match(cleanupHtml, /仅只读预演，首批不执行删除/);
  assert.match(cleanupHtml, /存在外部包级入站符号链接/);
  assert.match(cleanupHtml, /实际回收 0（仅预演）/);
  assert.match(cleanupHtml, /目录指纹未变化/);
});

test('RoutingRationaleSection shows read-only notice, loading, error retry, unknown limit time, and restrictions without model-switch buttons', () => {
  const project = sampleProject();
  const detail = sampleDetail();

  const loadingHtml = renderToStaticMarkup(
    createElement(RoutingRationaleSection, {
      project,
      detail: { value: undefined, error: null, loading: true, retry: NOOP },
      open: true,
      onToggle: NOOP,
    }),
  );
  assert.match(loadingHtml, /首批只读展示，不自动切换模型/);
  assert.match(loadingHtml, /正在加载调度依据/);

  const errorHtml = renderToStaticMarkup(
    createElement(RoutingRationaleSection, {
      project,
      detail: { value: undefined, error: 'Read timed out', loading: false, retry: NOOP },
      open: true,
      onToggle: NOOP,
    }),
  );
  assert.match(errorHtml, /Read timed out/);
  assert.match(errorHtml, /Retry/);

  const loadedHtml = renderToStaticMarkup(
    createElement(RoutingRationaleSection, {
      project,
      detail: { value: detail, error: null, loading: false, retry: NOOP },
      open: true,
      onToggle: NOOP,
    }),
  );
  assert.match(loadedHtml, /首批只读展示，不自动切换模型/);
  assert.match(loadedHtml, /额度读数：时间未知/);
  assert.match(loadedHtml, /现在起只在本机运行，不要推送远端/);
  assert.match(loadedHtml, /待确认限制（1）/);
  // Strictly read-only: only the single disclosure toggle button exists, no model-switch actions.
  assert.equal((loadedHtml.match(/<button\b/g) ?? []).length, 1);
});

test('ProjectLoadErrorState provides in-place Retry button on load failure', () => {
  const html = renderToStaticMarkup(
    createElement(ProjectLoadErrorState, {
      error: 'Bridge disconnected',
      retrying: false,
      onRetry: NOOP,
    }),
  );
  assert.match(html, /Couldn&#x27;t load projects/);
  assert.match(html, /Bridge disconnected/);
  assert.match(html, /Retry/);
});

test('ProjectPanel detail keyboard return path renders BackButton and restores focus cleanly', async () => {
  const project = sampleProject();
  const plan: ProjectRead<ProjectPlan | null> = {
    value: null,
    error: null,
    loading: false,
    retry: NOOP,
  };
  const detailPanelHtml = wrapStore(
    createElement(ProjectPanel, {
      project,
      plan,
      artifacts: [],
      views: [{ kind: 'detail', section: 'conditions' }],
      width: 480,
      minWidth: 280,
      maxWidth: 560,
      headingRef: createRef<HTMLHeadingElement>(),
      needsYouRef: createRef<HTMLElement>(),
      doneOpen: false,
      onDoneOpen: NOOP,
      onOpen: NOOP,
      onBack: NOOP,
      onClose: NOOP,
      onResize: NOOP,
      onResizeEnd: NOOP,
    }),
  );
  assert.match(detailPanelHtml, /aria-label="Back"/);
  assert.match(detailPanelHtml, /项目详情/);

  let focused: string | null = null;
  const makeEl = (name: string, connected = true) =>
    ({
      isConnected: connected,
      focus: () => {
        focused = name;
      },
    }) as unknown as HTMLElement;

  const trigger = makeEl('detail-button', true);
  const heading = makeEl('panel-heading', true);
  const back = makeEl('back-button', true);

  const stack: (HTMLElement | null)[] = [trigger];
  const restored = restorePanelFocus(stack, 0, { back, heading });
  assert.equal(restored, trigger);
  assert.equal(focused, 'detail-button');

  const detached = makeEl('gone-button', false);
  const fallback = restorePanelFocus([detached], 0, { back, heading });
  assert.equal(fallback, heading);
  assert.equal(focused, 'panel-heading');

  // Verify Escape stack respects IME composition before calling onBack.
  let backed = 0;
  const pop = pushEscapeLayer(() => {
    backed += 1;
  });
  fakeWindow.dispatchEvent(
    Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'Escape',
      isComposing: true,
    }),
  );
  assert.equal(backed, 0);
  fakeWindow.dispatchEvent(
    Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'Escape',
      isComposing: false,
    }),
  );
  assert.equal(backed, 1);
  pop();
});
