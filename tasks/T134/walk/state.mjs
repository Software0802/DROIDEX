// Prints the newest Project's tasks as the app sees them.
import { connect, sleep } from './lib.mjs';
const name = process.argv[2] ?? 'Walk Project';
const c = await connect();
c.ws.send(JSON.stringify({ type: 'projects.list' }));
await sleep(2000);
const project = c.events.findLast((e) => e.type === 'projects.snapshot').projects.find((x) => x.name === name);
console.log(project.integrationBranch, project.cwd);
for (const t of project.tasks)
  console.log(
    t.id,
    t.state,
    JSON.stringify(t.design ?? ''),
    JSON.stringify(t.workers.map((w) => [w.id, w.state, w.branch, w.worktree])),
  );
await c.done();
