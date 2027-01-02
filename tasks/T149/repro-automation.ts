import { chromium, expect } from '@playwright/test';
import { automationBridge } from '../../tests/fixtures/automationFixtures';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.addInitScript(`localStorage.setItem('droid-theme', JSON.stringify({ mode: '${process.env.T149_THEME ?? 'dark'}', presetId: 'pitch-black' }))`);
  await automationBridge(page);
  await page.goto('http://127.0.0.1:4170/');
  await page.getByTestId('automations-nav').click();
  await page.getByRole('button', { name: 'Create automation', exact: true }).click();
  await page.getByRole('textbox', { name: 'Automation title' }).fill('Draft to preserve');
  await page.getByRole('button', { name: 'Close automation editor' }).click();
  await page.waitForTimeout(1000);
  const editorVisible = await page.getByRole('textbox', { name: 'Automation title' }).isVisible();
  const dialogCount = await page.getByRole('alertdialog').count();
  console.log(JSON.stringify({ editorVisible, dialogCount }));
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.screenshot({ path: `/private/tmp/t149-w326/evidence/automation-${process.env.T149_THEME ?? 'dark'}.png` });
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByRole('textbox', { name: 'Automation title' })).toHaveValue('Draft to preserve');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByTestId('automations-nav').click();
  await expect(page.getByRole('textbox', { name: 'Automation title' })).toHaveValue('Draft to preserve');
  await page.getByRole('button', { name: 'Close automation editor' }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Automation title' })).toHaveCount(0);
} finally {
  await browser.close();
}
