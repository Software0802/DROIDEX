// What an older copy makes of newer data: Projects, Bots, Library.
import { connect, sleep, SHOTS } from './lib.mjs';
const c = await connect();
const p = c.page;
c.ws.send(JSON.stringify({ type: 'projects.list' }));
await sleep(3000);
const snapshot = c.events.findLast((e) => e.type === 'projects.snapshot');
for (const project of snapshot?.projects ?? [])
  console.log(project.name, project.tasks.map((t) => `${t.id}:${t.state}`).join(' '));
const step = async (label, run) => run().catch((e) => console.log('FAILED', label, e.message.split('\n')[0]));
const page = async (label, button) =>
  step(label, async () => {
    await p.getByRole('button', { name: button }).first().click({ timeout: 8000 });
    await sleep(2500);
    await p.screenshot({ path: `${SHOTS}/down7b-${label}.png` });
    console.log(label, (await p.locator('body').innerText()).replace(/\n+/g, ' / ').slice(-350));
  });
await page('walk-project', /^Walk Project/);
await page('bots', /^Bots?, /);
await page('library', 'Library');
await c.done();
