import { expect, test } from '@playwright/test';

test('cancelling a pending feedback preview cannot attach it to the next report', async ({
  page,
}) => {
  await page.routeWebSocket('**/*', () => {});
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  const dialog = page.getByRole('dialog');
  const open = async () => {
    await composer.fill('/bug Search stopped working');
    await composer.press('Enter');
    await expect(dialog.getByRole('textbox', { name: 'Details' })).toBeFocused();
  };
  await open();
  const reports: unknown[] = [];
  await page.exposeFunction('recordReport', (report: unknown) => {
    reports.push(report);
    return { reportId: 'RPT-1' };
  });
  await page.evaluate(() => {
    const pending = Promise.withResolvers();
    Object.assign(window, {
      finishCapture: () => {
        pending.resolve({ screenshot: 'old' });
      },
      droidex: {
        previewFeedbackAttachments: async (_data: unknown, screenshot: boolean) =>
          screenshot ? pending.promise : { appState: { view: 'chat' } },
        submitFeedbackReport: Reflect.get(window, 'recordReport'),
      },
    });
  });
  await dialog.getByLabel('Screenshot').check();
  await dialog.getByRole('button', { name: 'Preview report' }).click();
  await expect(dialog.getByText('Preparing…')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await open();
  await expect(dialog.getByLabel('Screenshot')).not.toBeChecked();
  await dialog.getByLabel('Recent session log').uncheck();
  await dialog.getByRole('textbox', { name: 'Details' }).press('Control+Enter');
  await expect(dialog.getByText(/"view": "chat"/)).toBeVisible();
  await page.evaluate(() => {
    Reflect.get(window, 'finishCapture')();
  });
  await dialog.getByLabel('App state').uncheck();
  expect(reports).toEqual([]);
  await dialog.getByRole('button', { name: 'Submit report' }).click();
  await expect(dialog.getByText('Report accepted')).toBeVisible();
  expect(reports).toEqual([{ category: 'bug', description: 'Search stopped working' }]);
});
