import os, re, subprocess, sys
sys.dont_write_bytecode = True
exec(open('tasks/T153/plan.py').read())
KEEP_TASKS|={146} - {146}
b=busy(); L=links()
S=W+'/thread-project-6ae201b6-'
def short(p): return p.replace(S,'W:').replace(T+'/','tmp:')
def live(r):
    m=re.search(r'(?:^|[-/])t(\d+)(?:\D|$)',r.replace(W,''))
    return r in b or r==REPO or r.endswith(('integration-droiedx','-t10-w20')) or not r.startswith((W,T)) or bool(m and int(m.group(1)) in KEEP_TASKS)
groups={}
for a,_,d in rows:
    r=root_of(d)
    if r.startswith(W) and d.endswith('node_modules') and os.path.isdir(d) and wanted(d,b):
        g=groups.setdefault(r,[0,[]]); g[0]+=a; g[1].append(d)
ok=[]
for r,(a,ds) in groups.items():
    who={root_of(l) for l,t in L for d in ds if under(t,d) and root_of(l)!=r}
    alive={x for x in who if live(x)}
    if alive: print('kept',short(r),'used by',sorted(map(short,alive))[:3])
    else: ok.append((a>>10,short(r),len(ds),sorted(map(short,who))))
for x in sorted(ok,reverse=True)[:16]: print(x)
print('sum top10 MiB',sum(x[0] for x in sorted(ok,reverse=True)[:10]))
