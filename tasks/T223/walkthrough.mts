import '../../sidecar/src/testing/isolatedTestEnv.ts';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import type { ServerEvent, TranscriptEvent } from '@droidex/protocol';
import { FakeFactorySession } from '../../sidecar/src/testing/fakeFactoryRuntime.ts';
import { projectRuntime } from '../../sidecar/src/testing/projectRuntimeFixture.ts';
import { LEAD_SEGMENT_AGE } from '../../sidecar/src/projects/leadSegment.ts';
import { openProject } from '../../tests/integration/projectsFixture.ts';

const fixture = await projectRuntime();
const { h, runtime, projects, id, historyLoaded } = fixture;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const old = new FakeFactorySession('walk-original', {}, h.calls);
  h.runtime.createQueue.push(old);
  historyLoaded.resolve();
  await runtime.start();
  const receipt = await runtime.deliver(id, 'Start the isolated walkthrough', () => true);
  assert.equal(receipt.status, 'accepted');
  await receipt.settled;
  const project = projects.read(id);
  const appSessionId = project.lead.appSessionId;
  assert.ok(appSessionId);
  const session = h.manager.registry.getCanonicalSummary(appSessionId);
  assert.ok(session);
  const rows: TranscriptEvent[] = Array.from({ length: 36 }, (_, n) => ({
    id: `fixture-${String(n)}`,
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary',
    kind: 'text',
    author: n % 2 ? 'assistant' : 'user',
    text: `Saved message ${String(n)}. ${'The original chat keeps this exchange. '.repeat(4)}`,
    ts: Date.now() + n,
  }));
  const pages = [];
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({
      viewport: { width: 1370, height: 960 },
      colorScheme: theme === 'dark' ? 'dark' : 'light',
    });
    await page.addInitScript((mode) => {
      localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
    }, theme);
    const bridge = await openProject(page, { project, lead: { session, transcript: rows } });
    const chat = page.getByRole('region', { name: 'Project chat' });
    const composer = chat.getByRole('textbox', { name: 'Prompt' });
    const earlier = chat.getByText(/^Saved message 34\./);
    await composer.fill(`Unsent ${theme} draft`);
    await earlier.scrollIntoViewIfNeeded({ timeout: 6500 }).catch(async (error: unknown) => {
      console.log((await chat.innerText()).slice(-2000));
      throw error;
    });
    const before = await earlier.boundingBox();
    assert.ok(before);
    const node = await earlier.elementHandle();
    assert.ok(node);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    pages.push({ page, theme, bridge, chat, composer, earlier, before, node });
  }

  const next = new FakeFactorySession('walk-renewed', {}, h.calls);
  h.runtime.createQueue.push(next);
  await projects.leadSessions.editLeadSegment(
    id,
    session,
    () => true,
    (segment, now) => ({
      ...segment,
      startedAt: now - LEAD_SEGMENT_AGE,
    }),
  );
  assert.equal(next.prompts.length, 0);
  const firstEvent = h.events.length;
  const continuing = await runtime.deliver(id, 'A real member report after 72 hours', () => true);
  assert.equal(continuing.status, 'accepted');
  await continuing.settled;
  const changes = h.events
    .slice(firstEvent)
    .filter(
      (event): event is Extract<ServerEvent, { type: 'session.updated' }> =>
        event.type === 'session.updated' && event.session.appSessionId === appSessionId,
    );
  assert.ok(changes.some((event) => event.session.providerSessionId === 'walk-renewed'));
  assert.ok(
    !h.events
      .slice(firstEvent)
      .some((event) => event.type === 'session.created' || event.type === 'session.closed'),
  );
  for (const { page, theme, bridge, chat, composer, earlier, before, node } of pages) {
    for (const event of changes) bridge.emit(event);
    await expect(composer).toHaveText(`Unsent ${theme} draft`);
    await expect(earlier).toBeVisible();
    const after = await earlier.boundingBox();
    assert.ok(after);
    assert.ok(await node.evaluate((element) => element.isConnected));
    assert.ok(Math.abs(after.y - before.y) <= 2);
    await expect(chat.getByRole('separator', { name: /Switched to/ })).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByTestId('sidebar-project').filter({ hasText: project.name })).toHaveCount(
      1,
    );
    console.log(
      `${theme}: same Project chat, same historical DOM node and scroll position, retained draft`,
    );
  }
} finally {
  await browser.close();
  runtime.close();
  await h.dispose();
}
