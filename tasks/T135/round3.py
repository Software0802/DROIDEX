"""Third cleanup batch: `plan` only reads; `apply <sha256>` deletes what the list says."""
import glob, hashlib, importlib.util, json, os, re, shutil, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('cleanup', os.path.join(HERE, 'cleanup.py'))
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)

PROJECT = os.path.expanduser('~/Library/Application Support/DROIDEX Dev/projects/'
                             '6ae201b6-1586-4cdf-8e5e-94654bc0a546')
c.TIP = 'afaede76cb9f30acf53d37145d2f93946bc0f424'
c.MANIFEST = os.path.join(HERE, 'manifest3.json')
W = c.REPO + '/.worktrees/thread-project-6ae201b6-'
T = '/private/tmp/'
VOICE_MODELS = [T + 't87-sensevoice-proof/models/x-asr', T + 't87-final-pack/profile/voice-input-model']
c.MUST_EXIST += VOICE_MODELS + [T + 't87-xasr-proof', T + 't87-sensevoice-proof/audio',
                                W + 't87-w308/DROIDEX/node_modules', W + 't104-w283/DROIDEX/node_modules',
                                W + 't87-w308/DROIDEX',
                                W + 't136-w311/DROIDEX', os.path.expanduser('~/.factory'),
                                W + 't141-w313/DROIDEX', os.path.expanduser('~/DROIDEX-backup-2027-01-01')]
# These list what other tasks left behind, so naming a path there does not mean using it.
CLEANUPS = {42, 55, 60, 108, 135}
# Just finished: only dependencies and build results, including the preview.8 package the user will not use.
FINISHED_DEPS_ONLY = {95, 120, 127}
NUMBER = re.compile(r'(?:^|[/-])t(\d+)(?!\d)', re.I)
TREE_NUMBER = re.compile(r'thread-project-6ae201b6-t(\d+)-w\d+')
TMP_PATH = re.compile(r'(?:/private)?/tmp/([A-Za-z0-9._\u4e00-\u9fff-]+)')
SCRIPTS_IN_NOTES = ('t97-ui.iJ3n7j', 't98-ui')
NOT_OURS = ('t3',)  # game files; a team note names it only because a process ran there
# Notes point at these for reruns, a research archive or a packaging config.
NEEDED_BY_NOTES = ('queue-delivery.oy8iuFOD', 'project-study-a-cross.9UU4MOD8', 't11',
                   'continue-recheck.IHWiUSFv', 'continue-target-w240.ypJ8hD', 'continue-review-w227.yqt13U')
EVIDENCE = re.compile(r'evidence|proofs?|reports?|logs|shots|scripts|.*\.md', re.I)
REBUILT = ('build', 'node_modules', 'dist', '.test-build', 'trees')


def number(name):
    found = NUMBER.search(name)
    return int(found[1]) if found else None


def open_tasks():
    """Tasks whose files stay whole."""
    record = json.load(open(PROJECT + '/record.json'))['record']
    live = {int(t['id'][1:]) for t in record['tasks'] if t['state'] != 'done'}
    live |= {119, 122, 131, 133, 136}  # named as keep in the brief or by the lead
    live -= FINISHED_DEPS_ONLY
    live.discard(87)  # the lead says voice input is finished; only its rebuildable parts are listed
    return live | {135}


def mentions():
    """{temp folder name or 'tree:<n>': set of task numbers (0 = shared notes) that name it}."""
    found = {}
    for path in glob.glob(PROJECT + '/**/*.md', recursive=True):
        task = re.search(r'/tasks/T(\d+)/', path)
        task = int(task[1]) if task else 0
        if task in CLEANUPS:
            continue
        text = open(path, errors='replace').read()
        for name in TMP_PATH.findall(text):
            found.setdefault(name.rstrip('.'), set()).add(task)
        for n in TREE_NUMBER.finditer(text):
            found.setdefault('tree:' + n[0], set()).add(task)
    return found


def droidex_checkout(top):
    for pattern in ('', '*/', '*/*/'):
        for path in glob.glob(glob.escape(top) + '/' + pattern + 'package.json'):
            try:
                if '"name": "droidex"' in open(path, errors='replace').read(400):
                    return True
            except OSError:
                pass
    return False


def build_outputs(tree):
    """release/ entries that are neither a rollback copy nor the installed app's staging folder."""
    release = tree + '/release'
    if not os.path.isdir(release) or os.path.islink(release):
        return []
    return [release + '/' + n for n in sorted(os.listdir(release))
            if not n.startswith('previous-') and '56ffb3efd-GtypVe' not in n
            and not os.path.islink(release + '/' + n)
            and os.path.isdir(release + '/' + n)
            and (n.endswith('.app') or n.startswith(('stage-', 'test-')) or any(
                glob.glob(glob.escape(release + '/' + n) + '/' + d + '*.app') for d in ('', '*/', '*/*/')))]


