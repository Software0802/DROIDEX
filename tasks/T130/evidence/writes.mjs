import { homedir } from 'node:os';
const B='/private/tmp/t130-base/sidecar/src/projects/';
const pe = await import(B+'projectEnvironment.ts');
const wt='/private/tmp/t130-probe/wt';
const m=new pe.MemberFolders({find:()=>({id:'p'}),memberFiles:()=>[]});
const member={projectId:'p',taskId:'T',worktree:wt,worker:{id:'W'}};
const cmds=`echo x >&2
npm test 2>&1
npm test 2>&1 | tee out.log
echo x 2>/dev/stderr
echo x > /dev/stdout
echo x | tee /dev/tty
cmd &> /dev/null
echo x > $TMPDIR/a
echo x > "$LOG_FILE"
echo x > /tmp/a
echo x > $(mktemp)
mkdir -p ~/.cache/x
touch ~/.npmrc
npm install -g x
cp a.txt ../other/
cp a.txt ~/Other/
chmod +x build.sh
cat > src/a.ts <<'EOF'
exec 3<>/dev/tcp/localhost/80`.split('\n');
for (const command of cmds) {
  const a={confirmationType:'exec',request:{kind:'exec',raw:{toolName:'Bash',input:{command},cwd:wt},detail:''}};
  const o=m.gate(member,a,true);
  console.log(command.padEnd(36), o ? 'OUTSIDE '+o.detail.replaceAll(homedir(),'~') : 'inside');
}
