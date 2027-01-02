// The two lines the running app held on 1 January, on the version before this change and on this one.
import { end, lab, listen, repo, sidecar, Team } from './lab.ts';
await listen();
const list = `files=(\${(f)"$(git diff --name-only | grep -E '\\.(ts|tsx)$')"})`;
for (const [version, source] of [['before', process.env.OLD], ['now', undefined]] as const) {
  const l = lab(`trigger-${version}`);
  const s = await sidecar(l, source);
  const team = await Team.create(s, l, `KEY-${version}`, 'claude', repo(l, version).dir);
  await team.start();
  await team.set('unattended', true);
  for (const command of [
    `${list}\necho $files | tail -15; echo $files | tail -30`,
    list,
    'echo $files | tail -15',
    `git diff --name-only | grep -E '\\.(ts|tsx)$' | tail -3; echo done`,
  ]) {
    const r = await team.run(command).catch((e) => ({ kind: 'timeout', text: e.message, notes: [] }));
    console.log(version, '|', command.replace('\n', ' ⏎ ').slice(0, 110), '→', r.kind, JSON.stringify(r.text.slice(0, 160)), r.notes.join(' / ').slice(0, 200));
  }
}
await end(0);
