import { chromium, expect } from '@playwright/test';
import { join } from 'node:path';
import type { TranscriptEvent } from '@droidex/protocol';
import { session } from '../../tests/fixtures/automationFixtures';
import { openProject } from '../../tests/integration/projectsFixture';

const scratch = '/tmp/droidex-worker-results.CFdPum';
const stage = process.argv[2];
const baseline = stage === 'before';
const assets = baseline
  ? join(scratch, 'baseline/dist')
  : stage === 'combined' ? join(scratch, 'combined/dist') : join(process.cwd(), 'dist');
const origin = `http://127.0.0.1:${baseline ? '4160' : '4161'}`;
process.env.DROIDEX_TEST_URL = origin;
const member = { ...session, appSessionId: 'worker-2', projectTools: 'worker-2' as const };
const errorText = 'Parser stopped because the sample fixture is missing.';
const resultText = 'The parser handles nested blocks. All 12 fixture tests passed.';
let sequence = 0;
const baseTime = Date.now() - 120_000;
function event(fields: Partial<TranscriptEvent>): TranscriptEvent {
  sequence++;
  return {
    id: `example-${String(sequence)}`, appSessionId: member.appSessionId,
    sourceSessionId: member.appSessionId, role: 'primary', ts: baseTime + sequence * 1000,
    kind: 'text', ...fields,
  };
}
function commands(prefix: string) {
  return Array.from({ length: 23 }, (_, index) => {
    const toolUseId = `${prefix}-${String(index + 1)}`;
    return [
      event({ kind: 'tool_call', toolName: 'Execute', toolUseId, toolArgs: { command: `printf '${prefix} ${String(index + 1)}'` } }),
      event({ kind: 'tool_result', toolUseId, text: 'Fixture found' }),
    ];
  }).flat();
}
const historical = [
  event({ author: 'user', text: 'Please verify nested parser blocks.' }),
  event({ text: 'I will inspect the parser and list the existing fixtures.' }),
  event({ kind: 'thinking', text: 'Compare the nested cases against the simple block.' }),
  ...commands('fixture'),
  event({ kind: 'tool_call', toolName: 'TodoWrite', toolUseId: 'plan', toolArgs: { todos: [{ content: 'Read parser fixtures', status: 'completed' }] } }),
  event({ kind: 'tool_result', toolUseId: 'plan', text: 'Plan saved' }),
  event({ text: resultText }),
];
const liveEvents = [
  event({ author: 'user', text: 'From the lead:\n\nCheck the edge cases next.' }),
  event({ text: 'I will check long inputs and malformed nesting.' }),
  event({ kind: 'thinking', text: 'Check the error case first.' }),
  ...commands('edge fixture'),
  event({ kind: 'tool_call', toolName: 'Execute', toolUseId: 'check', toolArgs: { command: 'printf edge-case-check' } }),
];
const browser = await chromium.launch({ headless: true });
try {
  for (const [theme, width, height] of [['light', 1320, 888], ['dark', 1320, 888], ['dark', 390, 844]] as const) {
    const name = width === 390 ? 'phone' : theme;
    const context = await browser.newContext({ viewport: { width: 1320, height }, colorScheme: theme, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      await page.addInitScript((payload) => {
        localStorage.setItem('droid-theme', JSON.stringify({ mode: payload }));
        localStorage.setItem('droid-tool-activity', JSON.stringify({ density: 'balanced', inlineDiffs: true }));
      }, theme);
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        await route.fulfill({ path: join(assets, path) });
      });
      const bridge = await openProject(page, { sessions: [member] });
      if (width === 390) {
        await page.setViewportSize({ width, height });
        await page.getByRole('tab', { name: 'Tasks', exact: true }).click();
      }
      await page.getByRole('button', { name: /^Open Parser step 2,/ }).click();
      await page.getByRole('button', { name: /^Open Parser step 2,/ }).click();
      const worker = page.getByTestId('project-worker-detail');
      await expect(worker.getByText('Conversation', { exact: true })).toBeVisible();
      bridge.emit({ type: 'session.history', appSessionId: member.appSessionId, transcripts: historical });
      const worked = worker.getByRole('button', { name: /^Worked/ });
      const calls = worker.getByRole('button', { name: 'Ran 23 commands' });
      const previous = worker.getByText(resultText);
      await expect(previous).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      if (!baseline) {
        await expect(worked).toHaveCount(1);
        await expect(worked).toHaveAttribute('aria-expanded', 'false');
        await expect(calls).toHaveCount(0);
      }
      bridge.emit({ type: 'session.updated', session: { ...member, phase: 'running', streaming: true } });
      for (const row of liveEvents) bridge.emit({ type: 'event.appended', event: row });
      await expect(worker.getByText('Check the edge cases next.')).toBeVisible();
      const liveMessage = worker.getByText('I will check long inputs and malformed nesting.');
      if (baseline) {
        await expect(liveMessage).toBeVisible();
        await expect(calls).toBeVisible();
        await expect(worker.getByText('edge-case-check', { exact: false })).toBeVisible();
      } else {
        await expect(liveMessage).toHaveCount(0);
        await expect(worker.getByText('Running a command', { exact: true })).toBeVisible();
        await expect(worker.getByText('edge-case-check', { exact: false })).toHaveCount(0);
      }
      await worker.screenshot({ path: join(scratch, 'evidence', `${stage}-${name}.png`), animations: 'disabled' });
      if (!baseline && width !== 390 && theme === 'light') {
        await worked.focus();
        await page.keyboard.press('Enter');
        await expect(worked).toHaveAttribute('aria-expanded', 'true');
        await expect(calls).toBeVisible();
        await calls.click();
        await expect(worker.getByText('fixture 1', { exact: false }).first()).toBeVisible();
        await worker.screenshot({ path: join(scratch, 'evidence', 'after-expanded.png'), animations: 'disabled' });
        await worked.focus();
        await page.keyboard.press('Space');
        await expect(worked).toHaveAttribute('aria-expanded', 'false');
        await expect(calls).toBeHidden();
        await expect(worked).toBeFocused();
      }
      if (!baseline) {
        bridge.emit({ type: 'event.appended', event: event({ kind: 'error', text: errorText }) });
        bridge.emit({ type: 'question.requested', question: { appSessionId: member.appSessionId, requestId: 'ask-1', questions: [{ index: 0, question: 'Which fixture should be used?', options: [{ label: 'Nested blocks' }, { label: 'Plain blocks' }] }] } });
        await expect(worker.getByText('Which fixture should be used?')).toBeVisible();
        await expect(worker.getByText(errorText)).toBeVisible();
        await expect(liveMessage).toHaveCount(0);
        bridge.emit({ type: 'interaction.cancelled', appSessionId: member.appSessionId, requestId: 'ask-1' });
        await expect(worker.getByText('Which fixture should be used?')).toHaveCount(0);
        bridge.emit({ type: 'approval.requested', request: { appSessionId: member.appSessionId, requestId: 'approve-1', kind: 'exec', title: 'Run a shell command', detail: 'printf sample-fixture', canAlwaysAllow: false, raw: null } });
        await expect(worker.getByRole('button', { name: 'Allow once' })).toBeVisible();
        await expect(worker.getByText('printf sample-fixture')).toBeVisible();
        if (width === 390) {
          expect(await worker.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(width);
          await worker.screenshot({ path: join(scratch, 'evidence', 'after-phone-approval.png'), animations: 'disabled' });
        }
        bridge.emit({ type: 'interaction.cancelled', appSessionId: member.appSessionId, requestId: 'approve-1' });
        bridge.emit({ type: 'event.appended', event: event({ kind: 'error', text: 'Request interrupted by user.' }) });
        bridge.emit({ type: 'session.updated', session: member });
        await expect(worker.getByText('Request interrupted by user.')).toBeVisible();
        await expect(worker.getByText(errorText)).toBeVisible();
      }
      console.log(`${stage} ${name} verified`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
