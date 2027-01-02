import { end, until } from './lab.ts';
import { open } from './ui.ts';
const u = await open('KEY-ui', 'codex');
const { page, team, shot } = u;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (!ok) failed++;
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(detail));
};
const names = () => page.locator('button:visible, [role=menuitem]:visible, [role=switch]:visible').evaluateAll((b: any[]) => b.map((x) => x.getAttribute('aria-label') || x.innerText.trim().replace(/\n/g, ' ')).filter(Boolean));
try {
  await page.getByRole('button', { name: 'Options for KEY-ui' }).waitFor();
  const settings = async () => {
    await page.getByRole('button', { name: 'Options for KEY-ui' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: /settings/i }).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('switch', { name: 'Bypass permissions' }).waitFor();
  };
  await settings();
  const sw = page.getByRole('switch', { name: 'Bypass permissions' });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(500);
    await shot(`settings-${colorScheme}`);
  }
  check('the switch starts on', (await sw.getAttribute('aria-checked')) === 'true');
  // Reached with Tab alone, and turned with Space.
  await page.getByRole('dialog').getByRole('textbox').first().focus().catch(() => undefined);
  let reached = false;
  for (let i = 0; i < 25 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await sw.evaluate((e: Element) => e === document.activeElement);
  }
  check('Tab reaches the switch', reached);
  await page.keyboard.press('Space');
  await until('the switch saved', () => team.project.autoApprove === false);
  await page.waitForTimeout(300);
  check('Space turns it off, and DROIDEX saved it', (await sw.getAttribute('aria-checked')) === 'false');
  await shot('settings-dark-off-focus');
  await page.keyboard.press('Escape');

  // The member's own chat.
  await page.getByText('KEY-ui', { exact: true }).first().click();
  await page.waitForTimeout(1500);
  await shot('project-dark');
  console.log((await names()).join(' | '));
  await page.reload();
  await page.getByRole('button', { name: 'Options for KEY-ui' }).waitFor();
  await settings();
  check('still off after the page reloads', (await sw.getAttribute('aria-checked')) === 'false');
  await sw.focus();
  await page.keyboard.press('Space');
  await until('the switch on again', () => team.project.autoApprove === undefined);
  check('on again', true);
} catch (error) {
  check('finished', false, (error as Error).message.slice(0, 500));
  await shot('failed');
  console.log((await names()).join(' | '));
}
await u.close();
await end(failed ? 1 : 0);
