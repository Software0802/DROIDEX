import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CanvasSummary, ProjectPlan, ProjectView } from '@droidex/protocol';
import type { Canvases } from '../canvas/useCanvases';
import { sampleArtifact, sampleProject } from './projectPanelFixtures';
import type { ContextRead } from './projectContext';
import type { ProjectRead } from './useProjectRead';
import type { WaitingAnswers } from './waitingAnswers';

const fakeWindow = new EventTarget();
if (!('window' in globalThis)) Object.assign(globalThis, { window: fakeWindow });

const { initialState, StaticStoreProvider } = await import('../../hooks/useStore');
const { ProjectPanel, restorePanelFocus } = await import('./ProjectPanel');
const { resolveTaskBasis } = await import('./taskBasis');
const { TaskBasisSection } = await import('./TaskBasisSection');
const { TaskView } = await import('./TaskView');
const { WaitingAnswersContext } = await import('./waitingAnswers');

const NOOP = () => {};
const CJK_RE = /[\u4e00-\u9fff]/;
const IDLE_ANSWERS: WaitingAnswers = {
  answering: () => ({ busy: false, error: null, sent: false, unconfirmed: false }),
  answer: async () => false,
  reveal: NOOP,
};
const EMPTY_PLAN: ProjectRead<ProjectPlan | null> = {
  value: null,
  error: null,
  loading: false,
  retry: NOOP,
};
const EMPTY_CONTEXT: ContextRead = {
  value: undefined,
  error: null,
  loading: false,
  retry: NOOP,
};

function wrapStore(children: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: initialState,
      dispatch: NOOP,
      children: createElement(WaitingAnswersContext.Provider, { value: IDLE_ANSWERS, children }),
    }),
  );
}

function sampleCanvas(overrides: Partial<CanvasSummary> = {}): CanvasSummary {
  return {
    canvasId: 'canvas-1',
    name: 'Export settings screens',
    designCount: 2,
    attachedAppSessionIds: ['worker-design'],
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  };
}

function routeWithBasis(basis: string, kind: 'implement' | 'plan' = 'implement') {
  return {
    kind,
    level: 'medium' as const,
    levelBy: 'kind' as const,
    levelWhy: `Normal work that rests on ${basis}'s finished result.`,
    model: 'Claude Sonnet',
    modelBy: 'level' as const,
    modelWhy: 'Picked from Normal.',
    others: [],
    unplaced: 0,
    basis,
    at: 200,
  };
}

