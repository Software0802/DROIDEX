const B='/private/tmp/t130-base/sidecar/src/';
const { SessionInteractions } = await import(B+'SessionInteractions.ts');
const ga = await import(B+'projects/gateApproval.ts');
const wt='/private/tmp/t130-probe/wt';
const summary={appSessionId:'m',cwd:wt,provider:'claude',autonomy:'high',projectTools:'worker-1'};
const { projectToolRole } = await import(B+'projects/projectSessionTools.ts');
console.log('role read as', projectToolRole(summary));
const live={summary,session:{autonomy:'high',isClosed:false},turn:{}};
const si=new SessionInteractions({getLiveSession:()=>live,emit(){},emitError(){},updateSummary(){}});
let routed=0;
// A Project whose user wrote "no network": the runtime's own gate blocks curl.
si.projectGate={unattended:()=>false,delegates:()=>false,outsideFolders:()=>false,route:()=>{routed++;return {kind:'send-outside',detail:'blocked by the user\'s restriction'}}};
const i=si.interactionsFor({id:'m'});
console.log('Claude hook asks for curl GET under a user restriction:', i.requiresApprovalReview('exec',{toolName:'Bash',input:{command:'curl https://api.example.com/x'},cwd:wt},'observation'),'routed',routed);
console.log('Claude hook asks for push to main:', i.requiresApprovalReview('exec',{toolName:'Bash',input:{command:'git push origin HEAD:main'},cwd:wt},'observation'));
// The same hook for a Claude member while the Project is unattended.
const pe = await import(B+'projects/projectEnvironment.ts');
const m=new pe.MemberFolders({find:()=>({id:'p'}),memberFiles:()=>[]});
const member={projectId:'p',taskId:'T',worktree:wt,worker:{id:'W'}};
si.projectGate={...si.projectGate,unattended:()=>true,delegates:()=>true,outsideFolders:(_,a)=>!!m.gate(member,a,true)};
for (const c of ['ls','ls 2>/dev/null','npm test'])
  console.log('unattended Claude hook asks:', c, i.requiresApprovalReview('exec',{toolName:'Bash',input:{command:c},cwd:wt},'observation'));
