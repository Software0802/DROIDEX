import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { ServerEvent } from '@droidex/protocol';
import { SessionForks } from './SessionForks.js';
import type { LiveSession } from './SessionLifecycle.js';
import { SessionRegistry } from './SessionRegistry.js';
import { NO_PROVIDER_PROBES, ProviderProbes } from './providers/providerProbes.js';
import { SessionLineageStore, sessionLineagePath } from './sessionLineage.js';
import { deferred } from './testing/deferred.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

for (const timing of ['during indexing', 'in the storage queue']) {
  for (const change of ['lowered autonomy', 'replaced source']) {
    test(`a copy handles ${change} ${timing}`, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'fork-settings-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const queued = timing === 'in the storage queue';
      const source = sessionSummary({ appSessionId: 'source', autonomy: 'medium' });
      const stored = new Map([['source', source]]);
      const lineage = new SessionLineageStore(sessionLineagePath(dir));
      const events: ServerEvent[] = [];
      const errors: string[] = [];
      const finishFlush = deferred();
      const copyQueued = deferred();
      const registry = new SessionRegistry<LiveSession>({
        history: {
          syncSummaries: ([session]) => {
            if (session.appSessionId === 'blocker') return false;
            stored.set(session.appSessionId, session);
            return true;
          },
          flush: () => finishFlush.promise,
          summaryPatchesAndHidden: () => ({
            patches: new Map(),
            hiddenProviderSessionIds: new Set(),
          }),
        },
        loadOrdinarySessions: () => [...stored.values()].map((summary) => ({ summary })),
        projectSummary: (summary) => lineage.project(summary),
        onSummaryUpdated: () => undefined,
        now: () => 100,
      });
      const pending = [];
      if (queued) {
        stored.set('blocker', sessionSummary({ appSessionId: 'blocker' }));
        pending.push(registry.updateStoredSummary('blocker', { title: 'Pending write' }));
        if (change === 'lowered autonomy')
          pending.push(registry.updateStoredSummary('source', { autonomy: 'low' }));
        const update = registry.updateStoredSummary.bind(registry);
        t.mock.method(registry, 'updateStoredSummary', (...args: Parameters<typeof update>) => {
          const result = update(...args);
          copyQueued.resolve();
          return result;
        });
      } else {
        finishFlush.resolve();
      }
      const changeSource = () => {
        stored.set(
          'source',
          change === 'lowered autonomy'
            ? { ...source, autonomy: 'low' }
            : { ...source, providerSessionId: 'replacement' },
        );
      };
      const forks = new SessionForks({
        registry,
        lineage,
        providerProbes: new ProviderProbes(NO_PROVIDER_PROBES),
        provider: () => ({
          kind: 'droid',
          create: () => assert.fail('Unexpected create'),
          resume: () => assert.fail('Unexpected resume'),
          readUsage: () => assert.fail('Unexpected usage read'),
          fork: async () => ({ providerSessionId: 'copy' }),
        }),
        indexSessionFiles: async () => {
          stored.set('copy', sessionSummary({ appSessionId: 'copy', autonomy: 'medium' }));
          if (!queued) changeSource();
        },
        readTranscript: () => assert.fail('Unexpected transcript read'),
        updateModel: () => assert.fail('Unexpected model change'),
        admitForkOpen: () => () => undefined,
        beginForkOpen: () => undefined,
        endForkOpen: () => undefined,
        isCloseRequested: () => false,
        isShutdownStarted: () => false,
        create: () => assert.fail('Unexpected branch'),
        send: () => assert.fail('Unexpected send'),
        emit: (event) => events.push(event),
        emitError: ({ message }) => errors.push(message),
      });
      const copy = forks.fork({
        type: 'session.fork',
        clientRef: 'test-copy',
        appSessionId: 'source',
        lineage: 'fork',
        title: 'Copy',
      });
      try {
        if (queued) {
          await Promise.race([copyQueued.promise, copy]);
          if (change === 'replaced source') changeSource();
        }
      } finally {
        finishFlush.resolve();
        await Promise.all([...pending, copy]);
      }
      if (change === 'replaced source') {
        assert.equal(events.length, 0);
        assert.match(errors[0] ?? '', /changed while it was being copied/);
      } else {
        assert.deepEqual(errors, []);
        assert.equal(stored.get('source')?.autonomy, 'low');
        assert.equal(stored.get('copy')?.autonomy, 'low');
      }
    });
  }
}