test('resolveTaskBasis covers spec docs, design canvases, ordinary dependsOn exclusion, deleted sources, and legacy tasks', () => {
  const specDoc = sampleArtifact({
    id: 'art-spec',
    title: 'Offline Export Spec',
    kind: 'doc',
    appSessionId: 'worker-plan',
  });
  const base = sampleProject();
  const project: ProjectView = {
    ...base,
    tasks: [
      {
        id: 'T1',
        title: 'Write export spec',
        state: 'done',
        workers: [
          {
            id: 'W1',
            title: 'Spec author',
            label: 'planner',
            harness: 'claude',
            appSessionId: 'worker-plan',
            state: 'done',
            route: { ...routeWithBasis('T0', 'plan'), basis: undefined },
          },
        ],
      },
      {
        id: 'T2',
        title: 'Draw export UI',
        state: 'done',
        design: { workerId: 'W2', canvasId: 'canvas-1', approvedAt: 150 },
        workers: [
          {
            id: 'W2',
            title: 'UI designer',
            label: 'designer',
            harness: 'claude',
            appSessionId: 'worker-design',
            state: 'done',
          },
        ],
      },
      {
        id: 'T3',
        title: 'Build from explicit spec',
        state: 'working',
        dependsOn: ['T1'],
        basis: [
          { kind: 'artifact', artifactId: 'art-spec', title: 'Offline Export Spec', taskId: 'T1' },
        ],
        workers: [],
      },
      {
        id: 'T4',
        title: 'Build from explicit design',
        state: 'working',
        dependsOn: ['T2'],
        basis: [
          {
            kind: 'canvas',
            canvasId: 'canvas-1',
            title: 'Draw export UI',
            taskId: 'T2',
            appSessionId: 'worker-design',
          },
        ],
        workers: [],
      },
      {
        id: 'T5',
        title: 'Only ordinary dependsOn (must show no basis)',
        state: 'working',
        dependsOn: ['T1', 'T2'],
        waitsFor: ['T2'],
        workers: [
          {
            id: 'W5',
            title: 'Builder',
            label: 'builder',
            harness: 'codex',
            state: 'working',
          },
        ],
      },
      {
        id: 'T6',
        title: 'Legacy task with route.basis pointing to spec',
        state: 'done',
        workers: [
          {
            id: 'W6',
            title: 'Legacy builder',
            label: 'builder',
            harness: 'droid',
            state: 'done',
            route: routeWithBasis('T1'),
          },
        ],
      },
      {
        id: 'T7',
        title: 'Legacy task with route.basis pointing to design',
        state: 'done',
        workers: [
          {
            id: 'W7',
            title: 'Legacy UI builder',
            label: 'builder',
            harness: 'droid',
            state: 'done',
            route: routeWithBasis('T2'),
          },
        ],
      },
      {
        id: 'T8',
        title: 'Legacy task with no basis and no route',
        state: 'done',
        workers: [
          {
            id: 'W8',
            title: 'Oldest builder',
            label: 'builder',
            harness: 'claude',
            state: 'done',
          },
        ],
      },
      {
        id: 'T9',
        title: 'Legacy task whose basis task disappeared',
        state: 'done',
        workers: [
          {
            id: 'W9',
            title: 'Orphaned builder',
            label: 'builder',
            harness: 'claude',
            state: 'done',
            route: routeWithBasis('T99'),
          },
        ],
      },
    ],
  };

  // 1. Explicit spec doc
  const specBasis = resolveTaskBasis(project, project.tasks[2], [specDoc]);
  assert.equal(specBasis.length, 1);
  assert.equal(specBasis[0].kind, 'artifact');
  if (specBasis[0].kind === 'artifact') {
    assert.equal(specBasis[0].artifactId, 'art-spec');
    assert.equal(specBasis[0].artifact?.id, 'art-spec');
  }

  // 2. Explicit design canvas
  const designBasis = resolveTaskBasis(project, project.tasks[3], [specDoc]);
  assert.equal(designBasis.length, 1);
  assert.equal(designBasis[0].kind, 'canvas');
  if (designBasis[0].kind === 'canvas') {
    assert.equal(designBasis[0].canvasId, 'canvas-1');
    assert.equal(designBasis[0].appSessionId, 'worker-design');
  }

  // 3. Ordinary dependsOn MUST NOT produce any basis link
  assert.deepEqual(resolveTaskBasis(project, project.tasks[4], [specDoc]), []);

  // 4. Deleted spec on explicit task.basis keeps reference without live artifact
  const deletedSpecBasis = resolveTaskBasis(project, project.tasks[2], []);
  assert.equal(deletedSpecBasis.length, 1);
  assert.equal(deletedSpecBasis[0].kind, 'artifact');
  if (deletedSpecBasis[0].kind === 'artifact') {
    assert.equal(deletedSpecBasis[0].artifact, undefined);
    assert.equal(deletedSpecBasis[0].title, 'Offline Export Spec');
  }

  // 5. Legacy route.basis compatibility (spec, design, missing source task, and no-basis oldest task)
  const legacySpec = resolveTaskBasis(project, project.tasks[5], [specDoc]);
  assert.equal(legacySpec[0]?.kind, 'artifact');
  const legacySpecDeleted = resolveTaskBasis(project, project.tasks[5], []);
  assert.equal(legacySpecDeleted[0]?.kind, 'missing');
  const legacyDesign = resolveTaskBasis(project, project.tasks[6], [specDoc]);
  assert.equal(legacyDesign[0]?.kind, 'canvas');
  assert.deepEqual(resolveTaskBasis(project, project.tasks[7], [specDoc]), []);
  const legacyMissingTask = resolveTaskBasis(project, project.tasks[8], [specDoc]);
  assert.equal(legacyMissingTask[0]?.kind, 'missing');
});

