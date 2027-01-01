// Screenshots the main screens in one theme: tour.mjs Light|Dark
import { connect, sleep, SHOTS } from './lib.mjs';
const theme = process.argv[2];
const c = await connect();
const p = c.page;
const errors = [];
p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
const click = async (name, options = {}) => {
  await p.getByRole('button', { name, ...options }).first().click({ timeout: 8000 });
  await sleep(1500);
};
const shot = async (name) => {
  await p.screenshot({ path: `${SHOTS}/tour-${theme.toLowerCase()}-${name}.png` });
  console.log('shot', name);
};
const step = async (label, run) => run().catch((e) => console.log('FAILED', label, e.message.split('\n')[0]));
await p.keyboard.press('Escape');
await step('theme', async () => {
  await click('Settings', { exact: true });
  await click(/^Appearance/);
  await click(theme, { exact: true });
  await shot('appearance');
  await click(/^General/);
  await p.getByText('Voice input', { exact: true }).first().scrollIntoViewIfNeeded();
  await shot('voice');
  await click('Back to app', { exact: true });
});
await step('bots', async () => {
  await click('Bots, available', { exact: true });
  await shot('bots');
});
await step('project', async () => {
  await click(/^Walk Project/);
  const back = p.getByRole('button', { name: 'Back', exact: true });
  if (await back.count()) await click('Back', { exact: true });
  await shot('project');
  await click('Open Design the settings screen, Idle on Codex');
  await shot('task');
  await click('Open design', { exact: true });
  await sleep(2000);
  await shot('design');
  await click(/^Walk Project/);
});
await step('settings', async () => {
  await click('Project options', { exact: true });
  await p.getByRole('menuitem', { name: 'Settings…' }).click();
  await sleep(1500);
  await shot('project-settings');
  await click('Close', { exact: true });
});
await step('library', async () => {
  await click('Library', { exact: true });
  await shot('library');
});
await step('chat', async () => {
  await p.getByText('Seed ordinary chat.unsent seed draft').first().click();
  await sleep(2000);
  await shot('chat');
});
console.log('page errors', errors);
await c.done();
