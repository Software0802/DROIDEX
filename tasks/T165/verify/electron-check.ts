import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { _electron, expect } from '@playwright/test';
import { PROJECT, openProject } from './fixture';

const app = await _electron.launch({
  executablePath: resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  args: [resolve('tasks/T165/verify/electron.cjs')],
});

try {
  const page = await app.firstWindow();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((win) => win.isVisible())), false);
  const project = {
    ...PROJECT,
    tasks: PROJECT.tasks.map((task, index) => index === 0
      ? { ...task, design: { workerId: 'W1', canvasId: 'sample', approvedAt: 1 } }
      : task),
  };
  await page.route('**/library/objects/**', (route) => route.abort());
  await openProject(page, {
    project,
    artifacts: [{
      id: 'one-screen', title: 'T1 Project overview', kind: 'image', authorKind: 'agent',
      appSessionId: 'worker-1', projectId: project.id, mimeType: 'image/png', ext: '.png',
      previewText: '', tags: [], sizeBytes: 80, updatedAt: 1, createdAt: 1,
      versionCount: 1, currentVersion: 1, pinned: false, archived: false,
    }],
  });
  const panel = page.getByTestId('project-panel');
  await panel.getByRole('button', { name: '1 output', exact: true }).click();
  await expect(panel.getByRole('button', { name: /Design screens/ })).toHaveAttribute('aria-expanded', 'false');
  await panel.getByRole('button', { name: /Design screens/ }).click();
  await expect(panel.getByRole('button', { name: 'Open Project overview' })).toBeVisible();
  console.log('Hidden Electron renderer: singular output, collapsed design group and legacy title passed');
} finally {
  await app.close();
}
