# Sizes only: walks metadata, never opens a file, prunes sidecar/regression before descending.
import ctypes, os, struct, sys, pickle, time
libc = ctypes.CDLL(None, use_errno=True)
class AttrList(ctypes.Structure):
    _fields_ = [("count", ctypes.c_ushort), ("res", ctypes.c_ushort), ("common", ctypes.c_uint32),
                ("vol", ctypes.c_uint32), ("dir", ctypes.c_uint32), ("file", ctypes.c_uint32), ("fork", ctypes.c_uint32)]
al = AttrList(5, 0, 0, 0, 0, 0, 0x8 | 0x100 | 0x1000)
buf = ctypes.create_string_buffer(64)
HOME = os.path.expanduser("~")
REPO = HOME + "/Repo/DROIDEX"
dev = os.lstat(HOME).st_dev
def kids(d):
    try: return [os.path.join(d, n) for n in os.listdir(d)]
    except OSError: return []
items = []
for w in kids(REPO + "/.worktrees"): items.append(w)
items += [p for p in kids(REPO) if not p.endswith("/.worktrees")]
items += kids("/private/tmp") + kids(os.path.realpath(os.environ["TMPDIR"]))
items += [p for p in kids(HOME + "/Library/Application Support") if os.path.basename(p).lower().startswith(("droidex","electron"))]
items.append(HOME + "/Library/Developer")
for d in [HOME, HOME + "/Library/Caches", HOME + "/Repo"]:
    for p in kids(d):
        if p not in (HOME + "/Library", HOME + "/Library/Caches", HOME + "/Repo", REPO): items.append(p)
# never enter: backup, keychains, other apps' data containers
SKIP = {HOME + "/DROIDEX-backup-2027-01-01", HOME + "/Library/Keychains", HOME + "/Library/Containers",
        HOME + "/Library/Group Containers", HOME + "/Library/Mobile Documents", HOME + "/Library/CloudStorage",
        *[HOME + "/" + n for n in ("Desktop","Documents","Downloads","Pictures","Music","Movies",".Trash")],
        *[p for p in kids(HOME + "/Library/Caches") if os.path.basename(p).startswith("com.apple.")]}
out = {}
seen = set()
def add(rec, path, st):
    if st.st_nlink > 1 and not os.path.isdir(path):
        k = st.st_ino
        if k in seen: return
        seen.add(k)
    alloc = st.st_blocks * 512
    if not alloc: return
    rec["surface"] += alloc
    if libc.getattrlist(os.fsencode(path), ctypes.byref(al), buf, 64, 0x21) != 0:
        rec["errors"] += 1; return
    _, priv, cid, ref = struct.unpack_from("<IqQI", buf.raw)
    rec["private"] += priv
    if alloc > priv and ref > 1:
        g = rec["groups"].setdefault(cid, [0, ref, 0]); g[0] += 1; g[2] = max(g[2], alloc - priv)
t0 = time.time()
for n, top in enumerate(items):
    if top in SKIP: continue
    rec = {"surface": 0, "private": 0, "errors": 0, "groups": {}}
    try: st = os.lstat(top)
    except OSError: continue
    if st.st_dev != dev: continue
    stack = [top] if os.path.isdir(top) and not os.path.islink(top) else []
    if not stack: add(rec, top, st)
    while stack:
        d = stack.pop()
        try: it = os.scandir(d)
        except OSError: rec["errors"] += 1; continue
        with it:
            for e in it:
                p = e.path
                if e.name == "regression" and os.path.basename(d) == "sidecar": continue
                if p in SKIP: continue
                try: s = e.stat(follow_symlinks=False)
                except OSError: continue
                if e.is_dir(follow_symlinks=False):
                    if s.st_dev == dev: stack.append(p)
                else: add(rec, p, s)
    out[top] = rec
    if n % 20 == 0 or rec["surface"] > 2**30:
        pickle.dump(out, open(sys.argv[1], "wb")); print(n, len(items), int(time.time()-t0), flush=True)
pickle.dump(out, open(sys.argv[1], "wb")); print("done", int(time.time()-t0))
