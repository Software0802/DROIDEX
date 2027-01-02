import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { it } from 'node:test';
import { ProjectService } from './projects/ProjectService.js';
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(2);
it('projects baseline', async () => {
  const root = await mkdtemp(join(tmpdir(), 't81q-'));
  const dir = join(root, 'projects');
  let service = await ProjectService.open(dir, () => {});
  const ids: string[] = [];
  for (let i = 0; i < 20; i++) ids.push((await service.create({ name: `P${i}`, goal: 'Ship it', cwd: root, lead: { provider: 'droid' } } as any)).id);
  const P = service as any;
  P.records = P.records.map((r: any) => ({ ...r, tasks: Array.from({ length: 200 }, (_, k) => ({ id: `T${k + 1}`, title: `Task ${k + 1}`, state: 'done', workers: [{ id: `W${k + 1}`, label: 'builder', harness: 'droid', state: 'done', appSessionId: `s-${r.id}-${k}`, lastReport: 'Built and checked' }], resolvedAt: 1, resolvedSummary: 'ok' })) }));
  let t: number[] = [];
  for (let i = 0; i < 60; i++) { const s = performance.now(); service.list(); t.push(performance.now() - s); }
  console.log(`list() 20 projects x 200 tasks: p50 ${q(t, .5)} p95 ${q(t, .95)} ms, ${JSON.stringify(service.list()).length} bytes`);
  // What a worker reads when it asks for everything: a long TEAM.md and PLAN.md push out its own brief.
  const id = ids[0];
  const f = (p: string) => join(dir, id, p);
  await mkdir(f('tasks/T1/workers/W1'), { recursive: true }); await mkdir(f('notes'), { recursive: true });
  await writeFile(f('TEAM.md'), '# TEAM\n' + '- A rule the team keeps.\n'.repeat(700)); await writeFile(f('PLAN.md'), '# PLAN\n' + 'x'.repeat(24_000));
  await writeFile(f('tasks/T1/workers/W1/BRIEF.md'), '# T1\nBRIEF-CANARY'); for (let i = 0; i < 40; i++) await writeFile(f(`notes/n${i}.md`), `by T9 (Codex)\n\nnote ${i} of another task `.repeat(40));
  t = []; let files: any[] = [];
  for (let i = 0; i < 40; i++) { const s = performance.now(); files = await service.readTeam(id, 'T1', 'all', 'W1'); t.push(performance.now() - s); }
  console.log(`readTeam all: p50 ${q(t, .5)} p95 ${q(t, .95)} ms, ${files.length} files, order ${files.slice(0, 4).map((x) => x.path).join(', ')}, chars ${files.reduce((n, x) => n + x.content.length, 0)}`);
  await rm(root, { recursive: true, force: true });
});
