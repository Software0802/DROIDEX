p='tasks/T153/build.py'; s=open(p).read()
a=s.index('while True:'); z=s.index("with open('tasks/T153/list.tsv'")
s=s[:a]+r'''def live(l):
    r=root_of(l); m=re.search(r'(?:^|[-/])t(\d+)(?:\D|$)',r.replace(W,''))
    return r in b or r==REPO or r.endswith(('integration-droiedx','-t10-w20')) or not r.startswith((W,T)) or bool(m and int(m.group(1)) in KEEP_TASKS)
broken=set()
for d in list(cand):
    out={root_of(l) for l,t in L if under(t,d) and root_of(l)!=root_of(d)}
    who={r for r in out if live(r)}
    if who: cand.discard(d); print('in use, kept:',d.replace(W+'/thread-project-6ae201b6-','W:'),sorted(x.replace(W+'/thread-project-6ae201b6-','W:') for x in who)[:3])
    else: broken|=out
print('old check dirs whose links will dangle:',len(broken),sorted(x.replace(W+'/thread-project-6ae201b6-','W:') for x in broken))
'''+s[z:]
open(p,'w').write(s)
