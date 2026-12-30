import { expect, test } from '@playwright/test';

test('a modal keeps tab shortcuts out of the chats behind it even after focus is lost', async ({
  page,
}) => {
  await page.routeWebSocket('**/*', () => {});
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await composer.press('ControlOrMeta+t');
  const tabs = page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await composer.fill('/bug Unexpected behaviour');
  await composer.press('Enter');
  const details = page.getByRole('textbox', { name: 'Details' });
  await expect(details).toBeFocused();
  await details.blur();
  await page.keyboard.press('ControlOrMeta+1');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ControlOrMeta+w');
  await expect(tabs).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+t');
  await expect(tabs).toHaveCount(2);

  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+w');
  await expect(tabs).toHaveCount(0);
});
