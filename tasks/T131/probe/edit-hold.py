p='sidecar/src/projects/ProjectRuntime.ts'
s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a)
    s=s.replace(a,b)
r("""      const worker = this.findWorker(appSessionId);
      return worker && this.gateOf(worker, approval) !== 'none';
""","""      const worker = this.findWorker(appSessionId);
      // A step that cannot be read under a restriction runs here: asking for each
      // would stop every test run once the user has said "don't merge yet".
      return (
        worker &&
        (this.standingGate(worker, approval) !== 'none' ||
          this.evaluateWorkerApprovalRestriction(worker, approval).blocked)
      );
""")
r("""  /** The one answer to whether a worker's step runs by itself or is held, and by what. */
  private gateOf(worker: FoundWorker, approval: GateApproval): MemberGate {
    const base = classifyApproval(approval, this.gateContext(worker));
    if (base !== 'none') return base;
    const outside = this.memberFolders.gate(worker, approval);
    if (outside) return outside;
    const restriction""","""  /** The gates every Project has, whatever the user has restricted. */
  private standingGate(worker: FoundWorker, approval: GateApproval): MemberGate {
    const gate = classifyApproval(approval, this.gateContext(worker));
    return gate === 'none' ? (this.memberFolders.gate(worker, approval) ?? 'none') : gate;
  }

  /** The one answer to whether a step a worker asks about runs by itself or is held, and by what. */
  private gateOf(worker: FoundWorker, approval: GateApproval): MemberGate {
    const gate = this.standingGate(worker, approval);
    if (gate !== 'none') return gate;
    const restriction""")
r("""    const { title = '', detail: asked } = approval.request;
    const detail = cats.detail ?? (asked || title);
""","""    const { title = '', detail: asked = title } = approval.request;
    const detail = cats.detail ?? asked;
""")
open(p,'w').write(s)
p='sidecar/src/projects/projectRestrictions.test.ts'
s=open(p).read()
r("""  assert.equal(observed('git status'), false);
""","""  assert.equal(observed('git status'), false);
  assert.equal(observed('npm test'), false);
""")
open(p,'w').write(s)
p='src/features/projects/ProjectSettingsDialog.tsx'
