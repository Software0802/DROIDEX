// The real restriction rules and the real Claude hook check, side by side.
const B='/private/tmp/t130-base/sidecar/src/projects/';
const ga = await import(B+'gateApproval.ts');
const wt='/private/tmp/t130-probe/wt';
for (const command of ['curl https://api.example.com/x','git fetch','npm install']) {
  const a={confirmationType:'exec',request:{kind:'exec',raw:{toolName:'Bash',input:{command},cwd:wt},detail:''}};
  const ctx=ga.worktreeGateContext(wt);
  const c=ga.approvalRestrictionCategories(a,ctx);
  const g=ga.classifyApproval(a,ctx);
  console.log(command.padEnd(32),'gate',typeof g==='object'?g.kind:g,'| restriction sees network',c.touchesNetwork,'unverified',!!c.unverified);
}
