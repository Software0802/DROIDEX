import type { ProjectView } from '@droidex/protocol';
import type { FeedItem, ProjectActivityEntry } from '../../components/chatFeed';
import {
  PROJECT_WAKE_PREFIX,
  projectWakeSections,
  WORKER_WAKE,
} from '../../components/transcript/chatNoticeText';
import type { ProjectSteps } from '../../components/transcript/projectTranscript';
import { correlateResults } from '../../components/transcript/rows';
import { stripAnsi } from '../../lib/tools';
import { REPORTED, workerWake } from './leadConversation';
import { findTask, findWorker } from './projectNames';
import { isFailureRun } from './projectSteps';

const REPORT_STATUS = /^T[1-9][0-9]* (?:done|blocked|needs input|stopped|working)\b[:.]?\s*/;

export function foldProjectActivity(
  project: ProjectView,
  steps: ProjectSteps,
  items: FeedItem[],
): FeedItem[] {
  const result: FeedItem[] = [];
  let itemsInRun: FeedItem[] = [];
  let entries: ProjectActivityEntry[] = [];
  const flush = () => {
    if (entries.length > 1)
      result.push({
        type: 'worked',
        key: itemsInRun[0].key,
        items: itemsInRun,
        activity: entries,
        durationMs: 0,
      });
    else result.push(...itemsInRun);
    itemsInRun = [];
    entries = [];
  };
  for (const item of items) {
    const activity = activities(project, steps, item);
    if (activity.length) {
      itemsInRun.push(item);
      entries.push(...activity);
    } else {
      flush();
      result.push(item);
    }
  }
  flush();
  return result;
}

function activities(
  project: ProjectView,
  steps: ProjectSteps,
  item: FeedItem,
): ProjectActivityEntry[] {
  if (
    item.type === 'message' &&
    item.event.author === 'user' &&
    item.event.text?.startsWith(PROJECT_WAKE_PREFIX)
  ) {
    const entries: ProjectActivityEntry[] = [];
    for (const [index, section] of projectWakeSections(item.event.text).entries()) {
      const entry = reportActivity(project, section, item.event.ts, `${item.key}:${String(index)}`);
      if (!entry) return [];
      entries.push(entry);
    }
    return entries;
  }
  if (item.type === 'error' && item.attempts === undefined)
    return [
      {
        id: item.key,
        kind: 'failure',
        title: 'Failed',
        body: stripAnsi(item.event.text ?? ''),
        ts: item.event.ts,
      },
    ];
  if (item.type !== 'tools' || !isFailureRun(item.events)) return [];
  const { resultByCall } = correlateResults(item.events);
  return [...resultByCall].flatMap(([call, result]) => {
    const output = stripAnsi(result.text ?? '');
    const status = steps.quietStep(call, output, true);
    if (!status) return [];
    return [
      {
        id: result.id,
        kind: 'failure',
        title: status.said,
        body: status.why ?? output,
        ts: result.ts,
      },
    ];
  });
}

export function reportActivity(
  project: ProjectView,
  section: ReturnType<typeof projectWakeSections>[number],
  ts: number,
  id: string,
): ProjectActivityEntry | undefined {
  const said = section.head === WORKER_WAKE ? workerWake(section.body) : undefined;
  if (said?.kind !== 'report') return undefined;
  const worker = said.workerId ? findWorker(project, said.workerId)?.worker : undefined;
  const name = worker?.title ?? findTask(project, said.taskId)?.title ?? 'A worker';
  const status =
    said.status === 'done' || said.status === 'working'
      ? 'reported'
      : (REPORTED.get(said.status) ?? 'reported');
  return {
    id: section.wake ?? id,
    kind: 'report',
    title: `${name} ${status}`,
    body: said.message.trim().replace(REPORT_STATUS, ''),
    ts,
    workerId: worker?.id,
  };
}
