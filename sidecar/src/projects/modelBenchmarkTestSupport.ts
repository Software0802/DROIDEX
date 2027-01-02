import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import {
  FactoryDroidMessageRole,
  InitializeSessionResultSchema,
  type DroidStreamEvent,
  type MessageOptions,
} from '@factory/droid-sdk/node';

import { git } from '../gitWorktrees.js';
import { LibraryService } from '../library/LibraryService.js';
import { deferred } from '../testing/deferred.js';
import {
  assistantTextDelta,
  FakeFactorySession,
  successfulResultEvent,
} from '../testing/fakeFactoryRuntime.js';
import { testLimits, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo } from '../testing/projectRuntimeFixture.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { PortRanges } from './portRanges.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { ProjectService } from './ProjectService.js';

export interface Clock {
  now(): number;
  advance(ms: number): number;
}

export function createClock(t: TestContext, start = 1_700_000_000_000): Clock {
  let current = start;
  t.mock.method(Date, 'now', () => current);
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
      return current;
    },
  };
}

/**
 * Waits for a Project state predicate by listening to `projects.onChange`
 * (event-driven, zero polling sleep).
 */
export function waitForProjectState(
  projects: ProjectService,
  projectId: string,
  check: () => void,
): Promise<void> {
  try {
    check();
    return Promise.resolve();
  } catch {
    // Wait for subsequent project state changes.
  }
  return new Promise<void>((resolve) => {
    const unsubscribe = projects.onChange((changedId) => {
      if (changedId !== projectId) return;
      try {
        check();
        unsubscribe();
        resolve();
      } catch {
        // Keep waiting until the expected state arrives.
      }
    });
  });
}

/**
 * FakeFactorySession variant that confirms prompt receipt immediately so
 * `start_agent` / `deliver` settles admission, then holds the streaming turn
 * open until `deferTurnFinish()` resolves or `interrupt()` / `close()` fires.
 */
interface TurnGate {
  readonly promise: Promise<void>;
  resolve(): void;
}

class ControlledSession extends FakeFactorySession {
  private readonly finishGates: TurnGate[] = [];
  private activeGate?: { gate: TurnGate; interrupted: boolean };

  deferTurnFinish(): TurnGate {
    const gate = deferred();
    const handle: TurnGate = {
      promise: gate.promise,
      resolve: () => {
        gate.resolve();
      },
    };
    this.finishGates.push(handle);
    return handle;
  }

  override async interrupt(): Promise<void> {
    await super.interrupt();
    if (this.activeGate) {
      this.activeGate.interrupted = true;
      this.activeGate.gate.resolve();
    }
  }

  override async close(): Promise<void> {
    if (this.activeGate) {
      this.activeGate.interrupted = true;
      this.activeGate.gate.resolve();
    }
    await super.close();
  }

