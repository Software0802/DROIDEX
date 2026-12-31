import assert from 'node:assert/strict';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HistoryIndex } from '../history.js';

export function storeForkTranscript(
  home: string,
  providerSessionId: string,
  assistantText: string,
  provider: 'droid' | 'codex' = 'droid',
  extra: unknown[] = [],
): void {
  const dir =
    provider === 'droid'
      ? join(home, '.factory', 'sessions', '2026', '06')
      : join(home, 'Library', 'Application Support', 'DROIDEX', 'provider-sessions');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${providerSessionId}.jsonl`);
  const lines = [
    {
      type: 'session_start',
      id: providerSessionId,
      provider,
      cwd: home,
      sessionTitle: 'Source chat',
    },
    {
      type: 'message',
      id: 'a1',
      timestamp: '2026-06-12T00:00:00.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] },
    },
    ...extra,
  ];
  writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
  const stat = statSync(path);
  const index = new HistoryIndex();
  try {
    assert.equal(
      index.applySessionFileReconciliation({
        previousRevision: 0,
        revision: 1,
        changed: 1,
        upserts: [
          {
            providerSessionId,
            path,
            birthtimeMs: stat.birthtimeMs,
            mtimeMs: stat.mtimeMs,
            sizeBytes: stat.size,
            settingsMtimeMs: null,
            summary: null,
          },
        ],
        removedProviderSessionIds: [],
      }),
      true,
    );
  } finally {
    index.close();
  }
}
