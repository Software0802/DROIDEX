import assert from 'node:assert/strict';
import { chromium, devices, expect } from '@playwright/test';
import type { ArtifactRecord, ProjectTaskView } from '@droidex/protocol';
import { openProject, PROJECT } from './fixture';

const evidence = 'tasks/T165/evidence';
const mode = process.argv[2];
const now = Date.now();
const design: ProjectTaskView = {
  id: 'T144', title: '记忆页设计稿', state: 'done', resolvedSummary: '设计稿已批准', resolvedAt: now,
  design: { workerId: 'W14', canvasId: 'canvas-memory', approvedAt: now },
  workers: [{
    id: 'W14', title: '记忆页设计稿', label: 'designer', harness: 'codex',
    appSessionId: 'synthetic-design', state: 'done', changedFiles: 3,
  }],
};
const prTask = {
  ...PROJECT.tasks[1],
  title: '接入设计稿',
};
const items: ArtifactRecord[] = [
  { id: 'approved', title: 'T144 approved design', kind: 'doc' as const },
  ...Array.from({ length: 26 }, (_, index) => ({
    id: `screen-${index}`,
    title: `T144 ${['Memory overview', 'Memory groups', 'Context navigation', 'Project chat'][index % 4]} · ${index % 2 ? 'Dark' : 'Light'} ${String(index + 1).padStart(2, '0')}`,
    kind: 'image' as const,
  })),
].map((output) => ({
  ...output, authorKind: 'agent', appSessionId: 'synthetic-design', projectId: 'parser',
  mimeType: output.kind === 'image' ? 'image/png' : 'text/markdown',
  ext: output.kind === 'image' ? '.png' : '.md',
  previewText: output.kind === 'doc' ? 'Source and dimensions for 26 approved screens.' : '',
  tags: [], sizeBytes: 100, updatedAt: now, createdAt: now, versionCount: 1, currentVersion: 1,
  pinned: false, archived: false,
}));
const project = {
  ...PROJECT, name: '界面改进示例', goal: '整理 Project 任务产出与记忆页流程',
  tasks: [design, prTask, { ...PROJECT.tasks[0], title: '核对手机布局' }],
};
const browser = await chromium.launch();
try {
  for (const [theme, phone] of [['light', false], ['dark', false], ['light', true], ['dark', true]] as const) {
    if (process.argv[3] === 'phone' && !phone) continue;
    const context = await browser.newContext({
      ...(phone ? devices['iPhone 13'] : { viewport: { width: 1440, height: 900 } }),
      colorScheme: theme, reducedMotion: 'reduce',
    });
    try {
      const page = await context.newPage();
      await page.route('**/library/objects/**', (route) => {
        if (route.request().url().includes('version=1')) {
          return route.fulfill({
            path: `${evidence}/before-detail-light-desktop.png`,
            contentType: 'image/png',
          });
        }
        return route.abort();
      });
      await page.addInitScript((theme) => {
        localStorage.setItem('droid-theme', JSON.stringify({ mode: theme }));
        localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
      }, theme);
      await openProject(page, { project, artifacts: items });
      const panel = page.getByTestId('project-panel');
      if (phone) await page.getByRole('tab', { name: 'Tasks', exact: true }).first().click();
      await expect(panel).toBeVisible();
      const row = panel.getByTestId('project-task').filter({ hasText: design.title });
      await expect(row).toBeVisible();
      await expect(panel.getByRole('region', { name: 'Outputs', exact: true })).toBeVisible();
      const key = `${theme}-${phone ? 'phone' : 'desktop'}`;
      const preview = panel.getByRole('button', { name: '27 outputs', exact: true });
      if (mode === 'before') {
        await expect(row.getByRole('button', { name: /^Open T144 / })).toHaveCount(27);
        await panel.screenshot({ path: `${evidence}/before-tasks-${key}.png`, animations: 'disabled', scale: 'css' });
        await row.getByRole('button', { name: /记忆页设计稿/ }).focus();
        await page.keyboard.press('Enter');
      } else {
        await expect(row.getByRole('button', { name: '3 files changed' })).toBeVisible();
        await expect(row.getByRole('button', { name: /^Open T144 / })).toHaveCount(0);
        await expect(panel.getByRole('region', { name: 'Outputs', exact: true }).getByText(/^T144 /)).toHaveCount(0);
        await expect(preview).toBeVisible();
        await expect(panel.getByRole('button', { name: 'Open pull request #7' })).toBeVisible();
        await expect(panel.getByTestId('project-task').filter({ hasText: '核对手机布局' }).getByRole('button', { name: /outputs?/ })).toHaveCount(0);
        const count = await preview.boundingBox();
        const files = await row.getByRole('button', { name: '3 files changed' }).boundingBox();
        assert(count && files && Math.abs(count.y - files.y) < 1 && count.x > files.x);
        await panel.screenshot({ path: `${evidence}/after-tasks-${key}.png`, animations: 'disabled', scale: 'css' });
        await preview.focus();
        await page.keyboard.press('Enter');
      }
      const what = panel.getByRole('region', { name: 'What it made' });
      await expect(what).toBeVisible();
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await panel.screenshot({ path: `${evidence}/${mode}-detail-${key}.png`, animations: 'disabled', scale: 'css' });
      if (mode === 'after') {
        const screens = what.getByRole('button', { name: /Design screens/ });
        await expect(screens).toHaveAttribute('aria-expanded', 'false');
        await expect(what.getByRole('button', { name: /^Open / })).toHaveCount(1);
        await screens.click();
        await expect(screens).toHaveAttribute('aria-expanded', 'true');
        await expect(what.getByRole('button', { name: /^Open / })).toHaveCount(27);
        await expect(what.getByText(/^T144 /)).toHaveCount(0);
        const first = what.getByRole('button', { name: 'Open Memory overview · Light 01', exact: true });
        await panel.screenshot({ path: `${evidence}/after-expanded-${key}.png`, animations: 'disabled', scale: 'css' });
        await first.focus();
        await page.keyboard.press('Enter');
        await expect(panel.getByRole('heading', { name: 'Memory overview · Light 01' })).toBeVisible();
        const image = panel.getByRole('img', { name: 'Memory overview · Light 01' });
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
        await page.keyboard.press('Escape');
        await expect(screens).toHaveAttribute('aria-expanded', 'true');
        await expect(first).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(preview).toBeFocused();
        assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
      }
      console.log(`${mode} ${key} passed`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
