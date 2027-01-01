import { mkdirSync } from 'node:fs';
const B='/private/tmp/t130-base/sidecar/src/';
const ga = await import(B+'projects/gateApproval.ts');
const pe = await import(B+'projects/projectEnvironment.ts');
const wt='/private/tmp/t130-probe/wt'; mkdirSync(wt,{recursive:true});
const project={id:'p',extraFolders:undefined};
const m=new pe.MemberFolders({find:()=>project,memberFiles:()=>[]});
const member={projectId:'p',taskId:'T',worktree:wt,worker:{id:'W'}};
const mk=(kind,raw,mcp)=>({confirmationType:kind,...(mcp?{mcpTools:[mcp]}:{}),request:{kind,raw,detail:''}});
const rows=[
 ['npm test (Codex)',mk('exec',{command:'npm test',cwd:wt})],
 ['npm test > /dev/null',mk('exec',{command:'npm test > /dev/null',cwd:wt})],
 ['ls 2>/dev/null',mk('exec',{command:'ls 2>/dev/null',cwd:wt})],
 ['ls',mk('exec',{command:'ls',cwd:wt})],
 ['echo hi > ~/Other/a.txt',mk('exec',{command:'echo hi > ~/Other/a.txt',cwd:wt})],
 ['cp a ~/Other/',mk('exec',{command:'cp a ~/Other/',cwd:wt})],
 ['rm -rf dist',mk('exec',{command:'rm -rf dist',cwd:wt})],
 ['Edit ~/Other/a.txt (Claude)',mk('edit',{toolName:'Edit',input:{file_path:process.env.HOME+'/Other/a.txt'}})],
 ['Edit in worktree',mk('edit',{toolName:'Edit',input:{file_path:wt+'/a.txt'}})],
 ['browser_click',mk('mcp',{toolName:'mcp__droidex-browser__browser_click',input:{}},{serverName:'droidex-browser',toolName:'browser_click'})],
 ['mcp gmail send_message',mk('mcp',{toolName:'mcp__gmail__send_message',input:{}},{serverName:'gmail',toolName:'send_message'})],
 ['Codex sandbox permission grant',mk('other',{permissions:{network:{}}})],
 ['Codex grantRoot edit',mk('edit',{grantRoot:'/x',itemId:'1'})],
];
for(const [n,a] of rows){
 const r=[false,true].map(u=>{
  const ctx={...ga.worktreeGateContext(wt),unattended:u};
  const c=ga.classifyApproval(a,ctx); const o=m.gate(member,a,u);
  return `${typeof c==='object'?c.kind:c}/${o?o.kind+':'+o.detail:'inside'}${u?'/incomplete='+ga.incompleteUnattendedApproval(a,ctx):''}`});
 console.log(n.padEnd(34),'attended',r[0],' | unattended',r[1]);
}
