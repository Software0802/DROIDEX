import { end, lab, listen, player, repo, sidecar, Team } from './lab.ts';
await listen();
const l = lab('offdebug');
const s = await sidecar(l);
const team = await Team.create(s, l, 'KEY-off', 'codex', repo(l, 'off').dir);
await team.start();
await team.set('auto-approve', false);
const at = s.events.length;
const r = await team.run('npm install', { escalated: true });
await new Promise((d) => setTimeout(d, 3000));
console.log('RESULT', JSON.stringify(r).slice(0, 300));
for (const e of s.events.slice(at)) {
  const text = JSON.stringify(e);
  if (/catalog|provider\.status/.test(e.type)) continue;
  console.log(e.type, text.slice(0, 420));
}
const lead = player('KEY-off', 'lead').requests.at(-1);
console.log('LEAD LAST', JSON.stringify(lead.messages.at(-1)).slice(-1500));
await end(0);
