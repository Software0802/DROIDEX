// The two commands the running app held on 1 January, and the parts they share.
// Prints how the version before this change and this tree classify each one.
import { homedir } from 'node:os';

const before = await import('/private/tmp/t130-base/sidecar/src/projects/gateNet.ts');
const after = await import('../../../sidecar/src/projects/gateNet.ts');

const list = `files=(\${(f)"$(git diff --name-only | grep -E '\\.(ts|tsx)$')"})`;
const commands = {
  'first, whole': `${list}
t=/private/tmp/t131-c
(node_modules/.bin/oxlint $files > $t-ox.log 2>&1; echo "oxlint $?") &
wait
tail -n 25 $t-ox.log; git status --short | grep -v '^ M'; wc -l $files | sort -n | tail -6`,
  'second, whole': `${list}
node_modules/.bin/oxlint $files | tail -15; node_modules/.bin/eslint $files | tail -30`,
  'array only': list,
  'inner command only': `git diff --name-only | grep -E '\\.(ts|tsx)$'`,
  'plain variable argument': 'node_modules/.bin/oxlint $files',
  'write to a variable path': 'npm test > $t-ox.log 2>&1',
};
const cwd = process.cwd();
for (const [name, command] of Object.entries(commands)) {
  const row = [before, after].map((gate) => {
    const writes = [];
    const { kind } = gate.classifyGatePrompt(
      { command, toolKind: 'shell' },
      {
        worktree: cwd,
        cwd,
        homeDir: homedir(),
        defaultBranch: 'main',
        currentBranch: 'thread/x',
        branchForDir: () => 'thread/x',
        unattended: gate === before,
        member: true,
        onShellWrite: (path) => writes.push(path),
      },
    );
    const context = { worktree: cwd, cwd, homeDir: homedir(), defaultBranch: 'main', branchForDir: () => 'thread/x' };
    const { unverified } = gate.classifyRestrictionCategories({ command, toolKind: 'shell' }, context);
    return `${kind}${unverified ? ' (unverified under a restriction)' : ''}${writes.length ? ` writes ${writes.join(', ')}` : ''}`;
  });
  console.log(`${name}\n  before: ${row[0]}\n  now:    ${row[1]}`);
}
