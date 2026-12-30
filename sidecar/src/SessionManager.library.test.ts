import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryService } from './library/LibraryService.js';
import type { DroidStreamEvent } from '@factory/droid-sdk';
import { writeProviderConversation } from './testing/historyCharacterizationSupport.js';
import { assistantTextDelta } from './testing/fakeFactoryRuntime.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from './testing/sessionManagerTestContext.js';

test('a newly assigned chat ID keeps its launch outputs and captures only successful workspace writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'library-turn-'));
  const cwd = join(root, 'workspace');
  mkdirSync(cwd);
  const library = new LibraryService(root);
  const h = createSessionManagerTestContext({ library });
  try {
    await h.create(chatCommand('draft-id', { goal: '', cwd }));
    const outputs = h.runtime.createCalls[0].extraEnv?.DROIDEX_OUTPUTS;
    assert.ok(outputs);
    writeFileSync(join(outputs, 'budget.csv'), 'cost\n5');
    for (const name of ['report.md', 'failed.md', 'reference.md', 'source.ts'])
      writeFileSync(join(cwd, name), 'result');
    writeFileSync(join(root, 'outside.md'), 'outside');
    symlinkSync(root, join(cwd, 'link'));
    const events: DroidStreamEvent[] = [];
    for (const file of [
      'report.md',
      'failed.md',
      'reference.md',
      'source.ts',
      '../outside.md',
      'link/outside.md',
    ]) {
      const name = file === 'reference.md' ? 'Read' : 'Create';
      events.push(
        { type: 'tool_call', name, toolUseId: file, input: { file_path: file } },
        {
          type: 'tool_result',
          toolUseId: file,
          toolName: name,
          content: 'done',
          isError: file === 'failed.md',
        },
      );
    }
    events.push(
      assistantTextDelta('[Travel budget]('),
      assistantTextDelta(`${join(outputs, 'budget.csv')})`),
    );
    h.provider.session('provider-1').queueStreamEvents(events);
    await h.handle({ type: 'session.send', appSessionId: 'provider-1', text: 'make a report' });
    await h.waitForIdle();
    assert.equal(library.getSessionContext('provider-1')?.outputsDir, outputs);
    assert.deepEqual(
      library
        .searchArtifacts()
        .map((a) => [a.title, a.appSessionId])
        .sort(),
      [
        ['Report', 'provider-1'],
        ['Travel budget', 'provider-1'],
      ],
    );
  } finally {
    await h.dispose();
    library.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a compacted chat cannot replay a global header after switching to a restricted model', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'library-header-'));
  const library = new LibraryService(cwd);
  const h = createSessionManagerTestContext({ library });
  try {
    library.updateProfile({ preferredName: 'GlobalName' });
    library.updateProfile({
      memorySharing: { projects: [`folder:${cwd}`], models: ['droid:blue'] },
    });
    for (const scope of ['preference', 'workspace'] as const)
      library.memory.remember({
        scope,
        kind: 'rule',
        text: `Example ${scope}`,
        workspaceKey: cwd,
        sourceKind: 'user',
      });
    await h.create(chatCommand('header', { cwd, modelId: 'blue' }));
    await h.waitForIdle();
    const original = h.runtime.createCalls[0].systemPromptAppend ?? '';
    assert.match(original, /GlobalName/);
    assert.match(original, /Example preference/);
    const appSessionId = 'provider-1';
    await h.handle({
      type: 'settings.agent.update',
      agent: 'primary',
      appSessionId,
      modelId: 'red',
    });
    h.provider.session(appSessionId).nextCompactResult = {
      newSessionId: 'replacement',
      removedCount: 1,
    };
    await h.handle({ type: 'session.compact', appSessionId });
    const replacement = h.runtime.loadCalls.at(-1)?.handlers.systemPromptAppend ?? '';
    assert.match(replacement, /Example workspace/);
    assert.doesNotMatch(replacement, /GlobalName|Example preference/);
    writeProviderConversation(h.home, 'replacement', 'Header');
    await h.handle({ type: 'session.close', appSessionId });
    const beforeResume = h.runtime.loadCalls.length;
    await h.handle({ type: 'session.resume', appSessionId });
    assert.equal(h.runtime.loadCalls.length, beforeResume + 1);
    const restored = h.runtime.loadCalls.at(-1)?.handlers.systemPromptAppend ?? '';
    assert.match(restored, /Example workspace/);
    assert.doesNotMatch(restored, /GlobalName|Example preference/);
  } finally {
    await h.dispose();
    library.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
