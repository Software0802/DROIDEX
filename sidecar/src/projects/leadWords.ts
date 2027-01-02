import { readFile } from 'node:fs/promises';
import type { SessionQuestion, SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { sessionFilePath } from '../history.js';
import { readProviderTranscript } from '../providers/ProviderTranscriptFile.js';
import { parseTranscriptLines } from '../sessionTranscript.js';
import { transcriptEnding } from '../sidebar/transcriptEnding.js';
import { objectValue } from '../values.js';

export function questionSummary({ questions }: SessionQuestion): string {
  return questions
    .map(({ question, options }, i) => {
      const prefix = questions.length > 1 ? `${String(i + 1)}. ` : '';
      const choices = options.map(({ label }) => label).join(', ');
      return `${prefix}${question}${choices ? ` (${choices})` : ''}`;
    })
    .join('\n');
}

/** What a lead last told the user: how its turn ended, or the update it posted instead of saying it. */
export function leadWords(events: readonly TranscriptEvent[]): string {
  const { reply } = transcriptEnding(events);
  if (reply.trim()) return reply;
  const post = events.findLast(
    ({ kind, role, toolName }) =>
      kind === 'tool_call' && role === 'primary' && toolName?.endsWith('notify_user'),
  );
  const text = objectValue(post?.toolArgs)?.text;
  return typeof text === 'string' ? text : '';
}

/** A stopped worker's last session, from DROIDEX's copy or, for Droid, its own session file. */
export async function readWorkerTranscript(session: SessionSummary): Promise<TranscriptEvent[]> {
  const { appSessionId, provider, providerSessionId } = session;
  let stored: string;
  if (provider === 'droid') {
    const path = providerSessionId && sessionFilePath(providerSessionId);
    if (!path) return [];
    stored = await readFile(path, 'utf8');
  } else stored = await readProviderTranscript(appSessionId);
  return parseTranscriptLines(
    appSessionId,
    providerSessionId ?? appSessionId,
    stored.split('\n'),
    'primary',
  );
}