test('TaskBasisSection renders spec/design triggers, hides without basis, and shows deleted states without crashing', () => {
  const project = sampleProject();
  const specDoc = sampleArtifact({ id: 'art-spec', title: 'Offline Export Spec', kind: 'doc' });
  const listedCanvases: Canvases = { status: 'listed', summaries: [sampleCanvas()] };
  const emptyCanvases: Canvases = { status: 'listed', summaries: [] };

  // 1. Spec doc link
  const specTask = {
    ...project.tasks[1],
    basis: [{ kind: 'artifact' as const, artifactId: 'art-spec', title: 'Offline Export Spec' }],
  };
  const specHtml = wrapStore(
    createElement(TaskBasisSection, {
      project,
      task: specTask,
      projectArtifacts: [specDoc],
      onOpenArtifact: NOOP,
    }),
  );
  assert.match(specHtml, /Based on/);
  assert.match(specHtml, /data-panel-trigger="basis:artifact:art-spec"/);
  assert.match(specHtml, /aria-label="Open spec Offline Export Spec"/);
  assert.match(specHtml, />Spec</);
  assert.doesNotMatch(specHtml, CJK_RE);

  // 2. Design canvas link
  const designTask = {
    ...project.tasks[1],
    basis: [{ kind: 'canvas' as const, canvasId: 'canvas-1', title: 'Export UI' }],
  };
  const designHtml = wrapStore(
    createElement(TaskBasisSection, {
      project,
      task: designTask,
      projectArtifacts: [],
      onOpenArtifact: NOOP,
      canvasesOverride: listedCanvases,
    }),
  );
  assert.match(designHtml, /Based on/);
  assert.match(designHtml, /data-panel-trigger="basis:canvas:canvas-1"/);
  assert.match(designHtml, /aria-label="Open design Export settings screens"/);
  assert.match(designHtml, />Design</);
  assert.doesNotMatch(designHtml, CJK_RE);

  // 3. No basis (including ordinary dependsOn) -> renders nothing
  const dependsOnlyTask = { ...project.tasks[1], dependsOn: ['T1'] };
  const emptyHtml = wrapStore(
    createElement(TaskBasisSection, {
      project,
      task: dependsOnlyTask,
      projectArtifacts: [specDoc],
      onOpenArtifact: NOOP,
    }),
  );
  assert.equal(emptyHtml, '');

  // 4a. Deleted spec -> missing state alert, no broken button
  const deletedSpecHtml = wrapStore(
    createElement(TaskBasisSection, {
      project,
      task: specTask,
      projectArtifacts: [],
      onOpenArtifact: NOOP,
      artifactChecksOverride: { 'art-spec': { status: 'deleted' } },
    }),
  );
  assert.match(deletedSpecHtml, /data-testid="task-basis-missing"/);
  assert.match(deletedSpecHtml, /Deleted/);
  assert.match(deletedSpecHtml, /This spec was deleted or is no longer available\./);
  assert.doesNotMatch(deletedSpecHtml, /<button\b/);
  assert.doesNotMatch(deletedSpecHtml, CJK_RE);

  // 4b. Deleted design canvas -> missing state alert, no broken button
  const deletedDesignHtml = wrapStore(
    createElement(TaskBasisSection, {
      project,
      task: designTask,
      projectArtifacts: [],
      onOpenArtifact: NOOP,
      canvasesOverride: emptyCanvases,
    }),
  );
  assert.match(deletedDesignHtml, /data-testid="task-basis-missing"/);
  assert.match(deletedDesignHtml, /Deleted/);
  assert.match(deletedDesignHtml, /This design canvas was deleted or is no longer available\./);
  assert.doesNotMatch(deletedDesignHtml, /<button\b/);
  assert.doesNotMatch(deletedDesignHtml, CJK_RE);

  // 5. Legacy task opens normally in TaskView with no basis section
  const legacyHtml = wrapStore(
    createElement(TaskView, {
      project,
      plan: EMPTY_PLAN,
      task: project.tasks[0],
      artifacts: [],
      context: EMPTY_CONTEXT,
      screensOpen: false,
      onToggleScreens: NOOP,
      onOpenWorker: NOOP,
      onOpenTask: NOOP,
      onOpenBrief: NOOP,
      onOpenHandoff: NOOP,
      onOpenArtifact: NOOP,
      onOpenDoc: NOOP,
    }),
  );
  assert.match(legacyHtml, /data-testid="project-task-view"/);
  assert.doesNotMatch(legacyHtml, /project-task-basis/);
});

test('ProjectPanel renders task basis spec link and restores keyboard focus to the basis trigger on return', () => {
  const specDoc = sampleArtifact({ id: 'art-spec', title: 'Offline Export Spec', kind: 'doc' });
  const base = sampleProject();
  const project: ProjectView = {
    ...base,
    tasks: [
      base.tasks[0],
      {
        ...base.tasks[1],
        basis: [{ kind: 'artifact', artifactId: 'art-spec', title: 'Offline Export Spec' }],
      },
    ],
  };

  const html = wrapStore(
    createElement(ProjectPanel, {
      project,
      plan: EMPTY_PLAN,
      artifacts: [specDoc],
      tab: 'tasks',
      onTab: NOOP,
      views: [{ kind: 'task', taskId: 'T2' }],
      width: 480,
      minWidth: 280,
      maxWidth: 560,
      headingRef: createRef<HTMLHeadingElement>(),
      needsYouRef: createRef<HTMLElement>(),
      onOpen: NOOP,
      onBack: NOOP,
      onClose: NOOP,
      onResize: NOOP,
      onResizeEnd: NOOP,
    }),
  );
  assert.match(html, /data-panel-trigger="basis:artifact:art-spec"/);

  let focused: string | null = null;
  const makeEl = (name: string, connected: boolean, triggerId?: string) =>
    ({
      isConnected: connected,
      getAttribute: (attr: string) => (attr === 'data-panel-trigger' ? (triggerId ?? null) : null),
      focus: () => {
        focused = name;
      },
    }) as unknown as HTMLElement;

  const basisTrigger = makeEl('basis-spec-row', true, 'basis:artifact:art-spec');
  const container = {
    querySelectorAll: () => [basisTrigger] as unknown as NodeListOf<Element>,
  };
  assert.equal(
    restorePanelFocus(
      [
        { element: makeEl('task-row', false, 'task:T2'), triggerId: 'task:T2' },
        {
          element: makeEl('unmounted-row', false, 'basis:artifact:art-spec'),
          triggerId: 'basis:artifact:art-spec',
        },
      ],
      1,
      { container, back: makeEl('back', true), heading: makeEl('heading', true) },
    ),
    basisTrigger,
  );
  assert.equal(focused, 'basis-spec-row');
});
