// Reads the open Project settings switches; args name switches to click and save first.
import { connect, sleep, SHOTS } from './lib.mjs';
const [shot, ...toggle] = process.argv.slice(2);
const c = await connect();
const p = c.page;
const read = async () => {
  const out = [];
  for (const name of ['Bypass permissions', 'Unattended mode'])
    out.push(`${name}=${await p.getByRole('switch', { name }).getAttribute('aria-checked')}`);
  return out.join(' ');
};
console.log('before', await read());
for (const name of toggle) await p.getByRole('switch', { name }).click();
if (toggle.length) {
  const save = p.getByRole('button', { name: 'Save', exact: true });
  if (await save.isEnabled().catch(() => false)) await save.click();
  await sleep(2000);
  console.log('after', await read().catch(() => '(dialog closed)'));
}
await p.screenshot({ path: `${SHOTS}/${shot}.png` });
await c.done();
