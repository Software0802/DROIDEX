export default async ({ page }) => {
  await page.evaluate(() => {
    for (const id of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
      localStorage.setItem(`droid-sidebar-card-seen:${id}`, '1');
  });
  await page.reload();
  await page.getByTestId('sidebar-project').filter({ hasText: 'Walk project' }).click();
  await page.getByRole('button', { name: /^Open Write the walkthrough note/ }).last().click();
  await page.waitForTimeout(800);
  await page.keyboard.press('Meta+,');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);
  console.log('settings left', await page.getByRole('textbox', { name: 'Search settings' }).count());
  console.log('task view kept', await page.getByRole('button', { name: /^Back/ }).count());
};
