import { end, lab, listen, ran, repo, sidecar, Team, toolNames, player } from './lab.ts';
await listen();
const l = lab('first');
const s = await sidecar(l);
try {
  const harness = (process.argv[2] ?? 'claude') as 'claude' | 'codex';
  const team = await Team.create(s, l, `KEY-${harness}`, harness, repo(l, harness).dir);
  await team.start();
  console.log('member tools', toolNames.get(`${team.key}/worker`)?.join(' ').slice(0, 1500));
  console.log('worktree', team.worktree);
  for (const command of ['npm test', 'ls 2>/dev/null', 'echo x 2>/dev/stderr', 'git commit --allow-empty -qm work && git log --oneline | head -1', 'npm publish'])
    console.log(command, '→', JSON.stringify(await team.run(command)).slice(0, 700));
} catch (e) {
  console.log('ERROR', (e as Error).message, JSON.stringify(s.events.filter((x) => x.type === 'error').slice(-4)).slice(0, 1500));
  await end(1);
}
console.log('ran', ran(l));
await end(0);
