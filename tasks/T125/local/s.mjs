export default async ({ page, shot }) => {
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Bots/ }).first().click();
  await page.waitForTimeout(3000);
  await shot('b7');
  await page.getByRole('button', { name: 'Settings' }).first().click().catch(()=>{});
};
