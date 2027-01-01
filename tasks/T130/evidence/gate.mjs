const g = await import('/private/tmp/t130-base/sidecar/src/projects/gateNet.ts');
const wt = '/private/tmp/t130-probe/wt';
const ctx = { worktree: wt, homeDir: '/Users/x', defaultBranch: 'main', currentBranch: 'thread/a', branchForDir: () => 'thread/a' };
const cmds = process.argv.slice(2).length ? process.argv.slice(2) : `npm test
npm install
node tools/build.mjs
rm -rf dist
rm notes.txt
git reset --hard HEAD~1
rm -rf /Users/x/Other/src
echo hi > /Users/x/Other/a.txt
cp a.txt /Users/x/Other/
python3 -c "open('/Users/x/Other/a.txt','w').write('x')"
python3 -c "import shutil; shutil.rmtree('/Users/x/Other')"
npm test > /dev/null 2>&1
ls 2>/dev/null
cat /Users/x/Other/secret.txt
git push origin HEAD
git push --force-with-lease origin HEAD
git push origin HEAD:main
bash deploy.sh
npm run deploy
npm run release
make publish
npm publish
gh pr create --fill
gh pr comment 1 --body hi
gh pr merge 5 --squash
gh release create v1
gh workflow run release.yml
gh auth login
curl https://api.example.com/x
curl -X POST https://hooks.slack.com/x -d hi
python3 send_mail.py
node -e "fetch('https://hooks.slack.com/x',{method:'POST'})"
osascript -e 'tell application "Messages" to send "hi" to buddy "a"'
open https://example.com
stripe charges create --amount 100
ssh host 'rm -rf /srv'
brew install jq
security find-generic-password -s x`.split('\n');
for (const c of cmds) {
  const row = [];
  for (const unattended of [false, true]) {
    const out = [];
    const r = g.classifyGatePrompt({ command: c, toolKind: 'shell' }, { ...ctx, unattended, onShellWrite: (p) => out.push(p) });
    row.push(r.kind + (out.length ? ` writes:${out.join(',')}` : ''));
  }
  const cats = g.classifyRestrictionCategories({ command: c, toolKind: 'shell' }, ctx);
  console.log(`${c}\n    attended=${row[0]} | unattended=${row[1]} | unverified=${!!cats.unverified}`);
}
