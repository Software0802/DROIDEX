"""Cut the committed list down to its largest checked items, and drop any a note or a link protects."""
import hashlib, json, os, re

import round3

c, HOME = round3.c, os.path.expanduser('~')
data = json.load(open(c.MANIFEST))
procs = c.process_paths()
picked = [r for r in data['remove']
          if r['private'] >= 400 << 20
          and (r['path'].endswith(('/node_modules', '/t114/run', '/CacheStorage'))
               or r['path'].startswith('/private/tmp/t87-') and '/output' in r['path']
               or r['kind'] == 'worktree')
          and os.path.isdir(r['path'])
          and not c.users_of(r['path'], procs) and not c.users_of(r.get('owner', r['path']), procs)]
needed = c.borrowed([r['path'] for r in picked])
for path, link in needed.items():
    print('dropped', path, '<- link', link)
data['remove'] = [r for r in picked if r['path'] not in needed]
data['branches'] = []
with open(c.MANIFEST, 'w') as f:
    json.dump(data, f, ensure_ascii=False, indent=1)
for r in sorted(data['remove'], key=lambda r: -r['private']):
    print(r['private'] >> 20, r['kind'], r['path'])
print(len(data['remove']), 'items,', round(sum(r['private'] for r in data['remove']) / 2**30, 2), 'GiB')
print('sha256', hashlib.sha256(open(c.MANIFEST, 'rb').read()).hexdigest())
