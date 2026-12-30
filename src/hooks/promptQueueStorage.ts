import { isRecord } from '@droidex/protocol';
import { isEmbedded } from '../lib/embed';
import { getLocalStorage } from '../lib/localStorage';
import type { QueuedPrompt } from '../lib/promptQueue';
import type { AppState } from './useStore';

const STORAGE_KEY = 'droid-prompt-queue';
const LIST_FIELDS = [
  'mentions',
  'framePins',
  'elementPins',
  'componentPins',
] as const satisfies readonly (keyof QueuedPrompt)[];

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isQueuedPrompt(value: unknown): value is QueuedPrompt {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    isTextList(value.skills) &&
    isTextList(value.files) &&
    (value.rowKeys === undefined || isTextList(value.rowKeys)) &&
    (value.sideChatReplies === undefined || isTextList(value.sideChatReplies)) &&
    LIST_FIELDS.every(
      (field) =>
        value[field] === undefined || (Array.isArray(value[field]) && value[field].every(isRecord)),
    ) &&
    (value.libraryArtifacts === undefined ||
      (Array.isArray(value.libraryArtifacts) &&
        value.libraryArtifacts.every((item) => isRecord(item) && isRecord(item.artifact)))) &&
    (value.canvasContext === undefined || isRecord(value.canvasContext)) &&
    (value.design === undefined ||
      (isRecord(value.design) &&
        Array.isArray(value.design.references) &&
        value.design.references.every(isRecord)))
  );
}

/** The prompts still queued when the app last closed, held: the turn they waited for may be long gone. */
export function loadPromptQueue(): Pick<AppState, 'promptQueue' | 'heldQueues'> {
  const promptQueue: AppState['promptQueue'] = {};
  const heldQueues: AppState['heldQueues'] = {};
  if (isEmbedded()) return { promptQueue, heldQueues };
  try {
    const stored: unknown = JSON.parse(getLocalStorage()?.getItem(STORAGE_KEY) ?? '{}');
    for (const [appSessionId, prompts] of Object.entries(isRecord(stored) ? stored : {})) {
      const queued = Array.isArray(prompts) ? prompts.filter(isQueuedPrompt) : [];
      if (queued.length === 0) continue;
      promptQueue[appSessionId] = queued;
      heldQueues[appSessionId] = 'held';
    }
  } catch {
    // Unreadable storage is an empty queue.
  }
  return { promptQueue, heldQueues };
}

export function savePromptQueue(queue: AppState['promptQueue']): void {
  if (isEmbedded()) return;
  const waiting = Object.entries(queue).filter(([, prompts]) => prompts.length > 0);
  try {
    const storage = getLocalStorage();
    // Cleared first: a store too full for this queue must not keep the last one, whose prompts may be sent.
    storage?.removeItem(STORAGE_KEY);
    if (waiting.length > 0)
      storage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(waiting)));
  } catch {
    // It loses the queue on the next launch, never now.
  }
}
