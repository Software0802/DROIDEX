// Lead plans a design task and a build task, the designer draws one screen, and the build waits.
import { connect, sleep, until, threads, requests, call, release, SHOTS } from './lib.mjs';
const c = await connect();
const p = c.page;
await p.getByRole('button', { name: 'Close', exact: true }).click({ timeout: 1000 }).catch(() => {});
// The lead's turn is already held, so the message steers it.
const steer = requests().findLast((r) => r.method === 'turn/steer');
const lead = { id: steer.params.threadId };
const show = (n, r) => console.log(n, r.ok, r.text.slice(0, 300));
const L = (tool, args) => call(lead.id, 'droidex_project', tool, args, 120000);
show('plan', await L('update_plan', { reason: 'Walk plan', tasks: [
  { id: 'T1', title: 'Design the settings screen', owner: 'designer', order: 1, done_when: 'The user approved it.', depends_on: [], assumptions: [] },
  { id: 'T2', title: 'Build the settings screen', owner: 'builder', order: 2, done_when: 'It matches the design.', depends_on: ['T1'], assumptions: [] },
] }));
const count = threads().length;
const designing = L('start_agent', { task: 'T1', design: true, kind: 'plan', task_text: 'Draw the settings screen.', may_touch: ['src/**'], skipped_plan_because: 'design' });
const w = await until(
  () => threads().slice(count).find((t) => t.params.developerInstructions?.includes('You are both') && t.turns.length),
  'designer',
  60000,
);
await sleep(1000);
const canvas = (tool, args = {}) => call(w.id, 'droidex_canvas', tool, args);
await canvas('canvas_read');
const made = await canvas('canvas_create', { mutationId: crypto.randomUUID(), frames: [{ name: 'Settings', width: 720, height: 480, designSystem: { id: 'droidex', version: 1, mode: 'light' } }] });
const frame = JSON.parse(made.text).created.frames[0];
show('write', await canvas('canvas_write', { mutationId: crypto.randomUUID(), designId: frame.designId, expectedRevisionId: null, files: { 'main.tsx': 'export default function S(){return <div className="p-8 w-full min-h-screen" style={{background:"var(--ds-canvas)",color:"var(--ds-fg)"}}><h1 className="text-2xl font-semibold">Settings</h1><p className="mt-4">Notifications: On</p></div>}' } }));
const view = await canvas('canvas_view', { designIds: [frame.designId] });
console.log('view', view.ok, 'images', view.images.length);
show('build before approval', await L('start_agent', { task: 'T2', kind: 'implement', task_text: 'Build the settings screen.', may_touch: ['src/**'], skipped_plan_because: 'design came first' }));
release(w.id);
show('designer started', await designing);
await sleep(3000);
await p.screenshot({ path: `${SHOTS}/design-waiting.png` });
console.log(JSON.stringify({ lead: lead.id, worker: w.id }));
console.log((await p.locator('body').innerText()).slice(-700));
console.log((await p.locator('button:visible').evaluateAll((b) => b.map((x) => x.getAttribute('aria-label') || x.innerText.trim().replace(/\n/g, ' ')).filter(Boolean))).join(' | ').slice(-600));
await c.done();