def plan():
    live = open_tasks()
    named = mentions()
    procs = c.process_paths()
    trees = c.worktrees()
    remove, keep, unknown = [], [], []

    def users_by_live(key):
        return sorted(named.get(key, set()) & (live - {135}))

    for w in trees:
        path = w['path']
        if path == c.REPO or path == c.OWN or path.startswith(c.AGY):
            continue
        short = os.path.relpath(path, c.REPO)
        match = TREE_NUMBER.search(path)
        n = int(match[1]) if match else number(w['branch'])
        if any(k in path for k in c.KEEP_WORKTREES) or 't104-w283' in path:
            keep.append({'path': path, 'why': '指定必须保留'})
        elif n in live or '-t87-w308' in path or '-t136-w311' in path:
            keep.append({'path': path, 'why': '任务还没结束，或指定留作核查'})
        elif c.users_of(path, procs):
            keep.append({'path': path, 'why': '有进程正在用'})
            if '-t127-w303-preview8' in path:
                # Listed so the approval covers it; apply skips it while a test copy still runs from it.
                remove += [{'path': d, 'kind': 'build', 'owner': d} for d in build_outputs(path)]
        elif match and users_by_live('tree:' + match[0]):
            keep.append({'path': path, 'why': f'还没结束的任务提到它：{users_by_live("tree:" + match[0])}'})
        else:
            dirty, ignored, _ = c.worktree_state(path)
            left = [i for i in ignored if not (i == 'release' or i.startswith('release/'))]
            if (n not in FINISHED_DEPS_ONLY and w['head'] != c.MAIN and c.merged(w['head']) and not dirty and not left and not w['locked']
                    and w['branch'] not in c.KEEP_BRANCHES and not os.path.isdir(path + '/release')):
                remove.append({**w, 'kind': 'worktree', 'ignored': ignored})
                continue
            keep.append({'path': path, 'why': '源码和记录保留，只删依赖和构建产物', 'deps_only': True})
            # t87 has finished; other tasks' deps go only once their folder is not brand new
            remove += [{'path': d, 'kind': 'deps', 'owner': path} for d in c.ignored_deps(path)
                       if os.path.basename(d) != 'release']
            remove += [{'path': d, 'kind': 'build', 'owner': path} for d in build_outputs(path)]

    going = {r['path'] for r in remove if r['kind'] == 'worktree'}
    registered = [w['path'] for w in trees]
    for name in sorted(os.listdir(T)):
        path = T + name
        if os.path.islink(path) or not os.path.isdir(path) or path in registered:
            continue
        n = number(name) if re.match(r'(infin-)?t\d', name, re.I) else None
        if name in NOT_OURS or not (name in named or name.startswith(('droidex', 'infin')) or (n or 0) >= 80
                or droidex_checkout(path)):
            unknown.append(path)
            continue
        inside = [p for p in registered if c.under(p, path)]
        voice = name.startswith('t87')
        why = ''
        if c.users_of(path, procs):
            why = '有进程正在用'
        elif n in live:
            why = '任务还没结束'
        elif users_by_live(name):
            why = f'还没结束的任务提到它：{users_by_live(name)}'
        if why:
            keep.append({'path': path, 'why': why})
            continue
        if n in FINISHED_DEPS_ONLY:
            keep.append({'path': path, 'why': '刚结束的任务，只删依赖和构建结果'})
            remove += [{'path': d, 'kind': 'deps', 'owner': path} for d in c.temp_deps(path)
                       if not any(c.under(d, p) for p in registered)]
            continue
        if voice and name == 't87-npm-cache':
            voice = False  # a plain download cache
        if voice:
            why = '语音测试的模型、录音和证据保留'
        elif not set(inside) <= going:
            why = '里面有要保留的工作树'
        elif name in SCRIPTS_IN_NOTES or name.startswith(c.KEPT_WORK):
            why = '团队笔记还在引用，或是研究交付件'
        elif name in NEEDED_BY_NOTES:
            why = '团队笔记指明要用里面的依赖、归档或打包脚本'
        else:
            why = c.unique_git(path)
        if not why and any(EVIDENCE.fullmatch(n) for n in os.listdir(path)):
            why = '留有复验证据、脚本或报告'
            # t114/run holds only throwaway test profiles; its findings are in evidence.md
            for part in REBUILT + (('run',) if name == 't114' else ()):
                sub = path + '/' + part
                if os.path.isdir(sub) and not os.path.islink(sub) and not c.unique_git(sub):
                    remove.append({'path': sub, 'kind': 'deps', 'owner': path})
        if why:
            keep.append({'path': path, 'why': why + '（只删里面的依赖和构建产物）'})
            remove += [{'path': d, 'kind': 'deps', 'owner': path} for d in c.temp_deps(path)
                       if not any(c.under(d, p) for p in registered) and name not in NEEDED_BY_NOTES]
        else:
            remove.append({'path': path, 'kind': 'temp', 'inside': inside})

    # Packaged trial apps and one browser model cache left by the finished voice work.
    extra = glob.glob(T + 't87-*/output*') + glob.glob(T + 't87-sensevoice-proof/electron-cache')
    extra += glob.glob(T + 't87-sensevoice-proof/home/asr-gpu/Service Worker/CacheStorage')
    for path in sorted(extra):
        top = '/'.join(path.split('/')[:4])
        if os.path.isdir(path) and not c.users_of(top, procs):
            remove.append({'path': path, 'kind': 'build', 'owner': top})

    # One entry per path, and nothing inside another entry.
    paths = {r['path'] for r in remove}
    unique = {}
    for r in remove:
        p = r['path']
        if not any(p != o and c.under(p, o) for o in paths):
            unique[p] = r
    remove = list(unique.values())
    for target, link in c.borrowed([r['path'] for r in remove]).items():
        remove = [r for r in remove if r['path'] != target]
        keep.append({'path': target, 'why': f'保留目录里的链接还要用它：{link}'})

    for r in list(remove):
        r['private'], r['apparent'], r['newest'] = c.measure(r['path'])
        if r['kind'] in ('temp', 'deps') and time.time() - r['newest'] < 1800:
            remove.remove(r)
            keep.append({'path': r['path'], 'why': '最近 30 分钟有改动'})
    lost = [m for m in VOICE_MODELS + [T + 't87-sensevoice-proof/audio'] for r in remove if c.under(m, r['path'])]
    if lost:
        sys.exit(f'voice files would be deleted: {lost}')

    gone = {r['path'] for r in remove}
    checked_out = {w['branch'] for w in trees if w['path'] not in gone}
    live = live | FINISHED_DEPS_ONLY | {104}  # their branches stay
    branches = []
    for line in c.git(c.REPO, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads').stdout.splitlines():
        name, sha = line.split()
        if (name in c.KEEP_BRANCHES or name in checked_out or sha == c.MAIN or number(name) in live
                or name.startswith(('swarm', 'backup/', 'release/', 'integration/'))):
            continue
        if c.merged(sha):
            branches.append({'name': name, 'sha': sha})

    data = {'tip': c.TIP, 'remove': remove, 'branches': branches, 'keep': keep, 'unknown': unknown}
    with open(c.MANIFEST, 'w') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    report(data)


def report(data):
    titles = {'temp': '已结束任务的临时目录（整个删）', 'deps': '依赖副本和编译结果（目录和源码保留）',
              'build': '打包出来的试用应用、旧打包产物、语音试验下载缓存', 'worktree': '已合入且干净的工作树'}
    gib = lambda rows: f'{sum(r["private"] for r in rows) / 1024**3:.2f} GiB'
    rows = data['remove']
    free = shutil.disk_usage('/System/Volumes/Data').free / 1024**3
    lines = ['# 磁盘清理清单（第三批，待批准）', '',
             f'- 生成于 {time.strftime("%Y-%m-%d %H:%M")}，当时可用 {free:.2f} GiB',
             f'- 按独占空间估算能腾出至少 {gib(rows)}',
             f'- “已合入”按 fork 的 integration/droiedx {data["tip"][:9]} 判断', '',
             '| 类别 | 个数 | 独占 |', '| --- | --- | --- |']
    lines += [f'| {t} | {sum(r["kind"] == k for r in rows)} | {gib([r for r in rows if r["kind"] == k])} |'
              for k, t in titles.items()]
    lines.append(f'| 已合入的本地分支 | {len(data["branches"])} | 约 0 |')
    for kind, title in titles.items():
        part = sorted((r for r in rows if r['kind'] == kind), key=lambda r: -r['private'])
        lines += ['', f'## 删：{title}', '', '| 路径 | 独占 MB |', '| --- | --- |']
        lines += [f'| `{r["path"]}` | {r["private"] >> 20} |' for r in part]
    lines += ['', '## 删：本地分支', '', '| 分支 | 提交 |', '| --- | --- |']
    lines += [f'| {b["name"]} | {b["sha"][:9]} |' for b in data['branches']]
    lines += ['', '## 保留', '', '| 路径 | 原因 |', '| --- | --- |']
    lines += [f'| `{k["path"]}` | {k["why"]} |'.replace('\0', ' ') for k in data['keep']]
    lines += ['', '## 认不出是不是本项目的临时目录（不动）', '']
    lines += [f'- `{p}`' for p in data['unknown']]
    with open(os.path.join(HERE, 'manifest3.md'), 'w') as f:
        f.write('\n'.join(lines) + '\n')
    print('\n'.join(lines[:13]))
    print('sha256', hashlib.sha256(open(c.MANIFEST, 'rb').read()).hexdigest())


if __name__ == '__main__':
    if sys.argv[1:] == ['plan']:
        plan()
    elif len(sys.argv) == 3 and sys.argv[1] == 'apply':
        c.apply(sys.argv[2])
    else:
        sys.exit(__doc__)
