// The build worker (the newest worker thread) reports done; the lead does nothing.
import { connect, sleep, threads, call, requests, release, SHOTS } from './lib.mjs';
const c = await connect();
const w = threads().findLast((t) => t.params.developerInstructions && !t.params.developerInstructions.startsWith('You lead') && !t.params.developerInstructions.includes('You are both') && t.turns.some((x) => x.includes('T2')));
console.log('worker', w?.id);
const reply = await call(w.id, 'droidex_project', 'report', { status: 'done', message: 'Built and merged.', summary: 'Built.' });
console.log(reply.ok, reply.text.slice(0, 200));
release(w.id);
await sleep(15000);
await c.page.getByRole('button', { name: /Walk Project/ }).first().click();
await sleep(2000);
await c.page.screenshot({ path: `${SHOTS}/p9-autodone.png` });
console.log((await c.page.locator('body').innerText()).slice(-600));
await c.done();
