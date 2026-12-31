import { isRecord, type TranscriptEvent } from '@droidex/protocol';

// Each harness's step status, in the three the plan card shows. A cancelled
// step is dropped rather than shown done: the agent never did that work.
const STEP_STATUSES = new Map([
  ['pending', 'pending'],
  ['in_progress', 'in_progress'],
  ['inProgress', 'in_progress'],
  ['completed', 'completed'],
]);

// Claude Code, OpenCode and Devin send their plan as a list of
// `{ content, status }` steps, and Codex's and ACP's plan updates are carried
// the same way. The renderer reads one shape, Droid's TodoWrite snapshot: a
// numbered string with one `[status] text` per line.
export function withTodoSnapshot(event: TranscriptEvent): TranscriptEvent {
  if (event.kind !== 'tool_call' || !/todo/i.test(event.toolName ?? '')) return event;
  const steps = isRecord(event.toolArgs) ? event.toolArgs.todos : undefined;
  if (!Array.isArray(steps)) return event;
  const lines = steps.flatMap((step: unknown) => {
    if (!isRecord(step) || typeof step.content !== 'string') return [];
    const status = STEP_STATUSES.get(String(step.status));
    // One step is one line of the snapshot.
    const text = step.content.replace(/\s+/g, ' ').trim();
    return status && text ? [`[${status}] ${text}`] : [];
  });
  const todos = lines.map((line, index) => `${String(index + 1)}. ${line}`).join('\n');
  return { ...event, toolArgs: { todos } };
}

/* The newest list the chat itself sent, in the shape above; an emptied one
   counts. An agent it started keeps its own list, so only the primary's is read. */
export function latestPlan(events: readonly TranscriptEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { role, kind, toolName = '', toolArgs } = events[index];
    if (role !== 'primary' || kind !== 'tool_call') continue;
    // The Projects beta's `todo_add` and `todo_done` each handled one reminder.
    if (!/todo/i.test(toolName) || /todo_(add|done)$/.test(toolName)) continue;
    if (isRecord(toolArgs) && typeof toolArgs.todos === 'string') return toolArgs.todos;
  }
  return undefined;
}
