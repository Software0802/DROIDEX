import os, sys
sys.dont_write_bytecode = True
exec(open('tasks/T153/plan.py').read())
exec(open('/private/tmp/t60-cleanup.w253/estimate.py').read().split('groups = {}')[0])
print('scan busy',flush=True); b=busy(); print('links',flush=True); L=links(); print('links',len(L),flush=True)
cand={d for _,_,d in rows if wanted(d,b)}
size={d:a*1024 for a,_,d in rows}
for d in tmp_deps(b):
    seen.clear(); p=measure(d)[0]
    if p>100*2**20: cand.add(d); size[d]=p
cand={d for d in cand if size[d]>100*2**20}
def live(l):
    r=root_of(l); m=re.search(r'(?:^|[-/])t(\d+)(?:\D|$)',r.replace(W,''))
    return r in b or r==REPO or r.endswith(('integration-droiedx','-t10-w20')) or not r.startswith((W,T)) or bool(m and int(m.group(1)) in KEEP_TASKS)
broken=set()
for d in list(cand):
    out={root_of(l) for l,t in L if under(t,d) and root_of(l)!=root_of(d)}
    who={r for r in out if live(r)}
    if who: cand.discard(d); print('in use, kept:',d.replace(W+'/thread-project-6ae201b6-','W:'),sorted(x.replace(W+'/thread-project-6ae201b6-','W:') for x in who)[:3])
    else: broken|=out
print('old check dirs whose links will dangle:',len(broken),sorted(x.replace(W+'/thread-project-6ae201b6-','W:') for x in broken))
with open('tasks/T153/list.tsv','w') as f:
    for d in sorted(cand,key=lambda d:-size[d]): f.write(f'{size[d]>>20}\t{d}\n')
g={}
for d in cand:
    k='tmp' if d.startswith(T) else os.path.basename(d)
    a=g.setdefault(k,[0,0]); a[0]+=1; a[1]+=size[d]
for k,(n,s) in g.items(): print(k,n,'%.2f GiB'%(s/2**30))
print('total',len(cand),'%.2f GiB'%(sum(size[d] for d in cand)/2**30))
