// Ordinary steps and network steps as a user restriction sees them, in this tree.
const gate = await import('../../../sidecar/src/projects/gateNet.ts');
const cwd = process.cwd();
const context = { worktree: cwd, cwd, homeDir: '/Users/x', defaultBranch: 'main', branchForDir: () => 'thread/x' };
for (const command of [
  'npm test', 'npm install', 'ls 2>/dev/null', 'echo x 2>/dev/stderr', 'git commit -am x', 'node tools/build.mjs',
  'npx eslint $files', 'for f in a b; do cat $f; done', 'python3 x.py', 'cat a.txt', 'git push origin HEAD',
  'curl https://example.com', 'node --import tsx x.mjs', 'bash scripts/a.sh', 'grep -rn foo src | head', 'rm -rf dist',
]) {
  const { unverified, detail: _, ...touches } = gate.classifyRestrictionCategories({ command, toolKind: 'shell' }, context);
  const hit = Object.entries(touches).filter(([, on]) => on).map(([name]) => name);
  console.log(`${command.padEnd(34)} ${unverified ? 'unverified ' : ''}${hit.join(' ')}`);
}
