import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectView, ProjectWorkerState, TranscriptEvent } from '@droidex/protocol';
import { ProjectTranscript } from '../../components/transcript/projectTranscript';
import { initialState, StaticStoreProvider } from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { projectTranscriptFor } from './projectTranscript';
import { WorkerDetail } from './WorkerDetail';

const URL = 'https://github.com/o/r/pull/7';
const title = 'Parse nested blocks';

// `linkedOnly`: the worker never reported its PR; only its chat linked it.
function render(
  state: ProjectWorkerState,
  archived = false,
  linkedOnly = false,
  transcript: TranscriptEvent[] = [],
): string {
  const worker = {
    id: 'W1',
    title,
    label: 'builder',
    harness: 'droid' as const,
    appSessionId: 'w1',
    state,
    pullRequestUrl: linkedOnly ? undefined : URL,
  };
  const project: ProjectView = {
    id: 'p',
    name: 'Parser',
    goal: 'Parse nested blocks',
    cwd: '/repo',
    folder: '/projects/parser',
    createdAt: 0,
    updatedAt: 0,
    waiting: [],
    lead: { provider: 'droid' },
    tasks: [{ id: 'T1', title, state: 'done', workers: [worker] }],
    ...(archived && { archivedAt: 1 }),
  };
  const link = { url: URL, number: 7, title: 'Parser', state: 'OPEN', isDraft: false };
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: {
        ...initialState,
        sessions: { w1: sessionSummary('w1', { cwd: '/repo' }) },
        transcripts: { w1: transcript },
        chatMetadata: linkedOnly ? { w1: { pullRequests: [{ ...link, headRefName: 'p' }] } } : {},
      },
      dispatch: () => {},
      children: createElement(ProjectTranscript.Provider, {
        value: projectTranscriptFor(project),
        children: createElement(WorkerDetail, {
          project,
          taskId: 'T1',
          worker,
          onOpenHandoff: () => {},
          onOpenFile: () => {},
        }),
      }),
    }),
  );
}

test("a done worker's open PR keeps Auto-fix PR, while it takes no messages", () => {
  const done = render('done');
  assert.match(done, /Auto-fix PR/);
  assert.doesNotMatch(done, /Message Parse nested blocks/);
});

test('a member keeps questions, failed steps and interruptions outside its turn fold', () => {
  const transcript = [
    { author: 'user', text: 'Check the parser.' },
    { text: 'I will check the parser fixtures.' },
    { kind: 'thinking', text: 'Examining the fixture set' },
    {
      kind: 'tool_call',
      toolName: 'Execute',
      toolUseId: 'one',
      toolArgs: { command: 'printf start' },
    },
    { kind: 'tool_result', toolUseId: 'one', text: 'Started' },
    { kind: 'tool_call', toolName: 'AskUserQuestion', toolUseId: 'question' },
    { kind: 'tool_result', toolUseId: 'question', text: '"Which grammar?"="Nested blocks"' },
    {
      kind: 'tool_call',
      toolName: 'Execute',
      toolUseId: 'two',
      toolArgs: { command: 'printf failed' },
    },
    { kind: 'tool_result', toolUseId: 'two', text: 'Invalid fixture', isError: true },
    { kind: 'error', text: 'Request interrupted by user.' },
  ] satisfies Partial<TranscriptEvent>[];
  const html = render(
    'stopped',
    false,
    false,
    transcript.map((event, index) => ({
      id: String(index),
      appSessionId: 'w1',
      sourceSessionId: 'w1',
      role: 'primary',
      ts: 1000 * index,
      kind: 'text',
      ...event,
    })),
  );
  assert.match(html, /Worked/);
  assert.match(html, /Nested blocks/);
  assert.match(html, /printf failed/);
  assert.match(html, /Request interrupted by user\./);
  assert.doesNotMatch(
    html,
    /printf start|Examining the fixture set|I will check the parser fixtures/,
  );
});

test("a paused, queued or stopped worker's PR, or an archived Project's, only links out", () => {
  const states: ProjectWorkerState[] = ['paused', 'queued', 'stopped'];
  const archived = [render('done', true), render('working', true)];
  const linked = states.map((state) => render(state, false, true));
  for (const html of [...states.map((state) => render(state)), ...archived, ...linked]) {
    assert.doesNotMatch(html, /Auto-fix PR/);
    assert.match(html, /aria-label="Open pull request #7"/);
    assert.doesNotMatch(html, /Message Parse nested blocks/);
  }
});
