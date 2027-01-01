import { connect, sleep, until, threads, call } from './lib.mjs';
import { join } from 'node:path';
import { S } from './lib.mjs';
const c = await connect();
// The lead turn stays held (hold-all) so tool calls can run inside it.
await c.page.getByRole('button', { name: /Seed Release/ }).first().click();
await sleep(1500);
await c.page.locator('[contenteditable=true], textarea').last().click();
await c.page.keyboard.type('Plan the seed release.');
await c.page.keyboard.press('Enter');
const lead = await until(() => threads().find((t) => t.params.developerInstructions?.startsWith('You lead') && t.turns.some((x) => x.includes('Plan the seed release.'))), 'lead', 30000);
await sleep(1000);
const show = (n, r) => console.log(n, r.ok, r.text.slice(0, 300));
show('plan', await call(lead.id, 'droidex_project', 'update_plan', { reason: 'Seed plan', tasks: [
  { id: 'T1', title: 'Write the release notes', owner: 'writer', order: 1, done_when: 'Notes exist.', depends_on: [], assumptions: [] },
  { id: 'T2', title: 'Check the release', owner: 'checker', order: 2, done_when: 'Checked.', depends_on: ['T1'], assumptions: [] }] }));
show('library', await call(lead.id, 'droidex_project', 'library_add', { title: 'seed-note', kind: 'doc', content: '# Seed note\nKept across the upgrade.' }));
await c.done();
