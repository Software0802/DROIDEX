import re
def edit(p, pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,s.count(a),a)
        s=s.replace(a,b)
    open(p,'w').write(s)
def sub(p, pairs):
    s=open(p).read()
    for a,b,n in pairs:
        assert s.count(a)==n,(p,s.count(a),a)
        s=s.replace(a,b)
    open(p,'w').write(s)
edit('sidecar/src/projects/ProjectRuntime.ts',[
("""    delegates: (appSessionId: string) => {
      const worker = this.findWorker(appSessionId);
      return !!worker && this.projects.find(worker.projectId)?.autoApprove === false;
    },
""","""    restricted: (appSessionId: string) => {
      const worker = this.findWorker(appSessionId);
      return !!worker && this.bypasses(worker.projectId) && this.isRestricted(worker.projectId);
    },
    delegates: (appSessionId: string) => {
      const worker = this.findWorker(appSessionId);
      return !!worker && !this.bypasses(worker.projectId);
    },
"""),
("""      // A step that cannot be read under a restriction runs here: asking for each
      // would stop every test run once the user has said "don't merge yet".
      return (
""","""      // Claude Code is only made to ask about what it is known not to be allowed.
      return (
"""),
("""  private routeWorkerApproval(appSessionId: string, approval: ProviderApprovalRequest) {
""","""  /** Whether workers run their routine steps without the lead's yes. */
  private bypasses(projectId: string): boolean {
    return this.projects.find(projectId)?.autoApprove !== false;
  }

  private isRestricted(projectId: string): boolean {
    return (
      this.projects.activeRestrictions(projectId).length > 0 ||
      !!this.projects.unsavedRestrictionHold(projectId)
    );
  }

  private routeWorkerApproval(appSessionId: string, approval: ProviderApprovalRequest) {
"""),
("""    if (!record || record.autoApprove !== false) return gate;
""","""    if (!record || this.bypasses(record.id)) return gate;
"""),
("""    if (
      this.projects.activeRestrictions(worker.projectId).length === 0 &&
      !this.projects.unsavedRestrictionHold(worker.projectId)
    ) {
      return { blocked: false };
    }
""","""    if (!this.isRestricted(worker.projectId)) return { blocked: false };
"""),
("""      return unverified
        ? {
""","""      // "Don't merge yet" would otherwise stop every test run.
      return unverified && !this.bypasses(worker.projectId)
        ? {
"""),
])
edit('sidecar/src/SessionInteractions.ts',[
("""    unattended(appSessionId: string): boolean;
    delegates(""","""    unattended(appSessionId: string): boolean;
    /** Whether something the user forbade has to be caught in a worker's steps. */
    restricted(appSessionId: string): boolean;
    delegates("""),
("""      projectUnattended: () => this.projectGate?.unattended(ref.id) === true,
""","""      projectAsksFirst: () =>
        this.projectGate?.unattended(ref.id) === true ||
        this.projectGate?.restricted(ref.id) === true,
"""),
])
edit('sidecar/src/providers/interactions.ts',[
("""  projectUnattended?: () => boolean;
""","""  /** Whether DROIDEX must see each step of a Project's agent, also one its sandbox would allow. */
  projectAsksFirst?: () => boolean;
"""),
])
sub('sidecar/src/providers/codex/codexSession.ts',[
('projectUnattended','projectAsksFirst',5),
('const unattended =','const asksFirst =',2),
('this.role, unattended)','this.role, asksFirst)',4),
('unattended: this.','asksFirst: this.',1),
])
sub('sidecar/src/providers/codex/codexTurn.ts',[('unattended','asksFirst',3)])
sub('sidecar/src/providers/codex/codexApprovals.ts',[('unattended','asksFirst',4)])
