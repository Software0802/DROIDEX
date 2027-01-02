import { end, until } from './lab.ts';
import { open } from './ui.ts';
const harness = (process.argv[2] ?? 'codex') as 'claude' | 'codex';
const u = await open('KEY-ui', harness, Number(process.env.WEB ?? 4105));
const { page, team, shot, s } = u;
let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => {
  if (!ok) failed++;
  console.log(ok ? 'PASS' : 'FAIL', harness, name, JSON.stringify(detail));
};
const active = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);
try {
  const row = page.getByRole('button', { name: 'Options for KEY-ui' });
  await row.waitFor();
  const settings = async () => {
    await row.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: /settings/i }).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('switch', { name: 'Bypass permissions' }).waitFor();
  };
  for (const mode of ['light', 'dark']) {
    const theme = await page.evaluate((mode: string) => {
      const saved = JSON.parse(localStorage.getItem('droid-theme') ?? '{}');
      const colours = mode === 'light' ? { bg: '#f6f6f6', fg: '#1f1f1f', surface: '#fcfcfc', border: '#e0e0e0', accent: '#1f1f1f' } : {};
      localStorage.setItem('droid-theme', JSON.stringify({ ...saved, mode, ...colours }));
      return Object.keys(saved);
    }, mode);
    if (mode === 'dark') await page.evaluate(() => localStorage.removeItem('droid-theme'));
    await page.reload();
    await row.waitFor();
    await settings();
    const shown = await page.evaluate(() => document.documentElement.dataset.theme);
    check(`${mode} theme shows`, shown === mode, { shown, theme });
    const sw = page.getByRole('switch', { name: 'Bypass permissions' });
    for (let i = 0; i < 25 && (await active()) !== 'Bypass permissions'; i++) await page.keyboard.press('Tab');
    check(`${mode}: Tab reaches the switch`, (await active()) === 'Bypass permissions');
    await shot(`${harness}-settings-${mode}`);
    await page.keyboard.press('Space');
    await until('off', () => team.project.autoApprove === false);
    await page.waitForTimeout(300);
    check(`${mode}: Space turns it off`, (await sw.getAttribute('aria-checked')) === 'false', { focus: await active() });
    await page.keyboard.press('Escape');
    // The member's own chat shows the level, and Tab shows what it means.
    await page.getByText('KEY-ui', { exact: true }).first().click();
    await page.getByRole('button', { name: /^Open Build it on / }).click();
    const off = harness === 'claude' ? 'Full access' : 'Auto';
    const chip = (text: string) => page.locator('span[tabindex="0"]', { hasText: new RegExp(`^${text}$`) });
    await chip(off).waitFor();
    check(`${mode}: with the switch off the member shows ${off}`, true);
    await s.ask({ type: 'project.preferences.set', projectId: team.id, change: { kind: 'auto-approve', enabled: true } });
    await chip('Bypass permissions').waitFor();
    for (let i = 0; i < 60 && !(await chip('Bypass permissions').evaluate((e: Element) => e === document.activeElement)); i++) await page.keyboard.press('Tab');
    check(`${mode}: Tab reaches the level`, await chip('Bypass permissions').evaluate((e: Element) => e === document.activeElement));
    await page.waitForTimeout(700);
    const tip = await page.locator('[role=tooltip]').allInnerTexts();
    check(`${mode}: and its tip shows`, tip.join().includes('Routine steps run on their own'), tip);
    await shot(`${harness}-member-${mode}`);
  }
} catch (error) {
  check('finished', false, (error as Error).message.slice(0, 600));
  await shot(`${harness}-failed`);
}
await u.close();
await end(failed ? 1 : 0);
