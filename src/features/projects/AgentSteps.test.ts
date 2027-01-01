import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectView, TranscriptEvent } from '@droidex/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentSteps } from './AgentSteps';
import { CurrentProject } from './currentProject';

test('the Project chat distinguishes cancelling a task from marking it done', () => {
  const project: ProjectView = {
    id: 'parser',
    name: 'Parser',
    goal: 'Rewrite the parser',
    cwd: '/repo',
    folder: '/projects/parser',
    lead: { provider: 'droid' },
    tasks: [{ id: 'T1', title: 'Rewrite parser', state: 'working', workers: [] }],
    waiting: [],
    createdAt: 1,
    updatedAt: 1,
  };
  for (const [cancelled, active, settled] of [
    [true, 'Cancelling Rewrite parser', 'Lead cancelled Rewrite parser'],
    [undefined, 'Marking Rewrite parser done', 'Lead marked Rewrite parser done'],
  ] as const) {
    const call: TranscriptEvent = {
      id: 'call',
      appSessionId: 'lead',
      sourceSessionId: 'lead',
      role: 'primary',
      ts: 1,
      kind: 'tool_call',
      toolName: 'mcp__droidex-project__resolve_task',
      toolUseId: 'resolve',
      toolArgs: { task: 'T1', summary: 'Parser scope decided.', ...(cancelled && { cancelled }) },
    };
    const result: TranscriptEvent = {
      id: 'result',
      appSessionId: 'lead',
      sourceSessionId: 'lead',
      role: 'primary',
      ts: 2,
      kind: 'tool_result',
      toolUseId: 'resolve',
      text: JSON.stringify({ state: cancelled ? 'cancelled' : 'done' }),
    };
    const render = (events: TranscriptEvent[]) =>
      renderToStaticMarkup(
        createElement(CurrentProject.Provider, {
          value: project,
          children: createElement(AgentSteps, { events, live: true }),
        }),
      );
    assert.ok(render([call]).includes(active), `Expected ${active}`);
    assert.ok(render([call, result]).includes(settled), `Expected ${settled}`);
  }
});