  override async *stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined> {
    this.prompts.push(prompt);
    const gate = this.finishGates.shift();
    if (options.turnId) {
      yield {
        type: 'user',
        message: {
          id: options.turnId,
          role: FactoryDroidMessageRole.User,
          content: [{ type: 'text', text: prompt }],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      };
    }
    yield assistantTextDelta('Working...');
    let interrupted = false;
    if (gate) {
      const active = { gate, interrupted: false };
      this.activeGate = active;
      await gate.promise;
      interrupted = active.interrupted;
      if (this.activeGate === active) this.activeGate = undefined;
    }
    const streamError = this.nextStreamError;
    delete this.nextStreamError;
    if (streamError) throw streamError;
    if (interrupted) {
      yield {
        type: 'result',
        sessionId: this.sessionId,
        durationMs: 0,
        tokenUsage: null,
        messages: [],
        text: '',
        turnCount: 1,
        success: false,
        interrupted: true,
        subtype: 'interrupted',
        error: null,
      };
      return;
    }
    yield successfulResultEvent(this.sessionId);
  }
}

export function configuredSession(
  id: string,
  calls: ConstructorParameters<typeof FakeFactorySession>[2],
  options: { modelId?: string; reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' } = {},
) {
  const session = new ControlledSession(id, {}, calls, {
    settings: {
      ...(options.modelId ? { modelId: options.modelId } : {}),
      ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
    },
  });
  session.initResult = InitializeSessionResultSchema.parse({
    ...session.initResult,
    settings: {
      ...session.initResult.settings,
      ...(options.modelId ? { modelId: options.modelId } : {}),
      reasoningEffort: options.reasoningEffort ?? 'none',
    },
    availableModels: [
      {
        id: options.modelId ?? 'model-default',
        displayName: options.modelId ?? 'model-default',
        shortDisplayName: options.modelId ?? 'model-default',
        modelProvider: 'factory',
        supportedReasoningEfforts: options.reasoningEffort
          ? ['low', 'medium', 'high', 'xhigh']
          : [],
        defaultReasoningEffort: options.reasoningEffort ?? 'none',
      },
    ],
  });
  return session;
}

export async function createBenchmarkHarness(t: TestContext, clock: Clock) {
  const observer: { runtime?: ProjectRuntime } = {};
  type Served = NonNullable<Awaited<ReturnType<ProjectRuntime['serve']>>>;
  const served = new Map<string, Served>();
  const closedSessions = new Set<string>();
  const closeWaiters = new Map<string, (() => void)[]>();

  const h = createSessionManagerTestContext({
    beforeFirstTurn: (session, clientRef) =>
      h.manager.chatLaunches.beforeFirstTurn(session, clientRef),
    projectTools: {
      async serve(session) {
        const entry = await observer.runtime?.serve(session);
        if (entry) {
          served.set(entry.caller.role, entry);
          if (session.id) served.set(session.id, entry);
        }
        return entry;
      },
      async mayContinue(appSessionId, projectTools) {
        return (await observer.runtime?.mayContinue(appSessionId, projectTools)) ?? false;
      },
      refusedTurn(appSessionId, projectTools) {
        return observer.runtime?.refusedTurn(appSessionId, projectTools);
      },
      onUserMessageSubmitted(appSessionId, text, messageId) {
        observer.runtime?.onUserMessageSubmitted(appSessionId, text, messageId);
      },
      async prepareLeadUserTurn(appSessionId, text, messageId) {
        return observer.runtime?.prepareLeadUserTurn(appSessionId, text, messageId);
      },
      onSessionCompacted(appSessionId, completionId) {
        void observer.runtime?.notifyCompaction(appSessionId, completionId);
      },
      async beforeLeadTurn(boundary, emergency) {
        return observer.runtime?.leadContinuity.beforeLeadTurn(boundary, emergency);
      },
      async leadTurnSucceeded(summary, current) {
        await observer.runtime?.leadContinuity.leadTurnSucceeded(summary, current);
      },
      async queueLeadInput(id, messageId, text, input) {
        return (
          (await observer.runtime?.leadContinuity.queueLeadInput(id, messageId, text, input)) ??
          false
        );
      },
      heardUser(appSessionId, text, messageId) {
        observer.runtime?.heardUser(appSessionId, text, messageId);
      },
    },
    onEvent: (event) => {
      h.manager.chatLaunches.observe(event);
      observer.runtime?.observe(event);
      if (event.type === 'session.closed') {
        closedSessions.add(event.appSessionId);
        const waiters = closeWaiters.get(event.appSessionId);
        if (waiters) {
          closeWaiters.delete(event.appSessionId);
          for (const resolve of waiters) resolve();
        }
      }
    },
  });

  const repoDir = join(h.home, 'repo');
  mkdirSync(repoDir, { recursive: true });
  await initWorktreeRepo(repoDir);
  await git(repoDir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);

  const userDataDir = join(h.home, 'isolated-user-data');
  const library = new LibraryService(userDataDir);
  const root = join(userDataDir, 'projects');
  const problems: string[] = [];
  const limits = testLimits();

  const created = await ProjectService.open(
    root,
    () => undefined,
    () => clock.now(),
  );
  const { id } = await created.create({
    name: 'Bench Project',
    goal: 'Validate automatic model benchmarks without leaking chat text',
    cwd: repoDir,
    lead: { provider: 'droid', modelId: 'model-lead' },
  });

  const makeRuntime = async () => {
    const projects = await ProjectService.open(
      root,
      () => undefined,
      () => clock.now(),
    );
    const runtime = new ProjectRuntime(
      projects,
      {
        chatLaunches: h.manager.chatLaunches,
        chatGeneration: (sessionId) => h.manager.chatGeneration(sessionId),
        projectInteractions: h.manager.projectInteractions,
        appendStoredStatus: (sessionId, text) => h.manager.appendStoredStatus(sessionId, text),
        readAltCatalog: (profile) => h.manager.readAltCatalog(profile),
        harnessLimits: limits,
        handle: (command) => h.handle(command),
        retireSession: (sessionId) => h.manager.retireSession(sessionId),
        interruptProjectTurn: (sessionId) => h.manager.interruptProjectTurn(sessionId),
        answerQuestion: (...args) => h.manager.answerQuestion(...args),
        setChatModel: (...args) => h.manager.setChatModel(...args),
        removeProjectWorktree: (cwd, worktreeRoot) =>
          h.manager.removeProjectWorktree(cwd, worktreeRoot),
        whenHarnessChecked: (harness) => h.manager.whenHarnessChecked(harness),
        turnsContinuedAtStart: () => h.manager.turnsContinuedAtStart(),
        whenSessionsKnown: () => h.manager.whenSessionsKnown(),
      },
      { view: () => Promise.resolve({ status: 'no-pr' as const }) },
      (_projectId, message) => problems.push(message),
      new PortRanges(join(userDataDir, 'port-leases')),
      library,
    );
    observer.runtime = runtime;
    await runtime.start();
    return { projects, runtime };
  };

  let active = await makeRuntime();
  t.after(async () => {
    active.runtime.close();
    library.close();
    await h.dispose();
  });

  const workerCall = async (appSessionId: string) => {
    const entry = await active.runtime.serve({ id: appSessionId, isCurrent: () => true });
    assert.ok(entry, `Expected worker MCP server for ${appSessionId}`);
    return toolCaller(entry.server);
  };

  return {
    h,
    id,
    repoDir,
    root,
    userDataDir,
    library,
    problems,
    served,
    get projects() {
      return active.projects;
    },
    get runtime() {
      return active.runtime;
    },
    workerCall,
    waitForSessionClosed(appSessionId: string): Promise<void> {
      if (closedSessions.has(appSessionId) || !h.manager.chatLaunches.isLive(appSessionId)) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const list = closeWaiters.get(appSessionId) ?? [];
        list.push(resolve);
        closeWaiters.set(appSessionId, list);
      });
    },
    async restartRuntime() {
      active.runtime.close();
      active = await makeRuntime();
      return active;
    },
  };
}
