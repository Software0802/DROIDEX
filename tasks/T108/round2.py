"""Second cleanup batch: `plan` only reads; `apply <sha256>` deletes what the list says."""
import hashlib, json, os, re, shutil, sys, time
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('cleanup', os.path.join(HERE, 'cleanup.py'))
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)
c.TIP = '2e0e9b045e817223e53c4f6d513ae2ddb30a4084'
c.MANIFEST = os.path.join(HERE, 'manifest2.json')
W = c.REPO + '/.worktrees/thread-project-6ae201b6-'
c.MUST_EXIST += [W + 't104-w283/DROIDEX/node_modules', W + 't104-w283/DROIDEX/sidecar/node_modules']

CLOSED = r't(86|9[02-9]|10[0-3]|105|107|110|111|113|115|117)'
TREES = re.compile(re.escape(W) + CLOSED + r'-w\d+/DROIDEX$')
TEMPS = ['t86-probe.eeopQ8', 't92-scratch.88969', 't92-w277b', 't93-scratch', 't93-pr31.Y28cub',
         't94-scratch', 't100-base', 't100-ui', 't101-ui.dC5dKI', 't102-css', 't102-home', 't102-ui',
         't103-ui', 't103-merge-ui', 't104-ui.yo2Tri', 't104-perf.u9YNFg', 't104-portswap.6544',
         't111-dir', 't111-ime.3MPRNj', 't113', 't115-npm.9qafka', 't115-pages.WDLU69', 't117-src.T0NiA8']
PROOF = '/private/tmp/t87-sensevoice-proof'
MODELS = [PROOF + '/infin-model/whisper-large-v3-turbo', PROOF + '/models/whisper', PROOF + '/model.fp32.onnx']


def plan():
    procs = c.process_paths()
    trees = c.worktrees()
    remove, keep = [], []
    for w in trees:
        path = w['path']
        nested = path.startswith('/private/tmp/t113/')
        if not (TREES.match(path) or nested):
            continue
        why, ignored = '', []
        if w['branch'] in c.KEEP_BRANCHES or w['locked']:
            why = '指定保留'
        elif c.users_of(path, procs):
            why = '有进程正在用'
        elif w['head'] == c.MAIN or not c.merged(w['head']):
            why = '有没合入的提交，或还没有提交'
        else:
            dirty, ignored, _ = c.worktree_state(path)
            if dirty:
                why = '有未提交改动'
            elif [n for n in ignored if not (n == 'release' or n.startswith('release/'))]:
                if not c.users_of(path, procs):
                    remove += [{'path': d, 'kind': 'deps', 'owner': path} for d in c.ignored_deps(path)]
                why = '留有测试结果或报告，只删依赖和构建产物'
        if why:
            keep.append({'path': path, 'why': why})
        else:
            remove.append({'path': path, 'kind': 'worktree', 'head': w['head'], 'branch': w['branch'],
                           'ignored': ignored})
    going = {r['path'] for r in remove if r['kind'] == 'worktree'}
    for name in TEMPS:
        path = '/private/tmp/' + name
        if not os.path.isdir(path) or os.path.islink(path):
            continue
        inside = [w['path'] for w in trees if c.under(w['path'], path)]
        if c.users_of(path, procs):
            why = '有进程正在用'
        elif not set(inside) <= going:
            why = '里面有要保留的工作树'
        else:
            why = c.unique_git(path)
        if why:
            keep.append({'path': path, 'why': why})
        else:
            remove.append({'path': path, 'kind': 'temp', 'inside': inside})
    for path in MODELS:
        if os.path.exists(path) and not c.users_of(PROOF, procs):
            remove.append({'path': path, 'kind': 'file' if os.path.isfile(path) else 'build', 'owner': PROOF})
        else:
            keep.append({'path': path, 'why': '语音测试目录正在被使用，或文件已不在'})
    for target, link in c.borrowed([r['path'] for r in remove]).items():
        remove = [r for r in remove if r['path'] != target]
        keep.append({'path': target, 'why': f'保留目录里的链接还要用它：{link}'})
    for r in remove:
        r['private'], r['apparent'], r['newest'] = c.measure(r['path'])
    keep.append({'path': W + 't104-w283/DROIDEX', 'why': '别人从这里克隆依赖'})
    data = {'tip': c.TIP, 'remove': remove, 'branches': [], 'keep': keep}
    json.dump(data, open(c.MANIFEST, 'w'), ensure_ascii=False, indent=1)

    titles = {'worktree': '工作树（内容已合入；分支保留）', 'temp': '临时目录', 'deps': '保留工作树里的依赖和构建产物',
              'build': 'Whisper 测试模型', 'file': 'SenseVoice 未压缩版模型'}
    gib = lambda rows: f'{sum(r["private"] for r in rows) / 1024**3:.2f} GiB'
    lines = ['# 磁盘清理清单（第二批，待批准）', '',
             f'生成于 {time.strftime("%H:%M")}，当时可用 {shutil.disk_usage("/System/Volumes/Data").free / 1024**3:.2f} GiB。'
             f'合计独占 {gib(remove)}（删后至少能拿回的量）。', '', '| 类别 | 个数 | 独占 |', '| --- | --- | --- |']
    for kind, title in titles.items():
        rows = [r for r in remove if r['kind'] == kind]
        lines.append(f'| {title} | {len(rows)} | {gib(rows)} |')
    lines += ['', '## 删', '', '| 路径 | 独占 MB |', '| --- | --- |']
    lines += [f'| `{r["path"]}` | {r["private"] >> 20} |' for r in sorted(remove, key=lambda r: -r['private'])]
    lines += ['', '## 范围内但保留', '', '| 路径 | 原因 |', '| --- | --- |']
    lines += [f'| `{k["path"]}` | {k["why"]} |' for k in keep]
    open(os.path.join(HERE, 'manifest2.md'), 'w').write('\n'.join(lines) + '\n')
    print('\n'.join(lines))
    print('sha256', hashlib.sha256(open(c.MANIFEST, 'rb').read()).hexdigest())


if __name__ == '__main__':
    if sys.argv[1:] == ['plan']:
        plan()
    elif len(sys.argv) == 3 and sys.argv[1] == 'apply':
        c.apply(sys.argv[2])
    else:
        sys.exit(__doc__)
